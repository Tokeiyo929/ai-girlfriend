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
      // v1.422.0 聊天上云：聊天桥指本地 bridge（with-test-secret.js 起的 127.0.0.1:8787，免鉴权）
      wx.setStorageSync("aigf_bridge_base", "http://127.0.0.1:8787");
    });
    await miniProgram.reLaunch("/pages/chat/chat"); // 清掉页面内存里的旧消息，防止写回
    const page = await miniProgram.currentPage();
    await page.waitFor(1500);
    console.log("PAGE", page.path);
    const input = await page.$(".input");
    console.log("UI", !!input);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "01-home.png") });

    // 2. 发消息 → 等流式回复。v1.235.1 起打字非受控（真实内容镜像 _inputText，data.inputText 不动，
    //    send-btn 不随打字渲染，发送走键盘 confirm 键）——实测改调真实 handler：onInput 落镜像+草稿，
    //    onSendTap 与键盘发送同一链路。清存储首开可能有开屏问候在流式（此时 send-btn 是「停止」），
    //    先等它收尾再发，否则 onSendTap 会变成停止；流式出现即作为请求已发出的 UI 信号
    await page.callMethod("onInput", { detail: { value: "跟你说个事，我下个月要去杭州出差三天，到时候记得提醒我带伞" } });
    let greetSeen = false;
    for (let i = 0; i < 40 && !greetSeen; i += 1) {
      greetSeen = !!(await page.$(".send-btn"));
      if (!greetSeen) await page.waitFor(500);
    }
    if (greetSeen) {
      console.log("GREET_STREAMING");
      for (let i = 0; i < 240; i += 1) {
        if (!(await page.$(".send-btn"))) break;
        await page.waitFor(500);
      }
    }
    await page.callMethod("onSendTap");
    let streamingSeen = false;
    for (let i = 0; i < 10 && !streamingSeen; i += 1) {
      await page.waitFor(500);
      streamingSeen = !!(await page.$(".send-btn"));
    }
    console.log("STREAMING", streamingSeen);
    // 回复以页面 data 为准：消息本体在页面实例 this.messages 不进 data，data 暴露的是
    // renderList（{kind:"msg", msg, md}）——且 v1.236.0 起 AI 气泡走 md rich-text，
    // el.text() 取不到内容，直接读 msg.content 最稳
    let replied = "";
    let failed = false;
    for (let i = 0; i < 90 && !replied; i += 1) {
      await page.waitFor(1000);
      const data = await page.data();
      const list = (data && data.renderList) || [];
      for (let j = list.length - 1; j >= 0; j -= 1) {
        const it = list[j];
        if (!it || it.kind !== "msg" || !it.msg || it.msg.role !== "ai") continue;
        const text = String(it.msg.content || "").trim();
        if (text.indexOf("开小差") >= 0) { failed = true; break; }
        if (text.length > 1) replied = text;
        break;
      }
    }
    console.log("REPLY", JSON.stringify(replied.slice(0, 120)), "FAILED", failed);
    if (!replied) throw new Error("聊天回复为空或失败（bridge 转发链路断）");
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
    // v1.429 WeUI 重写后无 .card，统计行在 .weui-cell__ft.stat
    const statsText = await (await settingsPage.$(".weui-cell__ft.stat")).text();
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
