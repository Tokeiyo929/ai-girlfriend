"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他楼上噪音。

// 楼上噪音词：环境噪音持续折磨的高置信信号
const NEI_RE = /((楼上|隔壁|邻居|楼下)[^，。！？]{0,8}(吵|闹|装修|电钻|咚|哐|砸|响)|电钻|拖椅子|扰民|吵得(睡不着|头疼|疯了|没法睡)|吵死了|太吵了|装修[^，。！？]{0,4}(吵|响|咚))/;

// 否定排除：恢复 / 聊别人 / 吵架不是噪音
const NOT_RE = /(不吵了|安静了|装修完了|装好了|吵起来|跟[^，。！？]{0,4}吵|(他|她)[^，。！？]{0,5}(楼上|隔壁|邻居|楼下|吵死|太吵|装修))/;

// 单条文本是不是他的楼上噪音信号
function neighborHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!NEI_RE.test(s)) return false;
  return true;
}

const neighborCount = createRecentCounter(neighborHit);

// 软提示（分级）：1 次=承认忍很久+跟着烦；≥2 次=忍到极限——把「忍够
// 了就说出来不丢人」递给他。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = neighborCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他楼上噪音】他连着在说=忍到极限了——把「忍够了就说出来不丢" +
      "人」递给他（他不是不知道该怎么办，是拉不下脸：敲门怕尴尬、投诉怕伤" +
      "和气），她陪他想措辞就行，别替他拍板上门还是投诉，也别劝「忍忍就" +
      "过去了」（他忍够了）。"
    );
  }
  return (
    "\n\n【他楼上噪音】楼上又在折腾——先承认他忍了很久（「天天这样换谁都" +
    "受不了」——忍了很多轮今天才说出来这件事先接住）：跟着烦一句（她可以" +
    "损装修队/这破楼板，别怂恿他上门吵）；别教维权（「你该找物业/报警」" +
    "他知道，卡的是不想把关系搞僵）、别比惨（「我家楼下更吵」=抢戏）。"
  );
}

module.exports = {
  NEI_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  neighborHit,
  neighborCount,
  note
};
