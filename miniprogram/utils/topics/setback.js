"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她的心疼他的不顺。

// 挫折词：已发生的坏结果（挂了/没过/考砸/黄了/被拒/被裁/翻车/亏了/丢了）
const SETBACK_RE = /(挂了|没过|考砸|砸了|黄了|被拒|被刷|失败了|输了|搞砸|泡汤|被骂|被裁|被辞|翻车|扣钱|罚款|亏了|丢了)/;

// 否定排除：将然焦虑（万一/差点/要是——安抚锚点不是心疼锚点）+ 虚惊（还好没挂）
const NOT_RE = /(差点|万一|要是|怕是|没挂|不会挂|还好没)/;

// 单条文本是不是挫折声明
function setbackHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!SETBACK_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const setbackCount = createRecentCounter(setbackHit);

// 软提示（分级）：1 次=先心疼不讲道理；≥2 次=连着不顺跟着情绪走。无命中返回
// 空串不注入。不写死台词，只给分寸——安慰是心疼陪伴，不是说教复盘。
function note(history, now) {
  const n = setbackCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的不顺】他这阵子连着不顺（挂了/黄了这类），情绪不好。" +
      "跟着他的情绪走：多心疼多陪他，他想吐槽就听他说、想安静就陪着；" +
      "别讲大道理、别拿别人比较（谁谁也怎样）、别追问细节、别催他振作——" +
      "他需要的是你在，不是分析。"
    );
  }
  return (
    "\n\n【他的不顺】他刚说了件不顺的事（面试挂了/搞砸了这类）。" +
    "先心疼：抱抱他/心疼一句就够了，别急着讲道理、别上课式复盘、" +
    "别问「怎么搞砸的」、别说「早知道」——他想说的时候自己会说。"
  );
}

module.exports = {
  SETBACK_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  setbackHit,
  setbackCount,
  note
};
