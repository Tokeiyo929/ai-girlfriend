// 微信运动页目检专用（v1.413.0）：seed 每日点赞账（她已赞+我未赞，served 已注入防污染）→
// sport 页截图，验头部今日步数大数 + 她赞灰字 + 排行榜行 + 她行点赞按钮；再 setData 切
// 点赞态截图验 ♥ 置红。前置：IDE 已开且 9420 已起。运行：node test/sport-shot.js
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
    const prev = await miniProgram.evaluate(() => JSON.stringify(wx.getStorageSync("aigf_sport")));
    await miniProgram.evaluate(() => {
      const now = Date.now();
      const t = new Date(now - 3600000);
      const hm = (t.getHours() < 10 ? "0" + t.getHours() : "" + t.getHours()) + ":" + (t.getMinutes() < 10 ? "0" + t.getMinutes() : "" + t.getMinutes());
      wx.setStorageSync("aigf_sport", {
        date: new Date(now).getFullYear() + "-" + (new Date(now).getMonth() + 1 < 10 ? "0" + (new Date(now).getMonth() + 1) : "" + (new Date(now).getMonth() + 1)) + "-" + (new Date(now).getDate() < 10 ? "0" + new Date(now).getDate() : "" + new Date(now).getDate()),
        mineLiked: 0,
        mineLikedTs: 0,
        herLiked: 1,
        herLikedTs: now - 3600000,
        seenActive: 1,
        seenBack: 0,
        served: 1,
        _hm: hm
      });
    });
    await miniProgram.reLaunch("/pages/sport/sport");
    const page = await miniProgram.currentPage();
    await page.waitFor(2500);
    const rows = await page.$$(".row");
    const btnLike = await page.$$(".btn-like");
    const big = await page.$(".big");
    const herLike = await page.$(".her-like");
    console.log("SPORT_ROWS", rows.length, "LIKE_BTN", btnLike.length, "BIG", !!big, "HER_LIKE", !!herLike);
    if (rows.length < 8) throw new Error("排行榜行数期望 >=8（我+她+ROSTER），实际 " + rows.length);
    if (btnLike.length !== 1) throw new Error("她行点赞按钮期望 1 个，实际 " + btnLike.length);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "sport-01-default.png") });
    // 点赞态：♥ 置红（setData 切视觉态，不走 likeHer 落账）
    await page.setData({ liked: true });
    await page.waitFor(600);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "sport-02-liked.png") });
    console.log("SPORT_SHOT_SUCCESS");
    await miniProgram.evaluate((v) => {
      const p = JSON.parse(v[0]);
      if (p && p.date) {
        delete p._hm;
        wx.setStorageSync("aigf_sport", p);
      } else wx.removeStorageSync("aigf_sport");
    }, [prev]);
  } finally {
    if (miniProgram && miniProgram.disconnect) await miniProgram.disconnect();
  }
}

main().catch((e) => {
  console.error("SPORT_SHOT_FAIL", e && e.message);
  process.exit(1);
});
