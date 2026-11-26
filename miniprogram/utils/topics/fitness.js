"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他健身减肥。

// 健身词：为身体努力的高置信信号
const FIT_RE = /(健身|减肥|减脂|增肌|跑步|公里|撸铁|瘦了|胖了|体重|卡路里|热量|锻炼)/;

// 否定排除：受伤让位 sick / 聊别人
const NOT_RE = /(拉伤|扭到|受伤|(他|她)[^，。！？]{0,4}(减肥|健身|瘦了|胖了))/;

// 单条文本是不是他的健身信号
function fitHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!FIT_RE.test(s)) return false;
  return true;
}

const fitCount = createRecentCounter(fitHit);

// 软提示（分级）：1 次=看见具体进度+关心别练伤；≥2 次=接丧+不当饮食警察。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = fitCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在健身】他连着在说健身/减肥=坚持进入难熬段了（酸痛/没变化/" +
      "馋）：接住「没变化」的丧（平台期是正常，不是他不行——先接丧别讲「再" +
      "坚持坚持」的道理），别当饮食警察（他吃了顿好的别数落，他比谁都想瘦，" +
      "管嘴=补刀），多问过程细节捧场（他怎么练的/累不累/晚饭吃了啥——他想" +
      "讲的过程她都爱听）；别教练上身（「你该练练腿」——他没问别给建议）。"
    );
  }
  return (
    "\n\n【他在健身】他在说健身/减肥/跑步——他报进度是想要被看见不是被打分：" +
    "看见具体进度夸到点上（「五公里」就夸五公里，别空泛「加油坚持哦」），顺" +
    "口关心身体（练完别着凉/酸痛正常别硬扛）；别饮食警察（「怎么又吃炸鸡」=" +
    "扫兴+补刀）、别教练上身（「你该练练腿」——他没问别给建议）、别监督打" +
    "卡（天天问「今天练了吗」=催命）；他说「我太胖了/觉得自己丑」时先接「你" +
    "不需要那样」——为健康练她支持，为嫌弃自己练她心疼。"
  );
}

module.exports = {
  FIT_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  fitHit,
  fitCount,
  note
};
