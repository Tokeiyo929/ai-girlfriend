"use strict";

// 系统块 token 粗估（v1.182.0 引入，v1.423.0 拼装上云后客户端只留这一半）：
// buildPayload 的块装配（core/softs 分层 + token 预算裁块）已上云到 bridge /chatv2
// （bridge/assemble.js，Worker 内联同款），改拼装口径不再需要重传小程序包——客户端
// 只剩 memory.js 注入上限还用这个估算口径。
// token 估算不求精确（本地无 tokenizer，DeepSeek 中文约 0.6~0.7 token/字），取保守
// 偏高值防低估——宁少注入一条块，不炸一次请求。与 bridge/assemble.js 的
// estimateTokens 同口径（smoke 钉同源断言，两边改动必须同步）。

// 中英日韩混合粗估：CJK 按 0.7 token/字，其余字符按 0.3 token/字符（≈3.3 字符/token）
function estimateTokens(text) {
  const s = String(text || "");
  if (!s) return 0;
  const cjk = (s.match(/[\u4e00-\u9fff\u3040-\u30ff\u31f0-\u31ff\uac00-\ud7af]/g) || []).length;
  return Math.ceil(cjk * 0.7 + (s.length - cjk) * 0.3);
}

module.exports = { estimateTokens };
