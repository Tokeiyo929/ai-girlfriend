"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她认真接他的求助。

// 求助词：他求她拿主意/帮忙的信号
const ADVICE_RE = /(帮我|帮我看看|帮我选|哪个好|哪个合适|怎么办|怎么选|拿主意|给个意见|给点意见|你觉得呢|选哪个|怎么弄|咋办)/;

// 否定排除：明确拒绝帮助不是求助
const NOT_RE = /(别帮|不用帮|不用你帮|不麻烦你)/;

// 单条文本是不是求助
function adviceHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!ADVICE_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const adviceCount = createRecentCounter(adviceHit);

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
  ADVICE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  adviceHit,
  adviceCount,
  note
};
