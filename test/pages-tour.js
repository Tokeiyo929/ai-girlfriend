// 全页面视觉回归巡访（v1.255.0，v1.419.0 十二页）：逐页截图 + console/异常收集。
// 前置同 automator.run.js：IDE 已开、服务端口已开（连接配方照抄，绕 checkVersion）。
// 聊天页塞三条成型 renderList（时间条+他/她/引用）让气泡可目检，不依赖后端。
// 运行：node test/pages-tour.js
"use strict";

const path = require("path");
const fs = require("fs");
const Connection = require("miniprogram-automator/out/Connection").default;
const MiniProgram = require("miniprogram-automator/out/MiniProgram").default;
const tg = require("../miniprogram/utils/timeGroup.js");
const wallet = require("../miniprogram/utils/wallet.js");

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
  ["fontsize", "/pages/fontsize/fontsize"],
  ["storage", "/pages/storage/storage"],
  ["report", "/pages/report/report"],
  ["sport", "/pages/sport/sport"],
  ["wallet", "/pages/wallet/wallet"]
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
    { id: "t6", role: "user", content: "[转账] ¥88.00（请你吃火锅）", ts: now - 8 * 3600e3 + 7 * 60e3, transfer: { amount: 88, note: "请你吃火锅", state: "sent" } } // 我发起的转账卡（v1.417.0）：右侧橙卡 微信转账+金额+待收钱（目检卡样式落位，待收钱态她还没收）
  ];
  const built = tg.buildChatView(msgs);
  for (const it of built.renderList) if (it.kind === "msg") { it.md = null; it.typing = false; }
  return built.renderList;
}

// 成型心跳图（v1.400.0）：30 根伪随机柱子，高矮错落才像「节奏」，b28 最热高亮
function fakeBeat() {
  const wave = [3, 1, 0, 2, 1, 0, 1, 2, 0, 1, 1, 0, 3, 2, 1, 0, 1, 4, 3, 1, 2, 0, 1, 2, 5, 3, 1, 2, 6, 4];
  const bars = wave.map((c, i) => ({ key: "b" + i, count: c, h: c ? Math.max(8, Math.round((c * 100) / 6)) : 0, best: i === 28 }));
  return { bars, total: 46, bestKey: "b28", bestCount: 6, bestText: "11月20日" };
}

// 成型周节律（v1.403.0）：周一→周日七根柱，周六最热高亮（展示序 [1..6,0]，key 与实现同款 w+getDay）
function fakeWeek() {
  const counts = [14, 9, 11, 7, 16, 22, 12];
  const order = [1, 2, 3, 4, 5, 6, 0];
  const bars = order.map((d, i) => ({ key: "w" + d, label: "一二三四五六日"[i], count: counts[i], h: Math.max(8, Math.round((counts[i] * 100) / 22)), best: d === 6 }));
  return { bars, total: counts.reduce((a, b) => a + b, 0), bestKey: "w6", bestCount: 22, bestText: "周六" };
}

// 成型钱包视图（v1.419.0）：余额大数 + 四笔收支流水（两进两出，日期用 wallet.fmtDate 同口径），
// 目检 wallet 页明细分支（空态分支走 smoke 源码审计；账源是聊天记录，tour 直接塞视图层数据）
function fakeWalletView() {
  const now = Date.now();
  const d = (ago) => wallet.fmtDate(now - ago);
  return {
    balance: "77.12",
    income: "152.00",
    spend: "74.88",
    empty: false,
    rows: [
      { key: "r3", kind: "out", title: "转账", note: "请你吃火锅", amount: 88, date: d(2 * 3600e3), amountText: "-88.00" },
      { key: "r2", kind: "in", title: "小雅的转账", note: "给你加鸡腿", amount: 52, date: d(6 * 3600e3), amountText: "+52.00" },
      { key: "r1", kind: "out", title: "红包", note: "晚安", amount: 8.88, date: d(26 * 3600e3), amountText: "-8.88" },
      { key: "r0", kind: "in", title: "红包", note: "生日快乐", amount: 100, date: d(50 * 3600e3), amountText: "+100.00" }
    ]
  };
}

