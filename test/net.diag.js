// 网络层诊断（一次性排查工具）：在模拟器页面上下文里直接测 148 vLLM——
// 1) 读页面 settings 确认注入生效；2) 非流式 wx.request；3) enableChunked 流式 chunk 回调。
// 前置：cli auto 已开（node test/automator.run.js 的前置相同）；secret 由 with-test-secret.js 注入。
"use strict";

const { execSync } = require("child_process");
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

const PROJECT = require("path").resolve(__dirname, "..", "miniprogram");

function findCli() {
  const candidates = [
    "D:/Tencent/微信web开发者工具/cli.bat",
    "C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat"
  ];
  for (const c of candidates) {
    if (require("fs").existsSync(c)) return c;
  }
  throw new Error("找不到 cli.bat");
}

async function main() {
  try {
    execSync(`"${findCli()}" auto --project "${PROJECT}" --auto-port 9420 --trust-project`, {
      stdio: "pipe", timeout: 180000, env: process.env
    });
  } catch (e) { /* 端口已开时会报错，忽略 */ }

  let mp = null;
  for (let i = 0; i < 30; i += 1) {
    try {
      mp = new MiniProgram(await Connection.create("ws://127.0.0.1:9420"));
      break;
    } catch (e) {
      if (i === 29) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  try {
    const page = await mp.currentPage();
    await page.waitFor(1000);

    // 1. settings 注入确认
    const cfg = await mp.evaluate(() => {
      const p = getCurrentPages()[getCurrentPages().length - 1];
      const s = p.settings || {};
      return { apiBase: s.apiBase, model: s.model, pinLen: (s.bridgePin || "").length };
    });
    console.log("CFG", JSON.stringify(cfg));

    // 2. 非流式
    const plain = await mp.evaluate(() => new Promise((resolve) => {
      const p = getCurrentPages()[getCurrentPages().length - 1];
      wx.request({
        url: p.settings.apiBase,
        method: "POST",
        timeout: 30000,
        data: { model: p.settings.model, messages: [{ role: "user", content: "hi" }], max_tokens: 8, stream: false },
        header: { "content-type": "application/json", "X-Pin": p.settings.bridgePin || "" },
        success: (r) => resolve({ status: r.statusCode, body: JSON.stringify(r.data).slice(0, 300) }),
        fail: (e) => resolve({ fail: e.errMsg })
      });
    }));
    console.log("PLAIN", JSON.stringify(plain));

    // 3. enableChunked 流式（settle 幂等：请求完成/超时谁先到谁落，防 resolve 后还写）
    const stream = await mp.evaluate(() => new Promise((resolve) => {
      const p = getCurrentPages()[getCurrentPages().length - 1];
      let settled = false;
      const settle = (v) => { if (!settled) { settled = true; resolve(v); } };
      const req = wx.request({
        url: p.settings.apiBase,
        method: "POST",
        timeout: 30000,
        enableChunked: true,
        data: { model: p.settings.model, messages: [{ role: "user", content: "hi" }], max_tokens: 8, stream: true },
        header: { "content-type": "application/json", "X-Pin": p.settings.bridgePin || "" },
        success: () => settle({ finished: "success", chunks: n, first: first.slice(0, 120) }),
        fail: (e) => settle({ fail: e.errMsg, chunks: 0, first: "" })
      });
      let n = 0; let first = "";
      req.onChunkReceived((res) => {
        n += 1;
        if (!first) {
          // 原写法 `new TextDecoder ? …` 是优先级坑：TextDecoder 未定义时 new 直接抛
          try { first = typeof TextDecoder === "function" ? new TextDecoder("utf-8").decode(res.data) : String(res.data).slice(0, 80); }
          catch (e) { first = "DECODE_ERR " + (e && e.message); }
        }
      });
      setTimeout(() => settle({ chunks: n, first: first.slice(0, 120) }), 10000);
    }));
    console.log("STREAM", JSON.stringify(stream));
    console.log("DIAG_DONE");
  } finally {
    if (mp && mp.disconnect) await mp.disconnect();
  }
}

main().catch((e) => {
  console.error("DIAG_FAIL", e && e.message);
  process.exit(1);
});
