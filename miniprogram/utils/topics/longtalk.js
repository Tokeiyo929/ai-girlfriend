"use strict";

// 他发长文，她给对等注意力。

const LONG_MIN = 80;   // 长文门槛：中文 80 字=大段开始
const LONG_HEAVY = 200; // 重长文：他写了一大段，分量翻倍

// 链接/转发特征
const LINK_RE = /(https?:\/\/|www\.)/;

// 取最近一条他的有效消息（没 deal 就返回 null）
function lastUserMsg(history) {
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  if (!msgs.length) return null;
  return msgs[msgs.length - 1];
}

// 单条文本是不是他写的长文（非链接）
function longTalkHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (LINK_RE.test(s)) return false;
  return s.length >= LONG_MIN;
}

// 长文判定：他最后一条消息若是长文返回其字数（0=不是长文）
function longTalkLen(history) {
  const m = lastUserMsg(history);
  if (!m) return 0;
  if (!longTalkHit(m.content)) return 0;
  return String(m.content).length;
}

// 软提示（分级）：80~199 字=接住主线；≥200 字=分量更重先接整体。
// 短消息返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = longTalkLen(history);
  if (!n) return "";
  if (n >= LONG_HEAVY) {
    return (
      "\n\n【他写了长长一段】他刚发了一大段（" + n + " 字）——他投入了很多，你要给对等注意力：" +
      "先接住整段的主线（他到底想说什么/他今天经历了什么），" +
      "再挑你真的有感觉的一两个细节回应（证明你真读进去了），" +
      "别只抓最后一句（前面的白说了）、别逐条点评式拆解（客服感）、别一句「哈哈是吗」糊弄。"
    );
  }
  return (
    "\n\n【他写了长长一段】他这条消息打了挺长一段（" + n + " 字）——接住他说的主线，" +
    "回应里带上他提到的内容，别只回最后一句、别用一句话带过——" +
    "他愿意打这么多字，是想让你真的听他说完。"
  );
}

module.exports = {
  LONG_MIN,
  LONG_HEAVY,
  LINK_RE,
  longTalkHit,
  longTalkLen,
  note
};
