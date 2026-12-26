"use strict";

const { resolveDay } = require("./day");

const definition = { type: "function", function: {
  name: "travel_dates",
  description: "按国家或城市查行程中的交通日期和路线。国家通过到访城市目录关联，日期是行程记录日期，不能推算跨夜的到达时间。",
  parameters: { type: "object", properties: {
    destination: { type: "string", minLength: 1, maxLength: 60, description: "一个国家或城市的名称" }
  }, required: ["destination"], additionalProperties: false }
} };

function destinationQuestion(text) {
  const q = text.replace(/[\s，。？?！!]/g, "").replace(/(?:呢|啊|来着)$/, "");
  const when = "(?:什么时候|啥时候|哪一年|哪年|哪天|几月几号|几月份|几月)";
  const first = new RegExp("^(?:请)?(?:帮我查一下|帮我查查|查一下|还记得)?我?(?:是)?" + when +
    "(?:去|到)(?:过|了|的)?([^的]{1,60}?)(?:的|旅游的|旅行的)?$").exec(q);
  const last = new RegExp("^我?(?:去|到)(?:过|了)?(.{1,60}?)(?:的时间|那次|那趟)?(?:是|是在)?" + when + "(?:去的|的)?$").exec(q);
  return first?.[1] || last?.[1];
}

function city(endpoint) {
  return typeof endpoint === "string" ? endpoint : endpoint?.name;
}

// Join the city directory to both endpoints. Outbound, domestic and return
// legs can be attached to different journals or have no journal at all.
async function travelDates(files, destination, sources) {
  if (typeof destination !== "string" || !destination.trim() || destination.length > 60) return { error: "请提供国家或城市名" };
  destination = destination.trim();
  let journeys, cities;
  try {
    const [routes, directory] = await Promise.all([files.journeys(), files.cities?.()]);
    journeys = routes.journeys;
    cities = directory?.cities ?? [];
    if (!Array.isArray(journeys) || !Array.isArray(cities)) throw Error();
  } catch { return { error: "行程资料暂时无法读取，不能据此判断是否去过。" }; }
  const names = new Set(cities.filter(c => c?.country === destination && typeof c.name === "string").map(c => c.name));
  names.add(destination);
  const legs = [];
  for (const [index, row] of journeys.entries()) {
    const from = city(row?.from), to = city(row?.to);
    if (typeof from !== "string" || typeof to !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
        !resolveDay(row.date) || (!names.has(from) && !names.has(to))) continue;
    const kind = !names.has(from) ? "前往" : !names.has(to) ? "离开" : "境内";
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
  return { destination, items };
}

function describeDates({ destination, items }) {
  const first = items[0], last = items.at(-1);
  const paired = first.kind === "前往" && last.kind === "离开" &&
    items.slice(1, -1).every(item => item.kind === "境内");
  const heading = paired ? "行程记录显示，你去" + destination + "的时间是 " + first.date +
    (last.date === first.date ? "" : " 至 " + last.date) + "。" : "和" + destination + "有关的行程记录如下。";
  return [heading, ...items.map(i => i.date + " · " + i.from + " → " + i.to + "（" + i.mode + "）[" + i.ref + "]")].join("\n");
}

module.exports = { definition, destinationQuestion, travelDates, describeDates };
