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

// 交接回聊天页（v1.603.0，栈深自适应；v1.606.0 倒序找顶）：交接键的消费方是聊天页
// onShow，返回路径必须落到它。delta-2 硬编码（v1.188.0 search jumpBack / v1.602.0
// favorites resend 同款三段式）只盖栈深 ≤3——朋友圈中转的深栈（chat→profile→moments→
// profile→search/favorites，深度 5，朋友圈相册点她头像再进资料页是微信同款路径）delta 2
// 落在 moments，键又挂回箱里等下次 onShow，v1.602.0 fr.return 同族深栈残留。getCurrentPages
// 找到聊天页下标反推 delta，任意深度直达（中间页随弹随卸，状态都在 store 不丢）；栈里没有
// 聊天页（理论边界）退回逐层弹+redirectTo 兜底（profile.js:157 同款尾）。
// v1.606.0 扫描方向收口：从栈顶往下找**最近的**聊天页（callBridge.findCall 同款倒序）——
// 收起悬浮双实例栈（v1.512.0，chat(1)→call(2)→chat(3) 压顶）里从 chat(3) 进搜索/收藏再
// 交接，正序 findIndex 会跳过压顶实例直奔沉底 chat(1)，delta 3 把活着的 call(2) 一起弹穿
// （call 页 onUnload=hangup(true)：她话说到一半被静默挂断，微信通话是系统级小窗、离开会话
// 去搜索不会挂断的同构破）；倒序落 chat(3) 只弹搜索页，通话尾随存活，交接键由他正在用的
// 实例 onShow 消费。单实例栈倒序=正序（栈里只有一个聊天页），零行为变化。
function backToChat() {
  const pages = getCurrentPages();
  let idx = -1;
  for (let i = pages.length - 1; i >= 0; i--) {
    if (pages[i] && pages[i].route === "pages/chat/chat") { idx = i; break; }
  }
  const delta = idx >= 0 ? pages.length - 1 - idx : 0;
  if (delta >= 1) {
    wx.navigateBack({ delta, fail: () => wx.redirectTo({ url: "/pages/chat/chat" }) });
  } else {
    wx.navigateBack({ fail: () => wx.redirectTo({ url: "/pages/chat/chat" }) });
  }
}

module.exports = { take, put, backToChat };
