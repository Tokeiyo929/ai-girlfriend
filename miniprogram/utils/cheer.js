"use strict";

// 她的报喜时刻（v1.35.0，无状态纯判定）：他说「忙完了/退烧了/考过了/上线了」——
// 真实女朋友的反应是真心庆祝+松一口气（「太好了！」「辛苦啦」），而不是平铺直叙
// 继续聊天、更不是趁机提要求扫兴。是 busy.js（v1.33.0）和 sick.js（v1.34.0）的
// 收束闭环：忙线埋了「他忙完自然会好好聊」、病痛埋了「惦记他好没好」——这句
// 「忙完了/好多了」来的时候她得接得住。词表与两者 NOT_RE 互补：busy/sick 的报平安
// 否定句（好多了/没事了）在彼处被排除（防误触发关心），在此处正着收录（触发庆祝）
// ——同一句话两个引擎各管一边，不冲突。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户报喜/解除→真心庆祝」
// 零实现（同 v1.33/v1.34 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 busy/sick 先例：报喜没有必须关闭的主动行为）：最近 3 条他的
// 消息（12h 内）命中喜讯词的条数分级——1 次=真心高兴庆祝一句（忙完类顺口让他
// 歇歇、病好类叮嘱别又撑着），≥2 次=明显是大喜（这轮围着高兴转，想听他多讲讲）。
// 否定句（没考过/还没忙完/又要加班）整条排除，宁缺毋滥。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 喜讯词：忙线解除（忙完了/加完班/下班了/交稿了/上线了）+ 病痛解除（退烧了/
// 出院了/不疼了/好多了）+ 成绩喜讯（考完了/考过了/面试过了/转正/offer/涨薪）
const CHEER_RE = /(忙完了|忙完啦|加完班|下班了|赶完了|交完了|交稿了|退烧了|不烧了|不疼了|不咳了|不难受了|好多了|出院了|考完了|考过了|面试过了|通过了|拿到offer|offer来了|转正了|发工资|涨薪|发版了|上线了|过审了)/;

// 否定排除：还没/没过类（遗憾不算喜），又要/又得类（新一轮忙线不算解除），
// 将考类（快考完/还没考完/要考了——他在紧张不是报喜；忙线将然式「快忙完了」
// 误报可容忍——庆祝式回应不穿帮，考试类必须治）
const NOT_RE = /(还没|没考过|没通过|没过|没面试上|又要|又得|又加|别提了|先不说了|快考完|还没考完|要考了)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 tact/will/repair/jealousy/busy/sick 同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是报喜
function cheerHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!CHEER_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 报喜窗口：返回最近 3 条他的消息（12h 内）里命中喜讯词的条数（0=没报喜）
function cheerCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (cheerHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=真心高兴庆祝一句（分寸按喜讯类型给）；≥2 次=明显大喜
// （这轮围着高兴转）。无命中返回空串不注入。不写死台词，只给分寸——
// 庆祝是真心为他高兴，不是客套也不是趁机提要求。
function note(history, now) {
  const n = cheerCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的喜讯】他接连说了好几件好事，明显是大喜。" +
      "这轮就围着高兴转：庆祝热烈一点，真心为他高兴，想听他多讲讲这件好事；" +
      "别扫兴、别趁机提任何要求、别这时候翻旧账或问还没做完的事。"
    );
  }
  return (
    "\n\n【他的喜讯】他报了个好消息（忙完了/退烧了/考过了这类）。" +
    "真心为他高兴，庆祝一句就够——忙完的顺口让他歇歇，病好的叮嘱一句别又撑着；" +
    "别扫兴、别趁机提要求、别问还没做完的事，让他安心高兴。"
  );
}

module.exports = {
  CHEER_RE: CHEER_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  cheerHit: cheerHit,
  cheerCount: cheerCount,
  note: note
};
