"use strict";

const config = require("./config"); // v1.422.0 聊天上云：聊天可用判定统一走 config.chatReady
const storage = require("../platform/storage");
const http = require("../platform/http");

// 她的照片记忆（v1.24.0，mem0 两段式 + GA/ai-town recency 精神）：他给她发照片，
// vision 描述完成后提炼成一条第三人称短记忆（mem0 的 parse_vision_messages 同构——
// 图先转文字才可入账）。调研结论：成熟开源没人做「事后主动回指」（Mirrai 只在建人设
// 蒸馏时用照片、GA/ai-town 只有被动检索、Letta 图片原样存还没落库），这是空白点。
// 回指两路：主动路（满 12 小时还没提过的最新一条，像 followup 的惦记但更轻——一张图
// 只主动提这一次）和关键词路（他聊到相关话题，把「你上次发的那张」递给提示词）。
// 防穿帮铁律：指令永远带「拿不准就说求证句」（ai-town 把记忆当不可信历史注入，
// 我们从源头不编细节）；文本无数字无链接（prompt 卫生，同 diary 口径）。
// 存储：[{ text: 第三人称短句(4~18字,无数字), at: 他发的时间, k: [主题词], m: 提过几次, spot?: 拍照时她在哪 }]
// m 计满 3 次或超过两周就再不主动提——回指是彩蛋，复读是查岗。
// 空间标签（v1.310.0，mem0 spatial metadata 同构）：入账盖上拍照时她的 spot，两路
// 回指在时机/关键词都够格的候选里优先挑当前 spot 命中的那张——情境依赖记忆，
// 在家的场景先想起在家拍的照片；无 spot 的旧条目按原规则走。

const KEY = "aigf_photo_mem";
const MAX_KEEP = 8;
const FIRST_AFTER = 12 * 3600 * 1000; // 看过至少 12 小时才会主动回指（昨天发的今天提才自然）
const DROP_AFTER = 14 * 24 * 3600 * 1000; // 两周后不再主动提（他问起仍可答）
const MENTION_CAP = 3; // 一张图最多提 3 次，之后闭嘴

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

