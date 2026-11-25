"use strict";

// 他的忙线（v1.33.0，无状态纯判定）：他明说了「加班/出差/赶项目/考试周」——她
// 体谅收敛，而不是照常追问、抛问题、发长篇。与 will.js（v1.28.0）正交：will 是
// 事后推断（他回得敷衍→兴致低），busy 是事前声明（他明说了在忙正事）——敷衍可能
// 是忙也可能是没兴致，但「他说了他在忙」是确定事实，不需要猜。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户声明忙碌→agent 行为
// 收敛」零实现（各家都没有 user 侧状态建模；MaiBot willingness 是回复侧概率层）。
// 落成纯软提示（同 rhythm 先例：忙线没有必须关闭的主动行为——翻梗/回指照片不尴尬，
// 追问类用确定性指令管够，不进互斥链）：最近 3 条他的消息（12h 内）里命中忙线词的
// 条数分级——1 次=轻轻关心一句（「辛苦了」级别的分寸），≥2 次=明显在赶工（回复别
// 长篇大论、别抛新问题等他回）。否定句（不加班/不用加班/不忙）整条排除，宁缺毋滥。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 忙线词：高置信的正事信号（加班/出差/开会/赶工/冲刺/考试季）。裸「忙」太宽不收
// （「我不忙」也含忙字），收「忙疯了/忙死了」这类加强式。
const BUSY_RE = /(加班|出差|开会|赶项目|冲刺|忙疯|忙死|忙炸|连轴转|赶方案|赶稿|改bug|改Bug|忙不过来|期末|考试周|通宵)/;

// 否定排除：这些出现的消息不算忙线（他不忙，甚至是在报平安）
const NOT_RE = /(不加班|没加班|没在加班|不用加班|不用出差|不开会|不忙|不累|不用赶|不想加)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 tact/will/repair/jealousy 同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是忙线声明
function busyHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!BUSY_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 忙线窗口：返回最近 3 条他的消息（12h 内）里命中忙线词的条数（0=没在忙）
function busyCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (busyHit(m.content)) n += 1;
  }
  return n;
}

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
  BUSY_RE: BUSY_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  busyHit: busyHit,
  busyCount: busyCount,
  note: note
};
