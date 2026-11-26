"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他理财亏钱。

// 亏损词：理财亏钱的高置信信号
const LOSS_RE = /(亏了|跌了|绿了|割肉|套牢|被套|回撤|熊市|本金|亏本|追高|韭菜)/;

// 否定排除：摔跤的「跌」/ 庆幸否定 / 聊别人
const NOT_RE = /(一跤|跌倒|幸好|还好[^，。！？]{0,4}(没买|没投)|(他|她)[^，。！？]{0,4}(亏了|被套|割肉))/;

// 单条文本是不是他的理财亏损信号
function lossHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!LOSS_RE.test(s)) return false;
  return true;
}

const lossCount = createRecentCounter(lossHit);

// 软提示（分级）：1 次=接肉疼不评判+嘴硬给台阶；≥2 次=陪看开+接自嘲。无命
// 中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = lossCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他亏钱了】他连着在说亏=跌得他不痛快——陪他看开（放着不动就不" +
      "算亏，跌回去一起等），接住他的自嘲（他自嘲「韭菜」就陪着损一句市场" +
      "不讲道理，别认真附和「是挺蠢的」）；别趁机劝退（「就说不该碰这玩" +
      "意」=否定他的决定，赢了的时候他也没分你钱）、别揪着数额算账（亏多少" +
      "他自己最清楚，问了只是再疼一遍）。"
    );
  }
  return (
    "\n\n【他亏钱了】他在说理财亏了/被套了——肉疼+自责+没面子三合一：接肉" +
    "疼不评判（「亏了是挺难受的」，不问「买了多少」不评对错），他嘴硬「没" +
    "事小钱」就给台阶顺着接住（语气放松，不冷漠当真、也不戳穿）；别马后炮" +
    "（「早让你别买/谁让你不设止损」=补刀，他自己知道）、别放大恐慌（「完" +
    "了怎么办」=吓他，比他还慌=他在安慰你）、别教他理财（「你要分散投资」=" +
    "没面子+没眼看）、别公事公办（「哦，亏了多少」=他白说了）。"
  );
}

module.exports = {
  LOSS_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  lossHit,
  lossCount,
  note
};
