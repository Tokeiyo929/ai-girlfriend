"use strict";

const chatFlow = require("../utils/chatFlow");
const milestone = require("../utils/milestone");
const schedule = require("../utils/schedule");
const visits = require("../utils/visits");

// 处理一条用户消息进入领域账本后的共同结算，页面只接收结果并更新视图。
function applyUserTurn(options) {
  const o = options || {};
  const now = o.now || Date.now();
  let mood = o.mood;
  let absenceSettledAt = o.absenceSettledAt;
  if (o.settleAbsence !== false) {
    const settled = chatFlow.absenceSettle(mood, o.previousMessages || [], absenceSettledAt, now);
    if (settled) {
      mood = settled.mood;
      absenceSettledAt = settled.settledAt;
    }
  }
  const result = o.mode === "photo"
    ? chatFlow.photoShare(now)
    : chatFlow.onUserText(o.text || "", now);
  const text = o.text || "";
  return {
    mood: result.mood,
    absenceSettledAt,
    cityShift: result.cityShift,
    spanHint: milestone.spanHint(text, o.messages || []),
    dayArc: schedule.dayArcHint(text),
    futureHint: schedule.futureHint(text),
    visitHint: visits.hint(text)
  };
}

module.exports = { applyUserTurn };
