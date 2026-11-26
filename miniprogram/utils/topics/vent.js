"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她站在他这边。

// 吐槽词：强烈的被冒犯情绪（对人对事都算——他骂谁她站谁）
const VENT_RE = /(气死|气死我了|被气到|服了|离谱|无语|受不了|好烦|烦死了|火大|来气|什么人|什么玩意|有病)/;

// 否定排除：气到可爱是撒娇不是吐槽；家人共现（他骂家人）让位 family(v1.63)
const NOT_RE = /(气到可爱|可爱到|好可爱|真可爱|(我妈|我爸|我爸妈|爸妈|我哥|我姐|我弟|我妹|我奶奶|我爷爷|我姥姥|我姥爷|我外婆|我外公)[^，。！？]{0,12}(气死|服了|离谱|无语|受不了|好烦|烦死了|火大|来气|有病))/;

// 单条文本是不是吐槽
function ventHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!VENT_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const ventCount = createRecentCounter(ventHit);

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
  VENT_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  ventHit,
  ventCount,
  note
};
