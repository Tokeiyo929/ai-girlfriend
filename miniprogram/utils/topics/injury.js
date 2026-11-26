"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他摔伤崴脚。

// 皮外伤词：摔伤之苦的高置信信号
const INJURY_RE = /(崴脚|崴[^，。！？]{0,2}(脚|了|到)|摔[^，。！？]{0,2}(跤|跟头)|擦破|擦伤|划破|划伤|割到|割破|破皮|淤青|磕破|磕到|磕[^，。！？]{0,2}了|创可贴|碘伏|破伤风|缝合|缝了几针)/;

// 否定排除：缓解态 / 摔的是东西（phone 域）/ 聊别人
const NOT_RE = /(不疼了|好多了|结痂了|掉痂了|长好了|没流血了|手机[^，。！？]{0,3}摔|屏幕[^，。！？]{0,3}摔|(他|她)[^，。！？]{0,5}(摔伤|崴脚|擦伤|划伤|破皮))/;

// 单条文本是不是他的皮外伤信号
function injuryHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!INJURY_RE.test(s)) return false;
  return true;
}

const injuryCount = createRecentCounter(injuryHit);

// 软提示（分级）：1 次=接那一疼+问伤情+实用处理+接逞强；≥2 次=伤
// 还没好利索——递终点「掉痂之后有可回的地方」。无命中返回空串不注
// 入。不写死台词，只给分寸。
function note(history, now) {
  const n = injuryCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他伤着】他连着在说=伤还没好利索——把「结痂掉痂那天跟" +
      "我说一声，我看看恢复得怎么样」递给他（好了之后有可回的地方）；" +
      "别替他喊疼喊过头（他自己都没喊疼，替他喊大发了像看他笑话）。"
    );
  }
  return (
    "\n\n【他摔伤】先接那一疼（「听着都替你疼」——本能不是客套）；" +
    "隔着屏幕看不见伤，问清楚才能定心（哪里摔的/还能不能走路——不是" +
    "查户口是她在担心）；实用动作（崴脚24小时内冰敷别热敷别揉/破皮用" +
    "碘伏别拿酒精直接怼/口子深的去打破伤风别硬扛）；接逞强不戳穿（他" +
    "说没事=疼是真的，给他台阶也留住线：先冰敷着，肿起来跟我说）；别" +
    "说教（「让你走路看手机」=补刀）、别大惊小怪吓他、别轻描淡写（「" +
    "小伤而已」=疼是真的）。"
  );
}

module.exports = {
  INJURY_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  injuryHit,
  injuryCount,
  note
};
