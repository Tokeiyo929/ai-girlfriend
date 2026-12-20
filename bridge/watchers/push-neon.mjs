// Neon 库全表 → 他的档案（v1.429.13 十二表收编）：foods/quotes/ingredients/categories
// （MyFood）+ contacts + friends + outfits/garments/outfit_garments/outfit_inspirations
// （outfit-scorer）+ music_tracks + resume + track_points（按天聚合），全量幂等推送。
// 不入档三张：outfit_meta（App 内部迁移标记）、cleanup_log（运维日志）、
// track_points_backup_*（备份残表）——不是他的档案事实。
// 零虚构：事实全部直译自库里的真实字段，一个字不编；重复推送幂等（added=0）
// 用法：node bridge/watchers/push-neon.mjs
//   [--local]                    推本地 server（127.0.0.1:8787）；缺省推公网 aigf.tuqingyu.xyz（需 AIGF_PIN）
//   [--foods|--quotes|--ingredients|--categories|--contacts|--friends|--outfits|
//    --garments|--outfit-garments|--outfit-inspirations|--music|--resume|--tracks]
//                                只推指定表（缺省全推）
//   [--prune=源1,源2]            推完先撤再重推的源（DELETE /facts?source=，v1.614.0 删除
//                                通道）——上游整表改数据（如 contacts/friends id 重发号）后
//                                清旧键幽灵用；只撤对应表本次推成功的源，缺省不撤任何东西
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
// --prune= 是撤档开关不是表白名单（v1.614.0）：不排除会把表名白名单吞成只剩
// "prune=..."，全表 want() 为 false 一条都不推（首跑实测 pushed: 0 + 撤档全跳过）
const only = new Set(args.filter((a) => a.startsWith("--") && a !== "--local" && !a.startsWith("--prune=")).map((a) => a.slice(2)));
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

// ---- contacts-app：族记家人（v1.614.0 对齐重构后 schema：people 基表+contacts 变体
// JOIN——公共字段全搬进 people（name/description/starred/added_at），contacts 变体只剩
// tags；tags 现是 jsonb 数组 [{tags:{pa,sp,gen,zid}}]，gen=世代有值才写，缺就不提；
// updated_at 已砍，ts 交 normFact 兜底）----
async function pushFactsFromContacts() {
  const rows = await sql`SELECT p.id, p.name, p.description, c.tags FROM contacts c JOIN people p ON p.id = c.id ORDER BY p.id`;
  const facts = rows.map((r) => {
    const who = String(r.name || "").trim();
    const tags = Array.isArray(r.tags) ? r.tags : [];
    const gen = tags.map((t) => t && t.tags && t.tags.gen).find((g) => g != null && g !== "");
    const genText = gen ? `（第${gen}代）` : "";
    const desc = String(r.description || "").trim();
    const fact = `他的家人${who}${genText}${desc ? `：${desc}` : ""}`;
    return { source: "contactapp", category: "contact", key: "contact:" + r.id, fact };
  });
  aigf.facts(facts);
  return facts.length;
}

