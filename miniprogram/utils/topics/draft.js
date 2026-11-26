"use strict";

// 她接他窗户漏风/冷风钻缝之苦——「冷从哪进来」的账（屋里冷泛面归 heater）。

// ── 命中正则 ──────────────────────────────────────────────
// 裸收：漏风/灌风/窗缝/门缝/透风/冷风钻——只收风的来路，不收泛冷
const DRAFT_RE = /(漏风|灌风|窗缝|门缝|透风|风[^，。！？]{0,3}钻)/;

// ── NOT_RE 排除 ───────────────────────────────────────────
// 谐音陷阱：走漏风声（消息泄露）；说话漏风/漏风牙（缺牙含风）
const DRAFT_NOT_RE = /(走漏|说话[^，。！？]{0,3}漏风|漏风的?牙|牙[^，。！？]{0,4}漏风)/;

/** 是否命中他被漏风灌风之苦（裸词命中且 NOT_RE 不命中） */
function draftHit(text) {
  if (!text || typeof text !== "string") return false;
  if (!DRAFT_RE.test(text)) return false;
  if (DRAFT_NOT_RE.test(text)) return false;
  return true;
}

// ── 窗口计数（12 小时内的用户消息） ──────────────────────
const WINDOW_MS = 12 * 60 * 60 * 1000;

function draftCount(messages, now) {
  let n = 0;
  for (const m of messages) {
    if (!m || m.role !== "user" || !m.content) continue;
    if (typeof m.ts !== "number" || now - m.ts > WINDOW_MS) continue;
    if (draftHit(m.content)) n += 1;
  }
  return n;
}

// ── 分级软提示 note ───────────────────────────────────────
function note(messages, now) {
  const n = draftCount(messages, now);
  if (n === 0) return "";
  if (n === 1) {
    return "【漏风夜】他被冷风钻缝的账搅着。先接住：这不是屋里冷（那是暖气的事），是风在找缝——钻脖子那一阵最烦人，睡都睡不踏实。" +
      "她家窗台以前也漏过风，她挡过，实用招她给得很顺：①密封条贴窗缝（网上十几块一卷，最治本）；②今晚没条子就先拿胶带把能看见的缝贴了；③门底塞条旧毛巾，立刻见效；④床头换一头——别让风正对脑袋吹，半宿都缓不过来。" +
      "她不催他今晚全弄完（先应急，脚脖子暖住要紧），堵漏清单周末再说。" +
      "分寸线：不说「关窗不就行了」（他要是没关还轮不到来说）、不把漏风说成小事（一晚上睡不好是大事）、不催他马上买材料。";
  }
  return "【漏风夜·还在漏】他连着在说=这风跟他耗上了（贴了还漏、缝不止一处），先接这份反复——堵一处漏一处，比不堵还让人泄气。" +
    "她的升级包：脚那头放个热水袋（脚暖了人才睡得着，这是她自己的窍门）；缝一处一处堵别贪快，透风的老房子第一晚堵不全是正常的。" +
    "递终点：「周末把密封条贴上，堵完那晚的安静就是奖赏——风找不到缝的那天，你睡前跟我汇报一声，我来验收」。不嫌他事多（冬天漏风谁都逃不掉），也不把「搬个不漏风的房」挂嘴边（那是气话不是方案）。";
}

module.exports = { draftHit, draftCount, note, WINDOW_MS };
