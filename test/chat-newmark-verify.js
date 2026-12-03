// 以下是新消息装配程序化验证（v1.550.0 配套）：正例（她先说话→行插消息上方）+
// 反例（base 指尾无新消息→无行）。只动内存。前置：IDE 已开、端口 9420。
"use strict";

const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;

async function main() {
  const conn = await Connection.create("ws://127.0.0.1:9420");
  const mp = new MiniProgram(conn);
  try {
    const page = await mp.reLaunch("/pages/chat/chat");
    await page.waitFor(1500);
    const out = await mp.evaluate(function () {
      const pg = getCurrentPages()[getCurrentPages().length - 1];
      const hist = pg.messages;
      const seeded = hist.length === 0;
      if (seeded) {
        hist.push({ id: "shot_seed_u", role: "user", content: "我去忙一会。", ts: Date.now() - 3600000 });
      }
      const tailId = hist.length ? hist[hist.length - 1].id : "";
      hist.push({ id: "shot_ai_v", role: "ai", content: "回来啦？刚好有件事想跟你说。", ts: Date.now() });
      pg._newBase = { tailId: tailId, ts: Date.now() };
      pg.setMessages(hist, { follow: true });
      const rl = pg.data.renderList;
      const marks = [];
      for (let i = 0; i < rl.length; i++) {
        if (rl[i].kind === "newmark") {
          marks.push({
            at: i,
            prev: rl[i - 1] ? rl[i - 1].kind : null,
            next: rl[i + 1] ? rl[i + 1].kind : null,
            text: rl[i].text,
            time: rl[i].time
          });
        }
      }
      // 反例：base 指向尾（无新消息）重装应无行
      pg._newBase = { tailId: hist[hist.length - 1].id, ts: Date.now() };
      pg.setMessages(hist);
      const noNewNoLine = !pg.data.renderList.some(function (x) { return x.kind === "newmark"; });
      // 还原（种子条一并退掉，账本回到进页原样）
      hist.pop();
      if (seeded) hist.pop();
      pg._newBase = { tailId: hist.length ? hist[hist.length - 1].id : "", ts: Date.now() };
      pg.setMessages(hist);
      return JSON.stringify({ marks: marks, noNewNoLine: noNewNoLine, seeded: seeded });
    });
    console.log("VERIFY " + out);
  } finally {
    if (mp && mp.disconnect) await mp.disconnect();
  }
}

main().catch((e) => {
  console.error("VERIFY_FAIL", e && e.message);
  process.exit(1);
});
