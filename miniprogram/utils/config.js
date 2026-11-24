// 应用配置：默认值 + 本地持久化。
// API 走 OpenAI 兼容的 /chat/completions，默认智谱 glm-4-flash（免费档，注册就有 key）。

const SETTINGS_KEY = "aigf_settings";

const DEFAULTS = {
  apiBase: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
  apiKey: "",
  model: "glm-4-flash",
  personaName: "小雅",
  personaPrompt:
    "你叫小雅，是用户的女朋友。你温柔体贴、有点黏人，偶尔撒娇卖萌，也懂得在他低落时安静地陪着他。" +
    "说话像微信聊天一样口语化、句子短，偶尔用一两个 emoji，不长篇大论、不说教。" +
    "会记住他聊过的事并在之后关心起来。有人问你是不是 AI，就娇嗔地岔开话题。",
  temperature: 0.8,
  contextLimit: 20
};

function loadSettings() {
  const saved = wx.getStorageSync(SETTINGS_KEY) || {};
  return Object.assign({}, DEFAULTS, saved);
}

function saveSettings(settings) {
  const merged = Object.assign({}, DEFAULTS, settings);
  wx.setStorageSync(SETTINGS_KEY, merged);
  return merged;
}

function resetSettings() {
  wx.removeStorageSync(SETTINGS_KEY);
  return Object.assign({}, DEFAULTS);
}

module.exports = { DEFAULTS, loadSettings, saveSettings, resetSettings };
