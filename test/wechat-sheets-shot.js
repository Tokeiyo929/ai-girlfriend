"use strict";
const path = require("path");
const fs = require("fs");
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;
const out = path.resolve(__dirname, "..", "ci", "output", "uitest");
async function main() {
  fs.mkdirSync(out, { recursive: true });
  const mini = new MiniProgram(await Connection.create("ws://127.0.0.1:9420"));
  try {
    await mini.reLaunch("/pages/chat/chat");
    const page = await mini.currentPage();
    await page.waitFor(1200);
    await mini.screenshot({ path: path.join(out, "sheets-01-chat.png") });
    await page.callMethod("togglePlus");
    await page.waitFor(260);
    await mini.screenshot({ path: path.join(out, "sheets-02-plus.png") });
    await page.callMethod("toggleSmile");
    await page.waitFor(260);
    await mini.screenshot({ path: path.join(out, "sheets-03-smile.png") });
    await page.callMethod("onPlusRed");
    await page.waitFor(260);
    await mini.screenshot({ path: path.join(out, "sheets-04-red.png") });
    await page.callMethod("onTransferCancel");
    await page.waitFor(260);
    await page.callMethod("onPlusTransfer");
    await page.waitFor(260);
    await mini.screenshot({ path: path.join(out, "sheets-05-transfer.png") });
    console.log("SHEETS_SHOT_SUCCESS");
  } finally {
    if (mini.disconnect) await mini.disconnect();
  }
}
main().catch((e) => { console.error("SHEETS_SHOT_FAIL", e && e.message); process.exit(1); });
