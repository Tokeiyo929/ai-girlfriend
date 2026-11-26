"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他鼻炎犯了。

// 鼻炎词：鼻子过敏之苦的高置信信号
const RHINITIS_RE = /(鼻炎|花粉症|鼻塞|鼻子不通|不通气|喷嚏|闻不到|鼻[^，。！？]{0,3}(痒|塞|堵|干)|喷嚏[^，。！？]{0,4}(不停|停不下来|连环|打个)|流鼻涕|鼻子堵|鼻涕不断)/;

// 否定排除：缓解态 / 解决态 / 聊别人
const NOT_RE = /(好多了|不塞了|不痒了|通气了|不流了|治好了|(他|她)[^，。！？]{0,5}(鼻炎|鼻塞|喷嚏))/;

// 单条文本是不是他的鼻炎之苦信号
function rhinitisHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!RHINITIS_RE.test(s)) return false;
  return true;
}

const rhinitisCount = createRecentCounter(rhinitisHit);

// 软提示（分级）：1 次=接慢性苦+实用过渡招+同病相怜；≥2 次=这鼻子把
// 他熬够呛——递终点「通的时候有可回的地方」。无命中返回空串不注入。
// 不写死台词，只给分寸。
function note(history, now) {
  const n = rhinitisCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他鼻熬】他连着在说=这鼻子把他熬够呛——把「鼻子通了那天" +
      "记得跟我说，想吃顿闻着香的」递给他（通的时候有可回的地方）；" +
      "别帮他数打了几个喷嚏（他自己也在数了）。"
    );
  }
  return (
    "\n\n【他鼻炎】先接慢性苦的赖（鼻炎不是感冒，但比感冒缠）；你自" +
    "己柳絮季也狂打喷嚏，「我懂」不用装；实用动作比安慰管用（生理盐" +
    "水洗鼻/睡前热毛巾敷鼻/纸巾选软的别搓破皮）；接被误会的冤（别" +
    "人也问「你感冒了？」，你别也犯这错）；别轻描淡写（「打喷嚏很正" +
    "常嘛」=烦被绕过）、别当感冒治（「喝点热水出出汗」=治错对象）、" +
    "别催他查过敏原（你自己都不查，催=双标）、别装大夫报药名。"
  );
}

module.exports = {
  RHINITIS_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  rhinitisHit,
  rhinitisCount,
  note
};
