"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他午觉睡砸。

// 午觉睡砸词：白天睡砸了的高置信信号
const NAP_RE = /((午觉|午睡|午休|打盹|眯一会|眯一会儿)[^，。！？]{0,10}(没睡|没成|没休息|睡过头|吵醒|占了|泡汤|黄了)|睡过头|一觉睡到(下午|晚上|天黑|傍晚)|睡到(下午|傍晚|天黑)|睡了一下午|睡蒙了|睡晕了|越睡越(困|晕|累)|黑白颠倒|睡反了|躺了[^，。！？]{0,6}(没睡着|睡不着))/;

// 否定排除：爽态 / 聊别人
const NOT_RE = /(睡得(挺|很|好|真|香)|睡饱了|睡到自然醒|真舒服|精神多了|清醒了|(他|她)[^，。！？]{0,5}(睡过头|睡了一下午|睡蒙|午觉|午睡))/;

// 单条文本是不是他的午觉睡砸信号
function napHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!NAP_RE.test(s)) return false;
  return true;
}

const napCount = createRecentCounter(napHit);

// 软提示（分级）：1 次=分清哪种砸再接（没睡成接困/睡过头卸自责）；
// ≥2 次=今晚早点睡我陪你+下午轻着过。无命中返回空串不注入。不写死
// 台词，只给分寸。
function note(history, now) {
  const n = napCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他午觉睡砸】他连着在说=今天被睡觉这事折磨够了——把「今晚" +
      "早点睡，我陪你」递给他；下午剩下的时间轻着过（找件小事把今天救" +
      "回来：出门走走、吃点好的，都是他的步子他定），别帮着算「浪费了" +
      "几小时」的账（他自己已经在自责了）。"
    );
  }
  return (
    "\n\n【他午觉睡砸】白天的觉睡砸了——先分清哪种砸再接：没睡成=先接" +
    "困（「想眯一会都没成，下午肯定熬」——别劝「晚上早点睡」）；睡过头" +
    "=先接恍惚再把自责卸了（「睡蒙了吧——说明你真累了，身体自己要补」" +
    "——把睡过头从「懒/废」翻译成「累了」，不是他的错）；别笑话他（「" +
    "你可真能睡」=拿他糗事开心）、别说教（「午睡别超半小时」=补刀）、" +
    "别渲染浪费（「一下午就这么没了」=帮着算账）。"
  );
}

module.exports = {
  NAP_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  napHit,
  napCount,
  note
};
