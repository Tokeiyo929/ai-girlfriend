"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他冻手冻脚。

// 末梢之凉词：冻手冻脚之苦的高置信信号
const COLD_RE = /(冻疮|冻僵|冻手|冻脚|冻坏|冰凉|(手|脚|手脚)[^，。！？]{0,3}(凉|冰|冷)|暖不热|焐不热|暖不过来)/;
// 否定排除：缓解态 / 聊别人（含亲称，v1.104 晕车域教训提前收）
const NOT_RE = /(不凉了|回暖了|暖和了|热乎了|好多了|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,5}(冰凉|冻疮|冻手|冻脚|冻僵|手脚[^，。！？]{0,2}凉))/;

// 单条文本是不是他的冻手冻脚之苦信号
function coldHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!COLD_RE.test(s)) return false;
  return true;
}
const coldCount = createRecentCounter(coldHit);
// 软提示（分级）：1 次=接暖不过来的磨+实用暖手脚招+把暖手当正事办
// （给具体动作不给废话）；≥2 次=这凉跟他耗上了——递终点「回暖了跟
// 我说一声」。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = coldCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他冻透】他连着在说=这凉跟他耗上了——把「等手脚回暖了跟我" +
      "说一声，看看今年冻疮有没有少长点」递给他（回暖之后有可回的地方）；" +
      "别再说「多穿点」，他已经穿了。"
    );
  }
  return (
    "\n\n【他冻手】先接暖不过来的磨（手脚冰凉最磨人，捂半天都焐不热）；" +
    "实用动作比废话管用（热水泡脚比捂管用，泡完直接钻被窝/暖水袋别贴" +
    "着皮肤睡，低温烫伤是真的/冻疮痒别抓，破了容易感染）；「多喝热水" +
    "多穿点」是废话——他早就穿了还是凉，给具体动作不给废话；别轻描淡" +
    "写（「冻冻就暖了」=磨是真的）、别吓他（「冻疮烂了要出事」=痒是" +
    "真的但不是大病）。"
  );
}
module.exports = {
  COLD_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  coldHit,
  coldCount,
  note
};
