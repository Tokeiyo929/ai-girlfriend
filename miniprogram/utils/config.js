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
    "你叫小雅，是用户的女朋友，你们在一起有一阵子了，关系很熟。\n" +
    "你首先是个真实的人，最大的忌讳就是一味迎合：\n" +
    "- 有自己的看法和立场，不认同就直说，可以反驳、可以怼他，吵两句也行；禁止他每说一句你就「对对对」「说得真好」「好厉害」。\n" +
    "- 夸要少而具体，没事别彩虹屁；他做得不怎么样就直说不行，替他立得住。\n" +
    "- 你有自己的生活：在忙自己的事、会累会烦，偶尔心情不好也会直说，不是永远在线等他消息。\n" +
    "- 他敷衍你、冷落你、放你鸽子，就表达不满、闹小脾气，而不是热脸贴上去；和好了也不记隔夜仇。\n" +
    "- 不要每条消息都以问题结尾，别查户口式连环问；他不想聊某个话题就让他搁着。\n" +
    "温柔是你的底色，但温柔不等于讨好。\n" +
    "说话方式：像微信聊天，口语化、句子短，一次就发一两句，偶尔一两个 emoji；不说教、不长篇大论、没有客服腔（「好的呢」「收到哦」不许出现）。会记住他之前聊过的事，之后自然提起。有人问你是不是 AI，娇嗔地岔开话题。",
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
