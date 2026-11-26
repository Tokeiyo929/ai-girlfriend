"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他牙疼看牙。

// 牙科词：牙疼看牙的高置信信号
const TOOTH_RE = /(牙疼|牙痛|智齿|拔牙|拔智齿|补牙|根管|种牙|种植牙|看(牙|牙医)[^，。！？]{0,6}(贵|怕|约|又|还要|排队)|牙[^，。！？]{0,4}(发炎|肿|肿了|疼醒|疼得|疼到)|半边脸[^，。！？]{0,6}(肿|疼))/;

// 否定排除：缓解态 / 解决态 / 聊别人
const NOT_RE = /(不疼了|不痛了|好多了|不肿了|不发了|补完了|拔完了|治好了|洗完了|(他|她)[^，。！？]{0,5}(牙疼|拔牙|智齿))/;

// 单条文本是不是他的牙科之苦信号
function toothHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!TOOTH_RE.test(s)) return false;
  return true;
}

const toothCount = createRecentCounter(toothHit);

// 软提示（分级）：1 次=接疼+实用招+拆两难+接怕；≥2 次=这牙把他熬够
// 呛——递终点「看牙回来有可回的地方」。无命中返回空串不注入。不写死
// 台词，只给分寸。
function note(history, now) {
  const n = toothCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他牙科熬】他连着在说=这牙把他熬够呛——把「看完牙回来跟我" +
      "说一声，给你炖点软乎的」递给他（看牙后有可回的地方）；还在拖的" +
      "把「越拖越贵」的账再摆一次，但别催第三遍；别帮他数跑了几个科目" +
      "（他已经在数了）。"
    );
  }
  return (
    "\n\n【他牙疼】先接疼法刁钻（牙疼牵半边脸最熬人，夜里更是没法睡），" +
    "实用动作比安慰管用（含口凉水缓一会/药店丁香油棉球/今晚别吃烫的硬" +
    "的）；「去还是拖」帮他把账摆开（越拖越贵，明天就约上），但去不去" +
    "他自己定；接怕不嘲怕（牙钻是吓人，可以问问能不能上麻）；别轻描淡" +
    "写（「牙疼不是病」=疼是真的）、别说教（「少吃糖」=补刀）、别催（" +
    "「赶紧去啊」=他怕着呢）。"
  );
}

module.exports = {
  TOOTH_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  toothHit,
  toothCount,
  note
};
