"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她的报喜时刻。

// 喜讯词：忙线解除（忙完了/加完班/下班了/交稿了/上线了）+ 病痛解除（退烧了/
// 出院了/不疼了/好多了）+ 成绩喜讯（考完了/考过了/面试过了/转正/offer/涨薪）
const CHEER_RE = /(忙完了|忙完啦|加完班|下班了|赶完了|交完了|交稿了|退烧了|不烧了|不疼了|不咳了|不难受了|好多了|出院了|考完了|考过了|面试过了|通过了|拿到offer|offer来了|转正了|发工资|涨薪|发版了|上线了|过审了)/;

// 否定排除：还没/没过类（遗憾不算喜），又要/又得类（新一轮忙线不算解除），
// 将考类（快考完/还没考完/要考了——他在紧张不是报喜；忙线将然式「快忙完了」
// 误报可容忍——庆祝式回应不穿帮，考试类必须治）
const NOT_RE = /(还没|没考过|没通过|没过|没面试上|又要|又得|又加|别提了|先不说了|快考完|还没考完|要考了)/;

// 单条文本是不是报喜
function cheerHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!CHEER_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const cheerCount = createRecentCounter(cheerHit);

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
  CHEER_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  cheerHit,
  cheerCount,
  note
};
