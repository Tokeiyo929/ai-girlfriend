"use strict";

// 她的晚安收尾（v1.36.0，无状态纯判定）：他说「睡了/晚安/困了」——真实女朋友的
// 反应是乖乖道晚安收尾（晚安+一句软的+明天见），而不是继续抛新话题、问问题、
// 提要求，把人拽回来硬聊。这是全时段最高频的对话结束信号，之前零实现：他都说
// 晚安了她还发长篇，是 AI 伴侣最常见穿帮之一。
// 与 sick.js（v1.34.0）正交：「睡不着/失眠」是病痛诉求（sick 收），「晚安/困了/
// 要睡了」是结束信号（本模块收）——NOT_RE 明确排除「睡不着」防抢 sick 的活。
// 与 busy（v1.33）/sick/cheer（v1.35）方向兼容：同为「他状态不好或要下线」，
// 她都收敛让路，锚点互异不冲突。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户道晚安→收尾不恋战」
// 零实现（同 v1.33~v1.35 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 busy/sick/cheer 先例）：最近 3 条他的消息（12h 内）命中晚安
// 词的条数分级——1 次=道晚安乖乖收尾（一句软的就够），≥2 次=他明确要下线
// （连说困了+睡了，这轮就是纯收尾轮）。否定句（睡不着/还没睡/今晚不睡）整条排除。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 晚安词：结束信号（晚安/睡了家族/困了家族/洗漱=准备睡）
const NIGHT_RE = /(晚安|睡了|先睡|去睡|困了|好困|犯困|洗漱|眼皮|哈欠)/;

// 否定排除：睡不着/失眠是病痛（归 sick.js 管），还不睡/还没睡是陪伴不是结束，
// 「睡了吗/睡了么/睡了没」是他在敲门问她（v1.47 起归 knock.js 管，语义相反：
// 他在问她在不在，不是他要睡——NIGHT_RE 的「睡了」会误伤，整条排除）
const NOT_RE = /(睡不着|不睡|还没睡|失眠|熬夜|通宵|睡了吗|睡了么|睡了没|睡醒了吗)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 tact/will/repair/jealousy/busy/sick/cheer 同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是晚安信号
function nightHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!NIGHT_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 晚安窗口：返回最近 3 条他的消息（12h 内）里命中晚安词的条数（0=没道晚安）
function nightCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (nightHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=道晚安乖乖收尾（一句软的就够）；≥2 次=他明确要下线
// （这轮就是纯收尾轮）。无命中返回空串不注入。不写死台词，只给分寸——
// 道晚安是温柔收尾，不是意犹未尽地拽人回来。
function note(history, now) {
  const n = nightCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的晚安】他连着说困了要睡了，明确要下线了。" +
      "这轮就是纯收尾：道一声晚安（可以带点想他/明天见），别再问他任何问题、" +
      "别抛新话题、别发长段、别这时候提任何要求——让对话干净温柔地结束，" +
      "晚安之后别表现出等他回。"
    );
  }
  return (
    "\n\n【他的晚安】他说了要睡了/晚安。" +
    "乖乖道晚安收尾：一句晚安+一句软的就够（想他/做个好梦/明天见）；" +
    "要是他说困了、眼皮打架，顺口催他去睡，别挽留；" +
    "别抛新话题、别问他问题、别这时候提任何要求——睡意来了别让人多等。"
  );
}

module.exports = {
  NIGHT_RE: NIGHT_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  nightHit: nightHit,
  nightCount: nightCount,
  note: note
};
