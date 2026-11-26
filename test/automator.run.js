// 微信开发者工具自动化实测（用户视角）：编译 → 聊天流式 → 记忆提炼 → 设置页/运行状态。
// 前置：IDE 已安装且已登录、服务端口已开启；secret 已由 with-test-secret.js 注入 148 vLLM。
// 运行：node test/automator.run.js
"use strict";

const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");
// automator.connect 的 checkVersion 在 IDE 2.02 上拿不到 SDKVersion 会炸，绕开：
// 手动组装 Connection + MiniProgram（跳过版本检查，走同样的 ws 协议）
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

const PROJECT = path.resolve(__dirname, "..", "miniprogram");
const SHOT_DIR = path.resolve(__dirname, "..", "ci", "output", "uitest");

function findCli() {
  const candidates = [
    "D:/Tencent/微信web开发者工具/cli.bat",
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
  // automator.launch 内部 spawn cli.bat 在 Node>=18.20 会 EINVAL，改走 shell：
  // 先 cli auto 打开项目并开自动化端口，再 connect。
  try {
    execSync(`"${cliPath}" auto --project "${PROJECT}" --auto-port 9420 --trust-project`, {
      stdio: "pipe",
      timeout: 180000,
      env: process.env
    });
    console.log("CLI_AUTO_OK");
  } catch (e) {
    console.log("CLI_AUTO_RETRY", (e.stdout || "").toString().slice(-200));
  }
  // cli auto 重开项目会重启模拟器，9420 有短暂失联窗口，轮询重试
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
    // 0. 清本地存储（模拟器 storage 与真机无关；让每轮测试从干净状态开始、可重复）
    await miniProgram.evaluate(() => {
      ["aigf_history", "aigf_memory", "aigf_user_profile", "aigf_settings"].forEach((k) => wx.removeStorageSync(k));
    });
    await miniProgram.reLaunch("/pages/chat/chat"); // 清掉页面内存里的旧消息，防止写回
    const page = await miniProgram.currentPage();
    await page.waitFor(1500);
    console.log("PAGE", page.path);
    const input = await page.$(".input");
    console.log("UI", !!input);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "01-home.png") });

    // 2. 发消息 → 等流式回复（发送按钮 wx:elif={{inputText}} 条件渲染，先输入再查）
    await input.input("跟你说个事，我下个月要去杭州出差三天，到时候记得提醒我带伞");
    let sendBtn = null;
    for (let i = 0; i < 10 && !sendBtn; i += 1) {
      await page.waitFor(500);
      sendBtn = await page.$(".send-btn");
    }
    if (!sendBtn) throw new Error("send-btn 未渲染");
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

    // 3. 记忆提炼（后台异步，等 25s 再查 storage；测试消息含事实「杭州出差」，应产出 add）
    await page.waitFor(25000);
    const mem = await miniProgram.evaluate(() => wx.getStorageSync("aigf_memory"));
    const memList = mem || [];
    const hit = memList.some((m) => (m.text || "").indexOf("杭州") >= 0);
    console.log("MEMORY_COUNT", memList.length, "HANGZHOU_HIT", hit, JSON.stringify(memList.slice(-3).map((m) => m.text)));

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
    // connect 模式只断开，不关 IDE（IDE 常驻，重跑测试更快）
    if (miniProgram && miniProgram.disconnect) await miniProgram.disconnect();
  }
}

main().catch((e) => {
  console.error("UITEST_FAIL", e && e.message);
  process.exit(1);
});
