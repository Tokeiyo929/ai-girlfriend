// 文件卡目检专用（v1.409.0）：mock 一条带 file 的 ai 消息 → chat 页截图 → 点卡 → 预览浮层截图。
// 前置：开发者工具 IDE 已开且项目在跑（automator.run.js 的 cli auto 已起过 9420）。
// 运行：node test/herfile-shot.js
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
        { id: "m1", role: "user", content: "最近接的稿子怎么样了", ts: now - 900000 },
        { id: "m2", role: "ai", content: "在画第三稿啦，分镜改了好几遍", ts: now - 880000 },
        { id: "m3", role: "user", content: "辛苦啦，记得别熬太晚", ts: now - 800000 },
        {
          id: "m4", role: "ai",
          file: { name: "枕边心跳_人设定稿v3.pdf", kind: "pdf", sizeKB: 2480 },
          content: "[文件] 枕边心跳_人设定稿v3.pdf",
          ts: now - 300000
        },
        { id: "m5", role: "user", content: "好耶我先看看", ts: now - 200000 }
      ];
      wx.setStorageSync("aigf_history", hist);
    });
    await miniProgram.reLaunch("/pages/chat/chat");
    const page = await miniProgram.currentPage();
    await page.waitFor(1800);
    const card = await page.$(".file-card");
    console.log("FILE_CARD", !!card);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "herfile-01-card.png") });

    if (card) {
      await card.tap();
      await page.waitFor(800);
      const mask = await page.$(".fo-card");
      console.log("FILE_OVERLAY", !!mask);
      await miniProgram.screenshot({ path: path.join(SHOT_DIR, "herfile-02-overlay.png") });
      const close = await page.$(".fo-card .rp-close");
      if (close) await close.tap();
      await page.waitFor(400);
      const gone = !(await page.$(".fo-card"));
      console.log("OVERLAY_CLOSED", gone);
    }
    console.log("HERFILE_SHOT_SUCCESS");
  } finally {
    // 还原真实历史（清 mock，防止假账本漏进后续测试）
    await miniProgram.evaluate(() => wx.removeStorageSync("aigf_history"));
    if (miniProgram && miniProgram.disconnect) await miniProgram.disconnect();
  }
}

main().catch((e) => {
  console.error("HERFILE_SHOT_FAIL", e && e.message);
  process.exit(1);
});
