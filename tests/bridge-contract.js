"use strict";

const assert = require("node:assert/strict");
const chat = require("../bridge/shared/chat");
const assemble = require("../bridge/assemble");

const valid = {
  model: "deepseek-chat",
  stream: true,
  sysBudget: 5,
  ingredients: { core: "core", softs: ["soft"], messages: [{ role: "user", content: "hi" }] }
};

const converted = chat.toUpstreamBody(valid, assemble.assemble);
assert.equal(converted.ok, true);
assert.deepEqual(converted.body.messages[0], { role: "system", content: "coresoft" });
assert.deepEqual(converted.body.messages[1], valid.ingredients.messages[0]);
assert.equal(Object.prototype.hasOwnProperty.call(converted.body, "ingredients"), false);
assert.equal(Object.prototype.hasOwnProperty.call(converted.body, "sysBudget"), false);
assert.equal(chat.validateIngredients({}).ok, false);

const { once } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const { createServer } = require("../bridge/server");

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE ingredients (id INTEGER, name TEXT, amount TEXT)");
  db.prepare("INSERT INTO ingredients VALUES (?, ?, ?)").run(1, "番茄", "2个");
  return {
    close: () => db.close(),
    query: (query, params) => db.prepare(query.replace(/\$\d+/g, "?")).all(...params)
  };
}

async function exercise(request, model) {
  const call = async (path, method = "GET", body, expected = 200) => {
    const res = await request(path, { method, body: JSON.stringify(body) });
    assert.equal(res.status, expected, method + " " + path);
    return res.json();
  };
  assert.ok((await call("/health")).ok);
  await call("/facts", "POST", {}, 404);
  await call("/facts?source=test", "DELETE", undefined, 404);
  await call("/profile", "GET", undefined, 404);
  const directory = await call("/sources");
  assert.equal(directory.model, model);
  assert.ok(directory.tables.some(t => t.table === "ingredients"));
  assert.doesNotMatch(JSON.stringify(directory), /番茄/);
  await call("/records", "POST", { table: "unknown" }, 400);
  const page = await call("/records", "POST", { table: "ingredients", contains: "番茄" });
  assert.equal(page.records.length, 1);
  assert.equal(JSON.parse(page.records[0].text).amount, "2个");
}

async function testArticles() {
  const { fetchArticle } = require("../bridge/shared/fetchText");
  const start = "https://example.org/first";
  const calls = [];
  const article = await fetchArticle(start, async (target, options) => {
    calls.push(target);
    assert.equal(options.redirect, "manual");
    if (target === start) return new Response(null, { status: 302, headers: { location: "/post" } });
    return new Response("<p>一条正文</p><script>skip</script>");
  });
  assert.deepEqual(calls, [start, "https://example.org/post"]);
  assert.equal(article.data.text, "一条正文");
  const oversized = await fetchArticle(start, async () => new Response("文".repeat(180000)));
  assert.equal(oversized.status, 413);
  const redirected = await fetchArticle(start, async () => new Response(null, {
    status: 302, headers: { location: "http://localhost" }
  }));
  assert.equal(redirected.status, 400);
  assert.equal((await fetchArticle(start, async () => new Response(null, { status: 404 }))).status, 502);
}

async function run() {
  await testArticles();
  const local = fixture();
  const server = createServer(local);
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    await exercise((path, options) => fetch(base + path, options), !!process.env.DEEPSEEK_KEY);
  } finally {
    server.close();
    local.close();
  }

  const { createWorker } = await import("../bridge/worker/src/worker.js");
  const remote = fixture();
  try {
    const worker = createWorker(() => remote);
    const env = { AIGF_PIN: "fixture", DEEPSEEK_KEY: "test" };
    const base = "https://test.invalid";
    const denied = await worker.fetch(new Request(base + "/sources"), env);
    assert.equal(denied.status, 401);
    await exercise((path, options) => worker.fetch(new Request(base + path, {
      ...options, headers: { "X-Pin": env.AIGF_PIN }
    }), env), true);
  } finally {
    remote.close();
  }
  console.log("bridge-contract: pass");
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
