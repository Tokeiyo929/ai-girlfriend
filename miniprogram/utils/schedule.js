// 日程模块（v1.431.0 大瘦身）：「她的世界」虚构日程语料（45+ 条 *Note 软提示、模拟日程
// 账本、LLM 排程 refresh、block/dayArc/futureHint 注入块）随其整体退役——提示词只进
// 真数据。留下的只有行为层三件套：
// ① isAsleepAt：硬睡觉窗 23:30–8:00（v1.303.0）——睡着段回复直接不产生、挂账等睡醒
//   补回，这是「回不回」的行为门，不是内容层提示（睡着段模型看了照样秒回）。
// ② clockText：分钟数 → "9:45" 形态（时刻文本唯一出口）。
// ③ herSpotWindow：卡池时段窗（v1.388.0）——周六傍晚跑步 / 周日上午书店、午间老城区，
//   geo.spotOf 据此挑位置卡的「在外面」槽位。
"use strict";

// 硬睡觉窗（v1.303.0）：23:30–次日 8:00 真的睡了。窗口取固定值：对齐旧模板睡着段
// （23:30–24:00 + 0:00 起床段，工作日 7:50 收、周末 9:30 收，取折中 8:00）。
function isAsleepAt(now) {
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  return x >= 1410 || x < 480;
}

// 分钟数 → "9:45" 形态（时刻账唯一出口；24:00 记作 0:00 属次日睡着段的事，正常走不到这）。
function clockText(min) {
  const h = Math.floor(min / 60) % 24;
  const m = Math.floor(min % 60);
  return h + ":" + (m < 10 ? "0" + m : m);
}

// 卡池时段窗（v1.388.0，herloc 位置卡时段精滤）：窗口内人「就在那」，池收窄——
// 书店时段不发便利店卡。零 storage 零 LLM 纯日历确定性。
function herSpotWindow(now) {
  const d = new Date(now || Date.now());
  const x = d.getHours() * 60 + d.getMinutes();
  if (d.getDay() === 6 && x >= 1080 && x < 1200) return "run";
  if (d.getDay() === 0 && x >= 540 && x < 720) return "book";
  if (d.getDay() === 0 && x >= 720 && x < 780) return "walk";
  return "";
}

module.exports = {
  isAsleepAt: isAsleepAt,
  clockText: clockText,
  herSpotWindow: herSpotWindow
};
