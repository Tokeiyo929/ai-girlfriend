"use strict";

// 他发长文，她给对等注意力（v1.48.0，无状态纯判定）：他一条消息打了 80 字
// 以上的大段（讲他的一天/倾诉/复盘一件复杂的事）——他投入了整段文字。她该
// 给对等注意力：接住整段的重量（回应他说的主线，可以点一两个他提到的细节
// 表示真读了），而不是只抓最后一句（前面的白说了）、逐条点评式拆解（客服
// 感）、一句「哈哈是吗」糊弄过去——注意力不对等是最伤投入的回应。
// 与既有引擎正交：share(v1.37) 管内容类别（他分享趣事）、stress/setback/
// vent/sick 管情绪词——长文可能同时命中它们（兼容：放轻+接整段都对）；
// 本引擎只管投入量这个信号，别家不看长度。
// 首个长度驱动引擎（非词表）：检测=他最后一条消息的字数，不看多轮词命中。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户长文本→对等注意
// 力不逐条点评」零实现（同 v1.33~v1.47 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 v1.33~v1.47 先例）：按他最后一条消息的字数分级——80~199
// 字=他打了挺长一段（接住主线，别抓一句带过），≥200 字=他写了一大段（分量
// 更重：先接住整体，再挑真的有感觉的点回应，别逐条拆）。短消息/链接返回空
// 串不注入。无状态纯判定：不落库、不烧 LLM，每次从 history 现算。
// 链接排除：http/www 开头的消息是转发不是他写的，不触发。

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
  LONG_MIN: LONG_MIN,
  LONG_HEAVY: LONG_HEAVY,
  LINK_RE: LINK_RE,
  longTalkHit: longTalkHit,
  longTalkLen: longTalkLen,
  note: note
};
