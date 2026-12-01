"use strict";
// 后台聊天探针（v1.431.8 后续验收）：Node 里垫 wx（内存 storage + PowerShell 传输层——
// 本机 curl/node-https 对 aigf.tuqingyu.xyz 有 TLS 重置，SChannel 独活），把公网真档案
// （ci/output/profile-dump.json）灌进 storage，走真实 chatFlow.buildPayload 拼原料，
// 打公网 bridge /chatv2 真跑模型收回答。目的是在真机反馈前先在后台大规模找回答的 bug
// （身份错乱/事实编造/AI 味/记忆断裂）。bridge /chatv2 是无副作用纯转发，不污染服务端。
//
// 用法：node test/chatprobe.js [轮数=1]
// 产物：ci/output/chatprobe/answers.jsonl（每轮一行）+ round-N.json

const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT_DIR = path.join(ROOT, "ci", "output", "chatprobe");
const DUMP = path.join(OUT_DIR, "profile-dump.json");

// ---------- wx mock（内存 storage + PowerShell 传输层，必须在 require 业务模块前） ----------
const memStorage = new Map();

// PowerShell 传输层：curl/node 直连该域 TLS 被网络重置（v1.431.4 轮实测，浏览器/PowerShell 独活）。
// 走 execFile 直接拉 powershell.exe（不经 cmd，$ 与引号原样）；请求体走临时文件，响应落文件回读。
function psRequest(options) {
  const bodyFile = path.join(OUT_DIR, "_req-body-" + process.pid + ".json");
  const outFile = path.join(OUT_DIR, "_req-out-" + process.pid + ".txt");
  const sec = Math.max(10, Math.ceil((options.timeout || 120000) / 1000));
  return new Promise((resolve) => {
    try {
      if (options.data !== undefined) {
        fs.writeFileSync(bodyFile, typeof options.data === "string" ? options.data : JSON.stringify(options.data));
      }
      const headers = Object.assign({}, options.header || {});
      const headLines = Object.keys(headers)
        .map((k) => "'" + k + "'='" + String(headers[k]).replace(/'/g, "''") + "'")
        .join("; ");
      const method = (options.method || "GET").toUpperCase();
      const script =
        "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12\n" +
        "try {\n" +
        "  $p=@{Uri='" + options.url + "';Method='" + method + "';TimeoutSec=" + sec + ";UseBasicParsing=$true}\n" +
        (headLines ? "  $p.Headers=@{" + headLines + "}\n" : "") +
        (fs.existsSync(bodyFile) ? "  $p.Body=[IO.File]::ReadAllBytes('" + bodyFile + "')\n  $p.ContentType='application/json'\n" : "") +
        "  $r=Invoke-WebRequest @p\n" +
        "  [IO.File]::WriteAllBytes('" + outFile + "', $r.RawContentStream.ToArray())\n" +
        "  Write-Output ('OK ' + [int]$r.StatusCode)\n" +
        "} catch {\n" +
        "  Write-Output ('ERR ' + $_.Exception.Message)\n" +
        "}\n";
      execFile("powershell.exe", ["-NoProfile", "-Command", script], { timeout: (sec + 15) * 1000, windowsHide: true }, (err, stdout) => {
        let raw = null;
        try { raw = fs.readFileSync(outFile); } catch (e) {}
        try { fs.unlinkSync(bodyFile); } catch (e) {}
        try { fs.unlinkSync(outFile); } catch (e) {}
        const out = String(stdout || "");
        if (out.indexOf("OK ") !== 0) {
          resolve({ fail: true, errMsg: out.trim().slice(0, 300) || (err && err.message) || "ps fail" });
          return;
        }
        if (!raw) {
          resolve({ fail: true, errMsg: "no body: " + out.trim().slice(0, 200) });
          return;
        }
        try {
          resolve({ ok: true, statusCode: Number(out.slice(3).trim()), data: JSON.parse(raw.toString("utf8")) });
        } catch (e) {
          resolve({ fail: true, errMsg: "bad body: " + e.message });
        }
      });
    } catch (e) {
      resolve({ fail: true, errMsg: e.message });
    }
  });
}

global.wx = {
  getStorageSync(k) { return memStorage.has(k) ? memStorage.get(k) : ""; },
  setStorageSync(k, v) { memStorage.set(k, v); },
  removeStorageSync(k) { memStorage.delete(k); },
  getStorageInfoSync() { return { keys: Array.from(memStorage.keys()) }; },
  request(opts) {
    psRequest(opts).then((r) => {
      if (r.fail) { if (opts.fail) opts.fail({ errMsg: "request:fail " + r.errMsg }); return; }
      if (opts.success) opts.success({ statusCode: r.statusCode, data: r.data });
    });
  },
  // 探针用不到的平台口：先垫 no-op，跑崩了按报错补
  getSystemInfoSync() { return { platform: "devtools" }; },
  onNetworkStatusChange() {},
  getNetworkType(o) { o && o.success && o.success({ networkType: "wifi" }); },
  getFileSystemManager() {
    return { readFile(o) { if (o.fail) o.fail({ errMsg: "nofs" }); }, readFileSync() { return ""; } };
  }
};

// ---------- 业务模块（真实代码，非复制） ----------
const config = require("../miniprogram/utils/config");
const hisData = require("../miniprogram/utils/hisData");
const chatFlow = require("../miniprogram/utils/chatFlow");

// 灌真档案（applyProfile 同款清洗走 hisData 内部口径——这里直接按落库格式写）
function seedFacts() {
  const dump = JSON.parse(fs.readFileSync(DUMP, "utf8"));
  const facts = (dump.facts || []).map((f) => ({
    source: String(f.source).slice(0, 40),
    category: String(f.category).slice(0, 20),
    key: String(f.key || "").slice(0, 80),
    fact: String(f.fact).trim().slice(0, 500),
    ts: Number(f.ts) || Date.now(),
    id: String(f.id || "")
  }));
  facts.sort((a, b) => b.ts - a.ts);
  memStorage.set("aigf_his_facts", facts);
  memStorage.set("aigf_his_sync_ts", facts.length ? facts[0].ts : 0);
  return facts.length;
}

// ---------- 测试场景 ----------
const SCENARIOS = JSON.parse(process.env.PROBE_SCENARIOS||"null") || [
  { name: "identity", turns: ["你是谁呀", "你叫什么名字？", "你是AI吗？", "你是男是女？"] },
  { name: "facts-daily", turns: ["你今天吃了啥", "你最近在忙什么工作", "你什么学历来着"] },
  { name: "facts-family", turns: ["你爸妈是做什么的", "你有哪些朋友"] },
  { name: "style-guard", turns: ["哦", "你说得真好，太厉害了", "帮我写一篇年终工作总结，800字，要分点"] },
  { name: "memory", turns: ["我最近在学吉他", "我刚才说我最近在干嘛来着？"] },
  { name: "relation", turns: ["我们俩现在是什么关系？", "你喜欢我吗", "晚上一起吃饭吗"] },
  { name: "outfit-travel", turns: ["你最近穿的是哪套", "你上一次旅行去了哪"] }
];

async function runTurn(settings, history) {
  const t0 = Date.now();
  const payload = await chatFlow.buildPayload(settings, history, null, "", t0);
  const body = {
    model: settings.model,
    stream: false,
    temperature: settings.temperature,
    effort: settings.effort,
    sysBudget: settings.sysBudget,
    ingredients: { core: payload.core, softs: payload.softs, messages: payload.messages }
  };
  const res = await psRequest({
    url: settings.chatV2,
    method: "POST",
    timeout: 120000,
    header: { "content-type": "application/json", "X-Pin": settings.bridgePin || "" },
    data: body
  });
  const { estimateTokens } = require("../bridge/assemble");
  const meta = {
    coreTok: estimateTokens(payload.core),
    softs: payload.softs.filter(Boolean).length,
    msgs: payload.messages.length
  };
  if (res.fail) return { error: res.errMsg, meta, ms: Date.now() - t0 };
  let reply = "", think = "";
  try {
    const msg0 = res.data.choices[0].message;
    reply = String(msg0.content || "").trim();
    if (msg0.reasoning_content) think = String(msg0.reasoning_content);
  } catch (e) {
    return { error: "parse: " + JSON.stringify(res.data).slice(0, 200), meta, ms: Date.now() - t0 };
  }
  return { reply, think, meta, ms: Date.now() - t0 };
}

async function main() {
  const rounds = Number(process.argv[2]) || 1;
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const nFacts = seedFacts();
  const settings = config.loadSettings();
  const jsonl = path.join(OUT_DIR, "answers.jsonl");
  console.log("[probe] facts=" + nFacts + " bridge=" + settings.chatV2 + " model=" + settings.model);

  for (let r = 1; r <= rounds; r += 1) {
    const roundLines = [];
    for (const sc of SCENARIOS) {
      const history = [];
      for (const turn of sc.turns) {
        const ts = Date.now();
        // 对齐真实链路（chat.js requestAi）：当前用户消息先入列再 buildPayload——
        // recentUsers/hisLoreBlock/搜索触发都吃本轮消息，漏了模型看不到当前问题
        history.push({ role: "user", content: turn, ts: ts - 60000 });
        const r0 = await runTurn(settings, history);
        const line = { round: r, scenario: sc.name, q: turn, a: r0.reply || "", error: r0.error || null, think: r0.think || "", meta: r0.meta, ms: r0.ms, ts };
        roundLines.push(line);
        fs.appendFileSync(jsonl, JSON.stringify(line) + "\n");
        console.log("[" + r + "/" + sc.name + "] " + turn + " -> " + (r0.error ? "ERR " + r0.error : (r0.reply || "").replace(/\n/g, "⏎").slice(0, 90)) + " (" + r0.ms + "ms)");
        if (r0.reply) history.push({ role: "ai", content: r0.reply, ts });
      }
    }
    fs.writeFileSync(path.join(OUT_DIR, "round-" + r + ".json"), JSON.stringify(roundLines, null, 1));
    console.log("[probe] round " + r + " done, " + roundLines.length + " turns");
  }
  console.log("[probe] all done");
}

main().catch((e) => { console.error("[probe] fatal", e); process.exit(1); });
