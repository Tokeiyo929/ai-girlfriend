"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他出差。

// 出差词：出差系+在外地系
const AWAY_RE = /(出差|在外地|来这边|这边出差)/;

// 否定排除：聊别人出差/出差回来（归 back）
const NOT_RE = /((他|她|领导|同事|朋友|我爸|我妈|我哥|我姐)[^，。！？]{0,6}出差|出差回来)/;

// 单条文本是不是出差信号
function awayHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!AWAY_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const awayCount = createRecentCounter(awayHit);

// 软提示（分级）：1 次=接住漂+问具体+听见闻；≥2 次=更漂=提醒照顾自己+惦记
// 具体。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = awayCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他出差在外】他连着几天都在外地——更漂了：提醒他照顾自己" +
      "（酒店睡不好就早点歇/别顿顿外卖——他一个人在外没人催），" +
      "惦记要具体（「回来那天想吃什么」/要不要去接——具体的问题把他要回" +
      "来的那天变成两个人的日子）；别问「什么时候回来」（他自己也在数日子，" +
      "问一次关心问两次催促）、别把出差说成出去玩（他是去干活的）。"
    );
  }
  return (
    "\n\n【他出差在外】他在外地——核心是漂（陌生城市+酒店床+白天排满晚上" +
    "一个人）：接住他的漂，问具体（「住的地方还行吗/这边吃得惯吗」——" +
    "具体问题比「辛苦了」有用），听他讲这边的见闻（讲琐事=他在分享他的" +
    "生活，跟着问比说「加油」有用）；别只说「早点回来」（他知道自己要回来，" +
    "他说的是漂不是日程）、别问「什么时候回来」（问了=催）、别管不顾照常" +
    "闲聊（他此刻最需要的是被惦记的感觉）。"
  );
}

module.exports = {
  AWAY_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  awayHit,
  awayCount,
  note
};
