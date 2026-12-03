// 以下是新消息目检（v1.550.0 配套 shot）：reLaunch 进聊天页，内存态构造「离开期间她先
// 说话」场景——快照尾锚指原账本尾，再 push 一条假 ai 消息重装配，灰字行应插在其上方。
// 只动内存不落库（假消息 id 前缀 shot_，重进即消）。前置同 pages-tour.js：IDE 已开、
// 自动化端口 9420 已开。运行：node test/chat-newmark-shot.js
"use strict";

const path = require("path");
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

const SHOT_DIR = path.resolve(__dirname, "..", "ci", "output", "uitest");

async function main() {
  const conn = await Connection.create("ws://127.0.0.1:9420");
  const miniProgram = new MiniProgram(conn);
  try {
    const page = await miniProgram.reLaunch("/pages/chat/chat");
    await page.waitFor(1500);
    await miniProgram.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      const hist = pg.messages;
      if (hist.length === 0) {
        hist.push({ id: "shot_seed_u", role: "user", content: "我去忙一会。", ts: Date.now() - 3600000 });
      }
      const tailId = hist.length ? hist[hist.length - 1].id : "";
      hist.push({
        id: "shot_ai_1",
        role: "ai",
        content: "回来啦？刚好有件事想跟你说。",
        ts: Date.now()
      });
      pg._newBase = { tailId: tailId, ts: Date.now() };
      pg.setMessages(hist, { follow: true });
    });
    await page.waitFor(800);
    await miniProgram.screenshot({ path: path.join(SHOT_DIR, "chat-newmark.png") });
    console.log("CHAT_NEWMARK_SHOT_SUCCESS");
  } finally {
    if (miniProgram && miniProgram.disconnect) await miniProgram.disconnect();
  }
}

main().catch((e) => {
  console.error("CHAT_NEWMARK_SHOT_FAIL", e && e.message);
  process.exit(1);
});
