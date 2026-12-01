// 打字链路验证（v1.431.6 受控同值同步交付前真打字确认）：automator 真点 textarea →
// 逐键 element.input（每键触发真实 onInput 管线）→ 断言 data.inputText 逐键回写（受控
// 同步核心观测点：旧非受控代码这里滞留空串）→ 表情面板开合强制复渲染后已输入文字仍在
// → 复渲染后再输入仍通 → 真点发送键走完整链（清框+消息入列）。结束还原 storage。
// 运行：node test/type-verify.js
"use strict";

const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

const PROJECT = path.resolve(__dirname, "..", "miniprogram");
const RESULTS = [];
let miniProgram = null;

function ok(name, cond, detail) {
  RESULTS.push({ name, pass: !!cond, detail: detail || "" });
  console.log((cond ? "PASS" : "FAIL") + " " + name + (cond ? "" : "  <<< " + (detail || "")));
}

function findCli() {
  for (const p of ["D:/Tencent/微信web开发者工具/cli.bat", "C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat"]) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("cli.bat not found");
}

async function connect() {
  try {
    execSync(`"${findCli()}" auto --project "${PROJECT}" --auto-port 9420 --trust-project`, { stdio: "pipe", timeout: 180000 });
  } catch (e) {
    console.log("CLI_NOTE", (e.stdout || "").toString().slice(-120) || "auto already serving");
  }
  for (let i = 0; i < 30; i += 1) {
    try {
      miniProgram = new MiniProgram(await Connection.create("ws://127.0.0.1:9420"));
      return;
    } catch (e) {
      if (i === 29) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function main() {
  await connect();
  const errors = [];
  miniProgram.on("exception", (err) => errors.push(err && err.message));

  let page = await miniProgram.currentPage();
  if (page.path !== "pages/chat/chat") {
    await miniProgram.reLaunch("/pages/chat/chat");
    page = await miniProgram.currentPage();
  }
  await page.waitFor(2000);

  // 快照 storage，清草稿重进（草稿恢复在 onShow，清完要重载才生效）
  const snap = await miniProgram.evaluate(() => JSON.stringify(wx.getStorageInfoSync().keys.reduce((o, k) => { o[k] = wx.getStorageSync(k); return o; }, {})));
  try {
    await miniProgram.evaluate(() => { wx.removeStorageSync("aigf_draft"); });
    await miniProgram.reLaunch("/pages/chat/chat");
    page = await miniProgram.currentPage();
    await page.waitFor(2000);
  } catch (e) { console.log("SETUP_WARN", e.message); }

  const before = await page.data();
  console.log("BASELINE", JSON.stringify({ inputText: before.inputText, hasInput: before.hasInput, renderList: (before.renderList || []).length }));

  // 1. 真点 textarea 聚焦
  const el = await page.$(".input");
  if (!el) throw new Error("textarea .input not found");
  await el.tap();
  await page.waitFor(400);

  // 2. 逐键输入，每键断言 data.inputText 回写（受控同值同步核心观测点）
  const keys = ["a", "ab", "abc", "abc1", "abc12", "abc123", "abc123 你好"];
  for (const v of keys) {
    await el.input(v);
    await page.waitFor(120);
    const d = await page.data();
    ok("sync:" + v, d.inputText === v, `data.inputText=${JSON.stringify(d.inputText)} 期望 ${JSON.stringify(v)}（非受控滞留空串/受控回写失败都落在这）`);
  }

  // 3. 强制复渲染：表情面板开一次再关，已输入文字必须幸存
  const smile = await page.$(".smile-btn");
  if (smile) {
    await smile.tap();
    await page.waitFor(400);
    await smile.tap(); // 面板可能盖住输入栏，先关掉再读
    await page.waitFor(400);
    const d2 = await page.data();
    ok("rerender-keep", d2.inputText === "abc123 你好", `复渲染后 inputText=${JSON.stringify(d2.inputText)}`);
    const el2 = await page.$(".input");
    // 4. 复渲染后再输入仍通
    await el2.input("abc123 你好吗");
    await page.waitFor(120);
    const d3 = await page.data();
    ok("rerender-type", d3.inputText === "abc123 你好吗", `复渲染后继续输入=${JSON.stringify(d3.inputText)}`);
  } else {
    ok("rerender-keep", false, "smile-btn not found");
  }

  // 5. 真点发送键走完整链：清框 + 消息入列
  const beforeSend = await page.data();
  const count0 = (beforeSend.renderList || []).length;
  const sendBtn = await page.$(".send-btn");
  if (sendBtn) {
    await sendBtn.tap();
    await page.waitFor(1200);
    const d4 = await page.data();
    ok("send-clear", d4.inputText === "" && d4.hasInput === false, `发送后 inputText=${JSON.stringify(d4.inputText)} hasInput=${d4.hasInput}`);
    ok("send-msg", (d4.renderList || []).length >= count0 + 1, `renderList ${(d4.renderList || []).length} 期望 ≥${count0 + 1}`);
  } else {
    ok("send-clear", false, "send-btn not found（可能开屏问候流式中）");
  }

  ok("zero-exception", errors.length === 0, errors.join(" | ").slice(0, 300));

  // 还原 storage
  try {
    const restored = JSON.parse(snap);
    await miniProgram.evaluate((s) => { Object.keys(s).forEach((k) => { try { wx.setStorageSync(k, s[k]); } catch (e) { /* 忽略 */ } }); }, restored);
    console.log("STORAGE_RESTORED");
  } catch (e) { console.log("RESTORE_WARN", e.message); }

  const failed = RESULTS.filter((r) => !r.pass).length;
  console.log(`TYPE_VERIFY_DONE total=${RESULTS.length} fail=${failed}`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error("VERIFY_FAIL", e && (e.stack || e.message)); process.exit(1); });
