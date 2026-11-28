"use strict";
const storage = require("../platform/storage");
const http = require("../platform/http");

const config = require("./config"); // v1.422.0 聊天上云：聊天可用判定统一走 config.chatReady

// 她的小日记（v1.5.10，generative_agents reflection lite）：每天第一次打开聊天页时，
// 拿最近几轮对话做一次复盘——LLM 替她写一句今天没说出口的心里话（第一人称、不带数字），
// 存档当天，之后每轮 payload 都带着这句话，让她的语气有一条自己的暗线。
// 与 GA 的 reflection 对齐：记忆 → 洞察；这里把洞察压成一句话。失败当天落空标记
// （不再烧第二次调用），没有兜底文本——没心里话就正常聊，宁缺毋滥。
// 存储：{ date: "YYYY-MM-DD", text: "..." }；text 为空串 = 今天试过但没写成。
// v1.8.0 归档：写成的日记顺手进 aigf_diary_arc（她的朋友圈动态源），只留最近
// 30 条、按日期去重——失败/空的不进档案，朋友圈宁缺毋滥。

const KEY = "aigf_diary";
const ARC_KEY = "aigf_diary_arc";
const ARC_CAP = 30;

function dayKey(now) {
  const d = new Date(now);
  const p = (n) => (n < 10 ? "0" + n : "" + n);
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

function load() {
  try {
    const v = storage.get(KEY);
    return v || null;
  } catch (e) {
    return null;
  }
}

function save(v) {
  try {
    storage.set(KEY, v);
  } catch (e) {}
}

// 归档（朋友圈动态源）：新的成功日记追加进档案，同日期只留一条，超量从头砍
function loadArchive() {
  try {
    const v = storage.get(ARC_KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function archiveOne(date, text) {
  if (!text) return;
  const arc = loadArchive().filter((d) => d.date !== date);
  arc.push({ date: date, text: text });
  while (arc.length > ARC_CAP) arc.shift();
  try {
    storage.set(ARC_KEY, arc);
  } catch (e) {}
}

// 复盘素材：最近几轮对话（带角色），失败/空的占位不进
function exchangeOf(messages) {
  const usable = (messages || []).filter((m) => m && !m.failed && m.content).slice(-8);
  return usable.map((m) => (m.role === "user" ? "他：" : "小雅：") + m.content).join("\n");
}

function llmPrompt(exchange) {
  return [
    "下面是你和小强的最近几轮聊天。你是小雅。",
    "替你写一句今天没说出口的心里话：第一人称，一句话，二十个字以内，",
    "要有真实的小情绪或小念头（像「今天话没说完，有点意犹未尽」），别总结聊天内容，别出现数字。",
    "只输出这一句话，别的不要。",
    "",
    exchange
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
        temperature: 0.8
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

// 校验：剥引号，4~60 字，不带数字（prompt 卫生）；不合格返回 null
function validDiary(text) {
  const t = String(text || "").trim().replace(/^["'「『]|["'」』]$/g, "").trim();
  return t && t.length >= 4 && t.length <= 60 && !/\d/.test(t) ? t : null;
}

// 当天没写过就复盘一次；成败都落库（败落空串当天不再试）。永不抛错。
async function refresh(settings, messages, now) {
  const now0 = now || Date.now();
  const cur = load();
  if (cur && cur.date === dayKey(now0)) return false; // 今天写过（含空标记）→ 不再来
  if (!config.chatReady(settings)) return false;
  const exchange = exchangeOf(messages);
  if (!exchange) return false; // 没话可复盘
  let text = null;
  try {
    const raw = await llmAsk(settings, llmPrompt(exchange));
    text = validDiary(raw);
  } catch (e) {
    text = null;
  }
  save({ date: dayKey(now0), text: text || "" });
  if (text) archiveOne(dayKey(now0), text); // 写成才进朋友圈档案
  return true;
}

// 注入块：当天有心里话才注入；没有返回空串。
function block(now) {
  const now0 = now || Date.now();
  const v = load();
  if (!v || v.date !== dayKey(now0) || !v.text) return "";
  return (
    "\n\n【你今天的心里话】今天你心里一直有点想：「" + v.text + "」。这是你自己没说出口的念头，" +
    "聊天时可以自然带出来，别当成任务汇报，也别把这句话原样念给他。"
  );
}

// 自省块（v1.339.0，GA reflection 自传同构）：diary 是日粒度（今天一句），真人还会
// 自己总结「最近这段时间的我」。零新增 LLM——日记档案就是现成的自传原料：排除今天
// （block 已注入今天）取最近 5 条各截 40 字，聚合给 LLM 自己看走向；档案不足 3 条
// 不构成走向，宁缺毋滥。与朋友圈档案同源，互不写坏。
function reflectBlock(now) {
  const now0 = now || Date.now();
  const today = dayKey(now0);
  const arc = loadArchive().filter((d) => d && d.date !== today && d.text);
  if (arc.length < 3) return "";
  const lines = arc.slice(-5).map((d) => "- " + d.text.slice(0, 40));
  return (
    "\n\n【你最近几天】你这几天没说出口的心里话连起来看：\n" + lines.join("\n") +
    "\n这是你自己最近几天的内心走向，聊天时若自然相关可带一句「最近」的总感受，别逐条复述。"
  );
}

module.exports = {
  KEY: KEY,
  ARC_KEY: ARC_KEY,
  ARC_CAP: ARC_CAP,
  dayKey: dayKey,
  load: load,
  loadArchive: loadArchive,
  archiveOne: archiveOne,
  exchangeOf: exchangeOf,
  llmPrompt: llmPrompt,
  validDiary: validDiary,
  refresh: refresh,
  block: block,
  reflectBlock: reflectBlock
};
