// 未读堆锚定程序化验证（v1.552.0 配套）：走真链路——落库+saveLastSeen 后 reLaunch，
// onLoad 读库重排 id 装配，验锚定/贴底两态。测完还原原账本。
// 前置：IDE 已开、自动化端口 9420。运行：node test/chat-unread-anchor-verify.js
"use strict";

const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

async function main() {
  const conn = await Connection.create("ws://127.0.0.1:9420");
  const mp = new MiniProgram(conn);
  try {
    await mp.reLaunch("/pages/chat/chat");
    await mp.evaluate(function () {
      const orig = require("utils/store.js").loadHistory();
      wx.setStorageSync("aigf_verify_orig_hist", JSON.stringify(orig)); // 临时键跨 reLaunch 传递，测完删
      const now = Date.now();
      const fake = [
        { role: "user", content: "旧消息一", ts: now - 400000 },
        { role: "ai", content: "旧消息二", ts: now - 300000 },
        { role: "user", content: "旧消息三", ts: now - 200000 },
        { role: "ai", content: "离开期间她落的账一", ts: now - 100000 },
        { role: "ai", content: "离开期间她落的账二", ts: now - 50000 }
      ];
      const st = require("utils/store.js");
      st.saveHistory(fake);
      st.saveLastSeen(fake[2].ts); // 上次看到「旧消息三」，之后两条是她离开期间落的
    });
    const page = await mp.reLaunch("/pages/chat/chat");
    await page.waitFor(1200);
    const out1 = await mp.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      const rl = pg.data.renderList;
      const markAt = rl.findIndex(function (x) { return x.kind === "newmark"; });
      // 截图前把未读堆滚进视口中心态定格（scrollInto 已锚 m4，等渲染一拍）
      return new Promise(function (resolve) {
        setTimeout(function () {
          resolve(JSON.stringify({
            followOff: pg.data.follow === false,
            scrollAt: pg.data.scrollInto === "m4",
            linePlaced: markAt >= 0
          }));
        }, 400);
      });
    });
    await mp.screenshot({ path: "ci/output/uitest/chat-unread-anchor.png" });
    // 断言细节（截图后补）：分割线上贴旧消息三、下贴第一条新消息
    const out1b = await mp.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      const rl = pg.data.renderList;
      const markAt = rl.findIndex(function (x) { return x.kind === "newmark"; });
      const anchored = markAt >= 0 &&
        rl[markAt + 1] && rl[markAt + 1].kind === "msg" && rl[markAt + 1].msg.content === "离开期间她落的账一" &&
        rl[markAt - 1] && rl[markAt - 1].kind === "msg" && rl[markAt - 1].msg.content === "旧消息三"; // 紧贴他最后一条旧消息（间隔<5min 无时间条，>5min 时是时间条）
      return JSON.stringify({
        followOff: pg.data.follow === false,
        scrollAt: pg.data.scrollInto === "m4", // 第一条新消息（重排 id "m"+index+1）
        linePlaced: anchored
      });
    });
    // 反例：lastSeen 指向账尾（无未读堆）→贴底无行
    const anchored = await mp.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      const rl = pg.data.renderList;
      const markAt = rl.findIndex(function (x) { return x.kind === "newmark"; });
      return JSON.stringify({
        linePlaced: markAt >= 0 &&
          rl[markAt + 1] && rl[markAt + 1].kind === "msg" && rl[markAt + 1].msg.content === "离开期间她落的账一" &&
          rl[markAt - 1] && rl[markAt - 1].kind === "msg" && rl[markAt - 1].msg.content === "旧消息三"
      });
    });
    await mp.evaluate(function () {
      const st = require("utils/store.js");
      const hist = st.loadHistory();
      st.saveLastSeen(hist[hist.length - 1].ts);
    });
    const page2 = await mp.reLaunch("/pages/chat/chat");
    await page2.waitFor(1200);
    const out2 = await mp.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      return JSON.stringify({
        followOn: pg.data.follow === true,
        noLine: !pg.data.renderList.some(function (x) { return x.kind === "newmark"; })
      });
    });
    // 还原原账本+lastSeen，删临时键
    await mp.evaluate(function () {
      const st = require("utils/store.js");
      const orig = JSON.parse(wx.getStorageSync("aigf_verify_orig_hist") || "[]");
      st.saveHistory(orig);
      st.saveLastSeen(orig.length ? orig[orig.length - 1].ts : 0);
      wx.removeStorageSync("aigf_verify_orig_hist");
    });
    await mp.reLaunch("/pages/chat/chat");
    console.log("ANCHOR_VERIFY " + out1 + " " + out1b + " " + out2);
  } finally {
    if (mp && mp.disconnect) await mp.disconnect();
  }
}

main().catch((e) => {
  console.error("ANCHOR_VERIFY_FAIL", e && e.message);
  process.exit(1);
});
