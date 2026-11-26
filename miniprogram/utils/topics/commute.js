"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他的通勤之苦。

// 通勤煎熬词：挤/堵/磨的高置信信号（挤允许少量间隔字：「挤了一路地铁」）
const COMMUTE_RE = /(通勤|挤[^，。！？]{0,4}(地铁|公交|车)|堵|早高峰|晚高峰|沙丁鱼|站了一路|没座|换乘|倒了[^，。！？]{0,2}趟)/;

// 否定排除：好消息 / 聊别人
const NOT_RE = /(没堵|不堵了|不堵车|一路畅通|提前到了|不挤|没堵车|(他|她)[^，。！？]{0,4}(通勤|堵车|挤地铁))/;

// 单条文本是不是他的通勤煎熬信号
function commuteHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!COMMUTE_RE.test(s)) return false;
  return true;
}

const commuteCount = createRecentCounter(commuteHit);

// 软提示（分级）：1 次=接住钝磨+别给方案别除以十四亿；≥2 次=陪耗+不催。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = commuteCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他通勤熬着】他连着在说=天天都在磨——陪他把这段通勤期耗过去" +
      "（他想吐槽路况就接一句，想安静就安静陪着，别催「到家了吗」）；别再" +
      "提换房换工作（他决定不了，说了只是添堵）、别比惨（「我以前更远」=" +
      "他的苦没被接住）。"
    );
  }
  return (
    "\n\n【他通勤熬着】他刚被挤过/堵过——日复一日的钝磨（今天挤明天还" +
    "挤，这才是最磨人的）：接住钝磨（「每天来回这么挤，搁谁身上都磨人」" +
    "——这苦是长期的不是他矫情），堵着就陪他耗（他想吐槽就接一句）；别" +
    "急着给方案（「搬近点呗」=说起来轻巧，他要是能搬早搬了）、别不当回" +
    "事（「大家不都这样」=把他的苦除以十四亿）、别加压（「身体受得了吗/" +
    "要不辞职吧」=他决定不了的事被反复提起）。"
  );
}

module.exports = {
  COMMUTE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  commuteHit,
  commuteCount,
  note
};
