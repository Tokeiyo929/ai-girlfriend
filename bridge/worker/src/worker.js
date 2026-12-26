import { neon } from "@neondatabase/serverless";
import { assemble } from "../../assemble.js";
import { library, documentReaders } from "../../shared/datasets.js";
import { toUpstreamBody } from "../../shared/chat.js";
import { askAgent } from "../../shared/agent.js";
import { fetchArticle } from "../../shared/fetchText.js";
import { owner, smsReady } from "./ownerLogin.js";
export { OwnerLogin } from "./ownerLogin.js";

const VERSION = "2.6.0";
const DEEPSEEK_CHAT = "https://api.deepseek.com/chat/completions";
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

function checkPin(request, env) {
  if (typeof env.AIGF_PIN !== "string" || !env.AIGF_PIN) {
    return { err: json({ error: "AIGF_PIN missing" }, 500) };
  }
  if (request.headers.get("X-Pin") !== env.AIGF_PIN) {
    return { err: json({ error: "未授权" }, 401) };
  }
  return {};
}

async function checkLogin(request, env) {
  // 迁移前只允许原有访问码。配置单一机主后，即使短信服务配置缺失，也不能降级到旧登录。
  if (env.OWNER_PHONE === undefined) return checkPin(request, env);
  if (!smsReady(env)) return { err: json({ ok: false }, 503) };
  const auth = request.headers.get("Authorization");
  if (!auth) return { err: json({ ok: false }, 401) };
  const res = await owner(env).fetch("https://owner/session", { headers: { Authorization: auth } });
  return res.ok ? {} : { err: res };
}

// 同一 isolate 按连接串复用 Neon 客户端。
let sqlCache = null;
let sqlCacheUrl = "";
function neonSql(env) {
  const url = env.DATABASE_URL;
  if (typeof url !== "string" || !url) return null;
  if (sqlCacheUrl !== url) {
    sqlCache = neon(url);
    sqlCacheUrl = url;
  }
  return sqlCache;
}

export function createWorker(getSql = neonSql, modelFetch = fetch, readers = documentReaders) {
  async function fetchRequest(request, env) {
    const url = new URL(request.url);

    // ---------- 健康检查（免鉴权，探活用） ----------
    if (url.pathname === "/health") {
      return json({ ok: true, version: VERSION });
    }

    if (url.pathname === "/auth/status" && request.method === "GET") {
      return json({ sms: env.OWNER_PHONE !== undefined });
    }

    if (["/auth/send", "/auth/verify", "/auth/logout"].includes(url.pathname) && request.method === "POST") {
      if (!smsReady(env)) return json({ ok: false }, 503);
      return owner(env).fetch(request);
    }

    if ((request.method === "GET" && url.pathname === "/sources") ||
        (request.method === "POST" && url.pathname === "/records")) {
      const { err } = await checkLogin(request, env);
      if (err) return err;
      const body = request.method === "GET" ? null : (await request.json().catch(() => null)) || {};
      const result = await library(getSql(env), body, !!env.DEEPSEEK_KEY, readers(env));
      return json(result.data, result.status);
    }

    if (request.method === "POST" && url.pathname === "/assistant") {
      const { err } = await checkLogin(request, env);
      if (err) return err;
      const result = await askAgent({ sql: getSql(env), body: await request.json().catch(() => null),
        key: env.DEEPSEEK_KEY, signal: request.signal, request: modelFetch, files: readers(env) });
      return json(result.data, result.status);
    }

    if (request.method === "POST" && (url.pathname === "/chat" || url.pathname === "/chatv2")) {
      const { err } = await checkLogin(request, env);
      if (err) return err;
      if (typeof env.DEEPSEEK_KEY !== "string" || !env.DEEPSEEK_KEY) {
        return json({ error: "DEEPSEEK_KEY missing" }, 500);
      }
      let body;
      if (url.pathname === "/chatv2") {
        const converted = toUpstreamBody(await request.json().catch(() => null), assemble);
        if (!converted.ok) return json({ error: converted.error }, 400);
        body = JSON.stringify(converted.body);
      } else {
        body = await request.text();
      }
      try {
        const upstream = await fetch(DEEPSEEK_CHAT, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            Authorization: "Bearer " + env.DEEPSEEK_KEY
          },
          body,
          signal: request.signal
        });
        return new Response(upstream.body, {
          status: upstream.status,
          headers: { "Content-Type": upstream.headers.get("Content-Type") || "application/json; charset=utf-8" }
        });
      } catch {
        return json({ ok: false, error: "upstream error" }, 502);
      }
    }

    if (url.pathname === "/fetch" && request.method === "GET") {
      const { err } = await checkLogin(request, env);
      if (err) return err;
      const result = await fetchArticle(url.searchParams.get("url"));
      return json(result.data, result.status);
    }

    return json({ error: "not found" }, 404);
  }
  return { fetch: fetchRequest };
}

export default createWorker();
