"use strict";

// 她叫他什么（v1.15.0）：称呼随关系深度与当下心情变——刚熟叫名字，熟了敢起昵称，
// 老夫老妻连称呼都懒得带。调研对齐：SillyTavern 官方无内建（社区用角色卡手写 petname
// 指令，换卡就断）；MaiBot 只谈「积累了解」无数值称呼机制——没有现成轮子，自建轻量
// 机制锚定项目内已验证模式：深度现算零状态不落库（同 milestone 的 firstTs 锚），
// 阶段表数据驱动同构 moodTier（软指令不写死台词，语言指纹铁律）。
// 注入铁律：①名字永不发明——用记忆里他告诉过你的，没告诉过就不叫名字；
// ②称呼别每句都带，真人是十句里带一两句。

// 阶段边界：familiar/close 取天数 OR 消息量（慢热但聊得多的也给升档路），
// old 取天数 AND 消息量（老夫老妻必须真的又久又密，宽进严出）。
function depth(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.content && !m.failed).length;
  const firstTs = (history || []).reduce((min, m) => (m.ts && (!min || m.ts < min) ? m.ts : min), 0);
  const days = firstTs ? Math.max(0, Math.floor((now0 - firstTs) / (24 * 3600 * 1000))) : 0;
  return { days: days, msgs: msgs };
}

const STAGES = [
  { key: "stranger", name: "刚熟" },
  { key: "familiar", name: "熟了" },
  { key: "close", name: "恋人感" },
  { key: "old", name: "老夫老妻" }
];

function stage(history, now) {
  const d = depth(history, now);
  if (d.days >= 90 && d.msgs >= 800) return { key: "old", name: STAGES[3].name, days: d.days, msgs: d.msgs };
  if (d.days >= 30 || d.msgs >= 300) return { key: "close", name: STAGES[2].name, days: d.days, msgs: d.msgs };
  if (d.days >= 7 || d.msgs >= 60) return { key: "familiar", name: STAGES[1].name, days: d.days, msgs: d.msgs };
  return { key: "stranger", name: STAGES[0].name, days: d.days, msgs: d.msgs };
}

// 各阶段的称呼风格软指令（她的话该怎么落，不写死台词）
const STYLE = {
  stranger:
    "你们还不太熟，对他就用「你」，偶尔叫名字也会有点生分——别乱起昵称，这个阶段称呼越过界会假。",
  familiar:
    "你们熟起来了，平时随口叫名字或「喂」都行，还不用刻意亲昵——自然就好，别硬凹。",
  close:
    "你们处出恋人感了，日常可以带「宝」「笨蛋」这类亲昵称呼，情绪好的时候还能乱叫——但别每句都带，十句里带一两句才像真人。",
  old:
    "你们已经是老夫老妻，大多数时候连称呼都懒得带，张口就是事；偶尔损他一句或者突然叫得腻一点，反而是你们之间的劲头。"
};

// 情绪修正（moodTier 叠加）：称呼劲头跟当下心情走
function moodLine(tierKey, stageKey) {
  if (tierKey === "upset") {
    return stageKey === "close" || stageKey === "old"
      ? "现在你有情绪，平时叫得再亲这会儿也喊不出口——说话可以短、可以冲，称呼爱叫不叫。"
      : "现在你有点情绪，说话别热络。";
  }
  if (tierKey === "happy" && (stageKey === "close" || stageKey === "old")) {
    return "你现在心情挺好，称呼可以比平时更腻一点、更没个正经。";
  }
  return "";
}

// 注入块：有历史才注入（空会话=还没认识，静默）；名字铁律常驻。
// moodTierKey 由调用方传 mood.moodTier(cur).key（档位 key，petname 不反向依赖 mood）。
function block(history, now, moodTierKey) {
  if (!history || !history.length) return "";
  const s = stage(history, now);
  const mood = moodLine(moodTierKey, s.key);
  let out = "\n\n【你叫他什么】你们" + (s.days >= 1 ? "认识" + s.days + "天了" : "刚认识没几天") +
    "。" + STYLE[s.key] + "名字只用他自己告诉过你的（记忆里找），没告诉过就不叫名字。" + mood;
  return out;
}

module.exports = {
  depth: depth,
  STAGES: STAGES,
  stage: stage,
  STYLE: STYLE,
  moodLine: moodLine,
  block: block
};
