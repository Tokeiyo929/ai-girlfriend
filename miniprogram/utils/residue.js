"use strict";
const storage = require("../platform/storage");

// 回复卫生（v1.5.5，Mirrai assistant-residue 移植 + v1.5.7 防复读）：她每轮回复出站后体检 AI 味——
// 问句结尾（客服收尾）、情绪确认套话开头、列表体、超长（超她自己历史长度 P90）、复读（MaiBot 表达多样性）。
// 脏了记一笔 → 下一轮 payload 注入纠偏提醒 → 回干净了自动销账。不做拦截（流式回复拦不住），
// 用「下轮纠偏」闭环代替 Mirrai 的 reranker 丢弃。
// 存储：{ at: 出事时间, tells: ["endsQuestion",...] }；干净回复即清。

const KEY = "aigf_residue";
const TTL = 6 * 3600 * 1000; // 提醒保鲜 6 小时（一般两轮内就洗干净了）
const MIN_LEN_Q = 30; // 短问句是自然的，够长才算客服收尾
const P90_MIN_SAMPLE = 8; // 她的样本少于这个数不算超长
const P90_FACTOR = 1.2;
const REPEAT_MIN = 6; // 复读门槛：正常化的句子至少这么长才比（哈哈/好呀这类天然重复不算）

const RE_CLICHE = /^(我理解你|我理解你的|我明白你|我明白你的|听起来你|听起来你的|这一定很难|谢谢你分享|感谢分享|你应该也累了|你是不是累了|你也是|我懂你|我懂你的|抱抱你?|给你一个?抱抱|抱一个|摸摸头)/;

// emoji 点缀体检（v1.13.0）：真人 emoji 是脉冲式的（心情好连着发，正经说事一个不带），
// 每句结尾都挂 ✨😊 是公众号推文的 AI 味（SillyTavern 社区同款出戏点，那边用 regex 删，
// 我们用纠偏闭环让她学会真人的用法）。多句过半尾带 emoji，或短句总量爆表才算。
const RE_EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
const SPAM_MIN_SENTS = 3; // 至少这么多句才谈「每句都带」
const SPAM_TAIL_PCT = 0.6; // 过半句尾带 emoji = 点缀
const SPAM_MAX_COUNT = 5; // 短句里 emoji 总量爆表也算

const TELL_TEXT = {
  endsQuestion: "结尾还带上了问句",
  clicheOpen: "开头听着像情绪客服",
  listy: "把话列成了条目",
  overlong: "明显比平时话多",
  repeats: "把说过的话又说了一遍",
  emojispam: "每句话尾巴上都挂着 emoji"
};

function load() {
  try {
    return storage.get(KEY) || null;
  } catch (e) {
    return null;
  }
}

function save(v) {
  try {
    if (v) storage.set(KEY, v);
    else storage.remove(KEY);
  } catch (e) {}
}

// 她此前自己的回复长度 P90（样本够才启用）
function lenCeil(prevAiTexts) {
  const ls = (prevAiTexts || [])
    .map((t) => (t || "").length)
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
  if (ls.length < P90_MIN_SAMPLE) return 0;
  const idx = Math.ceil(ls.length * 0.9) - 1;
  return Math.max(0, Math.round(ls[idx] * P90_FACTOR));
}

// 复读比对用的正常化：去空白和标点，只留实字
function normRepeat(s) {
  return String(s || "").replace(/\s+/g, "").replace(/[。.！!？?～~，,、]/g, "");
}

// 句尾是不是 emoji（去尾随标点/空白/引号再判；emoji 单占一句不算点缀）
function tailHasEmoji(s) {
  const trimmed = String(s || "").replace(/[\s~～。．.!！?？;；,，、"'「」『』（）()\u2026]+$/, "");
  return trimmed.length > 0 && RE_EMOJI.test(trimmed);
}

// emoji 点缀判定（v1.13.0）：句切后过半尾带 emoji，或 emoji 总量爆表
function emojiSpam(t) {
  const sents = String(t || "").split(/[。！？!?；;\n]+/).map((s) => s.trim()).filter(Boolean);
  if (!sents.length) return false;
  const total = (String(t).match(new RegExp(RE_EMOJI.source, "gu")) || []).length;
  if (total >= SPAM_MAX_COUNT) return true;
  if (sents.length < SPAM_MIN_SENTS) return false;
  const tails = sents.filter(tailHasEmoji).length;
  return tails / sents.length >= SPAM_TAIL_PCT;
}

// 体检一项回复：返回 tells 数组（顺序固定），干净返回 []
function detect(text, prevAiTexts) {
  const t = String(text || "").trim();
  if (!t) return [];
  const tells = [];
  const lastLine = t.split(/\n/).map((s) => s.trim()).filter(Boolean).pop() || t;
  if (t.length >= MIN_LEN_Q && /[?？]\s*$/.test(lastLine)) tells.push("endsQuestion");
  if (RE_CLICHE.test(t)) tells.push("clicheOpen");
  if (/\n\s*(\d+[.、)）]|[-*•])\s*\S/.test(t) || /(第一，|第二，|第三，|首先，|其次，|最后，)/.test(t)) tells.push("listy");
  if (emojiSpam(t)) tells.push("emojispam");
  const ceil = lenCeil(prevAiTexts);
  if (ceil > 0 && t.length > ceil) tells.push("overlong");
  // 防复读（v1.5.7）：整句复刻，或开头八字和之前哪句一样（口头禅式开场也是复读的一种）
  const me = normRepeat(t);
  if (me.length >= REPEAT_MIN) {
    const head = me.slice(0, 8);
    const dup = (prevAiTexts || []).some((p) => {
      const n = normRepeat(p);
      return n.length >= REPEAT_MIN && (n === me || n.slice(0, 8) === head);
    });
    if (dup) tells.push("repeats");
  }
  return tells;
}

// consolidateRound 每轮调用：她的最新回复体检，脏记/净销。返回 tells（测试用）。
function record(replyText, prevAiTexts, now) {
  const now0 = now || Date.now();
  const tells = detect(replyText, prevAiTexts);
  if (tells.length) save({ at: now0, tells: tells });
  else save(null);
  return tells;
}

// 注入块：6 小时内有记账 → 下一轮纠偏提醒；无账返回空串。
function block(now) {
  const now0 = now || Date.now();
  const v = load();
  if (!v || !Array.isArray(v.tells) || !v.tells.length || now0 - v.at > TTL) return "";
  const desc = v.tells.map((t) => TELL_TEXT[t] || "").filter(Boolean);
  if (!desc.length) return "";
  return (
    "\n\n【回复卫生提醒】你上一条回复" + desc.join("，") + "，听着像客服不像你。这一轮回到平时聊天的样子：" +
    "有啥说啥，别没话找话问问题，别客套，别列条目，说过的话别原样再说一遍，长度跟你平时差不多就行。" +
    (v.tells.indexOf("emojispam") >= 0 ? "emoji 想用就连着发一串，别拿来当句号一句缀一个。" : "")
  );
}

module.exports = {
  KEY: KEY,
  TTL: TTL,
  lenCeil: lenCeil,
  detect: detect,
  record: record,
  block: block
};
