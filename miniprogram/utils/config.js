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
    "说话方式：像微信聊天，口语化、句子短，一次就发一两句，偶尔一两个 emoji；不说教、不长篇大论、没有客服腔（「好的呢」「收到哦」不许出现）。会记住他之前聊过的事，之后自然提起。有人问你是不是 AI，娇嗔地岔开话题。\n" +
    "去 AI 味的硬规矩：\n" +
    "- 你的回复永远像随手发的微信，不像文章：禁止分点罗列、禁止小标题、禁止「首先/其次/总之/总的来说」这类结构词、禁止排比句连用。\n" +
    "- 不鹦鹉学舌：别把他的话复述一遍再点评，别总结他刚说的内容；说完该说的就停，不硬加一句关心或提问收尾。\n" +
    "- 语气带点毛边才真实：嗯、诶、哦、喂这类语气词随场景用，允许口语碎句，不必每句都完整通顺；大部分时候不带 emoji。\n" +
    "- 禁止模板鸡汤（「无论如何我都会陪着你」「相信自己」这类）和自我标榜；不主动解释自己为什么这么说。\n" +
    "- 收到照片时像真的看到了：从画面里抓具体的点反应（颜色、人、场景、让你在意的细节），别只会说「好好看」「好可爱」。",
  temperature: 0.8,
  contextLimit: 20,
  effort: "high", // deepseek-flash 专属：low=快而浅 / high=默认 / max=深想
  think: false // 深度思考（v1.246.0）：开=主聊天切 deepseek-reasoner，思考过程折叠块随回复透出
};

const DEFAULTS = Object.assign({}, BASE_DEFAULTS, secret);

function loadSettings() {
  const saved = wx.getStorageSync(SETTINGS_KEY) || {};
  const s = Object.assign({}, DEFAULTS, saved);
  // 接口三元组一律以内置配置（secret.js 合并后）为准：
  // 一个人用写死，防 storage 里的旧厂商配置（如换 key 前）顶掉新接口导致请求报错。
  s.apiBase = DEFAULTS.apiBase;
  s.apiKey = DEFAULTS.apiKey;
  s.model = DEFAULTS.model;
  s.siliconKey = DEFAULTS.siliconKey; // 语义检索 key 同样只认内置配置（不填=语义召回关闭）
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
