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

// 拨出前先收她的来电浮条（v1.623.0，微信来电浮层模态 同构）：来电浮条是页面内组件
// 非模态——她来电振铃中他仍可 ⊕语音/⊕视频/资料页拨出第二通（双发起竞争）：两通同时
// 挂着（她的浮条+他的拨出），30s 超时 callinMiss 在通话进行中把「未接听」灰字落进账本，
// 与挂断落账的通话时长同页自相矛盾——正通着话的两人账里躺着「未接听」。微信同构：来
// 电浮层是模态的，拨出前必须先处理她的来电——拨出=没接，按拒接同口径 callinDecline
// 收走（停铃/清 30s 超时/收浮条/落「未接听」灰字），账本读作「她的未接来电行 + 他随后
// 拨出的通话记录」两条并存，微信通话列表同构。栈内找到挂浮条的聊天实例就地调它的
// callinDecline（接听/拒接同款页面方法原链，零新机制）；没有浮条返回 false 调用方照走
//（单实例旧世界/离线测试宿主空栈恒 false 零行为变化）。
function declineRinging() {
  const pages = pageStack();
  for (let i = pages.length - 1; i >= 0; i--) {
    const p = pages[i];
    if (p.route === "pages/chat/chat" && !p.unloaded && p.data && p.data.callin && p.data.callin.open &&
        typeof p.callinDecline === "function") {
      p.callinDecline();
      return true;
    }
  }
  return false;
}

module.exports = { findCall, backToCall, declineRinging };
