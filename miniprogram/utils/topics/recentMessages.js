"use strict";

// 话题规则共用的窗口。先取最近三条有效用户文本，再对这三条判断时效。
const WINDOW_MSGS = 3;
const WINDOW_MS = 12 * 3600 * 1000;

function isUserText(message) {
  return message && message.role === "user" && message.content && !message.failed;
}

// 返回按时间线原顺序排列的消息。调用方只读，已筛好的短窗口可直接复用。
function recentUserMessages(history) {
  const messages = history || [];
  if (messages.length <= WINDOW_MSGS && messages.findIndex((m) => !isUserText(m)) === -1) return messages;

  const recent = [];
  for (let i = messages.length - 1; i >= 0 && recent.length < WINDOW_MSGS; i -= 1) {
    const message = messages[i];
    if (isUserText(message)) recent.push(message);
  }
  return recent.reverse();
}

function createRecentCounter(hit) {
  return function count(history, now) {
    const now0 = now || Date.now();
    const recent = recentUserMessages(history);
    let matches = 0;
    for (const message of recent) {
      if (!message.ts || now0 - message.ts > WINDOW_MS) continue;
      if (hit(message.content)) matches += 1;
    }
    return matches;
  };
}

module.exports = { WINDOW_MSGS, WINDOW_MS, recentUserMessages, createRecentCounter };
