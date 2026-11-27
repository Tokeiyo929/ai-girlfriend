// 他的档案 bridge · Cloudflare Worker 版（aigf.tuqingyu.xyz）
// 与本地 bridge/server.js 同构：POST /facts 幂等、GET /profile?since=、GET /health。
// 差异：数据存 D1（facts 表，只增不改）；/facts 与 /profile 需 X-Pin 鉴权（env.AIGF_PIN）。
// 幂等 id = sha1(source\0key\0fact).slice(0,20)，与本地账本同算法——两端互推不重复。
import { createHash } from "node:crypto";

const VERSION = "1.423.0";
const DEEPSEEK_CHAT = "https://api.deepseek.com/chat/completions";
const CATEGORIES = ["body", "food", "travel", "work", "social", "blog", "style", "contact", "misc"];
const MAX_FACT_LEN = 500;
const INSERT_CHUNK = 14; // 每条 INSERT 的 VALUES 行数上限：D1 单语句 100 绑定参数上限（14 行×7 列=98）

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });

function factId(f) {
  return createHash("sha1")
    .update(String(f.source) + "\u0000" + String(f.key || "") + "\u0000" + String(f.fact))
    .digest("hex")
    .slice(0, 20);
}

// 单条清洗：与本地 normFact 同规则。source/category/fact 必填合法；ts 缺省补当下；key 缺省空串。
function normFact(raw) {
  if (!raw || typeof raw !== "object") return null;
  const source = String(raw.source || "").trim().slice(0, 40);
  const fact = String(raw.fact || "").trim().slice(0, MAX_FACT_LEN);
  const category = CATEGORIES.indexOf(raw.category) >= 0 ? raw.category : "misc";
  const key = String(raw.key || "").trim().slice(0, 80);
  if (!source || !fact) return null;
  const ts = Number.isFinite(raw.ts) && raw.ts > 0 ? Math.floor(raw.ts) : Date.now();
  return { source, category, key, fact, ts };
}

function checkPin(request, env) {
  if (typeof env.AIGF_PIN !== "string" || !env.AIGF_PIN) {
    return { err: json({ error: "AIGF_PIN missing" }, 500) };
  }
  if (request.headers.get("X-Pin") !== env.AIGF_PIN) {
    return { err: json({ error: "未授权" }, 401) };
  }
  return {};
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
        rows.push({ ...f, id: factId(f) });
      }

      // 多值 INSERT OR IGNORE 分片：D1 单语句参数有上限，100 行/条安全
      let added = 0;
      for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        const chunk = rows.slice(i, i + INSERT_CHUNK);
        const placeholders = chunk.map(() => "(?,?,?,?,?,?,?)").join(",");
        const params = chunk.flatMap((r) => [r.id, r.source, r.category, r.key, r.fact, r.ts, Date.now()]);
        const res = await env.DB.prepare(
          `INSERT OR IGNORE INTO facts (id, source, category, key, fact, ts, created_at) VALUES ${placeholders}`
        ).bind(...params).run();
        added += res.meta.changes || 0;
      }
      return json({ ok: true, added, total: rows.length, rejected });
    }

    // ---------- 拉取档案 ----------
    if (url.pathname === "/profile" && request.method === "GET") {
      const { err } = checkPin(request, env);
      if (err) return err;

      // ?since= 增量：只回 ts >= since 的事实（首次全量不传 since），与本地语义一致
      const since = Number(url.searchParams.get("since")) || 0;
      const stmt = since
        ? env.DB.prepare("SELECT id, source, category, key, fact, ts, created_at FROM facts WHERE ts >= ? ORDER BY ts, id").bind(since)
        : env.DB.prepare("SELECT id, source, category, key, fact, ts, created_at FROM facts ORDER BY ts, id");
      const { results } = await stmt.all();
      return json({ ok: true, count: results.length, facts: results });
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
    // （+本地 assemble.js），不再需要重传小程序包。沿袭 v1.182.0（SillyTavern World Info
    // budget 对齐）：core 永不裁，softs 按传入顺序（=buildPayload 既定优先级）累加，装不下
    // 整块放弃绝不截半块。token 估算不求精确（CJK 0.7/字、其余 0.3/字符），与小程序
    // utils/budget.js 的 estimateTokens 同口径——Worker 自包含单文件，以下为内联同款，
    // 改 bridge/assemble.js 必须同步改这里。
    if (url.pathname === "/chatv2" && request.method === "POST") {
      const { err } = checkPin(request, env);
      if (err) return err;
      if (typeof env.DEEPSEEK_KEY !== "string" || !env.DEEPSEEK_KEY) {
        return json({ error: "DEEPSEEK_KEY missing" }, 500);
      }
      const body = await request.json().catch(() => null);
      const ing = body && body.ingredients;
      if (!ing || !Array.isArray(ing.softs) || !Array.isArray(ing.messages)) {
        return json({ error: "需要 {ingredients:{core,softs,messages}}" }, 400);
      }
      const estimateTokens = (text) => {
        const s = String(text || "");
        const cjk = (s.match(/[\u4e00-\u9fff\u3040-\u30ff\u31f0-\u31ff\uac00-\ud7af]/g) || []).length;
        return Math.ceil(cjk * 0.7 + (s.length - cjk) * 0.3);
      };
      const DEFAULT_SYS_BUDGET = 16000;
      const assemble = (core, softs, tokenBudget) => {
        const c = String(core || "");
        const list = Array.isArray(softs) ? softs.filter((b) => typeof b === "string" && b) : [];
        let budget = Number(tokenBudget);
        if (!isFinite(budget) || budget <= 0) budget = DEFAULT_SYS_BUDGET;
        const room = budget - estimateTokens(c);
        const kept = [];
        let used = 0;
        let dropped = 0;
        for (let i = 0; i < list.length; i += 1) {
          const t = estimateTokens(list[i]);
          if (used + t <= room) { kept.push(list[i]); used += t; } else { dropped += 1; }
        }
        return { sys: c + kept.join(""), kept, dropped };
      };
      const assembled = assemble(ing.core, ing.softs, body.sysBudget);
      const out = Object.assign({}, body, {
        messages: [{ role: "system", content: assembled.sys }].concat(ing.messages)
      });
      delete out.ingredients;
      delete out.sysBudget;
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

    return json({ error: "not found" }, 404);
  },
};
