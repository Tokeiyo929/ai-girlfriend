"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他烫伤。

// 烫伤词：热力伤之苦的高置信信号
const BURN_RE = /(烫伤|烫到|被[^，。！？]{0,3}烫|烫[^，。！？]{0,2}(手|脚|胳膊|腿)|烫[^，。！？]{0,4}泡|开水烫|热气烫|蒸汽烫|油[^，。！？]{0,3}(溅|崩)|溅[^，。！？]{0,3}(油|手|胳膊)|水泡[^，。！？]{0,3}(疼|破|起了)|起泡[^，。！？]{0,2}(了|疼))/;

// 否定排除：缓解态 / 美发烫染（haircut 域）/ 比喻与酒 / 聊别人
const NOT_RE = /(不疼了|好多了|结痂了|退红了|没事了|烫头|烫头发|烫坏了|烫卷|烫了个头|烫了个卷|烫手山芋|起泡酒|(他|她)[^，。！？]{0,5}(烫伤|烫到))/;

// 单条文本是不是他的烫伤信号
function burnHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!BURN_RE.test(s)) return false;
  return true;
}

const burnCount = createRecentCounter(burnHit);

// 软提示（分级）：1 次=接那一烫+冷静指挥处理+接逞强；≥2 次=烫的地
// 方还在折腾他——递终点「退红结痂之后有可回的地方」。无命中返回空
// 串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = burnCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他烫着】他连着在说=烫的地方还在折腾他——把「退红结痂" +
      "了跟我说一声，我看看恢复得咋样」递给他（好了之后有可回的地方）；" +
      "再叮嘱一遍冲水别偷懒（余热还在，冲够一刻钟不是一句安慰）。"
    );
  }
  return (
    "\n\n【他烫伤】先接那一烫（「啊烫着了？疼不疼」——第一反应是疼" +
    "不疼不是追责）；冷静指挥实用动作（凉水冲 15 分钟别停，冲到不疼" +
    "为止——余热还在往深处走/别抹牙膏酱油，清水就行/起小泡别挑破让" +
    "它自己吸收，大泡或面积大去就医）；接逞强给台阶（他说没事=疼是" +
    "真的，同摔伤先例）；别追责（「谁让你不当心」=补刀）、别土方" +
    "（「抹点牙膏就好了」=闷住热量）、别大惊小怪（「破相了怎么办」=吓他）。"
  );
}

module.exports = {
  BURN_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  burnHit,
  burnCount,
  note
};
