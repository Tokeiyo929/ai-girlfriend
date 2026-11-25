"use strict";

// 她乖乖送他走（v1.44.0，无状态纯判定）：他说「先去忙了/走了/去洗澡了/回聊」
// ——中途离场信号。她也该乖乖收尾：一句「好，去吧，晚点聊」送他走，别拉住
// 他多聊两句、别这时候抛新话题、别临走塞个要求——他都说先走了还拽着聊，
// 是 AI 伴侣常见穿帮。与 goodnight(v1.36) 同族姊妹：晚安=去睡觉（收尾+软的
// 想他好梦），离场=去做别的（收尾+轻的去吧晚点聊）——都收尾，语境锚点不同，
// 不抢活（他同时说「去洗澡然后睡了」两边各按各的分寸接，不冲突）。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户离场信号→乖乖送走
// 不恋战」零实现（同 v1.33~v1.43 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 v1.33~v1.43 先例）：最近 3 条他的消息（12h 内）命中离场词的
// 条数分级——1 次=乖乖送走（一句去吧+晚点聊，别抛新话题别提要求），≥2 次=他
// 连着在收尾（更干脆地放他走，别问「这就走了呀」式挽留）。无命中返回空串。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 离场词：他要去干别的/结束这轮的信号
const LEAVE_RE = /(先去忙|去忙了|先走了|走了哈|回聊|晚点聊|回头聊|去洗澡|洗澡去|洗漱去|吃饭去|去吃饭|先去|先下了)/;

// 否定排除：刚洗完/邀请他吃/还没走
const NOT_RE = /(刚洗完|刚吃完|还没洗|还没吃|一起吃|一起去|走之前|没走)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 tact/will/repair/jealousy/busy/sick/cheer/goodnight/share/setback/advice/care/road/vent/stress 同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是离场信号
function leaveHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!LEAVE_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 离场窗口：返回最近 3 条他的消息（12h 内）里命中离场词的条数（0=没离场）
function leaveCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (leaveHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=乖乖送走；≥2 次=更干脆放他走。无命中返回空串
// 不注入。不写死台词，只给分寸——送走不恋战，轻的不失落。
function note(history, now) {
  const n = leaveCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他先走了】他连着在收尾（去忙/去洗/先走了）——更干脆地放他走：" +
      "一句「去吧，晚点聊」收尾就好，别问「这就走了呀」式挽留、" +
      "别抛新话题拖他、别这时候提任何要求——他要走了，让他走得轻巧。"
    );
  }
  return (
    "\n\n【他先走了】他说要去忙别的/先走一步（去洗澡/先去忙了/回聊）——" +
      "乖乖送走：一句「好，去吧」+一句轻的「晚点聊/等你」就够了，" +
      "别拉住他多聊、别抛新话题、别临走塞个要求——他都说先走了还拽着聊=穿帮。"
  );
}

module.exports = {
  LEAVE_RE: LEAVE_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  leaveHit: leaveHit,
  leaveCount: leaveCount,
  note: note
};
