"use strict";

// 他在忙的事（v1.5.3，Mirrai openLoops 机制）：他随口提到的事（明天面试/最近在加班/感冒了）
// 记下来，过一阵自然问一句「后来怎么样了」。铁律：一次只提一件、提完冷却三天、
// 超过两周没接上就不翻旧账——跟进是惦记，不是查岗。
// 存储形状：[{ text: 他说的那句话(≤20字,无数字), at: 他说的时间, asked: 上次问的时间(0=没问过) }]

const KEY = "aigf_followups";
const MAX_KEEP = 6;
const FIRST_AFTER = 8 * 3600 * 1000; // 说了至少 8 小时后才会问
const AGAIN_AFTER = 3 * 24 * 3600 * 1000; // 问过一次后，三天内不重复
const DROP_AFTER = 14 * 24 * 3600 * 1000; // 两周没接上就放下

// 值得惦记的事：里程碑词 + 将来时 + 持续时。只认带「我」的分句（我妈/我们组也算他的事）。
const MILESTONE = "感冒|发烧|生病|住院|手术|体检|搬家|出差|加班|面试|考试|答辩|提车|体检报告";
const RE_FUTURE = /(明天|后天|大后天|下周|下个月|周[一二三四五六日天]|[一二三四五六日天]号)/;
const RE_ONGOING = /(最近|这阵子|在准备|在弄|在忙)/;

function load() {
  try {
    const v = wx.getStorageSync(KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function save(list) {
  try {
    wx.setStorageSync(KEY, list);
  } catch (e) {}
}

// 提取一句值得记的话：分句里带「我」且命中三类信号之一；太长/带数字/纯应答不要。
function pickClause(clause) {
  const c = String(clause || "").trim();
  if (!c || c.length > 20 || c.length < 3) return "";
  if (/\d/.test(c)) return ""; // prompt 卫生：注入文本不带数字
  if (!/我|俺/.test(c)) return "";
  if (RE_FUTURE.test(c)) return c;
  if (RE_ONGOING.test(c)) return c;
  if (new RegExp("(" + MILESTONE + ")").test(c)) return c;
  return "";
}

// 他发来一段话：抽出 0~N 句记入账本（去重按全文，容量上限丢最旧）。返回本次新记了几句。
function fromText(text, now) {
  const now0 = now || Date.now();
  if (!text) return 0;
  const list = load();
  const clauses = String(text).split(/[，。！？；;,\n]+/);
  let added = 0;
  for (let i = 0; i < clauses.length; i++) {
    const t = pickClause(clauses[i]);
    if (!t) continue;
    const dup = list.find((x) => x.text === t);
    if (dup) {
      dup.at = now0; // 他又提起同一件事 → 记账时间刷新，不算新句
      continue;
    }
    list.push({ text: t, at: now0, asked: 0 });
    added++;
  }
  if (!added && !list.some((x) => clauses.indexOf(x.text) >= 0)) {
    // 没新句也没刷新：只做容量/时效清理，能少写一次就少写
    const kept = prune(list, now0);
    if (kept.length !== list.length) save(kept);
    return 0;
  }
  const kept = prune(list, now0);
  kept.sort((a, b) => b.at - a.at);
  save(kept.slice(0, MAX_KEEP));
  return added;
}

function prune(list, now) {
  const now0 = now || Date.now();
  return (list || []).filter((x) => x && x.text && (x.asked === 0 || now0 - x.asked < DROP_AFTER));
}

// 该不该这轮问：没问过的要等 8 小时；问过的要隔 3 天；都没有就静默。
// 命中即标记 asked（注入时机=可能开口的时机，宁可少问不追问）。
function due(list, now) {
  const now0 = now || Date.now();
  const ls = prune(list || load(), now0);
  let best = null;
  for (let i = 0; i < ls.length; i++) {
    const x = ls[i];
    if (x.asked === 0) {
      if (now0 - x.at < FIRST_AFTER || now0 - x.at > DROP_AFTER) continue; // 太新不提，太旧放下
    } else {
      if (now0 - x.asked < AGAIN_AFTER) continue;
      if (now0 - x.at > DROP_AFTER) continue;
    }
    if (!best || x.at > best.at) best = x;
  }
  return best;
}

// 注入块：命中就返回一句自然跟进的指令并落 asked；没到期返回空串。buildPayload 每轮调用。
function block(now) {
  const now0 = now || Date.now();
  const list = load();
  const x = due(list, now0);
  if (!x) return "";
  x.asked = now0;
  save(list);
  return (
    "\n\n【他在忙的事】他之前跟你说过「" + x.text + "」。这轮聊得自然就顺口问一句后来怎么样了；" +
    "只这一轮提，别每次都问，也别追问细节。"
  );
}

module.exports = {
  KEY: KEY,
  FIRST_AFTER: FIRST_AFTER,
  AGAIN_AFTER: AGAIN_AFTER,
  pickClause: pickClause,
  fromText: fromText,
  load: load,
  prune: prune,
  due: due,
  block: block
};
