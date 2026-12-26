"use strict";

const { resolveDay } = require("./day");

const definition = { type: "function", function: {
  name: "track_day",
  description: "按手机当地日期从全天足迹提取可能停留的区域、时间、途经定位和记录空档。区域代号只在当天有效。不可凭坐标猜店名、住址或活动。",
  parameters: { type: "object", properties: { day: {
    type: "string", description: "今天、昨天、前天或 YYYY-MM-DD"
  } }, required: ["day"], additionalProperties: false }
} };

// Convert both local midnights separately. A day need not be 24 hours long.
const query = [
  "SELECT lat, lng, accuracy, (EXTRACT(EPOCH FROM recorded_at) * 1000)::bigint AS ts",
  "FROM public.track_points",
  "WHERE recorded_at >= ($1::date::timestamp AT TIME ZONE $2::text)",
  "AND recorded_at < (($1::date + 1)::timestamp AT TIME ZONE $2::text)",
  "ORDER BY recorded_at, lat, lng"
].join(" ");

function trackQuestion(messages) {
  const clean = text => text.replace(/[\s，。？?！!]/g, "");
  const match = text => clean(text).match(
    /^(?:请)?(?:帮我|给我)?(?:查一下|查查|看看|回顾一下|回顾|说说|告诉我)?我?(今天|昨天|前天|\d{4}-\d{2}-\d{2})(?:我|的)?(?:都|主要)?(?:(?:去|到|在)(?:过|了|过了)?(?:哪(?:儿|里|些地方|个地方)?|什么地方|啥地方)(?:去)?(?:了|过)?|(?:足迹|轨迹|行踪|行程)(?:是什么)?)(?:呢|啊|来着)?$/
  )?.[1];
  const latest = messages.at(-1).content;
  const follow = clean(latest).match(/^那?(今天|昨天|前天|\d{4}-\d{2}-\d{2})呢$/);
  return follow && messages.length >= 3 && match(messages.at(-3).content) ? follow[1] : match(latest);
}

const minute = 60000;
const radius = 180;
const maxGap = 20 * minute;
function distance(a, b) {
  const dx = (a.lng - b.lng) * Math.cos((a.lat + b.lat) * Math.PI / 360);
  return Math.hypot(a.lat - b.lat, dx) * 111195;
}

// Only nearby consecutive samples can support a stay. Returning to a place
// later keeps its label but starts a separate interval.
function summarize(points, time) {
  const segments = [], gaps = [];
  let current;
  for (const point of points) {
    const gap = current && point.ts - current.end;
    if (gap > maxGap) gaps.push(time(current.end) + "–" + time(point.ts));
    if (!current || gap > maxGap || distance(current, point) > radius) {
      current = { start: point.ts, end: point.ts, lat: point.lat, lng: point.lng, n: 1 };
      segments.push(current);
    } else {
      current.n++;
      current.lat += (point.lat - current.lat) / current.n;
      current.lng += (point.lng - current.lng) / current.n;
      current.end = point.ts;
    }
  }
  const duration = s => s.end - s.start;
  const stays = segments.filter(s => s.n >= 3 && duration(s) >= 8 * minute);
  for (const s of stays) s.stay = true;
  const selected = new Set([segments[0], segments.at(-1)]);
  for (const s of stays.sort((a, b) => duration(b) - duration(a))) {
    if (selected.size >= 12) break;
    selected.add(s);
  }
  if (!stays.length && segments.length > 2) {
    for (let i = 1; i < 4; i++) selected.add(segments[Math.floor(i * segments.length / 4)]);
  }
  return { gaps, stays: stays.length, selected: [...selected].sort((a, b) => a.start - b.start) };
}

async function trackDay(sql, day, timeZone, now, sources) {
  const date = resolveDay(day, timeZone, now);
  if (!date) return { error: "日期无效" };
  if (!sql) return { error: "未连接足迹数据库，暂时无法核对行程。" };
  let rows;
  try { rows = await sql.query(query, [date, timeZone]); }
  catch { return { error: date + " 的足迹查询失败，请稍后重试。" }; }
  const points = rows.filter(p => Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 &&
    Number.isFinite(p.lng) && Math.abs(p.lng) <= 180 && Number.isSafeInteger(Number(p.ts)) &&
    (p.accuracy == null || (p.accuracy >= 0 && p.accuracy <= 150))).map(p => ({ ...p, ts: Number(p.ts) }));
  const result = { date, total: rows.length, usable: points.length, items: [] };
  if (!points.length) return result;
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const time = ts => formatter.format(ts);
  const { gaps, stays, selected } = summarize(points, time);
  const places = [];
  const visits = [];
  for (const s of selected) {
    let place = places.find(p => distance(p, s) <= radius);
    if (!place) {
      place = { label: "区域 " + String.fromCharCode(65 + places.length),
        lat: +s.lat.toFixed(3), lng: +s.lng.toFixed(3) };
      places.push(place);
    }
    const previous = visits.at(-1);
    if (previous && previous.place === place && previous.stay && s.stay &&
        s.start - previous.end < 2 * minute) {
      previous.end = s.end;
      previous.n += s.n;
    } else visits.push({ ...s, place });
  }
  for (const s of visits) {
    const place = s.place;
    const range = time(s.start) + (time(s.start) === time(s.end) ? "" : "–" + time(s.end));
    const kind = s.stay ? "可能停留" : "定位";
    const text = date + " " + range + " · " + kind + "\n" + place.label + "（" + place.lat + ", " + place.lng +
      "）\n附近 " + s.n + " 个定位点，坐标为区域近似值。";
    const ref = sources.push({ id: "track:" + s.start + ":" + sources.length, source: "track",
      category: "track_points", text, ts: s.start, place });
    result.items.push({ range, kind, ...place, ref });
  }
  return { ...result, hasStays: stays > 0, gaps: gaps.slice(0, 5), gapCount: gaps.length };
}

function describeDay({ date, total, usable, items, hasStays, gaps, gapCount }) {
  if (!total) return date + " 的足迹中没有定位记录。请检查记录设备是否已采集并同步这一天的足迹。";
  if (!usable) return date + " 有 " + total + " 个定位点，但精度不足或坐标无效，无法可靠判断位置。";
  const lines = [date + " 的足迹有 " + total + " 个定位点。" + (hasStays ?
    "以下是主要停留区域和首尾定位。" : "没有足够证据判断停留地点，以下是部分定位。")];
  for (const item of items) {
    lines.push(item.range + " · " + item.kind + "在" + item.label + "附近 [" + item.ref + "]");
  }
  if (gapCount) lines.push("\n" + gaps.join("、") + (gapCount > gaps.length ? "等 " + gapCount + " 段时间" : "") +
    "缺少连续定位，无法判断期间去向。");
  lines.push("\n地点为估计范围，点编号可查看位置。");
  return lines.join("\n");
}

module.exports = { definition, trackQuestion, trackDay, describeDay };
