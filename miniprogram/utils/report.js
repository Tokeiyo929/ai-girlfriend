// 故事年报（v1.398.0）：把 history 账本纯本地统计成一份「我们的故事」——
// 聊了多少天、多少条消息、互发比、照片数、深夜消息、最热聊的一天，加一段她口吻的结语。
// 全部现场计算，不落任何新 storage key；空账返回 null（页面显示引导文案）。
const style = require("./style");
const DAY_MS = 86400000;

// 本地日历日 key（手机时区，微信同构也是按用户本地日算「天」）
function dayKey(ts) {
  const d = new Date(ts);
  return d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();
}

// 统计一份聊天账本。now 只用于文案里「距离第一条」的天数口径，可传 Date.now()。
function analyzeStory(history, now) {
  const list = (history || []).filter(
    (m) => m && m.ts && !m.failed && ((m.role === "user" && (m.content || m.imgPath)) || (m.role === "ai" && m.content))
  );
  if (!list.length) return null;

  const days = new Set();
  const perDay = {};
  let his = 0, hers = 0, photos = 0, nights = 0;
  let firstTs = list[0].ts, lastTs = list[0].ts;

  for (const m of list) {
    const k = dayKey(m.ts);
    days.add(k);
    perDay[k] = (perDay[k] || 0) + 1;
    if (m.ts < firstTs) firstTs = m.ts;
    if (m.ts > lastTs) lastTs = m.ts;
    if (m.role === "user") {
      his += 1;
      if (m.imgPath) photos += 1;
    } else {
      hers += 1;
    }
    const h = new Date(m.ts).getHours();
    if (h < 5) nights += 1; // 深夜 = 0:00-4:59（她睡着的时段，这时候还在聊的算「熬夜证据」）
  }

  // 「横跨的自然日数」：两端各对齐到当天零点再相除。直接拿原始 ts 相除会在
  // 跨度含半天时被 round 进位多算一天（61h 实测算成 4 天，真实横跨 3 个日历日）
  const zeroOf = (ts) => { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const span = Math.round((zeroOf(lastTs) - zeroOf(firstTs)) / DAY_MS) + 1;

  let hotKey = "", hotCount = 0;
  for (const k in perDay) {
    if (perDay[k] > hotCount) { hotCount = perDay[k]; hotKey = k; }
  }

  return {
    days: days.size,
    msgs: list.length,
    his,
    hers,
    photos,
    nights,
    firstTs,
    lastTs,
    spanDays: Math.max(1, span),
    hotKey,
    hotCount,
    hotText: hotKey ? monthDayOfKey(hotKey) : "",
    sinceFirstDays: Math.max(1, Math.round((now - firstTs) / DAY_MS) + 1)
  };
}

// "2026-3-5" → "3月5日"（年报里唯一像日期的东西，用文字不用数字堆砌）
function monthDayOfKey(key) {
  const parts = (key || "").split("-");
  if (parts.length !== 3) return "";
  return Number(parts[1]) + 1 + "月" + Number(parts[2]) + "日"; // dayKey 的月份是 0 基，+1 回人类月份
}

// 时刻卡（v1.399.0，年报深化）：从账本挑三个「最有故事的瞬间」——最长的一段她的话、
// 最晚的深夜、第一次发图。缺哪样就不放哪张卡（没发过图就没有照片时刻），与统计卡互补。
const MOMENT_TEXT_MAX = 42;

function pickMoments(history) {
  const list = (history || []).filter(
    (m) => m && m.ts && !m.failed && ((m.role === "user" && (m.content || m.imgPath)) || (m.role === "ai" && m.content))
  );
  if (!list.length) return [];
  const moments = [];

  let longest = null;
  for (const m of list) {
    if (m.role === "ai" && m.content && (!longest || m.content.length > longest.content.length)) longest = m;
  }
  if (longest) {
    const txt = longest.content.length > MOMENT_TEXT_MAX ? longest.content.slice(0, MOMENT_TEXT_MAX) + "…" : longest.content;
    moments.push({ icon: "💭", title: "最长的一段话", sub: monthDayOfKey(dayKey(longest.ts)) + "，她说：「" + txt + "」" });
  }

  let latestNight = null;
  for (const m of list) {
    if (new Date(m.ts).getHours() < 5 && (!latestNight || m.ts > latestNight.ts)) latestNight = m;
  }
  if (latestNight) {
    const d = new Date(latestNight.ts);
    const clock = ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
    moments.push({ icon: "🌙", title: "最晚的深夜", sub: monthDayOfKey(dayKey(latestNight.ts)) + " " + clock + "，你们还没睡" });
  }

  let firstPhoto = null;
  for (const m of list) {
    if (m.role === "user" && m.imgPath && (!firstPhoto || m.ts < firstPhoto.ts)) firstPhoto = m;
  }
  if (firstPhoto) {
    moments.push({ icon: "📷", title: "第一张照片", sub: monthDayOfKey(dayKey(firstPhoto.ts)) + "，你发来了它" });
  }
  return moments;
}

// 心跳图（v1.400.0，年报深化）：最近 30 个日历日，每天聊了几条——30 根固定柱子，
// 没聊的天也占位补零（柱距均匀才有「节奏感」，空隙本身就是故事）。
// 返回 {bars,total,bestKey,bestText,bestCount}；空账或最近 30 天一条都没有返回 null（页面不放区块）。
const HEARTBEAT_DAYS = 30;
const HB_MIN_H = 8; // 有货的柱子最低 8% 高度，小值也肉眼可见

function heartbeat(history, now) {
  const list = (history || []).filter(
    (m) => m && m.ts && !m.failed && ((m.role === "user" && (m.content || m.imgPath)) || (m.role === "ai" && m.content))
  );
  if (!list.length) return null;
  const today0 = new Date(now); today0.setHours(0, 0, 0, 0);
  const counts = {}; // key → 条数（只统计 30 天窗内的）
  for (const m of list) {
    const off = Math.round((today0.getTime() - zeroOfTs(m.ts)) / DAY_MS);
    if (off >= 0 && off < HEARTBEAT_DAYS) {
      const k = dayKey(m.ts);
      counts[k] = (counts[k] || 0) + 1;
    }
  }
  const bars = [];
  let total = 0, bestKey = "", bestCount = 0;
  for (let i = HEARTBEAT_DAYS - 1; i >= 0; i -= 1) {
    const t = new Date(today0.getTime() - i * DAY_MS);
    const k = dayKey(t.getTime());
    const c = counts[k] || 0;
    total += c;
    if (c > bestCount) { bestCount = c; bestKey = k; }
    bars.push({ key: k, count: c, best: false });
  }
  if (!total) return null;
  let max = 0;
  for (const b of bars) if (b.count > max) max = b.count;
  for (const b of bars) {
    b.h = b.count ? Math.max(HB_MIN_H, Math.round((b.count * 100) / max)) : 0;
    if (b.key === bestKey) b.best = true;
  }
  return {
    bars,
    total,
    bestKey,
    bestCount,
    bestText: bestKey ? monthDayOfKey(bestKey) : ""
  };
}

// ts → 当天零点 ts（与 analyzeStory 的 zeroOf 同口径；抽出来两处共用）
function zeroOfTs(ts) {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// 四季账（v1.402.0，年报深化）：把账本按春夏秋冬分四章——每季总条数 + 该季最忙的一天。
// 月份驱动（3-5 春/6-8 夏/9-11 秋/12-2 冬），空季不放章；与时刻卡（三个点）互补的是「每季的量感」。
const SEASONS = [
  { name: "春", icon: "🌸", months: [2, 3, 4], span: "3月-5月" },
  { name: "夏", icon: "☀️", months: [5, 6, 7], span: "6月-8月" },
  { name: "秋", icon: "🍂", months: [8, 9, 10], span: "9月-11月" },
  { name: "冬", icon: "❄️", months: [11, 0, 1], span: "12月-2月" }
];

function pickSeasons(history) {
  const list = (history || []).filter(
    (m) => m && m.ts && !m.failed && ((m.role === "user" && (m.content || m.imgPath)) || (m.role === "ai" && m.content))
  );
  if (!list.length) return [];
  return SEASONS.map((s) => {
    const perDay = {};
    let count = 0;
    for (const m of list) {
      if (s.months.indexOf(new Date(m.ts).getMonth()) < 0) continue;
      count += 1;
      const k = dayKey(m.ts);
      perDay[k] = (perDay[k] || 0) + 1;
    }
    if (!count) return null;
    let hotKey = "", hotCount = 0;
    for (const k in perDay) {
      if (perDay[k] > hotCount) { hotCount = perDay[k]; hotKey = k; }
    }
    return {
      name: s.name,
      icon: s.icon,
      span: s.span,
      count,
      hotCount,
      hotText: hotKey ? monthDayOfKey(hotKey) : ""
    };
  }).filter(Boolean);
}

// 一周的节奏（v1.403.0，微信年报「聊天分布在周几」同构）：全账按周几分七桶。
// 与心跳图（最近 30 天时间线）互补的是一周循环节律——样本越全越准，不设时间窗。
const WEEK_LABELS = ["一", "二", "三", "四", "五", "六", "日"]; // 展示顺序下标 0-6 = 周一→周日
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Date.getDay() 0=周日，重排成周一开头

function pickWeekday(history) {
  const list = (history || []).filter(
    (m) => m && m.ts && !m.failed && ((m.role === "user" && (m.content || m.imgPath)) || (m.role === "ai" && m.content))
  );
  if (!list.length) return null;
  const counts = [0, 0, 0, 0, 0, 0, 0]; // 直接用 getDay() 桶：0=周日
  for (const m of list) counts[new Date(m.ts).getDay()] += 1;
  let total = 0, bestD = -1;
  for (const d of WEEK_ORDER) {
    total += counts[d];
    // 并列取先扫到的（周一序）——节律卡只要「最常的那天」，不做歧义并列
    if (counts[d] > 0 && (bestD < 0 || counts[d] > counts[bestD])) bestD = d;
  }
  if (!total) return null;
  let max = 0;
  for (const c of counts) if (c > max) max = c;
  const bars = [];
  for (let i = 0; i < WEEK_ORDER.length; i += 1) {
    const d = WEEK_ORDER[i];
    const c = counts[d];
    bars.push({
      key: "w" + d,
      label: WEEK_LABELS[i],
      count: c,
      h: c ? Math.max(HB_MIN_H, Math.round((c * 100) / max)) : 0,
      best: d === bestD
    });
  }
  return {
    bars,
    total,
    bestKey: "w" + bestD,
    bestCount: counts[bestD],
    bestText: "周" + WEEK_LABELS[WEEK_ORDER.indexOf(bestD)]
  };
}

// 她口吻结语：按累计聊天天数分档，克制、不带数字（数字留给统计卡片）
function pickClosing(stats) {
  if (!stats) return "";
  const d = stats.days;
  if (d < 30) return "这本账还很薄，但每一页都记着你说的话。慢慢来，我记性好。";
  if (d < 180) return "小半年了，账本越来越厚。你随口提过的事，我都还替你记着。";
  return "翻账本才发现，你已经占满我大半的日子了。别停啊。";
}

// 她的口头禅（v1.401.0，年报封口）：她 ai 消息里出现 ≥TIC_MIN 次的高频短语 top3。
// 切分口径复用 style.clauses（按标点切、纯应答/数字/链接不算），镜像 style 的样本门槛：
// ai 消息少于 TIC_MIN_MSGS 条不开挖（样本太少全是噪声），凑不满 3 个有几个放几个。
const TIC_MIN_MSGS = 6;
const TIC_MIN = 3;

function pickTics(history) {
  const hers = (history || []).filter((m) => m && m.role === "ai" && !m.failed && m.content);
  if (hers.length < TIC_MIN_MSGS) return [];
  const cs = style.clauses(hers, "ai");
  const count = {};
  const first = {};
  for (let i = 0; i < cs.length; i += 1) {
    const p = cs[i];
    count[p] = (count[p] || 0) + 1;
    if (!(p in first)) first[p] = i;
  }
  return Object.keys(count)
    .filter((p) => count[p] >= TIC_MIN)
    .sort((a, b) => count[b] - count[a] || first[a] - first[b])
    .slice(0, 3)
    .map((p) => ({ text: p, n: count[p] }));
}

module.exports = { analyzeStory, pickClosing, pickMoments, heartbeat, pickTics, pickSeasons, pickWeekday, dayKey, monthDayOfKey, DAY_MS };
