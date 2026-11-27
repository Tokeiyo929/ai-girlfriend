"use strict";

// bridge server（v1.422.0 起兼聊天转发轨）：本地事实账本 + /chat 纯转发 + /chatv2 拼装转发。
// 其他个人项目（healthlog/blog/myfood…）通过 bridge/sdk/aigf-sdk.js 把「关于他的
// 真实事实」推送过来，小程序设置页一键拉取进 storage，hisData 检索后作为软块原料发上来。
// 架构参照：ActivityWatch 的 aw-server（本地 REST、watcher 推送、数据只在本机）+
// mem0 新算法（facts 只增不改——同 key 的新事实追加并存，注入端每 key 取最新）。
// 铁律：零虚构——bridge 只存 SDK 推来的事实，不做任何加工改写；
// 隐私——只绑 127.0.0.1（--lan 才放开，供真机局域网调试），数据文件不进 git。
// /chat（v1.422.0）纯转发零理解；/chatv2（v1.423.0）拼装上云——小程序只发原料
// （core 永不裁 + 有序 softs + 已成形 history），本端用 bridge/assemble.js 按 token
// 预算拼出 system 再转发（与 Worker /chatv2 内联同款，smoke 钉同源断言）。

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const asm = require("./assemble");

const PORT = Number(process.env.AIGF_BRIDGE_PORT) || 8787;
const HOST = process.argv.includes("--lan") ? "0.0.0.0" : "127.0.0.1";
const DATA_DIR = process.env.AIGF_BRIDGE_DATA || path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "facts.jsonl");

// category 枚举：对齐七项目 → 小程序 hisData.js 组卷映射。misc 兜底。
const CATEGORIES = ["body", "food", "travel", "work", "social", "blog", "style", "contact", "misc"];
const MAX_FACT_LEN = 500;
const MAX_BODY = 2 * 1024 * 1024;

// id = sha1(source+key+fact)：同一事实重复推送幂等；key 用于同主题归组（如 body:back）
function factId(f) {
  return crypto
    .createHash("sha1")
    .update(String(f.source) + "\u0000" + String(f.key || "") + "\u0000" + String(f.fact))
    .digest("hex")
    .slice(0, 20);
}

// 单条清洗：source/category/fact 必填合法；ts 缺省补当下；key 缺省空串。非法返回 null。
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

function ensureDataFile() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) fs.writeFileSync(DATA_FILE, "", "utf8");
}

// 逐行读 jsonl；坏行跳过（账本是追加式，手改坏了不该让整个服务起不来）
function loadAll() {
  ensureDataFile();
  const out = [];
  const lines = fs.readFileSync(DATA_FILE, "utf8").split("\n");
  for (const line of lines) {
    if (!line.trim()) continue;
    try {
      const f = JSON.parse(line);
      if (f && f.source && f.fact) out.push(f);
    } catch (e) {
      // 坏行跳过
    }
  }
  return out;
}

// 批量 upsert：id 已存在的跳过（幂等），新的追加落盘。返回统计。
function appendFacts(list) {
  ensureDataFile();
  const existing = new Set(loadAll().map((f) => f.id));
  const added = [];
  for (const f of list) {
    if (existing.has(f.id)) continue;
    existing.add(f.id);
    added.push(f);
  }
  if (added.length) {
    fs.appendFileSync(DATA_FILE, added.map((f) => JSON.stringify(f)).join("\n") + "\n", "utf8");
  }
  return { added: added.length, total: existing.size };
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
    send(res, 200, { ok: true, version: "1.423.0" });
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
      const ing = body && body.ingredients;
      if (!ing || !Array.isArray(ing.softs) || !Array.isArray(ing.messages)) {
        send(res, 400, { ok: false, error: "body 需为 {ingredients:{core,softs,messages}}" });
        return;
      }
      const assembled = asm.assemble(ing.core, ing.softs, body.sysBudget);
      if (assembled.dropped) console.log("[budget] 系统块超预算，已放弃", assembled.dropped, "块");
      const out = Object.assign({}, body, {
        messages: [{ role: "system", content: assembled.sys }].concat(ing.messages)
      });
      delete out.ingredients;
      delete out.sysBudget;
      forwardUpstream(res, Buffer.from(JSON.stringify(out)));
    });
    return;
  }
  if (req.method === "POST" && url.pathname === "/facts") {
    readBody(req).then((body) => {
      if (!body || !Array.isArray(body.facts)) {
        send(res, 400, { ok: false, error: "body 需为 {\"facts\":[{source,category,key,fact,ts}]}" });
        return;
      }
      const list = [];
      const bad = [];
      body.facts.forEach((raw, i) => {
        const f = normFact(raw);
        if (f) {
          f.id = factId(f);
          list.push(f);
        } else {
          bad.push(i);
        }
      });
      const stat = appendFacts(list);
      send(res, 200, { ok: true, added: stat.added, total: stat.total, rejected: bad.length });
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/profile") {
    // ?since= 增量：只回 ts >= since 的事实（首次全量不传 since）
    const since = Number(url.searchParams.get("since")) || 0;
    const all = loadAll();
    const facts = since ? all.filter((f) => (f.ts || 0) >= since) : all;
    send(res, 200, { ok: true, count: facts.length, facts });
    return;
  }
  send(res, 404, { ok: false, error: "not found" });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log("[aigf-bridge] listening on http://" + HOST + ":" + PORT + "  data: " + DATA_FILE);
  });
}

module.exports = { normFact, factId, loadAll, appendFacts, CATEGORIES, PORT, HOST };
