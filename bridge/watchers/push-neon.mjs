// Neon 库四表 → 他的档案：foods/quotes（MyFood）+ contacts + friends + outfits 全量幂等推送
// 零虚构：事实全部直译自库里的真实字段，一个字不编；重复推送幂等（added=0）
// 用法：node bridge/watchers/push-neon.mjs
//   [--local]                    推本地 server（127.0.0.1:8787）；缺省推公网 aigf.tuqingyu.xyz（需 AIGF_PIN）
//   [--foods|--contacts|--friends|--outfits|--quotes]  只推指定表（缺省全推）
// 公网直连被干扰时走代理：NODE_USE_ENV_PROXY=1 HTTPS_PROXY=http://127.0.0.1:7897 node ...
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const reqAigf = createRequire(import.meta.url);
const aigf = reqAigf(process.env.AIGF_SDK_PATH || resolve(here, "..", "sdk", "aigf-sdk.js"));
// @neondatabase/serverless 复用 contacts-app 已装的依赖，不另装包
const reqNeon = createRequire(process.env.AIGF_NEON_PACKAGE || resolve(here, "..", "..", "..", "contacts-app", "package.json"));
const { neon } = reqNeon("@neondatabase/serverless");

const envPath = process.env.AIGF_MYFOOD_ENV || resolve(here, "..", "..", "..", "MyFood", ".env");
const envText = readFileSync(envPath, "utf-8");
const envMatch = envText.match(/^DATABASE_URL=(.*)$/m);
if (!envMatch) throw new Error(`DATABASE_URL missing in ${envPath}`);
const DATABASE_URL = envMatch[1].trim().replace(/^["']|["']$/g, "");
const sql = neon(DATABASE_URL);

const args = process.argv.slice(2);
const local = args.includes("--local");
const only = new Set(args.filter((a) => a.startsWith("--") && a !== "--local").map((a) => a.slice(2)));
const want = (name) => only.size === 0 || only.has(name);

if (local) {
  aigf.configure({ bridge: "http://127.0.0.1:8787" });
} else {
  // 公网缺省：没配 pin 直接报错退出，避免静默推到错误端点（SDK 默认是本地 8787）
  if (!process.env.AIGF_PIN) {
    console.error("公网推送需要 AIGF_PIN（X-Pin 鉴权）。用法：AIGF_PIN=xxx node bridge/watchers/push-neon.mjs");
    process.exit(1);
  }
  aigf.configure({ bridge: process.env.AIGF_BRIDGE_BASE || "https://aigf.tuqingyu.xyz" });
}

function safeJson(text) {
  try { return JSON.parse(text); } catch (e) { return null; }
}

// JSONB 落库为文本，兼容真数组/字符串/空串
function asArr(v) {
  if (Array.isArray(v)) return v;
  const p = safeJson(v);
  return Array.isArray(p) ? p : [];
}

function dayTs(dateStr) {
  const t = dateStr ? new Date(dateStr).getTime() : NaN;
  return Number.isFinite(t) ? t : undefined;
}

function pad2(n) { return String(n).padStart(2, "0"); }
function dayOf(value) {
  const d = new Date(value);
  return isNaN(d) ? "" : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// ---- MyFood foods：觅食记美食记录（真实字段直译）----
async function pushFactsFromFoods() {
  const rows = await sql`SELECT id, name, brand_name, categories, flavors, preference, worth_it, modify_at, comment FROM foods ORDER BY id`;
  const facts = rows.map((r) => {
    let fact = `他吃过「${r.name}」`;
    if (r.brand_name) fact += `（${r.brand_name}）`;
    const cats = asArr(r.categories).filter((x) => typeof x === "string" && x);
    if (cats.length) fact += `，分类${cats.join("/")}`;
    if (r.preference) fact += `，评价「${r.preference}」`;
    if (r.worth_it === "yes") fact += "，值得回购";
    else if (r.worth_it === "no") fact += "，觉得不值";
    const flav = asArr(r.flavors).filter((x) => x && x.name && x.level > 60).map((x) => x.name);
    if (flav.length) fact += `，口味明显偏${flav.join("、")}`;
    const dates = asArr(r.modify_at).filter((x) => typeof x === "string" && x).sort();
    if (dates.length) fact += `，最近一次记在${dates[dates.length - 1]}`;
    const comments = asArr(r.comment).filter((x) => typeof x === "string" && x.trim());
    if (comments.length) fact += `，他留言「${comments[0].trim().slice(0, 60)}」`;
    return { source: "myfood", category: "food", key: "food:" + r.id, fact, ts: dates.length ? dayTs(dates[dates.length - 1]) : undefined };
  });
  aigf.facts(facts);
  return facts.length;
}

// ---- MyFood quotes：好词好句摘抄 ----
async function pushFactsFromQuotes() {
  const rows = await sql`SELECT id, text, note, created_at FROM quotes ORDER BY id`;
  const facts = rows.map((r) => {
    const note = String(r.note || "").trim();
    const fact = `他摘抄过一句话：「${String(r.text || "").trim().slice(0, 80)}」${note ? `（${note.slice(0, 40)}）` : ""}`;
    return { source: "myfood", category: "misc", key: "quote:" + r.id, fact, ts: r.created_at ? new Date(r.created_at).getTime() : undefined };
  });
  aigf.facts(facts);
  return facts.length;
}

// ---- contacts-app：族记家人 ----
async function pushFactsFromContacts() {
  const rows = await sql`SELECT id, remark, nickname, description, tags, updated_at FROM contacts ORDER BY id`;
  const facts = rows.map((r) => {
    const who = r.remark || r.nickname || "";
    const gen = r.tags && r.tags.gen ? `（第${r.tags.gen}代）` : "";
    const desc = String(r.description || "").trim();
    const fact = `他的家人${who}${gen}${desc ? `：${desc}` : ""}`;
    return { source: "contactapp", category: "contact", key: "contact:" + r.id, fact, ts: r.updated_at ? new Date(r.updated_at).getTime() : undefined };
  });
  aigf.facts(facts);
  return facts.length;
}

// ---- friends-app：微信好友 ----
async function pushFactsFromFriends() {
  const rows = await sql`SELECT id, remark, nickname, description, starred, updated_at FROM friends ORDER BY id`;
  const facts = rows.map((r) => {
    const who = r.remark || r.nickname || "";
    const desc = String(r.description || "").trim();
    const fact = `他有一位朋友${who}${desc ? `：${desc}` : ""}${r.starred ? "，是他的星标朋友" : ""}`;
    return { source: "friendsapp", category: "social", key: "friend:" + r.id, fact, ts: r.updated_at ? new Date(r.updated_at).getTime() : undefined };
  });
  aigf.facts(facts);
  return facts.length;
}

// ---- outfit-scorer：穿搭记录 ----
async function pushFactsFromOutfits() {
  const rows = await sql`SELECT id, created_at, top_name, bottom_name, score, grade, comment, top_like, bottom_like FROM outfits ORDER BY id`;
  const facts = rows.map((r) => {
    const date = dayOf(r.created_at);
    let fact = `他${date}记录过一套穿搭：上衣${r.top_name || "未识别"}，下装${r.bottom_name || "未识别"}`;
    if (r.score) fact += `，打分${r.score}分${r.grade ? `（${r.grade}）` : ""}`;
    const likes = [];
    if (r.top_like) likes.push("上衣是他喜欢的款");
    if (r.bottom_like) likes.push("裤子是他喜欢的款");
    if (likes.length) fact += `，${likes.join("、")}`;
    const comment = String(r.comment || "").trim();
    if (comment) fact += `，他写「${comment.slice(0, 60)}」`;
    return { source: "outfitscorer", category: "style", key: "outfit:" + r.id, fact, ts: r.created_at ? new Date(r.created_at).getTime() : undefined };
  });
  aigf.facts(facts);
  return facts.length;
}

async function main() {
  const plan = [
    ["foods", want("foods") && pushFactsFromFoods],
    ["quotes", want("quotes") && pushFactsFromQuotes],
    ["contacts", want("contacts") && pushFactsFromContacts],
    ["friends", want("friends") && pushFactsFromFriends],
    ["outfits", want("outfits") && pushFactsFromOutfits],
  ].filter(([, run]) => run);

  let total = 0;
  for (const [name, run] of plan) {
    const n = await run();
    total += n;
    console.log(`[aigf] ${name}: ${n} facts queued`);
  }
  const ok = await aigf.flush();
  if (!ok) {
    console.error("[aigf] 推送失败（队列还回进程内已丢，下次再推幂等补上）——检查 bridge/代理");
    process.exit(1);
  }
  console.log("[aigf] neon facts pushed:", total);
}

main().catch((e) => {
  console.warn("[aigf] neon 推送未完成（bridge 没起？下次再推即可幂等补上）:", e.message);
  process.exit(1);
});
