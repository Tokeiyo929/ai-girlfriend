"use strict";

const { resolveDay } = require("./day");
const { regionFor, endpointMatcher, visitDates, groupVisits } = require("./regions");
const { journalMatches, citeJournal } = require("./journalRecords");

const definition = { type: "function", function: {
  name: "travel_dates",
  description: "按国家或城市查询旅行日期，核对行程和历史足迹。区分定位日期、机场转机及交通日期，不能仅凭返程推算到达日期。",
  parameters: { type: "object", properties: {
    destination: { type: "string", minLength: 1, maxLength: 60, description: "一个国家或城市的名称" }
  }, required: ["destination"], additionalProperties: false }
} };

function destinationQuestion(messages) {
  const clean = text => text.replace(/[\s，。？?！!]/g, "");
  const q = clean(messages.at(-1).content).replace(/(?:呢|啊|来着)$/, "");
  const when = "(?:什么时候|啥时候|哪一年|哪年|哪天|几月几号|几月份|几月)";
  const first = new RegExp("^(?:请)?(?:帮我查一下|帮我查查|查一下|还记得)?我?(?:是)?" + when +
    "(?:去|到)(?:过|了|的)?([^的]{1,60}?)(?:的|旅游的|旅行的)?$").exec(q);
  const last = new RegExp("^我?(?:去|到)(?:过|了)?(.{1,60}?)(?:的时间|那次|那趟)?(?:是|是在)?" + when + "(?:去的|的)?$").exec(q);
  const follow = clean(messages.at(-1).content).match(/^那?(.{1,60}?)呢$/);
  if (follow && regionFor(follow[1]) && messages.length >= 3 && destinationQuestion(messages.slice(0, -2))) {
    return follow[1];
  }
  return first?.[1] || last?.[1];
}

function city(endpoint) {
  return typeof endpoint === "string" ? endpoint : endpoint?.name;
}

// Join the city directory to both endpoints. Outbound, domestic and return
// legs can be attached to different journals or have no journal at all.
function journeyDates(journeys, cities, destination, region, sources) {
  const names = new Set(cities.filter(c => c?.country === destination && typeof c.name === "string").map(c => c.name));
  names.add(destination);
  const inside = endpointMatcher(region);
  const legs = [];
  for (const [index, row] of journeys.entries()) {
    const from = city(row?.from), to = city(row?.to);
    if (typeof from !== "string" || typeof to !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !resolveDay(row.date)) continue;
    const origin = names.has(from) || inside(row.from);
    const target = names.has(to) || inside(row.to);
    if (!origin && !target) continue;
    const kind = !origin ? "前往" : !target ? "离开" : "境内";
    const mode = { flight: "航班", bus: "巴士", train: "火车", ferry: "渡轮" }[row.mode] || "行程";
    legs.push({ index, date: row.date, from, to, kind, mode });
  }
  const order = { "前往": 0, "境内": 1, "离开": 2 };
  legs.sort((a, b) => a.date.localeCompare(b.date) || order[a.kind] - order[b.kind]);
  const items = legs.map(({ index, ...leg }) => {
    const text = leg.date + " · " + leg.mode + " · " + leg.from + " → " + leg.to;
    const ref = sources.push({ id: "journeys:" + index, source: "travelarticles", category: "journeys", text, ts: 0 });
    return { ...leg, ref };
  });
  return items;
}

function dates({ start, end }) {
  return start === end ? start : start + " 至 " + end;
}

