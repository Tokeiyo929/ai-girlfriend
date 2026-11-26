"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他回来。

// 归来词：他做完事回到聊天里
const BACK_RE = /(回来了|回来啦|下班了|到家了|刚到家|忙完了|忙好了|干完了|搞完了回来了|回来了呀)/;

// 否定排除：还没回/气话/在路上
const NOT_RE = /(还没|等会|马上回|没到家|没下班|没忙完|别回来)/;

// 单条文本是不是归来信号
function backHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!BACK_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const backCount = createRecentCounter(backHit);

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
  BACK_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  backHit,
  backCount,
  note
};
