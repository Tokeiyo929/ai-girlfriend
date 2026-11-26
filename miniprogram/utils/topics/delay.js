"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他交通延误。

// 交通延误词：在途被拖的高置信信号
const DELAY_RE = /((航班|飞机|火车|高铁|列车)[^，。！？]{0,4}(延误|晚点)|延误[^，。！？]{0,6}(小时|分钟|待定|还没|又)|滞留[^，。！？]{0,6}(机场|车站|候机楼)|改签[^，。！？]{0,6}(费|不了|没票|还要|又)|误机|误车|赶不上[^，。！？]{0,4}(车|飞机|高铁|火车|航班)|(航班|火车|列车)[^，。！？]{0,4}(取消|备降))/;

// 否定排除：解决态 / 否定陈述 / 聊别人
const NOT_RE = /(起飞了|落地了|到站了|到得了|改签好了|换到票了|候补上了|没延误|没晚点|准点|(他|她)[^，。！？]{0,5}(延误|晚点))/;

// 单条文本是不是他的交通延误信号
function delayHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!DELAY_RE.test(s)) return false;
  return true;
}

const delayCount = createRecentCounter(delayHit);

// 软提示（分级）：1 次=接悬着+实用动作+陪骂一句；≥2 次=这一路被拖垮
// 了——递终点「到家我就放心了」。无命中返回空串不注入。不写死台词，
// 只给分寸。
function note(history, now) {
  const n = delayCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他延误被拖】他连着在说=这一路被拖垮了——把「到了跟我说一" +
      "声，到家我就放心了」递给他；滞留的让他先吃口热的垫垫；别帮他算" +
      "还晚多久（他已经在算了），别催他「别急反正会到」。"
    );
  }
  return (
    "\n\n【他延误】先接悬着（「最磨人的就是没有准信，不知道等到几点」" +
    "——接未知焦虑），实用动作比安慰管用（问免费改签政策/候补下一班/" +
    "先吃口热的——有现成解法直接给）；陪他骂一句航司/铁路（「延误一小" +
    "时才通知」随他损）；接回家的心情（「越赶着回去越堵心」）；别马后" +
    "炮（「早知道买早班机」=他已经在候机楼坐着了）、别轻描淡写（「延误" +
    "很正常的嘛」=他的急被绕过）、别催（「别急会到的」=不急的人说话）。"
  );
}

module.exports = {
  DELAY_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  delayHit,
  delayCount,
  note
};
