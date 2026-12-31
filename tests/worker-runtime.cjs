"use strict";

// Node's fetch accepts options that may be unavailable on the deployed
// compatibility date. Exercise the actual entry point in workerd with a
// synthetic build snapshot, SQLite Durable Object and outbound transport.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { build } = require("esbuild");
const { Miniflare, convertV4MiniflareOptions } = require("miniflare");

async function test() {
  const config = JSON.parse(readFileSync("bridge/worker/wrangler.jsonc", "utf8"));
  const { JOURNEYS_URL, CITIES_URL } = config.vars;
  const a = { name: "新加坡", lat: 1.35, lng: 103.81 };
  const b = { name: "雅加达", lat: -6.2, lng: 106.8 };
  const seed = {
    key: JOURNEYS_URL + "\n" + CITIES_URL, revision: "a".repeat(40), asOf: "2024-01-01T00:00:00Z",
    cities: [{ ...a, country: a.name }], trips: [],
    journeys: [{ from: b, to: a, date: "2025-05-02", mode: "flight" }]
  };
  const journeys = [...seed.journeys, { from: a, to: b, date: "2025-05-04", mode: "flight" }];
  const bundle = await build({
    entryPoints: ["bridge/worker/" + config.main], bundle: true, write: false, format: "esm",
    platform: "browser", external: ["node:*"], conditions: ["workerd", "worker"],
    plugins: [{ name: "fixture", setup(ctx) {
      ctx.onResolve({ filter: /\.wrangler\/travel\.json$/ }, args => ({ path: args.path, namespace: "fixture" }));
      ctx.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: JSON.stringify(seed), loader: "json" }));
    } }]
  });
  let calls = 0;
  const revision = "b".repeat(40);
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: bundle.outputFiles[0].text, compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags, bindings: { ...config.vars, AIGF_PIN: "fixture" },
    durableObjects: Object.fromEntries(config.durable_objects.bindings.map(({ name, class_name }) =>
      [name, { className: class_name, useSQLite: true }])),
    outboundService: async request => {
      calls++;
      if (request.url.endsWith("/commits/main")) return new Response(revision);
      assert.ok(request.url.includes(revision));
      if (request.url.includes("/git/trees/")) return Response.json({
        tree: [{ type: "blob", path: "trip42.md", sha: "d".repeat(40) }]
      });
      if (request.url.endsWith("/trip42.md")) return new Response([
        "---", "title: 城市回忆", "location: 马来西亚 · 新山", "date: 2025-04-12",
        "spots: 公园,博物馆", "excerpt: 参观展览。", "---", "在博物馆看了摄影展。"
      ].join("\n"));
      return Response.json(request.url.endsWith("journeys.json") ? { journeys } : { cities: seed.cities });
    }
  }));
  try {
    const worker = await mf.getWorker();
    const sync = () => worker.scheduled({ cron: config.triggers.crons[0], scheduledTime: Date.now() });
    const post = async (path, body) => (await mf.dispatchFetch("https://test.local/" + path, {
      method: "POST", headers: { "X-Pin": "fixture", "Content-Type": "application/json" },
      body: JSON.stringify(body)
    })).json();
    const today = new Date().toISOString().slice(5, 10);
    const birthdays = await post("assistant", { allSources: true, excluded: [], timeZone: "UTC",
      local: [{ source: "local", id: "n", category: "note", ts: 0, text: "小雨生日是" + today }],
      messages: [{ role: "user", content: "最近有谁过生日吗" }] });
    assert.equal(birthdays.provider, "birthdays");
    assert.equal(birthdays.birthdays.items[0].name, "小雨");
    assert.equal(birthdays.sources[0].source, "local");
    assert.equal((await post("records", { table: "journeys" })).total, 1);
    assert.equal(calls, 0);
    assert.equal((await sync()).outcome, "ok");
    assert.equal(calls, 5);
    assert.equal((await post("records", { table: "journeys" })).total, 2);
    const reply = await post("assistant", { allSources: true, excluded: [], timeZone: "Asia/Singapore",
      local: [], messages: [{ role: "user", content: "我什么时候去的新加坡" }] });
    assert.match(reply.content, /2025-05-02 至 2025-05-04/);
    const recall = await post("assistant", { allSources: true, excluded: [], timeZone: "Asia/Singapore",
      local: [], messages: [{ role: "user", content: "我在马来西亚干了什么" }] });
    assert.match(recall.content, /博物馆/);
    assert.match(recall.sources[0].text, /摄影展/);
    assert.equal((await post("records", { table: "trips", contains: "摄影展" })).total, 1);
    assert.equal(calls, 5);
    assert.equal((await sync()).outcome, "ok");
    assert.equal(calls, 6);
  } finally { await mf.dispose(); }
  console.log("workerd: pass (scheduled ingestion, SQLite, library and assistant)");
}
test().catch(err => { console.error(err); process.exitCode = 1; });
