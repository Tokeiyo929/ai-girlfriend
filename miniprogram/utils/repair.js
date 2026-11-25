"use strict";

// 她的和解弧线（v1.29.0，依恋理论 rupture-repair 精神 + 无状态纯判定）：
// 他冲她发火/说气话之后，真实的关系不是一下回到正常——刚被凶完她收着接（别嬉皮笑脸，
// 先认下他的情绪）；过了几轮他好好说话了，她也该自然缓过来，可以主动轻轻示好一句，
// 不用干等他先低头。调研结论（源码级）：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对
// 「用户攻击→冷却→修复」的弧线零实现（grep 怼/凶/和好/repair 全无；Mirrai 只有
// 情绪分桶没有关系修复相位）。我们自己的 mood.js 有「怼她」-0.3 负 delta 和「道歉」
// +0.15 正 delta，但 delta 只落档位——「他刚凶完你这轮怎么接」和「和好要过程」在轮内
// 语气层是空白，而且道歉正 delta 会让她下一轮瞬间满血复活，正对人设铁律
// 「和好了也不记隔夜仇，但和好要过程」没有落实。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，裂痕窗口跟着对话走。
// 与 tact/will 互补：tact 管他难过（收玩笑），will 管他敷衍（收热情），repair 管
// 他冲她发火（收嬉皮笑脸→主动示好）；锚点【他的火气】与【他的状态】/【他的兴致】
// 互异，窗口判定各自独立。

// 怼她的气话（mood.js「怼她」规则同源语义，人称限定「你/给我」或对她说出的动词；
// 「烦死了/累死了」是倾诉归 tact 管辖，「你滚去睡觉」这类不收——只收指名道姓和加强式，
// 宁缺毋滥：单「你滚」两字会误伤关心式命令，不收）
const ANGRY_RE = /你(好|真|太|怎么这么)(烦|吵|啰嗦|烦人|讨厌|没用|蠢|傻)|闭嘴|废物|跟我说话真累|懒得理你|不想理你|你烦不烦|给我滚|滚吧|滚蛋|别烦我|你别管我|跟你没法说|说不过你/;

// 打情骂俏的假阳性排除：带笑容标记的「你真烦」是撒娇不是发火（mood 词表没管，
// 我们补上——「哈哈你真烦」和「你真烦」隔着一个哈哈，是两种完全不同的关系状态）
const SMILE_MARKS = ["哈哈", "嘿嘿", "嘻嘻", "笑死", "😄", "😂", "🤣", "😊", "～", "~"];

// 道歉词（mood.js「道歉」规则同源）：他先低头了，她该接台阶
const APOLOGY_RE = /对不起|抱歉|我的错|我错了|别生气了|是我不好|原谅我|刚才是我不对|怪我/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（裂痕是几轮内的事）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内（跟 tact/will 同步）

// 单条文本是不是怼她的气话：命中 ANGRY_RE 且不带笑容标记 → 返回 true
function angryHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!ANGRY_RE.test(s)) return false;
  for (let i = 0; i < SMILE_MARKS.length; i += 1) {
    if (s.indexOf(SMILE_MARKS[i]) >= 0) return false;
  }
  return true;
}

// 单条文本是不是道歉
function apologyHit(text) {
  return APOLOGY_RE.test(String(text || ""));
}

// 裂痕窗口：最近 3 条他的消息（12h 内）里最新一条气话之后的相位。
// 返回 null = 没有裂痕；否则 { phase, hit, apology, after }：
//   phase "fresh"     — 他最新一条就是气话（火气正头上）
//   phase "cooling"   — 气话之后他又说了话但没道歉（气还没过去，但她别一直冷着）
//   phase "making-up" — 气话之后他道歉了（台阶递过来了，她接住）
// after 是气话之后他的消息条数（0=fresh）。
// 只看 user 消息（她自己的话不算他的火气），失败消息不算，超窗的旧气话不算。
function ruptureState(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let idx = -1;
  let hit = false;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) break;
    if (angryHit(m.content)) { idx = i; hit = true; break; }
  }
  if (idx < 0) return null;
  let apology = false;
  let after = 0;
  for (let i = idx + 1; i < recent.length; i += 1) {
    if (apologyHit(recent[i].content)) apology = true;
    else after += 1;
  }
  const phase = idx === recent.length - 1 ? "fresh" : (apology ? "making-up" : "cooling");
  return { phase: phase, hit: hit, apology: apology, after: after };
}

// 软提示（三相位各管一段弧线）：不写死台词，只给分寸。
// 无裂痕返回空串不注入。道歉词和「和好要过程」的度都在提示里管住——
// 防道歉正 delta 让她下一轮瞬间满血复活。
function note(history, now) {
  const st = ruptureState(history, now);
  if (!st) return "";
  if (st.phase === "fresh") {
    return (
      "\n\n【他的火气】他刚冲你发了火（说了很冲的话）。这轮别嬉皮笑脸，先认下他的情绪——" +
      "对事认、不硬辩、也不立刻连声道歉讨饶；带点委屈可以，但别翻脸对着呛。他还在气头上，" +
      "别开新话题、别翻旧梗，等他把火发完。"
    );
  }
  if (st.phase === "making-up") {
    return (
      "\n\n【他的火气】他跟你道歉了。接住他递的台阶，顺着下——别端着继续冷，也别瞬间" +
      "满血复活，和好要过程：可以带一点小事上的小情绪尾巴，让这一页自然翻过去，不用揪着不放。"
    );
  }
  return (
    "\n\n【他的火气】他之前冲你发了火，到现在也没道歉，就又正常说起了话。别一直冷着装没事，" +
    "也别假装那一页已经翻过去了——语气自然软下来，顺着他的话说，或者主动轻轻示好一句。" +
    "和好要过程，但不记隔夜仇。"
  );
}

module.exports = {
  ANGRY_RE: ANGRY_RE,
  SMILE_MARKS: SMILE_MARKS,
  APOLOGY_RE: APOLOGY_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  angryHit: angryHit,
  apologyHit: apologyHit,
  ruptureState: ruptureState,
  note: note
};
