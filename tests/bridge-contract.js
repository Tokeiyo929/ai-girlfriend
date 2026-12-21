"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const chat = require("../bridge/shared/chat");
const facts = require("../bridge/shared/facts");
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

const normalized = facts.normFact({ source: "test", category: "unknown", fact: "hello", ts: 7 });
assert.equal(normalized.category, "misc");
assert.equal(facts.factId(normalized, require("node:crypto").createHash).length, 20);

const { createHash } = require("node:crypto");
const { once } = require("node:events");
const { DatabaseSync } = require("node:sqlite");
const { createServer } = require("../bridge/server");

assert.equal(facts.normFact({ source: "x" }), null);
assert.equal(facts.normFact({ fact: "x" }), null);
assert.ok(facts.normFact({ source: "x", fact: "text" }).ts > 0);
assert.notEqual(facts.factId(normalized, createHash), facts.factId({ ...normalized, key: "other" }, createHash));

// 使用真实 schema、参数和 SQL。仅将 Neon 的位置参数改为 SQLite 的匿名参数。
function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(path.join(__dirname, "../bridge/worker/schema.sql"), "utf8"));
  return {
    close: () => db.close(),
    query(sql, params = []) {
      let n = 0;
      const text = sql.replace(/\$(\d+)/g, (_, i) => {
        assert.equal(+i, ++n);
        return "?";
      });
      assert.equal(params.length, n);
      if (sql.startsWith("SELECT id") && params.length) assert.match(sql, /WHERE ts >= \$1/);
      return db.prepare(text).all(...params);
    }
  };
}

async function exercise(request, model) {
  const call = async (path, method = "GET", body, expected = 200) => {
    const res = await request(path, { method, body: JSON.stringify(body) });
    assert.equal(res.status, expected, method + " " + path);
    return res.json();
  };
  assert.ok((await call("/health")).ok);
  await call("/facts", "POST", {}, 400);
  await call("/facts", "DELETE", undefined, 400);
  await call("/facts?source=" + "x".repeat(41), "DELETE", undefined, 400);
  await call("/profile?since=invalid", "GET", undefined, 400);
  const batch = { facts: [
    { source: "test", key: "k", fact: "第一条", ts: 1000 },
    { source: "test", key: "k", fact: "第一条", ts: 2000 },
    { source: "blog", fact: "另一条", ts: 3000 },
    { source: "empty" }
  ] };
  const stat = { ok: true, added: 2, total: 2, rejected: 1 };
  assert.deepEqual(await call("/facts", "POST", batch), stat);
  assert.deepEqual(await call("/facts", "POST", batch), { ...stat, added: 0 });
  const profile = await call("/profile");
  assert.equal(profile.model, model);
  assert.equal(profile.count, 2);
  assert.deepEqual(profile.facts.map((f) => f.ts), [1000, 3000]);
  assert.deepEqual((await call("/profile?since=3000")).facts, [profile.facts[1]]);
  assert.equal((await call("/profile?since=3001")).count, 0);
  assert.equal((await call("/facts?source=test", "DELETE")).removed, 1);
  assert.equal((await call("/facts?source=test", "DELETE")).removed, 0);
  assert.deepEqual((await call("/profile")).facts, [profile.facts[1]]);
  const bulk = Array.from({ length: 501 }, (_, i) => ({ source: "batch", fact: "item " + i }));
  assert.deepEqual(await call("/facts", "POST", { facts: bulk }),
    { ok: true, added: 501, total: 502, rejected: 0 });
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
    const denied = await worker.fetch(new Request(base + "/facts?source=test", { method: "DELETE" }), env);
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
