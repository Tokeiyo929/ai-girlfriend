"use strict";
const storage = require("../platform/storage");

// 他的承诺账本（v1.32.0，promises.js 的镜像方向）：v1.11.0 记的是「她答应他的」——
// 她自律兑现；这个是「**他**答应**她**的」——她上心等着。AI 伴侣另一半穿帮：他说
// 「下次带你去吃火锅」她毫无反应，既不期待也记不得他到底有没有做。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「从他的话里自动提取承诺+
// 时效提醒」零实现（Mirrai openLoops 是 agent 侧任务清单不是用户承诺；mem0 存
// 事实无时间义务；v1.11.0 调研过 openLoops 方向），自家 promises.js 只管反向。
// 与 promises 的分寸差：她的承诺是她自律（自然兑现就行），他的承诺是她的期待——
// 到点没下文她会**小小失落**地提一句（「你上周说要带我吃的呀」），但铁律同吃醋：
// 别催债、别翻旧账，一句到为止；拖久了淡忘放下（她的性格不揪着不放）。
// 存储：[{ text: 他承诺的那句话(≤24字), at: 承诺时间, reminded: 上次提醒时间 }]
// 无状态判定之外的少量持久化与 promises.js 同构（账本必须跨轮记忆）。

const KEY = "aigf_pledge";
const MAX_KEEP = 5;          // 承诺贵精不贵多（同 promises）
const FIRST_AFTER = 24 * 3600 * 1000;  // 当天催太急，隔天起才算"还惦记着"
const AGAIN_AFTER = 3 * 24 * 3600 * 1000; // 催过一次，三天内不重复——催债感是大忌
const DROP_AFTER = 5 * 24 * 3600 * 1000;  // 拖五天的承诺再提就是翻旧账，淡忘放下

// 双条件同 promises.js：时间词 + 对她的动作词（他的「带你去/给你/请你」正好同表）。
const RE_TIME = /(下次|回头|改天|明天|后天|周末|晚上|今晚|有空|等我|到时候|过两天)/;
const RE_GIVE = /(给你|带你|请你|陪你|教你|帮你|发你|拍给你|说给你听|做给你|去哪|陪你去)/;
const RE_COND = /(如果|要是|万一|吧\?|吧？|\?|？)/; // 条件句/疑问不是承诺
const RE_NOT = /(上次|之前|本来|差点|早知道|要不是)/; // 回忆/遗憾不是承诺（「上次带你去了」）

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

// 提取一句他给她的真承诺：双条件命中、无条件词/回忆词、长度 3~24、无数字（prompt 卫生同 promises）。
function pickClause(clause) {
  const c = String(clause || "").trim();
  if (!c || c.length > 24 || c.length < 3) return "";
  if (/\d/.test(c)) return "";
  if (RE_COND.test(c)) return "";
  if (RE_NOT.test(c)) return "";
  if (!RE_TIME.test(c)) return "";
  if (!RE_GIVE.test(c)) return "";
  return c;
}

// 他发来一段话：抽出 0~N 句承诺入账（去重刷新 at——他又提同一约定=他没忘，时间不算新承诺；
// 容量上限丢最旧）。返回新记几句。
function fromText(text, now) {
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
      dup.at = now0;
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

// 该不该这轮提醒：隔天才算惦记；提过要隔 3 天（催债感大忌）；拖满 5 天放下。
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

// 注入块：到期返回一句带小失落的温柔提醒并落 reminded；没到期返回空串。
// 不写死台词，只给度——她可以撒娇可以说「你忘了呀」，但别催债别翻旧账。
function block(now) {
  const now0 = now || Date.now();
  const list = load();
  const x = due(list, now0);
  if (!x) return "";
  x.reminded = now0;
  save(list);
  return (
    "\n\n【他答应你的事】他之前说过「" + x.text + "」，到现在还没下文。" +
    "聊得合适就轻轻提一句——带点小期待或小小的「你该不会忘了吧」都行，" +
    "像随口一提那样；但别催债、别翻旧账、别连环追问，一句到为止。" +
    "他要是给了新说法或正忙着，就顺着接，别揪着。"
  );
}

module.exports = {
  KEY: KEY,
  MAX_KEEP: MAX_KEEP,
  FIRST_AFTER: FIRST_AFTER,
  AGAIN_AFTER: AGAIN_AFTER,
  DROP_AFTER: DROP_AFTER,
  pickClause: pickClause,
  fromText: fromText,
  load: load,
  due: due,
  block: block
};
