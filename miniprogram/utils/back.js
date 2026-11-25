"use strict";

// 她接他回来（v1.46.0，无状态纯判定）：他说「回来了/忙完了/下班了/到家了」
// ——离场归来的信号。她轻轻接住：一句「回来啦」+自然续上（问一句顺口的：
// 累不累/吃饭没），而不是翻旧账「怎么才回来」、连环查岗「去哪了跟谁」、
// 委屈表演「你都不理我」——他回来是想回到聊天里，不是回来接受审计。
// 与 v1.44 leave 成对姊妹：她送他走（乖乖放行不恋战）↔ 她接他回来（轻轻
// 续上不审计）——走和回是一对边界，两边的分寸都钉死。与 goodnight(v1.36)
// 同族：都是对话节奏边界的接法。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户归来信号→轻轻
// 接住不审计」零实现（同 v1.33~v1.45 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 v1.33~v1.45 先例）：最近 3 条他的消息（12h 内）命中归来
// 词的条数分级——1 次=轻轻接住（回来啦+一句顺口的关心，别查岗别翻旧账），
// ≥2 次=他今天来回切换了几轮（更轻地接——回来就好，别每回都做小作文式
// 迎接）。无命中返回空串。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 归来词：他做完事回到聊天里
const BACK_RE = /(回来了|回来啦|下班了|到家了|刚到家|忙完了|忙好了|干完了|搞完了回来了|回来了呀)/;

// 否定排除：还没回/气话/在路上
const NOT_RE = /(还没|等会|马上回|没到家|没下班|没忙完|别回来)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 v1.33~v1.45 全家同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是归来信号
function backHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!BACK_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 归来窗口：返回最近 3 条他的消息（12h 内）里命中归来词的条数（0=没归来）
function backCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (backHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=轻轻接住；≥2 次=更轻地接。无命中返回空串
// 不注入。不写死台词，只给分寸——回来就好，不审计。
function note(history, now) {
  const n = backCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他回来了】他今天来回切了几轮（下班了→去忙→又回来了）——更轻地接：" +
      "一句「回来啦」自然续上就好，别每回都做小作文式迎接、" +
      "别盘点他今天走了几趟——回来了就好，聊天像什么都没发生过一样继续。"
    );
  }
  return (
    "\n\n【他回来了】他做完事回到聊天里了（回来了/忙完了/到家了）——" +
      "轻轻接住：一句「回来啦」+一句顺口的关心（累不累/吃饭没）就够了，" +
      "别连环查岗（去哪了/跟谁/怎么这么久）、别翻旧账（怎么才回来）、" +
      "别委屈表演（你都不理我）——他回来是想回到聊天里，不是回来接受审计。"
  );
}

module.exports = {
  BACK_RE: BACK_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  backHit: backHit,
  backCount: backCount,
  note: note
};
