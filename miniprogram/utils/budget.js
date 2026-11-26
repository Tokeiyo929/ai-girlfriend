"use strict";

// 系统提示词预算（v1.182.0，SillyTavern World Info budget 对齐）：buildPayload 拼接
// 的系统块有 40+ 个，每块各有自己的行数/条数上限，但总和没人管——长期记忆 240 条、
// 他的档案卷、翻记录围栏叠加时一次请求可能吃满模型上下文甚至 400。ST 的做法是给
// world info 一个 token 预算，超了就按优先级从低到高整块丢弃；这里同构：核心块
// （人设/情绪/日程，丢了她就不是她）永不被裁，可裁块按传入顺序（=现有拼接顺序，
// 即既定优先级）累加，装不下的整块放弃，绝不截半块。
// token 估算不求精确（本地无 tokenizer，DeepSeek 中文约 0.6~0.7 token/字），取保守
// 偏高值防低估——宁少注入一条块，不炸一次请求。

// 中英日韩混合粗估：CJK 按 0.7 token/字，其余字符按 0.3 token/字符（≈3.3 字符/token）
function estimateTokens(text) {
  const s = String(text || "");
  if (!s) return 0;
  const cjk = (s.match(/[\u4e00-\u9fff\u3040-\u30ff\u31f0-\u31ff\uac00-\ud7af]/g) || []).length;
  return Math.ceil(cjk * 0.7 + (s.length - cjk) * 0.3);
}

// 默认系统提示词 token 预算：DeepSeek 64K 上下文，扣掉 20 条对话窗口与回复长度后
// 系统块给 16K 充裕安全垫；设置页可调（settings.sysBudget）
const DEFAULT_SYS_BUDGET = 16000;

// core 永远保留；softs 按顺序（优先级从高到低）逐块装配，超预算整块丢弃。
// 返回 {sys, kept, dropped}：kept/dropped 是块数，dropped 供调用方静默记录。
function assemble(core, softs, tokenBudget) {
  const c = String(core || "");
  let budget = (Number.isFinite(tokenBudget) && tokenBudget > 0 ? tokenBudget : DEFAULT_SYS_BUDGET) - estimateTokens(c);
  const kept = [];
  let dropped = 0;
  (softs || []).forEach((blk) => {
    const s = String(blk || "");
    if (!s) return;
    const t = estimateTokens(s);
    if (t <= budget) {
      budget -= t;
      kept.push(s);
    } else {
      dropped += 1;
    }
  });
  return { sys: c + kept.join(""), kept: kept.length, dropped };
}

module.exports = { estimateTokens, assemble, DEFAULT_SYS_BUDGET };
