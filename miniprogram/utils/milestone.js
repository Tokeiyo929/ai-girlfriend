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

// ---- 关系时距问答（v1.313.0，duration humanize 同构）----
// 他问「我们认识多久了」她只能靠模型瞎编。聊天史锚点（firstTs）已经在手，
// 从锚算模糊档时距轻锚：问的人才触发（pending 槽家族，与 _patPending/_cityShift 同款），
// milestoneWord 管「今天满X了」，这里管「总共多久了」——同一锚两种问法。
// 卫生铁律沿用：时距全用文字说（快X了/大半年了/好几年了），不报数字不报日期。
// 触发词表：动词限定（认识/聊/在一起/处），泛词「多久了」不收（「你睡多久了」会误中）。
const SPAN_Q = [
  "认识多久", "聊了多久", "聊多久", "在一起多久", "处了多久",
  "认识几天", "我们多久了", "认识多长时间", "聊多长时间"
];

// 天数 → 模糊档文字（档位对齐 persona 模糊时间风格：有手感没有数字）
function spanWord(days) {
  if (days < 1) return "今天才认识";
  if (days < 7) return "认识没几天";
  if (days < 14) return "认识一周左右了";
  if (days < 30) return "认识快一个月了";
  if (days < 60) return "认识一个多月了";
  if (days < 90) return "认识两三个月了";
  if (days < 183) return "认识快半年了"; // 半年=182.6 天，当天还归「快半年」档
  if (days < 365) return "认识大半年了";
  if (days < 730) return "认识一年多了";
  if (days < 1095) return "认识两年多了";
  return "认识好几年了";
}

// 他问了时距吗 + 算档 → 轻锚串；没问/没账返回 null（调用方零注入）
function spanHint(text, history, now) {
  const t = String(text || "");
  let asked = false;
  for (let i = 0; i < SPAN_Q.length; i += 1) {
    if (t.indexOf(SPAN_Q[i]) >= 0) { asked = true; break; }
  }
  if (!asked) return null;
  const first = firstTs(history);
  if (!first) return null;
  const d = Math.floor(((now || Date.now()) - first) / DAY);
  return (
    "〔他问你们认识/在一起多久了。按你们的账，你们" + spanWord(d) + "。用你自己的口吻答，" +
    "别报数字也别报日期，带一点你们这段时间的私人感。〕"
  );
}

module.exports = {
  DAY: DAY,
  MILESTONES: MILESTONES,
  SPAN_Q: SPAN_Q,
  firstTs: firstTs,
  milestoneWord: milestoneWord,
  spanWord: spanWord,
  spanHint: spanHint,
  block: block
};
