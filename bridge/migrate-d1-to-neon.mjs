// 一次性迁移：Cloudflare D1 aigf-facts.facts → Neon neondb.aigf_facts
// 数据源 = bridge/data/d1-export-facts.json（wrangler d1 execute --remote --json 导出）
// 分阶段探针（unsafe() 假成功教训）：先证 sql.query 写腿活着，再动真格；
// 每阶段读回验证，数量/逐源/聚合三重核验。
import { readFileSync } from "node:fs";
import { neon } from "@neondatabase/serverless";

// ---- 读 DATABASE_URL（D:/GitHub/MyFood/.env 是唯一线上通路） ----
const envText = readFileSync("D:/GitHub/MyFood/.env", "utf8");
const m = envText.match(/^DATABASE_URL=(.+)$/m);
if (!m) throw new Error("DATABASE_URL not found in MyFood/.env");
const url = m[1].trim().replace(/^["']|["']$/g, "");
const sql = neon(url);

// ---- 导入数据 ----
const exported = JSON.parse(readFileSync("D:/GitHub/ai-girlfriend/bridge/data/d1-export-facts.json", "utf8"));
const rows = exported[0].results;
console.log(`[import] D1 导出行数 = ${rows.length}`);
const bySrc = {};
let factLenSum = 0;
for (const x of rows) {
  bySrc[x.source] = (bySrc[x.source] || 0) + 1;
  factLenSum += String(x.fact).length;
}
console.log(`[import] 逐源 = ${JSON.stringify(bySrc)}`);
console.log(`[import] 聚合锚 factLenSum = ${factLenSum}`);

// ---- 建表（纯标签模板——唯一被验证过的 DDL 通路） ----
await sql`CREATE TABLE IF NOT EXISTS aigf_facts (
  id text PRIMARY KEY,
  source text NOT NULL,
  category text NOT NULL DEFAULT '',
  "key" text NOT NULL DEFAULT '',
  fact text NOT NULL,
  ts bigint NOT NULL,
  created_at bigint NOT NULL
)`;
await sql`CREATE INDEX IF NOT EXISTS aigf_facts_ts_idx ON aigf_facts (ts)`;
const reg = await sql`SELECT to_regclass('aigf_facts') AS t`;
console.log(`[ddl] aigf_facts = ${reg[0].t}`);

// ---- 写腿探针：sql.query 是否真落库（对比 unsafe() 假成功） ----
const probeId = "probe:sql-query-write:" + Date.now();
await sql.query("INSERT INTO aigf_facts (id, source, category, \"key\", fact, ts, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [
  probeId, "probe", "", "", "写腿探针", 0, 0,
]);
const probeBack = await sql`SELECT count(*)::int AS c FROM aigf_facts WHERE id = ${probeId}`;
console.log(`[probe] sql.query 写腿 = ${probeBack[0].c === 1 ? "OK 真落库" : "被吞（需改走标签模板/transaction）"}`);
await sql.query("DELETE FROM aigf_facts WHERE id = $1", [probeId]);

// ---- 批量导入：sql.query 参数化 + ON CONFLICT 幂等 ----
// 单语句 Postgres 参数上限 65535；500 行 × 7 列 = 3500 参数，安全余量
const CHUNK = 500;
let added = 0;
for (let i = 0; i < rows.length; i += CHUNK) {
  const chunk = rows.slice(i, i + CHUNK);
  const ph = chunk.map(() => "(?,?,?,?,?,?,?)").join(","); // 占位符模板，稍后替换为 $n
  let idx = 0;
  const placeholders = chunk.map(() => "(" + Array.from({ length: 7 }, () => "$" + (++idx)).join(",") + ")").join(",");
  const params = chunk.flatMap((r) => [r.id, r.source, r.category, r.key, r.fact, r.ts, r.created_at]);
  const inserted = await sql.query(
    `INSERT INTO aigf_facts (id, source, category, "key", fact, ts, created_at) VALUES ${placeholders} ON CONFLICT (id) DO NOTHING RETURNING id`,
    params
  );
  added += inserted.length;
  process.stdout.write(`\r[import] 批次 ${Math.floor(i / CHUNK) + 1}/${Math.ceil(rows.length / CHUNK)} added=${added}`);
}
console.log("");
console.log(`[import] 实际新增 = ${added}（幂等重跑应为 0）`);

// ---- 三重核验 ----
const total = await sql`SELECT count(*)::int AS c FROM aigf_facts`;
const perSrc = await sql`SELECT source, count(*)::int AS c, sum(length(fact)) AS len FROM aigf_facts GROUP BY source ORDER BY source`;
let pgSum = 0;
const pgBySrc = {};
for (const r of perSrc) {
  pgBySrc[r.source] = r.c;
  pgSum += Number(r.len);
}
console.log(`[verify] Neon 总数 = ${total[0].c}（期望 ${rows.length}）${total[0].c === rows.length ? " ✓" : " ✗ 不一致"}`);
console.log(`[verify] Neon 逐源 = ${JSON.stringify(pgBySrc)}`);
console.log(`[verify] Neon 聚合锚 factLenSum = ${pgSum}（期望 ${factLenSum}）${pgSum === factLenSum ? " ✓" : " ✗ 不一致"}`);
const okSrc = Object.keys(bySrc).every((s) => (pgBySrc[s] || 0) === bySrc[s]) && Object.keys(pgBySrc).length === Object.keys(bySrc).length;
console.log(`[verify] 逐源比对 = ${okSrc ? "全部一致 ✓" : "有出入 ✗"}`);
