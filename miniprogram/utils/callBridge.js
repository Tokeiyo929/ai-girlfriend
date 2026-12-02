// 通话桥（v1.512.0，微信 通话中切回聊天页顶部绿条 同构）：通话页收起后在聊天页栈上再
// 开一个聊天实例压顶，通话页全须尾随存活（时钟/录音/TTS/流式都继续跑）；这里只做栈内
// 找通话页实例与「回到通话」两件小事，挂断/交接链零改（挂断只发生在通话页自己可见时）。
// getCurrentPages 只在真机/开发者工具存在，离线测试宿主没有——守卫降级为空栈（找不
// 到=不亮条不拦截，原入口照走）。
function pageStack() {
  return typeof getCurrentPages === "function" ? getCurrentPages() : [];
}

function findCall() {
  const pages = pageStack();
  for (let i = pages.length - 1; i >= 0; i--) {
    if (pages[i].route === "pages/call/call" && !pages[i].destroyed) return pages[i];
  }
  return null;
}

// 回到通话：把通话页之上的页面全弹掉（含当前浮条所在的聊天实例），通话页回到栈顶。
// 没有活着的通话页返回 false（调用方继续走原入口）；有则 navigateBack 完事。
function backToCall() {
  const pages = pageStack();
  let idx = -1;
  for (let i = pages.length - 1; i >= 0; i--) {
    if (pages[i].route === "pages/call/call" && !pages[i].destroyed) { idx = i; break; }
  }
  if (idx < 0) return false;
  const delta = pages.length - 1 - idx;
  if (delta > 0) wx.navigateBack({ delta, fail() {} });
  return true;
}

module.exports = { findCall, backToCall };
