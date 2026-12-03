// 跳转落点高亮程序化验证（v1.551.0 配套）：flashMessage 生命周期——置位立即生效、
// 1.2s 自退、连点重置。flash 是 CSS 动画（qj.wxml/qj.wxss 钉保证挂接），这里只验状态。
// 前置：IDE 已开、自动化端口 9420。运行：node test/chat-jumpflash-verify.js
"use strict";

const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

async function main() {
  const conn = await Connection.create("ws://127.0.0.1:9420");
  const mp = new MiniProgram(conn);
  try {
    const page = await mp.reLaunch("/pages/chat/chat");
    await page.waitFor(1500);
    const out1 = await mp.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      if (pg.messages.length === 0) {
        pg.messages.push({ id: "jf_seed", role: "ai", content: "跳转高亮种子消息。", ts: Date.now() });
        pg.setMessages(pg.messages);
      }
      const m = pg.messages[pg.messages.length - 1];
      if (!m) return "NO_MSG";
      pg.flashMessage(m.id);
      return JSON.stringify({ flashNow: pg.data.flashId === m.id });
    });
    await page.waitFor(500);
    // 动画中间帧截图目检（绿光外圈在 0.5s 内最亮）
    await mp.screenshot({ path: "ci/output/uitest/chat-jumpflash.png" });
    const out2 = await mp.evaluate(function () {
      return new Promise(function (resolve) {
        setTimeout(function () {
          const pg = getCurrentPages()[getCurrentPages().length - 1];
          resolve(JSON.stringify({ flashCleared: pg.data.flashId === "" }));
        }, 900);
      });
    });
    const out3 = await mp.evaluate(function () {
      return new Promise(function (resolve) {
        const pg = getCurrentPages()[getCurrentPages().length - 1];
        if (pg.messages.length === 0) {
          pg.messages.push({ id: "jf_seed", role: "ai", content: "跳转高亮种子消息。", ts: Date.now() });
          pg.setMessages(pg.messages);
        }
        const m = pg.messages[pg.messages.length - 1];
        pg.flashMessage(m.id);
        setTimeout(function () {
          pg.flashMessage(m.id); // 连点重置：第二次置位后 1s 内应仍在闪
          setTimeout(function () {
            resolve(JSON.stringify({ flashStillOn: pg.data.flashId === m.id }));
          }, 900);
        }, 900);
      });
    });
    console.log("VERIFY " + out1 + " " + out2 + " " + out3);
  } finally {
    if (mp && mp.disconnect) await mp.disconnect();
  }
}

main().catch((e) => {
  console.error("VERIFY_FAIL", e && e.message);
  process.exit(1);
});
