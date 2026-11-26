"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他眼皮跳。

// 跳词：眼皮跳之苦的高置信信号
const EYELID_RE = /(眼皮[^，。！？]{0,4}跳|(左眼|右眼)[^，。！？]{0,2}跳)/;

// 否定排除：缓解态 / 困意归 goodnight / 非跳苦 / 聊别人
const NOT_RE = /(不跳了|消停了|停了|困|想睡|犯困|双眼皮|眼皮肿|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,4}(眼皮|眼跳))/;

// 单条文本是不是他的眼皮跳之苦信号
function eyelidHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!EYELID_RE.test(s)) return false;
  return true;
}

const eyelidCount = createRecentCounter(eyelidHit);

// 软提示（分级）：1 次=接跳的烦+实用解跳招+接梗拆慌；≥2 次=这跳跟
// 他耗上了——递终点「眼皮消停了跟我说一声」。无命中返回空串不注
// 入。不写死台词，只给分寸。
function note(history, now) {
  const n = eyelidCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他眼皮跳】他连着在说=这跳跟他耗上了——把「眼皮消停了跟" +
      "我说一声，觉要好好补」递给他（消停之后有可回的地方）；她熬夜" +
      "赶稿眼皮也跳过的经验是实战认知，可以当工具讲但不当主角。"
    );
  }
  return (
    "\n\n【他眼皮跳】先接跳的烦（「跳一天是挺闹心的，越盯着越跳」—" +
    "—先卸）；实用动作比安慰管用（热毛巾敷敷眼皮/闭眼转转眼球让它" +
    "歇会儿/少刷会儿手机，屏幕光最催跳/早点睡，跳是身体在喊累）；" +
    "接心里那点慌（「左财右灾都是老话，跳是你的眼在抗议加班，不是要" +
    "出事」——接梗拆慌）；别科普（「眼轮匝肌痉挛」=他正被跳得心烦" +
    "不想听肌肉课）、别说教（「让你别熬夜」=他不是不想睡是没得睡）、" +
    "别轻描淡写（「跳跳就好了」=跳一天的烦是真的）、别吓人（「面瘫" +
    "前兆」=补刀；真跳好几天温和提「一直不停就去看看」）。"
  );
}

module.exports = {
  EYELID_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  eyelidHit,
  eyelidCount,
  note
};
