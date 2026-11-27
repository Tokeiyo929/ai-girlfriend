"use strict";

// 她知道今天什么日子（v1.14.0）：节日+节气静态日历表。
// 调研对齐：SillyTavern 无内建节日感知（第三方日历扩展靠 Google API，小程序静默降级
// 原则下不值得为两年需求联网）；农历换算库（lunar-javascript）对两年是包体积负资产。
// 数据表驱动、宁缺毋滥：只放核实过的 2026-2027 条目（农历换算拿不准的年份留空），
// 查不到=静默不注入——错一天比缺一天糟糕。节气公历日期年际漂移 ±1 天，逐条手填。
// 注入铁律同 milestone（你们的日子）：自然带一句，不播报日历百科。

const FESTIVALS = {
  // ---- 2026 ----
  "2026-01-01": { name: "元旦", kind: "festival" },
  "2026-02-14": { name: "情人节", kind: "festival" },
  "2026-02-17": { name: "春节", kind: "festival" },
  "2026-03-03": { name: "元宵节", kind: "festival" },
  "2026-03-08": { name: "妇女节", kind: "festival" },
  "2026-04-05": { name: "清明", kind: "solar" },
  "2026-05-01": { name: "劳动节", kind: "festival" },
  "2026-05-05": { name: "立夏", kind: "solar" },
  "2026-06-01": { name: "儿童节", kind: "festival" },
  "2026-06-19": { name: "端午节", kind: "festival" },
  "2026-06-21": { name: "夏至", kind: "solar" },
  "2026-08-07": { name: "立秋", kind: "solar" },
  "2026-08-19": { name: "七夕", kind: "festival" },
  "2026-09-25": { name: "中秋节", kind: "festival" },
  "2026-10-01": { name: "国庆节", kind: "festival" },
  "2026-10-31": { name: "万圣夜", kind: "festival" },
  "2026-11-07": { name: "立冬", kind: "solar" },
  "2026-12-22": { name: "冬至", kind: "solar" },
  "2026-12-24": { name: "平安夜", kind: "festival" },
  "2026-12-25": { name: "圣诞节", kind: "festival" },
  "2026-12-31": { name: "跨年夜", kind: "festival" },
  // ---- 2027（农历换算只放有把握的春节/除夕）----
  "2027-01-01": { name: "元旦", kind: "festival" },
  "2027-02-05": { name: "除夕", kind: "festival" },
  "2027-02-06": { name: "春节", kind: "festival" },
  "2027-02-14": { name: "情人节", kind: "festival" },
  "2027-04-05": { name: "清明", kind: "solar" },
  "2027-05-01": { name: "劳动节", kind: "festival" },
  "2027-05-05": { name: "立夏", kind: "solar" },
  "2027-06-01": { name: "儿童节", kind: "festival" },
  "2027-06-21": { name: "夏至", kind: "solar" },
  "2027-08-07": { name: "立秋", kind: "solar" },
  "2027-10-01": { name: "国庆节", kind: "festival" },
  "2027-11-07": { name: "立冬", kind: "solar" },
  "2027-12-22": { name: "冬至", kind: "solar" },
  "2027-12-24": { name: "平安夜", kind: "festival" },
  "2027-12-25": { name: "圣诞节", kind: "festival" },
  "2027-12-31": { name: "跨年夜", kind: "festival" }
};

function pad(n) {
  return n < 10 ? "0" + n : "" + n;
}

function dayKey(d) {
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

// 今天命中优先，其次明天；都无 → null
function match(now) {
  const now0 = now || Date.now();
  const today = FESTIVALS[dayKey(new Date(now0))];
  if (today) return Object.assign({ when: "today" }, today);
  const tm = FESTIVALS[dayKey(new Date(now0 + 24 * 3600 * 1000))];
  if (tm) return Object.assign({ when: "tomorrow" }, tm);
  return null;
}

// 注入块：今天/明天有日子给一句软指令；普通日子空串（静默降级）。
function block(now) {
  const m = match(now);
  if (!m) {
    const cd = countdownNote(now);
    return cd ? "\n\n【日历】" + cd : "";
  }
  const head = m.when === "today" ? "今天是" : "明天是";
  const kindLine = m.kind === "solar" ? "（节气）" : "";
  return (
    "\n\n【日历】" + head + m.name + kindLine + "。聊天里可以自然带一句这个日子——" +
    "节气就按你南方家的过法聊（吃啥做啥你是真懂），节日看你们俩的习惯；想不起讲究就说不知道，别播报日历百科。"
  );
}

// ---- v1.325.0 节日倒计时（时间十二期，倒计时 App upcoming events 同构）----
// 现状只认今天/明天——12 月 20 日他问「圣诞节想怎么过」她接不上。扫未来
// 14 天内最近的一个日子给「还有 X 天就是 Y」轻锚（1-2 天已被 match 的明天
// 窗覆盖，今天已在播报，这里只补 3~14 天的预告窗）。天数走汉字（「还有五天」
// 比数字更像真人口语，milestone 汉字口径）；窗内只说最近一个，防一次报一串。
const CD_WINDOW = 14;

const CN_NUM = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十",
  "十一", "十二", "十三", "十四"];

// 未来 14 天内最近的日子：{name, kind, days}；都无 → null
function upcoming(now) {
  const now0 = now || Date.now();
  const base = new Date(now0);
  base.setHours(0, 0, 0, 0);
  let best = null;
  for (const k in FESTIVALS) {
    const d = new Date(k + "T00:00:00");
    if (isNaN(d.getTime())) continue;
    const days = Math.round((d.getTime() - base.getTime()) / (24 * 3600 * 1000));
    if (days < 3 || days > CD_WINDOW) continue;
    if (!best || days < best.days) best = { name: FESTIVALS[k].name, kind: FESTIVALS[k].kind, days: days };
  }
  return best;
}

// 倒计时句：block() 里今天明天都没日子时补的常驻轻锚；无窗内日子空串。
function countdownNote(now) {
  const u = upcoming(now);
  if (!u) return "";
  const kindLine = u.kind === "solar" ? "（节气）" : "";
  return "还有" + CN_NUM[u.days] + "天就是" + u.name + kindLine + "了，这两天可以想想怎么聊、怎么过。";
}

module.exports = {
  FESTIVALS: FESTIVALS,
  match: match,
  block: block,
  upcoming: upcoming,
  countdownNote: countdownNote
};
