// 她给我动态点赞评论目检专用（v1.411.0）：seed 我的动态 hr 账（已赞已评/墓碑/未决策）→
// moments 页截图，验她侧互动灰块渲染 + 未决策条真跑生产 react 路径。
// 前置：开发者工具 IDE 已开且项目在跑（automator.run.js 的 cli auto 已起过 9420）。
// 运行：node test/moments-shot.js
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
    const prevRaw = await miniProgram.evaluate(() => JSON.stringify(wx.getStorageSync("aigf_moments_mine")));
    await miniProgram.evaluate(() => {
      const now = Date.now();
      wx.setStorageSync("aigf_moments_mine", [
        { id: "me1", at: now - 3600000, text: "周末去老街走了走，吃了碗牛肉面", images: [], hr: { ts: now - 3000000, like: 1, comments: [{ text: "拍得真好，下次带我一起", ts: now - 3000000 }] } },
        { id: "me2", at: now - 7200000, text: "今天把工位整理了一下", images: [], hr: { ts: 0, like: 0, comments: [] } },
        { id: "me3", at: now - 1800000, text: "新买的数位板到了", images: [] }
      ]);
    });
    await miniProgram.reLaunch("/pages/moments/moments");
    const page = await miniProgram.currentPage();
    await page.waitFor(2500);
    const blocks = await page.$$(".interact");
    const likeLine = await page.$(".like-line");
    const cmtLine = await page.$(".cmt-line");
    console.log("HR_BLOCKS", blocks.length, "LIKE", !!likeLine, "CMT", !!cmtLine);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "hermo-01-mine.png") });
    console.log("HERMO_SHOT_SUCCESS");
    // 还原真实数据（防 mock 账漏进后续测试）
    await miniProgram.evaluate((v) => {
      const d = JSON.parse(v);
      if (d && d.length) wx.setStorageSync("aigf_moments_mine", d);
      else wx.removeStorageSync("aigf_moments_mine");
    }, prevRaw);
  } finally {
    if (miniProgram && miniProgram.disconnect) await miniProgram.disconnect();
  }
}

main().catch((e) => {
  console.error("HERMO_SHOT_FAIL", e && e.message);
  process.exit(1);
});
