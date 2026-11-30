// 聊天页布局目检专用（微信同构对照轮）：seed 一段真实口吻的对话（文本+时间戳错开）→
// chat 页截图，与微信真机截图（ci/output/wechat-ref/）并排对照布局细节。
// 前置：无——脚本自带 cli auto 拉起开发者工具与 9420 自动化端口（同 automator.run.js）。
// 运行：node test/chat-shot.js
"use strict";

const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

const SHOT_DIR = path.resolve(__dirname, "..", "ci", "output", "uitest");
const PROJECT = path.resolve(__dirname, "..", "miniprogram");

function findCli() {
  const candidates = [
    "D:/Tencent/微信web开发者工具/cli.bat",
    "C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat"
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error("cli.bat not found");
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const cliPath = findCli();
  try {
    execSync(`"${cliPath}" auto --project "${PROJECT}" --auto-port 9420 --trust-project`, {
      stdio: "pipe",
      timeout: 180000,
      env: process.env
    });
  } catch (e) {
    console.log("CLI_AUTO_RETRY", (e.stdout || "").toString().slice(-200));
  }
  let miniProgram = null;
  for (let i = 0; i < 30; i += 1) {
    try {
      const conn = await Connection.create("ws://127.0.0.1:9420");
      miniProgram = new MiniProgram(conn);
      break;
    } catch (e) {
      if (i === 29) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  try {
    const prevRaw = await miniProgram.evaluate(() => JSON.stringify(wx.getStorageSync("aigf_history") || []));
    const now = Date.now();
    const min = 60000;
    await miniProgram.evaluate((v) => {
      const prev = JSON.parse(v);
      wx.setStorageSync("aigf_shot_prev_history", prev);
      wx.setStorageSync("aigf_history", [
        { id: "s1", role: "ai", content: "刚下班路上买的烧饼，趁热吃了一口", ts: Date.now() - 52 * 60000 },
        { id: "s2", role: "user", content: "好吃吗，是甜的还是咸的", ts: Date.now() - 50 * 60000 },
        { id: "s3", role: "ai", content: "咸口的，芝麻特别多。本来想给你也带一个，怕凉了", ts: Date.now() - 48 * 60000 },
        { id: "s4", role: "user", content: "有心了，明天带吧", ts: Date.now() - 47 * 60000 },
        { id: "s5", role: "ai", content: "好，明天早上我早点出门，顺路捎上", ts: Date.now() - 46 * 60000 },
        { id: "s6", role: "user", content: "对了，你上次说的那篇文章发我看看", ts: Date.now() - 12 * 60000 },
        { id: "s7", role: "ai", content: "发你了，就是讲城市 walk 路线那篇，周末可以照着走一遍", ts: Date.now() - 11 * 60000 },
        { id: "s8", role: "user", content: "好，我晚上看", ts: Date.now() - 9 * 60000 }
      ]);
    }, prevRaw);
    await miniProgram.reLaunch("/pages/chat/chat");
    const page = await miniProgram.currentPage();
    await page.waitFor(3000);
    const sys = await miniProgram.systemInfo();
    console.log("SCREEN", sys.windowWidth + "x" + sys.windowHeight, "PAGE", page.path);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "wxref-app-chat.png") });
    console.log("CHAT_SHOT_SUCCESS");
    // 还原真实历史（防种子漏进后续测试）
    await miniProgram.evaluate(() => {
      const d = wx.getStorageSync("aigf_shot_prev_history");
      if (d && d.length) wx.setStorageSync("aigf_history", d);
      else wx.removeStorageSync("aigf_history");
      wx.removeStorageSync("aigf_shot_prev_history");
    });
  } finally {
    if (miniProgram && miniProgram.disconnect) await miniProgram.disconnect();
  }
}

main().catch((e) => {
  console.error("CHAT_SHOT_FAIL", e && e.message);
  process.exit(1);
});
