"use strict";
const storage = require("../platform/storage");

// 她的承诺账本（v1.11.0，Mirrai openLoops 反向镜像）：followup 是「他说的他的事她
// 惦记」（v1.5.3），这个是「**她**答应**他**的事她得记得」——AI 伴侣最大的穿帮之一
// 就是「下次带你去吃火锅」转头就忘。她每轮回复后规则提取承诺句入账，隔天起在合适的
// 轮次注入提醒，让她主动兑现或安排；铁律同惦记账本：一次一件、提完冷却、拖久了淡忘。
// 存储形状：[{ text: 她承诺的那句话(≤24字), at: 承诺时间, reminded: 上次提醒时间(0=没提过) }]

const KEY = "aigf_promises";
const MAX_KEEP = 5; // 承诺贵精不贵多
const FIRST_AFTER = 12 * 3600 * 1000; // 当天说的当天兑现太刻意，隔天起才算"记得"
const AGAIN_AFTER = 3 * 24 * 3600 * 1000; // 提过一次，三天内不重复催自己
const DROP_AFTER = 7 * 24 * 3600 * 1000; // 拖一周的承诺再提反而尴尬，淡忘放下

// 双条件：时间词 + 对他的动作词。只认她主动给的动作（给你/带你/请你/陪你/教你…）。
const RE_TIME = /(下次|回头|改天|明天|后天|周末|晚上|今晚|有空|等我|到时候|过两天)/;
const RE_GIVE = /(给你|带你|请你|陪你|教你|帮你|发你|拍给你|说给你听|做给你|去哪|陪你去)/;
const RE_COND = /(如果|要是|万一|吧\?|吧？|\?|？)/; // 条件句/疑问不是承诺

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

// 提取一句真承诺：双条件命中、无条件词、长度 3~24、无数字（prompt 卫生同 followup）。
function pickClause(clause) {
  const c = String(clause || "").trim();
  if (!c || c.length > 24 || c.length < 3) return "";
  if (/\d/.test(c)) return "";
  if (RE_COND.test(c)) return "";
  if (!RE_TIME.test(c)) return "";
  if (!RE_GIVE.test(c)) return "";
  return c;
}

// 她回复完一段话：抽出 0~N 句承诺入账（去重刷新 at，容量上限丢最旧）。返回新记几句。
function fromAiText(text, now) {
  const now0 = now || Date.now();
  if (!text) return 0;
  const list = load();
  const clauses = String(text).split(/[，。！？；;,\n]+/);
  let added = 0;
  let touched = false;
  for (let i = 0; i < clauses.length; i++) {
    const t = pickClause(clauses[i]);
    if (!t) continue;
    const dup = list.find((x) => x.text === t);
    if (dup) {
      dup.at = now0; // 她又提同一约定 → 时间刷新不算新承诺
      touched = true;
      continue;
    }
    list.push({ text: t, at: now0, reminded: 0 });
    added++;
  }
  if (!added && !touched) return 0;
  const kept = (list || []).filter((x) => x && x.text && now0 - x.at < DROP_AFTER);
  kept.sort((a, b) => b.at - a.at);
  save(kept.slice(0, MAX_KEEP));
  return added;
}

// 该不该这轮兑现提醒：隔天才算记得；提过要隔 3 天；拖满 7 天放下。命中落 reminded。
function due(list, now) {
  const now0 = now || Date.now();
  const ls = (list || load()).filter((x) => x && x.text && now0 - x.at < DROP_AFTER);
  let best = null;
  for (let i = 0; i < ls.length; i++) {
    const x = ls[i];
    if (now0 - x.at < FIRST_AFTER) continue;
    if (x.reminded > 0 && now0 - x.reminded < AGAIN_AFTER) continue;
    if (!best || x.at > best.at) best = x;
  }
  return best;
}

// 注入块：到期返回一句自然兑现的指令并落 reminded；没到期返回空串。
function block(now) {
  const now0 = now || Date.now();
  const list = load();
  const x = due(list, now0);
  if (!x) return "";
  x.reminded = now0;
  save(list);
  return (
    "\n\n【你答应他的事】你之前答应过他「" + x.text + "」。这轮聊得合适就自然兑现或提一句安排，" +
    "像你自己一直记着那样；已经做到的就别再当新事说。"
  );
}

module.exports = {
  KEY: KEY,
  MAX_KEEP: MAX_KEEP,
  FIRST_AFTER: FIRST_AFTER,
  AGAIN_AFTER: AGAIN_AFTER,
  DROP_AFTER: DROP_AFTER,
  pickClause: pickClause,
  fromAiText: fromAiText,
  load: load,
  due: due,
  block: block
};
