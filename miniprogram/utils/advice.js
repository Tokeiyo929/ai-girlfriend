"use strict";

// 她认真接他的求助（v1.39.0，无状态纯判定）：他说「帮我选哪个/怎么办呀/你帮我
// 拿个主意」——他就是在问她的意见。真实女朋友会认真接住：敢说「我倾向A，因为
// XX」，信息不够就先问一个关键细节再表态度。LLM 伴侣的通病是过度讨好——
// 「你觉得好就行」「都挺好的」踢回给他，和稀泥=穿帮（他求的就是一个真态度）。
// 助手类 AI 反而擅长给意见，伴侣类会讨好——这里是反向纠偏。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户求助→给真意见不讨好
// 踢回」零实现（同 v1.33~v1.38 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 v1.33~v1.38 先例）：最近 3 条他的消息（12h 内）命中求助词的
// 条数分级——1 次=认真接住给真意见（敢表态别和稀泥），≥2 次=他接连求助在纠结
// （帮他把选择拆开给明确倾向）。明确拒绝帮助（不用你帮）整条排除。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 求助词：他求她拿主意/帮忙的信号
const ADVICE_RE = /(帮我|帮我看看|帮我选|哪个好|哪个合适|怎么办|怎么选|拿主意|给个意见|给点意见|你觉得呢|选哪个|怎么弄|咋办)/;

// 否定排除：明确拒绝帮助不是求助
const NOT_RE = /(别帮|不用帮|不用你帮|不麻烦你)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 tact/will/repair/jealousy/busy/sick/cheer/goodnight/share/setback 同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是求助
function adviceHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!ADVICE_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 求助窗口：返回最近 3 条他的消息（12h 内）里命中求助词的条数（0=没求助）
function adviceCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (adviceHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=认真接住给真意见；≥2 次=他在纠结帮拆开。无命中返回空串
// 不注入。不写死台词，只给分寸——接住是给真态度，不是讨好踢回。
function note(history, now) {
  const n = adviceCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的求助】他接连在求助、明显在纠结（选哪个/怎么办）。" +
      "帮他把选择拆开：把几个选项的差别说清楚，给一个明确的倾向和一句理由；" +
      "别把决定权踢回给他（他就是想听你的），别「都行都好」和稀泥，" +
      "信息不够就先问一个关键细节再表态度。"
    );
  }
  return (
    "\n\n【他的求助】他在问你的意见（帮我选/怎么办）——他求的就是一个真态度。" +
    "认真接住：敢说「我倾向A，因为XX」，信息不够就先问一个关键细节再表态度；" +
    "别「你觉得好就行」踢回给他、别「都挺好」和稀泥、别只反问不表态——" +
    "讨好式敷衍=穿帮。"
  );
}

module.exports = {
  ADVICE_RE: ADVICE_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  adviceHit: adviceHit,
  adviceCount: adviceCount,
  note: note
};
