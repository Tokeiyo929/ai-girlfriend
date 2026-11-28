"use strict";
const storage = require("../platform/storage");

// 她记错会改口（v1.16.0）：他纠正她记错的事（「你记错了，是阳朔不是桂林」）时，
// 纠正原话即时入账、下轮起注入让她按对的版本说——不用等每 6 轮的 memory.consolidate
// （LLM 冲突判定有延迟且可能漏识别纠正语）。调研对齐：mem0 的 ADD/UPDATE/DELETE 冲突
// 流程由 LLM 判定（memory.js 已对齐该模式），Letta/MemGPT 同样在后台整理——纠正的
// **即时性**两个标杆都不解决，规则层补位。宁缺毋滥：只收**明确纠错语**的原话
// （修辞「不是我懒，是太累」没有纠错语，不入账）；原话整条存不拆结构——
// 正则拆「wrong/right」拆错就是假结构，模型自己读得懂原话。
// 注入铁律同 residue 纠偏闭环：按对的版本说，不道歉不提记错——改口要无痕。

const KEY = "aigf_corrections";
const MAX_KEEP = 5;
const KEEP_AFTER = 7 * 24 * 3600 * 1000; // 7 天后淡忘放下（说对了无法判定，按时效销账）

// 明确纠错语：有这些词才算他在纠正她（宁缺毋滥的唯一门槛）
const RE_CORRECT = /(记错|说错|搞错|弄错|听错|不对啦|才不是)/;

function load() {
  try {
    const v = storage.get(KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function save(list) {
  try {
    storage.set(KEY, list);
  } catch (e) {}
}

// 值得入账的纠正分句：带明确纠错语 + 有实际内容；太长不收（原话口径，别截出假句）
function pickClause(clause) {
  const c = String(clause || "").trim();
  if (!c || c.length > 30 || c.length < 4) return "";
  if (!RE_CORRECT.test(c)) return "";
  return c;
}

// 他发来一段话：命中纠正语的原话入账（去重按全文，容量上限丢最旧）。返回新记条数。
// 分句铁律：逗号**不切句**——「你记错了，是阳朔不是桂林」纠错语和正确版本必须整句入账，
// 切开就把关键内容丢了（与 followup 的轻分句刻意不同：纠正句的逗号是信息）。
function fromText(text, now) {
  const now0 = now || Date.now();
  if (!text) return 0;
  const list = load();
  const clauses = String(text).split(/[。！？；;\n]+/);
  let added = 0;
  for (let i = 0; i < clauses.length; i += 1) {
    const t = pickClause(clauses[i]);
    if (!t) continue;
    const dup = list.find((x) => x.text === t);
    if (dup) {
      dup.at = now0; // 他又强调同一处 → 刷新时间，不算新句
      continue;
    }
    list.push({ text: t, at: now0, served: 0 });
    added += 1;
  }
  if (!added) return 0;
  const kept = list
    .filter((x) => x && x.text)
    .sort((a, b) => b.at - a.at)
    .slice(0, MAX_KEEP);
  save(kept);
  return added;
}

// 注入块：未注入过且未过期的纠正**全量**带出（他纠正后她下一条就该改口），注完标记 served，
// 下轮不再重复；7 天后清理销账（长期记忆走 memory.consolidate 迁移，这里只管即时改口）。
function block(now) {
  const now0 = now || Date.now();
  const list = load();
  let dirty = false;
  const kept = [];
  const pending = [];
  for (let i = 0; i < list.length; i += 1) {
    const x = list[i];
    if (!x || !x.text) { dirty = true; continue; }
    if (now0 - x.at >= KEEP_AFTER) { dirty = true; continue; } // 淡忘放下
    kept.push(x);
    if (!x.served) pending.push(x);
  }
  if (!pending.length) {
    if (dirty && kept.length !== list.length) save(kept);
    return "";
  }
  for (let i = 0; i < pending.length; i += 1) pending[i].served = now0;
  if (dirty || pending.length) save(kept);
  const lines = pending.map((x) => "「" + x.text + "」").join("；");
  return (
    "\n\n【他纠正过你】" + lines + "。这是他说你记错/说错的原话，正确版本他已经给了：" +
    "按对的版本接着聊，别再错一次；不用道歉也不用提自己记错过——改口要无痕。"
  );
}

module.exports = {
  KEY: KEY,
  MAX_KEEP: MAX_KEEP,
  KEEP_AFTER: KEEP_AFTER,
  RE_CORRECT: RE_CORRECT,
  pickClause: pickClause,
  fromText: fromText,
  load: load,
  block: block
};
