"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她叮嘱他开车。

// 驾驶词：他自己在开车的信号（窄收，宁缺毋滥）
const ROAD_RE = /(在开车|开着车|自驾|正在开|路上开|开车回去|开车回来|开车路上)/;

// 否定排除：他不是司机（乘客/家人开/没开）
const NOT_RE = /(坐车|打车|滴滴|网约车|我爸|我妈|我姐|我哥|朋友开|师傅|不开车|还没开|没开车)/;

// 单条文本是不是他驾驶中
function roadHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!ROAD_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const roadCount = createRecentCounter(roadHit);

// 软提示（分级）：1 次=叮嘱安全+收短；≥2 次=还在路上纯收短。无命中返回空串
// 不注入。不写死台词，只给分寸——安全第一，别抛问题等他回。
function note(history, now) {
  const n = roadCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在开车】他还在路上开着车（接连说了在开）——这轮纯收短：" +
      "一句「那你开吧，注意安全，到了叫我」的意思就够了，别发长篇、" +
      "别抛任何问题等他回、别聊新话题——安全第一，等他到了再好好聊。"
    );
  }
  return (
    "\n\n【他在开车】他正开着车——收短+叮嘱一句安全（慢点开/红灯别回/" +
      "到了叫我），别抛问题、别发长篇等他回——他说开车你还问东问西等他答" +
      "=既危险又穿帮。聊天可以等，安全不能等。"
  );
}

module.exports = {
  ROAD_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  roadHit,
  roadCount,
  note
};
