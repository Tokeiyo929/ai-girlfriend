"use strict";

// 本地调试服务默认只绑定 127.0.0.1。与 Worker 共用只读业务表查询。
const http = require("http");
const https = require("https");
const { library, documentReaders } = require("./shared/datasets");
const { readFile } = require("node:fs/promises");
const asm = require("./assemble");
const chatContract = require("./shared/chat");
const { askAgent } = require("./shared/agent");
const { fetchArticle } = require("./shared/fetchText");

const PORT = Number(process.env.AIGF_BRIDGE_PORT) || 8787;
const HOST = process.argv.includes("--lan") ? "0.0.0.0" : "127.0.0.1";

const MAX_BODY = 50 * 1024 * 1024;

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*"
  });
  res.end(body);
}

function createServer(sql = null, env = process.env) {
  const files = documentReaders(env);
  for (const table of ["posts", "journeys", "cities", "trips"]) {
    const path = env[table.toUpperCase() + "_FILE"];
    if (path) files[table] = async () => JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
  }
  return http.createServer((req, res) => handleRequest(sql, files, req, res));
}

function handleRequest(sql, files, req, res) {
  const url = new URL(req.url, "http://" + HOST + ":" + PORT);
  if (req.method === "GET" && url.pathname === "/health") {
    send(res, 200, { ok: true, version: "1.424.0" });
    return;
  }
  // 上游转发（/chat 与 /chatv2 共用）：请求体原样 POST 上游（默认 DeepSeek，
  // AIGF_CHAT_UPSTREAM 可换任意 OpenAI 兼容端点——e2e 用它指到局域网 vLLM），响应（含 SSE
  // 流）原样回传，本机不理解不改写；key 走 env DEEPSEEK_KEY 不落盘。本地轨免鉴权。
  function forwardUpstream(res, payload) {
    const upstreamUrl = process.env.AIGF_CHAT_UPSTREAM || "https://api.deepseek.com/chat/completions";
    const upMod = upstreamUrl.indexOf("https://") === 0 ? https : http; // 局域网 vLLM 走 http
    const up = upMod.request(
      upstreamUrl,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-length": payload.length,
          Authorization: "Bearer " + process.env.DEEPSEEK_KEY
        }
      },
      (upRes) => {
        res.writeHead(upRes.statusCode || 502, {
          "content-type": upRes.headers["content-type"] || "application/json; charset=utf-8",
          "access-control-allow-origin": "*"
        });
        upRes.on("error", () => res.destroy());
        upRes.pipe(res); // SSE 边收边发
      }
    );
    up.on("error", () => {
      if (!res.destroyed && !res.headersSent) send(res, 502, { ok: false, error: "upstream error" });
    });
    res.on("close", () => {
      if (!res.writableFinished) up.destroy();
    });
    up.end(payload);
  }

  function collectBody(req, res, handler) {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size <= MAX_BODY) chunks.push(c);
    });
    req.on("end", () => {
      if (size > MAX_BODY) {
        send(res, 413, { ok: false, error: "body too large" });
        return;
      }
      handler(Buffer.concat(chunks));
    });
  }

  if (req.method === "POST" && url.pathname === "/assistant") {
    const controller = new AbortController();
    res.on("close", () => { if (!res.writableFinished) controller.abort(); });
    collectBody(req, res, async payload => {
      let body;
      try { body = JSON.parse(payload.toString("utf8")); } catch { /* 统一校验 */ }
      const result = await askAgent({ sql, files, body, key: process.env.DEEPSEEK_KEY,
        endpoint: process.env.AIGF_CHAT_UPSTREAM || undefined, signal: controller.signal });
      if (!res.destroyed) send(res, result.status, result.data);
    });
    return;
  }
  if (req.method === "POST" && (url.pathname === "/chat" || url.pathname === "/chatv2")) {
    if (!process.env.DEEPSEEK_KEY) {
      send(res, 500, { ok: false, error: "DEEPSEEK_KEY missing" });
      return;
    }
    collectBody(req, res, (payload) => {
      if (url.pathname === "/chat") return forwardUpstream(res, payload);
      let body = null;
      try {
        body = JSON.parse(payload.toString("utf8"));
      } catch (e) {
        send(res, 400, { ok: false, error: "bad json" });
        return;
      }
      const converted = chatContract.toUpstreamBody(body, asm.assemble);
      if (!converted.ok) {
        send(res, 400, { ok: false, error: converted.error });
        return;
      }
      if (converted.dropped) console.log("[budget] 系统块超预算，已放弃", converted.dropped, "块");
      forwardUpstream(res, Buffer.from(JSON.stringify(converted.body)));
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/sources") {
    library(sql, null, !!process.env.DEEPSEEK_KEY, files).then(r => send(res, r.status, r.data));
    return;
  }
  if (req.method === "POST" && url.pathname === "/records") {
    collectBody(req, res, async payload => {
      let query;
      try { query = JSON.parse(payload.toString()); } catch { return send(res, 400, { error: "bad json" }); }
      const result = await library(sql, query || {}, !!process.env.DEEPSEEK_KEY, files);
      send(res, result.status, result.data);
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/fetch") {
    fetchArticle(url.searchParams.get("url")).then(({ status, data }) => send(res, status, data));
    return;
  }
  send(res, 404, { ok: false, error: "not found" });
}

if (require.main === module) {
  const sql = process.env.DATABASE_URL ? require("@neondatabase/serverless").neon(process.env.DATABASE_URL) : null;
  createServer(sql).listen(PORT, HOST, () => {
    console.log("[aigf-bridge] listening on http://" + HOST + ":" + PORT +
      (sql ? "  storage: Neon" : "  DATABASE_URL 缺失（只能查询本机内容）"));
  });
}

module.exports = { createServer };
