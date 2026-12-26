import assert from "node:assert/strict";
import { TravelCatalog, catalogReaders, synchronize } from "../bridge/worker/src/catalog.js";
import { askAgent } from "../bridge/shared/agent.js";
import { library } from "../bridge/shared/datasets.js";
import { groupVisits } from "../bridge/shared/regions.js";
import { passageFor } from "../bridge/shared/journalRecords.js";

const root = "https://raw.githubusercontent.com/example/travel/main/";
const env = { JOURNEYS_URL: root + "journeys.json", CITIES_URL: root + "cities.json" };
const a = { name: "新加坡", lat: 1.35, lng: 103.81 };
const b = { name: "雅加达", lat: -6.2, lng: 106.8 };
const journeys = [
  { from: a, to: b, mode: "flight", date: "2025-06-02" },
  { from: b, to: a, mode: "flight", date: "2025-06-04" }
];
const cities = [{ ...a, country: a.name }, { name: "新山", country: "马来西亚", trip: 9 }];
const journal = [
  "---", "title: 南方的雨", "location: 马来西亚 · 新山", "date: 2025-06-03",
  "spots: 旧街,小广场", "excerpt: 半天的行程。", "---", "# 下午",
  "在旧街逛书店。", "![小广场的钟](images/one.webp)", "甲".repeat(2600),
  "突然下雨，跑进画廊避雨。", "# 手记", "傍晚搭车返回。"
].join("\r\n");
let rev = "a".repeat(40), upstream = 0, mode = "ok";
async function request(url) {
  upstream++;
  if (mode === "offline") throw Error("offline");
  if (url.endsWith("commits/main")) return new Response(rev);
  assert.ok(url.includes(rev) && !url.includes("/main/"));
  if (url.includes("/git/trees/")) return Response.json({ truncated: mode === "truncated", tree: [
    { path: "trip9.md", type: "blob", sha: rev }, { path: "draft/trip8.md", type: "blob", sha: rev }
  ] });
  if (url.endsWith("trip9.md")) return new Response(mode === "corrupt" ? "invalid" : journal);
  if (url.includes("cities.json")) {
    if (mode === "partial") return new Response(null, { status: 503 });
    return Response.json({ cities: mode === "invalid" ? [{}] : cities });
  }
  return Response.json({ journeys });
}

