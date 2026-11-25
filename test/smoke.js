// 冒烟测试：纯逻辑回归（Node 直接跑 `node test/smoke.js`）。
// 沿 photo-coach 约定：测试是项目代码，不入 Temp；wx 用最小 mock。
"use strict";

let pass = 0;
let fail = 0;

function eq(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) {
    pass += 1;
  } else {
    fail += 1;
    console.log(`FAIL ${name}\n  got:  ${JSON.stringify(got).slice(0, 220)}\n  want: ${JSON.stringify(want).slice(0, 220)}`);
  }
}

function ok(name, cond) {
  if (cond) {
    pass += 1;
  } else {
    fail += 1;
    console.log(`FAIL ${name}`);
  }
}

// 异步用例登记：收尾统一 await（曾经的写法在同步收尾里 process.exit，
// 排在后面await的断言全被丢弃——2026-11-25 v1.2.7 修此基建坑）
const asyncTests = [];

// ---- wx mock（必须在 require 模块前）----
const storage = {};
const fsmCalls = { unlinked: [] };
let requestHandler = null; // trending 用例的请求分发器；null = 网络全挂
global.wx = {
  getStorageSync: (k) => (k in storage ? storage[k] : ""),
  setStorageSync: (k, v) => { storage[k] = v; },
  removeStorageSync: (k) => { delete storage[k]; },
  env: { USER_DATA_PATH: "D:/u" },
  getFileSystemManager: () => ({
    readdir: ({ dirPath, success, fail }) => {
      if (dirPath === "D:/u/aigf_chat") success({ files: ["a.jpg", "b.jpg"] });
      else fail({});
    },
    unlink: ({ filePath }) => { fsmCalls.unlinked.push(filePath); }
  })
};

const { createUtf8Decoder } = require("../miniprogram/utils/utf8");
const memory = require("../miniprogram/utils/memory");
const { buildApiMessages } = require("../miniprogram/utils/chatPayload");
const config = require("../miniprogram/utils/config");
const store = require("../miniprogram/utils/store");

// ---- 1. utf8.js：多字节跨 chunk ----
(function testUtf8() {
  const s = "hi你好呀🌸今天好累aemotion📄末尾z";
  const bytes = Buffer.from(s, "utf8");
  for (const step of [1, 2, 3, 5, 7]) {
    const dec = createUtf8Decoder();
    let out = "";
    for (let i = 0; i < bytes.length; i += step) {
      const slice = bytes.slice(i, Math.min(i + step, bytes.length));
      out += dec(slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength));
    }
    eq(`utf8.step${step}`, out, s);
  }
  // SSE 事件跨 chunk（汉字切在 data 行中间）
  const dec = createUtf8Decoder();
  const l1 = Buffer.from('data: {"a":"小', "utf8");
  const l2 = Buffer.from('雅"}\ndata: [DONE]\n', "utf8");
  let o = dec(l1.buffer.slice(l1.byteOffset, l1.byteOffset + l1.byteLength));
  o += dec(l2.buffer.slice(l2.byteOffset, l2.byteOffset + l2.byteLength));
  eq("utf8.sse-cross", o, 'data: {"a":"小雅"}\ndata: [DONE]\n');
})();

// ---- 2. memory.js ----
(function testMemory() {
  const act = (l) => l.filter((x) => !x.until).map((x) => x.text);
  const tNow = new Date("2026-11-26T12:00:00").getTime();
  let list = memory.applyOps([{ text: "他在杭州做程序员" }], ["他叫小明", "他在杭州做程序员。", "他 在 杭州"], [], tNow);
  eq("mem.dedupe", act(list), ["他在杭州做程序员", "他叫小明"]);
  list = memory.applyOps(list, ["他喜欢猫"], ["他叫小明", "他叫小明（人挺有意思）"], tNow);
  eq("mem.del-active", act(list), ["他在杭州做程序员", "他喜欢猫"]);
  ok("mem.del-seal", list.some((x) => x.text === "他叫小明" && x.until === tNow)); // del=封存不删除
  list = memory.applyOps(list, [], ["程序员"], tNow); // 短词反向不误封
  eq("mem.no-false-del", act(list), ["他在杭州做程序员", "他喜欢猫"]);
  list = memory.applyOps(list, ["他搬到上海了"], ["他在杭州做程序员"], tNow);
  eq("mem.conflict-active", act(list), ["他喜欢猫", "他搬到上海了"]);
  eq("mem.conflict-seal", list.filter((x) => x.until).map((x) => x.text).join(","), "他在杭州做程序员,他叫小明"); // 封存保留原位
  // 旧账不算重复：他搬回杭州，同文事实以新时间戳重新生效
  const again = memory.applyOps(list, ["他在杭州做程序员"], [], tNow + 1000);
  ok("mem.readd", act(again).filter((x) => x === "他在杭州做程序员").length === 1 && again.filter((x) => x.text === "他在杭州做程序员").length === 2);
  // ---- 过去账本（v1.18.0）：del=封存，存过去账本不消失；他问「以前说过什么」她有底 ----
  delete storage.aigf_memory;
  delete storage.aigf_memory_past;
  memory.saveMemory(list); // mem.conflict 后的混合列表：2 现行 + 2 封存
  eq("mem.past-split-active", memory.loadMemory().map((x) => x.text), ["他喜欢猫", "他搬到上海了"]);
  eq("mem.past-split-past", memory.loadPast().map((x) => x.text), ["他在杭州做程序员", "他叫小明"]);
  ok("mem.past-until", memory.loadPast().length === 2 && memory.loadPast()[1].until === tNow);
  // 同文事实二次封存（搬回杭州又搬走）：文本+until 成对去重，两段旧账都留
  memory.saveMemory([{ text: "他在杭州做程序员", ts: tNow + 2000, until: tNow + 3000 }]);
  eq("mem.past-trail", memory.loadPast().map((x) => x.until).join(","), tNow + "," + tNow + "," + (tNow + 3000));
  const blkPast = memory.memoryBlock(memory.loadMemory(), "", memory.loadPast());
  ok("mem.block-past", blkPast.indexOf("他以前的事") >= 0 && blkPast.indexOf("为止") >= 0 && blkPast.indexOf("他在杭州做程序员") >= 0);
  ok("mem.block-past-not-now", blkPast.indexOf("已经过时了") >= 0);
  // 兼容旧调用：saveMemory 直接收字符串数组（settings.js 回写路径）不得冲掉过去账本
  memory.saveMemory(["他从北京来"]);
  eq("mem.save-strings", memory.loadMemory().map((x) => x.text), ["他从北京来"]);
  ok("mem.save-strings-past-keep", memory.loadPast().length === 3);
  // FIFO 保险丝
  const many = [];
  for (let i = 0; i < memory.PAST_CAP + 5; i += 1) many.push({ text: "旧账" + i, ts: i, until: i });
  memory.savePast(many);
  eq("mem.past-cap", memory.loadPast().length, memory.PAST_CAP);
  eq("mem.past-cap-fifo", memory.loadPast()[0].text, "旧账5");
  eq("mem.block-sealed-excluded", memory.memoryBlock([{ text: "他养了只猫", until: 1 }], "", []).indexOf("他养了只猫") >= 0, false);
  // 注入上限 PAST_INJECT：只带最近 N 段旧账
  const bigPast = [];
  for (let i = 0; i < memory.PAST_INJECT + 3; i += 1) bigPast.push({ text: "旧账第" + i + "条", until: i });
  const bigBlk = memory.memoryBlock([], "", bigPast);
  ok("mem.block-past-cap", bigBlk.indexOf("旧账第0条") < 0 && bigBlk.indexOf("旧账第2条") < 0 && bigBlk.indexOf("旧账第3条") >= 0 && bigBlk.indexOf("旧账第14条") >= 0);
  // ---- 重要级（v1.20.0 她的记忆有了轻重，GA poignancy 精神）：入库打分 + 满仓看轻重淘汰 ----
  const wList = memory.applyOps([], [{ text: "他对花生过敏", w: 5 }, "他喜欢猫", { text: "他今天想嗦粉", w: 1 }], [], tNow);
  eq("mem.w-object", wList.map((x) => x.w).join(","), "5,3,1"); // 字符串=默认档3，对象保留
  eq("mem.w-invalid", memory.applyOps([], [{ text: "甲", w: 9 }, { text: "乙", w: -2 }, { text: "丙", w: "4" }, { text: "丁", w: 5.4 }], [], tNow).map((x) => x.w).join(","), "3,3,4,5"); // 越界当默认档，不垃圾当核心
  delete storage.aigf_memory;
  const big = [{ text: "他对花生过敏", ts: 1, w: 5 }];
  for (let i = 0; i < memory.MAX_ITEMS; i += 1) big.push({ text: "琐事" + i, ts: 10 + i, w: 1 }); // 1 重要 + 120 琐事，满仓挤 1 条
  memory.saveMemory(big);
  const kept = memory.loadMemory();
  eq("mem.cap-evict", kept.length, memory.MAX_ITEMS);
  ok("mem.cap-keep-vip", kept.some((x) => x.text === "他对花生过敏" && x.w === 5)); // 重要事实不被琐事挤掉
  ok("mem.cap-evict-oldest", !kept.some((x) => x.text === "琐事0") && kept.some((x) => x.text === "琐事" + (memory.MAX_ITEMS - 1))); // 同分挤最旧
  eq("mem.cap-order", kept.map((x) => x.text).join(","), "他对花生过敏," + Array.from({ length: memory.MAX_ITEMS - 1 }, (_, i) => "琐事" + (i + 1)).join(",")); // 时间线不重排
  delete storage.aigf_memory;
  const sameW = [];
  for (let i = 0; i < memory.MAX_ITEMS + 2; i += 1) sameW.push({ text: "同分" + i, ts: i, w: 3 });
  memory.saveMemory(sameW);
  ok("mem.cap-tie-fifo", memory.loadMemory().length === memory.MAX_ITEMS && memory.loadMemory()[0].text === "同分2" && !memory.loadMemory().some((x) => x.text === "同分0" || x.text === "同分1"));
  // 整理改写说法不改分量：同文/包含匹配保留 w，合并取最高源，全新说法默认档
  const old2 = [{ text: "他对花生过敏", ts: tNow, w: 5 }, { text: "他喜欢猫", ts: tNow, w: 1 }, { text: "他养了只猫叫咪咪", ts: tNow, w: 4 }];
  const tidied2 = memory.applyTidy(old2, ["他对花生过敏挺严重的", "他喜欢猫，他养了只猫叫咪咪", "他最近在学吉他"]);
  eq("mem.tidy-w-keep", tidied2[0].w, 5);
  eq("mem.tidy-w-merge", tidied2[1].w, 4); // 合并条目包含两个旧源，取最高分 4（1 也命中）
  eq("mem.tidy-w-new", tidied2[2].w, 3);
  delete storage.aigf_memory;
  eq("mem.json", memory.parseOps('{"add":["a"],"del":[]}'), { add: ["a"], del: [] });
  eq("mem.json-fence", memory.parseOps("```json\n{\"add\":[],\"del\":[\"x\"]}\n```"), { add: [], del: ["x"] });
  eq("mem.json-noise", memory.parseOps('好的：{"add":["b"]} 完毕'), { add: ["b"], del: [] });
  eq("mem.json-bad", memory.parseOps("不是json"), null);
  const ts = new Date("2026-03-15").getTime();
  const block = memory.memoryBlock([{ text: "他养了只猫", ts }], "嘴硬心软");
  ok("mem.block-ts", block.indexOf("(2026-03) 他养了只猫") >= 0);
  ok("mem.block-profile", block.indexOf("嘴硬心软") >= 0 && block.indexOf("画像") >= 0);
  eq("mem.block-empty", memory.memoryBlock([], ""), "");
})();

// ---- 2b. memory.tidy 记忆整理 + chatFlow 做梦接线（v1.19.0 她做梦，Letta dreaming 精神）----
asyncTests.push(async function testTidy() {
  const memory = require("../miniprogram/utils/memory");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const now = new Date("2026-11-26T22:00:00").getTime();
  // parseTidy：抠 JSON 字符串数组，兼容围栏/废话；空数组/对象/非 JSON 一律 null
  eq("tidy.parse", memory.parseTidy('["他在杭州做程序员","他对花生过敏"]'), ["他在杭州做程序员", "他对花生过敏"]);
  eq("tidy.parse-fence", memory.parseTidy('```json\n["a"]\n```'), ["a"]);
  eq("tidy.parse-noise", memory.parseTidy('好的：["a"] 完毕'), ["a"]);
  eq("tidy.parse-empty", memory.parseTidy("[]"), null);
  eq("tidy.parse-object", memory.parseTidy('{"add":["a"]}'), null);
  eq("tidy.parse-bad", memory.parseTidy("不是json"), null);
  eq("tidy.parse-mixed", memory.parseTidy('["a", "", "b"]'), ["a", "b"]);
  // applyTidy：同文保留原记录时间（memoryBlock 的年代感），改写说法记当下
  const tOld = new Date("2026-03-15").getTime();
  const existing = [
    { id: "k1", text: "他在杭州做程序员", ts: tOld },
    { id: "k2", text: "他喜欢猫", ts: tOld },
    { id: "k3", text: "他养了只猫叫咪咪", ts: tOld },
    { id: "k4", text: "他对花生过敏", ts: tOld },
    { id: "k5", text: "他叫小明", ts: tOld },
    { id: "k6", text: "他月底去上海出差", ts: tOld }
  ];
  const applied = memory.applyTidy(
    existing,
    ["他在杭州做程序员", "他现在养猫", "他对花生过敏", "他叫小明", "他月底去上海出差"],
    now
  );
  eq("tidy.apply-len", applied.length, 5);
  eq("tidy.apply-ts-keep", applied[0].ts, tOld); // 同文保留原记录时间
  eq("tidy.apply-ts-new", applied[1].ts, now); // 合并改写的新说法记当下
  eq("tidy.apply-empty", memory.applyTidy(existing, []), null);
  eq("tidy.apply-shrink", memory.applyTidy(existing, ["只剩一条"]), null); // 6→1 大幅缩水保险丝
  ok("tidy.apply-small-ok", Array.isArray(memory.applyTidy([{ id: "k1", text: "a", ts: 1 }, { id: "k2", text: "b", ts: 2 }], ["a"])));
  // 编排接线：第 8 次提炼触发做梦——同一时刻发整理+画像两个请求，canned 应用落库
  delete storage[memory.MEMORY_KEY];
  const raw = [];
  wx.request = (opts) => raw.push(opts);
  const settings = { apiBase: "https://x", apiKey: "k", model: "m" };
  const hist = [
    { role: "user", content: "我跟你说个事", ts: now - 3600 * 1000 },
    { role: "ai", content: "你说", ts: now - 30 * 60 * 1000 }
  ];
  const pr = chatFlow.consolidateRound(settings, hist, 0, 7, now);
  ok("tidy.prompt-w", raw[0].data.messages[0].content.indexOf("重要级") >= 0 && raw[0].data.messages[0].content.indexOf("\"w\":3") >= 0); // v1.20.0 入库打分指令
  raw[0].success({ data: { choices: [{ message: { content: "{\"add\":[{\"text\":\"他下周三体检\",\"w\":4}],\"del\":[]}" } }] } });
  const r = await pr;
  eq("tidy.cf-counters", [r.llmAppraiseCount, r.consolidateCount], [1, 8]);
  ok("tidy.cf-fires", raw.length === 3 && raw[1].data.messages[0].content.indexOf("画像") >= 0 && raw[2].data.messages[0].content.indexOf("整理") >= 0);
  raw[1].success({ data: { choices: [{ message: { content: "他是个细致的人" } }] } });
  raw[2].success({ data: { choices: [{ message: { content: '["他下周三体检"]' } }] } });
  await new Promise((res) => setTimeout(res, 0)); // 等 .then 链跑完
  ok("tidy.cf-tidied", memory.loadMemory().length === 1 && memory.loadMemory()[0].text === "他下周三体检" && memory.loadMemory()[0].w === 4); // 对象 add 全链路，整理后分量保留
  ok("tidy.cf-profile", memory.loadProfile() === "他是个细致的人");
  // 整理失败静默：账本保持原样，画像照常更新（两件事互不拖累）
  const pr2 = chatFlow.consolidateRound(settings, hist, 1, 7, now);
  // 第 2 轮再带一条 add（ops 全空的轮次提前 return，不触发做梦——这是节流语义），
  // 做梦分支里画像成功、整理请求失败：新记的事实留在账本，旧的也不动
  raw[3].success({ data: { choices: [{ message: { content: "{\"add\":[\"他周五要体检复查\"],\"del\":[]}" } }] } });
  await pr2;
  ok("tidy.cf-fail-fires", raw.length === 6);
  raw[4].success({ data: { choices: [{ message: { content: "更新画像" } }] } });
  raw[5].fail({ errMsg: "request:fail" });
  await new Promise((res) => setTimeout(res, 0));
  const mem2 = memory.loadMemory();
  ok("tidy.cf-fail-keep", mem2.length === 2 && mem2[0].text === "他下周三体检" && mem2[1].text === "他周五要体检复查");
  ok("tidy.cf-fail-profile-ok", memory.loadProfile() === "更新画像");
  delete wx.request;
  delete storage[memory.MEMORY_KEY];
  delete storage.aigf_user_profile;
});

// ---- 3. chatPayload.js ----
asyncTests.push(async function testPayload() {
  const reads = { a: "AAA", b: "" };
  const out1 = await buildApiMessages(
    [
      { role: "user", imgPath: "a", content: "" },
      { role: "ai", content: "好看呀" },
      { role: "user", imgPath: "b", content: "" },
      { role: "user", content: "今天也在" }
    ],
    async (p) => reads[p],
    3
  );
  eq("pl.len", out1.length, 4);
  eq("pl.photo-url", out1[0].content[1].image_url.url, "data:image/jpeg;base64,AAA");
  eq("pl.photo-text", out1[0].content[0].text, "（发了一张照片给你看）");
  eq("pl.ai", out1[1], { role: "assistant", content: "好看呀" });
  eq("pl.read-fail", out1[2].content, "（发了一张照片，但没加载出来）");
  eq("pl.text", out1[3], { role: "user", content: "今天也在" });

  const out2 = await buildApiMessages(
    [
      { role: "user", imgPath: "p1", content: "最早" },
      { role: "user", imgPath: "a", content: "中间" },
      { role: "user", imgPath: "p3", content: "" }
    ],
    async (p) => reads[p] || "X",
    2
  );
  eq("pl.quota-keep-caption", out2[0].content, "最早"); // 超配额有 caption 保 caption
  ok("pl.quota-photo", Array.isArray(out2[1].content));
  eq("pl.newest", out2[2].content[0].text, "（发了一张照片给你看）"); // 空caption统一占位文案

  const out2b = await buildApiMessages(
    [
      { role: "user", imgPath: "p1", content: "" },
      { role: "user", imgPath: "a", content: "" },
      { role: "user", imgPath: "p3", content: "" }
    ],
    async (p) => reads[p] || "X",
    2
  );
  eq("pl.quota-no-caption", out2b[0].content, "[照片]"); // 超配额无 caption 才占位

  // 拍一拍等系统事件行（role 非 user/ai）不进 LLM 消息数组（v1.8.1），
  // 照片配额也只数 user 的图（pat 行无图不受影响）
  const outPat = await buildApiMessages(
    [
      { role: "user", content: "在吗" },
      { role: "pat", content: "你拍了拍『小雅』" },
      { role: "ai", content: "嗯？" },
      { role: "user", imgPath: "a", content: "" }
    ],
    async (p) => reads[p] || "X",
    3
  );
  eq("pl.pat-len", outPat.length, 3);
  eq("pl.pat-order", outPat.map((m) => m.role), ["user", "assistant", "user"]);
  ok("pl.pat-photo", Array.isArray(outPat[2].content)); // user 图仍进配额

  const out3 = await buildApiMessages([{ role: "user", content: "hi" }], null, 3);
  eq("pl.textonly", out3, [{ role: "user", content: "hi" }]);
});

// ---- 4. config.js：接口三元组强制内置值 + 用户可调项保留 ----
(function testConfig() {
  storage.aigf_settings = { apiKey: "", apiBase: "https://old.example.com", model: "old-model", temperature: 0.5 };
  const s = config.loadSettings();
  eq("cfg.model-forced", s.model, config.DEFAULTS.model);
  eq("cfg.base-forced", s.apiBase, config.DEFAULTS.apiBase);
  eq("cfg.key-forced", s.apiKey, config.DEFAULTS.apiKey);
  eq("cfg.saved-temp-kept", s.temperature, 0.5);
  eq("cfg.effort-default", config.DEFAULTS.effort, "high");
  storage.aigf_settings = { effort: "low" };
  eq("cfg.effort-saved", config.loadSettings().effort, "low"); // 偏好可调，storage 赢
})();

// ---- 5. store.js：历史过滤/截断 + 相册 roundtrip ----
(function testStore() {
  store.saveHistory([
    { role: "user", content: "在吗" },
    { role: "ai", content: "" },          // 空占位不进账本
    { role: "ai", content: "呜……", failed: true }, // 失败不进账本
    { role: "ai", content: "嗯" }
  ]);
  const h = store.loadHistory();
  eq("store.history-filter", h.map((m) => m.content), ["在吗", "嗯"]);

  const many = [];
  for (let i = 0; i < 520; i += 1) many.push({ role: "user", content: "m" + i });
  store.saveHistory(many);
  ok("store.history-cap", store.loadHistory().length <= 500);

  store.saveGallery(["p1", "p2"]);
  eq("store.gallery", store.loadGallery(), ["p1", "p2"]);
})();

// ---- 6. exporter.js：Markdown 导出 ----
(function testExporter() {
  const { buildChatMarkdown, fmtTime } = require("../miniprogram/utils/exporter");
  const now = new Date("2026-11-25T08:05:00").getTime();
  eq(
    "exp.time",
    fmtTime(new Date("2026-03-05T09:08:00").getTime()),
    "2026-03-05 09:08"
  );
  eq("exp.time-empty", fmtTime(0), "");
  const md = buildChatMarkdown(
    [
      { role: "user", content: "在吗", ts: new Date("2026-11-25T08:00:00").getTime() },
      { role: "ai", content: "来啦～" },
      { role: "user", imgPath: "x", content: "看这只猫", ts: now }
    ],
    now
  );
  ok("exp.header", md.indexOf("# 和小雅的聊天记录") >= 0);
  ok("exp.user-ts", md.indexOf("**我** (2026-11-25 08:00)") >= 0);
  ok("exp.ai-no-ts", md.indexOf("**小雅**\n来啦～") >= 0);
  ok("exp.photo", md.indexOf("看这只猫（附照片）") >= 0);
  ok("exp.empty", buildChatMarkdown([], now).indexOf("导出时间") >= 0);
})();

// ---- 7. timeGroup.js：时间条规则 ----
(function testTimeGroup() {
  const { buildChatView, label } = require("../miniprogram/utils/timeGroup");
  const now = new Date("2026-11-25T22:00:00").getTime();
  const t = (s) => new Date(s).getTime();
  eq("tg.today", label(t("2026-11-25T09:05:00"), now), "09:05");
  eq("tg.yesterday", label(t("2026-11-24T23:50:00"), now), "昨天 23:50");
  eq("tg.thisyear", label(t("2026-03-05T08:00:00"), now), "3月5日 08:00");
  eq("tg.lastyear", label(t("2025-03-05T08:00:00"), now), "2025年3月5日 08:00");
  const v1 = buildChatView(
    [
      { id: "a", content: "1", ts: t("2026-11-25T21:00:00") },
      { id: "b", content: "2", ts: t("2026-11-25T21:05:00") },
      { id: "c", content: "3", ts: t("2026-11-25T21:10:31") }
    ],
    now
  );
  eq("tg.gap", v1.renderList.map((x) => x.kind), ["time", "msg", "msg", "time", "msg"]);
  eq("tg.idx", v1.indexById, { a: 1, b: 2, c: 4 });
  const v2 = buildChatView(
    [
      { id: "a", content: "1", ts: t("2026-11-24T23:58:00") },
      { id: "b", content: "2", ts: t("2026-11-25T00:02:00") }
    ],
    now
  );
  eq("tg.crossday", v2.renderList.map((x) => x.kind), ["time", "msg", "msg"]);
  const v3 = buildChatView([{ id: "a", content: "1" }, { id: "b", content: "2", ts: now }], now);
  eq("tg.no-ts", v3.renderList.map((x) => x.kind), ["time", "msg", "time", "msg"]);
  eq("tg.earlier", v3.renderList[0].label, "更早");
  // 拍一拍系统行（v1.8.1）：kind:"pat" 与 msg 分流，indexById 照常可寻
  const v4 = buildChatView(
    [
      { id: "a", role: "user", content: "在吗", ts: now },
      { id: "p", role: "pat", content: "你拍了拍『小雅』", ts: now },
      { id: "b", role: "ai", content: "嗯？", ts: now }
    ],
    now
  );
  eq("tg.pat-kinds", v4.renderList.map((x) => x.kind), ["time", "msg", "pat", "msg"]);
  eq("tg.pat-text", v4.renderList[2].msg.content, "你拍了拍『小雅』");
  eq("tg.pat-idx", v4.indexById.b, 3);
  // 时间感知块（注入 system prompt）
  const { nowBlock } = require("../miniprogram/utils/timeGroup");
  const nb = nowBlock(new Date("2026-11-25T23:14:00"));
  ok("tg.nowblock.date", nb.indexOf("2026年11月25日") >= 0);
  ok("tg.nowblock.time", nb.indexOf("23:14") >= 0);
  ok("tg.nowblock.week", nb.indexOf("周") >= 0);
  ok("tg.nowblock.leading", nb.indexOf("\n\n【当前时间】") === 0);
  ok("tg.nowblock.default", nowBlock().indexOf("【当前时间】") >= 0);
  // 隔时先开口判定
  const { shouldGreet } = require("../miniprogram/utils/timeGroup");
  eq("tg.greet.null", shouldGreet(0, now), null);
  eq("tg.greet.recent", shouldGreet(now - 3 * 3600 * 1000, now), null);
  eq("tg.greet.boundary", shouldGreet(now - 4 * 3600 * 1000, now), { hours: 4 });
  eq("tg.greet.long", shouldGreet(now - 26 * 3600 * 1000, now), { hours: 26 });
})();

// ---- 8. backup.js：roundtrip + 校验 ----
(function testBackup() {
  const { buildBackup, parseBackup } = require("../miniprogram/utils/backup");
  const json = buildBackup(
    "他嘴硬心软",
    [{ text: "他养了只猫", ts: 123 }, { text: "他在杭州", ts: 456 }],
    { personaName: "小雅", personaPrompt: "p", temperature: 0.7, contextLimit: 30, apiBase: "x", apiKey: "k" }
  );
  const parsed = parseBackup(json);
  ok("bk.roundtrip", !!parsed);
  eq("bk.profile", parsed.profile, "他嘴硬心软");
  eq("bk.memory", parsed.memory.map((m) => m.text), ["他养了只猫", "他在杭州"]);
  eq("bk.temp", parsed.settings.temperature, 0.7);
  // 安全：密钥/接口绝不进备份
  ok("bk.no-secret", json.indexOf("sk-") < 0 && json.indexOf("apiBase") < 0);
  eq("bk.bad", parseBackup("不是json"), null);
  eq("bad.no-app", parseBackup('{"version":1,"memory":[]}'), null);
  const partial = parseBackup('{"app":"ai-girlfriend","version":1,"memory":["a",{"text":"b"}]}');
  eq("bk.str-memory", partial.memory.map((m) => m.text), ["a", "b"]);
  eq("bk.empty-profile", partial.profile, "");
})();

// ---- 9. cleanup.js：孤儿文件对账 ----
asyncTests.push(async function testCleanup() {
  const { cleanDir } = require("../miniprogram/utils/cleanup");
  const n1 = await cleanDir("D:/u/aigf_chat", new Set(["D:/u/aigf_chat/b.jpg"]));
  eq("clp.orphans", n1, 1);
  eq("clp.unlinked", fsmCalls.unlinked, ["D:/u/aigf_chat/a.jpg"]);
  const n2 = await cleanDir("D:/u/nothing", new Set());
  eq("clp.missing-dir", n2, 0);
});

// ---- 10. mood.js：情绪状态地基 ----
(function testMood() {
  const mood = require("../miniprogram/utils/mood");
  const H = 3600 * 1000;

  // 默认态 = 基线
  const d = mood.defaultMood(1000);
  eq("mood.default", [d.valence, d.energy, d.closeness], [mood.BASELINE.valence, mood.BASELINE.energy, mood.BASELINE.closeness]);
  eq("mood.default-events", d.events, []);

  // 衰减：高于基线 6h 后约减半（正向半衰期），不 overshoot 基线
  const above = mood.applyDelta(d, { dv: 0.4 }, 2000, { why: "被夸", src: "rule" });
  ok("mood.delta-applied", above.valence > mood.BASELINE.valence);
  ok("mood.delta-capped", mood.applyDelta(d, { dv: 5 }, 2000).valence <= mood.BASELINE.valence + mood.CAP.dv + 1e-9);
  ok("mood.event-logged", above.events.length === 1 && above.events[0].why === "被夸");
  const decayed = mood.decayMood(above, 2000 + 6 * H);
  const off0 = above.valence - mood.BASELINE.valence;
  const off1 = decayed.valence - mood.BASELINE.valence;
  ok("mood.decay-half", Math.abs(off1 - off0 / 2) < 1e-9);
  ok("mood.decay-no-overshoot", off1 > 0);

  // 负向半衰期更长：同样 6h，低于基线的恢复 < 一半路程
  const below = mood.applyDelta(d, { dv: -0.4 }, 2000, { why: "被怼" });
  const back = mood.decayMood(below, 2000 + 6 * H);
  const offB0 = mood.BASELINE.valence - below.valence;
  const offB1 = mood.BASELINE.valence - back.valence;
  ok("mood.neg-slower", Math.abs(offB1 - offB0 / 2) > 1e-9);
  ok("mood.neg-partial", offB1 < offB0);

  // 能量/亲密度也在衰减链上；closeness 半衰期同正向（v1.2.9 前不动它，基线处不动）
  const mixed = mood.applyDelta(d, { de: 0.3, dc: 1 }, 2000);
  const m2 = mood.decayMood(mixed, 2000 + 5 * H);
  ok("mood.energy-decay", mixed.energy - m2.energy > 0.1 && m2.energy > mood.BASELINE.energy);

  // 超长间隔直接回基线（7 天封顶）
  const far = mood.decayMood(above, 2000 + 30 * 24 * H);
  ok("mood.decay-cap", Math.abs(far.valence - mood.BASELINE.valence) < 1e-6);

  // applyDelta 自带衰减（时间账不乱）：8h 前被夸，现在被怼，先衰减再叠加
  const seq = mood.applyDelta(above, { dv: -0.1 }, 2000 + 8 * H);
  ok("mood.seq-decay-first", seq.valence < above.valence);

  // 持久化 roundtrip + 脏数据兜底
  mood.saveMood(above);
  eq("mood.roundtrip", mood.loadMood(3000).valence, above.valence);
  storage[mood.MOOD_KEY] = "垃圾";
  eq("mood.dirty", mood.loadMood(3000).valence, mood.BASELINE.valence);
  storage[mood.MOOD_KEY] = { valence: 99, energy: -3, closeness: "x", events: "no" };
  const cleaned = mood.loadMood(3000);
  ok("mood.dirty-clamp", cleaned.valence <= 1 && cleaned.energy >= 0 && cleaned.closeness === 0 && cleaned.events.length === 0);
  storage[mood.MOOD_KEY] = above; // 留个正常态给后面用例

  // refreshMood：load+decay+save 一体
  const r = mood.refreshMood(2000 + 12 * H);
  ok("mood.refresh", r.updatedAt === 2000 + 12 * H);
  mood.resetMood();
  eq("mood.reset", mood.loadMood(3000).valence, mood.BASELINE.valence);
})();

// ---- 11. mood.js：规则评估器（有原因的情绪）----
(function testAppraise() {
  const mood = require("../miniprogram/utils/mood");
  const a = (s) => mood.appraiseMessage(s);

  // 无信号
  eq("apr.none", a("今天天气不错"), null);
  eq("apr.empty", a(""), null);

  // 人称区分：我烦=倾诉（小幅负+亲密升），你烦=怼她（大幅负）
  const vent = a("我好烦啊 烦死了");
  ok("apr.vent", vent && vent.dv < 0 && vent.de < 0 && vent.dc > 0);
  const mad = a("你好烦 别烦我");
  ok("apr.mad", mad && mad.dv <= -0.25 && mad.dc < 0);
  ok("apr.mad-worse", mad.dv < vent.dv);

  // 甜言/夸她/道歉/好消息/撩她
  ok("apr.sweet", a("宝贝我想你了").dv > 0.1);
  ok("apr.praise", a("你今天也好好看").dv > 0.15);
  ok("apr.sorry", a("对不起，是我不好").dv > 0);
  ok("apr.goodnews", a("哈哈哈哈搞定了").dv > 0);
  ok("apr.flirt", a("想你了 想要抱抱").dv > 0 && a("想你了 想要抱抱").de > 0);

  // 敷衍：单字冷回复
  const cold = a("哦");
  ok("apr.cold", cold && cold.dv < 0 && cold.de < 0);
  ok("apr.cold2", a("嗯嗯").dv < 0);
  ok("apr.warm-ok", a("好呀好呀") === null); // 「好呀」不是敷衍（不命中单字规则）

  // 叠加：甜言+夸她同句，dv 之和超单条上限时由 applyDelta 兜底
  const combo = a("宝贝你真好看 我想你了");
  ok("apr.combo-multi", combo.why.indexOf("；") >= 0);
  const after = mood.applyDelta(mood.defaultMood(0), combo, 1000, combo);
  ok("apr.combo-capped", after.valence <= mood.BASELINE.valence + mood.CAP.dv + 1e-9);

  // 事件账本：why 记录的是组合原因
  ok("apr.event-why", after.events.length === 1 && after.events[0].why.indexOf("他的甜言蜜语") >= 0);
})();

// ---- 12. mood.js：自主漂移（昼夜节律+随机波动，无缘由）----
(function testDrift() {
  const mood = require("../miniprogram/utils/mood");
  const H = 3600 * 1000;
  const at = (s) => new Date(s).getTime();
  const rngHalf = () => 0.5; // 随机波动恰好为 0
  const rngHigh = () => 1; // 随机波动最大正向

  // 深夜 1 点 tick：能量很快被拉向 0.18（保底 10% + 无间隔时间拉力）
  const base = mood.defaultMood(at("2026-11-25T01:00:00"));
  base.updatedAt = at("2026-11-25T01:00:00");
  const night = mood.driftTick(base, at("2026-11-25T01:00:00"), rngHalf);
  ok("drift.night-energy-down", night.energy < base.energy - 0.03);
  ok("drift.night-valence-down", night.valence < base.valence);
  ok("drift.no-event", night.events.length === 0); // 无缘由不记账

  // 晚上 21 点：能量目标 0.72 > 基线，能量被拉高
  const day = mood.defaultMood(at("2026-11-25T21:00:00"));
  day.updatedAt = at("2026-11-25T21:00:00");
  const evening = mood.driftTick(day, at("2026-11-25T21:00:00"), rngHalf);
  ok("drift.evening-energy-up", evening.energy > day.energy);

  // 长间隔：隔夜 8h 回来，能量直接落到时段目标附近（时间拉力趋近 1）
  const gone = mood.driftTick(day, at("2026-11-26T09:00:00"), rngHalf);
  ok("drift.overnight", Math.abs(gone.energy - 0.62) < 0.05 && Math.abs(gone.valence - mood.BASELINE.valence) < 0.02);

  // 随机波动有界且生效：rng 恒 1 时 valence 上偏
  const lucky = mood.driftTick(day, at("2026-11-25T21:00:00"), rngHigh);
  ok("drift.random-up", lucky.valence > evening.valence);

  // refreshMood 全链路：衰减+漂移+落库
  storage[mood.MOOD_KEY] = day;
  const r = mood.refreshMood(at("2026-11-26T03:00:00"), rngHalf);
  ok("drift.refresh-night", r.energy < 0.4);
  mood.resetMood();
})();

// ---- 13. mood.js：心情档位与表达注入 ----
(function testTier() {
  const mood = require("../miniprogram/utils/mood");
  const t = (v, e) => mood.moodTier({ valence: v, energy: e == null ? 0.6 : e });
  const at = (s) => new Date(s).getTime();

  eq("tier.happy", t(0.8).key, "happy");
  eq("tier.good", t(0.3).key, "good");
  eq("tier.flat", t(0).key, "flat");
  eq("tier.low", t(-0.3).key, "low");
  eq("tier.upset", t(-0.8).key, "upset");
  eq("tier.boundary", t(0.5).key, "happy");
  eq("tier.missing-m", mood.moodTier(null).key, "flat");

  // 平淡不注入；其他档注入状态与表达规则
  eq("block.flat", mood.moodBlock({ valence: 0, energy: 0.6 }), "");
  eq("block.null", mood.moodBlock(null), "");
  const low = mood.moodBlock({ valence: -0.3, energy: 0.4, updatedAt: at("2026-11-25T21:00:00") });
  ok("block.low", low.indexOf("有点低落") >= 0 && low.indexOf("句子更短") >= 0);
  ok("block.low-no-energy-word", low.indexOf("有点累") < 0); // energy 0.4 处于中间带，不加体感
  const tired = mood.moodBlock({ valence: -0.3, energy: 0.2 });
  ok("block.tired", tired.indexOf("人有点累") >= 0);
  const upset = mood.moodBlock({ valence: -0.7, energy: 0.6 });
  ok("block.upset", upset.indexOf("带刺") >= 0 && upset.indexOf("别立刻当没事") >= 0);
  const good = mood.moodBlock({ valence: 0.3, energy: 0.6 });
  ok("block.good", good.indexOf("心情不错") >= 0 && good.indexOf("立场") >= 0); // 心情好也不许迎合
})();

// ---- 14. mood.js：被冷落（缺席分档+晾着的问题+先开口语气）----
(function testAbsence() {
  const mood = require("../miniprogram/utils/mood");
  const H = 3600 * 1000;
  const D = 24 * H;

  eq("abs.none", mood.absenceDelta(2 * H, false), null);
  eq("abs.short", mood.absenceDelta(5 * H, false), null); // <12h 且未晾着：轻
  ok("abs.short-pending", mood.absenceDelta(5 * H, true).dv < -0.05);
  ok("abs.overnight", mood.absenceDelta(20 * H, false).dv <= -0.12);
  ok("abs.overnight-pending", mood.absenceDelta(20 * H, true).dv <= -0.2);
  ok("abs.days", mood.absenceDelta(3 * D, false).dc < 0); // 几天：亲密也掉
  ok("abs.week", mood.absenceDelta(9 * D, false).dc <= -1); // 一周+：生分
  ok("abs.monotone", mood.absenceDelta(3 * D, true).dv < mood.absenceDelta(20 * H, true).dv);

  // 晾着的问题：最后一条是她带问号的消息
  ok("pq.yes", mood.pendingQuestion([{ role: "user", content: "hi" }, { role: "ai", content: "那你到底去哪了？" }]));
  ok("pq.no-question", !mood.pendingQuestion([{ role: "ai", content: "好呀" }]));
  ok("pq.user-last", !mood.pendingQuestion([{ role: "ai", content: "去哪了？" }, { role: "user", content: "在忙" }]));
  ok("pq.empty", !mood.pendingQuestion([]));

  // 先开口语气：有情绪带刺 / 低落淡 / 开心轻快 / 默认保留原版话术
  const at = (s) => new Date(s).getTime();
  ok("gt.upset", mood.greetTone({ valence: -0.7, energy: 0.6 }, 5).indexOf("带刺") >= 0);
  ok("gt.low", mood.greetTone({ valence: -0.3, energy: 0.5 }, 5).indexOf("别强行热情") >= 0);
  ok("gt.low-days", mood.greetTone({ valence: -0.3, energy: 0.5 }, 72).indexOf("才出现") >= 0);
  ok("gt.happy", mood.greetTone({ valence: 0.6, energy: 0.7 }, 5).indexOf("轻快") >= 0);
  ok("gt.flat-default", mood.greetTone({ valence: 0, energy: 0.6 }, 5).indexOf("你一直都在") >= 0);
  ok("gt.no-paren", mood.greetTone({ valence: 0, energy: 0.6 }, 5).indexOf("（") < 0); // 外层括号由调用方包
})();

// ---- 15. mood.js：情绪惯性（滚动限幅+档位滞回）----
(function testInertia() {
  const mood = require("../miniprogram/utils/mood");
  const H = 3600 * 1000;

  // 连环夸：1 小时内同向累计封顶 RATE.dv
  let m = mood.defaultMood(1000);
  m = mood.applyDelta(m, { dv: 0.35 }, 2000, { why: "夸1" });
  m = mood.applyDelta(m, { dv: 0.35 }, 3000, { why: "夸2" });
  m = mood.applyDelta(m, { dv: 0.35 }, 4000, { why: "夸3" });
  const sum = m.events.slice(-3).reduce((s, e) => s + e.dv, 0);
  ok("inr.rate-capped", Math.abs(sum - mood.RATE.dv) < 1e-9);

  // 过了 1 小时限幅重置（旧事件不计入）
  m = mood.applyDelta(m, { dv: 0.35 }, 2000 + H + 1, { why: "隔小时再夸" });
  ok("inr.rate-reset", m.events[m.events.length - 1].dv > 0.3);

  // 反向回调不受同向限幅：刚被夸到顶，一条怼也能全扣回去（单条 CAP 内；衰减误差放宽）
  const flat = mood.defaultMood(1000);
  const up = mood.applyDelta(flat, { dv: 0.35 }, 2000);
  const down = mood.applyDelta(up, { dv: -0.35 }, 3000);
  ok("inr.reverse-ok", down.events[down.events.length - 1].dv === -0.35 && Math.abs(down.valence - up.valence + 0.35) < 1e-3);

  // 档位滞回：上次「心情不错」(index1)，valence 刚过开心线 0.5 但没超过 +HYST，不换档
  eq("inr.hyst-hold", mood.moodTier({ valence: 0.52, energy: 0.6, tier: 1 }).index, 1);
  eq("inr.hyst-cross", mood.moodTier({ valence: 0.56, energy: 0.6, tier: 1 }).index, 0);
  // 上次「挺高兴」(index0)，valence 0.47（raw 已是 good 区间）仍在滞回带内，留 happy
  eq("inr.hyst-sticky-happy", mood.moodTier({ valence: 0.47, energy: 0.6, tier: 0 }).index, 0);
  // 掉破 0.5-HYST 才真的降档
  eq("inr.hyst-drop", mood.moodTier({ valence: 0.4, energy: 0.6, tier: 0 }).index, 1);

  // saveMood 落库滞回档位
  storage[mood.MOOD_KEY] = { valence: 0.52, energy: 0.6, closeness: 30, updatedAt: 1, events: [], tier: 1 };
  mood.saveMood(mood.loadMood(2));
  eq("inr.tier-persist", storage[mood.MOOD_KEY].tier, 1);
  storage[mood.MOOD_KEY] = { valence: 0.6, energy: 0.6, closeness: 30, updatedAt: 1, events: [], tier: 1 };
  mood.saveMood(mood.loadMood(2));
  eq("inr.tier-persist2", storage[mood.MOOD_KEY].tier, 0);
  mood.resetMood();
})();

// ---- 16. mood.js：情绪史（事件注入+道歉销账）----
(function testHistory() {
  const mood = require("../miniprogram/utils/mood");
  const H = 3600 * 1000;
  const now = new Date("2026-11-25T21:00:00").getTime();

  eq("his.rel-min", mood.relativeTime(now - 5 * 60 * 1000, now), "5分钟前");
  eq("his.rel-hour", mood.relativeTime(now - 3 * H, now), "3小时前");
  eq("his.rel-day", mood.relativeTime(now - 26 * H, now), "昨天");
  eq("his.rel-days", mood.relativeTime(now - 3 * 24 * H, now), "3天前");
  eq("his.rel-old", mood.relativeTime(now - 9 * 24 * H, now), "");

  // 事件行：小波动不入账、resolved 不入账、倒序、带相对时间
  const m = {
    valence: -0.2, energy: 0.5, closeness: 30, updatedAt: now, tier: 3,
    events: [
      { t: now - 3 * 24 * H, dv: 0.2, why: "他夸你了", src: "rule" },
      { t: now - 3 * H, dv: -0.3, why: "他冲你发火", src: "rule" },
      { t: now - 1 * H, dv: -0.05, why: "小波动", src: "rule" },
      { t: now - 30 * 60 * 1000, dv: -0.2, why: "你问的话被晾了", src: "absence", ok: true }
    ]
  };
  const lines = mood.eventLines(m, now);
  eq("his.lines", lines, ["- 几小时前，他冲你发火"]); // 只记伤痕：夸奖/小波动/已销账的不入；模糊时间不带数字

  // 平淡但有账也要注入（心情回来了，账还在）
  const flatWithHistory = mood.moodBlock({ valence: 0, energy: 0.6, tier: 2, events: m.events }, now);
  ok("his.flat-inject", flatWithHistory.indexOf("情绪小事") >= 0 && flatWithHistory.indexOf("他冲你发火") >= 0);

  // 道歉销账：48h 内的负向事件被解开，道歉加成
  const sorry = mood.appraiseRound("对不起 我错了", m, now);
  ok("his.sorry-boost", sorry && sorry.dv > 0.15 && sorry.why.indexOf("疙瘩") >= 0);
  ok("his.sorry-resolve", sorry.resolveTs === now - 3 * H);
  const after = mood.applyDelta(m, sorry, now, sorry);
  ok("his.resolved-flag", after.events.find((e) => e.t === now - 3 * H).ok === true);
  eq("his.resolved-gone", mood.eventLines(after, now).length, 0); // 伤痕销了，正向不入账，账本清了

  // 超过 48h 的疙瘩，道歉解不开（翻旧账太久的锅不背在这次道歉上）
  const oldGrudge = { valence: -0.2, energy: 0.5, closeness: 30, updatedAt: now, tier: 3, events: [{ t: now - 3 * 24 * H, dv: -0.3, why: "他冲你发火", src: "rule" }] };
  const sorryLate = mood.appraiseRound("对不起", oldGrudge, now);
  ok("his.sorry-late", sorryLate && !sorryLate.resolveTs);

  // 无情绪信号返回 null
  eq("his.none", mood.appraiseRound("今天天气不错", m, now), null);
})();

// ---- 17. mood.js：LLM 精评（低频兜底，wx.request mock）----
asyncTests.push(async function testLlmAppraise() {
  const mood = require("../miniprogram/utils/mood");
  const settings = { apiBase: "https://x", apiKey: "k", model: "m" };
  let canned = "";
  let captured = null;
  wx.request = (opts) => {
    captured = opts;
    opts.success({ data: { choices: [{ message: { content: canned } }] } });
  };

  // 查表模式：LLM 只报「类别+强度」，幅度由 LLM_KINDS 查表得出（LLM 永远不产生数值）
  canned = "好的：{\"kind\":\"sarcastic\",\"intensity\":0.8,\"why\":\"阴阳怪气\"} 完毕";
  const hit = await mood.appraiseWithLlm(settings, "呵呵 你可真厉害", "", null);
  ok("llm.hit", hit && Math.abs(hit.dv - mood.LLM_KINDS.sarcastic.dv * 0.8) < 1e-9 && hit.src === "llm" && hit.why === "阴阳怪气");
  ok("llm.cost-guard", captured.data.temperature === 0 && captured.data.max_tokens === 100 && !captured.data.stream);
  ok("llm.kindlist", captured.data.messages[0].content.indexOf("sarcastic") >= 0);

  canned = "{\"kind\":\"none\",\"intensity\":0.9}";
  eq("llm.none", await mood.appraiseWithLlm(settings, "今天吃了没", "", null), null); // 无冲击不记账
  canned = "{\"kind\":\"unknown_kind\",\"intensity\":0.9}";
  eq("llm.badkind", await mood.appraiseWithLlm(settings, "x", "", null), null);
  canned = "不是json";
  eq("llm.bad", await mood.appraiseWithLlm(settings, "x", "", null), null);
  canned = "{\"kind\":\"sweet\",\"intensity\":\"abc\"}";
  eq("llm.nan", await mood.appraiseWithLlm(settings, "x", "", null), null);
  canned = "{\"kind\":\"caring\",\"intensity\":0.2}"; // 强度太弱（0.03<0.05）不记账
  eq("llm.weak", await mood.appraiseWithLlm(settings, "x", "", null), null);
  canned = "{\"kind\":\"sweet\",\"intensity\":5}"; // 强度钳制到 1
  const clamped = await mood.appraiseWithLlm(settings, "想你", "", null);
  ok("llm.clamp", clamped && Math.abs(clamped.dv - 0.22) < 1e-9);

  // 提示词带她当前档位（精评要有处境）
  canned = "{\"kind\":\"dismiss\",\"intensity\":1}";
  const ctx = await mood.appraiseWithLlm(settings, "你想多了", "", { valence: -0.3, energy: 0.5, tier: 3 });
  ok("llm.ctx", ctx && Math.abs(ctx.dv - (-0.22)) < 1e-9 && captured.data.messages[0].content.indexOf("有点低落") >= 0);

  delete wx.request; // 还原，不影响其他用例
});

// ---- 18. mood.js：主动行为的情绪逻辑（深夜困/睡了不开口/没力气话短）----
(function testVibe() {
  const mood = require("../miniprogram/utils/mood");
  const at = (s) => new Date(s).getTime();
  const d = (s) => new Date(s);

  // 深夜 + 低能量 → 困意指令
  const late = mood.vibeBlock({ valence: 0.2, energy: 0.25 }, d("2026-11-25T23:40:00"));
  ok("vibe.late-sleepy", late.indexOf("困了") >= 0 && late.indexOf("比平时短") >= 0);
  // 白天同样能量 → 无深夜指令
  eq("vibe.day", mood.vibeBlock({ valence: 0.2, energy: 0.25 }, d("2026-11-25T15:00:00")), "");
  // 能量见底（任何时段）→ 没力气话短
  const drained = mood.vibeBlock({ valence: 0.2, energy: 0.15 }, d("2026-11-25T15:00:00"));
  ok("vibe.drained", drained.indexOf("没什么力气") >= 0);
  // 正常状态 → 不注入
  eq("vibe.normal", mood.vibeBlock({ valence: 0.3, energy: 0.6 }, d("2026-11-25T15:00:00")), "");
  eq("vibe.null", mood.vibeBlock(null), "");

  // 睡了判定：凌晨1-7点 + 能量<0.35
  eq("slp.yes", mood.asleepNow({ valence: 0.2, energy: 0.2 }, d("2026-11-25T03:00:00")), true);
  eq("slp.no-energy", mood.asleepNow({ valence: 0.2, energy: 0.5 }, d("2026-11-25T03:00:00")), false);
  eq("slp.no-hour", mood.asleepNow({ valence: 0.2, energy: 0.2 }, d("2026-11-25T09:00:00")), false);
  eq("slp.boundary-1am", mood.asleepNow({ valence: 0.2, energy: 0.2 }, d("2026-11-25T01:00:00")), true);
  eq("slp.boundary-7am", mood.asleepNow({ valence: 0.2, energy: 0.2 }, d("2026-11-25T07:00:00")), false);
  eq("slp.null", mood.asleepNow(null), false);
})();

// ---- 19. mood.js：长线亲密度（周级冷却+亲近/受伤缩放+基线偏移）----
(function testCloseness() {
  const mood = require("../miniprogram/utils/mood");
  const H = 3600 * 1000;
  const D = 24 * H;

  // closeness 不再按小时衰减：6h 前的 50 基本还是 50（14 天半衰期）
  const warm = { valence: 0.2, energy: 0.6, closeness: 50, updatedAt: 1000, events: [], tier: 1 };
  const c6h = mood.decayMood(warm, 1000 + 6 * H);
  ok("cls.slow-decay", c6h.closeness > 49.5 && c6h.closeness < 50);

  // 14 天后向基线 30 走一半
  const c14d = mood.decayMood(warm, 1000 + 14 * D);
  ok("cls.weekly", Math.abs(c14d.closeness - 40) < 0.1);

  // 亲近缩放：closeness 80 → 甜言 ×1.25、伤害 ×~1.33；closeness 0 → 都打折
  const close80 = { valence: 0.2, energy: 0.6, closeness: 80, updatedAt: 1000, events: [], tier: 1 };
  const sweet = mood.applyDelta(close80, { dv: 0.2 }, 2000, { why: "甜", src: "rule" });
  ok("cls.sweet-scale", Math.abs(sweet.valence - (0.2 + 0.25)) < 1e-6);
  const hurt = mood.applyDelta(close80, { dv: -0.2 }, 3000, { why: "伤", src: "rule" });
  ok("cls.hurt-scale", Math.abs(hurt.valence - (0.2 - 0.2 * (1 + 50 / 150))) < 1e-5); // ×1.333 未触顶（衰减微漂移放宽）
  const stranger = mood.applyDelta({ valence: 0.2, energy: 0.6, closeness: 0, updatedAt: 1000, events: [], tier: 1 }, { dv: 0.2 }, 2000, { why: "甜", src: "rule" });
  ok("cls.stranger-sweet", Math.abs(stranger.valence - (0.2 + 0.17)) < 1e-6);
  const hurtS = mood.applyDelta({ valence: 0.2, energy: 0.6, closeness: 0, updatedAt: 1000, events: [], tier: 1 }, { dv: -0.3 }, 2000, { why: "伤", src: "rule" });
  ok("cls.stranger-hurt", Math.abs(hurtS.valence - (0.2 - 0.24)) < 1e-6);

  // 基线偏移：closeness 80 → valence 衰减目标 0.25（0.2+0.05），封顶 0.27 在 closeness=100
  eq("cls.shift", mood.closenessShift(80).toFixed(2), "0.05");
  eq("cls.shift-max", mood.closenessShift(100).toFixed(2), "0.07");
  eq("cls.shift-cold", mood.closenessShift(0).toFixed(2), "-0.03");
  eq("cls.shift-zero", mood.closenessShift(30), 0);
  const at80 = mood.decayMood({ valence: 0.2, energy: 0.6, closeness: 80, updatedAt: 1000, events: [], tier: 1 }, 1000 + 12 * H);
  // 0.25 + (0.2-0.25)×0.5^(12h/14h) ≈ 0.2224（低于基线走负向 14h 半衰期）
  ok("cls.baseline-up", at80.valence > 0.21 && at80.valence < 0.23); // 往 0.25 靠，不是往 0.2 靠
})();

// ---- 20. mood.js：prompt 卫生（调研查漏：禁数字/反误解/concern/不变式）----
(function testPromptHygiene() {
  const mood = require("../miniprogram/utils/mood");
  const H = 3600 * 1000;
  const now = new Date("2026-11-25T21:00:00").getTime();

  // 模糊时间词：无数字、分档正确
  eq("ph.rel-just", mood.fuzzyWhen(now - 5 * 60 * 1000, now), "刚刚");
  eq("ph.rel-justnow", mood.fuzzyWhen(now - 40 * 60 * 1000, now), "刚才");
  eq("ph.rel-hours", mood.fuzzyWhen(now - 3 * H, now), "几小时前");
  eq("ph.rel-yesterday", mood.fuzzyWhen(now - 20 * H, now), "昨天");
  eq("ph.rel-days", mood.fuzzyWhen(now - 4 * 24 * H, now), "前几天");
  eq("ph.rel-old", mood.fuzzyWhen(now - 9 * 24 * H, now), "");

  // 组合反误解：火气≠悲伤、累≠不开心
  const irk = mood.comboGuards({ valence: -0.4, energy: 0.6 });
  ok("ph.irk", irk.length === 1 && irk[0].indexOf("不是悲伤") >= 0);
  const tiredok = mood.comboGuards({ valence: 0.3, energy: 0.2 });
  ok("ph.tiredok", tiredok.length === 1 && tiredok[0].indexOf("只是身体累") >= 0);
  eq("ph.normal", mood.comboGuards({ valence: 0.3, energy: 0.6 }).length, 0);

  // concern：他生病 → 她担心（负valence+正energy，最容易评错的情绪）
  const worry = mood.appraiseMessage("我发烧了 38度5");
  ok("ph.concern", worry && worry.dv < 0 && worry.de > 0 && worry.why.indexOf("担心") >= 0);

  // 不变式：注入块（状态/事件/此刻细节）任何数字都不出现（moodmotion prompt 卫生铁律）
  const blocks = [
    mood.moodBlock({ valence: -0.7, energy: 0.7, tier: 4, events: [
      { t: now - 3 * H, dv: -0.3, why: "他冲你发火", src: "rule" },
      { t: now - 26 * H, dv: -0.2, why: "你问的话隔夜都没被回", src: "absence" }
    ] }, now),
    mood.moodBlock({ valence: 0.3, energy: 0.6, tier: 1 }, now),
    mood.vibeBlock({ valence: 0.2, energy: 0.2 }, new Date("2026-11-25T23:40:00"))
  ];
  blocks.forEach((b, i) => ok("ph.no-digits-" + i, !!b && !/[0-9]/.test(b)));
})();

// ---- 21. mood.js：她自己的小事（随机事件表+限流）+ 到点开话题 ----
(function testLife() {
  const mood = require("../miniprogram/utils/mood");
  const rng0 = () => 0; // 阈值=30min、事件固定选第一条
  const MIN = 60 * 1000;

  // 事件表全文字（prompt 卫生）且幅度都很小（她的私事不该大起大落）
  mood.LIFE_EVENTS.forEach((e) => ok("life.no-digits", !/[0-9]/.test(e.text)));
  ok("life.small", mood.LIFE_EVENTS.every((e) => Math.abs(e.dv) <= 0.1 && Math.abs(e.de) <= 0.08));

  const mk = (agoMin, count, bucketOff) => ({
    valence: 0.2, energy: 0.6, closeness: 30, updatedAt: 1, tier: 2, events: [],
    life: { at: now0 - agoMin * MIN, bucket: Math.floor(now0 / (60 * MIN)) + (bucketOff || 0), count }
  });
  const now0 = new Date("2026-11-25T21:00:00").getTime();

  // 到点触发：40min ≥ 30min 阈值 → 事件落账、幅度生效、限流计数更新
  const fired = mood.maybeLifeEvent(mk(40, 0), now0, rng0);
  const ev = fired.events[fired.events.length - 1];
  ok("life.fired", ev.src === "life" && ev.why === mood.LIFE_EVENTS[0].text);
  ok("life.applied", Math.abs(fired.valence - (0.2 + mood.LIFE_EVENTS[0].dv)) < 1e-9);
  eq("life.count", fired.life.count, 1);

  // 不到点不触发；每小时 ≤2 条；换小时计数重置
  ok("life.not-yet", mood.maybeLifeEvent(mk(20, 0), now0, rng0).events.length === 0);
  ok("life.hourly-cap", mood.maybeLifeEvent(mk(40, 2), now0, rng0).events.length === 0);
  const reset = mood.maybeLifeEvent(mk(40, 2, -1), now0, rng0); // 上个小时计满，本小时重新计
  ok("life.bucket-reset", reset.events.length === 1);

  // 她的小事不入伤痕账（|dv| ≤ 0.1 且非缺席），但可做话题素材（2h 内）
  const withLife = { valence: 0.2, energy: 0.6, tier: 2, events: [{ t: now0 - 30 * MIN, dv: -0.08, de: 0, dc: 0, why: mood.LIFE_EVENTS[1].text, src: "life" }] };
  eq("life.no-wound", mood.eventLines(withLife, now0).length, 0);
  ok("life.topic", mood.latestLifeTopic(withLife, now0) === mood.LIFE_EVENTS[1].text);
  eq("life.topic-stale", mood.latestLifeTopic({ events: [{ t: now0 - 3 * 60 * MIN, dv: -0.08, de: 0, dc: 0, why: "x", src: "life" }] }, now0), "");

  // refreshMood 全链路：life 状态透传 clampMood 落库
  storage[mood.MOOD_KEY] = mk(60, 0);
  const r = mood.refreshMood(now0, rng0);
  ok("life.refresh", r.life && r.life.count === 1 && r.events.some((e) => e.src === "life"));
  mood.resetMood();
})();

// ---- 22. trending.js：她刷到的热点（60s 榜单拉取/去重/30min 缓存/注入块/静默降级）----
// wx.request 按套件 17 的约定自带安装/卸载（异步套件已改串行，不会互踩）
asyncTests.push(async function testTrending() {
  const trending = require("../miniprogram/utils/trending");
  const now = new Date("2026-11-25T21:00:00").getTime();
  const MIN = 60 * 1000;
  wx.request = (opts) => {
    if (!requestHandler) { opts.fail && opts.fail({ errMsg: "request:fail no-mock" }); return; }
    requestHandler(opts);
  };

  // 响应外壳兜底：数组 / {data:[]} / {data:{data:[]}} / 垃圾
  eq("tr.ext-array", trending.extractItems([1]), [1]);
  eq("tr.ext-data", trending.extractItems({ data: [2] }), [2]);
  eq("tr.ext-nested", trending.extractItems({ data: { data: [3] } }), [3]);
  eq("tr.ext-junk", trending.extractItems({ foo: 1 }), []);

  // 归一化：title/name/word 都认、空白收敛、太短的丢
  eq("tr.norm", trending.normalizeItems([
    { title: "  神舟 二十四号 发射 " }, { name: "微博话题名" }, { word: "小红书词" }, { title: "短" }, {}
  ]), [{ title: "神舟 二十四号 发射" }, { title: "微博话题名" }, { title: "小红书词" }]);

  // 合并：各榜封顶（抖音5/微博3/小红书3）、跨榜按标题去重（先截断后去重）、抖音优先
  const dy = Array.from({ length: 7 }, (_, i) => ({ title: "抖" + i }));
  const wb = Array.from({ length: 5 }, (_, i) => ({ title: i === 0 ? "抖0" : "微" + i })); // 微榜第1条与抖0重复
  const rd = Array.from({ length: 4 }, (_, i) => ({ title: "红" + i }));
  const merged = trending.mergeTopics({ douyin: trending.normalizeItems(dy), weibo: trending.normalizeItems(wb), rednote: trending.normalizeItems(rd) });
  eq("tr.merge-len", merged.length, 10); // 5 + 2（微榜截3条后第1条被去重）+ 3
  eq("tr.merge-first", merged[0], { p: "douyin", t: "抖0" });
  ok("tr.merge-order", merged[4].t === "抖4" && merged[5].t === "微1" && merged[7].p === "rednote");

  // 模糊时效：刚刚/今天/这两天/超3天闭嘴
  eq("tr.fresh-just", trending.freshWhen(now - 5 * MIN, now), "刚刚");
  eq("tr.fresh-today", trending.freshWhen(now - 3 * 60 * MIN, now), "今天");
  eq("tr.fresh-two", trending.freshWhen(now - 30 * 60 * MIN, now), "这两天");
  eq("tr.fresh-stale", trending.freshWhen(now - 80 * 60 * MIN, now), "");

  // 拉榜成功：三榜合并入库、TTL 内二次刷新跳过、注入块格式与用法约束
  requestHandler = (opts) => {
    const board = opts.url.split("/v2/")[1];
    const items = board === "douyin" ? dy : board === "weibo" ? wb : rd;
    opts.success({ data: { code: 200, data: items } });
  };
  delete storage[trending.CACHE_KEY];
  eq("tr.refresh-ok", await trending.refresh(now), true);
  const cache = storage[trending.CACHE_KEY];
  ok("tr.cache", !!cache && cache.at === now && cache.topics.length === 10);
  eq("tr.skip-fresh", await trending.refresh(now + 5 * MIN), false); // TTL 内不重拉

  const b = trending.block(now + 5 * MIN);
  ok("tr.block-when", b.indexOf("刚刚刷到的热点") >= 0);
  ok("tr.block-boards", b.indexOf("抖音：抖0") >= 0 && b.indexOf("微博：微1") >= 0 && b.indexOf("小红书：红0") >= 0);
  ok("tr.block-rules", b.indexOf("禁止像播报员") >= 0 && b.indexOf("没听说过") >= 0);
  eq("tr.status", trending.status(now + 5 * MIN).count, 10);

  // 全挂：静默降级——不写空缓存、旧缓存保留（她只是"这会儿没刷手机"）
  requestHandler = (opts) => opts.fail({ errMsg: "request:fail mock" });
  eq("tr.fail-quiet", await trending.refresh(now + 40 * MIN), false); // TTL 已过但全挂
  ok("tr.fail-cache-kept", storage[trending.CACHE_KEY] && storage[trending.CACHE_KEY].at === now);
  ok("tr.block-still", trending.block(now + 40 * MIN).indexOf("刚刚刷到的热点") >= 0); // 40min 龄仍算"刚刚"

  // 超过 3 天没刷到：拿旧闻当新闻会穿帮，直接闭嘴
  storage[trending.CACHE_KEY] = { at: now - 80 * 60 * MIN, topics: [{ p: "douyin", t: "旧闻" }] };
  eq("tr.block-too-old", trending.block(now), "");
  eq("tr.status-stale", trending.status(now).when, "超过两天没刷");

  // 无缓存：全空
  delete storage[trending.CACHE_KEY];
  eq("tr.block-none", trending.block(now), "");
  eq("tr.status-none", trending.status(now).count, 0);
  requestHandler = null;
  delete wx.request; // 还原，不影响其他用例
});

// ---- 22b. trending.js 开场分享（v1.26.0，whale 抽签节流 + bili 一次性消费精神）----
// greetShare 是纯存储+抽签，不需要网络 mock；rand 参数注入保证用例确定性
asyncTests.push(async function testTrendingShare() {
  const trending = require("../miniprogram/utils/trending");
  const now = new Date("2026-11-25T18:00:00").getTime(); // 18 点：不在安静时段
  const MIN = 60 * 1000;
  const seed = (topics, at) => { storage[trending.CACHE_KEY] = { at: at || now, topics: topics }; };
  delete storage[trending.SHARE_KEY];
  delete storage[trending.USED_KEY];

  // 门控：无榜 / 超 3 天旧榜 / 安静时段（23~8 点）都不分享
  delete storage[trending.CACHE_KEY];
  eq("tr.share-no-cache", trending.greetShare(now, 0.01), "");
  seed([{ p: "douyin", t: "抖0" }], now - 4 * 24 * 3600 * 1000);
  eq("tr.share-stale", trending.greetShare(now, 0.01), "");
  seed([{ p: "douyin", t: "抖0" }]);
  eq("tr.share-quiet-late", trending.greetShare(new Date("2026-11-25T23:00:00").getTime(), 0.01), "");
  eq("tr.share-quiet-early", trending.greetShare(new Date("2026-11-25T07:59:00").getTime(), 0.01), "");
  // 8 点整就不算安静时段了
  const hit0 = trending.greetShare(new Date("2026-11-25T08:00:00").getTime(), 0.01);
  ok("tr.share-quiet-edge", hit0.indexOf("【刷到的热点】") >= 0 && hit0.indexOf("「抖0」") >= 0 && hit0.indexOf("抖音榜") >= 0);
  ok("tr.share-hit-rec", storage[trending.SHARE_KEY].at === new Date("2026-11-25T08:00:00").getTime()
    && storage[trending.SHARE_KEY].dayCount === 1 && storage[trending.SHARE_KEY].misses === 0);
  eq("tr.share-hit-used", storage[trending.USED_KEY], ["抖0"]);

  // 冷却：刚分享过 3 小时内不再分享（哪怕抽中）
  eq("tr.share-cooldown", trending.greetShare(new Date("2026-11-25T08:30:00").getTime(), 0.01), "");

  // 一次性消费（bili-topics used 表）：冷却过了挑下一条没分享过的，同一热点绝不复读
  const t2 = new Date("2026-11-25T08:00:00").getTime() + 181 * MIN;
  seed([{ p: "douyin", t: "抖0" }, { p: "weibo", t: "微1" }], t2);
  const hit2 = trending.greetShare(t2, 0.01);
  ok("tr.share-consume", hit2.indexOf("「微1」") >= 0 && hit2.indexOf("微博榜") >= 0);
  eq("tr.share-consume-used", storage[trending.USED_KEY], ["抖0", "微1"]);

  // 榜上的都分享过了：这轮不分享、状态也不动（不烧机会）
  const atBefore = storage[trending.SHARE_KEY].at;
  storage[trending.SHARE_KEY].dayCount = 0; // 前面已分享两次顶满每日上限，重置以测「无货可挑」门控
  seed([{ p: "rednote", t: "红0" }], t2);
  storage[trending.USED_KEY] = ["抖0", "微1", "红0"];
  eq("tr.share-allused", trending.greetShare(t2 + 181 * MIN, 0.01), "");
  eq("tr.share-allused-at", storage[trending.SHARE_KEY].at, atBefore);

  // 消费账本容量：封 60 条丢最旧
  storage[trending.USED_KEY] = Array.from({ length: 60 }, (_, i) => "旧" + i);
  storage[trending.SHARE_KEY].dayCount = 0;
  seed([{ p: "douyin", t: "抖9" }], t2);
  ok("tr.share-usedcap", trending.greetShare(t2 + 181 * MIN, 0.01) !== "");
  eq("tr.share-usedcap-len", storage[trending.USED_KEY].length, 60);
  ok("tr.share-usedcap-drop", storage[trending.USED_KEY][0] === "旧1" && storage[trending.USED_KEY][59] === "抖9");

  // 每日上限：一天最多 2 次；跨天自动重置
  delete storage[trending.SHARE_KEY];
  delete storage[trending.USED_KEY];
  seed([{ p: "weibo", t: "微1" }]);
  storage[trending.SHARE_KEY] = { at: now - 10 * 3600 * 1000, misses: 0, day: "2026-11-25", dayCount: 2 };
  eq("tr.share-daily", trending.greetShare(now, 0.01), "");
  storage[trending.SHARE_KEY].day = "2026-11-24"; // 昨天的账：今天上限重置
  ok("tr.share-dayreset", trending.greetShare(now, 0.01) !== "");
  eq("tr.share-dayreset-count", storage[trending.SHARE_KEY].dayCount, 1);

  // 加注：misses=10 → 概率封顶 0.35（0.15+0.20）
  delete storage[trending.SHARE_KEY];
  delete storage[trending.USED_KEY];
  seed([{ p: "douyin", t: "抖0" }]);
  storage[trending.SHARE_KEY] = { at: now - 10 * 3600 * 1000, misses: 10, day: "2026-11-25", dayCount: 0 };
  ok("tr.share-cap-hit", trending.greetShare(now, 0.34) !== "");
  storage[trending.SHARE_KEY] = { at: now - 10 * 3600 * 1000, misses: 10, day: "2026-11-25", dayCount: 0 };
  eq("tr.share-cap-miss", trending.greetShare(now, 0.36), "");
  eq("tr.share-cap-miss-rec", storage[trending.SHARE_KEY].misses, 11);

  // 标签互异：主动分享的【刷到的热点】与被动块的【刚刚刷到的热点】等不撞锚点
  seed([{ p: "douyin", t: "抖0" }]);
  ok("audit-share-tag", trending.block(now).indexOf("【刷到的热点】") < 0);

  // 接线审计：chatFlow.greetCheck 朋友故事优先、抽中的热点顶替空槽
  delete storage[trending.SHARE_KEY];
  delete storage[trending.USED_KEY];
  const cf8 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.chatflow-share", cf8.indexOf("trending.greetShare(now0)") >= 0 && cf8.indexOf("|| repair.ruptureState(messages, now0)) ? \"\" : trending.greetShare") >= 0);
});

asyncTests.push(async function testTact() {
  // ---- tact.js：她的分寸感（v1.27.0，Mirrai 情绪引擎精神：软提示管语气 + 硬门控管行为）----
  const tact = require("../miniprogram/utils/tact");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const jokes = require("../miniprogram/utils/jokes");
  const fu = require("../miniprogram/utils/followup");
  const pmm = require("../miniprogram/utils/photoMemory");
  const now = new Date("2026-11-26T20:00:00").getTime();
  const H = 3600 * 1000;
  const mk = (c, ts, failed) => ({ role: "user", content: c, ts: ts, failed: failed || undefined });

  // 词表：Mirrai melancholy 本地化 + 加强式；笑哭假阳性单独排除
  ok("tc.words", tact.DOWN_WORDS.indexOf("难过") >= 0 && tact.DOWN_WORDS.indexOf("emo") >= 0 && tact.DOWN_WORDS.indexOf("累死") >= 0 && tact.DOWN_WORDS.indexOf("想哭") >= 0);
  ok("tc.fp", tact.CRY_FALSE_POS.indexOf("笑哭") >= 0);
  eq("tc.hit", tact.downHit("我今天有点难过"), "难过");
  eq("tc.hit-emo", tact.downHit("好emo"), "emo");
  eq("tc.hit-strength", tact.downHit("今天烦死了"), "烦死");
  eq("tc.no-hit-plain", tact.downHit("好烦啊，别惹我"), ""); // 「烦」单独出现太宽不收
  eq("tc.no-hit-crylaugh", tact.downHit("哈哈哈哈笑哭了"), ""); // 笑哭是笑不是哭
  eq("tc.no-hit-empty", tact.downHit(""), "");

  // 窗口：最近 3 条他的消息（12h 内）任一命中；超时/窗口外/她的话/失败消息都不算
  eq("tc.win-hit", tact.downWindow([mk("难过死了", now - H)], now), "难过");
  eq("tc.win-expired", tact.downWindow([mk("难过死了", now - 13 * H)], now), "");
  eq("tc.win-scope", tact.downWindow([mk("难过", now - 2 * H), { role: "ai", content: "抱抱" }, mk("嗯嗯", now - H)], now), "难过");
  eq("tc.win-outside", tact.downWindow([mk("难过", now - 2 * H), { role: "ai", content: "抱抱" }, mk("嗯嗯", now - 1.5 * H), { role: "ai", content: "抱抱" }, mk("开心的事", now - H), { role: "ai", content: "抱抱" }, mk("还行吧", now - 0.5 * H)], now), ""); // 命中在第 4 条他的消息之外
  eq("tc.win-latest", tact.downWindow([mk("昨天难过", now - 20 * H), { role: "ai", content: "抱抱" }, mk("好多了哈哈", now - H)], now), ""); // 窗口内最晚一条没命中就不算
  eq("tc.win-failed", tact.downWindow([mk("难过", now - H, true)], now), "");
  eq("tc.win-ai-only", tact.downWindow([{ role: "ai", content: "他难过" }, mk("哈哈", now - H)], now), ""); // 她自己的语气不算他的状态

  // 软提示：引用他真说过的词做锚 + Mirrai「别主动给建议」逐句对齐
  const n1 = tact.note([mk("我很委屈", now - H)], now);
  ok("tc.note", n1.indexOf("【他的状态】") >= 0 && n1.indexOf("「委屈」") >= 0 && n1.indexOf("别主动给建议") >= 0);
  eq("tc.note-none", tact.note([mk("哈哈", now - H)], now), "");

  // 硬门控：低落窗口内玩笑类主动行为（主动玩梗 block/语境回用 selectJoke）确定性关闭，
  // 软提示【他的状态】保留——他聊到梗的主题词也不递
  delete storage[fu.KEY];
  delete storage[pmm.KEY];
  const downHist = [mk("昨天还好", now - 2 * H), { role: "ai", content: "怎么了" }, mk("有点难过，想看点测试的东西", now - H)];
  wx.setStorageSync(jokes.KEY, [{ phrase: "测试梗", k: ["测试"], at: now - 3 * 24 * H, m: 0 }]);
  const pd = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, apiKey: "k" }, downHist, async () => "", "", now);
  ok("tc.gate-down", pd[0].content.indexOf("【他的状态】") >= 0 && pd[0].content.indexOf("【你们的梗】") < 0);
  // 控制组：没低落时同一条梗正常递出（block 点亮）
  wx.setStorageSync(jokes.KEY, [{ phrase: "测试梗", k: ["测试"], at: now - 3 * 24 * H, m: 0 }]);
  const ph = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, apiKey: "k" }, [mk("今天吃了火锅", now - H)], async () => "", "", now);
  ok("tc.gate-ok", ph[0].content.indexOf("【你们的梗】") >= 0 && ph[0].content.indexOf("测试梗") >= 0 && ph[0].content.indexOf("【他的状态】") < 0);
  delete storage[jokes.KEY];

  // 接线审计：greetCheck 低落不开场分享热搜；buildPayload 玩梗双路门控 + 软提示注入
  const cf9 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.tc-wire", cf9.indexOf("frTopic || tact.downWindow") >= 0 && cf9.indexOf("? \"\" : trending.greetShare(now0)") >= 0);
  ok("audit.tc-gate", cf9.indexOf("const down = tact.downWindow(history, now0)") >= 0 && cf9.indexOf("(fuBlock || pmBlock || down || cold || rp) ? \"\" : jokes.block") >= 0 && cf9.indexOf("(down || cold || rp ? \"\" : jokes.selectJoke") >= 0);
  ok("audit.tc-note", cf9.indexOf("tact.note(history, now0)") >= 0);
});

asyncTests.push(async function testWill() {
  // ---- will.js：她的聊天意愿（v1.28.0，MaiBot willingness 精神：敷衍连击→收着点）----
  const will = require("../miniprogram/utils/will");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const jokes = require("../miniprogram/utils/jokes");
  const now = new Date("2026-11-26T20:00:00").getTime();
  const H = 3600 * 1000;
  const mk = (c, ts, failed) => ({ role: "user", content: c, ts: ts, failed: failed || undefined });

  // 单条敷衍判定：短而无信息量才算
  ok("wl.words", will.DRY_WORDS.indexOf("哦") >= 0 && will.DRY_WORDS.indexOf("嗯嗯") >= 0 && will.DRY_WORDS.indexOf("随便") >= 0 && will.DRY_WORDS.indexOf("……") >= 0);
  eq("wl.hit", will.dryHit("哦"), true);
  eq("wl.hit-multi", will.dryHit("哦哦"), true);
  eq("wl.hit-ellipsis", will.dryHit("。。。"), true);
  eq("wl.hit-laugh", will.dryHit("哈哈哈"), true);
  eq("wl.no-hit-question", will.dryHit("嗯？"), false); // 提问是主动，不算敷衍
  eq("wl.no-hit-warm", will.dryHit("好呀！"), false); // 带热情的不在词表
  eq("wl.no-hit-long", will.dryHit("哦哦这样啊那挺好的"), false); // 长回复有信息量
  eq("wl.no-hit-normal", will.dryHit("今天吃了火锅"), false);
  eq("wl.no-hit-empty", will.dryHit(""), false);

  // 连击计数：从最近往前数连续敷衍条数；正经消息断开；她的话不干扰；失败/超窗不算
  eq("wl.streak-1", will.coldStreak([mk("嗯", now - H)], now), 1);
  eq("wl.streak-3", will.coldStreak([mk("嗯", now - 3 * H), { role: "ai", content: "在忙什么" }, mk("哦", now - 2 * H), mk("额", now - H)], now), 3);
  eq("wl.streak-broken", will.coldStreak([mk("嗯", now - 3 * H), mk("今天吃了火锅，好辣", now - H)], now), 0); // 最近一条正经 → 断
  eq("wl.streak-partial", will.coldStreak([mk("嗯", now - 3 * H), mk("好辣好辣", now - 2 * H), mk("哦", now - H)], now), 1); // 连击只看最近连续段
  eq("wl.streak-expired", will.coldStreak([mk("嗯", now - 13 * H)], now), 0); // 超窗不算
  eq("wl.streak-old-latest", will.coldStreak([mk("嗯", now - 13 * H), mk("哦", now - H)], now), 1);
  eq("wl.streak-failed", will.coldStreak([mk("嗯", now - H, true)], now), 0);
  eq("wl.streak-none", will.coldStreak([], now), 0);

  // 分级软提示：1~2 击收着点；≥3 击给空间
  const n1 = will.note([mk("嗯", now - H)], now);
  ok("wl.note-light", n1.indexOf("【他的兴致】") >= 0 && n1.indexOf("别追问") >= 0 && n1.indexOf("别开新话题") >= 0);
  const n3 = will.note([mk("嗯", now - 3 * H), mk("哦", now - 2 * H), mk("额", now - H)], now);
  ok("wl.note-strong", n3.indexOf("让他去") >= 0 && n3.indexOf("别翻旧梗") >= 0);
  eq("wl.note-none", will.note([mk("今天吃了火锅", now - H)], now), "");

  // 硬门控：敷衍连击内玩梗类主动行为确定性关闭（硬找梗=不识趣），软提示保留
  const coldHist = [mk("嗯", now - 2 * H), { role: "ai", content: "怎么了" }, mk("哦", now - H)];
  wx.setStorageSync(jokes.KEY, [{ phrase: "测试梗", k: ["测试"], at: now - 3 * 24 * H, m: 0 }]);
  const pc = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, apiKey: "k" }, coldHist, async () => "", "", now);
  ok("wl.gate-cold", pc[0].content.indexOf("【他的兴致】") >= 0 && pc[0].content.indexOf("【你们的梗】") < 0);
  // 控制组：他正经说话时同一条梗正常递出
  wx.setStorageSync(jokes.KEY, [{ phrase: "测试梗", k: ["测试"], at: now - 3 * 24 * H, m: 0 }]);
  const ph2 = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, apiKey: "k" }, [mk("今天吃了火锅", now - H)], async () => "", "", now);
  ok("wl.gate-ok", ph2[0].content.indexOf("【你们的梗】") >= 0 && ph2[0].content.indexOf("【他的兴致】") < 0);
  delete storage[jokes.KEY];

  // 接线审计：buildPayload 连击判定 + 玩梗门控扩 cold + 软提示注入
  const cf10 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.wl-wire", cf10.indexOf("will.coldStreak(history, now0)") >= 0 && cf10.indexOf("(fuBlock || pmBlock || down || cold || rp) ? \"\" : jokes.block") >= 0 && cf10.indexOf("(down || cold || rp ? \"\" : jokes.selectJoke") >= 0);
  ok("audit.wl-note", cf10.indexOf("will.note(history, now0)") >= 0);
});

asyncTests.push(async function testRepair() {
  // ---- repair.js：她的和解弧线（v1.29.0，依恋理论 rupture-repair：气话→冷却→示好）----
  const repair = require("../miniprogram/utils/repair");
  const jokes = require("../miniprogram/utils/jokes");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const now = Date.now();
  const H = 3600 * 1000;
  function mk(content, ts, failed) { return { role: "user", content: content, ts: ts, failed: !!failed }; }

  // 气话命中与假阳性
  eq("rp.hit-mad", repair.angryHit("你真烦"), true);
  eq("rp.hit-shutup", repair.angryHit("闭嘴"), true);
  eq("rp.hit-leave", repair.angryHit("懒得理你"), true);
  eq("rp.hit-roll", repair.angryHit("给我滚"), true);
  eq("rp.hit-dontbother", repair.angryHit("别烦我"), true);
  eq("rp.hit-weak", repair.angryHit("你真没用"), true);
  eq("rp.no-hit-flirt", repair.angryHit("哈哈你真烦"), false); // 带笑=打情骂俏
  eq("rp.no-hit-vent", repair.angryHit("烦死了，好累"), false); // 倾诉归 tact 管辖
  eq("rp.no-hit-kind", repair.angryHit("滚去睡觉吧"), false); // 关心式命令不收
  eq("rp.no-hit-normal", repair.angryHit("今天吃了火锅"), false);
  eq("rp.no-hit-empty", repair.angryHit(""), false);

  // 道歉词
  eq("rp.sorry-hit", repair.apologyHit("对不起，刚才是我不对"), true);
  eq("rp.sorry-no", repair.apologyHit("今天吃了火锅"), false);

  // 三相位判定
  eq("rp.state-none", repair.ruptureState([mk("今天吃了火锅", now - H)], now), null);
  const fresh = repair.ruptureState([mk("你真烦", now - H)], now);
  ok("rp.state-fresh", !!fresh && fresh.phase === "fresh" && fresh.after === 0);
  const cooling = repair.ruptureState([mk("你真烦", now - 3 * H), mk("今天吃了火锅", now - 2 * H), mk("嗯", now - H)], now);
  ok("rp.state-cooling", !!cooling && cooling.phase === "cooling" && cooling.after === 2);
  const makeup = repair.ruptureState([mk("你真烦", now - 3 * H), mk("对不起", now - H)], now);
  ok("rp.state-makeup", !!makeup && makeup.phase === "making-up" && makeup.apology === true);
  eq("rp.state-expired", repair.ruptureState([mk("你真烦", now - 13 * H), mk("今天吃了火锅", now - 2 * H), mk("嗯", now - H)], now), null); // 超窗不算
  eq("rp.state-window", repair.ruptureState([mk("你真烦", now - 5 * H), mk("A", now - 4 * H), mk("B", now - 3 * H), mk("C", now - H)], now), null); // 气话滑出最近 3 条
  eq("rp.state-failed", repair.ruptureState([mk("你真烦", now - H, true)], now), null);
  ok("rp.state-empty", repair.ruptureState([], now) === null);

  // 三相位软提示：锚点【他的火气】各管一段弧线，与 tact/will 锚点互异
  const nf = repair.note([mk("你真烦", now - H)], now);
  ok("rp.note-fresh", nf.indexOf("【他的火气】") >= 0 && nf.indexOf("别嬉皮笑脸") >= 0 && nf.indexOf("别翻旧梗") >= 0);
  const nc = repair.note([mk("你真烦", now - 3 * H), mk("今天吃了火锅", now - H)], now);
  ok("rp.note-cooling", nc.indexOf("别一直冷着") >= 0 && nc.indexOf("示好") >= 0 && nc.indexOf("不记隔夜仇") >= 0);
  const nm = repair.note([mk("你真烦", now - 3 * H), mk("对不起", now - H)], now);
  ok("rp.note-makeup", nm.indexOf("别瞬间") >= 0 && nm.indexOf("和好要过程") >= 0);
  eq("rp.note-none", repair.note([mk("今天吃了火锅", now - H)], now), "");
  ok("rp.anchors-distinct", repair.note([mk("你真烦", now - H)], now).indexOf("【他的状态】") < 0 && repair.note([mk("你真烦", now - H)], now).indexOf("【他的兴致】") < 0);

  // 硬门控：裂痕窗口内玩梗类主动行为确定性关闭（刚凶完还翻梗=没眼力见），软提示保留
  const rpHist = [mk("你真烦", now - 2 * H), { role: "ai", content: "好了好了" }, mk("今天吃了火锅", now - H)];
  wx.setStorageSync(jokes.KEY, [{ phrase: "测试梗", k: ["测试"], at: now - 3 * 24 * H, m: 0 }]);
  const pr = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, apiKey: "k" }, rpHist, async () => "", "", now);
  ok("rp.gate-rupture", pr[0].content.indexOf("【他的火气】") >= 0 && pr[0].content.indexOf("【你们的梗】") < 0);
  // 控制组：他正常说话时同一条梗正常递出
  wx.setStorageSync(jokes.KEY, [{ phrase: "测试梗", k: ["测试"], at: now - 3 * 24 * H, m: 0 }]);
  const ph3 = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, apiKey: "k" }, [mk("今天吃了火锅", now - H)], async () => "", "", now);
  ok("rp.gate-ok", ph3[0].content.indexOf("【你们的梗】") >= 0 && ph3[0].content.indexOf("【他的火气】") < 0);
  delete storage[jokes.KEY];

  // 接线审计：greetCheck 裂痕不开场分享热搜；buildPayload 玩梗双路门控扩 rp + 软提示注入
  const cf11 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.rp-wire", cf11.indexOf("repair.ruptureState(messages, now0)") >= 0 && cf11.indexOf("? \"\" : trending.greetShare(now0)") >= 0);
  ok("audit.rp-gate", cf11.indexOf("const rp = repair.ruptureState(history, now0)") >= 0 && cf11.indexOf("(fuBlock || pmBlock || down || cold || rp) ? \"\" : jokes.block") >= 0 && cf11.indexOf("(down || cold || rp ? \"\" : jokes.selectJoke") >= 0);
  ok("audit.rp-note", cf11.indexOf("repair.note(history, now0)") >= 0);
});

asyncTests.push(async function testRhythm() {
  // ---- rhythm.js：他的作息（v1.30.0，时间戳→熬夜画像：连着深夜在线她心疼催睡）----
  const rhythm = require("../miniprogram/utils/rhythm");
  const now = new Date("2026-11-26T21:00:00").getTime();
  const H = 3600 * 1000;
  function mk(content, ts, failed) { return { role: "user", content: content, ts: ts, failed: !!failed }; }

  // 深夜命中：00:00–05:30 算，5:30 后和白天不算（5 点后是早起不是熬夜）
  eq("rh.hit-2am", rhythm.nightHit(now - 19 * H), true); // 今天凌晨 2 点
  eq("rh.hit-529am", rhythm.nightHit(now - 15.5 * H - 60 * 1000), true); // 05:29 边界内
  eq("rh.hit-530am", rhythm.nightHit(now - 15.5 * H), false); // 05:30 边界外
  eq("rh.hit-day", rhythm.nightHit(now - 3 * H), false); // 白天
  eq("rh.hit-late-night", rhythm.nightHit(now - 2 * H), false); // 前一晚 19 点不是深夜

  // 画像现算：天数/条数/最近深夜小时
  const late = rhythm.nightPattern([mk("睡不着", now - 19 * H), mk("嗯", now - 10 * H), mk("还是很精神", now - 43 * H), mk("今天吃了火锅", now - H)], now);
  ok("rh.pat-late", !!late && late.days === 2 && late.nightCount === 2 && Math.abs(late.latestHour - 2) < 0.01);
  const single = rhythm.nightPattern([mk("睡不着", now - 20 * H), mk("还不困", now - 19 * H)], now);
  ok("rh.pat-single", !!single && single.days === 1 && single.nightCount === 2); // 同一夜多条只算一天
  const three = rhythm.nightPattern([mk("睡不着", now - 19 * H), mk("嗯", now - 43 * H), mk("哦", now - 68 * H)], now);
  ok("rh.pat-three", !!three && three.days === 3);
  eq("rh.pat-none", rhythm.nightPattern([mk("早上好", now - H), mk("中午吃啥", now - 5 * H)], now), null);
  eq("rh.pat-empty", rhythm.nightPattern([], now), null);
  eq("rh.pat-failed", rhythm.nightPattern([mk("睡不着", now - 19 * H, true)], now), null);
  eq("rh.pat-expired", rhythm.nightPattern([mk("睡不着", now - 100 * H)], now), null); // 超 3 天不算
  eq("rh.pat-ai", rhythm.nightPattern([{ role: "ai", content: "你怎么还不睡", ts: now - 19 * H }], now), null); // 她的话不算

  // 小时口语化：禁精确分
  eq("rh.hour-pm", rhythm.hourFuzzy(2.0), "2点多");
  eq("rh.hour-zero", rhythm.hourFuzzy(0.5), "刚过零点");
  eq("rh.hour-dawn", rhythm.hourFuzzy(5.4), "快天亮");

  // 分级软提示：连着 ≥2 天深夜=心疼催睡别唠叨；偶发=顺口一句；无=空串
  const nLate = rhythm.note([mk("睡不着", now - 19 * H), mk("还是很精神", now - 43 * H)], now);
  ok("rh.note-late", nLate.indexOf("【他的作息】") >= 0 && nLate.indexOf("心疼") >= 0 && nLate.indexOf("别说教") >= 0 && nLate.indexOf("2点多") >= 0);
  const nSingle = rhythm.note([mk("睡不着", now - 20 * H)], now);
  ok("rh.note-single", nSingle.indexOf("【他的作息】") >= 0 && nSingle.indexOf("顺口提一句") >= 0);
  eq("rh.note-none", rhythm.note([mk("早上好", now - H)], now), "");

  // 接线审计：buildPayload 注入【他的作息】软提示（纯软提示无硬门控）
  const cf12 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.rh-wire", cf12.indexOf("require(\"./rhythm\")") >= 0 && cf12.indexOf("rhythm.note(history, now0)") >= 0);
});

asyncTests.push(async function testJealousy() {
  // ---- jealousy.js：她的吃醋（v1.31.0，三角信号→小小闹一下，别查岗别审问）----
  const jealousy = require("../miniprogram/utils/jealousy");
  const now = Date.now();
  const H = 3600 * 1000;
  function mk(content, ts, failed) { return { role: "user", content: content, ts: ts, failed: !!failed }; }

  // 三角信号命中：显式词 + 约会组合
  eq("jz.hit-explicit", jealousy.jealousHit("今天碰到我前女友了"), true);
  eq("jz.hit-dinner", jealousy.jealousHit("跟女同事吃饭去了"), true);
  eq("jz.hit-date", jealousy.jealousHit("和别的女生看电影去了"), true);
  eq("jz.hit-match", jealousy.jealousHit("家里安排了个相亲"), true);
  eq("jz.hit-moonlight", jealousy.jealousHit("我的白月光啊"), true);
  eq("jz.no-hit-work", jealousy.jealousHit("和女同事开会到六点"), false); // 非约会动词不收
  eq("jz.no-hit-work2", jealousy.jealousHit("女同事说方案过了"), false); // 单独提及无约会动作
  eq("jz.no-hit-family", jealousy.jealousHit("跟我姐逛街吃饭去了"), false); // 家人不是威胁源
  eq("jz.no-hit-normal", jealousy.jealousHit("今天吃了火锅"), false);
  eq("jz.no-hit-empty", jealousy.jealousHit(""), false);

  // 窗口判定 + 软提示
  eq("jz.win-none", jealousy.jealousWindow([mk("今天吃了火锅", now - H)], now), false);
  eq("jz.win-hit", jealousy.jealousWindow([mk("跟女同事吃饭去了", now - H)], now), true);
  eq("jz.win-failed", jealousy.jealousWindow([mk("跟女同事吃饭去了", now - H, true)], now), false);
  eq("jz.win-expired", jealousy.jealousWindow([mk("跟女同事吃饭去了", now - 13 * H)], now), false);
  eq("jz.win-empty", jealousy.jealousWindow([], now), false);
  const nj = jealousy.note([mk("跟女同事吃饭去了", now - H)], now);
  ok("jz.note-hit", nj.indexOf("【小情绪】") >= 0 && nj.indexOf("吃个醋") >= 0 && nj.indexOf("别查岗") >= 0 && nj.indexOf("别审问") >= 0);
  eq("jz.note-none", jealousy.note([mk("今天吃了火锅", now - H)], now), "");

  // 接线审计：buildPayload 注入【小情绪】软提示
  const cf13 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.jz-wire", cf13.indexOf("require(\"./jealousy\")") >= 0 && cf13.indexOf("jealousy.note(history, now0)") >= 0);
});

asyncTests.push(async function testPledge() {
  // ---- pledge.js：他的承诺账本（v1.32.0，promises 镜像：他答应她的事她上心等着）----
  const pledge = require("../miniprogram/utils/pledge");
  const now = Date.now();
  const D = 24 * 3600 * 1000;

  // pickClause：双条件（时间词+给她动作）+ 排除（条件句/回忆/数字/长度）
  eq("pl.pick-hit", pledge.pickClause("下次带你去吃火锅"), "下次带你去吃火锅");
  eq("pl.pick-hit2", pledge.pickClause("你等我来了我给你做你爱吃的"), "你等我来了我给你做你爱吃的");
  eq("pl.no-cond", pledge.pickClause("要是有空我带你去"), "");
  eq("pl.no-question", pledge.pickClause("要不要我带你去?"), "");
  eq("pl.no-memory", pledge.pickClause("上次带你去的那家真好吃"), "");
  eq("pl.no-regret", pledge.pickClause("本来想带你去"), "");
  eq("pl.no-digit", pledge.pickClause("明天带你去看3D电影"), "");
  eq("pl.no-give", pledge.pickClause("周末加班到晚上"), "");
  eq("pl.no-time", pledge.pickClause("我想给你做顿饭"), "");
  eq("pl.no-empty", pledge.pickClause(""), "");

  // fromText 入账 + 去重刷新 + 分句排除
  wx.setStorageSync(pledge.KEY, []);
  eq("pl.from-add", pledge.fromText("下次带你去吃火锅。明天要是下雨就不去了", now), 1);
  eq("pl.from-len", pledge.load().length, 1);
  eq("pl.from-dup", pledge.fromText("下次带你去吃火锅", now + 3600 * 1000), 0); // dup 刷新不算新
  eq("pl.from-dup-len", pledge.load().length, 1);
  eq("pl.from-dup-at", pledge.load()[0].at, now + 3600 * 1000);
  eq("pl.from-empty", pledge.fromText("", now), 0);

  // due 三档：隔天才提醒 / 催过隔 3 天 / 拖 5 天放下 + 先记的先提
  wx.setStorageSync(pledge.KEY, [{ text: "下次带你去吃火锅", at: now - 2 * D, reminded: 0 }]);
  ok("pl.due-first", !!pledge.due(null, now));
  wx.setStorageSync(pledge.KEY, [{ text: "下次带你去吃火锅", at: now - 0.5 * D, reminded: 0 }]);
  eq("pl.due-too-soon", pledge.due(null, now), null);
  wx.setStorageSync(pledge.KEY, [{ text: "下次带你去吃火锅", at: now - 2 * D, reminded: now - 1 * D }]);
  eq("pl.due-again-cool", pledge.due(null, now), null);
  wx.setStorageSync(pledge.KEY, [{ text: "下次带你去吃火锅", at: now - 2 * D, reminded: now - 4 * D }]);
  ok("pl.due-again-late", !!pledge.due(null, now));
  wx.setStorageSync(pledge.KEY, [{ text: "下次带你去吃火锅", at: now - 6 * D, reminded: 0 }]);
  eq("pl.due-dropped", pledge.due(null, now), null);
  wx.setStorageSync(pledge.KEY, [{ text: "下次带你去吃火锅", at: now - 2 * D, reminded: 0 }, { text: "周末给你带那本书", at: now - 3 * D, reminded: 0 }]);
  eq("pl.due-oldest", pledge.due(null, now).text, "下次带你去吃火锅"); // 最新记的先提（同 promises）

  // block 注入 + reminded 落账 + 没到期空串
  wx.setStorageSync(pledge.KEY, [{ text: "下次带你去吃火锅", at: now - 2 * D, reminded: 0 }]);
  const pb = pledge.block(now);
  ok("pl.block-hit", pb.indexOf("【他答应你的事】") >= 0 && pb.indexOf("下次带你去吃火锅") >= 0 && pb.indexOf("别催债") >= 0 && pb.indexOf("别翻旧账") >= 0);
  eq("pl.block-reminded", pledge.load()[0].reminded, now);
  wx.setStorageSync(pledge.KEY, [{ text: "下次带你去吃火锅", at: now - 0.2 * D, reminded: 0 }]);
  eq("pl.block-quiet", pledge.block(now), "");
  wx.setStorageSync(pledge.KEY, []);

  // 接线审计：onUserText 入账 + buildPayload 注入
  const cf14 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.pl-wire", cf14.indexOf("require(\"./pledge\")") >= 0 && cf14.indexOf("pledge.fromText(text, now0)") >= 0 && cf14.indexOf("pledge.block(now0)") >= 0);
});

asyncTests.push(async function testBusy() {
  // ---- busy.js：他的忙线（v1.33.0，事前声明→体谅收敛；与 will 事后推断正交）----
  const busy = require("../miniprogram/utils/busy");
  const now = Date.now();
  const H = 3600 * 1000;
  function mk(content, ts, failed) { return { role: "user", content: content, ts: ts, failed: !!failed }; }

  // busyHit：高置信正事信号 + 否定排除
  eq("bs.hit-ot", busy.busyHit("今晚要加班"), true);
  eq("bs.hit-trip", busy.busyHit("下周去上海出差"), true);
  eq("bs.hit-meet", busy.busyHit("下午要开会，晚上还有会"), true);
  eq("bs.hit-sprint", busy.busyHit("项目冲刺期，忙疯了"), true);
  eq("bs.hit-exam", busy.busyHit("期末周，天天泡图书馆通宵"), true);
  eq("bs.no-negate", busy.busyHit("今晚不加班"), false);
  eq("bs.no-negate2", busy.busyHit("最近不忙，闲得很"), false);
  eq("bs.no-plain", busy.busyHit("有点事要忙"), false); // 裸「忙」不收
  eq("bs.no-normal", busy.busyHit("刚吃完饭"), false);
  eq("bs.no-empty", busy.busyHit(""), false);

  // busyCount：窗口 3 条 12h + 分级
  eq("bs.cnt-0", busy.busyCount([mk("刚吃完饭", now - H)], now), 0);
  eq("bs.cnt-1", busy.busyCount([mk("今晚要加班", now - H)], now), 1);
  eq("bs.cnt-2", busy.busyCount([mk("今晚要加班", now - 3 * H), mk("还赶项目", now - 2 * H)], now), 2);
  eq("bs.cnt-negate", busy.busyCount([mk("今晚要加班", now - 3 * H), mk("算了不加班了", now - H)], now), 1);
  eq("bs.cnt-failed", busy.busyCount([mk("今晚要加班", now - H, true)], now), 0);
  eq("bs.cnt-expired", busy.busyCount([mk("今晚要加班", now - 13 * H)], now), 0);
  eq("bs.cnt-ai", busy.busyCount([{ role: "ai", content: "你加班辛苦了", ts: now - H }], now), 0);
  eq("bs.cnt-empty", busy.busyCount([], now), 0);

  // note 分级
  const n1 = busy.note([mk("今晚要加班", now - H)], now);
  ok("bs.note-1", n1.indexOf("【他的忙线】") >= 0 && n1.indexOf("别追问细节") >= 0 && n1.indexOf("求他办") >= 0);
  const n2 = busy.note([mk("今晚要加班", now - 3 * H), mk("还在赶项目", now - H)], now);
  ok("bs.note-2", n2.indexOf("别发长篇") >= 0 && n2.indexOf("别表现出等待感") >= 0);
  eq("bs.note-0", busy.note([mk("刚吃完饭", now - H)], now), "");

  // 接线审计：buildPayload 注入【他的忙线】软提示（纯软提示无硬门控）
  const cf15 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.bs-wire", cf15.indexOf("require(\"./busy\")") >= 0 && cf15.indexOf("busy.note(history, now0)") >= 0);
});

asyncTests.push(async function testSick() {
  // ---- sick.js：他的小病痛（v1.34.0，事前声明→关心升级；与 busy 收敛体谅正交）----
  const sick = require("../miniprogram/utils/sick");
  const now = Date.now();
  const H = 3600 * 1000;
  function mk(content, ts, failed) { return { role: "user", content: content, ts: ts, failed: !!failed }; }

  // sickHit：高置信身体信号 + 报平安排除
  eq("sk.hit-head", sick.sickHit("有点头疼"), true);
  eq("sk.hit-fever", sick.sickHit("好像发烧了"), true);
  eq("sk.hit-stomach", sick.sickHit("中午吃坏肚子了，拉肚子"), true);
  eq("sk.hit-sleep", sick.sickHit("昨晚又失眠了"), true);
  eq("sk.hit-vague", sick.sickHit("今天浑身不舒服"), true);
  eq("sk.no-recover", sick.sickHit("烧退了没事了"), false);
  eq("sk.no-recover2", sick.sickHit("好多了，不用担心"), false);
  eq("sk.no-tired", sick.sickHit("好累啊"), false); // 裸「累」太宽不收
  eq("sk.no-normal", sick.sickHit("刚吃完午饭"), false);
  eq("sk.no-empty", sick.sickHit(""), false);

  // sickCount：窗口 3 条 12h + 分级
  eq("sk.cnt-0", sick.sickCount([mk("刚吃完午饭", now - H)], now), 0);
  eq("sk.cnt-1", sick.sickCount([mk("有点头疼", now - H)], now), 1);
  eq("sk.cnt-2", sick.sickCount([mk("有点头疼", now - 3 * H), mk("还咳嗽", now - H)], now), 2);
  eq("sk.cnt-recover", sick.sickCount([mk("有点头疼", now - 3 * H), mk("好多了", now - H)], now), 1);
  eq("sk.cnt-failed", sick.sickCount([mk("有点头疼", now - H, true)], now), 0);
  eq("sk.cnt-expired", sick.sickCount([mk("有点头疼", now - 13 * H)], now), 0);
  eq("sk.cnt-empty", sick.sickCount([], now), 0);

  // note 分级
  const s1 = sick.note([mk("有点头疼", now - H)], now);
  ok("sk.note-1", s1.indexOf("【他的身体】") >= 0 && s1.indexOf("别连环追问") >= 0 && s1.indexOf("查户口") >= 0);
  const s2 = sick.note([mk("有点头疼", now - 3 * H), mk("还咳嗽", now - H)], now);
  ok("sk.note-2", s2.indexOf("围着照顾他转") >= 0 && s2.indexOf("开玩笑逗他") >= 0);
  eq("sk.note-0", sick.note([mk("刚吃完午饭", now - H)], now), "");

  // 接线审计：buildPayload 注入【他的身体】软提示（纯软提示无硬门控）
  const cf16 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.sk-wire", cf16.indexOf("require(\"./sick\")") >= 0 && cf16.indexOf("sick.note(history, now0)") >= 0);
});

// ---- 23b. cheer.js：她的报喜时刻（v1.35.0，busy/sick 的收束闭环——忙完了/退烧了/考过了她真心庆祝）----
asyncTests.push(async function testCheer() {
  const cheer = require("../miniprogram/utils/cheer");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // cheerHit：忙线解除+病痛解除+成绩喜讯，否定句整条排除
  eq("ch.hit-done", cheer.cheerHit("终于忙完了"), true);
  eq("ch.hit-fever", cheer.cheerHit("烧退了，好多了"), true);
  eq("ch.hit-exam", cheer.cheerHit("考过了！"), true);
  eq("ch.hit-offer", cheer.cheerHit("拿到offer了"), true);
  eq("ch.hit-offwork", cheer.cheerHit("刚下班了"), true);
  eq("ch.no-notyet", cheer.cheerHit("还没说考过了"), false); // NOT_RE「还没」整条排除
  eq("ch.no-fail", cheer.cheerHit("涨薪没批，还没消息"), false);
  eq("ch.no-pending", cheer.cheerHit("快考完了，有点紧张"), false); // 将考不算已考
  eq("ch.no-sad", cheer.cheerHit("别提了，说好今天早点睡"), false);
  eq("ch.no-normal", cheer.cheerHit("刚吃完晚饭"), false);
  eq("ch.no-empty", cheer.cheerHit(""), false);

  // cheerCount：窗口 3 条 12h + 失败/过期不算
  eq("ch.cnt-0", cheer.cheerCount([mk("刚吃完晚饭", now - H)], now), 0);
  eq("ch.cnt-1", cheer.cheerCount([mk("终于忙完了", now - H)], now), 1);
  eq("ch.cnt-2", cheer.cheerCount([mk("项目上线了", now - 3 * H), mk("考过了", now - H)], now), 2);
  eq("ch.cnt-mixed", cheer.cheerCount([mk("终于忙完了", now - 3 * H), mk("还没结束呢", now - H)], now), 1);
  eq("ch.cnt-failed", cheer.cheerCount([mk("终于忙完了", now - H, true)], now), 0);
  eq("ch.cnt-expired", cheer.cheerCount([mk("终于忙完了", now - 13 * H)], now), 0);
  eq("ch.cnt-empty", cheer.cheerCount([], now), 0);

  // note：1 次=庆祝一句按类型给分寸；≥2 次=围着高兴转
  const c1 = cheer.note([mk("终于忙完了", now - H)], now);
  ok("ch.note-1", c1.indexOf("【他的喜讯】") >= 0 && c1.indexOf("别趁机提要求") >= 0 && c1.indexOf("庆祝") >= 0);
  const c2 = cheer.note([mk("项目上线了", now - 3 * H), mk("考过了", now - H)], now);
  ok("ch.note-2", c2.indexOf("围着高兴转") >= 0 && c2.indexOf("别扫兴") >= 0);
  eq("ch.note-0", cheer.note([mk("刚吃完晚饭", now - H)], now), "");

  // 接线审计：buildPayload 注入【他的喜讯】软提示（纯软提示无硬门控）
  const cf17 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ch-wire", cf17.indexOf("require(\"./cheer\")") >= 0 && cf17.indexOf("cheer.note(history, now0)") >= 0);
});

// ---- 23c. goodnight.js：她的晚安收尾（v1.36.0，他说睡了/晚安/困了她乖乖收尾不恋战；「睡不着」归 sick 不抢活）----
asyncTests.push(async function testGoodnight() {
  const goodnight = require("../miniprogram/utils/goodnight");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // nightHit：晚安/睡了/困了/洗漱家族；睡不着/失眠归 sick（NOT_RE 排除）
  eq("gn.hit-goodnight", goodnight.nightHit("晚安"), true);
  eq("gn.hit-asleep", goodnight.nightHit("我先睡了"), true);
  eq("gn.hit-sleepy", goodnight.nightHit("好困啊"), true);
  eq("gn.hit-wash", goodnight.nightHit("去洗漱了，待会睡"), true);
  eq("gn.no-insomnia", goodnight.nightHit("又睡不着了"), false); // 病痛归 sick
  eq("gn.no-awake", goodnight.nightHit("今晚还不睡，追剧呢"), false);
  eq("gn.no-yawnkeep", goodnight.nightHit("困是困，还不想睡"), false); // 陪伴不是结束
  eq("gn.no-normal", goodnight.nightHit("刚吃完晚饭"), false);
  eq("gn.no-empty", goodnight.nightHit(""), false);

  // nightCount：窗口 3 条 12h + 失败/过期不算
  eq("gn.cnt-0", goodnight.nightCount([mk("刚吃完晚饭", now - H)], now), 0);
  eq("gn.cnt-1", goodnight.nightCount([mk("晚安", now - H)], now), 1);
  eq("gn.cnt-2", goodnight.nightCount([mk("好困", now - 3 * H), mk("我先睡了", now - H)], now), 2);
  eq("gn.cnt-mixed", goodnight.nightCount([mk("晚安", now - 3 * H), mk("还没睡呢", now - H)], now), 1);
  eq("gn.cnt-failed", goodnight.nightCount([mk("晚安", now - H, true)], now), 0);
  eq("gn.cnt-expired", goodnight.nightCount([mk("晚安", now - 13 * H)], now), 0);
  eq("gn.cnt-empty", goodnight.nightCount([], now), 0);

  // note：1 次=道晚安一句软的就够；≥2 次=纯收尾轮
  const g1 = goodnight.note([mk("晚安", now - H)], now);
  ok("gn.note-1", g1.indexOf("【他的晚安】") >= 0 && g1.indexOf("别抛新话题") >= 0 && g1.indexOf("做个好梦") >= 0);
  const g2 = goodnight.note([mk("好困", now - 3 * H), mk("我先睡了", now - H)], now);
  ok("gn.note-2", g2.indexOf("纯收尾") >= 0 && g2.indexOf("别表现出等他回") >= 0);
  eq("gn.note-0", goodnight.note([mk("刚吃完晚饭", now - H)], now), "");

  // 接线审计：buildPayload 注入【他的晚安】软提示（纯软提示无硬门控）
  const cf18 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.gn-wire", cf18.indexOf("require(\"./goodnight\")") >= 0 && cf18.indexOf("goodnight.note(history, now0)") >= 0);
});

// ---- 23d. share.js：她接住他的分享（v1.37.0，他说在追/在玩/安利她好奇接住，敷衍=穿帮）----
asyncTests.push(async function testShare() {
  const share = require("../miniprogram/utils/share");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // shareHit：主语组合「我在追/玩」+ 安利/入坑/上头家族；负面评价排除
  eq("sh.hit-chase", share.shareHit("我最近在追一部剧"), true);
  eq("sh.hit-play", share.shareHit("我在玩一个新游戏，贼上头"), true);
  eq("sh.hit-rec", share.shareHit("安利你一部电影"), true);
  eq("sh.hit-pit", share.shareHit("入坑了，这个番真好看"), true);
  eq("sh.hit-together", share.shareHit("这游戏可以一起玩"), true);
  eq("sh.no-neg", share.shareHit("那剧我弃了，不好看"), false); // 负面评价不是分享
  eq("sh.no-quit", share.shareHit("玩腻了退坑了"), false);
  eq("sh.no-praise", share.shareHit("你真好看"), false); // 夸她不命中 RE
  eq("sh.no-normal", share.shareHit("刚吃完晚饭"), false);
  eq("sh.no-empty", share.shareHit(""), false);

  // shareCount：窗口 3 条 12h + 失败/过期不算
  eq("sh.cnt-0", share.shareCount([mk("刚吃完晚饭", now - H)], now), 0);
  eq("sh.cnt-1", share.shareCount([mk("我最近在追一部剧", now - H)], now), 1);
  eq("sh.cnt-2", share.shareCount([mk("入坑了个游戏", now - 3 * H), mk("在听一个乐队", now - H)], now), 2);
  eq("sh.cnt-mixed", share.shareCount([mk("在追一部剧", now - 3 * H), mk("那游戏我弃了", now - H)], now), 1);
  eq("sh.cnt-failed", share.shareCount([mk("在追一部剧", now - H, true)], now), 0);
  eq("sh.cnt-expired", share.shareCount([mk("在追一部剧", now - 13 * H)], now), 0);
  eq("sh.cnt-empty", share.shareCount([], now), 0);

  // note：1 次=接住话题球别敷衍；≥2 次=跟着他的兴致走
  const s1 = share.note([mk("我最近在追一部剧", now - H)], now);
  ok("sh.note-1", s1.indexOf("【他的分享】") >= 0 && s1.indexOf("话题球") >= 0 && s1.indexOf("别敷衍") >= 0);
  const s2 = share.note([mk("入坑了个游戏", now - 3 * H), mk("在听一个乐队", now - H)], now);
  ok("sh.note-2", s2.indexOf("跟着他的兴致走") >= 0 && s2.indexOf("让他多讲讲") >= 0);
  eq("sh.note-0", share.note([mk("刚吃完晚饭", now - H)], now), "");

  // 接线审计：buildPayload 注入【他的分享】软提示（纯软提示无硬门控）
  const cf19 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.sh-wire", cf19.indexOf("require(\"./share\")") >= 0 && cf19.indexOf("share.note(history, now0)") >= 0);
});

// ---- 23e. setback.js：她的心疼他的不顺（v1.38.0，cheer 的正交镜像——面试挂了/考砸了她先心疼不讲道理）----
asyncTests.push(async function testSetback() {
  const setback = require("../miniprogram/utils/setback");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // setbackHit：已发生的坏结果；将然焦虑/虚惊整条排除
  eq("sb.hit-fail", setback.setbackHit("面试挂了"), true);
  eq("sb.hit-exam", setback.setbackHit("考砸了，心态崩了"), true);
  eq("sb.hit-axe", setback.setbackHit("我们组被裁了"), true);
  eq("sb.hit-mess", setback.setbackHit("方案搞砸了，被骂了一顿"), true);
  eq("sb.hit-money", setback.setbackHit("股票亏了不少"), true);
  eq("sb.no-hypo", setback.setbackHit("万一挂了怎么办"), false); // 将然焦虑不是心疼锚点
  eq("sb.no-close", setback.setbackHit("差点把文件搞砸，还好没"), false); // 虚惊不算
  eq("sb.no-safe", setback.setbackHit("还好没被刷下来"), false);
  eq("sb.no-normal", setback.setbackHit("刚吃完晚饭"), false);
  eq("sb.no-empty", setback.setbackHit(""), false);

  // setbackCount：窗口 3 条 12h + 失败/过期不算
  eq("sb.cnt-0", setback.setbackCount([mk("刚吃完晚饭", now - H)], now), 0);
  eq("sb.cnt-1", setback.setbackCount([mk("面试挂了", now - H)], now), 1);
  eq("sb.cnt-2", setback.setbackCount([mk("项目黄了", now - 3 * H), mk("考砸了", now - H)], now), 2);
  eq("sb.cnt-mixed", setback.setbackCount([mk("面试挂了", now - 3 * H), mk("还好没迟到", now - H)], now), 1);
  eq("sb.cnt-failed", setback.setbackCount([mk("面试挂了", now - H, true)], now), 0);
  eq("sb.cnt-expired", setback.setbackCount([mk("面试挂了", now - 13 * H)], now), 0);
  eq("sb.cnt-empty", setback.setbackCount([], now), 0);

  // note：1 次=先心疼不讲道理；≥2 次=跟着情绪走别说教
  const b1 = setback.note([mk("面试挂了", now - H)], now);
  ok("sb.note-1", b1.indexOf("【他的不顺】") >= 0 && b1.indexOf("别急着讲道理") >= 0 && b1.indexOf("早知道") >= 0);
  const b2 = setback.note([mk("项目黄了", now - 3 * H), mk("考砸了", now - H)], now);
  ok("sb.note-2", b2.indexOf("跟着他的情绪走") >= 0 && b2.indexOf("拿别人比较") >= 0);
  eq("sb.note-0", setback.note([mk("刚吃完晚饭", now - H)], now), "");

  // 接线审计：buildPayload 注入【他的不顺】软提示（纯软提示无硬门控）
  const cf20 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.sb-wire", cf20.indexOf("require(\"./setback\")") >= 0 && cf20.indexOf("setback.note(history, now0)") >= 0);
});

// ---- 23f. advice.js：她认真接他的求助（v1.39.0，他求她拿主意她敢给真意见，讨好踢回=穿帮）----
asyncTests.push(async function testAdvice() {
  const advice = require("../miniprogram/utils/advice");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // adviceHit：求助信号；明确拒绝帮助排除
  eq("ad.hit-pick", advice.adviceHit("这两个手机帮我选哪个"), true);
  eq("ad.hit-what", advice.adviceHit("你说我该怎么办呀"), true);
  eq("ad.hit-look", advice.adviceHit("帮我看看这份方案"), true);
  eq("ad.hit-mind", advice.adviceHit("你帮我拿个主意吧"), true);
  eq("ad.hit-view", advice.adviceHit("你觉得呢？"), true);
  eq("ad.no-refuse", advice.adviceHit("不用你帮我，我自己来"), false); // 拒绝帮助
  eq("ad.no-normal", advice.adviceHit("刚吃完晚饭"), false);
  eq("ad.no-empty", advice.adviceHit(""), false);

  // adviceCount：窗口 3 条 12h + 失败/过期不算
  eq("ad.cnt-0", advice.adviceCount([mk("刚吃完晚饭", now - H)], now), 0);
  eq("ad.cnt-1", advice.adviceCount([mk("帮我选哪个", now - H)], now), 1);
  eq("ad.cnt-2", advice.adviceCount([mk("帮我看看这个", now - 3 * H), mk("到底怎么办啊", now - H)], now), 2);
  eq("ad.cnt-mixed", advice.adviceCount([mk("帮我选哪个", now - 3 * H), mk("不用你帮这个", now - H)], now), 1);
  eq("ad.cnt-failed", advice.adviceCount([mk("帮我选哪个", now - H, true)], now), 0);
  eq("ad.cnt-expired", advice.adviceCount([mk("帮我选哪个", now - 13 * H)], now), 0);
  eq("ad.cnt-empty", advice.adviceCount([], now), 0);

  // note：1 次=敢表态别和稀泥；≥2 次=帮拆开给明确倾向
  const a1 = advice.note([mk("帮我选哪个", now - H)], now);
  ok("ad.note-1", a1.indexOf("【他的求助】") >= 0 && a1.indexOf("踢回给他") >= 0 && a1.indexOf("穿帮") >= 0);
  const a2 = advice.note([mk("帮我看看这个", now - 3 * H), mk("到底怎么办啊", now - H)], now);
  ok("ad.note-2", a2.indexOf("把选择拆开") >= 0 && a2.indexOf("明确的倾向") >= 0);
  eq("ad.note-0", advice.note([mk("刚吃完晚饭", now - H)], now), "");

  // 接线审计：buildPayload 注入【他的求助】软提示（纯软提示无硬门控）
  const cf21 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ad-wire", cf21.indexOf("require(\"./advice\")") >= 0 && cf21.indexOf("advice.note(history, now0)") >= 0);
});

// ---- 22b. care.js：她看见他的用心（v1.40.0，他做了事给她→看见+具体夸，别空泛敷衍挑刺）----
asyncTests.push(async function testCare() {
  const care = require("../miniprogram/utils/care");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // careHit：给你X了（完成时）/ 我X好了（自身展示）；没做/想做/打算排除
  eq("ca.hit-give", care.careHit("给你做了饭"), true);
  eq("ca.hit-bring", care.careHit("给你带了奶茶"), true);
  eq("ca.hit-buy", care.careHit("给你买了条围巾"), true);
  eq("ca.hit-fix", care.careHit("我修好了路由器"), true);
  eq("ca.hit-done", care.careHit("我把桌子搞定了"), true);
  eq("ca.hit-clean", care.careHit("我打扫完了卫生"), true);
  eq("ca.no-notdone", care.careHit("菜没做成，糊了"), false); // 没做
  eq("ca.no-want", care.careHit("我想做给你吃"), false); // 想做=将然
  eq("ca.no-plan", care.careHit("打算给你买礼物"), false); // 打算=pledge 域
  eq("ca.no-normal", care.careHit("刚吃完晚饭"), false);
  eq("ca.no-empty", care.careHit(""), false);

  // careCount：窗口 3 条 12h + 失败/过期不算
  eq("ca.cnt-0", care.careCount([mk("刚吃完晚饭", now - H)], now), 0);
  eq("ca.cnt-1", care.careCount([mk("给你做了饭", now - H)], now), 1);
  eq("ca.cnt-2", care.careCount([mk("给你带了奶茶", now - 3 * H), mk("我修好了路由器", now - H)], now), 2);
  eq("ca.cnt-mixed", care.careCount([mk("给你带了奶茶", now - 3 * H), mk("想做给你吃", now - H)], now), 1);
  eq("ca.cnt-failed", care.careCount([mk("给你做了饭", now - H, true)], now), 0);
  eq("ca.cnt-expired", care.careCount([mk("给你做了饭", now - 13 * H)], now), 0);
  eq("ca.cnt-empty", care.careCount([], now), 0);

  // note：1 次=看见+具体夸；≥2 次=多看见多夸别挑刺
  const c1 = care.note([mk("给你做了饭", now - H)], now);
  ok("ca.note-1", c1.indexOf("【他的用心】") >= 0 && c1.indexOf("被看见") >= 0 && c1.indexOf("具体夸") >= 0);
  const c2 = care.note([mk("给你带了奶茶", now - 3 * H), mk("我修好了路由器", now - H)], now);
  ok("ca.note-2", c2.indexOf("多看见多夸") >= 0 && c2.indexOf("别挑刺") >= 0);
  eq("ca.note-0", care.note([mk("刚吃完晚饭", now - H)], now), "");

  // 接线审计：buildPayload 注入【他的用心】软提示（纯软提示无硬门控）
  const cf22 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ca-wire", cf22.indexOf("require(\"./care\")") >= 0 && cf22.indexOf("care.note(history, now0)") >= 0);
});

// ---- 22c. road.js：她叮嘱他开车（v1.41.0，他驾驶中→收短+安全叮嘱，乘客不误伤）----
asyncTests.push(async function testRoad() {
  const road = require("../miniprogram/utils/road");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // roadHit：他驾驶中；乘客/家人开/没开排除
  eq("rd.hit-drive", road.roadHit("在开车，先不说了"), true);
  eq("rd.hit-self", road.roadHit("自驾回去呢"), true);
  eq("rd.hit-going", road.roadHit("开车回去路上"), true);
  eq("rd.hit-back", road.roadHit("开车回来ing"), true);
  eq("rd.no-passenger", road.roadHit("坐车回家呢"), false); // 乘客可正常聊
  eq("rd.no-taxi", road.roadHit("打车回来了"), false); // 网约车他不是司机
  eq("rd.no-family", road.roadHit("我爸开车来接我"), false); // 家人开
  eq("rd.no-notyet", road.roadHit("先不开车，坐地铁"), false); // 没开
  eq("rd.no-normal", road.roadHit("刚吃完晚饭"), false);
  eq("rd.no-empty", road.roadHit(""), false);

  // roadCount：窗口 3 条 12h + 失败/过期不算
  eq("rd.cnt-0", road.roadCount([mk("刚吃完晚饭", now - H)], now), 0);
  eq("rd.cnt-1", road.roadCount([mk("在开车，先不说了", now - H)], now), 1);
  eq("rd.cnt-2", road.roadCount([mk("自驾回去呢", now - 3 * H), mk("还在路上开着车", now - H)], now), 2);
  eq("rd.cnt-mixed", road.roadCount([mk("在开车", now - 3 * H), mk("打车回来了", now - H)], now), 1);
  eq("rd.cnt-failed", road.roadCount([mk("在开车", now - H, true)], now), 0);
  eq("rd.cnt-expired", road.roadCount([mk("在开车", now - 13 * H)], now), 0);
  eq("rd.cnt-empty", road.roadCount([], now), 0);

  // note：1 次=叮嘱安全+收短；≥2 次=还在路上纯收短
  const r1 = road.note([mk("在开车，先不说了", now - H)], now);
  ok("rd.note-1", r1.indexOf("【他在开车】") >= 0 && r1.indexOf("安全") >= 0 && r1.indexOf("别抛问题") >= 0);
  const r2 = road.note([mk("自驾回去呢", now - 3 * H), mk("还在路上开着车", now - H)], now);
  ok("rd.note-2", r2.indexOf("纯收短") >= 0 && r2.indexOf("别抛任何问题") >= 0);
  eq("rd.note-0", road.note([mk("刚吃完晚饭", now - H)], now), "");

  // 接线审计：buildPayload 注入【他在开车】软提示（纯软提示无硬门控）
  const cf23 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.rd-wire", cf23.indexOf("require(\"./road\")") >= 0 && cf23.indexOf("road.note(history, now0)") >= 0);
});

// ---- 22d. vent.js：她站在他这边（v1.42.0，他抱怨他人→站队陪骂，不当公平裁判）----
asyncTests.push(async function testVent() {
  const vent = require("../miniprogram/utils/vent");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // ventHit：强被冒犯情绪；气到可爱撒娇排除
  eq("vt.hit-angry", vent.ventHit("领导真的气死我了"), true);
  eq("vt.hit-served", vent.ventHit("服了，这什么人啊"), true);
  eq("vt.hit-absurd", vent.ventHit("太离谱了这个客户"), true);
  eq("vt.hit-annoy", vent.ventHit("烦死了，又是他"), true);
  eq("vt.hit-tolerate", vent.ventHit("受不了了，一天天的"), true);
  eq("vt.no-cute", vent.ventHit("他气到可爱的样子好可爱"), false); // 撒娇不是吐槽
  eq("vt.no-normal", vent.ventHit("刚吃完晚饭"), false);
  eq("vt.no-empty", vent.ventHit(""), false);

  // ventCount：窗口 3 条 12h + 失败/过期不算
  eq("vt.cnt-0", vent.ventCount([mk("刚吃完晚饭", now - H)], now), 0);
  eq("vt.cnt-1", vent.ventCount([mk("领导真的气死我了", now - H)], now), 1);
  eq("vt.cnt-2", vent.ventCount([mk("太离谱了", now - 3 * H), mk("服了这个同事", now - H)], now), 2);
  eq("vt.cnt-mixed", vent.ventCount([mk("气死我了", now - 3 * H), mk("好可爱", now - H)], now), 1);
  eq("vt.cnt-failed", vent.ventCount([mk("气死我了", now - H, true)], now), 0);
  eq("vt.cnt-expired", vent.ventCount([mk("气死我了", now - 13 * H)], now), 0);
  eq("vt.cnt-empty", vent.ventCount([], now), 0);

  // note：1 次=站他这边同仇敌忾；≥2 次=陪骂陪气他问了才给主意
  const v1 = vent.note([mk("领导真的气死我了", now - H)], now);
  ok("vt.note-1", v1.indexOf("【他在吐槽】") >= 0 && v1.indexOf("队友") >= 0 && v1.indexOf("同仇敌忾") >= 0);
  const v2 = vent.note([mk("太离谱了", now - 3 * H), mk("服了这个同事", now - H)], now);
  ok("vt.note-2", v2.indexOf("陪他站一边") >= 0 && v2.indexOf("别当裁判") >= 0);
  eq("vt.note-0", vent.note([mk("刚吃完晚饭", now - H)], now), "");

  // 接线审计：buildPayload 注入【他在吐槽】软提示（纯软提示无硬门控）
  const cf24 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.vt-wire", cf24.indexOf("require(\"./vent\")") >= 0 && cf24.indexOf("vent.note(history, now0)") >= 0);
});

// ---- 22e. stress.js：她接住他的压力（v1.43.0，进行中无对象状态→心疼放轻，不加压）----
asyncTests.push(async function testStress() {
  const stress = require("../miniprogram/utils/stress");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // stressHit：进行中高压状态；解除/笑点排除
  eq("st.hit-pressure", stress.stressHit("最近压力好大"), true);
  eq("st.hit-anxious", stress.stressHit("有点焦虑，睡不好"), true);
  eq("st.hit-hold", stress.stressHit("快撑不住了"), true);
  eq("st.hit-juan", stress.stressHit("卷不动了，好累"), true);
  eq("st.hit-lay", stress.stressHit("想躺平了"), true);
  eq("st.hit-heart", stress.stressHit("心好累"), true);
  eq("st.no-relief", stress.stressHit("交完了，不焦虑了"), false); // 解除
  eq("st.no-laugh", stress.stressHit("这视频绷不住"), false); // 笑点
  eq("st.no-normal", stress.stressHit("刚吃完晚饭"), false);
  eq("st.no-empty", stress.stressHit(""), false);

  // stressCount：窗口 3 条 12h + 失败/过期不算
  eq("st.cnt-0", stress.stressCount([mk("刚吃完晚饭", now - H)], now), 0);
  eq("st.cnt-1", stress.stressCount([mk("最近压力好大", now - H)], now), 1);
  eq("st.cnt-2", stress.stressCount([mk("有点焦虑", now - 3 * H), mk("快撑不住了", now - H)], now), 2);
  eq("st.cnt-mixed", stress.stressCount([mk("压力好大", now - 3 * H), mk("不焦虑了", now - H)], now), 1);
  eq("st.cnt-failed", stress.stressCount([mk("压力好大", now - H, true)], now), 0);
  eq("st.cnt-expired", stress.stressCount([mk("压力好大", now - 13 * H)], now), 0);
  eq("st.cnt-empty", stress.stressCount([], now), 0);

  // note：1 次=心疼+放轻不加压；≥2 次=一直压着陪松口气
  const s1 = stress.note([mk("最近压力好大", now - H)], now);
  ok("st.note-1", s1.indexOf("【他的压力】") >= 0 && s1.indexOf("放轻") >= 0 && s1.indexOf("别追问进度") >= 0);
  const s2 = stress.note([mk("有点焦虑", now - 3 * H), mk("快撑不住了", now - H)], now);
  ok("st.note-2", s2.indexOf("陪他松口气") >= 0 && s2.indexOf("别灌") >= 0);
  eq("st.note-0", stress.note([mk("刚吃完晚饭", now - H)], now), "");

  // 接线审计：buildPayload 注入【他的压力】软提示（纯软提示无硬门控）
  const cf25 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.st-wire", cf25.indexOf("require(\"./stress\")") >= 0 && cf25.indexOf("stress.note(history, now0)") >= 0);
});

// ---- 22f. leave.js：她乖乖送他走（v1.44.0，他中途离场→收尾送走，不拉住不塞要求）----
asyncTests.push(async function testLeave() {
  const leave = require("../miniprogram/utils/leave");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // leaveHit：离场词命中；刚做完/邀请他/否定排除
  eq("lv.hit-busy", leave.leaveHit("先去忙了"), true);
  eq("lv.hit-left", leave.leaveHit("我先走了"), true);
  eq("lv.hit-hui", leave.leaveHit("回聊"), true);
  eq("lv.hit-shower", leave.leaveHit("我去洗澡了"), true);
  eq("lv.hit-eat", leave.leaveHit("吃饭去了"), true);
  eq("lv.hit-xishu", leave.leaveHit("洗漱去了"), true);
  eq("lv.hit-xianle", leave.leaveHit("我先下了"), true);
  eq("lv.hit-wanliao", leave.leaveHit("晚点聊"), true);
  eq("lv.no-together", leave.leaveHit("我一起去吃饭吧"), false); // 邀请他（NOT_RE）
  eq("lv.no-just", leave.leaveHit("刚洗完澡就来了"), false);
  eq("lv.no-notyet", leave.leaveHit("还没洗呢"), false);
  eq("lv.no-normal", leave.leaveHit("今天好累啊"), false);
  eq("lv.no-empty", leave.leaveHit(""), false);

  // leaveCount：窗口 3 条 12h + 失败/过期不算
  eq("lv.cnt-0", leave.leaveCount([mk("今天好累啊", now - H)], now), 0);
  eq("lv.cnt-1", leave.leaveCount([mk("先去忙了", now - H)], now), 1);
  eq("lv.cnt-2", leave.leaveCount([mk("去洗澡了", now - 3 * H), mk("回聊", now - H)], now), 2);
  eq("lv.cnt-mixed", leave.leaveCount([mk("先走了", now - 3 * H), mk("刚洗完澡就来了", now - H)], now), 1);
  eq("lv.cnt-failed", leave.leaveCount([mk("先去忙了", now - H, true)], now), 0);
  eq("lv.cnt-expired", leave.leaveCount([mk("先去忙了", now - 13 * H)], now), 0);
  eq("lv.cnt-empty", leave.leaveCount([], now), 0);

  // note：1 次=乖乖送走不拉住；≥2 次=更干脆放他走
  const l1 = leave.note([mk("先去忙了", now - H)], now);
  ok("lv.note-1", l1.indexOf("【他先走了】") >= 0 && l1.indexOf("乖乖送走") >= 0 && l1.indexOf("别抛新话题") >= 0);
  const l2 = leave.note([mk("去洗澡了", now - 3 * H), mk("回聊", now - H)], now);
  ok("lv.note-2", l2.indexOf("更干脆") >= 0 && l2.indexOf("放他走") >= 0);
  eq("lv.note-0", leave.note([mk("今天好累啊", now - H)], now), "");

  // 接线审计：buildPayload 注入【他先走了】软提示（纯软提示无硬门控）
  const cf26 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.lv-wire", cf26.indexOf("require(\"./leave\")") >= 0 && cf26.indexOf("leave.note(history, now0)") >= 0);
});

// ---- 22g. praise.js：他夸她她怎么接（v1.45.0，嘴硬心甜模式顶到台前，不客套不自夸不否认）----
asyncTests.push(async function testPraise() {
  const praise = require("../miniprogram/utils/praise");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // praiseHit：夸词命中；不喜欢/反话/聊宠物/聊别人排除
  eq("pr.hit-cute", praise.praiseHit("你真可爱"), true);
  eq("pr.hit-like", praise.praiseHit("好喜欢你"), true);
  eq("pr.hit-draw", praise.praiseHit("这张画得真好"), true);
  eq("pr.hit-look", praise.praiseHit("你今天好好看"), true);
  eq("pr.hit-strong", praise.praiseHit("你也好厉害啊"), true);
  eq("pr.hit-ox", praise.praiseHit("太牛了吧"), true);
  eq("pr.no-dislike", praise.praiseHit("我不喜欢你这样"), false); // 否定
  eq("pr.no-sarcasm", praise.praiseHit("个头啊你"), false); // 反话
  eq("pr.no-cat", praise.praiseHit("这只猫真可爱"), false); // 聊宠物
  eq("pr.no-other", praise.praiseHit("他好厉害啊"), false); // 聊别人
  eq("pr.no-normal", praise.praiseHit("今天好累啊"), false);
  eq("pr.no-empty", praise.praiseHit(""), false);

  // praiseCount：窗口 3 条 12h + 失败/过期不算
  eq("pr.cnt-0", praise.praiseCount([mk("今天好累啊", now - H)], now), 0);
  eq("pr.cnt-1", praise.praiseCount([mk("你真可爱", now - H)], now), 1);
  eq("pr.cnt-2", praise.praiseCount([mk("好好看", now - 3 * H), mk("好喜欢你", now - H)], now), 2);
  eq("pr.cnt-mixed", praise.praiseCount([mk("你真可爱", now - 3 * H), mk("我不喜欢你这样", now - H)], now), 1);
  eq("pr.cnt-failed", praise.praiseCount([mk("你真可爱", now - H, true)], now), 0);
  eq("pr.cnt-expired", praise.praiseCount([mk("你真可爱", now - 13 * H)], now), 0);
  eq("pr.cnt-empty", praise.praiseCount([], now), 0);

  // note：1 次=嘴硬接住不客套；≥2 次=大方接住顺嘴夸回
  const p1 = praise.note([mk("你真可爱", now - H)], now);
  ok("pr.note-1", p1.indexOf("【他在夸你】") >= 0 && p1.indexOf("别干巴巴") >= 0 && p1.indexOf("嘴硬") >= 0);
  const p2 = praise.note([mk("好好看", now - 3 * H), mk("好喜欢你", now - H)], now);
  ok("pr.note-2", p2.indexOf("大方接住") >= 0 && p2.indexOf("夸回他") >= 0);
  eq("pr.note-0", praise.note([mk("今天好累啊", now - H)], now), "");

  // 接线审计：buildPayload 注入【他在夸你】软提示（纯软提示无硬门控）
  const cf27 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.pr-wire", cf27.indexOf("require(\"./praise\")") >= 0 && cf27.indexOf("praise.note(history, now0)") >= 0);
});

// ---- 22h. back.js：她接他回来（v1.46.0，他归来→轻轻接住不查岗不翻旧账）----
asyncTests.push(async function testBack() {
  const back = require("../miniprogram/utils/back");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // backHit：归来词命中；还没回/气话/否定排除
  eq("bk.hit-back", back.backHit("我回来了"), true);
  eq("bk.hit-off", back.backHit("下班了"), true);
  eq("bk.hit-home", back.backHit("到家了"), true);
  eq("bk.hit-done", back.backHit("忙完了"), true);
  eq("bk.hit-just", back.backHit("刚到家"), true);
  eq("bk.hit-la", back.backHit("回来啦"), true);
  eq("bk.hit-good", back.backHit("忙好了"), true);
  eq("bk.no-notyet", back.backHit("还没忙完"), false); // 否定
  eq("bk.no-soon", back.backHit("马上回来了"), false); // 在路上
  eq("bk.no-sulk", back.backHit("别回来了"), false); // 气话
  eq("bk.no-normal", back.backHit("今天好累啊"), false);
  eq("bk.no-empty", back.backHit(""), false);

  // backCount：窗口 3 条 12h + 失败/过期不算
  eq("bk.cnt-0", back.backCount([mk("今天好累啊", now - H)], now), 0);
  eq("bk.cnt-1", back.backCount([mk("下班了", now - H)], now), 1);
  eq("bk.cnt-2", back.backCount([mk("去洗澡了", now - 3 * H), mk("回来了", now - H)], now), 1);
  eq("bk.cnt-2b", back.backCount([mk("忙完了", now - 3 * H), mk("到家了", now - H)], now), 2);
  eq("bk.cnt-mixed", back.backCount([mk("下班了", now - 3 * H), mk("还没到家", now - H)], now), 1);
  eq("bk.cnt-failed", back.backCount([mk("下班了", now - H, true)], now), 0);
  eq("bk.cnt-expired", back.backCount([mk("下班了", now - 13 * H)], now), 0);
  eq("bk.cnt-empty", back.backCount([], now), 0);

  // note：1 次=轻轻接住不查岗；≥2 次=更轻地接
  const b1 = back.note([mk("下班了", now - H)], now);
  ok("bk.note-1", b1.indexOf("【他回来了】") >= 0 && b1.indexOf("轻轻接住") >= 0 && b1.indexOf("别连环查岗") >= 0);
  const b2 = back.note([mk("忙完了", now - 3 * H), mk("到家了", now - H)], now);
  ok("bk.note-2", b2.indexOf("更轻地接") >= 0 && b2.indexOf("像什么都没发生过") >= 0);
  eq("bk.note-0", back.note([mk("今天好累啊", now - H)], now), "");

  // 接线审计：buildPayload 注入【他回来了】软提示（纯软提示无硬门控）
  const cf28 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.bk-wire", cf28.indexOf("require(\"./back\")") >= 0 && cf28.indexOf("back.note(history, now0)") >= 0);
});

// ---- 22i. knock.js：她接他敲门（v1.47.0，他在吗/睡了吗试探→在+留空间不吓退；含 goodnight 误伤回归）----
asyncTests.push(async function testKnock() {
  const knock = require("../miniprogram/utils/knock");
  const goodnight = require("../miniprogram/utils/goodnight");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // knockHit：敲门词命中；自述状态/否定排除
  eq("kn.hit-za", knock.knockHit("在吗"), true);
  eq("kn.hit-zaibz", knock.knockHit("在不在"), true);
  eq("kn.hit-sleep", knock.knockHit("睡了吗"), true);
  eq("kn.hit-sleepMei", knock.knockHit("你睡了没"), true);
  eq("kn.hit-busy", knock.knockHit("你忙吗"), true);
  eq("kn.hit-free", knock.knockHit("有空吗"), true);
  eq("kn.hit-talk", knock.knockHit("能说话吗"), true); // 「说话吗」子串命中——问能不能说话=敲门
  eq("kn.hit-shuohua", knock.knockHit("说话吗"), true);
  eq("kn.no-igobusy", knock.knockHit("我去忙了"), false); // 他自述忙（归 busy）
  eq("kn.no-ibusy", knock.knockHit("我不忙"), false);
  eq("kn.no-catsleep", knock.knockHit("猫睡了"), false); // 聊宠物
  eq("kn.no-notsleep", knock.knockHit("你还没睡"), false); // 否定
  eq("kn.no-normal", knock.knockHit("今天好累啊"), false);
  eq("kn.no-empty", knock.knockHit(""), false);

  // knockCount：窗口 3 条 12h + 失败/过期不算
  eq("kn.cnt-0", knock.knockCount([mk("今天好累啊", now - H)], now), 0);
  eq("kn.cnt-1", knock.knockCount([mk("在吗", now - H)], now), 1);
  eq("kn.cnt-2", knock.knockCount([mk("在吗", now - 3 * H), mk("忙吗", now - H)], now), 2);
  eq("kn.cnt-mixed", knock.knockCount([mk("在吗", now - 3 * H), mk("我去忙了", now - H)], now), 1);
  eq("kn.cnt-failed", knock.knockCount([mk("在吗", now - H, true)], now), 0);
  eq("kn.cnt-expired", knock.knockCount([mk("在吗", now - 13 * H)], now), 0);
  eq("kn.cnt-empty", knock.knockCount([], now), 0);

  // note：1 次=在+轻接留空间；≥2 次=欲言又止更明显留空间
  const k1 = knock.note([mk("在吗", now - H)], now);
  ok("kn.note-1", k1.indexOf("【他在敲门】") >= 0 && k1.indexOf("留开口空间") >= 0 && k1.indexOf("别瞬间热情") >= 0);
  const k2 = knock.note([mk("在吗", now - 3 * H), mk("忙吗", now - H)], now);
  ok("kn.note-2", k2.indexOf("欲言又止") >= 0 && k2.indexOf("别自作聪明") >= 0);
  eq("kn.note-0", knock.note([mk("今天好累啊", now - H)], now), "");

  // goodnight 回归：「睡了吗」是敲门不是收尾——NIGHT 锚不再误触发
  eq("kn.gn-no-sleepQ", goodnight.nightHit("你睡了吗"), false);
  eq("kn.gn-yes-night", goodnight.nightHit("晚安"), true);
  eq("kn.gn-yes-sleep", goodnight.nightHit("我去睡了"), true);

  // 接线审计：buildPayload 注入【他在敲门】软提示（纯软提示无硬门控）
  const cf29 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.kn-wire", cf29.indexOf("require(\"./knock\")") >= 0 && cf29.indexOf("knock.note(history, now0)") >= 0);
});

// ---- 22j. longtalk.js：他发长文她给对等注意力（v1.48.0，长度驱动非词表：接主线不抓一句不逐条拆）----
asyncTests.push(async function testLongtalk() {
  const longtalk = require("../miniprogram/utils/longtalk");
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // longTalkHit：80 字门槛；链接/短句排除
  eq("lt.hit-79", longtalk.longTalkHit("今".repeat(79)), false);
  eq("lt.hit-80", longtalk.longTalkHit("今".repeat(80)), true);
  eq("lt.hit-200", longtalk.longTalkHit("忙".repeat(200)), true);
  eq("lt.hit-link", longtalk.longTalkHit("这篇文章写得真好 https://example.com/post"), false); // 链接转发
  eq("lt.hit-short", longtalk.longTalkHit("在吗"), false);
  eq("lt.hit-empty", longtalk.longTalkHit(""), false);

  // longTalkLen：只看最后一条他的消息；失败/链接不算
  eq("lt.len-0", longtalk.longTalkLen([mk("在吗", now - 1000)], now), 0);
  eq("lt.len-80", longtalk.longTalkLen([mk("今".repeat(80), now - 1000)], now), 80);
  eq("lt.len-last", longtalk.longTalkLen([mk("今".repeat(90), now - 3000), mk("嗯", now - 1000)], now), 0); // 最后一条短
  eq("lt.len-last2", longtalk.longTalkLen([mk("嗯", now - 3000), mk("今".repeat(80), now - 1000)], now), 80); // 最后一条长
  eq("lt.len-failed", longtalk.longTalkLen([mk("今".repeat(90), now - 1000, true)], now), 0);
  eq("lt.len-link", longtalk.longTalkLen([mk("今".repeat(90) + " https://a.com", now - 1000)], now), 0);
  eq("lt.len-empty", longtalk.longTalkLen([], now), 0);

  // note：80~199=接主线；≥200=先接整体别逐条拆
  const t1 = longtalk.note([mk("今".repeat(150), now - 1000)], now);
  ok("lt.note-mid", t1.indexOf("【他写了长长一段】") >= 0 && t1.indexOf("接住他说的主线") >= 0 && t1.indexOf("150 字") >= 0);
  const t2 = longtalk.note([mk("忙".repeat(220), now - 1000)], now);
  ok("lt.note-heavy", t2.indexOf("先接住整段") >= 0 && t2.indexOf("别逐条点评") >= 0 && t2.indexOf("220 字") >= 0);
  eq("lt.note-0", longtalk.note([mk("在吗", now - 1000)], now), "");

  // 接线审计：buildPayload 注入【他写了长长一段】软提示（纯软提示无硬门控）
  const cf30 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.lt-wire", cf30.indexOf("require(\"./longtalk\")") >= 0 && cf30.indexOf("longtalk.note(history, now0)") >= 0);
});

// ---- 22k. selfmock.js：他自嘲她怎么接（v1.49.0，接挫败感+真实例外，不空喊不补刀不讲道理）----
asyncTests.push(async function testSelfmock() {
  const selfmock = require("../miniprogram/utils/selfmock");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // mockHit：自嘲词命中；聊别人/否认排除
  eq("sm.hit-cai", selfmock.mockHit("我真菜"), true);
  eq("sm.hit-waste", selfmock.mockHit("我太没用了"), true);
  eq("sm.hit-ruoguo", selfmock.mockHit("我果然不行"), true);
  eq("sm.hit-bai", selfmock.mockHit("感觉白学了"), true);
  eq("sm.hit-pei", selfmock.mockHit("我根本不配"), true);
  eq("sm.hit-jiu", selfmock.mockHit("我没救了"), true);
  eq("sm.no-other", selfmock.mockHit("他真废"), false); // 聊别人
  eq("sm.no-you", selfmock.mockHit("你不菜"), false); // 否认
  eq("sm.no-normal", selfmock.mockHit("今天好累啊"), false);
  eq("sm.no-empty", selfmock.mockHit(""), false);

  // mockCount：窗口 3 条 12h + 失败/过期不算
  eq("sm.cnt-0", selfmock.mockCount([mk("今天好累啊", now - H)], now), 0);
  eq("sm.cnt-1", selfmock.mockCount([mk("我真菜", now - H)], now), 1);
  eq("sm.cnt-2", selfmock.mockCount([mk("我太没用了", now - 3 * H), mk("我果然不行", now - H)], now), 2);
  eq("sm.cnt-mixed", selfmock.mockCount([mk("我真菜", now - 3 * H), mk("他真废", now - H)], now), 1);
  eq("sm.cnt-failed", selfmock.mockCount([mk("我真菜", now - H, true)], now), 0);
  eq("sm.cnt-expired", selfmock.mockCount([mk("我真菜", now - 13 * H)], now), 0);
  eq("sm.cnt-empty", selfmock.mockCount([], now), 0);

  // note：1 次=接挫败感+真实例外；≥2 次=先捞上来
  const m1 = selfmock.note([mk("我真菜", now - H)], now);
  ok("sm.note-1", m1.indexOf("【他在自嘲】") >= 0 && m1.indexOf("别空喊") >= 0 && m1.indexOf("例外证据") >= 0);
  const m2 = selfmock.note([mk("我太没用了", now - 3 * H), mk("我果然不行", now - H)], now);
  ok("sm.note-2", m2.indexOf("把他捞上来") >= 0 && m2.indexOf("别顺着") >= 0);
  eq("sm.note-0", selfmock.note([mk("今天好累啊", now - H)], now), "");

  // 接线审计：buildPayload 注入【他在自嘲】软提示（纯软提示无硬门控）
  const cf31 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.sm-wire", cf31.indexOf("require(\"./selfmock\")") >= 0 && cf31.indexOf("selfmock.note(history, now0)") >= 0);
});

// ---- 22l. insomnia.js：她陪他失眠（v1.50.0，深夜时点窗+陪伴在位，不催睡不讲道理不审心事）----
asyncTests.push(async function testInsomnia() {
  const insomnia = require("../miniprogram/utils/insomnia");
  const sick = require("../miniprogram/utils/sick");
  const H = 3600 * 1000;
  // 深夜 23:00（本地）与白天 14:00 的 timestamp
  const night = new Date(); night.setHours(23, 0, 0, 0); const nightTs = night.getTime();
  const day = new Date(); day.setHours(14, 0, 0, 0); const dayTs = day.getTime();
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // inNightWindow：21~05 含边界
  eq("ins.win-21", insomnia.inNightWindow(new Date(nightTs).setHours(21, 0, 0, 0)), true);
  eq("ins.win-20", insomnia.inNightWindow(new Date(nightTs).setHours(20, 0, 0, 0)), false);
  eq("ins.win-5", insomnia.inNightWindow(new Date(nightTs).setHours(5, 0, 0, 0)), false);
  eq("ins.win-4", insomnia.inNightWindow(new Date(nightTs).setHours(4, 0, 0, 0)), true);
  eq("ins.win-23", insomnia.inNightWindow(nightTs), true);

  // insomniaHit：高置信当下失眠词；清醒选择/聊别人排除
  eq("ins.hit-shuibuzhao", insomnia.insomniaHit("睡不着"), true);
  eq("ins.hit-shimian", insomnia.insomniaHit("我失眠了"), true);
  eq("ins.hit-fan", insomnia.insomniaHit("翻来覆去睡不着"), true);
  eq("ins.hit-hao", insomnia.insomniaHit("毫无睡意"), true);
  eq("ins.no-aoye", insomnia.insomniaHit("我要熬夜赶方案"), false); // 「熬夜」太宽（加班/玩）不收，只收当下失眠高置信词
  eq("ins.no-busy2", insomnia.insomniaHit("他失眠了"), false);
  eq("ins.no-choice", insomnia.insomniaHit("我不想睡"), false);
  eq("ins.no-normal", insomnia.insomniaHit("今天好累啊"), false);
  eq("ins.no-empty", insomnia.insomniaHit(""), false);

  // insomniaCount：只看深夜窗+12h 窗内
  eq("ins.cnt-night", insomnia.insomniaCount([mk("睡不着", nightTs - H)], nightTs), 1);
  eq("ins.cnt-2", insomnia.insomniaCount([mk("我失眠了", nightTs - 3 * H), mk("翻来覆去", nightTs - H)], nightTs), 2);
  eq("ins.cnt-day", insomnia.insomniaCount([mk("睡不着", dayTs - H)], dayTs), 0); // 白天不归本引擎
  eq("ins.cnt-failed", insomnia.insomniaCount([mk("睡不着", nightTs - H, true)], nightTs), 0);
  eq("ins.cnt-empty", insomnia.insomniaCount([], nightTs), 0);

  // note：1 次=陪伴在位；≥2 次=更轻地陪+轻话题
  const n1 = insomnia.note([mk("睡不着", nightTs - H)], nightTs);
  ok("ins.note-1", n1.indexOf("【他睡不着】") >= 0 && n1.indexOf("别催他睡") >= 0 && n1.indexOf("别急着问是不是有心事") >= 0);
  const n2 = insomnia.note([mk("我失眠了", nightTs - 3 * H), mk("翻来覆去", nightTs - H)], nightTs);
  ok("ins.note-2", n2.indexOf("更轻地陪着他") >= 0 && n2.indexOf("别反复问") >= 0);
  eq("ins.note-day", insomnia.note([mk("睡不着", dayTs - H)], dayTs), "");

  // 正交让位回归：深夜「睡不着/失眠」sick 不接（归本引擎），白天 sick 照常接
  eq("ins.sick-night-yield", sick.sickCount([mk("我睡不着", nightTs - H)], nightTs), 0);
  eq("ins.sick-day-keep", sick.sickCount([mk("昨晚失眠了头疼", dayTs - H)], dayTs), 1);
  eq("ins.sick-night-other", sick.sickCount([mk("我头疼", nightTs - H)], nightTs), 1); // 深夜其他病痛照常

  // 接线审计：buildPayload 注入【他睡不着】软提示（纯软提示无硬门控）
  const cf32 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ins-wire", cf32.indexOf("require(\"./insomnia\")") >= 0 && cf32.indexOf("insomnia.note(history, now0)") >= 0);
});

// ---- 22m. cancel.js：她接他取消约定（v1.51.0，先遗憾再宽容不追责，改期帮定新时间）----
asyncTests.push(async function testCancel() {
  const cancel = require("../miniprogram/utils/cancel");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // cancelHit：变动词命中；假设句/聊别人/祈使排除
  eq("cn.hit-cant", cancel.cancelHit("周末去不了了"), true);
  eq("cn.hit-linshi", cancel.cancelHit("今晚临时有事"), true);
  eq("cn.hit-gaitian", cancel.cancelHit("改天吧"), true);
  eq("cn.hit-paotang", cancel.cancelHit("计划泡汤了"), true);
  eq("cn.hit-tuichi", cancel.cancelHit("行程推迟了"), true);
  eq("cn.hit-quxiao", cancel.cancelHit("机票取消了"), true);
  eq("cn.no-if", cancel.cancelHit("万一去不了了怎么办"), false);
  eq("cn.no-other", cancel.cancelHit("公司取消了团建"), false);
  eq("cn.no-plea", cancel.cancelHit("你别取消啊"), false);
  eq("cn.no-normal", cancel.cancelHit("明天见"), false);
  eq("cn.no-empty", cancel.cancelHit(""), false);

  // cancelCount：窗口 3 条 12h + 失败/过期不算
  eq("cn.cnt-0", cancel.cancelCount([mk("明天见", now - H)], now), 0);
  eq("cn.cnt-1", cancel.cancelCount([mk("改天吧", now - H)], now), 1);
  eq("cn.cnt-2", cancel.cancelCount([mk("临时有事", now - 3 * H), mk("去不了了", now - H)], now), 2);
  eq("cn.cnt-failed", cancel.cancelCount([mk("改天吧", now - H, true)], now), 0);
  eq("cn.cnt-expired", cancel.cancelCount([mk("改天吧", now - 13 * H)], now), 0);
  eq("cn.cnt-empty", cancel.cancelCount([], now), 0);

  // note：1 次=先遗憾再宽容；≥2 次=宽容+轻轻记账
  const c1 = cancel.note([mk("周末去不了了", now - H)], now);
  ok("cn.note-1", c1.indexOf("【他变动了计划】") >= 0 && c1.indexOf("先诚实表示一点遗憾") >= 0 && c1.indexOf("别连环追问原因") >= 0);
  const c2 = cancel.note([mk("临时有事", now - 3 * H), mk("去不了了", now - H)], now);
  ok("cn.note-2", c2.indexOf("记账") >= 0 && c2.indexOf("别表演受伤") >= 0);
  eq("cn.note-0", cancel.note([mk("明天见", now - H)], now), "");

  // 接线审计：buildPayload 注入【他变动了计划】软提示（纯软提示无硬门控）
  const cf33 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.cn-wire", cf33.indexOf("require(\"./cancel\")") >= 0 && cf33.indexOf("cancel.note(history, now0)") >= 0);
});

// ---- 22n. drunk.js：她接他喝多了（v1.52.0，牵挂叮嘱不审讯，情绪当真话别全当真）----
asyncTests.push(async function testDrunk() {
  const drunk = require("../miniprogram/utils/drunk");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // drunkHit：当下醉态命中；过去时/聊别人/叮嘱排除
  eq("dk.hit-duo", drunk.drunkHit("喝多了"), true);
  eq("dk.hit-zui", drunk.drunkHit("我有点醉了"), true);
  eq("dk.hit-weixun", drunk.drunkHit("微醺状态"), true);
  eq("dk.hit-shangtou", drunk.drunkHit("这酒上头"), true);
  eq("dk.hit-da", drunk.drunkHit("喝大了"), true);
  eq("dk.no-past", drunk.drunkHit("昨晚喝多了头疼"), false);
  eq("dk.no-other", drunk.drunkHit("他喝多了"), false);
  eq("dk.no-plea", drunk.drunkHit("你少喝点"), false);
  eq("dk.no-normal", drunk.drunkHit("今晚吃饭"), false);
  eq("dk.no-empty", drunk.drunkHit(""), false);

  // drunkCount：窗口 3 条 12h + 失败/过期不算
  eq("dk.cnt-0", drunk.drunkCount([mk("今晚吃饭", now - H)], now), 0);
  eq("dk.cnt-1", drunk.drunkCount([mk("喝多了", now - H)], now), 1);
  eq("dk.cnt-2", drunk.drunkCount([mk("喝醉了", now - 3 * H), mk("上头", now - H)], now), 2);
  eq("dk.cnt-failed", drunk.drunkCount([mk("喝多了", now - H, true)], now), 0);
  eq("dk.cnt-expired", drunk.drunkCount([mk("喝多了", now - 13 * H)], now), 0);
  eq("dk.cnt-empty", drunk.drunkCount([], now), 0);

  // note：1 次=牵挂叮嘱；≥2 次=放轻陪着
  const d1 = drunk.note([mk("喝多了", now - H)], now);
  ok("dk.note-1", d1.indexOf("【他喝多了】") >= 0 && d1.indexOf("到家了说一声") >= 0 && d1.indexOf("别问「跟谁喝的") >= 0);
  const d2 = drunk.note([mk("喝醉了", now - 3 * H), mk("上头", now - H)], now);
  ok("dk.note-2", d2.indexOf("情绪要当真") >= 0 && d2.indexOf("话别全当真") >= 0 && d2.indexOf("明天记得惦记") >= 0);
  eq("dk.note-0", drunk.note([mk("今晚吃饭", now - H)], now), "");

  // 接线审计：buildPayload 注入【他喝多了】软提示（纯软提示无硬门控）
  const cf34 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.dk-wire", cf34.indexOf("require(\"./drunk\")") >= 0 && cf34.indexOf("drunk.note(history, now0)") >= 0);
});

// ---- 22o. eve.js：她给他打气（v1.53.0，证据型打气+结果牵挂，不空洞加油不连环叮嘱）----
asyncTests.push(async function testEve() {
  const eve = require("../miniprogram/utils/eve");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // eveHit：时间+事件联合模式命中；聊别人/过去时/无时点排除
  eq("ev.hit-mingtian", eve.eveHit("明天面试"), true);
  eq("ev.hit-kaoshi", eve.eveHit("下午要考试了"), true);
  eq("ev.hit-dabian", eve.eveHit("马上要答辩了"), true);
  eq("ev.hit-yao", eve.eveHit("要体检了"), true);
  eq("ev.no-other", eve.eveHit("他明天面试"), false);
  eq("ev.no-family", eve.eveHit("我妈后天手术"), false); // 家人的关口他不是当事人——需要心疼陪伴不是证据型打气
  eq("ev.no-past", eve.eveHit("面试考完了"), false);
  eq("ev.no-casual", eve.eveHit("这游戏真考操作"), false); // 无时点不触发
  eq("ev.no-normal", eve.eveHit("明天见"), false);
  eq("ev.no-empty", eve.eveHit(""), false);

  // eveCount：窗口 3 条 12h + 失败/过期不算
  eq("ev.cnt-0", eve.eveCount([mk("明天见", now - H)], now), 0);
  eq("ev.cnt-1", eve.eveCount([mk("明天面试", now - H)], now), 1);
  eq("ev.cnt-2", eve.eveCount([mk("要考试了", now - 3 * H), mk("有点紧张", now - H)], now), 1);
  eq("ev.cnt-2b", eve.eveCount([mk("明天面试", now - 3 * H), mk("下午复试", now - H)], now), 2);
  eq("ev.cnt-failed", eve.eveCount([mk("明天面试", now - H, true)], now), 0);
  eq("ev.cnt-empty", eve.eveCount([], now), 0);

  // note：1 次=证据型打气+结果牵挂；≥2 次=先接住紧张
  const e1 = eve.note([mk("明天面试", now - H)], now);
  ok("ev.note-1", e1.indexOf("【大日子要来了】") >= 0 && e1.indexOf("证据型打气") >= 0 && e1.indexOf("完了跟我说说") >= 0);
  const e2 = eve.note([mk("明天面试", now - 3 * H), mk("下午复试", now - H)], now);
  ok("ev.note-2", e2.indexOf("他紧张") >= 0 && e2.indexOf("别反复确认") >= 0);
  eq("ev.note-0", eve.note([mk("明天见", now - H)], now), "");

  // 接线审计：buildPayload 注入【大日子要来了】软提示（纯软提示无硬门控）
  const cf35 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ev-wire", cf35.indexOf("require(\"./eve\")") >= 0 && cf35.indexOf("eve.note(history, now0)") >= 0);
});

// ---- 22p. stoodup.js：她接他被放鸽子（v1.54.0，站队+接住憋屈+陪伴顶上，不替圆场不说教宽容）----
asyncTests.push(async function testStoodup() {
  const stoodup = require("../miniprogram/utils/stoodup");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // stoodHit：被鸽词命中；他主动鸽人/叮嘱玩笑/聊别人被鸽排除
  eq("st.hit-beige", stoodup.stoodHit("被鸽了"), true);
  eq("st.hit-gele", stoodup.stoodHit("朋友鸽了我"), true);
  eq("st.hit-fang", stoodup.stoodHit("放我鸽子"), true);
  eq("st.hit-shuang", stoodup.stoodHit("他爽约了"), true);
  eq("st.hit-bawo", stoodup.stoodHit("同事把我鸽了"), true);
  eq("st.hit-fangle", stoodup.stoodHit("被放了鸽子"), true);
  eq("st.no-self", stoodup.stoodHit("我鸽了他一次"), false); // 他是鸽子方不是被打方
  eq("st.no-shuang-self", stoodup.stoodHit("我爽约了"), false);
  eq("st.no-fang-self", stoodup.stoodHit("我放他鸽子了"), false);
  eq("st.no-joke", stoodup.stoodHit("你可别放我鸽子啊"), false); // 对她的撒娇叮嘱不是被鸽陈述
  eq("st.no-other", stoodup.stoodHit("她被朋友鸽了"), false); // 聊别人被鸽他不是当事人
  eq("st.no-normal", stoodup.stoodHit("公园喂鸽子"), false);
  eq("st.no-empty", stoodup.stoodHit(""), false);

  // stoodCount：窗口 3 条 12h + 失败/过期不算
  eq("st.cnt-0", stoodup.stoodCount([mk("公园喂鸽子", now - H)], now), 0);
  eq("st.cnt-1", stoodup.stoodCount([mk("说好七点结果他鸽了", now - H)], now), 1);
  eq("st.cnt-2", stoodup.stoodCount([mk("被鸽了", now - 3 * H), mk("气死我了", now - H)], now), 1);
  eq("st.cnt-2b", stoodup.stoodCount([mk("被鸽了", now - 3 * H), mk("又放我鸽子", now - H)], now), 2);
  eq("st.cnt-failed", stoodup.stoodCount([mk("被鸽了", now - H, true)], now), 0);
  eq("st.cnt-empty", stoodup.stoodCount([], now), 0);

  // note：1 次=站队+接住憋屈+陪伴顶上；≥2 次=火气烧完再劝别追加说教
  const s1 = stoodup.note([mk("说好的人没来，被鸽了", now - H)], now);
  ok("st.note-1", s1.indexOf("【他被放鸽子了】") >= 0 && s1.indexOf("站他这边") >= 0 && s1.indexOf("二次背叛") >= 0);
  const s2 = stoodup.note([mk("又被鸽了", now - 3 * H), mk("上周也放我鸽子", now - H)], now);
  ok("st.note-2", s2.indexOf("火气先烧完") >= 0 && s2.indexOf("别追加说教") >= 0 && s2.indexOf("别怂恿绝交") >= 0);
  eq("st.note-0", stoodup.note([mk("公园喂鸽子", now - H)], now), "");

  // 接线审计：buildPayload 注入【他被放鸽子了】软提示（纯软提示无硬门控）
  const cf36 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.st-wire", cf36.indexOf("require(\"./stoodup\")") >= 0 && cf36.indexOf("stoodup.note(history, now0)") >= 0);
});

// ---- 22q. overtime.js：她接他加班（v1.55.0，实用照顾不说教不劝退不问时长）----
asyncTests.push(async function testOvertime() {
  const overtime = require("../miniprogram/utils/overtime");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // otHit：当下加班词命中；加班文化观点/聊别人在加班排除
  eq("ot.hit-jiaban", overtime.otHit("还在加班"), true);
  eq("ot.hit-gongsi", overtime.otHit("还在公司呢"), true);
  eq("ot.hit-meiexia", overtime.otHit("还没下班"), true);
  eq("ot.hit-gang", overtime.otHit("刚下班，累死"), true);
  eq("ot.hit-gan", overtime.otHit("在赶项目"), true);
  eq("ot.hit-fangan", overtime.otHit("这周都在赶方案"), true);
  eq("ot.hit-passive", overtime.otHit("老板让我加班"), true); // 被动加班仍是他在加班
  eq("ot.no-culture", overtime.otHit("最讨厌加班文化了"), false); // 社会话题不是他的状态
  eq("ot.no-other", overtime.otHit("他在加班"), false); // 聊别人在加班
  eq("ot.no-colleague", overtime.otHit("同事在加班"), false);
  eq("ot.no-normal", overtime.otHit("我到家了"), false);
  eq("ot.no-empty", overtime.otHit(""), false);

  // otCount：窗口 3 条 12h + 失败/过期不算
  eq("ot.cnt-0", overtime.otCount([mk("我到家了", now - H)], now), 0);
  eq("ot.cnt-1", overtime.otCount([mk("还在加班", now - H)], now), 1);
  eq("ot.cnt-1b", overtime.otCount([mk("在赶项目", now - 3 * H), mk("好累", now - H)], now), 1);
  eq("ot.cnt-2", overtime.otCount([mk("还在加班", now - 3 * H), mk("还没下班", now - H)], now), 2);
  eq("ot.cnt-failed", overtime.otCount([mk("还在加班", now - H, true)], now), 0);
  eq("ot.cnt-empty", overtime.otCount([], now), 0);

  // note：1 次=心疼+实用照顾；≥2 次=陪他吐槽站队+提醒吃饭
  const o1 = overtime.note([mk("还在加班，烦死了", now - H)], now);
  ok("ot.note-1", o1.indexOf("【他在加班】") >= 0 && o1.indexOf("吃没吃饭") >= 0 && o1.indexOf("别劝辞职") >= 0);
  const o2 = overtime.note([mk("还在加班", now - 3 * H), mk("天天加班", now - H)], now);
  ok("ot.note-2", o2.indexOf("陪他吐槽") >= 0 && o2.indexOf("注意身体") >= 0 && o2.indexOf("别催他休息") >= 0);
  eq("ot.note-0", overtime.note([mk("我到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他在加班】软提示（纯软提示无硬门控）
  const cf37 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ot-wire", cf37.indexOf("require(\"./overtime\")") >= 0 && cf37.indexOf("overtime.note(history, now0)") >= 0);
});

// ---- 22r. lost.js：她接他丢了东西（v1.56.0，稳住+帮他倒推+具体补救止慌，不指责不翻旧账）----
asyncTests.push(async function testLost() {
  const lost = require("../miniprogram/utils/lost");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // lostHit：遗失词三模式命中；工作挫折型丢/找回态排除
  eq("ls.hit-shouji", lost.lostHit("手机丢了"), true);
  eq("ls.hit-yaoshi", lost.lostHit("钥匙找不到了"), true);
  eq("ls.hit-wode", lost.lostHit("找不到我的耳机"), true);
  eq("ls.hit-qianbao", lost.lostHit("钱包不见了"), true);
  eq("ls.hit-gongpai", lost.lostHit("工牌没了"), true);
  eq("ls.hit-san", lost.lostHit("丢了伞"), true);
  eq("ls.no-work", lost.lostHit("丢了工作"), false); // 工作挫折归 setback 域
  eq("ls.no-client", lost.lostHit("丢了客户"), false);
  eq("ls.no-project", lost.lostHit("项目丢了"), false);
  eq("ls.no-found", lost.lostHit("手机找到了"), false); // 找回态不触发
  eq("ls.no-normal", lost.lostHit("我到家了"), false);
  eq("ls.no-empty", lost.lostHit(""), false);

  // lostCount：窗口 3 条 12h + 失败/过期不算
  eq("ls.cnt-0", lost.lostCount([mk("我到家了", now - H)], now), 0);
  eq("ls.cnt-1", lost.lostCount([mk("手机丢了", now - H)], now), 1);
  eq("ls.cnt-1b", lost.lostCount([mk("钥匙找不到了", now - 3 * H), mk("急死了", now - H)], now), 1);
  eq("ls.cnt-2", lost.lostCount([mk("手机丢了", now - 3 * H), mk("门卡丢了", now - H)], now), 2);
  eq("ls.cnt-failed", lost.lostCount([mk("手机丢了", now - H, true)], now), 0);
  eq("ls.cnt-empty", lost.lostCount([], now), 0);

  // note：1 次=稳住+帮他倒推+别翻旧账；≥2 次=理顺序+具体补救止慌
  const l1 = lost.note([mk("手机丢了，急死了", now - H)], now);
  ok("ls.note-1", l1.indexOf("【他丢了东西】") >= 0 && l1.indexOf("倒推") >= 0 && l1.indexOf("别翻旧账") >= 0);
  const l2 = lost.note([mk("手机丢了", now - 3 * H), mk("钥匙丢了", now - H)], now);
  ok("ls.note-2", l2.indexOf("具体补救") >= 0 && l2.indexOf("早跟你说过") >= 0 && l2.indexOf("替他高兴") >= 0);
  eq("ls.note-0", lost.note([mk("我到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他丢了东西】软提示（纯软提示无硬门控）
  const cf38 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ls-wire", cf38.indexOf("require(\"./lost\")") >= 0 && cf38.indexOf("lost.note(history, now0)") >= 0);
});

// ---- 22s. rain.js：她接他淋雨（v1.57.0，心疼+实用动作止寒防感冒，别翻旧账）----
asyncTests.push(async function testRain() {
  const rain = require("../miniprogram/utils/rain");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // rainHit：淋字系/伞字系命中；聊天气/第三人称排除
  eq("rn.hit-linyu", rain.rainHit("淋雨了"), true);
  eq("rn.hit-linshi", rain.rainHit("淋湿了"), true);
  eq("rn.hit-beiyulin", rain.rainHit("被雨淋了"), true);
  eq("rn.hit-luotangji", rain.rainHit("淋成落汤鸡了"), true);
  eq("rn.hit-meidai-san", rain.rainHit("没带伞，急死了"), true);
  eq("rn.hit-guoyu", rain.rainHit("淋过雨才知道"), true);
  eq("rn.no-weather", rain.rainHit("明天要下雨了"), false); // 聊天气不是淋雨
  eq("rn.no-qingxu", rain.rainHit("下雨天心情不好"), false);
  eq("rn.no-third", rain.rainHit("他淋雨了都没打伞"), false);
  eq("rn.no-normal", rain.rainHit("我到家了"), false);
  eq("rn.no-empty", rain.rainHit(""), false);

  // rainCount：窗口 3 条 12h + 失败/过期不算
  eq("rn.cnt-0", rain.rainCount([mk("我到家了", now - H)], now), 0);
  eq("rn.cnt-1", rain.rainCount([mk("淋雨了", now - H)], now), 1);
  eq("rn.cnt-2", rain.rainCount([mk("淋雨了", now - 3 * H), mk("还在淋雨没带伞", now - H)], now), 2);
  eq("rn.cnt-failed", rain.rainCount([mk("淋雨了", now - H, true)], now), 0);
  eq("rn.cnt-empty", rain.rainCount([], now), 0);

  // note：1 次=心疼+催处理身体+别翻旧账；≥2 次=先催躲+到家赶紧换洗
  const r1 = rain.note([mk("淋雨了，冷死了", now - H)], now);
  ok("rn.note-1", r1.indexOf("【他淋雨了】") >= 0 && r1.indexOf("热水澡") >= 0 && r1.indexOf("让你带伞") >= 0);
  const r2 = rain.note([mk("淋雨了", now - 3 * H), mk("还在淋雨没带伞", now - H)], now);
  ok("rn.note-2", r2.indexOf("催躲") >= 0 && r2.indexOf("换洗") >= 0);
  eq("rn.note-0", rain.note([mk("我到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他淋雨了】软提示（纯软提示无硬门控）
  const cf39 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.rn-wire", cf39.indexOf("require(\"./rain\")") >= 0 && cf39.indexOf("rain.note(history, now0)") >= 0);
});

// ---- 22t. payday.js：她接他发工资（v1.58.0，替他高兴+撒小娇蹭光，别算账别审问）----
asyncTests.push(async function testPayday() {
  const payday = require("../miniprogram/utils/payday");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // payHit：发薪词命中；询问/抱怨/别人排除
  eq("pd.hit-fagz", payday.payHit("发工资了"), true);
  eq("pd.hit-daozhang", payday.payHit("到账了"), true);
  eq("pd.hit-nianzhong", payday.payHit("年终奖到账了"), true);
  eq("pd.hit-jiangjin", payday.payHit("这个月发奖金了"), true);
  eq("pd.no-ask", payday.payHit("什么时候发工资"), false); // 询问不是到账
  eq("pd.no-low", payday.payHit("工资好低，烦死了"), false); // 抱怨归 stress 域
  eq("pd.no-third", payday.payHit("他发工资了比我高多了"), false);
  eq("pd.no-normal", payday.payHit("我到家了"), false);
  eq("pd.no-empty", payday.payHit(""), false);

  // payCount：窗口 3 条 12h + 失败/过期不算
  eq("pd.cnt-0", payday.payCount([mk("我到家了", now - H)], now), 0);
  eq("pd.cnt-1", payday.payCount([mk("发工资了", now - H)], now), 1);
  eq("pd.cnt-2", payday.payCount([mk("发工资了", now - 3 * H), mk("到账了", now - H)], now), 2);
  eq("pd.cnt-failed", payday.payCount([mk("发工资了", now - H, true)], now), 0);
  eq("pd.cnt-empty", payday.payCount([], now), 0);

  // note：1 次=替他高兴+撒小娇+别算账；≥2 次=顺着聊打算+陪他放纵
  const p1 = payday.note([mk("发工资了", now - H)], now);
  ok("pd.note-1", p1.indexOf("【他发工资了】") >= 0 && p1.indexOf("奶茶") >= 0 && p1.indexOf("算账") >= 0);
  const p2 = payday.note([mk("发工资了", now - 3 * H), mk("到账了，开心", now - H)], now);
  ok("pd.note-2", p2.indexOf("轻松") >= 0 && p2.indexOf("账单") >= 0);
  eq("pd.note-0", payday.note([mk("我到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他发工资了】软提示（纯软提示无硬门控）
  const cf40 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.pd-wire", cf40.indexOf("require(\"./payday\")") >= 0 && cf40.indexOf("payday.note(history, now0)") >= 0);
});

// ---- 22u. tight.js：她接他吃土（v1.59.0，嘴上不放大+实际帮忙+护自尊，别玩梗别说教）----
asyncTests.push(async function testTight() {
  const tight = require("../miniprogram/utils/tight");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // tightHit：缺钱词命中；别人穷/公司破产/赌博/长期收入不满排除
  eq("tg.hit-chitu", tight.tightHit("这个月吃土了"), true);
  eq("tg.hit-qiong", tight.tightHit("穷死了，想买的东西都关掉"), true);
  eq("tg.hit-meiqian", tight.tightHit("没钱了，钱包空了"), true);
  eq("tg.hit-pochan", tight.tightHit("我破产了这个月"), true);
  eq("tg.no-third", tight.tightHit("他穷得叮当响"), false);
  eq("tg.no-company", tight.tightHit("公司破产了好多人失业"), false);
  eq("tg.no-gamble", tight.tightHit("他赌得倾家荡产"), false);
  eq("tg.no-lowpay", tight.tightHit("工资太低穷死了"), false); // 长期收入不满归 stress
  eq("tg.no-rich", tight.tightHit("穷开心，发工资了"), false);
  eq("tg.no-normal", tight.tightHit("我到家了"), false);
  eq("tg.no-empty", tight.tightHit(""), false);

  // tightCount：窗口 3 条 12h + 失败/过期不算
  eq("tg.cnt-0", tight.tightCount([mk("我到家了", now - H)], now), 0);
  eq("tg.cnt-1", tight.tightCount([mk("吃土了", now - H)], now), 1);
  eq("tg.cnt-2", tight.tightCount([mk("吃土了", now - 3 * H), mk("没钱了", now - H)], now), 2);
  eq("tg.cnt-failed", tight.tightCount([mk("吃土了", now - H, true)], now), 0);
  eq("tg.cnt-empty", tight.tightCount([], now), 0);

  // note：1 次=不放大+实际帮忙+别玩梗别说教；≥2 次=帮理优先级+护自尊
  const t1 = tight.note([mk("这个月吃土了", now - H)], now);
  ok("tg.note-1", t1.indexOf("【他吃土了】") >= 0 && t1.indexOf("我请你") >= 0 && t1.indexOf("理性消费") >= 0);
  const t2 = tight.note([mk("吃土了", now - 3 * H), mk("真的没钱了", now - H)], now);
  ok("tg.note-2", t2.indexOf("优先级") >= 0 && t2.indexOf("跟家里要钱") >= 0);
  eq("tg.note-0", tight.note([mk("我到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他吃土了】软提示（纯软提示无硬门控）
  const cf41 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.tg-wire", cf41.indexOf("require(\"./tight\")") >= 0 && cf41.indexOf("tight.note(history, now0)") >= 0);
});

// ---- 22v. moving.js：她接他搬家（v1.60.0，心疼累+接住盼+递具体方便，别催进度别否定选择）----
asyncTests.push(async function testMoving() {
  const moving = require("../miniprogram/utils/moving");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // moveHit：搬家词命中；搬砖/别人搬家/公司搬迁排除
  eq("mv.hit-banjia", moving.moveHit("周末要搬家了"), true);
  eq("mv.hit-shouli", moving.moveHit("在收拾行李，累死了"), true);
  eq("mv.hit-xinjia", moving.moveHit("终于搬进新家了"), true);
  eq("mv.hit-banxi", moving.moveHit("还在搬东西"), true);
  eq("mv.no-banzhuan", moving.moveHit("搬砖了搬砖了"), false); // 上班自嘲不同域
  eq("mv.no-third", moving.moveHit("他搬到上海去了"), false);
  eq("mv.no-company", moving.moveHit("公司搬到新园区了"), false);
  eq("mv.no-normal", moving.moveHit("我到家了"), false);
  eq("mv.no-empty", moving.moveHit(""), false);

  // moveCount：窗口 3 条 12h + 失败/过期不算
  eq("mv.cnt-0", moving.moveCount([mk("我到家了", now - H)], now), 0);
  eq("mv.cnt-1", moving.moveCount([mk("要搬家了", now - H)], now), 1);
  eq("mv.cnt-2", moving.moveCount([mk("要搬家了", now - 3 * H), mk("还在收拾行李", now - H)], now), 2);
  eq("mv.cnt-failed", moving.moveCount([mk("要搬家了", now - H, true)], now), 0);
  eq("mv.cnt-empty", moving.moveCount([], now), 0);

  // note：1 次=心疼累+接住盼+递具体方便；≥2 次=提醒吃饭+参与感
  const m1 = moving.note([mk("这周末搬家，烦死了", now - H)], now);
  ok("mv.note-1", m1.indexOf("【他搬家了】") >= 0 && m1.indexOf("新家") >= 0 && m1.indexOf("别催进度") >= 0);
  const m2 = moving.note([mk("要搬家了", now - 3 * H), mk("还在搬东西累死了", now - H)], now);
  ok("mv.note-2", m2.indexOf("吃口热的") >= 0 && m2.indexOf("拍张照") >= 0);
  eq("mv.note-0", moving.note([mk("我到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他搬家了】软提示（纯软提示无硬门控）
  const cf42 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.mv-wire", cf42.indexOf("require(\"./moving\")") >= 0 && cf42.indexOf("moving.note(history, now0)") >= 0);
});

// ---- 22w. checkup.js：她陪他看体检报告（v1.61.0，接住慌+陪看+递具体下一步，别跟着吓别轻描淡写）----
asyncTests.push(async function testCheckup() {
  const checkup = require("../miniprogram/utils/checkup");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // checkupHit：报告/指标/异常发现命中；前夕归 eve/别人/重词让位/箭头函数/报平安排除
  eq("cu.hit-report", checkup.checkupHit("体检报告出了"), true);
  eq("cu.hit-jiejie", checkup.checkupHit("查出来一个甲状腺结节"), true);
  eq("cu.hit-fucha", checkup.checkupHit("医生让复查"), true);
  eq("cu.hit-xueya", checkup.checkupHit("体检说我血压高"), true);
  eq("cu.hit-jiantou", checkup.checkupHit("报告出来有两个箭头"), true);
  eq("cu.no-arrfun", checkup.checkupHit("代码里箭头函数怎么写"), false); // 程序员语境
  eq("cu.no-eve", checkup.checkupHit("明天要去体检"), false);           // 前夕归 eve
  eq("cu.no-eve2", checkup.checkupHit("要体检了"), false);
  eq("cu.no-third", checkup.checkupHit("我妈体检报告出了"), false);
  eq("cu.no-heavy", checkup.checkupHit("体检报告出来了，说是恶性"), false); // 重词让位 setback
  eq("cu.no-fine", checkup.checkupHit("体检都正常，没问题了"), false);   // 报平安
  eq("cu.no-normal", checkup.checkupHit("我到家了"), false);
  eq("cu.no-empty", checkup.checkupHit(""), false);

  // checkupCount：窗口 3 条 12h + 失败/过期不算
  eq("cu.cnt-0", checkup.checkupCount([mk("我到家了", now - H)], now), 0);
  eq("cu.cnt-1", checkup.checkupCount([mk("体检报告出了", now - H)], now), 1);
  eq("cu.cnt-2", checkup.checkupCount([mk("报告出来了", now - 3 * H), mk("医生让复查", now - H)], now), 2);
  eq("cu.cnt-failed", checkup.checkupCount([mk("体检报告出了", now - H, true)], now), 0);
  eq("cu.cnt-empty", checkup.checkupCount([], now), 0);

  // note：1 次=先接住再陪看+递具体下一步；≥2 次=接那层慌+变成行动
  const c1 = checkup.note([mk("体检报告出了，有几个箭头", now - H)], now);
  ok("cu.note-1", c1.indexOf("【他的体检报告】") >= 0 && c1.indexOf("别轻描淡写") >= 0 && c1.indexOf("逐条看") >= 0);
  const c2 = checkup.note([mk("体检报告出了", now - 3 * H), mk("医生让复查", now - H)], now);
  ok("cu.note-2", c2.indexOf("真慌了") >= 0 && c2.indexOf("别替他下结论") >= 0);
  eq("cu.note-0", checkup.note([mk("我到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他的体检报告】软提示（纯软提示无硬门控）
  const cf43 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.cu-wire", cf43.indexOf("require(\"./checkup\")") >= 0 && cf43.indexOf("checkup.note(history, now0)") >= 0);
});

// ---- 22x. away.js：她接他出差（v1.62.0，接住漂+问具体+听见闻，别问什么时候回来）----
asyncTests.push(async function testAway() {
  const away = require("../miniprogram/utils/away");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // awayHit：出差/在外地命中；别人出差/出差回来/旅行工具排除
  eq("aw.hit-chuchai", away.awayHit("下周要出差了"), true);
  eq("aw.hit-waidi", away.awayHit("还在外地呢"), true);
  eq("aw.hit-bian", away.awayHit("这边出差第三天"), true);
  eq("aw.no-third", away.awayHit("领导出差去了深圳"), false);
  eq("aw.no-back", away.awayHit("出差回来了"), false); // 归 back 域
  eq("aw.no-hotel", away.awayHit("酒店的自助餐不错"), false); // 旅行语境不收
  eq("aw.no-normal", away.awayHit("我到家了"), false);
  eq("aw.no-empty", away.awayHit(""), false);

  // awayCount：窗口 3 条 12h + 失败/过期不算
  eq("aw.cnt-0", away.awayCount([mk("我到家了", now - H)], now), 0);
  eq("aw.cnt-1", away.awayCount([mk("要出差了", now - H)], now), 1);
  eq("aw.cnt-2", away.awayCount([mk("下周要出差", now - 3 * H), mk("还在外地", now - H)], now), 2);
  eq("aw.cnt-failed", away.awayCount([mk("要出差了", now - H, true)], now), 0);
  eq("aw.cnt-empty", away.awayCount([], now), 0);

  // note：1 次=接住漂+问具体+听见闻；≥2 次=提醒照顾自己+惦记具体
  const a1 = away.note([mk("这周要出差，烦", now - H)], now);
  ok("aw.note-1", a1.indexOf("【他出差在外】") >= 0 && a1.indexOf("住的地方还行吗") >= 0 && a1.indexOf("别只说") >= 0);
  const a2 = away.note([mk("要出差了", now - 3 * H), mk("还在外地呢", now - H)], now);
  ok("aw.note-2", a2.indexOf("更漂") >= 0 && a2.indexOf("什么时候回来") >= 0);
  eq("aw.note-0", away.note([mk("我到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他出差在外】软提示（纯软提示无硬门控）
  const cf44 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.aw-wire", cf44.indexOf("require(\"./away\")") >= 0 && cf44.indexOf("away.note(history, now0)") >= 0);
});

// ---- 22y. family.js：她接他的家事（v1.63.0，接两难+不替他定性家人，别跟着骂别劝理解）----
asyncTests.push(async function testFamily() {
  const family = require("../miniprogram/utils/family");
  const vent = require("../miniprogram/utils/vent");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // familyHit：家人+冲突联合 / 独立强词命中
  eq("fm.hit-cuihun", family.familyHit("我妈又催婚了"), true);
  eq("fm.hit-chaojia", family.familyHit("跟家里吵架了"), true); // 独立强词
  eq("fm.hit-xiangqin", family.familyHit("家里又安排相亲"), true); // 独立强词
  eq("fm.hit-baba", family.familyHit("我爸老骂我不让我辞职"), true);
  eq("fm.hit-guonian", family.familyHit("想到要回家过年就头大"), true);
  // 排除：家人日常/家里设施坏/家人重病/聊别人
  eq("fm.no-normal", family.familyHit("我妈生日"), false); // 家人日常不收
  eq("fm.no-cai", family.familyHit("我妈做的菜真好吃"), false);
  eq("fm.no-shui", family.familyHit("家里水管爆了"), false); // outage 域
  eq("fm.no-bing", family.familyHit("我妈住院了"), false); // 重病让位 setback/persona
  eq("fm.no-third", family.familyHit("他催婚了吗"), false); // 聊别人家事
  eq("fm.no-empty", family.familyHit(""), false);

  // familyCount：窗口 3 条 12h + 失败/过期不算
  eq("fm.cnt-0", family.familyCount([mk("我妈生日", now - H)], now), 0);
  eq("fm.cnt-1", family.familyCount([mk("我妈又催婚了", now - H)], now), 1);
  eq("fm.cnt-2", family.familyCount([mk("我妈又催婚了", now - 3 * H), mk("跟家里吵架了", now - H)], now), 2);
  eq("fm.cnt-failed", family.familyCount([mk("我妈又催婚了", now - H, true)], now), 0);
  eq("fm.cnt-empty", family.familyCount([], now), 0);

  // note：1 次=接两难+不替他定性家人；≥2 次=帮理出口+惦记愧疚
  const f1 = family.note([mk("我妈又催婚了，烦", now - H)], now);
  ok("fm.note-1", f1.indexOf("【他的家事】") >= 0 && f1.indexOf("别替他定性家人") >= 0 && f1.indexOf("别跟着骂") >= 0);
  const f2 = family.note([mk("我妈又催婚了", now - 3 * H), mk("跟家里吵架了", now - H)], now);
  ok("fm.note-2", f2.indexOf("出口") >= 0 && f2.indexOf("回个电话") >= 0 && f2.indexOf("愧疚") >= 0);
  eq("fm.note-0", family.note([mk("我妈生日", now - H)], now), "");

  // vent 家人让位回归（v1.63.0 堵穿帮：他骂家人她不跟着骂）
  eq("vn.no-family", vent.ventHit("我妈真是气死我了"), false); // 家人共现让位
  eq("vn.no-family2", vent.ventHit("我爸真是无语死了"), false);
  eq("vn.still-hit", vent.ventHit("领导真是气死我了"), true); // 外人照收
  eq("vn.note-family-0", vent.note([mk("我妈气死我了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他的家事】软提示（纯软提示无硬门控）
  const cf45 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.fm-wire", cf45.indexOf("require(\"./family\")") >= 0 && cf45.indexOf("family.note(history, now0)") >= 0);
});

// ---- 22z. travel.js：她接他出去玩（v1.64.0，为他开心+让他尽兴，别查岗别念经别问归期）----
asyncTests.push(async function testTravel() {
  const travel = require("../miniprogram/utils/travel");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // travelHit：旅行词命中；考勤打卡/出差/回来了/聊别人/吐槽人挤排除
  eq("tv.hit-chuquwan", travel.travelHit("这周末出去玩"), true);
  eq("tv.hit-lvyou", travel.travelHit("去大理旅游了"), true);
  eq("tv.hit-lvxing", travel.travelHit("明天开始旅行"), true);
  eq("tv.hit-lu", travel.travelHit("自驾游去青海"), true);
  eq("tv.hit-hai", travel.travelHit("到海边了"), true);
  eq("tv.hit-ming", travel.travelHit("三亚好热"), true); // 目的地词
  eq("tv.no-shangban", travel.travelHit("下班打卡了"), false); // 考勤语境
  eq("tv.no-chuchai", travel.travelHit("这边出差第三天"), false); // 归 away 域
  eq("tv.no-huila", travel.travelHit("旅行回来了"), false); // 归 back 域
  eq("tv.no-third", travel.travelHit("她去旅游了"), false); // 聊别人
  eq("tv.no-taiji", travel.travelHit("景点人太多不想去"), false); // 吐槽域
  eq("tv.no-empty", travel.travelHit(""), false);

  // travelCount：窗口 3 条 12h + 失败/过期不算
  eq("tv.cnt-0", travel.travelCount([mk("下班打卡了", now - H)], now), 0);
  eq("tv.cnt-1", travel.travelCount([mk("这周末出去玩", now - H)], now), 1);
  eq("tv.cnt-2", travel.travelCount([mk("去大理旅游了", now - 3 * H), mk("民宿真不错", now - H)], now), 2);
  eq("tv.cnt-failed", travel.travelCount([mk("这周末出去玩", now - H, true)], now), 0);
  eq("tv.cnt-empty", travel.travelCount([], now), 0);

  // note：1 次=为他开心+让他尽兴；≥2 次=参与式陪玩+惦记
  const t1 = travel.note([mk("去大理旅游了，爽", now - H)], now);
  ok("tv.note-1", t1.indexOf("【他出去玩】") >= 0 && t1.indexOf("尽兴") >= 0 && t1.indexOf("别查岗") >= 0);
  const t2 = travel.note([mk("去大理旅游了", now - 3 * H), mk("民宿真不错", now - H)], now);
  ok("tv.note-2", t2.indexOf("假期") >= 0 && t2.indexOf("返程") >= 0 && t2.indexOf("什么时候回来") >= 0);
  eq("tv.note-0", travel.note([mk("下班打卡了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他出去玩】软提示（纯软提示无硬门控）
  const cf46 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.tv-wire", cf46.indexOf("require(\"./travel\")") >= 0 && cf46.indexOf("travel.note(history, now0)") >= 0);
});

// ---- 22aa. waiting.js：她陪他等结果（v1.65.0，陪悬+不催+分散，别催「出了吗」）----
asyncTests.push(async function testWaiting() {
  const waiting = require("../miniprogram/utils/waiting");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // waitHit：等结果词命中；体检/聊别人排除（确定坏结果词本就不中词表）
  eq("wt.hit-mian", waiting.waitHit("面试完了，在等结果"), true);
  eq("wt.hit-fen", waiting.waitHit("明天出分"), true);
  eq("wt.hit-tongzhi", waiting.waitHit("投标在等通知"), true);
  eq("wt.hit-offer", waiting.waitHit("等offer呢"), true);
  eq("wt.hit-kao", waiting.waitHit("考完了，等成绩"), true);
  eq("wt.no-tijian", waiting.waitHit("体检报告出了等复查"), false); // 归 checkup 域
  eq("wt.no-third", waiting.waitHit("他出结果了吗"), false); // 聊别人
  eq("wt.no-normal", waiting.waitHit("晚上等外卖呢"), false); // 「等消息」不在「等外卖」
  eq("wt.no-empty", waiting.waitHit(""), false);

  // waitCount：窗口 3 条 12h + 失败/过期不算
  eq("wt.cnt-0", waiting.waitCount([mk("晚上等外卖呢", now - H)], now), 0);
  eq("wt.cnt-1", waiting.waitCount([mk("面试完了在等结果", now - H)], now), 1);
  eq("wt.cnt-2", waiting.waitCount([mk("面完了", now - 3 * H), mk("还在等通知", now - H)], now), 2);
  eq("wt.cnt-failed", waiting.waitCount([mk("面试完了在等结果", now - H, true)], now), 0);
  eq("wt.cnt-empty", waiting.waitCount([], now), 0);

  // note：1 次=陪悬+不催+分散；≥2 次=陪熬+托底
  const w1 = waiting.note([mk("面试完了在等结果，悬着呢", now - H)], now);
  ok("wt.note-1", w1.indexOf("【他在等】") >= 0 && w1.indexOf("更煎熬") >= 0 && w1.indexOf("别催") >= 0);
  const w2 = waiting.note([mk("面完了", now - 3 * H), mk("还在等通知", now - H)], now);
  ok("wt.note-2", w2.indexOf("陪他熬") >= 0 && w2.indexOf("托底") >= 0 && w2.indexOf("天天问") >= 0);
  eq("wt.note-0", waiting.note([mk("晚上等外卖呢", now - H)], now), "");

  // 接线审计：buildPayload 注入【他在等】软提示（纯软提示无硬门控）
  const cf47 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.wt-wire", cf47.indexOf("require(\"./waiting\")") >= 0 && cf47.indexOf("waiting.note(history, now0)") >= 0);
});

// ---- 22bb. quit.js：她接他辞职念头（v1.66.0，接冲动不评理+帮权衡不拍板，别劝留别劝辞）----
asyncTests.push(async function testQuit() {
  const quit = require("../miniprogram/utils/quit");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // quitHit：辞职词命中；被裁/聊别人排除
  eq("qt.hit-cizhi", quit.quitHit("我想辞职了"), true);
  eq("qt.hit-luoci", quit.quitHit("在考虑要不要裸辞"), true);
  eq("qt.hit-bugan", quit.quitHit("真的不想干了"), true);
  eq("qt.hit-tiaocao", quit.quitHit("在看跳槽的机会"), true);
  eq("qt.hit-cile", quit.quitHit("我上个月辞了"), true); // 已辞空窗也是本域
  eq("qt.no-beicai", quit.quitHit("公司裁员我被裁了"), false); // 被动归 setback 域
  eq("qt.no-third", quit.quitHit("他辞职了吗"), false); // 聊别人
  eq("qt.no-jaban", quit.quitHit("今天加班到十点"), false); // 加班归加班域
  eq("qt.no-empty", quit.quitHit(""), false);

  // quitCount：窗口 3 条 12h + 失败/过期不算
  eq("qt.cnt-0", quit.quitCount([mk("今天加班到十点", now - H)], now), 0);
  eq("qt.cnt-1", quit.quitCount([mk("我想辞职了", now - H)], now), 1);
  eq("qt.cnt-2", quit.quitCount([mk("不想干了", now - 3 * H), mk("在看跳槽机会", now - H)], now), 2);
  eq("qt.cnt-failed", quit.quitCount([mk("我想辞职了", now - H, true)], now), 0);
  eq("qt.cnt-empty", quit.quitCount([], now), 0);

  // note：1 次=接住冲动不评理；≥2 次=帮拆念头+摆账+托底
  const q1 = quit.note([mk("真不想干了，想辞职", now - H)], now);
  ok("qt.note-1", q1.indexOf("【他想辞职】") >= 0 && q1.indexOf("摇摆") >= 0 && q1.indexOf("别劝留") >= 0);
  const q2 = quit.note([mk("不想干了", now - 3 * H), mk("在看跳槽机会", now - H)], now);
  ok("qt.note-2", q2.indexOf("拆成具体") >= 0 && q2.indexOf("托底") >= 0 && q2.indexOf("别替他拍板") >= 0);
  eq("qt.note-0", quit.note([mk("今天加班到十点", now - H)], now), "");

  // 接线审计：buildPayload 注入【他想辞职】软提示（纯软提示无硬门控）
  const cf48 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.qt-wire", cf48.indexOf("require(\"./quit\")") >= 0 && cf48.indexOf("quit.note(history, now0)") >= 0);
});

// ---- 22cc. nightmare.js：她接他的怕（v1.67.0，接住怕不嘲笑+陪过去，别「梦是反的」讲道理）----
asyncTests.push(async function testNightmare() {
  const nightmare = require("../miniprogram/utils/nightmare");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // fearHit：怕词命中；症状/现实焦虑/否定/聊别人排除
  eq("nm.hit-emeng", nightmare.fearHit("刚做噩梦吓醒了"), true);
  eq("nm.hit-klba", nightmare.fearHit("看了恐怖片有点后怕"), true);
  eq("nm.hit-bugan", nightmare.fearHit("一个人不敢关灯睡"), true);
  eq("nm.hit-pahei", nightmare.fearHit("我怕黑"), true);
  eq("nm.hit-mengdao", nightmare.fearHit("梦到我奶奶了"), true);
  eq("nm.no-paleng", nightmare.fearHit("最近有点怕冷心慌"), false); // 症状归 sick 域
  eq("nm.no-pakao", nightmare.fearHit("好怕考不过"), false); // 现实焦虑归 stress 域
  eq("nm.no-fouding", nightmare.fearHit("我才不怕黑"), false); // 否定
  eq("nm.no-third", nightmare.fearHit("她说她做噩梦了"), false); // 聊别人
  eq("nm.no-empty", nightmare.fearHit(""), false);

  // fearCount：窗口 3 条 12h + 失败/过期不算
  eq("nm.cnt-0", nightmare.fearCount([mk("今天看了部电影", now - H)], now), 0);
  eq("nm.cnt-1", nightmare.fearCount([mk("做噩梦吓醒了", now - H)], now), 1);
  eq("nm.cnt-2", nightmare.fearCount([mk("刚看了恐怖片", now - 3 * H), mk("现在有点后怕不敢睡", now - H)], now), 2);
  eq("nm.cnt-failed", nightmare.fearCount([mk("做噩梦吓醒了", now - H, true)], now), 0);
  eq("nm.cnt-empty", nightmare.fearCount([], now), 0);

  // note：1 次=接住怕+让他讲出来；≥2 次=围着陪转
  const m1 = nightmare.note([mk("做噩梦吓醒了，不敢睡", now - H)], now);
  ok("nm.note-1", m1.indexOf("【他被吓着了】") >= 0 && m1.indexOf("不好意思") >= 0 && m1.indexOf("别嘲笑") >= 0);
  const m2 = nightmare.note([mk("刚看了恐怖片", now - 3 * H), mk("现在后怕不敢关灯", now - H)], now);
  ok("nm.note-2", m2.indexOf("围着陪转") >= 0 && m2.indexOf("别催「赶紧睡吧」") >= 0);
  eq("nm.note-0", nightmare.note([mk("今天看了部电影", now - H)], now), "");

  // 接线审计：buildPayload 注入【他被吓着了】软提示（纯软提示无硬门控）
  const cf49 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.nm-wire", cf49.indexOf("require(\"./nightmare\")") >= 0 && cf49.indexOf("nightmare.note(history, now0)") >= 0);
});

// ---- 22dd. fitness.js：她接他健身减肥（v1.68.0，看见具体进度+不当饮食警察，别教练上身）----
asyncTests.push(async function testFitness() {
  const fitness = require("../miniprogram/utils/fitness");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // fitHit：健身词命中；受伤/聊别人排除
  eq("ft.hit-jianshen", fitness.fitHit("我开始健身了"), true);
  eq("ft.hit-paobu", fitness.fitHit("今天跑了五公里"), true);
  eq("ft.hit-jianfei", fitness.fitHit("在减肥呢，瘦了两斤"), true);
  eq("ft.hit-tizhong", fitness.fitHit("今天称了体重，降了"), true);
  eq("ft.hit-jiro", fitness.fitHit("晚上去撸铁了"), true);
  eq("ft.no-lashang", fitness.fitHit("练的时候把腰拉伤了"), false); // 受伤归 sick 域
  eq("ft.no-third", fitness.fitHit("她减肥成功了"), false); // 聊别人
  eq("ft.no-empty", fitness.fitHit(""), false);

  // fitCount：窗口 3 条 12h + 失败/过期不算
  eq("ft.cnt-0", fitness.fitCount([mk("今天天气不错", now - H)], now), 0);
  eq("ft.cnt-1", fitness.fitCount([mk("今天跑了五公里", now - H)], now), 1);
  eq("ft.cnt-2", fitness.fitCount([mk("开始健身了", now - 3 * H), mk("昨晚撸铁到现在肌肉酸", now - H)], now), 2);
  eq("ft.cnt-failed", fitness.fitCount([mk("今天跑了五公里", now - H, true)], now), 0);
  eq("ft.cnt-empty", fitness.fitCount([], now), 0);

  // note：1 次=看见具体进度+关心别练伤；≥2 次=接丧+不当饮食警察
  const f1 = fitness.note([mk("今天跑了五公里，在减肥", now - H)], now);
  ok("ft.note-1", f1.indexOf("【他在健身】") >= 0 && f1.indexOf("夸到点上") >= 0 && f1.indexOf("别饮食警察") >= 0);
  const f2 = fitness.note([mk("开始健身了", now - 3 * H), mk("练了一周体重没变化好烦", now - H)], now);
  ok("ft.note-2", f2.indexOf("难熬段") >= 0 && f2.indexOf("平台期") >= 0 && f2.indexOf("别当饮食警察") >= 0);
  eq("ft.note-0", fitness.note([mk("今天天气不错", now - H)], now), "");

  // 接线审计：buildPayload 注入【他在健身】软提示（纯软提示无硬门控）
  const cf50 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ft-wire", cf50.indexOf("require(\"./fitness\")") >= 0 && cf50.indexOf("fitness.note(history, now0)") >= 0);
});

// ---- 22ee. study.js：她陪他备考学新东西（v1.69.0，接烦不查作业不灌方法，别「肯定能过」空洞打气）----
asyncTests.push(async function testStudy() {
  const study = require("../miniprogram/utils/study");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // studyHit：学习词命中；关口前夕/聊别人排除
  eq("st.hit-beikao", study.studyHit("在备考CPA呢"), true);
  eq("st.hit-xueche", study.studyHit("今天练科二，练到怀疑人生"), true);
  eq("st.hit-kanshu", study.studyHit("书看不进去了"), true);
  eq("st.hit-danci", study.studyHit("背单词背到崩溃"), true);
  eq("st.hit-kaoyan", study.studyHit("准备考研中"), true);
  eq("st.no-eve", study.studyHit("明天要考试了"), false); // 前夕归 eve 域
  eq("st.no-third", study.studyHit("他备考挺拼的"), false); // 聊别人
  eq("st.no-empty", study.studyHit(""), false);

  // studyCount：窗口 3 条 12h + 失败/过期不算
  eq("st.cnt-0", study.studyCount([mk("今天下班了", now - H)], now), 0);
  eq("st.cnt-1", study.studyCount([mk("在刷题，好烦", now - H)], now), 1);
  eq("st.cnt-2", study.studyCount([mk("在备考CPA", now - 3 * H), mk("书看不进去啊", now - H)], now), 2);
  eq("st.cnt-failed", study.studyCount([mk("在刷题", now - H, true)], now), 0);
  eq("st.cnt-empty", study.studyCount([], now), 0);

  // note：1 次=接住烦+让他歇会儿；≥2 次=陪松口气+接自我怀疑
  const s1 = study.note([mk("书看不进去了，烦死", now - H)], now);
  ok("st.note-1", s1.indexOf("【他在备考】") >= 0 && s1.indexOf("烦的是书不是你") >= 0 && s1.indexOf("别问进度") >= 0);
  const s2 = study.note([mk("在备考CPA", now - 3 * H), mk("刷题刷到怀疑自己，我是不是太笨了", now - H)], now);
  ok("st.note-2", s2.indexOf("熬着呢") >= 0 && s2.indexOf("不是你笨") >= 0 && s2.indexOf("别催进度") >= 0);
  eq("st.note-0", study.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他在备考】软提示（纯软提示无硬门控）
  const cf51 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.st-wire", cf51.indexOf("require(\"./study\")") >= 0 && cf51.indexOf("study.note(history, now0)") >= 0);
});

asyncTests.push(async function testInvest() {
  const invest = require("../miniprogram/utils/invest");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // lossHit：亏损词命中；摔跤跌/庆幸否定/聊别人排除
  eq("inv.hit-kui", invest.lossHit("基金又亏了"), true);
  eq("inv.hit-tao", invest.lossHit("股票被套牢了"), true);
  eq("inv.hit-lv", invest.lossHit("今天又绿了，服了"), true);
  eq("inv.hit-jiucai", invest.lossHit("我这韭菜当的"), true);
  eq("inv.hit-zhuigao", invest.lossHit("又追高了，肉疼"), true);
  eq("inv.no-shuai", invest.lossHit("一跤跌倒磕破皮"), false); // 摔跤的「跌」不是理财
  eq("inv.no-xing", invest.lossHit("还好没买那只基金"), false); // 庆幸否定
  eq("inv.no-third", invest.lossHit("他炒股亏了不少"), false); // 聊别人
  eq("inv.no-empty", invest.lossHit(""), false);

  // lossCount：窗口 3 条 12h + 失败/过期不算
  eq("inv.cnt-0", invest.lossCount([mk("今天下班了", now - H)], now), 0);
  eq("inv.cnt-1", invest.lossCount([mk("基金又绿了", now - H)], now), 1);
  eq("inv.cnt-2", invest.lossCount([mk("股票被套了", now - 3 * H), mk("唉又跌了", now - H)], now), 2);
  eq("inv.cnt-failed", invest.lossCount([mk("又跌了", now - H, true)], now), 0);
  eq("inv.cnt-empty", invest.lossCount([], now), 0);

  // note：1 次=接肉疼+嘴硬给台阶；≥2 次=陪看开+接自嘲
  const i1 = invest.note([mk("基金又亏了，唉", now - H)], now);
  ok("inv.note-1", i1.indexOf("【他亏钱了】") >= 0 && i1.indexOf("接肉疼") >= 0 && i1.indexOf("别马后炮") >= 0);
  const i2 = invest.note([mk("股票被套了", now - 3 * H), mk("我这韭菜当的", now - H)], now);
  ok("inv.note-2", i2.indexOf("跌得他不痛快") >= 0 && i2.indexOf("别趁机劝退") >= 0);
  eq("inv.note-0", invest.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他亏钱了】软提示（纯软提示无硬门控）
  const cf70 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.inv-wire", cf70.indexOf("require(\"./invest\")") >= 0 && cf70.indexOf("invest.note(history, now0)") >= 0);
});

asyncTests.push(async function testFallout() {
  const fallout = require("../miniprogram/utils/fallout");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // falloutHit：闹掰词命中；宠物误报/聊别人排除
  eq("fr.hit-naobai", fallout.falloutHit("跟发小闹掰了"), true);
  eq("fr.hit-buli", fallout.falloutHit("兄弟不理我了"), true);
  eq("fr.hit-juejiao", fallout.falloutHit("差点就绝交了"), true);
  eq("fr.hit-labei", fallout.falloutHit("他把我拉黑了"), true);
  eq("fr.hit-pair", fallout.falloutHit("跟朋友吵翻了，冷战了"), true); // 称谓+吵翻组合
  eq("fr.hit-pair2", fallout.falloutHit("和哥们决裂了"), true);
  eq("fr.no-cat", fallout.falloutHit("猫不理我了"), false); // 宠物误报
  eq("fr.no-third", fallout.falloutHit("他俩闹掰了"), false); // 聊别人
  eq("fr.no-plain", fallout.falloutHit("今天有点烦"), false);
  eq("fr.no-empty", fallout.falloutHit(""), false);

  // falloutCount：窗口 3 条 12h + 失败/过期不算
  eq("fr.cnt-0", fallout.falloutCount([mk("今天下班了", now - H)], now), 0);
  eq("fr.cnt-1", fallout.falloutCount([mk("跟发小闹掰了", now - H)], now), 1);
  eq("fr.cnt-2", fallout.falloutCount([mk("跟朋友冷战了", now - 3 * H), mk("兄弟不理我了", now - H)], now), 2);
  eq("fr.cnt-failed", fallout.falloutCount([mk("闹掰了", now - H, true)], now), 0);
  eq("fr.cnt-empty", fallout.falloutCount([], now), 0);

  // note：1 次=站他这边听完别当裁判；≥2 次=陪倒憋着的话+陪权衡
  const f1 = fallout.note([mk("跟发小闹掰了，唉", now - H)], now);
  ok("fr.note-1", f1.indexOf("【他跟朋友闹掰了】") >= 0 && f1.indexOf("站他这边") >= 0 && f1.indexOf("别当裁判") >= 0);
  const f2 = fallout.note([mk("跟朋友冷战了", now - 3 * H), mk("兄弟不理我了，唉", now - H)], now);
  ok("fr.note-2", f2.indexOf("过不去") >= 0 && f2.indexOf("不替他拍板") >= 0);
  eq("fr.note-0", fallout.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他跟朋友闹掰了】软提示（纯软提示无硬门控）
  const cf71 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.fr-wire", cf71.indexOf("require(\"./fallout\")") >= 0 && cf71.indexOf("fallout.note(history, now0)") >= 0);
});

asyncTests.push(async function testBanquet() {
  const banquet = require("../miniprogram/utils/banquet");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // banquetHit：应酬词命中；快乐局/戒酒/聊别人排除
  eq("bq.hit-yingchou", banquet.banquetHit("今晚又得应酬，烦"), true);
  eq("bq.hit-fanju", banquet.banquetHit("这破饭局躲不掉"), true);
  eq("bq.hit-pei", banquet.banquetHit("陪客户喝了一晚上"), true);
  eq("bq.hit-dangjiu", banquet.banquetHit("今天挡了三杯酒"), true);
  eq("bq.no-friend", banquet.banquetHit("跟朋友喝酒挺开心"), false); // 快乐局不在域内（词表未收「喝酒」）
  eq("bq.no-jiejiu", banquet.banquetHit("我决定戒酒了"), false); // 戒酒决心
  eq("bq.no-third", banquet.banquetHit("他应酬挺多的"), false); // 聊别人
  eq("bq.no-plain", banquet.banquetHit("今晚吃火锅"), false);
  eq("bq.no-empty", banquet.banquetHit(""), false);

  // banquetCount：窗口 3 条 12h + 失败/过期不算
  eq("bq.cnt-0", banquet.banquetCount([mk("今天下班了", now - H)], now), 0);
  eq("bq.cnt-1", banquet.banquetCount([mk("又得去陪领导吃饭", now - H)], now), 1);
  eq("bq.cnt-2", banquet.banquetCount([mk("今晚有饭局", now - 3 * H), mk("刚陪完客户回来，累瘫了", now - H)], now), 2);
  eq("bq.cnt-failed", banquet.banquetCount([mk("应酬去了", now - H, true)], now), 0);
  eq("bq.cnt-empty", banquet.banquetCount([], now), 0);

  // note：1 次=接身不由己+心疼不唠叨；≥2 次=多问少说+回来别追问
  const b1 = banquet.note([mk("今晚又得陪客户喝酒", now - H)], now);
  ok("bq.note-1", b1.indexOf("【他在应酬】") >= 0 && b1.indexOf("身不由己") >= 0 && b1.indexOf("别讲道理") >= 0);
  const b2 = banquet.note([mk("今晚有饭局", now - 3 * H), mk("应酬完累死了", now - H)], now);
  ok("bq.note-2", b2.indexOf("熬着呢") >= 0 && b2.indexOf("别追问细节") >= 0);
  eq("bq.note-0", banquet.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他在应酬】软提示（纯软提示无硬门控）
  const cf72 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.bq-wire", cf72.indexOf("require(\"./banquet\")") >= 0 && cf72.indexOf("banquet.note(history, now0)") >= 0);
});

asyncTests.push(async function testDilemma() {
  const dilemma = require("../miniprogram/utils/dilemma");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // dilemmaHit：纠结状态词命中；否定/聊别人/裸情话排除
  eq("dm.hit-jiujie", dilemma.dilemmaHit("好纠结啊，两个都放不下"), true);
  eq("dm.hit-nanxuan", dilemma.dilemmaHit("真的太难选了"), true);
  eq("dm.hit-nabuding", dilemma.dilemmaHit("两个 offer 拿不定主意"), true);
  eq("dm.hit-zuoyou", dilemma.dilemmaHit("现在左右为难"), true);
  eq("dm.hit-juexin", dilemma.dilemmaHit("就是下不了决心"), true);
  eq("dm.hit-liangbian", dilemma.dilemmaHit("两边都想要"), true);
  eq("dm.hit-shedebu", dilemma.dilemmaHit("舍不得换工作"), true); // 组合舍不得
  eq("dm.no-bie", dilemma.dilemmaHit("别纠结了，决定吧"), false); // 否定
  eq("dm.no-third", dilemma.dilemmaHit("他纠结好久了"), false); // 聊别人
  eq("dm.no-qinghua", dilemma.dilemmaHit("舍不得你"), false); // 裸情话
  eq("dm.no-yuyi", dilemma.dilemmaHit("犹豫了一下就买了"), false); // 裸犹豫不收
  eq("dm.no-plain", dilemma.dilemmaHit("今晚吃火锅"), false);
  eq("dm.no-empty", dilemma.dilemmaHit(""), false);

  // dilemmaCount：窗口 3 条 12h + 失败/过期不算
  eq("dm.cnt-0", dilemma.dilemmaCount([mk("今天下班了", now - H)], now), 0);
  eq("dm.cnt-1", dilemma.dilemmaCount([mk("好纠结啊", now - H)], now), 1);
  eq("dm.cnt-2", dilemma.dilemmaCount([mk("两个 offer 拿不定主意", now - 3 * H), mk("还是纠结", now - H)], now), 2);
  eq("dm.cnt-failed", dilemma.dilemmaCount([mk("太纠结了", now - H, true)], now), 0);
  eq("dm.cnt-empty", dilemma.dilemmaCount([], now), 0);

  // note：1 次=接住纠结+理清不拍板+给托底；≥2 次=陪说破+陪搁着
  const d1 = dilemma.note([mk("好纠结，不知道怎么选", now - H)], now);
  ok("dm.note-1", d1.indexOf("【他在纠结】") >= 0 && d1.indexOf("不替他拍板") >= 0 && d1.indexOf("别替他做决定") >= 0);
  const d2 = dilemma.note([mk("太纠结了", now - 3 * H), mk("还是拿不定", now - H)], now);
  ok("dm.note-2", d2.indexOf("拖着") >= 0 && d2.indexOf("别催他拍板") >= 0);
  eq("dm.note-0", dilemma.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他在纠结】软提示（纯软提示无硬门控）
  const cf73 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.dm-wire", cf73.indexOf("require(\"./dilemma\")") >= 0 && cf73.indexOf("dilemma.note(history, now0)") >= 0);
});

asyncTests.push(async function testCommute() {
  const commute = require("../miniprogram/utils/commute");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // commuteHit：通勤煎熬词命中；好消息/聊别人/出行方式陈述排除
  eq("cm.hit-tongqin", commute.commuteHit("通勤来回仨小时，烦死了"), true);
  eq("cm.hit-jiditie", commute.commuteHit("挤地铁挤成沙丁鱼"), true);
  eq("cm.hit-du", commute.commuteHit("又堵在路上了"), true);
  eq("cm.hit-gaofeng", commute.commuteHit("晚高峰根本动不了"), true);
  eq("cm.hit-huanche", commute.commuteHit("今天倒了三趟车"), true);
  eq("cm.hit-zhan", commute.commuteHit("站了一路"), true);
  eq("cm.no-good", commute.commuteHit("今天一路畅通"), false); // 好消息
  eq("cm.no-bujia", commute.commuteHit("今天地铁居然不挤"), false); // 否定
  eq("cm.no-third", commute.commuteHit("他通勤挺远的"), false); // 聊别人
  eq("cm.no-mode", commute.commuteHit("坐地铁来找你"), false); // 出行方式陈述不是诉苦
  eq("cm.no-plain", commute.commuteHit("今晚吃火锅"), false);
  eq("cm.no-empty", commute.commuteHit(""), false);

  // commuteCount：窗口 3 条 12h + 失败/过期不算
  eq("cm.cnt-0", commute.commuteCount([mk("今天下班了", now - H)], now), 0);
  eq("cm.cnt-1", commute.commuteCount([mk("又堵车了", now - H)], now), 1);
  eq("cm.cnt-2", commute.commuteCount([mk("早高峰挤死", now - 3 * H), mk("还在堵", now - H)], now), 2);
  eq("cm.cnt-failed", commute.commuteCount([mk("通勤好烦", now - H, true)], now), 0);
  eq("cm.cnt-empty", commute.commuteCount([], now), 0);

  // note：1 次=接住钝磨+别给方案别除以十四亿；≥2 次=陪耗+不催
  const c1 = commute.note([mk("挤地铁挤了一路", now - H)], now);
  ok("cm.note-1", c1.indexOf("【他通勤熬着】") >= 0 && c1.indexOf("钝磨") >= 0 && c1.indexOf("别急着给方案") >= 0);
  const c2 = commute.note([mk("早高峰挤死", now - 3 * H), mk("还在堵车", now - H)], now);
  ok("cm.note-2", c2.indexOf("天天都在磨") >= 0 && c2.indexOf("别再提换房换工作") >= 0);
  eq("cm.note-0", commute.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他通勤熬着】软提示（纯软提示无硬门控）
  const cf74 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.cm-wire", cf74.indexOf("require(\"./commute\")") >= 0 && cf74.indexOf("commute.note(history, now0)") >= 0);
});

asyncTests.push(async function testGame() {
  const game = require("../miniprogram/utils/game");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // gameHit：游戏输局词命中；快乐局/聊别人/活动陈述排除
  eq("gm.hit-liangui", game.gameHit("连跪五把，气死"), true);
  eq("gm.hit-diaofen", game.gameHit("掉回钻石了"), true);
  eq("gm.hit-duiy", game.gameHit("队友太坑了"), true);
  eq("gm.hit-jizhi", game.gameHit("匹配机制有毒"), true);
  eq("gm.hit-po", game.gameHit("这破游戏真恶心"), true);
  eq("gm.hit-xiezai", game.gameHit("差点卸载了"), true);
  eq("gm.no-win", game.gameHit("今天上分了"), false); // 快乐局归 cheer
  eq("gm.no-third", game.gameHit("他连跪一下午"), false); // 聊别人
  eq("gm.no-happy", game.gameHit("今晚开黑吗"), false); // 活动陈述
  eq("gm.no-plain", game.gameHit("今晚吃火锅"), false);
  eq("gm.no-empty", game.gameHit(""), false);

  // gameCount：窗口 3 条 12h + 失败/过期不算
  eq("gm.cnt-0", game.gameCount([mk("今天下班了", now - H)], now), 0);
  eq("gm.cnt-1", game.gameCount([mk("又连跪了", now - H)], now), 1);
  eq("gm.cnt-2", game.gameCount([mk("队友太坑", now - 3 * H), mk("还在掉分", now - H)], now), 2);
  eq("gm.cnt-failed", game.gameCount([mk("连跪气死", now - H, true)], now), 0);
  eq("gm.cnt-empty", game.gameCount([], now), 0);

  // note：1 次=接火气+别劝退别否定别教他玩；≥2 次=劝歇一口+陪等火灭
  const g1 = game.note([mk("连跪五把", now - H)], now);
  ok("gm.note-1", g1.indexOf("【他游戏连跪】") >= 0 && g1.indexOf("上头的胜负心") >= 0 && g1.indexOf("别劝退游戏") >= 0);
  const g2 = game.note([mk("队友太坑了", now - 3 * H), mk("又连跪", now - H)], now);
  ok("gm.note-2", g2.indexOf("手气背到家") >= 0 && g2.indexOf("别复盘他的失误") >= 0);
  eq("gm.note-0", game.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他游戏连跪】软提示（纯软提示无硬门控）
  const cf75 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.gm-wire", cf75.indexOf("require(\"./game\")") >= 0 && cf75.indexOf("game.note(history, now0)") >= 0);
});

asyncTests.push(async function testRefund() {
  const refund = require("../miniprogram/utils/refund");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // refundHit：踩坑维权词命中；快乐局/收尾/聊别人排除
  eq("rf.hit-buhuodui", refund.refundHit("货不对板，跟图片差远了"), true);
  eq("rf.hit-tuikuan", refund.refundHit("退款申请三天了客服一直踢皮球"), true);
  eq("rf.hit-jiuhuo", refund.refundHit("买到假货了，气死"), true);
  eq("rf.hit-xinmai", refund.refundHit("刚买的外套就开线"), true);
  eq("rf.hit-diaose", refund.refundHit("洗一次就掉色"), true);
  eq("rf.hit-cha", refund.refundHit("想给差评，商家还不让"), true);
  eq("rf.hit-caikeng", refund.refundHit("这店真踩坑"), true);
  eq("rf.no-zhenxiang", refund.refundHit("这家店真香，划算"), false); // 快乐局
  eq("rf.no-shouhuo", refund.refundHit("快递到了，拆快递去"), false); // 收货快乐局
  eq("rf.no-third", refund.refundHit("她踩坑买了一堆假货"), false); // 聊别人
  eq("rf.no-plain", refund.refundHit("周末去商场逛逛"), false);
  eq("rf.no-empty", refund.refundHit(""), false);

  // refundCount：窗口 3 条 12h + 失败/过期不算
  eq("rf.cnt-0", refund.refundCount([mk("今天加班到八点", now - H)], now), 0);
  eq("rf.cnt-1", refund.refundCount([mk("买的东西货不对板", now - H)], now), 1);
  eq("rf.cnt-2", refund.refundCount([mk("客服一直踢皮球", now - 3 * H), mk("气得我想打假", now - H)], now), 2);
  eq("rf.cnt-failed", refund.refundCount([mk("退货烦死了", now - H, true)], now), 0);
  eq("rf.cnt-empty", refund.refundCount([], now), 0);

  // note：1 次=接火不评他+别马后炮别教维权；≥2 次=陪骂+扯不扯他自己定
  const r1 = refund.note([mk("刚买就开线，气死", now - H)], now);
  ok("rf.note-1", r1.indexOf("【他网购踩坑】") >= 0 && r1.indexOf("别马后炮") >= 0 && r1.indexOf("别教维权") >= 0);
  const r2 = refund.note([mk("客服踢皮球", now - 3 * H), mk("不想再跟他们扯皮了", now - H)], now);
  ok("rf.note-2", r2.indexOf("维权扯皮") >= 0 && r2.indexOf("别催他") >= 0);
  eq("rf.note-0", refund.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他网购踩坑】软提示（纯软提示无硬门控）
  const cf76 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.rf-wire", cf76.indexOf("require(\"./refund\")") >= 0 && cf76.indexOf("refund.note(history, now0)") >= 0);
});

asyncTests.push(async function testOwe() {
  const owe = require("../miniprogram/utils/owe");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // oweHit：借出钱要不回命中；他自己的债/收尾/聊别人排除
  eq("ow.hit-jiegei", owe.oweHit("借给哥们三千，两个月了一分没还"), true);
  eq("ow.hit-chuqu", owe.oweHit("借出去的钱就跟打了水漂似的"), true);
  eq("ow.hit-buhuan", owe.oweHit("欠的钱就是不还"), true);
  eq("ow.hit-meihuan", owe.oweHit("到现在还没还我"), true);
  eq("ow.hit-cui", owe.oweHit("催他还钱，他装没看见"), true);
  eq("ow.hit-laizhang", owe.oweHit("干脆想赖账了"), true);
  eq("ow.hit-qianzhe", owe.oweHit("一直欠着，提都不提"), true);
  eq("ow.no-zhai", owe.oweHit("这个月要还房贷，压力好大"), false); // 他自己的债
  eq("ow.no-jieru", owe.oweHit("我跟同事借了点钱周转"), false); // 他向别人借
  eq("ow.no-shouwei", owe.oweHit("他还完了，这事算了"), false); // 收尾
  eq("ow.no-third", owe.oweHit("他借了朋友一大笔钱不还"), false); // 聊别人
  eq("ow.no-empty", owe.oweHit(""), false);

  // oweCount：窗口 3 条 12h + 失败/过期不算
  eq("ow.cnt-0", owe.oweCount([mk("今天挺顺利的", now - H)], now), 0);
  eq("ow.cnt-1", owe.oweCount([mk("借给同事的钱还没还", now - H)], now), 1);
  eq("ow.cnt-2", owe.oweCount([mk("催了也不还", now - 3 * H), mk("就是赖着不还", now - H)], now), 2);
  eq("ow.cnt-failed", owe.oweCount([mk("欠钱不还气死我", now - H, true)], now), 0);
  eq("ow.cnt-empty", owe.oweCount([], now), 0);

  // note：1 次=接憋屈+站他这边别算账别教话术；≥2 次=陪捋这笔账他自己定
  const o1 = owe.note([mk("借给哥们三千没还，不好意思催", now - H)], now);
  ok("ow.note-1", o1.indexOf("【他借钱要不回】") >= 0 && o1.indexOf("不好意思催") >= 0 && o1.indexOf("别教话术") >= 0);
  const o2 = owe.note([mk("催他还钱他装没看见", now - 3 * H), mk("这笔钱一直欠着", now - H)], now);
  ok("ow.note-2", o2.indexOf("硌在心里") >= 0 && o2.indexOf("别替他拍板") >= 0);
  eq("ow.note-0", owe.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他借钱要不回】软提示（纯软提示无硬门控）
  const cf77 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ow-wire", cf77.indexOf("require(\"./owe\")") >= 0 && cf77.indexOf("owe.note(history, now0)") >= 0);
});

asyncTests.push(async function testWasted() {
  const wasted = require("../miniprogram/utils/wasted");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // wastedHit：心血归零命中；好消息/聊别人排除
  eq("wa.hit-baocun", wasted.wastedHit("写了一下午的文档没保存，全没了"), true);
  eq("wa.hit-lanping", wasted.wastedHit("电脑蓝屏了，改的东西全没了"), true);
  eq("wa.hit-shantui", wasted.wastedHit("录到一半软件闪退"), true);
  eq("wa.hit-baigan", wasted.wastedHit("今天算是白干了"), true);
  eq("wa.hit-chongxie", wasted.wastedHit("全得重写，烦死了"), true);
  eq("wa.hit-daimadui", wasted.wastedHit("代码丢了，三小时白敲"), true);
  eq("wa.hit-gongkui", wasted.wastedHit("就差最后一步，功亏一篑"), true);
  eq("wa.no-beifen", wasted.wastedHit("还好有备份，找回来了"), false); // 好消息
  eq("wa.no-huiwu", wasted.wastedHit("电脑有点卡，重启下"), false); // 卡了重连不是归零
  eq("wa.no-third", wasted.wastedHit("她说她文档没保存丢了"), false); // 聊别人
  eq("wa.no-empty", wasted.wastedHit(""), false);

  // wastedCount：窗口 3 条 12h + 失败/过期不算
  eq("wa.cnt-0", wasted.wastedCount([mk("今天挺顺的", now - H)], now), 0);
  eq("wa.cnt-1", wasted.wastedCount([mk("文档没保存全没了", now - H)], now), 1);
  eq("wa.cnt-2", wasted.wastedCount([mk("蓝屏了全没了", now - 3 * H), mk("全得重写", now - H)], now), 2);
  eq("wa.cnt-failed", wasted.wastedCount([mk("心血白干真崩溃", now - H, true)], now), 0);
  eq("wa.cnt-empty", wasted.wastedCount([], now), 0);

  // note：1 次=先接崩溃+自责别接茬别讲道理；≥2 次=让他先骂完+陪定重来步子
  const w1 = wasted.note([mk("写了一下午没保存全没了，我真蠢", now - H)], now);
  ok("wa.note-1", w1.indexOf("【他心血白干】") >= 0 && w1.indexOf("先接崩溃") >= 0 && w1.indexOf("别讲道理") >= 0);
  const w2 = wasted.note([mk("蓝屏了，一上午全没了", now - 3 * H), mk("全得重写", now - H)], now);
  ok("wa.note-2", w2.indexOf("让他先骂完") >= 0 && w2.indexOf("别提备份道理") >= 0);
  eq("wa.note-0", wasted.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他心血白干】软提示（纯软提示无硬门控）
  const cf78 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.wa-wire", cf78.indexOf("require(\"./wasted\")") >= 0 && cf78.indexOf("wasted.note(history, now0)") >= 0);
});

asyncTests.push(async function testHaircut() {
  const haircut = require("../miniprogram/utils/haircut");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // haircutHit：头上翻车命中；打算/满意/聊别人排除
  eq("hc.hit-jianhui", haircut.haircutHit("刚剪完，像狗啃的一样，剪毁了"), true);
  eq("hc.hit-caidan", haircut.haircutHit("刘海剪太短了，没脸出门"), true);
  eq("hc.hit-tanghuai", haircut.haircutHit("烫坏了，一整个炸毛"), true);
  eq("hc.hit-tony", haircut.haircutHit("tony 老师下手太重了，我不行了"), true);
  eq("hc.hit-jianfa", haircut.haircutHit("今天理发翻车了，花钱买罪受"), true);
  eq("hc.hit-duan", haircut.haircutHit("剪太短了，整个人都不好了"), true);
  eq("hc.no-dasuan", haircut.haircutHit("想去理发，换个精神点的"), false); // 打算咨询
  eq("hc.no-manyi", haircut.haircutHit("剪得挺好，这次靠谱"), false); // 满意
  eq("hc.no-bangwo", haircut.haircutHit("帮我剪一下这个视频"), false); // 别的语境
  eq("hc.no-third", haircut.haircutHit("她说她发型被剪毁了"), false); // 聊别人
  eq("hc.no-empty", haircut.haircutHit(""), false);

  // haircutCount：窗口 3 条 12h + 失败/过期不算
  eq("hc.cnt-0", haircut.haircutCount([mk("今天挺顺的", now - H)], now), 0);
  eq("hc.cnt-1", haircut.haircutCount([mk("理发翻车了，像狗啃的", now - H)], now), 1);
  eq("hc.cnt-2", haircut.haircutCount([mk("剪毁了，没脸出门", now - 3 * H), mk("发型毁了，全得重新留", now - H)], now), 2);
  eq("hc.cnt-failed", haircut.haircutCount([mk("头发剪残了真糟心", now - H, true)], now), 0);
  eq("hc.cnt-empty", haircut.haircutCount([], now), 0);

  // note：1 次=先接嫌弃+陪损 Tony 别追责别硬夸；≥2 次=递陪伴不反复提发型
  const h1 = haircut.note([mk("今天理发翻车了，剪得像狗啃的", now - H)], now);
  ok("hc.note-1", h1.indexOf("【他理发翻车】") >= 0 && h1.indexOf("先接嫌弃") >= 0 && h1.indexOf("别追责") >= 0);
  const h2 = haircut.note([mk("剪毁了，出门都没脸", now - 3 * H), mk("这发型毁了，还得顶着", now - H)], now);
  ok("hc.note-2", h2.indexOf("真在意自己的样子") >= 0 && h2.indexOf("别反复提发型") >= 0);
  eq("hc.note-0", haircut.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他理发翻车】软提示（纯软提示无硬门控）
  const cf79 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.hc-wire", cf79.indexOf("require(\"./haircut\")") >= 0 && cf79.indexOf("haircut.note(history, now0)") >= 0);
});

asyncTests.push(async function testBlunder() {
  const blunder = require("../miniprogram/utils/blunder");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // blunderHit：社死瞬间命中；别的语境/聊别人排除
  eq("bl.hit-facuocuo", blunder.blunderHit("完了，吐槽老板的消息发错群了"), true);
  eq("bl.hit-chebuhui", blunder.blunderHit("撤回不了了，全公司都看到了"), true);
  eq("bl.hit-shesi", blunder.blunderHit("当众念错名字，直接社死"), true);
  eq("bl.hit-jiaozhi", blunder.blunderHit("脚趾抠地，抠出三室一厅"), true);
  eq("bl.hit-ganga", blunder.blunderHit("当场尴尬死了，想找个地缝钻进去"), true);
  eq("bl.hit-diuren", blunder.blunderHit("这回太丢人了，没脸见人"), true);
  eq("bl.hit-fachqu", blunder.blunderHit("消息发出去了才发现是发错对象"), true);
  eq("bl.no-hongbao", blunder.blunderHit("记得帮我发个红包"), false); // 别的发
  eq("bl.no-xiaosi", blunder.blunderHit("这个视频笑死我了"), false); // 他自己的开心
  eq("bl.no-third", blunder.blunderHit("她发错消息社死了，笑死"), false); // 聊别人
  eq("bl.no-empty", blunder.blunderHit(""), false);

  // blunderCount：窗口 3 条 12h + 失败/过期不算
  eq("bl.cnt-0", blunder.blunderCount([mk("今天挺顺的", now - H)], now), 0);
  eq("bl.cnt-1", blunder.blunderCount([mk("发错群了，社死", now - H)], now), 1);
  eq("bl.cnt-2", blunder.blunderCount([mk("发错群了，没脸见人", now - 3 * H), mk("还在脑内回放，太丢人了", now - H)], now), 2);
  eq("bl.cnt-failed", blunder.blunderCount([mk("发错消息社死了", now - H, true)], now), 0);
  eq("bl.cnt-empty", blunder.blunderCount([], now), 0);

  // note：1 次=先接烫+自己人先笑泄压别追问别说教；≥2 次=给时间感别复盘
  const b1 = blunder.note([mk("发错群了，脚趾抠地", now - H)], now);
  ok("bl.note-1", b1.indexOf("【他社死了】") >= 0 && b1.indexOf("先接住") >= 0 && b1.indexOf("别追问细节") >= 0);
  const b2 = blunder.note([mk("发错群了，撤回不了", now - 3 * H), mk("还在回放，太丢人了", now - H)], now);
  ok("bl.note-2", b2.indexOf("脑内回放") >= 0 && b2.indexOf("帮他复盘") >= 0);
  eq("bl.note-0", blunder.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他社死了】软提示（纯软提示无硬门控）
  const cf80 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.bl-wire", cf80.indexOf("require(\"./blunder\")") >= 0 && cf80.indexOf("blunder.note(history, now0)") >= 0);
});

asyncTests.push(async function testUtility() {
  const utility = require("../miniprogram/utils/utility");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // utilityHit：断供命中；恢复/聊别人排除
  eq("ut.hit-tingdian", utility.utilityHit("停电了，热得睡不着"), true);
  eq("ut.hit-tiaozha", utility.utilityHit("跳闸了，全屋都黑了"), true);
  eq("ut.hit-tingshui", utility.utilityHit("停水了，澡都洗不成"), true);
  eq("ut.hit-duanwang", utility.utilityHit("断网了，游戏都上不去"), true);
  eq("ut.hit-dianti", utility.utilityHit("电梯坏了，爬了十八楼"), true);
  eq("ut.hit-wangduan", utility.utilityHit("网断了，正好在打游戏"), true);
  eq("ut.no-laidian", utility.utilityHit("来电了，终于凉快了"), false); // 恢复
  eq("ut.no-shouji", utility.utilityHit("手机没电了，充电宝也空了"), false); // 裸没电不收
  eq("ut.no-kale", utility.utilityHit("网有点卡，急死"), false); // 卡了不是断供
  eq("ut.no-third", utility.utilityHit("他们小区停电了，停了一晚上"), false); // 聊别人
  eq("ut.no-empty", utility.utilityHit(""), false);

  // utilityCount：窗口 3 条 12h + 失败/过期不算
  eq("ut.cnt-0", utility.utilityCount([mk("今天挺顺的", now - H)], now), 0);
  eq("ut.cnt-1", utility.utilityCount([mk("停电了，热死了", now - H)], now), 1);
  eq("ut.cnt-2", utility.utilityCount([mk("跳闸了，全黑", now - 3 * H), mk("停电都仨小时了，热得受不了", now - H)], now), 2);
  eq("ut.cnt-failed", utility.utilityCount([mk("停电了真烦", now - H, true)], now), 0);
  eq("ut.cnt-empty", utility.utilityCount([], now), 0);

  // note：1 次=先接烦+陪损物业别讲道理别比惨；≥2 次=让他倒烦+递实心关心
  const u1 = utility.note([mk("停电了，热得睡不着", now - H)], now);
  ok("ut.note-1", u1.indexOf("【他家里断供】") >= 0 && u1.indexOf("先接烦") >= 0 && u1.indexOf("别比惨") >= 0);
  const u2 = utility.note([mk("跳闸了，全黑", now - 3 * H), mk("停电都仨小时了，热得受不了", now - H)], now);
  ok("ut.note-2", u2.indexOf("让他把烦倒完") >= 0 && u2.indexOf("别催「快报修」") >= 0);
  eq("ut.note-0", utility.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他家里断供】软提示（纯软提示无硬门控）
  const cf81 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ut-wire", cf81.indexOf("require(\"./utility\")") >= 0 && cf81.indexOf("utility.note(history, now0)") >= 0);
});

asyncTests.push(async function testNeighbor() {
  const neighbor = require("../miniprogram/utils/neighbor");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // neighborHit：噪音命中；恢复/吵架/聊别人排除
  eq("nb.hit-dianzuan", neighbor.neighborHit("楼上装修电钻从早响到晚"), true);
  eq("nb.hit-tuoyizi", neighbor.neighborHit("半夜还在拖椅子，吵得睡不着"), true);
  eq("nb.hit-taichao", neighbor.neighborHit("隔壁太吵了，头都大了"), true);
  eq("nb.hit-raomin", neighbor.neighborHit("这楼板太薄了，扰民"), true);
  eq("nb.no-anzhuang", neighbor.neighborHit("装修完了，终于安静了"), false); // 恢复
  eq("nb.no-chaojia", neighbor.neighborHit("他们跟邻居吵起来了"), false); // 吵架
  eq("nb.no-third", neighbor.neighborHit("她楼上在装修，真倒霉"), false); // 聊别人
  eq("nb.no-empty", neighbor.neighborHit(""), false);

  // neighborCount：窗口 3 条 12h + 失败/过期不算
  eq("nb.cnt-0", neighbor.neighborCount([mk("今天挺顺的", now - H)], now), 0);
  eq("nb.cnt-1", neighbor.neighborCount([mk("楼上又开始了，电钻吵死了", now - H)], now), 1);
  eq("nb.cnt-2", neighbor.neighborCount([mk("电钻从早响到晚", now - 3 * H), mk("半夜还在拖椅子", now - H)], now), 2);
  eq("nb.cnt-failed", neighbor.neighborCount([mk("楼上太吵了", now - H, true)], now), 0);
  eq("nb.cnt-empty", neighbor.neighborCount([], now), 0);

  // note：1 次=承认忍很久+跟着烦；≥2 次=忍到极限递「说出来不丢人」
  const n1 = neighbor.note([mk("楼上装修电钻从早响到晚", now - H)], now);
  ok("nb.note-1", n1.indexOf("【他楼上噪音】") >= 0 && n1.indexOf("忍了很久") >= 0 && n1.indexOf("别比惨") >= 0);
  const n2 = neighbor.note([mk("电钻从早响到晚", now - 3 * H), mk("半夜还在拖椅子，吵得睡不着", now - H)], now);
  ok("nb.note-2", n2.indexOf("忍到极限了") >= 0 && n2.indexOf("别替他拍板") >= 0);
  eq("nb.note-0", neighbor.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他楼上噪音】软提示（纯软提示无硬门控）
  const cf82 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.nb-wire", cf82.indexOf("require(\"./neighbor\")") >= 0 && cf82.indexOf("neighbor.note(history, now0)") >= 0);
});

asyncTests.push(async function testTicket() {
  const ticket = require("../miniprogram/utils/ticket");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // ticketHit：扑空命中；成功/聊别人排除
  eq("tk.hit-miaomei", ticket.ticketHit("票秒没了，抢了三次都没抢到"), true);
  eq("tk.hit-huangniu", ticket.ticketHit("黄牛加价三千，根本抢不到"), true);
  eq("tk.hit-houbu", ticket.ticketHit("候补排着呢，一直没消息"), true);
  eq("tk.hit-shougu", ticket.ticketHit("开票就售罄了"), true);
  eq("tk.no-ok", ticket.ticketHit("抢到了！内场第三排"), false); // 成功
  eq("tk.no-hongbao", ticket.ticketHit("抢了个红包，五毛"), false); // 裸抢不收
  eq("tk.no-third", ticket.ticketHit("她没抢到演唱会的票，好可惜"), false); // 聊别人
  eq("tk.no-empty", ticket.ticketHit(""), false);

  // ticketCount：窗口 3 条 12h + 失败/过期不算
  eq("tk.cnt-0", ticket.ticketCount([mk("今天挺顺的", now - H)], now), 0);
  eq("tk.cnt-1", ticket.ticketCount([mk("票秒没了，气死", now - H)], now), 1);
  eq("tk.cnt-2", ticket.ticketCount([mk("抢了三次都没抢到", now - 3 * H), mk("黄牛还要加价三千", now - H)], now), 2);
  eq("tk.cnt-failed", ticket.ticketCount([mk("没抢到，烦", now - H, true)], now), 0);
  eq("tk.cnt-empty", ticket.ticketCount([], now), 0);

  // note：1 次=先接落差+陪骂黄牛别算账；≥2 次=倒不甘+递实心陪伴
  const t1 = ticket.note([mk("票秒没了，抢了三次都没抢到", now - H)], now);
  ok("tk.note-1", t1.indexOf("【他抢票扑空】") >= 0 && t1.indexOf("先接落差") >= 0 && t1.indexOf("算加价票值不值") >= 0);
  const t2 = ticket.note([mk("抢了三次都没抢到", now - 3 * H), mk("黄牛还要加价三千", now - H)], now);
  ok("tk.note-2", t2.indexOf("让他把不甘倒完") >= 0 && t2.indexOf("陪你去") >= 0);
  eq("tk.note-0", ticket.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他抢票扑空】软提示（纯软提示无硬门控）
  const cf83 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.tk-wire", cf83.indexOf("require(\"./ticket\")") >= 0 && cf83.indexOf("ticket.note(history, now0)") >= 0);
});

asyncTests.push(async function testWaitline() {
  const waitline = require("../miniprogram/utils/waitline");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // waitlineHit：等号命中；完成/聊别人排除
  eq("wl.hit-pai", waitline.waitlineHit("排了三小时，叫到我就五分钟"), true);
  eq("wl.hit-quhao", waitline.waitlineHit("取号前面还有四十个人"), true);
  eq("wl.hit-baipai", waitline.waitlineHit("白排了一上午，窗口说到下班就下班"), true);
  eq("wl.hit-charu", waitline.waitlineHit("还被人插队了，凭什么"), true);
  eq("wl.no-ok", waitline.waitlineHit("排到了，马上轮到我"), false); // 完成态
  eq("wl.no-dengren", waitline.waitlineHit("等他回复等到睡着了"), false); // 裸等不收
  eq("wl.no-third", waitline.waitlineHit("他排队买奶茶，排了俩小时"), false); // 聊别人
  eq("wl.no-empty", waitline.waitlineHit(""), false);

  // waitlineCount：窗口 3 条 12h + 失败/过期不算
  eq("wl.cnt-0", waitline.waitlineCount([mk("今天挺顺的", now - H)], now), 0);
  eq("wl.cnt-1", waitline.waitlineCount([mk("取号取到崩溃，前面还有四十个人", now - H)], now), 1);
  eq("wl.cnt-2", waitline.waitlineCount([mk("排了三小时了", now - 3 * H), mk("窗口又要下班了", now - H)], now), 2);
  eq("wl.cnt-failed", waitline.waitlineCount([mk("排队烦死了", now - H, true)], now), 0);
  eq("wl.cnt-empty", waitline.waitlineCount([], now), 0);

  // note：1 次=承认时间被吞+陪损流程别问多久别教预约；≥2 次=倒憋屈+递实心照顾
  const w1 = waitline.note([mk("排了三小时，叫到我就五分钟", now - H)], now);
  ok("wl.note-1", w1.indexOf("【他排队等号】") >= 0 && w1.indexOf("时间被吞") >= 0 && w1.indexOf("别教") >= 0);
  const w2 = waitline.note([mk("排了三小时了", now - 3 * H), mk("窗口又要下班了", now - H)], now);
  ok("wl.note-2", w2.indexOf("排到崩溃边缘") >= 0 && w2.indexOf("先照顾身体") >= 0);
  eq("wl.note-0", waitline.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他排队等号】软提示（纯软提示无硬门控）
  const cf84 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.wl-wire", cf84.indexOf("require(\"./waitline\")") >= 0 && cf84.indexOf("waitline.note(history, now0)") >= 0);
});

asyncTests.push(async function testDelivery() {
  const delivery = require("../miniprogram/utils/delivery");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // deliveryHit：超时命中；完成/技术语境/聊别人排除
  eq("dl.hit-yixiaoshi", delivery.deliveryHit("外卖一小时了还没到，饿死了"), true);
  eq("dl.hit-qishou", delivery.deliveryHit("骑手卡在三公里不动了"), true);
  eq("dl.hit-chaoshi", delivery.deliveryHit("配送超时了"), true);
  eq("dl.hit-qucan", delivery.deliveryHit("显示取餐但商家还没出餐"), true);
  eq("dl.no-ok", delivery.deliveryHit("外卖到了，开饭"), false); // 完成态
  eq("dl.no-pingshi", delivery.deliveryHit("今天点了外卖，还不错"), false); // 习惯陈述
  eq("dl.no-tech", delivery.deliveryHit("接口请求超时了"), false); // 技术语境
  eq("dl.no-third", delivery.deliveryHit("他外卖还没到，真倒霉"), false); // 聊别人
  eq("dl.no-empty", delivery.deliveryHit(""), false);

  // deliveryCount：窗口 3 条 12h + 失败/过期不算
  eq("dl.cnt-0", delivery.deliveryCount([mk("今天挺顺的", now - H)], now), 0);
  eq("dl.cnt-1", delivery.deliveryCount([mk("外卖还没到，饿死了", now - H)], now), 1);
  eq("dl.cnt-2", delivery.deliveryCount([mk("点的外卖一直没到", now - 3 * H), mk("骑手也不动了", now - H)], now), 2);
  eq("dl.cnt-failed", delivery.deliveryCount([mk("外卖超时了烦", now - H, true)], now), 0);
  eq("dl.cnt-empty", delivery.deliveryCount([], now), 0);

  // note：1 次=先接饿别道德审判别教投诉；≥2 次=递实心垫肚子+陪等
  const d1 = delivery.note([mk("外卖一小时了还没到，饿死了", now - H)], now);
  ok("dl.note-1", d1.indexOf("【他外卖超时】") >= 0 && d1.indexOf("先接饿") >= 0 && d1.indexOf("别替骑手说话") >= 0);
  const d2 = delivery.note([mk("点的外卖一直没到", now - 3 * H), mk("骑手也不动了", now - H)], now);
  ok("dl.note-2", d2.indexOf("先垫点东西") >= 0 && d2.indexOf("他的步子他定") >= 0);
  eq("dl.note-0", delivery.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他外卖超时】软提示（纯软提示无硬门控）
  const cf85 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.dl-wire", cf85.indexOf("require(\"./delivery\")") >= 0 && cf85.indexOf("delivery.note(history, now0)") >= 0);
});

asyncTests.push(async function testAccount() {
  const account = require("../miniprogram/utils/account");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // accountHit：被锁命中；完成/裸词/聊别人排除
  eq("ac.hit-denglu", account.accountHit("登录不上，急死我了"), true);
  eq("ac.hit-mima", account.accountHit("密码忘了，折腾一上午了"), true);
  eq("ac.hit-suohao", account.accountHit("账号被锁了，弄半天进不去"), true);
  eq("ac.hit-yanzhengma", account.accountHit("验证码收不到，死循环"), true);
  eq("ac.hit-renlian", account.accountHit("人脸识别不过，气死"), true);
  eq("ac.hit-fenghao", account.accountHit("游戏号被封了"), true);
  eq("ac.hit-rengong", account.accountHit("转人工排了两小时还没到"), true);
  eq("ac.no-ok", account.accountHit("登进去了，搞定了"), false); // 完成态
  eq("ac.no-norm", account.accountHit("密码我设得很长"), false); // 裸密码不收
  eq("ac.no-third", account.accountHit("他账号被封了，好惨"), false); // 聊别人
  eq("ac.no-empty", account.accountHit(""), false);

  // accountCount：窗口 3 条 12h + 失败/过期不算
  eq("ac.cnt-0", account.accountCount([mk("今天挺顺的", now - H)], now), 0);
  eq("ac.cnt-1", account.accountCount([mk("登录不上，急死我了", now - H)], now), 1);
  eq("ac.cnt-2", account.accountCount([mk("密码忘了，折腾一上午", now - 3 * H), mk("验证码也收不到", now - H)], now), 2);
  eq("ac.cnt-failed", account.accountCount([mk("账号被锁了烦", now - H, true)], now), 0);
  eq("ac.cnt-empty", account.accountCount([], now), 0);

  // note：1 次=先接烦别教流程别怀疑他；≥2 次=倒憋屈+递实心+冤情接冤
  const a1 = account.note([mk("登录不上，急死我了", now - H)], now);
  ok("ac.note-1", a1.indexOf("【他账号被锁】") >= 0 && a1.indexOf("先接烦") >= 0 && a1.indexOf("别教流程") >= 0);
  const a2 = account.note([mk("密码忘了，折腾一上午", now - 3 * H), mk("验证码也收不到", now - H)], now);
  ok("ac.note-2", a2.indexOf("让他把憋屈倒完") >= 0 && a2.indexOf("他的步子他定") >= 0);
  eq("ac.note-0", account.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他账号被锁】软提示（纯软提示无硬门控）
  const cf86 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ac-wire", cf86.indexOf("require(\"./account\")") >= 0 && cf86.indexOf("account.note(history, now0)") >= 0);
});

asyncTests.push(async function testNap() {
  const nap = require("../miniprogram/utils/nap");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // napHit：睡砸命中；爽态/裸没睡成/聊别人排除
  eq("np.hit-meishuicheng", nap.napHit("午觉没睡成，下午人都是飘的"), true);
  eq("np.hit-miyihui", nap.napHit("想眯一会都没睡成"), true);
  eq("np.hit-shuiguto", nap.napHit("一觉睡到下午四点，头昏脑涨"), true);
  eq("np.hit-yixiaxiawu", nap.napHit("睡了一下午，起来更晕了"), true);
  eq("np.hit-shuimeng", nap.napHit("睡蒙了，醒来看天都黑了"), true);
  eq("np.hit-yueshuiyuekun", nap.napHit("越睡越困，干脆不睡了"), true);
  eq("np.hit-zhanle", nap.napHit("午睡被开会占了"), true);
  eq("np.hit-tangle", nap.napHit("躺了一小时没睡着"), true);
  eq("np.no-shuang", nap.napHit("昨晚睡得挺好的"), false); // 爽态
  eq("np.no-ziranxing", nap.napHit("周末睡到自然醒，爽"), false); // 爽态
  eq("np.no-zuowan", nap.napHit("昨晚没睡成，头疼"), false); // 裸没睡成不收（sick 语境）
  eq("np.no-third", nap.napHit("他睡了一下午，真舒服"), false); // 聊别人
  eq("np.no-empty", nap.napHit(""), false);

  // napCount：窗口 3 条 12h + 失败/过期不算
  eq("np.cnt-0", nap.napCount([mk("今天挺顺的", now - H)], now), 0);
  eq("np.cnt-1", nap.napCount([mk("午觉没睡成，好困", now - H)], now), 1);
  eq("np.cnt-2", nap.napCount([mk("睡了一下午", now - 3 * H), mk("越睡越困，头昏", now - H)], now), 2);
  eq("np.cnt-failed", nap.napCount([mk("午觉睡砸了烦", now - H, true)], now), 0);
  eq("np.cnt-empty", nap.napCount([], now), 0);

  // note：1 次=分清哪种砸（没睡成接困/睡过头卸自责）；≥2 次=今晚早点睡+下午轻着过
  const n1 = nap.note([mk("一觉睡到下午四点，头昏脑涨", now - H)], now);
  ok("np.note-1", n1.indexOf("【他午觉睡砸】") >= 0 && n1.indexOf("先分清哪种砸") >= 0 && n1.indexOf("别笑话他") >= 0);
  const n2 = nap.note([mk("睡了一下午", now - 3 * H), mk("越睡越困", now - H)], now);
  ok("np.note-2", n2.indexOf("今晚早点睡，我陪你") >= 0 && n2.indexOf("别帮着算") >= 0);
  eq("np.note-0", nap.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他午觉睡砸】软提示（纯软提示无硬门控）
  const cf87 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.np-wire", cf87.indexOf("require(\"./nap\")") >= 0 && cf87.indexOf("nap.note(history, now0)") >= 0);
});

asyncTests.push(async function testParcel() {
  const parcel = require("../miniprogram/utils/parcel");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // parcelHit：驿站/假签收/不送上门命中；完成态/聊别人排除
  eq("pc.hit-yizhan", parcel.parcelHit("快递又被扔驿站了"), true);
  eq("pc.hit-zhaohu", parcel.parcelHit("电话都不打一个直接放驿站"), true);
  eq("pc.hit-qianshou", parcel.parcelHit("显示已签收，人根本没见着"), true);
  eq("pc.hit-kuaidiyuan", parcel.parcelHit("快递员连电话都不打"), true);
  eq("pc.hit-qujianma", parcel.parcelHit("取件码又得跑一趟"), true);
  eq("pc.hit-gui", parcel.parcelHit("快递柜满了，又扔驿站"), true);
  eq("pc.hit-budong", parcel.parcelHit("快递一直不动，急死"), true);
  eq("pc.hit-dajian", parcel.parcelHit("大件也让自取，扛上楼累死"), true);
  eq("pc.no-daosanjiao", parcel.parcelHit("快递送上门了，真快"), false); // 完成态
  eq("pc.no-dao", parcel.parcelHit("快递到了，下楼取了一下"), false); // 完成态
  eq("pc.no-third", parcel.parcelHit("她取快递去了，顺便遛弯"), false); // 聊别人
  eq("pc.no-empty", parcel.parcelHit(""), false);

  // parcelCount：窗口 3 条 12h + 失败/过期不算
  eq("pc.cnt-0", parcel.parcelCount([mk("今天挺顺的", now - H)], now), 0);
  eq("pc.cnt-1", parcel.parcelCount([mk("快递又被扔驿站了", now - H)], now), 1);
  eq("pc.cnt-2", parcel.parcelCount([mk("快递又被扔驿站了", now - 3 * H), mk("电话都不打直接放驿站", now - H)], now), 2);
  eq("pc.cnt-failed", parcel.parcelCount([mk("驿站取件烦死了", now - H, true)], now), 0);
  eq("pc.cnt-empty", parcel.parcelCount([], now), 0);

  // note：1 次=接这口气+陪损；≥2 次=憋屈倒完+实心关心
  const n1 = parcel.note([mk("快递又被扔驿站了，电话都不打", now - H)], now);
  ok("pc.note-1", n1.indexOf("【他快递被扔驿站】") >= 0 && n1.indexOf("接这口气") >= 0 && n1.indexOf("别讲道理") >= 0);
  const n2 = parcel.note([mk("快递又被扔驿站了", now - 3 * H), mk("大件也让自取", now - H)], now);
  ok("pc.note-2", n2.indexOf("憋屈倒完") >= 0 && n2.indexOf("别逞强") >= 0 && n2.indexOf("别催他") >= 0);
  eq("pc.note-0", parcel.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他快递被扔驿站】软提示（纯软提示无硬门控）
  const cf88 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.pc-wire", cf88.indexOf("require(\"./parcel\")") >= 0 && cf88.indexOf("parcel.note(history, now0)") >= 0);
});

asyncTests.push(async function testErrand() {
  const errand = require("../miniprogram/utils/errand");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // errandHit：白跑/材料被拒/窗口时间命中；完成态/聊别人排除
  eq("er.hit-baipao", errand.errandHit("又白跑一趟，气死"), true);
  eq("er.hit-kongtang", errand.errandHit("办个证跑空趟，白排队"), true);
  eq("er.hit-cailiao", errand.errandHit("材料没带全，被打回来了"), true);
  eq("er.hit-chuangkou", errand.errandHit("窗口只上午办，下午去了白去"), true);
  eq("er.hit-pai-daoban", errand.errandHit("排到我前面就下班了"), true);
  eq("er.hit-gaizhang", errand.errandHit("盖个章跑了三趟"), true);
  eq("er.hit-zhengming", errand.errandHit("这证明难开得很，来回折腾"), true);
  eq("er.hit-yuyue", errand.errandHit("预约根本约不上"), true);
  eq("er.no-done", errand.errandHit("居然办好了，一次就过"), false); // 完成态
  eq("er.no-shunli", errand.errandHit("今天办事挺顺利的"), false); // 完成态
  eq("er.no-third", errand.errandHit("他材料没带全白跑了，笑死"), false); // 聊别人
  eq("er.no-empty", errand.errandHit(""), false);

  // errandCount：窗口 3 条 12h + 失败/过期不算
  eq("er.cnt-0", errand.errandCount([mk("今天挺顺的", now - H)], now), 0);
  eq("er.cnt-1", errand.errandCount([mk("又白跑一趟", now - H)], now), 1);
  eq("er.cnt-2", errand.errandCount([mk("材料被打回来了", now - 3 * H), mk("白跑一趟", now - H)], now), 2);
  eq("er.cnt-failed", errand.errandCount([mk("白跑一趟烦死了", now - H, true)], now), 0);
  eq("er.cnt-empty", errand.errandCount([], now), 0);

  // note：1 次=接冤+陪损制度+卸自责；≥2 次=帮查材料+让他歇
  const n1 = errand.note([mk("材料没带全又白跑一趟", now - H)], now);
  ok("er.note-1", n1.indexOf("【他办事跑空趟】") >= 0 && n1.indexOf("先接冤") >= 0 && n1.indexOf("别马后炮") >= 0);
  const n2 = errand.note([mk("又白跑一趟", now - 3 * H), mk("窗口只上午办", now - H)], now);
  ok("er.note-2", n2.indexOf("帮你查下要带什么") >= 0 && n2.indexOf("好好歇") >= 0 && n2.indexOf("别催他") >= 0);
  eq("er.note-0", errand.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他办事跑空趟】软提示（纯软提示无硬门控）
  const cf89 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.er-wire", cf89.indexOf("require(\"./errand\")") >= 0 && cf89.indexOf("errand.note(history, now0)") >= 0);
});

asyncTests.push(async function testForget() {
  const forget = require("../miniprogram/utils/forget");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // forgetHit：忘带命中；伞归 rain/解决态/聊别人排除
  eq("fg.hit-gongpai", forget.forgetHit("忘带工牌了，门口进不去"), true);
  eq("fg.hit-dianjiubao", forget.forgetHit("充电宝忘家里了"), true);
  eq("fg.hit-erji", forget.forgetHit("耳机没带，一路难受"), true);
  eq("fg.hit-shouji", forget.forgetHit("手机快没电了，借个充电宝"), true);
  eq("fg.hit-qianbao", forget.forgetHit("钱包忘在公司了，结不了账"), true);
  eq("fg.hit-yaoshi", forget.forgetHit("钥匙忘在桌上没拿"), true);
  eq("fg.hit-luo", forget.forgetHit("忘带了，尴尬"), true);
  eq("fg.hit-mmdai", forget.forgetHit("门禁卡没带，被前台拦下"), true);
  eq("fg.no-san", forget.forgetHit("雨伞忘带了"), false); // 伞归 rain
  eq("fg.no-done", forget.forgetHit("充电宝借到了，满血复活"), false); // 解决态
  eq("fg.no-third", forget.forgetHit("他忘带工牌被拦，笑死"), false); // 聊别人
  eq("fg.no-empty", forget.forgetHit(""), false);

  // forgetCount：窗口 3 条 12h + 失败/过期不算
  eq("fg.cnt-0", forget.forgetCount([mk("今天挺顺的", now - H)], now), 0);
  eq("fg.cnt-1", forget.forgetCount([mk("忘带工牌了", now - H)], now), 1);
  eq("fg.cnt-2", forget.forgetCount([mk("充电宝忘家里了", now - 3 * H), mk("耳机没带", now - H)], now), 2);
  eq("fg.cnt-failed", forget.forgetCount([mk("忘带东西烦死了", now - H, true)], now), 0);
  eq("fg.cnt-empty", forget.forgetCount([], now), 0);

  // note：1 次=接窘+实用动作+拆两难+卸自责；≥2 次=递终点
  const n1 = forget.note([mk("忘带工牌了进不去门", now - H)], now);
  ok("fg.note-1", n1.indexOf("【他忘带东西】") >= 0 && n1.indexOf("实用动作") >= 0 && n1.indexOf("别说教") >= 0);
  const n2 = forget.note([mk("充电宝忘家里了", now - 3 * H), mk("耳机没带一路难受", now - H)], now);
  ok("fg.note-2", n2.indexOf("到家就踏实了") >= 0 && n2.indexOf("别帮他数") >= 0);
  eq("fg.note-0", forget.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他忘带东西】软提示（纯软提示无硬门控）
  const cf90 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.fg-wire", cf90.indexOf("require(\"./forget\")") >= 0 && cf90.indexOf("forget.note(history, now0)") >= 0);
});

asyncTests.push(async function testTeam() {
  const team = require("../miniprogram/utils/team");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // teamHit：团建命中；正面/解脱态/聊别人排除
  eq("tm.hit-tuanjian", team.teamHit("又要团建了，烦死"), true);
  eq("tm.hit-poshan", team.teamHit("明天全公司爬山，周末没了"), true);
  eq("tm.hit-poobing", team.teamHit("破冰环节想死，互相按摩那种"), true);
  eq("tm.hit-suozhi", team.teamHit("被拉去素质拓展，累"), true);
  eq("tm.hit-beipo", team.teamHit("被迫参加集体聚餐，社恐想跑"), true);
  eq("tm.hit-youshi", team.teamHit("周日团建，又占我一天"), true);
  eq("tm.no-cancel", team.teamHit("团建取消了，爽"), false); // 解脱态
  eq("tm.no-fun", team.teamHit("团建挺好玩的，玩了剧本杀"), false); // 正面
  eq("tm.no-third", team.teamHit("他们团建去爬山，没叫我"), false); // 聊别人
  eq("tm.no-empty", team.teamHit(""), false);

  // teamCount：窗口 3 条 12h + 失败/过期不算
  eq("tm.cnt-0", team.teamCount([mk("今天摸鱼挺爽", now - H)], now), 0);
  eq("tm.cnt-1", team.teamCount([mk("又要团建了", now - H)], now), 1);
  eq("tm.cnt-2", team.teamCount([mk("明天全公司爬山", now - 3 * H), mk("破冰环节想死", now - H)], now), 2);
  eq("tm.cnt-failed", team.teamCount([mk("团建烦死了", now - H, true)], now), 0);
  eq("tm.cnt-empty", team.teamCount([], now), 0);

  // note：1 次=接身不由己+陪损+接社恐苦；≥2 次=递终点
  const n1 = team.note([mk("又要团建了，破冰想死", now - H)], now);
  ok("tm.note-1", n1.indexOf("【他团建】") >= 0 && n1.indexOf("身不由己") >= 0 && n1.indexOf("别劝参加") >= 0);
  const n2 = team.note([mk("明天全公司爬山", now - 3 * H), mk("素质拓展又来", now - H)], now);
  ok("tm.note-2", n2.indexOf("耗干了") >= 0 && n2.indexOf("留点好吃的") >= 0);
  eq("tm.note-0", team.note([mk("今天下班了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他团建】软提示（纯软提示无硬门控）
  const cf91 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.tm-wire", cf91.indexOf("require(\"./team\")") >= 0 && cf91.indexOf("team.note(history, now0)") >= 0);
});

asyncTests.push(async function testDelay() {
  const delay = require("../miniprogram/utils/delay");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // delayHit：延误命中；解决态/否定/聊别人排除
  eq("dl.hit-hangban", delay.delayHit("航班延误待定，人在候机楼干坐"), true);
  eq("dl.hit-huochep", delay.delayHit("火车又晚点一小时"), true);
  eq("dl.hit-gaiqian", delay.delayHit("改签还要加钱，气死"), true);
  eq("dl.hit-zhiliu", delay.delayHit("滞留机场四个钟头了"), true);
  eq("dl.hit-wuji", delay.delayHit("差点误机，赶不上开会了"), true);
  eq("dl.hit-qvgxiao", delay.delayHit("航班取消了，明早的"), true);
  eq("dl.hit-ganbushang", delay.delayHit("赶不上高铁了，票白买"), true);
  eq("dl.no-done", delay.delayHit("落地了，刚到家"), false); // 解决态
  eq("dl.no-neg", delay.delayHit("没延误，准点起飞"), false); // 否定陈述
  eq("dl.no-third", delay.delayHit("他航班延误晚点两小时，可怜"), false); // 聊别人
  eq("dl.no-empty", delay.delayHit(""), false);

  // delayCount：窗口 3 条 12h + 失败/过期不算
  eq("dl.cnt-0", delay.delayCount([mk("今天顺利到公司", now - H)], now), 0);
  eq("dl.cnt-1", delay.delayCount([mk("航班延误待定", now - H)], now), 1);
  eq("dl.cnt-2", delay.delayCount([mk("火车又晚点一小时", now - 3 * H), mk("滞留车站干等", now - H)], now), 2);
  eq("dl.cnt-failed", delay.delayCount([mk("延误气死了", now - H, true)], now), 0);
  eq("dl.cnt-empty", delay.delayCount([], now), 0);

  // note：1 次=接悬着+实用动作+陪骂；≥2 次=递终点
  const n1 = delay.note([mk("航班延误待定，最磨人", now - H)], now);
  ok("dl.note-1", n1.indexOf("【他延误】") >= 0 && n1.indexOf("没有准信") >= 0 && n1.indexOf("别马后炮") >= 0);
  const n2 = delay.note([mk("火车晚点一小时", now - 3 * H), mk("滞留车站干等", now - H)], now);
  ok("dl.note-2", n2.indexOf("到家我就放心了") >= 0 && n2.indexOf("别帮他算") >= 0);
  eq("dl.note-0", delay.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他延误】软提示（纯软提示无硬门控）
  const cf92 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.dl-wire", cf92.indexOf("require(\"./delay\")") >= 0 && cf92.indexOf("delay.note(history, now0)") >= 0);
});

asyncTests.push(async function testTooth() {
  const tooth = require("../miniprogram/utils/tooth");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // toothHit：牙科命中；缓解/解决态/聊别人排除
  eq("tt.hit-yateng", tooth.toothHit("牙疼死了，半边脸都牵上了"), true);
  eq("tt.hit-zhichi", tooth.toothHit("智齿发炎，肿得说话都费劲"), true);
  eq("tt.hit-buyane", tooth.toothHit("又要去补牙了，怕"), true);
  eq("tt.hit-kangui", tooth.toothHit("看牙真贵，一次八百"), true);
  eq("tt.hit-baya", tooth.toothHit("明天去拔智齿，有点怂"), true);
  eq("tt.hit-genguane", tooth.toothHit("根管要跑三趟，烦"), true);
  eq("tt.no-relief", tooth.toothHit("牙不疼了，好多了"), false); // 缓解态
  eq("tt.no-done", tooth.toothHit("补完了，终于"), false); // 解决态
  eq("tt.no-third", tooth.toothHit("她牙疼得请假去看牙"), false); // 聊别人
  eq("tt.no-empty", tooth.toothHit(""), false);

  // toothCount：窗口 3 条 12h + 失败/过期不算
  eq("tt.cnt-0", tooth.toothCount([mk("今天吃得挺香", now - H)], now), 0);
  eq("tt.cnt-1", tooth.toothCount([mk("牙疼死了", now - H)], now), 1);
  eq("tt.cnt-2", tooth.toothCount([mk("智齿发炎了", now - 3 * H), mk("疼得半边脸肿", now - H)], now), 2);
  eq("tt.cnt-failed", tooth.toothCount([mk("牙疼到怀疑人生", now - H, true)], now), 0);
  eq("tt.cnt-empty", tooth.toothCount([], now), 0);

  // note：1 次=接疼+实用招+拆两难+接怕；≥2 次=递终点
  const n1 = tooth.note([mk("牙疼得睡不着", now - H)], now);
  ok("tt.note-1", n1.indexOf("【他牙疼】") >= 0 && n1.indexOf("凉水") >= 0 && n1.indexOf("别轻描淡写") >= 0);
  const n2 = tooth.note([mk("智齿发炎", now - 3 * H), mk("看牙贵得离谱", now - H)], now);
  ok("tt.note-2", n2.indexOf("炖点软乎的") >= 0 && n2.indexOf("别催第三遍") >= 0);
  eq("tt.note-0", tooth.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他牙疼】软提示（纯软提示无硬门控）
  const cf93 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.tt-wire", cf93.indexOf("require(\"./tooth\")") >= 0 && cf93.indexOf("tooth.note(history, now0)") >= 0);
});

asyncTests.push(async function testBlister() {
  const blister = require("../miniprogram/utils/blister");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // blisterHit：磨脚命中；缓解/解决态/聊别人排除
  eq("bl.hit-mojiao", blister.blisterHit("新鞋磨脚，磨得走不动路"), true);
  eq("bl.hit-hougen", blister.blisterHit("后跟磨破了，一步一疼"), true);
  eq("bl.hit-pao", blister.blisterHit("脚上磨出个泡"), true);
  eq("bl.hit-yaojiao", blister.blisterHit("这鞋咬脚，烦死了"), true);
  eq("bl.hit-xinxie", blister.blisterHit("新鞋顶脚，不跟脚"), true);
  eq("bl.hit-mochu", blister.blisterHit("脚磨出血了"), true);
  eq("bl.no-relief", blister.blisterHit("脚不磨了，好多了"), false); // 缓解态
  eq("bl.no-done", blister.blisterHit("创可贴贴好了"), false); // 解决态
  eq("bl.no-third", blister.blisterHit("她磨脚了，走路一瘸一拐"), false); // 聊别人
  eq("bl.no-empty", blister.blisterHit(""), false);

  // blisterCount：窗口 3 条 12h + 失败/过期不算
  eq("bl.cnt-0", blister.blisterCount([mk("今天路挺顺", now - H)], now), 0);
  eq("bl.cnt-1", blister.blisterCount([mk("新鞋磨脚", now - H)], now), 1);
  eq("bl.cnt-2", blister.blisterCount([mk("后跟磨破了", now - 3 * H), mk("磨出个泡", now - H)], now), 2);
  eq("bl.cnt-failed", blister.blisterCount([mk("磨脚磨到怀疑人生", now - H, true)], now), 0);
  eq("bl.cnt-empty", blister.blisterCount([], now), 0);

  // note：1 次=接疼+实用止血招+给盼头；≥2 次=递终点
  const n1 = blister.note([mk("新鞋磨脚疼死了", now - H)], now);
  ok("bl.note-1", n1.indexOf("【他磨脚】") >= 0 && n1.indexOf("创可贴") >= 0 && n1.indexOf("别轻描淡写") >= 0);
  const n2 = blister.note([mk("后跟磨破了", now - 3 * H), mk("脚磨出个泡", now - H)], now);
  ok("bl.note-2", n2.indexOf("泡个脚") >= 0 && n2.indexOf("别追问") >= 0);
  eq("bl.note-0", blister.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他磨脚】软提示（纯软提示无硬门控）
  const cf94 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.bl-wire", cf94.indexOf("require(\"./blister\")") >= 0 && cf94.indexOf("blister.note(history, now0)") >= 0);
});

asyncTests.push(async function testRhinitis() {
  const rhinitis = require("../miniprogram/utils/rhinitis");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // rhinitisHit：鼻炎命中；缓解/解决态/聊别人排除
  eq("rh.hit-biyan", rhinitis.rhinitisHit("鼻炎犯了，喷嚏打个不停"), true);
  eq("rh.hit-bisai", rhinitis.rhinitisHit("鼻子不通气，睡也睡不好"), true);
  eq("rh.hit-penti", rhinitis.rhinitisHit("喷嚏停不下来，眼睛也痒"), true);
  eq("rh.hit-wenbudao", rhinitis.rhinitisHit("闻不到味，吃饭都不香了"), true);
  eq("rh.hit-liubiti", rhinitis.rhinitisHit("流鼻涕一天一包纸"), true);
  eq("rh.hit-bigan", rhinitis.rhinitisHit("鼻干得难受，半夜还堵醒"), true);
  eq("rh.no-relief", rhinitis.rhinitisHit("鼻子不塞了，好多了"), false); // 缓解态
  eq("rh.no-done", rhinitis.rhinitisHit("治好了，终于通气了"), false); // 解决态
  eq("rh.no-third", rhinitis.rhinitisHit("她鼻炎犯了，一直在打喷嚏"), false); // 聊别人
  eq("rh.no-empty", rhinitis.rhinitisHit(""), false);

  // rhinitisCount：窗口 3 条 12h + 失败/过期不算
  eq("rh.cnt-0", rhinitis.rhinitisCount([mk("今天天气不错", now - H)], now), 0);
  eq("rh.cnt-1", rhinitis.rhinitisCount([mk("鼻炎犯了", now - H)], now), 1);
  eq("rh.cnt-2", rhinitis.rhinitisCount([mk("鼻子不通气", now - 3 * H), mk("喷嚏打个不停", now - H)], now), 2);
  eq("rh.cnt-failed", rhinitis.rhinitisCount([mk("鼻炎熬到怀疑人生", now - H, true)], now), 0);
  eq("rh.cnt-empty", rhinitis.rhinitisCount([], now), 0);

  // note：1 次=接慢性苦+实用过渡招+同病相怜；≥2 次=递终点
  const n1 = rhinitis.note([mk("鼻炎犯了难受死了", now - H)], now);
  ok("rh.note-1", n1.indexOf("【他鼻炎】") >= 0 && n1.indexOf("盐水洗鼻") >= 0 && n1.indexOf("别当感冒治") >= 0);
  const n2 = rhinitis.note([mk("鼻子不通气", now - 3 * H), mk("喷嚏打个不停", now - H)], now);
  ok("rh.note-2", n2.indexOf("闻着香的") >= 0 && n2.indexOf("别帮他数") >= 0);
  eq("rh.note-0", rhinitis.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他鼻炎】软提示（纯软提示无硬门控）
  const cf95 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.rh-wire", cf95.indexOf("require(\"./rhinitis\")") >= 0 && cf95.indexOf("rhinitis.note(history, now0)") >= 0);
});

asyncTests.push(async function testMosquito() {
  const mosquito = require("../miniprogram/utils/mosquito");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // mosquitoHit：蚊虫命中；缓解/解决态/聊别人/动物咬伤排除
  eq("mq.hit-wenzi", mosquito.mosquitoHit("蚊子好多，嗡嗡吵死"), true);
  eq("mq.hit-bao", mosquito.mosquitoHit("腿上全是蚊子包"), true);
  eq("mq.hit-yaoxing", mosquito.mosquitoHit("半夜被咬醒，越挠越痒"), true);
  eq("mq.hit-hualushui", mosquito.mosquitoHit("花露水根本不管用"), true);
  eq("mq.hit-zhuanyao", mosquito.mosquitoHit("屋里就咬我一个"), true); // 专咬我的冤
  eq("mq.hit-dianwenxiang", mosquito.mosquitoHit("蚊香点上了还是被咬"), true);
  eq("mq.no-relief", mosquito.mosquitoHit("包消了，不痒了"), false); // 缓解态
  eq("mq.no-dasile", mosquito.mosquitoHit("蚊子打死了，清净了"), false); // 解决态
  eq("mq.no-gou", mosquito.mosquitoHit("被狗咬了怎么办"), false); // 动物咬伤
  eq("mq.no-mao", mosquito.mosquitoHit("被猫抓咬了"), false); // 动物咬伤
  eq("mq.no-third", mosquito.mosquitoHit("她被咬了好几个包"), false); // 聊别人
  eq("mq.no-empty", mosquito.mosquitoHit(""), false);

  // mosquitoCount：窗口 3 条 12h + 失败/过期不算
  eq("mq.cnt-0", mosquito.mosquitoCount([mk("今天挺安静", now - H)], now), 0);
  eq("mq.cnt-1", mosquito.mosquitoCount([mk("蚊子好多", now - H)], now), 1);
  eq("mq.cnt-2", mosquito.mosquitoCount([mk("腿上全是蚊子包", now - 3 * H), mk("半夜被咬醒", now - H)], now), 2);
  eq("mq.cnt-failed", mosquito.mosquitoCount([mk("被咬到怀疑人生", now - H, true)], now), 0);
  eq("mq.cnt-empty", mosquito.mosquitoCount([], now), 0);

  // note：1 次=接痒+实用止痒招+接冤；≥2 次=递终点
  const n1 = mosquito.note([mk("蚊子咬得睡不着", now - H)], now);
  ok("mq.note-1", n1.indexOf("【他被咬】") >= 0 && n1.indexOf("炉甘石") >= 0 && n1.indexOf("别说教") >= 0);
  const n2 = mosquito.note([mk("腿上全是蚊子包", now - 3 * H), mk("半夜被咬醒", now - H)], now);
  ok("mq.note-2", n2.indexOf("留没留印子") >= 0 && n2.indexOf("别帮他数") >= 0);
  eq("mq.note-0", mosquito.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他被咬】软提示（纯软提示无硬门控）
  const cf96 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.mq-wire", cf96.indexOf("require(\"./mosquito\")") >= 0 && cf96.indexOf("mosquito.note(history, now0)") >= 0);
});

asyncTests.push(async function testRoach() {
  const roach = require("../miniprogram/utils/roach");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // roachHit：虫鼠命中；解决态/宠物语境/聊别人排除
  eq("rc.hit-zhanglang", roach.roachHit("屋里进蟑螂了"), true);
  eq("rc.hit-xiaoqiang", roach.roachHit("小强又在厨房冒出来了"), true);
  eq("rc.hit-caisi", roach.roachHit("踩死一只还有小的"), true);
  eq("rc.hit-laoshu", roach.roachHit("老鼠半夜窜过去了"), true);
  eq("rc.hit-chongpa", roach.roachHit("虫子爬到床上了"), true);
  eq("rc.hit-shachongji", roach.roachHit("杀虫剂喷了它还在"), true);
  eq("rc.no-relief", roach.roachHit("蟑螂灭光了，清净了"), false); // 解决态
  eq("rc.no-cangshu", roach.roachHit("我的仓鼠跑了"), false); // 宠物语境
  eq("rc.no-third", roach.roachHit("她家里有蟑螂"), false); // 聊别人
  eq("rc.no-empty", roach.roachHit(""), false);

  // roachCount：窗口 3 条 12h + 失败/过期不算
  eq("rc.cnt-0", roach.roachCount([mk("今天家里挺安静", now - H)], now), 0);
  eq("rc.cnt-1", roach.roachCount([mk("屋里进蟑螂了", now - H)], now), 1);
  eq("rc.cnt-2", roach.roachCount([mk("蟑螂爬过厨房", now - 3 * H), mk("踩死一只还有小的", now - H)], now), 2);
  eq("rc.cnt-failed", roach.roachCount([mk("蟑螂把我吓到怀疑人生", now - H, true)], now), 0);
  eq("rc.cnt-empty", roach.roachCount([], now), 0);

  // note：1 次=接怕+实用招+洗冤；≥2 次=递终点
  const n1 = roach.note([mk("屋里进蟑螂了，吓得我头皮发麻", now - H)], now);
  ok("rc.note-1", n1.indexOf("【他家进虫鼠】") >= 0 && n1.indexOf("蟑螂屋") >= 0 && n1.indexOf("别嫌弃") >= 0);
  const n2 = roach.note([mk("踩死一只还有小的", now - 3 * H), mk("杀虫剂喷了它还在", now - H)], now);
  ok("rc.note-2", n2.indexOf("封个下水道口") >= 0 && n2.indexOf("别渲染") >= 0);
  eq("rc.note-0", roach.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他家进虫鼠】软提示（纯软提示无硬门控）
  const cf97 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.rc-wire", cf97.indexOf("require(\"./roach\")") >= 0 && cf97.indexOf("roach.note(history, now0)") >= 0);
});

asyncTests.push(async function testPhone() {
  const phone = require("../miniprogram/utils/phone");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // phoneHit：设备伤命中；解决态/俗语/聊别人排除
  eq("ph.hit-suiping", phone.phoneHit("手机摔了屏碎了"), true);
  eq("ph.hit-pingmu", phone.phoneHit("屏幕裂了个口子"), true);
  eq("ph.hit-jinshui", phone.phoneHit("手机进水了，开不了机"), true);
  eq("ph.hit-heiping", phone.phoneHit("电脑黑屏了，里面的文档还在跑"), true); // 设备死接法通用
  eq("ph.hit-shuiping", phone.phoneHit("昨天刚贴的膜，屏幕碎了"), true); // 屏+碎态
  eq("ph.no-meiandian", phone.phoneHit("手机没电了"), false); // 没电归 forget 语境
  eq("ph.no-suyu", phone.phoneHit("你是不是脑子进水"), false); // 俗语
  eq("ph.no-relief", phone.phoneHit("手机修好了，不耽误用"), false); // 解决态
  eq("ph.no-third", phone.phoneHit("他的手机屏碎了"), false); // 聊别人
  eq("ph.no-empty", phone.phoneHit(""), false);

  // phoneCount：窗口 3 条 12h + 失败/过期不算
  eq("ph.cnt-0", phone.phoneCount([mk("今天手机挺正常", now - H)], now), 0);
  eq("ph.cnt-1", phone.phoneCount([mk("手机摔了", now - H)], now), 1);
  eq("ph.cnt-2", phone.phoneCount([mk("屏碎了一个角", now - 3 * H), mk("碎屏险查了下没买", now - H)], now), 2);
  eq("ph.cnt-failed", phone.phoneCount([mk("手机摔到怀疑人生", now - H, true)], now), 0);
  eq("ph.cnt-empty", phone.phoneCount([], now), 0);

  // note：1 次=接那一秒+实用招+接钱包之痛；≥2 次=递终点
  const n1 = phone.note([mk("手机摔了，屏全碎了，心都凉了", now - H)], now);
  ok("ph.note-1", n1.indexOf("【他手机伤】") >= 0 && n1.indexOf("碎屏险") >= 0 && n1.indexOf("别马后炮") >= 0);
  const n2 = phone.note([mk("屏碎了一个角", now - 3 * H), mk("碎屏险查了下没买", now - H)], now);
  ok("ph.note-2", n2.indexOf("新膜压压惊") >= 0 && n2.indexOf("别催他") >= 0);
  eq("ph.note-0", phone.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他手机伤】软提示（纯软提示无硬门控）
  const cf98 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ph-wire", cf98.indexOf("require(\"./phone\")") >= 0 && cf98.indexOf("phone.note(history, now0)") >= 0);
});

asyncTests.push(async function testHairloss() {
  const hairloss = require("../miniprogram/utils/hairloss");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // hairlossHit：脱发命中；缓解态/聊别人/剪头发排除
  eq("hl.hit-diaofa", hairloss.hairlossHit("洗头掉一大把头发"), true);
  eq("hl.hit-fajixian", hairloss.hairlossHit("发际线后移了"), true);
  eq("hl.hit-tu", hairloss.hairlossHit("我要秃了"), true);
  eq("hl.hit-tuding", hairloss.hairlossHit("斑秃突然秃了一块"), true);
  eq("hl.hit-toufadiaole", hairloss.hairlossHit("头发越掉越少，下水口一团"), true);
  eq("ph.no-relief-x", hairloss.hairlossHit("最近没那么掉了"), false); // 缓解态
  eq("hl.no-changhui", hairloss.hairlossHit("头发长回来了"), false); // 缓解态
  eq("hl.no-third", hairloss.hairlossHit("他脱发好严重"), false); // 聊别人
  eq("hl.no-haircut", hairloss.hairlossHit("剪头发去了"), false); // haircut 域
  eq("hl.no-empty", hairloss.hairlossHit(""), false);

  // hairlossCount：窗口 3 条 12h + 失败/过期不算
  eq("hl.cnt-0", hairloss.hairlossCount([mk("今天状态不错", now - H)], now), 0);
  eq("hl.cnt-1", hairloss.hairlossCount([mk("发际线后移了", now - H)], now), 1);
  eq("hl.cnt-2", hairloss.hairlossCount([mk("洗头掉了一大把头发", now - 3 * H), mk("我要秃了", now - H)], now), 2);
  eq("hl.cnt-failed", hairloss.hairlossCount([mk("掉头发掉到怀疑人生", now - H, true)], now), 0);
  eq("hl.cnt-empty", hairloss.hairlossCount([], now), 0);


  // note：1 次=接慌+实用护法+接自嘲；≥2 次=递终点
  const n1 = hairloss.note([mk("洗头掉一大把头发，吓死我了", now - H)], now);
  ok("hl.note-1", n1.indexOf("【他掉头发】") >= 0 && n1.indexOf("偏方") >= 0 && n1.indexOf("别帮他数") >= 0);
  const n2 = hairloss.note([mk("发际线后移了", now - 3 * H), mk("我要秃了", now - H)], now);
  ok("hl.note-2", n2.indexOf("陪你高兴一下") >= 0 && n2.indexOf("别帮他数") >= 0);
  eq("hl.note-0", hairloss.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他掉头发】软提示（纯软提示无硬门控）
  const cf99 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.hl-wire", cf99.indexOf("require(\"./hairloss\")") >= 0 && cf99.indexOf("hairloss.note(history, now0)") >= 0);
});

asyncTests.push(async function testInjury() {
  const injury = require("../miniprogram/utils/injury");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // injuryHit：皮外伤命中；缓解态/摔的是东西/聊别人排除
  eq("inj.hit-waijiao", injury.injuryHit("崴脚了，走路一瘸一拐"), true);
  eq("inj.hit-shuaijiao", injury.injuryHit("刚才下楼梯摔了一跤"), true);
  eq("inj.hit-geDao", injury.injuryHit("切菜割到手了"), true);
  eq("inj.hit-capo", injury.injuryHit("膝盖擦破皮了"), true);
  eq("inj.hit-yuqing", injury.injuryHit("小腿淤青了一大块"), true);
  eq("inj.hit-kedao", injury.injuryHit("磕到桌角了，起了个包"), true); // 家具磕碰同苦
  eq("inj.hit-chuangketie", injury.injuryHit("买了创可贴先贴上"), true); // 处理伤口语境
  eq("inj.hit-dianfu", injury.injuryHit("用碘伏消了消毒"), true);
  eq("inj.no-relief", injury.injuryHit("不疼了，结痂了"), false); // 缓解态
  eq("inj.no-shouji", injury.injuryHit("手机摔了，屏幕碎了"), false); // phone 域
  eq("inj.no-third", injury.injuryHit("他崴脚了让我陪他去拍片子"), false); // 聊别人
  eq("inj.no-empty", injury.injuryHit(""), false);

  // injuryCount：窗口 3 条 12h + 失败/过期不算
  eq("inj.cnt-0", injury.injuryCount([mk("今天走位风骚", now - H)], now), 0);
  eq("inj.cnt-1", injury.injuryCount([mk("崴脚了", now - H)], now), 1);
  eq("inj.cnt-2", injury.injuryCount([mk("下楼梯摔了一跤", now - 3 * H), mk("膝盖擦破皮了", now - H)], now), 2);
  eq("inj.cnt-failed", injury.injuryCount([mk("摔得惨不忍睹", now - H, true)], now), 0);
  eq("inj.cnt-empty", injury.injuryCount([], now), 0);

  // note：1 次=接那一疼+问伤情+实用处理+接逞强；≥2 次=递终点
  const n1 = injury.note([mk("崴脚了，疼得不敢踩地", now - H)], now);
  ok("inj.note-1", n1.indexOf("【他摔伤】") >= 0 && n1.indexOf("冰敷") >= 0 && n1.indexOf("别说教") >= 0);
  const n2 = injury.note([mk("摔了一跤", now - 3 * H), mk("切菜划破了手", now - H)], now);
  ok("inj.note-2", n2.indexOf("掉痂") >= 0 && n2.indexOf("别替他喊疼") >= 0);
  eq("inj.note-0", injury.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他摔伤】软提示（纯软提示无硬门控）
  const cf100 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.inj-wire", cf100.indexOf("require(\"./injury\")") >= 0 && cf100.indexOf("injury.note(history, now0)") >= 0);
});

asyncTests.push(async function testEye() {
  const eye = require("../miniprogram/utils/eye");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // eyeHit：屏幕眼命中；嫉妒眼红/过敏眼痒/聊别人排除
  eq("eye.hit-gan", eye.eyeHit("盯了一天屏幕眼睛好干"), true);
  eq("eye.hit-suan", eye.eyeHit("眼睛酸得睁不开了"), true);
  eq("eye.hit-yaoshui", eye.eyeHit("滴了眼药水才舒服点"), true);
  eq("eye.hit-jinshi", eye.eyeHit("感觉近视又加深了"), true);
  eq("eye.hit-shili", eye.eyeHit("体检视力下降了"), true);
  eq("eye.hit-hong", eye.eyeHit("眼睛红的，揉多了"), true); // 带睛的红收
  eq("eye.no-yanhong", eye.eyeHit("我都看眼红了"), false); // 嫉妒义不带睛
  eq("eye.no-yang", eye.eyeHit("眼睛痒，一直揉"), false); // 过敏语境归 rhinitis
  eq("eye.no-relief", eye.eyeHit("眼睛不干了，清爽多了"), false); // 缓解态
  eq("eye.no-third", eye.eyeHit("她近视又涨了"), false); // 聊别人
  eq("eye.no-empty", eye.eyeHit(""), false);

  // eyeCount：窗口 3 条 12h + 失败/过期不算
  eq("eye.cnt-0", eye.eyeCount([mk("今天屏幕休了", now - H)], now), 0);
  eq("eye.cnt-1", eye.eyeCount([mk("眼睛好干", now - H)], now), 1);
  eq("eye.cnt-2", eye.eyeCount([mk("眼睛酸了一天", now - 3 * H), mk("近视又加深了", now - H)], now), 2);
  eq("eye.cnt-failed", eye.eyeCount([mk("眼睛干到怀疑人生", now - H, true)], now), 0);
  eq("eye.cnt-empty", eye.eyeCount([], now), 0);

  // note：1 次=接酸涩+实用护眼招+接视力焦虑；≥2 次=递终点
  const n1 = eye.note([mk("盯屏幕盯得眼睛疼", now - H)], now);
  ok("eye.note-1", n1.indexOf("【他眼酸】") >= 0 && n1.indexOf("20-20-20") >= 0 && n1.indexOf("别说教") >= 0);
  const n2 = eye.note([mk("眼睛酸了一天", now - 3 * H), mk("近视又加深了", now - H)], now);
  ok("eye.note-2", n2.indexOf("清爽点了") >= 0 && n2.indexOf("别把 20-20-20 讲成课堂") >= 0);
  eq("eye.note-0", eye.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他眼酸】软提示（纯软提示无硬门控）
  const cf101 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.eye-wire", cf101.indexOf("require(\"./eye\")") >= 0 && cf101.indexOf("eye.note(history, now0)") >= 0);
});

asyncTests.push(async function testBurn() {
  const burn = require("../miniprogram/utils/burn");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // burnHit：热力伤命中；美发烫/比喻/缓解态/聊别人排除
  eq("brn.hit-kaishui", burn.burnHit("被开水烫了，火辣辣的"), true);
  eq("brn.hit-you", burn.burnHit("切菜油崩到手上烫了一下"), true);
  eq("brn.hit-shou", burn.burnHit("烫到手了，赶紧冲了水"), true);
  eq("brn.hit-pao", burn.burnHit("烫出个泡，不敢碰"), true);
  eq("brn.hit-shuipao", burn.burnHit("水泡破了疼得很"), true);
  eq("brn.hit-shetou", burn.burnHit("喝热水被烫到舌头了"), true);
  eq("brn.no-relief", burn.burnHit("已经不疼了，退红了"), false); // 缓解态
  eq("brn.no-toufa", burn.burnHit("去烫头发了，新发型"), false); // 美发归 haircut
  eq("brn.no-toufaHuai", burn.burnHit("上次烫坏了一个月才长回来"), false); // 美发烫坏
  eq("brn.no-biyu", burn.burnHit("这个项目烫手山芋，没人接"), false); // 比喻
  eq("brn.no-jiu", burn.burnHit("开了一瓶起泡酒庆祝"), false); // 酒
  eq("brn.no-third", burn.burnHit("她烫伤了让我查处理方法"), false); // 聊别人
  eq("brn.no-empty", burn.burnHit(""), false);

  // burnCount：窗口 3 条 12h + 失败/过期不算
  eq("brn.cnt-0", burn.burnCount([mk("今天火锅不过分", now - H)], now), 0);
  eq("brn.cnt-1", burn.burnCount([mk("被烫到了", now - H)], now), 1);
  eq("brn.cnt-2", burn.burnCount([mk("油溅到手了", now - 3 * H), mk("烫出个泡", now - H)], now), 2);
  eq("brn.cnt-failed", burn.burnCount([mk("烫得惨不忍睹", now - H, true)], now), 0);
  eq("brn.cnt-empty", burn.burnCount([], now), 0);

  // note：1 次=接那一烫+冷静指挥+接逞强；≥2 次=递终点
  const n1 = burn.note([mk("被开水烫了手背", now - H)], now);
  ok("brn.note-1", n1.indexOf("【他烫伤】") >= 0 && n1.indexOf("凉水冲 15 分钟") >= 0 && n1.indexOf("别追责") >= 0);
  const n2 = burn.note([mk("油溅到手了", now - 3 * H), mk("烫出个泡", now - H)], now);
  ok("brn.note-2", n2.indexOf("退红结痂") >= 0 && n2.indexOf("冲水别偷懒") >= 0);
  eq("brn.note-0", burn.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他烫伤】软提示（纯软提示无硬门控）
  const cf102 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.brn-wire", cf102.indexOf("require(\"./burn\")") >= 0 && cf102.indexOf("burn.note(history, now0)") >= 0);
});

asyncTests.push(async function testPimple() {
  const pimple = require("../miniprogram/utils/pimple");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // pimpleHit：爆痘命中；缓解态/水痘/挤地铁/聊别人排除
  eq("pmp.hit-changdou", pimple.pimpleHit("下巴长痘了，又疼又红"), true);
  eq("pmp.hit-baodou", pimple.pimpleHit("最近爆痘爆得离谱"), true);
  eq("pmp.hit-ji", pimple.pimpleHit("忍不住挤了颗痘，后悔死了"), true);
  eq("pmp.hit-yin", pimple.pimpleHit("痘印好难消，还有痘坑"), true);
  eq("pmp.hit-mao", pimple.pimpleHit("熬夜第二天冒痘"), true);
  eq("pmp.hit-qu", pimple.pimpleHit("买了祛痘的产品试试"), true);
  eq("pmp.hit-men", pimple.pimpleHit("戴口罩闷痘了"), true);
  eq("pmp.hit-bikou", pimple.pimpleHit("有几颗闭口粉刺"), true);
  eq("pmp.no-relief", pimple.pimpleHit("痘痘消了，平了"), false); // 缓解态
  eq("pmp.no-shuidou", pimple.pimpleHit("小时候长过水痘"), false); // 病归 sick
  eq("pmp.no-jiditie", pimple.pimpleHit("早上挤地铁累死"), false); // 挤地铁语义杂
  eq("pmp.no-third", pimple.pimpleHit("她脸上长痘了"), false); // 聊别人
  eq("pmp.no-empty", pimple.pimpleHit(""), false);

  // pimpleCount：窗口 3 条 12h + 失败/过期不算
  eq("pmp.cnt-0", pimple.pimpleCount([mk("今天皮肤安分", now - H)], now), 0);
  eq("pmp.cnt-1", pimple.pimpleCount([mk("长痘了", now - H)], now), 1);
  eq("pmp.cnt-2", pimple.pimpleCount([mk("爆痘了", now - 3 * H), mk("痘印难消", now - H)], now), 2);
  eq("pmp.cnt-failed", pimple.pimpleCount([mk("痘烂到没眼看", now - H, true)], now), 0);
  eq("pmp.cnt-empty", pimple.pimpleCount([], now), 0);

  // note：1 次=接冤+实用战痘+接挤痘循环；≥2 次=递终点
  const n1 = pimple.note([mk("下巴爆痘了，照镜子都烦", now - H)], now);
  ok("pmp.note-1", n1.indexOf("【他爆痘】") >= 0 && n1.indexOf("痘痘贴") >= 0 && n1.indexOf("别说教") >= 0);
  const n2 = pimple.note([mk("又冒痘了", now - 3 * H), mk("痘印难消", now - H)], now);
  ok("pmp.note-2", n2.indexOf("痘平了那天") >= 0 && n2.indexOf("别再讲挤痘的道理") >= 0);
  eq("pmp.note-0", pimple.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他爆痘】软提示（纯软提示无硬门控）
  const cf103 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.pmp-wire", cf103.indexOf("require(\"./pimple\")") >= 0 && cf103.indexOf("pimple.note(history, now0)") >= 0);
});

asyncTests.push(async function testMotion() {
  const motionsick = require("../miniprogram/utils/motionsick");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // motionHit：晕车命中；缓解态/聊别人/事故/单字排除
  eq("ms.hit-yunche", motionsick.motionHit("坐大巴晕车想吐"), true);
  eq("ms.hit-yao", motionsick.motionHit("晕车药吃了没用"), true);
  eq("ms.hit-changtu", motionsick.motionHit("长途大巴坐了八个小时熬死"), true);
  eq("ms.hit-panshan", motionsick.motionHit("盘山路坐车难受"), true);
  eq("ms.hit-pa", motionsick.motionHit("等会儿要坐三小时高铁，怕晕"), true);
  eq("ms.hit-chuan", motionsick.motionHit("晕船"), true);
  eq("ms.no-relief", motionsick.motionHit("下车就好多了"), false); // 缓解态
  eq("ms.no-relief2", motionsick.motionHit("今天好多了"), false); // 缓解态
  eq("ms.no-third", motionsick.motionHit("我哥晕车"), false); // 聊别人
  eq("ms.no-third2", motionsick.motionHit("爸妈晕车体质"), false); // 聊别人
  eq("ms.no-chehuo", motionsick.motionHit("出车祸了"), false); // 事故语境
  eq("ms.no-touyun", motionsick.motionHit("头晕"), false); // sick 域
  eq("ms.no-maiche", motionsick.motionHit("买车了"), false); // 车语义杂
  eq("ms.no-tu", motionsick.motionHit("吐了"), false); // 醉酒/食物域
  eq("ms.no-empty", motionsick.motionHit(""), false);

  // motionCount：窗口 3 条 12h + 失败/过期不算
  eq("ms.cnt-0", motionsick.motionCount([mk("今天挺顺", now - H)], now), 0);
  eq("ms.cnt-1", motionsick.motionCount([mk("晕车想吐", now - H)], now), 1);
  eq("ms.cnt-2", motionsick.motionCount([mk("又晕车了", now - 3 * H), mk("晕车药没用", now - H)], now), 2);
  eq("ms.cnt-failed", motionsick.motionCount([mk("晕车晕到没脾气", now - H, true)], now), 0);
  eq("ms.cnt-empty", motionsick.motionCount([], now), 0);

  // note：1 次=接生理没辙+实用防晕招+接预期焦虑；≥2 次=递终点
  const n1 = motionsick.note([mk("坐大巴晕车想吐", now - H)], now);
  ok("ms.note-1", n1.indexOf("【他晕车】") >= 0 && n1.indexOf("提前半小时") >= 0 && n1.indexOf("别说教") >= 0);
  const n2 = motionsick.note([mk("又晕车了", now - 3 * H), mk("晕车药没用", now - H)], now);
  ok("ms.note-2", n2.indexOf("【他晕透】") >= 0 && n2.indexOf("缓过来再吃饭") >= 0);
  eq("ms.note-0", motionsick.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他晕车】软提示（纯软提示无硬门控）
  const cf104 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ms-wire", cf104.indexOf("require(\"./motionsick\")") >= 0 && cf104.indexOf("motionsick.note(history, now0)") >= 0);
});

asyncTests.push(async function testMouth() {
  const mouthsore = require("../miniprogram/utils/mouthsore");
  const H = 3600 * 1000;
  const now = 1700000000000;
  const mk = (content, ts, failed) => ({ role: "user", content: content, ts: ts, failed: !!failed });

  // mouthHit：口疮命中；缓解态/内科溃疡/聊别人/单字排除
  eq("mo.hit-kouqiang", mouthsore.mouthHit("口腔溃疡了，吃饭都疼"), true);
  eq("mo.hit-kouchuang", mouthsore.mouthHit("长口疮了"), true);
  eq("mo.hit-zuipo", mouthsore.mouthHit("嘴破了好疼"), true);
  eq("mo.hit-lanzui", mouthsore.mouthHit("烂嘴了"), true);
  eq("mo.hit-chang", mouthsore.mouthHit("嘴里长了溃疡"), true);
  eq("mo.hit-jiangjiao", mouthsore.mouthHit("嘴角裂了"), true);
  eq("mo.hit-shetou", mouthsore.mouthHit("舌头起泡了"), true);
  eq("mo.hit-fan", mouthsore.mouthHit("溃疡又犯了"), true);
  eq("mo.no-relief", mouthsore.mouthHit("好多了不疼了"), false); // 缓解态
  eq("mo.no-relief2", mouthsore.mouthHit("溃疡长好了"), false); // 缓解态
  eq("mo.no-wei", mouthsore.mouthHit("胃溃疡"), false); // 内科归 sick
  eq("mo.no-third", mouthsore.mouthHit("她口腔溃疡了"), false); // 聊别人
  eq("mo.no-qin", mouthsore.mouthHit("亲嘴"), false); // 嘴单字语义杂
  eq("mo.no-paocha", mouthsore.mouthHit("泡茶"), false); // 泡单字语义杂
  eq("mo.no-empty", mouthsore.mouthHit(""), false);

  // mouthCount：窗口 3 条 12h + 失败/过期不算
  eq("mo.cnt-0", mouthsore.mouthCount([mk("今天挺顺", now - H)], now), 0);
  eq("mo.cnt-1", mouthsore.mouthCount([mk("口腔溃疡了", now - H)], now), 1);
  eq("mo.cnt-2", mouthsore.mouthCount([mk("溃疡疼得难受", now - 3 * H), mk("嘴里长了溃疡", now - H)], now), 2);
  eq("mo.cnt-failed", mouthsore.mouthCount([mk("溃疡疼到没脾气", now - H, true)], now), 0);
  eq("mo.cnt-empty", mouthsore.mouthCount([], now), 0);

  // note：1 次=接吃饭酷刑+实用战疮招+接忍不住去碰；≥2 次=递终点
  const n1 = mouthsore.note([mk("口腔溃疡了吃饭都疼", now - H)], now);
  ok("mo.note-1", n1.indexOf("【他嘴破】") >= 0 && n1.indexOf("西瓜霜") >= 0 && n1.indexOf("别土方") >= 0);
  const n2 = mouthsore.note([mk("溃疡疼得难受", now - 3 * H), mk("嘴里长了溃疡", now - H)], now);
  ok("mo.note-2", n2.indexOf("【他溃疡】") >= 0 && n2.indexOf("吃顿辣的") >= 0);
  eq("mo.note-0", mouthsore.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他嘴破】软提示（纯软提示无硬门控）
  const cf105 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.mo-wire", cf105.indexOf("require(\"./mouthsore\")") >= 0 && cf105.indexOf("mouthsore.note(history, now0)") >= 0);
});

asyncTests.push(async function testCold() {
  const coldhands = require("../miniprogram/utils/coldhands");
  const now = Date.now();
  const H = 3600 * 1000;
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });

  // 词表：裸收+态收
  eq("cd.hit-1", coldhands.coldHit("手脚冰凉，捂半天都焐不热"), true);
  eq("cd.hit-2", coldhands.coldHit("手凉透了，敲键盘都疼"), true);
  eq("cd.hit-3", coldhands.coldHit("冻疮又痒了，一到暖和地方钻心的痒"), true);
  eq("cd.hit-4", coldhands.coldHit("脚冻僵了，握笔都握不住"), true);
  eq("cd.hit-5", coldhands.coldHit("脚半天暖不热"), true);
  eq("cd.hit-6", coldhands.coldHit("暖水袋贴着睡一晚上，脚还是冰的"), true);
  // NOT_RE：天气态天然不撞 / 缓解态 / 聊别人
  eq("cd.no-1", coldhands.coldHit("今天天气好冷"), false);
  eq("cd.no-2", coldhands.coldHit("冻死了外面"), false);
  eq("cd.no-3", coldhands.coldHit("这杯奶茶凉了"), false);
  eq("cd.no-4", coldhands.coldHit("心凉了"), false);
  eq("cd.no-5", coldhands.coldHit("手回暖了，不凉了"), false);
  eq("cd.no-6", coldhands.coldHit("她手脚冰凉"), false);
  eq("cd.no-7", coldhands.coldHit("我妈冻疮犯了"), false);
  // 过去时不排除（余威信号）
  eq("cd.past", coldhands.coldHit("去年脚冻疮痒了一冬天"), true);
  // 窗口
  const h = [mk("手脚冰凉，捂半天都焐不热", now - 3 * H), mk("脚还是凉的", now - H)];
  eq("cd.count-2", coldhands.coldCount(h, now), 2);
  eq("cd.count-0", coldhands.coldCount([mk("今天到家了", now - H)], now), 0);
  // note 分级
  const n1 = coldhands.note([mk("手脚冰凉，捂半天都焐不热", now)], now);
  ok("cd.note-1", n1.indexOf("【他冻手】") >= 0 && n1.indexOf("泡脚") >= 0 && n1.indexOf("多喝热水") >= 0);
  const n2 = coldhands.note([mk("脚凉的睡不热", now - 3 * H), mk("手也是冰的", now - H)], now);
  ok("cd.note-2", n2.indexOf("【他冻透】") >= 0 && n2.indexOf("冻疮有没有少长点") >= 0);
  eq("cd.note-0", coldhands.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他冻手】软提示（纯软提示无硬门控）
  const cf106 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.cd-wire", cf106.indexOf("require(\"./coldhands\")") >= 0 && cf106.indexOf("coldhands.note(history, now0)") >= 0);
});


asyncTests.push(async function testAlarm() {
  const alarm = require("../miniprogram/utils/alarm");
  const now = Date.now();
  const H = 3600 * 1000;
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });

  // 词表：裸收+态收
  eq("al.hit-1", alarm.alarmHit("闹钟响了七个，我还是起不来"), true);
  eq("al.hit-2", alarm.alarmHit("再睡五分钟，就五分钟"), true);
  eq("al.hit-3", alarm.alarmHit("被窝封印了我"), true);
  eq("al.hit-4", alarm.alarmHit("起床气大到想骂人"), true);
  eq("al.hit-5", alarm.alarmHit("闹钟放最远角，下床关就醒了"), true);
  eq("al.hit-6", alarm.alarmHit("要迟到了，脸都没洗"), true);
  eq("al.hit-7", alarm.alarmHit("赖床刷了半小时手机"), true);
  // NOT_RE：缓解态 / 延误语境 / 聊别人
  eq("al.no-1", alarm.alarmHit("我起来了，出门了"), false);
  eq("al.no-2", alarm.alarmHit("外卖要迟到了"), false);
  eq("al.no-3", alarm.alarmHit("他赖床到中午"), false);
  eq("al.no-4", alarm.alarmHit("今晚想早点睡"), false);
  eq("al.no-5", alarm.alarmHit("我哥闹钟响半天不听"), false);
  eq("al.no-6", alarm.alarmHit("航班延误两小时"), false);
  // 过去时不排除（余威信号）
  eq("al.past", alarm.alarmHit("昨天赖床迟到了十分钟"), true);
  // 窗口
  const h = [mk("闹钟响了七个", now - 3 * H), mk("还是起不来", now - H)];
  eq("al.count-2", alarm.alarmCount(h, now), 2);
  eq("al.count-0", alarm.alarmCount([mk("今天到家了", now - H)], now), 0);
  // note 分级
  const n1 = alarm.note([mk("被窝封印了我", now)], now);
  ok("al.note-1", n1.indexOf("【他赖床】") >= 0 && n1.indexOf("假闹钟") >= 0 && n1.indexOf("别说教") >= 0);
  const n2 = alarm.note([mk("赖床起不来", now - 3 * H), mk("再睡五分钟", now - H)], now);
  ok("al.note-2", n2.indexOf("【他赖透】") >= 0 && n2.indexOf("用了几个闹钟") >= 0);
  eq("al.note-0", alarm.note([mk("今天到家了", now - H)], now), "");

  // 接线审计：buildPayload 注入【他赖床】软提示（纯软提示无硬门控）
  const cf107 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.al-wire", cf107.indexOf("require(\"./alarm\")") >= 0 && cf107.indexOf("alarm.note(history, now0)") >= 0);
});



// ---- 22b. heater.js：她接他屋里冷取暖之苦（v1.108.0）----
asyncTests.push(async function testHeater() {
    const heater = require("../miniprogram/utils/heater");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("ht.hit-1", heater.heatHit("暖气烧了三天还是不热"), true);
  eq("ht.hit-2", heater.heatHit("屋里冷得像冰窖"), true);
  eq("ht.hit-3", heater.heatHit("空调开了半天不制热"), true);
  eq("ht.hit-4", heater.heatHit("排气阀放了一晚上水咕咕响"), true);
  eq("ht.hit-5", heater.heatHit("小太阳开着电表转飞起"), true);
  eq("ht.hit-6", heater.heatHit("供热费交了活没干"), true);
  eq("ht.hit-7", heater.heatHit("屋里好冷不想出门"), true);
  eq("ht.hit-8", heater.heatHit("湿冷魔法攻击受不了"), true);
  // 反例：报喜缓解 / 聊别人 / 天气单字 / 语义杂
  eq("ht.no-1", heater.heatHit("暖气来了屋里终于暖和了"), false);
  eq("ht.no-2", heater.heatHit("她家暖气不热"), false);
  eq("ht.no-3", heater.heatHit("今天降温好冷"), false);
  eq("ht.no-4", heater.heatHit("出去吃火锅暖暖"), false);
  eq("ht.no-5", heater.heatHit("装个空调要多少钱"), false);
  // 过去时不排除（余威信号）
  eq("ht.past", heater.heatHit("上周暖气坏了冻了三天"), true);
  // 窗口
  const hh = [mk("暖气还是不热", now - 5 * 60000), mk("屋里冷死了", now - 60000)];
  eq("ht.count-2", heater.heatCount(hh, now), 2);
  eq("ht.count-0", heater.heatCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const hn1 = heater.note([mk("空调开半天不制热", now)], now);
  ok("ht.note-1", hn1.indexOf("【他屋里冷】") >= 0 && hn1.indexOf("风口朝下") >= 0 && hn1.indexOf("别凡尔赛") >= 0);
  const hn2 = heater.note([mk("暖气还是不热", now - 5 * 60000), mk("屋里冷死了", now - 60000)], now);
  ok("ht.note-2", hn2.indexOf("【他屋里冷】") >= 0 && hn2.indexOf("云烤个火") >= 0);
  eq("ht.note-0", heater.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他屋里冷】软提示（纯软提示无硬门控）
  const cf108 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ht-wire", cf108.indexOf("require(\"./heater\")") >= 0 && cf108.indexOf("heater.note(history, now0)") >= 0);
});


// ---- 22c. dryskin.js：她接他皮肤干裂脱皮（v1.109.0）----
asyncTests.push(async function testDryskin() {
  const dryskin = require("../miniprogram/utils/dryskin");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("ds.hit-1", dryskin.dryHit("嘴唇干裂了说话都疼"), true);
  eq("ds.hit-2", dryskin.dryHit("洗完澡痒到跺脚"), true);
  eq("ds.hit-3", dryskin.dryHit("手背起皮了摸键盘剌手"), true);
  eq("ds.hit-4", dryskin.dryHit("身体乳用得比护肤勤"), true);
  eq("ds.hit-5", dryskin.dryHit("脚后跟干得掉渣"), true);
  eq("ds.hit-6", dryskin.dryHit("冬天皮肤干到挠出血"), true);
  eq("ds.hit-7", dryskin.dryHit("忍不住舔嘴唇结果裂了"), true);
  eq("ds.hit-8", dryskin.dryHit("指尖长了倒刺"), true);
  // 反例：缓解 / 聊别人 / 干单字语义杂 / mosquito 域
  eq("ds.no-1", dryskin.dryHit("好多了不痒了"), false);
  eq("ds.no-2", dryskin.dryHit("他嘴唇干裂"), false);
  eq("ds.no-3", dryskin.dryHit("今天风好大头发都吹干了"), false);
  eq("ds.no-4", dryskin.dryHit("中午吃干拌面"), false);
  eq("ds.no-5", dryskin.dryHit("腿上被蚊子咬了个包好痒"), false);
  // 过去时不排除（余威信号）
  eq("ds.past", dryskin.dryHit("上周干裂得走路都疼"), true);
  // 窗口
  const dh = [mk("嘴唇干裂了", now - 5 * 60000), mk("洗完澡痒死了", now - 60000)];
  eq("ds.count-2", dryskin.dryCount(dh, now), 2);
  eq("ds.count-0", dryskin.dryCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const dn1 = dryskin.note([mk("手背起皮了", now)], now);
  ok("ds.note-1", dn1.indexOf("【他皮肤干】") >= 0 && dn1.indexOf("趁湿涂") >= 0 && dn1.indexOf("别说教") >= 0);
  const dn2 = dryskin.note([mk("嘴唇干裂了", now - 5 * 60000), mk("洗完澡痒死了", now - 60000)], now);
  ok("ds.note-2", dn2.indexOf("【他刺挠】") >= 0 && dn2.indexOf("冬天还长着呢") >= 0);
  eq("ds.note-0", dryskin.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他皮肤干】软提示（纯软提示无硬门控）
  const cf109 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ds-wire", cf109.indexOf("require(\"./dryskin\")") >= 0 && cf109.indexOf("dryskin.note(history, now0)") >= 0);
});
// ---- 22d. slip.js：她接他冬天路滑（v1.110.0）----
asyncTests.push(async function testSlip() {
  const slip = require("../miniprogram/utils/slip");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("sl.hit-1", slip.slipHit("明天路面结冰不敢出门"), true);
  eq("sl.hit-2", slip.slipHit("差点摔了个屁股蹲"), true);
  eq("sl.hit-3", slip.slipHit("路上全是冰面走得跟企鹅似的"), true);
  eq("sl.hit-4", slip.slipHit("早上踩滑了一下吓死"), true);
  eq("sl.hit-5", slip.slipHit("走成企鹅步了"), true);
  eq("sl.hit-6", slip.slipHit("车轮打滑"), true);
  eq("sl.hit-7", slip.slipHit("下雪了路滑得很"), true);
  eq("sl.hit-8", slip.slipHit("摔了没伤丢死人了"), true);
  // 反例：已伤归 injury / 手机归 phone / 冰场运动 / 缓解 / 聊别人
  eq("sl.no-1", slip.slipHit("摔了一跤膝盖淤青了"), false);
  eq("sl.no-2", slip.slipHit("摔破皮了"), false);
  eq("sl.no-3", slip.slipHit("手机摔了屏幕碎了"), false);
  eq("sl.no-4", slip.slipHit("滑冰好玩"), false);
  eq("sl.no-5", slip.slipHit("好多了不滑了"), false);
  eq("sl.no-6", slip.slipHit("我哥摔了一跤"), false);
  // 过去时不排除（余威信号）
  eq("sl.past", slip.slipHit("昨天差点摔了一跤"), true);
  // 窗口
  const sh = [mk("路面结冰了", now - 5 * 60000), mk("差点摔了个屁股蹲", now - 60000)];
  eq("sl.count-2", slip.slipCount(sh, now), 2);
  eq("sl.count-0", slip.slipCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const sn1 = slip.note([mk("路上全是冰面", now)], now);
  ok("sl.note-1", sn1.indexOf("【他路滑】") >= 0 && sn1.indexOf("企鹅步") >= 0 && sn1.indexOf("别说教") >= 0);
  const sn2 = slip.note([mk("路面结冰了", now - 5 * 60000), mk("踩滑了一下吓死", now - 60000)], now);
  ok("sl.note-2", sn2.indexOf("【他滑透】") >= 0 && sn2.indexOf("到家了跟我说一声") >= 0);
  eq("sl.note-0", slip.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他路滑】软提示（纯软提示无硬门控）
  const cf110 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.sl-wire", cf110.indexOf("require(\"./slip\")") >= 0 && cf110.indexOf("slip.note(history, now0)") >= 0);
});



// ---- 22e. zap.js：她接他冬天被静电电到（v1.111.0）----
asyncTests.push(async function testZap() {
  const zap = require("../miniprogram/utils/zap");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("zp.hit-1", zap.zapHit("摸门把手又被电了"), true);
  eq("zp.hit-2", zap.zapHit("冬天静电烦死了"), true);
  eq("zp.hit-3", zap.zapHit("开门被电了一下"), true);
  eq("zp.hit-4", zap.zapHit("一碰门就电"), true);
  eq("zp.hit-5", zap.zapHit("今天第四次被电了"), true);
  eq("zp.hit-6", zap.zapHit("头发全是静电炸毛"), true);
  eq("zp.hit-7", zap.zapHit("开车门被电了一下"), true);
  eq("zp.hit-8", zap.zapHit("脱衣服起电噼里啪啦的"), true);
  // 反例：电家族杂义 / 触电就医 / 缓解 / 聊别人
  eq("zp.no-1", zap.zapHit("手机没电了"), false);
  eq("zp.no-2", zap.zapHit("停电了屋里黑的"), false);
  eq("zp.no-3", zap.zapHit("修电闸差点触电"), false);
  eq("zp.no-4", zap.zapHit("电费这个月又涨了"), false);
  eq("zp.no-5", zap.zapHit("电脑又死机了"), false);
  eq("zp.no-6", zap.zapHit("今天没被电"), false);
  eq("zp.no-7", zap.zapHit("我妹今天被电了好几下"), false);
  eq("zp.no-8", zap.zapHit("他打来电话了"), false);
  // 过去时不排除（余威信号）
  eq("zp.past", zap.zapHit("刚才开门被电了三回"), true);
  // 窗口
  const zh = [mk("摸门把手又被电了", now - 5 * 60000), mk("一碰就电烦死", now - 60000)];
  eq("zp.count-2", zap.zapCount(zh, now), 2);
  eq("zp.count-0", zap.zapCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const zn1 = zap.note([mk("开门被电了一下", now)], now);
  ok("zp.note-1", zn1.indexOf("【他被电】") >= 0 && zn1.indexOf("钥匙尖") >= 0 && zn1.indexOf("别科普") >= 0);
  const zn2 = zap.note([mk("摸门把手又被电了", now - 5 * 60000), mk("脱衣服起电噼里啪啦", now - 60000)], now);
  ok("zp.note-2", zn2.indexOf("【他电透】") >= 0 && zn2.indexOf("被电的账我听你算") >= 0);
  eq("zp.note-0", zap.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他被电】软提示（纯软提示无硬门控）
  const cf111 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.zp-wire", cf111.indexOf("require(\"./zap\")") >= 0 && cf111.indexOf("zap.note(history, now0)") >= 0);
});

// ---- 22f. laundry.js：她接他衣服晾不干（v1.112.0）----
asyncTests.push(async function testLaundry() {
  const laundry = require("../miniprogram/utils/laundry");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("ld.hit-1", laundry.laundryHit("衣服晾了三天还是潮的"), true);
  eq("ld.hit-2", laundry.laundryHit("袜子晾一星期都没干透"), true);
  eq("ld.hit-3", laundry.laundryHit("阴天晒不干衣服"), true);
  eq("ld.hit-4", laundry.laundryHit("回南天全潮了"), true);
  eq("ld.hit-5", laundry.laundryHit("借个烘干机用"), true);
  eq("ld.hit-6", laundry.laundryHit("空调抽湿开了一晚上"), true);
  eq("ld.hit-7", laundry.laundryHit("毛巾一直是潮的"), true);
  eq("ld.hit-8", laundry.laundryHit("没干透的味太难受"), true);
  // 反例：发型语境 / rain 域 / 缓解 / 杂义 / 聊别人
  eq("ld.no-1", laundry.laundryHit("头发还没干"), false);
  eq("ld.no-2", laundry.laundryHit("淋成落汤鸡了"), false);
  eq("ld.no-3", laundry.laundryHit("衣服终于干透了"), false);
  eq("ld.no-4", laundry.laundryHit("今天潮人穿搭好看"), false);
  eq("ld.no-5", laundry.laundryHit("我哥家衣服也晾不干"), false);
  eq("ld.no-6", laundry.laundryHit("她衣服早就干透了"), false);
  // 过去时不排除（余威信号）
  eq("ld.past", laundry.laundryHit("上周晾的衣服全是潮味"), true);
  // 窗口
  const lh = [mk("衣服晾了三天还是潮的", now - 5 * 60000), mk("袜子也潮了", now - 60000)];
  eq("ld.count-2", laundry.laundryCount(lh, now), 2);
  eq("ld.count-0", laundry.laundryCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const ln1 = laundry.note([mk("衣服晾不干好烦", now)], now);
  ok("ld.note-1", ln1.indexOf("【他晾衣】") >= 0 && ln1.indexOf("吹风机") >= 0 && ln1.indexOf("别说教") >= 0);
  const ln2 = laundry.note([mk("衣服晾了三天还是潮的", now - 5 * 60000), mk("袜子也潮了", now - 60000)], now);
  ok("ld.note-2", ln2.indexOf("【他潮透】") >= 0 && ln2.indexOf("烘干那天跟我说一声") >= 0);
  eq("ld.note-0", laundry.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他晾衣】软提示（纯软提示无硬门控）
  const cf112 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ld-wire", cf112.indexOf("require(\"./laundry\")") >= 0 && cf112.indexOf("laundry.note(history, now0)") >= 0);
});

// ---- 22g. coldphone.js：她接他手机冻关机（v1.113.0）----
asyncTests.push(async function testColdphone() {
  const coldphone = require("../miniprogram/utils/coldphone");
  const phone = require("../miniprogram/utils/phone");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("cp.hit-1", coldphone.coldphoneHit("手机冻关机了"), true);
  eq("cp.hit-2", coldphone.coldphoneHit("冻得开不了机"), true);
  eq("cp.hit-3", coldphone.coldphoneHit("电量掉得飞快"), true);
  eq("cp.hit-4", coldphone.coldphoneHit("零下手机直接关机"), true);
  eq("cp.hit-5", coldphone.coldphoneHit("暖宝宝贴手机上"), true);
  eq("cp.hit-6", coldphone.coldphoneHit("手机冻得黑屏了"), true);
  eq("cp.hit-7", coldphone.coldphoneHit("手机冻得不敢拿出来导航"), true);
  eq("cp.hit-8", coldphone.coldphoneHit("掉电太快了"), true);
  // 反例：phone 域 / 缓解 / 否认 / 聊别人
  eq("cp.no-1", coldphone.coldphoneHit("手机摔了屏幕碎了"), false);
  eq("cp.no-2", coldphone.coldphoneHit("进屋手机捂热了开机了"), false);
  eq("cp.no-3", coldphone.coldphoneHit("手机不怕冻"), false);
  eq("cp.no-4", coldphone.coldphoneHit("手机充电很慢"), false);
  eq("cp.no-5", coldphone.coldphoneHit("我哥手机冻关机了"), false);
  eq("cp.no-6", coldphone.coldphoneHit("她手机电量还有八成"), false);
  // 过去时不排除（余威信号）
  eq("cp.past", coldphone.coldphoneHit("早上冻关机了一次"), true);
  // 分工联动：冻态不进 phone，纯坏机照收
  eq("cp.ph-no", phone.phoneHit("手机冻得开不了机"), false);
  eq("cp.ph-yes", phone.phoneHit("手机开不了机了"), true);
  // 窗口
  const ch = [mk("手机冻关机了", now - 5 * 60000), mk("电池也狂掉", now - 60000)];
  eq("cp.count-2", coldphone.coldphoneCount(ch, now), 2);
  eq("cp.count-0", coldphone.coldphoneCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const cn1 = coldphone.note([mk("手机冻关机了烦死", now)], now);
  ok("cp.note-1", cn1.indexOf("【他冻机】") >= 0 && cn1.indexOf("内袋") >= 0 && cn1.indexOf("别科普") >= 0);
  const cn2 = coldphone.note([mk("手机冻关机了", now - 5 * 60000), mk("电量掉得飞快", now - 60000)], now);
  ok("cp.note-2", cn2.indexOf("【他冻透】") >= 0 && cn2.indexOf("我等你报个平安") >= 0);
  eq("cp.note-0", coldphone.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他冻机】软提示（纯软提示无硬门控）
  const cf113 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.cp-wire", cf113.indexOf("require(\"./coldphone\")") >= 0 && cf113.indexOf("coldphone.note(history, now0)") >= 0);
});

// ---- 22h. shower.js：她接他洗澡水温忽冷忽热（v1.114.0）----
asyncTests.push(async function testShower() {
  const shower = require("../miniprogram/utils/shower");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("sw.hit-1", shower.showerHit("洗澡水忽冷忽热，洗得我直哆嗦"), true);
  eq("sw.hit-2", shower.showerHit("洗到一半水变凉了"), true);
  eq("sw.hit-3", shower.showerHit("花洒水一会儿烫一会儿凉"), true);
  eq("sw.hit-4", shower.showerHit("冬天洗澡像渡劫"), true);
  eq("sw.hit-5", shower.showerHit("水温一跳一跳的烦死了"), true);
  eq("sw.hit-6", shower.showerHit("洗了个凉水澡"), true);
  eq("sw.hit-7", shower.showerHit("花洒水温不稳定"), true);
  eq("sw.hit-8", shower.showerHit("热水器水温忽高忽低"), true);
  // 反例：天气裸词 / 缓解 / 已伤 / 断供 / 聊别人
  eq("sw.no-1", shower.showerHit("天气忽冷忽热容易感冒"), false);
  eq("sw.no-2", shower.showerHit("水热了洗得很舒服"), false);
  eq("sw.no-3", shower.showerHit("烫伤了吗"), false);
  eq("sw.no-4", shower.showerHit("热水器坏了在保修"), false);
  eq("sw.no-5", shower.showerHit("她洗澡去了"), false);
  eq("sw.no-6", shower.showerHit("水温正好不错"), false);
  // 过去时不排除（余威信号）
  eq("sw.past", shower.showerHit("昨天洗到一半水凉透了"), true);
  // 窗口
  const ch = [mk("洗到一半水变凉了", now - 5 * 60000), mk("花洒水一会儿烫一会儿凉", now - 60000)];
  eq("sw.count-2", shower.showerCount(ch, now), 2);
  eq("sw.count-0", shower.showerCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const sn1 = shower.note([mk("洗澡水忽冷忽热烦死了", now)], now);
  ok("sw.note-1", sn1.indexOf("【他水温】") >= 0 && sn1.indexOf("阀芯") >= 0 && sn1.indexOf("别科普") >= 0);
  const sn2 = shower.note([mk("洗到一半水变凉了", now - 5 * 60000), mk("水温一跳一跳的", now - 60000)], now);
  ok("sw.note-2", sn2.indexOf("【他水温】") >= 0 && sn2.indexOf("吹干头发早点钻被窝") >= 0);
  eq("sw.note-0", shower.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他水温】软提示（纯软提示无硬门控）
  const cf114 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.sw-wire", cf114.indexOf("require(\"./shower\")") >= 0 && cf114.indexOf("shower.note(history, now0)") >= 0);
});

// ---- 22i. eyefog.js：她接他镜片起雾（v1.115.0）----
asyncTests.push(async function testEyefog() {
  const eyefog = require("../miniprogram/utils/eyefog");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("ef.hit-1", eyefog.eyefogHit("从外面进屋眼镜瞬间全白"), true);
  eq("ef.hit-2", eyefog.eyefogHit("戴口罩哈气镜片全是雾"), true);
  eq("ef.hit-3", eyefog.eyefogHit("擦镜布永远找不到"), true);
  eq("ef.hit-4", eyefog.eyefogHit("镜片起雾了烦死"), true);
  eq("ef.hit-5", eyefog.eyefogHit("眼镜糊了什么都看不见"), true);
  eq("ef.hit-6", eyefog.eyefogHit("买了防雾喷雾"), true);
  eq("ef.hit-7", eyefog.eyefogHit("口罩戴上眼镜就蒙"), true);
  eq("ef.hit-8", eyefog.eyefogHit("进门镜片一层雾"), true);
  // 反例：天气雾 / 消费手术摘镜 / 缓解 / 聊别人
  eq("ef.no-1", eyefog.eyefogHit("外面雾霾大别出门"), false);
  eq("ef.no-2", eyefog.eyefogHit("想配副新眼镜"), false);
  eq("ef.no-3", eyefog.eyefogHit("近视手术做了就不糊了"), false);
  eq("ef.no-4", eyefog.eyefogHit("摘了眼镜看不清了"), false);
  eq("ef.no-5", eyefog.eyefogHit("大雾天开车慢点"), false);
  eq("ef.no-6", eyefog.eyefogHit("今天雾散了看得清了"), false);
  eq("ef.no-7", eyefog.eyefogHit("她眼镜挺好看的"), false);
  // 过去时不排除（余威信号）
  eq("ef.past", eyefog.eyefogHit("昨天进屋眼镜全白吓一跳"), true);
  // 窗口
  const ch = [mk("戴口罩哈气镜片全是雾", now - 5 * 60000), mk("眼镜糊了", now - 60000)];
  eq("ef.count-2", eyefog.eyefogCount(ch, now), 2);
  eq("ef.count-0", eyefog.eyefogCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const en1 = eyefog.note([mk("镜片起雾了烦死了", now)], now);
  ok("ef.note-1", en1.indexOf("【他雾镜】") >= 0 && en1.indexOf("洗洁精") >= 0 && en1.indexOf("别科普") >= 0);
  const en2 = eyefog.note([mk("戴口罩哈气镜片全是雾", now - 5 * 60000), mk("镜片起雾了", now - 60000)], now);
  ok("ef.note-2", en2.indexOf("【他雾镜】") >= 0 && en2.indexOf("看清路了心里就有底") >= 0);
  eq("ef.note-0", eyefog.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他雾镜】软提示（纯软提示无硬门控）
  const cf115 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ef-wire", cf115.indexOf("require(\"./eyefog\")") >= 0 && cf115.indexOf("eyefog.note(history, now0)") >= 0);
});

// ---- 22j. charging.js：她接他充电折腾（v1.116.0）----
asyncTests.push(async function testCharging() {
  const charging = require("../miniprogram/utils/charging");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("cg.hit-1", charging.chargingHit("充电线要摆一个角度才充得进"), true);
  eq("cg.hit-2", charging.chargingHit("充了一晚上才充到20%"), true);
  eq("cg.hit-3", charging.chargingHit("数据线又断了"), true);
  eq("cg.hit-4", charging.chargingHit("充电口接触不良"), true);
  eq("cg.hit-5", charging.chargingHit("充电慢死了"), true);
  eq("cg.hit-6", charging.chargingHit("线要缠着胶布凑合用"), true);
  eq("cg.hit-7", charging.chargingHit("手机充不进电"), true);
  eq("cg.hit-8", charging.chargingHit("充电口松了插不紧"), true);
  eq("cg.hit-9", charging.chargingHit("一晚上没充进去多少"), true);
  // 反例：忘带归 forget / 充电宝 / 缓解 / 聊别人 / 断电归 utility
  eq("cg.no-1", charging.chargingHit("充电宝忘带了"), false);
  eq("cg.no-2", charging.chargingHit("没带数据线出门"), false);
  eq("cg.no-3", charging.chargingHit("线换新了能充了"), false);
  eq("cg.no-4", charging.chargingHit("充满了够了"), false);
  eq("cg.no-5", charging.chargingHit("她充电线挺好看"), false);
  eq("cg.no-6", charging.chargingHit("家里没电了停电了"), false);
  // 过去时不排除（余威信号）
  eq("cg.past", charging.chargingHit("昨晚充了一宿才充到一半"), true);
  // 窗口
  const ch = [mk("充电线要摆角度才充得进", now - 5 * 60000), mk("数据线又断了", now - 60000)];
  eq("cg.count-2", charging.chargingCount(ch, now), 2);
  eq("cg.count-0", charging.chargingCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const gn1 = charging.note([mk("充电线又要摆角度烦死了", now)], now);
  ok("cg.note-1", gn1.indexOf("【他充电】") >= 0 && gn1.indexOf("牙签") >= 0 && gn1.indexOf("别科普") >= 0);
  const gn2 = charging.note([mk("充电线要摆角度才充得进", now - 5 * 60000), mk("充了一晚上才充到20%", now - 60000)], now);
  ok("cg.note-2", gn2.indexOf("【他充电】") >= 0 && gn2.indexOf("充得快了出门才有底气") >= 0);
  eq("cg.note-0", charging.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他充电】软提示（纯软提示无硬门控）
  const cf116 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.cg-wire", cf116.indexOf("require(\"./charging\")") >= 0 && cf116.indexOf("charging.note(history, now0)") >= 0);
});

// ---- 22k. wrist.js：她接他手腕劳损（v1.117.0）----
asyncTests.push(async function testWrist() {
  const wrist = require("../miniprogram/utils/wrist");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("wr.hit-1", wrist.wristHit("手腕疼死我了"), true);
  eq("wr.hit-2", wrist.wristHit("感觉快鼠标手了"), true);
  eq("wr.hit-3", wrist.wristHit("打字打到手腕酸"), true);
  eq("wr.hit-4", wrist.wristHit("腱鞘炎又犯了"), true);
  eq("wr.hit-5", wrist.wristHit("端个碗手腕都疼"), true);
  eq("wr.hit-6", wrist.wristHit("打字打到手酸"), true);
  eq("wr.hit-7", wrist.wristHit("护腕到了戴上了"), true);
  eq("wr.hit-8", wrist.wristHit("拧瓶盖手腕都没劲"), true);
  eq("wr.hit-9", wrist.wristHit("手腕麻得握不住笔"), true);
  // 反例：手冷归 coldhands / 外伤归 injury / 病态归 sick / 聊别人 / 缓解
  eq("wr.no-1", wrist.wristHit("手冷死了"), false);
  eq("wr.no-2", wrist.wristHit("手腕上戴了新手表"), false);
  eq("wr.no-3", wrist.wristHit("摔了一跤手腕破皮了"), false);
  eq("wr.no-4", wrist.wristHit("他手腕疼"), false);
  eq("wr.no-5", wrist.wristHit("好多了不疼了"), false);
  eq("wr.no-6", wrist.wristHit("腰疼了一晚"), false);
  eq("wr.no-7", wrist.wristHit("戴好护腕了"), false);
  // 过去时不排除（余威信号）
  eq("wr.past", wrist.wristHit("昨天打了一天字手腕废了"), true);
  // 窗口
  const wr = [mk("手腕疼死了", now - 5 * 60000), mk("还是手腕疼", now - 60000)];
  eq("wr.count-2", wrist.wristCount(wr, now), 2);
  eq("wr.count-0", wrist.wristCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const wn1 = wrist.note([mk("打字打到手腕酸死了", now)], now);
  ok("wr.note-1", wn1.indexOf("【他手腕】") >= 0 && wn1.indexOf("热敷别揉") >= 0 && wn1.indexOf("别科普") >= 0);
  const wn2 = wrist.note([mk("手腕疼死了", now - 5 * 60000), mk("还是手腕疼", now - 60000)], now);
  ok("wr.note-2", wn2.indexOf("【他手腕】") >= 0 && wn2.indexOf("吃饭的手得金贵着") >= 0);
  eq("wr.note-0", wrist.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他手腕】软提示（纯软提示无硬门控）
  const cf117 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.wr-wire", cf117.indexOf("require(\"./wrist\")") >= 0 && cf117.indexOf("wrist.note(history, now0)") >= 0);
});

// ---- 22l. eyelid.js：她接他眼皮跳（v1.118.0）----
asyncTests.push(async function testEyelid() {
  const eyelid = require("../miniprogram/utils/eyelid");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("el.hit-1", eyelid.eyelidHit("眼皮跳个不停"), true);
  eq("el.hit-2", eyelid.eyelidHit("眼皮跳了一天了"), true);
  eq("el.hit-3", eyelid.eyelidHit("右眼跳得心慌"), true);
  eq("el.hit-4", eyelid.eyelidHit("左眼跳财右眼跳灾"), true);
  eq("el.hit-5", eyelid.eyelidHit("左眼跳了一上午"), true);
  eq("el.hit-6", eyelid.eyelidHit("眼皮又跳了烦死了"), true);
  eq("el.hit-7", eyelid.eyelidHit("眼皮跳了好几天了"), true);
  // 反例：双眼皮/眼皮肿/困意归 goodnight/聊别人/缓解/跳绳/eye 域
  eq("el.no-1", eyelid.eyelidHit("双眼皮挺好"), false);
  eq("el.no-2", eyelid.eyelidHit("眼皮肿了"), false);
  eq("el.no-3", eyelid.eyelidHit("困了眼皮打架了"), false);
  eq("el.no-4", eyelid.eyelidHit("他眼皮跳"), false);
  eq("el.no-5", eyelid.eyelidHit("眼皮不跳了终于消停了"), false);
  eq("el.no-6", eyelid.eyelidHit("去跑步跳绳"), false);
  eq("el.no-7", eyelid.eyelidHit("眼睛干涩"), false);
  // 过去时不排除（余威信号）
  eq("el.past", eyelid.eyelidHit("昨晚眼皮跳了一宿"), true);
  // 窗口
  const el = [mk("眼皮跳个不停", now - 5 * 60000), mk("眼皮还是跳", now - 60000)];
  eq("el.count-2", eyelid.eyelidCount(el, now), 2);
  eq("el.count-0", eyelid.eyelidCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const en1 = eyelid.note([mk("眼皮跳了一天了烦死了", now)], now);
  ok("el.note-1", en1.indexOf("【他眼皮跳】") >= 0 && en1.indexOf("热毛巾") >= 0 && en1.indexOf("别科普") >= 0 && en1.indexOf("别吓人") >= 0);
  const en2 = eyelid.note([mk("眼皮跳个不停", now - 5 * 60000), mk("眼皮还是跳", now - 60000)], now);
  ok("el.note-2", en2.indexOf("【他眼皮跳】") >= 0 && en2.indexOf("觉要好好补") >= 0);
  eq("el.note-0", eyelid.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他眼皮跳】软提示（纯软提示无硬门控）
  const cf118 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.el-wire", cf118.indexOf("require(\"./eyelid\")") >= 0 && cf118.indexOf("eyelid.note(history, now0)") >= 0);
});

// ---- 22m. toilet.js：她接他下水堵（v1.119.0）----
asyncTests.push(async function testToilet() {
  const toilet = require("../miniprogram/utils/toilet");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("tl.hit-1", toilet.toiletHit("马桶堵了"), true);
  eq("tl.hit-2", toilet.toiletHit("马桶堵了半天冲不下去"), true);
  eq("tl.hit-3", toilet.toiletHit("下水道返味"), true);
  eq("tl.hit-4", toilet.toiletHit("地漏往上返水"), true);
  eq("tl.hit-5", toilet.toiletHit("洗手池下水慢"), true);
  eq("tl.hit-6", toilet.toiletHit("搋子怼了半天没通"), true);
  eq("tl.hit-7", toilet.toiletHit("买了管道疏通剂"), true);
  eq("tl.hit-8", toilet.toiletHit("通马桶通到半夜"), true);
  // 反例：路上堵归 commute / 解决态 / 刷马桶 / 聊别人 / 停水归 utility
  eq("tl.no-1", toilet.toiletHit("路上堵车"), false);
  eq("tl.no-2", toilet.toiletHit("又堵在路上"), false);
  eq("tl.no-3", toilet.toiletHit("下水通了"), false);
  eq("tl.no-4", toilet.toiletHit("地漏不返味了"), false);
  eq("tl.no-5", toilet.toiletHit("马桶刷干净了"), false);
  eq("tl.no-6", toilet.toiletHit("他马桶堵了"), false);
  eq("tl.no-7", toilet.toiletHit("停电了"), false);
  eq("tl.no-8", toilet.toiletHit("水停了"), false);
  // 过去时不排除（余威信号）
  eq("tl.past", toilet.toiletHit("昨晚马桶堵了折腾到一点"), true);
  // 窗口
  const tl = [mk("马桶堵了", now - 5 * 60000), mk("地漏还在返水", now - 60000)];
  eq("tl.count-2", toilet.toiletCount(tl, now), 2);
  eq("tl.count-0", toilet.toiletCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const tn1 = toilet.note([mk("马桶堵了冲不下去", now)], now);
  ok("tl.note-1", tn1.indexOf("【他下水堵】") >= 0 && tn1.indexOf("搋子先怼别冲水") >= 0 && tn1.indexOf("别科普") >= 0 && tn1.indexOf("别笑话他") >= 0);
  const tn2 = toilet.note([mk("马桶堵了", now - 5 * 60000), mk("地漏还在返水", now - 60000)], now);
  ok("tl.note-2", tn2.indexOf("【他下水堵】") >= 0 && tn2.indexOf("别自己跟它耗到半夜") >= 0);
  eq("tl.note-0", toilet.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他下水堵】软提示（纯软提示无硬门控）
  const cf119 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.tl-wire", cf119.indexOf("require(\"./toilet\")") >= 0 && cf119.indexOf("toilet.note(history, now0)") >= 0);
});

// ---- 22n. pet.js：她接他宠物折腾（v1.120.0）----
asyncTests.push(async function testPet() {
  const pet = require("../miniprogram/utils/pet");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts: ts });
  // 高置信正例
  eq("pt.hit-1", pet.petHit("猫又拆家了"), true);
  eq("pt.hit-2", pet.petHit("猫把沙发挠烂了"), true);
  eq("pt.hit-3", pet.petHit("掉毛季满屋都是毛"), true);
  eq("pt.hit-4", pet.petHit("它半夜跑酷把我吵醒"), true);
  eq("pt.hit-5", pet.petHit("它蔫了不吃东西"), true);
  eq("pt.hit-6", pet.petHit("下楼遛狗呢"), true);
  eq("pt.hit-7", pet.petHit("粘毛器又用完了"), true);
  eq("pt.hit-8", pet.petHit("它把花盆刨了"), true);
  // 反例：人际归 fallout / 平息态 / 虐待语境 / 聊别人 / 掉毛蛋糕类
  eq("pt.no-1", pet.petHit("猫不理我"), false);
  eq("pt.no-2", pet.petHit("它又崩了"), false);
  eq("pt.no-3", pet.petHit("不闹了乖了"), false);
  eq("pt.no-4", pet.petHit("打过疫苗了"), false);
  eq("pt.no-5", pet.petHit("别打它"), false);
  eq("pt.no-6", pet.petHit("他家的狗拆家"), false);
  eq("pt.no-7", pet.petHit("撒狗粮"), false);
  eq("pt.no-8", pet.petHit("想吃掉毛蛋糕吗"), false);
  // 过去时不排除（余威信号）
  eq("pt.past", pet.petHit("昨晚它把花盆全刨了"), true);
  // 窗口
  const pt2 = [mk("猫又拆家了", now - 5 * 60000), mk("它还乱尿了", now - 60000)];
  eq("pt.count-2", pet.petCount(pt2, now), 2);
  eq("pt.count-0", pet.petCount([mk("到家了", now - 60000)], now), 0);
  // note 分级
  const pn1 = pet.note([mk("猫把沙发挠烂了", now)], now);
  ok("pt.note-1", pn1.indexOf("【他宠物折腾】") >= 0 && pn1.indexOf("耐抓的罩子") >= 0 && pn1.indexOf("别劝弃养") >= 0 && pn1.indexOf("别笑话") >= 0);
  const pn2 = pet.note([mk("猫又拆家了", now - 5 * 60000), mk("它还乱尿了", now - 60000)], now);
  ok("pt.note-2", pn2.indexOf("【他宠物折腾】") >= 0 && pn2.indexOf("睡个整觉") >= 0);
  eq("pt.note-0", pet.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他宠物折腾】软提示（纯软提示无硬门控）
  const cf120 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.pt-wire", cf120.indexOf("require(\"./pet\")") >= 0 && cf120.indexOf("pet.note(history, now0)") >= 0);
});

// ---- 22o. headset.js：她接他耳机罢工（v1.121.0）----
asyncTests.push(async () => {
  const hs = require("../miniprogram/utils/headset.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：单边哑 / 断连 / 降噪 / 丢一只 / 进水 / 电流声 / 左右省主语 / 余威
  ok("hs.hit-1", hs.headsetHit("耳机右边没声了"));
  ok("hs.hit-2", hs.headsetHit("蓝牙一直断，烦死了"));
  ok("hs.hit-3", hs.headsetHit("降噪失灵了"));
  ok("hs.hit-4", hs.headsetHit("耳机丢了一只"));
  ok("hs.hit-5", hs.headsetHit("AirPods 丢了一只"));
  ok("hs.hit-6", hs.headsetHit("耳机有电流声"));
  ok("hs.hit-7", hs.headsetHit("左边不响了"));
  ok("hs.hit-8", hs.headsetHit("昨晚耳机又断了我歌单都没听完"));
  // 不命中：解决态 / 忘带归 forget / 充电归 charging / 听歌日常 / 聊别人 / 语义杂
  ok("hs.no-1", !hs.headsetHit("耳机修好了"));
  ok("hs.no-2", !hs.headsetHit("新耳机到了"));
  ok("hs.no-3", !hs.headsetHit("忘带耳机了"));
  ok("hs.no-4", !hs.headsetHit("耳机没电了"));
  ok("hs.no-5", !hs.headsetHit("耳机充不进电"));
  ok("hs.no-6", !hs.headsetHit("戴耳机听歌呢"));
  ok("hs.no-7", !hs.headsetHit("她耳机坏了"));
  ok("hs.no-8", !hs.headsetHit("手断了"));
  // 过去时不排除（余威信号，hs.hit-8 已覆盖）
  // 计数：窗口内 2 命中 / 0 命中
  eq("hs.count-2", hs.headsetCount([mk("耳机右边没声了", now), mk("蓝牙还连不上", now - 1000)], now), 2);
  eq("hs.count-0", hs.headsetCount([mk("到家了", now - 60000)], now), 0);
  // note 分级：1 次=接哑的烦+实用排查招；≥2 次=递终点；0 次=空串
  ok("hs.note-1", hs.note([mk("耳机右边没声了", now)], now).startsWith("\n\n【他耳机罢工】先接哑的烦"));
  ok("hs.note-2", hs.note([mk("耳机右边没声了", now), mk("蓝牙还连不上", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("hs.note-0", hs.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他耳机罢工】软提示（纯软提示无硬门控）
  const cf121 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.hs-wire", cf121.indexOf("require(\"./headset\")") >= 0 && cf121.indexOf("headset.note(history, now0)") >= 0);
});

// ---- 22p. doorlock.js：她接他门锁钥匙之苦（v1.122.0）----
asyncTests.push(async () => {
  const dl = require("../miniprogram/utils/doorlock.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：锁外 / 钥匙断 / 锁芯涩 / 反锁出不去 / 落屋里 / 工具动作 / 余威
  ok("dl.hit-1", dl.doorlockHit("被锁门外了"));
  ok("dl.hit-2", dl.doorlockHit("钥匙断在锁里了"));
  ok("dl.hit-3", dl.doorlockHit("锁芯涩拧不动"));
  ok("dl.hit-4", dl.doorlockHit("反锁了出不去"));
  ok("dl.hit-5", dl.doorlockHit("钥匙落在屋里了"));
  ok("dl.hit-6", dl.doorlockHit("叫开锁师傅"));
  ok("dl.hit-7", dl.doorlockHit("进不去家门"));
  ok("dl.hit-8", dl.doorlockHit("昨晚被锁门外站了半小时"));
  // 不命中：解决态 / 忘带归 forget / 数字身份归 account / 聊别人 / 上锁
  ok("dl.no-1", !dl.doorlockHit("门开了"));
  ok("dl.no-2", !dl.doorlockHit("换好了"));
  ok("dl.no-3", !dl.doorlockHit("忘带钥匙了"));
  ok("dl.no-4", !dl.doorlockHit("钥匙没带"));
  ok("dl.no-5", !dl.doorlockHit("账号被锁"));
  ok("dl.no-6", !dl.doorlockHit("密码锁了"));
  ok("dl.no-7", !dl.doorlockHit("她钥匙丢了"));
  ok("dl.no-8", !dl.doorlockHit("上锁了"));
  // 计数：窗口内 2 命中 / 0 命中
  eq("dl.count-2", dl.doorlockCount([mk("被锁门外了", now), mk("钥匙还断锁里了", now - 1000)], now), 2);
  eq("dl.count-0", dl.doorlockCount([mk("到家了", now - 60000)], now), 0);
  // note 分级：1 次=接锁外的窘+实用开门招；≥2 次=递终点；0 次=空串
  ok("dl.note-1", dl.note([mk("被锁门外了", now)], now).startsWith("\n\n【他门锁钥匙】先接锁外的窘"));
  ok("dl.note-2", dl.note([mk("被锁门外了", now), mk("钥匙还断锁里了", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("dl.note-0", dl.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他门锁钥匙】软提示（纯软提示无硬门控）
  const cf122 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.dl-wire", cf122.indexOf("require(\"./doorlock\")") >= 0 && cf122.indexOf("doorlock.note(history, now0)") >= 0);
});

// ---- 22q. renter.js：她接他租住之苦（v1.123.0）----
asyncTests.push(async () => {
  const rn = require("../miniprogram/utils/renter.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：押金被扣 / 房东不修 / 涨租 / 中介坑 / 房租裸收 / 退租 / 维修拉锯 / 余威
  ok("rn.hit-1", rn.renterHit("押金被扣了"));
  ok("rn.hit-2", rn.renterHit("房东又不来修了"));
  ok("rn.hit-3", rn.renterHit("下个月房租又涨了"));
  ok("rn.hit-4", rn.renterHit("中介坑死了"));
  ok("rn.hit-5", rn.renterHit("这月房租好贵"));
  ok("rn.hit-6", rn.renterHit("房东让我月底搬走，退租闹心"));
  ok("rn.hit-7", rn.renterHit("涨租通知下来了，涨三百"));
  ok("rn.hit-8", rn.renterHit("上次退租押金被扣了三百"));
  // 排除：解决态 / 买房语境 / 聊别人 / 正面房东
  ok("rn.no-1", !rn.renterHit("押金退到手了"));
  ok("rn.no-2", !rn.renterHit("房东谈好了"));
  ok("rn.no-3", !rn.renterHit("我打算攒钱买房"));
  ok("rn.no-4", !rn.renterHit("房贷压力不小"));
  ok("rn.no-5", !rn.renterHit("她房东人不错"));
  ok("rn.no-6", !rn.renterHit("房东人挺好的"));
  ok("rn.no-7", !rn.renterHit("找中介看房呢"));
  ok("rn.no-8", !rn.renterHit("搬好了"));
  // 计数：窗口内 2 命中 / 0 命中
  eq("rn.count-2", rn.renterCount([mk("押金被扣了", now), mk("房东还不来修", now - 1000)], now), 2);
  eq("rn.count-0", rn.renterCount([mk("到家了", now - 60000)], now), 0);
  // note 分级：1 次=接租住的悬+实用维权招；≥2 次=递终点；0 次=空串
  ok("rn.note-1", rn.note([mk("押金被扣了", now)], now).startsWith("\n\n【他租住之苦】先接租住的悬"));
  ok("rn.note-2", rn.note([mk("押金被扣了", now), mk("房东还不来修", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("rn.note-0", rn.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他租住之苦】软提示（纯软提示无硬门控）
  const cf123 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.rn-wire", cf123.indexOf("require(\"./renter\")") >= 0 && cf123.indexOf("renter.note(history, now0)") >= 0);
});

// ---- 22r. glasses.js：她接他眼镜之苦（v1.124.0）----
asyncTests.push(async () => {
  const gl = require("../miniprogram/utils/glasses.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：断腿 / 歪框 / 花片 / 隐形滑移 / 配镜贵 / 验光 / 散架 / 余威
  ok("gl.hit-1", gl.glassesHit("眼镜腿断了"));
  ok("gl.hit-2", gl.glassesHit("眼镜摔歪了"));
  ok("gl.hit-3", gl.glassesHit("镜片花了"));
  ok("gl.hit-4", gl.glassesHit("隐形眼镜滑到眼皮上了"));
  ok("gl.hit-5", gl.glassesHit("新配的眼镜贵死了"));
  ok("gl.hit-6", gl.glassesHit("去验光了，度数涨了"));
  ok("gl.hit-7", gl.glassesHit("眼镜散架了"));
  ok("gl.hit-8", gl.glassesHit("上周眼镜摔坏了，花了八百"));
  // 排除：解决态 / 丢归 lost / 起雾归 eyefog / 聊别人 / 镜头语境 / 手术
  ok("gl.no-1", !gl.glassesHit("眼镜换好了，看清楚了"));
  ok("gl.no-2", !gl.glassesHit("新眼镜戴上了"));
  ok("gl.no-3", !gl.glassesHit("眼镜找不着了"));
  ok("gl.no-4", !gl.glassesHit("眼镜起雾了全白"));
  ok("gl.no-5", !gl.glassesHit("她眼镜好看"));
  ok("gl.no-6", !gl.glassesHit("拍照镜头花了"));
  ok("gl.no-7", !gl.glassesHit("去问近视手术了"));
  ok("gl.no-8", !gl.glassesHit("眼镜不花了"));
  // 计数：窗口内 2 命中 / 0 命中
  eq("gl.count-2", gl.glassesCount([mk("眼镜腿断了", now), mk("镜片也花了", now - 1000)], now), 2);
  eq("gl.count-0", gl.glassesCount([mk("到家了", now - 60000)], now), 0);
  // note 分级：1 次=接戴镜的窘+实用眼镜招；≥2 次=递终点；0 次=空串
  ok("gl.note-1", gl.note([mk("眼镜腿断了", now)], now).startsWith("\n\n【他眼镜之苦】先接戴镜的窘"));
  ok("gl.note-2", gl.note([mk("眼镜腿断了", now), mk("镜片也花了", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("gl.note-0", gl.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他眼镜之苦】软提示（纯软提示无硬门控）
  const cf124 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.gl-wire", cf124.indexOf("require(\"./glasses\")") >= 0 && cf124.indexOf("glasses.note(history, now0)") >= 0);
});

// ---- 22s. fishbone.js：她接他鱼刺卡喉（v1.125.0）----
asyncTests.push(async () => {
  const fb = require("../miniprogram/utils/fishbone.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：鱼刺裸收 / 刺扎 / 卡刺 / 吃鱼语境 / 喉咙卡 / 吞饭踩坑 / 喝醋踩坑 / 余威
  ok("fb.hit-1", fb.fishboneHit("鱼刺卡嗓子了"));
  ok("fb.hit-2", fb.fishboneHit("被刺扎了，咽不下去"));
  ok("fb.hit-3", fb.fishboneHit("卡了根刺，吐不出来"));
  ok("fb.hit-4", fb.fishboneHit("吃鱼卡了"));
  ok("fb.hit-5", fb.fishboneHit("喉咙卡了个异物"));
  ok("fb.hit-6", fb.fishboneHit("在吞饭团压"));
  ok("fb.hit-7", fb.fishboneHit("我妈让我喝醋"));
  ok("fb.hit-8", fb.fishboneHit("中午被鱼刺卡了到现在"));
  // 排除：解决态 / 卡顿语义 / 仙人掌 / 聊别人
  ok("fb.no-1", !fb.fishboneHit("刺取出来了，没事了"));
  ok("fb.no-2", !fb.fishboneHit("鱼刺咽下去了"));
  ok("fb.no-3", !fb.fishboneHit("网又卡顿了"));
  ok("fb.no-4", !fb.fishboneHit("显卡烧了"));
  ok("fb.no-5", !fb.fishboneHit("仙人掌的刺扎手"));
  ok("fb.no-6", !fb.fishboneHit("喉咙有痰"));
  ok("fb.no-7", !fb.fishboneHit("他鱼刺卡了吧"));
  ok("fb.no-8", !fb.fishboneHit("到我下班了"));
  // 计数：窗口内 2 命中 / 0 命中
  eq("fb.count-2", fb.fishboneCount([mk("鱼刺卡嗓子了", now), mk("还在吞饭压", now - 1000)], now), 2);
  eq("fb.count-0", fb.fishboneCount([mk("到家了", now - 60000)], now), 0);
  // note 分级：1 次=接卡住的悬+拦偏方递正招；≥2 次=递终点；0 次=空串
  ok("fb.note-1", fb.note([mk("鱼刺卡嗓子了", now)], now).startsWith("\n\n【他鱼刺卡喉】先接卡住的悬"));
  ok("fb.note-2", fb.note([mk("鱼刺卡嗓子了", now), mk("还在吞饭压", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("fb.note-0", fb.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他鱼刺卡喉】软提示（纯软提示无硬门控）
  const cf125 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.fb-wire", cf125.indexOf("require(\"./fishbone\")") >= 0 && cf125.indexOf("fishbone.note(history, now0)") >= 0);
});


// ---- 22t. badmeal.js：她接他外卖餐品踩雷（v1.126.0）----
asyncTests.push(async () => {
  const bm = require("../miniprogram/utils/badmeal.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：吃出物 / 物+餐倒装 / 馊 / 夹生 / 难吃 / 外卖吐态 / 这顿毁 / 余威
  ok("bm.hit-1", bm.badmealHit("吃出头发了"));
  ok("bm.hit-2", bm.badmealHit("外卖里吃出虫子"));
  ok("bm.hit-3", bm.badmealHit("这碗面馊了"));
  ok("bm.hit-4", bm.badmealHit("肉是夹生的"));
  ok("bm.hit-5", bm.badmealHit("太难吃了根本没法吃"));
  ok("bm.hit-6", bm.badmealHit("外卖吃一口就想吐"));
  ok("bm.hit-7", bm.badmealHit("这顿饭毁了倒胃口"));
  ok("bm.hit-8", bm.badmealHit("中午外卖吃出塑料到现在还反胃"));
  // 排除：解决态 / 正面餐评 / 聊别人 / 无餐语境吐 / 等待态归 delivery
  ok("bm.no-1", !bm.badmealHit("平台把钱退回来了"));
  ok("bm.no-2", !bm.badmealHit("赔了五十块这事算了"));
  ok("bm.no-3", !bm.badmealHit("这家真好吃"));
  ok("bm.no-4", !bm.badmealHit("我妈炒的菜馊了"));
  ok("bm.no-5", !bm.badmealHit("头有点晕想吐"));
  ok("bm.no-6", !bm.badmealHit("外卖还没到超时了"));
  ok("bm.no-7", !bm.badmealHit("他外卖被坑了吧"));
  ok("bm.no-8", !bm.badmealHit("到我这顿了"));
  // 计数：窗口内 2 命中 / 0 命中
  eq("bm.count-2", bm.badmealCount([mk("外卖吃出虫子", now), mk("虫子还在饭里商家不认", now - 1000)], now), 2);
  eq("bm.count-0", bm.badmealCount([mk("到家了", now - 60000)], now), 0);
  // note 分级：1 次=接倒胃口+维权抓手；≥2 次=递终点；0 次=空串
  ok("bm.note-1", bm.note([mk("外卖里吃出虫子", now)], now).startsWith("\n\n【他外卖踩雷】先接倒胃口"));
  ok("bm.note-2", bm.note([mk("外卖里吃出虫子", now), mk("虫子还在饭里商家不认", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("bm.note-0", bm.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他外卖踩雷】软提示（纯软提示无硬门控）
  const cf126 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.bm-wire", cf126.indexOf("require(\"./badmeal\")") >= 0 && cf126.indexOf("badmeal.note(history, now0)") >= 0);
});


// ---- 22u. washbad.js：她接他洗坏衣服（v1.127.0）----
asyncTests.push(async () => {
  const wb = require("../miniprogram/utils/washbad.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：白衣变粉 / 缩水 / 洗衣机吞袜 / 洗褪色 / 染上色 / 洗丢 / 余威 / 串色
  ok("wb.hit-1", wb.washbadHit("白卫衣洗成粉色了"));
  ok("wb.hit-2", wb.washbadHit("毛衣缩水成童装了"));
  ok("wb.hit-3", wb.washbadHit("洗衣机把袜子吞了"));
  ok("wb.hit-4", wb.washbadHit("新牛仔裤洗褪色了"));
  ok("wb.hit-5", wb.washbadHit("白T恤被染上色了"));
  ok("wb.hit-6", wb.washbadHit("袜子洗丢了"));
  ok("wb.hit-7", wb.washbadHit("中午洗坏的白卫衣到现在还心疼"));
  ok("wb.hit-8", wb.washbadHit("昨天那缸衣服串色了"));
  // 排除：解决态 / 染发 / 聊别人 / 商品质量归 refund / 晾不干归 laundry / 无苦语境
  ok("wb.no-1", !wb.washbadHit("衣服洗好了"));
  ok("wb.no-2", !wb.washbadHit("白回来了"));
  ok("wb.no-3", !wb.washbadHit("染了个头发"));
  ok("wb.no-4", !wb.washbadHit("我妈说我衣服洗坏了"));
  ok("wb.no-5", !wb.washbadHit("外套起球了刚买就掉色"));
  ok("wb.no-6", !wb.washbadHit("衣服晾不干回南天"));
  ok("wb.no-7", !wb.washbadHit("他卫衣洗坏了"));
  ok("wb.no-8", !wb.washbadHit("洗衣机嗡嗡响"));
  // 计数：窗口内 2 命中 / 0 命中
  eq("wb.count-2", wb.washbadCount([mk("白卫衣洗成粉色了", now), mk("红袜子串色害的", now - 1000)], now), 2);
  eq("wb.count-0", wb.washbadCount([mk("到家了", now - 60000)], now), 0);
  // note 分级：1 次=接毁色的痛；≥2 次=递终点；0 次=空串
  ok("wb.note-1", wb.note([mk("白卫衣洗成粉色了", now)], now).startsWith("\n\n【他洗坏衣服】先接毁色的痛"));
  ok("wb.note-2", wb.note([mk("白卫衣洗成粉色了", now), mk("红袜子串色害的", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("wb.note-0", wb.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他洗坏衣服】软提示（纯软提示无硬门控）
  const cf127 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.wb-wire", cf127.indexOf("require(\"./washbad\")") >= 0 && cf127.indexOf("washbad.note(history, now0)") >= 0);
});


// ---- 22v. park.js：她接他停车之苦（v1.128.0）----
asyncTests.push(async () => {
  const pk = require("../miniprogram/utils/park.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：贴条 / 罚单 / 占位 / 绕圈 / 被堵 / 挪车 / 违停 / 余威
  ok("pk.hit-1", pk.parkHit("被贴条了"));
  ok("pk.hit-2", pk.parkHit("收到一张罚单"));
  ok("pk.hit-3", pk.parkHit("车位被别人占了"));
  ok("pk.hit-4", pk.parkHit("绕了三圈没车位"));
  ok("pk.hit-5", pk.parkHit("被堵住出不来了"));
  ok("pk.hit-6", pk.parkHit("打挪车电话没人接"));
  ok("pk.hit-7", pk.parkHit("违停了被拍"));
  ok("pk.hit-8", pk.parkHit("昨天被贴条了到现在还堵心"));
  // 排除：解决态 / 中性购车学车 / 聊别人 / 堵车归 commute / 换车中性
  ok("pk.no-1", !pk.parkHit("处理好了交完了"));
  ok("pk.no-2", !pk.parkHit("挪开了"));
  ok("pk.no-3", !pk.parkHit("买个新车"));
  ok("pk.no-4", !pk.parkHit("他在学考驾照"));
  ok("pk.no-5", !pk.parkHit("我妈说小区车位难找"));
  ok("pk.no-6", !pk.parkHit("堵车堵了一个小时"));
  ok("pk.no-7", !pk.parkHit("想换车了"));
  ok("pk.no-8", !pk.parkHit("停好车吃饭"));
  // 计数：窗口内 2 命中 / 0 命中
  eq("pk.count-2", pk.parkCount([mk("被贴条了", now), mk("挪车电话打不通", now - 1000)], now), 2);
  eq("pk.count-0", pk.parkCount([mk("到家了", now - 60000)], now), 0);
  // note 分级：1 次=接停车的烦；≥2 次=递终点；0 次=空串
  ok("pk.note-1", pk.note([mk("被贴条了", now)], now).startsWith("\n\n【他停车之苦】先接停车的烦"));
  ok("pk.note-2", pk.note([mk("被贴条了", now), mk("挪车电话打不通", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("pk.note-0", pk.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他停车之苦】软提示（纯软提示无硬门控）
  const cf128 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.pk-wire", cf128.indexOf("require(\"./park\")") >= 0 && cf128.indexOf("park.note(history, now0)") >= 0);
});


// ---- 22w. overshot.js：她接他坐过站（v1.129.0）----
asyncTests.push(async () => {
  const os = require("../miniprogram/utils/overshot.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：坐过站 / 坐反 / 下错站 / 多坐 / 过站 / 余威 / 错方向 / 公交坐反
  ok("os.hit-1", os.overshotHit("坐过站了"));
  ok("os.hit-2", os.overshotHit("地铁坐反方向了"));
  ok("os.hit-3", os.overshotHit("下错站了"));
  ok("os.hit-4", os.overshotHit("多坐了一站"));
  ok("os.hit-5", os.overshotHit("玩着手机过站了"));
  ok("os.hit-6", os.overshotHit("刚才坐过站白走了两公里"));
  ok("os.hit-7", os.overshotHit("车坐错方向了"));
  ok("os.hit-8", os.overshotHit("公交坐反了"));
  // 排除：解决态 / 票归 ticket / 经过站误中 / 聊别人 / 顺路中性
  ok("os.no-1", !os.overshotHit("到站了马上出来"));
  ok("os.no-2", !os.overshotHit("赶上了没耽误"));
  ok("os.no-3", !os.overshotHit("抢票又没抢到"));
  ok("os.no-4", !os.overshotHit("地铁经过站牌"));
  ok("os.no-5", !os.overshotHit("他坐过站了吧"));
  ok("os.no-6", !os.overshotHit("买票买错了"));
  ok("os.no-7", !os.overshotHit("到家了"));
  ok("os.no-8", !os.overshotHit("今天坐地铁挺顺"));
  // 计数：窗口内 2 命中 / 0 命中
  eq("os.count-2", os.overshotCount([mk("坐过站了", now), mk("还坐反了车", now - 1000)], now), 2);
  eq("os.count-0", os.overshotCount([mk("到家了", now - 60000)], now), 0);
  // note 分级：1 次=接坐错的懵；≥2 次=递终点；0 次=空串
  ok("os.note-1", os.note([mk("坐过站了", now)], now).startsWith("\n\n【他坐过站】先接坐错车的懵"));
  ok("os.note-2", os.note([mk("坐过站了", now), mk("还坐反了车", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("os.note-0", os.note([mk("到家了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他坐过站】软提示（纯软提示无硬门控）
  const cf129 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.os-wire", cf129.indexOf("require(\"./overshot\")") >= 0 && cf129.indexOf("overshot.note(history, now0)") >= 0);
});

// ---- 22x. elevator.js：她接他电梯之苦（v1.130.0）----
asyncTests.push(async () => {
  const el = require("../miniprogram/utils/elevator.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  ok("el.hit-1", el.elevatorHit("等了十分钟电梯还没来，一层一停我服了"));
  ok("el.hit-2", el.elevatorHit("早高峰电梯真慢"));
  ok("el.hit-3", el.elevatorHit("挤电梯挤到手机都掏不出来"));
  ok("el.hit-4", el.elevatorHit("被困电梯里了，警铃按了没人应"));
  ok("el.hit-5", el.elevatorHit("电梯一晃一晃的，吓得我腿软"));
  ok("el.hit-6", el.elevatorHit("电梯急停了一下"));
  ok("el.hit-7", el.elevatorHit("电梯满员直通顶楼"));
  ok("el.hit-8", el.elevatorHit("电梯超重响个不停"));
  ok("el.no-1", !el.elevatorHit("电梯坏了爬了十八楼")); // 设备停摆归 utility
  ok("el.no-2", !el.elevatorHit("电梯停了物业在修")); // 同上
  ok("el.no-3", !el.elevatorHit("要是这楼装个电梯多好")); // 愿望语境
  ok("el.no-4", !el.elevatorHit("他家电梯真高级")); // 聊别人
  ok("el.no-5", !el.elevatorHit("电梯修好了舒服了")); // 解决态
  ok("el.no-6", !el.elevatorHit("电梯到了快走吧")); // 到达中性
  ok("el.no-7", !el.elevatorHit("困了先睡吧明天再说")); // 「困」单字语义杂
  ok("el.no-8", !el.elevatorHit("被困电梯里终于被救出来了")); // 解决态
  eq("el.count-2", el.elevatorCount([mk("被困电梯里了", now), mk("困在电梯里出不去", now - 1000)], now), 2);
  eq("el.count-0", el.elevatorCount([mk("电梯到了快走吧", now - 60000)], now), 0);
  // note 分级：1 次=接电梯的苦+实用自救招；≥2 次=递终点；0 次=空串
  ok("el.note-1", el.note([mk("挤电梯挤到手机都掏不出来", now)], now).startsWith("\n\n【他电梯之苦】先接电梯的苦"));
  ok("el.note-2", el.note([mk("被困电梯里了", now), mk("困在电梯里出不去", now - 1000)], now).indexOf("隔着电梯门") > 0);
  eq("el.note-0", el.note([mk("电梯到了快走吧", now - 60000)], now), "");
  // 接线审计：buildPayload 注入【他电梯之苦】软提示（纯软提示无硬门控）
  const cf130 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.el-wire", cf130.indexOf("require(\"./elevator\")") >= 0 && cf130.indexOf("elevator.note(history, now0)") >= 0);
});

// ---- 22y. powerbank.js：她接他共享充电宝之苦（v1.131.0）----
asyncTests.push(async () => {
  const pb = require("../miniprogram/utils/powerbank.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：共享租赁语境各形态
  ok("pb.hit-1", pb.powerbankHit("共享充电宝忘还了，扣了99"));
  ok("pb.hit-2", pb.powerbankHit("充电宝还了还在扣，人都到家了"));
  ok("pb.hit-3", pb.powerbankHit("借充电宝的时候满街都是，还的时候一路灰的"));
  ok("pb.hit-4", pb.powerbankHit("充电宝柜机全满，还不了急死了"));
  ok("pb.hit-5", pb.powerbankHit("手机快没电了，扫了个充电宝押金又涨"));
  ok("pb.hit-6", pb.powerbankHit("充电宝找不到还的地方"));
  ok("pb.hit-7", pb.powerbankHit("租个充电宝这么贵，计费看不懂"));
  // 排除：解决态/购买中性/设备之锅/聊别人/语义杂
  ok("pb.no-1", !pb.powerbankHit("客服把多扣的退回来了")); // 解决态
  ok("pb.no-2", !pb.powerbankHit("我买了个新充电宝自带出门")); // 购买+正面习惯
  ok("pb.no-3", !pb.powerbankHit("充电宝没电了先歇会儿")); // 设备中性
  ok("pb.no-4", !pb.powerbankHit("她充电宝都买三个了")); // 聊别人
  ok("pb.no-5", !pb.powerbankHit("充电线要摆角度才充得进")); // 设备之锅归 charging
  ok("pb.no-6", !pb.powerbankHit("工资被扣了绩效")); // 「扣」单字语义杂
  // 窗口计数
  eq("pb.count-2", pb.powerbankCount([mk("共享充电宝忘还扣了99", now), mk("充电宝还了还在扣", now - 1000)], now), 2);
  eq("pb.count-0", pb.powerbankCount([mk("我买了个新充电宝", now - 60000)], now), 0);
  // note 分级：1 次=接扣费的冤+实用止损招；≥2 次=递终点；0 次=空串
  ok("pb.note-1", pb.note([mk("共享充电宝忘还扣了99", now)], now).startsWith("\n\n【他共享充电宝之苦】先接扣费的冤"));
  ok("pb.note-2", pb.note([mk("充电宝还了还在扣", now), mk("充电宝还不了满柜机", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("pb.note-0", pb.note([mk("我买了个新充电宝", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf131 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.pb-wire", cf131.indexOf("require(\"./powerbank\")") >= 0 && cf131.indexOf("powerbank.note(history, now0)") >= 0);
});

// ---- 22z. autorenew.js：她接他自动续费之苦（v1.132.0）----
asyncTests.push(async () => {
  const ar = require("../miniprogram/utils/autorenew.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：订阅扣款语境各形态
  ok("ar.hit-1", ar.autorenewHit("视频会员又自动续费了，烦死了"));
  ok("ar.hit-2", ar.autorenewHit("忘了关自动续费，被扣了25"));
  ok("ar.hit-3", ar.autorenewHit("找不到取消自动续费的入口在哪"));
  ok("ar.hit-4", ar.autorenewHit("开了个月卡结果被扣了年费的钱"));
  ok("ar.hit-5", ar.autorenewHit("莫名扣款，一查是订阅在续费"));
  ok("ar.hit-6", ar.autorenewHit("免密支付又被扣了，视频会员的"));
  ok("ar.hit-7", ar.autorenewHit("这个月年费又白扣了"));
  // 排除：解决态/需求中性/聊别人/语义杂
  ok("ar.no-1", !ar.autorenewHit("客服把当月扣的退回来了")); // 解决态
  ok("ar.no-2", !ar.autorenewHit("我把自动续费关掉了，安心了")); // 解决态
  ok("ar.no-3", !ar.autorenewHit("视频会员马上到期，该续费了")); // 续费是需求不是苦
  ok("ar.no-4", !ar.autorenewHit("他自动续费都忘了关好几次")); // 聊别人
  ok("ar.no-5", !ar.autorenewHit("工资被扣了绩效")); // 「扣」单字语义杂
  ok("ar.no-6", !ar.autorenewHit("我去那个UP主的页面订阅了一下")); // 「订阅」单字语义杂
  // 窗口计数
  eq("ar.count-2", ar.autorenewCount([mk("视频会员又自动续费了", now), mk("忘了关自动续费被扣了25", now - 1000)], now), 2);
  eq("ar.count-0", ar.autorenewCount([mk("我去UP主页面订阅了一下", now - 60000)], now), 0);
  // note 分级：1 次=接被扣的冤+实用止损招；≥2 次=递终点；0 次=空串
  ok("ar.note-1", ar.note([mk("视频会员又自动续费了", now)], now).startsWith("\n\n【他自动续费之苦】先接被扣的冤"));
  ok("ar.note-2", ar.note([mk("视频会员又自动续费了", now), mk("莫名扣款一查是订阅", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("ar.note-0", ar.note([mk("我去UP主页面订阅了一下", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf132 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ar-wire", cf132.indexOf("require(\"./autorenew\")") >= 0 && cf132.indexOf("autorenew.note(history, now0)") >= 0);
});

// ---- 22aa. taxi.js：她接他打车之苦（v1.133.0）----
asyncTests.push(async () => {
  const tx = require("../miniprogram/utils/taxi.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：打车服务语境各形态
  ok("tx.hit-1", tx.taxiHit("司机绕路，20分钟的路走成40分钟"));
  ok("tx.hit-2", tx.taxiHit("等车十分钟了车还在地图上画圈"));
  ok("tx.hit-3", tx.taxiHit("下雨天加价翻倍不坐也得坐"));
  ok("tx.hit-4", tx.taxiHit("拼车进了个满载的人贴人"));
  ok("tx.hit-5", tx.taxiHit("师傅开到一半取消订单又派个更远的"));
  ok("tx.hit-6", tx.taxiHit("被司机宰了，不打表看着给"));
  ok("tx.hit-7", tx.taxiHit("这单打车贵了一半，不知道绕哪去了"));
  // 排除：解决态/正面态/购车语境/公共交通/聊别人
  ok("tx.no-1", !tx.taxiHit("到了，司机人不错挺顺利")); // 解决态+正面
  ok("tx.no-2", !tx.taxiHit("我想买辆车代步")); // 购车语境
  ok("tx.no-3", !tx.taxiHit("地铁挤成相片")); // 公共交通归 commute
  ok("tx.no-4", !tx.taxiHit("她打车来接我了")); // 聊别人
  ok("tx.no-5", !tx.taxiHit("加价三千也没抢到票")); // 黄牛加价归 ticket 防撞
  ok("tx.no-6", !tx.taxiHit("下雨天在家画画")); // 「雨天」单字中性
  // 窗口计数
  eq("tx.count-2", tx.taxiCount([mk("司机绕路贵了一半", now), mk("等车十分钟还在画圈", now - 1000)], now), 2);
  eq("tx.count-0", tx.taxiCount([mk("打车去超市挺顺利", now - 60000)], now), 0);
  // note 分级：1 次=接绕路被宰的冤+实用止损招；≥2 次=递终点；0 次=空串
  ok("tx.note-1", tx.note([mk("司机绕路贵了一半", now)], now).startsWith("\n\n【他打车之苦】先接绕路被宰的冤"));
  ok("tx.note-2", tx.note([mk("司机绕路贵了一半", now), mk("等车十分钟还在画圈", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("tx.note-0", tx.note([mk("打车去超市挺顺利", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf133 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.tx-wire", cf133.indexOf("require(\"./taxi\")") >= 0 && cf133.indexOf("taxi.note(history, now0)") >= 0);
});

// ---- 22bb. photo.js：她接他拍照翻车之苦（v1.134.0）----
asyncTests.push(async () => {
  const ph = require("../miniprogram/utils/photo.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：拍照翻车各形态
  ok("ph.hit-1", ph.photoHit("拍了三十张全是糊的")); // 拍…糊（gap 8 内）
  ok("ph.hit-2", ph.photoHit("逆光拍的人黑成一片")); // 逆光裸收
  ok("ph.hit-3", ph.photoHit("这相机拍出来全是废片")); // 废片裸收
  ok("ph.hit-4", ph.photoHit("手抖拍虚了，焦都没对上")); // 手抖+拍虚
  ok("ph.hit-5", ph.photoHit("照片删不动，挑不出一张能发的")); // 照片+删不动+挑不出
  ok("ph.hit-6", ph.photoHit("拍不出一张能发的，白来一趟")); // 拍…不出
  ok("ph.hit-7", ph.photoHit("跑焦了，人像糊成一团")); // 跑焦裸收
  // 排除：解决态/正面态/聊别人/中性/语义杂
  ok("ph.no-1", !ph.photoHit("今天出片了，发朋友圈了")); // 解决态
  ok("ph.no-2", !ph.photoHit("修好了，精修挺好看")); // 解决态
  ok("ph.no-3", !ph.photoHit("她拍照好看，教教我")); // 聊别人
  ok("ph.no-4", !ph.photoHit("周末一起去拍照呀")); // 「拍照」单字中性
  ok("ph.no-5", !ph.photoHit("脑子糊了想不动了")); // 「糊」语义杂
  ok("ph.no-6", !ph.photoHit("别拿这事儿糊弄我")); // 糊弄防误杀
  ok("ph.no-7", !ph.photoHit("这条新闻被曝光了")); // 曝光=爆料语义不裸收
  // 窗口计数
  eq("ph.count-2", ph.photoCount([mk("拍的全是糊的", now), mk("逆光黑成一片", now - 1000)], now), 2);
  eq("ph.count-0", ph.photoCount([mk("一起拍照挺开心", now - 60000)], now), 0);
  // note 分级：1 次=接废片的冤+实用动作；≥2 次=递终点；0 次=空串
  ok("ph.note-1", ph.note([mk("拍的全是糊的", now)], now).startsWith("\n\n【他拍照之苦】先接废片的冤"));
  ok("ph.note-2", ph.note([mk("拍的全是糊的", now), mk("逆光黑成一片", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("ph.note-0", ph.note([mk("一起拍照挺开心", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf134 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ph-wire", cf134.indexOf("require(\"./photo\")") >= 0 && cf134.indexOf("photo.note(history, now0)") >= 0);
});

// ---- 22cc. bike.js：她接他共享单车之苦（v1.135.0）----
asyncTests.push(async () => {
  const bk = require("../miniprogram/utils/bike.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：共享单车服务语境各形态
  ok("bk.hit-1", bk.bikeHit("车还了，计费没关一直在跑")); // 计费+没关
  ok("bk.hit-2", bk.bikeHit("扫了三辆都是坏的，锁不上")); // 扫了三辆+锁不上
  ok("bk.hit-3", bk.bikeHit("找不到还车点，绕了半天")); // 找不到+还车点
  ok("bk.hit-4", bk.bikeHit("出了运营区，扣了调度费")); // 运营区+调度费
  ok("bk.hit-5", bk.bikeHit("单车忘还了，扣了十五")); // 忘还+单车…扣
  ok("bk.hit-6", bk.bikeHit("小蓝车扫不开，换一辆还是坏的")); // 扫不开
  ok("bk.hit-7", bk.bikeHit("共享单车又涨价，骑一趟比公交贵")); // 单车…涨
  // 排除：解决态/正面态/还款语境/聊别人/中性
  ok("bk.no-1", !bk.bikeHit("还完了，挺顺利到家")); // 解决态
  ok("bk.no-2", !bk.bikeHit("调度费退回来了")); // 解决态
  ok("bk.no-3", !bk.bikeHit("这个月花呗没还上")); // 还款语境归 tight/owe
  ok("bk.no-4", !bk.bikeHit("她骑车来接我了")); // 聊别人
  ok("bk.no-5", !bk.bikeHit("骑单车上班出了身汗挺舒服")); // 运动正面态
  ok("bk.no-6", !bk.bikeHit("地铁挤成相片")); // 公共交通归 commute
  ok("bk.no-7", !bk.bikeHit("周末想买辆自行车")); // 购车语境
  // 窗口计数
  eq("bk.count-2", bk.bikeCount([mk("计费没关一直在跑", now), mk("找不到还车点", now - 1000)], now), 2);
  eq("bk.count-0", bk.bikeCount([mk("骑单车挺舒服", now - 60000)], now), 0);
  // note 分级：1 次=接被扣的冤+实用止损招；≥2 次=递终点；0 次=空串
  ok("bk.note-1", bk.note([mk("计费没关一直在跑", now)], now).startsWith("\n\n【他单车之苦】先接被扣的冤"));
  ok("bk.note-2", bk.note([mk("计费没关一直在跑", now), mk("找不到还车点", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("bk.note-0", bk.note([mk("骑单车挺舒服", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf135 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.bk-wire", cf135.indexOf("require(\"./bike\")") >= 0 && cf135.indexOf("bike.note(history, now0)") >= 0);
});

// ---- 22dd. net.js：她接他断网卡顿之苦（v1.136.0）----
asyncTests.push(async () => {
  const nt = require("../miniprogram/utils/net.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：断网卡顿语境各形态
  ok("nt.hit-1", nt.netHit("家里Wi-Fi突然断了")); // Wi-Fi 裸收
  ok("nt.hit-2", nt.netHit("打游戏300延迟，一把没赢")); // 游戏+延迟
  ok("nt.hit-3", nt.netHit("视频通话卡成PPT，对不上口型")); // 视频+卡成
  ok("nt.hit-4", nt.netHit("下载一直转圈，半天不动")); // 下载+转圈
  ok("nt.hit-5", nt.netHit("流量又超了，扣了十五")); // 流量超
  ok("nt.hit-6", nt.netHit("光猫红灯闪了，网全断")); // 光猫裸收
  ok("nt.hit-7", nt.netHit("家里网太卡，视频都看不了")); // 网+太卡
  // 不命中：解决态/硬件名/聊别人/邻域
  ok("nt.no-1", !nt.netHit("网好了，重启路由器就好了")); // 解决态
  ok("nt.no-2", !nt.netHit("现在挺流畅的，一点不卡")); // 正面态
  ok("nt.no-3", !nt.netHit("她那边断网了，联系不上")); // 聊别人
  ok("nt.no-4", !nt.netHit("这个网卡怎么样")); // 网卡是硬件
  ok("nt.no-5", !nt.netHit("游戏又连跪了，心态崩了")); // 连跪归 lose，心态崩无网前缀
  ok("nt.no-6", !nt.netHit("地铁里信号不太好")); // 信号+差不绑（通勤语境）
  ok("nt.no-7", !nt.netHit("充完电满格了")); // 满格无信号前缀
  // 窗口计数
  eq("nt.count-2", nt.netCount([mk("家里Wi-Fi断了", now), mk("游戏300延迟", now - 1000)], now), 2);
  eq("nt.count-0", nt.netCount([mk("现在挺流畅的", now - 60000)], now), 0);
  // note 分级：1 次=接断网的冤+实用排查招；≥2 次=递终点；0 次=空串
  ok("nt.note-1", nt.note([mk("家里Wi-Fi断了", now)], now).startsWith("\n\n【他网之苦】先接断网的冤"));
  ok("nt.note-2", nt.note([mk("家里Wi-Fi断了", now), mk("游戏300延迟", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("nt.note-0", nt.note([mk("现在挺流畅的", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf136 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.nt-wire", cf136.indexOf("require(\"./net\")") >= 0 && cf136.indexOf("net.note(history, now0)") >= 0);
});

// ---- 22de. fix.js：她接他维修被宰之苦（v1.137.0）----
asyncTests.push(async () => {
  const fx = require("../miniprogram/utils/fix.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：维修被宰语境各形态
  ok("fx.hit-1", fx.fixHit("洗衣机坏了，一缸衣服还泡着")); // 家电+坏
  ok("fx.hit-2", fx.fixHit("热水器不制热了，冬天没法洗澡")); // 家电+不制热
  ok("fx.hit-3", fx.fixHit("维修报价六百，零件才八十")); // 维修+报价
  ok("fx.hit-4", fx.fixHit("师傅张口工费三百，比零件还贵")); // 工费裸收
  ok("fx.hit-5", fx.fixHit("售后来回踢皮球，没人管")); // 售后+踢皮球
  ok("fx.hit-6", fx.fixHit("空调维修被宰了，小零件收四百")); // 维修+被宰
  ok("fx.hit-7", fx.fixHit("洗碗机罢工三天，碗堆成山")); // 家电+罢工
  // 不命中：解决态/购买语境/聊别人/邻域
  ok("fx.no-1", !fx.fixHit("洗衣机修好了，终于能用了")); // 解决态
  ok("fx.no-2", !fx.fixHit("空调挺凉快，制冷很好")); // 正面态
  ok("fx.no-3", !fx.fixHit("新买的冰箱到了，以旧换新挺划算")); // 购买语境
  ok("fx.no-4", !fx.fixHit("热水器换新的了，热得快")); // 换新正面态
  ok("fx.no-5", !fx.fixHit("他说他家空调坏了半天")); // 聊别人
  ok("fx.no-6", !fx.fixHit("我去装修房子看了半天建材")); // 装修不领家电不收
  ok("fx.no-7", !fx.fixHit("上门取快递的到了，签收一下")); // 上门费≠上门
  // 窗口计数
  eq("fx.count-2", fx.fixCount([mk("洗衣机坏了", now), mk("维修报价六百", now - 1000)], now), 2);
  eq("fx.count-0", fx.fixCount([mk("洗衣机修好了", now - 60000)], now), 0);
  // note 分级：1 次=接被宰的冤+实用止损招；≥2 次=递终点；0 次=空串
  ok("fx.note-1", fx.note([mk("洗衣机坏了", now)], now).startsWith("\n\n【他修之苦】先接被宰的冤"));
  ok("fx.note-2", fx.note([mk("洗衣机坏了", now), mk("维修报价六百", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("fx.note-0", fx.note([mk("洗衣机修好了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf137 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.fx-wire", cf137.indexOf("require(\"./fix\")") >= 0 && cf137.indexOf("fix.note(history, now0)") >= 0);
});

// ---- 22df. job.js：她接他求职被拒之苦（v1.138.0）----
asyncTests.push(async () => {
  const jb = require("../miniprogram/utils/job.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：求职被拒语境各形态
  ok("jb.hit-1", jb.jobHit("简历投了二十家没一个回的")); // 简历+没一个回
  ok("jb.hit-2", jb.jobHit("面试又被刷了，二面挂了")); // 面试+挂了
  ok("jb.hit-3", jb.jobHit("投出去全石沉大海，连拒信都没有")); // 裸收
  ok("jb.hit-4", jb.jobHit("offer黄了，入职前一天人家毁约")); // offer+黄了
  ok("jb.hit-5", jb.jobHit("笔试没过，都没进面")); // 笔试+没过
  ok("jb.hit-6", jb.jobHit("投了三份已读不回")); // 投了+已读不回
  ok("jb.hit-7", jb.jobHit("终面被拒了，面了四轮")); // 面试+被拒
  // 不命中：解决态/等待期/裁员/聊别人/邻域
  ok("jb.no-1", !jb.jobHit("面试过了，等offer里")); // 解决态
  ok("jb.no-2", !jb.jobHit("拿到offer了，下月入职")); // 正面态
  ok("jb.no-3", !jb.jobHit("面试完了等通知，挺顺利的")); // 等待期归waiting
  ok("jb.no-4", !jb.jobHit("他被裁了，公司裁员整层都散了")); // 裁员排除
  ok("jb.no-5", !jb.jobHit("她说她面试过了，恭喜她")); // 聊别人
  ok("jb.no-6", !jb.jobHit("想辞职不想干了，跳槽得了")); // 辞职念头归quit
  ok("jb.no-7", !jb.jobHit("明天要面试，背背自我介绍")); // 备考过程归study
  // 窗口计数
  eq("jb.count-2", jb.jobCount([mk("二面挂了", now), mk("投了二十家没回", now - 1000)], now), 2);
  eq("jb.count-0", jb.jobCount([mk("面试过了等通知", now - 60000)], now), 0);
  // note 分级：1 次=接被拒的冤+实用止损招；≥2 次=递终点；0 次=空串
  ok("jb.note-1", jb.note([mk("二面挂了", now)], now).startsWith("\n\n【他求之苦】先接被拒的冤"));
  ok("jb.note-2", jb.note([mk("二面挂了", now), mk("投了没回", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("jb.note-0", jb.note([mk("面试过了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf138 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.jb-wire", cf138.indexOf("require(\"./job\")") >= 0 && cf138.indexOf("job.note(history, now0)") >= 0);
});

// ---- 22dg. pc.js：她接他电脑罢工之苦（v1.140.0 让路 wasted：只管机器趴窝账）----
asyncTests.push(async () => {
  const pc = require("../miniprogram/utils/pc.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：机器趴窝语境各形态（蓝屏/死机/闪退/没保存/文件丢已让路 wasted，见 22dh）
  ok("pc.hit-1", pc.pcHit("电脑卡死了，急死了")); // 电脑+卡死
  ok("pc.hit-2", pc.pcHit("笔记本开不了机了")); // 笔记本+开不了机
  ok("pc.hit-3", pc.pcHit("电脑崩了，重启也没用")); // 电脑+崩了
  ok("pc.hit-4", pc.pcHit("电脑跑不动了，开个网页都转圈")); // 电脑+跑不动
  ok("pc.hit-5", pc.pcHit("主机烧了")); // 主机+烧了
  ok("pc.hit-6", pc.pcHit("电脑太卡了，动不动就卡住")); // 电脑+太卡/卡住
  ok("pc.hit-7", pc.pcHit("台式机花屏了，上周才修过")); // 台式机+花屏
  // 不命中：解决态/购买语境/聊别人/邻域
  ok("pc.no-1", !pc.pcHit("电脑修好了，重启就好了")); // 解决态
  ok("pc.no-2", !pc.pcHit("新买的电脑到了，挺流畅")); // 购买语境
  ok("pc.no-3", !pc.pcHit("他电脑坏了送去修了")); // 聊别人
  ok("pc.no-4", !pc.pcHit("天黑了屋里黑屏一片没开灯")); // 黑屏不裸收
  ok("pc.no-5", !pc.pcHit("我没保存他微信")); // 没保存归wasted域
  ok("pc.no-6", !pc.pcHit("打游戏300延迟又掉线了")); // 游戏/延迟归net
  ok("pc.no-7", !pc.pcHit("洗衣机坏了衣服泡一缸")); // 家电归fix
  // 窗口计数
  eq("pc.count-2", pc.pcCount([mk("电脑卡死了", now), mk("电脑还是卡住了", now - 1000)], now), 2);
  eq("pc.count-0", pc.pcCount([mk("电脑修好了", now - 60000)], now), 0);
  // note 分级：1 次=接罢工的冤+实用止损招；≥2 次=递终点；0 次=空串
  ok("pc.note-1", pc.note([mk("电脑卡死了", now)], now).startsWith("\n\n【他电之苦】先接罢工的冤"));
  ok("pc.note-2", pc.note([mk("电脑卡死了", now), mk("电脑还是卡住了", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("pc.note-0", pc.note([mk("电脑修好了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf139 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.pc-wire", cf139.indexOf("require(\"./pc\")") >= 0 && cf139.indexOf("pc.note(history, now0)") >= 0);
});

// ---- 22dh. pc.js×wasted.js 让路边界（v1.140.0）：归零账归 wasted，机器趴窝账归 pc ----
asyncTests.push(async () => {
  const pc = require("../miniprogram/utils/pc.js");
  const wasted = require("../miniprogram/utils/wasted.js");
  // 让路：归零账语境 pc 不接、wasted 接（WASTED_RE 裸收蓝屏/死机/闪退/没保存/白干）
  ok("pc-yield.lanping", !pc.pcHit("电脑蓝屏了稿子没保存") && wasted.wastedHit("电脑蓝屏了稿子没保存"));
  ok("pc-yield.siji", !pc.pcHit("电脑死机了，鼠标都动不了") && wasted.wastedHit("电脑死机了，鼠标都动不了"));
  ok("pc-yield.baocun", !pc.pcHit("画了三小时没保存，电脑崩了") && wasted.wastedHit("画了三小时没保存，电脑崩了"));
  ok("pc-yield.shantui", !pc.pcHit("软件闪退又闪退") && wasted.wastedHit("软件闪退又闪退"));
  ok("pc-yield.baigan", !pc.pcHit("文档丢了白干一下午") && wasted.wastedHit("文档丢了白干一下午"));
  // 反向确认：wasted 不抢机器趴窝账（卡死/开不了机不在 WASTED_RE）
  ok("pc-yield.reverse", !wasted.wastedHit("电脑卡死了") && !wasted.wastedHit("笔记本开不了机了"));
  // 接线审计：让路成立=两边引擎都在 chatFlow 挂载
  const cf140 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.pc-yield-wire", cf140.indexOf("require(\"./wasted\")") >= 0 && cf140.indexOf("require(\"./pc\")") >= 0);
});

// ---- 22di. storage.js：她接他手机存储告急之苦（v1.141.0）----
asyncTests.push(async () => {
  const storage = require("../miniprogram/utils/storage.js");
  const photo = require("../miniprogram/utils/photo.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：存苦高置信词（裸收 + 领着主语）
  ok("storage.hit-1", storage.storageHit("手机内存满了，照片都没法拍了")); // 手机+内存+满
  ok("storage.hit-2", storage.storageHit("存储空间不足，App都装不下了")); // 裸收
  ok("storage.hit-2b", storage.storageHit("存储空间不足App装不下了")); // 装不下了不踩装下了排除
  ok("storage.hit-3", storage.storageHit("微信缓存几十个G清不掉")); // 缓存+清不掉
  ok("storage.hit-4", storage.storageHit("清了一遍缓存，过两天又满了")); // 徒劳打转（桥可跨逗号）
  ok("storage.hit-5", storage.storageHit("换个手机太麻烦了，数据怕丢")); // 换机迁移
  ok("storage.hit-6", storage.storageHit("手机空间不够了，微信都打不开")); // 手机+空间+不够
  ok("storage.hit-7", storage.storageHit("内存爆了，一直在转圈")); // 裸收
  // 不命中：解决态/购买语境/硬件语境/聊别人/邻域
  ok("storage.no-1", !storage.storageHit("缓存清完了，腾出20G")); // 解决态
  ok("storage.no-2", !storage.storageHit("买了新手机，内存大多了")); // 购买语境
  ok("storage.no-3", !storage.storageHit("想买个手机内存大点的")); // 想买
  ok("storage.no-4", !storage.storageHit("内存卡坏了照片读不出来")); // 内存卡硬件语境
  ok("storage.no-5", !storage.storageHit("我哥手机内存满了，让我帮他看看")); // 聊别人
  ok("storage.no-6", !storage.storageHit("手机屏幕摔碎了")); // 摔碎屏归phone
  ok("storage.no-7", !storage.storageHit("照片糊了删不动")); // 拍废的片子归photo
  // 让路交叉：photo 接拍废的片子、不抢存苦账（防双注入，教训同 v1.140 pc×wasted）
  ok("storage-yield.photo", photo.photoHit("照片糊了删不动") && !photo.photoHit("手机内存满了"));
  // 窗口计数
  eq("storage.count-2", storage.storageCount([mk("手机内存满了", now), mk("微信缓存还是清不掉", now - 1000)], now), 2);
  eq("storage.count-0", storage.storageCount([mk("缓存清完了", now - 60000)], now), 0);
  // note 分级：1 次=接删的肉疼+实用止损招；≥2 次=递终点；0 次=空串
  ok("storage.note-1", storage.note([mk("手机内存满了", now)], now).startsWith("\n\n【他存之苦】先接删的肉疼"));
  ok("storage.note-2", storage.note([mk("手机内存满了", now), mk("微信缓存还是清不掉", now - 1000)], now).indexOf("他连着在说") > 0);
  eq("storage.note-0", storage.note([mk("缓存清完了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf141 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.storage-wire", cf141.indexOf("require(\"./storage\")") >= 0 && cf141.indexOf("storage.note(history, now0)") >= 0);
});

// ---- 22dj. printer.js：她接他打印机罢工之苦（v1.142.0）----
asyncTests.push(async () => {
  const printer = require("../miniprogram/utils/printer.js");
  const pc = require("../miniprogram/utils/pc.js");
  const photo = require("../miniprogram/utils/photo.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：印苦高置信词（裸收 + 领着主语 + 打出来锚）
  ok("printer.hit-1", printer.printerHit("打印机又卡纸了")); // 打印机+卡
  ok("printer.hit-2", printer.printerHit("没墨了打出来全是白的")); // 裸收没墨
  ok("printer.hit-3", printer.printerHit("硒鼓用完了换一个两百多")); // 裸收硒鼓
  ok("printer.hit-4", printer.printerHit("打印机连不上电脑一直脱机")); // 连不上+裸收脱机
  ok("printer.hit-5", printer.printerHit("打出来全是歪的一道一道")); // 打出来锚（无打印二字）
  ok("printer.hit-6", printer.printerHit("打印稿颜色跟屏幕上差十万八千里全是色差")); // 裸收色差
  ok("printer.hit-7", printer.printerHit("加墨加一次五六十真坑")); // 裸收加墨
  ok("printer.hit-8", printer.printerHit("上周打印机卡纸害我交稿差点迟到")); // 过去时不排除（余威）
  // 不命中：解决态/购买语境/聊别人/中性提及/邻域
  ok("printer.no-1", !printer.printerHit("终于打好了不卡了")); // 解决态
  ok("printer.no-2", !printer.printerHit("修好了清晰多了")); // 解决态
  ok("printer.no-3", !printer.printerHit("换了新墨盒挺清楚的")); // 换墨盒+正面态
  ok("printer.no-4", !printer.printerHit("想买个打印机放家里")); // 购买语境
  ok("printer.no-5", !printer.printerHit("新打印机就是好使")); // 购买语境
  ok("printer.no-6", !printer.printerHit("我姐打印店里上班")); // 聊别人
  ok("printer.no-7", !printer.printerHit("公司打印机随便用")); // 中性提及（无苦态）
  ok("printer.no-8", !printer.printerHit("我把合同打印出来签了")); // 打印动作（无苦态）
  ok("printer.no-9", !printer.printerHit("Wi-Fi连不上了")); // 断网归net
  // 分工交叉：pc 管电脑趴窝不抢打印设备；photo 管拍废的片子不抢打印出来糊
  ok("printer-x.pc", pc.pcHit("电脑卡死了开不了机") && !pc.pcHit("打印机卡纸了"));
  ok("printer-x.photo", photo.photoHit("照片糊得删不动") && printer.printerHit("照片打印出来糊成一片"));
  // 窗口计数
  eq("printer.count-2", printer.printerCount([mk("打印机又卡纸了", now), mk("卡纸抽出来一半撕滚轮里了", now - 1000)], now), 2);
  eq("printer.count-0", printer.printerCount([mk("终于打好了", now - 60000)], now), 0);
  // note 分级：1 次=接专挑急时卡的烦+实用止损招；≥2 次=递终点；0 次=空串
  ok("printer.note-1", printer.note([mk("打印机卡纸了", now)], now).startsWith("\n\n【他印之苦】先接专挑急时卡的烦"));
  ok("printer.note-2", printer.note([mk("打印机又卡纸了", now), mk("越弄越糟", now - 1000)], now).indexOf("打印机救回来了跟我说一声") > 0);
  eq("printer.note-0", printer.note([mk("终于打好了", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf142 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.printer-wire", cf142.indexOf("require(\"./printer\")") >= 0 && cf142.indexOf("printer.note(history, now0)") >= 0);
});

// ---- 22dk. roommate.js：她接他室友合租之苦（v1.143.0）----
asyncTests.push(async () => {
  const roommate = require("../miniprogram/utils/roommate.js");
  const neighbor = require("../miniprogram/utils/neighbor.js");
  const vent = require("../miniprogram/utils/vent.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：合租苦高置信词（领主语 + 苦态链）
  ok("roommate.hit-1", roommate.roommateHit("我的室友又开始半夜打游戏外放了")); // 领主语+外放
  ok("roommate.hit-2", roommate.roommateHit("室友的垃圾堆了三天都不倒")); // 垃圾链
  ok("roommate.hit-3", roommate.roommateHit("合租真是太糟了天天抢厕所")); // 合租+糟
  ok("roommate.hit-4", roommate.roommateHit("室友把她男朋友带回来过夜")); // 带人回来
  ok("roommate.hit-5", roommate.roommateHit("室友把我冰箱里贴名字的酸奶吃了")); // 冰箱被吃
  ok("roommate.hit-6", roommate.roommateHit("跟室友抢厕所抢到迟到")); // 抢厕所
  ok("roommate.hit-7", roommate.roommateHit("室友在屋里抽烟满屋子味")); // 烟
  ok("roommate.hit-8", roommate.roommateHit("上周室友看剧外放吵得我没睡好")); // 过去时不排除（余威）
  // 不命中：正面态/解决态/离场态/否定态/聊别人/中性提及/邻域
  ok("roommate.no-1", !roommate.roommateHit("我室友人挺好的")); // 正面态
  ok("roommate.no-2", !roommate.roommateHit("遇到个神仙室友")); // 神仙=正面
  ok("roommate.no-3", !roommate.roommateHit("跟室友说好了轮流拖地")); // 解决态
  ok("roommate.no-4", !roommate.roommateHit("室友搬走了终于能自己住了")); // 离场态
  ok("roommate.no-5", !roommate.roommateHit("我室友不吵不闹很安静")); // 否定态
  ok("roommate.no-6", !roommate.roommateHit("我姐的室友人不错")); // 聊别人
  ok("roommate.no-7", !roommate.roommateHit("我室友是湖南人")); // 中性提及（无苦态）
  ok("roommate.no-8", !roommate.roommateHit("新室友帮了我不少忙")); // 帮了我=正面
  ok("roommate.no-9", !roommate.roommateHit("楼上装修电钻吵死了")); // 楼上归neighbor（不同屋檐）
  ok("roommate.no-10", !roommate.roommateHit("电脑又卡死了")); // 电脑归pc
  // 分工交叉：vent 管对人的当场火气（兼容双注入=帮腔+懂账不冲突）；neighbor 管不同屋檐不抢同屋
  ok("roommate-x.vent", roommate.roommateHit("室友外放我受不了了") && vent.ventHit("室友外放我受不了了"));
  ok("roommate-x.neighbor", neighbor.neighborHit("楼上装修电钻吵死了") && !roommate.roommateHit("楼上装修电钻吵死了"));
  // 窗口计数
  eq("roommate.count-2", roommate.roommateCount([mk("室友外放吵死了", now), mk("室友的垃圾也不倒", now - 1000)], now), 2);
  eq("roommate.count-0", roommate.roommateCount([mk("今天天气不错", now - 60000)], now), 0);
  // note 分级：1 次=接同屋檐的憋屈+实用止损招；≥2 次=递终点；0 次=空串
  ok("roommate.note-1", roommate.note([mk("室友半夜外放", now)], now).startsWith("\n\n【他室友之苦】先接同屋檐的憋屈"));
  ok("roommate.note-2", roommate.note([mk("室友外放吵死了", now), mk("室友的垃圾也不倒", now - 1000)], now).indexOf("这事了结了跟我说一声") > 0);
  eq("roommate.note-0", roommate.note([mk("今天天气不错", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf143 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.roommate-wire", cf143.indexOf("require(\"./roommate\")") >= 0 && cf143.indexOf("roommate.note(history, now0)") >= 0);
});

// ---- 22dl. pie.js：她接他领导画饼之苦（v1.144.0）----
asyncTests.push(async () => {
  const pie = require("../miniprogram/utils/pie.js");
  const vent = require("../miniprogram/utils/vent.js");
  const quit = require("../miniprogram/utils/quit.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：画饼苦高置信词（裸专词 / 领主语+饼态 / 落空链 / 承诺延期链）
  ok("pie.hit-1", pie.pieHit("领导又画饼了")); // 裸「画饼」
  ok("pie.hit-2", pie.pieHit("又画大饼，工资一分没动")); // 画大饼（前桥逗号在饼后不跨苦态桥，裸词兜住）
  ok("pie.hit-3", pie.pieHit("领导说好的涨薪到现在没动静")); // 领主语+涨薪没动静
  ok("pie.hit-4", pie.pieHit("说好年后调薪又没兑现")); // 承诺延期链（桥内禁逗号）
  ok("pie.hit-5", pie.pieHit("年终奖到现在没影")); // 落空链
  ok("pie.hit-6", pie.pieHit("老板说以后给期权")); // 期权饼
  ok("pie.hit-7", pie.pieHit("开大会讲愿景讲了俩小时")); // 讲愿景裸收
  ok("pie.hit-8", pie.pieHit("上周画的饼到现在还没影")); // 过去时不排除（余威）
  // 不命中：解决态/正面态/聊别人/中性提及/离场态/否定态/邻域
  ok("pie.no-1", !pie.pieHit("涨薪到账了，开心")); // 解决态
  ok("pie.no-2", !pie.pieHit("年终奖发下来了")); // 解决态
  ok("pie.no-3", !pie.pieHit("领导答应的年终奖真给了")); // 兑现=解决态
  ok("pie.no-4", !pie.pieHit("我们领导人不错，有活真给")); // 正面态
  ok("pie.no-5", !pie.pieHit("我哥他们老板画饼画得凶")); // 聊别人
  ok("pie.no-6", !pie.pieHit("今天领导找我谈话了")); // 中性提及（无苦态）
  ok("pie.no-7", !pie.pieHit("离职了，那饼再大也不用吃了")); // 离场态
  ok("pie.no-8", !pie.pieHit("领导这次没画饼，直接给了调薪单")); // 否定态
  ok("pie.no-9", !pie.pieHit("投了十份简历都石沉大海")); // 求职归job
  ok("pie.no-10", !pie.pieHit("等绩效结果呢，还没出")); // 等结果归waiting
  // 分工交叉：vent 管对人的当场火气（双注入=帮腔+懂账不冲突）；quit 管纯辞职（无饼态不抢）
  ok("pie-x.vent", pie.pieHit("领导画饼气死我了") && vent.ventHit("领导画饼气死我了"));
  ok("pie-x.quit", quit.quitHit("不想干了想辞职") && !pie.pieHit("不想干了想辞职"));
  // 窗口计数
  eq("pie.count-2", pie.pieCount([mk("领导又画饼了", now), mk("说好的涨薪没动静", now - 1000)], now), 2);
  eq("pie.count-0", pie.pieCount([mk("今天天气不错", now - 60000)], now), 0);
  // note 分级：1 次=接被吊着的憋屈+实用落纸招；≥2 次=递终点；0 次=空串
  ok("pie.note-1", pie.note([mk("领导又画饼了", now)], now).startsWith("\n\n【他画饼之苦】先接被吊着的憋屈"));
  ok("pie.note-2", pie.note([mk("领导又画饼了", now), mk("涨薪没动静", now - 1000)], now).indexOf("涨薪到账跟我说一声") > 0);
  eq("pie.note-0", pie.note([mk("今天天气不错", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf144 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.pie-wire", cf144.indexOf("require(\"./pie\")") >= 0 && cf144.indexOf("pie.note(history, now0)") >= 0);
});

// ---- 22dm. blame.js：她接他背锅之苦（v1.145.0）----
asyncTests.push(async () => {
  const blame = require("../miniprogram/utils/blame.js");
  const vent = require("../miniprogram/utils/vent.js");
  const selfmock = require("../miniprogram/utils/selfmock.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：背锅苦高置信词（裸专词 / 领主语+锅态 / 错账指向 / 倒装 / 锅不该 / 无辜声明）
  ok("blame.hit-1", blame.blameHit("领导又把锅甩给我了")); // 领主语+甩给我
  ok("blame.hit-2", blame.blameHit("这锅不该我背")); // 锅不该链
  ok("blame.hit-3", blame.blameHit("老板让我背锅，明明是同事的数据错了")); // 裸背锅+明明句
  ok("blame.hit-4", blame.blameHit("替别人背黑锅，太冤了")); // 裸黑锅+冤死链
  ok("blame.hit-5", blame.blameHit("项目出了问题全算我头上")); // 错账指向链
  ok("blame.hit-6", blame.blameHit("不是我的错，但他们都赖我")); // 无辜声明+赖我
  ok("blame.hit-7", blame.blameHit("组里就找我顶罪")); // 裸顶罪
  ok("blame.hit-8", blame.blameHit("上周甩给我的锅到现在还没消")); // 倒装链+过去时余威
  // 不命中：厨房语境/真自责/解决态/否定态/聊别人/自嘲/邻域
  ok("blame.no-1", !blame.blameHit("锅里炖着排骨呢")); // 锅=厨房（单字不裸收）
  ok("blame.no-2", !blame.blameHit("新买的炒锅到了")); // 厨房
  ok("blame.no-3", !blame.blameHit("是我自己的问题，怪不得别人")); // 真自责→selfmock
  ok("blame.no-4", !blame.blameHit("怪我咯，谁让我手滑")); // 自嘲→selfmock
  ok("blame.no-5", !blame.blameHit("锅已经甩回去了，说清了")); // 解决态
  ok("blame.no-6", !blame.blameHit("他们没让我背这个")); // 否定态（桥内禁「没」）
  ok("blame.no-7", !blame.blameHit("我爸替他领导背过黑锅")); // 聊别人
  ok("blame.no-8", !blame.blameHit("锅我认了，下次注意")); // 接受态
  ok("blame.no-9", !blame.blameHit("面试挂了好难受")); // 结果归setback
  ok("blame.no-10", !blame.blameHit("文件没保存全没了")); // 白干归wasted
  // 分工交叉：vent 管当场火气（双注入=帮腔+懂账不冲突）；selfmock 管自嘲（真自责不接锅）
  ok("blame-x.vent", blame.blameHit("锅甩给我气死我了") && vent.ventHit("锅甩给我气死我了"));
  ok("blame-x.selfmock", selfmock.selfmockHit ? selfmock.selfmockHit("怪我咯，谁让我手滑") && !blame.blameHit("怪我咯，谁让我手滑") : !blame.blameHit("怪我咯，谁让我手滑"));
  // 窗口计数
  eq("blame.count-2", blame.blameCount([mk("领导又把锅甩给我了", now), mk("这锅不该我背", now - 1000)], now), 2);
  eq("blame.count-0", blame.blameCount([mk("今天天气不错", now - 60000)], now), 0);
  // note 分级：1 次=接被冤的委屈+实用摆平招；≥2 次=递终点；0 次=空串
  ok("blame.note-1", blame.note([mk("领导又把锅甩给我了", now)], now).startsWith("\n\n【他背锅之苦】先接被冤的委屈"));
  ok("blame.note-2", blame.note([mk("领导又把锅甩给我了", now), mk("这锅不该我背", now - 1000)], now).indexOf("这锅到底算谁的") > 0);
  eq("blame.note-0", blame.note([mk("今天天气不错", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf145 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.blame-wire", cf145.indexOf("require(\"./blame\")") >= 0 && cf145.indexOf("blame.note(history, now0)") >= 0);
});

// ---- 22do. redo.js：她接他毙稿重做之苦（v1.146.0）----
asyncTests.push(async () => {
  const redo = require("../miniprogram/utils/redo.js");
  const wasted = require("../miniprogram/utils/wasted.js");
  const setback = require("../miniprogram/utils/setback.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：毙稿苦高置信词（裸被动毙/打回 + 领主语毙态 + 宾语不行链 + 版本循环 + 第几）
  ok("redo.hit-1", redo.redoHit("方案又被毙了")); // 裸被毙
  ok("redo.hit-2", redo.redoHit("领导看了半天说没感觉")); // 领主语+没感觉（玄学判定）
  ok("redo.hit-3", redo.redoHit("客户说差点意思")); // 领主语+差点意思
  ok("redo.hit-4", redo.redoHit("改到第八版了")); // 版本循环链
  ok("redo.hit-5", redo.redoHit("方案被打回重改")); // 裸打回
  ok("redo.hit-6", redo.redoHit("需求又被推翻了")); // 宾语链+推翻
  ok("redo.hit-7", redo.redoHit("总监让我重画")); // 领主语+让我重
  ok("redo.hit-8", redo.redoHit("这都第几版了")); // 第几链
  // 不命中：romance/setback 让路/wasted/解决态/游戏/聊别人/否定态/真自责
  ok("redo.no-1", !redo.redoHit("表白被拒了，好难受")); // romance→setback
  ok("redo.no-2", !redo.redoHit("面试被毙了")); // 面试毙→setback 域让路
  ok("redo.no-3", !redo.redoHit("她说对我没感觉")); // romance（她不在领主语）
  ok("redo.no-4", !redo.redoHit("文件没保存全没了")); // wasted 域
  ok("redo.no-5", !redo.redoHit("重做完了，这回过了")); // 解决态
  ok("redo.no-6", !redo.redoHit("游戏里这局重来")); // 游戏语境
  ok("redo.no-7", !redo.redoHit("读了三遍才看懂")); // 版本链只认改做画写弄
  ok("redo.no-8", !redo.redoHit("我同事的方案被毙了")); // 聊别人
  ok("redo.no-9", !redo.redoHit("领导没让我重做，让我先歇会")); // 否定态
  ok("redo.no-10", !redo.redoHit("是我自己的问题，没做好")); // 真自责→selfmock
  // 分工交叉：wasted 管心血归零（「被毙了重写」双注入不冲突）；setback 管结果落地（面试毙让路）
  ok("redo-x.wasted", redo.redoHit("方案被毙了重写吧") && wasted.wastedHit("方案被毙了重写吧"));
  ok("redo-x.setback", !redo.redoHit("面试被毙了") && setback.setbackHit ? setback.setbackHit("面试没过") : !redo.redoHit("面试被毙了"));
  // 窗口计数
  eq("redo.count-2", redo.redoCount([mk("方案又被毙了", now), mk("改到第八版了", now - 1000)], now), 2);
  eq("redo.count-0", redo.redoCount([mk("今天天气不错", now - 60000)], now), 0);
  // note 分级：1 次=接被毙的憋屈+实用逼问招；≥2 次=递终点；0 次=空串
  ok("redo.note-1", redo.note([mk("方案又被毙了", now)], now).startsWith("\n\n【他毙稿重做之苦】先接被毙的憋屈"));
  ok("redo.note-2", redo.note([mk("方案又被毙了", now), mk("这都第几版了", now - 1000)], now).indexOf("这版到底定不定得下来") > 0);
  eq("redo.note-0", redo.note([mk("今天天气不错", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf146 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.redo-wire", cf146.indexOf("require(\"./redo\")") >= 0 && cf146.indexOf("redo.note(history, now0)") >= 0);
});

// ---- 22pl. plant.js：她接他养绿植之苦（v1.147.0）----
asyncTests.push(async () => {
  const plant = require("../miniprogram/utils/plant.js");
  const setback = require("../miniprogram/utils/setback.js");
  const pet = require("../miniprogram/utils/pet.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：绿植苦高置信词（专名苦态桥 + 叶子链 + 多肉黑话 + 浇水/忘浇 + 死亡链 + 阳台桥）
  ok("plant.hit-1", plant.plantHit("绿萝死了")); // 专名+死
  ok("plant.hit-2", plant.plantHit("我家绿萝又黄了两片叶子")); // 专名桥+黄
  ok("plant.hit-3", plant.plantHit("多肉化水了")); // 多肉黑话裸收
  ok("plant.hit-4", plant.plantHit("浇水浇多了烂根")); // 浇水链+烂根
  ok("plant.hit-5", plant.plantHit("出差回来忘了浇水全枯了")); // 忘浇链
  ok("plant.hit-6", plant.plantHit("养死了第三盆了")); // 死亡链
  ok("plant.hit-7", plant.plantHit("阳台的花全蔫了")); // 阳台桥+蔫
  ok("plant.hit-8", plant.plantHit("叶子黄了快掉光")); // 叶子链
  // 不命中：喜态/中立态/pet 让路/聊别人/秋天语境/头发/无苦态
  ok("plant.no-1", !plant.plantHit("绿萝发新芽了")); // 喜态
  ok("plant.no-2", !plant.plantHit("绿萝救活了")); // 救活态
  ok("plant.no-3", !plant.plantHit("想养盆绿萝")); // 还没养无苦
  ok("plant.no-4", !plant.plantHit("它蔫了不吃东西")); // pet 域（蔫不裸收）
  ok("plant.no-5", !plant.plantHit("鱼死了")); // 宠物→pet 域
  ok("plant.no-6", !plant.plantHit("我同事的绿萝养死了")); // 聊别人
  ok("plant.no-7", !plant.plantHit("秋天到了叶子黄了")); // 秋天语境
  ok("plant.no-8", !plant.plantHit("头发枯了毛躁")); // 发质不是植物
  ok("plant.no-9", !plant.plantHit("绿萝怎么养")); // 求教程无苦态
  ok("plant.no-10", !plant.plantHit("买盆绿萝真好看")); // 夸赞喜态
  // 分工交叉：setback「黄了」双命中（既成事实子串，v1.42 模糊带先例）；pet 分工边界
  ok("plant-x.setback", plant.plantHit("绿萝叶子黄了") && setback.setbackHit("绿萝叶子黄了")); // 双注入不冲突
  ok("plant-x.pet", !plant.plantHit("它蔫了不吃东西") && pet.petHit("它蔫了不吃东西")); // pet 地盘
  // 窗口计数
  eq("plant.count-2", plant.plantCount([mk("绿萝死了", now), mk("叶子黄了快掉光", now - 1000)], now), 2);
  eq("plant.count-0", plant.plantCount([mk("今天天气不错", now - 60000)], now), 0);
  // note 分级：1 次=接心疼+实用停水招；≥2 次=递终点；0 次=空串
  ok("plant.note-1", plant.note([mk("绿萝死了", now)], now).startsWith("\n\n【他养绿植之苦】先接心疼"));
  ok("plant.note-2", plant.note([mk("绿萝死了", now), mk("养死了第三盆了", now - 1000)], now).indexOf("我陪你盯着") > 0);
  eq("plant.note-0", plant.note([mk("今天天气不错", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf147 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.plant-wire", cf147.indexOf("require(\"./plant\")") >= 0 && cf147.indexOf("plant.note(history, now0)") >= 0);
});

// ---- 22ev. ev.js：她接他电动车之苦（v1.148.0）----
asyncTests.push(async () => {
  const ev = require("../miniprogram/utils/ev.js");
  const charging = require("../miniprogram/utils/charging.js");
  const bike = require("../miniprogram/utils/bike.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：电动车苦高置信词（专名苦态桥 + 电瓶链 + 胎链 + 半路没电 + 被偷 + 充电桩 + 扎钉余威）
  ok("ev.hit-1", ev.evHit("电动车没电了")); // 专名+没电
  ok("ev.hit-2", ev.evHit("我的电动车又坏了")); // 专名桥+坏
  ok("ev.hit-3", ev.evHit("电瓶鼓包了")); // 电瓶链+鼓包
  ok("ev.hit-4", ev.evHit("车胎破了")); // 胎链+破
  ok("ev.hit-5", ev.evHit("半路没电推了两公里")); // 半路没电裸收
  ok("ev.hit-6", ev.evHit("电瓶被偷了")); // 被偷裸收（语义极专）
  ok("ev.hit-7", ev.evHit("楼下充电桩全被占了")); // 充电桩链
  ok("ev.hit-8", ev.evHit("上个月扎了钉子补了三十块")); // 扎钉链+过去时余威
  // 不命中：喜态/解决态/无苦/四轮/bike 地盘/charging 地盘/rain 地盘/聊别人/slip 地盘/新车
  ok("ev.no-1", !ev.evHit("电动车修好了")); // 解决态
  ok("ev.no-2", !ev.evHit("想买辆电动车")); // 还没苦无苦
  ok("ev.no-3", !ev.evHit("电动车哪个牌子好")); // 求推荐无苦
  ok("ev.no-4", !ev.evHit("开车加油太贵了")); // 四轮语境
  ok("ev.no-5", !ev.evHit("共享单车扫不开码")); // bike 地盘
  ok("ev.no-6", !ev.evHit("手机充不进电了")); // charging 地盘
  ok("ev.no-7", !ev.evHit("电动车淋雨了")); // rain 地盘
  ok("ev.no-8", !ev.evHit("我同事的电动车被偷了")); // 聊别人
  ok("ev.no-9", !ev.evHit("骑电动车打滑差点摔")); // slip 地盘（打滑|摔不收）
  ok("ev.no-10", !ev.evHit("新买的电动车真快")); // 新车喜态
  // 分工交叉：charging/bike 并存不冲突（各自词面零撞）；ev 与 bike 让路边界
  ok("ev-x.charging", ev.evHit("电瓶车没电了") && charging.chargingHit("手机充不进电了")); // 两域并存
  ok("ev-x.bike", !ev.evHit("哈啰单车调度费好贵") && bike.bikeHit("哈啰单车调度费好贵")); // bike 地盘让路
  // 窗口计数
  eq("ev.count-2", ev.evCount([mk("电动车没电了", now), mk("电瓶还鼓包了", now - 1000)], now), 2);
  eq("ev.count-0", ev.evCount([mk("今天天气不错", now - 60000)], now), 0);
  // note 分级：1 次=接车瘫日程乱+实用修车摊招；≥2 次=递终点；0 次=空串
  ok("ev.note-1", ev.note([mk("电动车没电了", now)], now).startsWith("\n\n【他电动车之苦】先接车瘫日程乱"));
  ok("ev.note-2", ev.note([mk("电动车没电了", now), mk("电瓶还鼓包了", now - 1000)], now).indexOf("我陪你等它满电") > 0);
  eq("ev.note-0", ev.note([mk("今天天气不错", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf148 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.ev-wire", cf148.indexOf("require(\"./ev\")") >= 0 && cf148.indexOf("ev.note(history, now0)") >= 0);
});

// ---- 22ck. cook.js：她接他做饭翻车之苦（v1.149.0）----
asyncTests.push(async () => {
  const cook = require("../miniprogram/utils/cook.js");
  const badmeal = require("../miniprogram/utils/badmeal.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：做饭翻车高置信词（动词糊链 + 咸淡链 + 盐链 + 油溅 + 翻车链 + 余威）
  ok("cook.hit-1", cook.cookHit("菜炒糊了")); // 动词糊链
  ok("cook.hit-2", cook.cookHit("汤炖咸了")); // 咸淡链+咸了（带食物宾语）
  ok("cook.hit-3", cook.cookHit("盐放多了")); // 盐链
  ok("cook.hit-4", cook.cookHit("做饭翻车了")); // 翻车链
  ok("cook.hit-5", cook.cookHit("我就是黑暗料理界新星")); // 黑暗料理裸收（语义极专）
  ok("cook.hit-6", cook.cookHit("被油溅了一身")); // 油溅链
  ok("cook.hit-7", cook.cookHit("锅底烧焦了")); // 烧焦裸收
  ok("cook.hit-8", cook.cookHit("上个月煮糊的那锅粥我到现在还惦记")); // 过去时余威
  // 不命中：喜态/无苦/injury 地盘/聊别人/方案语境/感情淡
  ok("cook.no-1", !cook.cookHit("第一次做红烧肉很成功")); // 喜态
  ok("cook.no-2", !cook.cookHit("这菜真香")); // 夸赞
  ok("cook.no-3", !cook.cookHit("想学做饭")); // 还没做无苦
  ok("cook.no-4", !cook.cookHit("红烧肉怎么做")); // 求教程无苦
  ok("cook.no-5", !cook.cookHit("切菜切到手了")); // injury 地盘（切到手）
  ok("cook.no-6", !cook.cookHit("被开水烫了")); // injury 地盘（烫字整体让路）
  ok("cook.no-7", !cook.cookHit("我妈妈炒糊了")); // 聊别人（妈妈叠字白名单）
  ok("cook.no-8", !cook.cookHit("她说她炖汤翻车了")); // 聊别人（她+动词）
  ok("cook.no-9", !cook.cookHit("方案做砸了")); // 做砸不裸收防项目语境
  ok("cook.no-10", !cook.cookHit("感情太淡了")); // 太淡不裸收（咸淡链要食物宾语）
  // 分工交叉：badmeal 并存零撞（难吃|夹生归 badmeal，糊|咸|翻车归 cook）；脏话前缀防误杀
  ok("cook-x.badmeal", cook.cookHit("粥煮糊了") && badmeal.badmealHit("外卖吃出头发")); // 两域并存
  ok("cook-x.profanity", cook.cookHit("我他妈煮糊了")); // 他妈≠我妈——他/她链排除中间「妈」
  // 窗口计数
  eq("cook.count-2", cook.cookCount([mk("菜炒糊了", now), mk("汤炖咸了", now - 1000)], now), 2);
  eq("cook.count-0", cook.cookCount([mk("今天天气不错", now - 60000)], now), 0);
  // note 分级：1 次=接这顿废了+实用救锅招；≥2 次=递终点；0 次=空串
  ok("cook.note-1", cook.note([mk("菜炒糊了", now)], now).startsWith("\n\n【他做饭翻车之苦】先接这顿废了的狼狈"));
  ok("cook.note-2", cook.note([mk("菜炒糊了", now), mk("盐放多了", now - 1000)], now).indexOf("我云监工") > 0);
  eq("cook.note-0", cook.note([mk("今天天气不错", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf149 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.cook-wire", cf149.indexOf("require(\"./cook\")") >= 0 && cf149.indexOf("cook.note(history, now0)") >= 0);
});

// ---- 22li. license.js：她接他驾考挂科之苦（v1.150.0）----
asyncTests.push(async () => {
  const license = require("../miniprogram/utils/license.js");
  const setback = require("../miniprogram/utils/setback.js");
  const study = require("../miniprogram/utils/study.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：驾考苦高置信词（挂科/补考裸收 + 专名苦态桥 + 动作链 + 教练链 + 余威）
  ok("license.hit-1", license.licenseHit("科二挂科了")); // 挂科裸收（study/setback 都不收「挂科」二字）
  ok("license.hit-2", license.licenseHit("补考费三百八又没了")); // 补考裸收（全家零撞）
  ok("license.hit-3", license.licenseHit("科二挂了")); // 专名+苦态桥
  ok("license.hit-4", license.licenseHit("驾照没考过")); // 专名桥没考过
  ok("license.hit-5", license.licenseHit("倒库又压线了")); // 动作链（倒库裸收）
  ok("license.hit-6", license.licenseHit("起步就熄火")); // 熄火裸收（语义极专）
  ok("license.hit-7", license.licenseHit("教练又骂我了")); // 教练链（fitness 健身教练零撞）
  ok("license.hit-8", license.licenseHit("去年科二挂的那次想起来还堵")); // 过去时余威
  // 不命中：喜态/无苦/聊别人/study 地盘/setback 地盘/不收词面
  ok("license.no-1", !license.licenseHit("科二过了")); // 喜态
  ok("license.no-2", !license.licenseHit("驾照拿到手了")); // 喜态（到手）
  ok("license.no-3", !license.licenseHit("科三一把过")); // 喜态（一把过）
  ok("license.no-4", !license.licenseHit("想考驾照")); // 还没考无苦
  ok("license.no-5", !license.licenseHit("约了下周科二考试")); // 约考无苦
  ok("license.no-6", !license.licenseHit("我哥科二挂了")); // 聊别人（叠字白名单）
  ok("license.no-7", !license.licenseHit("她说她补考又挂了")); // 聊别人（她+链）
  ok("license.no-8", !license.licenseHit("今天练科二")); // 纯进行时无苦归 study
  ok("license.no-9", !license.licenseHit("面试挂了")); // 无驾考词面，纯 setback 地盘
  ok("license.no-10", !license.licenseHit("驾照被吊销了")); // 吊销词面不收（宁漏勿滥）
  // 分工交叉：setback/study 并存双注（同 plant×setback 先例）；脏话前缀防误杀
  ok("license-x.setback", license.licenseHit("科二挂了") && setback.setbackHit("科二挂了")); // 双注：setback 心疼结果+license 接账理
  ok("license-x.study", license.licenseHit("科二挂了") && study.studyHit("科二挂了")); // study 裸收科二并存零冲突
  // 窗口计数
  eq("license.count-2", license.licenseCount([mk("科二挂了", now), mk("教练骂我", now - 1000)], now), 2);
  eq("license.count-0", license.licenseCount([mk("今天天气不错", now - 60000)], now), 0);
  // note 分级：1 次=接挂了的懵+她科二挂过的台阶+实用点位招+接补考的悬；≥2 次=递终点；0 次=空串
  ok("license.note-1", license.note([mk("科二挂了", now)], now).startsWith("\n\n【他驾考挂科之苦】先接挂了的懵"));
  ok("license.note-2", license.note([mk("科二挂了", now), mk("倒库压线", now - 1000)], now).indexOf("第一个副驾留给我") > 0);
  eq("license.note-0", license.note([mk("今天天气不错", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf150 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.license-wire", cf150.indexOf("require(\"./license\")") >= 0 && cf150.indexOf("license.note(history, now0)") >= 0);
});

// ---- 22gm. giftmoney.js：她接他人情份子钱之苦（v1.151.0）----
asyncTests.push(async () => {
  const giftmoney = require("../miniprogram/utils/giftmoney.js");
  const tight = require("../miniprogram/utils/tight.js");
  const owe = require("../miniprogram/utils/owe.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：人情份子钱高置信词（随礼/份子/请帖/喜酒/礼金/人情债/红色炸弹裸收 + 婚礼账桥 + 请帖桥 + 随了钱桥 + 人情桥 + 余威）
  ok("giftmoney.hit-1", giftmoney.giftmoneyHit("随礼随到心都凉了")); // 随礼裸收（全家零撞）
  ok("giftmoney.hit-2", giftmoney.giftmoneyHit("这个月份子钱八百没了")); // 份子裸收
  ok("giftmoney.hit-3", giftmoney.giftmoneyHit("又收到请帖了")); // 请帖裸收
  ok("giftmoney.hit-4", giftmoney.giftmoneyHit("下周去喝喜酒")); // 喜酒裸收（banquet 零撞）
  ok("giftmoney.hit-5", giftmoney.giftmoneyHit("人情债这辈子都还不完")); // 人情债裸收
  ok("giftmoney.hit-6", giftmoney.giftmoneyHit("群里又蹦一个红色炸弹")); // 红色炸弹裸收（语义极专）
  ok("giftmoney.hit-7", giftmoney.giftmoneyHit("同事结婚随了八百")); // 婚礼账桥
  ok("giftmoney.hit-8", giftmoney.giftmoneyHit("他婚礼又要包红包肉疼")); // 婚礼账桥肉疼
  ok("giftmoney.hit-9", giftmoney.giftmoneyHit("上周随了两千")); // 随了钱桥
  ok("giftmoney.hit-10", giftmoney.giftmoneyHit("人情随不完快被吃穷了")); // 人情桥
  ok("giftmoney.hit-11", giftmoney.giftmoneyHit("去年随的那两千想起来还肉疼")); // 过去时不排除（余威，同 nap 先例）
  ok("giftmoney.hit-12", giftmoney.giftmoneyHit("礼金还没凑够")); // 礼金裸收
  // 不命中：喜态（他自己的大喜事）/聊别人/娱乐/借还让路/纯聊
  ok("giftmoney.no-1", !giftmoney.giftmoneyHit("我要结婚了！")); // 喜态（他自己的大喜事绝不接成苦，同 sick 好多了排除）
  ok("giftmoney.no-2", !giftmoney.giftmoneyHit("我们下个月领证")); // 喜态
  ok("giftmoney.no-3", !giftmoney.giftmoneyHit("她订婚了真开心")); // 喜态
  ok("giftmoney.no-4", !giftmoney.giftmoneyHit("我哥结婚我随了两千")); // 聊别人叠字（同全家先例）
  ok("giftmoney.no-5", !giftmoney.giftmoneyHit("他随礼随了两千")); // 聊别人他
  ok("giftmoney.no-6", !giftmoney.giftmoneyHit("她收到请帖去了")); // 聊别人她
  ok("giftmoney.no-7", !giftmoney.giftmoneyHit("群里抢红包抢了五十")); // 抢红包娱乐非人情苦
  ok("giftmoney.no-8", !giftmoney.giftmoneyHit("借出去的钱还没还")); // 借还地盘 owe 让路
  ok("giftmoney.no-9", !giftmoney.giftmoneyHit("婚礼现场布置得好漂亮")); // 纯婚礼聊不裸收
  ok("giftmoney.no-10", !giftmoney.giftmoneyHit("买完游戏机彻底吃土了")); // 纯吃土归 tight（无人情词面）
  ok("giftmoney.no-11", !giftmoney.giftmoneyHit("过年发红包真热闹")); // 过年红包非本域
  // 分工：tight 双注并存（随礼随到吃土=人情账+钱包紧语义互补，同 plant×setback 双注先例）；owe 纯借让路；借钱随礼语境仍收
  ok("giftmoney.x-tight", giftmoney.giftmoneyHit("随礼随到吃土了") && tight.tightHit("随礼随到吃土了")); // 双注并存
  ok("giftmoney.x-owe", !giftmoney.giftmoneyHit("借了他八百还没还") && owe.oweHit("借了他八百还没还")); // 借字全让路 owe
  ok("giftmoney.x-owe-gift", giftmoney.giftmoneyHit("借钱也要把这份随礼凑上")); // 借是手段随是苦，仍收
  // 窗口计数：3 条/12h
  eq("giftmoney.count-2", giftmoney.giftmoneyCount([mk("又收到请帖了", now), mk("份子钱八百", now - 1000)], now), 2);
  eq("giftmoney.count-0", giftmoney.giftmoneyCount([mk("今天天气不错", now - 60000)], now), 0);
  // note 分级：1 次=接账单狼狈+债务哲学账理+伴娘难友桥+接吃席小乐趣；≥2 次=递终点；0 次=空串
  ok("giftmoney.note-1", giftmoney.note([mk("又收到请帖了", now)], now).indexOf("债务条") > 0);
  ok("giftmoney.note-2", giftmoney.note([mk("收到请帖", now), mk("婚礼随了八百", now - 1000)], now).indexOf("把钱包补回来") > 0);
  eq("giftmoney.note-0", giftmoney.note([mk("今天天气不错", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf151 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.giftmoney-wire", cf151.indexOf("require(\"./giftmoney\")") >= 0 && cf151.indexOf("giftmoney.note(history, now0)") >= 0);
});

// ---- 22ps. petstay.js：她接他宠物寄养分离之苦（v1.152.0）----
asyncTests.push(async () => {
  const petstay = require("../miniprogram/utils/petstay.js");
  const pet = require("../miniprogram/utils/pet.js");
  const now = Date.now();
  const mk = (t, ts) => ({ role: "user", content: t, ts });
  // 命中：寄养/应激/托运裸收（全家零撞）+ 猫狗它桥 + 接回桥 + 余威
  ok("petstay.hit-1", petstay.petstayHit("把猫送去寄养了")); // 寄养裸收
  ok("petstay.hit-2", petstay.petstayHit("寄养一天八十比猫粮还贵")); // 寄养费裸收
  ok("petstay.hit-3", petstay.petstayHit("接回来应激得厉害")); // 应激裸收
  ok("petstay.hit-4", petstay.petstayHit("宠物托运折腾了一整天")); // 托运裸收
  ok("petstay.hit-5", petstay.petstayHit("猫住院了三天")); // 猫桥住院（人看病归 sick）
  ok("petstay.hit-6", petstay.petstayHit("接回来它爱答不理")); // 它桥爱答不理
  ok("petstay.hit-7", petstay.petstayHit("明天去接猫回家")); // 接回桥
  ok("petstay.hit-8", petstay.petstayHit("猫寄养回来绝食了")); // 猫桥绝食
  ok("petstay.hit-9", petstay.petstayHit("它一直躲在床底不出来")); // 它桥躲床底
  ok("petstay.hit-10", petstay.petstayHit("上次寄养它瘦了一圈想起来还心疼")); // 过去时不排除（余威，同 nap 先例）
  ok("petstay.hit-11", petstay.petstayHit("毛孩子寄养三天我不放心")); // 毛孩子桥
  ok("petstay.hit-12", petstay.petstayHit("狗接回来认生得不行")); // 狗桥认生
  // 不命中：喜态/非宠物托运寄存/聊别人/纯日常归 pet/人出差
  ok("petstay.no-1", !petstay.petstayHit("接回来了！")); // 喜态（正向恢复，同 sick 好多了排除）
  ok("petstay.no-2", !petstay.petstayHit("猫到家了开始撒欢")); // 喜态
  ok("petstay.no-3", !petstay.petstayHit("行李托运超重要交钱")); // 行李托运非宠物场景
  ok("petstay.no-4", !petstay.petstayHit("高铁站寄存了行李")); // 行李寄存（寄存不裸收）
  ok("petstay.no-5", !petstay.petstayHit("我哥把他家猫送去寄养")); // 聊别人叠字（同全家先例）
  ok("petstay.no-6", !petstay.petstayHit("他出差把狗寄养了")); // 聊别人他
  ok("petstay.no-7", !petstay.petstayHit("她寄养了两只猫")); // 聊别人她
  ok("petstay.no-8", !petstay.petstayHit("猫又拆家了")); // 纯日常归 pet
  ok("petstay.no-9", !petstay.petstayHit("这个月都在出差")); // 人出差无宠物词面
  ok("petstay.no-10", !petstay.petstayHit("买了一袋新猫粮")); // 猫粮购买非分离苦
  ok("petstay.no-11", !petstay.petstayHit("它半夜跑酷")); // 纯它闹腾归 pet
  // 分工：pet 双注并存（寄养回来猫拆家=分离语境+日常闹腾，同 plant×setback 先例）；pet 不理我让路；纯病态让路
  ok("petstay.x-pet-both", petstay.petstayHit("寄养回来猫拆家") && pet.petHit("寄养回来猫拆家")); // 双注并存
  ok("petstay.x-pet-yield", petstay.petstayHit("猫寄养三天回来不理我") && !pet.petHit("猫寄养三天回来不理我")); // pet NOT_RE 亲口排除不理我
  ok("petstay.x-pet-sick", !petstay.petstayHit("猫不吃东西蔫蔫的") && pet.petHit("猫不吃东西蔫蔫的")); // 纯病态归 pet
  // 窗口计数：3 条/12h
  eq("petstay.count-2", petstay.petstayCount([mk("又寄养了", now), mk("应激得厉害", now - 1000)], now), 2);
  eq("petstay.count-0", petstay.petstayCount([mk("今天天气不错", now - 60000)], now), 0);
  // note 分级：1 次=接牵挂狼狈+蛋黄软肋桥+旧衣服实用招；≥2 次=递终点；0 次=空串
  ok("petstay.note-1", petstay.note([mk("把猫寄养了", now)], now).indexOf("旧衣服") > 0);
  ok("petstay.note-2", petstay.note([mk("送去寄养", now), mk("应激不吃", now - 1000)], now).indexOf("你的味道") > 0);
  eq("petstay.note-0", petstay.note([mk("今天天气不错", now - 60000)], now), "");
  // 接线审计：buildPayload 注入软提示（纯软提示无硬门控）
  const cf152 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.petstay-wire", cf152.indexOf("require(\"./petstay\")") >= 0 && cf152.indexOf("petstay.note(history, now0)") >= 0);
});
(function testGeo() {
  const geo = require("../miniprogram/utils/geo");
  const now = new Date("2026-11-25T21:00:00").getTime();
  const D = 24 * 3600 * 1000;

  // 钳制：mode 白名单、traveling 无行程回落 settled、place 白名单、城市截断去空白、wishes 过滤
  const n1 = geo.normalizeGeo({ herCity: "  成都 ", mode: "traveling", place: "太空", trip: null, wishes: ["", "想去看海", 123] }, now);
  eq("geo.norm-mode", n1.mode, "settled");
  eq("geo.norm-place", n1.place, "家");
  eq("geo.norm-city", n1.herCity, "成都");
  eq("geo.norm-wishes", n1.wishes, ["想去看海"]);
  const n2 = geo.normalizeGeo({ herCity: "一个很长很长的城市名字超限了", mode: "visiting" }, now);
  ok("geo.norm-len", n2.herCity.length <= 12);
  ok("geo.norm-since", n2.since > 0 && n2.since <= now); // 时间锚必存在且不超现在

  // 同城/异地/在路上/未知（按此刻事实判，sameCity 开关不参与）
  eq("geo.rel-same", geo.sameRelation({ herCity: "成都", userCity: "成都", sameCity: true, mode: "settled" }), "same");
  eq("geo.rel-apart", geo.sameRelation({ herCity: "成都", userCity: "成都", sameCity: true, mode: "traveling", trip: { dest: "北京" } }), "apart"); // 在路上谁城都够不着
  eq("geo.rel-diff", geo.sameRelation({ herCity: "成都", userCity: "北京", sameCity: false, mode: "settled" }), "different");
  eq("geo.rel-diff-openswitch", geo.sameRelation({ herCity: "成都", userCity: "北京", sameCity: true, mode: "settled" }), "different"); // 他出差北京=现在异地
  eq("geo.rel-equal-openswitch", geo.sameRelation({ herCity: "成都", userCity: "成都", sameCity: false, mode: "settled" }), "same"); // 字符串相同永远同城
  eq("geo.rel-unknown", geo.sameRelation({ herCity: "", userCity: "北京", sameCity: true, mode: "settled" }), "unknown");

  // 到了多久（模糊词禁数字）
  eq("geo.since-new", geo.sinceFuzzy(now - 3 * D, now), "刚到没多久");
  eq("geo.since-mid", geo.sinceFuzzy(now - 30 * D, now), "待了一阵子");
  eq("geo.since-old", geo.sinceFuzzy(now - 180 * D, now), "住了很久");
  eq("geo.since-none", geo.sinceFuzzy(0, now), "");

  // 注入块：双城齐备 → 常驻位置 + 关系 + 铁律齐全
  const b1 = geo.placeBlock({ herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: now - 3 * D }, now);
  ok("geo.b-her", b1.indexOf("她现在在成都（长居）·家，刚到没多久") >= 0);
  ok("geo.b-user", b1.indexOf("他现在在成都") >= 0);
  ok("geo.b-rel", b1.indexOf("你们在同一个城市") >= 0);
  ok("geo.b-iron", b1.indexOf("地理一致性铁律") >= 0 && b1.indexOf("绝不能说「我正在吃/逛/看」") >= 0);
  ok("geo.b-anchor", b1.indexOf("「这边/我们这儿」指的就是成都") >= 0);
  ok("geo.b-same", b1.indexOf("同城，想见面随时可以约") >= 0);

  // 异地档：见面只能是计划 + 可以寄吃的
  const b2 = geo.placeBlock({ herCity: "成都", userCity: "北京", sameCity: false, mode: "settled", place: "家", since: now - 100 * D }, now);
  ok("geo.b-diff", b2.indexOf("你们是异地") >= 0 && b2.indexOf("不能说「刚看到你」") >= 0 && b2.indexOf("给你寄点本地吃的") >= 0);

  // 城市未设置 → 禁止编造（用户痛点的另一半：她凭空说自己在 B 城）
  const b3 = geo.placeBlock({ herCity: "", userCity: "", sameCity: true, mode: "settled", place: "家", since: now }, now);
  ok("geo.b-noinvent", b3.indexOf("绝不可以自己编一个城市名") >= 0 && b3.indexOf("没聊过彼此在哪个城市") >= 0);

  // 在路上：目的地只能期待（两城都不算"正在体验"）
  const b4 = geo.placeBlock({ herCity: "成都", userCity: "成都", sameCity: true, mode: "traveling", place: "路上", trip: { dest: "北京", arriveAt: now + 2 * 3600 * 1000 }, since: now - D }, now);
  ok("geo.b-traveling", b4.indexOf("正在去北京的路上") >= 0);

  // load/save 往返 + reset
  storage[geo.GEO_KEY] = { herCity: "上海", userCity: "上海", sameCity: true, mode: "x", place: "公司", since: now - 5 * D, wishes: [] };
  const ld = geo.loadGeo(now);
  eq("geo.load-mode", ld.mode, "settled"); // 非法 mode 落回
  eq("geo.load-place", ld.place, "公司");
  geo.resetGeo();
  eq("geo.reset", geo.loadGeo(now).herCity, "");
})();

// ---- 24. geo.js：城市限定物 selective 注入（v1.4.1，SillyTavern 触发式条目）----
(function testCityBlock() {
  const geo = require("../miniprogram/utils/geo");
  const now = Date.now();
  const g0 = { herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: now - 30 * 24 * 3600 * 1000 };

  // 触发：城市名/限定物名都命中；多城截 2；无关消息不注入
  eq("ct.hits-city", geo.pickCityHits("北京烤鸭是真的好吃"), ["北京"]);
  eq("ct.hits-item", geo.pickCityHits("刷到茶颜悦色排队两小时"), ["长沙"]);
  eq("ct.hits-multi", geo.pickCityHits("成都火锅和重庆火锅哪个正宗"), ["成都", "重庆"]);
  eq("ct.hits-none", geo.pickCityHits("今天好累啊"), []);
  eq("ct.hits-empty", geo.pickCityHits(""), []);

  // 她所在的城市 → 随时可体验；别的城 → 只能听说/想去/回忆
  const b1 = geo.cityBlock(g0, "好想吃烤鸭啊", now);
  ok("ct.absent-city", b1.indexOf("你不在的城市") >= 0 && b1.indexOf("上次在北京的时候") >= 0);
  const b2 = geo.cityBlock(g0, "成都火锅到底哪家正宗", now);
  ok("ct.own-city", b2.indexOf("你所在的城市") >= 0 && b2.indexOf("随时可以体验") >= 0);

  // 在路上：目的地只能期待；出发城市只能回忆
  const gt = Object.assign({}, g0, { mode: "traveling", place: "路上", trip: { dest: "北京", arriveAt: now + 2 * 3600 * 1000 } });
  const b3 = geo.cityBlock(gt, "到了记得去吃烤鸭", now);
  ok("ct.traveling-dest", b3.indexOf("现在只能期待") >= 0);
  const b4 = geo.cityBlock(gt, "还是成都火锅好吃", now);
  ok("ct.traveling-home", b4.indexOf("已经不在那里了") >= 0);

  // 无命中 → 空块（省 token）
  eq("ct.silent", geo.cityBlock(g0, "在干嘛", now), "");
})();

// ---- 25. geo.js：他的位置从聊天提炼（v1.4.2，规则层保守快判）----
(function testUserCity() {
  const geo = require("../miniprogram/utils/geo");
  const now = Date.now();

  eq("uc.hit-zai", geo.userCityFromText("我在北京出差这周"), "北京");
  eq("uc.hit-ban", geo.userCityFromText("我搬到上海啦"), "上海");
  eq("uc.hit-hui", geo.userCityFromText("我回成都了"), "成都");
  eq("uc.hit-dao", geo.userCityFromText("刚刚到广州了"), "广州");
  eq("uc.miss", geo.userCityFromText("我在杭州做程序员"), null); // 表外城市宁漏勿错（靠记忆链路兜底）
  eq("uc.miss-mention", geo.userCityFromText("北京烤鸭真好吃"), null); // 只提城市不算位置声明
  eq("uc.empty", geo.userCityFromText(""), null);

  // 应用变化：换城才生效，同城不动作；他去了别的城 → 此刻异地
  const g0 = { herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: now, wishes: [] };
  eq("uc.apply-same", geo.applyUserCity(g0, "成都", now), null);
  const g1 = geo.applyUserCity(g0, "北京", now);
  ok("uc.apply-changed", g1 && g1.userCity === "北京" && g1.herCity === "成都");
  eq("uc.rel-after", geo.sameRelation(g1), "different"); // 他人在北京，今晚见不着
})();

// ---- 26. geo.js：旅行叙事（v1.4.3，先在路上到点落地，不瞬移）----
(function testTravel() {
  const geo = require("../miniprogram/utils/geo");
  const now = Date.now();
  const H = 3600 * 1000;
  const g0 = { herCity: "成都", homeCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: now - 30 * 24 * H, wishes: [] };

  // 启程校验：同城/空城拒绝
  eq("tv.reject-same", geo.startTrip(g0, "成都", now), null);
  eq("tv.reject-empty", geo.startTrip(g0, "", now), null);

  // 启程：mode=traveling、place=路上、到点=未来、herCity/homeCity 不动（出发城保留）
  const t1 = geo.startTrip(g0, "北京", now, 2);
  ok("tv.start", t1.mode === "traveling" && t1.place === "路上" && t1.trip.dest === "北京" && t1.trip.arriveAt === now + 2 * H);
  eq("tv.start-city-kept", t1.herCity, "成都");

  // 未到点不落地；到点才到达（visiting，herCity 换目的地，homeCity 保留）
  eq("tv.tick-early", geo.tickTravel(t1, now + 1 * H), null);
  const ar = geo.tickTravel(t1, now + 2 * H + 1000);
  ok("tv.arrived", ar && ar.arrived === true && ar.dest === "北京");
  eq("tv.arrived-mode", ar.geo.mode, "visiting");
  eq("tv.arrived-city", ar.geo.herCity, "北京");
  eq("tv.arrived-home-kept", ar.geo.homeCity, "成都");
  eq("tv.arrived-since", ar.geo.since, now + 2 * H + 1000);
  eq("tv.arrived-notrip", ar.geo.trip, null);

  // 到达后：她在北京（外地玩），铁律里北京的东西可体验、成都的只能回忆
  const b1 = geo.placeBlock(ar.geo, now + 3 * H);
  ok("tv.block-visiting", b1.indexOf("在外地玩") >= 0 && b1.indexOf("刚到没多久") >= 0);
  const c1 = geo.cityBlock(ar.geo, "北京烤鸭安排上", now + 3 * H);
  ok("tv.city-own", c1.indexOf("你所在的城市") >= 0);
  const c2 = geo.cityBlock(ar.geo, "还是成都串串香", now + 3 * H);
  ok("tv.city-away", c2.indexOf("你不在的城市") >= 0);

  // 回家：herCity 回常住城，mode=settled
  const home = geo.settleHome(ar.geo, now + 4 * H);
  ok("tv.home", home.mode === "settled" && home.herCity === "成都" && home.place === "家" && home.trip === null);

  // 旧档兼容：无 homeCity 自动跟随 herCity
  const legacy = geo.normalizeGeo({ herCity: "上海", mode: "settled" }, now);
  eq("tv.legacy-home", legacy.homeCity, "上海");

  // 在路上档位 apart 的块文案
  const b2 = geo.placeBlock(t1, now + H);
  ok("tv.block-apart", b2.indexOf("正在路上") >= 0 && b2.indexOf("见不了面") >= 0);
})();

// ---- 27. geo.js：愿望钩子（v1.4.4，Gotchi 需求短语移植）----
(function testWish() {
  const geo = require("../miniprogram/utils/geo");
  const now = Date.now();
  const H0 = 2 * 3600 * 1000;
  const g0 = { herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: now, wishes: [] };

  // 命中别城限定物+意图词 → 愿望；命中词条拼「城+物」，没命中词条拼「去城玩」
  eq("ws.item", geo.wishFromText("好想吃烤鸭啊", g0, now), "北京的烤鸭");
  eq("ws.city", geo.wishFromText("什么时候去哈尔滨啊", g0, now), "去哈尔滨玩");
  eq("ws.none-intent", geo.wishFromText("北京烤鸭是真贵", g0, now), null); // 无意图词
  eq("ws.own-city", geo.wishFromText("想吃火锅", g0, now), null); // 自己城的东西不算愿望
  eq("ws.empty", geo.wishFromText("", g0, now), null);

  // 在路上：出发城的东西也算愿望（人已不在）
  const gt = Object.assign({}, g0, { mode: "traveling", place: "路上", trip: { dest: "北京", arriveAt: now + H0 } });
  eq("ws.traveling-home", geo.wishFromText("好想喝茶颜悦色", gt, now), "长沙的茶颜悦色");

  // 记录：去重（包含关系）、上限 8 FIFO
  let g = geo.addWish(g0, "北京的烤鸭", now);
  eq("ws.add", g.wishes, ["北京的烤鸭"]);
  g = geo.addWish(g, "北京的烤鸭", now);
  eq("ws.dedup", g.wishes.length, 1);
  for (let i = 0; i < 9; i += 1) g = geo.addWish(g, "去城市" + i + "玩", now);
  eq("ws.cap", g.wishes.length, 8);
  eq("ws.fifo", g.wishes[0], "去城市1玩");

  // 常驻块尾部愿望行（愿望≠经历）
  const gw = geo.addWish(g0, "北京的烤鸭", now);
  const b = geo.placeBlock(gw, now);
  ok("ws.block-line", b.indexOf("你一直念着想去的是：北京的烤鸭") >= 0 && b.indexOf("这是愿望，不是经历") >= 0);
  eq("ws.block-none", geo.placeBlock(g0, now).indexOf("念着想去"), -1);

  // 愿望纯文字（prompt 卫生：注册词条都是名词短语）
  ok("ws.no-digits", geo.wishFromText("想去吃豆汁儿", g0, now).indexOf("豆汁儿") >= 0);
})();

// ---- 28. geo.js：天气感官锚点（v1.4.5，60s /v2/weather）----
asyncTests.push(async function testWeather() {
  const geo = require("../miniprogram/utils/geo");
  const now = Date.now();

  // 响应解析（60s 实测结构）：正常/缺字段/温度字符串
  eq("wt.parse", geo.weatherFromRes({ data: { weather: { condition: "晴", temperature: 9 } } }), { cond: "晴", temp: 9 });
  eq("wt.parse-str", geo.weatherFromRes({ data: { weather: { condition: "小雨", temperature: "7.5" } } }), { cond: "小雨", temp: 8 });
  eq("wt.parse-junk", geo.weatherFromRes({ data: {} }), null);

  // 块：有缓存才有，带城市+自然带过约束；无数字禁令（天气数字她念出来才像真人）
  wx.setStorageSync(geo.WEATHER_KEY, { at: now - 5 * 60 * 1000, city: "成都", cond: "阴", temp: 11 });
  const b = geo.weatherBlock(now);
  ok("wt.block", b.indexOf("你在成都") >= 0 && b.indexOf("阴、11 度") >= 0 && b.indexOf("别念稿") >= 0);

  // TTL 过期/无缓存 → 空
  wx.setStorageSync(geo.WEATHER_KEY, { at: now - 60 * 60 * 1000, city: "成都", cond: "阴", temp: 11 });
  eq("wt.expired", geo.weatherBlock(now), "");
  wx.removeStorageSync(geo.WEATHER_KEY);
  eq("wt.none", geo.weatherBlock(now), "");

  // 刷新：成功落缓存（同城新缓存）；路上不拉；失败静默
  const g0 = { herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: now, wishes: [] };
  const raw = [];
  wx.request = (opts) => raw.push(opts);
  let p = geo.refreshWeather(g0, now);
  raw[0].success({ data: { data: { weather: { condition: "晴", temperature: 9 } } } });
  eq("wt.refresh-ok", await p, true);
  ok("wt.refresh-cache", wx.getStorageSync(geo.WEATHER_KEY).temp === 9);
  eq("wt.refresh-fresh", await geo.refreshWeather(g0, now), false); // 30min 内不重拉

  const gt = Object.assign({}, g0, { mode: "traveling", place: "路上", trip: { dest: "北京", arriveAt: now + 7200000 } });
  wx.removeStorageSync(geo.WEATHER_KEY);
  eq("wt.traveling-skip", await geo.refreshWeather(gt, now), false);
  const gc = Object.assign({}, g0, { herCity: "" });
  eq("wt.nocity-skip", await geo.refreshWeather(gc, now), false);

  p = geo.refreshWeather(g0, now);
  raw[1].fail({ errMsg: "request:fail" });
  eq("wt.refresh-fail", await p, false); // 失败静默，不写缓存
  delete wx.request;
});

// ---- 29. geo.js：geo×mood 联动（v1.4.6，位置天气做有原因的无缘由）----
(function testGeoMood() {
  const geo = require("../miniprogram/utils/geo");
  const now = Date.now();
  const H = 3600 * 1000;
  const g0 = { herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: now - 30 * 24 * H, wishes: [] };

  // 行程优先：在路上的兴奋 > 到达新鲜劲 > 天气
  const gt = geo.startTrip(g0, "北京", now, 2);
  eq("gm.travel", geo.geoMoodDelta(gt, { cond: "小雨", temp: 5 }, now + H).why, "在路上的兴奋");
  const gv = Object.assign({}, g0, { mode: "visiting", herCity: "北京", since: now - 20 * H });
  eq("gm.visiting", geo.geoMoodDelta(gv, { cond: "小雨", temp: 5 }, now).why, "到了新地方的新鲜劲");
  eq("gm.visiting-stale", geo.geoMoodDelta(Object.assign({}, gv, { since: now - 4 * 24 * H }), { cond: "小雨", temp: 5 }, now).why, "下雨天有点闷");

  // 天气分档：雨尾字/雪/酷暑/严寒；晴与适温不折腾
  eq("gm.rain", geo.geoMoodDelta(g0, { cond: "小雨", temp: 15 }, now).dv < 0, true);
  eq("gm.rain-xue", geo.geoMoodDelta(g0, { cond: "中雨转大雨", temp: 12 }, now).why, "下雨天有点闷");
  eq("gm.snow", geo.geoMoodDelta(g0, { cond: "小雪", temp: -2 }, now).why, "下雪天又冷又懒");
  eq("gm.hot", geo.geoMoodDelta(g0, { cond: "晴", temp: 36 }, now).why, "热得蔫蔫的");
  eq("gm.cold", geo.geoMoodDelta(g0, { cond: "晴", temp: -3 }, now).why, "冻得懒得动");
  eq("gm.fine", geo.geoMoodDelta(g0, { cond: "晴", temp: 22 }, now), null);
  eq("gm.noweather", geo.geoMoodDelta(g0, null, now), null);

  // 幅度克制（小幅度不入伤痕账，走 mood 惯性体系）+ why 无数字
  for (const w of [{ cond: "小雨", temp: 10 }, { cond: "小雪", temp: -1 }, { cond: "晴", temp: 36 }]) {
    const d = geo.geoMoodDelta(g0, w, now);
    ok("gm.small", Math.abs(d.dv) <= 0.08 && Math.abs(d.de) <= 0.08);
    ok("gm.why-clean", !/[0-9]/.test(d.why) && d.src === "geo");
  }
})();

// ---- 30. geo.js：主动开话题素材（v1.4.7，优先级同 geoMoodDelta）----
(function testOpenTopic() {
  const geo = require("../miniprogram/utils/geo");
  const now = Date.now();
  const H = 3600 * 1000;
  const g0 = { herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: now - 30 * 24 * H, wishes: [] };

  // 在路上 > 刚到 > 愿望 > 天气 > 空
  const gt = geo.startTrip(g0, "北京", now, 2);
  eq("ot.travel", geo.openTopic(gt, { cond: "小雨", temp: 10 }, now + H), "你正在去北京的路上");
  const gv = Object.assign({}, g0, { mode: "visiting", herCity: "北京", since: now - 10 * H });
  eq("ot.visiting", geo.openTopic(gv, { cond: "小雨", temp: 10 }, now), "你刚到北京玩，正是新鲜劲");
  eq("ot.wish", geo.openTopic(Object.assign({}, g0, { wishes: ["北京的烤鸭", "长沙的茶颜悦色"] }), null, now), "你一直念着想去长沙的茶颜悦色");
  eq("ot.rain", geo.openTopic(g0, { cond: "小雨", temp: 15 }, now), "外面在下雨");
  eq("ot.snow", geo.openTopic(g0, { cond: "小雪", temp: 0 }, now), "外面下雪了");
  eq("ot.none", geo.openTopic(g0, { cond: "晴", temp: 22 }, now), "");
  eq("ot.stale-visiting", geo.openTopic(Object.assign({}, gv, { since: now - 3 * 24 * H }), { cond: "晴", temp: 22 }, now), ""); // 玩了三天不再新鲜
})();

// ---- 31. chatFlow：编排层回归 + 逻辑/渲染分离审计（v1.4.9）----
asyncTests.push(async function testChatFlow() {
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const geo = require("../miniprogram/utils/geo");
  const mood = require("../miniprogram/utils/mood");
  const store = require("../miniprogram/utils/store");
  const now = new Date("2026-11-26T21:00:00").getTime();
  const H = 3600 * 1000;

  // 缺席结算：隔夜有账 → 结算并标记；同一段缺席只结一次；间隔短不结
  mood.resetMood();
  const msgs8h = [{ role: "user", content: "在干嘛", ts: now - 26 * H }];
  const s1 = chatFlow.absenceSettle(null, msgs8h, 0, now);
  ok("cf.absence", s1 && s1.settledAt === now - 26 * H && !!s1.mood);
  eq("cf.absence-once", chatFlow.absenceSettle(s1.mood, msgs8h, s1.settledAt, now), null);
  eq("cf.absence-short", chatFlow.absenceSettle(null, [{ role: "user", content: "hi", ts: now - H }], 0, now), null);
  eq("cf.absence-empty", chatFlow.absenceSettle(null, [], 0, now), null);

  // 先开口：深夜睡 → null；白天 → sysExtra 组装完成 + 缺席已在内部结算
  eq("cf.greet-asleep", chatFlow.greetCheck({ valence: 0.2, energy: 0.2, tier: 1, events: [] }, msgs8h, 0, new Date("2026-11-26T03:00:00").getTime()), null);
  const g1 = chatFlow.greetCheck({ valence: 0.2, energy: 0.6, tier: 1, events: [] }, msgs8h, 0, now);
  ok("cf.greet-ok", g1 && g1.sysExtra.indexOf("（") === 0 && g1.settledAt === now - 26 * H);

  // 他发消息：情绪规则评估落库 + 位置事实快判 + 愿望钩子（geo 更新持久化）
  mood.resetMood();
  geo.resetGeo();
  const u1 = chatFlow.onUserText("我在北京出差，好想吃烤鸭", now);
  ok("cf.user-mood", u1.mood && typeof u1.mood.valence === "number");
  eq("cf.user-city", geo.loadGeo(now).userCity, "北京");
  ok("cf.user-wish", geo.loadGeo(now).wishes.some((w) => w.indexOf("北京的烤鸭") >= 0));

  // payload 组装：系统块齐全（人设/位置/时间/sysExtra）+ 失败消息被过滤
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设正文", contextLimit: 20, apiKey: "k" },
    [
      { role: "user", content: "第一条", ts: now - 2 * H },
      { role: "ai", content: "好的呀", ts: now - H, failed: true },
      { role: "user", content: "你在哪个城市", ts: now - 30 * 60 * 1000 }
    ],
    async () => "",
    "（测试注入）",
    now
  );
  eq("cf.payload-role", payload[0].role, "system");
  ok("cf.payload-persona", payload[0].content.indexOf("人设正文") >= 0);
  ok("cf.payload-geo", payload[0].content.indexOf("位置状态") >= 0 && payload[0].content.indexOf("北京") >= 0);
  ok("cf.payload-city-silent", payload[0].content.indexOf("城市限定提示") < 0); // 「哪个城市」没命中注册城 → selective 块静默
  ok("cf.payload-extra", payload[0].content.indexOf("（测试注入）") >= 0);
  ok("cf.payload-time", payload[0].content.indexOf("【当前时间】") >= 0);
  eq("cf.payload-len", payload.length, 3); // system + 2 条（失败那条被滤掉）

  // 后台结算：记忆提炼落库（LLM canned），计数器透传；失败消息/照片气泡不进 exchange
  const raw = [];
  wx.request = (opts) => raw.push(opts);
  storage[require("../miniprogram/utils/memory").MEMORY_KEY] = [];
  const settings = { apiBase: "https://x", apiKey: "k", model: "m" };
  const p1 = chatFlow.consolidateRound(settings, payload.slice(1), 0, 0, now);
  raw[0].success({ data: { choices: [{ message: { content: "{\"add\":[\"他在上海上班\"],\"del\":[]}" } }] } });
  const r1 = await p1;
  eq("cf.round-counters", [r1.llmAppraiseCount, r1.consolidateCount], [1, 1]);
  eq("cf.round-mem", memory_loadTexts(), ["他在上海上班"]);
  eq("cf.round-mood", r1.mood, null); // 第 1 轮不触发精评（%6）
  function memory_loadTexts() { return require("../miniprogram/utils/memory").loadMemory().map((m) => m.text); }

  // 照片挑选（沿原版语义）：从尾扫第一张，已描述/失败即停，不翻旧账
  eq("cf.photo", chatFlow.nextUndescribedPhoto([
    { role: "user", imgPath: "b", content: "已描述", ts: 1 },
    { role: "user", imgPath: "a", content: "", ts: 2 }
  ]).imgPath, "a");
  eq("cf.photo-stop", chatFlow.nextUndescribedPhoto([
    { role: "user", imgPath: "a", content: "", ts: 1 },
    { role: "user", imgPath: "b", content: "已描述", ts: 2 }
  ]), null);
  eq("cf.photo-none", chatFlow.nextUndescribedPhoto([{ role: "user", imgPath: "b", content: "已描述", ts: 2 }]), null);

  // 拍一拍（v1.8.1，微信拍一拍语义）：轻亲昵情绪微动 + note 挂起等下轮 sysExtra
  const patRes = chatFlow.pat(now);
  ok("cf.pat-mood", patRes.mood && typeof patRes.mood.valence === "number" && patRes.mood.valence > -2);
  ok("cf.pat-note-head", patRes.note.indexOf("\n\n【他拍了拍你】") === 0);
  ok("cf.pat-note-no-script", patRes.note.indexOf("别汇报机制") > 0); // 不写死台词
  const moodAfter = require("../miniprogram/utils/mood").loadMood(now);
  ok("cf.pat-persisted", moodAfter && typeof moodAfter.valence === "number");

  delete wx.request;
  store.clearHistory();
});

// ---- 32. schedule.js：她的一天（v1.5.0，GA 式活动线/查表定位/每日一次惰性排程/模板兜底）----
asyncTests.push(async function testSchedule() {
  const schedule = require("../miniprogram/utils/schedule");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const THU = new Date("2026-11-26T21:00:00").getTime(); // 周四，21:00 → 1260 分钟
  const SAT = new Date("2026-11-28T20:00:00").getTime(); // 周六

  // 模板即骨架：工作日/周末都校验通过（铺满 0..1440、≥5 种活动、无数字）
  eq("sc.weekend-flag", [schedule.isWeekend(THU), schedule.isWeekend(SAT)], [false, true]);
  ok("sc.tpl-weekday", schedule.validateLines(schedule.templateLines(THU)));
  ok("sc.tpl-weekend", schedule.validateLines(schedule.templateLines(SAT)));
  ok("sc.tpl-differ", JSON.stringify(schedule.templateLines(THU)) !== JSON.stringify(schedule.templateLines(SAT)));
  ok(
    "sc.tpl-no-digit",
    schedule.templateLines(SAT).every((l) => !/\d/.test(l.a))
  );

  // 解析：容忍中文冒号/长破折号；坏行整份拒绝
  eq("sc.parse", schedule.parseLine("7:30-8:30 赖床刷手机"), { a: "赖床刷手机", f: 450, t: 510 });
  eq("sc.parse-wide", schedule.parseLine("7：30—8：30 赖床"), { a: "赖床", f: 450, t: 510 });
  eq("sc.parse-bad", schedule.parseLine("早上赖床"), null);
  eq("sc.parse-sched-badline", schedule.parseSchedule("7:30-8:30 赖床\n垃圾行"), null);
  ok("sc.parse-sched-ok", schedule.parseSchedule("7:30-8:30 赖床\n8:30-9:00 洗漱") !== null);

  // 校验：缝隙/重叠/活动不足五种/带数字/越界/太短 全拒
  const mk = (rows) => rows.map((r) => ({ a: r[0], f: r[1], t: r[2] }));
  const good = [
    ["睡着", 0, 480], ["醒来刷手机", 480, 540], ["洗漱换衣服", 540, 570],
    ["上班干活", 570, 720], ["午饭", 720, 780], ["下午的活儿", 780, 1140],
    ["做晚饭", 1140, 1200], ["看剧", 1200, 1380], ["洗漱", 1380, 1410], ["睡着", 1410, 1440]
  ];
  ok("sc.valid-ok", schedule.validateLines(mk(good)));
  ok("sc.valid-gap", !schedule.validateLines(mk(good).map((l) => (l.a === "看剧" ? { a: l.a, f: l.f + 10, t: l.t } : l))));
  ok("sc.valid-overlap", !schedule.validateLines(mk(good).map((l) => (l.a === "洗漱" ? { a: l.a, f: l.f - 10, t: l.t } : l))));
  ok("sc.valid-few", !schedule.validateLines(mk(good.map((r) => ["看剧", r[1], r[2]])))); // 全天只剩一种活动
  ok("sc.valid-digit", !schedule.validateLines(mk(good).map((l) => (l.a === "看剧" ? { a: "看第3集", f: l.f, t: l.t } : l))));
  ok("sc.valid-overflow", !schedule.validateLines(mk(good).map((l) => (l.a === "洗漱" ? { a: l.a, f: l.f, t: 1450 } : l))));
  ok("sc.valid-short", !schedule.validateLines(mk(good).map((l) => (l.a === "洗漱" ? { a: l.a, f: l.f, t: l.f + 10 } : l))));

  // 查表定位：分钟累加，零 LLM；边界取后一段；1440 整点兜底到最后一段
  const lines = schedule.templateLines(THU);
  eq("sc.act-2100", schedule.currentAct(lines, THU), "追剧打游戏");
  eq("sc.act-boundary", schedule.currentAct(lines, new Date("2026-11-26T08:00:00").getTime()), "醒来赖一会床");
  eq("sc.act-midnight", schedule.currentAct(lines, new Date("2026-11-27T00:00:00").getTime()), "睡着");

  // block：只说此刻在做什么；无活动空串；全文无数字（prompt 卫生）
  const b = schedule.block(THU);
  ok("sc.block-act", b.indexOf("追剧打游戏") >= 0 && b.indexOf("【你此刻的生活】") >= 0);
  ok("sc.block-no-digit", !/\d/.test(b));
  ok("sc.block-always", schedule.block(0).length > 0); // 任何时刻模板顶上，块不为空

  // v1.5.1 进度感：段内走过几成 → 快弄完了/刚开始弄；接下来一段；睡觉段不算进度
  eq("sc.progress-pct", Math.round(schedule.progress(lines, new Date("2026-11-26T21:20:00").getTime()).pct * 100), 91);
  ok("sc.progress-done", schedule.block(new Date("2026-11-26T21:20:00").getTime()).indexOf("快弄完了") >= 0);
  ok("sc.progress-mid", schedule.block(new Date("2026-11-26T20:00:00").getTime()).indexOf("洗漱护肤") >= 0 &&
    schedule.block(new Date("2026-11-26T20:00:00").getTime()).indexOf("快弄完了") < 0);
  ok("sc.progress-just", schedule.block(new Date("2026-11-26T21:30:00").getTime()).indexOf("刚开始弄没多久") >= 0);
  const bn = schedule.block(new Date("2026-11-26T21:00:00").getTime());
  ok("sc.tomorrow-weekday", bn.indexOf("明天工作日") >= 0);
  ok("sc.tomorrow-off", schedule.block(new Date("2026-11-26T15:00:00").getTime()).indexOf("明天") < 0);
  ok("sc.tomorrow-weekend", schedule.block(SAT).indexOf("出门逛逛") >= 0);
  const bs = schedule.block(new Date("2026-11-26T03:00:00").getTime());
  ok("sc.sleep-plain", bs.indexOf("睡着") >= 0 && bs.indexOf("接下来是") < 0);

  // v1.5.2 忙碌节奏：忙档慢而短、闲档无注、睡了迷迷糊糊
  eq("sc.busy-lv", [schedule.busyLevel("上午的活儿"), schedule.busyLevel("追剧打游戏"), schedule.busyLevel("睡着"), schedule.busyLevel("下班路上")], [2, 0, 3, 1]);
  ok("sc.busy-note", schedule.block(new Date("2026-11-26T10:00:00").getTime()).indexOf("话说得短") >= 0);
  ok("sc.busy-chill", schedule.block(THU).indexOf("话说得短") < 0 && schedule.block(THU).indexOf("迷迷糊糊") < 0);
  ok("sc.busy-sleep", bs.indexOf("迷迷糊糊") >= 0);

  // v1.12.0 时点感知 actMoment：刚换段 ≤20 分钟取信息量大的那侧（刚做完 prev）；
  // 睡醒（prev=睡）降级为刚开始当前段；段中/睡段不提
  eq("sc.actm-finished", schedule.actMoment(lines, new Date("2026-11-26T11:50:00").getTime()), { phase: "just-finished", act: "上午的活儿" });
  eq("sc.actm-started", schedule.actMoment(lines, new Date("2026-11-26T08:05:00").getTime()), { phase: "just-started", act: "醒来赖一会床" });
  eq("sc.actm-mid", schedule.actMoment(lines, new Date("2026-11-26T10:20:00").getTime()), null);
  eq("sc.actm-sleep", schedule.actMoment(lines, new Date("2026-11-26T03:00:00").getTime()), null);
  eq("sc.actm-nolines", schedule.actMoment(null, THU), null);
  const bak = schedule.loadSchedule();
  try {
    wx.setStorageSync(schedule.KEY, null);
    ok("sc.block-nolines", schedule.block(THU).length > 0); // 没存档 → 模板顶上，不空块
  } finally {
    if (bak) wx.setStorageSync(schedule.KEY, bak);
  }

  // refresh：无网络无设置 → 模板落库 src=tpl；已有当天 → 直接跳过不发请求
  delete storage[schedule.KEY];
  let calls = 0;
  wx.request = (opts) => { calls++; opts.fail({ errMsg: "request:fail no-mock" }); };
  eq("sc.refresh-tpl", await schedule.refresh({ apiBase: "https://x", apiKey: "k", model: "m" }, THU), true);
  eq("sc.refresh-src", storage[schedule.KEY].src, "tpl");
  eq("sc.refresh-skip", await schedule.refresh({ apiBase: "https://x", apiKey: "k", model: "m" }, THU), false);
  eq("sc.refresh-skip-calls", calls, 1);

  // LLM 成功 → 解析校验入库 src=llm；LLM 输出垃圾 → 模板兜底 src=tpl
  const okText =
    "0:00-8:00 睡着\n8:00-8:40 醒来刷手机\n8:40-9:10 洗漱换衣服\n9:10-12:00 上班干活\n12:00-13:00 午饭\n" +
    "13:00-18:00 下午的活儿\n18:00-19:00 下班路上\n19:00-20:00 做晚饭\n20:00-23:00 看剧\n23:00-24:00 睡着";
  wx.request = (opts) => opts.success({ data: { choices: [{ message: { content: okText } }] } });
  delete storage[schedule.KEY];
  eq("sc.refresh-llm", await schedule.refresh({ apiBase: "https://x", apiKey: "k", model: "m" }, THU), true);
  eq("sc.refresh-llm-src", storage[schedule.KEY].src, "llm");
  eq("sc.refresh-llm-act", schedule.currentAct(storage[schedule.KEY].lines, THU), "看剧");
  wx.request = (opts) => opts.success({ data: { choices: [{ message: { content: "今天天气不错" } }] } });
  delete storage[schedule.KEY];
  await schedule.refresh({ apiBase: "https://x", apiKey: "k", model: "m" }, THU);
  eq("refresh-garbage-src", storage[schedule.KEY].src, "tpl");
  delete wx.request;

  // 跨天回退：存的是昨天的日程 → 同步读取直接用模板，不落旧账
  wx.setStorageSync(schedule.KEY, { date: "2026-11-25", lines: schedule.templateLines(THU), src: "llm" });
  eq("sc.stale-fallback", schedule.linesForNow(SAT), schedule.templateLines(SAT));
  delete storage[schedule.KEY];

  // 编排层接线：buildPayload 注入「你此刻的生活」；pageOpen 静默触发排程不抛错
  const payloadNow = new Date("2026-11-27T21:30:00").getTime();
  wx.setStorageSync(schedule.KEY, { date: "2026-11-27", lines: schedule.templateLines(payloadNow), src: "tpl" });
  const p = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [{ role: "user", content: "hi", ts: payloadNow - 60000 }],
    async () => "",
    "",
    payloadNow
  );
  ok("cf.payload-life", p[0].content.indexOf("【你此刻的生活】") >= 0);
  ok("cf.payload-life-act", p[0].content.indexOf(schedule.currentAct(schedule.templateLines(payloadNow), payloadNow)) >= 0);
  wx.request = (opts) => opts.fail && opts.fail({ errMsg: "request:fail mock" }); // pageOpen 静默链路容错
  chatFlow.pageOpen(new Date("2026-11-27T22:00:00").getTime()); // 已有当天 → 不发请求；链路静默
  delete wx.request;
  delete storage[schedule.KEY];
  store.clearHistory();
});

// ---- 33. followup.js：跟进他的事（v1.5.3，Mirrai openLoops：提取/到期/一次一提/防追问/防翻旧账）----
asyncTests.push(async function testFollowup() {
  const followup = require("../miniprogram/utils/followup");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const H = 3600 * 1000;
  const now = new Date("2026-11-26T19:00:00").getTime();

  // 提取规则：带「我」+ 将来时/持续时/里程碑；纯应答/无主语/带数字/超长不要
  eq("fu.pick-future", followup.pickClause("我明天要面试"), "我明天要面试");
  eq("fu.pick-week", followup.pickClause("我周五要考试"), "我周五要考试");
  eq("fu.pick-ongoing", followup.pickClause("我最近在加班"), "我最近在加班");
  eq("fu.pick-milestone", followup.pickClause("我妈住院了"), "我妈住院了");
  eq("fu.pick-no-self", followup.pickClause("明天天气不错"), "");
  eq("fu.pick-digit", followup.pickClause("我3点开会"), "");
  eq("fu.pick-long", followup.pickClause("我明天要去参加一个特别重要的公司年度项目答辩汇报会"), "");
  eq("fu.pick-short", followup.pickClause("好的"), "");

  // 记账：提取入库/去重刷时间/容量上限丢最旧
  delete storage[followup.KEY];
  eq("fu.from-count", followup.fromText("我明天要面试，紧张。我最近在准备简历。", now), 2);
  eq("fu.from-dup", followup.fromText("我明天要面试", now + H), 0); // 同句只刷时间
  eq("fu.load-after", followup.load().length, 2);
  const nums = ["一", "二", "三", "四", "五", "六", "七"];
  for (let i = 0; i < 7; i++) followup.fromText("我要去出差第" + nums[i] + "站", now + (i + 2) * H);
  eq("fu.cap", followup.load().length, 6);

  // 到期：说了 8 小时内不问；到点命中即标 asked；3 天内不重复；翻旧账 14 天封顶
  delete storage[followup.KEY];
  followup.fromText("我明天要面试", now);
  eq("fu.due-fresh", followup.due(followup.load(), now + 4 * H), null);
  const d1 = followup.due(followup.load(), now + 9 * H);
  ok("fu.due-hit", d1 && d1.text === "我明天要面试");
  const b1 = followup.block(now + 9 * H);
  ok("fu.block-hit", b1.indexOf("他在忙的事") >= 0 && b1.indexOf("我明天要面试") >= 0);
  ok("fu.block-once", followup.block(now + 10 * H) === ""); // 刚问过 → 三天冷却
  eq("fu.due-again", followup.due(followup.load(), now + 9 * H + 3 * 24 * H).text, "我明天要面试");
  const stale = followup.load();
  stale[0].at = now - 20 * 24 * H;
  stale[0].asked = now - 15 * 24 * H;
  wx.setStorageSync(followup.KEY, stale);
  eq("fu.stale-dropped", followup.block(now), ""); // 问过又超两周 → 放下

  // v1.23.0 未决态第四类：不是将来时但也没完的事（病了/疼/等结果/家里坏了）
  eq("fu.state-dental", followup.pickClause("我牙疼死了"), "我牙疼死了");
  eq("fu.state-wait", followup.pickClause("我还在等结果"), "我还在等结果");
  eq("fu.state-lost", followup.pickClause("我手机丢了"), "我手机丢了");
  eq("fu.state-plumb", followup.pickClause("我家水管堵了"), "我家水管堵了");
  eq("fu.state-guard-short", followup.pickClause("我病了"), ""); // 未决态要 ≥4 字防单字误伤
  eq("fu.state-guard-sympathy", followup.pickClause("我心疼你"), ""); // 「心疼」不是他的事
  ok("fu.state-kw", followup.kw("我还在等结果").indexOf("等结果") >= 0);

  // v1.23.0 闭环：他说出结果 → 旧账划掉不再回访（Mirrai closed 字段），词面/语义双通道
  delete storage[followup.KEY];
  followup.fromText("我下周面试", now);
  followup.fromText("我面试过了", now + 24 * H);
  eq("fu.closed-gone", followup.load().length, 0); // 词面通道：关键词对上 → 划账
  eq("fu.closed-due", followup.due(followup.load(), now + 40 * H), null);
  delete storage[followup.KEY];
  followup.fromText("我不舒服", now);
  followup.fromText("我好多了", now + 24 * H);
  eq("fu.closed-well", followup.load().length, 0); // 语义通道：健康族配对（好了↔不舒服）
  delete storage[followup.KEY];
  followup.fromText("我手机丢了", now);
  followup.fromText("我手机找到了", now + H);
  eq("fu.closed-topic", followup.load().length, 0); // 词面通道：主题词（手机）对上
  delete storage[followup.KEY];
  followup.fromText("我家水管堵了", now);
  followup.fromText("水管修好了", now + H);
  eq("fu.closed-fix", followup.load().length, 0); // 语义通道：家物族配对（修好↔堵了）
  delete storage[followup.KEY];
  followup.fromText("我下周面试", now);
  followup.fromText("这游戏我打过了", now + H);
  eq("fu.closed-scope", followup.load().length, 1); // 词对不上 → 不误伤
  delete storage[followup.KEY];
  followup.fromText("我面试过了", now);
  eq("fu.closed-noentry", followup.load().length, 0); // 没有旧账的闭环句不入账
  delete storage[followup.KEY];
  followup.fromText("我感冒了", now);
  followup.fromText("我感冒好了", now + H);
  followup.fromText("我又感冒了", now + 2 * H);
  eq("fu.closed-reentry", followup.load().length, 1); // 闭环后再病 → 新账不是 dup
  delete storage[followup.KEY];

  // 编排层接线：他说话入账 + payload 到期注入一次
  delete storage[followup.KEY];
  const t0 = new Date("2026-11-27T12:00:00").getTime();
  chatFlow.onUserText("我下周要去体检", t0);
  eq("fu.cf-stored", followup.load().length, 1);
  const p1 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [{ role: "user", content: "在吗", ts: t0 + 9 * H }],
    async () => "",
    "",
    t0 + 9 * H
  );
  ok("fu.cf-payload", p1[0].content.indexOf("我下周要去体检") >= 0);
  const p2 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [{ role: "user", content: "在吗", ts: t0 + 10 * H }],
    async () => "",
    "",
    t0 + 10 * H
  );
  ok("fu.cf-payload-once", p2[0].content.indexOf("他在忙的事") < 0); // 下一轮不再注入
  delete storage[followup.KEY];
  store.clearHistory();
});

// ---- 34. style.js：他的语言指纹（v1.5.4，MaiBot learn_style 零成本版：口头禅≥3/句式≥2/纯函数不落库）----
asyncTests.push(async function testStyle() {
  const style = require("../miniprogram/utils/style");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const now = new Date("2026-11-26T20:00:00").getTime();
  const u = (content, extra) => Object.assign({ role: "user", content: content, ts: now }, extra || {});
  const a = (content) => ({ role: "ai", content: content, ts: now });

  // 口头禅：≥3 次的短语；纯应答/数字/链接/AI 消息不算；样本 <6 条不开挖
  const hist = [
    u("笑死"), a("哈哈怎么了"), u("笑死"), u("绝了"), u("嗯嗯"), u("3点开会"), u("看这个 https://x.com/a"),
    u("笑死"), u("绝了"), u("绝了"), u("又是加班的一天"), u("又是加班的一天"),
    u("睡了吗"), u("晚安"), u("今天吃了火锅")
  ];
  eq("st.phrases", style.phrases(hist), ["笑死", "绝了"]);
  eq("st.patterns", style.patterns(hist), ["又是加班的一天"]);
  eq("st.min-msgs", style.phrases([u("笑死"), u("笑死"), u("笑死")]), []);
  eq("st.empty", style.block([]), "");
  eq("st.few", style.block([u("笑死"), u("笑死"), u("笑死")]), "");

  const b = style.block(hist);
  ok("st.block-head", b.indexOf("【他的语言习惯】") >= 0);
  ok("st.block-phrase", b.indexOf("「笑死」") >= 0 && b.indexOf("「绝了」") >= 0);
  ok("st.block-pattern", b.indexOf("又是加班的一天") >= 0);
  ok("st.block-cap", b.indexOf("最多带一个") >= 0);
  ok("st.block-no-digit", !/\d/.test(b));

  // 编排层接线：buildPayload 带指纹块；历史干净时静默
  const p1 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    hist,
    async () => "",
    "",
    now
  );
  ok("st.cf-payload", p1[0].content.indexOf("【他的语言习惯】") >= 0);
  const p2 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [u("hi")],
    async () => "",
    "",
    now
  );
  ok("st.cf-payload-silent", p2[0].content.indexOf("语言习惯") < 0);
  store.clearHistory();
});

// ---- 35. residue.js：回复卫生（v1.5.5，Mirrai assistant-residue：四项体检/脏记净销/下轮纠偏闭环）----
asyncTests.push(async function testResidue() {
  const residue = require("../miniprogram/utils/residue");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const memory = require("../miniprogram/utils/memory");
  const now = new Date("2026-11-26T20:00:00").getTime();
  const H = 3600 * 1000;
  const dirtyQ = "宝宝今天怎么样呀，工作忙不忙，晚上想吃什么，累不累呀，跟我说说嘛好不好？";
  const clean = "哈哈那正好，我也刚想吃这个";

  // 四项体检：问句收尾（够长才算）/ 套话开头 / 列表体 / 超长（她自己的 P90×1.2，样本≥8 才启用）
  eq("rs.detect-q", residue.detect(dirtyQ, []), ["endsQuestion"]);
  eq("rs.detect-q-short", residue.detect("睡了吗？", []), []); // 短问句是自然的
  eq("rs.detect-cliche", residue.detect("我理解你的感受，别难过啦", []), ["clicheOpen"]);
  eq("rs.detect-cliche-hug", residue.detect("抱抱你，摸摸头", []), ["clicheOpen"]);
  eq("rs.detect-listy", residue.detect("你可以这样做：\n1. 早睡\n2. 多喝水", []), ["listy"]);
  eq("rs.detect-listy-cn", residue.detect("首先，早点睡。其次，多喝水。最后，别想太多。", []), ["listy"]);
  const prev8 = [];
  for (let i = 0; i < 8; i++) prev8.push("今天也过完啦"); // 6 字 ×8
  eq("rs.lenceil", residue.lenCeil(prev8), 7); // P90=6 → ×1.2=7
  eq("rs.lenceil-few", residue.lenCeil(["短"]), 0);
  eq("rs.detect-overlong", residue.detect("今天也过完啦呀呀", prev8), ["overlong"]);
  eq("rs.detect-clean", residue.detect(clean, []), []);
  eq("rs.detect-empty", residue.detect("", []), []);

  // 防复读（v1.5.7）：整句复刻/开头八字相同算复读；短句/标点差异/不同的不算
  eq("rs.repeat-verbatim", residue.detect("今晚想吃什么好呢", ["今晚想吃什么好呢"]), ["repeats"]);
  eq("rs.repeat-head", residue.detect("今天的班上的我真想辞职呀", ["今天的班上的我真想跑路"]), ["repeats"]);
  eq("rs.repeat-punct", residue.detect("今晚想吃什么好呢！", ["今晚想吃什么好呢。"]), ["repeats"]);
  eq("rs.repeat-short", residue.detect("哈哈", ["哈哈"]), []);
  eq("rs.repeat-diff", residue.detect("今晚想吃什么好呢", ["中午吃过了呀"]), []);

  // emoji 点缀（v1.13.0）：多句过半尾带 emoji / 总量爆表算 AI 味；脉冲式（单句连发、少数句尾）不算
  eq("rs.emoji-spam", residue.detect("今天好累哦😊。下班了啦✨。想吃火锅🔥。你人呢🎉", []), ["emojispam"]);
  eq("rs.emoji-burst", residue.detect("哈哈哈哈😂😂😂😂😂", []), ["emojispam"]);
  eq("rs.emoji-pulse", residue.detect("救命明天周会又要过稿了😤😤。完了。没事，说完就好啦。", []), []);
  ok("rs.block-emoji", (() => {
    wx.setStorageSync(residue.KEY, { at: now, tells: ["emojispam"] });
    const b = residue.block(now + 60 * 1000);
    delete storage[residue.KEY];
    return b.indexOf("每句话尾巴上都挂着 emoji") >= 0 && b.indexOf("别拿来当句号") >= 0;
  })());

  // 脏记/净销 + 注入块：脏了带提醒，6 小时过期，干净回复即清
  delete storage[residue.KEY];
  eq("rs.record-dirty", residue.record(dirtyQ, [], now), ["endsQuestion"]);
  eq("rs.storage-tells", storage[residue.KEY].tells, ["endsQuestion"]);
  ok("rs.block-on", residue.block(now + 60 * 1000).indexOf("回复卫生提醒") >= 0 &&
    residue.block(now + 60 * 1000).indexOf("结尾还带上了问句") >= 0);
  wx.setStorageSync(residue.KEY, { at: now - residue.TTL - 1000, tells: ["endsQuestion"] });
  eq("rs.block-expired", residue.block(now), "");
  eq("rs.record-clean", residue.record(clean, [], now), []);
  eq("rs.block-clean", residue.block(now), "");

  // 编排层闭环：脏回复入账 → 下一轮 payload 带纠偏 → 干净回复自动销账后静默
  delete storage[residue.KEY];
  delete storage[memory.MEMORY_KEY];
  const raw = [];
  wx.request = (opts) => raw.push(opts);
  const settings = { apiBase: "https://x", apiKey: "k", model: "m" };
  const msgs1 = [
    { role: "user", content: "在吗", ts: now - H },
    { role: "ai", content: dirtyQ, ts: now - 30 * 60 * 1000 }
  ];
  const p1 = chatFlow.consolidateRound(settings, msgs1, 0, 0, now);
  raw[0].success({ data: { choices: [{ message: { content: "{\"add\":[],\"del\":[]}" } }] } });
  await p1;
  eq("rs.cf-recorded", storage[residue.KEY].tells, ["endsQuestion"]);
  const payload1 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" }, msgs1, async () => "", "", now);
  ok("rs.cf-payload", payload1[0].content.indexOf("回复卫生提醒") >= 0);
  const msgs2 = msgs1.concat([
    { role: "user", content: "还好", ts: now - 10 * 60 * 1000 },
    { role: "ai", content: clean, ts: now - 5 * 60 * 1000 }
  ]);
  const p2 = chatFlow.consolidateRound(settings, msgs2, 1, 0, now);
  raw[1].success({ data: { choices: [{ message: { content: "{\"add\":[],\"del\":[]}" } }] } });
  await p2;
  ok("rs.cf-cleared", !storage[residue.KEY]);
  const payload2 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" }, msgs2, async () => "", "", now);
  ok("rs.cf-payload-silent", payload2[0].content.indexOf("回复卫生提醒") < 0);
  // 防复读闭环（v1.5.7）：同一句 AI 话说两遍 → 第二轮记 repeats → payload 带纠偏
  delete storage[residue.KEY];
  const rep = "那今天早点睡吧，晚安好梦";
  const rm1 = [{ role: "user", content: "困了", ts: now - H }, { role: "ai", content: rep, ts: now - 30 * 60 * 1000 }];
  const q1 = chatFlow.consolidateRound(settings, rm1, 2, 0, now);
  raw[2].success({ data: { choices: [{ message: { content: "{\"add\":[],\"del\":[]}" } }] } });
  await q1;
  ok("rs.repeat-first-clean", !storage[residue.KEY]);
  const rm2 = rm1.concat([{ role: "user", content: "还是困", ts: now - 10 * 60 * 1000 }, { role: "ai", content: rep + "呀", ts: now - 5 * 60 * 1000 }]);
  const q2 = chatFlow.consolidateRound(settings, rm2, 3, 0, now);
  raw[3].success({ data: { choices: [{ message: { content: "{\"add\":[],\"del\":[]}" } }] } });
  await q2;
  eq("rs.repeat-recorded", storage[residue.KEY].tells, ["repeats"]);
  const payload3 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" }, rm2, async () => "", "", now);
  ok("rs.repeat-payload", payload3[0].content.indexOf("又说了一遍") >= 0);
  delete storage[residue.KEY];
  delete wx.request;
  delete storage[memory.MEMORY_KEY];
  store.clearHistory();
});

// ---- 36. schedule.tuneDelta：日程×情绪（v1.5.6：忙里被逗是偷闲/忙时添堵更烦/闲着被凶更委屈/睡着接不住）----
asyncTests.push(async function testTuneDelta() {
  const schedule = require("../miniprogram/utils/schedule");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const now = new Date("2026-11-26T10:00:00").getTime(); // 工作日上午
  const pos = { dv: 0.12, de: 0.12, dc: 0.2, why: "他有好消息", src: "rule" };
  const neg = { dv: -0.3, de: 0.12, dc: -1, why: "他冲你发火", src: "rule" };

  // 忙（档2）：正向加成、负向更刺
  const bp = schedule.tuneDelta(pos, 2);
  eq("td.busy-pos-dv", Math.round(bp.dv * 100) / 100, 0.16);
  ok("td.busy-pos-why", bp.why.indexOf("忙里被逗") >= 0);
  const bn = schedule.tuneDelta(neg, 2);
  eq("td.busy-neg-dv", Math.round(bn.dv * 100) / 100, -0.34);
  ok("td.busy-neg-why", bn.why.indexOf("添堵") >= 0);
  // 闲（档0）：被凶更委屈
  eq("td.idle-neg-dv", Math.round(schedule.tuneDelta(neg, 0).dv * 100) / 100, -0.36);
  ok("td.idle-neg-why", schedule.tuneDelta(neg, 0).why.indexOf("委屈") >= 0);
  // 睡（档3）：甜头减半、被吵更不痛快
  eq("td.asleep-pos-dv", schedule.tuneDelta(pos, 3).dv, 0.06);
  eq("td.asleep-neg-dv", Math.round(schedule.tuneDelta(neg, 3).dv * 100) / 100, -0.35);
  ok("td.asleep-neg-why", schedule.tuneDelta(neg, 3).why.indexOf("吵") >= 0);
  // 普通（档1）不动；null 透传；纯函数不动原对象
  eq("td.normal-pos", schedule.tuneDelta(pos, 1).dv, 0.12);
  eq("td.normal-neg", schedule.tuneDelta(neg, 1).dv, -0.3);
  eq("td.null", schedule.tuneDelta(null, 2), null);
  eq("td.pure", pos.dv, 0.12);

  // 编排接线：忙的时段里他说好话，事件账本带「忙里被逗」
  delete storage[schedule.KEY];
  const lines = schedule.templateLines(now); // 工作日模板，10:00 → 上午的活儿（档2）
  wx.setStorageSync(schedule.KEY, { date: schedule.dayKey(now), lines: lines, src: "tpl" });
  delete storage["aigf_mood"];
  const r = chatFlow.onUserText("太棒了，搞定啦", now);
  const ev = (r.mood.events || []).slice(-1)[0];
  ok("td.cf-event", !!ev && ev.why.indexOf("忙里被逗") >= 0 && ev.dv > 0.12);
  // 对照：同样的时刻换成睡着活动，甜头减半
  const asleepLines = schedule.templateLines(now).map((l) =>
    l.f <= 600 && l.t > 600 ? { f: l.f, t: l.t, a: "睡着" } : l);
  wx.setStorageSync(schedule.KEY, { date: schedule.dayKey(now), lines: asleepLines, src: "tpl" });
  delete storage["aigf_mood"];
  const r2 = chatFlow.onUserText("太棒了，搞定啦", now);
  const ev2 = (r2.mood.events || []).slice(-1)[0];
  ok("td.cf-asleep", !!ev2 && ev2.why.indexOf("甜头接不住") >= 0 && ev2.dv < ev.dv);
  delete storage[schedule.KEY];
  store.clearHistory();
});

// ---- 37. mood.echoBlock：心情涟漪（v1.5.8，ai-town 记忆在场：强开心 8h 内带着劲头聊）----
asyncTests.push(async function testEchoBlock() {
  const mood = require("../miniprogram/utils/mood");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const now = new Date("2026-11-26T21:00:00").getTime();
  const H = 3600 * 1000;
  const base = { valence: 0.2, energy: 0.6, closeness: 30, updatedAt: now, events: [] };

  eq("eb.none", mood.echoBlock(base, now), "");
  eq("eb.weak", mood.echoBlock(Object.assign({}, base, { events: [{ t: now - H, dv: 0.1, de: 0, dc: 0, why: "他敷衍你" }] }), now), "");
  eq("eb.old", mood.echoBlock(Object.assign({}, base, { events: [{ t: now - 9 * H, dv: 0.2, de: 0, dc: 0, why: "他有好消息" }] }), now), "");
  eq("eb.no-why", mood.echoBlock(Object.assign({}, base, { events: [{ t: now - H, dv: 0.2, de: 0, dc: 0, src: "drift" }] }), now), "");
  const b = mood.echoBlock(Object.assign({}, base, { events: [
    { t: now - 5 * H, dv: 0.05, de: 0, dc: 0, why: "太小不算" },
    { t: now - 2 * H, dv: 0.27, de: 0.15, dc: 0.4, why: "他有好消息；他撩你" }
  ] }), now);
  ok("eb.hit", b.indexOf("【心里的余温】") >= 0 && b.indexOf("他有好消息") >= 0);
  ok("eb.when", b.indexOf("刚才") >= 0 || b.indexOf("几小时前") >= 0);
  ok("eb.no-digit", !/\d/.test(b));
  eq("eb.null", mood.echoBlock(null, now), "");

  // 编排接线：账里有强开心 → payload 带余温
  const seeded = Object.assign({}, base, { events: [{ t: now - H, dv: 0.2, de: 0.1, dc: 0.3, why: "他有好消息" }] });
  wx.setStorageSync(mood.MOOD_KEY, seeded);
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [{ role: "user", content: "在吗", ts: now }],
    async () => "", "", now
  );
  ok("eb.cf-payload", payload[0].content.indexOf("【心里的余温】") >= 0);
  delete storage[mood.MOOD_KEY];
  store.clearHistory();
});

// ---- 38. milestone.js：你们的日子（v1.5.9：最早一条消息当锚，里程碑日才提，文字不带数字）----
asyncTests.push(async function testMilestone() {
  const milestone = require("../miniprogram/utils/milestone");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const now = new Date("2026-11-26T20:00:00").getTime();
  const D = 24 * 3600 * 1000;
  const u = (ts) => ({ role: "user", content: "在吗", ts: ts });

  eq("ms.none", milestone.block([], now), "");
  eq("ms.not", milestone.block([u(now - 5 * D), u(now)], now), "");
  eq("ms.off-by-one", milestone.block([u(now - 31 * D)], now), "");
  ok("ms.week", milestone.block([u(now - 7 * D)], now).indexOf("满一周") >= 0);
  ok("ms.month", milestone.block([u(now - 30 * D)], now).indexOf("满一个月") >= 0);
  ok("ms.hundred", milestone.block([u(now - 100 * D)], now).indexOf("满一百天") >= 0);
  ok("ms.year", milestone.block([u(now - 365 * D)], now).indexOf("满一整年") >= 0);
  eq("ms.milestone-word", milestone.milestoneWord([u(now - 100 * D + 30 * 60 * 1000)], now), "一百天"); // 当天任意时刻都算
  eq("ms.first-min", milestone.firstTs([u(now), { role: "ai", content: "嗯", ts: now - 2 * D }, { content: "无时间" }]), now - 2 * D);
  const b = milestone.block([u(now - 100 * D)], now);
  ok("ms.no-digit", !/\d/.test(b));
  ok("ms.humble", b.indexOf("别大张旗鼓") >= 0);

  // 编排接线：认识满一百天的历史 → payload 带你们的日子
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [u(now - 100 * D), u(now)],
    async () => "", "", now
  );
  ok("ms.cf-payload", payload[0].content.indexOf("你们今天正好认识满") >= 0);
  store.clearHistory();
});

// ---- 39. diary.js：她的小日记（v1.5.10，GA reflection：当天一句没说出口的心里话，失败落空不重试）----
asyncTests.push(async function testDiary() {
  const diary = require("../miniprogram/utils/diary");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const schedule = require("../miniprogram/utils/schedule");
  const H = 3600 * 1000;
  const now = new Date("2026-11-27T21:00:00").getTime();
  const cfg = { apiBase: "https://x", apiKey: "k", model: "m" };
  const u = (content, ts) => ({ role: "user", content: content, ts: ts });
  const a = (content, ts) => ({ role: "ai", content: content, ts: ts });

  // 无配置/无对话 → 不发请求不落库
  delete storage[diary.KEY];
  eq("di.load-empty", diary.load(), null);
  eq("di.refresh-noapi", await diary.refresh(null, [u("hi", now)], now), false);
  eq("di.refresh-nochat", await diary.refresh(cfg, [], now), false);
  eq("di.load-after-guard", diary.load(), null);

  // 当天已有（含空标记）→ 不再复盘
  wx.setStorageSync(diary.KEY, { date: diary.dayKey(now), text: "旧念头" });
  eq("di.refresh-cached", await diary.refresh(cfg, [u("hi", now)], now), false);

  // 复盘成功：prompt 带角色对话 + 第一人称要求；引号剥掉落库；注入块干净
  delete storage[diary.KEY];
  const raw1 = [];
  wx.request = (opts) => raw1.push(opts);
  const p1 = diary.refresh(cfg, [u("今天加班到好晚", now - H), a("辛苦啦，吃了没", now - H + 60000)], now);
  ok("di.prompt-exchange", raw1[0].data.messages[0].content.indexOf("他：今天加班到好晚") >= 0);
  ok("di.prompt-first", raw1[0].data.messages[0].content.indexOf("第一人称") >= 0);
  raw1[0].success({ data: { choices: [{ message: { content: "「今天有点想被夸夸」" } }] } });
  ok("di.saved", await p1);
  eq("di.load-text", diary.load().text, "今天有点想被夸夸");
  const b1 = diary.block(now);
  ok("di.block-hit", b1.indexOf("你今天的心里话") >= 0 && b1.indexOf("今天有点想被夸夸") >= 0);
  ok("di.block-no-digit", !/\d/.test(b1));
  eq("di.block-yesterday", diary.block(now - 24 * H), ""); // 昨天的日记不注入

  // 复盘失败：当天落空标记，不烧第二次
  delete storage[diary.KEY];
  const raw2 = [];
  wx.request = (opts) => raw2.push(opts);
  const p2 = diary.refresh(cfg, [u("hi", now)], now);
  raw2[0].fail({ errMsg: "request:fail" });
  ok("di.fail-marked", await p2);
  ok("di.fail-empty", diary.load() && diary.load().text === "");
  eq("di.fail-block", diary.block(now), "");
  const raw3 = [];
  wx.request = (opts) => raw3.push(opts);
  eq("di.fail-noretry", await diary.refresh(cfg, [u("hi", now)], now), false);
  eq("di.fail-noretry-raw", raw3.length, 0);

  // LLM 输出带数字 → 拒收落空标记（宁缺毋滥）
  delete storage[diary.KEY];
  const raw4 = [];
  wx.request = (opts) => raw4.push(opts);
  const p4 = diary.refresh(cfg, [u("hi", now)], now);
  raw4[0].success({ data: { choices: [{ message: { content: "23点了还没睡" } }] } });
  ok("di.digit-refused", await p4);
  ok("di.digit-empty", diary.load().text === "");

  // 编排接线：pageOpen 静默复盘 + 排程都发请求（v1.5.10 起带真配置，
  // 修了 schedule.refresh(null) 恒走模板的接线 bug：LLM 排程此前在生产从不触发）
  delete storage[diary.KEY];
  delete storage[schedule.KEY];
  store.clearHistory();
  store.saveHistory([u("今天好累", now - H), a("早点休息呀", now - H + 60000)]);
  const tOpen = new Date("2026-11-27T21:30:00").getTime();
  const raw6 = [];
  wx.request = (opts) => raw6.push(opts);
  chatFlow.pageOpen(tOpen);
  const hasPrompt = (o, word) => o && o.data && o.data.messages && o.data.messages[0].content.indexOf(word) >= 0;
  const dreq = raw6.find((o) => hasPrompt(o, "心里话"));
  ok("di.cf-diary-req", dreq);
  const sreq = raw6.find((o) => hasPrompt(o, "排今天"));
  ok("di.cf-sched-req", sreq);
  dreq.success({ data: { choices: [{ message: { content: "想跟他说今天这句" } }] } });
  sreq.success({ data: { choices: [{ message: { content: "" } }] } }); // 排程失败 → 模板兜底
  await new Promise((r) => setTimeout(r, 0));
  eq("di.cf-saved", diary.load().text, "想跟他说今天这句");
  const p = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    store.loadHistory(), async () => "", "", tOpen
  );
  ok("di.cf-payload", p[0].content.indexOf("你今天的心里话") >= 0);
  ok("di.cf-sched-tpl", p[0].content.indexOf("【你此刻的生活】") >= 0);

  delete wx.request;
  delete storage[diary.KEY];
  delete storage[schedule.KEY];
  store.clearHistory();
});

// ---- 40. persona.js：她的世界（v1.6.0 人物志：量级 100× + selective 注入 + 轮换在场）----
asyncTests.push(async function testPersona() {
  const persona = require("../miniprogram/utils/persona");
  // 量级账本：旧 personaPrompt 基线 710 字 × 100（用户批「设定太单薄」的治病底线）
  ok("ps.scale-100x", persona.totalLen() >= 71000);
  ok("ps.lore-count", persona.LORE.length >= 60);
  const t1 = new Date("2026-11-25T21:00:00").getTime();
  // 卷形体检：id/keys 齐全、单卷 ≥300 字、无编辑残留脏串、id 唯一
  const ids = new Set();
  let shape = true, clean = true;
  persona.LORE.forEach((v) => {
    if (!v.id || !v.keys || !v.keys.length || !v.text || v.text.length < 300) shape = false;
    if (v.text && (v.text.indexOf("LORE.push") >= 0 || v.text.indexOf("}));") >= 0)) clean = false;
    ids.add(v.id);
  });
  ok("ps.vol-shape", shape);
  ok("ps.vol-no-stray", clean);
  ok("ps.vol-id-unique", ids.size === persona.LORE.length);
  // 常驻：CORE 总纲 + FAQ 答问铁律永远在（治打转转的对照教材不许缺席）
  const base = persona.block(null, t1);
  ok("ps.block-core", base.indexOf("【你是谁") >= 0);
  ok("ps.block-faq", base.indexOf("【问话怎么接") >= 0);
  // selective（SillyTavern 世界书模式）：聊到家里人才翻家庭卷；没聊到不带
  ok("ps.block-hit-fam", persona.block("我妈最近身体不太好，想回趟老家", t1).indexOf("【你的家庭】") >= 0);
  ok("ps.block-no-leak", base.indexOf("【你的家庭】") < 0);
  // hits：返回卷 id 数组；空输入零命中；同卷多关键词只算一命
  ok("ps.hits-shape", persona.hits("我爸妈").indexOf("family") >= 0);
  ok("ps.hits-empty", persona.hits("").length === 0 && persona.hits(null).length === 0);
  const dhit = persona.hits("我爸我妈老家过年亲戚弟弟外婆");
  ok("ps.hits-dedup", dhit.length === new Set(dhit).size);
  // 上限三卷防 prompt 失控：拼 6 个不同卷的首关键词，命中 ≥4 也最多带三卷
  const seedKeys = [];
  persona.LORE.forEach((v) => { const k = v.keys[0]; if (seedKeys.indexOf(k) < 0 && seedKeys.length < 6) seedKeys.push(k); });
  ok("ps.hits-many", persona.hits(seedKeys.join("")).length >= 4);
  const big = persona.block(seedKeys.join(""), t1);
  let carried = 0;
  persona.LORE.slice(0, 8).forEach((v) => { if (big.indexOf(v.text.slice(0, 12)) >= 0) carried += 1; });
  ok("ps.block-cap3", carried <= 3);
  // 轮换在场（ai-town 记忆在场的人物志版）：一卷不命中时按小时带一卷，同小时稳定
  ok("ps.rotate-stable", persona.rotate(t1) === persona.rotate(t1 + 5 * 60000));
  ok("ps.rotate-reg", persona.LORE.indexOf(persona.rotate(t1)) >= 0);
  // 纯函数：同输入同输出，她的世界不掷骰子
  ok("ps.block-pure", persona.block("我爸妈", t1) === persona.block("我爸妈", t1));
  // 编排接线：buildPayload 系统提示词带着她的世界（防 require 被哪次重构摘掉）
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const pay = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" }, [], async () => "", "", t1
  );
  ok("ps.cf-wired", pay[0].content.indexOf("【她的世界】") >= 0);
});

// ---- 41. 检索升级（v1.7.0，对齐 SillyTavern vectorized / mem0 multi-signal）----
// bigram 相关度评分 + vecstore 语义召回（关键词的附加路径）+ 失败静默降级
asyncTests.push(async function testRetrieval() {
  const persona = require("../miniprogram/utils/persona");
  const vecstore = require("../miniprogram/utils/vecstore");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const t1 = new Date("2026-11-26T10:00:00").getTime();

  // 评分：卷文自相似必居首；空/超短不出分；再多命中也只取前三
  const self = persona.rank(persona.LORE[0].text.slice(0, 60), 3);
  ok("rt.rank-self", self.length > 0 && self[0].id === persona.LORE[0].id);
  ok("rt.rank-short", persona.rank("").length === 0 && persona.rank("嗯").length === 0);
  const five = persona.rank(persona.LORE.slice(0, 5).map((v) => v.text.slice(0, 40)).join(""), 3);
  ok("rt.rank-cap3", five.length === 3);

  // 三级选择：命中走 keyword；两手空空走 rotate；废话免检索
  const svKw = persona.selectVolumes(persona.LORE[0].keys[0] || persona.LORE[0].text.slice(0, 20), t1);
  ok("rt.select-kw", svKw.source === "keyword" && svKw.volumes.length >= 1);
  const svRot = persona.selectVolumes("", t1);
  ok("rt.select-rotate", svRot.source === "rotate" && svRot.volumes.length === 1);
  ok("rt.trivial", persona.isTrivial("嗯嗯好的") && persona.isTrivial("哦哦") && !persona.isTrivial("外婆最近身体怎么样"));

  // vecstore.cosine 数学正确性
  ok("rt.cos", vecstore.cosine([1, 0], [1, 0]) === 1 && vecstore.cosine([1, 0], [0, 1]) === 0 && vecstore.cosine([1, 0], [-1, 0]) === -1);

  // 语义召回（假 embedding：按「画/外婆/球」出现次数定向）：关键词零命中也能捞回家庭卷
  delete storage[vecstore.KEY];
  function occ(t, w) {
    let n = 0;
    for (let i = t.indexOf(w); i >= 0; i = t.indexOf(w, i + 1)) n += 1;
    return n;
  }
  function fakeVec(t) {
    return [occ(t, "画"), occ(t, "外婆"), occ(t, "球")];
  }
  const vols = persona.LORE.map((v) => ({ id: v.id, text: v.text }));
  let apiCalls = [];
  function fakeApi(opts) {
    apiCalls.push(opts);
    const data = opts.data.input.map((t, i) => ({ index: i, embedding: fakeVec(t) }));
    opts.success({ data: { data } });
  }
  wx.request = fakeApi;
  // 检索机制（合成向量直注缓存，钉死 cosine 排序/门槛/截断）：查 [1,0,0] → va(1.0)、
  // vb(0.9) 过门槛，vc 正交、vd 零向量被滤掉
  const synth = [{ id: "va", text: "aaa" }, { id: "vb", text: "bbb" }, { id: "vc", text: "ccc" }, { id: "vd", text: "ddd" }];
  storage[vecstore.KEY] = { v: vecstore.VERSION, n: 4, len: 12, at: 0, items: [
    { id: "va", vec: [1, 0, 0] }, { id: "vb", vec: [0.9, 0.1, 0] }, { id: "vc", vec: [0, 0, 1] }, { id: "vd", vec: [0, 0, 0] }
  ] };
  wx.request = (opts) => {
    apiCalls.push(opts);
    opts.success({ data: { data: [{ index: 0, embedding: [1, 0, 0] }] } });
  };
  const picked = await vecstore.pick("查询", synth, { siliconKey: "k" });
  ok("rt.pick-top", JSON.stringify(picked) === '["va","vb"]');
  // 端到端 semanticPick：真 70 卷 + 真（词面假）embedding，返回合法卷对象数组
  delete storage[vecstore.KEY];
  wx.request = fakeApi;
  const sem = await persona.semanticPick("外婆身体还好吗", { siliconKey: "k" });
  ok("rt.semantic-recall", sem !== null && sem.length <= 3 && sem.every((v) => v.text.indexOf("【") === 0));
  // 缓存生效：第二次查询只多 1 个请求（卷向量不重建）
  const afterFirst = apiCalls.length;
  await persona.semanticPick("还是说外婆", { siliconKey: "k" });
  ok("rt.semantic-cache", apiCalls.length === afterFirst + 1);
  // 降级三连：请求失败 / 无 key → null 或空，不抛错不发请求
  wx.request = () => { throw new Error("net"); };
  ok("rt.semantic-nonet", (await persona.semanticPick("外婆", { siliconKey: "k" })) === null);
  apiCalls = [];
  wx.request = fakeApi;
  ok("rt.semantic-nokey", (await persona.semanticPick("外婆", {})) === null && apiCalls.length === 0);

  // 编排接线：轮换态且非废话 → 语义召回发起（建索引 7 批 + 查询 1 次）；命中/废话不发请求
  delete storage[vecstore.KEY];
  apiCalls = [];
  const hist1 = [{ role: "user", content: "qwertyuiop", ts: t1 }];
  const pay1 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k", siliconKey: "k" }, hist1, async () => "", "", t1
  );
  ok("rt.cf-semantic-fired", apiCalls.length >= 8 && pay1[0].content.indexOf("【她的世界】") >= 0);
  const after2 = apiCalls.length;
  await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k", siliconKey: "k" }, hist1, async () => "", "", t1
  );
  ok("rt.cf-cache", apiCalls.length === after2 + 1); // 只多查询那次
  apiCalls = [];
  const hist2 = [{ role: "user", content: "我妈最近身体不太好", ts: t1 }];
  await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k", siliconKey: "k" }, hist2, async () => "", "", t1
  );
  ok("rt.cf-kw-skip", apiCalls.length === 0); // 关键词命中走快路径，不发 embedding 请求
  const hist3 = [{ role: "user", content: "嗯嗯好的", ts: t1 }];
  await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k", siliconKey: "k" }, hist3, async () => "", "", t1
  );
  ok("rt.cf-trivial-skip", apiCalls.length === 0);
  // scan depth（ST 对应项）：关键词命中看的是最近 3 条，不只最后一条
  const hist4 = [
    { role: "user", content: "嗯嗯好的", ts: t1 - 2 * 60000 },
    { role: "user", content: "我妈最近身体不太好", ts: t1 - 60000 },
    { role: "user", content: "qwertyuiop", ts: t1 }
  ];
  const pay4 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k", siliconKey: "k" }, hist4, async () => "", "", t1
  );
  ok("rt.cf-scan-depth", pay4[0].content.indexOf("【你的家庭】") >= 0);
});

// 页面审计（v1.4.9 铁规）：chat.js 只许渲染+wx 胶水，引擎模块一律经 chatFlow——防逻辑又长回页面
(function testPageAudit() {
  const fs = require("fs");
  const src = fs.readFileSync("miniprogram/pages/chat/chat.js", "utf8");
  const banned = [
    "utils/mood", "utils/trending", "utils/geo", "utils/memory", "utils/chatPayload",
    "wx.request", "appraiseRound", "applyDelta", "absenceDelta", "moodBlock", "placeBlock",
    "cityBlock", "weatherBlock", "shouldGreet", "userCityFromText", "wishFromText"
  ];
  banned.forEach((bad, i) => ok("audit.chat-" + i, src.indexOf(bad) < 0));
})();

// 页面审计·主页/朋友圈（v1.8.0）：新页同样只做渲染+wx 胶水；人设事实必须走 persona.PROFILE，
// 页面与 wxml 不许复制人设文本（「小雅」「画插画的」等只许在 persona.js 出现一份）。
(function testProfileMomentsAudit() {
  const fs = require("fs");
  const read = (p) => {
    try { return fs.readFileSync(p, "utf8"); } catch (e) { return ""; }
  };
  const appJson = read("miniprogram/app.json");
  ok("audit.app-pages", appJson.indexOf("pages/profile/profile") >= 0 && appJson.indexOf("pages/moments/moments") >= 0);

  const pj = read("miniprogram/pages/profile/profile.js");
  ok("audit.persona-emoji-core", read("miniprogram/utils/persona.js").indexOf("你发 emoji 的度量衡") >= 0 && read("miniprogram/utils/residue.js").indexOf("emojispam") >= 0);
  ok("audit.profile-fact-src", pj.indexOf("persona.PROFILE") >= 0);
  ok("audit.profile-mood", pj.indexOf("mood.moodTier") >= 0);
  ok("audit.profile-city", pj.indexOf("herCity") >= 0);
  ok("audit.profile-diary", pj.indexOf("diary.loadArchive") >= 0);
  ok("audit.profile-gallery", pj.indexOf("store.loadGallery") >= 0);
  ["小雅", "画插画的", "游戏公司插画师", "十月十七"].forEach((bad, i) =>
    ok("audit.profile-no-dup-" + i, pj.indexOf(bad) < 0));

  const mj = read("miniprogram/pages/moments/moments.js");
  ok("audit.moments-diary-src", mj.indexOf("diary.loadArchive") >= 0);
  ok("audit.moments-name-src", mj.indexOf("persona.PROFILE.name") >= 0);

  const mw = read("miniprogram/pages/moments/moments.wxml");
  ok("audit.moments-wxml-bind", mw.indexOf("{{name}}") >= 0 && mw.indexOf("{{item.text}}") >= 0);

  const cw = read("miniprogram/pages/chat/chat.wxml");
  ok("audit.chat-avatar-entry", cw.indexOf("bindtap=\"onAvatarTap\"") >= 0);
  ok("audit.chat-pat-line", cw.indexOf("kind === 'pat'") >= 0);
  const cj = read("miniprogram/pages/chat/chat.js");
  ok("audit.chat-pat-mood", cj.indexOf("chatFlow.pat(") >= 0);
  ok("audit.chat-pat-pending", cj.indexOf("_patPending") >= 0);
})();

// 页面审计·微信外壳（v1.9.0）：外围三页微信原生化后的 UI 契约——
// 聊天页只留消息能力（特有功能入口外迁资料页）、custom 导航、颜色走 --wx token 不许硬编码。
(function testWechatShellAudit() {
  const fs = require("fs");
  const read = (p) => {
    try { return fs.readFileSync(p, "utf8"); } catch (e) { return ""; }
  };
  const cw = read("miniprogram/pages/chat/chat.wxml");
  // 特有功能入口外迁：聊天页 wxml 不再有相册/设置直入（⊕ 面板只管消息能力）
  ok("audit.chat-no-gallery-entry", cw.indexOf("goGallery") < 0);
  ok("audit.chat-no-settings-entry", cw.indexOf("goSettings") < 0);
  ok("audit.chat-no-welcome", cw.indexOf("welcome") < 0);
  ok("audit.chat-plus-panel", cw.indexOf("togglePlus") >= 0 && cw.indexOf("onPlusPhoto") >= 0);
  ok("audit.chat-photo-via-plus", cw.indexOf("bindtap=\"sendPhoto\"") < 0);
  ok("audit.chat-custom-nav", read("miniprogram/pages/chat/chat.json").indexOf("navigationStyle") >= 0);
  ok("audit.moments-custom-nav", read("miniprogram/pages/moments/moments.json").indexOf("navigationStyle") >= 0);
  ok("audit.moments-scroll-nav", read("miniprogram/pages/moments/moments.js").indexOf("onPageScroll") >= 0);
  // 特有功能新家：资料页承载朋友圈/心动相册/设置入口
  const pw = read("miniprogram/pages/profile/profile.wxml");
  ok("audit.profile-settings-entry", pw.indexOf("bindtap=\"goSettings\"") >= 0);
  ok("audit.profile-moments-entry", pw.indexOf("bindtap=\"goMoments\"") >= 0);
  ok("audit.profile-gallery-entry", pw.indexOf("bindtap=\"goGallery\"") >= 0);
  // WeUI token 层在位 + 聊天页颜色一律 token（气泡绿不许硬编码）
  const aw = read("miniprogram/app.wxss");
  ok("audit.wx-token-layer", aw.indexOf("--wx-bubble-me") >= 0 && aw.indexOf("#95ec69") >= 0);
  ok("audit.wx-token-dark", aw.indexOf("prefers-color-scheme") >= 0 && aw.indexOf("#111111") >= 0);
  const cwx = read("miniprogram/pages/chat/chat.wxss");
  ok("audit.chat-token-only", cwx.indexOf("var(--wx-bubble-me)") >= 0 && cwx.indexOf("#95ec69") < 0);
  // 主题导航 token 供资料页/设置/相册三页引用
  const tj = read("miniprogram/theme.json");
  ok("audit.theme-nav-profile", tj.indexOf("navProfileBg") >= 0 && tj.indexOf("navProfileTxt") >= 0);
  ["profile/profile.json", "settings/settings.json", "gallery/gallery.json"].forEach((p, i) =>
    ok("audit.theme-ref-" + i, read("miniprogram/pages/" + p).indexOf("@navProfileBg") >= 0));
})();

// ── v1.10.0 她翻聊天记录：historySearch 检索 + chatFlow 围栏注入 ──
(() => {
  const fs = require("fs");
  const read = (p) => fs.readFileSync(p, "utf8");
  const hs = require("../miniprogram/utils/historySearch");
  const H = [
    { role: "user", content: "我们去桂林玩了一趟，漓江太美了", ts: 1700000000000 },
    { role: "ai", content: "是啊，漓江的日出我到现在都记得", ts: 1700000001000 },
    { role: "user", content: "后来你还说想再去一次呢", ts: 1700000002000 },
    { role: "user", content: "明天要开会，好烦", ts: 1700000010000 },
    { role: "ai", content: "加油呀", ts: 1700000011000 }
  ];
  const r1 = hs.searchHistory(H, "桂林漓江那趟旅行", { excludeCount: 0 });
  ok("hs.and-hit", r1 && r1.mode === "and" && r1.hits.length === 2);
  // AND 零命中 → OR 放宽：命中任一词即收，强命中优先
  const r2 = hs.searchHistory(H, "开会 桂林 完全不存在的词", { excludeCount: 0 });
  ok("hs.or-relax", r2 && r2.mode === "or" && r2.hits.length === 2 && r2.hits[0].text.indexOf("桂林") >= 0);
  // 问历史意图 boost：单词命中也收
  const r3 = hs.searchHistory(H, "还记得桂林吗", { excludeCount: 0 });
  ok("hs.hint-boost", r3 && r3.hits.length === 2 && hs.isHistoryQuery("还记得桂林吗"));
  // excludeCount 排除近段（已落上下文窗口的不重复注入）
  ok("hs.exclude-recent", hs.searchHistory(H, "开会加油", { excludeCount: 3 }) === null);
  // 停用词滤除：全泛词 query 直接放弃检索
  ok("hs.stopwords-null", hs.searchHistory(H, "上次之前以前聊过", { excludeCount: 0 }) === null);
  // bigram 兜改写：query「去桂林」vs 原文「去了桂林」靠 2 字滑窗命中
  ok("hs.bigram-rewrite", hs.searchHistory(H, "去桂林的日出", { excludeCount: 0 }) !== null);
  // failed/纯图消息跳过
  const Hf = H.concat([
    { role: "user", content: "桂林好棒", ts: 1700000020000, failed: true },
    { role: "user", content: "", imgPath: "wxfile://x.jpg", ts: 1700000021000 }
  ]);
  const r4 = hs.searchHistory(Hf, "桂林", { excludeCount: 0 });
  ok("hs.skip-failed-img", r4 && r4.hits.every((h) => h.text.indexOf("好棒") < 0) && r4.hits.length === 1);
  // 保护性截断 + 上限取最新
  const long = "啊".repeat(1300) + "桂林";
  const Hl = Array.from({ length: 11 }, (_, i) => ({
    role: "user", content: "闲聊" + i + " 提到玩具", ts: 17000000 + i * 1000
  }));
  Hl.push({ role: "user", content: long, ts: 17000020000 });
  const r5 = hs.searchHistory(Hl, "桂林", { excludeCount: 0 });
  ok("hs.text-cap", r5 && r5.hits.length === 1 && r5.hits[0].text.length === hs.MAX_TEXT + 1 && r5.hits[0].text.endsWith("…"));
  const r6 = hs.searchHistory(Hl, "玩具变形金刚去公园", { excludeCount: 0 });
  ok("hs.cap-latest", r6 && r6.hits.length === hs.MAX_HITS && r6.hits[r6.hits.length - 1].text.indexOf("玩具") >= 0 && r6.hits[0].text.indexOf("闲聊") >= 0);
  // 围栏注入块：System note + history-context + 防编造提示 + 日期/说话人定位
  const b = hs.historyBlock(r1.hits);
  ok("hs.fence", b.indexOf("<history-context>") >= 0 && b.indexOf("[System note:") >= 0 && b.indexOf("不要编造") >= 0 && b.indexOf("[2023-11-15 他]") >= 0 && b.indexOf("[2023-11-15 你]") >= 0);
  ok("hs.empty-block", hs.historyBlock([]) === "" && hs.historyBlock(null) === "");
  // 注入管线在位：chatFlow 静默检索 + 排除近段 + 围栏落 sys
  const cf = read("miniprogram/utils/chatFlow.js");
  ok("audit.chatflow-history-search", cf.indexOf("historySearch.searchHistory(history, triggerText") >= 0 && cf.indexOf("excludeCount: limit") >= 0);
  ok("audit.chatflow-history-block", cf.indexOf("historySearch.historyBlock(found.hits)") >= 0 && cf.indexOf("histBlock +") >= 0);
})();

// ── v1.11.0 她的承诺账本：promises（Mirrai openLoops 反向）+ chatFlow.onAiReply 接线 ──
(() => {
  const fs = require("fs");
  const read = (p) => fs.readFileSync(p, "utf8");
  const pm = require("../miniprogram/utils/promises");
  wx.setStorageSync(pm.KEY, []); // 清库防跨块污染
  // 承诺句判定：时间词+动作词双条件
  ok("pm.pick-yes", pm.pickClause("下次带你去吃火锅") === "下次带你去吃火锅" && pm.pickClause("回头给你看我猫的照片") === "回头给你看我猫的照片");
  // 负例：条件句/疑问/太短/带数字/缺动作词/缺时间词
  ok("pm.pick-no", pm.pickClause("如果下次去北京给你带特产") === "" && pm.pickClause("周末去哪玩呀？") === "" && pm.pickClause("带你去") === "" && pm.pickClause("明天见你 3 次") === "" && pm.pickClause("明天去爬山") === "" && pm.pickClause("给你带点好的") === "");
  // 入账去重刷新 + 数字承诺不入账
  const t0 = 1700000000000;
  pm.fromAiText("真的，下次带你去吃火锅", t0);
  pm.fromAiText("骗你的？才没有。真的，下次带你去吃火锅", t0 + 1000);
  let list = pm.load();
  ok("pm.dedupe-refresh", list.length === 1 && list[0].at === t0 + 1000);
  pm.fromAiText("明天给你打 3 个电话", t0 + 2000);
  ok("pm.no-digit", pm.load().length === 1);
  // 容量上限：6 条入账只留最新 5 条
  wx.setStorageSync(pm.KEY, []);
  const words = ["逛展", "看海", "爬山", "做饭", "拍照", "钓鱼"];
  words.forEach((w, i) => pm.fromAiText("有空陪你" + w, t0 + 2000 + i));
  ok("pm.max-keep", pm.load().length === pm.MAX_KEEP && pm.load()[0].text === "有空陪你钓鱼");
  // 到期窗口（直接传 list，隔离 storage）：12h 内不提；12h 后提；提过 3 天内不重复；7 天淡忘
  const one = [{ text: "回头给你看我家的猫", at: t0, reminded: 0 }];
  ok("pm.too-soon", pm.due(one, t0 + 3600 * 1000) === null);
  ok("pm.due-after-12h", pm.due(one, t0 + 13 * 3600 * 1000) && pm.due(one, t0 + 13 * 3600 * 1000).text === "回头给我看我家的猫".replace("给我", "给你"));
  const reminded = [{ text: "回头给你看我家的猫", at: t0, reminded: t0 + 13 * 3600 * 1000 }];
  ok("pm.cool-3d", pm.due(reminded, t0 + 2 * 24 * 3600 * 1000) === null);
  ok("pm.drop-7d", pm.due(one, t0 + 20 * 24 * 3600 * 1000) === null);
  // 注入块文本（走 storage 全链路：铺一条到期承诺 → block 落 reminded）
  wx.setStorageSync(pm.KEY, [{ text: "下次带你去吃火锅", at: t0, reminded: 0 }]);
  const pb = pm.block(t0 + 13 * 3600 * 1000);
  ok("pm.block-text", pb.indexOf("【你答应他的事】") >= 0 && pb.indexOf("下次带你去吃火锅") >= 0 && pb.indexOf("别再当新事说") >= 0);
  ok("pm.block-once", pm.load()[0].reminded === t0 + 13 * 3600 * 1000 && pm.block(t0 + 14 * 3600 * 1000) === "");
  // 接线审计：chatFlow 编排 + 页面 finish 调用
  const cf2 = read("miniprogram/utils/chatFlow.js");
  ok("audit.chatflow-promises", cf2.indexOf("require(\"./promises\")") >= 0 && cf2.indexOf("promises.block(now0)") >= 0 && cf2.indexOf("function onAiReply") >= 0 && cf2.indexOf("promises.fromAiText(text, now0)") >= 0);
  const cj = read("miniprogram/pages/chat/chat.js");
  ok("audit.chat-onaireply-call", cj.indexOf("chatFlow.onAiReply(finalText, Date.now())") >= 0 && cj.indexOf("!failed") >= 0);
  // v1.12.0 时点感知接线 + onAiReply 必须真导出（v1.11.0 曾漏导出，页面调用 undefined 直接 TypeError）
  ok("audit.chatflow-greet-act", cf2.indexOf("schedule.actMoment(schedule.linesForNow(now0), now0)") >= 0 && cf2.indexOf("actLine") >= 0);
  ok("audit.chatflow-onaireply-export", typeof require("../miniprogram/utils/chatFlow").onAiReply === "function");
})();

// ── v1.14.0 她知道今天什么日子：festivals 静态日历 + chatFlow 注入 ──
(() => {
  const fs2 = require("fs");
  const read2 = (p) => fs2.readFileSync(p, "utf8");
  const fv = require("../miniprogram/utils/festivals");

  // 表本身：键形合法、条目形状合法（name/kind），量级 ≥30（两年规模、宁缺毋滥的上限由人审）
  eq("fv.shape", Object.keys(fv.FESTIVALS).every((k) => /^\d{4}-\d{2}-\d{2}$/.test(k) && fv.FESTIVALS[k].name && ["festival", "solar"].indexOf(fv.FESTIVALS[k].kind) >= 0), true);
  eq("fv.count", Object.keys(fv.FESTIVALS).length >= 30, true);

  // 命中：今天=冬至（节气）；明天=平安夜；普通日子静默
  const solstice = new Date("2026-12-22T15:00:00").getTime();
  const m1 = fv.match(solstice);
  eq("fv.today", m1 && m1.when === "today" && m1.name === "冬至" && m1.kind === "solar", true);
  ok("fv.block-solar", fv.block(solstice).indexOf("今天是冬至（节气）") >= 0 && fv.block(solstice).indexOf("南方家") >= 0 && fv.block(solstice).indexOf("别播报") >= 0);
  const eve = new Date("2026-12-23T20:00:00").getTime();
  eq("fv.tomorrow", fv.match(eve) && fv.match(eve).when === "tomorrow" && fv.match(eve).name === "平安夜", true);
  ok("fv.block-tomorrow", fv.block(eve).indexOf("明天是平安夜") >= 0);
  eq("fv.plain-day", fv.block(new Date("2026-11-25T20:00:00").getTime()), "");

  // 农历节日抽查（静态表逐条手填的成果）：2026 春节、2027 除夕/春节
  eq("fv.cny26", fv.match(new Date("2026-02-17T10:00:00").getTime()).name, "春节");
  eq("fv.cny27-eve", fv.match(new Date("2027-02-05T10:00:00").getTime()).name, "除夕");
  eq("fv.cny27", fv.match(new Date("2027-02-06T10:00:00").getTime()).name, "春节");

  // 编排接线审计：require + block 挂在 sysExtra 之前（注入铁律：软指令永远贴着人设走）
  const cf3 = read2("miniprogram/utils/chatFlow.js");
  ok("audit.chatflow-festivals", cf3.indexOf("require(\"./festivals\")") >= 0 && cf3.indexOf("festivals.block(now0)") >= 0 && cf3.indexOf("festivals.block(now0)") < cf3.indexOf("sysExtra ||"));
})();

asyncTests.push(async function testFestivalsPayload() {
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const store = require("../miniprogram/utils/store");
  const u = (ts) => ({ role: "user", content: "在吗", ts: ts });
  // 冬至当天 → payload 带【日历】
  const now = new Date("2026-12-22T20:00:00").getTime();
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [u(now - 3600 * 1000), u(now)],
    async () => "", "", now
  );
  ok("fv.cf-payload", payload[0].content.indexOf("【日历】今天是冬至（节气）") >= 0);
  // 普通日子 → payload 完全不带日历块（静默降级铁律）
  const plain = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [u(now), u(now + 1000)],
    async () => "", "", new Date("2026-11-25T20:00:00").getTime()
  );
  ok("fv.cf-plain-silent", plain[0].content.indexOf("【日历】") < 0);
  store.clearHistory();
});

// ── v1.15.0 她叫他什么：petname 关系阶段称呼 + chatFlow 注入 ──
(() => {
  const fs3 = require("fs");
  const read3 = (p) => fs3.readFileSync(p, "utf8");
  const pn = require("../miniprogram/utils/petname");
  const D = 24 * 3600 * 1000;
  const now = new Date("2026-11-26T20:00:00").getTime();
  const mk = (ts, n) => { const a = []; for (let i = 0; i < n; i += 1) a.push({ role: "user", content: "嗯", ts: ts }); return a; };

  // 深度现算（零状态）：空历史零值
  eq("pn.depth-empty", JSON.stringify(pn.depth([], now)), JSON.stringify({ days: 0, msgs: 0 }));
  // 阶段边界：old 需天数 AND 消息量（又久又密，宽进严出）；familiar/close 天数 OR 消息量
  const h90 = [{ role: "user", content: "嗨", ts: now - 95 * D }].concat(mk(now, 850));
  eq("pn.stage-old", pn.stage(h90, now).key, "old");
  const hSparse = [{ role: "user", content: "嗨", ts: now - 95 * D }, { role: "user", content: "嗯", ts: now }];
  eq("pn.stage-old-and-gate", pn.stage(hSparse, now).key, "close"); // 久但稀 → 不到 old
  const h30 = [{ role: "user", content: "嗨", ts: now - 35 * D }, { role: "user", content: "嗯", ts: now }];
  eq("pn.stage-close", pn.stage(h30, now).key, "close");
  eq("pn.stage-familiar-msgs", pn.stage(mk(now, 80), now).key, "familiar");
  eq("pn.stage-familiar-days", pn.stage([{ role: "user", content: "嗨", ts: now - 8 * D }], now).key, "familiar");
  eq("pn.stage-stranger", pn.stage([{ role: "user", content: "嗨", ts: now - 2 * D }], now).key, "stranger");

  // 注入块：阶段文案 + 认识天数；空会话静默
  const b2d = pn.block([{ role: "user", content: "嗨", ts: now - 2 * D }], now);
  ok("pn.block-stranger", b2d.indexOf("认识2天") >= 0 && b2d.indexOf("别乱起昵称") >= 0);
  ok("pn.block-close", pn.block(h30, now).indexOf("恋人感") >= 0 && pn.block(h30, now).indexOf("十句里带一两句") >= 0);
  ok("pn.block-old", pn.block(h90, now).indexOf("老夫老妻") >= 0 && pn.block(h90, now).indexOf("懒得带") >= 0);
  eq("pn.block-empty", pn.block([], now), "");
  // 名字铁律：永不发明，用记忆里他告诉过的
  ok("pn.no-invent-name", pn.block(h30, now).indexOf("没告诉过就不叫名字") >= 0);
  // 情绪修正：upset 降劲头（恋人期闹别扭喊不出口），happy 升劲头（仅 close/old），flat 静默
  ok("pn.mood-upset-close", pn.block(h30, now, "upset").indexOf("喊不出口") >= 0);
  ok("pn.mood-happy-old", pn.block(h90, now, "happy").indexOf("更没个正经") >= 0);
  ok("pn.mood-flat-silent", pn.moodLine("flat", "close") === "" && pn.moodLine("happy", "stranger") === "");
  // 接线审计：require + 档位 key 从 mood.moodTier 现取
  const cf4 = read3("miniprogram/utils/chatFlow.js");
  ok("audit.chatflow-petname", cf4.indexOf("require(\"./petname\")") >= 0 && cf4.indexOf("petname.block(history, now0, mood.moodTier(cur).key)") >= 0);
})();

asyncTests.push(async function testPetnamePayload() {
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const store = require("../miniprogram/utils/store");
  const D = 24 * 3600 * 1000;
  const now = new Date("2026-11-26T20:00:00").getTime();
  const u = (ts) => ({ role: "user", content: "在吗", ts: ts });
  const hist = [{ role: "user", content: "嗨", ts: now - 40 * D }, u(now)];
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    hist, async () => "", "", now
  );
  ok("pn.cf-payload", payload[0].content.indexOf("【你叫他什么】你们认识40天") >= 0 && payload[0].content.indexOf("恋人感") >= 0);
  store.clearHistory();
});

// ── v1.16.0 她记错会改口：correct 纠正原话账本 + chatFlow 双接线 ──
(() => {
  const fs4 = require("fs");
  const read4 = (p) => fs4.readFileSync(p, "utf8");
  const co = require("../miniprogram/utils/correct");
  const t0 = new Date("2026-11-26T20:00:00").getTime();

  // pickClause：明确纠错语才入账；修辞没有纠错语不入；太长/太短不入
  eq("co.pick-hit", co.pickClause("你记错了，是阳朔不是桂林"), "你记错了，是阳朔不是桂林");
  eq("co.pick-rhetoric", co.pickClause("不是我懒，是今天太累"), ""); // 无纠错语，修辞不入账
  eq("co.pick-short", co.pickClause("记错了"), "");
  eq("co.pick-long", co.pickClause(new Array(6).fill("你记错了吧这个地方到底是哪里呀").join("")), "");

  // fromText：入账+去重刷新+容量上限（无纠错语的补充信息不入——宁缺毋滥铁律）
  wx.setStorageSync(co.KEY, []);
  eq("co.from-add", co.fromText("你记错了，是阳朔不是桂林。还有我们去的不是竹筏是电动船", t0), 1);
  ok("co.from-shape", co.load().length === 1 && co.load()[0].text === "你记错了，是阳朔不是桂林" && co.load()[0].served === 0);
  eq("co.from-dup", co.fromText("你记错了，是阳朔不是桂林", t0 + 1000), 0);
  ok("co.from-dup-refresh", co.load().length === 1 && co.load()[0].at === t0 + 1000);
  wx.setStorageSync(co.KEY, []);
  const texts = ["上上上次说错了吧这次听好了", "你记错啦", "搞错了搞错了", "你说错话了喂", "又弄错了呢", "你听错了", "不对啦"].map((s) => s.slice(0, 30));
  texts.forEach((s, i) => co.fromText(s, t0 + i));
  ok("co.max-keep", co.load().length === co.MAX_KEEP);

  // block：未注入全量带出+标记 served，下轮空；7 天过期销账
  wx.setStorageSync(co.KEY, [{ text: "你记错了，是阳朔不是桂林", at: t0, served: 0 }]);
  const b = co.block(t0 + 3600 * 1000);
  ok("co.block-text", b.indexOf("【他纠正过你】") >= 0 && b.indexOf("你记错了，是阳朔不是桂林") >= 0 && b.indexOf("改口要无痕") >= 0);
  ok("co.block-served", co.load()[0].served === t0 + 3600 * 1000 && co.block(t0 + 2 * 3600 * 1000) === "");
  wx.setStorageSync(co.KEY, [{ text: "你记错了，是阳朔", at: t0 - 8 * 24 * 3600 * 1000, served: 0 }]);
  eq("co.block-expired", co.block(t0), "");
  eq("co.block-empty", co.block(t0), "");

  // 双接线审计：onUserText 捕获 + buildPayload 注入
  const cf5 = read4("miniprogram/utils/chatFlow.js");
  ok("audit.chatflow-correct", cf5.indexOf("correct.fromText(text, now0)") >= 0 && cf5.indexOf("correct.block(now0)") >= 0 && cf5.indexOf("require(\"./correct\")") >= 0);
})();

asyncTests.push(async function testCorrectPayload() {
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const store = require("../miniprogram/utils/store");
  const co = require("../miniprogram/utils/correct");
  const now = new Date("2026-11-26T20:00:00").getTime();
  const u = (ts) => ({ role: "user", content: "在吗", ts: ts });
  wx.setStorageSync(co.KEY, [{ text: "你记错了，是阳朔不是桂林", at: now - 3600 * 1000, served: 0 }]);
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [u(now - 7200 * 1000), u(now)],
    async () => "", "", now
  );
  ok("co.cf-payload", payload[0].content.indexOf("【他纠正过你】") >= 0 && payload[0].content.indexOf("你记错了，是阳朔不是桂林") >= 0);
  wx.setStorageSync(co.KEY, []);
  store.clearHistory();
});

// ── v1.17.0 她发朋友圈：feed 动态账本 + 互动闭环 + chatFlow 双接线 ──
(() => {
  const fs5 = require("fs");
  const read5 = (p) => fs5.readFileSync(p, "utf8");
  const fd = require("../miniprogram/utils/feed");
  const dk = "2026-11-25";
  const t0 = new Date("2026-11-25T20:00:00").getTime();
  const mkTs = (h) => new Date("2026-11-25T" + ("0" + h).slice(-2) + ":00:00").getTime();

  // 确定性根基：hash 同输入同输出、dayKey 成形
  eq("fd.hash-det", fd.hash(dk + "|roll|noon"), fd.hash(dk + "|roll|noon"));
  eq("fd.daykey", fd.dayKey(new Date("2026-11-25T13:00:00").getTime()), dk);

  // makePost：确定性 + 池路由（时段池/upset 专属池/节日池优先）+ 雨雪缀语 + upset 不拼缀语
  eq("fd.make-det", fd.makePost(dk, "night", "flat", null, null), fd.makePost(dk, "night", "flat", null, null));
  ok("fd.make-pool", fd.POOLS.night.indexOf(fd.makePost(dk, "night", "flat", null, null)) >= 0);
  ok("fd.make-upset", fd.POOLS.upset.indexOf(fd.makePost(dk, "night", "upset", null, null)) >= 0);
  eq("fd.make-festival", fd.makePost(dk, "night", "flat", null, "冬至"), fd.FESTIVAL_POSTS["冬至"]);
  ok("fd.make-rain", fd.WEATHER_LINES.rain.some((w) => fd.makePost(dk, "noon", "flat", { cond: "小雨" }, null).indexOf(w) >= 0));
  ok("fd.make-snow", fd.WEATHER_LINES.snow.some((w) => fd.makePost(dk, "noon", "flat", { cond: "小雪" }, null).indexOf(w) >= 0));
  ok("fd.make-upset-noweather", fd.POOLS.upset.indexOf(fd.makePost(dk, "noon", "upset", { cond: "小雨" }, null)) >= 0);

  // refresh：上午两时点都没到不发；中午按 roll 判定（确定性）；发帖 at=时点时刻；当天幂等
  wx.setStorageSync(fd.KEY, []);
  eq("fd.refresh-morning", fd.refresh("flat", null, null, mkTs(9)), 0);
  const wantNoon = fd.hash(dk + "|roll|noon") % 10 < fd.SLOTS[0].threshold;
  eq("fd.refresh-noon", fd.refresh("flat", null, null, mkTs(13)), wantNoon ? 1 : 0);
  ok("fd.refresh-at", fd.load().every((p) => p.id !== dk + "-noon" || p.at === new Date(2026, 10, 25, 12, 30).getTime()));
  eq("fd.refresh-idem", fd.refresh("flat", null, null, mkTs(13)), 0);
  const wantNight = fd.hash(dk + "|roll|night") % 10 < fd.SLOTS[1].threshold;
  eq("fd.refresh-night", fd.refresh("flat", null, null, mkTs(21)), wantNight ? 1 : 0);

  // like/取消（取消撤回未回应的赞）+ comment（空白不入账）；直接种一条动态（不依赖当天 roll）
  const pid = dk + "-noon";
  fd.save([{ id: pid, at: mkTs(13), text: "午休一小时，一杯冰美式救我狗命", liked: 0, likeNote: null, comments: [] }]);
  ok("fd.like", fd.like(pid, t0) === 1 && fd.load().find((p) => p.id === pid).liked === 1);
  ok("fd.like-note", fd.load().find((p) => p.id === pid).likeNote && fd.load().find((p) => p.id === pid).likeNote.served === 0);
  ok("fd.unlike", fd.like(pid, t0 + 1000) === 0 && !fd.load().find((p) => p.id === pid).likeNote);
  fd.like(pid, t0);
  ok("fd.comment", fd.comment(pid, "又喝冰美式", t0) === 1 && fd.comment(pid, "   ", t0) === 0);

  // block：点赞+评论全量带出，注完 served 不重复
  const b = fd.block(t0 + 2000);
  ok("fd.block-text", b.indexOf("【他看到你的朋友圈了】") >= 0 && b.indexOf("点了赞") >= 0 && b.indexOf("又喝冰美式") >= 0 && b.indexOf("别汇报机制") >= 0);
  ok("fd.block-served", fd.block(t0 + 3000) === "");
  // PENDING_CAP：6 条未回应只注 5，剩下的下轮继续
  const six = [];
  for (let i = 0; i < 6; i += 1) six.push({ id: "p" + i, at: t0, text: "动态" + i, liked: 0, likeNote: null, comments: [{ text: "评" + i, at: t0, served: 0 }] });
  wx.setStorageSync(fd.KEY, six);
  const bc = fd.block(t0);
  eq("fd.block-cap", (bc.match(/评论了/g) || []).length, fd.PENDING_CAP);
  ok("fd.block-cap-rest", fd.load()[5].comments[0].served === 0 && fd.block(t0).indexOf("评5") >= 0);
  wx.setStorageSync(fd.KEY, []);

  // 双接线审计：pageOpen 惰性补发 + buildPayload 注入；moments 页互动 UI 契约
  const cf6 = read5("miniprogram/utils/chatFlow.js");
  ok("audit.chatflow-feed", cf6.indexOf("require(\"./feed\")") >= 0 && cf6.indexOf("feed.refresh(") >= 0 && cf6.indexOf("feed.block(now0)") >= 0);
  const mw = read5("miniprogram/pages/moments/moments.wxml");
  ok("audit.moments-feed-ui", mw.indexOf("onMenu") >= 0 && mw.indexOf("onLike") >= 0 && mw.indexOf("onCommentSend") >= 0 && mw.indexOf("item.kind === 'post'") >= 0);
  const mj = read5("miniprogram/pages/moments/moments.js");
  ok("audit.moments-require-feed", mj.indexOf("require(\"../../utils/feed\")") >= 0 && mj.indexOf("feed.load()") >= 0);
})();

asyncTests.push(async function testFeedPayload() {
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const store = require("../miniprogram/utils/store");
  const fd = require("../miniprogram/utils/feed");
  const now = new Date("2026-11-26T20:00:00").getTime();
  const u = (ts) => ({ role: "user", content: "在吗", ts: ts });
  wx.setStorageSync(fd.KEY, [{ id: "p1", at: now - 3600 * 1000, text: "下班了！", liked: 1, likeNote: { at: now - 3000 * 1000, served: 0 }, comments: [{ text: "又吃好的", at: now - 2000 * 1000, served: 0 }] }]);
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [u(now - 7200 * 1000), u(now)],
    async () => "", "", now
  );
  ok("fd.cf-payload", payload[0].content.indexOf("【他看到你的朋友圈了】") >= 0 && payload[0].content.indexOf("下班了！") >= 0 && payload[0].content.indexOf("又吃好的") >= 0);
  wx.setStorageSync(fd.KEY, []);
  store.clearHistory();
});

asyncTests.push(async function testFriends() {
  const fr = require("../miniprogram/utils/friends");
  const t0 = new Date("2026-11-26T20:00:00").getTime();

  // roster 形体：六人字段齐、名字唯一、事件池跟 roster 对齐、注入文本零阿拉伯数字
  eq("fr.roster-n", fr.ROSTER.length, 6);
  ok("fr.roster-shape", fr.ROSTER.every((r) => r.name && r.rel && r.tag && r.bio));
  const names = fr.ROSTER.map((r) => r.name);
  ok("fr.roster-unique", new Set(names).size === names.length);
  ok("fr.events-pools", names.every((n) => Array.isArray(fr.EVENTS[n]) && fr.EVENTS[n].length >= 3));
  ok("fr.no-digits", names.every((n) => !/[0-9]/.test(n + fr.EVENTS[n].join(""))));

  // refresh：确定性（同日同判定）+ 幂等（id=日期，重复调用不重记）+ cap 淘汰
  wx.setStorageSync(fr.KEY, []);
  const dk = fr.dayKey(t0);
  const rollHit = fr.hash(dk + "|roll|friend") % 10 < 5;
  eq("fr.refresh-roll", fr.refresh(t0), rollHit ? 1 : 0);
  eq("fr.refresh-once", fr.refresh(t0 + 60000), 0);
  const seeded = fr.load();
  ok("fr.refresh-shape", !seeded.length || (seeded[0].id === dk && seeded[0].who && seeded[0].text && seeded[0].at > 0 && seeded[0].served === 0));
  // 找一个 roll 命中的日子验证 cap：CAP+1 条旧账挤掉最旧的
  let capDay = t0;
  for (let i = 0; i < 30; i += 1) {
    if (fr.hash(fr.dayKey(capDay) + "|roll|friend") % 10 < 5) break;
    capDay += 86400000;
  }
  const over = [];
  for (let i = 0; i < fr.CAP + 1; i += 1) over.push({ id: "f" + i, who: "默默", text: "动态" + i, at: i, served: 1 });
  wx.setStorageSync(fr.KEY, over);
  ok("fr.cap-trim", fr.refresh(capDay) === 1 && fr.load().length === fr.CAP && fr.load()[0].id === "f2");

  // block：常驻名单+防编造句在场；软素材一次带最近一条，served 闭环不复读
  wx.setStorageSync(fr.KEY, [
    { id: "a", who: "默默", text: "跟默默吃了火锅", at: 1, served: 0 },
    { id: "b", who: "老白", text: "跟老白互批图", at: 2, served: 0 }
  ]);
  const b1 = fr.block(t0);
  ok("fr.block-roster", names.every((n) => b1.indexOf(n) >= 0) && b1.indexOf("别现编名字") >= 0);
  ok("fr.block-latest", b1.indexOf("你跟老白互批图") >= 0 && b1.indexOf("跟默默吃了火锅") < 0);
  ok("fr.block-served", fr.load().find((x) => x.id === "b").served === 1);
  ok("fr.block-next", fr.block(t0).indexOf("你跟默默吃了火锅") >= 0);
  ok("fr.block-drained", fr.block(t0).indexOf("朋友动态") < 0);
  ok("fr.block-nodigits", !/[0-9]/.test(b1));

  // selectBlock：名字命中展开档案+最近三条（并标 served）；未命中/空串不注入
  wx.setStorageSync(fr.KEY, [
    { id: "a", who: "默默", text: "跟默默吃了火锅", at: 1, served: 0 },
    { id: "b", who: "老白", text: "跟老白互批图", at: 2, served: 1 }
  ]);
  const sb = fr.selectBlock("我今天碰到默默了");
  ok("fr.sel-hit", sb.indexOf("【他提到了默默】") >= 0 && sb.indexOf("UI设计") >= 0 && sb.indexOf("你们最近：") >= 0);
  ok("fr.sel-served", fr.load().find((x) => x.id === "a").served === 1);
  eq("fr.sel-miss", fr.selectBlock("今天好累啊"), "");
  eq("fr.sel-empty", fr.selectBlock(""), "");
  const seed5 = [];
  for (let i = 0; i < 5; i += 1) seed5.push({ id: "m" + i, who: "默默", text: "事件" + i, at: i, served: 1 });
  wx.setStorageSync(fr.KEY, seed5);
  const sb2 = fr.selectBlock("默默最近咋样");
  ok("fr.sel-cap3", sb2.indexOf("事件2") >= 0 && sb2.indexOf("事件1") < 0 && sb2.indexOf("事件4") >= 0);
  wx.setStorageSync(fr.KEY, []);

  // greetTopic（v1.22.0 她先开口聊朋友）：48h 窗内最近一条未带出→带出并标 served；
  // 窗外不消费（留给 block 的「朋友动态」位，那边不带新鲜度门槛）；闭环共用不复读
  wx.setStorageSync(fr.KEY, [
    { id: "g1", who: "默默", text: "跟默默吃了火锅", at: t0 - 3600000, served: 0 }
  ]);
  eq("fr.greet-fresh", fr.greetTopic(t0), "你跟默默吃了火锅");
  ok("fr.greet-served", fr.load().find((x) => x.id === "g1").served === 1);
  eq("fr.greet-once", fr.greetTopic(t0), "");
  wx.setStorageSync(fr.KEY, [
    { id: "g2", who: "老白", text: "跟老白互批图", at: t0 - 49 * 3600000, served: 0 }
  ]);
  eq("fr.greet-stale", fr.greetTopic(t0), "");
  ok("fr.greet-stale-keep", fr.load().find((x) => x.id === "g2").served === 0);
  wx.setStorageSync(fr.KEY, []);
  eq("fr.greet-none", fr.greetTopic(t0), "");

  // 双接线审计：pageOpen 惰性补记 + buildPayload 常驻/selective 双注入
  const fsFr = require("fs");
  const readFr = (p) => fsFr.readFileSync(p, "utf8");
  const cf7 = readFr("miniprogram/utils/chatFlow.js");
  ok("audit.chatflow-friends", cf7.indexOf("require(\"./friends\")") >= 0 && cf7.indexOf("friends.refresh(now0)") >= 0 && cf7.indexOf("friends.block(now0)") >= 0 && cf7.indexOf("friends.selectBlock(triggerText)") >= 0 && cf7.indexOf("friends.greetTopic(now0)") >= 0);
});

asyncTests.push(async function testFriendsPayload() {
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const store = require("../miniprogram/utils/store");
  const fr = require("../miniprogram/utils/friends");
  const now = new Date("2026-11-26T20:00:00").getTime();
  wx.setStorageSync(fr.KEY, [{ id: "p", who: "老白", text: "跟老白互批图", at: now, served: 0 }]);
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [{ role: "user", content: "老白最近怎么样", ts: now }],
    async () => "", "", now
  );
  ok("fr.cf-payload", payload[0].content.indexOf("【你的朋友们】") >= 0 && payload[0].content.indexOf("【他提到了老白】") >= 0 && payload[0].content.indexOf("画圈网友") >= 0 && payload[0].content.indexOf("你跟老白互批图") >= 0);

  // greetCheck 接线（v1.22.0 她先开口聊朋友）：开场带朋友动态（顶替 life 槽位）并
  // 消费 served；已带出的开场不再复读
  wx.setStorageSync(fr.KEY, [{ id: "g", who: "默默", text: "跟默默吃了火锅", at: now - 3600000, served: 0 }]);
  const mg = [{ role: "user", content: "在忙吗", ts: now - 5 * 3600 * 1000 }];
  const gr = chatFlow.greetCheck({ valence: 0.2, energy: 0.6, tier: 1, events: [] }, mg, 0, now);
  ok("fr.cf-greet", gr && gr.sysExtra.indexOf("另外，你跟默默吃了火锅，想分享的话自然带一句") >= 0);
  ok("fr.cf-greet-served", fr.load().find((x) => x.id === "g").served === 1);
  const gr2 = chatFlow.greetCheck({ valence: 0.2, energy: 0.6, tier: 1, events: [] }, mg, 0, now);
  ok("fr.cf-greet-once", gr2 && gr2.sysExtra.indexOf("跟默默吃了火锅") < 0);
  wx.setStorageSync(fr.KEY, []);
  store.clearHistory();
});

asyncTests.push(async function testPhotoMemory() {
  // ---- photoMemory.js：她的照片记忆（v1.24.0，mem0 两段式 + 主动/关键词双路回指）----
  const pm = require("../miniprogram/utils/photoMemory");
  const fu = require("../miniprogram/utils/followup");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const store = require("../miniprogram/utils/store");
  const now = new Date("2026-11-26T20:00:00").getTime();
  const H = 3600 * 1000;
  wx.request = (opts) => {
    if (!requestHandler) { opts.fail && opts.fail({ errMsg: "request:fail no-mock" }); return; }
    requestHandler(opts);
  };

  // 校验器：卫生三件套（长度/数字/链接）+ 引号剥离
  eq("pm.valid-clean", pm.validText("他发了一张猫的照片"), "他发了一张猫的照片");
  eq("pm.valid-quote", pm.validText("「他发了一张猫的照片」"), "他发了一张猫的照片");
  eq("pm.valid-digit", pm.validText("他发了3只猫的照片"), null);
  eq("pm.valid-url", pm.validText("他发了链接http://x的照片"), null);
  eq("pm.valid-short", pm.validText("猫猫图"), null);
  eq("pm.valid-long", pm.validText("他发了一张猫趴在键盘上睡觉还打着呼噜的超清照片"), null);

  // parseCaption：剥代码围栏、截 {..}、坏字段全拒；kw 去重/去数字/截 4 个
  eq("pm.parse-ok", pm.parseCaption('```json\n{"text":"他发了一张猫的照片","kw":["猫","宠物"]}\n```'), { text: "他发了一张猫的照片", kw: ["猫", "宠物"] });
  eq("pm.parse-garbage", pm.parseCaption("好的，我记住了。"), null);
  eq("pm.parse-badtext", pm.parseCaption('{"text":"他发了3张照片","kw":["照片"]}'), null);
  eq("pm.parse-nokw", pm.parseCaption('{"text":"他发了一张猫的照片"}'), { text: "他发了一张猫的照片", kw: [] });
  eq("pm.parse-kw-clean", pm.parseCaption('{"text":"他发了一张猫的照片","kw":["猫","猫","3只","键盘","很长很长很长","宠物"]}'), { text: "他发了一张猫的照片", kw: ["猫", "键盘", "宠物"] });

  // 入账：prompt 带描述与卫生约束；成功落库 m=0；重发同文案只刷时间
  delete storage[pm.KEY];
  let captured = null;
  requestHandler = (opts) => {
    captured = opts;
    opts.success({ data: { choices: [{ message: { content: '{"text":"他发了一张猫的照片","kw":["猫","键盘"]}' } }] } });
  };
  eq("pm.from-ok", await pm.fromDescription({ apiBase: "https://a", apiKey: "k", model: "m" }, "哇这只猫好可爱，趴在键盘上", now), true);
  ok("pm.from-stored", pm.load().length === 1 && pm.load()[0].text === "他发了一张猫的照片" && pm.load()[0].m === 0 && pm.load()[0].at === now);
  ok("pm.prompt-hygiene", captured.url === "https://a" && captured.data.messages[0].content.indexOf("哇这只猫好可爱") >= 0 && captured.data.messages[0].content.indexOf("不要数字") >= 0 && captured.data.messages[0].content.indexOf("JSON") >= 0);
  eq("pm.from-dup", await pm.fromDescription({ apiBase: "https://a", apiKey: "k", model: "m" }, "又看了一遍", now + H), true);
  ok("pm.dup-refresh", pm.load().length === 1 && pm.load()[0].at === now + H);

  // 脏回包/断网/无 key：静默不入账（宁缺毋滥，不编造照片内容）
  requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"text":"他发了3张照片","kw":["照片"]}' } }] } });
  eq("pm.from-dirty", await pm.fromDescription({ apiBase: "https://a", apiKey: "k", model: "m" }, "看这个", now + 2 * H), false);
  ok("pm.dirty-no-store", pm.load().length === 1 && pm.load()[0].text === "他发了一张猫的照片");
  requestHandler = (opts) => opts.fail({ errMsg: "request:fail mock" });
  eq("pm.from-fail", await pm.fromDescription({ apiBase: "https://a", apiKey: "k", model: "m" }, "看这个", now + 2 * H), false);
  requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"text":"他发了一张狗的照片","kw":["狗"]}' } }] } });
  eq("pm.from-nokey", await pm.fromDescription({ apiBase: "https://a" }, "看这个", now + 2 * H), false);

  // 主动路：12h 内不提；满 12h 提最新一条且只提一次；防穿帮措辞在位
  eq("pm.block-fresh", pm.block(now + 1 * H), "");
  const b1 = pm.block(now + 13 * H);
  ok("pm.block-due", b1.indexOf("【他发过的照片】") >= 0 && b1.indexOf("他发了一张猫的照片") >= 0 && b1.indexOf("你是不是发过") >= 0 && b1.indexOf("别复述细节") >= 0);
  ok("pm.block-counted", pm.load()[0].m === 1);
  eq("pm.block-once", pm.block(now + 14 * H), "");

  // 关键词路：聊到主题词递素材并计数；提过就同时耗掉主动机会；计满 3 次闭嘴
  wx.setStorageSync(pm.KEY, [{ text: "他发了一张猫的照片", at: now, k: ["猫", "键盘"], m: 0 }]);
  const s1 = pm.selectPhoto("我家猫又疯了", now);
  ok("pm.passive-hit", s1.indexOf("【他提到了发过的照片】") >= 0 && s1.indexOf("他发了一张猫的照片") >= 0);
  ok("pm.passive-counted", pm.load()[0].m === 1);
  eq("pm.passive-kills-proactive", pm.block(now + 13 * H), ""); // 他自己起的话头她已顺势提过
  ok("pm.passive-2", pm.selectPhoto("猫粮买哪个好", now + H).indexOf("猫") >= 0);
  eq("pm.passive-miss", pm.selectPhoto("今天好累", now + H), "");
  ok("pm.passive-3", pm.selectPhoto("键盘脏了", now + H).indexOf("猫") >= 0 && pm.load()[0].m === 3);
  eq("pm.passive-cap", pm.selectPhoto("猫又挠沙发", now + H), ""); // 3 次满闭嘴

  // 两周过期：不主动提不关键词提；容量 8 条丢最旧
  wx.setStorageSync(pm.KEY, [{ text: "他发了一张旧照片", at: now - 15 * 24 * H, k: ["猫"], m: 0 }]);
  eq("pm.drop-passive", pm.selectPhoto("猫呢", now), "");
  eq("pm.drop-proactive", pm.block(now), "");
  delete storage[pm.KEY];
  for (let i = 0; i < 9; i++) {
    requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"text":"他发了一张' + "一二三四五六七八九".charAt(i) + '号景点的照片","kw":["景点"]}' } }] } });
    await pm.fromDescription({ apiBase: "https://a", apiKey: "k", model: "m" }, "好看", now + i * 1000);
  }
  eq("pm.cap-keep", pm.load().length, 8);
  ok("pm.cap-oldest", pm.load().every((x) => x.text.indexOf("一号景点") < 0));

  // 双接线：onPhotoDescribed 入账 + buildPayload 注入 + 主动槽位与 followup 互斥
  wx.setStorageSync(pm.KEY, [{ text: "他发了一张猫的照片", at: now - 13 * H, k: ["猫"], m: 0 }]);
  requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"text":"他发了一张狗的照片","kw":["狗"]}' } }] } });
  eq("pm.cf-described", await chatFlow.onPhotoDescribed({ apiBase: "https://a", apiKey: "k", model: "m" }, "这只狗太乖了", now), true);
  ok("pm.cf-stored", pm.load().some((x) => x.text === "他发了一张狗的照片"));
  wx.setStorageSync(pm.KEY, [{ text: "他发了一张猫的照片", at: now - 13 * H, k: ["猫"], m: 0 }]);
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [{ role: "user", content: "我家猫又疯了", ts: now }],
    async () => "", "", now
  );
  ok("pm.cf-payload", payload[0].content.indexOf("【他提到了发过的照片】") >= 0 && payload[0].content.indexOf("他发了一张猫的照片") >= 0);
  // followup 惦记到期时抢走主动槽位：照片主动路静默，关键词路照常
  wx.setStorageSync(fu.KEY, [{ text: "我明天要面试", at: now - 9 * H, asked: 0, k: ["面试"] }]);
  wx.setStorageSync(pm.KEY, [{ text: "他发了一张猫的照片", at: now - 13 * H, k: ["猫"], m: 0 }]);
  const payload2 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, apiKey: "k" },
    [{ role: "user", content: "我家猫又疯了", ts: now }],
    async () => "", "", now
  );
  ok("pm.slot-fu-wins", payload2[0].content.indexOf("【他在忙的事】") >= 0 && payload2[0].content.indexOf("【他发过的照片】") < 0);
  ok("pm.slot-pm-passive", payload2[0].content.indexOf("【他提到了发过的照片】") >= 0);

  // 静态接线审计：chatFlow 双块 + 互斥门 + 页面胶水
  const fsPm = require("fs");
  const cfPm = fsPm.readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  const pagePm = fsPm.readFileSync("miniprogram/pages/chat/chat.js", "utf8");
  ok("audit.chatflow-photomem", cfPm.indexOf("require(\"./photoMemory\")") >= 0 && cfPm.indexOf("photoMemory.fromDescription(settings, desc, now0)") >= 0 && cfPm.indexOf("const fuBlock = followup.block(now0)") >= 0 && cfPm.indexOf("photoMemory.block(now0)") >= 0 && cfPm.indexOf("photoMemory.selectPhoto(triggerText, now0)") >= 0);
  ok("audit.chat-photomem", pagePm.indexOf("chatFlow.onPhotoDescribed(this.settings, desc)") >= 0);

  wx.setStorageSync(pm.KEY, []);
  wx.setStorageSync(fu.KEY, []);
  store.clearHistory();
  requestHandler = null;
  delete wx.request; // 还原，不影响其他用例
});

asyncTests.push(async function testJokes() {
  // ---- jokes.js：你们的梗账本（v1.25.0，MaiBot jargon 挖掘/召回 + 原话子串铁律）----
  const jk = require("../miniprogram/utils/jokes");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const store = require("../miniprogram/utils/store");
  const now = new Date("2026-11-26T21:00:00").getTime();
  const H = 3600 * 1000;
  const SET = { apiBase: "https://a.example", apiKey: "k", model: "m" };
  wx.request = (opts) => {
    if (!requestHandler) { opts.fail && opts.fail({ errMsg: "request:fail no-mock" }); return; }
    requestHandler(opts);
  };

  // 校验器：长度 3~14 / 无数字 / 无链接 / 引号剥离
  eq("jk.valid-clean", jk.validPhrase("这也太离谱了"), "这也太离谱了");
  eq("jk.valid-quote", jk.validPhrase("「这也太离谱了」"), "这也太离谱了");
  eq("jk.valid-digit", jk.validPhrase("笑死233"), null);
  eq("jk.valid-url", jk.validPhrase("看这个http://x"), null);
  eq("jk.valid-short", jk.validPhrase("绝了"), null);
  eq("jk.valid-long", jk.validPhrase("这也太离谱了吧我直接笑到从椅子上摔下去"), null);

  // parseJoke：funny 闸门 + 原话子串铁律（防编造——LLM 摘不在原话里的短语直接拒）
  const MSG = "这个方案也太离谱了哈哈哈，甲方是懂艺术的";
  eq("jk.parse-ok", jk.parseJoke(MSG, '{"funny":true,"phrase":"甲方是懂艺术的","kw":["甲方","艺术"]}'), { phrase: "甲方是懂艺术的", kw: ["甲方", "艺术"] });
  eq("jk.parse-fence", jk.parseJoke(MSG, '```json\n{"funny":true,"phrase":"太离谱了","kw":["离谱"]}\n```'), { phrase: "太离谱了", kw: ["离谱"] });
  eq("jk.parse-notfunny", jk.parseJoke(MSG, '{"funny":false,"phrase":"太离谱了","kw":["离谱"]}'), null);
  eq("jk.parse-fabricated", jk.parseJoke(MSG, '{"funny":true,"phrase":"甲方不懂艺术","kw":["甲方"]}'), null); // 改一个字都不行
  eq("jk.parse-garbage", jk.parseJoke(MSG, "好的，我笑了。"), null);
  eq("jk.parse-badlen", jk.parseJoke(MSG, '{"funny":true,"phrase":"绝","kw":["绝"]}'), null);

  // 挖掘：规则闸（太短/无信号词/无 key）不烧 LLM；LLM 回包落库 m=0
  delete storage[jk.KEY];
  delete storage[jk.KEY_LM];
  let calls = 0;
  let captured = null;
  requestHandler = (opts) => {
    captured = opts;
    calls++;
    opts.success({ data: { choices: [{ message: { content: '{"funny":true,"phrase":"甲方是懂艺术的","kw":["甲方","艺术"]}' } }] } });
  };
  eq("jk.mine-short", await jk.mine(SET, "哈哈哈", now), false); // 太短
  eq("jk.mine-nosignal", await jk.mine(SET, "今天加班到九点才走", now), false); // 无信号词
  ok("jk.mine-nollm", calls === 0); // 规则不过关不烧 LLM
  eq("jk.mine-ok", await jk.mine(SET, MSG, now), true);
  ok("jk.mine-stored", jk.load().length === 1 && jk.load()[0].phrase === "甲方是懂艺术的" && jk.load()[0].m === 0);
  ok("jk.prompt", captured.url === "https://a.example" && captured.data.messages[0].content.indexOf(MSG) >= 0 && captured.data.messages[0].content.indexOf("一个字都不许改") >= 0);

  // 节流：30 分钟内不再烧 LLM；过窗后同短语重复说只刷时间不记新条
  const callsBefore = calls;
  eq("jk.mine-throttle", await jk.mine(SET, "我老板今天讲了个笑话笑死我了真的", now + 1000), false);
  ok("jk.throttle-nollm", calls === callsBefore);
  eq("jk.mine-dup", await jk.mine(SET, "你那个甲方是懂艺术的又来了笑死", now + jk.THROTTLE + 1), true);
  ok("jk.dup-refresh", jk.load().length === 1 && jk.load()[0].at === now + jk.THROTTLE + 1);

  // 脏回包/失败/编造一律静默不入账（宁缺毋滥）
  requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"funny":false}' } }] } });
  eq("jk.mine-unfunny", await jk.mine(SET, "我同事今天当众摔了一跤笑死我了", now + 2 * (jk.THROTTLE + 1)), false);
  ok("jk.unfunny-no-store", jk.load().length === 1);
  requestHandler = (opts) => opts.fail({ errMsg: "request:fail mock" });
  eq("jk.mine-fail", await jk.mine(SET, "我同事今天当众摔了一跤笑死我了", now + 3 * (jk.THROTTLE + 1)), false);
  requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"funny":true,"phrase":"摔了一跤当众社死","kw":["社死"]}' } }] } });
  eq("jk.mine-fab", await jk.mine(SET, "我同事今天当众摔了一跤笑死我了", now + 4 * (jk.THROTTLE + 1)), false);
  ok("jk.fab-no-store", jk.load().length === 1);
  eq("jk.mine-nokey", await jk.mine({ apiBase: "https://a.example" }, "我同事今天当众摔了一跤笑死我了", now + 5 * (jk.THROTTLE + 1)), false);

  // 容量 10 条丢最旧（中文数字短语绕开 prompt 卫生的数字禁令，且都是原话子串）
  delete storage[jk.KEY];
  delete storage[jk.KEY_LM];
  const CN = "一二三四五六七八九十";
  for (let i = 0; i < 11; i++) {
    const c = CN.charAt(i);
    requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"funny":true,"phrase":"' + c + '号段子","kw":["段子"]}' } }] } });
    await jk.mine(SET, "又讲了个" + c + "号段子笑死我了", now + i * (jk.THROTTLE + 60000));
  }
  eq("jk.cap-keep", jk.load().length, 10);
  ok("jk.cap-oldest", jk.load().every((x) => x.phrase.indexOf("一号段子") < 0));

  // 主动玩梗：两天内不提；满两天提最新未回用的一条且只提一次；两个月后不再翻
  wx.setStorageSync(jk.KEY, [{ phrase: "甲方是懂艺术的", at: now - 10 * H, k: ["甲方"], m: 0 }]);
  eq("jk.block-fresh", jk.block(now), ""); // 不到两天
  const b1 = jk.block(now + 49 * H);
  ok("jk.block-due", b1.indexOf("【你们的梗】") >= 0 && b1.indexOf("甲方是懂艺术的") >= 0 && b1.indexOf("别解释") >= 0);
  ok("jk.block-counted", jk.load()[0].m === 1);
  eq("jk.block-once", jk.block(now + 50 * H), "");
  wx.setStorageSync(jk.KEY, [{ phrase: "旧梗", at: now - 61 * 24 * H, k: ["旧"], m: 0 }]);
  eq("jk.block-expired", jk.block(now), ""); // 两个月后不主动翻

  // 语境回用：主题词命中递素材并计数；1 小时内算回声不递；计满 3 次闭嘴；梗不过期
  wx.setStorageSync(jk.KEY, [{ phrase: "甲方是懂艺术的", at: now - 10 * H, k: ["甲方", "艺术"], m: 0 }]);
  eq("jk.sel-echo", jk.selectJoke("甲方又提需求了", now - 9.5 * H), "");
  const s1 = jk.selectJoke("甲方又提新需求了", now);
  ok("jk.sel-hit", s1.indexOf("【你们的梗】") >= 0 && s1.indexOf("甲方是懂艺术的") >= 0);
  ok("jk.sel-counted", jk.load()[0].m === 1);
  ok("jk.sel-2", jk.selectJoke("艺术细胞拉满", now + H).indexOf("甲方") >= 0);
  eq("jk.sel-miss", jk.selectJoke("今天好累", now + H), "");
  ok("jk.sel-3", jk.selectJoke("甲方改需求了", now + H).indexOf("甲方") >= 0 && jk.load()[0].m === 3);
  eq("jk.sel-cap", jk.selectJoke("甲方又来了", now + H), "");
  wx.setStorageSync(jk.KEY, [{ phrase: "老梗还活着", at: now - 90 * 24 * H, k: ["老梗"], m: 0 }]);
  ok("jk.sel-no-expiry", jk.selectJoke("还记得那个老梗吗", now).indexOf("老梗还活着") >= 0);

  // 接线：onUserText 挖梗 + buildPayload 三方互斥（followup > photo > joke）+ 语境路照常
  delete storage[jk.KEY];
  delete storage[jk.KEY_LM];
  wx.request = (opts) => {
    if (opts.url.indexOf("60s") >= 0) { opts.fail && opts.fail({ errMsg: "mock-offline" }); return; }
    opts.success({ data: { choices: [{ message: { content: '{"funny":true,"phrase":"甲方是懂艺术的","kw":["甲方"]}' } }] } });
  };
  store.clearHistory();
  chatFlow.onUserText("这个甲方是懂艺术的真的笑死我了", now + 10 * (jk.THROTTLE + 60000));
  await new Promise((r) => setTimeout(r, 0)); // fire-and-forget 异步落库排空微任务
  ok("jk.cf-mined", jk.load().some((x) => x.phrase === "甲方是懂艺术的"));
  store.clearHistory();
  store.saveHistory([
    { role: "user", content: "面完等结果，甲方又改需求了", ts: now },
    { role: "ai", content: "稳住，有信了吱一声", ts: now + 1 }
  ]);
  wx.setStorageSync(jk.KEY, [{ phrase: "甲方是懂艺术的", at: now - 50 * H, k: ["甲方"], m: 0 }]);
  wx.setStorageSync(require("../miniprogram/utils/photoMemory").KEY, []);
  const p1 = await chatFlow.buildPayload(SET, store.loadHistory(), () => "", "", now + 1000);
  ok("jk.cf-slot", p1[0].content.indexOf("很好笑的话：「甲方是懂艺术的」") >= 0); // 主动块（p1 无互斥赢家）
  wx.setStorageSync(require("../miniprogram/utils/followup").KEY, []);
  wx.setStorageSync(require("../miniprogram/utils/photoMemory").KEY, [{ text: "他发了一张猫趴键盘上的照片", at: now - 13 * H, k: ["猫"], m: 0 }]);
  wx.setStorageSync(jk.KEY, [{ phrase: "甲方是懂艺术的", at: now - 50 * H, k: ["甲方"], m: 0 }]);
  const p2 = await chatFlow.buildPayload(SET, store.loadHistory(), () => "", "", now + 2000);
  ok("jk.slot-pm-wins", p2[0].content.indexOf("【他发过的照片】") >= 0 && p2[0].content.indexOf("很好笑的话") < 0); // 主动块让位
  ok("jk.slot-jk-passive", p2[0].content.indexOf("【你们的梗】他之前说过一个梗") >= 0); // 语境路不受互斥限制

  // 静态接线审计：chatFlow 挖掘 + 双块 + 互斥门；页面不直接 require jokes（逻辑收编排层）
  const fsJk = require("fs");
  const cfJk = fsJk.readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  const pageJk = fsJk.readFileSync("miniprogram/pages/chat/chat.js", "utf8");
  ok("audit.chatflow-jokes", cfJk.indexOf("require(\"./jokes\")") >= 0 && cfJk.indexOf("jokes.mine(cfg, text, now0)") >= 0 && cfJk.indexOf("const jkBlock = (fuBlock || pmBlock || down || cold || rp) ? \"\" : jokes.block(now0)") >= 0 && cfJk.indexOf("(down || cold || rp ? \"\" : jokes.selectJoke(triggerText, now0))") >= 0);
  ok("audit.chat-nojokes", pageJk.indexOf("jokes") < 0);

  wx.setStorageSync(jk.KEY, []);
  wx.setStorageSync(jk.KEY_LM, 0);
  store.clearHistory();
  requestHandler = null;
  delete wx.request; // 还原，不影响其他用例
});

(async () => {
  // 串行跑惰性 thunk（push 的是函数本体，调用才启动）：
  // v1.2.7 修「收尾丢断言」；v1.3.0 起改串行——原来 push 已启动的 IIFE，同步段立刻执行，
  // 多套都装自己的 wx.request 会互踩（trending 在 push 时就覆掉 LLM 精评套件的 mock）。
  for (const t of asyncTests) await t();
  console.log(`\nsmoke: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})();
