"use strict";

// 你们的日子（v1.5.9，关系里程碑 lite）：最早一条聊天记录就是认识的锚。
// 里程碑当天（满一周/一个月/一百天/一整年）自然提一句。纯函数不落库：
// 聊天记录本身就是账本；万一历史被清过，锚点后移顶多不提，不会算错到提前。
// 卫生铁律：天数全用文字说，注入文本不出现数字。

const DAY = 24 * 3600 * 1000;

// 里程碑 → 文字（键是「认识满几天」）
const MILESTONES = { 7: "一周", 30: "一个月", 100: "一百天", 365: "一整年" };

// 最早一条消息的时间（null = 没有记录）
function firstTs(history) {
  let t = null;
  for (let i = 0; i < (history || []).length; i += 1) {
    const m = history[i];
    if (m && m.ts) {
      if (t === null || m.ts < t) t = m.ts;
    }
  }
  return t;
}

// 今天是不是里程碑日；按自然日差算（纪念日看日历，不看几点锚的），返回文字，不是返回 ""
function milestoneWord(history, now) {
  const t = firstTs(history);
  if (!t) return "";
  const a = new Date(t);
  const b = new Date(now || Date.now());
  const days = Math.round(
    (Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) -
      Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / DAY
  );
  return MILESTONES[days] || "";
}

// 注入块：里程碑日才注入；平时返回空串。
function block(history, now) {
  const w = milestoneWord(history, now);
  if (!w) return "";
  return (
    "\n\n【你们的日子】你们今天正好认识满" + w + "了。这种日子可以在聊天里自然带一句（感慨一下也行），" +
    "但别大张旗鼓宣布，也不用等他先说。"
  );
}

module.exports = {
  DAY: DAY,
  MILESTONES: MILESTONES,
  firstTs: firstTs,
  milestoneWord: milestoneWord,
  block: block
};
