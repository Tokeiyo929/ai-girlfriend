"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 他的忙线。

// 忙线词：高置信的正事信号（加班/出差/开会/赶工/冲刺/考试季）。裸「忙」太宽不收
// （「我不忙」也含忙字），收「忙疯了/忙死了」这类加强式。
// 「开会」防「开会员」子串误伤（开会员≠开会）
const BUSY_RE = /(加班|出差|开(?!会员)会|赶项目|冲刺|忙疯|忙死|忙炸|连轴转|赶方案|赶稿|改bug|改Bug|忙不过来|期末|考试周|通宵)/;

// 否定排除：这些出现的消息不算忙线（他不忙，甚至是在报平安）
const NOT_RE = /(不加班|没加班|没在加班|不用加班|不用出差|不开会|不忙|不累|不用赶|不想加)/;

// 单条文本是不是忙线声明
function busyHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!BUSY_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const busyCount = createRecentCounter(busyHit);

// 软提示（分级）：1 次=轻轻关心（心疼一句就够）；≥2 次=明显赶工（别长篇别抛问题）。
// 无命中返回空串不注入。不写死台词，只给分寸——体谅是心疼不是说教。
function note(history, now) {
  const n = busyCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的忙线】他这阵子反复在忙（加班/赶项目这类），明显在赶工。" +
      "这轮回得轻巧自然就好，别发长篇大论、别抛新问题等他回、别催他办任何事；" +
      "他回慢了回短了都正常，别表现出等待感。可以心疼一句，让他忙完记得休息。"
    );
  }
  return (
    "\n\n【他的忙线】他刚说了自己在忙（加班/出差/开会这类正事）。" +
    "轻轻关心一句就够了（比如心疼他辛苦），别追问细节、别问「还要忙多久」、" +
    "别这轮顺便求他办什么事——他忙完自然会好好聊。"
  );
}

module.exports = {
  BUSY_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  busyHit,
  busyCount,
  note
};