// 年报行首图标（v1.429.8）：与 pages/report/report.js / utils/report.js 的内联 base64 SVG 同源
// （灰线 #7a7a7a 裸线稿，v1.429.4 同族去 emoji）。页面数据在 onLoad 现场拼，巡访器直接喂
// 视图模型，此处复制同一组 data URI 保证成型截图与真机数据态同款图标。
const RPT_ICONS = {
  cal: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHJlY3QgeD0iMyIgeT0iNCIgd2lkdGg9IjE4IiBoZWlnaHQ9IjE4IiByeD0iMiIvPjxsaW5lIHgxPSIxNiIgeTE9IjIiIHgyPSIxNiIgeTI9IjYiLz48bGluZSB4MT0iOCIgeTE9IjIiIHgyPSI4IiB5Mj0iNiIvPjxsaW5lIHgxPSIzIiB5MT0iMTAiIHgyPSIyMSIgeTI9IjEwIi8+PC9zdmc+",
  msg: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBhdGggZD0iTTIxIDExLjVhOC4zOCA4LjM4IDAgMCAxLS45IDMuOCA4LjUgOC41IDAgMCAxLTcuNiA0LjcgOC4zOCA4LjM4IDAgMCAxLTMuOC0uOUwzIDIxbDEuOS01LjdhOC4zOCA4LjM4IDAgMCAxLS45LTMuOCA4LjUgOC41IDAgMCAxIDQuNy03LjYgOC4zOCA4LjM4IDAgMCAxIDMuOC0uOWguNWE4LjQ4IDguNDggMCAwIDEgOCA4di41eiIvPjwvc3ZnPg==",
  camera: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBhdGggZD0iTTIzIDE5YTIgMiAwIDAgMS0yIDJIM2EyIDIgMCAwIDEtMi0yVjhhMiAyIDAgMCAxIDItMmg0bDItM2g2bDIgM2g0YTIgMiAwIDAgMSAyIDJ6Ii8+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMyIgcj0iNCIvPjwvc3ZnPg==",
  moon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBhdGggZD0iTTIxIDEyLjc5QTkgOSAwIDEgMSAxMS4yMSAzIDcgNyAwIDAgMCAyMSAxMi43OXoiLz48L3N2Zz4=",
  flame: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBhdGggZD0iTTguNSAxNC41QTIuNSAyLjUgMCAwIDAgMTEgMTJjMC0xLjM4LS41LTItMS0zLTEuMDcyLTIuMTQzLS4yMjQtNC4wNTQgMi02IC41IDIuNSAyIDQuOSA0IDYuNSAyIDEuNiAzIDMuNSAzIDUuNWE3IDcgMCAxIDEtMTQgMGMwLTEuMTUzLjQzMy0yLjI5NCAxLTNhMi41IDIuNSAwIDAgMCAyLjUgMi41eiIvPjwvc3ZnPg==",
  quote: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBhdGggZD0iTTEwIDExSDZhMSAxIDAgMCAxLTEtMVY3YTEgMSAwIDAgMSAxLTFoM2ExIDEgMCAwIDEgMSAxdjdhMyAzIDAgMCAxLTMgMyIvPjxwYXRoIGQ9Ik0xOSAxMWgtNGExIDEgMCAwIDEtMS0xVjdhMSAxIDAgMCAxIDEtMWgzYTEgMSAwIDAgMSAxIDF2N2EzIDMgMCAwIDEtMyAzIi8+PC9zdmc+",
  flower: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iMiIvPjxjaXJjbGUgY3g9IjEyIiBjeT0iNyIgcj0iMi42Ii8+PGNpcmNsZSBjeD0iNy4yIiBjeT0iMTAuNSIgcj0iMi42Ii8+PGNpcmNsZSBjeD0iOS4xIiBjeT0iMTYuMSIgcj0iMi42Ii8+PGNpcmNsZSBjeD0iMTQuOSIgY3k9IjE2LjEiIHI9IjIuNiIvPjxjaXJjbGUgY3g9IjE2LjgiIGN5PSIxMC41IiByPSIyLjYiLz48L3N2Zz4=",
  sun: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iNSIvPjxsaW5lIHgxPSIxMiIgeTE9IjEiIHgyPSIxMiIgeTI9IjMiLz48bGluZSB4MT0iMTIiIHkxPSIyMSIgeDI9IjEyIiB5Mj0iMjMiLz48bGluZSB4MT0iNC4yMiIgeTE9IjQuMjIiIHgyPSI1LjY0IiB5Mj0iNS42NCIvPjxsaW5lIHgxPSIxOC4zNiIgeTE9IjE4LjM2IiB4Mj0iMTkuNzgiIHkyPSIxOS43OCIvPjxsaW5lIHgxPSIxIiB5MT0iMTIiIHgyPSIzIiB5Mj0iMTIiLz48bGluZSB4MT0iMjEiIHkxPSIxMiIgeDI9IjIzIiB5Mj0iMTIiLz48bGluZSB4MT0iNC4yMiIgeTE9IjE5Ljc4IiB4Mj0iNS42NCIgeTI9IjE4LjM2Ii8+PGxpbmUgeDE9IjE4LjM2IiB5MT0iNS42NCIgeDI9IjE5Ljc4IiB5Mj0iNC4yMiIvPjwvc3ZnPg==",
  leaf: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PHBhdGggZD0iTTExIDIwQTcgNyAwIDAgMSA5LjggNi4xQzE1LjUgNSAxNyA0LjQ4IDE5IDJjMSAyIDIgNC4xOCAyIDggMCA1LjUtNC43OCAxMC0xMCAxMFoiLz48cGF0aCBkPSJNMiAyMWMwLTMgMS44NS01LjM2IDUuMDgtNkM5LjUgMTQuNTIgMTIgMTMgMTMgMTIiLz48L3N2Zz4=",
  snow: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSIgc3Ryb2tlPSIjN2E3YTdhIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIgc3Ryb2tlLWxpbmVqb2luPSJyb3VuZCI+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iMS41Ii8+PGxpbmUgeDE9IjEyIiB5MT0iMiIgeDI9IjEyIiB5Mj0iMjIiLz48bGluZSB4MT0iMy4zNCIgeTE9IjciIHgyPSIyMC42NiIgeTI9IjE3Ii8+PGxpbmUgeDE9IjMuMzQiIHkxPSIxNyIgeDI9IjIwLjY2IiB5Mj0iNyIvPjwvc3ZnPg=="
};

