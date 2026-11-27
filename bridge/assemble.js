"use strict";
// 系统提示词拼装（v1.423.0 拼装上云）：buildPayload 的块合成从小程序端上云——小程序只产
// 原料（core 永不裁 + 有序 softs + 已成形 history），bridge /chatv2 在服务端按 token 预算
// 拼出 system，再转发上游。改拼装口径只动这里（+Worker 内联同款），不再需要重传小程序包。
// 沿袭 v1.182.0（SillyTavern World Info budget 对齐）：core 永不裁，softs 按传入顺序
// （=buildPayload 既定优先级）累加，装不下整块放弃绝不截半块——宁可少注入一块，不炸一次请求。
// token 估算不求精确：CJK（含日文假名/韩文）按 0.7 token/字、其余按 0.3 token/字符，
// 与小程序 utils/budget.js 的 estimateTokens 同口径（memory.js 客户端注入上限也用它）。
// Worker 是自包含单文件（bridge/worker/src/worker.js），内联同款函数——改这里必须同步改那边。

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
