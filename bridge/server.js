"use strict";

// bridge server（v1.424.0 起事实账本住 Neon）+ /chat 纯转发 + /chatv2 拼装转发。
// 其他个人项目（healthlog/blog/myfood…）通过 bridge/sdk/aigf-sdk.js 把「关于他的
// 真实事实」推送过来，小程序设置页一键拉取进 storage，hisData 检索后作为软块原料发上来。
// 架构参照：ActivityWatch 的 aw-server（本地 REST、watcher 推送）+
// mem0 新算法（facts 只增不改——同 key 的新事实追加并存，注入端每 key 取最新）。
// 事实账本 2026-12-20 起住 Neon aigf_facts 表（与 Cloudflare Worker 同库同表，id 同算法
// 两端互推幂等）；bridge/data/facts.jsonl 保留为迁移前快照，只读不再写。
// 铁律：零虚构——bridge 只存 SDK 推来的事实，不做任何加工改写；
// 隐私——只绑 127.0.0.1（--lan 才放开，供真机局域网调试），DATABASE_URL 不进 git。
// /chat（v1.422.0）纯转发零理解；/chatv2（v1.423.0）拼装上云——小程序只发原料
// （core 永不裁 + 有序 softs + 已成形 history），本端用 bridge/assemble.js 按 token
// 预算拼出 system 再转发（与 Worker /chatv2 内联同款，smoke 钉同源断言）。

const http = require("http");
const https = require("https");
const fs = require("fs");
const crypto = require("crypto");
const { neon } = require("@neondatabase/serverless");
const asm = require("./assemble");
const facts = require("./shared/facts");
const chatContract = require("./shared/chat");
const fetchText = require("./shared/fetchText");

const PORT = Number(process.env.AIGF_BRIDGE_PORT) || 8787;
const HOST = process.argv.includes("--lan") ? "0.0.0.0" : "127.0.0.1";

// category 枚举和事实清洗规则由 Node bridge 与 Worker 共用。
const { CATEGORIES, normFact } = facts;
const MAX_BODY = 50 * 1024 * 1024;

// ---- 事实账本（Neon aigf_facts，2026-12-20 从本地 facts.jsonl + Cloudflare D1 迁来）----
// 本地 server 与 Worker 同库同表：id = sha1(source\0key\0fact).slice(0,20)（shared/facts
// 同算法），两端互推幂等不重复。DATABASE_URL 取 env，缺省读 D:/GitHub/MyFood/.env
// （唯一线上通路，migrate-d1-to-neon.mjs / push-neon 同款）。表结构与 Worker 侧建表一致。
function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const m = fs.readFileSync("D:/GitHub/MyFood/.env", "utf8").match(/^DATABASE_URL=(.+)$/m);
    return m ? m[1].trim().replace(/^["']|["']$/g, "") : null;
  } catch (e) {
    return null;
  }
}
const sql = loadDatabaseUrl() ? neon(loadDatabaseUrl()) : null;
const INSERT_CHUNK = 500; // 500 行 × 7 参数 = 3500，Postgres 单语句 65535 上限内余量充足

// bigint 列经 Neon HTTP JSON 回来是字符串——ts/created_at 转 Number（下游 ts >= 增量比较吃数字）
function rowToJson(r) {
  return { id: r.id, source: r.source, category: r.category, key: r.key, fact: r.fact, ts: Number(r.ts), created_at: Number(r.created_at) };
}

// 全量拉取（/profile 与 Worker 拉取端同形）；ts 升序≈追加序
async function loadAll() {
  const rows = await sql`SELECT id, source, category, "key", fact, ts, created_at FROM aigf_facts ORDER BY ts ASC, created_at ASC`;
  return rows.map(rowToJson);
}

// 批量幂等 upsert（与 Worker /facts 同语义）：id 已存在的跳过，新的落库。返回统计。
// 写腿走 sql.query 参数化——v1.2.0 的 unsafe() 假成功教训，query 通路已被迁移脚本实证真落库。
async function appendFacts(list) {
  let added = 0;
  for (let i = 0; i < list.length; i += INSERT_CHUNK) {
    const chunk = list.slice(i, i + INSERT_CHUNK);
    let idx = 0;
    const placeholders = chunk.map(() => "(" + Array.from({ length: 7 }, () => "$" + (++idx)).join(",") + ")").join(",");
    const params = chunk.flatMap((f) => [f.id, f.source, f.category, f.key, f.fact, f.ts, f.created_at || Date.now()]);
    const inserted = await sql.query(
      `INSERT INTO aigf_facts (id, source, category, "key", fact, ts, created_at) VALUES ${placeholders} ON CONFLICT (id) DO NOTHING RETURNING id`,
      params
    );
    added += inserted.length;
  }
  const total = (await sql`SELECT count(*)::int AS c FROM aigf_facts`)[0].c;
  return { added, total };
}

