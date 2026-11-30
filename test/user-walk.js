// 真人点击走查（v1.431.2 用户要求：别再拉页面截图，模拟真实用户操作链路）——
// automator element.tap()/input() 走一遍聊天页全交互：表情面板/⊕面板/打字出发送键/
// 真发送（真 bridge 流式）/语音切换/AI 头像跳资料页，全程收 console+exception，
// 结束还原全部 storage。不 callMethod 直调、不 seed 业务态，只动 storage 快照。
// 运行：node test/user-walk.js
"use strict";

const path = require("path");
const fs = require("fs");
const { execSync } = require("child_process");
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

const SHOT_DIR = path.resolve(__dirname, "..", "ci", "output", "uitest");
const PROJECT = path.resolve(__dirname, "..", "miniprogram");
const LOG = [];

function findCli() {
  const candidates = [
    "D:/Tencent/微信web开发者工具/cli.bat",
    "C:/Program Files (x86)/Tencent/微信web开发者工具/cli.bat"
  ];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error("cli.bat not found");
}

async function shot(miniProgram, name) {
  const p = path.join(SHOT_DIR, name);
  await miniProgram.screenshot({ path: p });
  console.log("SHOT", name);
}

async function state(page, keys) {
  const d = await page.data();
  const pick = {};
  keys.forEach((k) => { pick[k] = d[k]; });
  console.log("STATE", JSON.stringify(pick));
  return pick;
}

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const cliPath = findCli();
  try {
    execSync(`"${cliPath}" auto --project "${PROJECT}" --auto-port 9420 --trust-project`, {
      stdio: "pipe", timeout: 180000, env: process.env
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
    // 全程收 console/exception——交互层的报错与刷屏在这里现形
    miniProgram.on("console", (msg) => {
      const args = (msg.args || []).map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ").slice(0, 300);
      LOG.push(`[console.${msg.type}] ${args}`);
    });
    miniProgram.on("exception", (err) => {
      LOG.push(`[exception] ${(err && (err.message + " " + (err.stack || ""))) || JSON.stringify(err)}`.slice(0, 400));
    });

    let page = await miniProgram.currentPage();
    if (page.path !== "pages/chat/chat") {
      await miniProgram.reLaunch("/pages/chat/chat");
      page = await miniProgram.currentPage();
    }
    await page.waitFor(2500);

    // 整机 storage 快照（走查会真发消息/写草稿，结束全量还原）
    const snapRaw = await miniProgram.evaluate(() => JSON.stringify(wx.getStorageInfoSync().keys.reduce((o, k) => { o[k] = wx.getStorageSync(k); return o; }, {})));

    // 1) 空闲态
    await shot(miniProgram, "walk-01-idle.png");
    await state(page, ["hasInput", "kbH", "voiceMode", "plusOpen", "smileOpen", "streaming"]);

    // 2) 表情面板（真点击 smile 按钮）
    const smileBtn = await page.$(".smile-btn");
    if (!smileBtn) throw new Error("smile-btn not found");
    await smileBtn.tap();
    await page.waitFor(600);
    await state(page, ["smileOpen", "composerLifted"]);
    await shot(miniProgram, "walk-02-smile.png");

    // 3) 点一个表情 → 程序性插入输入框（emoji 插入契约）
    const emojiItem = await page.$(".emoji-cell");
    if (emojiItem) {
      await emojiItem.tap();
      await page.waitFor(500);
      await shot(miniProgram, "walk-03-emoji.png");
      const d1 = await page.data();
      console.log("EMOJI_INSERTED", JSON.stringify(d1.inputText || ""));
    } else {
      console.log("EMOJI_ITEM_ABSENT"); // 面板类名不同，记录现状不硬断言
    }
    // 清空输入（表情占位会让发送键顶掉 ⊕，后续步骤需要空闲态）
    const input0 = await page.$(".input");
    if (input0) { await input0.input(""); await page.waitFor(400); }
    // 关面板（再点一次表情键）
    const smileBtn2 = await page.$(".smile-btn");
    if (smileBtn2) { await smileBtn2.tap(); await page.waitFor(400); }

    // 4) ⊕ 面板
    const plusBtn = await page.$(".plus-btn");
    if (!plusBtn) throw new Error("plus-btn not found（有字时是发送键，先确认空闲态）");
    await plusBtn.tap();
    await page.waitFor(600);
    await state(page, ["plusOpen", "composerLifted"]);
    await shot(miniProgram, "walk-04-plus.png");
    const plusBtn2 = await page.$(".plus-btn");
    if (plusBtn2) { await plusBtn2.tap(); await page.waitFor(400); }

    // 5) 真打字：textarea input → 发送键浮现（hasInput 门闩）
    const input = await page.$(".input");
    if (!input) throw new Error(".input textarea not found");
    await input.input("在干嘛呢");
    await page.waitFor(800);
    const d2 = await page.data();
    console.log("TYPED_HASINPUT", d2.hasInput, "INPUTTEXT", JSON.stringify(d2.inputText || ""));
    await shot(miniProgram, "walk-05-typed.png");

    // 6) 真点击发送 → 真 bridge 流式
    const sendBtn = await page.$(".send-btn");
    if (!sendBtn) throw new Error("send-btn not found after typing");
    await sendBtn.tap();
    await page.waitFor(600);
    await shot(miniProgram, "walk-06-sending.png");
    const d3 = await page.data();
    // 用户气泡即时上屏断言（v1.431.3）：发出 600ms 内自己的话必须在列表里——
    // 睡觉门/迟滞只管回复节奏，不许再吞消息
    const lastUser = (d3.renderList || []).filter((it) => it.kind === "msg" && it.msg && it.msg.role === "user").pop();
    const bubbleUp = !!(lastUser && lastUser.msg.content && lastUser.msg.content.indexOf("在干嘛呢") >= 0);
    console.log("BUBBLE_INSTANT", bubbleUp ? "PASS" : "FAIL", "streaming=" + d3.streaming, "hasInput=" + d3.hasInput);
    await page.waitFor(9000);
    await shot(miniProgram, "walk-07-replied.png");
    const d4 = await page.data();
    const tailKinds = (d4.renderList || []).slice(-3).map((it) => it.kind + ":" + (it.msg ? (it.msg.role + "/" + String(it.msg.content || "").slice(0, 12)) : ""));
    console.log("TAIL", JSON.stringify(tailKinds));

    // 7) 语音切换（再点回文字）
    const voiceBtn = await page.$(".voice-btn");
    if (voiceBtn) {
      await voiceBtn.tap();
      await page.waitFor(500);
      await state(page, ["voiceMode"]);
      await shot(miniProgram, "walk-08-voice.png");
      const voiceBtn2 = await page.$(".voice-btn");
      if (voiceBtn2) { await voiceBtn2.tap(); await page.waitFor(400); }
    }

    // 8) AI 头像点击 → 跳资料页（v1.431.1 后唯一入口）
    const aiAvatar = await page.$(".ai-avatar");
    if (aiAvatar) {
      await aiAvatar.tap();
      await page.waitFor(1800);
      page = await miniProgram.currentPage();
      console.log("AFTER_AVATAR_PAGE", page.path);
      await shot(miniProgram, "walk-09-profile.png");
      if (page.path !== "pages/chat/chat") {
        await miniProgram.navigateBack();
        await page.waitFor(1200);
        page = await miniProgram.currentPage();
        console.log("BACK_TO", page.path);
      }
    } else {
      console.log("AI_AVATAR_ABSENT");
    }

    // 落日志
    fs.writeFileSync(path.join(SHOT_DIR, "user-walk-log.txt"), LOG.join("\n"), "utf8");
    console.log("LOG_LINES", LOG.length);
    console.log("USER_WALK_SUCCESS");

    // 全量还原 storage
    await miniProgram.evaluate((s) => {
      const snap = JSON.parse(s);
      Object.keys(snap).forEach((k) => wx.setStorageSync(k, snap[k]));
    }, snapRaw);
  } finally {
    if (miniProgram && miniProgram.disconnect) await miniProgram.disconnect();
  }
}

main().catch((e) => {
  console.error("USER_WALK_FAIL", e && e.message);
  process.exit(1);
});
