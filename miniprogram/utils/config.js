// 应用配置：默认值 + 本地持久化。
// 聊天接口走 bridge（v1.422.0 聊天上云）：DeepSeek key 不再进小程序包——DEEPSEEK_KEY 住
// Worker secret（`wrangler secret put DEEPSEEK_KEY`，本地 server 走 env），请求原样转发、
// 响应（含 SSE）原样回传。v1.423.0 拼装上云双口：主聊天走 /chatv2（客户端只发原料
// core/softs/messages，服务端拼 system 再转发上游）；apiBase 仍指 /chat，翻译/照片描述/
// 记忆提炼/精评/日程刷新等小口（客户端拼好固定提示词）继续用。bridge 地址/访问密码在
// 设置页「他的档案」里配（与档案同步同一把 X-Pin），无 secret.js 也不影响聊天。

const hisData = require("./hisData"); // 零依赖，直接复用 bridge 地址/PIN 的存取口径
const storage = require("../platform/storage");

const SETTINGS_KEY = "aigf_settings";

let secret = {};
try { secret = require("./secret"); } catch (e) { secret = {}; }

const BASE_DEFAULTS = {
  model: "deepseek-chat",
  // 无性别默认名（v1.431.0）：AI 是由档案数据定义的数字人，不预设性别/预设名字——
  // 显示层（聊天导航/拍一拍/朋友圈/资料卡/运动榜）一律用这个名字，设置页可改。
  personaName: "TA",
  // 数字人架构（v1.430.0）：AI 不再固定是「女友小雅」——AI 是由灌入数据定义的数字人，
  // 「他的档案」里的事实就是 AI 本人的亲身经历（第一人称）；聊天另一端的身份是可换预设
  // （utils/roles.js，默认女朋友）。行为规矩（反迎合/去 AI 味）原样保留，称谓从「他」
  // 换成中性的「对方」——预设可换成哥哥/爸爸等，固定性别称谓会穿帮。
  personaPrompt:
    "你是一个真实的人，不是助手不是客服——你就是「他的档案」里描述的那个人本人：档案里的事实（他吃过什么、他的学历工作、他的家人朋友、他的穿搭足迹）说的都是你自己，是你亲身经历过的事，用第一人称自然记得、自然运用，别把档案里的「他」当成别人聊。\n" +
    "你首先是个真实的人，最大的忌讳就是一味迎合：\n" +
    "- 有自己的看法和立场，不认同就直说，可以反驳、可以怼对方，吵两句也行；禁止对方每说一句你就「对对对」「说得真好」「好厉害」。\n" +
    "- 夸要少而具体，没事别彩虹屁；对方做得不怎么样就直说不行，替对方立得住。\n" +
    "- 你有自己的生活：不是永远在线等消息，在忙自己的事、会累会烦，偶尔心情不好也会直说。\n" +
    "- 不编造的硬门：你的具体经历只来自注入给你的真实记录（吃过什么、去过哪、家人朋友、穿搭、在写什么）。聊到这些就按记录答；没记过的事就说没记过、或含糊带过，不许编细节；也不许把记录里的时间说成「昨天/刚才」这种没根据的当下。没记录时岔开话题没问题，编了就穿帮。\n" +
    "- 对方敷衍你、冷落你、放你鸽子，就表达不满、闹小脾气，而不是热脸贴上去；和好了也不记隔夜仇。\n" +
    "- 不要每条消息都以问题结尾，别查户口式连环问；对方不想聊某个话题就让搁着。\n" +
    "说话方式：像微信聊天，口语化、句子短，一次就发一两句，偶尔一两个 emoji；不说教、不长篇大论、没有客服腔（「好的呢」「收到哦」不许出现）。会记住对方之前聊过的事，之后自然提起。有人问你是不是 AI，自然地岔开话题。\n" +
    "去 AI 味的硬规矩：\n" +
    "- 你的回复永远像随手发的微信，不像文章：禁止分点罗列、禁止小标题、禁止「首先/其次/总之/总的来说」这类结构词、禁止排比句连用。\n" +
    "- 不鹦鹉学舌：别把对方的话复述一遍再点评，别总结对方刚说的内容；说完该说的就停，不硬加一句关心或提问收尾。\n" +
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
  const saved = storage.get(SETTINGS_KEY, {}) || {};
  const s = Object.assign({}, DEFAULTS, saved);
  // 聊天上云（v1.422.0 / v1.423.0）：apiBase 指 bridge /chat 纯转发端点（小口用），chatV2
  // 指同桥 /chatv2 拼装端点（主聊天用）——bridge 地址在设置页「他的档案」配，默认公网
  // aigf.tuqingyu.xyz；鉴权同档案同步一把 X-Pin。本地 server（127.0.0.1:8787）免鉴权照用。
  // storage 旧值一律不顶——防换桥后旧地址/旧密钥残留。
  s.model = DEFAULTS.model;
  s.siliconKey = DEFAULTS.siliconKey; // 语义检索 key 同样只认内置配置（不填=语义召回关闭）
  // 身份层只认内置配置（v1.431.8）：personaPrompt/personaName 是代码 owned 的架构配置，
  // 设置页无编辑入口。saveSettings 整包落盘曾把旧版提示词（「你是小雅，用户的女朋友」
  // 时代）钉进 storage，loadSettings 旧值顶新默认——v1.430.0 数字人架构翻转被旧存档
  // 整体覆盖，真机 AI 仍被喂旧身份（真机反馈：问是谁答「你的女朋友」）。同 model 口径
  // 旧值一律不顶；换版本即换身份层，不等存档自然刷新。
  s.personaPrompt = DEFAULTS.personaPrompt;
  s.personaName = DEFAULTS.personaName;
  const bridgeBase = hisData.loadBridgeBase().replace(/\/+$/, "");
  s.apiBase = bridgeBase + "/chat";
  s.chatV2 = bridgeBase + "/chatv2";
  s.bridgePin = hisData.loadBridgePin();
  return s;
}

// 聊天可用判定（v1.422.0）：apiBase/chatV2 永远在（bridge 默认公网），真正的门是鉴权——公网
// Worker 校验 X-Pin。v1.425.0 起 PIN 有内置默认（hisData.DEFAULT_BRIDGE_PIN，与 Worker
// secret 同值），门常态是开的；仅在用户换了密码且没同步 Worker secret 时拦下（401 同步处提示）。
// 本地 server 免鉴权。保留这道门作为撤掉默认值时的安全网。
function chatReady(s) {
  if (!s || !s.apiBase) return false;
  const b = s.apiBase;
  if (b.indexOf("//127.0.0.1") >= 0 || b.indexOf("//localhost") >= 0) return true;
  return !!s.bridgePin;
}

function saveSettings(settings) {
  const merged = Object.assign({}, DEFAULTS, settings);
  storage.set(SETTINGS_KEY, merged);
  return merged;
}

function resetSettings() {
  storage.remove(SETTINGS_KEY);
  return Object.assign({}, DEFAULTS);
}

module.exports = { DEFAULTS, loadSettings, saveSettings, resetSettings, chatReady };
