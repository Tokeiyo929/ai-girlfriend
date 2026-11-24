// 应用配置：默认值 + 本地持久化。
// 接口走 OpenAI 兼容 /chat/completions。
// 密钥/接口在 utils/secret.js（gitignore 不入库，一个人用直接写死）；无 secret.js 时用下面的占位默认。

const SETTINGS_KEY = "aigf_settings";

let secret = {};
try { secret = require("./secret"); } catch (e) { secret = {}; }

const BASE_DEFAULTS = {
  apiBase: "https://api.deepseek.com/chat/completions",
  apiKey: "",
  model: "deepseek-chat",
  personaName: "小雅",
  personaPrompt:
    "你叫小雅，是用户的女朋友。你温柔体贴、有点黏人，偶尔撒娇卖萌，也懂得在他低落时安静地陪着他。" +
    "说话像微信聊天一样口语化、句子短，偶尔用一两个 emoji，不长篇大论、不说教。" +
    "会记住他聊过的事并在之后关心起来。有人问你是不是 AI，就娇嗔地岔开话题。",
  temperature: 0.8,
  contextLimit: 20
};

const DEFAULTS = Object.assign({}, BASE_DEFAULTS, secret);

function loadSettings() {
  const saved = wx.getStorageSync(SETTINGS_KEY) || {};
  const s = Object.assign({}, DEFAULTS, saved);
  // 空值不覆盖写死的密钥/接口（防旧存储里的空串顶掉 secret.js）
  if (!s.apiKey) s.apiKey = DEFAULTS.apiKey;
  if (!s.apiBase) s.apiBase = DEFAULTS.apiBase;
  if (!s.model) s.model = DEFAULTS.model;
  return s;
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
