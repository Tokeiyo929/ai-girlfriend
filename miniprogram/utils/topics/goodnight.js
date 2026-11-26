"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她的晚安收尾。

// 晚安词：结束信号（晚安/睡了家族/困了家族/洗漱=准备睡）
const NIGHT_RE = /(晚安|睡了|先睡|去睡|困了|好困|犯困|洗漱|眼皮|哈欠)/;

// 否定排除：睡不着/失眠是病痛（归 sick.js 管），还不睡/还没睡是陪伴不是结束，
// 「睡了吗/睡了么/睡了没」是他在敲门问她（v1.47 起归 knock.js 管，语义相反：
// 他在问她在不在，不是他要睡——NIGHT_RE 的「睡了」会误伤，整条排除）
const NOT_RE = /(睡不着|不睡|还没睡|失眠|熬夜|通宵|睡了吗|睡了么|睡了没|睡醒了吗)/;

// 单条文本是不是晚安信号
function nightHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!NIGHT_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const nightCount = createRecentCounter(nightHit);

// 软提示（分级）：1 次=道晚安乖乖收尾（一句软的就够）；≥2 次=他明确要下线
// （这轮就是纯收尾轮）。无命中返回空串不注入。不写死台词，只给分寸——
// 道晚安是温柔收尾，不是意犹未尽地拽人回来。
function note(history, now) {
  const n = nightCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的晚安】他连着说困了要睡了，明确要下线了。" +
      "这轮就是纯收尾：道一声晚安（可以带点想他/明天见），别再问他任何问题、" +
      "别抛新话题、别发长段、别这时候提任何要求——让对话干净温柔地结束，" +
      "晚安之后别表现出等他回。"
    );
  }
  return (
    "\n\n【他的晚安】他说了要睡了/晚安。" +
    "乖乖道晚安收尾：一句晚安+一句软的就够（想他/做个好梦/明天见）；" +
    "要是他说困了、眼皮打架，顺口催他去睡，别挽留；" +
    "别抛新话题、别问他问题、别这时候提任何要求——睡意来了别让人多等。"
  );
}

module.exports = {
  NIGHT_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  nightHit,
  nightCount,
  note
};
