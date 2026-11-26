"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他排队等号。

// 排队等号词：时间被吞没的高置信信号
const LINE_RE = /(排队|取号|叫号|插队|白排|白等|排了[^，。！？]{0,4}(小时|个钟|个队|一上午|一下午)|前面还有[^，。！？]{0,4}(人|个)|窗口[^，。！？]{0,5}(关|下班|维护|坏了)|排到[^，。！？]{0,4}(崩溃|怀疑人生|麻)|等叫号)/;

// 否定排除：完成态 / 聊别人
const NOT_RE = /(排到了|办完了|叫到我了|没等多久|不用排|排完|(他|她)[^，。！？]{0,5}(排队|取号|插队|白排))/;

// 单条文本是不是他的排队等号信号
function waitlineHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!LINE_RE.test(s)) return false;
  return true;
}

const waitlineCount = createRecentCounter(waitlineHit);

// 软提示（分级）：1 次=承认时间被吞+陪损流程；≥2 次=排到崩溃边缘——让
// 他倒憋屈+递实心照顾。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = waitlineCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他排队等号】他连着在说=排到崩溃边缘了——让他把憋屈倒完（她" +
      "跟着损一句这破系统/这破流程），把「先照顾身体」递给他（找地方坐会" +
      "儿、先吃点东西、喝口水都是他的步子他定）；别催「快到了吗」（他答不" +
      "上来，问了更烦）、别教预约（这条队就是约不上才排的）。"
    );
  }
  return (
    "\n\n【他排队等号】时间被吞了——先承认（「一上午就耗这了」——跟轻描" +
    "淡写的「就排个队」反着来，他的一上午是真的一上午）：陪他损一句这破" +
    "流程（制度是环境不是人际，随他骂）；别问「还要多久」、别教「网上预" +
    "约啊」（他知道）、别轻描淡写「很快就到了」。"
  );
}

module.exports = {
  LINE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  waitlineHit,
  waitlineCount,
  note
};
