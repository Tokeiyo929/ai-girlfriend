"use strict";

const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { once } = require("node:events");
const http = require("node:http");
const { localRecords, createTools } = require("../bridge/shared/tools");
const { askAgent } = require("../bridge/shared/agent");
const { datasets, library, documentReaders } = require("../bridge/shared/datasets");
const { createServer } = require("../bridge/server");

const db = new DatabaseSync(":memory:");
db.exec("CREATE TABLE foods (id INTEGER, name TEXT, brand_name TEXT, categories TEXT, flavors TEXT, preference TEXT, worth_it TEXT, modify_at TEXT, comment TEXT)");
const insert = db.prepare("INSERT INTO foods(id,name,worth_it) VALUES (?, ?, ?)");
const day = Date.parse("2025-01-01T16:05:00Z");
for (let i = 0; i < 650; i++) insert.run(i, i ? "面条" : "小巷清蒸鱼", "yes");
let reads = 0;
const sql = { query(query, params) {
  reads++;
  return db.prepare(query.replace(/\$\d+/g, "?")).all(...params);
} };
const body = {
  allSources: true, excluded: [], timeZone: "Asia/Shanghai",
  messages: [{ role: "user", content: "上次我吃了什么" }, { role: "assistant", content: "你吃了面条。" },
    { role: "user", content: "再往前呢？一共记了多少种食物？" }],
  local: [
    { id: "a", source: "history", category: "conversation", text: "上次聊过清蒸鱼", ts: day },
    { id: "b", source: "local", category: "note", text: "偏好清淡", isMemory: true, ts: day },
    { id: "c", source: "tasks", category: "task", text: "已完成 · 取菜", ts: day }
  ]
};
const answer = { content: '{"answer":"记录过 650 种，最早是小巷清蒸鱼 [2]。","steps":["周末买鱼"]}' };
function call(name, args) {
  return { id: name, type: "function", function: { name, arguments: JSON.stringify(args) } };
}
const response = message => Response.json({ choices: [{ message }] });

