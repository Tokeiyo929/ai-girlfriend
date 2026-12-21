"use strict";

const { createHash } = require("node:crypto");
const { normFact, factId } = require("./facts");

const INSERT_CHUNK = 500;

async function appendFacts(sql, raw) {
  const rows = [];
  for (const item of raw) {
    const fact = normFact(item);
    if (fact) rows.push({ ...fact, id: factId(fact, createHash) });
  }
  let added = 0;
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const params = [];
    const values = rows.slice(i, i + INSERT_CHUNK).map((f) => {
      const fields = [f.id, f.source, f.category, f.key, f.fact, f.ts, Date.now()];
      return "(" + fields.map((v) => "$" + params.push(v)).join(",") + ")";
    });
    const inserted = await sql.query(
      'INSERT INTO aigf_facts (id, source, category, "key", fact, ts, created_at) VALUES ' +
        values.join(",") + " ON CONFLICT (id) DO NOTHING RETURNING id", params
    );
    added += inserted.length;
  }
  const [row] = await sql.query("SELECT count(*) AS total FROM aigf_facts");
  return { ok: true, added, total: Number(row.total), rejected: raw.length - rows.length };
}

async function loadFacts(sql, since) {
  const rows = await sql.query(
    'SELECT id, source, category, "key", fact, ts, created_at FROM aigf_facts' +
      (since ? " WHERE ts >= $1" : "") + " ORDER BY ts, created_at, id",
    since ? [since] : []
  );
  return rows.map((row) => ({ ...row, ts: Number(row.ts), created_at: Number(row.created_at) }));
}

function isFactRoute(method, url) {
  return (url.pathname === "/profile" && method === "GET") ||
    (url.pathname === "/facts" && (method === "POST" || method === "DELETE"));
}

// 两端仅负责鉴权、读取请求体和发送响应，校验及存储语义在这里统一。
async function handleFacts(sql, method, url, body, model) {
  const bad = (error, status = 400) => ({ status, data: { ok: false, error } });
  const source = (url.searchParams.get("source") || "").trim();
  const since = Number(url.searchParams.get("since") || 0);
  if (method === "POST" && !Array.isArray(body?.facts)) return bad("需要 {facts:[...]}");
  if (method === "DELETE" && (!source || source.length > 40)) return bad("需要 1–40 字的 source");
  if (method === "GET" && (!Number.isSafeInteger(since) || since < 0)) return bad("无效的 since");
  if (!sql) return bad("DATABASE_URL missing", 500);
  try {
    if (method === "POST") return { status: 200, data: await appendFacts(sql, body.facts) };
    if (method === "DELETE") {
      const gone = await sql.query("DELETE FROM aigf_facts WHERE source = $1 RETURNING id", [source]);
      return { status: 200, data: { ok: true, removed: gone.length } };
    }
    const facts = await loadFacts(sql, since);
    return { status: 200, data: { ok: true, count: facts.length, facts, model } };
  } catch (error) {
    console.error("[facts]", method, error.message);
    return bad("storage error", 500);
  }
}

module.exports = { isFactRoute, handleFacts };
