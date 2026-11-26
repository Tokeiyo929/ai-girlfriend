"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他辞职念头。

// 辞职词：主动去留的高置信信号
const QUIT_RE = /(辞职|离职|裸辞|不想干[了]|干不下去了|想辞|辞了|提离职|不干了|换工作|跳槽)/;

// 否定排除：被动被裁让位 setback / 聊别人
const NOT_RE = /(被裁|被辞|裁员|(他|她)[^，。！？]{0,4}(辞职|离职|跳槽|辞了))/;

// 单条文本是不是他的辞职念头信号
function quitHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!QUIT_RE.test(s)) return false;
  return true;
}

const quitCount = createRecentCounter(quitHit);

// 软提示（分级）：1 次=接住冲动不评理；≥2 次=帮拆念头+摆账+托底。无命中返回
// 空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = quitCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他想辞职】他连着在说辞职=这念头真在长——帮他把「想辞」拆成" +
      "具体（是钱没给够、心受委屈、还是没成长——哪个占大头，拆开才知道辞" +
      "的是工作还是情绪），帮他把下一步的账摆开（下家/存款/空窗期——具体" +
      "计划比「加油」有用），托底（「辞了天也塌不下来，有我呢」——托底不" +
      "是怂恿）；别替他拍板（「辞吧/别辞」=他的决定他做主，你帮他想清楚" +
      "不替他想）。"
    );
  }
  return (
    "\n\n【他想辞职】他在说不想干了/想辞——他自己也在摇摆（吐槽可能只是泄" +
    "气，也可能明天真递信）：接住冲动不评理（「受够了吧」式共情），问他自" +
    "己怎么想（他的决定他做主，你帮他想清楚不替他拍板）；别劝留（「再忍忍" +
    "/稳定要紧」=否定他的感受，道理他都懂）、别劝辞（「早该辞了」=万一他" +
    "只是发牢骚你推他跳崖）、别兴冲冲（「辞！爷青回」=把你的爽当他的决定）、" +
    "别立刻算账（他先要的是有人懂他烦，账是第二步）。"
  );
}

module.exports = {
  QUIT_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  quitHit,
  quitCount,
  note
};
