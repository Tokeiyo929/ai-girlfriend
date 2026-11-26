// 聊天记录持久化（本地 storage）。

const HISTORY_KEY = "aigf_history";
const MAX_KEEP = 500;
const clearListeners = new Set();

function loadHistory() {
  return wx.getStorageSync(HISTORY_KEY) || [];
}

// 照片即使尚无描述也要保留路径，开屏清理会以账本判断文件是否仍在使用。
function saveHistory(messages) {
  const keep = (messages || [])
    .filter((m) => m && !m.failed && (m.content || (m.role === "user" && m.imgPath)))
    .slice(-MAX_KEEP);
  try {
    wx.setStorageSync(HISTORY_KEY, keep);
  } catch (e) {
    // storage 满/异常时静默，不影响聊天
  }
}

function clearHistory() {
  wx.removeStorageSync(HISTORY_KEY);
  clearListeners.forEach((listener) => listener());
}

function onHistoryCleared(listener) {
  clearListeners.add(listener);
  return () => clearListeners.delete(listener);
}

// ---- 心动相册：照片文件存用户目录，清单存 storage ----

const GALLERY_KEY = "aigf_gallery";

function loadGallery() {
  return wx.getStorageSync(GALLERY_KEY) || [];
}

function saveGallery(list) {
  try {
    wx.setStorageSync(GALLERY_KEY, list);
  } catch (e) {
    // storage 异常静默，照片文件仍在用户目录
  }
}

module.exports = { loadHistory, saveHistory, clearHistory, onHistoryCleared, loadGallery, saveGallery };