function llmPrompt(desc) {
  return [
    "他刚给你发了一张照片。你看完照片后在聊天里说了这句话：",
    desc,
    "把这张照片提炼成一条你以后能想起来回指的短记忆。只输出 JSON，两个字段：",
    "text：第三人称陈述句，18个字以内（像「他发了一张猫趴在键盘上的照片」），不要数字、不要链接、不要引号、不要感叹；",
    "kw：2到4个主题词数组，每个1到4个字（像 [\"猫\",\"键盘\"]）。",
    "只输出 JSON，别的不要。"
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

// 提炼出的记忆文本校验：剥引号，4~18 字，不带数字/链接（prompt 卫生）；不合格 null
function validText(t) {
  const s = String(t || "").trim().replace(/^["'「『]|["'」』]$/g, "").trim();
  if (!s || s.length < 4 || s.length > 18) return null;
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

// LLM 回包 → { text, kw } 或 null：剥代码围栏、截 {..}、JSON.parse、逐字段校验。
// 失败一律 null，不入账（宁缺毋滥，不编造照片内容）。
function parseCaption(raw) {
  if (!raw) return null;
  const m = String(raw).replace(/```[a-z]*|```/gi, "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  let obj = null;
  try {
    obj = JSON.parse(m[0]);
  } catch (e) {
    return null;
  }
  const text = validText(obj && obj.text);
  if (!text) return null;
  return { text: text, kw: validKw(obj && obj.kw) };
}

// 提炼入账（mem0 两段式：vision 描述 → 短记忆）。LLM 失败/不合格静默不入账。
// 同文案重复发（他重发同图）只刷时间不记新条。永不抛错。
// spot（v1.310.0）：拍照时她所在场景，新条盖上；重发同图只刷时间不重盖
async function fromDescription(settings, desc, now, spot) {
  const now0 = now || Date.now();
  const d = String(desc || "").trim();
  if (!d || !config.chatReady(settings)) return false;
  let cap = null;
  try {
    cap = parseCaption(await llmAsk(settings, llmPrompt(d)));
  } catch (e) {
    cap = null;
  }
  if (!cap) return false;
  const list = load();
  const dup = list.find((x) => x.text === cap.text);
  if (dup) {
    dup.at = now0; // 同一张图又看了一遍 → 记账时间刷新，不算新条
  } else {
    const e = { text: cap.text, at: now0, k: cap.kw, m: 0 };
    if (spot) e.spot = spot;
    list.push(e);
  }
  list.sort((a, b) => b.at - a.at);
  save(list.slice(0, MAX_KEEP));
  return true;
}

// 照片账时距 → 模糊档词（v1.317.0，GA memory stream recency 同构：episodic memory
// 回指带时间标签——不给她时间锚，模型只能瞎写「上周」）。两窗口 ≤4 档，只给词不给数字。
function ageWord(at, now) {
  const d = (now || Date.now()) - at;
  if (d < 12 * 3600 * 1000) return "今天";
  if (d < 36 * 3600 * 1000) return "昨天";
  if (d < 4 * 24 * 3600 * 1000) return "前两天";
  if (d < 8 * 24 * 3600 * 1000) return "前几天";
  return "前些天";
}

// 主动路注入块：满 12 小时、没提过、两周内的才回指，命中即计一次（m++）。
// 多张够格时优先当前 spot 命中的那张（v1.310.0 情境依赖记忆），同级取最新。
// 没到时机返回空串。buildPayload 每轮调用，且与 followup 惦记共占「她主动开口」槽位。
function block(now, spot) {
  const now0 = now || Date.now();
  const list = load();
  let best = null;
  let bestHit = false;
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    if (x.m !== 0) continue;
    const age = now0 - x.at;
    if (age < FIRST_AFTER || age > DROP_AFTER) continue;
    const hit = !!spot && x.spot === spot;
    if (!best || (hit && !bestHit) || (hit === bestHit && x.at > best.at)) {
      best = x;
      bestHit = hit;
    }
  }
  if (!best) return "";
  best.m = 1;
  save(list);
  return (
    "\n\n【他发过的照片】他之前给你发过「" + best.text + "」——那是" + ageWord(best.at, now0) + "的事。" +
    "这轮聊到相关话题就自然回指一句" +
    "（拿不准就说「你是不是发过…」）；不沾边就不提，别复述细节，也别再把这张图挂嘴边。"
  );
}

// 关键词路：他聊到照片里的主题词，把回指素材递进提示词并计数（m++，计满 3 次闭嘴）。
// 命中多张时优先当前 spot 命中的那张（v1.310.0 情境依赖记忆），无命中/无 spot 保持
// 原先「账本序最新优先」。主动路要求 m===0，所以关键词路提过 = 主动机会同时耗掉——
// 他自己先起了话头，她顺势提了，隔天再主动提就是复读。
function selectPhoto(trigger, now, spot) {
  const now0 = now || Date.now();
  const t = String(trigger || "");
  if (!t) return "";
  const list = load();
  let first = null;
  let spotHit = null;
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    if (x.m >= MENTION_CAP) continue;
    if (now0 - x.at > DROP_AFTER) continue;
    const hit = (x.k || []).some((w) => w && t.indexOf(w) >= 0);
    if (!hit) continue;
    if (!first) first = x;
    if (!spotHit && spot && x.spot === spot) spotHit = x;
  }
  const chosen = spotHit || first;
  if (!chosen) return "";
  chosen.m += 1;
  save(list);
  return (
    "\n\n【他提到了发过的照片】他之前给你发过「" + chosen.text + "」——那是" + ageWord(chosen.at, now0) + "的事，" +
    "这轮正好聊到。可以自然回指" +
    "（拿不准就说「你是不是发过…」），别复述细节。"
  );
}

module.exports = {
  KEY: KEY,
  FIRST_AFTER: FIRST_AFTER,
  DROP_AFTER: DROP_AFTER,
  MENTION_CAP: MENTION_CAP,
  llmPrompt: llmPrompt,
  parseCaption: parseCaption,
  validText: validText,
  validKw: validKw,
  fromDescription: fromDescription,
  load: load,
  ageWord: ageWord,
  block: block,
  selectPhoto: selectPhoto
};
