"use strict";

// 聊天上下文取最近三条有效用户文本。
const WINDOW_MSGS = 3;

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

module.exports = { recentUserMessages };
