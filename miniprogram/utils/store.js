// 聊天记录持久化（本地 storage）。

const HISTORY_KEY = "aigf_history";
const MAX_KEEP = 500;

function loadHistory() {
  return wx.getStorageSync(HISTORY_KEY) || [];
}

// 只存有内容的消息；失败/空的 AI 占位不进账本。
function saveHistory(messages) {
  const keep = (messages || []).filter((m) => m && m.content).slice(-MAX_KEEP);
  try {
    wx.setStorageSync(HISTORY_KEY, keep);
  } catch (e) {
    // storage 满/异常时静默，不影响聊天
  }
}

function clearHistory() {
  wx.removeStorageSync(HISTORY_KEY);
}

module.exports = { loadHistory, saveHistory, clearHistory };
