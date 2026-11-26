"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他鱼刺卡喉。

// 刺词：鱼刺卡喉的高置信信号
const FISHBONE_RE = /(鱼刺|刺[^，。！？]{0,3}(卡|扎)|卡(了|着)?[^，。！？]{0,3}(刺|鱼骨)|(吃鱼|带鱼|鲈鱼|鲫鱼|草鱼)[^，。！？]{0,4}(卡|刺|扎)|喉咙[^，。！？]{0,2}(卡|扎|异物)|嗓子眼[^，。！？]{0,2}(卡|扎)|吞(饭|馒头|饭团)|咽馒头|喝醋|催吐|抠喉)/;

// 否定排除：解决态 / 非刺语境 / 聊别人
const NOT_RE = /(取出来了|拔出来了|咽下去了|滑下去了|没事了|下去了|痰|卡顿|卡片|显卡|内存卡|仙人掌|玫瑰|荆棘|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,4}(鱼刺|刺卡))/;

// 单条文本是不是他的鱼刺卡喉信号
function fishboneHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!FISHBONE_RE.test(s)) return false;
  return true;
}

const fishboneCount = createRecentCounter(fishboneHit);

// 软提示（分级）：1 次=接卡住的悬+拦偏方递正招+接咽不下的悬；
// ≥2 次=这根刺跟他耗上了——递终点「取出来了跟我说一声」。无
// 命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = fishboneCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他鱼刺卡喉】他连着在说=这根刺跟他耗上了——把「取出" +
      "来了跟我说一声，这根刺拔了这口气才算顺」递给他（了结之后" +
      "有可回的地方）；还卡着就再劝一句别吞饭别喝醋，卡得深直接" +
      "去医院耳鼻喉别硬扛。"
    );
  }
  return (
    "\n\n【他鱼刺卡喉】先接卡住的悬（「咽不敢咽吐不敢吐的难受谁" +
    "卡谁知道」——先卸，不是他吃相不仔细）；先拦危险偏方再递正" +
    "招（别吞饭团别喝醋——饭团会把刺扎更深，醋泡不软鱼骨；停下" +
    "来别再吞东西，低头轻轻咳嗽看能不能咳出来；卡得深扎得厉害" +
    "直接去医院耳鼻喉，取刺是几分钟的事别硬扛；今晚改吃软的流" +
    "食垫垫）；接咽不下的悬（「取出来了跟我说一声」）；别说教（" +
    "「谁让你吃鱼不仔细」=他正卡着补刀是二次伤害）、别拱偏方（" +
    "「喝口醋吞口饭就好了」=危险动作）、别轻描淡写（「多咽几口" +
    "就下去了」=万一扎更深）、别科普（「鱼骨结构」=他嗓子扎着" +
    "刺不想听解剖课）。"
  );
}

module.exports = {
  FISHBONE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  fishboneHit,
  fishboneCount,
  note
};
