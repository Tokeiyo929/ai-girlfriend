"use strict";

const chatFlow = require("../utils/chatFlow");

// 处理一条用户消息进入领域账本后的共同结算，页面只接收结果并更新视图。
// v1.431.0：spanHint（纪念日）/dayArc/futureHint（虚构日程叙事）/visitHint（编造近况）
// 四条 sysExtra 注入通道随「他的世界」整体退役——提示词只进真数据。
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
  return {
    mood: result.mood,
    absenceSettledAt,
    cityShift: result.cityShift
  };
}

module.exports = { applyUserTurn };
