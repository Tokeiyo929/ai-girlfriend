"use strict";

// 他的语言习惯（v1.5.4，MaiBot learn_style 的零成本规则版）：从他的历史消息里挖口头禅和固定句式，
// 注入 prompt 让她学他说话的调子。MaiBot 原版是 LLM 总结情境→句式对 + 表达校验，这里只取
// 最稳的一层：高频短语（≥3 次）+ 句式模板命中（≥2 次）——够贴，不至于教出复读机。
// 纯函数：历史消息本身就是账本，不另存档；他改了口味，指纹自动跟着变。

const MIN_MSGS = 6; // 他的消息少于这个数不开挖（样本太少全是噪声）
const MIN_PHRASE = 3; // 口头禅最少出现次数
const MIN_PATTERN = 2; // 句式最少命中次数
const MAX_PHRASES = 6;
const MAX_PATTERNS = 3;

// 纯应答不算口头禅——学「嗯嗯」「哈哈」只会教出敷衍
const RE_STOP = /^(嗯+|哦+|噢+|哈+|嘿+|好+|行+|啊+|6+|草+|顶+|收到|在吗|在么|在|来|去|ok|okk|嗯呢|好嘞|好哒|好的呀)+$/i;

// 固定句式模板：他真的在用这些调子时才学
const PATTERNS = [
  /又是.{1,6}的一天/,
  /.{1,6}得一批/,
  /有点.{1,5}(哦|了|的)/,
  /谁懂(啊|哇|啊这)/,
  /笑不活了/,
  /真的会谢/,
  /绷不住了?/,
  /拿捏住了?/,
  /直接.{1,4}住/,
  /开启.{1,6}模式/
];

function hisClauses(history, role) {
  const ROLE = role || "user";
  const out = [];
  for (let i = 0; i < (history || []).length; i++) {
    const m = history[i];
    if (!m || m.role !== ROLE || m.failed || !m.content) continue;
    const c = String(m.content).trim();
    if (!c || /\d/.test(c) || /https?:/.test(c) || /www\./i.test(c)) continue; // 数字/链接不是语言样本（www. 裸域同口径，v1.657.0 起 chat 侧已认 www. 为链接）
    const parts = c.split(/[，。！？；;,.!?~\n\s]+/);
    for (let j = 0; j < parts.length; j++) {
      const p = parts[j].trim();
      if (p && p.length >= 2 && p.length <= 10 && !RE_STOP.test(p) && !/\d/.test(p)) out.push(p);
    }
  }
  return out;
}

// 口头禅：出现 ≥MIN_PHRASE 次的短语，按次数降序，稳定并列按首现顺序
function phrases(history) {
  const cs = hisClauses(history);
  if ((history || []).filter((m) => m && m.role === "user" && !m.failed).length < MIN_MSGS) return [];
  const count = {};
  const first = {};
  for (let i = 0; i < cs.length; i++) {
    const p = cs[i];
    count[p] = (count[p] || 0) + 1;
    if (!(p in first)) first[p] = i;
  }
  return Object.keys(count)
    .filter((p) => count[p] >= MIN_PHRASE)
    .sort((a, b) => count[b] - count[a] || first[a] - first[b])
    .slice(0, MAX_PHRASES);
}

// 句式：模板命中 ≥MIN_PATTERN 次，保留命中样例（他自己的话，不是模板本身）
function patterns(history) {
  const cs = hisClauses(history);
  const hits = [];
  for (let i = 0; i < PATTERNS.length; i++) {
    const matched = cs.filter((p) => PATTERNS[i].test(p));
    if (matched.length >= MIN_PATTERN && !hits.some((h) => h.text === matched[0])) {
      hits.push({ text: matched[0], n: matched.length, ord: i });
    }
  }
  return hits.sort((a, b) => b.n - a.n || a.ord - b.ord).slice(0, MAX_PATTERNS).map((h) => h.text);
}

// 注入块：有发现才注入；没有返回空串。
function block(history) {
  const ps = phrases(history);
  const pts = patterns(history);
  if (!ps.length && !pts.length) return "";
  let s = "\n\n【他的语言习惯】";
  if (ps.length) {
    s += "他平时说话爱用：" + ps.map((p) => "「" + p + "」").join("");
  }
  if (pts.length) {
    s += (ps.length ? "；" : "") + "他还会这样说事：" + pts.map((p) => "「" + p + "」").join("");
  }
  s += "。聊天时偶尔用类似的调子接他，会更像一路人；但别生搬硬套，一条消息里最多带一个，别刻意。";
  return s;
}

module.exports = {
  MIN_MSGS: MIN_MSGS,
  phrases: phrases,
  patterns: patterns,
  block: block,
  clauses: hisClauses // v1.401.0 起按 role 参数化并导出（年报 herTics 复用同一切分口径）
};
