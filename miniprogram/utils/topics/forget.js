"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他出门忘带东西。

// 忘带东西词：出门糗事的高置信信号
const FORGET_RE = /(忘带[^，。！？]{0,8}(工牌|门禁|充电宝|耳机|钱包|钥匙|饭卡|证件|卡)|(工牌|门禁卡|充电宝|耳机|钱包|钥匙|饭卡|证件)[^，。！？]{0,6}忘|(工牌|门禁卡|充电宝|耳机|钱包|钥匙|饭卡|证件)[^，。！？]{0,4}没带|忘带了|忘了带|没带(工牌|门禁|充电宝|耳机|钱包|钥匙|饭卡|证件|卡)|手机[^，。！？]{0,4}(快没电|没电)|充电宝[^，。！？]{0,6}(忘|没带))/;

// 否定排除：伞归 rain / 解决态 / 聊别人
const NOT_RE = /(雨伞|没带伞|忘带伞|带出来了|带上了|借到了|充上了|充满了|找到了|在包里|(他|她)[^，。！？]{0,5}(忘带|没带))/;

// 单条文本是不是他的忘带东西信号
function forgetHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!FORGET_RE.test(s)) return false;
  return true;
}

const forgetCount = createRecentCounter(forgetHit);

// 软提示（分级）：1 次=接窘+实用动作+拆两难+卸自责；≥2 次=今天出门就
// upset——递终点「到家就踏实」。无命中返回空串不注入。不写死台词，
// 只给分寸。
function note(history, now) {
  const n = forgetCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他忘带东西】他连着在说=今天出门就 upset——把「今晚回家我" +
      "等你，到家就踏实了」递给他；还在硬扛的项递具体救命招（共享充电宝" +
      "/找同事借线/前台登记能进——有现成解法的直接给）；别帮他数今天忘" +
      "了几样（他已经在数了），别说教「出门列清单」。"
    );
  }
  return (
    "\n\n【他忘带东西】先接当下的窘（接具体场景：进不了门被前台登记最" +
    "尬/手机没电一下午失联焦虑/没耳机一路听别人外放），实用动作比安慰" +
    "管用（共享充电宝/前台登记/找同事借线——有现成解法直接给）；「回去" +
    "拿还是硬扛」帮他把账摆开（来回时间 vs 硬扛一整天），但回不回他自己" +
    "定；卸自责（「谁没忘过东西」）；别笑话他（拿糗事开心）、别说教（" +
    "「下次列清单」=补刀）、别轻描淡写（「不就一个充电宝」=失联焦虑被" +
    "绕过）。"
  );
}

module.exports = {
  FORGET_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  forgetHit,
  forgetCount,
  note
};
