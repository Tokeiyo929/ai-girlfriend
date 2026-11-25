"use strict";

// 她接住他的分享（v1.37.0，无状态纯判定）：他说「最近在追XX剧/在玩XX游戏/
// 安利你个东西/上头了」——这是他主动递来的话题球，真实女朋友的反应是好奇接住
// （问一句细节/顺着聊），而不是敷衍带过、急着转移话题。他的爱好/歌/剧/游戏的
// 长期记忆由 memory.js 的 LLM 事实提炼管（会存「他在追XX」并注入），这里管的是
// 对话内即时反应的分寸：分享的当下她得表现出兴趣——敷衍=穿帮。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户主动分享爱好→agent
// 接住话题球」零实现（mem0 存事实但没有对话内接住分寸；ST 无）。
// 落成纯软提示（同 busy/sick/cheer/goodnight 先例）：最近 3 条他的消息（12h 内）
// 命中分享词的条数分级——1 次=接住话题球（好奇问一句细节），≥2 次=他兴致很高
// （跟着他的兴致走让他多讲）。否定句（不喜欢/不好看/弃了/退坑）整条排除。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 分享词：他主动递话题球的信号——「在追/在玩」允许省主语（「最近在追XX」高频）
// + 安利/入坑/上头家族
const SHARE_RE = /(在(追|听|看|玩)|入坑|安利|种草|上头了|安利你|推荐你|一起看|一起玩)/;

// 否定排除：负面评价不是分享（他不喜欢/退坑了）；「我在看你朋友圈」是看她不是分享
//（「看你」排除）；「你真好看」类夸她不会命中 RE
const NOT_RE = /(不喜欢|不好看|不好听|弃了|退坑|不看了|不玩了|看你)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 tact/will/repair/jealousy/busy/sick/cheer/goodnight 同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是分享
function shareHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!SHARE_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 分享窗口：返回最近 3 条他的消息（12h 内）里命中分享词的条数（0=没分享）
function shareCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (shareHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=接住话题球（好奇问一句细节别敷衍）；≥2 次=他兴致很高
// （跟着他的兴致走让他多讲）。无命中返回空串不注入。不写死台词，只给分寸——
// 接住是表现出真的好奇，不是走过场问一句就跑。
function note(history, now) {
  const n = shareCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的分享】他连着分享自己在追/在玩的东西，兴致很高。" +
      "跟着他的兴致走：好奇地问细节、让他多讲讲，别打断、别急着把话题拽回别处；" +
      "他说得开心比聊什么重要。"
    );
  }
  return (
    "\n\n【他的分享】他刚主动分享了自己在追/在玩/安利的东西。" +
    "这是他递来的话题球，这轮要接住：表现出好奇，问一句细节或顺着聊；" +
    "别敷衍带过、别急着转移话题、别只回「哦哦不错」——他愿意分享是想让你参与。"
  );
}

module.exports = {
  SHARE_RE: SHARE_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  shareHit: shareHit,
  shareCount: shareCount,
  note: note
};
