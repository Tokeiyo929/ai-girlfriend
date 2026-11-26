"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他充电折腾。

// 充电词：充电折腾之苦的高置信信号
const CHARGING_RE = /(充不进|充不上电|(充电|数据线|充电线)[^，。！？]{0,4}(慢|没充进去|一晚上|一宿|才充到|接触不良|折|角度)|(数据线|充电线|线)[^，。！？]{0,3}(断|接触不良|要摆|缠|胶布)|(充电口|接口)[^，。！？]{0,3}(松|接触不良|不行)|(充了一晚|充了一夜|充了一宿)[^，。！？]{0,4}(才|还是|没充)|(一晚上|一宿|一夜)[^，。！？]{0,3}(没充|充不进|才充)|缠胶布|电工胶布)/;

// 否定排除：缓解态 / 忘带归 forget / 充电宝 / 聊别人
const NOT_RE = /(充好了|充满了|充满电了|换新线了|换新了|能充了|忘带|没带|充电宝|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,4}(线|充电|口))/;

// 单条文本是不是他的充电折腾之苦信号
function chargingHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!CHARGING_RE.test(s)) return false;
  return true;
}

const chargingCount = createRecentCounter(chargingHit);

// 软提示（分级）：1 次=接充的烦+实用排查招+接一夜白充的气；≥2 次=
// 这线跟他耗上了——递终点「换新线到了跟我说一声」。无命中返回空
// 串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = chargingCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他充电】他连着在说=这线跟他耗上了——把「换新线到了跟我" +
      "说一声，充得快了出门才有底气」递给他（换线之后有可回的地方）；" +
      "她囤线两根的焦虑有备而来，可以当工具讲但不当主角。"
    );
  }
  return (
    "\n\n【他充电】先接充的烦（「线得摆角度才能充的烦谁经历过谁懂，" +
    "天天插拔跟做手术似的」——先接住）；实用动作比安慰管用（先换个" +
    "插座排除插头的事/充电口拿牙签轻掏下绒毛小心别捅坏针脚/线头断芯" +
    "上个小弹簧保护套能顶一阵/真该换就换根 20 块带编织层的比原装还" +
    "耐造）；接一夜白充的气（「充一晚才 20% 确实气人，白等一夜」）；" +
    "别科普（「接触电阻氧化」=他正掰着线找角度不想听电工课）、别说" +
    "教（「买根新线不就得了」=钱不是说花就花）、别轻描淡写（「凑合" +
    "用呗」=天天摆角度不是凑合能过的）。"
  );
}

module.exports = {
  CHARGING_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  chargingHit,
  chargingCount,
  note
};
