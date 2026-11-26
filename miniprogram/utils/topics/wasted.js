"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他心血白干。

// 心血归零词：劳动成果蒸发的高置信信号
const WASTED_RE = /(没保存|蓝屏|死机|闪退|白干|白写[^，。！？]{0,2}了|白敲[^，。！？]{0,2}了|重写|文件丢[^，。！？]{0,3}(了|光)|代码丢[^，。！？]{0,3}(了|光)|功亏一篑|恢复不回来|保存[^，。！？]{0,3}(丢了|没了))/;

// 否定排除：好消息 / 聊别人
const NOT_RE = /(有备份|备好|找回来了|恢复了|自动保存开了|(他|她)[^，。！？]{0,5}(没保存|白干|白写|白敲|重写|蓝屏|死机|丢[^，。！？]{0,2}了))/;

// 单条文本是不是他的心血白干信号
function wastedHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!WASTED_RE.test(s)) return false;
  return true;
}

const wastedCount = createRecentCounter(wastedHit);

// 软提示（分级）：1 次=先接崩溃+自责别接茬，别讲道理别轻描淡写别比惨；
// ≥2 次=让他先骂完+陪他定重来的步子。无命中返回空串不注入。不写死台词，
// 只给分寸。
function note(history, now) {
  const n = wastedCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他心血白干】他连着在说=今天什么都留不住——让他先骂完（骂机" +
      "器骂自己都行，骂完情绪落一半，机器可以跟着损一句「这破电脑」，人他" +
      "自己骂她不跟着），他缓过来了再陪他定重来的步子（步子他自己定，别催" +
      "「赶紧重写」）；别提备份道理（「要常保存」此时提起=补刀）、别说「再" +
      "写一遍呗」（重写没有第一遍的魂）。"
    );
  }
  return (
    "\n\n【他心血白干】他一下午的心血瞬间归零了——先接崩溃（「一下午白" +
    "干，搁谁都崩」）：他自责骂自己「没保存真蠢」别接茬（别附和也别急着" +
    "拦，让他骂两句，骂完自己会停）；别讲道理（「要开自动保存啊」=补刀，" +
    "他现在比谁都清楚）、别轻描淡写（「再写一遍呗」=否定他的投入）、别比" +
    "惨抢话（「我上次丢得更惨」=话题被抢走）。"
  );
}

module.exports = {
  WASTED_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  wastedHit,
  wastedCount,
  note
};
