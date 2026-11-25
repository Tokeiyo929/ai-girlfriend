"use strict";

// 他的作息（v1.30.0，无状态纯判定）：他连着几天深夜还在发消息，第二天她该心疼/催睡，
// 而不是当无事发生。调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户消息
// 时间戳→作息画像→关心」零实现（v1.27/1.28 调研 grep 过时间类——各家都只有「现在几点」
// 的即时时间感知，GA 的 schedule 也是 agent 自己的作息，没有 user 侧的）；我们自己的
// timeGroup.nowBlock 也只管「此刻是深夜」的即时语气，不知道「他昨晚两点还在发消息」。
// 这个功能连 LLM 都不用——深夜与否就是时间戳算术，确定性可判：取最近 3 天他的消息，
// 统计 00:00–05:30 之间发的条数，分级出「他最近熬大夜/偶尔熬夜」。软提示管语气
// （心疼/调侃/催睡别唠叨），不做硬门控（作息没有该关闭的主动行为）。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 时间戳现算，画像跟着最近几天走。

const NIGHT_START_H = 0;    // 深夜起点（含）
const NIGHT_END_H = 5.5;    // 深夜终点（05:30，不含）——5 点后算「早起赶飞机」级别，不算熬夜
const DAYS = 3;             // 看最近 3 天（他的作息画像跟着最近几天走）
const LATE_DAYS = 2;        // 有深夜消息的天数 ≥2 才叫「连着」——单晚熬夜是偶发，连着熬才值得心疼
const DAY_MS = 24 * 3600 * 1000;

// 一天的小时数（含小数）：0.5 = 凌晨 0 点半
function hourOfDay(ts) {
  const d = new Date(ts);
  return d.getHours() + d.getMinutes() / 60;
}

// 深夜消息：00:00–05:30 之间发出的
function nightHit(ts) {
  const h = hourOfDay(ts);
  return h >= NIGHT_START_H && h < NIGHT_END_H;
}

// 他的深夜模式：从最近 DAYS 天他的消息时间戳现算。
// 返回 null = 没有深夜消息（作息正常，不注入）；否则：
//   { days, nightCount, latestHour } — days=有深夜消息的天数（最近 DAYS 天内），
//   nightCount=深夜消息总条数，latestHour=最近一条深夜消息的小时数（「两点多」级别）。
// 只看 user 消息（她的作息不是他的），失败消息不算（失败的可能重发，时间不可信），
// 太老的消息不算（超 DAYS 天）。
function nightPattern(history, now) {
  const now0 = now || Date.now();
  const cutoff = now0 - DAYS * DAY_MS;
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const dayKeys = {};
  let nightCount = 0;
  let latestTs = 0;
  for (let i = msgs.length - 1; i >= 0; i -= 1) {
    const m = msgs[i];
    if (!m.ts || m.ts < cutoff) break;
    if (!nightHit(m.ts)) continue;
    nightCount += 1;
    if (m.ts > latestTs) latestTs = m.ts;
    dayKeys[Math.floor(m.ts / DAY_MS)] = true;
  }
  const days = Object.keys(dayKeys).length;
  if (!nightCount) return null;
  return { days: days, nightCount: nightCount, latestHour: hourOfDay(latestTs) };
}

// 小时的口语化（「两点多」级别，禁编造精确分——她不会说「你 2 点 37 分还没睡」）
function hourFuzzy(h) {
  const hh = Math.floor(h);
  if (hh === 0) return "刚过零点";
  if (hh === 5) return "快天亮";
  return hh + "点多";
}

// 软提示（分级）：连着 LATE_DAYS 天以上深夜在线=熬大夜（心疼+催睡别唠叨）；
// 偶发=轻提一句就好。无深夜消息返回空串不注入。
// 不写死台词，只给分寸——催睡是关心不是说教，她自己的语气让模型定。
function note(history, now) {
  const p = nightPattern(history, now);
  if (!p) return "";
  const when = hourFuzzy(p.latestHour);
  if (p.days >= LATE_DAYS) {
    return (
      "\n\n【他的作息】他最近 " + p.nightCount + " 次在深夜（" + when + "那会儿）还在发消息，" +
      "连着好几天都熬着。你可以心疼一下、顺口催他早点睡，但别说教、别连环追问「怎么还不睡」，" +
      "一句到为止——他要是说在忙，就让他忙完记得睡。"
    );
  }
  return (
    "\n\n【他的作息】他前一天深夜（" + when + "那会儿）还在线。这轮要是聊到睡觉、作息的话题，" +
    "可以顺口提一句让他别熬太晚，不刻意、不说教。"
  );
}

module.exports = {
  NIGHT_START_H: NIGHT_START_H,
  NIGHT_END_H: NIGHT_END_H,
  DAYS: DAYS,
  LATE_DAYS: LATE_DAYS,
  nightHit: nightHit,
  nightPattern: nightPattern,
  hourFuzzy: hourFuzzy,
  note: note
};