async function travelDates({ files, sql, timeZone }, destination, sources) {
  if (typeof destination !== "string" || !destination.trim() || destination.length > 60) return { error: "请提供国家或城市名" };
  destination = destination.trim();
  const region = regionFor(destination);
  const [routes, directory, fixes, articles] = await Promise.allSettled([
    Promise.resolve().then(() => files?.journeys?.()),
    Promise.resolve().then(() => files?.cities?.()),
    sql && region ? visitDates(sql, region, timeZone) : null,
    Promise.resolve().then(() => files?.trips?.())
  ]);
  const warnings = [], scope = [], trace = [], visits = [], snapshots = [];
  let items = [];
  if (files) {
    if (Array.isArray(routes.value?.journeys)) {
      const cities = directory.value?.cities;
      items = journeyDates(routes.value.journeys, Array.isArray(cities) ? cities : [], destination, region, sources);
      scope.push("travelarticles");
      trace.push("行程 · " + destination + " · " + items.length + " 条交通记录");
      const { snapshotAt, revision } = routes.value;
      if (snapshotAt) snapshots.push("行程版本 " + revision.slice(0, 8) + " · 同步于 " + snapshotAt.slice(0, 10));
      trace.push(...snapshots);
      if (directory.status === "rejected") warnings.push("到访城市目录暂时不可用。");
    } else if (files.journeys) warnings.push("行程文件暂时无法读取。");
  }
  if (fixes.value) {
    const { zone } = fixes.value;
    scope.push("track");
    const flightDays = new Set(items.filter(i => i.mode === "航班").map(i => i.date));
    for (const visit of groupVisits(fixes.value.rows, flightDays)) {
      const nearby = visit.airports.length ? "\n包含有航班记录当天的机场附近定位（" +
        visit.airports.join("、") + "），不代表已入境。" : "";
      const text = destination + " · " + dates(visit) + "\n" + visit.points + " 个定位点，按" +
        (region.zone ? "当地" : "手机") + "时区 " + zone + " 统计。地理边界为近似范围。" + nearby;
      const ref = sources.push({ id: "track:" + destination + ":" + visit.start, source: "track",
        category: "track_points", text, ts: 0 });
      visits.push({ ...visit, ref });
    }
    trace.push("足迹 · " + zone + " · " + visits.reduce((n, v) => n + v.points, 0) + " 个定位点");
  } else if (fixes.status === "rejected") warnings.push("足迹查询失败，未能核对定位日期。");
  const journals = [];
  if (Array.isArray(articles.value?.trips)) {
    if (!scope.includes("travelarticles")) scope.push("travelarticles");
    for (const t of articles.value.trips) {
      if (!journalMatches(t, destination, directory.value?.cities || [])) continue;
      journals.push({ date: t.date, location: t.location, ref: citeJournal(t, sources) });
    }
    trace.push("游记 · " + destination + " · " + journals.length + " 篇");
  } else if (articles.status === "rejected") warnings.push("游记暂时不可用。");
  return { destination, items, visits, journals, zone: fixes.value?.zone, localZone: !!region?.zone, scope, warnings, snapshots, trace };
}

function describeDates({ destination, items, visits, journals, localZone }) {
  const first = items[0], last = items.at(-1);
  const paired = first?.kind === "前往" && last.kind === "离开" &&
    items.slice(1, -1).every(item => item.kind === "境内");
  const lines = [];
  if (visits.length) {
    lines.push("按" + (localZone ? "当地" : "手机") + "时间，" + destination + "的足迹记录为 " +
      visits.map(v => dates(v) + " [" + v.ref + "]").join("、") + "。");
    if (visits.some(v => v.airports.length)) lines.push("包含机场附近的定位，可能是转机。");
  } else if (paired && !journals.length) {
    lines.push("行程记录显示，你去" + destination + "的时间是 " + dates({ start: first.date, end: last.date }) + "。");
  } else if (!journals.length && items.length && items.every(i => i.kind === "离开")) {
    lines.push("只查到离开" + destination + "的行程，无法确认到达日期。");
  } else if (!journals.length) lines.push("和" + destination + "有关的行程记录如下。");
  if (journals.length) lines.push("游记标注的日期为 " +
    journals.map(t => t.date + "（" + t.location + "）[" + t.ref + "]").join("、") + "，未必是到达日期。");
  return [...lines, ...items.map(i => i.date + " · " + i.from + " → " + i.to + "（" + i.mode + "）[" + i.ref + "]")].join("\n");
}

module.exports = { definition, destinationQuestion, journeyDates, travelDates, describeDates };