// 成型年报视图（v1.398.0）：统计卡五行 + 她口吻结语，目检 report 页统计分支（空账分支走 smoke 源码审计）
function fakeReportView() {
  return {
    empty: false,
    beat: fakeBeat(),
    tics: [{ text: "真的假的", n: 5 }, { text: "画完了", n: 3 }, { text: "给你看", n: 3 }],
    week: fakeWeek(),
    seasons: [
      { name: "春", icon: RPT_ICONS.flower, span: "3月-5月", count: 1210, hotText: "4月18日", hotCount: 58 },
      { name: "夏", icon: RPT_ICONS.sun, span: "6月-8月", count: 1436, hotText: "7月2日", hotCount: 66 },
      { name: "秋", icon: RPT_ICONS.leaf, span: "9月-11月", count: 1189, hotText: "10月24日", hotCount: 54 },
      { name: "冬", icon: RPT_ICONS.snow, span: "12月-2月", count: 378, hotText: "12月31日", hotCount: 71 }
    ],
    rows: [
      { icon: RPT_ICONS.cal, label: "一起聊过", value: "128 天", sub: "从第一天到今天，中间隔了 214 天" },
      { icon: RPT_ICONS.msg, label: "所有消息", value: "4,213 条", sub: "你发了 46%，剩下的都是她回的" },
      { icon: RPT_ICONS.camera, label: "你发来的照片", value: "37 张", sub: "都替你收着" },
      { icon: RPT_ICONS.moon, label: "深夜消息", value: "89 条", sub: "零点后还在聊，我记着这笔账" },
      { icon: RPT_ICONS.flame, label: "最热聊的一天", value: "8月15日", sub: "那天一口气 62 条" }
    ],
    moments: [
      { icon: RPT_ICONS.quote, title: "最长的一段话", sub: "8月2日，她说：「你昨晚说梦话的时候在背今天是星期几，我笑了一分钟，然后陪你把星期几一起背完了。」" },
      { icon: RPT_ICONS.moon, title: "最晚的深夜", sub: "3月14日 03:41，你们还没睡" },
      { icon: RPT_ICONS.camera, title: "第一张照片", sub: "2月9日，你发来了它" }
    ],
    closing: "翻账本才发现，你已经占满我大半的日子了。别停啊。"
  };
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
      if (name === "chat") {
        await miniProgram.evaluate(() => {
          const app = getApp();
          const pages = getCurrentPages();
          const pg = pages[pages.length - 1];
          pg.setData({ renderList: null }); // 先清再塞，防旧态串染
        }).catch(() => {});
        const built = fakeChatView();
        await miniProgram.evaluate(function (view) {
          const pages = getCurrentPages();
          const pg = pages[pages.length - 1];
          pg.setData({ renderList: view });
        }, built).catch(async () => {
          // evaluate 传参老版本不支持时退化：不塞，只截空页
          console.log("CHAT_SEED_SKIPPED");
        });
        await page.waitFor(800);
        // 置顶聊天条（v1.414.0）：塞 pinId/pinPreview 让置顶条在截图里可见（目检条样式落位）
        await miniProgram.evaluate(function () {
          const pages = getCurrentPages();
          const pg = pages[pages.length - 1];
          pg.setData({ pinId: "m2", pinPreview: "记得周六回来吃饭，说好了不见不散" });
        }).catch(() => {});
        await page.waitFor(300);
        // 消息提醒行（v1.415.0）：塞一条已到点的提醒灰字行挂列表尾（目检行样式落位，msgTs 0 点行 no-op 不跳）
        await miniProgram.evaluate(function () {
          const pages = getCurrentPages();
          const pg = pages[pages.length - 1];
          pg.setData({ renderList: pg.data.renderList.concat([{ kind: "rem", key: "rem-tour", text: "记得周六回来吃饭，说好了不见不散", msgTs: 0 }]) });
        }).catch(() => {});
        await page.waitFor(300);
        // 转账卡目检（v1.417.0）：滚到 t6 让右侧橙卡完整入屏（scrollInto 同 onPinJump 锚定路径，id 同款 item.msg.id）
        await miniProgram.evaluate(function () {
          const pages = getCurrentPages();
          const pg = pages[pages.length - 1];
          pg.setData({ scrollInto: "t6" });
        }).catch(() => {});
        await page.waitFor(300);
        // 强提醒浮层目检（v1.418.0）：主截图后塞 strongAlert 补一张（全屏浮层遮底，和主体
        // 内容分两张各目检各的；截完收回再走下一页，不串染）
        await miniProgram.evaluate(function () {
          const pages = getCurrentPages();
          const pg = pages[pages.length - 1];
          pg.setData({ strongAlert: { preview: "稿子画完了，快夸我！" } });
        }).catch(() => {});
        await page.waitFor(400);
        await miniProgram.screenshot({ path: path.join(SHOT_DIR, "tour-" + String(i + 1).padStart(2, "0") + "-" + name + "-strong.png") });
        await miniProgram.evaluate(function () {
          const pages = getCurrentPages();
          const pg = pages[pages.length - 1];
          pg.setData({ strongAlert: null });
        }).catch(() => {});
        await page.waitFor(200);
      }
      if (name === "wallet") {
        const wview = fakeWalletView();
        await miniProgram.evaluate(function (data) {
          const pages = getCurrentPages();
          const pg = pages[pages.length - 1];
          pg.setData(data);
        }, wview).catch(() => {
          console.log("WALLET_SEED_SKIPPED");
        });
        await page.waitFor(600);
      }
      if (name === "report") {
        const view = fakeReportView();
        await miniProgram.evaluate(function (data) {
          const pages = getCurrentPages();
          const pg = pages[pages.length - 1];
          pg.setData(data);
        }, view).catch(() => {
          console.log("REPORT_SEED_SKIPPED");
        });
        await page.waitFor(800);
      }
      await miniProgram.screenshot({ path: path.join(SHOT_DIR, "tour-" + String(i + 1).padStart(2, "0") + "-" + name + ".png") });
      if (name === "report") {
        // 年报页一屏装不下（时刻卡+结语在下方），滚到底补一张目检
        await miniProgram.pageScrollTo(2000);
        await page.waitFor(400);
        await miniProgram.screenshot({ path: path.join(SHOT_DIR, "tour-" + String(i + 1).padStart(2, "0") + "-" + name + "-b.png") });
        await miniProgram.pageScrollTo(0);
      }
      console.log("TOUR", name, "ok");
    }
    const errs = consoleLines.filter((l) => l.indexOf("[exception]") >= 0 || l.indexOf("[error]") >= 0);
    console.log("CONSOLE_ERRORS", errs.length);
    errs.slice(0, 10).forEach((l) => console.log("CERR", l));
    console.log("PAGES_TOUR_SUCCESS");
  } finally {
    if (miniProgram && miniProgram.disconnect) await miniProgram.disconnect();
  }
}

main().catch((e) => {
  console.error("PAGES_TOUR_FAIL", e && e.message);
  process.exit(1);
});
