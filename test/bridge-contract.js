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

const worker = fs.readFileSync(path.join(__dirname, "../bridge/worker/src/worker.js"), "utf8");
assert.match(worker, /shared\/chat\.js/);
assert.match(worker, /shared\/facts\.js/);
assert.doesNotMatch(worker, /const estimateTokens =/);
assert.doesNotMatch(worker, /function normFact\(/);

// v1.614.0 撤档通道：DELETE /facts?source= 按 source 整源撤（Pin 鉴权同 /facts），
// 上游整表改数据（contacts/friends id 重发号）后的幽灵清口；D1 语句精确锚定
assert.match(worker, /request\.method === "DELETE"/);
assert.match(worker, /DELETE FROM facts WHERE source = \?/);

// v1.676.0 连接测试补模型 key 验证：双侧 /profile 响应带 model 布尔（!!env.DEEPSEEK_KEY /
// !!process.env.DEEPSEEK_KEY，presence 声明不回 key 本体），探针一次请求同验四件事；
// 老 bridge 无字段 undefined≠false 不误报，纯增强非契约破坏
const serverJs = fs.readFileSync(path.join(__dirname, "../bridge/server.js"), "utf8");
assert.match(worker, /model: !!env\.DEEPSEEK_KEY/);
assert.match(serverJs, /model: !!process\.env\.DEEPSEEK_KEY/);

console.log("bridge-contract: pass");
