"use strict";
// Node 和 Worker 共用上下文预算。保留 core，按顺序尝试放入完整的资料片段。

const DEFAULT_SYS_BUDGET = 16000;

function estimateTokens(text) {
  const s = String(text || "");
  const cjk = (s.match(/[\u4e00-\u9fff\u3040-\u30ff\u31f0-\u31ff\uac00-\ud7af]/g) || []).length;
  return Math.ceil(cjk * 0.7 + (s.length - cjk) * 0.3);
}

// core：字符串（永不裁）。softs：字符串数组（按序累加，整块装不下就整块放弃）。
// tokenBudget 缺省 DEFAULT_SYS_BUDGET；非法值（NaN/<=0）一律回缺省。
function assemble(core, softs, tokenBudget) {
  const c = String(core || "");
  const list = Array.isArray(softs) ? softs.filter((b) => typeof b === "string" && b) : [];
  let budget = Number(tokenBudget);
  if (!isFinite(budget) || budget <= 0) budget = DEFAULT_SYS_BUDGET;
  const room = budget - estimateTokens(c);
  const kept = [];
  let used = 0;
  let dropped = 0;
  for (let i = 0; i < list.length; i += 1) {
    const t = estimateTokens(list[i]);
    if (used + t <= room) {
      kept.push(list[i]);
      used += t;
    } else {
      dropped += 1;
    }
  }
  return { sys: c + kept.join(""), kept, dropped };
}

module.exports = { estimateTokens, assemble, DEFAULT_SYS_BUDGET };
