// 微信开发者工具自动化实测（用户视角）：编译 → 聊天流式 → 记忆提炼 → 设置页/运行状态。
// 前置：IDE 已安装且已登录、服务端口已开启；secret 已由 with-test-secret.js 注入 148 vLLM。
// 运行：node test/automator.run.js
"use strict";

const path = require("path");
const fs = require("fs");
const automator = require("miniprogram-automator");

const PROJECT = path.resolve(__dirname, "..", "miniprogram");
const SHOT_DIR = path.resolve(__dirname, "..", "ci", "output", "uitest");

function findCli() {
  const candidates = [
    "C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat",
    "C:/Program Files/Tencent/微信web开发者工具/cli.bat",
    "C:/Program Files (x86)/Tencent/微信开发者工具/cli.bat",
    "C:/Program Files/Tencent/微信开发者工具/cli.bat"
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error("找不到开发者工具 cli.bat，请确认安装路径");
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const cliPath = findCli();
  console.log("LAUNCH", cliPath);
  const miniProgram = await automator.launch({
    cliPath,
    projectPath: PROJECT,
    port: 9420,
    timeout: 120000
  });
  try {
    // 1. 聊天页基础元素
    const page = await miniProgram.currentPage();
    await page.waitFor(1500);
    console.log("PAGE", page.path);
    const input = await page.$(".input");
    const sendBtn = await page.$(".send-btn");
    console.log("UI", !!input, !!sendBtn);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "01-home.png") });

    // 2. 发消息 → 等流式回复
    await input.input("今天好累呀，测试一下你在不在");
    await sendBtn.tap();
    const replySel = ".ai-bubble";
    let replied = "";
    for (let i = 0; i < 60; i += 1) {
      await page.waitFor(1000);
      const bubbles = await page.$$(replySel);
      if (bubbles.length) {
        const el = bubbles[bubbles.length - 1];
        const text = (await el.text() || "").trim();
        // 等待区（三点动画）结束且非失败文案
        if (text && text.indexOf("开小差") < 0) {
          replied = text;
          if (text.length > 1) break;
        }
      }
    }
    console.log("REPLY", JSON.stringify(replied.slice(0, 120)));
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "02-chat-reply.png") });

    // 3. 记忆提炼（后台异步，等 25s 再查 storage）
    await page.waitFor(25000);
    const mem = await miniProgram.evaluate(() => wx.getStorageSync("aigf_memory"));
    console.log("MEMORY_COUNT", (mem || []).length, JSON.stringify((mem || []).slice(-3).map((m) => m.text)));

    // 4. 设置页：运行状态
    await miniProgram.navigateTo("/pages/settings/settings");
    const settingsPage = await miniProgram.currentPage();
    await settingsPage.waitFor(1500);
    const statsText = await (await settingsPage.$(".card")).text();
    console.log("STATS", statsText.replace(/\n+/g, " | ").slice(0, 200));
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "03-settings.png") });

    // 5. 回聊天页看时间条
    await miniProgram.navigateBack();
    await (await miniProgram.currentPage()).waitFor(1200);
    const timeSep = await (await miniProgram.currentPage()).$$(".time-sep");
    console.log("TIMESEP_COUNT", timeSep.length);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "04-chat-final.png") });

    console.log("UITEST_SUCCESS");
  } finally {
    await miniProgram.close();
  }
}

main().catch((e) => {
  console.error("UITEST_FAIL", e && e.message);
  process.exit(1);
});
