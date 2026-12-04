"use strict";

// aigf-sdk.js（v1.178.0 他的档案接入 SDK）：给其他个人项目（healthlog/blog/myfood/
// contactapp/travelarticle/outfit-scorer/friends-app）的 Node 工具链调用——项目里
// 产生「关于他的真实事实」的地方（发布脚本/导出脚本/数据整理脚本）require 本文件，
// 推事实进 ai-girlfriend 的 bridge server。那边更新数据就自动流过来，不用定时跑。
// 语义参照 mem0 新算法：facts 只增不改、同 key 追加并存；参照 OTel SDK：内存批处理、
// flush 失败退避重试。零依赖单文件，同步 require 即用。
//
// 用法（在宿主项目的 Node 脚本里）：
//   const aigf = require("D:/GitHub/ai-girlfriend/bridge/sdk/aigf-sdk.js");
//   aigf.configure({ bridge: "https://aigf.tuqingyu.xyz" });       // 公网 Worker（默认，需 AIGF_PIN）
//   aigf.configure({ bridge: "http://127.0.0.1:8787" });           // 本地调试（无需 pin）
//   aigf.facts([{ source: "blog", category: "blog", key: "post:xx", fact: "他写了一篇关于xx的文章" }]);
//   aigf.facts([...更多...]);
//   await aigf.flush(); // 脚本收尾时冲一次；进程退不干净也没关系，下次再推幂等补上
//   await aigf.prune("blog"); // （慎用）按 source 整源撤档——上游整表改数据后配合重推做全量镜像
//
// pin：/facts 与 /profile 都要 X-Pin 鉴权（env.AIGF_PIN 或 configure({pin})），
// 与 contacts/friends/outfit Worker 的 X-Pin 模式同构；本地 server 不校验可带可不带。
// 代理：本机直连 Cloudflare 被干扰时，用 NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7897
// 启动脚本（Node 24 的 fetch 走系统代理）；手机/开发者工具直连域名即可，不用代理。
//
// 事实三铁律：
//   1. 零虚构——fact 必须来自宿主项目的真实数据，一个字不编；
//   2. 自包含——fact 是一句他能被人读懂的第三人称陈述（「他在上海出差三天」），
//      不要写只有项目内代码才懂的行话或 id；
//   3. 幂等安心——同一 fact 推一万遍只存一遍（id=sha1(source+key+fact)），改了
//      内容才算新事实；旧的不会被删（只增不改，注入端每 key 取最新）。

const http = require("http");
const https = require("https");

const DEFAULT_BRIDGE = "http://127.0.0.1:8787";
const MAX_BATCH = 50;
const RETRIES = 3;
const RETRY_BASE_MS = 300;

let bridge = process.env.AIGF_BRIDGE_BASE
  ? String(process.env.AIGF_BRIDGE_BASE).replace(/\/+$/, "")
  : DEFAULT_BRIDGE;
let pin = process.env.AIGF_PIN || "";

function configure(opts) {
  if (opts && opts.bridge) bridge = String(opts.bridge).replace(/\/+$/, "");
  if (opts && opts.pin !== undefined) pin = String(opts.pin);
}

function authHeaders(extra) {
  return pin ? { ...extra, "x-pin": pin } : extra;
}

// 内存批处理队列（进程内 accumulate，flush 或凑满 MAX_BATCH 自动发）
const queue = [];
let flushing = null;

function facts(list) {
  if (!Array.isArray(list)) throw new Error("aigf.facts 需要数组参数");
  for (const f of list) queue.push(f);
  if (queue.length >= MAX_BATCH && !flushing) {
    // 满批自动冲一次（不 await——调用方脚本继续跑，flush 收尾 drain 兜底）
    flush();
  }
  return queue.length;
}

// 用全局 fetch（Node 18+ 内置）：https 公网 Worker、http 本地 server 通吃；
// NODE_USE_ENV_PROXY=1 时自动走系统代理（本机直连 Cloudflare 被干扰的解法）
function postBatch(list, attempt) {
  return fetch(bridge + "/facts", {
    method: "POST",
    headers: authHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({ facts: list }),
    signal: AbortSignal.timeout(8000)
  })
    .then((res) => res.ok)
    .catch(() => false)
    .then((ok) => {
      if (ok || attempt >= RETRIES) return ok;
      // 退避重试：300ms/600ms/900ms；bridge 没起的场景由 flush().catch 兜底，不炸宿主脚本
      return new Promise((r) => setTimeout(r, RETRY_BASE_MS * (attempt + 1))).then(() => postBatch(list, attempt + 1));
    });
}

// 冲队列：失败把批还回队首（等下次 flush）；drain 到队空才返回 true。
// 关键语义：await flush() 必须把当下全部队列冲完——满批自动 flush 是 fire-and-forget，
// 旧实现遇进行中的批直接返回该批承诺，残留队列静默丢失（1319 推送实测丢 316 条）。
function flush() {
  if (flushing) return flushing.then(() => flush());
  if (!queue.length) return Promise.resolve(true);
  const run = () => {
    if (!queue.length) return Promise.resolve(true);
    const batch = queue.splice(0, queue.length);
    return postBatch(batch, 0).then((ok) => {
      if (!ok) queue.unshift(...batch);
      return ok ? run() : false;
    });
  };
  flushing = run()
    .then((ok) => {
      flushing = null;
      return ok;
    })
    .catch(() => {
      flushing = null;
      return false;
    });
  return flushing;
}

// 脚本收尾保险：进程退出前最后冲一次（同步 best-effort，失败不炸退出码）。
// exit 回调里 fetch 的异步请求会被终止，所以这里按协议用 http/https 模块 fire-and-forget。
process.on("exit", () => {
  if (!queue.length || flushing) return;
  try {
    const mod = bridge.startsWith("https:") ? https : http;
    const body = JSON.stringify({ facts: queue.splice(0, queue.length) });
    const req = mod.request(
      bridge + "/facts",
      {
        method: "POST",
        headers: authHeaders({ "content-type": "application/json", "content-length": Buffer.byteLength(body) }),
        timeout: 2000
      }
    );
    req.end(body);
  } catch (e) {
    // 退出时静默
  }
});

// 撤档（v1.614.0 删除通道）：DELETE /facts?source=x 按 source 整源撤——只增不改
// 覆盖不了「上游整表改数据」（Neon contacts/friends id 整表重发号，旧键事实同 key
// 换了人）。配合 push-neon --prune 显式触发；单次请求不重试，失败返回 {ok:false}
// 由 caller 决定（撤档后紧接 flush 重推，失败即中止本次撤档流程）。
function prune(source) {
  const s = String(source || "").trim();
  if (!s) return Promise.reject(new Error("aigf.prune 需要 source"));
  return fetch(bridge + "/facts?source=" + encodeURIComponent(s), {
    method: "DELETE",
    headers: authHeaders({}),
    signal: AbortSignal.timeout(8000)
  })
    .then((res) => (res.ok ? res.json() : { ok: false, removed: 0 }))
    .catch(() => ({ ok: false, removed: 0 }));
}

module.exports = { configure, facts, flush, prune, _bridge: () => bridge };
