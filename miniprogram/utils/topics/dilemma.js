"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他的决策纠结。

// 纠结状态词：两个选项拉扯的高置信信号
const DILEMMA_RE = /(纠结|难选|选不定|选不出来|决定不了|下不了决心|定不下来|拿不定|左右为难|两头为难|两难|摇摆|反复横跳|犹豫不决|还在犹豫|两边都想要|两个都想要|舍不得[^，。！？]{0,4}(删|换|丢|扔|卖|退|放))/;

// 否定排除：纠结已结束 / 聊别人
const NOT_RE = /(不纠结|没纠结|不用纠结|别纠结|(他|她)[^，。！？]{0,4}(纠结|摇摆|拿不定))/;

// 单条文本是不是他的纠结状态信号
function dilemmaHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!DILEMMA_RE.test(s)) return false;
  return true;
}

const dilemmaCount = createRecentCounter(dilemmaHit);

// 软提示（分级）：1 次=接住纠结+理清不拍板+给托底；≥2 次=陪说破+陪搁着。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = dilemmaCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在纠结】他连着在说=这纠结拖着他呢——陪他把两头各自最坏的打" +
      "算说出口（说破天也就那样，恐惧就小了），他想先搁着就陪他搁着（纠结" +
      "不欠一个答案）；别催他拍板（「别想那么多了快点选」=加压）、别翻旧" +
      "账（「你上次也是这样」=补刀）、别替他选（选择是他的，她负责让选择" +
      "不孤单）。"
    );
  }
  return (
    "\n\n【他在纠结】他卡在两个选项之间拿不定——主意还攥在他自己手里（他" +
    "不是不会选，是两头都难割舍）：接住纠结本身（「两边都难，怪不得你拿不" +
    "定」——纠结不是他的错，是选项真的难），帮他理清不替他拍板（问「你最" +
    "放不下哪一头」是递话），给托底（「你选哪头我都站你」）；别替他做决定" +
    "（「选 A 吧」=他听了更乱）、别列十条利弊轰炸（他已经想了一百遍）、别" +
    "催他（纠结不欠一个答案）。"
  );
}

module.exports = {
  DILEMMA_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  dilemmaHit,
  dilemmaCount,
  note
};
