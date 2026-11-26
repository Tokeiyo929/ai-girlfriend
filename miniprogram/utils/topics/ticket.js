"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他抢票扑空。

// 抢票扑空词：期待落空的高置信信号
const TICKET_RE = /(秒没|没抢到|抢不到|没票了|票没了|售罄|候补|黄牛|加价[^，。！？]{0,4}(买|抢|要)|溢价[^，。！？]{0,3}票|抢了[^，。！？]{0,3}(次|遍)|排队[^，。！？]{0,4}(抢|票))/;

// 否定排除：成功态 / 聊别人
const NOT_RE = /(抢到了|买到了|出票了|候补上了|抢到票|(他|她)[^，。！？]{0,5}(没抢到|抢不到|秒没|黄牛))/;

// 单条文本是不是他的抢票扑空信号
function ticketHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!TICKET_RE.test(s)) return false;
  return true;
}

const ticketCount = createRecentCounter(ticketHit);

// 软提示（分级）：1 次=先接落差+陪骂黄牛别算账；≥2 次=让他倒不甘+递实
// 心陪伴。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = ticketCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他抢票扑空】他连着在说=扑空之后还在转（看黄牛票/守候补）——" +
      "让他把不甘倒完（她跟着损一句黄牛），把「守不守候补你定，真等到了" +
      "陪你去」的实心陪伴递给他；别催他快做决定（他在纠结的不是价格是「凭" +
      "什么」）、别算账（「加价也值吧」=把他当钱包）。"
    );
  }
  return (
    "\n\n【他抢票扑空】期待落空了——先接落差（「抢了三次了，确实难受」" +
    "——他付出的努力先被看见）：陪他不甘一句黄牛（环境不是人际，随他" +
    "骂）；别帮他算加价票值不值、别泼冷水「下次还有机会」（这次就是想去" +
    "这一场）、别干巴巴「那就算了」。"
  );
}

module.exports = {
  TICKET_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  ticketHit,
  ticketCount,
  note
};
