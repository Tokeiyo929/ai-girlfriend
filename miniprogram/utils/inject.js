// 注入可见化（v1.439.0，SillyTavern Prompt Inspector 同构）：她每轮收到的 system 拼装
// 此前只有机器知道——core 身份层永不裁，21 块软注入按序排进 token 预算，装不下的整块
// 放弃（bridge/assemble.js），哪块上了哪块没上从没处看。本模块把最近一轮组装翻成人话
// 清单：每块标签/字符数/预览/上没上，裁块判定与 bridge/assemble.js 同口径（estimateTokens
// 同源：CJK 0.7 token/字、其余 0.3 token/字符；逐块按序、跳过大块继续装后面的小块）。
// 纯函数不碰 wx。软块标签与 chatFlow.buildPayload 的 sysSofts 装配序一一对应，改序必同步。
const { estimateTokens } = require("./budget");

// 软块标签（序 = chatFlow.buildPayload sysSofts 装配序，v1.431.0 去虚构后 21 块）
const LABELS = [
  "长期记忆", "他的档案", "文章注入", "翻过的聊天", "语言习惯", "称呼",
  "分寸感", "聊天意愿", "和解弧线", "他的作息", "主动惦记", "照片回指",
  "她的承诺", "他的承诺", "改口提醒", "回复卫生", "照片记忆", "温度直报",
  "生日", "节日", "当下叮嘱"
];

// core 身份层（personaPrompt+关系预设+热点/天气/时刻）是一个拼接串，可见化按整体一行
const CORE_LABEL = "身份层（永不裁）";

// 服务端缺省（bridge/assemble.js DEFAULT_SYS_BUDGET），非法预算一律回缺省
const DEFAULT_BUDGET = 16000;

// 预览：去首尾空白、取第一行非空行、超 n 字截断加省略号（围栏/多行块只看开头）
function preview(text, n) {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const t = (lines.find((l) => l.trim()) || "").trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
}

// 镜像 assemble：core 永不裁；softs 按序累加，整块装不下就整块放弃（不截半块），
// 但继续看后面的——小块仍可能装上；空块不进流水线（既不算装上也不算放弃）。
// 返回 {budget, coreTokens, usedTokens, keptCount, droppedCount, emptyCount, rows}，
// rows 含 core 行（status:"core"）与软块行（kept/dropped/empty）。
function report(core, softs, tokenBudget) {
  const c = String(core || "");
  let budget = Number(tokenBudget);
  if (!isFinite(budget) || budget <= 0) budget = DEFAULT_BUDGET;
  const coreTokens = estimateTokens(c);
  const room = budget - coreTokens;
  let used = coreTokens;
  let keptCount = 0;
  let droppedCount = 0;
  let emptyCount = 0;
  const rows = [{
    i: -1,
    label: CORE_LABEL,
    chars: c.length,
    tokens: coreTokens,
    status: "core",
    preview: preview(c, 30)
  }];
  const list = Array.isArray(softs) ? softs : [];
  for (let i = 0; i < list.length; i += 1) {
    const b = String(list[i] || "");
    const label = LABELS[i] || "软块" + (i + 1);
    if (!b) {
      emptyCount += 1;
      rows.push({ i, label, chars: 0, tokens: 0, status: "empty", preview: "" });
      continue;
    }
    const t = estimateTokens(b);
    if (used + t <= room) {
      keptCount += 1;
      used += t;
      rows.push({ i, label, chars: b.length, tokens: t, status: "kept", preview: preview(b, 30) });
    } else {
      droppedCount += 1;
      rows.push({ i, label, chars: b.length, tokens: t, status: "dropped", preview: preview(b, 30) });
    }
  }
  return { budget, coreTokens, usedTokens: used, keptCount, droppedCount, emptyCount, rows };
}

module.exports = { LABELS, CORE_LABEL, DEFAULT_BUDGET, preview, report };
