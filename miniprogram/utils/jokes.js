"use strict";
const storage = require("../platform/storage");
const http = require("../platform/http");

const config = require("./config"); // v1.422.0 聊天上云：聊天可用判定统一走 config.chatReady

// 你们的梗账本（v1.25.0，MaiBot jargon 挖掘/召回 + quote_rules 回调冷却精神）：
// 他随口说过的好笑的话不该说完就散——她隔几天自己把梗翻出来玩，聊到相关话题也自然回用。
// 调研结论（源码级）：mem0/SillyTavern/GA 对「梗」零特化（grep joke/humor 全 0 命中，
// 全生态空白）；最近的参照是 MaiBot jargon——挖掘=jargon_miner.py 出现次数台阶触发
// LLM 提炼（thresholds [4,8,25]，本地化：信号词预筛 + 30 分钟节流替代台阶）、
// 召回=context_matcher.py 零 LLM 机械子串命中、频率=quote_rules 的回调冷却档。
// 防编造铁律：LLM 提炼的梗短语必须逐字是原话的子串（本地 indexOf 校验，不过不入账）——
// 她只能玩他真说过的梗，编不出来的宁缺毋滥（mem0 两段式：原话→短语，与照片记忆
// vision 描述→短记忆同构）。
// 存储：[{ phrase: 原话里的短语(3~14字,无数字), at: 他说的, k: [主题词], m: 回用过几次 }]
// 玩梗是彩蛋，复读是尬：一个梗最多回用 3 次，两个月后不再主动翻，语境命中不过期。

const KEY = "aigf_jokes";
const KEY_LM = "aigf_jokes_lm"; // 上次挖掘时间（节流用，30 分钟内不烧第二次 LLM）
const MAX_KEEP = 10;
const REUSE_AFTER = 3600 * 1000; // 说完 1 小时内不递账本（刚说的话自己回就是回声）
const ACTIVE_AFTER = 48 * 3600 * 1000; // 说过至少两天才主动翻梗（回忆感，不是现挂）
const DROP_ACTIVE = 60 * 24 * 3600 * 1000; // 两个月后不再主动翻（语境命中不过期）
const MENTION_CAP = 3;
const MIN_MSG = 6; // 至少 6 字的话才值得提炼（「哈哈哈」本身不是梗）
const THROTTLE = 30 * 60 * 1000;
const SIGNALS = ["哈哈", "笑死", "hhh", "233", "绝了", "救命", "乐死", "太好笑", "笑不活", "绷不住", "蚌埠住", "xswl", "笑麻"];

