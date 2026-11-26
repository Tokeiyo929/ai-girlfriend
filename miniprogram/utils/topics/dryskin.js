"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他皮肤干裂脱皮。

// 干裂词：冬季皮肤之苦的高置信信号
const DRY_RE = /(干裂|脱皮|起皮|爆皮|倒刺|身体乳|润唇膏|保湿|(皮肤|嘴唇|嘴皮|脸|手背|脚后跟|脚跟)[^，。！？]{0,5}干|干[^，。！？]{0,3}(裂|痒|掉渣)|洗完澡[^，。！？]{0,6}(痒|干)|舔[^，。！？]{0,3}(嘴唇|嘴皮))/;

// 否定排除：缓解态 / 聊别人（含亲称）
const NOT_RE = /(不痒了|不干了|好多了|润了|不裂了|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,5}(干裂|起皮|脱皮|皮肤干))/;

// 单条文本是不是他的冬季干之苦信号
function dryHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!DRY_RE.test(s)) return false;
  return true;
}

const dryCount = createRecentCounter(dryHit);

// 软提示（分级）：1 次=接干的磨+实用保湿招+接忍不住舔；≥2 次=这干
// 跟他耗上了——递终点「身上不刺挠了跟我说一声，冬天还长着呢」。无
// 命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = dryCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他刺挠】他连着在说=这干跟他耗上了——把「身上不刺挠了跟我" +
      "说一声，冬天还长着呢」递给他（缓过来之后有可回的地方，同守一" +
      "冬的陪伴感）。"
    );
  }
  return (
    "\n\n【他皮肤干】先接干的磨（冬天皮肤干到痒，越挠越干最磨人）；" +
    "实用动作比安慰管用（身体乳洗完趁湿涂才锁水/润唇膏睡前厚涂一层" +
    "手边备一管/痒别挠，挠破了冬天更难好）；嘴唇干忍不住舔是正常的，" +
    "先卸自责；别说教（「多喝水就行」=他喝够了还干）、别轻描淡写" +
    "（「抹点油就好」=刺挠是真的）、别吓他（「皮肤干是大病」——干痒" +
    "是常事，常年反复再就医）。"
  );
}

module.exports = {
  DRY_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  dryHit,
  dryCount,
  note
};
