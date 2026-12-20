// 他的档案 bridge · Cloudflare Worker 版（aigf.tuqingyu.xyz）
// 与本地 bridge/server.js 同构：POST /facts 幂等、DELETE /facts?source= 撤档、
// GET /profile?since=、GET /health。
// 差异：数据存 Neon aigf_facts（2026-12-20 从 D1 迁来，与本地 bridge/server.js 同库同表，
// 只增不改）；/facts 与 /profile 需 X-Pin 鉴权（env.AIGF_PIN）。
// 幂等 id = sha1(source\0key\0fact).slice(0,20)，与本地账本同算法——两端互推不重复。
import { createHash } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { assemble } from "../../assemble.js";
import { CATEGORIES, factId, normFact } from "../../shared/facts.js";
import { toUpstreamBody } from "../../shared/chat.js";
import { htmlToText, guardUrl } from "../../shared/fetchText.js";

const VERSION = "1.432.0";
const DEEPSEEK_CHAT = "https://api.deepseek.com/chat/completions";
const INSERT_CHUNK = 500; // 500 行 × 7 参数 = 3500，Postgres 单语句 65535 上限内余量充足（与本地 server.js 同值）

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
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

// ---- 事实账本（Neon aigf_facts，2026-12-20 从 D1 迁来）----
// DATABASE_URL 是 wrangler secret（wrangler secret put DATABASE_URL），与本地
// bridge/server.js 同库同表。连接按 URL 缓存复用——secret 值不变则整个 isolate 共用一份。
// 写腿走 sql.query 参数化、读腿标签模板——v1.2.0 驱动 unsafe() 假成功的教训（迁移脚本实证
// query 通路真落库）；HTTP 模式走全局 fetch，Worker 环境原生可用（本 Worker 不用事务）。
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