// 整源撤档（v1.614.0 删除通道语义不变，落点换 Neon）
async function deleteFactsBySource(source) {
  const gone = await sql`DELETE FROM aigf_facts WHERE source = ${source} RETURNING id`;
  return gone.length;
}

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*"
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (e) {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://" + HOST + ":" + PORT);
  if (req.method === "GET" && url.pathname === "/health") {
    send(res, 200, { ok: true, version: "1.424.0" });
    return;
  }
  // 上游转发（/chat 与 /chatv2 共用）：请求体原样 POST 上游（默认 DeepSeek，
  // AIGF_CHAT_UPSTREAM 可换任意 OpenAI 兼容端点——e2e 用它指到局域网 vLLM），响应（含 SSE
  // 流）原样回传，本机不理解不改写；key 走 env DEEPSEEK_KEY 不落盘。本地轨免鉴权（同 /facts）。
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
        upRes.pipe(res); // SSE 边收边发
      }
    );
    up.on("error", () => {
      if (!res.headersSent) send(res, 502, { ok: false, error: "upstream error" });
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

  if (req.method === "POST" && url.pathname === "/chat") {
    if (!process.env.DEEPSEEK_KEY) {
      send(res, 500, { ok: false, error: "DEEPSEEK_KEY missing" });
      return;
    }
    collectBody(req, res, (payload) => forwardUpstream(res, payload));
    return;
  }
  // 聊天拼装转发（v1.423.0，与 Worker /chatv2 同构）：小程序只发原料
  // {model,stream,temperature,effort,sysBudget,ingredients:{core,softs,messages}}，本端按
  // token 预算拼出 system 再转发上游——块合成上云，改拼装口径只动 bridge/assemble.js，
  // 不再需要重传小程序包。sysBudget/ingredients 不透传上游（拼装完即弃）。
  if (req.method === "POST" && url.pathname === "/chatv2") {
    if (!process.env.DEEPSEEK_KEY) {
      send(res, 500, { ok: false, error: "DEEPSEEK_KEY missing" });
      return;
    }
    collectBody(req, res, (payload) => {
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
  if (req.method === "POST" && url.pathname === "/facts") {
    readBody(req).then(async (body) => {
      if (!body || !Array.isArray(body.facts)) {
        send(res, 400, { ok: false, error: "body 需为 {\"facts\":[{source,category,key,fact,ts}]}" });
        return;
      }
      const list = [];
      const bad = [];
      body.facts.forEach((raw, i) => {
        const f = normFact(raw);
        if (f) {
          f.id = facts.factId(f, crypto.createHash);
          list.push(f);
        } else {
          bad.push(i);
        }
      });
      try {
        const stat = await appendFacts(list);
        send(res, 200, { ok: true, added: stat.added, total: stat.total, rejected: bad.length });
      } catch (e) {
        console.error("[facts] 写库失败:", e.message);
        send(res, 500, { ok: false, error: "storage error" });
      }
    });
    return;
  }
  if (req.method === "DELETE" && url.pathname === "/facts") {
    // 撤档（v1.614.0 删除通道，与 Worker 同构）：?source=x 按 source 整源撤——
    // 只增不改覆盖不了「上游整表改数据」（Neon contacts/friends id 重发号，旧键
    // 换了人）。push 默认仍只增不删，全量镜像语义只随 push-neon --prune 显式打开。
    const source = String(url.searchParams.get("source") || "").trim().slice(0, 40);
    if (!source) {
      send(res, 400, { ok: false, error: "需要 ?source=" });
      return;
    }
    deleteFactsBySource(source)
      .then((removed) => send(res, 200, { ok: true, removed }))
      .catch((e) => {
        console.error("[facts] 撤源失败:", e.message);
        send(res, 500, { ok: false, error: "storage error" });
      });
    return;
  }
  if (req.method === "GET" && url.pathname === "/profile") {
    // ?since= 增量：只回 ts >= since 的事实（首次全量不传 since）
    const since = Number(url.searchParams.get("since")) || 0;
    // model 声明（v1.676.0 连接测试补模型 key 验证）：与 Worker /profile 同形，presence
    // 布尔不回 key 本体，探针一次请求同验四件事；老客户端忽略该字段零影响
    loadAll()
      .then((all) => {
        const rows = since ? all.filter((f) => (f.ts || 0) >= since) : all;
        send(res, 200, { ok: true, count: rows.length, facts: rows, model: !!process.env.DEEPSEEK_KEY });
      })
      .catch((e) => {
        console.error("[facts] 读库失败:", e.message);
        send(res, 500, { ok: false, error: "storage error" });
      });
    return;
  }
  if (req.method === "GET" && url.pathname === "/fetch") {
    // 文章正文代理（v1.431.0 数据库文本资料口径）：?url= 抓公网页面拆纯文本回
    // {text}——档案事实里的链接（他写过的文章/收藏的资料）是入口，正文不在库里，
    // 小程序域名校验抓不了外站，服务端代抓。SSRF 门（shared/fetchText.guardUrl）
    // 只放行公网 http(s)；拆文/上限同 Worker 内联同款（shared/fetchText）。
    const target = url.searchParams.get("url") || "";
    const deny = fetchText.guardUrl(target);
    if (deny) {
      send(res, 400, { ok: false, error: deny });
      return;
    }
    const upMod = target.indexOf("https://") === 0 ? https : http;
    const up = upMod.get(
      target,
      {
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; aigf-bridge/1.431.0; +https://tuqingyu.xyz)",
          accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5"
        },
        timeout: 10000
      },
      (upRes) => {
        if (upRes.statusCode >= 300 && upRes.statusCode < 400 && upRes.headers.location) {
          // 3xx 跟一跳就到（文章站常见 301/302），再深处不跟
          const loc = new URL(upRes.headers.location, target).toString();
          const deny2 = fetchText.guardUrl(loc);
          if (deny2) {
            send(res, 400, { ok: false, error: deny2 });
          } else {
            upRes.resume();
            const up2 = (loc.indexOf("https://") === 0 ? https : http).get(
              loc,
              { headers: { "user-agent": "Mozilla/5.0 (compatible; aigf-bridge/1.431.0)" }, timeout: 10000 },
              (upRes2) => {
                let buf = "";
                upRes2.setEncoding("utf8");
                upRes2.on("data", (c) => { buf += c; if (buf.length > 512 * 1024) upRes2.destroy(); });
                upRes2.on("end", () => send(res, 200, { ok: true, text: fetchText.htmlToText(buf) }));
                upRes2.on("error", () => send(res, 502, { ok: false, error: "fetch error" }));
              }
            );
            up2.on("error", () => send(res, 502, { ok: false, error: "fetch error" }));
          }
          return;
        }
        let buf = "";
        upRes.setEncoding("utf8");
        upRes.on("data", (c) => { buf += c; if (buf.length > 512 * 1024) upRes.destroy(); });
        upRes.on("end", () => send(res, 200, { ok: true, text: fetchText.htmlToText(buf) }));
        upRes.on("error", () => send(res, 502, { ok: false, error: "fetch error" }));
      }
    );
    up.on("error", () => send(res, 502, { ok: false, error: "fetch error" }));
    up.on("timeout", () => up.destroy());
    return;
  }
  send(res, 404, { ok: false, error: "not found" });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log("[aigf-bridge] listening on http://" + HOST + ":" + PORT + "  storage: " + (sql ? "neon:aigf_facts" : "DATABASE_URL 缺失（facts 路由将 500）"));
    if (sql) {
      sql`SELECT count(*)::int AS c FROM aigf_facts`
        .then((r) => console.log("[aigf-bridge] neon aigf_facts rows = " + r[0].c))
        .catch((e) => console.error("[aigf-bridge] neon 连接失败: " + e.message));
    }
  });
}

module.exports = { normFact, factId: (f) => facts.factId(f, crypto.createHash), loadAll, appendFacts, CATEGORIES, PORT, HOST };
