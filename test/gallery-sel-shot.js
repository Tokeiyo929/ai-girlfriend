// 心动相册多选态目检（v1.548.0 配套 shot）：reLaunch 进相册页，直接 setData 成
// 多选态（勾选 2 张），截图勾选圈/底条/右上取消钮渲染。不依赖真实照片文件——
// 清单为空时塞 6 个占位路径，image 加载失败只空格，多选 UI 形态照常可目检。
// 前置同 pages-tour.js：IDE 已开、自动化端口 9420 已开。运行：node test/gallery-sel-shot.js
"use strict";

const path = require("path");
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

const SHOT_DIR = path.resolve(__dirname, "..", "ci", "output", "uitest");

async function main() {
  const conn = await Connection.create("ws://127.0.0.1:9420");
  const miniProgram = new MiniProgram(conn);
  try {
    const page = await miniProgram.reLaunch("/pages/gallery/gallery");
    await page.waitFor(1200);
    await miniProgram.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      const photos = pg.data.photos.length ? pg.data.photos : ["a", "b", "c", "d", "e", "f"];
      const selMap = {};
      photos.slice(0, 2).forEach((p) => { selMap[p] = true; });
      pg.setData({ photos, selMode: true, selSet: photos.slice(0, 2), selMap });
    });
    await page.waitFor(500);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "gallery-sel.png") });
    console.log("GALLERY_SEL_SHOT_SUCCESS");
  } finally {
    if (miniProgram && miniProgram.disconnect) await miniProgram.disconnect();
  }
}

main().catch((e) => {
  console.error("GALLERY_SEL_SHOT_FAIL", e && e.message);
  process.exit(1);
});