// bigint 列经 Neon HTTP JSON 回来是字符串——ts/created_at 转 Number（客户端 since 增量
// 比较与水位计算都吃数字）
function rowToJson(r) {
  return {
    id: r.id,
    source: r.source,
    category: r.category,
    key: r.key,
    fact: r.fact,
    ts: Number(r.ts),
    created_at: Number(r.created_at),
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // ---------- 健康检查（免鉴权，探活用） ----------
    if (url.pathname === "/health") {
      return json({ ok: true, version: VERSION });
    }

    // ---------- 推送事实（幂等） ----------
    if (url.pathname === "/facts" && request.method === "POST") {
      const { err } = checkPin(request, env);
      if (err) return err;

      const body = await request.json().catch(() => null);
      const rawList = body && Array.isArray(body.facts) ? body.facts : null;
      if (!rawList) return json({ error: "需要 {facts:[...]}" }, 400);

      const rows = [];
      let rejected = 0;
      for (const raw of rawList) {
        const f = normFact(raw);
        if (!f) { rejected++; continue; }
        rows.push({ ...f, id: factId(f, createHash) });
      }

      // 多值 INSERT ... ON CONFLICT DO NOTHING 分片（与本地 server.js 同语义）：
      // 500 行 × 7 参数 = 3500，Postgres 单语句 65535 上限内余量充足
      const sql = neonSql(env);
      if (!sql) return json({ error: "DATABASE_URL missing" }, 500);
      let added = 0;
      try {
        for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
          const chunk = rows.slice(i, i + INSERT_CHUNK);
          let idx = 0;
          const placeholders = chunk
            .map(() => "(" + Array.from({ length: 7 }, () => "$" + (++idx)).join(",") + ")")
            .join(",");
          const params = chunk.flatMap((r) => [r.id, r.source, r.category, r.key, r.fact, r.ts, Date.now()]);
          const inserted = await sql.query(
            `INSERT INTO aigf_facts (id, source, category, "key", fact, ts, created_at) VALUES ${placeholders} ON CONFLICT (id) DO NOTHING RETURNING id`,
            params
          );
          added += inserted.length;
        }
      } catch (e) {
        console.error("[facts] 写库失败:", e.message);
        return json({ ok: false, error: "storage error" }, 500);
      }
      return json({ ok: true, added, total: rows.length, rejected });
    }

    // ---------- 撤档（v1.614.0 删除通道） ----------
    // 只增不改覆盖不了「上游整表改数据」：Neon contacts/friends 的 id 整表重发号后，
    // 旧键事实同 key 换了人，幽灵不清她档案永远同页自相矛盾。DELETE /facts?source=x
    // 按 source 整源撤（Pin 鉴权同 /facts；键级细粒度删除走小程序档案管理页）。
    // push 默认仍只增不删——全量镜像语义只随 push-neon --prune 显式打开。
    if (url.pathname === "/facts" && request.method === "DELETE") {
      const { err } = checkPin(request, env);
      if (err) return err;
      const source = String(url.searchParams.get("source") || "").trim().slice(0, 40);
      if (!source) return json({ error: "需要 ?source=" }, 400);
      const sql = neonSql(env);
      if (!sql) return json({ error: "DATABASE_URL missing" }, 500);
      try {
        const gone = await sql`DELETE FROM aigf_facts WHERE source = ${source} RETURNING id`;
        return json({ ok: true, removed: gone.length });
      } catch (e) {
        console.error("[facts] 撤源失败:", e.message);
        return json({ ok: false, error: "storage error" }, 500);
      }
    }

    // ---------- 拉取档案 ----------
    if (url.pathname === "/profile" && request.method === "GET") {
      const { err } = checkPin(request, env);
      if (err) return err;

      // ?since= 增量：只回 ts >= since 的事实（首次全量不传 since），与本地语义一致
      const since = Number(url.searchParams.get("since")) || 0;
      const sql = neonSql(env);
      if (!sql) return json({ error: "DATABASE_URL missing" }, 500);
      let results;
      try {
        results = since
          ? await sql`SELECT id, source, category, "key", fact, ts, created_at FROM aigf_facts WHERE ts >= ${since} ORDER BY ts ASC, id ASC`
          : await sql`SELECT id, source, category, "key", fact, ts, created_at FROM aigf_facts ORDER BY ts ASC, id ASC`;
      } catch (e) {
        console.error("[facts] 读库失败:", e.message);
        return json({ ok: false, error: "storage error" }, 500);
      }
      const list = results.map(rowToJson);
      // model 声明（v1.676.0 连接测试补模型 key 验证）：presence 布尔不回 key 本体——
      // 探针 GET /profile?since=now 一次请求同验地址可达+PIN 正确+服务活着+模型 key
      // 已配四件事。key 只在 /chat//chatv2 处拦（500），key 没配时探针照旧 200 绿灯，
      // 绿灯撒谎是诊断工具最坏的失败模式；老客户端忽略该字段零影响
      return json({ ok: true, count: list.length, facts: list, model: !!env.DEEPSEEK_KEY });
    }

    // ---------- 聊天纯转发（v1.422.0） ----------
    // 小程序包里不再带 DeepSeek key（secret.js 的 apiKey 撤走）——key 住 Worker secret
    // （DEEPSEEK_KEY，wrangler secret put），请求体原样转发、响应体（含 SSE 流）原样
    // 回传，Worker 不理解不改写。X-Pin 同档案同步。翻译/照片描述/记忆提炼/精评/日程
    // 刷新等小口仍走 /chat（客户端拼好固定提示词，与拼装上云无关）。
    if (url.pathname === "/chat" && request.method === "POST") {
      const { err } = checkPin(request, env);
      if (err) return err;
      if (typeof env.DEEPSEEK_KEY !== "string" || !env.DEEPSEEK_KEY) {
        return json({ error: "DEEPSEEK_KEY missing" }, 500);
      }
      const body = await request.text();
      const upstream = await fetch(DEEPSEEK_CHAT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: "Bearer " + env.DEEPSEEK_KEY
        },
        body
      });
      // 流式透传：Response(upstream.body) 直接把上游可读流挂到响应上，SSE 增量边收边发
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "Content-Type": upstream.headers.get("Content-Type") || "application/json; charset=utf-8" }
      });
    }

    // ---------- 聊天拼装转发（v1.423.0 拼装上云） ----------
    // 与本地 bridge/assemble.js + server.js /chatv2 同构：小程序只发原料
    // {model,stream,temperature,effort,sysBudget,ingredients:{core,softs,messages}}，
    // 这里按 token 预算拼出 system 再转发 DeepSeek——块合成上云，改拼装口径只动这里
    // （+本地 assemble.js），不再需要重传小程序包。拼装规则直接复用本地 bridge 的纯函数，
    // 避免 Node 与 Worker 两条运行时各自维护一份预算逻辑。
    if (url.pathname === "/chatv2" && request.method === "POST") {
      const { err } = checkPin(request, env);
      if (err) return err;
      if (typeof env.DEEPSEEK_KEY !== "string" || !env.DEEPSEEK_KEY) {
        return json({ error: "DEEPSEEK_KEY missing" }, 500);
      }
      const body = await request.json().catch(() => null);
      const converted = toUpstreamBody(body, assemble);
      if (!converted.ok) {
        return json({ error: converted.error }, 400);
      }
      const out = converted.body;
      const upstream = await fetch(DEEPSEEK_CHAT, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: "Bearer " + env.DEEPSEEK_KEY
        },
        body: JSON.stringify(out)
      });
      return new Response(upstream.body, {
        status: upstream.status,
        headers: { "Content-Type": upstream.headers.get("Content-Type") || "application/json; charset=utf-8" }
      });
    }

    // ---------- 文章正文代理（v1.431.0 数据库文本资料口径） ----------
    // GET /fetch?url= ：档案事实里的链接（他写过的文章/收藏的文本资料）是入口，正文
    // 不在库里，小程序域名校验抓不了外站——Worker 代抓公网页面拆纯文本回 {text}。
    // SSRRF 门（shared/fetchText.guardUrl 只放行公网 http(s)）+ 拆文/上限同本地
    // server.js 内联同款（shared/fetchText），X-Pin 同档案同步。
    if (url.pathname === "/fetch" && request.method === "GET") {
      const { err } = checkPin(request, env);
      if (err) return err;
      const target = url.searchParams.get("url") || "";
      const deny = guardUrl(target);
      if (deny) return json({ ok: false, error: deny }, 400);
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 10000);
        const upRes = await fetch(target, {
          redirect: "follow",
          signal: ac.signal,
          headers: {
            "user-agent": "Mozilla/5.0 (compatible; aigf-bridge/1.431.0; +https://tuqingyu.xyz)",
            accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5"
          }
        });
        clearTimeout(timer);
        if (!upRes.ok) return json({ ok: false, error: "http " + upRes.status }, 502);
        const html = await upRes.text();
        return json({ ok: true, text: htmlToText(html) });
      } catch (e) {
        return json({ ok: false, error: "fetch error" }, 502);
      }
    }

    return json({ error: "not found" }, 404);
  },
};
