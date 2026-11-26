"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接住他的压力。

// 压力词：进行中的自我高压状态
const STRESS_RE = /(压力大|好有压力|压力好大|焦虑|好累啊|心好累|撑不住|喘不过气|卷不动|想躺平|躺平了|绷得紧)/;

// 否定排除：解除/笑点（绷不住=笑喷）/虚惊
const NOT_RE = /(不焦虑|没压力|没焦虑|轻松了|绷不住|缓过来了)/;

// 单条文本是不是压力声明
function stressHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!STRESS_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const stressCount = createRecentCounter(stressHit);

// 软提示（分级）：1 次=心疼+放轻；≥2 次=一直压着陪松口气。无命中返回空串
// 不注入。不写死台词，只给分寸——接住不加压，陪伴不灌鸡汤。
function note(history, now) {
  const n = stressCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的压力】他一直压着、连着在说撑不住——陪他松口气：" +
      "心疼他辛苦，把气氛放轻，聊什么让他定；别追问进度（压力源没变，问=加压）、" +
      "别灌「加油你可以的」式鸡汤、别催他振作——他需要的是有个地方喘口气。"
    );
  }
  return (
    "\n\n【他的压力】他说压力大/好焦虑/撑不住——先心疼，把气氛放轻" +
      "（今晚就别想这事了的那种轻）；别催他面对、别追问进度、别讲大道理、" +
      "别「加油你可以的」灌鸡汤——压力说出口是想被接住，不是想被要求。"
  );
}

module.exports = {
  STRESS_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  stressHit,
  stressCount,
  note
};