async function run() {
  const dsml = [
    "<｜｜DSML｜｜ calls>", '<｜｜DSML｜｜ invoke name="search_history">',
    '<｜｜DSML｜｜ parameter name="contains" string="true">去\\</｜｜DSML｜｜ parameter>',
    "\\</｜｜DSML｜｜ invoke>", "\\</｜｜DSML｜｜ calls>"
  ].join("\\\n");
  const broken = { ...body, messages: [{ role: "user", content: "上次查了什么" },
    { role: "assistant", content: dsml }, { role: "user", content: "帮我查以前聊过的菜" }],
    local: [...body.local, { ...body.local[0], id: "bad", text: dsml }] };
  const attempts = [];
  const recovered = await askAgent({ body: broken, key: "fake", request: async (_, opts) => {
    attempts.push(JSON.parse(opts.body));
    assert.doesNotMatch(opts.body, /DSML/);
    if (attempts.length === 1) return response({ content: dsml });
    if (attempts.length === 2) return response({ content: dsml, tool_calls: [call("search_history", { contains: "清蒸鱼" })] });
    return response({ content: "之前聊过清蒸鱼。" });
  } });
  assert.equal(recovered.status, 200);
  assert.equal(attempts.length, 3);
  assert.ok(!attempts[1].messages.some(m => m.role === "tool"));
  assert.equal(recovered.data.trace.length, 2);
  assert.equal(recovered.data.content, "之前聊过清蒸鱼。");
  assert.doesNotMatch(JSON.stringify(recovered), /DSML/);
  let failures = 0;
  const failed = await askAgent({ body, key: "fake", request: async () => {
    failures++;
    return response({ content: '{"answer":"<||DSML|| calls>","steps":[]}' });
  } });
  assert.equal(failures, 2);
  assert.equal(failed.status, 502);
  assert.doesNotMatch(JSON.stringify(failed), /DSML/);

  const tripBody = { ...body, messages: [{ role: "user", content: "我什么时候去的日本？" }] };
  let loadsTravel = 0;
  const travelFiles = {
    cities: async () => ({ cities: [{ name: "大阪", country: "日本" }, { name: "东京", country: "日本" }] }),
    journeys: async () => {
      loadsTravel++;
      return { journeys: [
        { from: { name: "东京" }, to: { name: "甲" }, mode: "flight", date: "2025-04-08" },
        { from: { name: "甲" }, to: { name: "乙" }, date: "2025-02-05" },
        { from: { name: "大阪" }, to: { name: "东京" }, mode: "train", date: "2025-04-04" },
        { from: { name: "乙" }, to: { name: "大阪" }, mode: "flight", date: "2025-04-04" }
      ] };
    }
  };
  const dates = await askAgent({ body: tripBody, files: travelFiles });
  assert.match(dates.data.content, /2025-04-04 至 2025-04-08/);
  assert.match(dates.data.content, /大阪 → 东京（火车）\[2\]/);
  assert.equal(dates.data.sources.length, 3);
  assert.deepEqual(dates.data.scope, ["travelarticles"]);
  const city = await askAgent({ body: { ...body, messages: [{ role: "user", content: "我去大阪是什么时候？" }] }, files: travelFiles });
  assert.equal(city.data.sources.length, 2);
  const other = await askAgent({ body: { ...tripBody, excluded: ["travelarticles"] }, files: travelFiles,
    key: "fake", request: async (_, opts) => {
      assert.doesNotMatch(opts.body, /travel_dates|journeys|cities/);
      return response({ content: "行程来源已关闭。" });
    } });
  assert.equal(other.status, 200);
  assert.equal(loadsTravel, 2);
  const thai = { ...body, messages: [{ role: "user", content: "我什么时候去的泰国" }] };
  const partialFiles = {
    cities: async () => ({ cities: [{ name: "金边", country: "柬埔寨" }] }),
    journeys: async () => ({ journeys: [
      { from: { name: "曼谷", lat: 13.7563, lng: 100.5018 }, to: { name: "甲" }, mode: "flight", date: "2025-07-04" },
      { from: { name: "金边", lat: 11.5564, lng: 104.9282 }, to: { name: "乙" }, date: "2025-07-01" }
    ] })
  };
  const regionCalls = [];
  const regionSQL = { query: async (stmt, params) => {
    regionCalls.push(params[1]);
    assert.match(stmt, /public\.track_points/);
    assert.match(stmt, /<@ outline/);
    assert.doesNotMatch(stmt, /ORDER BY day, airport LIMIT|泰国/);
    assert.equal(params[1], "Asia/Bangkok");
    return [{ day: "2025-07-03", points: 130 }, { day: "2025-07-04", points: 210 },
      { day: "2026-02-01", points: 120 }];
  } };
  const tripParams = { body: thai, files: partialFiles, sql: regionSQL };
  const thaiResult = await askAgent(tripParams);
  assert.match(thaiResult.data.content, /2025-07-03 至 2025-07-04 \[2\]、2026-02-01 \[3\]/);
  assert.match(thaiResult.data.content, /曼谷 → 甲/);
  assert.doesNotMatch(thaiResult.data.content, /金边/);
  assert.deepEqual(thaiResult.data.scope, ["travelarticles", "track"]);
  assert.match(thaiResult.data.sources[1].text, /340 个定位点/);
  const justFlight = await askAgent({ ...tripParams, body: { ...thai, excluded: ["track"] } });
  assert.match(justFlight.data.content, /无法确认到达日期/);
  assert.equal(regionCalls.length, 1);
  const justTrack = await askAgent({ ...tripParams, body: { ...thai, excluded: ["travelarticles"] } });
  assert.deepEqual(justTrack.data.scope, ["track"]);
  assert.doesNotMatch(justTrack.data.content, /曼谷/);
  const followCountry = await askAgent({ sql: regionSQL, body: { ...tripBody, messages: [
    ...tripBody.messages, { role: "assistant", content: dates.data.content }, { role: "user", content: "那泰国呢？" }
  ] } });
  assert.match(followCountry.data.content, /2025-07-03 至 2025-07-04/);
  const filesDown = await askAgent({ ...tripParams, files: { journeys: async () => { throw Error(); } } });
  assert.match(filesDown.data.content, /2025-07-03/);
  assert.doesNotMatch(filesDown.data.content, /行程文件暂时无法读取/);
  assert.ok(filesDown.data.trace.includes("行程文件暂时无法读取。"));
  const dbDown = await askAgent({ ...tripParams, sql: { query: async () => { throw Error(); } } });
  assert.match(dbDown.data.content, /曼谷 → 甲/);
  assert.ok(dbDown.data.trace.some(t => t.includes("足迹查询失败")));
  const toolRequests = [];
  const attached = await askAgent({ sql: regionSQL, files: partialFiles, body: { ...body, reference: body.local[2] },
    key: "fake", request: async (_, opts) => {
      const input = JSON.parse(opts.body);
      toolRequests.push(input);
      assert.match(input.messages[0].content, /已完成 · 取菜/);
      assert.ok(input.tools.some(t => t.function.name === "query_source"));
      return response(toolRequests.length === 1 ? { tool_calls: [call("travel_dates", { destination: "泰国" })] } :
        { content: "查询成功" });
    } });
  assert.equal(attached.data.sources[1].id, body.local[2].id);
  assert.equal(JSON.parse(toolRequests[1].messages.at(-1).content).visits[0].points, 340);
  assert.ok(attached.data.scope.includes("track") && attached.data.scope.includes("travelarticles"));
  let travelCalls = 0;
  const tripsResult = await askAgent({ body, files: travelFiles, key: "fake", request: async (_, opts) => {
    const request = JSON.parse(opts.body);
    if (++travelCalls === 1) {
      assert.ok(request.tools.some(t => t.function.name === "travel_dates"));
      return response({ tool_calls: [call("travel_dates", { destination: "日本" })] });
    }
    assert.equal(JSON.parse(request.messages.at(-1).content).items.length, 3);
    return response({ content: "有 3 段行程。" });
  } });
  assert.ok(tripsResult.data.scope.includes("travelarticles"));
  const fallback = documentReaders({ CITIES_URL: "https://raw.githubusercontent.com/example/data/main/cities.json" },
    async (url, opts) => {
      if (url.includes("raw.githubusercontent.com")) return new Response(null, { status: 503 });
      assert.equal(url, "https://api.github.com/repos/example/data/contents/cities.json?ref=main");
      assert.equal(opts.headers.Accept, "application/vnd.github.raw+json");
      return Response.json({ cities: [] });
    });
  assert.deepEqual(await fallback.cities(), { cities: [] });

  const clock = new Date("2026-12-31T16:15:00Z");
  const meals = { ...body, messages: [{ role: "user", content: "我昨天吃了什么？" }] };
  const queries = [];
  const mealSql = { query: async (stmt, params) => {
    queries.push(params);
    assert.match(stmt, /FROM public\.foods/);
    assert.match(stmt, /jsonb_exists/);
    return [
      { id: 1, name: "面", recorded: true, photo: "2026:12:31 12:00:00" },
      { id: 2, name: "饭", recorded: false, photo: "2026:12:31 19:10:00" },
      { id: 3, name: "蛋", recorded: true, photo: null }
    ];
  } };
  const recalled = await askAgent({ body: meals, clock, sql: mealSql });
  assert.deepEqual(queries, [["2026-12-31", "2026:12:31"]]);
  assert.equal(recalled.data.sources.length, 3);
  assert.match(recalled.data.content, /中午：面 \[1\]/);
  assert.match(recalled.data.content, /晚上：饭 \[2\]/);
  assert.match(recalled.data.content, /仅有当天的新增或更新记录：蛋 \[3\]/);
  const blocked = await askAgent({ body: { ...meals, excluded: ["myfood"] }, clock, sql: mealSql });
  assert.match(blocked.data.content, /已关闭/);
  assert.equal(queries.length, 1);
  const empty = await askAgent({ body: meals, clock, sql: { query: async () => [] } });
  assert.match(empty.data.content, /没有找到/);
  const missing = await askAgent({ body: meals, clock, sql: { query: async () => { throw Error("db"); } } });
  assert.match(missing.data.content, /查询失败/);
  const foodRequests = [];
  const follow = await askAgent({ body: { ...meals, messages: [{ role: "user", content: "昨天吃的适合我吗？" }] },
    clock, sql: mealSql, key: "mock", request: async (_, opts) => {
      foodRequests.push(JSON.parse(opts.body));
      return response(foodRequests.length === 1 ? { tool_calls: [call("food_day", { day: "昨天" })] } : answer);
    } });
  assert.equal(follow.status, 200);
  assert.equal(JSON.parse(foodRequests[1].messages.at(-1).content).items.length, 3);
  assert.equal(follow.data.sources.length, 4);

  const travel = { ...body, messages: [{ role: "user", content: "我昨天去哪了？" }] };
  const trackQueries = [];
  const sample = (minute, lat, accuracy = 20) => ({
    ts: String(Date.parse("2026-12-30T16:00:00Z") + minute * 60000), lat, lng: 100, accuracy
  });
  const trackSql = { query: async (stmt, params) => {
    trackQueries.push(params);
    assert.match(stmt, /FROM public\.track_points/);
    assert.match(stmt, /recorded_at >= .*AT TIME ZONE .*recorded_at < .*AT TIME ZONE/);
    assert.doesNotMatch(stmt, /LIMIT|LIKE/);
    return [
      sample(0, 20), sample(3, 20.0001), sample(7, 25, 500), sample(15, 20),
      sample(20, 20.05), sample(25, 20.05), sample(30, 20.05),
      sample(300, 20.05), sample(305, 20.05), sample(310, 20.05),
      sample(320, 20), sample(325, 20), sample(330, 20)
    ];
  } };
  const route = await askAgent({ body: travel, sql: trackSql, clock });
  assert.deepEqual(trackQueries, [["2026-12-31", "Asia/Shanghai"]]);
  assert.deepEqual(route.data.scope, ["track"]);
  assert.deepEqual(route.data.sources.map(r => r.place.label), ["区域 A", "区域 B", "区域 B", "区域 A"]);
  assert.match(route.data.content, /00:00–00:15.*区域 A.*\[1\]/);
  assert.match(route.data.content, /00:30–05:00缺少连续定位/);
  assert.match(route.data.content, /05:20–05:30.*\[4\]/);
  const more = { ...travel, messages: [...travel.messages, { role: "assistant", content: route.data.content },
    { role: "user", content: "那前天呢？" }] };
  await askAgent({ body: more, sql: trackSql, clock });
  assert.deepEqual(trackQueries.at(-1), ["2026-12-30", "Asia/Shanghai"]);
  const off = await askAgent({ body: { ...travel, excluded: ["track"] }, sql: trackSql, clock });
  assert.match(off.data.content, /足迹检索已关闭/);
  assert.equal(trackQueries.length, 2);
  const trip = async rows => (await askAgent({ body: travel, clock, sql: { query: async () => rows } })).data;
  assert.match((await trip([])).content, /没有定位记录/);
  assert.match((await trip([sample(1, 20, 300)])).content, /精度不足/);
  assert.match((await trip([sample(1, 20)])).content, /没有足够证据/);
  assert.match((await askAgent({ body: travel, clock })).data.content, /未连接/);
  assert.match((await askAgent({ body: travel, clock, sql: { query: async () => { throw Error(); } } })).data.content, /查询失败/);
  const agentTrip = [];
  const tripResult = await askAgent({ body: { ...travel, messages: [{ role: "user", content: "昨天在哪停留得最久？" }] },
    sql: trackSql, clock, key: "fake", request: async (_, opts) => {
      agentTrip.push(JSON.parse(opts.body));
      return response(agentTrip.length === 1 ? { tool_calls: [call("track_day", { day: "昨天" })] } :
        { content: "区域 A [1]" });
    } });
  assert.ok(tripResult.data.scope.includes("track"));
  assert.equal(JSON.parse(agentTrip[1].messages.at(-1).content).items.length, 4);
  assert.equal(tripResult.data.sources[1].source, "track");

  const rows = localRecords(body.local, body.timeZone);
  const tools = createTools(rows);
  const query = (name, args) => tools.execute(name, JSON.stringify(args));
  assert.equal(rows.length, 3);
  assert.equal(query("group_counts", { by: "kind" }).total, 2);
  assert.equal(query("search_records", { contains: "已完成" }).total, 1);
  assert.equal(query("search_history", { contains: "清蒸鱼" }).total, 1);
  assert.equal(query("search_records", { contains: "清蒸鱼" }).total, 0);
  assert.equal(query("around_date", { date: "2025-01-02", days: 0 }).total, 2);
  assert.equal(query("group_counts", { by: "month", from: "2025-01-02", until: "2025-01-03", kind: "task" }).total, 1);
  assert.deepEqual(query("compare_terms", { terms: ["取菜", "清蒸鱼"] }).counts.map(c => c.count), [1, 0]);
  assert.ok(query("search_records", { from: "2025-02-30" }).error);
  assert.ok(query("read_record", { ref: 99999 }).error);
  assert.ok(query("search_records", { offset: -1 }).error);
  assert.ok(query("delete", {}).error);
  assert.ok(query("search_records", { sql: "bogus" }).error);
  assert.ok(tools.execute("search_records", "{").error);
  let loads = 0;
  const files = documentReaders({ POSTS_URL: "https://test.invalid/posts-config.json" }, async (url, options) => {
    loads++;
    assert.equal(options.redirect, "manual");
    return Response.json({ posts: [{ title: "第一篇", project: "甲" }, { title: "第二篇", project: "甲" }] });
  });
  const directory = await library(null, null, true, files);
  assert.deepEqual(directory.data.tables, [{ table: "posts", source: "blog" }]);
  assert.equal(loads, 0);
  const docs = datasets(null, [], [], [], [], files);
  const posts = await docs.execute("query_source", JSON.stringify({ table: "posts", contains: "第一" }));
  assert.equal(posts.items[0].title, "第一篇");
  assert.deepEqual((await docs.execute("group_source", '{"table":"posts","by":"project"}')).items, [{ label: "甲", n: 2 }]);
  assert.equal(datasets(null, ["blog"], [], [], [], files).definitions.length, 0);
  assert.equal(loads, 2);
  const moved = documentReaders({ POSTS_URL: "https://test.invalid/posts.json" },
    async () => Response.redirect("https://other.invalid/posts.json"));
  await assert.rejects(moved.posts(), /读取失败/);

  const { createWorker } = await import("../bridge/worker/src/worker.js");
  const seen = [];
  const worker = createWorker(() => sql, async (_, request) => {
    const input = JSON.parse(request.body);
    if (!seen.length) assert.equal(reads, 0);
    seen.push(input);
    if (seen.length === 1) return response({ tool_calls: [
      call("group_source", { by: "worth_it", table: "foods" }),
      call("query_source", { table: "foods", contains: "清蒸鱼" })
    ] });
    if (seen.length === 2) return response({ tool_calls: [
      call("read_record", { ref: JSON.parse(input.messages.at(-1).content).items[0].ref })
    ] });
    return response(answer);
  });
  const post = (payload, pin = "ok") => worker.fetch(new Request("https://test.invalid/assistant", {
    method: "POST", headers: { "X-Pin": pin }, body: JSON.stringify(payload)
  }), { AIGF_PIN: "ok", DEEPSEEK_KEY: "fake" });
  assert.equal((await post(body, "wrong")).status, 401);
  assert.equal((await post({ ...body, allSources: false })).status, 400);
  assert.equal((await post({ ...body, excluded: ["local"] })).status, 400);
  assert.equal(seen.length, 0);
  const result = await (await post(body)).json();
  assert.equal(seen.length, 3);
  assert.deepEqual(seen[0].messages.slice(1), body.messages);
  assert.equal(seen[0].tools.length, 12);
  assert.ok(seen[0].tools.some(t => t.function.name === "track_day"));
  assert.match(seen[0].messages[0].content, /偏好清淡/);
  assert.doesNotMatch(JSON.stringify(seen[0]), /小巷清蒸鱼|王同学/);
  assert.match(seen[1].messages.at(-2).content, /650/);
  assert.equal(JSON.parse(JSON.parse(seen[2].messages.at(-1).content).text).name, "小巷清蒸鱼");
  assert.equal(reads, 2);
  assert.equal(result.sources[1].id, "foods:0");
  assert.equal(result.trace.length, 4);
  assert.ok(result.scope.includes("myfood"));

  db.exec("CREATE TABLE music_tracks(id INTEGER, title TEXT, artist TEXT, album TEXT, bilibili_url TEXT)");
  const music = db.prepare("INSERT INTO music_tracks VALUES (?, ?, ?, ?, ?)");
  for (let i = 0; i < 13; i++) music.run(i, "曲目" + i, i ? "甲" : "乙", i ? "一般" : "100%新", null);
  const live = datasets(sql, ["friendsapp"], [], []);
  const read = args => live.execute("query_source", JSON.stringify(args));
  assert.ok(!live.catalog.some(t => t.table === "friends"));
  assert.ok((await read({ table: "friends" })).error);
  assert.ok((await read({ table: "music_tracks", field: "not_a_column", contains: "a" })).error);
  assert.ok((await read({ table: "outfits" })).error);
  assert.equal((await read({ table: "music_tracks" })).next, 5);
  assert.equal((await read({ table: "music_tracks" })).total, 13);
  assert.equal((await read({ table: "music_tracks", offset: 10 })).items.length, 3);
  assert.equal((await read({ table: "music_tracks", field: "album", contains: "%" })).items.length, 1);
  const grouped = await live.execute("group_source", JSON.stringify({ table: "music_tracks", by: "artist" }));
  assert.deepEqual(grouped.items, [{ label: "甲", n: 12 }, { label: "乙", n: 1 }]);
  const sourceCalls = [];
  const raw = await askAgent({ sql, body, key: "fake", request: async (_, options) => {
    const input = JSON.parse(options.body);
    sourceCalls.push(input);
    if (sourceCalls.length === 1) return response({ tool_calls: [
      call("group_source", { table: "music_tracks", by: "artist" }),
      call("query_source", { table: "music_tracks", field: "artist", contains: "乙" })
    ] });
    return response({ content: "原表中甲有 12 条，乙有 1 条。" });
  } });
  assert.equal(raw.status, 200);
  assert.equal(raw.data.trace.length, 3);
  assert.equal(JSON.parse(sourceCalls[1].messages.at(-2).content).items[0].n, 12);
  assert.equal(JSON.parse(sourceCalls[1].messages.at(-1).content).items[0].title, "曲目0");
  const closed = [];
  await askAgent({ sql, body: { ...body, excluded: ["myfood"] }, key: "fake", request: async (_, options) => {
    closed.push(JSON.parse(options.body));
    return response(closed.length === 1 ?
      { tool_calls: [call("query_source", { table: "music_tracks" })] } : { content: "无法查询" });
  } });
  assert.ok(JSON.parse(closed[1].messages.at(-1).content).error);
  assert.doesNotMatch(JSON.stringify(closed[0]), /music_tracks|小巷清蒸鱼/);

  let count = 0;
  const loop = await askAgent({ sql, body, key: "fake", request: async (_, options) => {
    count++;
    return response(JSON.parse(options.body).tools ? { tool_calls: [call("invalid", {})] } : answer);
  } });
  assert.equal(loop.status, 200);
  assert.equal(count, 7);
  const aborted = await askAgent({ sql, body, key: "fake", signal: AbortSignal.abort(),
    request: async () => { count++; return response(answer); } });
  assert.equal(aborted.status, 504);
  assert.equal(count, 7);

  const mock = http.createServer((req, res) => {
    req.resume();
    res.end(JSON.stringify({ choices: [{ message: answer }] }));
  });
  const server = createServer(sql);
  try {
    for (const s of [mock, server]) { s.listen(0, "127.0.0.1"); await once(s, "listening"); }
    process.env.AIGF_CHAT_UPSTREAM = "http://127.0.0.1:" + mock.address().port;
    process.env.DEEPSEEK_KEY = "fake";
    const res = await fetch("http://127.0.0.1:" + server.address().port + "/assistant", {
      method: "POST", body: JSON.stringify(body)
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).content, answer.content);
  } finally {
    mock.close();
    server.close();
    db.close();
  }
  console.log("agent: pass (direct SQL, tool registry, Worker + Node, simulated model)");
}

run().catch(error => { console.error(error); process.exitCode = 1; });
