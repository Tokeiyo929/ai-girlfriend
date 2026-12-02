// 全页面视觉回归巡访：逐页截图，记录 console 错误和异常。
// 前置同 automator.run.js：IDE 已开、服务端口已开（连接配方照抄，绕 checkVersion）。
// 聊天页塞三条成型 renderList（时间条+他/她/引用）让气泡可目检，不依赖后端。
// 运行：node test/pages-tour.js
"use strict";

const path = require("path");
const fs = require("fs");
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;
const tg = require("../miniprogram/utils/timeGroup.js");

const SHOT_DIR = path.resolve(__dirname, "..", "ci", "output", "uitest");
const PAGES = [
  ["chat", "/pages/chat/chat"],
  ["call", "/pages/call/call"],
  ["gallery", "/pages/gallery/gallery"],
  ["settings", "/pages/settings/settings"],
  ["profile", "/pages/profile/profile"],
  ["moments", "/pages/moments/moments"],
  ["search", "/pages/search/search"],
  ["favorites", "/pages/favorites/favorites"],
  ["meinfo", "/pages/meinfo/meinfo"] // 个人信息卡（v1.429.12，微信 我→头像 同构）
];

const consoleLines = [];
let currentPage = "boot"; // CERR 归属：console 事件是全局异步的，记录触达时刻正在巡访的页
function hookConsole(miniProgram) {
  const push = (tag) => (msg) => {
    const text = Array.isArray(msg && msg.args) ? msg.args.map((a) => typeof a === "object" ? JSON.stringify(a) : String(a)).join(" ") : String(msg);
    consoleLines.push("[" + tag + "@" + currentPage + "] " + text.slice(0, 300));
  };
  try {
    miniProgram.on("console", (msg) => {
      if (msg && (msg.type === "error" || msg.type === "warn")) push(msg.type)(msg);
    });
    miniProgram.on("exception", (msg) => push("exception")(msg));
  } catch (e) { /* 老版本无事件钩子则只截图 */ }
}

// 成型 renderList：时间条 + 他/她气泡 + 他带引用块（目检气泡/时间条/引用渲染，不碰后端）。
// 引用块双向目检（v1.407.0）：他引用她（t3 user 气泡）+ 她引用他（t4 AI 气泡 quote-chip 挂
// 他的原话摘录），点跳原文走同一条 onQuoteJump。
// v1.405.0：她的回复换成 56 字四句长文本，走真实 buildChatView 装配——截图里应看到
// 两条连发切片（33+23 字），第一条头像透明占位+行距收紧，第二条组尾恢复头像
function fakeChatView() {
  const now = Date.now();
  const msgs = [
    { id: "t1", role: "user", content: "早呀，昨晚睡得好吗", ts: now - 8 * 3600e3 },
    { id: "t2", role: "ai", content: "早呀！睡得还不错，就是梦到你半夜抢我被子，气得我半夜起来盖了三遍。你今天是不是又要赶工？先去吃早饭，别空腹画稿。", ts: now - 8 * 3600e3 + 60e3 },
    { id: "t3", role: "user", content: "对了，我下个月要去杭州出差，记得帮我留意那边的天气。", ts: now - 8 * 3600e3 + 4 * 60e3, quote: "你今天是不是又要赶工？", quoteId: "t2" }, // t2 后 3 分钟（<5min 阈值），全屏只一条时间条
    { id: "t4", role: "ai", content: "好，我盯着杭州那边的天气，降温提前跟你说，记得把厚外套翻出来。", ts: now - 8 * 3600e3 + 5 * 60e3, quote: "对了，我下个月要去杭州出差", quoteId: "t3" }, // 她引用他：AI 气泡顶出引用块
    { id: "t5", role: "ai", content: "[链接] 把光画对：侧光、逆光和伦勃朗光", ts: now - 8 * 3600e3 + 6 * 60e3, link: { title: "把光画对：侧光、逆光和伦勃朗光", from: "插画星球" } }, // 她转的链接卡（v1.416.0）：目检卡样式落位（tour 只截不点，浮层不展开）
  ];
  const built = tg.buildChatView(msgs);
  for (const it of built.renderList) if (it.kind === "msg") { it.md = null; it.typing = false; }
  return built.renderList;
}

async function main() {
  const conn = await Connection.create("ws://127.0.0.1:9420");
  const miniProgram = new MiniProgram(conn);
  hookConsole(miniProgram);
  try {
    for (let i = 0; i < PAGES.length; i += 1) {
      const [name, route] = PAGES[i];
      currentPage = name;
      const page = await miniProgram.reLaunch(route);
      await page.waitFor(1500);
      const activeRoute = await miniProgram.evaluate(() => {
        const pages = getCurrentPages();
        return pages[pages.length - 1].route;
      });
      if (activeRoute !== route.slice(1)) throw new Error("预期页面 " + route + "，实际页面 " + activeRoute);
      if (name === "chat") {
        await miniProgram.evaluate(function (view) {
          const pages = getCurrentPages();
          const pg = pages[pages.length - 1];
          pg.setData({ renderList: view });
        }, fakeChatView());
        await page.waitFor(800);
        // 置顶聊天条（v1.414.0）：塞 pinId/pinPreview 让置顶条在截图里可见（目检条样式落位）
        await miniProgram.evaluate(function () {
          const pages = getCurrentPages();
          const pg = pages[pages.length - 1];
          pg.setData({ pinId: "m2", pinPreview: "记得周六回来吃饭，说好了不见不散" });
        });
        await page.waitFor(300);
        // 消息提醒行（v1.415.0）：塞一条已到点的提醒灰字行挂列表尾（目检行样式落位，msgTs 0 点行 no-op 不跳）
        await miniProgram.evaluate(function () {
          const pages = getCurrentPages();
          const pg = pages[pages.length - 1];
          pg.setData({ renderList: pg.data.renderList.concat([{ kind: "rem", key: "rem-tour", text: "记得周六回来吃饭，说好了不见不散", msgTs: 0 }]) });
        });
        await page.waitFor(300);
      }
      await miniProgram.screenshot({ path: path.join(SHOT_DIR, "tour-" + String(i + 1).padStart(2, "0") + "-" + name + ".png") });
      console.log("TOUR", name, "ok");
    }
    const errs = consoleLines.filter((l) => l.startsWith("[exception@") || l.startsWith("[error@"));
    console.log("CONSOLE_ERRORS", errs.length);
    if (errs.length) throw new Error("页面巡访发现 " + errs.length + " 个异常");
    console.log("PAGES_TOUR_SUCCESS");
  } finally {
    if (miniProgram && miniProgram.disconnect) await miniProgram.disconnect();
  }
}

main().catch((e) => {
  console.error("PAGES_TOUR_FAIL", e && e.message);
  consoleLines.filter((l) => l.startsWith("[exception@") || l.startsWith("[error@")).slice(-10).forEach((l) => console.error("CERR", l));
  process.exit(1);
});
