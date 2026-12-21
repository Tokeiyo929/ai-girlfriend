import assert from "node:assert/strict";
import { OwnerLogin, createWorker } from "../bridge/worker/src/worker.js";
import { aliyun } from "../bridge/worker/src/sms.js";

const phone = "+8613000000000";
const env = {
  OWNER_PHONE: phone, AIGF_PIN: "ingest", ALIBABA_CLOUD_ACCESS_KEY_ID: "test",
  ALIBABA_CLOUD_ACCESS_KEY_SECRET: "fixture", SMS_SIGN_NAME: "测试"
};
const calls = [];
let now = Date.now();
Date.now = () => now;
let queue = Promise.resolve();
const ctx = {
  storage: new Map(),
  blockConcurrencyWhile(fn) {
    queue = queue.then(fn);
    return queue;
  }
};
ctx.storage.put = ctx.storage.set;
const login = new OwnerLogin(ctx, env);
env.LOGIN = {
  idFromName: name => name,
  get: () => ({ fetch: (url, opts) => login.fetch(new Request(url, opts)) })
};
const worker = createWorker(() => ({ query: () => [] }));
login.sms = aliyun(env, async (url, opts) => {
  const target = new URL(url);
  assert.equal(opts.redirect, "manual");
  assert.equal(target.hostname, "dypnsapi.aliyuncs.com");
  const params = target.searchParams;
  assert.equal(params.get("PhoneNumber"), phone.slice(3));
  assert.match(opts.headers.authorization, /^ACS3-HMAC-SHA256 Credential=test,SignedHeaders=host;.*Signature=[0-9a-f]{64}$/);
  calls.push(opts.headers["x-acs-action"]);
  if (calls.at(-1) === "SendSmsVerifyCode") {
    assert.equal(params.get("CodeLength"), "6");
    assert.equal(params.get("ReturnVerifyCode"), "false");
    assert.equal(params.get("AutoRetry"), "0");
    assert.equal(params.get("TemplateCode"), "100001");
    return Response.json({ Success: true, Code: "OK", Model: { VerifyCode: "not-for-client" } });
  }
  assert.equal(calls.at(-1), "CheckSmsVerifyCode");
  const pass = params.get("VerifyCode") === "012345";
  return Response.json({ Success: true, Code: "OK", Model: { VerifyResult: pass ? "PASS" : "UNKNOWN" } });
});
function route(path, body, headers = {}) {
  const text = JSON.stringify(body);
  const opts = text ? { method: "POST", body: text, headers: {
    "content-type": "application/json", "content-length": String(Buffer.byteLength(text)), ...headers
  } } : { headers };
  return worker.fetch(new Request("https://test.invalid" + path, opts), env);
}
const send = () => route("/auth/send", { phone });
const verify = (code = "012345") => route("/auth/verify", { phone, code });
const pin = { "X-Pin": "ingest" };
assert.equal((await route("/profile", undefined, pin)).status, 401);
assert.equal((await route("/chatv2", {}, pin)).status, 401);
assert.equal((await route("/auth/send", { phone: "+8613000000001" })).status, 401);
assert.equal((await verify()).status, 401);
assert.equal(calls.length, 0);
assert.deepEqual(await (await send()).json(), { ok: true });
assert.equal((await send()).status, 429);
assert.equal((await route("/auth/verify", { phone: "+8613000000001", code: "012345" })).status, 401);
assert.equal(calls.length, 1);
assert.equal((await verify("987654")).status, 401);
const [accepted, replay] = await Promise.all([verify(), verify()]);
assert.equal(accepted.status, 200);
assert.equal(replay.status, 401);
const { token } = await accepted.json();
assert.match(token, /^[0-9a-f]{64}$/);
const auth = { Authorization: "Bearer " + token };
assert.equal((await route("/profile", undefined, auth)).status, 200);
assert.equal((await route("/facts", { facts: [] }, auth)).status, 401);
assert.equal((await route("/auth/logout", {}, auth)).status, 200);
assert.equal((await route("/profile", undefined, auth)).status, 401);
now += 61000;
assert.equal((await send()).status, 200);
for (let i = 0; i < 5; i++) assert.equal((await verify("111111")).status, 401);
assert.equal((await verify()).status, 401);
now += 61000;
assert.equal((await send()).status, 200);
now += 301000;
assert.equal((await verify()).status, 401);
for (let i = 0; i < 2; i++) {
  assert.equal((await send()).status, 200);
  now += 61000;
}
assert.equal((await send()).status, 429);
assert.equal(calls.filter(name => name === "SendSmsVerifyCode").length, 5);
delete env.SMS_SIGN_NAME;
assert.equal((await route("/profile", undefined, pin)).status, 503);
assert.equal((await send()).status, 503);
console.log("SMS login tests passed (no external requests)");
