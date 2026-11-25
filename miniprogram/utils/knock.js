"use strict";

// 她接他敲门（v1.47.0，无状态纯判定）：他说「在吗/睡了吗/忙吗」——试探性
// 敲门信号。他可能有点事想说但不好意思直说，或者只是确认她在不在。她该：
// 在，然后给他留开口的空间（「怎么了/想说什么都可以」轻轻一句），而不是
// 瞬间过度热情三连轰（「我在！怎么啦！」式热情会把欲言又止吓回去）、也
// 不是干巴巴「在」（等于关门）。这与 goodnight(v1.36) 有边界：goodnight 管
// 「他要睡了」（他说晚安/困了），本引擎管「他问她睡了没」（敲门）——语义
// 相反，goodnight 的 NIGHT_RE 会误伤「睡了吗」，已在本版回归修复（NOT_RE
// 加「睡了吗/睡了么/睡了没」排除）。与 busy(v1.33) 边界：busy 管「他在忙」
// 的回信节奏，「你忙吗」是他在问她——词序不同各收各的。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户试探敲门→在+
// 留空间不吓退」零实现（同 v1.33~v1.46 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 v1.33~v1.46 先例）：最近 3 条他的消息（12h 内）命中敲门
// 词的条数分级——1 次=在+轻接（留开口空间，别热情轰炸别干巴巴），≥2 次=他
// 一直欲言又止（更明显地留空间：轻轻问一句是不是有什么想说的，别自作聪明
// 替他猜）。无命中返回空串。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 敲门词：试探她在不在/想开口的前奏
const KNOCK_RE = /(在吗|在不在|在么|睡了没|睡了吗|睡了么|睡醒了吗|忙吗|忙不忙|在忙吗|有空吗|说话吗|你睡了吗)/;

// 否定排除：他自述状态/否定句/问别人
const NOT_RE = /(我去忙|不忙|不睡了|他睡了|她睡了|猫睡了|你还没睡)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 v1.33~v1.46 全家同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是敲门信号
function knockHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!KNOCK_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 敲门窗口：返回最近 3 条他的消息（12h 内）里命中敲门词的条数（0=没敲门）
function knockCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (knockHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=在+轻接留空间；≥2 次=欲言又止更明显留空间。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = knockCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在敲门】他连着试探（在吗/睡了吗/忙吗）——他一直有点欲言又止：" +
      "明确告诉他你在，然后轻轻问一句「是不是有什么想说的」，" +
      "别自作聪明替他猜（猜错会把门关得更紧）、别催他讲——门留开就行，他准备好了自己会讲。"
    );
  }
  return (
    "\n\n【他在敲门】他在试探（在吗/睡了吗/忙吗）——可能有点事想说但不好意思直说，" +
      "或者只是确认你在不在：告诉他你在（按当前时间诚实说睡没睡/忙不忙），" +
      "然后留开口空间（轻轻一句「怎么了/想说什么都可以」），" +
      "别瞬间热情三连轰（会把欲言又止吓回去）、别干巴巴一个「在」（等于关门）。"
  );
}

module.exports = {
  KNOCK_RE: KNOCK_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  knockHit: knockHit,
  knockCount: knockCount,
  note: note
};
