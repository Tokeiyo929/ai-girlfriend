import assert from "node:assert/strict";
import { TravelCatalog, catalogReaders, synchronize } from "../bridge/worker/src/catalog.js";
import { askAgent } from "../bridge/shared/agent.js";
import { library } from "../bridge/shared/datasets.js";
import { groupVisits } from "../bridge/shared/regions.js";

const root = "https://raw.githubusercontent.com/example/travel/main/";
const env = { JOURNEYS_URL: root + "journeys.json", CITIES_URL: root + "cities.json" };
const a = { name: "新加坡", lat: 1.35, lng: 103.81 };
const b = { name: "雅加达", lat: -6.2, lng: 106.8 };
const journeys = [
  { from: a, to: b, mode: "flight", date: "2025-06-02" },
  { from: b, to: a, mode: "flight", date: "2025-06-04" }
];
const cities = [{ ...a, country: a.name }];
let rev = "a".repeat(40), upstream = 0, mode = "ok";
async function request(url) {
  upstream++;
  if (mode === "offline") throw Error("offline");
  if (url.endsWith("commits/main")) return new Response(rev);
  assert.ok(url.includes(rev) && !url.includes("/main/"));
  if (url.includes("cities.json")) {
    if (mode === "partial") return new Response(null, { status: 503 });
    return Response.json({ cities: mode === "invalid" ? [{}] : cities });
  }
  return Response.json({ journeys });
}

const seed = await synchronize(env, null, request);
assert.equal(upstream, 3);
assert.equal(await synchronize(env, seed, request), seed);
assert.equal(upstream, 4);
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
  for (mode of ["partial", "invalid", "offline"]) {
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
  assert.equal(upstream, before);
} finally {
  globalThis.fetch = original;
}
console.log("catalog: pass (atomic sync, isolation, offline queries, shared tool execution)");
