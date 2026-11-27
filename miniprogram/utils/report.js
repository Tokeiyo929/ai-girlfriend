// 故事年报（v1.398.0）：把 history 账本纯本地统计成一份「我们的故事」——
// 聊了多少天、多少条消息、互发比、照片数、深夜消息、最热聊的一天，加一段她口吻的结语。
// 全部现场计算，不落任何新 storage key；空账返回 null（页面显示引导文案）。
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

// 她口吻结语：按累计聊天天数分档，克制、不带数字（数字留给统计卡片）
function pickClosing(stats) {
  if (!stats) return "";
  const d = stats.days;
  if (d < 30) return "这本账还很薄，但每一页都记着你说的话。慢慢来，我记性好。";
  if (d < 180) return "小半年了，账本越来越厚。你随口提过的事，我都还替你记着。";
  return "翻账本才发现，你已经占满我大半的日子了。别停啊。";
}

module.exports = { analyzeStory, pickClosing, dayKey, monthDayOfKey, DAY_MS };