function load() {
  try {
    const v = storage.get(KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function save(list) {
  try {
    storage.set(KEY, list);
  } catch (e) {}
}

function llmPrompt(msg) {
  return [
    "他刚在聊天里说了这句话：",
    msg,
    "如果这句话里有值得记住的梗（好笑的、有意思的、以后能拿回来玩的），把它提炼出来。只输出 JSON，三个字段：",
    "funny：true 或 false（这句话真的有梗吗；只是敷衍地哈哈、或者只是感叹，就算 false）；",
    "phrase：从原话里逐字摘出来的短语，3到14个字——必须是原话里连续的一段文字，一个字都不许改；",
    "kw：2到4个主题词数组，每个1到4个字（像 [\"甲方\",\"上班\"]）。",
    "没有梗就只输出 {\"funny\":false}。只输出 JSON，别的不要。"
  ].join("\n");
}

function llmAsk(settings, prompt) {
  return new Promise((resolve) => {
    http.request({
      url: settings.apiBase,
      method: "POST",
      timeout: 60000,
      header: {
        "content-type": "application/json",
        "X-Pin": settings.bridgePin || ""
      },
      data: {
        model: settings.model,
        messages: [{ role: "user", content: prompt }],
        stream: false,
        temperature: 0.3
      },
      success(res) {
        try {
          resolve((res.data.choices[0].message.content || "").trim() || null);
        } catch (e) {
          resolve(null);
        }
      },
      fail() {
        resolve(null);
      }
    });
  });
}

// 梗短语校验：剥引号，3~14 字，不带数字/链接（prompt 卫生同 photoMemory）；不合格 null
function validPhrase(t) {
  const s = String(t || "").trim().replace(/^["'「『]|["'」』]$/g, "").trim();
  if (!s || s.length < 3 || s.length > 14) return null;
  if (/\d/.test(s) || /http/i.test(s)) return null;
  return s;
}

// 主题词校验：剥引号，1~4 字（与提示词契约一致，长词在触发文本里永远对不上），去空
// 去重，最多留 4 个；kw 缺席允许（只是关键词路不启用）
function validKw(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const w = String(raw[i] || "").trim().replace(/^["'「『]|["'」』]$/g, "").trim();
    if (w && w.length <= 4 && !/\d/.test(w) && out.indexOf(w) < 0) out.push(w);
    if (out.length >= 4) break;
  }
  return out;
}

// LLM 回包 → { phrase, kw } 或 null：剥代码围栏、截 {..}、JSON.parse、逐字段校验。
// 铁律在最后一步：phrase 必须 indexOf 命中原话——LLM 改写/缩写/编造一律 null 不入账。
// funny 非 true / 短语不合格 同样 null（宁缺毋滥，不编造他没说过的话）。
function parseJoke(msg, raw) {
  if (!raw) return null;
  const m = String(raw).replace(/```[a-z]*|```/gi, "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  let obj = null;
  try {
    obj = JSON.parse(m[0]);
  } catch (e) {
    return null;
  }
  if (!obj || obj.funny !== true) return null;
  const phrase = validPhrase(obj.phrase);
  if (!phrase) return null;
  const msg0 = String(msg || "");
  if (!msg0 || msg0.indexOf(phrase) < 0) return null;
  return { phrase: phrase, kw: validKw(obj.kw) };
}

function hasSignal(t) {
  const s = String(t || "").toLowerCase();
  return SIGNALS.some((w) => s.indexOf(w) >= 0);
}

// 挖梗（MaiBot jargon 台阶的本地化：信号词预筛 + 30 分钟节流替代次数台阶，省 LLM）。
// 规则不过关不烧 LLM；节流在请求前落 KEY_LM（失败也封 30 分钟，防连烧）；
// LLM 失败/判无梗/短语编造都静默不入账。同短语重复说只刷时间。永不抛错。
async function mine(settings, msg, now) {
  const now0 = now || Date.now();
  const text = String(msg || "").trim();
  if (!text || text.length < MIN_MSG || !hasSignal(text)) return false;
  if (!config.chatReady(settings)) return false;
  const lm = Number(storage.get(KEY_LM) || 0);
  if (now0 - lm < THROTTLE) return false;
  try {
    storage.set(KEY_LM, now0);
    const cap = parseJoke(text, await llmAsk(settings, llmPrompt(text)));
    if (!cap) return false;
    const list = load();
    const dup = list.find((x) => x.phrase === cap.phrase);
    if (dup) {
      dup.at = now0; // 同一个梗他又说了一遍 → 时间刷新，不记新条
    } else {
      list.push({ phrase: cap.phrase, at: now0, k: cap.kw, m: 0 });
    }
    list.sort((a, b) => b.at - a.at);
    save(list.slice(0, MAX_KEEP));
    return true;
  } catch (e) {
    return false;
  }
}

// 主动玩梗：说过至少两天、从没回用过、两个月内的最新一条，命中即计一次（m++）。
// 与 followup 惦记/照片回指共占「她主动开口」槽位（chatFlow 互斥链），没到时机空串。
function block(now) {
  const now0 = now || Date.now();
  const list = load();
  let best = null;
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    if (x.m !== 0) continue;
    const age = now0 - x.at;
    if (age < ACTIVE_AFTER || age > DROP_ACTIVE) continue;
    if (!best || x.at > best.at) best = x;
  }
  if (!best) return "";
  best.m = 1;
  save(list);
  return (
    "\n\n【你们的梗】他之前说过一个很好笑的话：「" + best.phrase + "」。隔了些天，这轮可以自己把这个梗想起来玩" +
    "（像「哈哈你上次说的那个…」这样自然带出，别解释「我在玩梗」，也别复述当时的对话）；他正在说正事就不硬插。"
  );
}

// 语境回用：他聊到梗的主题词，把梗递进提示词并计数（m++，计满 3 次不再递）。
// 说完 1 小时内不递（刚说的话不需要账本提醒）；主动路要求 m===0，所以语境回用过 =
// 主动机会同时耗掉——他自己先起的话头她已经接了，隔两天再主动翻同一个梗就是复读。
// 梗不过期：只要没聊腻（m 未满），语境命中永远可以回用（DROP_ACTIVE 只管主动翻）。
function selectJoke(trigger, now) {
  const now0 = now || Date.now();
  const t = String(trigger || "");
  if (!t) return "";
  const list = load();
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    if (x.m >= MENTION_CAP) continue;
    if (now0 - x.at < REUSE_AFTER) continue;
    const hit = (x.k || []).some((w) => w && t.indexOf(w) >= 0);
    if (!hit) continue;
    x.m += 1;
    save(list);
    return (
      "\n\n【你们的梗】他之前说过一个梗「" + x.phrase + "」，这轮正好聊到。可以自然接上这个梗" +
      "（像你们俩才懂的暗号），别解释出处。"
    );
  }
  return "";
}

module.exports = {
  KEY: KEY,
  KEY_LM: KEY_LM,
  MAX_KEEP: MAX_KEEP,
  REUSE_AFTER: REUSE_AFTER,
  ACTIVE_AFTER: ACTIVE_AFTER,
  DROP_ACTIVE: DROP_ACTIVE,
  MENTION_CAP: MENTION_CAP,
  MIN_MSG: MIN_MSG,
  THROTTLE: THROTTLE,
  SIGNALS: SIGNALS,
  llmPrompt: llmPrompt,
  validPhrase: validPhrase,
  validKw: validKw,
  parseJoke: parseJoke,
  mine: mine,
  load: load,
  block: block,
  selectJoke: selectJoke
};
