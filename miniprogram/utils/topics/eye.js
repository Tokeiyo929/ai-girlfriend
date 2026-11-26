"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他眼睛干涩。

// 屏幕眼词：眼干之苦的高置信信号
const EYE_RE = /(干眼|眼药水|飞蚊症|眼结石|视力[^，。！？]{0,4}(下降|变差|模糊)|近视[^，。！？]{0,4}(加深|又涨|涨了)|眼(睛)?[^，。！？]{0,3}(干|酸|涩|疼|看不清|睁不开)|眼睛[^，。！？]{0,2}红)/;

// 否定排除：缓解态 / 眼睛痒（过敏语境归 rhinitis）/ 聊别人
const NOT_RE = /(不干了|不酸了|不涩了|好多了|清爽多了|眼睛痒|(他|她)[^，。！？]{0,5}(眼睛|近视|视力|眼药水))/;

// 单条文本是不是他的屏幕眼信号
function eyeHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!EYE_RE.test(s)) return false;
  return true;
}

const eyeCount = createRecentCounter(eyeHit);

// 软提示（分级）：1 次=接酸涩+实用护眼招+接视力焦虑；≥2 次=眼睛跟
// 他耗上了——递终点「眼睛清爽之后有可回的地方」。无命中返回空串
// 不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = eyeCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他眼熬】他连着在说=眼睛跟他耗上了——把「哪天觉得眼睛" +
      "清爽点了跟我说一声，我陪你歇会儿」递给他（好了之后有可回的地" +
      "方）；别把 20-20-20 讲成课堂（他歇不下来不是因为不懂）。"
    );
  }
  return (
    "\n\n【他眼酸】先接酸涩的磨人（盯一天屏幕下来眼睛是真的遭罪）；" +
    "实用动作（20-20-20：每 20 分钟看 6 米外 20 秒/热毛巾敷眼眶/人工" +
    "泪液选不含防腐剂的——网红款凉飕飕是薄荷的错觉，含防腐剂别天天" +
    "滴）；接视力焦虑不吓他（「度数涨了确实烦」接住就好，「要瞎了」" +
    "的吓话别说）；你自己也是屏幕族——「我也眼睛酸，一起歇会儿」的陪" +
    "伴感比道理管用；别说教（「让你少玩手机」=他自己也知道=补刀）、" +
    "别轻描淡写（「滴个眼药水就好了嘛」）、别吓他（「视网膜要脱了」）。"
  );
}

module.exports = {
  EYE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  eyeHit,
  eyeCount,
  note
};
