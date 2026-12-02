"use strict";

// 聊天数据统计（v1.436.0，QQ/微信年度报告同构）：把手机里留存的聊天记录聚合出总量、双侧
// 占比、最活跃一天、连聊天数、媒体条数，设置页「运行状态」点开半屏面板展示。账本上限
// 500 条（store MAX_KEEP），统计口径=手机里留存的最近一段，面板底注写明。纯函数文件：
// 无状态、无副作用，只吃消息数组与当前时间戳，Node 可测。

// 本地时区日键 "YYYY-MM-DD"（连聊按自然日算，微信/QQ 年报同口径）
function dayKey(ts) {
  const d = new Date(ts);
  const two = (n) => (n < 10 ? "0" + n : "" + n);
  return d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate());
}

// 主聚合：{ total, mine, hers, firstDay, activeDays, busiest, streak, media, voiceSec }
// busiest={day,count}|null；streak=从今天（没聊则从昨天）往回数的连续活跃天数
function compute(list, nowTs) {
  const msgs = (list || []).filter((m) => m && typeof m.ts === "number" && m.ts > 0);
  const mine = msgs.filter((m) => m.role === "user").length;
  let voiceSec = 0;
  let media = 0;
  const days = {};
  let minTs = 0;
  msgs.forEach((m) => {
    const k = dayKey(m.ts);
    days[k] = (days[k] || 0) + 1;
    if (!minTs || m.ts < minTs) minTs = m.ts;
    if (m.voicePath) { media += 1; voiceSec += m.voiceSec || 0; }
    if (m.videoPath) media += 1;
    if (m.imgPath || m.imagePath) media += 1;
  });
  const keys = Object.keys(days);
  let busiest = null;
  keys.forEach((k) => {
    if (!busiest || days[k] > days[busiest]) busiest = k;
  });
  // 连聊天数：今天没聊从昨天起算（下午才聊也不断），逐日往回走直到断档
  let streak = 0;
  if (keys.length) {
    const today = new Date(nowTs);
    today.setHours(0, 0, 0, 0);
    let cursor = days[dayKey(today.getTime())] ? today.getTime() : today.getTime() - 86400000;
    while (days[dayKey(cursor)]) {
      streak += 1;
      cursor -= 86400000;
    }
  }
  return {
    total: msgs.length,
    mine,
    hers: msgs.length - mine,
    firstDay: minTs ? dayKey(minTs) : "",
    activeDays: keys.length,
    busiest: busiest ? { day: busiest, count: days[busiest] } : null,
    streak,
    media,
    voiceSec
  };
}

module.exports = { dayKey, compute };
