// 朋友圈楼中楼回复目检专用（v1.412.0）：seed 两侧楼中楼账（她的动态上她回我的评论 /
// 我的动态楼中楼三层：她评→我回→她回回，全部预标决策态防刷新重掷）→ moments 页截图，
// 验 label 行「X 回复 Y：」句式 + 我的动态长按回复输入框展开渲染。
// 前置：开发者工具 IDE 已开且项目在跑（automator.run.js 的 cli auto 已起过 9420）。
// 运行：node test/herreply-shot.js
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
    const prevFeed = await miniProgram.evaluate(() => JSON.stringify(wx.getStorageSync("aigf_feed")));
    const prevMine = await miniProgram.evaluate(() => JSON.stringify(wx.getStorageSync("aigf_moments_mine")));
    await miniProgram.evaluate(() => {
      const now = Date.now();
      // 她的动态：我的评论已决策（replied:1）+ 她的楼中楼回复紧跟其后
      wx.setStorageSync("aigf_feed", [
        {
          id: "fr1",
          at: now - 86400000,
          text: "改完分镜稿了，画了一整天手都快废了",
          liked: 0,
          likeNote: null,
          comments: [
            { text: "辛苦啦，画完了早点休息", at: now - 7200000, served: 1, replied: 1 },
            { text: "嗯嗯，画完这稿就去泡脚", at: now - 3600000, reply: 1 }
          ]
        }
      ]);
      // 我的动态：mr1 三层楼中楼（她评→我回已决策→她回回）+她已赞；mr2 只有她的评论
      wx.setStorageSync("aigf_moments_mine", [
        {
          id: "mr1",
          at: now - 86400000,
          text: "周末去老街走了走，吃了碗牛肉面",
          images: [],
          hr: {
            ts: now - 7200000,
            like: 1,
            comments: [
              { text: "拍得真好，下次带我一起", ts: now - 7200000 },
              { text: "必须的，下次带你吃那家面", ts: now - 3600000, reply: 1, ans: 1 },
              { text: "嘿嘿", ts: now - 1800000, reply: 2 }
            ]
          }
        },
        {
          id: "mr2",
          at: now - 172800000,
          text: "今天把工位整理了一下",
          images: [],
          hr: { ts: 0, like: 0, comments: [{ text: "工位整洁，效率翻倍", ts: now - 5400000 }] }
        }
      ]);
    });
    await miniProgram.reLaunch("/pages/moments/moments");
    const page = await miniProgram.currentPage();
    await page.waitFor(2500);
    const blocks = await page.$$(".interact");
    const likeLine = await page.$$(".like-line");
    const cmtLines = await page.$$(".cmt-line");
    // 期望：fr1 两行 + mr1 三行 + mr2 一行 = 6 条 cmt-line；mr1 她已赞 + 无她侧赞其他 = 1 条 like-line
    console.log("HR_BLOCKS", blocks.length, "LIKE", likeLine.length, "CMT", cmtLines.length);
    if (cmtLines.length !== 6) throw new Error("cmt-line 期望 6 条，实际 " + cmtLines.length);
    if (likeLine.length !== 1) throw new Error("like-line 期望 1 条，实际 " + likeLine.length);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "herreply-01-default.png") });
    // 展开我的动态楼中楼回复框（长按「回复」后的输入框，占位「回复」）
    await page.setData({ commentKey: "mr1", draft: "下次真的带你去" });
    await page.waitFor(800);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "herreply-02-replybox.png") });
    console.log("HERREPLY_SHOT_SUCCESS");
    // 还原真实数据（防 mock 账漏进后续测试）
    await miniProgram.evaluate((v) => {
      const f = JSON.parse(v[0]);
      const m = JSON.parse(v[1]);
      if (f && f.length) wx.setStorageSync("aigf_feed", f);
      else wx.removeStorageSync("aigf_feed");
      if (m && m.length) wx.setStorageSync("aigf_moments_mine", m);
      else wx.removeStorageSync("aigf_moments_mine");
    }, [prevFeed, prevMine]);
  } finally {
    if (miniProgram && miniProgram.disconnect) await miniProgram.disconnect();
  }
}

main().catch((e) => {
  console.error("HERREPLY_SHOT_FAIL", e && e.message);
  process.exit(1);
});
