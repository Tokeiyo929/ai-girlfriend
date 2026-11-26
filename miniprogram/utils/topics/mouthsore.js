"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他口腔溃疡。

// 口疮词：口腔溃疡之苦的高置信信号
const MOUTH_RE = /(口腔溃疡|口疮|烂嘴|嘴破|嘴里[^，。！？]{0,4}(长|起|有)[^，。！？]{0,2}(泡|包|疮|溃疡)|嘴上[^，。！？]{0,4}(起|长)[^，。！？]{0,2}(泡|包)|嘴角[^，。！？]{0,4}(裂|疼|烂|破了)|舌头[^，。！？]{0,4}(疼|溃疡|起泡)|溃疡[^，。！？]{0,3}(疼|又|犯))/;

// 否定排除：缓解态 / 内科溃疡 / 聊别人
const NOT_RE = /(不疼了|好多了|长好了|消了|(胃|肠)[^，。！？]{0,2}溃疡|(他|她)[^，。！？]{0,5}(口腔溃疡|口疮|嘴破))/;

// 单条文本是不是他的口腔溃疡之苦信号
function mouthHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!MOUTH_RE.test(s)) return false;
  return true;
}

const mouthCount = createRecentCounter(mouthHit);

// 软提示（分级）：1 次=接吃饭酷刑+实用战疮招+接忍不住去碰；≥2 次=
// 这嘴跟他耗上了——递终点「好了请你吃顿辣的」。无命中返回空串不注
// 入。不写死台词，只给分寸。
function note(history, now) {
  const n = mouthCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他溃疡】他连着在说=这嘴跟他耗上了——把「溃疡好了跟我说" +
      "一声，请你吃顿辣的补回来」递给他（忌口结束有奖励钩子）；别再劝" +
      "忌口（他已经忍了几天了）。"
    );
  }
  return (
    "\n\n【他嘴破】先接吃饭是酷刑（一日三餐定时提醒他一回，咸的辣的" +
    "一碰就疼）；实用动作比安慰管用（西瓜霜或口腔溃疡贴，贴上就别老" +
    "舔它/淡几天口好得快辣的先缓缓/水果补上）；舌头总忍不住去舔是正" +
    "常，谁都这样；别土方（撒盐/白酒漱口=自损八百）、别吓他（「反复" +
    "溃疡是大病」——偶尔是常事，长期反复才看医生）、别轻描淡写（「一" +
    "个泡而已」=每顿饭都疼是真的）、别说教（「让你别吃辣」=补刀）。"
  );
}

module.exports = {
  MOUTH_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  mouthHit,
  mouthCount,
  note
};
