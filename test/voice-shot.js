// 语音转文字目检专用（v1.410.0）：mock 两侧语音消息 → 默认态（语音条不带字）→ setData 展开 AI 侧灰字块 → 截图。
// 前置：开发者工具 IDE 已开且项目在跑（automator.run.js 的 cli auto 已起过 9420）。
// 运行：node test/voice-shot.js
"use strict";

const path = require("path");
const fs = require("fs");
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

const SHOT_DIR = path.resolve(__dirname, "..", "ci", "output", "uitest");

async function main() {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  let miniProgram = null;
  for (let i = 0; i < 15; i += 1) {
    try {
      const conn = await Connection.create("ws://127.0.0.1:9420");
      miniProgram = new MiniProgram(conn);
      break;
    } catch (e) {
      if (i === 14) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  try {
    await miniProgram.evaluate(() => {
      const now = Date.now();
      const hist = [
        { id: "m1", role: "user", content: "给你发了条语音听听", ts: now - 600000 },
        {
          id: "m2", role: "user",
          voicePath: "wxfile://usr/aigf_voice/v_demo1.mp3", voiceSec: 6,
          content: "今天画的分镜交给你了，记得帮我看看比例", ts: now - 540000
        },
        { id: "m3", role: "ai", content: "好呀我先听", ts: now - 480000 },
        {
          id: "m4", role: "ai",
          voicePath: "wxfile://usr/aigf_voice/v_demo2.mp3", voiceSec: 9,
          content: "比例有点飘，我标了两处，晚上给你改", ts: now - 420000
        }
      ];
      wx.setStorageSync("aigf_history", hist);
    });
    await miniProgram.reLaunch("/pages/chat/chat");
    const page = await miniProgram.currentPage();
    await page.waitFor(1800);

    const chips = await page.$$(".voice-chip");
    const vtDefault = await page.$$(".vt-block");
    console.log("VOICE_CHIPS", chips.length, "VT_DEFAULT_HIDDEN", vtDefault.length === 0);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "voice-01-default.png") });

    // 展开她侧（m4）转文字灰字块（长按菜单是原生组件 automator 点不了，走 setData 捷径；
    // 真交互链路（长按出菜单点转文字）由 smoke vt.* 源码断言钉死）
    await page.setData({ showTranscript: "m4" });
    await page.waitFor(600);
    const vtOpen = await page.$(".vt-block");
    console.log("VT_OPEN", !!vtOpen);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "voice-02-transcript.png") });

    console.log("VOICE_SHOT_SUCCESS");
  } finally {
    // 还原真实历史（清 mock，防止假账本漏进后续测试）
    await miniProgram.evaluate(() => wx.removeStorageSync("aigf_history"));
    if (miniProgram && miniProgram.disconnect) await miniProgram.disconnect();
  }
}

main().catch((e) => {
  console.error("VOICE_SHOT_FAIL", e && e.message);
  process.exit(1);
});
