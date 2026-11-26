"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他家里断供。

// 断供词：生活基础设施罢工的高置信信号
const UTIL_RE = /(停电|停水|停气|跳闸|断网|断电|没网了|网断了|水停了|电梯[^，。！？]{0,3}(坏了|停了))/;

// 否定排除：恢复 / 聊别人
const NOT_RE = /(来电了|来水了|修好了|恢复了|可以用了|(他|她)[^，。！？]{0,5}(停电|停水|跳闸|断网|断电))/;

// 单条文本是不是他的断供信号
function utilityHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!UTIL_RE.test(s)) return false;
  return true;
}

const utilityCount = createRecentCounter(utilityHit);

// 软提示（分级）：1 次=先接烦+陪损物业别讲道理别比惨；≥2 次=让他把烦
// 倒完+递实心关心。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = utilityCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他家里断供】他连着在说=今天家里什么都跟他作对——让他把烦倒" +
      "完（她跟着损一句这破物业/这破线路），顺手把实心关心递给他（热着呢" +
      "先照顾自己：买冰的、去外面蹭空调都是他的步子他定）；别催「快报修」、" +
      "别追问「什么时候来电」（他答不上来，问了更烦）。"
    );
  }
  return (
    "\n\n【他家里断供】家里基础设施罢工了——先接烦（「这大夏天停电真的" +
    "会疯」——不评事情大小，热就是热难受就是难受）：陪他损一句物业/供电" +
    "局（环境不是人际，随他骂）；别讲道理（「多喝水/早点睡」=没接住）、" +
    "别比惨（「我们那更频繁」=抢戏）、别轻描淡写（「很快就会来」——他" +
    "热着呢每一分钟都慢）。"
  );
}

module.exports = {
  UTIL_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  utilityHit,
  utilityCount,
  note
};