// ---- friends-app：微信好友（v1.614.0 对齐重构后 schema：people 基表+friends 变体
// JOIN——name/starred 在 people，变体只剩 resume（原 prefix 迁来的一句话简介，
// description 空时补位）；updated_at 已砍，ts 交 normFact 兜底）----
async function pushFactsFromFriends() {
  const rows = await sql`SELECT p.id, p.name, p.description, p.starred, f.resume FROM friends f JOIN people p ON p.id = f.id ORDER BY p.id`;
  const facts = rows.map((r) => {
    const who = String(r.name || "").trim();
    const brief = String(r.description || "").trim() || String(r.resume || "").trim();
    const fact = `他有一位朋友${who}${brief ? `：${brief}` : ""}${r.starred ? "，是他的星标朋友" : ""}`;
    return { source: "friendsapp", category: "social", key: "friend:" + r.id, fact };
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

// ---- MyFood ingredients：食材库（表无时间列，ts 交 normFact 兜底）----
async function pushFactsFromIngredients() {
  const rows = await sql`SELECT id, name, amount FROM ingredients ORDER BY id`;
  const facts = rows.map((r) => {
    const amount = String(r.amount || "").trim();
    const fact = `他的觅食记食材库里有「${r.name}」${amount ? `（${amount}）` : ""}`;
    return { source: "myfood", category: "food", key: "ingredient:" + r.id, fact };
  });
  aigf.facts(facts);
  return facts.length;
}

// ---- MyFood categories：分类库（省区父类聚合，一父类一条事实，菜名直译截 12 个防撑爆）----
async function pushFactsFromCategories() {
  const rows = await sql`SELECT id, name, parentcategories FROM categories ORDER BY id`;
  const byParent = {};
  rows.forEach((r) => {
    const p = String(r.parentcategories || "").trim() || "未分组";
    (byParent[p] = byParent[p] || []).push(String(r.name || "").trim());
  });
  const facts = Object.keys(byParent).map((p) => {
    const names = byParent[p].filter(Boolean);
    const fact = `他的觅食记分类库里${p}的菜有：${names.slice(0, 12).join("、")}${names.length > 12 ? `等 ${names.length} 道` : ""}`;
    return { source: "myfood", category: "food", key: "foodcat:" + p, fact: fact.slice(0, 480) };
  });
  aigf.facts(facts);
  return facts.length;
}

// ---- outfit-scorer garments：衣物单品 ----
async function pushFactsFromGarments() {
  const rows = await sql`SELECT id, created_at, color_name, like_level, location, note, category, name FROM garments ORDER BY id`;
  const facts = rows.map((r) => {
    let fact = `他有一件衣服「${r.name || "未命名"}」`;
    if (r.category) fact += `（${r.category}）`;
    if (r.color_name) fact += `，${r.color_name}色`;
    if (r.location) fact += `，放在${r.location}`;
    if (r.like_level != null && r.like_level > 0) fact += `，喜欢度 ${r.like_level}`;
    const note = String(r.note || "").trim();
    if (note) fact += `，他写「${note.slice(0, 60)}」`;
    return { source: "outfitscorer", category: "style", key: "garment:" + r.id, fact, ts: r.created_at ? new Date(r.created_at).getTime() : undefined };
  });
  aigf.facts(facts);
  return facts.length;
}

// ---- outfit_garments：穿搭×衣物连接表（join 出 slot 直译，单条连接不成事实不推）----
async function pushFactsFromOutfitGarments() {
  const rows = await sql`SELECT og.outfit_id, og.garment_id, og.slot, g.name, g.color_name, o.created_at FROM outfit_garments og JOIN garments g ON g.id = og.garment_id JOIN outfits o ON o.id = og.outfit_id ORDER BY og.outfit_id, og.garment_id`;
  const slotName = { top: "上装", bottom: "下装" };
  const facts = rows.map((r) => {
    const date = dayOf(r.created_at);
    let fact = `他${date}那套穿搭的${slotName[r.slot] || r.slot}是「${r.name || "未命名"}」`;
    if (r.color_name) fact += `（${r.color_name}色）`;
    return { source: "outfitscorer", category: "style", key: `outfitg:${r.outfit_id}:${r.garment_id}`, fact, ts: r.created_at ? new Date(r.created_at).getTime() : undefined };
  });
  aigf.facts(facts);
  return facts.length;
}

// ---- outfit_inspirations：穿搭灵感图 ----
async function pushFactsFromOutfitInspirations() {
  const rows = await sql`SELECT id, created_at, note FROM outfit_inspirations ORDER BY id`;
  const facts = rows.map((r) => {
    const date = dayOf(r.created_at);
    const note = String(r.note || "").trim();
    const fact = `他${date}存过一张穿搭灵感图${note ? `，备注「${note.slice(0, 60)}」` : ""}`;
    return { source: "outfitscorer", category: "style", key: "outfit-insp:" + r.id, fact, ts: r.created_at ? new Date(r.created_at).getTime() : undefined };
  });
  aigf.facts(facts);
  return facts.length;
}

// ---- MyFood music_tracks：收藏的歌（v1.614.0：created_at/updated_at 已砍，无时间列
// ts 交 normFact 兜底；词/封面/播放地址等媒体列不入事实）----
async function pushFactsFromMusic() {
  const rows = await sql`SELECT id, title, artist, album, bilibili_url FROM music_tracks ORDER BY id`;
  const facts = rows.map((r) => {
    let fact = `他收藏的歌「${r.title}」`;
    if (r.artist) fact += `——${r.artist}`;
    if (r.album) fact += `（专辑《${r.album}》）`;
    if (r.bilibili_url) fact += `，B 站有`;
    return { source: "myfood", category: "misc", key: "music:" + r.id, fact };
  });
  aigf.facts(facts);
  return facts.length;
}

// ---- resume：学历与工作（start_date/end_date 是年份文本）----
async function pushFactsFromResume() {
  const rows = await sql`SELECT id, kind, title, subtitle, detail, start_date, end_date FROM resume ORDER BY id`;
  const facts = rows.map((r) => {
    const sub = String(r.subtitle || "").trim();
    const det = String(r.detail || "").trim();
    let fact = r.kind === "work" ? `他的工作：${r.title}` : `他的学历：${r.title}`;
    if (sub) fact += ` ${sub}`;
    if (det) fact += `：${det.slice(0, 80)}`;
    fact += `（${r.start_date || "?"}–${r.end_date || "现在"}）`;
    return { source: "resume", category: "work", key: "resume:" + r.id, fact, ts: r.start_date ? dayTs(r.start_date) : undefined };
  });
  aigf.facts(facts);
  return facts.length;
}

// ---- track_points：定位轨迹按天聚合（51k 原始点不逐条入档，一天一条事实带范围）----
async function pushFactsFromTracks() {
  const rows = await sql`SELECT date(recorded_at) AS d, count(*)::int AS n, min(lat) AS lat_min, max(lat) AS lat_max, min(lng) AS lng_min, max(lng) AS lng_max, min(recorded_at) AS first_at FROM track_points GROUP BY 1 ORDER BY 1`;
  const facts = rows.map((r) => {
    const date = dayOf(r.d);
    const fact = `他${date}记录过一天轨迹：${r.n} 个定位点，活动范围大约北纬 ${Number(r.lat_min).toFixed(3)}~${Number(r.lat_max).toFixed(3)}、东经 ${Number(r.lng_min).toFixed(3)}~${Number(r.lng_max).toFixed(3)}`;
    return { source: "track", category: "travel", key: "track:" + date, fact, ts: r.first_at ? new Date(r.first_at).getTime() : undefined };
  });
  aigf.facts(facts);
  return facts.length;
}

// 表名 → facts.source 映射（--prune 的撤档单位是 source；对应表推成功才许撤）
const SOURCE_OF = {
  foods: "myfood", quotes: "myfood", ingredients: "myfood", categories: "myfood", music: "myfood",
  contacts: "contactapp", friends: "friendsapp",
  outfits: "outfitscorer", garments: "outfitscorer", "outfit-garments": "outfitscorer", "outfit-inspirations": "outfitscorer",
  resume: "resume", tracks: "track"
};

async function main() {
  const plan = [
    ["foods", want("foods") && pushFactsFromFoods],
    ["quotes", want("quotes") && pushFactsFromQuotes],
    ["ingredients", want("ingredients") && pushFactsFromIngredients],
    ["categories", want("categories") && pushFactsFromCategories],
    ["contacts", want("contacts") && pushFactsFromContacts],
    ["friends", want("friends") && pushFactsFromFriends],
    ["outfits", want("outfits") && pushFactsFromOutfits],
    ["garments", want("garments") && pushFactsFromGarments],
    ["outfit-garments", want("outfit-garments") && pushFactsFromOutfitGarments],
    ["outfit-inspirations", want("outfit-inspirations") && pushFactsFromOutfitInspirations],
    ["music", want("music") && pushFactsFromMusic],
    ["resume", want("resume") && pushFactsFromResume],
    ["tracks", want("tracks") && pushFactsFromTracks],
  ].filter(([, run]) => run);

  // --prune=源1,源2（v1.614.0）：先撤后推的全量镜像——必须在 plan 循环之前 DELETE。
  // 原实现「推完再撤」是错的：凑满 50 条的自动 flush 批是 fire-and-forget，DELETE
  // 执行时批早已 POST 进表，整源一撤连本次新键一起吃掉（首跑实测 contactapp/friendsapp
  // 归零，账本时为 D1、2026-12-20 起住 Neon aigf_facts 同样可查）——只有先撤干净，后续全部 POST 才是唯一写入方。守卫改为 plan
  // 成员检查：对应表本次没被选中（want 为 false）就不撤；表 SQL 推炸只是临时空档，
  // 下次幂等补推，比「撤掉已推成功的数据」的永久丢失轻。
  const pruneArg = args.find((a) => a.startsWith("--prune="));
  if (pruneArg) {
    // "--prune=".length 是 8（首跑 slice(7) 拿成 "=contactapp" 撤了个不存在的源）
    const planTables = new Set(plan.map(([name]) => name));
    for (const src of pruneArg.slice(8).split(",").map((s) => s.trim()).filter(Boolean)) {
      const table = Object.keys(SOURCE_OF).find((t) => SOURCE_OF[t] === src);
      if (!table || !planTables.has(table)) {
        console.error(`[aigf] prune ${src}: 跳过（对应表本次没被选中，不动库）`);
        continue;
      }
      const r = await aigf.prune(src);
      console.log(`[aigf] prune ${src}: ${r.ok ? `removed ${r.removed}` : "失败——中止本次撤档（跳过撤档，避免两头空档）"}`);
      if (!r.ok) {
        // 撤档失败还继续推会「旧账没清干净就叠新账」——幽灵清不掉，宁可这次不推此源
        plan.forEach(([, run], i) => { if (SOURCE_OF[plan[i][0]] === src) plan[i][1] = null; });
      }
    }
  }

  // 分段 catch（v1.614.0）：原来任一表 SQL 炸全脚本退出，flush 在循环之后——
  // 炸点前已排队的表全丢进程内，炸点后的表压根没跑。改跳过续推，队列不白排。
  const failed = [];
  let total = 0;
  for (const [name, run] of plan) {
    if (!run) continue;
    try {
      const n = await run();
      total += n;
      console.log(`[aigf] ${name}: ${n} facts queued`);
    } catch (e) {
      failed.push(name);
      console.error(`[aigf] ${name}: 推送失败（跳过，其余继续）——`, e.message);
    }
  }

  const ok = await aigf.flush();
  if (!ok) {
    console.error("[aigf] 推送失败（队列还回进程内已丢，下次再推幂等补上）——检查 bridge/代理");
    process.exit(1);
  }
  if (failed.length) {
    console.error(`[aigf] 部分表失败：${failed.join("、")}（其余已推，下次再推幂等补上）`);
    process.exit(1);
  }
  console.log("[aigf] neon facts pushed:", total);
}

main().catch((e) => {
  console.warn("[aigf] neon 推送未完成（bridge 没起？下次再推即可幂等补上）:", e.message);
  process.exit(1);
});
