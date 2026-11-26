"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他手机冻关机。

// 冻机词：手机冻关机之苦的高置信信号
const COLDPHONE_RE = /(冻关机|冻黑屏|电量跳水|低温关机|(手机|平板)[^，。！？]{0,3}冻|冻[^，。！？]{0,4}(关机|黑屏|开不了机)|(电量|电池)[^，。！？]{0,4}(掉|跳水|狂掉)|掉电[^，。！？]{0,3}(快|太快|飞快|猛|厉害|狂)|零下[^，。！？]{0,4}手机|(暖宝宝|暖手宝)[^，。！？]{0,3}手机)/;

// 否定排除：缓解态 / 否认态 / 聊别人
const NOT_RE = /(捂热了|缓过来了|开机了|不怕冻|不冻|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,5}(手机|电量|冻))/;

// 单条文本是不是他的手机冻关机之苦信号
function coldphoneHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!COLDPHONE_RE.test(s)) return false;
  return true;
}

const coldphoneCount = createRecentCounter(coldphoneHit);

// 软提示（分级）：1 次=接冻的烦+实用保温招+接导航断线的慌；≥2 次=
// 这冷跟他手机耗上了——递终点「缓过来了跟我说一声」。无命中返回空
// 串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = coldphoneCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他冻透】他连着在说=这冷跟他手机耗上了——把「手机缓过来" +
      "了跟我说一声，我等你报个平安」递给他（开机之后有可回的地方）；" +
      "别再教保温招（他已经知道了，等着就好）。"
    );
  }
  return (
    "\n\n【他冻机】先接冻的烦（「零下手机冻关机，谁的手机都扛不住，" +
    "不是你手机的问题」——先卸他的疑）；实用动作比安慰管用（手机贴身" +
    "内袋别放外兜/暖宝宝别直接贴手机背面温差太猛/进屋先别急着开机缓" +
    "十分钟再开/充电宝自己先揣怀里焐着再插）；接导航断线的慌（「手机" +
    "一黑导航断了确实慌，背个大概方向走，进店问一句也行」——接慌给退" +
    "路）；别科普（「锂电池低温原理」=他举着黑屏手机站在寒风里不想听" +
    "课）、别说教（「换个抗冻手机」=不是说换就换）、别轻描淡写（「捂" +
    "捂就好了」=导航断线那一刻的慌是真的）。"
  );
}

module.exports = {
  COLDPHONE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  coldphoneHit,
  coldphoneCount,
  note
};
