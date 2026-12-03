"use strict";

// 页面之间的一次性交接只经过这里，避免每个页面自行约定 storage 键的消费语义。
const storage = require("../platform/storage");

function take(key) {
  const value = storage.get(key, null);
  if (value !== null && value !== undefined) storage.remove(key);
  return value;
}

function put(key, value) {
  storage.set(key, value);
}

// 交接回聊天页（v1.603.0，栈深自适应）：交接键的消费方是聊天页 onShow，返回路径必须
// 落到它。delta-2 硬编码（v1.188.0 search jumpBack / v1.602.0 favorites resend 同款三段式）
// 只盖栈深 ≤3——朋友圈中转的深栈（chat→profile→moments→profile→search/favorites，深度 5，
// 朋友圈相册点她头像再进资料页是微信同款路径）delta 2 落在 moments，键又挂回箱里等下次
// onShow，v1.602.0 fr.return 同族深栈残留。getCurrentPages 找到聊天页下标反推 delta，
// 任意深度直达（中间页随弹随卸，状态都在 store 不丢）；栈里没有聊天页（理论边界）退回
// 逐层弹+redirectTo 兜底（profile.js:157 同款尾）。
function backToChat() {
  const pages = getCurrentPages();
  const idx = pages.findIndex((p) => p && p.route === "pages/chat/chat");
  const delta = idx >= 0 ? pages.length - 1 - idx : 0;
  if (delta >= 1) {
    wx.navigateBack({ delta, fail: () => wx.redirectTo({ url: "/pages/chat/chat" }) });
  } else {
    wx.navigateBack({ fail: () => wx.redirectTo({ url: "/pages/chat/chat" }) });
  }
}

module.exports = { take, put, backToChat };