const seed = await synchronize(env, null, request);
assert.equal(upstream, 5);
assert.equal(seed.trips.length, 1);
assert.match(seed.trips[0].body, /小广场的钟/);
assert.doesNotMatch(seed.trips[0].body, /one.webp/);
assert.equal(passageFor(seed.trips[0], "躲雨", false), null);
assert.match(passageFor(seed.trips[0], "躲雨", true).passage, /画廊避雨/);
assert.equal(passageFor(seed.trips[0], "躲雨", true).match, "相关段落，需核实");
assert.equal(await synchronize(env, seed, request), seed);
assert.equal(upstream, 6);
const oldSchema = { ...seed, trips: undefined };
assert.equal((await synchronize(env, oldSchema, request)).trips[0].id, 9);
const records = new Map();
const storage = {
  get: async k => records.get(k),
  put: async (k, v) => records.set(k, v),
  transaction: async fn => fn(storage)
};
const obj = new TravelCatalog({ storage }, env);
let reads = 0;
env.CATALOG = { idFromName: key => key, get: () => ({
  fetch(url) { reads++; return obj.fetch(new Request(url)); }
}) };
const sync = () => obj.fetch(new Request("https://catalog/sync", { method: "POST" }));
const original = globalThis.fetch;
try {
  globalThis.fetch = request;
  const firstRequest = catalogReaders(env, seed);
  assert.equal((await firstRequest.cities()).revision, seed.revision);
  rev = "b".repeat(40);
  await sync();
  assert.equal(records.get("current").revision, rev);
  assert.equal((await firstRequest.journeys()).revision, seed.revision);
  assert.equal(reads, 1);
  rev = "c".repeat(40);
  for (mode of ["partial", "invalid", "offline", "truncated", "corrupt"]) {
    await assert.rejects(sync());
    assert.equal(records.get("current").revision, "b".repeat(40));
  }

  const before = upstream;
  const files = catalogReaders(env, seed);
  const page = await library(null, { table: "journeys" }, false, files);
  assert.equal(page.data.records.length, 2);
  assert.equal((await files.cities()).revision, "b".repeat(40));
  const daily = [
    { day: "2025-06-01", airport: "", points: 10 },
    { day: "2025-06-02", airport: "SIN", points: 20 },
    { day: "2025-06-03", airport: "SIN", points: 10 },
    { day: "2025-06-04", airport: "", points: 15 }
  ];
  assert.equal(groupVisits(daily, new Set()).length, 2);
  assert.equal(groupVisits([{ ...daily[1], points: 1 }], new Set(["2025-06-02"])).length, 0);
  let sqlReads = 0;
  const sql = { async query(_, params) {
    sqlReads++;
    assert.equal(params[1], "Asia/Singapore");
    assert.ok(JSON.parse(params[6]).some(([code]) => code === "SIN"));
    return daily;
  } };
  const body = { allSources: true, excluded: [], timeZone: "Asia/Shanghai", local: [],
    messages: [{ role: "user", content: "我什么时候去的新加坡" }] };
  const result = await askAgent({ sql, files, body });
  assert.equal(result.data.provider, "travel_dates");
  assert.equal(result.data.toolCount, 1);
  assert.match(result.data.content, /2025-06-01 至 2025-06-02/);
  assert.match(result.data.content, /2025-06-04/);
  assert.doesNotMatch(result.data.content, /2025-06-03|无法读取/);
  assert.equal(result.data.sources.length, 4);
  assert.equal(reads, 2);
  let step = 0;
  const model = await askAgent({ sql, files, body: { ...body, messages: [{ role: "user", content: "对比两次转机" }] },
    key: "fixture", request: async (_, opts) => {
      const input = JSON.parse(opts.body);
      if (++step === 1) {
        const tool_calls = ["first", "again"].map(id => ({ id, type: "function",
          function: { name: "travel_dates", arguments: JSON.stringify({ destination: "新加坡" }) } }));
        return Response.json({ choices: [{ message: { tool_calls } }] });
      }
      assert.deepEqual(input.messages.at(-1).content, input.messages.at(-2).content);
      return Response.json({ choices: [{ message: { content: "两段记录" } }] });
    } });
  assert.equal(model.data.provider, "model");
  assert.equal(model.data.toolCount, 1);
  assert.deepEqual(model.data.sources, result.data.sources);
  assert.equal(sqlReads, 2);
  const journalPage = await library(null, { table: "trips", contains: "画廊" }, false, files);
  assert.equal(journalPage.data.total, 1);
  const question = content => ({ role: "user", content });
  const recall = async (...messages) => (await askAgent({ files, body: { ...body, messages } })).data;
  const malaysia = question("我在马来西亚干了什么");
  const activity = await recall(malaysia);
  assert.equal(activity.provider, "search_trips");
  assert.equal(activity.toolCount, 1);
  assert.equal(activity.sources[0].id, "trips:9");
  assert.match(activity.content, /2025-06-03.*新山.*\[1\]/);
  assert.match(activity.content, /旧街、小广场/);
  assert.match(activity.content, /傍晚搭车/);
  assert.doesNotMatch(activity.content, /雅加达/);
  assert.match((await recall(question("我在新山都做过什么？"))).content, /旧街/);
  const when = question("我什么时候去的马来西亚");
  const dates = await recall(when);
  assert.match(dates.content, /游记标注的日期为 2025-06-03/);
  assert.match((await recall(when, { role: "assistant", content: dates.content }, question("我在那里做了什么"))).content, /旧街/);
  const followup = { ...body, messages: [malaysia, { role: "assistant", content: activity.content }, question("在哪儿避雨？")] };
  let turns = 0;
  const details = await askAgent({ files, body: followup, key: "fixture", request: async (_, opts) => {
    const input = JSON.parse(opts.body);
    const call = (name, args) => ({ tool_calls: [{ id: name, type: "function",
      function: { name, arguments: JSON.stringify(args) } }] });
    let message;
    if (++turns === 1) {
      assert.ok(input.tools.some(t => t.function.name === "search_trips"));
      message = call("search_trips", { destination: "新山", contains: "避雨" });
    } else if (turns === 2) {
      const [item] = JSON.parse(input.messages.at(-1).content).items;
      assert.match(item.passage, /画廊避雨/);
      message = call("read_record", { ref: item.ref, offset: 2400 });
    } else {
      assert.match(JSON.parse(input.messages.at(-1).content).text, /画廊避雨/);
      message = { content: "在画廊避雨 [1]" };
    }
    return Response.json({ choices: [{ message }] });
  } });
  assert.equal(details.data.toolCount, 2);
  assert.equal(details.data.sources.length, 1);
  const hidden = await askAgent({ files, body: { ...body, messages: [malaysia], excluded: ["travelarticles"] },
    key: "fixture", request: async (_, opts) => {
      assert.doesNotMatch(opts.body, /search_trips|小广场|新山/);
      return Response.json({ choices: [{ message: { content: "暂无证据" } }] });
    } });
  assert.equal(hidden.data.sources.length, 0);
  assert.equal(upstream, before);
} finally {
  globalThis.fetch = original;
}
console.log("catalog: pass (atomic sync, isolation, offline queries, shared tool execution)");
