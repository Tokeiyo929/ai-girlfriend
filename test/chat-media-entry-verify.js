// 图片、视频与文件入口程序化验证（v1.553.0 配套）：聊天信息浮层出行→点行跳搜索页
// 直开照片墙（tab=img 白名单）。前置：IDE 已开、自动化端口 9420。
// 运行：node test/chat-media-entry-verify.js
"use strict";

const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

async function main() {
  const conn = await Connection.create("ws://127.0.0.1:9420");
  const mp = new MiniProgram(conn);
  try {
    await mp.reLaunch("/pages/chat/chat");
    const page = await mp.currentPage();
    await page.waitFor(1200);
    // 开浮层（setData 异步——先调，等一拍再读）
    await mp.evaluate(function () {
      getCurrentPages()[getCurrentPages().length - 1].onChatInfo();
    });
    await page.waitFor(600);
    const out1 = await mp.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      return JSON.stringify({ infoOpen: pg.data.chatInfoOpen === true });
    });
    await mp.screenshot({ path: "ci/output/uitest/chat-media-entry.png" });
    // 点行跳转
    await mp.evaluate(function () {
      getCurrentPages()[getCurrentPages().length - 1].openMediaInInfo();
    });
    await page.waitFor(2000);
    const out2 = await mp.evaluate(function () {
      const cur = getCurrentPages()[getCurrentPages().length - 1];
      return JSON.stringify({
        route: cur.route === "pages/search/search",
        tabImg: cur.data.tab === "img",
        wallOn: Array.isArray(cur.data.photos) // 照片墙已收集（无图会话可为空数组，收集动作已走即可）
      });
    });
    await mp.screenshot({ path: "ci/output/uitest/search-tab-img.png" });
    console.log("MEDIA_ENTRY_VERIFY " + out1 + " " + out2);
  } finally {
    if (mp && mp.disconnect) await mp.disconnect();
  }
}

main().catch((e) => {
  console.error("MEDIA_ENTRY_VERIFY_FAIL", e && e.message);
  process.exit(1);
});
