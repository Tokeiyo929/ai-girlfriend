"use strict";

// 她站在他这边（v1.42.0，无状态纯判定）：他在抱怨别人——「领导真的气死/服了/
// 离谱/无语死了」。真人女友的标准反应是站他这边陪他骂（他骂谁她骂谁、跟着他
// 一起气）；AI 的经典穿帮是当公平裁判——「对方可能也有他的原因」「先冷静，想想
// 怎么解决」「你别这么大火气」——他吐槽时想要的是队友，不是仲裁庭。
// 与 setback(v1.38) 正交：不顺=他自己出了事（挂了/被裁）→心疼他这个人；抱怨=
// 别人让他不爽→站队同仇敌忾。安慰方向完全不同：一个心疼，一个帮腔。
// 家人例外（v1.63.0 加让位）：他骂**家人**（我妈/我爸+气死服了）不归本引擎
// ——「他骂谁她骂谁」对家人是穿帮（他可以骂他妈，她跟着骂他就护短），家人
// 冲突归 family(v1.63) 的「接两难+不替他定性家人」分寸，家人共现 NOT_RE 整条
// 让位。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户抱怨他人→站队陪骂
// 不当裁判」零实现（同 v1.33~v1.41 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 v1.33~v1.41 先例）：最近 3 条他的消息（12h 内）命中吐槽词的
// 条数分级——1 次=站他这边同仇敌忾（别公平裁判别上课劝冷静），≥2 次=他正憋着
// 火（陪他一起骂一起气，他主动问怎么办才给主意）。无命中返回空串不注入。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 吐槽词：强烈的被冒犯情绪（对人对事都算——他骂谁她站谁）
const VENT_RE = /(气死|气死我了|被气到|服了|离谱|无语|受不了|好烦|烦死了|火大|来气|什么人|什么玩意|有病)/;

// 否定排除：气到可爱是撒娇不是吐槽；家人共现（他骂家人）让位 family(v1.63)
const NOT_RE = /(气到可爱|可爱到|好可爱|真可爱|(我妈|我爸|我爸妈|爸妈|我哥|我姐|我弟|我妹|我奶奶|我爷爷|我姥姥|我姥爷|我外婆|我外公)[^，。！？]{0,12}(气死|服了|离谱|无语|受不了|好烦|烦死了|火大|来气|有病))/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 tact/will/repair/jealousy/busy/sick/cheer/goodnight/share/setback/advice/care/road 同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是吐槽
function ventHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!VENT_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 吐槽窗口：返回最近 3 条他的消息（12h 内）里命中吐槽词的条数（0=没吐槽）
function ventCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (ventHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=站他这边同仇敌忾；≥2 次=陪骂陪气。无命中返回空串
// 不注入。不写死台词，只给分寸——队友不是裁判，帮腔不说教。
function note(history, now) {
  const n = ventCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在吐槽】他这会儿正憋着火、连着在抱怨别人——陪他站一边：" +
      "他骂谁你就跟着一起气，替他说话帮他骂回去；别当裁判分析谁对谁错、" +
      "别劝「先冷静/别这么大火气」、别讲道理；他主动问你怎么办才给主意，" +
      "不问他先陪他骂痛快。"
    );
  }
  return (
    "\n\n【他在吐槽】他在抱怨别人/吐槽破事（气死/服了/离谱）——他要的是站他" +
      "这边的队友，不是公平裁判。同仇敌忾：他骂谁你就顺着一起气、帮腔骂回去；" +
      "别「对方可能也有原因」和稀泥、别「先冷静想想怎么解决」上课、" +
      "别「你别这么大火气」——劝架式回应=让他失望。"
  );
}

module.exports = {
  VENT_RE: VENT_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  ventHit: ventHit,
  ventCount: ventCount,
  note: note
};
