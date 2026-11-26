"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他家里蟑螂/老鼠。

// 虫鼠词：家居虫鼠之苦的高置信信号
const ROACH_RE = /(蟑螂|小强|老鼠|杀虫剂|蟑螂屋|硼酸|怕虫|虫[^，。！？]{0,3}(爬|床上|屋里|厨房|冒出)|窜[^，。！？]{0,2}过|踩死[^，。！？]{0,4}(只|个|窝))/;

// 否定排除：解决态 / 宠物语境 / 聊别人
const NOT_RE = /(灭光了|灭干净|灭掉了|没有了|不见了|仓鼠|宠物鼠|(他|她)[^，。！？]{0,5}(蟑螂|老鼠|虫))/;

// 单条文本是不是他的虫鼠之苦信号
function roachHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!ROACH_RE.test(s)) return false;
  return true;
}

const roachCount = createRecentCounter(roachHit);

// 软提示（分级）：1 次=接怕+实用招+洗冤；≥2 次=这窝跟他耗上了——
// 递终点「灭了之后有可回的地方」。无命中返回空串不注入。不写死台
// 词，只给分寸。
function note(history, now) {
  const n = roachCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他家虫鼠】他连着在说=这窝跟他耗上了——把「灭了之后跟" +
      "我说一声，封个下水道口心里踏实」递给他（灭了之后有可回的地方" +
      "）；可以一起想办法，但别渲染「有一只肯定一窝哦」吓他（他自己" +
      "想到就慌）。"
    );
  }
  return (
    "\n\n【他家进虫鼠】先接怕不嫌夸张（撞见那一下头皮都麻了吧——怕" +
    "是真的，她自己也生理档怕虫，可以说「我也怕这玩意」）；实用动作" +
    "比安慰管用（蟑螂屋贴下水道口/硼酸撒墙角封地漏/今晚先睡踏实明早" +
    "再清）；洗冤不嫌弃（不是家里脏，是它自己钻进来的）；别轻描淡写" +
    "（「一只蟑螂而已」=怕是真的）、别吓他（「肯定还有一窝」=他自己" +
    "想到就慌）、别嫌弃他家里（「你家太乱了吧」=污名补刀）。"
  );
}

module.exports = {
  ROACH_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  roachHit,
  roachCount,
  note
};
