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
storage.aigf_bridge_pin = "smoke-pin"; // v1.422.0 聊天上云：smoke 全程带 PIN（his 块内先摘后还，default 断言不受影响）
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
    unlink: ({ filePath, complete }) => { fsmCalls.unlinked.push(filePath); if (complete) complete(); }, // complete 必须回调：me.js/momentsMine 落盘链依赖它推进，不回调=挂起（v1.303.0 踩过）
    copyFile: ({ success }) => success({}) // me.js 头像落盘 / momentsMine 图落盘用（Node mock 直通）
  })
};

const { createUtf8Decoder } = require("../miniprogram/utils/utf8");
const memory = require("../miniprogram/utils/memory");
const { buildApiMessages, timePrefix } = require("../miniprogram/utils/chatPayload");
const config = require("../miniprogram/utils/config");
const hisData = require("../miniprogram/utils/hisData");
const store = require("../miniprogram/utils/store");

// v1.423.0 拼装上云：buildPayload 只产原料（core/softs/messages），系统块装配在 bridge
// /chatv2 服务端做——smoke 用同一份 bridge/assemble 在本地复现服务端行为，全部「系统块
// 注入」断言口径不变（块仍在拼好的 sys 里）。Worker 是内联同款（smoke 源码钉见 asm.wire）。
const asm = require("../bridge/assemble");
const sysOf = (ing) => asm.assemble(ing && ing.core, ing && ing.softs).sys;

(function testFallbackCancellation() {
  const { chatStream } = require("../miniprogram/utils/ai");
  const requests = [];
  const events = [];
  const previousRequest = wx.request;
  wx.request = (options) => {
    const task = { abort() { this.aborted = true; options.fail({ errMsg: "abort" }); } };
    requests.push({ options, task });
    return task; // 缺少 onChunkReceived，触发整段回退
  };
  try {
    const start = () => chatStream({
      settings: { chatV2: "http://b/chatv2", bridgePin: "p", model: "deepseek-chat", sysBudget: 9000, temperature: 0.8, effort: "high" },
      ingredients: { core: "人设", softs: ["软块一"], messages: [{ role: "user", content: "嗨" }] },
      onDelta: () => events.push("delta"), onFinish: () => events.push("finish"),
      onError: (reason) => events.push(reason)
    });
    const handle = start();
    // v1.423.0 拼装上云：流式/整段兜底两口都打 /chatv2 带 X-Pin，body 是原料形 + sysBudget 透传
    eq("ai.v2-wire", [requests[0].options.url, requests[0].options.header["X-Pin"], requests[0].options.data.model, requests[0].options.data.stream, requests[0].options.data.sysBudget, requests[0].options.data.ingredients.core, requests[0].options.data.ingredients.softs, requests[0].options.data.ingredients.messages.length],
      ["http://b/chatv2", "p", "deepseek-chat", true, 9000, "人设", ["软块一"], 1]);
    eq("ai.v2-fallback-wire", [requests[1].options.url, requests[1].options.data.stream, requests[1].options.data.ingredients.core],
      ["http://b/chatv2", false, "人设"]);
    eq("ai.fallback-requests", requests.length, 2);
    ok("ai.fallback-close-stream", requests[0].task.aborted);
    handle.abort();
    ok("ai.fallback-cancel-active", requests[1].task.aborted);
    requests[1].options.success({ data: { choices: [{ message: { content: "late" } }] } });
    eq("ai.fallback-single-result", events, ["已取消"]);

    events.length = 0;
    const retry = start();
    requests[2].options.success({});
    requests[3].options.success({ data: { choices: [{ message: { content: "reply" } }] } });
    retry.abort();
    eq("ai.fallback-success", events, ["delta", "finish"]);
  } finally {
    if (previousRequest) wx.request = previousRequest;
    else delete wx.request;
  }
})();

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

// ---- 2a'. memory.consolidate 纠偏重试（v1.396.0，instructor Fixing retries 同构）：坏 JSON
// 追加纠偏指令再请求一次（最多一次）；好 JSON 不重试；网络 fail 不重试（瞬时故障重试成功率低）
asyncTests.push(async function testFixRetry() {
  const memory = require("../miniprogram/utils/memory");
  const previousRequest = wx.request;
  const calls = [];
  const settings = { apiBase: "http://x", bridgePin: "k", model: "m" };
  try {
    let n = 0;
    wx.request = (opts) => { calls.push(opts); n += 1; opts.success({ data: { choices: [{ message: { content: '{"add":["他养了猫"],"del":[]}' } }] } }); };
    const r1 = await memory.consolidate(settings, [], "他：我养了只猫");
    eq("mem.fix-good-once", [calls.length, r1.add[0]], [1, "他养了猫"]); // 好 JSON 一次到位不重试

    calls.length = 0; n = 0;
    wx.request = (opts) => {
      calls.push(opts);
      n += 1;
      opts.success({ data: { choices: [{ message: { content: n === 1 ? "我记下了！" : '{"add":["他在学吉他"],"del":[]}' } }] } });
    };
    const r2 = await memory.consolidate(settings, [], "他：我在学吉他");
    eq("mem.fix-retry", [calls.length, r2.add[0]], [2, "他在学吉他"]); // 坏 JSON 纠偏重试一次救回
    ok("mem.fix-retry-msg", calls[1].data.messages.length === 3 && calls[1].data.messages[1].role === "assistant" && calls[1].data.messages[1].content === "我记下了！" && calls[1].data.messages[2].content.indexOf("不是合法 JSON") >= 0); // 纠偏轮=assistant 坏输出+user 纠偏指令追加进对话
    ok("mem.fix-retry-prompt", calls[1].data.messages[0] === calls[0].data.messages[0]); // 原 prompt 原样保留

    calls.length = 0;
    wx.request = (opts) => { calls.push(opts); opts.success({ data: { choices: [{ message: { content: "还是不合法" } }] } }); };
    const r3 = await memory.consolidate(settings, [], "他：x");
    eq("mem.fix-twice-null", [calls.length, r3], [2, null]); // 重试也坏=放弃，静默 null（原语义）

    calls.length = 0;
    wx.request = (opts) => { calls.push(opts); opts.fail({ errMsg: "request:fail" }); };
    const r4 = await memory.consolidate(settings, [], "他：x");
    eq("mem.fix-fail-no-retry", [calls.length, r4], [1, null]); // 网络失败不重试
  } finally {
    if (previousRequest) wx.request = previousRequest;
    else delete wx.request;
  }
});

// ---- 2b'. memory.tidy 纠偏重试（v1.397.0，v1.396.0 consolidate 同构铺满）：做梦整理坏 JSON
// 追加纠偏指令再请求一次（最多一次）；好 JSON 不重试；网络 fail 不重试
asyncTests.push(async function testTidyFixRetry() {
  const memory = require("../miniprogram/utils/memory");
  const previousRequest = wx.request;
  const calls = [];
  const settings = { apiBase: "http://x", bridgePin: "k", model: "m" };
  try {
    let n = 0;
    wx.request = (opts) => { calls.push(opts); n += 1; opts.success({ data: { choices: [{ message: { content: '["他在学吉他"]' } }] } }); };
    const r1 = await memory.tidy(settings, [{ text: "他在学吉他" }]);
    eq("tdy.fix-good-once", [calls.length, r1], [1, ["他在学吉他"]]); // 好 JSON 一次到位不重试

    calls.length = 0; n = 0;
    wx.request = (opts) => {
      calls.push(opts);
      n += 1;
      opts.success({ data: { choices: [{ message: { content: n === 1 ? "好的我来整理一下！" : '["他在学吉他","他对花生过敏"]' } }] } });
    };
    const r2 = await memory.tidy(settings, [{ text: "他在学吉他" }, { text: "他对花生过敏" }]);
    eq("tdy.fix-retry", [calls.length, r2], [2, ["他在学吉他", "他对花生过敏"]]); // 坏输出纠偏重试一次救回
    ok("tdy.fix-retry-msg", calls[1].data.messages.length === 3 && calls[1].data.messages[1].role === "assistant" && calls[1].data.messages[1].content === "好的我来整理一下！" && calls[1].data.messages[2].content.indexOf("不是合法 JSON") >= 0); // 纠偏轮=assistant 坏输出+user 纠偏指令追加进对话

    calls.length = 0;
    wx.request = (opts) => { calls.push(opts); opts.success({ data: { choices: [{ message: { content: "还是不合法" } }] } }); };
    const r3 = await memory.tidy(settings, []);
    eq("tdy.fix-twice-null", [calls.length, r3], [2, null]); // 重试也坏=放弃，静默 null（原语义）

    calls.length = 0;
    wx.request = (opts) => { calls.push(opts); opts.fail({ errMsg: "request:fail" }); };
    const r4 = await memory.tidy(settings, []);
    eq("tdy.fix-fail-no-retry", [calls.length, r4], [1, null]); // 网络失败不重试
  } finally {
    if (previousRequest) wx.request = previousRequest;
    else delete wx.request;
  }
});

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
  // v1.310.0 空间三期·记忆的空间标签（mem0 spatial metadata 同构，情境依赖记忆）：
  // 入账盖 spot、做梦整理继承出处条目的 spot、召回时当前 spot 命中的排前
  const sp3Stamp = memory.applyOps([], [{ text: "他爱在家煮面" }], [], tOld, { spot: "家" });
  ok("sp3.mem-stamp", sp3Stamp.length === 1 && sp3Stamp[0].spot === "家", "applyOps 带 opts.spot：入账盖上当时她在哪");
  const sp3NoStamp = memory.applyOps([], [{ text: "他怕打雷" }], [], tOld);
  ok("sp3.mem-nostamp", !("spot" in sp3NoStamp[0]), "不带 opts 不盖：旧口径/无参数用例零变化");
  const sp3Tidy = memory.applyTidy(
    [{ id: "k1", text: "他爱在家煮面", ts: tOld, w: 4, spot: "家" }, { id: "k2", text: "他怕打雷", ts: tOld }],
    ["他爱在家煮面，怕打雷"],
    now
  );
  ok("sp3.tidy-spot", sp3Tidy.length === 1 && sp3Tidy[0].spot === "家" && sp3Tidy[0].w === 4, "做梦整理继承出处条目的 spot 与 w");
  const sp3Tidy2 = memory.applyTidy([{ id: "k1", text: "他怕打雷", ts: tOld }], ["他怕打雷"], now);
  ok("sp3.tidy-nospot", sp3Tidy2.length === 1 && !("spot" in sp3Tidy2[0]), "无 spot 来源不带标签");
  const sp3Home = { id: "a", text: "他家的猫爱蹲键盘上", ts: new Date("2026-06-01T10:00:00").getTime(), spot: "家" };
  const sp3Else = { id: "b", text: "他在公司楼下吃了麻辣烫", ts: new Date("2026-11-01T10:00:00").getTime() };
  const sp3Base = memory.memoryBlock([sp3Home, sp3Else], "", [], undefined);
  ok("sp3.mem-block-base", sp3Base.indexOf("麻辣烫") < sp3Base.indexOf("键盘上"), "无 spot 参数维持新→旧");
  const sp3Boost = memory.memoryBlock([sp3Home, sp3Else], "", [], undefined, "家");
  ok("sp3.mem-block-boost", sp3Boost.indexOf("(2026-06)") >= 0 && sp3Boost.indexOf("键盘上") < sp3Boost.indexOf("麻辣烫"), "在家时在家形成的旧记忆排前（每行仍带年月，时间线不乱）");
  const sp3Miss = memory.memoryBlock([sp3Home, sp3Else], "", [], undefined, "外面");
  ok("sp3.mem-block-miss", sp3Miss.indexOf("麻辣烫") < sp3Miss.indexOf("键盘上"), "spot 不命中维持新→旧");
  // v1.311.0 前瞻召回·记忆账本：入账盖 when（iCal TRIGGER 同构）、整理继承、日子临近优先装填
  const tmT0 = new Date(2026, 10, 27).getTime();
  const tmRD = 86400000;
  const tmOps = memory.applyOps([], [{ text: "他下周三体检" }], [], new Date(2026, 10, 27, 15, 0, 0).getTime());
  ok("tm.mem-stamp", tmOps[0].when && tmOps[0].when.lo === tmT0 + 5 * tmRD && tmOps[0].when.hi === tmT0 + 6 * tmRD && tmOps[0].when.label === "下周三", "前瞻锚结构化：新条盖 when 区间（周五说的下周三=12月2日）");
  const tmNoOps = memory.applyOps([], [{ text: "他爱在家煮面" }], [], tmT0);
  ok("tm.mem-nostamp", !("when" in tmNoOps[0]), "无未来锚不盖（旧口径零变化）");
  const tmTidy = memory.applyTidy([{ id: "k1", text: "他下周三体检", ts: tmT0 - tmRD, when: { lo: tmT0 + 5 * tmRD, hi: tmT0 + 6 * tmRD, label: "下周三" } }], ["他下周三体检，怕打雷"], tmT0);
  ok("tm.tidy-inherit", tmTidy[0].when && tmTidy[0].when.lo === tmT0 + 5 * tmRD, "做梦整理改写说法继承出处条目的 when");
  const tmCall = tmT0 + 3 * tmRD; // 固定钟：下周一 0 点
  const tmNew = { id: "b", text: "他在公司楼下吃了麻辣烫", ts: tmCall };
  const tmFar = { id: "a", text: "他周三体检别忘空腹", ts: tmT0 - 20 * tmRD, when: { lo: tmCall + 3 * tmRD, hi: tmCall + 4 * tmRD, label: "大后天" } };
  const tmBase = memory.memoryBlock([tmFar, tmNew], "", [], undefined, undefined, tmCall);
  ok("tm.block-base", tmBase.indexOf("麻辣烫") < tmBase.indexOf("空腹"), "还太远不提前占预算，维持新→旧");
  const tmAhead = { id: "a", text: "他周三体检别忘空腹", ts: tmT0 - 20 * tmRD, when: { lo: tmCall, hi: tmCall + 2 * tmRD, label: "明天" } };
  const tmBoost = memory.memoryBlock([tmAhead, tmNew], "", [], undefined, undefined, tmCall);
  ok("tm.block-boost", tmBoost.indexOf("空腹") < tmBoost.indexOf("麻辣烫"), "日子临近（未过期且两天内到）排最前——到了该惦记的时候");
  const tmLate = { id: "a", text: "他周三体检别忘空腹", ts: tmT0 - 20 * tmRD, when: { lo: tmCall - 3 * tmRD, hi: tmCall - 3600000, label: "明天" } };
  const tmOver = memory.memoryBlock([tmLate, tmNew], "", [], undefined, undefined, tmCall);
  ok("tm.block-over", tmOver.indexOf("麻辣烫") < tmOver.indexOf("空腹"), "已过期不当现状催，回常规时间线");
  // 编排接线：第 8 次提炼触发做梦——同一时刻发整理+画像两个请求，canned 应用落库
  delete storage[memory.MEMORY_KEY];
  const raw = [];
  wx.request = (opts) => raw.push(opts);
  const settings = { apiBase: "https://x", bridgePin: "k", model: "m" };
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

// ---- 3a-2. chatPayload 转账/语音标注（v1.424.0）：转账卡 v1.417.0 起靠裸「[转账] ¥xx」
// 文字层进上下文，模型不知是转账更不知收没收（真机反馈：转账后发消息她完全不接）——
// 按卡状态注入「谁转的/收没收」；语音带转写标「她听到了」防她把转写当打字，没转写的
// [语音] 占位注明听不到+自然接话（裸占位配 persona 语音方阵曾让她次次说没功夫听）。
asyncTests.push(async function testPayloadTransferVoice() {
  const outT = await buildApiMessages(
    [
      { role: "user", transfer: { amount: 52, note: "午饭", state: "sent" }, content: "[转账] ¥52.00（午饭）" },
      { role: "user", transfer: { amount: 888, note: "", state: "got" }, content: "[转账] ¥888.00" },
      { role: "ai", pay: { amount: 20, note: "", state: "got" }, content: "[转账] ¥20.00" },
      { role: "ai", pay: { amount: 66, note: "", state: "returned" }, content: "[转账] ¥66.00" },
      { role: "user", transfer: { amount: 30, note: "", state: "expired" }, content: "[转账] ¥30.00" }
    ],
    null,
    3
  );
  eq("pl.tf-sent", outT[0].content, "[转账] ¥52.00（午饭）〔他给你转了 52.00 元，你还没点收〕");
  eq("pl.tf-got", outT[1].content, "[转账] ¥888.00〔他给你转了 888.00 元，你已收下〕");
  eq("pl.pay-got", outT[2].content, "[转账] ¥20.00〔你转给他 20.00 元，他已收下〕");
  eq("pl.pay-returned", outT[3].content, "[转账] ¥66.00〔你转给他 66.00 元，他退还了〕");
  eq("pl.tf-expired", outT[4].content, "[转账] ¥30.00〔他给你转了 30.00 元，你 24 小时没收，已退回他〕");
  const outN = await buildApiMessages([{ role: "user", content: "普通话" }], null, 3);
  eq("pl.tf-plain", outN[0].content, "普通话"); // 无卡消息不受影响

  const outV = await buildApiMessages(
    [
      { role: "user", voicePath: "v1", content: "今晚吃火锅吗" },
      { role: "ai", voicePath: "v2", content: "吃啊" },
      { role: "user", voicePath: "v3", content: "[语音]" }
    ],
    null,
    3
  );
  eq("pl.voice-heard", outV[0].content, "今晚吃火锅吗〔这条是他发的语音，你点开听到了〕");
  eq("pl.voice-ai-skip", outV[1].content, "吃啊"); // 她自己的 TTS 语音不标
  eq("pl.voice-blank", outV[2].content, "[语音]（他发来一条语音，你没转出文字听不到内容——自然接话，别每次都说没空听）");
});

// ---- 3b. chatPayload 时间前缀（v1.306.0）：载荷历史不带时间戳，昨夜对话里的「凌晨两点」
// 会被她当成现在（真机反馈：早上九点她还以为在凌晨）——对齐聊天页时间条规则（间隔
// >5 分钟插新时间条、措辞同 timeGroup.label），给每段 burst 首条挂〔时间〕前缀。
asyncTests.push(async function testPayloadTimePrefix() {
  const NOW = new Date(2026, 10, 27, 9, 0, 0).getTime(); // 2026-11-27 09:00 周五
  // 纯函数：无 ts 不挂；窗口首条挂
  eq("tp.no-ts", timePrefix(null, 0, NOW), "");
  eq("tp.first", timePrefix(null, NOW, NOW), "〔09:00〕");
  // burst 内（≤5 分钟）不挂 / 超间隔挂
  eq("tp.burst", timePrefix(NOW - 4 * 60 * 1000, NOW, NOW), "");
  eq("tp.gap", timePrefix(NOW - 6 * 60 * 1000, NOW, NOW), "〔09:00〕");
  // 昨天 / 前天 / 跨年措辞与时间条同源
  const y2am = new Date(2026, 10, 26, 2, 14, 0).getTime();
  eq("tp.yesterday", timePrefix(0, y2am, NOW), "〔昨天 02:14〕");
  const d25 = new Date(2026, 10, 25, 2, 14, 0).getTime();
  eq("tp.older", timePrefix(0, d25, NOW), "〔11月25日 02:14〕");
  const cy = new Date(2025, 11, 30, 23, 5, 0).getTime();
  eq("tp.crossyear", timePrefix(0, cy, NOW), "〔2025年12月30日 23:05〕");

  // 集成：昨夜 2 点 burst + 今早 9 点新消息——burst 首条挂〔昨天 02:00〕、burst 内
  // 续条不挂（她那句「现在都凌晨两点了」被首条时间锚定成昨夜的话）、今早新消息挂〔09:00〕
  const t2 = new Date(2026, 10, 26, 2, 0, 0).getTime();
  const out = await buildApiMessages(
    [
      { role: "user", content: "睡了吗", ts: t2 },
      { role: "ai", content: "还没呢，现在都凌晨两点了", ts: t2 + 30 * 1000 },
      { role: "user", content: "再聊会儿", ts: t2 + 60 * 1000 },
      { role: "user", content: "早", ts: NOW }
    ],
    null,
    3,
    NOW
  );
  eq("tp.pl-first", out[0].content, "〔昨天 02:00〕睡了吗");
  eq("tp.pl-ai", out[1].content, "还没呢，现在都凌晨两点了");
  eq("tp.pl-burst", out[2].content, "再聊会儿");
  eq("tp.pl-now", out[3].content, "〔09:00〕早");
  // 无 ts 的旧记录不挂前缀（兼容老账本）
  const outNoTs = await buildApiMessages(
    [
      { role: "user", content: "老消息" },
      { role: "ai", content: "嗯" },
      { role: "user", content: "新消息", ts: NOW }
    ],
    null,
    3,
    NOW
  );
  eq("tp.pl-nolegacy", outNoTs[0].content, "老消息");
  eq("tp.pl-legacy-ai", outNoTs[1].content, "嗯");
  eq("tp.pl-legacy-new", outNoTs[2].content, "〔09:00〕新消息"); // 无 ts 前驱不挡新前缀
  // 照片消息也带前缀
  const outP = await buildApiMessages(
    [{ role: "user", imgPath: "x", content: "", ts: NOW }],
    async () => "QQ",
    3,
    NOW
  );
  eq("tp.pl-photo", outP[0].content[0].text, "〔09:00〕（发了一张照片给你看）");
});

// ---- 3c. spot 推断层（v1.307.0）：geo.place 静态四选一 / schedule 带时段活动 /
// herloc.SPOTS 位置卡三套账互不认识——「·家」跟「正在上班」同轮矛盾、人在公司发
// 「家」卡。spotOf 用日程活动把三账缝一层，推断只进展示层不落新状态字段。
asyncTests.push(async function testSpot() {
  const NOW = new Date(2026, 10, 27, 9, 0, 0).getTime(); // 2026-11-27 09:00 周五
  const gHome = { herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: NOW };
  const geo2 = require("../miniprogram/utils/geo.js");
  // 词表桶：睡→家；通勤腿→路上；出门类→外面；上班类→公司
  eq("sp.sleep", geo2.spotOf(gHome, "睡着", NOW), "家");
  eq("sp.commute", geo2.spotOf(gHome, "走路上班", NOW), "路上");
  eq("sp.commute2", geo2.spotOf(gHome, "下班路上", NOW), "路上");
  eq("sp.out", geo2.spotOf(gHome, "逛超市逛菜市场", NOW), "外面");
  eq("sp.work", geo2.spotOf(gHome, "上午的活儿", NOW), "公司");
  eq("sp.work2", geo2.spotOf(gHome, "加班赶活儿", NOW), "公司");
  // 裸「午饭」按星期几分账：工作日食堂（公司）、周末家
  eq("sp.lunch-wd", geo2.spotOf(gHome, "午饭", NOW), "公司");
  const SUN = new Date(2026, 10, 29, 13, 30, 0).getTime(); // 周日 13:30（cityWalk 窗口 12:59 已收）
  eq("sp.lunch-we", geo2.spotOf(gHome, "午饭", SUN), "家");
  // 在途最高优先；认不出的活动落回静态 place
  const gTrip = { herCity: "成都", mode: "traveling", place: "路上", trip: { dest: "北京", arriveAt: NOW + 3600 * 1000 }, since: NOW };
  eq("sp.traveling", geo2.spotOf(gTrip, "上午的活儿", NOW), "路上");
  eq("sp.fallback", geo2.spotOf(gHome, "不知道在干嘛", NOW), "家");
  // 无活动文本 → 静态 place（旧路径原样，geo.b-her 兼容）
  eq("sp.no-act", geo2.spotOf(gHome, "", NOW), "家");

  // 时空对齐期（v1.387.0）：时段账窗口覆盖——runNote 周六 18:00-19:59 河堤跑步、
  // bookNote 周日 9:00-11:59 楼下旧书店、cityWalkNote 周日 12:00-12:59 老城区抽卡，
  // 模板居家词（睡回笼觉/赖床刷手机/饭后瘫着/看剧）在这三段不再把 spotOf 推成「家」
  const SAT_PM = new Date(2026, 10, 28, 18, 30, 0).getTime(); // 周六 18:30（runNote 窗口内）
  const SAT_LATE = new Date(2026, 10, 28, 19, 30, 0).getTime(); // 周六 19:30（窗口内尾段）
  const SAT_PRE = new Date(2026, 10, 28, 17, 30, 0).getTime(); // 周六 17:30（窗口外）
  const SUN_AM = new Date(2026, 10, 29, 10, 0, 0).getTime(); // 周日 10:00（bookNote 窗口内）
  const SUN_NOON = new Date(2026, 10, 29, 12, 30, 0).getTime(); // 周日 12:30（cityWalk 窗口内）
  const SUN_EARLY = new Date(2026, 10, 29, 8, 30, 0).getTime(); // 周日 8:30（窗口外）
  eq("pa.run-sat", geo2.spotOf(gHome, "饭后瘫着", SAT_PM), "外面");
  eq("pa.run-sat-late", geo2.spotOf(gHome, "看剧", SAT_LATE), "外面");
  eq("pa.book-sun", geo2.spotOf(gHome, "赖床刷手机", SUN_AM), "外面");
  eq("pa.walk-sun", geo2.spotOf(gHome, "起床洗漱", SUN_NOON), "外面");
  eq("pa.win-off-sat", geo2.spotOf(gHome, "饭后瘫着", SAT_PRE), "家");
  eq("pa.win-off-sun", geo2.spotOf(gHome, "睡回笼觉", SUN_EARLY), "家");
  // herloc 位置卡池：外面池含三张时段账落点卡（bookNote 书店/runNote 河堤/persona:405 便利店）
  const hlP = require("../miniprogram/utils/herloc.js");
  const outPool = hlP.SPOTS.filter(function (x) { return x.spot === "外面"; }).map(function (x) { return x.name; }).join("|");
  ok("pa.pool", outPool.indexOf("楼下旧书店") >= 0 && outPool.indexOf("河堤跑步道") >= 0 && outPool.indexOf("便利店门口") >= 0 && outPool.indexOf("老城区 · 肠粉店") >= 0, "外面位置卡池含三张时段账落点卡+原有肠粉店（hl.SPOTS）");
  // 源码审计：geo 窗口覆盖锚注 schedule 三账，herloc 卡注锚三账名
  const fsP = require("fs");
  const srcGeoP = fsP.readFileSync("miniprogram/utils/geo.js", "utf8");
  const srcHlP = fsP.readFileSync("miniprogram/utils/herloc.js", "utf8");
  ok("pa.wired", srcGeoP.indexOf("herSpotWindow(now)") >= 0 && srcGeoP.indexOf("时段账窗口覆盖") >= 0 && srcHlP.indexOf("楼下旧书店") >= 0 && srcHlP.indexOf("河堤跑步道") >= 0 && srcHlP.indexOf("便利店门口") >= 0 && srcHlP.indexOf("时空对齐期") >= 0, "接线：geo.spotOf 窗口覆盖走日程层公共读数+herloc 三卡（schedule 三账是地点权威）");

  // 时空对齐二期（v1.388.0）：schedule.herSpotWindow 公共读数——spotOf 推断与 herloc
  // 卡池精滤的同一把尺（两处本地判定会漂移，抽到日程层）
  const schP = require("../miniprogram/utils/schedule.js");
  eq("hw.run", schP.herSpotWindow(new Date(2026, 10, 28, 18, 30, 0).getTime()), "run");
  eq("hw.run-edge", schP.herSpotWindow(new Date(2026, 10, 28, 20, 0, 0).getTime()), "");
  eq("hw.book", schP.herSpotWindow(new Date(2026, 10, 29, 10, 0, 0).getTime()), "book");
  eq("hw.book-edge", schP.herSpotWindow(new Date(2026, 10, 29, 12, 0, 0).getTime()), "walk"); // book 11:59 收，12:00 起 walk
  eq("hw.walk", schP.herSpotWindow(new Date(2026, 10, 29, 12, 30, 0).getTime()), "walk");
  eq("hw.walk-edge", schP.herSpotWindow(new Date(2026, 10, 29, 13, 0, 0).getTime()), "");
  eq("hw.off", schP.herSpotWindow(new Date(2026, 10, 27, 9, 0, 0).getTime()), ""); // 周五无窗
  // herloc 卡池精滤：窗口内她「就在那」——外面池收窄到窗口落点卡，书店时段不发便利店卡
  eq("hs.decide-run", hlP.decide({ now: SAT_PM, rounds: 9, lastAt: 0, rand: 0.1, pick: 0.5, content: "你在哪", spot: "外面" }).location.name, "河堤跑步道");
  eq("hs.decide-book", hlP.decide({ now: SUN_AM, rounds: 9, lastAt: 0, rand: 0.1, pick: 0.5, content: "你在哪", spot: "外面" }).location.name, "楼下旧书店");
  eq("hs.decide-walk", hlP.decide({ now: SUN_NOON, rounds: 9, lastAt: 0, rand: 0.1, pick: 0.5, content: "你在哪", spot: "外面" }).location.name, "老城区 · 肠粉店");
  // 窗口外全池原行为；不传 spot（旧调用）不受精滤影响
  ok("hs.decide-flat", hlP.decide({ now: SAT_PRE, rounds: 9, lastAt: 0, rand: 0.1, pick: 0.5, content: "你在哪", spot: "外面" }) !== null, "窗口外外面池保持全池可出");
  ok("hs.decide-legacy", hlP.decide({ now: NOW, rounds: 9, lastAt: 0, rand: 0.1, pick: 0.5, content: "你在哪", spot: "外面" }) !== null, "不传窗口（旧调用）全池不变");
  // 源码审计：geo/herloc 都走公共读数，两处本地窗口判定不再存在
  ok("audit.hs-wired", srcGeoP.indexOf("herSpotWindow(now)") >= 0 && srcGeoP.indexOf('require("./schedule")') >= 0 && srcGeoP.indexOf("x >= 1080 && x < 1200") < 0 && srcHlP.indexOf("时段账窗口精滤") >= 0 && srcHlP.indexOf("herSpotWindow(now)") >= 0 && srcHlP.indexOf('slot: "book"') >= 0 && srcHlP.indexOf('slot: "run"') >= 0, "接线：geo.spotOf+herloc.decide 都走 schedule.herSpotWindow（一把尺）+三卡 slot 字段，geo 本地窗口判定已移除");

  // placeBlock 第三参：带活动时后缀换 spot 推断（上班时段不再挂「·家」）
  const wb = geo2.placeBlock(gHome, NOW, "上午的活儿");
  ok("sp.placeblock-work", wb.indexOf("她现在在成都（长居）·公司") >= 0 && wb.indexOf("·家") < 0);
  // 不带活动（旧调用）行为原样
  const wo = geo2.placeBlock(gHome, NOW);
  ok("sp.placeblock-legacy", wo.indexOf("她现在在成都（长居）·家") >= 0);

  // herloc：spot 过滤——家只出家卡；公司在公司/茶水间里挑；路上恒 null（在途无坐标可给）
  const hl = require("../miniprogram/utils/herloc.js");
  const ask = { now: NOW, rounds: 9, lastAt: 0, rand: 0.1, pick: 0.5, content: "你在哪" };
  eq("hl.spot-home", hl.decide(Object.assign({}, ask, { spot: "家" })).location.name, "家 · 两室一厅");
  const wk = hl.decide(Object.assign({}, ask, { spot: "公司" })).location.name;
  ok("hl.spot-work", wk === "公司 · 游戏大楼" || wk === "茶水间");
  eq("hl.spot-road", hl.decide(Object.assign({}, ask, { spot: "路上" })), null);
  // 不传 spot（旧调用）仍全表可出
  ok("hl.spot-legacy", hl.decide(ask) !== null);

  // chatFlow 接线：placeBlock 第三参 + maybeHerloc spot 传参（chat.js 调用点不动）
  const cf = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("sp.wire", cf.indexOf("geo.placeBlock(location, now0, actNow, moved.line)") >= 0 && cf.indexOf("spot: geo.spotOf(g, act, now0)") >= 0 && cf.indexOf("const actNow = schedule.currentAct(schedule.linesForNow(now0), now0)") >= 0, "chatFlow 接线：位置块挂日程 spot 推断 + 动线行第四参（v1.314.0），herloc 只出兼容当地的卡（traveling 恒不发）");

  // v1.308.0 空间二期·场景卷：检索兜底层吃 spot（Generative Agents arena 精神）——
  // 她此刻在哪，零命中闲聊轮的环境卷就跟到哪（在家聊家/在公司聊公司）；有话题仍走
  // 关键词不抢麦；路上没卷、卷不在池都落回小时轮换，宁模糊勿错。公司卷在 lorepack1，
  // 此处（lp 段之前）未挂载，正路径断言在 lp.spot-co。
  const personaS = require("../miniprogram/utils/persona.js");
  const T_SP = new Date(2026, 10, 27, 9, 0, 0).getTime();
  ok("sp2.map", personaS.SPOT_VOL["家"] === "home" && personaS.SPOT_VOL["公司"] === "lp1-co-structure" && personaS.SPOT_VOL["外面"] === "citylife" && !personaS.SPOT_VOL["路上"], "spot→场景卷映射：家/公司/外面有卷，路上没卷（在途无场景可讲）");
  eq("sp2.home", personaS.rotate(T_SP, "家").id, "home");
  eq("sp2.co-fb", personaS.rotate(T_SP, "公司").id, personaS.rotate(T_SP).id);
  eq("sp2.out", personaS.rotate(T_SP, "外面").id, "citylife");
  eq("sp2.road", personaS.rotate(T_SP, "路上").id, personaS.rotate(T_SP).id);
  eq("sp2.missing", personaS.rotate(T_SP, "月球").id, personaS.rotate(T_SP).id);
  const rotSel = personaS.selectVolumes("", T_SP, "家");
  ok("sp2.sel", rotSel.source === "rotate" && rotSel.volumes.length === 1 && rotSel.volumes[0].id === "home", "闲聊轮兜底吃 spot：在家零命中轮出 home 卷");
  ok("sp2.topic", personaS.selectVolumes("甲方又改需求了", T_SP, "家").source === "keyword", "有话题仍走关键词，spot 不抢麦");
  ok("sp2.wire", cf.indexOf("persona.selectVolumes(triggerText, now0, spot)") >= 0 && cf.indexOf("const spot = geo.spotOf(location, actNow, now0)") >= 0 && cf.indexOf("geo.placeBlock(location, now0, actNow, moved.line)") >= 0, "chatFlow 接线：spot 同源喂检索兜底层与位置块（herloc 卡走 chat.js 调用点原样不动；v1.314.0 位置块扩第四参带动线行）");
  // v1.310.0 空间三期：记忆/照片账本的空间标签——入账盖 spot（提炼轮+照片轮各自算），召回三处同源吃 spot
  ok("sp3.wire", cf.indexOf("memoryBlock(memory.loadMemory(), memory.loadProfile(), memory.loadPast(), undefined, spot, now0)") >= 0 && cf.indexOf("photoMemory.block(now0, spot)") >= 0 && cf.indexOf("photoMemory.selectPhoto(triggerText, now0, spot)") >= 0 && cf.indexOf("memory.applyOps(existing, ops.add, ops.del, now0, { spot: spotNow })") >= 0 && cf.indexOf("geo.spotOf(g, act, now0)") >= 0, "chatFlow 接线：两账入账盖 spot、召回三处（memoryBlock/photoMemory.block/selectPhoto）同源吃 spot（v1.311.0 memoryBlock 六参带 now0）");

  // ---- v1.314.0 空间五期·她的动线事件（Generative Agents movement event 同构）----
  // spot 迁移不再静默换挡：迁移记账（herSpot/herSpotTs 白名单持久化）+ 刚迁到
  // （新一段日程开头 ≤45 分钟）才轻锚「她刚下班回到家」，久了只记账不播报。
  const geoM = require("../miniprogram/utils/geo.js");
  const schedM = require("../miniprogram/utils/schedule.js");
  const NOON = new Date(2026, 10, 27, 19, 10).getTime();
  const NOON_MIN = 19 * 60 + 10;
  eq("ml.words", geoM.MOVE_WORDS["公司>家"], "她刚下班回到家");
  ok("ml.fresh", geoM.moveStamp({ herSpot: "公司", place: "家" }, "到家·洗漱", NOON, NOON_MIN - 10).line.indexOf("刚下班") >= 0, "段开头10分钟=刚迁到，播报「刚下班回到家」");
  eq("ml.stale", geoM.moveStamp({ herSpot: "公司", place: "家" }, "到家·洗漱", NOON, NOON_MIN - 120).line, "");
  eq("ml.boundary", geoM.moveStamp({ herSpot: "公司", place: "家" }, "到家", NOON, NOON_MIN - 46).line, "");
  eq("ml.same", geoM.moveStamp({ herSpot: "家", place: "家" }, "做饭", NOON, NOON_MIN - 10).changed, false);
  eq("ml.first", geoM.moveStamp({ place: "家" }, "做饭", NOON, NOON_MIN - 10).changed, false);
  eq("ml.road", geoM.moveStamp({ herSpot: "家" }, "通勤", NOON, NOON_MIN - 10).line, "");
  eq("ml.unknown", geoM.moveStamp({ herSpot: "公司", place: "家" }, "到家", NOON, null).line, "");
  ok("ml.stamp", (function () { const r = geoM.moveStamp({ herSpot: "公司", place: "家" }, "到家", NOON, NOON_MIN - 5); return r.geo.herSpot === "家" && r.geo.herSpotTs === NOON; })(), "记账盖 herSpot/herSpotTs");
  ok("ml.roundtrip", (function () { geoM.saveGeo(geoM.moveStamp({ herSpot: "公司", place: "家" }, "到家", NOON, NOON_MIN - 5).geo); const back = geoM.loadGeo(NOON); return back.herSpot === "家" && back.herSpotTs === NOON; })(), "herSpot/herSpotTs 进归档白名单，loadGeo 不丢");
  ok("ml.pb", geoM.placeBlock({ herSpot: "公司", place: "家", herCity: "成都", userCity: "成都" }, NOON, "到家·洗漱", "她刚下班回到家").indexOf("她刚下班回到家") >= 0 && geoM.placeBlock({ place: "家" }, NOON, "到家·洗漱").indexOf("她刚下班") < 0, "位置块第四参收动线行；不带参行为原样（向后兼容）");
  eq("schedule.as", schedM.actStartMin([{ f: 1080, t: 1320, a: "到家" }], NOON), 1080);
  eq("schedule.as-empty", schedM.actStartMin([], NOON), null);
  ok("ml.wire", cf.indexOf("geo.moveStamp(location, actNow, now0") >= 0 && cf.indexOf("if (moved.changed) location = geo.saveGeo(moved.geo);") >= 0 && cf.indexOf("geo.placeBlock(location, now0, actNow, moved.line)") >= 0, "chatFlow 接线：迁移记账落库 + 位置块带动线行（sp.wire/sp2.wire 字面量同步扩写）");
});

// ---- 4. config.js：v1.422.0 聊天上云 + v1.423.0 拼装上云双口 + v1.425.0 PIN 零配置化——apiBase 恒指桥 /chat（小口）、chatV2 恒指 /chatv2（主聊天），PIN 跟档案（没配落内置默认），storage 旧值不顶 + 用户可调项保留 ----
(function testConfig() {
  storage.aigf_settings = { apiKey: "", apiBase: "https://old.example.com", chatV2: "https://old.example.com/v1", bridgePin: "old-pin", model: "old-model", temperature: 0.5 };
  const s = config.loadSettings();
  eq("cfg.model-forced", s.model, config.DEFAULTS.model);
  eq("cfg.base-forced", s.apiBase, hisData.loadBridgeBase().replace(/\/+$/, "") + "/chat"); // 聊天接口永远指桥（小口）
  eq("cfg.chatv2-forced", s.chatV2, hisData.loadBridgeBase().replace(/\/+$/, "") + "/chatv2"); // 拼装端点同桥（主聊天）
  eq("cfg.pin-from-his", s.bridgePin, hisData.loadBridgePin()); // 鉴权与档案同步同一把
  ok("cfg.old-base-dropped", s.apiBase.indexOf("old.example.com") < 0 && s.chatV2.indexOf("old.example.com") < 0, "storage 旧接口地址不顶——防换桥后残留");
  // v1.425.0 零配置化：PIN 没配也落内置默认——chatReady 门常态是开的，开箱即聊
  delete storage.aigf_bridge_pin; // 摘套件级 seed 还原零配置口径（块内摘块内还）
  eq("cfg.pin-zero-default", hisData.loadBridgePin(), hisData.DEFAULT_BRIDGE_PIN);
  ok("cfg.ready-zero-config", config.chatReady(config.loadSettings()), true, "零配置 loadSettings（无 PIN 存储）也能过 chatReady 门");
  hisData.saveBridgePin("custom-pin-9"); // 换密码路径：设置页覆盖默认（需同步 Worker AIGF_PIN）
  eq("cfg.pin-override", hisData.loadBridgePin(), "custom-pin-9");
  storage.aigf_bridge_pin = "smoke-pin"; // seed 还原，后续用例继续放行
  eq("cfg.saved-temp-kept", s.temperature, 0.5);
  eq("cfg.effort-default", config.DEFAULTS.effort, "high");
  // chatReady：公网需 PIN，本地免鉴权，缺地址不行
  eq("cfg.ready-public-no-pin", config.chatReady({ apiBase: "https://aigf.x/chat" }), false);
  eq("cfg.ready-public-pin", config.chatReady({ apiBase: "https://aigf.x/chat", bridgePin: "p" }), true);
  eq("cfg.ready-local", config.chatReady({ apiBase: "http://127.0.0.1:8787/chat" }), true);
  eq("cfg.ready-no-base", config.chatReady({ bridgePin: "p" }), false);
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
    { personaName: "小雅", personaPrompt: "p", temperature: 0.7, contextLimit: 30, apiBase: "x", bridgePin: "k" }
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
  // v1.251.0 备份扩容：世界书/作者注释/拍一拍后缀/他的档案/她的位置进备份（version 2）
  const json2 = buildBackup(
    "画像",
    [{ text: "m", ts: 1 }],
    { personaName: "小雅", personaPrompt: "p", temperature: 0.7, contextLimit: 30 },
    {
      lore: "母校=川大\n团子=橘猫",
      authorNote: "别老问我累不累",
      patSuffix: "的小脸蛋",
      hisFacts: [{ source: "blog", category: "栈", fact: "Node 24", ts: 9, id: "f1" }],
      geo: { herCity: "成都", sameCity: false }
    }
  );
  const p2 = parseBackup(json2);
  ok("bk2.roundtrip", !!p2);
  eq("bk2.lore", p2.extras.lore, "母校=川大\n团子=橘猫");
  eq("bk2.note", p2.extras.authorNote, "别老问我累不累");
  eq("bk2.pat", p2.extras.patSuffix, "的小脸蛋");
  eq("bk2.his", p2.extras.hisFacts.length, 1);
  eq("bk2.geo", p2.extras.geo.herCity, "成都");
  eq("bk2.version", JSON.parse(json2).version, 3); // v1.260.0 起版本 3（聊天记录进备份）
  ok("bk2.no-secret", json2.indexOf("apiKey") < 0); // 扩容不能把密钥带进来
  // v1 老备份兼容：没有 v2 字段 → extras 全空缺省，恢复时空值不动现有配置
  const v1 = parseBackup('{"app":"ai-girlfriend","version":1,"memory":["a"]}');
  eq("bk2.v1-lore", v1.extras.lore, "");
  eq("bk2.v1-his", v1.extras.hisFacts, null);
  eq("bk2.v1-geo", v1.extras.geo, null);
  // v2 字段类型乱塞不炸：数组当字符串来 → 缺省空
  const weird = parseBackup('{"app":"ai-girlfriend","version":2,"memory":[],"lore":["x"],"geo":[1,2]}');
  eq("bk2.weird-lore", weird.extras.lore, "");
  eq("bk2.weird-geo", weird.extras.geo, null);
  // v1.259.0 对话脉络进备份（digest 段；upTo 不存——备份不含聊天记录，恢复后从头对齐）
  const json3 = buildBackup("画像", [{ text: "m", ts: 1 }], null, { digest: "他今天聊了项目与晚饭" });
  const p3 = parseBackup(json3);
  eq("bk3.digest", p3.extras.digest, "他今天聊了项目与晚饭");
  eq("bk3.v1-digest", parseBackup('{"app":"ai-girlfriend","version":1,"memory":["a"]}').extras.digest, "");
  const weird3 = parseBackup('{"app":"ai-girlfriend","version":2,"memory":[],"digest":[1]}');
  eq("bk3.weird-digest", weird3.extras.digest, "");
  // v1.260.0 备份扩容 v3：聊天记录原样进备份（微信 聊天记录迁移与备份 同构）
  const hisRec = [{ id: "m1", role: "user", content: "早", ts: 1 }, { id: "m2", role: "ai", content: "早呀", ts: 2, imgPath: "/x.jpg" }];
  const json4 = buildBackup("画像", [{ text: "m", ts: 1 }], null, { history: hisRec });
  const p4 = parseBackup(json4);
  eq("bk4.history", JSON.stringify(p4.extras.history), JSON.stringify(hisRec)); // 原样透传，恢复走 saveHistory 清洗
  eq("bk4.v2-history", parseBackup('{"app":"ai-girlfriend","version":2,"memory":["a"]}').extras.history.length, 0); // 老备份缺字段=不动现有聊天
  eq("bk4.weird-history", parseBackup('{"app":"ai-girlfriend","version":2,"memory":[],"history":"x"}').extras.history.length, 0); // 类型乱塞不炸
  const setSrc2 = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  ok("bk4.wire", setSrc2.indexOf("history: store.loadHistory(), // v1.260.0") >= 0 && setSrc2.indexOf("if (Array.isArray(x.history) && x.history.length) store.saveHistory(x.history)") >= 0, "备份出口带聊天记录；恢复非空才写回且走 saveHistory 唯一写入门（自带过滤+500 上限清洗），v1/v2 老备份缺字段不动现有聊天");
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

// ---- 10b. lorebook.js：世界书解析与触发（v1.250.0，SillyTavern Lorebook 同构） ----
(function testLorebook() {
  const lorebook = require("../miniprogram/utils/lorebook");
  const entries = lorebook.parseLore("母校=我们大学是川大\n团子＝她养的橘猫\n\n没等号行\n=空关键词\n猫= 她养了团子 \ncAt=她养了团子");
  eq("lore.parse", entries.map((e) => e.k + "|" + e.v), ["母校|我们大学是川大", "团子|她养的橘猫", "猫|她养了团子", "cAt|她养了团子"]);
  eq("lore.pick", lorebook.pickLore("今天回母校看看", entries), "〔他话里提到的相关设定：我们大学是川大〕");
  eq("lore.pick-none", lorebook.pickLore("今天天气不错", entries), "");
  // 大小写不敏感：拉丁关键词 cAt vs 文本 Cat（v1.252.0 修活假绿后回归真语义，原输入无任何关键词）
  // v1.254.0 递归扫描后此处成真链式：cAt→她养了团子→内容含「团子」→递归拉入她养的橘猫
  eq("lore.pick-case", lorebook.pickLore("my Cat is cute", entries), "〔他话里提到的相关设定：她养了团子；她养的橘猫〕");
  eq("lore.pick-multi", lorebook.pickLore("带团子回母校", entries), "〔他话里提到的相关设定：我们大学是川大；她养的橘猫；她养了团子〕"); // 团子→橘猫→内容里的「猫」递归再拉入
  eq("lore.pick-empty", lorebook.pickLore("", entries), "");
  // v1.254.0 递归扫描（SillyTavern Recursive Scan 同构，depth 1=两轮硬顶）：命中条目的内容再扫一轮
  eq("lore.rec-chain", lorebook.pickLore("他家猫咪真可爱", entries), "〔他话里提到的相关设定：她养了团子；她养的橘猫〕"); // 猫→她养了团子→团子→她养的橘猫
  // 两轮硬顶（depth 1）：round0 命中的内容可触发 round1，round1 命中的内容不再扫——第三层止步
  const chain3 = lorebook.parseLore("甲=她提到了乙的事\n乙=其中关系到丙\n丙=第三个设定条目");
  eq("lore.rec-cap", lorebook.pickLore("说说甲吧", chain3), "〔他话里提到的相关设定：她提到了乙的事；其中关系到丙〕"); // 甲→乙（内容含丙词但 round1 命中即止）
  eq("lore.rec-plain", lorebook.pickLore("今天回母校看看", entries), "〔他话里提到的相关设定：我们大学是川大〕"); // 命中内容无次级关键词零串扰
  // v1.252.0 常驻条目（SillyTavern constant 蓝灯同构）：行首 * = 每轮无条件注入，pickLore 跳过防同轮双份
  const mixed = lorebook.parseLore("*团子=她养的橘猫\n母校=我们大学是川大\n*老梗=周五烧烤夜");
  eq("lore.const-parse", mixed.map((e) => (e.constant ? "*" : "") + e.k + "|" + e.v), ["*团子|她养的橘猫", "母校|我们大学是川大", "*老梗|周五烧烤夜"]);
  eq("lore.const-pick", lorebook.pickConstant(mixed), "〔她始终知道的设定：她养的橘猫；周五烧烤夜〕");
  eq("lore.const-noscan", lorebook.pickLore("团子又踩键盘了", mixed), ""); // 常驻词命中触发扫描不重复注入
  eq("lore.const-plain-scan", lorebook.pickLore("回母校看看", mixed), "〔他话里提到的相关设定：我们大学是川大〕");
  eq("lore.const-none", lorebook.pickConstant(lorebook.parseLore("母校=川大")), ""); // 无常驻零影响
  const many = [];
  for (let i = 0; i < 40; i += 1) many.push("k" + i + "=v" + i);
  eq("lore.cap", lorebook.parseLore(many.join("\n")).length, 30);
})(); // v1.252.0 修：v1.250 落码时这里写成 `});`——IIFE 声明后从未调用，lore.* 直测全程假绿，7+5 断言今起真跑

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
  const settings = { apiBase: "https://x", bridgePin: "k", model: "m" };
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
  const pd = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, downHist, async () => "", "", now);
  ok("tc.gate-down", sysOf(pd).indexOf("【他的状态】") >= 0 && sysOf(pd).indexOf("【你们的梗】") < 0);
  // 控制组：没低落时同一条梗正常递出（block 点亮）
  wx.setStorageSync(jokes.KEY, [{ phrase: "测试梗", k: ["测试"], at: now - 3 * 24 * H, m: 0 }]);
  const ph = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, [mk("今天吃了火锅", now - H)], async () => "", "", now);
  ok("tc.gate-ok", sysOf(ph).indexOf("【你们的梗】") >= 0 && sysOf(ph).indexOf("测试梗") >= 0 && sysOf(ph).indexOf("【他的状态】") < 0);
  delete storage[jokes.KEY];

  // 接线审计：greetCheck 低落不开场分享热搜；buildPayload 玩梗双路门控 + 软提示注入
  const cf9 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.tc-wire", cf9.indexOf("frTopic || tact.downWindow") >= 0 && cf9.indexOf("? \"\" : trending.greetShare(now0)") >= 0);
  ok("audit.tc-gate", cf9.indexOf("const down = tact.downWindow(recentUsers, now0)") >= 0 && cf9.indexOf("(fuBlock || pmBlock || down || cold || rp) ? \"\" : jokes.block") >= 0 && cf9.indexOf("(down || cold || rp ? \"\" : jokes.selectJoke") >= 0);
  ok("audit.tc-note", cf9.indexOf("tact.note(recentUsers, now0)") >= 0);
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
  const pc = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, coldHist, async () => "", "", now);
  ok("wl.gate-cold", sysOf(pc).indexOf("【他的兴致】") >= 0 && sysOf(pc).indexOf("【你们的梗】") < 0);
  // 控制组：他正经说话时同一条梗正常递出
  wx.setStorageSync(jokes.KEY, [{ phrase: "测试梗", k: ["测试"], at: now - 3 * 24 * H, m: 0 }]);
  const ph2 = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, [mk("今天吃了火锅", now - H)], async () => "", "", now);
  ok("wl.gate-ok", sysOf(ph2).indexOf("【你们的梗】") >= 0 && sysOf(ph2).indexOf("【他的兴致】") < 0);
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
  const pr = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, rpHist, async () => "", "", now);
  ok("rp.gate-rupture", sysOf(pr).indexOf("【他的火气】") >= 0 && sysOf(pr).indexOf("【你们的梗】") < 0);
  // 控制组：他正常说话时同一条梗正常递出
  wx.setStorageSync(jokes.KEY, [{ phrase: "测试梗", k: ["测试"], at: now - 3 * 24 * H, m: 0 }]);
  const ph3 = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, [mk("今天吃了火锅", now - H)], async () => "", "", now);
  ok("rp.gate-ok", sysOf(ph3).indexOf("【你们的梗】") >= 0 && sysOf(ph3).indexOf("【他的火气】") < 0);
  delete storage[jokes.KEY];

  // 接线审计：greetCheck 裂痕不开场分享热搜；buildPayload 玩梗双路门控扩 rp + 软提示注入
  const cf11 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.rp-wire", cf11.indexOf("repair.ruptureState(messages, now0)") >= 0 && cf11.indexOf("? \"\" : trending.greetShare(now0)") >= 0);
  ok("audit.rp-gate", cf11.indexOf("const rp = repair.ruptureState(recentUsers, now0)") >= 0 && cf11.indexOf("(fuBlock || pmBlock || down || cold || rp) ? \"\" : jokes.block") >= 0 && cf11.indexOf("(down || cold || rp ? \"\" : jokes.selectJoke") >= 0);
  ok("audit.rp-note", cf11.indexOf("repair.note(recentUsers, now0)") >= 0);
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
  const jealousy = require("../miniprogram/utils/topics/jealousy");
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
  const history = [mk("跟女同事吃饭去了", now - H)];
  const nj = jealousy.note(history, now);
  const system = sysOf(await require("../miniprogram/utils/chatFlow").buildPayload({ personaPrompt: "" }, history, null, "", now)); // v1.423.0 原料经服务端拼装
  ok("payload.topic-jealousy", nj.length > 0 && system.includes(nj));
  ok("jz.note-hit", nj.indexOf("【小情绪】") >= 0 && nj.indexOf("吃个醋") >= 0 && nj.indexOf("别查岗") >= 0 && nj.indexOf("别审问") >= 0);
  eq("jz.note-none", jealousy.note([mk("今天吃了火锅", now - H)], now), "");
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
  ok("audit.pl-wire", (cf14.indexOf("require(\"./pledge\")") >= 0 || cf14.indexOf("relationshipDomain.pledge") >= 0) && cf14.indexOf("pledge.fromText(text, now0)") >= 0 && cf14.indexOf("pledge.block(now0)") >= 0);
});

require("./topics")(asyncTests, { eq, ok });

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

// ---- 24.x 他的城市久账（v1.318.0，GA 状态变更带 timestamp 同构：异地久度有账不编）----
(function testUserSince() {
  const geo = require("../miniprogram/utils/geo");
  const now = Date.now();
  const H = 3600 * 1000;
  // 城市变化落 userSince；同城不动作不刷
  const g0 = { herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: now, wishes: [] };
  const gA = geo.applyUserCity(g0, "北京", now);
  ok("us.apply", gA && gA.userSince === now && gA.userCity === "北京");
  eq("us.apply-same", geo.applyUserCity(gA, "北京", now + 10 * H), null); // 同城重复=零事件
  // 三档模糊词（只给词不给数字）
  ok("us.fuzzy", geo.userSinceFuzzy(now - 5 * H, now) === "刚过去不久" && geo.userSinceFuzzy(now - 30 * 24 * H, now) === "过去有一阵了" && geo.userSinceFuzzy(now - 120 * 24 * H, now) === "在那边住了很久了" && geo.userSinceFuzzy(0, now) === "");
  // 久账跨会话持久（userSince 进 normalizeGeo 白名单，与 prev/first 剥除相反）
  geo.resetGeo();
  geo.saveGeo(gA);
  ok("us.persist", geo.loadGeo(now).userSince === now);
  // placeBlock：异地他城行带久度词且无数字；旧档无账宁缺勿错；同城不带
  const base = { herCity: "成都", sameCity: true, mode: "settled", place: "家", since: now, wishes: [] };
  ok("us.place-diff", geo.placeBlock(Object.assign({}, base, { userCity: "北京", userSince: now - 3 * 24 * H }), now).indexOf("他现在在北京，刚过去不久") >= 0);
  ok("us.place-old", geo.placeBlock(Object.assign({}, base, { userCity: "北京" }), now).indexOf("他现在在北京") >= 0 && geo.placeBlock(Object.assign({}, base, { userCity: "北京" }), now).indexOf("刚过去") < 0);
  const pb = geo.placeBlock(Object.assign({}, base, { userCity: "成都", userSince: now - 3 * 24 * H }), now);
  ok("us.place-same", pb.indexOf("他现在在成都") >= 0 && pb.indexOf("刚过去不久") < 0);
  ok("us.place-clean", !/\d/.test(geo.placeBlock(Object.assign({}, base, { userCity: "北京", userSince: now - 3 * 24 * H }), now)));
})();

// ---- 25.x 城市变迁感知（v1.312.0，mem0 fact-update 同构）----
(function testCityShift() {
  const geo = require("../miniprogram/utils/geo");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const memory = require("../miniprogram/utils/memory");
  const now = Date.now();

  // applyUserCity：变化时盖 prev（方向事实），首次报到盖 first（只是建档不算事件）
  const gA = geo.applyUserCity({ herCity: "成都", userCity: "上海", sameCity: false, mode: "settled", place: "家", since: now, wishes: [] }, "北京", now);
  ok("cs.prev", gA && gA.prev === "上海" && gA.userCity === "北京" && !gA.first);
  const gB = geo.applyUserCity({ herCity: "成都", userCity: "", sameCity: true, mode: "settled", place: "家", since: now, wishes: [] }, "北京", now);
  ok("cs.first", gB && gB.first === true && !gB.prev);
  // 持久层白名单：prev/first 是事件性字段，saveGeo 归档后不残留
  geo.resetGeo();
  geo.saveGeo(gA);
  ok("cs.ephemeral", geo.loadGeo(now).prev === undefined && geo.loadGeo(now).first === undefined);

  // 他来你的城市（上海→成都=herCity）：惊喜轻锚 + 记忆入账带方向
  memory.saveMemory([]);
  geo.resetGeo();
  geo.saveGeo({ herCity: "成都", userCity: "上海", sameCity: false, mode: "settled", place: "家", since: now, wishes: [] });
  const r1 = chatFlow.onUserText("我调到成都啦", now); // 提取词表要求「我调到」直连（宁漏勿错，模糊时间不破坏锚）
  ok("cs.come-shift", r1.cityShift && r1.cityShift.indexOf("你的城市") >= 0 && r1.cityShift.indexOf("上海") >= 0);
  ok("cs.come-fact", memory.loadMemory().some((x) => x.text === "他从上海到了成都"));

  // 异地开启：他从你的城市走了（成都→北京）
  geo.saveGeo({ herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: now, wishes: [] });
  const r2 = chatFlow.onUserText("我调去北京了", now);
  ok("cs.leave-shift", r2.cityShift && r2.cityShift.indexOf("异地") >= 0);
  ok("cs.leave-fact", memory.loadMemory().some((x) => x.text === "他从成都到了北京"));

  // 首次报到：只建档不发锚（不算事件）
  memory.saveMemory([]);
  geo.resetGeo();
  const r3 = chatFlow.onUserText("我在北京出差，好想吃烤鸭", now);
  ok("cs.first-quiet", r3.cityShift === null);
  ok("cs.first-fact", memory.loadMemory().some((x) => x.text === "他说自己在北京"));

  // 同城重复声明：零事件（applyUserCity 返回 null，不重复入账不发锚）
  memory.saveMemory([]);
  geo.resetGeo();
  geo.saveGeo({ herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: now, wishes: [] });
  const r4 = chatFlow.onUserText("我在成都呢，刚吃完火锅", now);
  ok("cs.same-quiet", r4.cityShift === null && !memory.loadMemory().some((x) => x.text.indexOf("成都") >= 0 && x.text.indexOf("到了") >= 0));
  memory.saveMemory([]);
  geo.resetGeo();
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
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const memory = require("../miniprogram/utils/memory");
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

  // ---- 愿望兑现（v1.320.0，mem0 fact-update 同构）：她真到了愿望城市就改判----
  // 命中城市名的愿望从账里移除，返回文本供经历入账；没命中原样返回
  const gw2 = geo.addWish(geo.addWish(g0, "北京的烤鸭", now), "哈尔滨的冰雪", now);
  const cw1 = geo.consumeWish(gw2, "北京", now);
  ok("wc.hit", cw1.wish === "北京的烤鸭" && cw1.geo.wishes.indexOf("北京的烤鸭") < 0 && cw1.geo.wishes.indexOf("哈尔滨的冰雪") >= 0);
  const cw2 = geo.consumeWish(cw1.geo, "长沙", now);
  ok("wc.miss", cw2.wish === null && cw2.geo.wishes.indexOf("哈尔滨的冰雪") >= 0);
  ok("wc.empty", geo.consumeWish(g0, "北京", now).wish === null);
  // pageOpen 全链：她旅游到点落地 → 愿望移除 + 经历入账（他出差去过不算兑现）
  memory.saveMemory([]);
  geo.resetGeo();
  geo.saveGeo({ herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: now, wishes: ["北京的烤鸭"] });
  geo.saveGeo(geo.startTrip(geo.loadGeo(now), "北京", now, 1));
  const before = geo.loadGeo(now + 2 * 3600 * 1000).wishes.length; // 未到点不兑
  const prevReq = wx.request; // pageOpen 会刷天气（wx.request），node 下必须 stub
  wx.request = () => {};
  const rP = chatFlow.pageOpen(now + 2 * 3600 * 1000); // tickTravel 到点 + consumeWish
  if (prevReq) wx.request = prevReq; else delete wx.request;
  ok("wc.page-open", rP.arrived && geo.loadGeo(now + 2 * 3600 * 1000).wishes.indexOf("北京的烤鸭") < 0);
  ok("wc.fact", memory.loadMemory().some((x) => x.text === "她终于把北京的烤鸭兑现了"));
  ok("wc.not-before", before === 1); // 到点前愿望还在（路上只能期待，不变经历）
})();

// ---- 28. geo.js：天气感官锚点（v1.4.5，60s /v2/weather）----
asyncTests.push(async function testWeather() {
  const geo = require("../miniprogram/utils/geo");
  const now = Date.now();

  // 响应解析（60s 实测结构）：正常/缺字段/温度字符串
  eq("wt.parse", geo.weatherFromRes({ data: { weather: { condition: "晴", temperature: 9 } } }), { cond: "晴", temp: 9 });
  eq("wt.parse-str", geo.weatherFromRes({ data: { weather: { condition: "小雨", temperature: "7.5" } } }), { cond: "小雨", temp: 8 });
  eq("wt.parse-junk", geo.weatherFromRes({ data: {} }), null);
  // v1.330.0 风感账：direction+power 都有才收，power 形如 "6-7" 取首段当级
  eq("wd.parse", geo.weatherFromRes({ data: { weather: { condition: "晴", temperature: 10, wind_direction: "北风", wind_power: "6-7" } } }), { cond: "晴", temp: 10, wind: { dir: "北风", lv: 6 } });
  eq("wd.parse-absent", geo.weatherFromRes({ data: { weather: { condition: "阴", temperature: 8 } } }), { cond: "阴", temp: 8 });
  ok("wd.parse-half", geo.weatherFromRes({ data: { weather: { condition: "雨", temperature: 5, wind_direction: "南风" } } }).wind === undefined);
  ok("wd.parse-junkpower", geo.weatherFromRes({ data: { weather: { condition: "雨", temperature: 5, wind_direction: "南风", wind_power: "x" } } }).wind === undefined);
  ok("wd.parse-trunc", geo.weatherFromRes({ data: { weather: { condition: "晴", temperature: 10, wind_direction: "西北风", wind_power: "5" } } }).wind.dir === "西北风");
  // v1.331.0 空气与干燥账：humidity<30 干 / >85 潮，区间内不提；quality 只收污染及以上
  const dry = geo.weatherFromRes({ data: { weather: { condition: "晴", temperature: 10, humidity: 23 }, air_quality: { aqi: 17, quality: "优" } } });
  ok("aq.dry-parse", dry.hum === 23 && dry.air === undefined);
  const air = geo.weatherFromRes({ data: { weather: { condition: "阴", temperature: 8, humidity: 60 }, air_quality: { aqi: 200, quality: "中度污染" } } });
  ok("aq.air-parse", air.hum === undefined && air.air === "中度污染");
  ok("aq.humid-parse", geo.weatherFromRes({ data: { weather: { condition: "雨", temperature: 5, humidity: 90 } } }).hum === 90);
  ok("aq.good-air-skip", geo.weatherFromRes({ data: { weather: { condition: "晴", temperature: 10, humidity: 50 }, air_quality: { quality: "良" } } }).air === undefined);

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
    { personaPrompt: "人设正文", contextLimit: 20, bridgePin: "k" },
    [
      { role: "user", content: "第一条", ts: now - 2 * H },
      { role: "ai", content: "好的呀", ts: now - H, failed: true },
      { role: "user", content: "你在哪个城市", ts: now - 30 * 60 * 1000 }
    ],
    async () => "",
    "（测试注入）",
    now
  );
  eq("cf.payload-role", payload.messages[0].role, "user"); // v1.423.0 原料形：system 由服务端拼，messages 只有对话史
  ok("cf.payload-no-sys", payload.messages.every((m) => m.role !== "system"));
  ok("cf.payload-persona", sysOf(payload).indexOf("人设正文") >= 0);
  ok("cf.payload-geo", sysOf(payload).indexOf("位置状态") >= 0 && sysOf(payload).indexOf("北京") >= 0);
  ok("cf.payload-city-silent", sysOf(payload).indexOf("城市限定提示") < 0); // 「哪个城市」没命中注册城 → selective 块静默
  ok("cf.payload-extra", sysOf(payload).indexOf("（测试注入）") >= 0);
  ok("cf.payload-time", sysOf(payload).indexOf("【当前时间】") >= 0);
  eq("cf.payload-len", payload.messages.length, 2); // 失败那条被滤掉（system 不在消息里，服务端拼）

  // 后台结算：记忆提炼落库（LLM canned），计数器透传；失败消息/照片气泡不进 exchange
  const raw = [];
  wx.request = (opts) => raw.push(opts);
  storage[require("../miniprogram/utils/memory").MEMORY_KEY] = [];
  const settings = { apiBase: "https://x", bridgePin: "k", model: "m" };
  const p1 = chatFlow.consolidateRound(settings, payload.messages, 0, 0, now); // v1.423.0 原料形：messages 即对话史，无 system 待跳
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

  // 她的状态档（v1.408.0）：schedule.herStatus 粗粒度读数，profile 页状态行。
  // 时段锚与既有账同窗：周六傍晚跑步=herloc runNote 窗（18-20）、周日午间=cityWalkNote 窗（12-13）。
  const stOf = (y, mo, d, h, mi) => schedule.herStatus(new Date(y, mo, d, h, mi, 0));
  eq("hst.asleep", [stOf(2026, 10, 25, 23, 30), stOf(2026, 10, 26, 7, 59)], [
    { emoji: "💤", label: "睡觉中" }, { emoji: "💤", label: "睡觉中" }
  ]);
  eq("hst.asleep-edge", stOf(2026, 10, 25, 23, 29), { emoji: "🛁", label: "准备睡了" });
  eq("hst.morning", stOf(2026, 10, 26, 8, 0), { emoji: "🚌", label: "上班路上" });
  eq("hst.work-noon", [stOf(2026, 10, 26, 9, 0), stOf(2026, 10, 26, 11, 59)], [
    { emoji: "💻", label: "上班中" }, { emoji: "💻", label: "上班中" }
  ]);
  eq("hst.lunch", [stOf(2026, 10, 26, 12, 0), stOf(2026, 10, 26, 13, 29)], [
    { emoji: "🍜", label: "午饭中" }, { emoji: "🍜", label: "午饭中" }
  ]);
  eq("hst.work-pm", [stOf(2026, 10, 26, 13, 30), stOf(2026, 10, 26, 17, 59)], [
    { emoji: "💻", label: "上班中" }, { emoji: "💻", label: "上班中" }
  ]);
  eq("hst.evening", [stOf(2026, 10, 26, 18, 0), stOf(2026, 10, 26, 19, 59), stOf(2026, 10, 26, 20, 0), stOf(2026, 10, 26, 22, 59)], [
    { emoji: "🚇", label: "下班路上" }, { emoji: "🚇", label: "下班路上" },
    { emoji: "🏠", label: "在家" }, { emoji: "🏠", label: "在家" }
  ]);
  eq("hst.we-lazy", stOf(2026, 10, 28, 9, 0), { emoji: "🛏", label: "赖床中" });
  eq("hst.we-run", [stOf(2026, 10, 28, 18, 0), stOf(2026, 10, 28, 19, 59)], [
    { emoji: "🏃", label: "跑步中" }, { emoji: "🏃", label: "跑步中" }
  ]);
  eq("hst.we-run-off", stOf(2026, 10, 28, 20, 0), { emoji: "🏠", label: "在家" });
  eq("hst.sun-walk", [stOf(2026, 10, 29, 12, 0), stOf(2026, 10, 29, 12, 59)], [
    { emoji: "🚶", label: "老城区闲逛" }, { emoji: "🚶", label: "老城区闲逛" }
  ]);
  eq("hst.we-home", [stOf(2026, 10, 28, 15, 0), stOf(2026, 10, 29, 13, 0)], [
    { emoji: "📺", label: "宅家看剧" }, { emoji: "📺", label: "宅家看剧" }
  ]);
  eq("hst.wk-eve", stOf(2026, 10, 26, 21, 0), { emoji: "🏠", label: "在家" });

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
  eq("sc.act-2100", schedule.currentAct(lines, THU), "下班路上");
  eq("sc.act-boundary", schedule.currentAct(lines, new Date("2026-11-26T08:00:00").getTime()), "醒来赖一会床");
  eq("sc.act-midnight", schedule.currentAct(lines, new Date("2026-11-27T00:00:00").getTime()), "睡着");

  // block：只说此刻在做什么；无活动空串；全文无数字（prompt 卫生）
  const b = schedule.block(THU);
  ok("sc.block-act", b.indexOf("下班路上") >= 0 && b.indexOf("【你此刻的生活】") >= 0);
  ok("sc.block-no-digit", !/\d/.test(b.replace(/\d{1,2}:\d{2}/g, ""))); // 活动文字无数字;时刻只以 H:MM 形态(v1.153.0)
  ok("sc.block-always", schedule.block(0).length > 0); // 任何时刻模板顶上，块不为空

  // v1.5.1 进度感：段内走过几成 → 快弄完了/刚开始弄；接下来一段；睡觉段不算进度
  eq("sc.progress-pct", Math.round(schedule.progress(lines, new Date("2026-11-26T21:20:00").getTime()).pct * 100), 44);
  ok("sc.progress-done", schedule.block(new Date("2026-11-26T21:40:00").getTime()).indexOf("快弄完了") >= 0);
  ok("sc.progress-mid", schedule.block(new Date("2026-11-26T20:00:00").getTime()).indexOf("继续赶活儿") >= 0 &&
    schedule.block(new Date("2026-11-26T20:00:00").getTime()).indexOf("快弄完了") < 0);
  ok("sc.progress-just", schedule.block(new Date("2026-11-26T21:10:00").getTime()).indexOf("刚忙完") >= 0);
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

  // v1.153.0 时态账:三态注入——段中带「几点就开始了」、刚换段带上一段完成账、睡着只说睡着
  eq("sc.clock", schedule.clockText(585), "9:45");
  eq("sc.clock-zero", schedule.clockText(0), "0:00");
  const T950 = new Date("2026-11-26T09:50:00").getTime(); // 泡茶开电脑刚收尾 5 分钟
  const bj = schedule.block(T950);
  ok("sc.tense-just", bj.indexOf("刚忙完：泡茶开电脑") >= 0 && bj.indexOf("9:45") >= 0 && bj.indexOf("现在刚开始：上午的活儿") >= 0);
  const T1023 = new Date("2026-11-26T10:23:00").getTime(); // 报 bug 时刻:十点问她
  const b10 = schedule.block(T1023);
  ok("sc.tense-1023", b10.indexOf("上午的活儿") >= 0 && b10.indexOf("9:45") >= 0 && b10.indexOf("接下来是：午饭") >= 0);
  ok("sc.tense-future-blocked", b10.indexOf("以这里的时刻为准") >= 0 && b10.indexOf("刚忙完") < 0 && b10.indexOf("刚开始") < 0 && b10.indexOf("刚醒") < 0); // 段中不带换段时态
  const T1100 = new Date("2026-11-26T11:00:00").getTime();
  ok("sc.tense-mid", schedule.block(T1100).indexOf("9:45") >= 0 && schedule.block(T1100).indexOf("上午的活儿") >= 0);
  ok("sc.tense-wake", schedule.block(new Date("2026-11-26T08:05:00").getTime()).indexOf("刚醒不久") >= 0);

  // v1.12.0 时点感知 actMoment：刚换段 ≤20 分钟取信息量大的那侧（刚做完 prev）；
  // 睡醒（prev=睡）降级为刚开始当前段；段中/睡段不提
  eq("sc.actm-finished", schedule.actMoment(lines, new Date("2026-11-26T12:05:00").getTime()), { phase: "just-finished", act: "上午的活儿" });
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
  eq("sc.refresh-tpl", await schedule.refresh({ apiBase: "https://x", bridgePin: "k", model: "m" }, THU), true);
  eq("sc.refresh-src", storage[schedule.KEY].src, "tpl");
  eq("sc.refresh-skip", await schedule.refresh({ apiBase: "https://x", bridgePin: "k", model: "m" }, THU), false);
  eq("sc.refresh-skip-calls", calls, 1);

  // LLM 成功 → 解析校验入库 src=llm；LLM 输出垃圾 → 模板兜底 src=tpl
  const okText =
    "0:00-8:00 睡着\n8:00-8:40 醒来刷手机\n8:40-9:10 洗漱换衣服\n9:10-12:00 上班干活\n12:00-13:00 午饭\n" +
    "13:00-18:00 下午的活儿\n18:00-19:00 下班路上\n19:00-20:00 做晚饭\n20:00-23:00 看剧\n23:00-24:00 睡着";
  wx.request = (opts) => opts.success({ data: { choices: [{ message: { content: okText } }] } });
  delete storage[schedule.KEY];
  eq("sc.refresh-llm", await schedule.refresh({ apiBase: "https://x", bridgePin: "k", model: "m" }, THU), true);
  eq("sc.refresh-llm-src", storage[schedule.KEY].src, "llm");
  eq("sc.refresh-llm-act", schedule.currentAct(storage[schedule.KEY].lines, THU), "看剧");
  wx.request = (opts) => opts.success({ data: { choices: [{ message: { content: "今天天气不错" } }] } });
  delete storage[schedule.KEY];
  await schedule.refresh({ apiBase: "https://x", bridgePin: "k", model: "m" }, THU);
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
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [{ role: "user", content: "hi", ts: payloadNow - 60000 }],
    async () => "",
    "",
    payloadNow
  );
  ok("cf.payload-life", sysOf(p).indexOf("【你此刻的生活】") >= 0);
  ok("cf.payload-life-act", sysOf(p).indexOf(schedule.currentAct(schedule.templateLines(payloadNow), payloadNow)) >= 0);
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
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [{ role: "user", content: "在吗", ts: t0 + 9 * H }],
    async () => "",
    "",
    t0 + 9 * H
  );
  ok("fu.cf-payload", sysOf(p1).indexOf("我下周要去体检") >= 0);
  const p2 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [{ role: "user", content: "在吗", ts: t0 + 10 * H }],
    async () => "",
    "",
    t0 + 10 * H
  );
  ok("fu.cf-payload-once", sysOf(p2).indexOf("他在忙的事") < 0); // 下一轮不再注入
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
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    hist,
    async () => "",
    "",
    now
  );
  ok("st.cf-payload", sysOf(p1).indexOf("【他的语言习惯】") >= 0);
  const p2 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [u("hi")],
    async () => "",
    "",
    now
  );
  ok("st.cf-payload-silent", sysOf(p2).indexOf("语言习惯") < 0);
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
  const settings = { apiBase: "https://x", bridgePin: "k", model: "m" };
  const msgs1 = [
    { role: "user", content: "在吗", ts: now - H },
    { role: "ai", content: dirtyQ, ts: now - 30 * 60 * 1000 }
  ];
  const p1 = chatFlow.consolidateRound(settings, msgs1, 0, 0, now);
  raw[0].success({ data: { choices: [{ message: { content: "{\"add\":[],\"del\":[]}" } }] } });
  await p1;
  eq("rs.cf-recorded", storage[residue.KEY].tells, ["endsQuestion"]);
  const payload1 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, msgs1, async () => "", "", now);
  ok("rs.cf-payload", sysOf(payload1).indexOf("回复卫生提醒") >= 0);
  const msgs2 = msgs1.concat([
    { role: "user", content: "还好", ts: now - 10 * 60 * 1000 },
    { role: "ai", content: clean, ts: now - 5 * 60 * 1000 }
  ]);
  const p2 = chatFlow.consolidateRound(settings, msgs2, 1, 0, now);
  raw[1].success({ data: { choices: [{ message: { content: "{\"add\":[],\"del\":[]}" } }] } });
  await p2;
  ok("rs.cf-cleared", !storage[residue.KEY]);
  const payload2 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, msgs2, async () => "", "", now);
  ok("rs.cf-payload-silent", sysOf(payload2).indexOf("回复卫生提醒") < 0);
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
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, rm2, async () => "", "", now);
  ok("rs.repeat-payload", sysOf(payload3).indexOf("又说了一遍") >= 0);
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
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [{ role: "user", content: "在吗", ts: now }],
    async () => "", "", now
  );
  ok("eb.cf-payload", sysOf(payload).indexOf("【心里的余温】") >= 0);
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
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [u(now - 100 * D), u(now)],
    async () => "", "", now
  );
  ok("ms.cf-payload", sysOf(payload).indexOf("你们今天正好认识满") >= 0);
  store.clearHistory();
});

// ---- 37.x 他的生日账（v1.321.0，mem0 user profile birthday 同构）----
(function testBirthday() {
  const birthday = require("../miniprogram/utils/birthday");
  const now = new Date(2026, 10, 26, 20, 0, 0).getTime(); // 2026-11-26
  const D = 24 * 3600 * 1000;
  // 提取：三种措辞认，裸日期/亲属生日/无我字样不认
  ok("bd.parse-full", JSON.stringify(birthday.parseBday("我生日是3月8号")) === JSON.stringify({ m: 3, d: 8 }));
  ok("bd.parse-invert", JSON.stringify(birthday.parseBday("我10月17号生日")) === JSON.stringify({ m: 10, d: 17 }));
  ok("bd.parse-de", JSON.stringify(birthday.parseBday("我的生日5月20日呀")) === JSON.stringify({ m: 5, d: 20 }));
  eq("bd.no-bday-word", birthday.parseBday("3月8号有活动"), null);
  eq("bd.relative", birthday.parseBday("我妈妈生日是3月8号"), null);
  eq("bd.third-party", birthday.parseBday("小明生日3月8号呢"), null);
  eq("bd.bad-month", birthday.parseBday("我生日是13月8号"), null);
  eq("bd.bad-day", birthday.parseBday("我生日是2月30号"), null);
  eq("bd.leap", birthday.parseBday("我生日是2月29号"), null); // 2/29 拒收
  // 落账 roundtrip + 重复声明刷新
  ok("bd.from", birthday.fromText("对了，我生日是3月8号", now) && JSON.stringify(birthday.load()) === JSON.stringify({ m: 3, d: 8, at: now }));
  ok("bd.refresh", birthday.fromText("我生日改到4月1号啦", now + D) && birthday.load().m === 4);
  // note：当天/临近窗（明年折算）/平时/无账
  birthday.fromText("我生日是11月26号", now);
  ok("bd.today", birthday.note(now).indexOf("今天是他生日") >= 0);
  birthday.fromText("我生日是11月28号", now);
  ok("bd.near", birthday.note(now).indexOf("快到了") >= 0);
  birthday.fromText("我生日是11月27号", now);
  ok("bd.near-tomorrow", birthday.note(now).indexOf("快到了") >= 0);
  birthday.fromText("我生日是12月20号", now);
  eq("bd.far", birthday.note(now), "");
  birthday.fromText("我生日是1月5号", now);
  ok("bd.next-year", birthday.note(now).indexOf("快到了") < 0); // 隔年远生日照空串
  // 无数字卫生：临近文案不带具体日期
  birthday.fromText("我生日是11月28号", now);
  ok("bd.no-digit", !/\d/.test(birthday.note(now)));
  // chatFlow 接线审计：落账行+sysSofts 常驻软块
  const cf = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("bd.wired", cf.indexOf("birthday.fromText(text, now0)") >= 0 && cf.indexOf("birthday.note(now0)") >= 0);
})();

// ---- 37.y 未来日程账（v1.322.0，GA plan retrieval 同构）----
(function testFutureSchedule() {
  const schedM = require("../miniprogram/utils/schedule");
  const THU = new Date(2026, 10, 26).getTime(); // 周四
  const SAT = new Date(2026, 10, 28).getTime(); // 周六
  // 临近预告：剩余≤30min 且下一段是具体活动
  ok("uq.hit-weekday", schedM.upcomingNote(null, THU + (18 * 60 + 30) * 60000).indexOf("继续赶活儿") >= 0);
  ok("uq.hit-weekend", schedM.upcomingNote(null, SAT + 13 * 3600 * 1000).indexOf("逛超市") >= 0);
  eq("uq.quiet-idle-next", schedM.upcomingNote(null, THU + (15 * 60 + 50) * 60000), ""); // 下一段摸鱼收尾=闲档
  eq("uq.quiet-short-next", schedM.upcomingNote(null, THU + (11 * 60 + 30) * 60000), ""); // 下一段午饭=太短
  eq("uq.quiet-far", schedM.upcomingNote(null, THU + (19 * 60 + 50) * 60000), ""); // 剩余 70min 超窗
  eq("uq.quiet-sleep-next", schedM.upcomingNote(null, THU + (23 * 60) * 60000), ""); // 下一段睡着归 sleepNote
  ok("uq.block-wired", schedM.block(SAT + 13 * 3600 * 1000).indexOf("快弄完了，等会大约 13:30 前后") >= 0);
  // 未来问法轻锚
  const f9 = THU + 15 * 3600 * 1000;
  ok("f.hit", schedM.futureHint("等会你要干嘛呀", f9).indexOf("下午摸鱼收尾") >= 0 && schedM.futureHint("等会你要干嘛呀", f9).indexOf("别报钟点") >= 0);
  ok("f.hit-evening", schedM.futureHint("今天晚上干嘛呢", f9) !== null);
  eq("f.veto", schedM.futureHint("下午天气怎么样", f9), null);
  eq("f.miss", schedM.futureHint("你喜欢什么电影", f9), null);
  const fLate = THU + 23 * 3600 * 1000;
  ok("f.late-tomorrow", schedM.futureHint("接下来干嘛呢", fLate).indexOf("明天的话") >= 0); // 深夜无剩余段兜底明天
  ok("f.no-digit", !/\d/.test(schedM.futureHint("下午干嘛", f9))); // 模糊叙述无数字卫生
  const cj = require("fs").readFileSync("miniprogram/pages/chat/chat.js", "utf8");
  const lc = require("fs").readFileSync("miniprogram/application/chatLifecycle.js", "utf8");
  ok("f.wired", (cj.indexOf("schedule.futureHint(userMsg.content)") >= 0 && cj.indexOf("this._futureHint") >= 0) || (cj.indexOf("chatLifecycle.applyUserTurn") >= 0 && lc.indexOf("schedule.futureHint(text)") >= 0 && cj.indexOf("this._futureHint") >= 0));
})();

// ---- 37.y2 工作周节奏（v1.327.0，周几=真人节奏感）----
(function testWeekNote() {
  const schedM = require("../miniprogram/utils/schedule");
  const mk = (y, mo, d) => new Date(y, mo - 1, d, 12, 0, 0).getTime(); // 中午避开睡着窗
  const n1 = mk(2026, 11, 23), n2 = mk(2026, 11, 24), n3 = mk(2026, 11, 25), n4 = mk(2026, 11, 26), n5 = mk(2026, 11, 27), n6 = mk(2026, 11, 28), n0 = mk(2026, 11, 29);
  ok("wk.mon", schedM.weekNote(n1).indexOf("今天周一") >= 0 && schedM.weekNote(n1).indexOf("改稿意见") >= 0);
  eq("wk.tue-quiet", schedM.weekNote(n2), "");
  ok("wk.wed", schedM.weekNote(n3).indexOf("一周过半") >= 0);
  eq("wk.thu-quiet", schedM.weekNote(n4), "");
  ok("wk.fri", schedM.weekNote(n5).indexOf("准点跑") >= 0 && schedM.weekNote(n5).indexOf("画饼不行") >= 0);
  ok("wk.sat", schedM.weekNote(n6).indexOf("不用上班") >= 0);
  ok("wk.sun", schedM.weekNote(n0).indexOf("列下周计划") >= 0 && schedM.weekNote(n0).indexOf("绿色本子") >= 0);
  // 软指令卫生：有锚日都以「今天周」开头且带软措辞，不写死台词
  [n1, n3, n5, n6, n0].forEach((t, i) => {
    const w = schedM.weekNote(t);
    ok("wk.soft-" + i, w.indexOf("今天周") === 0 && w.indexOf("可以") >= 0);
  });
  // 接线审计：chatFlow sysSofts 常驻软块（birthday/festivals 同槽）
  const cfSrc = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.weeknote-wired", cfSrc.indexOf("schedule.weekNote(now0)") >= 0 && cfSrc.indexOf("schedule.weekNote(now0)") < cfSrc.indexOf("(sysExtra || \"\")"));
})();

// ---- 37.y3 月锚账（v1.328.0，weekNote 姊妹期）----
(function testMonthNote() {
  const schedM = require("../miniprogram/utils/schedule");
  const mk = (y, mo, d) => new Date(y, mo - 1, d, 12, 0, 0).getTime();
  // 月初发工资买花：1~3 号有锚，4 号起静默
  ok("mn.payday", schedM.monthNote(mk(2026, 12, 1)).indexOf("买一束花") >= 0 && schedM.monthNote(mk(2026, 12, 3)).indexOf("尤加利") >= 0);
  eq("mn.mid-quiet", schedM.monthNote(mk(2026, 12, 4)), "");
  eq("mn.mid-quiet-26", schedM.monthNote(mk(2026, 12, 26)), "");
  // 月末最后 4 天（30 天月 27~30）
  ok("mn.month-end", schedM.monthNote(mk(2026, 11, 28)).indexOf("快过完了") >= 0 && schedM.monthNote(mk(2026, 11, 30)).indexOf("下个月") >= 0);
  // 2 月 28 天月末边界：26 号命中、20 号静默
  ok("mn.feb-end", schedM.monthNote(mk(2027, 2, 26)).indexOf("快过完了") >= 0);
  eq("mn.feb-mid", schedM.monthNote(mk(2027, 2, 20)), "");
  // 接线审计
  const cf2 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.monthnote-wired", cf2.indexOf("schedule.monthNote(now0)") >= 0 && cf2.indexOf("schedule.monthNote(now0)") < cf2.indexOf("(sysExtra || \"\")"));
})();

// ---- 37.y4 周几/几号问答账（v1.329.0，闹钟·日历 App「明天周几」问答同构）----
(function testRelDayNote() {
  const schedM = require("../miniprogram/utils/schedule");
  const FRI = new Date(2026, 10, 27, 21, 0, 0).getTime(); // 11-27 周五晚
  const at = (s, n) => schedM.relDayNote(s, n === undefined ? FRI : n);
  // 明天/今天问答带周几+日期双事实
  ok("rd.tomorrow-week", at("明天周几").indexOf("明天是周六（11月28号）") >= 0);
  ok("rd.today-week", at("今天星期几").indexOf("今天是周五（11月27号）") >= 0);
  ok("rd.tomorrow-date", at("明天几号").indexOf("11月28号") >= 0 && at("明天几号").indexOf("周") < 0);
  // 大后天长词优先：「大后天」含「后天」子串，find 顺序曾误命中
  ok("rd.dahou-first", at("大后天周几").indexOf("大后天是周一（11月30号）") >= 0);
  ok("rd.hou", at("后天周几").indexOf("后天是周日（11月29号）") >= 0);
  // 裸问=今天
  ok("rd.bare-jihao", at("几号了").indexOf("11月27号") >= 0);
  ok("rd.bare-zhouji", at("星期几了").indexOf("今天是周五") >= 0);
  // 跨月/跨年
  const d1 = new Date(2026, 11, 1, 20, 0, 0).getTime(); // 12-01 周二
  ok("rd.cross-month", at("明天周几", d1).indexOf("12月2号") >= 0 && at("明天周几", d1).indexOf("周三") >= 0);
  const d2 = new Date(2026, 11, 31, 20, 0, 0).getTime(); // 12-31 周四
  ok("rd.cross-year", at("明天几号", d2).indexOf("1月1号") >= 0);
  // 非问答不触发
  eq("rd.no-hit", at("明天干嘛"), "");
  eq("rd.empty", at(""), "");
  // futureHint 顶部分流：日历问答优先于剩余段（三处 _futureHint 接线自动生效）
  ok("rd.futurehint-redirect", schedM.futureHint("明天周几", FRI).indexOf("【日历】") === 0);
  ok("rd.futurehint-normal", schedM.futureHint("明天干嘛", FRI).indexOf("【日历】") !== 0);
  // weekNote 明天前瞻锚（周五/周日）
  ok("wk.fri-tail", schedM.weekNote(FRI).indexOf("明天就是周末") >= 0);
  ok("wk.sun-tail", schedM.weekNote(new Date(2026, 11, 6, 21, 0, 0).getTime()).indexOf("明天又要上班了") >= 0);
})();

// ---- 37.z 昨天账（v1.323.0，GA memory stream 同构）----
(function testYesterdaySchedule() {
  const schedM = require("../miniprogram/utils/schedule");
  const THU = new Date(2026, 10, 26, 10, 0, 0).getTime(); // 周四上午（今天）
  const WED = THU - 24 * 3600 * 1000; // 昨天
  const wd = schedM.templateLines(THU); // 工作日线
  // 手工归档昨天：直接 saveHist 造档（refresh 走 wx mock 异步，纯函数覆盖逻辑面）
  schedM.saveHist([{ date: schedM.dayKey(WED), lines: wd }]);
  // 昨天问法命中：全段模糊叙述
  const yh = schedM.dayArcHint("你昨天干嘛了呀", THU);
  ok("yh.hit", yh !== null && yh.indexOf("【昨天叙旧】") >= 0 && yh.indexOf("凌晨睡着") >= 0 && yh.indexOf("别报钟点") >= 0);
  ok("yh.hit-mang", schedM.dayArcHint("昨天忙什么呢", THU) !== null);
  ok("yh.hit-lei", schedM.dayArcHint("昨天累不累", THU) !== null);
  eq("yh.veto", schedM.dayArcHint("昨天天气怎么样", THU), null);
  // 今天问法不受影响
  const th = schedM.dayArcHint("你今天干嘛了", THU);
  ok("yh.today-kept", th !== null && th.indexOf("【今天叙旧】") >= 0);
  // 昨天叙述无数字（模板活动名无数字铁律）
  ok("yh.no-digit", !/\d/.test(yh));
  // 没归档宁缺勿错：清档后昨天问法 null（今天问法照常）
  schedM.saveHist([]);
  eq("yh.no-hist", schedM.dayArcHint("你昨天干嘛了", THU), null);
  ok("yh.today-after-clear", schedM.dayArcHint("你今天干嘛了", THU) !== null);
  // archiveYesterday：旧账非今天才归档、去重、截 3 条
  schedM.saveSchedule({ date: schedM.dayKey(WED), lines: wd, src: "tpl" });
  schedM.archiveYesterday(THU);
  ok("yh.archive", schedM.loadHist().length === 1 && schedM.loadHist()[0].date === schedM.dayKey(WED));
  schedM.archiveYesterday(THU); // 重复归档同一天去重
  ok("yh.archive-dedupe", schedM.loadHist().length === 1);
  schedM.saveSchedule({ date: schedM.dayKey(THU), lines: wd, src: "tpl" }); // 今天账不归档
  schedM.archiveYesterday(THU);
  ok("yh.archive-skip-today", schedM.loadHist().length === 1);
  schedM.saveHist([]); // 清场
})();

// ---- 37.w 天气对比账（v1.324.0，天气 App「较昨日」同构）----
(function testWeatherDiff() {
  const geoM = require("../miniprogram/utils/geo");
  delete storage["aigf_weather_hist"]; // 清档
  const THU = new Date(2026, 10, 26, 21, 0, 0).getTime();
  const WEDNIGHT = new Date(2026, 10, 25, 23, 40, 0).getTime(); // 昨天深夜拉的那次
  const D = 24 * 3600 * 1000;
  // 归档：跨天才记、同天不记
  geoM.archiveWeatherTemp({ at: WEDNIGHT, temp: 18 }, THU);
  ok("wt.archive", JSON.stringify(storage["aigf_weather_hist"]) === JSON.stringify([{ date: "2026-11-25", temp: 18 }]));
  geoM.archiveWeatherTemp({ at: THU - 60000, temp: 6 }, THU); // 同天刷新不归档
  ok("wt.same-day-skip", storage["aigf_weather_hist"].length === 1);
  // 昨天温度读取
  eq("yt.hit", geoM.yesterdayTemp(THU), 18);
  eq("yt.miss", geoM.yesterdayTemp(THU + 2 * D), null);
  // 此刻块对比锚：降 12 度 / 升 8 度 / 差 3 度不提 / 无账不提
  const mk = (temp) => ({ at: THU - 60000, city: "北京", cond: "晴", temp: temp });
  wx.setStorageSync("aigf_weather", mk(6));
  const b1 = geoM.weatherBlock(THU);
  ok("wt.colder", b1.indexOf("比昨天冷了不少") >= 0 && b1.indexOf("昨天 18 度左右") >= 0);
  wx.setStorageSync("aigf_weather", mk(26));
  ok("wt.warmer", geoM.weatherBlock(THU).indexOf("比昨天暖和了不少") >= 0);
  wx.setStorageSync("aigf_weather", mk(20));
  eq("wt.quiet-small", geoM.weatherBlock(THU).indexOf("昨天"), -1); // 差 2 度不值一提
  delete storage["aigf_weather_hist"];
  wx.setStorageSync("aigf_weather", mk(6));
  eq("wt.quiet-no-hist", geoM.weatherBlock(THU).indexOf("昨天"), -1); // 没账宁缺勿错
  delete storage["aigf_weather"];
})();

// ---- 37.x 风感账（v1.330.0，系统天气「风力播报」同构）----
(function testWindBlock() {
  const geoM = require("../miniprogram/utils/geo");
  const NOW = new Date(2026, 10, 27, 12, 0, 0).getTime();
  delete storage["aigf_weather_hist"];
  // 块风大锚：≥5 级才提；低级/旧缓存无 wind 宁缺；与对比锚共存
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 5, wind: { dir: "北风", lv: 6 } });
  ok("wd.block-windy", geoM.weatherBlock(NOW).indexOf("今天风大（北风 6 级左右）") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 5, wind: { dir: "南风", lv: 3 } });
  ok("wd.block-quiet", geoM.weatherBlock(NOW).indexOf("风大") < 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 5 });
  ok("wd.block-legacy", geoM.weatherBlock(NOW).indexOf("风大") < 0);
  geoM.archiveWeatherTemp({ at: new Date(2026, 10, 26, 23, 40, 0).getTime(), temp: 18 }, NOW);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 5, wind: { dir: "北风", lv: 6 } });
  const dryCache = { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 5, hum: 23 };
  wx.setStorageSync(geoM.WEATHER_KEY, dryCache);
  const bd = geoM.weatherBlock(NOW);
  ok("aq.block-dry", bd.indexOf("今天有点干，多喝点水") >= 0 && bd.indexOf("空气不太好") < 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 5, hum: 88 });
  ok("aq.block-humid", geoM.weatherBlock(NOW).indexOf("好潮") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 5, air: "轻度污染" });
  ok("aq.block-air", geoM.weatherBlock(NOW).indexOf("空气不太好（轻度污染）") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 5, hum: 23, air: "中度污染", wind: { dir: "北风", lv: 6 } });
  const allw = geoM.weatherBlock(NOW);
  ok("aq.block-all", allw.indexOf("风大") >= 0 && allw.indexOf("有点干") >= 0 && allw.indexOf("空气不太好") >= 0);
  const both = geoM.weatherBlock(NOW);
  ok("wd.block-both", both.indexOf("今天风大（北风 6 级左右）") >= 0 && both.indexOf("比昨天冷") >= 0);
  delete storage["aigf_weather_hist"];
})();

// ---- 37.x 穿衣档位账（v1.332.0，天气 App「穿衣指数」同构）----
(function testOutfitNote() {
  const geoM = require("../miniprogram/utils/geo");
  const NOW = new Date(2026, 10, 27, 12, 0, 0).getTime();
  delete storage["aigf_weather_hist"];
  // 温度→档位确定性映射，措辞融 persona 原锚（外套不薄不厚/丝巾袜子亮色/暖手宝）
  eq("of.cold", geoM.outfitNote(5), "厚外套，丝巾或袜子可以亮色点缀一下");
  eq("of.freeze", geoM.outfitNote(-3), "羽绒服裹紧，暖手宝记得充电");
  eq("of.mild", geoM.outfitNote(15), "外套不薄不厚这种体感最舒服");
  eq("of.warm", geoM.outfitNote(22), "薄外套正好");
  eq("of.hot", geoM.outfitNote(33), "短袖就行，防晒别偷懒");
  eq("of.bad", geoM.outfitNote(NaN), "");
  // 块接线：温度句后带档位；与风大/干燥锚共存；旧缓存宁缺
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 5 });
  ok("of.block", geoM.weatherBlock(NOW).indexOf("，穿厚外套，丝巾或袜子可以亮色点缀一下") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 5, wind: { dir: "北风", lv: 6 }, hum: 23 });
  const allw = geoM.weatherBlock(NOW);
  ok("of.block-all", allw.indexOf("穿厚外套") >= 0 && allw.indexOf("风大") >= 0 && allw.indexOf("有点干") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "阴", temp: 11 });
  ok("of.block-mid", geoM.weatherBlock(NOW).indexOf("，穿外套不薄不厚这种体感最舒服") >= 0);
  delete storage["aigf_weather_hist"];
})();

// ---- 37.x 体感温度账（v1.333.0，iOS 天气「体感 X°」同构）----
(function testFeelsLike() {
  const geoM = require("../miniprogram/utils/geo");
  const NOW = new Date(2026, 10, 27, 12, 0, 0).getTime();
  delete storage["aigf_weather_hist"];
  // 风寒（加拿大 AT 公式）：5 度+6 级风（45km/h）→ 约 -2；3 级风也差 4 度
  ok("fl.windchill", geoM.feelsLike(5, 6) <= 0 && geoM.feelsLike(5, 6) >= -3);
  ok("fl.windchill-mild", geoM.feelsLike(5, 3) >= 0 && geoM.feelsLike(5, 3) <= 2);
  eq("fl.calm-null", geoM.feelsLike(5, 2), null);
  // 闷热加成：33 度+80% → 35；干热/温和不修正
  eq("fl.humid", geoM.feelsLike(33, undefined, 80), 37);
  eq("fl.hot-dry-null", geoM.feelsLike(33, undefined, 40), null);
  eq("fl.mild-null", geoM.feelsLike(22, 3, 50), null);
  eq("fl.bad", geoM.feelsLike(NaN, 6, 80), null);
  // 块接线：体感插实测温度后（差 ≥3 才提）；与风大/穿衣档共存
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 5, wind: { dir: "北风", lv: 6 } });
  const bw = geoM.weatherBlock(NOW);
  ok("fl.block", bw.indexOf("（体感 -2 度左右）") >= 0 && bw.indexOf("风大") >= 0 && bw.indexOf("穿厚外套") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 5, wind: { dir: "北风", lv: 1 } });
  ok("fl.block-quiet", geoM.weatherBlock(NOW).indexOf("体感") < 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW - 5 * 60 * 1000, city: "成都", cond: "晴", temp: 33, hum: 80 });
  ok("fl.block-humid", geoM.weatherBlock(NOW).indexOf("（体感 37 度左右）") >= 0);
  delete storage["aigf_weather_hist"];
})();

// ---- 37.x 换季账（v1.335.0，手机日历/墨迹「换季提醒」同构，weekNote/monthNote 姊妹期）----
(function testSeasonNote() {
  const sch = require("../miniprogram/utils/schedule");
  // 每季首月前 7 天才出换季软指令，其余静默宁缺勿滥（月锚同口径）
  ok("sn.winter", sch.seasonNote(new Date(2026, 11, 1, 12).getTime()).indexOf("入冬") >= 0);
  ok("sn.spring", sch.seasonNote(new Date(2027, 2, 1, 12).getTime()).indexOf("喷嚏") >= 0);
  ok("sn.summer", sch.seasonNote(new Date(2026, 5, 1, 12).getTime()).indexOf("入夏") >= 0);
  ok("sn.autumn", sch.seasonNote(new Date(2026, 8, 1, 12).getTime()).indexOf("喷嚏") >= 0);
  // 窗口边界：7 日在窗、8 日出窗；冬季中段（1 月）/深秋中段（11 月）/2 月都静默
  ok("sn.edge-in", sch.seasonNote(new Date(2026, 11, 7, 23).getTime()).indexOf("入冬") >= 0);
  eq("sn.edge-out", sch.seasonNote(new Date(2026, 11, 8, 0).getTime()), "");
  eq("sn.quiet-mid", sch.seasonNote(new Date(2026, 10, 27, 12).getTime()), "");
  eq("sn.quiet-jan", sch.seasonNote(new Date(2027, 0, 15, 12).getTime()), "");
  eq("sn.quiet-feb", sch.seasonNote(new Date(2027, 1, 20, 12).getTime()), "");
  // 接线审计：chatFlow sysSofts 挂 schedule.seasonNote(now0)
  const cf3 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.season-wired", cf3.indexOf("schedule.seasonNote(now0)") >= 0);
})();

// ---- 37.x 两地天气账（v1.334.0，天气 App 多城市对比同构）----
// 走 asyncTests 串行 thunk（v1.3.0 铁律：顶层 IIFE 装的 mock 跨微任务边界会与
// testTidy 的 raw 收集器互踩——hw 的 pending 请求被喂画像响应、链尾把
// wx.request 恢复成 undefined，testTidy 的第 2 轮整理当场炸）
asyncTests.push(async function testHisWeather() {
  const geoM = require("../miniprogram/utils/geo");
  const NOW = new Date(2026, 10, 27, 12, 0, 0).getTime();
  const herGeo = { herCity: "成都", userCity: "北京", sameCity: false, mode: "settled", place: "家", since: NOW - 30 * 24 * 3600 * 1000, wishes: [] };
  const sameGeo = { herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: NOW - 30 * 24 * 3600 * 1000, wishes: [] };
  delete storage["aigf_weather_hist"]; delete storage[geoM.WEATHER_KEY]; delete storage["aigf_his_weather"];
  const r1 = await geoM.refreshHisWeather(sameGeo, NOW);
  ok("hw.same-skip", r1 === false && !storage["aigf_his_weather"]); // 同城不拉
  wx.request = (o) => o.success({ data: { data: { weather: { condition: "晴", temperature: 10 } } } });
  const r2 = await geoM.refreshHisWeather(herGeo, NOW);
  delete wx.request;
  ok("hw.diff-fetch", r2 === true && storage["aigf_his_weather"].city === "北京" && storage["aigf_his_weather"].temp === 10);
  // 块：异地出；温差/雨/雪关怀；同城守卫；无她缓存不对比；TTL 过期宁缺（纯同步，不再碰网络）
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW, city: "成都", cond: "小雨", temp: 18 });
  const b0 = geoM.hisWeatherBlock(herGeo, NOW);
  ok("hw.block", b0.indexOf("【他那边天气】他在北京，现在晴、10 度左右") >= 0);
  ok("hw.colder", b0.indexOf("他那边比这边冷不少，可以提醒他多穿点") >= 0);
  wx.setStorageSync("aigf_his_weather", { at: NOW, city: "北京", cond: "小雨", temp: 12 });
  ok("hw.rain", geoM.hisWeatherBlock(herGeo, NOW).indexOf("出门记得带伞的话可以说一句") >= 0);
  wx.setStorageSync("aigf_his_weather", { at: NOW, city: "北京", cond: "小雪", temp: -2 });
  ok("hw.snow", geoM.hisWeatherBlock(herGeo, NOW).indexOf("问问他冷不冷") >= 0);
  wx.setStorageSync("aigf_his_weather", { at: NOW, city: "北京", cond: "晴", temp: 10 });
  eq("hw.same-guard", geoM.hisWeatherBlock(sameGeo, NOW), ""); // 同城缓存残留也不出块
  delete storage[geoM.WEATHER_KEY];
  ok("hw.no-mine", geoM.hisWeatherBlock(herGeo, NOW).indexOf("比这边") < 0 && geoM.hisWeatherBlock(herGeo, NOW).indexOf("10 度左右") >= 0);
  wx.setStorageSync("aigf_his_weather", { at: NOW - 40 * 60 * 1000, city: "北京", cond: "晴", temp: 10 });
  eq("hw.expired", geoM.hisWeatherBlock(herGeo, NOW), "");
  // 接线审计
  const cf2 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.hisweather-wired", cf2.indexOf("geo.hisWeatherBlock(location, now0)") >= 0 && cf2.indexOf("geo.refreshHisWeather(location, now0)") >= 0);
  delete storage[geoM.WEATHER_KEY]; delete storage["aigf_his_weather"]; delete storage["aigf_weather_hist"];
});

// ---- 38.x 日落账（v1.336.0，系统天气/时钟「日落时间」同构）----
// 纯同步（只读 storage），IIFE 即可。方向铁证：她 16:53 先黑、他 19:00 后黑
// → 应说「他那会儿天还亮着」（v1.336 初版把 sMin-hsMin 写反，断言先行抓回）。
(function testSunset() {
  const geoM = require("../miniprogram/utils/geo");
  const NOW_SUN = new Date(2026, 10, 27, 16, 0, 0).getTime(); // 2026-11-27 16:00，日落窗口内
  delete storage[geoM.WEATHER_KEY]; delete storage["aigf_his_weather"];
  // parse：带 sunset 的响应收；个位补零；坏值/无 sunrise 不收
  ok("ss.parse", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, sunrise: { sunset: "16:53", sunset_desc: "16:53" } } }).sunset === "16:53");
  ok("ss.pad", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, sunrise: { sunset_desc: "9:05" } } }).sunset === "09:05");
  ok("ss.bad-skip", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, sunrise: { sunset_desc: "x" } } }).sunset === undefined);
  ok("ss.no-sun", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 } } }).sunset === undefined);

  const herGeo = { herCity: "北京", userCity: "北京", sameCity: true, mode: "settled", place: "家", since: NOW_SUN, wishes: [] };
  const diffGeo = { herCity: "北京", userCity: "深圳", sameCity: false, mode: "settled", place: "家", since: NOW_SUN - 30 * 24 * 3600 * 1000, wishes: [] };
  const setW = (sunset, at) => wx.setStorageSync(geoM.WEATHER_KEY, { at: at || NOW_SUN, city: "北京", cond: "晴", temp: 3, sunset: sunset });
  const T = (h, m) => new Date(2026, 10, 27, h, m, 0).getTime();
  // 门槛 + 窗口：日落 16:53（1013min）；at 与调用时刻对齐（TTL 30min，差 2h=过期假炸）
  setW("16:53", T(15, 30));
  ok("ss.early", geoM.sunsetNote(herGeo, T(15, 30)).indexOf("我这边今天 16:53 天就黑了") >= 0 && geoM.sunsetNote(herGeo, T(15, 30)).indexOf("天黑得也太早了") >= 0);
  setW("16:53", T(18, 0));
  ok("ss.after", geoM.sunsetNote(herGeo, T(18, 0)).indexOf("全黑透了") >= 0);
  setW("16:53", T(19, 30));
  eq("ss.window-late", geoM.sunsetNote(herGeo, T(19, 30)), ""); // +157min 出窗
  setW("16:53", T(9, 0));
  eq("ss.window-morning", geoM.sunsetNote(herGeo, T(9, 0)), ""); // -473min 出窗
  wx.setStorageSync(geoM.WEATHER_KEY, { at: T(17, 0), city: "广州", cond: "晴", temp: 18, sunset: "17:50" });
  eq("ss.gate", geoM.sunsetNote(herGeo, T(17, 0)), ""); // 华南日落晚不反常
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_SUN, city: "北京", cond: "晴", temp: 3 });
  eq("ss.no-sunset", geoM.sunsetNote(herGeo, NOW_SUN), ""); // 旧缓存无字段静默
  // 两地对比：≥40min 才构成对比，方向按谁先黑
  const setH = (city, sunset) => wx.setStorageSync("aigf_his_weather", { at: T(15, 30), city: city, cond: "晴", temp: 22, sunset: sunset });
  setW("16:53", T(15, 30)); setH("深圳", "19:00");
  ok("ss.diff-her-early", geoM.sunsetNote(diffGeo, T(15, 30)).indexOf("他那会儿天应该还亮着") >= 0);
  setW("16:53", T(15, 30)); setH("哈尔滨", "15:50");
  ok("ss.diff-his-early", geoM.sunsetNote(diffGeo, T(15, 30)).indexOf("他那边比我这儿还早黑") >= 0);
  setW("16:53", T(15, 30)); setH("上海", "17:10");
  const bq = geoM.sunsetNote(diffGeo, T(15, 30));
  ok("ss.diff-quiet", bq.indexOf("他那会儿") < 0 && bq.indexOf("比我这儿") < 0 && bq.indexOf("天就黑了") >= 0); // 差 17min 不构成对比但主体块仍在
  setW("16:53", T(15, 30)); setH("深圳", "19:00");
  ok("ss.same-quiet", geoM.sunsetNote(herGeo, T(15, 30)).indexOf("他那会儿") < 0); // 同城无对比
  eq("ss.expired", (wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_SUN - 2 * 60 * 60 * 1000, city: "北京", cond: "晴", temp: 3, sunset: "16:53" }), geoM.sunsetNote(herGeo, NOW_SUN)), ""); // TTL 过期宁缺
  // 接线审计
  const cf3 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.sunset-wired", cf3.indexOf("geo.sunsetNote(location, now0)") >= 0);
  delete storage[geoM.WEATHER_KEY]; delete storage["aigf_his_weather"];
})();

// ---- 41.x 自省账（v1.339.0，GA reflection 自传同构）----
(function testReflect() {
  const diaryM = require("../miniprogram/utils/diary");
  delete storage[diaryM.ARC_KEY];
  const D = (n, h) => new Date(2026, 10, 20 + n, h || 12, 0, 0).getTime();
  const arc = (rows) => wx.setStorageSync(diaryM.ARC_KEY, rows.map((r) => ({ date: r[0], text: r[1] })));
  eq("rf.few-skip", diaryM.reflectBlock(D(4)), ""); // 档案空 → 不足 3 条不构成走向
  arc([["2026-11-20", "想画一张海"], ["2026-11-21", "画稿改烦了"], ["2026-11-22", "今天写的一句"]]);
  eq("rf.excl-today", diaryM.reflectBlock(D(2)), ""); // 今天(11-22)那条排除后只剩 2 条 → 空
  arc([["2026-11-20", "想画一张海，一直没动笔"], ["2026-11-21", "画稿改到第三版还是烦"], ["2026-11-22", "想到海边的光线就好一点"], ["2026-11-23", "他说的话我想了一晚上"]]);
  const b = diaryM.reflectBlock(D(4));
  ok("rf.block", b.indexOf("想画一张海，一直没动笔") >= 0 && b.indexOf("最近几天") >= 0 && b.indexOf("别逐条复述") >= 0);
  ok("rf.order", b.indexOf("想画一张海") < b.indexOf("他说的话我想了一晚上")); // 旧→新保持档案顺序
  arc([["2026-11-18", "旧账一"], ["2026-11-19", "旧账二"], ["2026-11-20", "想画一张海，一直没动笔"], ["2026-11-21", "画稿改到第三版还是烦"], ["2026-11-22", "想到海边的光线就好一点"], ["2026-11-23", "他说的话我想了一晚上"], ["2026-11-24", "旧账七"]]);
  const b7 = diaryM.reflectBlock(D(4));
  ok("rf.cap5", b7.indexOf("想画一张海") >= 0 && b7.indexOf("旧账一") < 0); // 6 条历史只取最近 5，最旧的 11-18 砍掉
  ok("rf.excl-today2", b7.indexOf("旧账七") < 0 && b7.indexOf("旧账二") >= 0); // 今天(11-24)那条不入块
  const cf6 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.reflect-wired", cf6.indexOf("diary.reflectBlock(now0)") >= 0);
  delete storage[diaryM.ARC_KEY];
})();

// ---- 44.x 雨天纪念账（v1.344.0，persona:887 固定节目②「雨天纪念」同构，dryNote 姊妹期）----
(function testRainIf() {
  const geoM = require("../miniprogram/utils/geo");
  const NOW_RAIN = new Date(2026, 10, 27, 15, 0, 0).getTime();
  delete storage[geoM.WEATHER_KEY];
  // 块：cond 含雨激活，锚=如果问题/本子/天气给的；晴/雪/多云静默
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_RAIN, city: "北京", cond: "小雨", temp: 8, hum: 90 });
  const rb = geoM.rainIfNote(NOW_RAIN);
  ok("ri.block", rb.indexOf("如果") >= 0 && rb.indexOf("本子") >= 0 && rb.indexOf("天气给的") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_RAIN, city: "北京", cond: "中雨转大雨", temp: 8, hum: 92 });
  ok("ri.heavy", geoM.rainIfNote(NOW_RAIN).indexOf("如果") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_RAIN, city: "北京", cond: "晴", temp: 8, hum: 40 });
  eq("ri.sun", geoM.rainIfNote(NOW_RAIN), "");
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_RAIN, city: "北京", cond: "小雪", temp: -2, hum: 60 });
  eq("ri.snow", geoM.rainIfNote(NOW_RAIN), "");
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_RAIN, city: "北京", cond: "阴", temp: 8, hum: 70 });
  eq("ri.cloudy", geoM.rainIfNote(NOW_RAIN), "");
  // 接线审计
  const cfb = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.rainif-wired", cfb.indexOf("geo.rainIfNote(now0)") >= 0);
  delete storage[geoM.WEATHER_KEY];
})();

// ---- 43.x 年底相册账（v1.343.0，手机相册「年度回顾」同构，monthNote/dueNote 姊妹期）----
(function testYear() {
  const schedM = require("../miniprogram/utils/schedule");
  // 12 月 24-27 提前翻相册期激活；28+ 交月末家族（monthNote 泛感受/dueNote 交付）；11 月静默
  const yb = schedM.yearNote(new Date(2026, 11, 25, 21, 0, 0).getTime());
  ok("yn.in", yb.indexOf("年度照片") >= 0 && yb.indexOf("十张") >= 0 && yb.indexOf("吃的") >= 0);
  eq("yn.d28", schedM.yearNote(new Date(2026, 11, 28, 21, 0, 0).getTime()), "");
  eq("yn.d23", schedM.yearNote(new Date(2026, 11, 23, 21, 0, 0).getTime()), "");
  eq("yn.nov", schedM.yearNote(new Date(2026, 10, 25, 21, 0, 0).getTime()), ""); // 只有 12 月才有年底账
  eq("yn.cross", schedM.yearNote(new Date(2027, 0, 2, 21, 0, 0).getTime()), ""); // 跨年了也不提
  // 接线审计
  const cfa = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.year-wired", cfa.indexOf("schedule.yearNote(now0)") >= 0);
})();

// ---- 42.x 月末赶工账（v1.342.0，手机日历「本月剩余」同构，monthNote 姊妹期）----
(function testDue() {
  const schedM = require("../miniprogram/utils/schedule");
  // 30 天的月：最后 2 天（29/30）激活，27/28 静默（28 归 monthNote 泛感受段）
  ok("dn.e29", schedM.dueNote(new Date(2026, 10, 29, 20, 0, 0).getTime()).indexOf("交付") >= 0);
  ok("dn.e30", schedM.dueNote(new Date(2026, 10, 30, 20, 0, 0).getTime()).indexOf("deadline") >= 0);
  eq("dn.e28-quiet", schedM.dueNote(new Date(2026, 10, 28, 20, 0, 0).getTime()), "");
  eq("dn.mid", schedM.dueNote(new Date(2026, 10, 10, 20, 0, 0).getTime()), "");
  // 2 月 28 天：26 静默（归 monthNote）、27/28 激活
  eq("dn.feb26", schedM.dueNote(new Date(2027, 1, 26, 20, 0, 0).getTime()), "");
  ok("dn.feb27", schedM.dueNote(new Date(2027, 1, 27, 20, 0, 0).getTime()).indexOf("交付") >= 0);
  // persona 锚都在块里
  const b = schedM.dueNote(new Date(2026, 10, 30, 20, 0, 0).getTime());
  ok("dn.anchors", b.indexOf("表情包") >= 0 && b.indexOf("画饼不行") >= 0);
  // 接线审计
  const cf9 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.due-wired", cf9.indexOf("schedule.dueNote(now0)") >= 0);
})();

// ---- 41.z 晾晒账（v1.341.0，系统天气「晾晒指数」同构，sportNote 姊妹期）----
(function testDry() {
  const geoM = require("../miniprogram/utils/geo");
  const NOW_DRY = new Date(2026, 10, 27, 10, 0, 0).getTime();
  delete storage[geoM.WEATHER_KEY];
  // parse：适宜/很适宜收，基本适宜（大路货）不收，不宜不收
  ok("dy.parse-good", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "drying", name: "晾晒", level: "很适宜" }] } }).dry === "很适宜");
  ok("dy.parse-ok", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "drying", level: "适宜" }] } }).dry === "适宜");
  ok("dy.mild-skip", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "drying", level: "基本适宜" }] } }).dry === undefined);
  ok("dy.bad-skip", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "drying", level: "不宜" }] } }).dry === undefined);
  // 块：晴+指数适宜才出；阴天/雨不收口；指数缺静默
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_DRY, city: "北京", cond: "晴", temp: 5, hum: 30, dry: "适宜" });
  const db = geoM.dryNote(NOW_DRY);
  ok("dy.block", db.indexOf("晒被子") >= 0 && db.indexOf("每两周") >= 0 && db.indexOf("乱可以但脏不行") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_DRY, city: "北京", cond: "小雨", temp: 5, hum: 90, dry: "适宜" });
  eq("dy.rain-skip", geoM.dryNote(NOW_DRY), ""); // 雨天指数适宜也不说晒被子
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_DRY, city: "北京", cond: "多云", temp: 5, hum: 30, dry: "适宜" });
  eq("dy.cloud-skip", geoM.dryNote(NOW_DRY), ""); // 多云不算太阳好
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_DRY, city: "北京", cond: "晴", temp: 5, hum: 30 });
  eq("dy.none", geoM.dryNote(NOW_DRY), "");
  // 接线审计
  const cf8 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.dry-wired", cf8.indexOf("geo.dryNote(now0)") >= 0);
  delete storage[geoM.WEATHER_KEY];
})();

// ---- 41.y 运动账（v1.340.0，系统天气「运动指数」同构，coldNote 姊妹期）----
(function testSport() {
  const geoM = require("../miniprogram/utils/geo");
  const NOW_SPT = new Date(2026, 10, 27, 20, 0, 0).getTime();
  delete storage[geoM.WEATHER_KEY];
  // parse：适宜/不宜收（反常门槛），较适宜大路货不收，无 sports 不收
  ok("sp.parse-good", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "sports", name: "运动", level: "适宜" }] } }).sports === "适宜");
  ok("sp.parse-bad", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "sports", name: "运动", level: "不宜" }] } }).sports === "不宜");
  ok("sp.mild-skip", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "sports", level: "较适宜" }] } }).sports === undefined);
  ok("sp.no-li", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 } } }).sports === undefined);
  // 块：适宜=她蠢蠢欲动（河边跑步 persona 锚）；不宜=有限自律的借口；无 sports 静默
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_SPT, city: "北京", cond: "晴", temp: 3, sports: "适宜" });
  const sb = geoM.sportNote(NOW_SPT);
  ok("sp.block-good", sb.indexOf("写着适宜") >= 0 && sb.indexOf("河边") >= 0 && sb.indexOf("有限自律") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_SPT, city: "北京", cond: "晴", temp: 3, sports: "不宜" });
  ok("sp.block-bad", geoM.sportNote(NOW_SPT).indexOf("不宜") >= 0 && geoM.sportNote(NOW_SPT).indexOf("借口") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_SPT, city: "北京", cond: "晴", temp: 3 });
  eq("sp.none", geoM.sportNote(NOW_SPT), "");
  // 接线审计
  const cf7 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.sport-wired", cf7.indexOf("geo.sportNote(now0)") >= 0);
  delete storage[geoM.WEATHER_KEY];
})();

// ---- 39.x 感冒账（v1.337.0，系统天气「感冒指数」同构）----
(function testCold() {
  const geoM = require("../miniprogram/utils/geo");
  const NOW_SUN = new Date(2026, 10, 27, 16, 0, 0).getTime();
  delete storage[geoM.WEATHER_KEY];
  // parse：较易发以上收，一般不收，无 life_indices 不收，长 description 不带出
  ok("cd.parse", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "cold", name: "感冒", level: "较易发", description: "昼夜温差较大，较易发生感冒" }] } }).cold === "较易发");
  ok("cd.mild-skip", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "cold", level: "一般" }] } }).cold === undefined);
  ok("cd.no-li", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 } } }).cold === undefined);
  ok("cd.desc-drop", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "cold", level: "易发", description: "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }] } }).cold === "易发");
  // 块：有 cold 才出；无缓存/无 cold 静默
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_SUN, city: "北京", cond: "晴", temp: 3, cold: "较易发" });
  ok("cd.block", geoM.coldNote(NOW_SUN).indexOf("感冒指数较易发") >= 0 && geoM.coldNote(NOW_SUN).indexOf("辣椒消毒") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_SUN, city: "北京", cond: "晴", temp: 3 });
  eq("cd.no-cold", geoM.coldNote(NOW_SUN), "");
  eq("cd.none", geoM.coldNote(NOW_SUN), "");
  // 接线审计
  const cf4 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.cold-wired", cf4.indexOf("geo.coldNote(now0)") >= 0);
  delete storage[geoM.WEATHER_KEY];
})();

// ---- 40.x 开场去重账（v1.338.0，朋友动态 served 闭环同构）----
// openTopic 是全链路唯一无消费标记的开场素材——朋友动态有 served、热搜有抽签
// 节流，gtopic 连说重复（连降三天她说三天「今天冷多了」）。openTopic 保持纯
// （ot.* 断言兼容），去重放 greetCheck 侧：出题前查标记、出题后记账。
(function testGreetServed() {
  const geoM = require("../miniprogram/utils/geo");
  delete storage[geoM.GREET_SERVED_KEY];
  const d0 = new Date(2026, 10, 27, 9, 0, 0).getTime();
  const d1 = new Date(2026, 10, 27, 15, 0, 0).getTime();
  const d2 = new Date(2026, 10, 28, 9, 0, 0).getTime();
  eq("gs.fresh", geoM.greetServed(d0), null); // 当天没说过
  geoM.markGreetServed(d0);
  ok("gs.marked", geoM.greetServed(d0) && geoM.greetServed(d0).dayKey === "2026-11-27");
  ok("gs.same-day", geoM.greetServed(d1) !== null); // 同天换时刻仍算已说
  eq("gs.next-day", geoM.greetServed(d2), null); // 跨天自动失效
  const cf5 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.gs-wired", cf5.indexOf("geo.greetServed(now0)") >= 0 && cf5.indexOf("geo.markGreetServed(now0)") >= 0);
  delete storage[geoM.GREET_SERVED_KEY];
})();

// ---- 37.x 晨间降温开场（v1.326.0，天气 App 晨间推送同构）----
(function testTempDiffGreet() {
  const geoM = require("../miniprogram/utils/geo");
  delete storage["aigf_weather_hist"];
  const THU = new Date(2026, 10, 26, 9, 0, 0).getTime(); // 早上 9 点主动开场
  geoM.archiveWeatherTemp({ at: new Date(2026, 10, 25, 23, 40, 0).getTime(), temp: 18 }, THU);
  const g0 = { herCity: "成都", userCity: "成都", sameCity: true, mode: "settled", place: "家", since: THU - 30 * 24 * 3600 * 1000, wishes: [] };
  // tempDiff 纯函数：降/升/差小/无账/缺 temp
  eq("td.colder", JSON.stringify(geoM.tempDiff({ temp: 6 }, THU)), JSON.stringify({ dir: "colder", yt: 18 }));
  eq("td.warmer", geoM.tempDiff({ temp: 26 }, THU).dir, "warmer");
  eq("td.quiet", geoM.tempDiff({ temp: 20 }, THU), null);
  delete storage["aigf_weather_hist"];
  eq("td.no-hist", geoM.tempDiff({ temp: 6 }, THU), null);
  geoM.archiveWeatherTemp({ at: new Date(2026, 10, 25, 23, 40, 0).getTime(), temp: 18 }, THU);
  eq("td.bad-shape", geoM.tempDiff(null, THU), null);
  eq("td.bad-temp", geoM.tempDiff({ temp: "x" }, THU), null);
  // 主动开场：冷多了提醒穿衣 / 暖和了少穿 / 差小不提 / 雨雪特判优先于温度
  ok("ot.colder-greet", geoM.openTopic(g0, { cond: "晴", temp: 6 }, THU).indexOf("今天比昨天冷多了") >= 0 && geoM.openTopic(g0, { cond: "晴", temp: 6 }, THU).indexOf("穿厚点") >= 0);
  ok("ot.warmer-greet", geoM.openTopic(g0, { cond: "晴", temp: 26 }, THU).indexOf("暖和了不少") >= 0 && geoM.openTopic(g0, { cond: "晴", temp: 26 }, THU).indexOf("少穿") >= 0);
  eq("ot.quiet-plain", geoM.openTopic(g0, { cond: "晴", temp: 20 }, THU), "");
  eq("ot.rain-priority", geoM.openTopic(g0, { cond: "小雨", temp: 6 }, THU), "外面在下雨");
  delete storage["aigf_weather_hist"];
})();

// ---- 38.x 关系时距问答（v1.313.0，duration humanize 同构：他问多久了，锚点算模糊档）----
(function testSpanHint() {
  const milestone = require("../miniprogram/utils/milestone");
  const now = Date.now();
  const D = 24 * 3600 * 1000;
  const u = (ts) => ({ role: "user", content: "hi", ts });

  // 档位表：边界两侧各断一档，全程无数字（卫生铁律）
  eq("sp.d0", milestone.spanWord(0), "今天才认识");
  eq("sp.d3", milestone.spanWord(3), "认识没几天");
  eq("sp.d10", milestone.spanWord(10), "认识一周左右了");
  eq("sp.d29", milestone.spanWord(29), "认识快一个月了");
  eq("sp.d31", milestone.spanWord(31), "认识一个多月了");
  eq("sp.d170", milestone.spanWord(170), "认识快半年了");
  eq("sp.d300", milestone.spanWord(300), "认识大半年了");
  eq("sp.d400", milestone.spanWord(400), "认识一年多了");
  eq("sp.d800", milestone.spanWord(800), "认识两年多了");
  eq("sp.d1500", milestone.spanWord(1500), "认识好几年了");
  eq("sp.d5000", milestone.spanWord(5000), "认识好几年了");

  // 触发词表：动词限定收，泛词「多久了」不收（「你睡多久了」误中防线）
  const hist = [u(now - 180 * D), u(now)];
  ok("sp.hit-renshi", milestone.spanHint("我们认识多久了呀", hist, now) !== null);
  ok("sp.hit-liao", milestone.spanHint("咱俩聊了多久了", hist, now) !== null);
  ok("sp.hit-zaiyiqi", milestone.spanHint("我们在一起多久了", hist, now) !== null);
  eq("sp.miss-generic", milestone.spanHint("你睡了多久了", hist, now), null);
  eq("sp.miss-plain", milestone.spanHint("今天好累啊", hist, now), null);

  // 锚点算档：180 天前 → 快半年；轻锚串全文字无数字
  const h180 = milestone.spanHint("我们认识多久了", hist, now);
  ok("sp.anchor", h180 && h180.indexOf("认识快半年了") >= 0 && !/\d/.test(h180));
  eq("sp.no-history", milestone.spanHint("我们认识多久了", [], now), null); // 没账不编
  ok("sp.same-day", milestone.spanHint("我们聊多久了", [u(now - 3600000), u(now)], now).indexOf("今天才认识") >= 0);
})();

// ---- 38c. schedule.js：她的一天叙述（v1.315.0，GA daily plan retrieval 同构：他问「今天干嘛了」她按账讲不编）----
asyncTests.push(async function testDayArc() {
  const schedM = require("../miniprogram/utils/schedule");
  const now = new Date("2026-11-27T21:00:00").getTime();

  // 触发词表：今天域限定收；天气话头放行；泛「干嘛呢」与昨天不收
  ok("da.hit-ganma", schedM.dayArcHint("你今天干嘛了", now) !== null);
  ok("da.hit-mang", schedM.dayArcHint("今天忙什么呢", now) !== null);
  ok("da.hit-lei", schedM.dayArcHint("今天累不累呀", now) !== null);
  eq("da.miss-weather", schedM.dayArcHint("今天天气怎么样", now), null);
  eq("da.miss-plain", schedM.dayArcHint("干嘛呢", now), null);
  eq("da.miss-yesterday", schedM.dayArcHint("你昨天干嘛了", now), null);

  // 时段桶：一天叙述用模糊词，不报钟点
  eq("da.part-morning", schedM.dayPart(450), "早上");
  eq("da.part-noon", schedM.dayPart(720), "中午");
  eq("da.part-night", schedM.dayPart(1080), "晚上");

  // 账本：隔离存储回模板；21:00 完成段 13 段封顶留最近 7 段；无数字；首段=桶+活动
  try { wx.setStorageSync("aigf_schedule", ""); } catch (e) {}
  const tpl = schedM.templateLines(now);
  const arc = schedM.dayArc(tpl, now);
  const pastCount = tpl.filter(function (l) { return l.t <= 1260; }).length;
  eq("da.arc-count", arc.length, Math.min(pastCount, 7));
  const arcMid = schedM.dayArc(tpl, new Date("2026-11-27T11:00:00").getTime());
  eq("da.arc-first", arcMid[0], schedM.dayPart(tpl[0].f) + tpl[0].a);
  ok("da.arc-clean", !/\d/.test(arc.join("")), "叙述用模糊时段词，不报钟点");

  // 边界：第一段刚开始没得讲（宁空勿凑）、空行账空；轻锚带账与口吻叮嘱
  const t0 = new Date(2026, 10, 27);
  t0.setHours(Math.floor(tpl[0].f / 60), tpl[0].f % 60, 0, 0);
  eq("da.first-act", schedM.dayArc(tpl, t0.getTime()).length, 0);
  eq("da.empty-lines", schedM.dayArc([], now).length, 0);
  const h = schedM.dayArcHint("你今天干嘛了呀", now);
  ok("da.hint", h !== null && h.indexOf("今天到现在你：") >= 0 && h.indexOf("别报钟点") >= 0 && !/\d/.test(h), "轻锚带完成段账与口吻叮嘱，无数字");

  // chat.js 三入口收轻锚进 pending 槽第四成员，extra 行并入用后即清
  const daChatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const daLifecycle = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatLifecycle.js", "utf-8");
  ok("da.wire", ((daChatSrc.indexOf("schedule.dayArcHint(userMsg.content)") >= 0 && daChatSrc.indexOf("schedule.dayArcHint(text)") >= 0) || (daChatSrc.indexOf("chatLifecycle.applyUserTurn") >= 0 && daLifecycle.indexOf("schedule.dayArcHint(text)") >= 0)) && daChatSrc.indexOf('(this._dayArc || "")') >= 0 && daChatSrc.indexOf('this._dayArc = "";') >= 0, "chat.js 接线：三入口 dayArc 轻锚（_patPending/_cityShift/_spanHint 同款第四成员），extra 行并入用后即清");
});

// ---- 38d. visits.js：他的到访账（v1.316.0，GA movement event 感知侧同构：他发位置她记一笔）----
asyncTests.push(async function testVisits() {
  const visits = require("../miniprogram/utils/visits");
  const now = new Date("2026-11-27T20:00:00").getTime();

  // 账：落一笔/同名刷新不加条/空名不入账/挤最旧封顶 6
  try { wx.setStorageSync("aigf_his_visits", []); } catch (e) {}
  eq("vs.rec", visits.record("江边步道", now - 20 * 24 * 3600 * 1000).length, 1);
  visits.record("肠粉店", now - 5 * 24 * 3600 * 1000);
  visits.record("江边步道", now - 2 * 24 * 3600 * 1000); // 同名刷新 at，条数不变
  eq("vs.dedup", visits.load().length, 2);
  eq("vs.refresh", visits.load()[0].at, now - 2 * 24 * 3600 * 1000);
  eq("vs.blank", visits.record("", now), null);
  for (let i = 0; i < 8; i++) visits.record("地方" + i, now);
  eq("vs.cap", visits.load().length, 6);

  // 模糊时间词：不报数字不报日期
  eq("vs.ago-recent", visits.agoWord(now - 2 * 24 * 3600 * 1000, now), "前几天");
  eq("vs.ago-week", visits.agoWord(now - 5 * 24 * 3600 * 1000, now), "前些天");
  eq("vs.ago-month", visits.agoWord(now - 20 * 24 * 3600 * 1000, now), "上个月");
  eq("vs.ago-long", visits.agoWord(now - 60 * 24 * 3600 * 1000, now), "之前");

  // 回指：他提到账内地名才触发（宁漏勿错子串命中）；没账不触发；轻锚无数字
  try { wx.setStorageSync("aigf_his_visits", [{ n: "肠粉店", at: now - 5 * 24 * 3600 * 1000 }]); } catch (e) {}
  const vh = visits.hint("改天陪你去趟肠粉店呀", now);
  ok("vs.hint", vh !== null && vh.indexOf("肠粉店") >= 0 && vh.indexOf("前些天") >= 0 && !/\d/.test(vh), "轻锚带模糊时间账，无数字");
  eq("vs.miss", visits.hint("今天好累啊", now), null);
  try { wx.setStorageSync("aigf_his_visits", []); } catch (e) {}
  eq("vs.empty", visits.hint("肠粉店好吃吗", now), null);

  // wire：chat.js 发卡 record + 三入口收口 + 第五槽位
  const vsChatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const vsLifecycle = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatLifecycle.js", "utf-8");
  ok("vs.wire", vsChatSrc.indexOf('require("../../utils/visits")') >= 0 && vsChatSrc.indexOf("visits.record(name);") >= 0 && ((vsChatSrc.indexOf("visits.hint(userMsg.content)") >= 0 && vsChatSrc.indexOf("visits.hint(text)") >= 0) || (vsChatSrc.indexOf("chatLifecycle.applyUserTurn") >= 0 && vsLifecycle.indexOf("visits.hint(text)") >= 0)) && vsChatSrc.indexOf('(this._visitHint || "")') >= 0 && vsChatSrc.indexOf('this._visitHint = "";') >= 0, "chat.js 接线：发位置卡 record 落账，三入口 hint 轻锚走 pending 槽第五成员用后即清");
});

// ---- 39. diary.js：她的小日记（v1.5.10，GA reflection：当天一句没说出口的心里话，失败落空不重试）----
asyncTests.push(async function testDiary() {
  const diary = require("../miniprogram/utils/diary");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const schedule = require("../miniprogram/utils/schedule");
  const H = 3600 * 1000;
  const now = new Date("2026-11-27T21:00:00").getTime();
  const cfg = { apiBase: "https://x", bridgePin: "k", model: "m" };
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
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    store.loadHistory(), async () => "", "", tOpen
  );
  ok("di.cf-payload", sysOf(p).indexOf("你今天的心里话") >= 0);
  ok("di.cf-sched-tpl", sysOf(p).indexOf("【你此刻的生活】") >= 0);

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
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, [], async () => "", "", t1
  );
  ok("ps.cf-wired", sysOf(pay).indexOf("【她的世界】") >= 0);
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
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k", siliconKey: "k" }, hist1, async () => "", "", t1
  );
  ok("rt.cf-semantic-fired", apiCalls.length >= 8 && sysOf(pay1).indexOf("【她的世界】") >= 0);
  const after2 = apiCalls.length;
  await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k", siliconKey: "k" }, hist1, async () => "", "", t1
  );
  ok("rt.cf-cache", apiCalls.length === after2 + 1); // 只多查询那次
  apiCalls = [];
  const hist2 = [{ role: "user", content: "我妈最近身体不太好", ts: t1 }];
  await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k", siliconKey: "k" }, hist2, async () => "", "", t1
  );
  ok("rt.cf-kw-skip", apiCalls.length === 0); // 关键词命中走快路径，不发 embedding 请求
  const hist3 = [{ role: "user", content: "嗯嗯好的", ts: t1 }];
  await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k", siliconKey: "k" }, hist3, async () => "", "", t1
  );
  ok("rt.cf-trivial-skip", apiCalls.length === 0);
  // scan depth（ST 对应项）：关键词命中看的是最近 3 条，不只最后一条
  const hist4 = [
    { role: "user", content: "嗯嗯好的", ts: t1 - 2 * 60000 },
    { role: "user", content: "我妈最近身体不太好", ts: t1 - 60000 },
    { role: "user", content: "qwertyuiop", ts: t1 }
  ];
  const pay4 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k", siliconKey: "k" }, hist4, async () => "", "", t1
  );
  ok("rt.cf-scan-depth", sysOf(pay4).indexOf("【你的家庭】") >= 0);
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
  ok("audit.moments-wxml-bind", mw.indexOf("? meName : name}}") >= 0 && mw.indexOf("{{item.text}}") >= 0); // v1.303.0 署名三元：她的动态仍用她名，封面/我的动态用本人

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
  // 特有功能全收编（v1.429.2）：正版微信没有的功能全住聊天 ⊕ 面板，不散在外面
  ok("audit.chat-plus-special", cw.indexOf('bindtap="goGallery"') >= 0 && cw.indexOf('bindtap="goReport"') >= 0, "⊕ 面板收心动相册+我们的故事");
  ok("audit.chat-no-settings-entry", cw.indexOf("goSettings") < 0);
  ok("audit.chat-no-welcome", cw.indexOf("welcome") < 0);
  ok("audit.chat-plus-panel", cw.indexOf("togglePlus") >= 0 && cw.indexOf("onPlusPhoto") >= 0);
  ok("audit.chat-photo-via-plus", cw.indexOf("bindtap=\"sendPhoto\"") < 0);
  ok("audit.chat-custom-nav", read("miniprogram/pages/chat/chat.json").indexOf("navigationStyle") >= 0);
  ok("audit.moments-custom-nav", read("miniprogram/pages/moments/moments.json").indexOf("navigationStyle") >= 0);
  ok("audit.moments-scroll-nav", read("miniprogram/pages/moments/moments.js").indexOf("onPageScroll") >= 0);
  // 特有功能搬走后（v1.429.2）：资料页只留微信同款入口，心动相册已进聊天 ⊕ 面板
  const pw = read("miniprogram/pages/profile/profile.wxml");
  ok("audit.profile-settings-entry", pw.indexOf("bindtap=\"goSettings\"") >= 0);
  ok("audit.profile-moments-entry", pw.indexOf("bindtap=\"goMoments\"") >= 0);
  ok("audit.profile-no-gallery-entry", pw.indexOf("goGallery") < 0, "心动相册入口已收编");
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
  ok("audit.chatflow-history-block", cf.indexOf("historySearch.historyBlock(found.hits)") >= 0 && cf.indexOf("histBlock,") >= 0);

  // ── v1.309.0 时间参照召回：parseTimeRef 区间 + inRange 压词频 + 时段扫描兜底 ──
  const NOW = new Date(2026, 10, 27, 15, 0, 0).getTime(); // 周五 15:00，固定钟测区间
  const T0 = new Date(2026, 10, 27).getTime();
  const RD = 86400000;
  const tr = (q) => hs.parseTimeRef(q, NOW);
  ok("hs.tr-today", tr("今天好累") && tr("今天好累").lo === T0 && tr("今天好累").hi === T0 + RD);
  ok("hs.tr-yesterday", tr("昨天说的那家店").lo === T0 - RD && tr("昨天说的那家店").hi === T0);
  ok("hs.tr-days", tr("前天").lo === T0 - 2 * RD && tr("前天").hi === T0 - RD && tr("大前天").lo === T0 - 3 * RD);
  const MON0 = T0 - 4 * RD; // 周五→本周一 0 点（周一为一周起点）
  ok("hs.tr-week", tr("上周聊的").lo === MON0 - 7 * RD && tr("上周聊的").hi === MON0 && tr("本周").lo === MON0 && tr("本周").hi === MON0 + 7 * RD);
  ok("hs.tr-month", tr("上个月").lo === new Date(2026, 9, 1).getTime() && tr("上个月").hi === new Date(2026, 10, 1).getTime() && tr("这个月").hi === new Date(2026, 11, 1).getTime());
  ok("hs.tr-year", tr("去年").hi === new Date(2026, 0, 1).getTime() && tr("今年").lo === new Date(2026, 0, 1).getTime() && tr("今年").hi === new Date(2027, 0, 1).getTime());
  ok("hs.tr-just", tr("刚才说什么了").lo === NOW - 2 * 3600000 && tr("刚才说什么了").hi === NOW + 60000 && tr("刚刚").lo === NOW - 2 * 3600000);
  ok("hs.tr-none", tr("桂林好玩吗") === null && tr("") === null && tr("上次之前以前") === null);
  // ── v1.311.0 前瞻召回：parseFutureRef 未来锚区间（iCal TRIGGER 同构）──
  const tf = (q) => hs.parseFutureRef(q, NOW);
  ok("hs.fut-days", tf("他明天体检").lo === T0 + RD && tf("他明天体检").hi === T0 + 2 * RD && tf("他后天去上海").lo === T0 + 2 * RD && tf("大后天回来").lo === T0 + 3 * RD);
  ok("hs.fut-week", tf("他下周三体检").lo === MON0 + 9 * RD && tf("他下周三体检").hi === MON0 + 10 * RD && tf("下周日回来").lo === MON0 + 13 * RD && tf("下个星期五出发").lo === MON0 + 11 * RD);
  ok("hs.fut-weekend", tf("周末去哪玩").lo === MON0 + 5 * RD && tf("周末去哪玩").hi === MON0 + 7 * RD && tf("下周末去爬山").lo === MON0 + 12 * RD);
  ok("hs.fut-month", tf("他月底去上海出差").lo === T0 + RD && tf("他月底去上海出差").hi === new Date(2026, 11, 1).getTime() && tf("下个月要考试").lo === new Date(2026, 11, 1).getTime() && tf("下个月要考试").hi === new Date(2027, 0, 1).getTime());
  ok("hs.fut-past-guard", tf("上周末很累") === null && tf("昨天他体检了") === null && tf("有空带你去吃火锅") === null && tf("") === null);
  // 过去向时间参照也是问历史意图；今天/今年太日常不收
  ok("hs.hints-past", hs.isHistoryQuery("昨天聊的") && hs.isHistoryQuery("刚才说什么了") && !hs.isHistoryQuery("今天天气怎么样"));
  // inRange 压词频（优先序管选集、展示仍回时间正序）：10 条旧强命中 vs 1 条昨日弱命中，
  // 默认上限 8——时间锚在场时昨日弱命中必进选集；无锚时被词频+序挤出
  const HT = [{ role: "ai", content: "甜品店门口排队排到门外", ts: T0 - RD + 12 * 3600000 }];
  for (let k = 0; k < 10; k += 1) {
    HT.push({ role: "user", content: "那家店的甜品真不错第" + k + "次", ts: NOW - 90 * RD - k * RD });
  }
  const rq = hs.searchHistory(HT, "昨天 那家店 甜品", { excludeCount: 0, now: NOW });
  ok("hs.time-boost", rq && rq.hits.length === 8 && rq.hits.some((h) => h.index === 0) && rq.hits.every((h, j) => j === 0 || rq.hits[j - 1].index < h.index));
  const rn = hs.searchHistory(HT, "那家店 甜品", { excludeCount: 0, now: NOW });
  ok("hs.time-off-keeps", rn && rn.hits.length === 8 && rn.hits.every((h) => h.index !== 0)); // 无锚保持词频序
  // 时段扫描兜底：内容词零命中 + 像历史提问 + scan → 注入该时段有话的消息（mode time）
  const HS1 = [
    { role: "user", content: "嗯嗯", ts: T0 - RD + 3600000 },
    { role: "ai", content: "跟你聊完心里踏实多了", ts: T0 - RD + 10 * 3600000 },
    { role: "user", content: "那家店不错", ts: NOW - 90 * RD }
  ];
  const rs = hs.searchHistory(HS1, "昨天聊的", { excludeCount: 0, now: NOW, scan: true });
  ok("hs.time-scan", rs && rs.mode === "time" && rs.hits.length === 1 && rs.hits[0].index === 1 && rs.hits[0].ts >= T0 - RD && rs.hits[0].ts < T0);
  // 时段里只有废话 → 收短消息（宁给不给空白）
  const HS2 = [{ role: "user", content: "哦", ts: T0 - RD + 3600000 }];
  const rs2 = hs.searchHistory(HS2, "昨天聊的", { excludeCount: 0, now: NOW, scan: true });
  ok("hs.time-scan-trivial", rs2 && rs2.mode === "time" && rs2.hits.length === 1 && rs2.hits[0].index === 0);
  // 时段空 → null，不供陈旧内容命中
  const HS3 = [{ role: "user", content: "那家店不错", ts: NOW - 90 * RD }];
  ok("hs.time-scan-empty", hs.searchHistory(HS3, "昨天聊的", { excludeCount: 0, now: NOW, scan: true }) === null);
  // 不开 scan（UI 纯查找）：零命中维持 null，不做时段扫描
  ok("hs.time-noscan", hs.searchHistory(HS1, "昨天聊的", { excludeCount: 0, now: NOW }) === null);
  // 注入路接线：scan 开关在场（UI 查找路不带）
  ok("audit.chatflow-history-scan", cf.indexOf("scan: true") >= 0);
  // 前瞻召回接线：memoryBlock 带 now0（临窗判定与场景卷/位置块同一时刻）
  ok("tm.wire", cf.indexOf("memoryBlock(memory.loadMemory(), memory.loadProfile(), memory.loadPast(), undefined, spot, now0)") >= 0, "chatFlow 接线：memoryBlock 六参全量，now0 同源");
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
  ok("audit.chatflow-promises", (cf2.indexOf("require(\"./promises\")") >= 0 || cf2.indexOf("relationshipDomain.promises") >= 0) && cf2.indexOf("promises.block(now0)") >= 0 && cf2.indexOf("function onAiReply") >= 0 && cf2.indexOf("promises.fromAiText(text, now0)") >= 0);
  const cj = read("miniprogram/pages/chat/chat.js");
  ok("audit.chat-onaireply-call", ((cj.indexOf("chatFlow.onAiReply(cont ? content.slice(cont.base.length) : finalText, Date.now())") >= 0 && cj.indexOf("!failed") >= 0) || (cj.indexOf("chatSession.settleReply") >= 0 && cj.indexOf("onAiReply: (reply) => chatFlow.onAiReply(reply, Date.now())") >= 0)), "chat.js 每轮成功回复都喂承诺账本（继续生成轮喂纯续写文本，v1.239.0）");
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

  // ---- v1.325.0 节日倒计时（时间十二期）：3~14 天预告窗，最近优先，汉字天数 ----
  // upcoming 边界：3 天下沿 / 14 天上沿含端点 / 15 天外 null / 窗内取最近一个
  const cd3 = fv.upcoming(new Date("2026-12-19T10:00:00").getTime());
  eq("cd.upcoming-3d-lower", cd3 && cd3.name === "冬至" && cd3.days === 3 && cd3.kind === "solar", true);
  const cd14 = fv.upcoming(new Date("2026-12-08T10:00:00").getTime());
  eq("cd.upcoming-14d-upper", cd14 && cd14.name === "冬至" && cd14.days === 14, true);
  eq("cd.upcoming-15d-out", fv.upcoming(new Date("2026-12-07T10:00:00").getTime()), null);
  eq("cd.upcoming-nearest", fv.upcoming(new Date("2026-12-11T10:00:00").getTime()).name, "冬至");
  eq("cd.upcoming-shape", (function () { const u = fv.upcoming(new Date("2026-12-20T10:00:00").getTime()); return typeof u === "object" && typeof u.days === "number"; })(), true);

  // block 分流：match 命中（今天/明天）不叠加倒计时；match 空时补倒计时句
  ok("cd.note-hanzi", fv.block(new Date("2026-12-20T10:00:00").getTime()).indexOf("【日历】还有四天就是平安夜了") >= 0);
  ok("cd.note-solar-kind", fv.block(new Date("2026-12-18T10:00:00").getTime()).indexOf("还有四天就是冬至（节气）了") >= 0);
  ok("cd.no-double", fv.block(eve).indexOf("明天是平安夜") >= 0 && fv.block(eve).indexOf("还有") < 0);
  eq("cd.plain-empty", fv.block(new Date("2026-07-10T20:00:00").getTime()), "");
  ok("cd.fallback-head", (function () { const b = fv.block(new Date("2026-12-20T10:00:00").getTime()); return b.indexOf("【日历】") >= 0 && b.indexOf("还有") >= 0 && b.indexOf("怎么过") >= 0; })());

  // 编排接线审计：require + block 挂在 sysExtra 之前（注入铁律：软指令永远贴着人设走）
  const cf3 = read2("miniprogram/utils/chatFlow.js");
  ok("audit.chatflow-festivals", (cf3.indexOf("require(\"./festivals\")") >= 0 || cf3.indexOf("worldDomain.festivals") >= 0) && cf3.indexOf("festivals.block(now0)") >= 0 && cf3.indexOf("festivals.block(now0)") < cf3.indexOf("sysExtra ||"));
})();

asyncTests.push(async function testFestivalsPayload() {
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const store = require("../miniprogram/utils/store");
  const u = (ts) => ({ role: "user", content: "在吗", ts: ts });
  // 冬至当天 → payload 带【日历】
  const now = new Date("2026-12-22T20:00:00").getTime();
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [u(now - 3600 * 1000), u(now)],
    async () => "", "", now
  );
  ok("fv.cf-payload", sysOf(payload).indexOf("【日历】今天是冬至（节气）") >= 0);
  // 普通日子 → payload 完全不带日历块（静默降级铁律）
  const plain = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [u(now), u(now + 1000)],
    async () => "", "", new Date("2026-11-25T20:00:00").getTime()
  );
  ok("fv.cf-plain-silent", sysOf(plain).indexOf("【日历】") < 0);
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
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    hist, async () => "", "", now
  );
  ok("pn.cf-payload", sysOf(payload).indexOf("【你叫他什么】你们认识40天") >= 0 && sysOf(payload).indexOf("恋人感") >= 0);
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
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [u(now - 7200 * 1000), u(now)],
    async () => "", "", now
  );
  ok("co.cf-payload", sysOf(payload).indexOf("【他纠正过你】") >= 0 && sysOf(payload).indexOf("你记错了，是阳朔不是桂林") >= 0);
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
  const mkTs = (h, m) => new Date("2026-11-25T" + ("0" + h).slice(-2) + ":" + ("0" + (m || 0)).slice(-2) + ":00").getTime();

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

  // refresh：上午两时点都没到不发；中午按 roll 判定（确定性）；发帖 at=时点时刻；当天幂等。
  // 边界钉：窗口卡到发帖整点 from:30——12:29 打开绝不能补发（旧版只看 hour>=from，
  // 12:00-12:29 之间打开会补出一条 at=12:30 的未来动态，20 点侧同理）
  wx.setStorageSync(fd.KEY, []);
  eq("fd.refresh-morning", fd.refresh("flat", null, null, mkTs(9)), 0);
  eq("fd.refresh-edge-1229", fd.refresh("flat", null, null, mkTs(12, 29)), 0);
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
  ok("audit.chatflow-feed", (cf6.indexOf("require(\"./feed\")") >= 0 || cf6.indexOf("socialDomain.feed") >= 0) && cf6.indexOf("feed.refresh(") >= 0 && cf6.indexOf("feed.block(now0)") >= 0);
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
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [u(now - 7200 * 1000), u(now)],
    async () => "", "", now
  );
  ok("fd.cf-payload", sysOf(payload).indexOf("【他看到你的朋友圈了】") >= 0 && sysOf(payload).indexOf("下班了！") >= 0 && sysOf(payload).indexOf("又吃好的") >= 0);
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
  ok("audit.chatflow-friends", (cf7.indexOf("require(\"./friends\")") >= 0 || cf7.indexOf("socialDomain.friends") >= 0) && cf7.indexOf("friends.refresh(now0)") >= 0 && cf7.indexOf("friends.block(now0)") >= 0 && cf7.indexOf("friends.selectBlock(triggerText)") >= 0 && cf7.indexOf("friends.greetTopic(now0)") >= 0);
});

asyncTests.push(async function testFriendsPayload() {
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const store = require("../miniprogram/utils/store");
  const fr = require("../miniprogram/utils/friends");
  const now = new Date("2026-11-26T20:00:00").getTime();
  wx.setStorageSync(fr.KEY, [{ id: "p", who: "老白", text: "跟老白互批图", at: now, served: 0 }]);
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [{ role: "user", content: "老白最近怎么样", ts: now }],
    async () => "", "", now
  );
  ok("fr.cf-payload", sysOf(payload).indexOf("【你的朋友们】") >= 0 && sysOf(payload).indexOf("【他提到了老白】") >= 0 && sysOf(payload).indexOf("画圈网友") >= 0 && sysOf(payload).indexOf("你跟老白互批图") >= 0);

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
  eq("pm.from-ok", await pm.fromDescription({ apiBase: "https://a", bridgePin: "k", model: "m" }, "哇这只猫好可爱，趴在键盘上", now), true);
  ok("pm.from-stored", pm.load().length === 1 && pm.load()[0].text === "他发了一张猫的照片" && pm.load()[0].m === 0 && pm.load()[0].at === now);
  ok("pm.prompt-hygiene", captured.url === "https://a" && captured.data.messages[0].content.indexOf("哇这只猫好可爱") >= 0 && captured.data.messages[0].content.indexOf("不要数字") >= 0 && captured.data.messages[0].content.indexOf("JSON") >= 0);
  eq("pm.from-dup", await pm.fromDescription({ apiBase: "https://a", bridgePin: "k", model: "m" }, "又看了一遍", now + H), true);
  ok("pm.dup-refresh", pm.load().length === 1 && pm.load()[0].at === now + H);

  // 脏回包/断网/无 key：静默不入账（宁缺毋滥，不编造照片内容）
  requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"text":"他发了3张照片","kw":["照片"]}' } }] } });
  eq("pm.from-dirty", await pm.fromDescription({ apiBase: "https://a", bridgePin: "k", model: "m" }, "看这个", now + 2 * H), false);
  ok("pm.dirty-no-store", pm.load().length === 1 && pm.load()[0].text === "他发了一张猫的照片");
  requestHandler = (opts) => opts.fail({ errMsg: "request:fail mock" });
  eq("pm.from-fail", await pm.fromDescription({ apiBase: "https://a", bridgePin: "k", model: "m" }, "看这个", now + 2 * H), false);
  requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"text":"他发了一张狗的照片","kw":["狗"]}' } }] } });
  eq("pm.from-nokey", await pm.fromDescription({ apiBase: "https://a" }, "看这个", now + 2 * H), false);

  // 主动路：12h 内不提；满 12h 提最新一条且只提一次；防穿帮措辞在位
  eq("pm.block-fresh", pm.block(now + 1 * H), "");
  const b1 = pm.block(now + 13 * H);
  ok("pm.block-due", b1.indexOf("【他发过的照片】") >= 0 && b1.indexOf("他发了一张猫的照片") >= 0 && b1.indexOf("你是不是发过") >= 0 && b1.indexOf("别复述细节") >= 0);
  ok("pm.block-counted", pm.load()[0].m === 1);
  eq("pm.block-once", pm.block(now + 14 * H), "");

  // 时间参照（v1.317.0，GA memory stream recency 同构）：注入句带模糊时距档，只给词不给数字
  ok("pm.age-word", pm.ageWord(now - 5 * H, now) === "今天" && pm.ageWord(now - 20 * H, now) === "昨天" && pm.ageWord(now - 2 * 24 * H, now) === "前两天" && pm.ageWord(now - 6 * 24 * H, now) === "前几天" && pm.ageWord(now - 12 * 24 * H, now) === "前些天");
  ok("pm.block-age", b1.indexOf("那是昨天的事") >= 0 && !/\d/.test(b1));

  // 关键词路：聊到主题词递素材并计数；提过就同时耗掉主动机会；计满 3 次闭嘴
  wx.setStorageSync(pm.KEY, [{ text: "他发了一张猫的照片", at: now, k: ["猫", "键盘"], m: 0 }]);
  const s1 = pm.selectPhoto("我家猫又疯了", now);
  ok("pm.passive-hit", s1.indexOf("【他提到了发过的照片】") >= 0 && s1.indexOf("他发了一张猫的照片") >= 0 && s1.indexOf("那是今天的事") >= 0 && !/\d/.test(s1));
  ok("pm.passive-counted", pm.load()[0].m === 1);
  eq("pm.passive-kills-proactive", pm.block(now + 13 * H), ""); // 他自己起的话头她已顺势提过
  ok("pm.passive-2", pm.selectPhoto("猫粮买哪个好", now + H).indexOf("猫") >= 0);
  eq("pm.passive-miss", pm.selectPhoto("今天好累", now + H), "");
  ok("pm.passive-3", pm.selectPhoto("键盘脏了", now + H).indexOf("猫") >= 0 && pm.load()[0].m === 3);
  eq("pm.passive-cap", pm.selectPhoto("猫又挠沙发", now + H), ""); // 3 次满闭嘴

  // v1.310.0 空间三期·照片记忆的空间标签：入账盖 spot，两路回指优先当前场景命中
  delete storage[pm.KEY];
  requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"text":"他发了一张阳台多肉的照片","kw":["多肉"]}' } }] } });
  eq("sp3.pm-from-spot", await pm.fromDescription({ apiBase: "https://a", bridgePin: "k", model: "m" }, "阳台上的多肉", now, "家"), true);
  ok("sp3.pm-stored-spot", pm.load().length === 1 && pm.load()[0].spot === "家" && pm.load()[0].m === 0, "入账盖 spot：拍照时她在哪");
  requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"text":"他发了一只街边的猫","kw":["猫"]}' } }] } });
  eq("sp3.pm-from-nospot", await pm.fromDescription({ apiBase: "https://a", bridgePin: "k", model: "m" }, "街边的猫", now + H), true);
  ok("sp3.pm-stored-nospot", pm.load().length === 2 && !("spot" in pm.load()[0]) && pm.load()[1].spot === "家", "不传 spot 不盖（旧口径不变）");
  delete storage[pm.KEY];
  wx.setStorageSync(pm.KEY, [
    { text: "他发了一张公园里追猫的照片", at: now + 3 * H, k: ["猫"], m: 0, spot: "外面" },
    { text: "他发了一张沙发上睡着的猫", at: now + 2 * H, k: ["猫"], m: 0, spot: "家" }
  ]);
  ok("sp3.pm-sel-boost", pm.selectPhoto("猫好可爱", now + 4 * H, "家").indexOf("沙发上睡着的猫") >= 0 && pm.load().find((x) => x.spot === "家").m === 1 && pm.load().find((x) => x.spot === "外面").m === 0, "在家聊猫优先提在家拍的那张（另一张不动账）");
  ok("sp3.pm-sel-miss", pm.selectPhoto("猫又挠沙发", now + 5 * H).indexOf("公园里追猫的照片") >= 0, "不传 spot 保持账本序最新优先");
  delete storage[pm.KEY];
  wx.setStorageSync(pm.KEY, [
    { text: "他发了一张家里书架的照片", at: now - 13 * H, k: ["书"], m: 0, spot: "家" },
    { text: "他发了一张山顶日出的照片", at: now - 12.5 * H, k: ["日出"], m: 0, spot: "外面" }
  ]);
  ok("sp3.pm-block-boost", pm.block(now, "家").indexOf("书架") >= 0 && pm.load().find((x) => x.spot === "家").m === 1, "在家先想起在家拍的：spot 命中压过「更新」");
  ok("sp3.pm-block-then", pm.block(now, "外面").indexOf("日出") >= 0 && pm.load().find((x) => x.spot === "外面").m === 1, "被压过的下一轮仍可提（m 互不误伤）");
  delete storage[pm.KEY];

  // 两周过期：不主动提不关键词提；容量 8 条丢最旧
  wx.setStorageSync(pm.KEY, [{ text: "他发了一张旧照片", at: now - 15 * 24 * H, k: ["猫"], m: 0 }]);
  eq("pm.drop-passive", pm.selectPhoto("猫呢", now), "");
  eq("pm.drop-proactive", pm.block(now), "");
  delete storage[pm.KEY];
  for (let i = 0; i < 9; i++) {
    requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"text":"他发了一张' + "一二三四五六七八九".charAt(i) + '号景点的照片","kw":["景点"]}' } }] } });
    await pm.fromDescription({ apiBase: "https://a", bridgePin: "k", model: "m" }, "好看", now + i * 1000);
  }
  eq("pm.cap-keep", pm.load().length, 8);
  ok("pm.cap-oldest", pm.load().every((x) => x.text.indexOf("一号景点") < 0));

  // 双接线：onPhotoDescribed 入账 + buildPayload 注入 + 主动槽位与 followup 互斥
  wx.setStorageSync(pm.KEY, [{ text: "他发了一张猫的照片", at: now - 13 * H, k: ["猫"], m: 0 }]);
  requestHandler = (opts) => opts.success({ data: { choices: [{ message: { content: '{"text":"他发了一张狗的照片","kw":["狗"]}' } }] } });
  eq("pm.cf-described", await chatFlow.onPhotoDescribed({ apiBase: "https://a", bridgePin: "k", model: "m" }, "这只狗太乖了", now), true);
  ok("pm.cf-stored", pm.load().some((x) => x.text === "他发了一张狗的照片"));
  wx.setStorageSync(pm.KEY, [{ text: "他发了一张猫的照片", at: now - 13 * H, k: ["猫"], m: 0 }]);
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [{ role: "user", content: "我家猫又疯了", ts: now }],
    async () => "", "", now
  );
  ok("pm.cf-payload", sysOf(payload).indexOf("【他提到了发过的照片】") >= 0 && sysOf(payload).indexOf("他发了一张猫的照片") >= 0);
  // followup 惦记到期时抢走主动槽位：照片主动路静默，关键词路照常
  wx.setStorageSync(fu.KEY, [{ text: "我明天要面试", at: now - 9 * H, asked: 0, k: ["面试"] }]);
  wx.setStorageSync(pm.KEY, [{ text: "他发了一张猫的照片", at: now - 13 * H, k: ["猫"], m: 0 }]);
  const payload2 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [{ role: "user", content: "我家猫又疯了", ts: now }],
    async () => "", "", now
  );
  ok("pm.slot-fu-wins", sysOf(payload2).indexOf("【他在忙的事】") >= 0 && sysOf(payload2).indexOf("【他发过的照片】") < 0);
  ok("pm.slot-pm-passive", sysOf(payload2).indexOf("【他提到了发过的照片】") >= 0);

  // 静态接线审计：chatFlow 双块 + 互斥门 + 页面胶水
  const fsPm = require("fs");
  const cfPm = fsPm.readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  const pagePm = fsPm.readFileSync("miniprogram/pages/chat/chat.js", "utf8");
  ok("audit.chatflow-photomem", (cfPm.indexOf("require(\"./photoMemory\")") >= 0 || cfPm.indexOf("memoryDomain.photoMemory") >= 0) && cfPm.indexOf("photoMemory.fromDescription(settings, desc, now0, geo.spotOf(g, act, now0))") >= 0 && cfPm.indexOf("const fuBlock = followup.block(now0)") >= 0 && cfPm.indexOf("photoMemory.block(now0, spot)") >= 0 && cfPm.indexOf("photoMemory.selectPhoto(triggerText, now0, spot)") >= 0); // v1.310.0 三处调用点带 spot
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
  const SET = { apiBase: "https://a.example", bridgePin: "k", model: "m" };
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
  ok("jk.cf-slot", sysOf(p1).indexOf("很好笑的话：「甲方是懂艺术的」") >= 0); // 主动块（p1 无互斥赢家）
  wx.setStorageSync(require("../miniprogram/utils/followup").KEY, []);
  wx.setStorageSync(require("../miniprogram/utils/photoMemory").KEY, [{ text: "他发了一张猫趴键盘上的照片", at: now - 13 * H, k: ["猫"], m: 0 }]);
  wx.setStorageSync(jk.KEY, [{ phrase: "甲方是懂艺术的", at: now - 50 * H, k: ["甲方"], m: 0 }]);
  const p2 = await chatFlow.buildPayload(SET, store.loadHistory(), () => "", "", now + 2000);
  ok("jk.slot-pm-wins", sysOf(p2).indexOf("【他发过的照片】") >= 0 && sysOf(p2).indexOf("很好笑的话") < 0); // 主动块让位
  ok("jk.slot-jk-passive", sysOf(p2).indexOf("【你们的梗】他之前说过一个梗") >= 0); // 语境路不受互斥限制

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

// ---- v1.178.0 他的档案：bridge server（真进程 HTTP 冒烟）+ hisData 组卷检索 + 记忆贪婪化 ----
asyncTests.push(async function testHisProfile() {
  const hisData = require("../miniprogram/utils/hisData");
  const bridge = require("../bridge/server");
  const fsHp = require("fs");
  const osHp = require("os");
  const pathHp = require("path");
  const cpHp = require("child_process");
  const httpHp = require("http");

  // 1) normFact/factId：清洗与幂等
  eq("his.norm-no-fact", bridge.normFact({ source: "x", category: "body" }), null);
  eq("his.norm-no-source", bridge.normFact({ fact: "x" }), null);
  const nf = bridge.normFact({ source: "healthlog", category: "nope", key: "body:back", fact: "腰痛缓解", ts: 1000 });
  eq("his.norm-category-fallback", nf.category, "misc");
  eq("his.norm-key", nf.key, "body:back");
  eq("his.norm-id-stable", bridge.factId({ source: "a", key: "k", fact: "f" }), bridge.factId({ source: "a", key: "k", fact: "f" }));
  ok("his.norm-id-differs", bridge.factId({ source: "a", key: "k", fact: "f" }) !== bridge.factId({ source: "a", key: "k2", fact: "f" }));
  ok("his.norm-ts-default", bridge.normFact({ source: "a", fact: "f" }).ts > 0);

  // 2) 真进程 HTTP 冒烟（临时数据目录，绝不碰 bridge/data 真账本）
  const reqHp = (url, method, body) =>
    new Promise((resolve) => {
      const req = httpHp.request(url, { method, headers: body ? { "content-type": "application/json" } : {} }, (res) => {
        let s = "";
        res.on("data", (c) => { s += c; });
        res.on("end", () => resolve(JSON.parse(s)));
      });
      req.on("error", () => resolve(null));
      if (body) req.end(JSON.stringify(body));
      else req.end();
    });
  const tmp = pathHp.join(osHp.tmpdir(), "aigf-bridge-smoke-" + Date.now());
  const port = 8799;
  const base = "http://127.0.0.1:" + port;
  const child = cpHp.spawn(process.execPath, [pathHp.join(__dirname, "..", "bridge", "server.js")], {
    env: Object.assign({}, process.env, { AIGF_BRIDGE_PORT: String(port), AIGF_BRIDGE_DATA: tmp }),
    stdio: "ignore"
  });
  let health = null;
  for (let i = 0; i < 50 && !health; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    health = await reqHp(base + "/health", "GET");
  }
  ok("his.server-up", !!health);
  const factBatch = {
    facts: [
      { source: "healthlog", category: "body", key: "body:back", fact: "腰痛缓解了", ts: 1000 },
      { source: "healthlog", category: "body", key: "body:back", fact: "腰痛缓解了", ts: 2000 },
      { source: "blog", category: "blog", key: "post:7", fact: "他写了一篇关于数据接入的文章", ts: 3000 }
    ]
  };
  if (health) {
    const r1 = await reqHp(base + "/facts", "POST", factBatch);
    eq("his.post-added", r1.added, 2); // 同 id 幂等：3 推 2 存
    eq("his.post-total", r1.total, 2);
    const r2 = await reqHp(base + "/facts", "POST", factBatch);
    eq("his.post-idempotent", r2.added, 0);
    eq("his.post-idempotent-total", r2.total, 2);
    const g1 = await reqHp(base + "/profile", "GET");
    eq("his.get-count", g1.count, 2);
    eq("his.get-source", g1.facts.every((f) => ["healthlog", "blog"].indexOf(f.source) >= 0), true);
    const g2 = await reqHp(base + "/profile?since=2000", "GET");
    eq("his.get-since", g2.count, 1);
    eq("his.get-since-fact", g2.facts[0].fact, "他写了一篇关于数据接入的文章");
  }
  child.kill();
  fsHp.rmSync(tmp, { recursive: true, force: true });

  // 3) hisData 组卷与检索（纯 storage 逻辑）
  delete storage[hisData.SYNC_KEY];
  eq("his.block-empty", hisData.hisLoreBlock(["今天天气真好"], hisData.loadFacts()), ""); // 零数据零注入
  ok("his.apply-clean", hisData.applyProfile({
    facts: [
      { source: "healthlog", category: "body", key: "body:back", fact: "腰痛犯了", ts: 1000, id: "a" },
      { source: "healthlog", category: "body", key: "body:back", fact: "腰痛缓解了", ts: 2000, id: "b" },
      { source: "blog", category: "blog", key: "post:7", fact: "他写了一篇关于数据接入的文章", ts: 3000, id: "c" },
      { source: "x", category: "misc", fact: "缺 id 也收", ts: 4000, id: "d" }
    ]
  }));
  eq("his.apply-count", hisData.loadFacts().length, 4);
  const cur = hisData.currentFacts(hisData.loadFacts());
  eq("his.current-key-latest", cur.filter((f) => f.key === "body:back").length, 1);
  eq("his.current-latest-fact", cur.find((f) => f.key === "body:back").fact, "腰痛缓解了");
  const hit = hisData.hisLoreBlock(["最近腰又疼了"], hisData.loadFacts());
  ok("his.block-body-hit", hit.indexOf("【他的身体】") >= 0 && hit.indexOf("腰痛缓解了") >= 0);
  eq("his.block-skip-blog", hit.indexOf("【他的作品】") >= 0, false); // 没聊作品不注入
  const miss = hisData.hisLoreBlock(["今天天气真好"], hisData.loadFacts());
  ok("his.block-misc-fallback", miss.indexOf("【他的近况】") >= 0 && miss.indexOf("缺 id 也收") >= 0);
  ok("his.block-nofact", hisData.hisLoreBlock(["腰疼"], []) === "");

  // 4) bridgeBase（v1.427.0 地址零配置收口）：真机一律内置公网、不读 storage——老版本把
  //    127.0.0.1:8787 存进 storage 后被设置页固化，真机上指手机自己永远连不上（真机反馈：
  //    说什么都「请重试」）。开发者工具保留 storage 覆盖口（本地 wrangler 调试）。
  delete storage.aigf_bridge_base;
  eq("his.bridge-default", hisData.loadBridgeBase(), "https://aigf.tuqingyu.xyz");
  storage.aigf_bridge_base = "http://127.0.0.1:8787"; // 老残留（v1.384 前默认值被固化）
  eq("his.bridge-residue-ignored", hisData.loadBridgeBase(), "https://aigf.tuqingyu.xyz"); // 真机不认残留
  eq("cfg.apibase-ignores-residue", config.loadSettings().apiBase, "https://aigf.tuqingyu.xyz/chat"); // 聊天 URL 端到端不吃残留
  global.wx.getDeviceInfo = () => ({ platform: "devtools" }); // 工具里才放行覆盖口
  eq("his.bridge-devtools-honored", hisData.loadBridgeBase(), "http://127.0.0.1:8787");
  hisData.saveBridgeBase("http://127.0.0.1:9001/");
  eq("his.bridge-save-devtools", hisData.loadBridgeBase(), "http://127.0.0.1:9001/");
  hisData.saveBridgeBase("");
  eq("his.bridge-reset", hisData.loadBridgeBase(), "https://aigf.tuqingyu.xyz");
  delete global.wx.getDeviceInfo; // 摘桩回真机口径
  delete storage.aigf_bridge_base; // 清残留，后续用例不受影响

  // 5) bridgePin 存取（v1.425.0 零配置化：默认内置 DEFAULT_BRIDGE_PIN，没配/配空一律落
  //    默认——设置页存空也不会把聊天掐死；换密码在设置页覆盖后需同步 Worker AIGF_PIN）
  delete storage.aigf_bridge_pin; // 先摘掉套件级 seed，还原"未配置"口径
  eq("his.pin-default", hisData.loadBridgePin(), hisData.DEFAULT_BRIDGE_PIN);
  ok("his.pin-default-nonempty", typeof hisData.DEFAULT_BRIDGE_PIN === "string" && hisData.DEFAULT_BRIDGE_PIN.length >= 32, "内置默认非空（与 Worker secret AIGF_PIN 同值）");
  hisData.saveBridgePin("  abc123  ");
  eq("his.pin-save-trim", hisData.loadBridgePin(), "abc123");
  hisData.saveBridgePin("");
  eq("his.pin-reset", hisData.loadBridgePin(), hisData.DEFAULT_BRIDGE_PIN);
  storage.aigf_bridge_pin = "smoke-pin"; // seed 还原，后续 guard/chatReady 用例继续放行
  delete storage[hisData.SYNC_KEY];
});

// ---- v1.178.0 接线：chatFlow 注入【他的档案】卷 + memory 贪婪化常量与 prompt ----
asyncTests.push(async function testHisProfileWiring() {
  const hisData = require("../miniprogram/utils/hisData");
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const SET = { apiBase: "https://a.example", bridgePin: "k", model: "m" };
  // buildPayload 注入：storage 有 body 卷事实 + 最近用户消息命中身体词表
  wx.setStorageSync(hisData.SYNC_KEY, [
    { source: "healthlog", category: "body", key: "body:back", fact: "腰痛缓解了", ts: 2000, id: "b" },
    { source: "blog", category: "blog", key: "post:7", fact: "他写了一篇关于数据接入的文章", ts: 3000, id: "c" }
  ]);
  store.saveHistory([{ role: "user", content: "最近腰又有点疼", ts: Date.now() }]);
  const p = await chatFlow.buildPayload(SET, store.loadHistory(), () => "", "", Date.now() + 10);
  ok("his.cf-inject", sysOf(p).indexOf("他的档案") >= 0 && sysOf(p).indexOf("【他的身体】") >= 0 && sysOf(p).indexOf("腰痛缓解了") >= 0);
  // 没聊作品时 blog 卷不进
  eq("his.cf-skip-blog", sysOf(p).indexOf("【他的作品】") >= 0, false);
  // 零数据零注入：档案空串不出现在 sys
  wx.setStorageSync(hisData.SYNC_KEY, []);
  store.saveHistory([{ role: "user", content: "腰又疼了", ts: Date.now() }]);
  const p2 = await chatFlow.buildPayload(SET, store.loadHistory(), () => "", "", Date.now() + 20);
  eq("his.cf-empty", sysOf(p2).indexOf("他的档案"), -1);
  delete storage[hisData.SYNC_KEY];
  store.clearHistory();

  // 记忆贪婪化（v1.178.0）：容量与注入上限放大
  eq("his.mem-cap", memory.MAX_ITEMS, 240);
  eq("his.mem-past-cap", memory.PAST_CAP, 48);
  eq("his.mem-past-inject", memory.PAST_INJECT, 16);
  // consolidate prompt 收日常稳定细节
  const prompts = [];
  wx.request = (opts) => {
    prompts.push(opts.data.messages[0].content);
    opts.success({ data: { choices: [{ message: { content: '{"add":[],"del":[]}' } }] } });
  };
  await memory.consolidate(SET, [], "他：我常吃食堂二楼的麻辣香锅\n小雅：好，记住了");
  delete wx.request;
  ok("his.mem-prompt", prompts.length === 1 && prompts[0].indexOf("日常细节") >= 0 && prompts[0].indexOf("麻辣香锅") >= 0);
});

asyncTests.push(async function testHisSyncDelta() {
  // v1.180.0 增量同步：水位 + mergeProfile 幂等合并（本地空=全量替换）
  const hisData = require("../miniprogram/utils/hisData");
  const fsSd = require("fs");
  const rootSd = __dirname + "/..";
  // 水位存取与复位
  eq("his.sync-ts-default", hisData.loadSyncTs(), 0);
  hisData.saveSyncTs(123456);
  eq("his.sync-ts-roundtrip", hisData.loadSyncTs(), 123456);
  hisData.saveSyncTs(0);
  eq("his.sync-ts-reset", hisData.loadSyncTs(), 0);
  // 全量语义：本地空 → mergeProfile 等价全量替换，返回 added/total/maxTs
  const full = hisData.mergeProfile({
    facts: [
      { id: "a1", source: "myfood", category: "food", key: "food:1", fact: "他常吃麻辣香锅", ts: 1000 },
      { id: "a2", source: "myfood", category: "food", key: "food:2", fact: "他不吃香菜", ts: 2000 }
    ]
  });
  ok("his.merge-full", full.ok && full.added === 2 && full.total === 2 && full.maxTs === 2000);
  eq("his.merge-full-store", hisData.loadFacts().length, 2);
  // 增量：同 id 重复 → added=0；新 id → added=1；maxTs 取返回最大
  const dup = hisData.mergeProfile({ facts: [{ id: "a2", source: "myfood", category: "food", key: "food:2", fact: "他不吃香菜", ts: 2000 }] });
  ok("his.merge-dup", dup.ok && dup.added === 0 && dup.total === 2 && dup.maxTs === 2000);
  const inc = hisData.mergeProfile({ facts: [{ id: "a3", source: "blog", category: "blog", key: "post:9", fact: "他写了增量同步的文章", ts: 3000 }] });
  ok("his.merge-inc", inc.ok && inc.added === 1 && inc.total === 3 && inc.maxTs === 3000);
  // 同 id 更新（ts 更新）→ 覆盖并计入 added
  const upd = hisData.mergeProfile({ facts: [{ id: "a3", source: "blog", category: "blog", key: "post:9", fact: "他写了增量同步的文章", ts: 3500 }] });
  ok("his.merge-upd", upd.ok && upd.added === 1 && upd.total === 3 && upd.maxTs === 3500);
  eq("his.merge-upd-store", hisData.loadFacts().find((f) => f.id === "a3").ts, 3500);
  // 空响应增量：ok 但不动库，maxTs=0（settings 保住旧水位）
  const empty = hisData.mergeProfile({ facts: [] });
  ok("his.merge-empty", empty.ok && empty.added === 0 && empty.total === 3 && empty.maxTs === 0);
  // 非法 body
  ok("his.merge-bad", hisData.mergeProfile(null).ok === false && hisData.mergeProfile({}).ok === false);
  // clearFacts 连水位一起清（防清空后增量拉不回全量）
  hisData.saveSyncTs(999);
  hisData.clearFacts();
  eq("his.clear-wipe", hisData.loadFacts().length, 0);
  eq("his.clear-wipe-ts", hisData.loadSyncTs(), 0);
  // 接线锚点：settings 走 ?since= + mergeProfile + saveSyncTs；applyProfile 仍在（底层保留）
  const setSrc = fsSd.readFileSync(rootSd + "/miniprogram/pages/settings/settings.js", "utf-8");
  ok("his.settings-delta", setSrc.indexOf("?since=") >= 0 && setSrc.indexOf("loadSyncTs()") >= 0 && setSrc.indexOf("mergeProfile(res.data)") >= 0 && setSrc.indexOf("saveSyncTs(m.maxTs || sinceTs)") >= 0);
  const hisSrc = fsSd.readFileSync(rootSd + "/miniprogram/utils/hisData.js", "utf-8");
  ok("his.keep-apply", hisSrc.indexOf("function applyProfile(") >= 0);
});

asyncTests.push(async function testAutoRetry() {
  // v1.184.0 失败自动重试一次（chatgpt-web 模式）：页面 wx 胶水层，源码锚点审计
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const session = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatSession.js", "utf-8");
  ok("rt.attempt-param", src.indexOf("async requestAi(history, sysExtra, attempt)") >= 0 && src.indexOf("attempt0 = attempt || 0") >= 0);
  ok("rt.reason-guard", (src.indexOf('reason !== "已取消"') >= 0 && src.indexOf("attempt0 < 1") >= 0) || session.indexOf("function shouldRetry") >= 0); // 主动停止不重试、最多一次
  ok("rt.delay-retry", src.indexOf("setTimeout") >= 0 && src.indexOf("attempt0 + 1") >= 0 && src.indexOf("this.requestAi(msgs, sysExtra, attempt0 + 1)") >= 0);
  ok("rt.version-guard", src.indexOf("if (version !== this.historyVersion) return;") >= 0); // 退出/清空/新轮不复活重试
  ok("rt.onerror-passes-reason", src.indexOf("onError: (reason, partial) => finish(partial, true, reason)") >= 0);
  // ai 层取消语义是判据来源：用户停止 reason=已取消
  const aiSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/ai.js", "utf-8");
  ok("rt.ai-cancel-reason", aiSrc.indexOf('finishError("已取消")') >= 0);
});

asyncTests.push(async function testRegenerate() {
  // v1.185.0 重新生成她的最后一条回复（chatgpt-web regenerate 同构）：页面 wx 胶水层，源码锚点审计
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const session = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatSession.js", "utf-8");
  ok("rg.sheet", src.indexOf("onAiMsgLongPress") >= 0 && src.indexOf("wx.showActionSheet") >= 0 && src.indexOf('items.push("重新生成")') >= 0);
  ok("rg.last-guard", src.indexOf("const last = this.messages[this.messages.length - 1];") >= 0 && src.indexOf("last.id !== m.id") >= 0);
  ok("rg.streaming-guard", src.indexOf("if (!this.data.streaming) {") >= 0 && src.indexOf('if (last && last.id === m.id) items.push("重新生成")') >= 0);
  ok("rg.resend", (src.indexOf("const history = this.messages.slice(0, -1);") >= 0 && src.indexOf("store.saveHistory(history);") >= 0 && src.indexOf("this.requestAi(history);") >= 0) || (src.indexOf("prepareRegeneration") >= 0 && session.indexOf("history: list.slice(0, -1)") >= 0 && src.indexOf("store.saveHistory(next.history);") >= 0));
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("rg.wxml-hook", wxml.indexOf('bindlongpress="onAiMsgLongPress"') >= 0 && wxml.indexOf('bindlongpress="onUserMsgLongPress"') >= 0); // 她的走菜单，他的走复制/撤回菜单
  const exporter = require("../miniprogram/utils/exporter");
  ok("qr.export", exporter.buildChatMarkdown([{ role: "user", content: "好的", quote: "换个说法", ts: 1 }], 1).indexOf("> 回应 换个说法") >= 0);
});

asyncTests.push(async function testRecall() {
  // v1.187.0 撤回（微信原生 2 分钟撤回同构）：页面 wx 胶水层，源码锚点审计
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("rc.menu", src.indexOf("onUserMsgLongPress") >= 0 && src.indexOf('items.push("撤回")') >= 0 && src.indexOf("m.recalled") >= 0);
  ok("rc.two-min", src.indexOf("Date.now() - m.ts < 2 * 60 * 1000") >= 0);
  ok("rc.swap", src.indexOf('m.content = "你撤回了一条消息";') >= 0 && src.indexOf("m.recalled = true;") >= 0 && src.indexOf('m.imgPath = "";') >= 0 && src.indexOf('m.quote = "";') >= 0);
  ok("rc.persist", src.indexOf("store.saveHistory(this.messages);") >= 0 && src.indexOf('title: "已撤回"') >= 0);
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("rc.wxml", wxml.indexOf('bindlongpress="onUserMsgLongPress"') >= 0 && wxml.indexOf("item.msg.recalled") >= 0 && wxml.indexOf("item.msg.imgPath && !item.msg.recalled") >= 0);
  // 重新编辑（v1.198.0，微信撤回灰字→重新编辑同构）：文字非空时原文另存 editBack+
  // 撤回时刻 recalledAt（仅本地恢复用，模型/导出看到的仍是灰字 content），5 分钟窗口内点蓝字填回输入栏
  ok("re.store", src.indexOf('const editBack = m.videoPath || m.voicePath ? "" : m.content || "";') >= 0 && src.indexOf("if (editBack) m.editBack = editBack;") >= 0 && src.indexOf("m.recalledAt = Date.now();") >= 0, "原文另存+时刻入账（v1.203.0 起视频撤回是占位无原话，v1.206.0 起语音同理，editBack 留空）");
  ok("re.guard", src.indexOf("if (!m || !m.recalled || !m.editBack) return;") >= 0 && src.indexOf("Date.now() - (m.recalledAt || 0) > 5 * 60 * 1000") >= 0 && src.indexOf("this.setData({ inputText: m.editBack });") >= 0, "撤回+有原文+窗口三重守卫，命中即填输入栏");
  ok("re.wxml", wxml.indexOf('catchtap="onRecallEdit"') >= 0 && wxml.indexOf("item.msg.editBack") >= 0 && wxml.indexOf("重新编辑") >= 0, "蓝字挂撤回气泡，editBack 存在才显示，catchtap 防冒泡长按");
  const chatWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("re.wxss", chatWxss.indexOf(".re-edit") >= 0 && chatWxss.indexOf("var(--wx-link)") >= 0, "微信同款链接蓝");
});

asyncTests.push(async function testSavePhoto() {
  // v1.220.0 长按图片保存到相册（微信长按图片→保存图片同构）：纯图消息菜单收窄成
  // 收藏/保存图片（无字可复制不出复制项），saveImageToPhotosAlbum 直存原图
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("sp.menu", src.indexOf('items = ["收藏", "保存图片"];') >= 0 && src.indexOf("} else if (m.imgPath) {") >= 0, "纯图分支在复制/收藏前拦截");
  ok("sp.handler", src.indexOf("saveChatPhoto(m);") >= 0 && src.indexOf("wx.saveImageToPhotosAlbum") >= 0 && src.indexOf("filePath: m.imgPath") >= 0, "菜单命中走直存原图");
  ok("sp.feedback", src.indexOf('title: "已保存"') >= 0 && src.indexOf('err.errMsg.indexOf("auth deny") < 0') >= 0 && src.indexOf("wx.openSetting()") >= 0, "成功 toast，拒授权才弹引导去设置");
});

asyncTests.push(async function testTranslate() {
  // v1.199.0 长按翻译（微信长按→翻译同构）：外文消息出「翻译」，译过出「不翻译」，
  // 译文一次性调用拿回挂气泡内灰字块（只存内存不落库，重进即消失）
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("tr.menu", src.indexOf('items.push("翻译")') >= 0 && src.indexOf('if (m.translated) items.push("不翻译");') >= 0 && src.indexOf("/[\\u4e00-\\u9fff]/.test(m.content)") >= 0, "外文出翻译项，含 CJK 不出，译过换不翻译");
  ok("tr.glue", src.indexOf("translateMsg(m)") >= 0 && src.indexOf("ai.translateText(this.settings, m.content)") >= 0 && src.indexOf("untranslateMsg(m)") >= 0 && src.indexOf('[path + ".translated"]: text') >= 0, "一次性调用+路径补丁渲染，失败 toast");
  const aiSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/ai.js", "utf-8");
  ok("tr.ai", aiSrc.indexOf("function translateText(settings, text)") >= 0 && aiSrc.indexOf("你是翻译") >= 0 && aiSrc.indexOf("module.exports = { chatStream, describePhoto, translateText };") >= 0, "ai 层非流式翻译，失败 resolve(null) 零打扰");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("tr.wxml", wxml.indexOf('wx:if="{{item.msg.translated}}"') >= 0 && wxml.indexOf('class="translated"') >= 0, "气泡内译文块，原文下方");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("tr.wxss", wxss.indexOf(".translated") >= 0 && wxss.indexOf("var(--wx-fg-sub)") >= 0 && wxss.indexOf("border-top: 1rpx solid var(--wx-line)") >= 0, "细线分隔灰字译文");
});

asyncTests.push(async function testSearchHistory() {
  // v1.188.0 查找聊天内容（微信聊天信息→查找聊天记录同构）：同一引擎双消费
  const hs = require("../miniprogram/utils/historySearch");
  const list = [];
  for (let i = 0; i < 20; i += 1) {
    list.push({ role: i % 2 ? "ai" : "user", content: "桂林第" + i + "天真美", ts: i });
  }
  list.push({ role: "user", content: "桂林那次聊到撤回", ts: 99, recalled: true });
  const all = hs.searchHistory(list, "桂林");
  const capped = hs.searchHistory(list, "桂林", { limit: 3 });
  ok("sh.limit", all.hits.length === 8 && capped.hits.length === 3, "注入默认 8 上限不变，UI 传 limit 放开");
  ok("sh.recalled", !all.hits.some((h) => h.text.indexOf("撤回") >= 0), "撤回灰字注入与查找都不收");
  const snip = hs.makeSnippet(list[7].content, "桂林");
  ok("sh.snippet", snip.indexOf("桂林") >= 0 && snip.indexOf("第7天") >= 0);
  // 页面 wx 胶水层：搜索页读账本出结果、点结果 storage 交接跳回
  const page = require("fs").readFileSync(__dirname + "/../miniprogram/pages/search/search.js", "utf-8");
  ok("sh.page-glue", page.indexOf("hs.searchHistory(history, q, { limit: 50 })") >= 0 && (page.indexOf('wx.setStorageSync("searchJump"') >= 0 || page.indexOf("searchSession.putJump(index)") >= 0) && page.indexOf("wx.navigateBack") >= 0 && page.indexOf("const snip = hs.makeSnippet(h.text, q)") >= 0 && page.indexOf("parts: hs.highlight(snip, q)") >= 0);
  const appJson = JSON.parse(require("fs").readFileSync(__dirname + "/../miniprogram/app.json", "utf-8"));
  ok("sh.register", appJson.pages.indexOf("pages/search/search") >= 0);
  const profileJs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/profile/profile.js", "utf-8");
  const profileWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/profile/profile.wxml", "utf-8");
  ok("sh.entry", profileJs.indexOf("goSearch") >= 0 && profileWxml.indexOf('bindtap="goSearch"') >= 0 && profileWxml.indexOf("查找聊天内容") >= 0);
  // 她的状态档接线（v1.408.0）：profile 页 onShow 吃 schedule.herStatus，wxml 状态行置顶「更多信息」
  const schSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/schedule.js", "utf-8");
  ok("hst.wire", profileJs.indexOf('require("../../utils/schedule")') >= 0 && profileJs.indexOf("herStatus: schedule.herStatus(new Date())") >= 0 && profileWxml.indexOf('wx:if="{{herStatus}}"') >= 0 && profileWxml.indexOf("{{herStatus.emoji}} {{herStatus.label}}") >= 0 && profileWxml.indexOf('wx:if="{{herStatus}}"><text class="label">状态</text>') >= 0 && schSrc.indexOf("herStatus: herStatus,") >= 0, "profile 页状态行：require schedule + onShow 刷新 + wxml 顶行 + 导出");
  // 聊天页：onShow 消费 searchJump 定位消息，气泡挂 id 供 scroll-into-view
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("sh.jump-glue", src.indexOf("consumeSearchJump()") >= 0 && (src.indexOf('wx.getStorageSync("searchJump")') >= 0 || src.indexOf('handoffs.take("searchJump")') >= 0) && src.indexOf("scrollInto: id || m.id") >= 0);
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("sh.wxml-id", wxml.indexOf('id="{{item.msg.id}}"') >= 0, "消息气泡挂元素 id，scroll-into-view 可定位");
  // 查找聊天记录「图片」分类（v1.197.0，微信搜索页「全部/图片」tab 同构）：
  // tab 切换免关键词出照片墙（倒序最新在前，表情包不算图片），点图与文字结果走同一跳转通道
  ok("si.tab", page.indexOf('tab: "all"') >= 0 && page.indexOf("onTabTap") >= 0 && page.indexOf('if (tab === "img") this.collectPhotos()') >= 0, "tab 态+图片 tab 立即收集");
  ok("si.collect", page.indexOf(".filter((p) => p.imgPath && !p.sticker)") >= 0 && page.indexOf(".reverse()") >= 0 && page.indexOf('who: m.role === "user" ? "我" : "小雅"') >= 0, "照片墙收账本带图消息（表情包不算图片），倒序最新在前");
  ok("si.jump", page.split("jumpBack(").length - 1 >= 3 && (page.indexOf('wx.setStorageSync("searchJump", { index })') >= 0 || page.indexOf("searchSession.putJump(index)") >= 0), "onResultTap/onPhotoTap 共用 jumpBack，一个 storage 交接通道");
  const searchWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/search/search.wxml", "utf-8");
  ok("si.wxml", searchWxml.indexOf('data-tab="all"') >= 0 && searchWxml.indexOf('data-tab="img"') >= 0 && searchWxml.indexOf("wx:if=\"{{tab === 'all'}}\"") >= 0 && searchWxml.indexOf("photo-grid") >= 0 && searchWxml.indexOf('bindtap="onPhotoTap"') >= 0, "tab 行+互斥两栏+照片墙网格");
  ok("si.focus", searchWxml.indexOf('focus="{{true}}"') >= 0, "v1.219.0 起进入自动聚焦（微信查找聊天记录同款即弹键盘）");
  const searchWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/search/search.wxss", "utf-8");
  ok("si.wxss", searchWxss.indexOf(".tab.on") >= 0 && searchWxss.indexOf("var(--wx-brand)") >= 0 && searchWxss.indexOf("repeat(3, 1fr)") >= 0 && searchWxss.indexOf("aspect-ratio: 1") >= 0, "选中绿短线+三列方图网格");
  // 查找聊天记录「日期」分类（v1.200.0，微信搜索页 全部/图片/日期 三分类齐）：
  // 日子列表免关键词直接出（按自然日分组倒序），点某天走同一 jumpBack 跳回那天第一条
  const tg = require("../miniprogram/utils/timeGroup.js");
  const today0 = new Date(2026, 10, 26, 9, 0, 0).getTime(); // 固定「今天」锚，纯函数可测
  ok("dt.day-fn", tg.dayLabel(today0, today0) === "今天" && tg.dayLabel(today0 - 24 * 3600e3, today0) === "昨天" && tg.dayLabel(new Date(2026, 2, 5).getTime(), today0) === "3月5日" && tg.dayLabel(new Date(2025, 2, 5).getTime(), today0) === "2025年3月5日", "dayLabel 四分支：今天/昨天/今年 M月D日/跨年带年份（与聊天页时间条同措辞）");
  ok("dt.day-key", tg.dayKey(new Date(2026, 10, 26, 23, 59).getTime()) === tg.dayKey(new Date(2026, 10, 26, 0, 1).getTime()) && tg.dayKey(new Date(2026, 10, 27, 0, 0).getTime()) !== tg.dayKey(new Date(2026, 10, 26, 23, 59).getTime()), "dayKey 按本地自然日分组，跨天键不同");
  ok("dt.tab", page.indexOf('if (tab === "date") this.collectDates()') >= 0 && page.indexOf("dayKey, dayLabel") >= 0 && page.indexOf("dates: []") >= 0, "日期 tab 切换即收集，纯函数从 timeGroup 复用");
  ok("dt.collect", page.indexOf("dayKey(m.ts)") >= 0 && page.indexOf("byDay[key].count += 1") >= 0 && page.indexOf("dates.reverse()") >= 0 && page.indexOf("!m.ts") >= 0, "自然日分组计数（首见下标作跳转目标），倒序最新在前，无 ts 不计入");
  ok("dt.jump", page.indexOf("onDateTap") >= 0 && page.indexOf("this.jumpBack(e.currentTarget.dataset.index)") >= 0, "点日子与结果/照片共用同一跳转通道");
  ok("dt.wxml", searchWxml.indexOf('data-tab="date"') >= 0 && searchWxml.indexOf('wx:elif="{{tab === \'img\'}}"') >= 0 && searchWxml.indexOf("date-cell") >= 0 && searchWxml.indexOf('bindtap="onDateTap"') >= 0, "三 tab 互斥栏+日期列表行");
  ok("dt.wxss", searchWxss.indexOf(".date-cell") >= 0 && searchWxss.indexOf(".date-label") >= 0 && searchWxss.indexOf("margin-right: auto") >= 0, "日期行左标签右弱灰条数");
  // 搜索命中词高亮（v1.202.0，微信搜索结果绿色高亮同构）：只亮整词（bigram 碎片不亮），
  // 大小写不敏感，重叠区间合并，找不到/空词整段不亮安全降级
  const hsr = require("../miniprogram/utils/historySearch.js");
  ok("hl.fn-case", JSON.stringify(hsr.highlight("这是AI时代", "ai")) === JSON.stringify([{ t: "这是", hit: false, i: 0 }, { t: "AI", hit: true, i: 1 }, { t: "时代", hit: false, i: 2 }]), "英文大小写不敏感亮中段，首尾段 hit:false 带 i 序号");
  ok("hl.fn-multi", JSON.stringify(hsr.highlight("桂林的桂花", "桂花 桂林")) === JSON.stringify([{ t: "桂林", hit: true, i: 0 }, { t: "的", hit: false, i: 1 }, { t: "桂花", hit: true, i: 2 }]), "多词多处各亮各的");
  ok("hl.fn-merge", hsr.highlight("abc", "ab bc").length === 1 && hsr.highlight("abc", "ab bc")[0].hit === true && hsr.highlight("abc", "ab bc")[0].t === "abc", "重叠命中区间合并成一段（ab+bc 包住 abc）");
  ok("hl.fn-miss", hsr.highlight("没有命中", "桂林").length === 1 && hsr.highlight("没有命中", "桂林")[0].hit === false && hsr.highlight("", "x").length === 1 && hsr.highlight(null, "").length === 1, "找不到/空词/空文整段不亮不炸");
  ok("hl.wxml", searchWxml.indexOf('wx:for-item="seg"') >= 0 && searchWxml.indexOf("{{seg.hit ? 'hl' : ''}}") >= 0 && searchWxml.indexOf("wx:key=\"i\"") >= 0, "snippet 行逐段渲染，命中段挂 hl 类");
  ok("hl.wxss", searchWxss.indexOf(".hl") >= 0 && searchWxss.indexOf("var(--wx-brand)") >= 0, "微信同款绿色高亮");
  // 搜索历史（v1.222.0，微信搜索历史同构）：确认搜索/点中结果才记（逐键不记防中间态），
  // 去重前插上限 10，空关键词回显格子，点词直接再搜，清空二次确认
  const spage = require("fs").readFileSync(__dirname + "/../miniprogram/pages/search/search.js", "utf-8");
  const ssession = require("fs").readFileSync(__dirname + "/../miniprogram/application/searchSession.js", "utf-8");
  ok("st.js", (spage.indexOf("wx.getStorageSync(\"searchHist\")") >= 0 && spage.indexOf("list.unshift(word)") >= 0 && spage.indexOf("list.slice(0, 10)") >= 0 && spage.indexOf(".filter((x) => x !== word)") >= 0) || (spage.indexOf("searchSession.remember(word)") >= 0 && ssession.indexOf("slice(0, MAX_HISTORY)") >= 0 && ssession.indexOf("filter((x) => x !== word)") >= 0), "storage 读写+去重前插+上限 10");
  ok("st.gate", spage.indexOf("onConfirm(e) {") >= 0 && spage.indexOf("onResultTap(e) {") >= 0 && spage.indexOf("this.pushHist(this.data.keyword);") >= 0 && spage.indexOf("if (!word) return;") >= 0, "键盘确认+点中结果两个入账口，空词不记");
  ok("st.wxml", searchWxml.indexOf('bindconfirm="onConfirm"') >= 0 && searchWxml.indexOf("tab === 'all' && !keyword && hist.length") >= 0 && searchWxml.indexOf('bindtap="onHistTap"') >= 0 && searchWxml.indexOf('bindtap="onHistClear"') >= 0 && searchWxml.indexOf("wx:key=\"*this\"") >= 0, "全部 tab 空词才回显，点词再搜/清空挂事件");
  ok("st.clear", spage.indexOf("清空搜索历史") >= 0 && (spage.indexOf("wx.setStorageSync(\"searchHist\", [])") >= 0 || spage.indexOf("searchSession.clearHistory()") >= 0), "modal 二次确认后清 storage 清视图");
  ok("st.wxss", searchWxss.indexOf(".hist-grid") >= 0 && searchWxss.indexOf("flex-wrap: wrap") >= 0 && searchWxss.indexOf(".hist-cell") >= 0 && searchWxss.indexOf("var(--wx-link)") >= 0, "灰胶囊流式格子+清空蓝字");
  // 搜一搜（v1.263.0，微信长按→搜一搜 同构）：纯文字消息长按菜单带「搜一搜」，带词跳搜索页
  // 自动查一发（q 参数进页即查+按确认同款入历史）；纯图/视频/[语音]占位不出词不演
  ok("ss.menu", src.split('pick === "搜一搜"').length - 1 === 2 && src.split("this.searchMsg(m)").length - 1 === 2 && src.split('items.push("搜一搜")').length - 1 === 2, "她/他的长按菜单各挂一个搜一搜，统一 items.push 挂菜单末尾（引用/重新生成/撤回位次不动）");
  ok("ss.glue", src.indexOf('searchMsg(m) {') >= 0 && src.indexOf('"/pages/search/search?q=" + encodeURIComponent(word)') >= 0 && src.indexOf("if (!word) return;") >= 0, "带词跳搜索页，空词不出手");
  ok("ss.q", spage.indexOf("options && options.q") >= 0 && spage.indexOf("decodeURIComponent(options.q).trim()") >= 0 && spage.indexOf("this.pushHist(word)") >= 0, "搜索页收 q 进页即查，入历史与键盘确认同款");
});

// 存储空间（v1.201.0，微信 设置→通用→存储空间 同构）：算各图片资产占用，只给聊天图片清理口
// （清图留字，账本不动，keepSet 空=全删）；气泡图失效灰块占位配套（onImgErr 内存态不落库）
asyncTests.push(async function testStorage() {
  const fmt = require("../miniprogram/utils/cleanup.js");
  ok("st.fmt", fmt.fmtSize(0) === "0 B" && fmt.fmtSize(1023) === "1023 B" && fmt.fmtSize(1024) === "1.0 KB" && fmt.fmtSize(15360) === "15.0 KB" && fmt.fmtSize(2621440) === "2.5 MB", "fmtSize 三档：B / KB 一位小数 / MB 一位小数，零记 0 B");
  const cleanupSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/cleanup.js", "utf-8");
  ok("st.walk", cleanupSrc.indexOf("function walkDir") >= 0 && cleanupSrc.indexOf("recursive: false") >= 0 && cleanupSrc.indexOf("fail: () => resolve({ size: 0, files: 0 })") >= 0, "walkDir 递归 readdir+stat 求占用，目录没建/读不了记零不惊扰");
  const page = require("fs").readFileSync(__dirname + "/../miniprogram/pages/storage/storage.js", "utf-8");
  ok("st.page", page.indexOf("aigf_chat") >= 0 && page.indexOf("aigf_video") >= 0 && page.indexOf("aigf_voice") >= 0 && page.indexOf("aigf_fav") >= 0 && page.indexOf("aigf_sticker") >= 0 && page.indexOf("aigf_chatbg") >= 0 && page.split("clearable: true").length - 1 === 3 && page.indexOf("wx.showModal") >= 0 && page.indexOf("cleanDir(item.dir, new Set())") >= 0 && page.indexOf("onShow()") >= 0, "六目录清单聊天图片+聊天视频+聊天语音可清，二次确认后 keepSet 空=全删，清完重算");
  const storageWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/storage/storage.wxml", "utf-8");
  const storageWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/storage/storage.wxss", "utf-8");
  ok("st.wxml", storageWxml.indexOf("head-total") >= 0 && storageWxml.indexOf("{{item.count}} 个文件") >= 0 && storageWxml.indexOf('wx:if="{{item.clearable}}"') >= 0 && storageWxml.indexOf('bindtap="onClearTap"') >= 0, "总占用卡+行条数+清理入口仅可清行出现");
  ok("st.wxss", storageWxss.indexOf(".head-total") >= 0 && storageWxss.indexOf(".cell-clear") >= 0 && storageWxss.indexOf("var(--wx-brand)") >= 0, "微信同款灰底总卡+绿色清理按钮");
  const appJson = JSON.parse(require("fs").readFileSync(__dirname + "/../miniprogram/app.json", "utf-8"));
  const settingsJs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  const settingsWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxml", "utf-8");
  ok("st.entry", appJson.pages.indexOf("pages/storage/storage") >= 0 && settingsJs.indexOf('"/pages/storage/storage"') >= 0 && settingsWxml.indexOf('bindtap="goStorage"') >= 0 && settingsWxml.indexOf("清理空间") >= 0, "app.json 注册+设置页「清理空间」入口");
  const chatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const chatWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const chatWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("st.img-fail", chatSrc.indexOf("onImgErr") >= 0 && chatSrc.indexOf('.msg.imgFail"]: true') >= 0 && chatWxml.indexOf('binderror="onImgErr"') >= 0 && chatWxml.indexOf('wx:if="{{item.msg.imgFail}}"') >= 0 && chatWxml.indexOf("图片已清理") >= 0 && chatWxss.indexOf(".img-fail") >= 0, "图挂了 onImgErr 内存态灰块占位（不落库，重进再报错再占位），wxml 灰块/正常图互斥");
});

// 视频消息（v1.203.0 首立，v1.215.0 起并入相册混选分流）：persistChatVideo 拷独立目录 /aigf_video，
// 模型侧 [视频] 占位同表情包语义，气泡内嵌 video 组件回放；占位不进搜索/记忆检索，
// 清空记录与清空间都管视频文件；长按菜单收窄引用/撤回，撤回无「重新编辑」
asyncTests.push(async function testVideo() {
  const chatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const composer = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");
  const lifecycle = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatLifecycle.js", "utf-8");
  const chatWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const chatWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("vd.dir", (chatSrc.indexOf("VIDEO_DIR = wx.env.USER_DATA_PATH") >= 0 || chatSrc.indexOf('VIDEO_DIR = files.root() + "/aigf_video"') >= 0) && chatSrc.indexOf("独立于 /aigf_chat") >= 0, "视频独立目录（混进聊天图目录会被清账本 keepSet 当孤儿删）");
  const vdFn = chatSrc.slice(chatSrc.indexOf("sendPhoto(sourceType) {"), chatSrc.indexOf("  persistChatPhoto(src)"));
  ok("vd.send", vdFn.indexOf('mediaType: ["image", "video"]') >= 0 && vdFn.indexOf("maxDuration: 60") >= 0 && (vdFn.indexOf('videoPath: p.path, content: "[视频]"') >= 0 || (vdFn.indexOf("messageComposer.userMedia") >= 0 && composer.indexOf("function userMedia") >= 0)) && vdFn.indexOf('title: "没存下来"') >= 0, "v1.215.0 起视频走相册混选分流（mediaType 混合 maxDuration 60），落库 [视频] 占位，没存下来 toast");
  ok("vd.glue", vdFn.indexOf("if (this.data.streaming || !this.checkApiKey()) return;") >= 0 && vdFn.indexOf("this.mood = chatFlow.photoShare().mood; // 给她看照片/视频=分享，正向互动") >= 0 && vdFn.indexOf("this.requestAi(messages);") >= 0 && chatSrc.indexOf('VIDEO_DIR + "/v" + Date.now() + ".mp4"') >= 0, "流式守卫+分享情绪+落盘管线与发图同构");
  ok("vd.wxml", chatWxml.indexOf('bindtap="sendVideo"') < 0 && chatWxml.indexOf("item.msg.videoPath && !item.msg.recalled") >= 0 && chatWxml.indexOf('object-fit="cover"') >= 0 && chatWxml.indexOf("item.msg.content && !item.msg.voicePath && !item.msg.videoPath") >= 0 && chatWxml.indexOf("视频已清理") >= 0, "视频格已并入相册（v1.215.0），video 组件与灰块互斥+[视频]占位不重复渲染；v1.410.0 起语音同链排除（语音正文收进长按转文字）");
  ok("vd.wxss", chatWxss.indexOf(".chat-video") >= 0 && chatWxss.indexOf("height: 240rpx") >= 0 && chatWxml.indexOf("item.msg.imgPath || item.msg.videoPath ? 'img-bubble'") >= 0, "16:9 同宽播放器，无底色纯圆角气泡");
  ok("vd.search", require("fs").readFileSync(__dirname + "/../miniprogram/utils/historySearch.js", "utf-8").indexOf("if (m.videoPath) continue;") >= 0, "[视频] 占位不进文字搜索与她的记忆检索");
  const settingsSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  const storageSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/storage/storage.js", "utf-8");
  ok("vd.clean", (settingsSrc.indexOf('cleanDir(wx.env.USER_DATA_PATH + "/aigf_video", new Set())') >= 0 || settingsSrc.indexOf('cleanDir(files.root() + "/aigf_video", new Set())') >= 0) && chatSrc.indexOf("history.filter((m) => m.videoPath).map((m) => m.videoPath)") >= 0 && storageSrc.indexOf('key: "video", name: "聊天视频"') >= 0, "清空记录同清视频+onLoad 孤儿回收+存储页可清行");
  ok("vd.recall", chatSrc.indexOf("} else if (m.voicePath) {") >= 0 && chatSrc.indexOf('const editBack = m.videoPath || m.voicePath ? "" : m.content || "";') >= 0 && chatSrc.indexOf('m.videoPath = "";') >= 0, "长按菜单收窄引用/撤回，撤回清 videoPath 且无「重新编辑」");
});

asyncTests.push(async function testEmoji() {
  // v1.205.0 经典表情面板（微信输入栏笑脸同构）：emoji 网格+最近使用，点选插入输入栏
  const store = require("../miniprogram/utils/store");
  // store 层真行为：去重前插留最新 + 上限 24 + 非法入参不动清单
  store.saveRecentEmoji("😀");
  store.saveRecentEmoji("😍");
  store.saveRecentEmoji("😀");
  ok("em.store", JSON.stringify(store.loadRecentEmojis()) === JSON.stringify(["😀", "😍"]), "点过的去重前插，重复点回到最前");
  for (let i = 0; i < 30; i += 1) store.saveRecentEmoji("e" + i);
  const rec = store.loadRecentEmojis();
  ok("em.cap", rec.length === 24 && rec[0] === "e29" && rec[23] === "e6", "上限 24 截尾留最新");
  store.saveRecentEmoji("");
  ok("em.empty", store.loadRecentEmojis().length === 24 && store.loadRecentEmojis()[0] === "e29", "空串不进清单");
  // 聊天页：点选插入输入栏+记最近使用，面板开时刷新清单
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("em.js", src.indexOf("toggleSmile()") >= 0 && src.indexOf("recentEmojis: store.loadRecentEmojis()") >= 0 && src.indexOf("inputText: this.data.inputText + emoji") >= 0 && src.indexOf("store.saveRecentEmoji(emoji)") >= 0, "点选插入输入栏并记最近使用，面板打开刷新清单");
  const smileFn = src.slice(src.indexOf("toggleSmile()"), src.indexOf("onEmojiTap"));
  ok("em.mutex", src.slice(src.indexOf("togglePlus()"), src.indexOf("onPlusPhoto")).indexOf("smileOpen: false") >= 0 && src.slice(src.indexOf("toggleSticker()"), src.indexOf("addSticker()")).indexOf("smileOpen: false") >= 0 && smileFn.indexOf("plusOpen: false") >= 0 && smileFn.indexOf("stickerOpen: false") >= 0, "与 ⊕/表情包面板三方互斥");
  ok("em.list", src.indexOf('const { EMOJI_GROUPS, EMOJIS } = require("../../utils/emoji");') >= 0 && src.indexOf('emojis: EMOJIS,') >= 0, "emoji 全量清单进 data（v1.233.0 起由 utils/emoji.js 分组拼接供给）");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("em.wxml", wxml.indexOf('class="smile-btn" bindtap="toggleSmile"') >= 0 && wxml.indexOf('wx:if="{{smileOpen}}" class="plus-mask"') >= 0 && wxml.indexOf("emoji-grid recent") >= 0 && wxml.indexOf('data-emoji="{{item}}" bindtap="onEmojiTap"') >= 0 && wxml.indexOf("最近使用") >= 0, "输入栏笑脸按钮+最近使用/全量双区网格");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("em.wxss", wxss.indexOf(".smile-btn::before") >= 0 && wxss.indexOf("box-shadow") >= 0 && wxss.indexOf(".smile-btn::after") >= 0 && wxss.indexOf("repeat(8, 1fr)") >= 0 && wxss.indexOf(".emoji-cell") >= 0, "线稿笑脸 CSS 画（眼睛 box-shadow+嘴弧）+8 列网格");
});

asyncTests.push(async function testVoice() {
  // v1.206.0 语音消息（微信按住说话同构）：录音→SiliconFlow ASR 转写→她听到文字，气泡可回放
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const composer = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");
  const lifecycle = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatLifecycle.js", "utf-8");
  ok("vo.dir", (src.indexOf("VOICE_DIR = wx.env.USER_DATA_PATH") >= 0 || src.indexOf('VOICE_DIR = files.root() + "/aigf_voice"') >= 0) && src.indexOf("/aigf_voice") >= 0, "录音拷独立目录（temp 路径会失效，独立于 /aigf_chat 同视频理由）");
  ok("vo.rec", src.indexOf("duration: 60000") >= 0 && src.indexOf('format: "mp3"') >= 0 && src.indexOf("onTalkStart(e)") >= 0 && src.indexOf("onTalkCancel()") >= 0 && src.indexOf("_voiceCancel") >= 0, "按住开录 60s 上限 mp3，touchcancel/取消区松手取消不发送（v1.214.0 起起点 Y 随 touchstart 记）");
  const asrFn = src.slice(src.indexOf("sendVoice(tempPath"), src.indexOf("commitVoice(tempPath, durationMs, text) {"));
  ok("vo.asr", asrFn.indexOf("api.siliconflow.cn/v1/audio/transcriptions") >= 0 && asrFn.indexOf("FunAudioLLM/SenseVoiceSmall") >= 0 && asrFn.indexOf('"Bearer " + key') >= 0 && asrFn.indexOf('finish("")') >= 0, "SiliconFlow ASR 转写（与语义检索共用 siliconKey），失败/无 key 空文案降级");
  const pushFn = src.slice(src.indexOf("pushVoice(dest"), src.indexOf("playVoice(e)"));
  ok("vo.glue", (pushFn.indexOf('content: text || "[语音]"') >= 0 && pushFn.indexOf("voicePath: dest") >= 0 || (pushFn.indexOf("messageComposer.voice") >= 0 && composer.indexOf("function voice") >= 0)) && (pushFn.indexOf("chatFlow.onUserText(userMsg.content)") >= 0 || (pushFn.indexOf("chatLifecycle.applyUserTurn") >= 0 && lifecycle.indexOf("chatFlow.onUserText") >= 0)) && pushFn.indexOf("this.requestAi(messages);") >= 0, "转写落库进上下文（她听到文字），空转写 [语音] 占位同表情包语义；城市变迁轻锚经 onUserText 返回值带走（v1.312.0）");
  ok("vo.guard", src.indexOf("if (this.unloaded || !this.checkApiKey()) return;") >= 0 && src.indexOf('"语音没存下来"') >= 0 && src.indexOf('"没录上，再试一次"') >= 0, "退出守卫+落盘失败/没录上 toast");
  ok("vo.menu", src.indexOf('if (m.content && m.content !== "[语音]") items = ["复制"];') >= 0 && src.indexOf('const editBack = m.videoPath || m.voicePath ? "" : m.content || "";') >= 0 && src.indexOf('m.voicePath = "";') >= 0, "语音菜单收窄（收藏不拷录音），撤回清 voicePath 无重新编辑");
  ok("vo.play", src.indexOf("createInnerAudioContext") >= 0 && src.indexOf('playingVoice: ""') >= 0 && src.indexOf('"语音已清理"') >= 0, "回放单例+播放态切换，被清 onError 提示同视频灰块语义");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("vo.wxml", wxml.indexOf('class="voice-btn {{voiceMode') >= 0 && wxml.indexOf("hold-talk") >= 0 && wxml.indexOf("按住 说话") >= 0 && wxml.indexOf('catchtap="playVoice"') >= 0 && wxml.indexOf("voiceSec") >= 0, "话筒切换+按住说话按钮+气泡回放 chip（时长 N″）");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("vo.wxss", wxss.indexOf(".voice-btn::before") >= 0 && wxss.indexOf(".hold-talk") >= 0 && wxss.indexOf(".voice-chip") >= 0 && wxss.indexOf(".smile-btn {\n  margin-left: 16rpx;") >= 0, "线稿话筒 CSS 画+按住态+笑脸挪右（微信输入栏同款排布）");
  const settingsSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  const storageSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/storage/storage.js", "utf-8");
  ok("vo.clean", (settingsSrc.indexOf('cleanDir(wx.env.USER_DATA_PATH + "/aigf_voice", new Set())') >= 0 || settingsSrc.indexOf('cleanDir(files.root() + "/aigf_voice", new Set())') >= 0) && src.indexOf("history.filter((m) => m.voicePath).map((m) => m.voicePath)") >= 0 && storageSrc.indexOf('key: "voice", name: "聊天语音"') >= 0, "清空记录同清语音+onLoad 孤儿回收+存储页可清行");
});

asyncTests.push(async function testVoiceTranscribing() {
  // v1.218.0 语音转写等待反馈：松手到落库的转写空窗亮「正在听…」，完成/失败/退出统一收
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");

  ok("vg.loading", src.indexOf('wx.showLoading({ title: "正在听…", mask: false })') >= 0 && src.indexOf("wx.hideLoading();") >= 0, "配了 siliconKey 才亮等待态，finish 统一收（成功/失败同一出口）");
  ok("vg.degrade", src.indexOf('if (!key) {\n      this.commitVoice(tempPath, durationMs, "");') >= 0, "没配 key 无空窗直接落库（不闪 loading）");
});

asyncTests.push(async function testAiVoice() {
  // v1.207.0 她的语音（SillyTavern TTS 扩展同构）：回复文字转 CosyVoice2 语音挂她方气泡，开关默认关
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const src = read("pages/chat/chat.js");
  const wxml = read("pages/chat/chat.wxml");
  const ttsSrc = read("utils/tts.js");
  const storeSrc = read("utils/store.js");
  const settingsSrc = read("pages/settings/settings.js");
  const setWxml = read("pages/settings/settings.wxml");

  ok("ts.tts", ttsSrc.indexOf("api.siliconflow.cn/v1/audio/speech") >= 0 && ttsSrc.indexOf("CosyVoice2-0.5B") >= 0 && ttsSrc.indexOf('responseType: "arraybuffer"') >= 0 && ttsSrc.indexOf("resolve(null)") >= 0, "SiliconFlow TTS（CosyVoice2 固定女声）arraybuffer 拿 mp3，失败/非 200 resolve(null) 静默降级");
  ok("ts.store", storeSrc.indexOf('AI_VOICE_KEY = "aigf_ai_voice"') >= 0 && storeSrc.indexOf("loadAiVoice, saveAiVoice") >= 0 && storeSrc.indexOf("on === true") >= 0, "开关存布尔（读回 === true 防呆），导出成对");
  ok("ts.glue", src.indexOf("this.maybeSpeak(aiMsg, finalText)") >= 0 && src.indexOf("tts.synthesize(text") >= 0 && src.indexOf("if (!text || !store.loadAiVoice() || this.unloaded) return;") >= 0 && src.indexOf('VOICE_DIR + "/v" + Date.now() + ".mp3"') >= 0 && src.indexOf("this.setMessages(this.messages); // 整条重装") >= 0 && src.indexOf("store.saveHistory(this.messages)") >= 0, "finish 成功分支接 maybeSpeak，落 VOICE_DIR（与他共目录）挂气泡后整条重装回存账本（v1.405.0 起带 voicePath 的消息必是完整一条不切片）");
  ok("ts.silent", src.indexOf("if (!buf || this.unloaded || this._renderIndex[m.id] === undefined) return;") >= 0 && src.indexOf("text.length / 4") >= 0, "TTS 失败/退出/清空守卫静默不 toast（纯文字照常在），时长按字数粗估");
  ok("ts.wxml", wxml.indexOf('wx:if="{{item.msg.voicePath}}" class="voice-chip {{playingVoice === item.msg.id ? \'playing\' : \'\'}}"') >= 0, "她方气泡语音条 chip（与他侧共用样式与 playVoice 回放，v1.217.0 起挂播放波纹态）");
  ok("ts.set", settingsSrc.indexOf("onAiVoice()") >= 0 && settingsSrc.indexOf("store.saveAiVoice(!store.loadAiVoice())") >= 0 && setWxml.indexOf("她发语音") >= 0 && setWxml.indexOf('bindtap="onAiVoice"') >= 0, "设置页开关行点击翻转即存");
});

asyncTests.push(async function testVoiceWave() {
  // v1.217.0 语音播放波纹（微信播放语音同构）：播放中 chip 转品牌淡底+三根错相跳动条
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("vw.chip", (wxml.match(/voice-chip \{\{playingVoice === item\.msg\.id \? 'playing' : ''\}\}/g) || []).length === 2, "他/她两侧 chip 都挂播放态类名");
  ok("vw.wave", (wxml.match(/class="voice-wave"><view\/><view\/><view\/><\/view>/g) || []).length === 2, "播放中才渲染三根波纹条（wx:if 挂 playingVoice）");
  ok("vw.wxss", wxss.indexOf(".voice-chip.playing") >= 0 && wxss.indexOf(".voice-wave") >= 0 && wxss.indexOf("@keyframes voice-bar") >= 0 && wxss.indexOf("scaleY(0.35)") >= 0, "品牌淡底+错相 delay 三条+底部缩放 keyframes");
  ok("vw.text", wxml.indexOf('playingVoice === item.msg.id ? "停止" : "播放"') >= 0, "播放中波纹替符号位，文字简化 停止/播放");
  // v1.221.0 语音条随时长变宽（微信语音气泡同构）：两侧 chip 挂 min-width 内联（72+秒*6，320rpx 封顶），内容居中
  ok("vw2.width", (wxml.match(/style="\{\{'min-width:' \+ \(72 \+ item\.msg\.voiceSec \* 6 > 320 \? 320 : 72 \+ item\.msg\.voiceSec \* 6\) \+ 'rpx'(\s*\+ \(playingVoice === item\.msg\.id \? '; --vp:' \+ voiceProg \+ '%' : ''\))?\}\}"/g) || []).length === 2, "两侧 chip 同一映射，纯表达式零新增状态（v1.248.0 起表达式尾部可带播放进度 --vp 后缀）");
  ok("vw2.center", wxss.indexOf("justify-content: center") >= 0 && wxss.indexOf("box-sizing: border-box") >= 0 && wxss.indexOf("v1.221.0 长短语音条宽不同") >= 0, "chip 内容居中贴微信同款");
});

asyncTests.push(async function testEarpiece() {
  // v1.227.0 听筒播放语音（微信 设置→聊天→使用听筒播放语音 同构）：开关存布尔，回放前即时生效
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const storeSrc = read("utils/store.js");
  const src = read("pages/chat/chat.js");
  const setJs = read("pages/settings/settings.js");
  const setWxml = read("pages/settings/settings.wxml");

  ok("ep.store", storeSrc.indexOf('EARPIECE_KEY = "aigf_earpiece"') >= 0 && storeSrc.indexOf("loadEarpiece, saveEarpiece") >= 0 && storeSrc.indexOf("return on === true") >= 0, "开关存布尔（读回 === true 防呆），导出成对");
  ok("ep.play", src.indexOf("wx.setInnerAudioOption({ speakerOn: !store.loadEarpiece(), fail() {} });") >= 0 && src.indexOf("wx.setInnerAudioOption") < src.indexOf("this.audio.play()"), "回放前按档设 speakerOn（开着=听筒 speakerOn:false），两侧语音同管，即时生效");
  ok("ep.set", setJs.indexOf("onEarpiece()") >= 0 && setJs.indexOf("store.saveEarpiece(!store.loadEarpiece())") >= 0 && setJs.indexOf("earpieceOn: false,") >= 0 && setJs.indexOf("earpieceOn: store.loadEarpiece(),") >= 0, "设置页开关行点击翻转即存，data+onShow 双向挂态");
  ok("ep.wxml", setWxml.indexOf("听筒播放语音") >= 0 && setWxml.indexOf('bindtap="onEarpiece"') >= 0 && setWxml.indexOf("earpieceOn ?") >= 0, "设置页行文案随开关翻转（像打电话/走扬声器）");
});

asyncTests.push(async function testVoiceFast() {
  // v1.228.0 语音 2 倍速+长按语音条菜单（微信长按语音条 同构）：速率全局记忆，菜单速率+听筒双项
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const storeSrc = read("utils/store.js");
  const src = read("pages/chat/chat.js");
  const wxml = read("pages/chat/chat.wxml");

  ok("vf.store", storeSrc.indexOf('VOICE_FAST_KEY = "aigf_voice_fast"') >= 0 && storeSrc.indexOf("loadVoiceFast, saveVoiceFast") >= 0, "速率开关存布尔 storage，导出成对");
  ok("vf.play", src.indexOf("this.audio.playbackRate = store.loadVoiceFast() ? 2 : 1;") >= 0 && src.indexOf("playbackRate") < src.indexOf("this.audio.play();"), "每次回放前按全局档设 playbackRate（2/1），速率随档生效");
  ok("vf.menu", src.indexOf("onVoiceRate(e)") >= 0 && src.indexOf('fast ? "恢复正常速度" : "2倍速播放"') >= 0 && src.indexOf('ear ? "用扬声器播放" : "用听筒播放"') >= 0 && src.indexOf("store.saveVoiceFast(!fast)") >= 0, "长按语音条 action sheet（速率项+听筒反项）动态文案，切档即存；v1.410.0 起收事件参按条定位（转文字项按内容在没在插首项）");
  ok("vf.live", src.indexOf("if (this.audio) this.audio.playbackRate = on ? 2 : 1;") >= 0 && src.indexOf("wx.setInnerAudioOption({ speakerOn: !on, fail() {} });") >= 0, "回放中切换立即生效（热改速率/重设听筒）不重播");
  ok("vf.wxml", (wxml.match(/catchtap="playVoice" catchlongpress="onVoiceRate"/g) || []).length === 2, "两侧语音条挂长按（catch 阻断冒泡不触气泡菜单），点按回放照旧");
});

asyncTests.push(async function testDraft() {
  // v1.229.0 输入草稿（微信会话草稿 同构）：逐键入账，重进恢复，发送/清空连清
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const storeSrc = read("utils/store.js");
  const src = read("pages/chat/chat.js");
  const setJs = read("pages/settings/settings.js");

  ok("dg.store", storeSrc.indexOf('DRAFT_KEY = "aigf_draft"') >= 0 && storeSrc.indexOf("loadDraft, saveDraft, clearDraft") >= 0 && storeSrc.indexOf('typeof v === "string" ? v : ""') >= 0, "草稿存原文（读回字符串防呆），导出成对");
  ok("dg.input", src.indexOf("store.saveDraft(e.detail.value);") >= 0 && src.indexOf("if (!this.data.inputText) {") >= 0 && src.indexOf("const draft = store.loadDraft();") >= 0, "onInput 逐键入账，onShow 输入框空才回填（不覆盖正在打的字）");
  ok("dg.clear", src.indexOf('this.setData({ inputText: "", quote: "" });\n    this._inputText = "";') >= 0 && src.indexOf("store.clearDraft();") >= 0 && src.indexOf("store.saveDraft(m.editBack);") >= 0, "发出即清草稿（镜像同步），撤回编辑填回输入栏同步入账");
  ok("dg.wipe", setJs.indexOf("store.clearHistory();\n          store.clearDraft();") >= 0, "清空聊天记录连草稿一起清（微信同款）");
});

asyncTests.push(async function testDarkMode() {
  // v1.230.0 深色补全（微信 设置→深色模式 同构）：聊天页散点硬编码色随主题收口
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const wxss = read("pages/chat/chat.wxss");
  const appWxss = read("app.wxss");
  const appJson = read("app.json");

  ok("dk.base", appJson.indexOf('"darkmode": true') >= 0 && appWxss.indexOf("--wx-bg: #111111;") >= 0 && appWxss.indexOf("--wx-bubble-me: #3eb575;") >= 0 && appWxss.indexOf("prefers-color-scheme: dark") >= 0, "骨架同构：darkmode 声明+token 双色（暗底 #111/深绿气泡 #3eb575）");
  ok("dk.dark", wxss.indexOf(".user-bubble {\n    color: rgba(255, 255, 255, 0.9);") >= 0 && wxss.indexOf(".quote-chip {\n    background: rgba(255, 255, 255, 0.08);") >= 0 && wxss.indexOf(".voice-chip {\n    background: rgba(255, 255, 255, 0.1);") >= 0 && wxss.indexOf(".react-tag {\n    background: var(--wx-card);") >= 0, "dark 块补齐四处：自己气泡白字/引用块/语音条反白底/贴纸深卡底");
  ok("dk.token", wxss.indexOf(".loc-name {\n  color: var(--wx-link);") >= 0 && wxss.indexOf("#576b95") < 0, "位置卡蓝字换链接 token（暗色 #7d90a9 自适），聊天页不再硬编码 #576b95");
  // v1.253.0 设置页深色收口（v1.234.0 状态面板的暗色补全）：浮层面板硬编码亮色随主题收，
  // 页面主体 --wx-* 变量已自动跟随；遮罩半透明黑天然双色不收
  const setWxss = read("pages/settings/settings.wxss");
  ok("dk.settings", setWxss.indexOf("@media (prefers-color-scheme: dark)") >= 0 && setWxss.indexOf(".status-panel {\n    background: var(--wx-panel, #1f1f1f);") >= 0 && setWxss.indexOf(".status-cell {\n    background: rgba(255, 255, 255, 0.08);") >= 0 && setWxss.indexOf(".status-clear {\n    border-color: rgba(255, 255, 255, 0.16);") >= 0, "设置页状态浮层面板深色收口：面板底走 --wx-panel token、标题与cell反白字/半透明白cell底/清除按钮边字/hint 暗灰全随主题");
});

asyncTests.push(async function testHaptic() {
  // v1.231.0 触感反馈（微信长按菜单弹出同款轻震动）：六个触感口全挂 vibrateShort light
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const count = (src.match(/wx\.vibrateShort\(\{ type: "light", fail\(\) \{\} \}\);/g) || []).length;

  ok("hp.count", count === 11, "十一口同款轻震动（两侧长按菜单/语音条/贴纸长按/多选勾选/拍一拍/回应浮条/点文件卡/设提醒选定/到点出提醒行/点链接卡）");
  ok("hp.menu", src.indexOf('onUserMsgLongPress(e) {\n    wx.vibrateShort({ type: "light", fail() {} });') >= 0 && src.indexOf('onAiMsgLongPress(e) {\n    wx.vibrateShort({ type: "light", fail() {} });') >= 0, "两个长按菜单入口先震后判守卫（弹出必有触感）");
  ok("hp.tap", src.indexOf("toggleSel(e) {\n    if (!this.data.multiOpen) return;") >= 0 && src.indexOf('wx.vibrateShort({ type: "light", fail() {} }); // 勾选切换触感（v1.231.0，微信多选同款）') >= 0 && src.indexOf('wx.vibrateShort({ type: "light", fail() {} }); // 拍一拍触感（v1.231.0，微信拍一拍同款）') >= 0, "勾选与拍一拍在守卫后触发（无效操作不震动）");
});

asyncTests.push(async function testRedPacket() {
  // v1.232.0 心意红包（微信 ⊕→红包 同构）：面板收金额留言，橙卡落库，延时领取，上下文注入领取态
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const wxml = read("pages/chat/chat.wxml");
  const src = read("pages/chat/chat.js");
  const composer = read("application/messageComposer.js");
  const payload = read("utils/chatPayload.js");

  ok("rd.cell", wxml.indexOf('bindtap="onPlusRed"') >= 0 && wxml.indexOf("class=\"plus-icon-svg\"") >= 0, "⊕ 第五格红包入口（v1.429.7 图标锚随去 emoji 口径反转）");
  ok("rd.panel", wxml.indexOf('bindinput="onRedAmount"') >= 0 && wxml.indexOf('bindinput="onRedNote"') >= 0 && wxml.indexOf('bindtap="onRedSend"') >= 0, "红包面板：金额+留言+塞钱进红包");
  ok("rd.send", (src.indexOf('if (!(amt > 0) || amt > 888)') >= 0 && src.indexOf('red: { amount: Math.round(amt * 100) / 100, note: note, state: "sent" }') >= 0 && src.indexOf('content: "[红包]"') >= 0) || (src.indexOf("messageComposer.redPacket") >= 0 && composer.indexOf("function redPacket") >= 0 && composer.indexOf('content: "[红包]"') >= 0), "发送校验 0-888 + red 结构落库 + content 文字承载（载荷/搜索零改）");
  ok("rd.got", src.indexOf('msg.red.state !== "sent") return;') >= 0 && src.indexOf('msg.red.state = "got";') >= 0 && src.indexOf("receiveRed(mid)") >= 0 && src.indexOf("if (this.unloaded) return;") >= 0, "延时 2-5s 领取翻转 state（unloaded 守卫），只改卡零打扰");
  ok("rd.payload", payload.indexOf('if (m.red && m.red.state === "got")') >= 0 && payload.indexOf("〔她已领取了这个红包〕") >= 0, "领取态拼进上下文——下一轮她知道红包收了");
  ok("rd.card", wxml.indexOf('class="red-card"') >= 0 && wxml.indexOf("小雅已领取") >= 0 && wxml.indexOf("!item.msg.red && !item.msg.type && !item.msg.transfer}}") >= 0, "橙卡渲染状态字 + 文字分支排除红包/骰拳 type/转账 防重复出");
  ok("rd.wxss", read("pages/chat/chat.wxss").indexOf(".red-card {") >= 0 && read("pages/chat/chat.wxss").indexOf("background: #f0a23c;") >= 0, "红包橙 #f0a23c 卡与主按钮样式");
});

asyncTests.push(async function testEmojiGroups() {
  // v1.233.0 表情面板分类 tab（微信表情面板同构）：六分组建组，底部 tab 条切换网格
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const groups = require(__dirname + "/../miniprogram/utils/emoji.js").EMOJI_GROUPS;
  const all = groups.reduce((a, g) => a.concat(g.emojis), []);
  const wxml = read("pages/chat/chat.wxml");
  const src = read("pages/chat/chat.js");

  ok("ec.data", groups.length === 6 && groups.every((g) => g.key && g.label && g.emojis.length >= 7), "六分组建组（smile/hand/animal/food/heart/symbol），每组非空");
  ok("ec.unique", new Set(all).size === all.length && src.indexOf('const { EMOJI_GROUPS, EMOJIS } = require("../../utils/emoji");') >= 0 && src.indexOf("const EMOJIS = [") < 0, "全量池由分组拼接去重，chat.js 不再自带平铺数组");
  ok("ec.tab", wxml.indexOf('wx:for="{{emojiGroups[emojiTab].emojis}}"') >= 0 && wxml.indexOf('data-tab="{{gi}}" bindtap="onEmojiTab"') >= 0 && wxml.indexOf("emojiTab === gi ? 'on'") >= 0, "分组网格 + 底部 tab 条（激活品牌淡底）");
  ok("ec.js", src.indexOf("onEmojiTab(e) {") >= 0 && src.indexOf("emojiTab: 0,") >= 0 && src.indexOf("emojiGroups: EMOJI_GROUPS,") >= 0, "tab 切换守卫（越界不换）+ data 初始挂态");
  ok("ec.wxss", read("pages/chat/chat.wxss").indexOf(".emoji-tabs {") >= 0 && read("pages/chat/chat.wxss").indexOf(".emoji-tab.on {") >= 0, "tab 条样式落位");
  ok("ec.react", wxml.indexOf('wx:for="{{emojis}}"') >= 0, "贴表情面板仍用全量平铺（语义不变）");
});

asyncTests.push(async function testMyStatus() {
  // v1.234.0 我的状态（微信 我→状态 同构）：预设面板点选即存，24h 惰性过期，每轮注入她的上下文
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const storeSrc = read("utils/store.js");
  const chatSrc = read("pages/chat/chat.js");
  const setJs = read("pages/settings/settings.js");
  const setWxml = read("pages/settings/settings.wxml");
  const setWxss = read("pages/settings/settings.wxss");

  ok("wxs.store", storeSrc.indexOf('const MY_STATUS_KEY = "aigf_mystatus";') >= 0 && storeSrc.indexOf("Date.now() - raw.ts > 24 * 60 * 60 * 1000") >= 0 && storeSrc.indexOf("loadMyStatus, saveMyStatus,") >= 0, "状态存取成对导出：24h 惰性过期 + saveMyStatus(null) 清除");
  ok("wxs.inject", chatSrc.indexOf("const myStatus = store.loadMyStatus();") >= 0 && chatSrc.indexOf("〔他现在的状态是 ") >= 0, "每轮 extra 拼接状态注入——她下一轮就知道你现在什么情况");
  ok("wxs.preset", /const STATUS_PRESETS = \[[\s\S]{300,}\];/.test(setJs) && setJs.indexOf("{ emoji: \"💼\", label: \"忙碌\" }") >= 0, "14 个预设 emoji+文案 4 列网格");
  ok("wxs.wxml", setWxml.indexOf('bindtap="onStatusOpen"') >= 0 && setWxml.indexOf('data-emoji="{{item.emoji}}"') >= 0 && setWxml.indexOf('bindtap="onStatusClear"') >= 0, "状态行 + 预设面板（点选即存/底部清除）");
  ok("wxs.js", setJs.indexOf("onStatusPick(e) {") >= 0 && setJs.indexOf("onStatusClose() {") >= 0 && setJs.indexOf("myStatus: store.loadMyStatus(),") >= 0, "面板 handler 与 onShow 双向挂态");
  ok("wxs.wxss", setWxss.indexOf(".status-panel.open {") >= 0 && setWxss.indexOf("background: var(--wx-brand);") >= 0, "半屏面板样式落位（激活走品牌色）");
});

asyncTests.push(async function testQuoteJump() {
  // v1.208.0 点引用块跳原文（微信同构）：quoteId 随引用落库，点击滚回原文外圈闪一下
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const src = read("pages/chat/chat.js");
  const session = read("application/chatSession.js");
  const wxml = read("pages/chat/chat.wxml");
  const wxss = read("pages/chat/chat.wxss");

  ok("qj.link", ((src.indexOf("this._quotePendingId = m.id;") >= 0 && src.indexOf("userMsg.quoteId = this._quotePendingId") >= 0) || (src.indexOf("quoteId: this._quotePendingId") >= 0 && session.indexOf("message.quoteId = o.quoteId") >= 0)) && src.indexOf('this._quotePendingId = "";') >= 0, "setQuote 记原消息 id，发送落库 quoteId，取消/清空/发送后同步清");
  ok("qj.jump", src.indexOf("onQuoteJump(e)") >= 0 && src.indexOf("if (!id || this.data.streaming || this.unloaded) return;") >= 0 && src.indexOf("if (idx < 0) return;") >= 0 && src.indexOf("this.revealIndex(idx) || id") >= 0, "点击滚回原文（关跟随同搜索跳转语义），流式/退出/找不到守卫");
  ok("qj.flash", src.indexOf("flashMessage(id)") >= 0 && src.indexOf("_flashTimer") >= 0 && src.indexOf("1200") >= 0, "外圈闪光 1.2s 自退，连点重置计时器");
  ok("qj.wxml", wxml.indexOf('data-id="{{item.msg.quoteId}}" bindtap="onQuoteJump"') >= 0 && (wxml.match(/flashId === item.msg.id \? 'flash' : ''/g) || []).length === 2, "quote-chip 挂跳转，user/ai 两气泡都接 flash 态");
  ok("qj.wxss", wxss.indexOf(".bubble.flash") >= 0 && wxss.indexOf("@keyframes bubble-flash") >= 0 && wxss.indexOf("rgba(7, 193, 96") >= 0, "品牌浅光 keyframes（v1.428.0 微信化转品牌绿，不动背景色两种气泡通用）");
});

asyncTests.push(async function testPreviewSwipe() {
  // v1.209.0 点图连滑（微信同构）：previewImage 收整段会话照片，点一张可左右滑到前后图
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");

  ok("pj.multi", src.indexOf("onPreviewImg(e)") >= 0 && src.indexOf("m.imgPath && !m.recalled && !m.imgFail") >= 0 && src.indexOf(".map((m) => m.imgPath)") >= 0, "预览列表收全账本照片（撤回/已清理不进），current 指到点的这张");
  ok("pj.fallback", src.indexOf("urls: urls.length ? urls : [path]") >= 0 && src.indexOf('wx.previewImage({ urls') >= 0, "空列表兜底只看本张，仍走 previewImage");
});

asyncTests.push(async function testPagedRender() {
  // v1.210.0 聊天记录分页渲染（微信翻聊天记录同构）：首屏只装配尾部一页，滚到顶扩窗装载更早
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("pg.window", src.indexOf("const PAGE_SIZE = 60;") >= 0 && src.indexOf("this._visibleFrom = Math.max(0, history.length - PAGE_SIZE);") >= 0 && src.indexOf("buildChatView(messages.slice(from), null, null, { typingId") >= 0, "首屏只装配尾部一页（PAGE_SIZE 60），窗口外账本仍在");
  ok("pg.more", src.indexOf('renderList.unshift({ kind: "more", key: "more" });') >= 0 && src.indexOf("indexById[id] += 1") >= 0 && src.indexOf("if (this._visibleFrom > messages.length) this._visibleFrom = 0;") >= 0, "窗口头 more 条占位 + indexById 整体 +1 + 清空/重载防越界");
  ok("pg.load", src.indexOf("loadEarlier() {") >= 0 && src.indexOf("if (this._loadingEarlier || this._visibleFrom <= 0) return;") >= 0 && src.indexOf("this._visibleFrom = Math.max(0, this._visibleFrom - PAGE_SIZE);") >= 0 && src.indexOf("scrollInto: anchor ? anchor.id :") >= 0, "滚到顶向前扩一页并锚定原第一条不跳位，装载锁防重入，到头不再装");
  ok("pg.reveal", src.indexOf("revealIndex(idx) {") >= 0 && src.indexOf("if (idx < this._visibleFrom)") >= 0 && src.indexOf("this.revealIndex(jump.index)") >= 0 && src.indexOf("this.revealIndex(idx) || id") >= 0, "搜索/引用跳转窗口外先扩窗再锚定");
  ok("pg.wxml", wxml.indexOf('bindscrolltoupper="loadEarlier"') >= 0 && wxml.indexOf("item.kind === 'more'") >= 0 && wxml.indexOf("上滑加载更早的消息") >= 0 && wxss.indexOf(".load-earlier") >= 0, "scroll-view 挂上滑装载 + more 条灰字渲染与样式");
});

asyncTests.push(async function testEditReply() {
  // v1.211.0 编辑她的回复（SillyTavern Edit message 同构）：长按→编辑，半屏改稿保存落库
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("ed.menu", src.indexOf('items.push("编辑")') >= 0 && src.indexOf('pick === "编辑"') >= 0 && src.indexOf("onEditMsg(m)") >= 0, "长按菜单非流式出「编辑」，长按菜单→改稿面板");
  ok("ed.open", src.indexOf("onEditMsg(m) {") >= 0 && src.indexOf("editOpen: true, editId: m.id, editDraft: m.content") >= 0 && src.indexOf("onEditInput(e)") >= 0, "面板带原文案打开，textarea 输入进 editDraft");
  ok("ed.save", src.indexOf("saveEdit() {") >= 0 && src.indexOf("m.content = draft;") >= 0 && src.indexOf("store.saveHistory(this.messages)") >= 0 && src.indexOf('[path + ".content"]: draft') >= 0, "保存改账本落库，气泡路径同步新文案");
  ok("ed.cascade", src.indexOf('m.voicePath = "";') >= 0 && src.indexOf('m.translated = "";') >= 0 && src.indexOf("m.variants[m.variantIndex] = draft;") >= 0, "语音 chip 与译文随旧文字失效一并清，变体当前选中版同步改");
  ok("ed.guard", src.indexOf("if (!id || !draft || this.unloaded || this.data.streaming)") >= 0 && src.indexOf("if (!m || m.content === draft)") >= 0, "空文案/没改/退出/流式中保存静默取消");
  ok("ed.wxml", wxml.indexOf('class="edit-input"') >= 0 && wxml.indexOf('bindtap="saveEdit"') >= 0 && wxml.indexOf('bindtap="cancelEdit"') >= 0 && wxss.indexOf(".edit-save") >= 0 && wxss.indexOf(".edit-panel") >= 0, "半屏改稿面板（textarea+取消/保存）与样式");
});

asyncTests.push(async function testDeleteReply() {
  // v1.212.0 删除她的回复（SillyTavern Delete message 同构）：长按→删除，二次确认整条移出账本
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");

  ok("dm.menu", src.indexOf('items.push("删除")') >= 0 && src.indexOf('pick === "删除"') >= 0 && src.indexOf("delReply(m)") >= 0, "长按菜单非流式出「删除」");
  ok("dm.confirm", src.indexOf('title: "删除这条回复"') >= 0 && src.indexOf('confirmText: "删除"') >= 0 && src.indexOf('confirmColor: "#fa5151"') >= 0, "modal 二次确认红字删除键");
  ok("dm.splice", src.indexOf("this.messages.splice(idx, 1)") >= 0 && src.indexOf("delReply(m) {") >= 0 && src.indexOf("this.setMessages(this.messages); // 分页渲染下重装窗口") >= 0, "确认后整条移出账本落库并重装渲染窗口");
  ok("dm.voice", src.indexOf("if (this.data.playingVoice === m.id && this.audio)") >= 0 && src.indexOf("delReply(m) {") >= 0, "正在回放的语音先停再删，播放态复位");
  ok("dm.guard", src.indexOf("if (this.unloaded || this.data.streaming) return;") >= 0 && src.indexOf("if (!res.confirm || this.unloaded || this.data.streaming) return;") >= 0, "退出/流式在弹窗前后双守卫静默放弃");
});

asyncTests.push(async function testMultiPhoto() {
  // v1.213.0 相册多选连发（微信 ⊕→相册 count 9 同构）：一次勾多张逐条落库，只触发一轮回复
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const composer = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");

  ok("mc.count", src.indexOf('count: sourceType === "camera" ? 1 : 9') >= 0, "相册一次可选 9 张，拍摄仍单张");
  ok("mc.loop", src.indexOf("const pending = [];") >= 0 && src.indexOf("for (const f of files)") >= 0 && src.indexOf("await this.persistChatPhoto(f.tempFilePath)") >= 0, "逐张持久化进 pending");
  ok("mc.bail", src.indexOf("pending.forEach((p) => fsm.unlink") >= 0, "中途退出/流式开始清掉已存的一个不留");
  ok("mc.ledger", (src.indexOf('imgPath: p.path, content: "", ts: Date.now()') >= 0 || (src.indexOf("messageComposer.userMedia") >= 0 && composer.indexOf("function userMedia") >= 0)) && src.indexOf("this.requestAi(messages)") >= 0, "逐条落库成多条消息，整组只触发一轮请求");
});

asyncTests.push(async function testMixedMedia() {
  // v1.215.0 相册混合多选（微信 ⊕→相册 图+视频混选同构）：一格通吃按 fileType 分流，视频格退役
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const composer = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");

  ok("mx.type", src.indexOf('mediaType: ["image", "video"],') >= 0 && src.indexOf("maxDuration: 60,") >= 0 && src.indexOf("sendVideo() {") < 0, "相册/拍摄一格通吃图+视频 60s，独立视频入口退役（微信 ⊕ 菜单本无此项）");
  ok("mx.split", src.indexOf('f.fileType === "video"') >= 0 && src.indexOf("await this.persistChatVideo(f.tempFilePath)") >= 0 && src.indexOf("await this.persistChatPhoto(f.tempFilePath)") >= 0, "按 fileType 分流落盘：图压缩 1280、视频直拷");
  ok("mx.ledger", ((src.indexOf('videoPath: p.path, content: "[视频]", ts: Date.now()') >= 0 && src.indexOf('imgPath: p.path, content: "", ts: Date.now()') >= 0) || (src.indexOf("messageComposer.userMedia") >= 0 && composer.indexOf("function userMedia") >= 0)) && src.indexOf('kind: f.fileType === "video" ? "video" : "image"') >= 0, "pending 按勾选顺序逐条落库：视频带 [视频] 占位、图带压缩图");
  ok("mx.toast", src.indexOf('title: "没存下来", icon: "none"') >= 0, "混合语义统一没存下来 toast（一张都没存下才提示）");
  ok("mx.wxml", wxml.indexOf('bindtap="sendVideo"') < 0 && wxml.indexOf('<view class="plus-label">视频</view>') < 0 && wxml.indexOf("item.msg.videoPath && !item.msg.recalled") >= 0, "⊕ 面板无视频格，视频气泡渲染链路原样保留");
});

asyncTests.push(async function testTypingIndicator() {
  // v1.216.0 对方正在输入…（微信单聊顶部状态同构）：她流式回复时导航标题切换，纯数据绑定零新增状态
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");

  ok("ti.wxml", wxml.indexOf('nav-title">{{(streaming || ghostTyping) ? "对方正在输入…" : personaName}}</view>') >= 0, "导航标题流式/ghost 抖动期都显示对方正在输入…，收尾归位她（v1.406.0 ghost 态并入同一根标题）");
  ok("ti.live", src.indexOf("{ streaming: true, ghostTyping: false }") >= 0 && src.indexOf("this.setMessages(this.messages, { streaming: false, ghostTyping: false }); // 落定重装") >= 0, "标题只挂既有 streaming/ghost 翻转点（开笔/收尾，收尾重装同帧清打字机光标与 ghost v1.241.0+v1.405.0+v1.406.0），自动重试期间保持不变，无新增计时器");
});

asyncTests.push(async function testTypingLag() {
  // v1.404.0 输入前迟滞（微信「对方正在输入…」时序同构）：消息发出后先静默一拍再开始
  // 流式——她不是秒回的机器，标题翻转点不变（v1.216.0），只是流式开始得更晚
  const cf = require("../miniprogram/utils/chatFlow.js");
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");

  ok("ty.bounds0", cf.typingLag(0) === 400, "rand=0 迟滞 400ms（下界）");
  ok("ty.bounds1", cf.typingLag(1) === 1200, "rand=1 迟滞 1200ms（上界）");
  ok("ty.mid", cf.typingLag(0.5) === 800, "rand=0.5 迟滞 800ms（中值）");
  ok("ty.clamp", cf.typingLag(-1) === 400 && cf.typingLag(9) === 1200 && cf.typingLag(0.25) === 600, "rand 越界夹紧回 400–1200，0.25 落 600ms");
  ok("ty.gate", src.indexOf("const lagVersion = this.historyVersion;") >= 0 && src.indexOf("const lagMs = chatFlow.typingLag(Math.random());") >= 0 && src.indexOf("chatFlow.typingJitter(Math.random(), lagMs)") >= 0, "requestAi 开局轮挂迟滞：先存 version 令牌再取迟滞时长喂抖动纯函数");
  ok("ty.order", src.indexOf("chatFlow.typingLag(Math.random())") < src.indexOf("const aiMsg = cont ? cont.msg"), "迟滞在 aiMsg 创建之前——迟到作废时连气泡和家族卡都还没进 store，零孤儿");
  ok("ty.abort", src.indexOf("lagSeq === this._lagSeq && lagVersion === this.historyVersion && !this.data.streaming") >= 0, "醒来三重对号（awake 闭包）：迟滞期被撞/离开页面/已开流，任一命中静默退出不 setData");
  ok("ty.export", typeof cf.typingLag === "function" && cf.typingLag(0.75) === 1000, "chatFlow 导出 typingLag（0.75→1000ms）");
});

asyncTests.push(async function testTypingJitter() {
  // v1.406.0 输入中抖动（微信「打了又删」时序同构）：五分之一轮迟滞期标题亮熄变奏——
  // 亮一拍（开始打字）、熄一拍（打了又删）、再亮（重打中）。三拍全部从迟滞里按比例切，
  // 迟滞总时长一毫秒不变；迟滞太短演不下三拍整轮退化为纯等待
  const cf = require("../miniprogram/utils/chatFlow.js");
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");

  ok("gt.no-blink", cf.typingJitter(0.2, 800).blink === false && cf.typingJitter(0.9, 800).blink === false, "rand≥0.2 不演（边界 0.2 归不演），五分之一轮封顶");
  ok("gt.blink", (function () { const j = cf.typingJitter(0, 1200); return j.blink && j.onMs === 360 && j.offMs === 300 && j.quietMs === 540; })(), "rand<0.2 演三拍：lag=1200 按比例切 亮360/熄300/安静540");
  ok("gt.floors", (function () { const j = cf.typingJitter(0.1, 400); return j.blink && j.onMs === 200 && j.offMs === 150 && j.quietMs === 50; })(), "短迟滞按下限保拍：lag=400 切 亮200/熄150/安静50（30%/25% 不够下限顶上）");
  ok("gt.sum", (function () { for (const lag of [400, 600, 800, 1000, 1200]) { const j = cf.typingJitter(0.05, lag); if (!(j.blink && j.quietMs + j.onMs + j.offMs === lag)) return false; } return true; })(), "三拍合计恒等于迟滞时长——只动标题亮熄，不动流式何时开始");
  ok("gt.degrade", cf.typingJitter(0, 300).blink === false && cf.typingJitter(0, 0).blink === false && cf.typingJitter(0, undefined).blink === false, "迟滞太短演不下三拍（亮熄下限 350ms 装不进）或缺迟滞时长，整轮退化纯等待");
  ok("gt.wire", (function () {
    const quiet = src.indexOf("await sleep(jit.quietMs)");
    const on1 = src.indexOf("this.setData({ ghostTyping: true }); // 亮");
    const off1 = src.indexOf("this.setData({ ghostTyping: false }); // 熄");
    const on2 = src.indexOf("this.setData({ ghostTyping: true }); // 再亮");
    return quiet >= 0 && quiet < on1 && on1 < off1 && off1 < on2
      && src.indexOf("{ streaming: true, ghostTyping: false }") >= 0
      && src.indexOf("if (this.data.ghostTyping) this.setData({ ghostTyping: false });") >= 0;
  })(), "编排层四段有序：安静→亮→熄→再亮，结尾停在亮等流式接管；streaming setMessages 与 cancelPending 都收 ghost 防脏标题");
  ok("gt.title", wxml.indexOf('(streaming || ghostTyping) ? "对方正在输入…"') >= 0, "标题三元收编 ghost 态：亮熄变奏与流式共用同一根标题");
  ok("gt.export", typeof cf.typingJitter === "function", "chatFlow 导出 typingJitter");
});

asyncTests.push(async function testHerQuote() {
  // v1.407.0 她引用回复（微信引用回复他→她已有、她→他补齐同构）：他刚用引用块回应她
  // （对称惯性一半概率她也引用他的原句回），或他甩来 ≥60 字长文偶发引用；摘录 40 字
  // 截断口径与他侧长按引用同款；只演纯文本轮，家族戏码在演就放弃
  const cf = require("../miniprogram/utils/chatFlow.js");
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const tgSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/timeGroup.js", "utf-8");

  const sym = { id: "m1", content: "他引用回应时的原话", quote: "你刚才说的那句" };
  ok("hq.sym", (function () { const r = cf.pickHerQuote(0.49, sym); return r && r.quoteId === "m1" && r.quote === sym.content; })(), "对称回应：lastUser.quote 在场 rand<0.5 她也引用他的原句（quoteId 指向他的消息本体）");
  ok("hq.sym-miss", cf.pickHerQuote(0.5, sym) === null, "对称回应边界：rand≥0.5 不引用（一半概率封顶）");
  const long40 = "一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十";
  ok("hq.cut", (function () { return cf.pickHerQuote(0.4, sym).quote === sym.content; })() && (function () { const r = cf.pickHerQuote(0.1, { id: "m2", content: long40 + long40, quote: "q" }); return r.quote.length === 41 && r.quote.slice(-1) === "…"; })(), "摘录原样 40 字内不截，超出 40 字截断带省略号（与他侧长按引用同口径）");
  ok("hq.long", (function () { const r = cf.pickHerQuote(0.1, { id: "m3", content: long40 + long40 }); return r && r.quoteId === "m3"; })() && cf.pickHerQuote(0.12, { id: "m3", content: long40 + long40 }) === null, "长文偶发引用：≥60 字 rand<0.12 命中，边界 0.12 归不演");
  ok("hq.short", cf.pickHerQuote(0.05, { id: "m4", content: "短句子不引用" }) === null, "短文无 quote：再低的概率也不引用（长文才偶发）");
  ok("hq.empty", cf.pickHerQuote(0, null) === null && cf.pickHerQuote(0, { id: "m5", content: "" }) === null && cf.pickHerQuote(0, { content: "没有id" }) === null, "没有可引用对象（null/空文/缺 id）一律返回 null");
  ok("hq.wire", (function () {
    const gate = src.indexOf("if (!cont && attempt0 === 0 && !this._variantsPending && !familyRound) {");
    const mount = src.indexOf("aiMsg.quote = hq.quote;");
    const before = src.indexOf("this.setMessages(cont ? hist : hist.concat(aiMsg), { streaming: true, ghostTyping: false })");
    const sys = src.indexOf("+ herQuoteSys + lore + digestBlock;");
    return gate >= 0 && gate < mount && mount < before && sys >= 0;
  })(), "编排层：决策门拦家族戏码/续写/重试/变体轮，aiMsg 挂 quote 在流式开笔之前（首帧先出引用块再打字），轻锚并入 extra 注入本轮");
  ok("hq.wxml", (function () {
    const chip = '<view wx:if="{{item.msg.quote}}" class="quote-chip" data-id="{{item.msg.quoteId}}" bindtap="onQuoteJump">回应 {{item.msg.quote}}</view>';
    const first = wxml.indexOf(chip);
    const aiMark = wxml.indexOf("她引用回复（v1.407.0）"); // AI 分支专属注释锚（user 分支在前、AI 骰面在后，不能用全局 dice-face 定位）
    const aiChip = aiMark >= 0 ? wxml.indexOf(chip, aiMark) : -1;
    return first >= 0 && aiMark > 0 && aiChip > aiMark && aiChip < wxml.indexOf("dice-face", aiMark); // AI 气泡顶：chip 在骰面卡之前
  })(), "AI 气泡顶挂 quote-chip（类与 onQuoteJump 跳转全复用他侧链路），与 user 分支同款节点共两处");
  ok("hq.whole", tgSrc.indexOf('"quote"') >= 0, "REPLY_WHOLE_KEYS 含 quote——带引用的 AI 消息分条时整条保留（引用块不碎）");
  ok("hq.export", typeof cf.pickHerQuote === "function", "chatFlow 导出 pickHerQuote");
});

asyncTests.push(async function testSplitReply() {
  // v1.405.0 分条回复（微信连发气泡同构）：长 AI 纯文本按句切 2–3 条连续气泡——
  // 账本零改动只切渲染层；短消息/带卡带态/markdown 结构整条保留
  const tg = require("../miniprogram/utils/timeGroup.js");
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  const ai = (content, extra) => Object.assign({ id: "m1", role: "ai", content, ts: 1000 }, extra || {});

  ok("sr.short", tg.splitReplyParts(ai("好呀。")) === null, "短消息（<48 字）不切——本来就是一条");
  ok("sr.nopunct", tg.splitReplyParts(ai("一".repeat(60))) === null, "60 字无句界没处切，整条保留");
  const two = tg.splitReplyParts(ai("好的！我明白你的意思了。明天早上我把画稿发你，你记得看邮箱，别又忘了。晚上要是改完了我再跟你说一声。"));
  ok("sr.two", two && two.length === 2 && two[0].indexOf("好的！我明白") === 0 && two[1].indexOf("晚上要是改完了") === 0, "50 字四句按贪心 22 字封口切两条，片段顺序保序");
  const cap = tg.splitReplyParts(ai("一二三四五六七。".repeat(12)));
  ok("sr.cap3", cap && cap.length === 3 && cap[0].length === 24 && cap[2].length === 48, "96 字十二句封顶 3 条，剩余全并进最后一条（48 字收尾）");
  const tail = tg.splitReplyParts(ai("画".repeat(23) + "。" + "改".repeat(23) + "。" + "改天见。"));
  ok("sr.tailmerge", tail && tail.length === 2 && tail[1].indexOf("改天见。") >= 0, "尾条 4 字太短并回前一条，不出孤句气泡");
  ok("sr.card", tg.splitReplyParts(ai("好长好长好长好长好长好长好长好长好长好长好长好长好长好长好长好长。", { red: { amt: 1 } })) === null
    && tg.splitReplyParts(ai("好长好长好长好长好长好长好长好长好长好长好长好长好长好长好长好长。", { type: "dice" })) === null
    && tg.splitReplyParts(ai("好长好长好长好长好长好长好长好长好长好长好长好长好长好长好长好长。", { think: "…", variants: ["a"], imgPath: "/x.png", quote: "q" })) === null, "带卡/带态（红包/骰面/思考/变体/图片/引用）整条渲染不切");
  ok("sr.md", tg.splitReplyParts(ai("第一段内容说完了。\n```js\nconsole.log(1);\n```\n代码块后面的内容也要有五十个字以上才好呀。")) === null
    && tg.splitReplyParts(ai("# 标题\n下面是列表内容，加起来也够五十个字了，切开会碎成一地，所以整条保留。")) === null, "markdown 代码块/标题结构切开就烂，整条保留");
  ok("sr.role", tg.splitReplyParts({ id: "u1", role: "user", content: "好的！我明白你的意思了。明天早上我把画稿发你，你记得看邮箱，别又忘了。晚上要是改完了我再跟你说一声。" }) === null
    && tg.splitReplyParts(null) === null && tg.splitReplyParts(ai("")) === null, "只有她的 ai 消息切——你的小作文永远是完整一条；空参防御");

  const view = tg.buildChatView([ai("好的！我明白你的意思了。明天早上我把画稿发你，你记得看邮箱，别又忘了。晚上要是改完了我再跟你说一声。")]);
  ok("sr.view", view.renderList.length === 3 && view.renderList[1].key === "m1#0" && view.renderList[2].key === "m1#1"
    && view.renderList[1].groupTail === false && view.renderList[2].groupTail === true
    && view.renderList[1].msg.content === two[0] && view.indexById["m1"] === 1
    && view.renderList[1].msg.id === "m1", "装配层产出两条连发：key 带 #、中间条 groupTail=false、indexById 指第一条、账本原消息零改动");
  const typed = tg.buildChatView([ai("好的！我明白你的意思了。明天早上我把画稿发你，你记得看邮箱，别又忘了。晚上要是改完了我再跟你说一声。")], null, null, { typingId: "m1" });
  ok("sr.typing", typed.renderList.length === 2 && typed.renderList[1].key === "m1" && typed.renderList[1].groupTail === undefined, "流式中那条不切（content 未定）——finish 落定重装时才切");
  ok("sr.wired", src.indexOf("buildChatView(messages.slice(from), null, null, { typingId: this._typingId })") >= 0
    && src.indexOf('this.mdOf(it.msg, it.key.indexOf("#") >= 0)') >= 0
    && src.indexOf("mdOf(m, skipCache)") >= 0
    && src.indexOf("this.setMessages(this.messages, { streaming: false, ghostTyping: false }); // 落定重装") >= 0
    && src.indexOf("this.setMessages(this.messages); // 整条重装") >= 0
    && wxml.indexOf("{{item.groupTail === false ? 'ghost' : ''}}") >= 0 && wxml.indexOf("{{item.groupTail === false ? 'group-mid' : ''}}") >= 0
    && wxss.indexOf(".ai-avatar.ghost") >= 0 && wxss.indexOf(".row.group-mid") >= 0, "chat.js/wxml/wxss 接线：typingId 传参/切片跳 md 缓存/finish 落定重装/maybeSpeak 整条重装/组尾头像+组内间距");
});

asyncTests.push(async function testVoiceSlideCancel() {
  // v1.214.0 语音按住上滑取消（微信按住说话 touchmove 同构）：上滑进取消区松手不发送，滑回恢复正常发送
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("tk.move", src.indexOf("onTalkMove(e)") >= 0 && src.indexOf("deltaY >= 80") >= 0 && src.indexOf("deltaY < 40") >= 0 && src.indexOf("setData({ talkCancel: true })") >= 0 && src.indexOf("setData({ talkCancel: false })") >= 0, "上滑 80px 进取消区、回落 40px 以下出区（滞回防抖动），只在状态翻转时 setData");
  ok("tk.start", src.indexOf("this._talkZone = false;") >= 0 && src.indexOf("this._talkStartY = e && e.touches && e.touches[0] ? e.touches[0].clientY : 0;") >= 0 && src.indexOf("setData({ recording: true, talkCancel: false, talkLeft: 0 })") >= 0, "按下记起点 Y 归零取消态，再按也不带上一轮残留（倒计时一并归零 v1.223.0）");
  ok("tk.zone", src.indexOf("onTalkEnd() {") >= 0 && src.indexOf("if (this._talkZone) {") >= 0 && src.indexOf("this._voiceCancel = true;") >= 0 && src.indexOf("if (this._voiceCancel) {") >= 0, "取消区松手走 _voiceCancel 丢弃通道（与 touchcancel 同一出口，录音不发送）");
  ok("tk.reset", src.indexOf("this.setData({ recording: false, talkCancel: false })") >= 0 && src.indexOf("if (!this.data.recording || !e || !e.touches || !e.touches[0]) return;") >= 0, "onStop 回调取消态与录音态同帧复位，move 缺 touch 参数静默跳过");
  ok("tk.wxml", wxml.indexOf('bindtouchmove="onTalkMove"') >= 0 && wxml.indexOf('talkCancel ? "松开 取消"') >= 0 && wxml.indexOf("talkCancel ? 'rec cancel' : 'rec'") >= 0, "hold-talk 挂 touchmove，取消区换文案换类名（v1.223.0 起发送文案嵌套倒计时三元）");
  ok("tk.wxss", wxss.indexOf(".hold-talk.cancel") >= 0 && wxss.indexOf("#fa5151") >= 0, "取消区红色警示（同删除确认红）");
});

asyncTests.push(async function testTalkCountdown() {
  // v1.223.0 录音最后 10 秒倒计时（微信按住说话同构）：红字「还能说 N″」，松手/自动停/退出统一收
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("tc.data", src.indexOf("talkLeft: 0, // 录音最后 10 秒倒计时（v1.223.0），0=不显示") >= 0, "data 初始 0");
  ok("tc.tick", src.indexOf("startTalkCountdown()") >= 0 && src.indexOf("60 - Math.floor((Date.now() - t0) / 1000)") >= 0 && src.indexOf("left > 0 && left <= 10") >= 0, "开录即起表，每秒算剩余 ≤10 才亮");
  ok("tc.clear", src.indexOf("clearTalkCountdown() {") >= 0 && src.split("this.clearTalkCountdown()").length - 1 >= 3, "onStop 复位/onUnload 收尾/下次开录防御三处统一收（interval 清零+状态归 0）");
  ok("tc.wxml", wxml.indexOf('talkLeft > 0 ? "还能说 " + talkLeft + "″" : "松开 发送"') >= 0 && wxml.indexOf("talkLeft > 0 ? 'counting' : ''") >= 0, "倒计时文案嵌套发送态三元，counting 类挂显隐");
  ok("tc.wxss", wxss.indexOf(".hold-talk.counting") >= 0 && wxss.indexOf("#fa5151") >= 0, "倒计时红字同取消区红（微信同款警示色）");
});

asyncTests.push(async function testLocationMsg() {
  // v1.224.0 位置消息（微信 ⊕→位置 同构）：选点落库蓝字地名卡，模型看 [位置] 文字
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const composer = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("lc.cell", wxml.indexOf('bindtap="onPlusLocation"') >= 0 && wxml.indexOf('class="plus-icon-svg"') >= 0 && wxml.indexOf("位置") >= 0, "⊕ 面板第四格位置入口（v1.429.4 图标换内联 SVG 线性灰图，emoji 弃用）");
  ok("lc.handler", src.indexOf("onPlusLocation() {") >= 0 && src.indexOf("wx.chooseLocation(") >= 0 && (src.indexOf('content: "[位置] " + name') >= 0 || (src.indexOf("messageComposer.location") >= 0 && composer.indexOf('content: "[位置] " + name') >= 0)), "选点落库：location 对象 + [位置] 文字 content 双承载（载荷/搜索零改）");
  ok("lc.guard", src.indexOf('const name = (loc && loc.name) || (loc && loc.address) || "";') >= 0 && src.indexOf("fail() {}") >= 0, "空点名兜底地址，取消选点/拒授权静默关面板");
  ok("lc.wxml", wxml.indexOf("item.msg.location && !item.msg.recalled") >= 0 && wxml.indexOf("loc-name") >= 0 && wxml.indexOf("!item.msg.location && !item.msg.red && !item.msg.type && !item.msg.transfer}}\">{{item.msg.content}}") >= 0, "位置卡渲染（撤回灰字不渲染），文字分支排除 location/red/骰拳 type/转账 防 [位置][红包][骰子] 占位重复出");
  ok("lc.wxss", wxss.indexOf(".loc-name") >= 0 && wxss.indexOf(".loc-name {\n  color: var(--wx-link);") >= 0 && wxss.indexOf(".loc-addr") >= 0, "蓝字地名卡微信同款配色（名称蓝走链接 token 亮暗自适+地址弱灰）");
});

asyncTests.push(async function testReaction() {
  // v1.225.0 贴表情（微信长按消息→贴表情同构）：气泡角回执贴纸，替换式+点撤，模型侧双侧注入
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  const payload = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatPayload.js", "utf-8");
  // 纯函数真行为：带 reaction 的两侧消息注入文案区分，不带的原样
  const { buildApiMessages } = require("../miniprogram/utils/chatPayload");
  const out = await buildApiMessages([
    { role: "user", content: "今晚吃火锅", reaction: "❤️" },
    { role: "ai", content: "好呀好呀", reaction: "🥰" },
    { role: "user", content: "七点出发" }
  ], null, 0);
  ok("rt.inject", out[0].content.indexOf("〔他在这条消息上贴了个表情 ❤️〕") >= 0 && out[1].content.indexOf("〔他在你这条回复上贴了个表情 🥰〕") >= 0 && out[2].content === "七点出发", "载荷双侧注入文案区分（他消息附情绪/她回复获回应），无贴纸原样");

  ok("rt.menu", src.split("\"贴表情\"").length - 1 >= 4, "两侧长按菜单都出「贴表情」（菜单项+分支）");
  ok("rt.tap", src.indexOf("openReact(id) {") >= 0 && src.indexOf('m.reaction = m.reaction === emoji ? "" : emoji;') >= 0 && src.indexOf("onReactTap(e) {") >= 0, "点表情落库并收面板（v1.235 起同款再点=取消），目标缺失守卫");
  ok("rt.remove", src.indexOf("onReactRemove(e) {") >= 0 && src.indexOf('m.reaction = "";') >= 0, "点气泡角贴纸撤销（微信点贴纸同款移除）");
  ok("rt.exclusive", src.split("reactOpen: false").length - 1 >= 5, "⊕/表情包/笑脸/语音/编辑面板互收 reactOpen");
  // v1.235.0 快捷回应（微信双击消息→回应 同构）：双击弹六格浮条，同款取消，互收与接线
  ok("rq.const", src.indexOf('const REACT_QUICK = ["👍", "❤️", "😂", "😮", "😢", "🎉"];') >= 0, "回应六格与微信同组（👍❤️😂😮😢🎉）");
  ok("rq.double", src.indexOf("onBubbleTap(e) {") >= 0 && src.indexOf("_bubbleTapAt") >= 0 && src.indexOf("< 350") >= 0 && src.indexOf("openQuickReact(id)") >= 0, "双击气泡 350ms 窗弹浮条（拍一拍同款判定），多选/流式短路，AI 失败单击保重试");
  ok("rq.bar", wxml.indexOf('class="quick-bar {{reactQuickOpen ? \'open\' : \'\'}}"') >= 0 && wxml.split("quick-cell").length - 1 >= 1 && wxml.indexOf("reactCur === item ? 'on' : ''") >= 0, "六格浮条挂聊天区上方，当前回应高亮");
  ok("rq.exclusive", src.split("reactQuickOpen: false").length - 1 >= 8, "全部面板开关互收浮条（⊕/红包/表情包/笑脸/贴表情/编辑/多选/语音切换）");
  ok("rq.wire", wxml.split('bindtap="onBubbleTap"').length - 1 >= 2 && src.indexOf("onAiBubbleTap") < 0, "两侧气泡统一双击入口，旧 onAiBubbleTap 无残留");
  ok("rt.wxml", wxml.indexOf('class="plus-panel react-panel') >= 0 && wxml.split("react-tag").length - 1 >= 2 && wxml.indexOf('catchtap="onReactRemove"') >= 0, "面板复用 plus-panel+emoji 网格，两侧气泡角挂贴纸点撤");
  ok("rt.wxss", wxss.indexOf(".react-tag") >= 0 && wxss.indexOf("rgba(0, 0, 0, 0.12)") >= 0, "白底圆角贴纸叠气泡外沿（微信同款阴影）");
});

asyncTests.push(async function testKeyboardPad() {
  // v1.235.2 键盘垫层（微信原生聊天同款）：关整页推顶防换行增高重推收键盘，按键盘高度垫输入栏
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("kb.adjust", wxml.indexOf('adjust-position="{{false}}"') >= 0, "textarea 关整页推顶（换行增高重推会重建原生组件收键盘）");
  ok("kb.bind", wxml.indexOf('bindkeyboardheightchange="onKbChange"') >= 0, "键盘高度事件接管推顶职责");
  ok("kb.pad", wxml.indexOf("style=\"{{kbH ? 'margin-bottom:' + kbH + 'px' : ''}}\"") >= 0, "输入栏按键盘高度垫起，flex 消息区自动缩短");
  ok("kb.guard", src.indexOf("if (h === this.data.kbH) return;") >= 0 && src.indexOf("if (h > 0 && this.data.follow) this.scrollBottom(true);") >= 0, "同高去重防抖动，弹起且贴底态就贴底不被键盘挡");
  ok("kb.reset", src.indexOf("if (this.data.kbH) this.setData({ kbH: 0 });") >= 0, "onShow 兜底清残留防输入栏悬空");
});

asyncTests.push(async function testMarkdown() {
  // v1.236.0 markdown 渲染（SillyTavern/ChatGPT-Web 同构）：AI 气泡吃富文本块，纯函数白名单解析
  const md = require("../miniprogram/utils/markdown");
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const session = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatSession.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  const p0 = md.parse("**加粗**和*斜体*还有`code`与~~删掉~~以及[链接](https://x.com)").blocks[0];
  const j = JSON.stringify(p0.nodes);
  ok("md.inline", p0.type === "p" && j.indexOf('"md-b"') >= 0 && j.indexOf('"md-i"') >= 0 && j.indexOf('"md-c"') >= 0 && j.indexOf('"md-s"') >= 0 && j.indexOf('"md-a"') >= 0, "内联五件套（粗体/斜体/行内码/删除线/链接）各成白名单节点");
  ok("md.escape", JSON.stringify(md.parse("\\*不是斜体\\*").blocks[0].nodes).indexOf("*不是斜体*") >= 0, "反斜杠转义还原字面量星号");
  const plain = md.parse("你好呀").blocks[0];
  ok("md.plain", plain.type === "p" && plain.nodes.length === 1 && plain.nodes[0].type === "text", "纯文本单 text 节点零意外节点");

  const code = md.parse("```js\nconst a = 1;\n**b**;\n```").blocks[0];
  ok("md.codefence", code.type === "code" && code.lang === "js" && code.text === "const a = 1;\n**b**;", "代码围栏保真（码内符号不再解析，语言标签单独出）");
  const open = md.parse("```js\nconst a").blocks[0];
  ok("md.fenceopen", open.type === "code" && open.text === "const a", "未闭合围栏吃尾即停——流式半截渲染安全");

  const ls = md.parse("- 甲\n- 乙\n1. 一\n2. 二\n> 引一句\n## 小标题").blocks;
  ok("md.blocks", ls.map((b) => b.type).join(",") === "ul,ol,quote,h" && ls[0].items.length === 2 && ls[3].level === 2, "列表/引用/标题块级各归各类，连续行聚组");
  ok("md.safe", wxml.indexOf('<rich-text nodes="{{b.nodes}}" />') >= 0 && JSON.stringify(md.parse("<img>**x**")).indexOf('"name":"img"') < 0, "零 HTML 字符串产出——文本节点转义，标签仅 span/a 白名单");

  ok("md.wire", src.indexOf("mdOf(m, skipCache) {") >= 0 && src.split('["renderList[" + ').length - 1 >= 3 && wxml.indexOf('wx:for="{{item.md.blocks}}"') >= 0 && wxml.indexOf("<block wx:else>{{item.msg.content}}</block>") >= 0, "装配/流式/编辑/变体 content 落点全挂 md，无 md 退回纯文本");
  ok("md.style", wxss.indexOf(".md-code") >= 0 && wxss.indexOf(".md-b") >= 0 && wxss.indexOf("@media (prefers-color-scheme: dark)") >= 0, "md-* 样式族亮暗双色 token 收口");

  const tb = md.parse("| 名字 | 数量 | 备注 |\n|:----|----:|:---:|\n| **猫** | 3 | `好` |\n| 狗 | 5 | 也行 |").blocks[0];
  ok("md.table", tb.type === "table" && tb.header.length === 3 && tb.rows.length === 2 && tb.aligns.join(",") === "left,right,center", "GFM 管道表格成块：表头/行数/冒号对齐各归位");
  ok("md.table-inl", JSON.stringify(tb.rows[0]).indexOf('"md-b"') >= 0 && JSON.stringify(tb.rows[0]).indexOf('"md-c"') >= 0, "单元格内联五件套照常解析（粗体/行内码进白名单节点）");
  ok("md.table-ragged", md.parse("| a | b | c |\n|---|---|---|\n| 1 | 2 |").blocks[0].rows[0].cells.length === 3, "短行补空格对齐表头列数");
  ok("md.table-no", md.parse("选他|选她\n真的吗").blocks[0].type === "p", "无分隔行的裸 pipe 仍是段落（排撞：普通文本带竖线不误判）");
  ok("md.table-dash", md.parse("上一句\n---\n下一句").blocks.length === 3, "裸 --- 不是分隔行——AI 常用分隔线不被吞成单列表格");
  const tb0 = md.parse("| 周 | 事 |\n|---|---|").blocks[0];
  ok("md.table-stream", tb0.type === "table" && tb0.rows.length === 0, "表头+分隔行即成表——流式半截安全，行到了自然补");
  ok("md.table-style", wxss.indexOf(".md-table") >= 0 && wxss.indexOf(".md-td") >= 0 && wxss.indexOf(".md-tr-h") >= 0, "表格样式族亮暗双色 token 收口");

  // ---- 任务列表 + 分隔线（v1.240.0，GFM/SillyTavern 同构补全）----
  const tk = md.parse("- [ ] 买菜\n- [x] 回消息\n- 普通项").blocks[0];
  ok("md.task", tk.type === "ul" && tk.items[0].done === false && tk.items[1].done === true && tk.items[2].done === null && JSON.stringify(tk).indexOf("[ ]") < 0 && JSON.stringify(tk).indexOf("[x]") < 0, "GFM 任务列表：- [ ] 待办/- [x] 已办剥前缀挂 done，前缀不残留，普通项 done=null");
  ok("md.task-style", wxml.indexOf("md-task-done") >= 0 && wxss.indexOf(".md-task") >= 0 && wxss.indexOf(".md-hr") >= 0, "任务框圆点分叉渲染（wxml done 三态）+ 任务框/分隔线样式族亮暗 token 收口");
  ok("md.hr", md.parse("---").blocks[0].type === "hr" && md.parse("***").blocks[0].type === "hr" && md.parse("- - -").blocks[0].type === "hr" && md.parse("上一句\n---\n下一句").blocks.map((b) => b.type).join(",") === "p,hr,p" && md.parse("***bold***").blocks[0].type === "p", "独立 3+ 分隔符成细线块（- - - 优先于列表），整行闭合正则——***bold*** 仍走内联粗体，裸 --- 不被吞成单列表格");
  ok("md.hr-wxml", wxml.indexOf("b.type === 'hr'") >= 0 && wxss.indexOf("border-top: 2rpx solid") >= 0, "hr 细线块渲染 + 上下留白");

  ok("md.copy-wxml", wxml.indexOf('data-code="{{b.text}}"') >= 0 && wxml.indexOf('catchtap="onCopyCode"') >= 0, "代码块右上角复制按钮带整块源码，catchtap 阻断气泡 tap 防双击误触回应浮条");
  ok("md.copy-js", src.indexOf("onCopyCode(e) {") >= 0 && src.indexOf("if (!code) return;") >= 0 && src.indexOf("wx.setClipboardData({ data: code })") >= 0, "空码守卫后 setClipboardData——微信原生自带「内容已复制」toast");
  ok("md.copy-style", wxss.indexOf(".md-copy") >= 0 && wxss.indexOf("right: 14rpx;\n  font-size: 20rpx;") >= 0 && wxss.indexOf(".md-lang") >= 0, "复制钮右上角语言标签挪左上（SillyTavern 代码块 header 同构），同 --wx-text-3 弱色");

  // ---- 裸链接自动链接化（v1.242.0，GFM autolink / 微信聊天同构）：plain 段没被包裹的 URL 转蓝字 a 节点 ----
  ok("md.auto", (() => {
    const n1 = md.parse("看她主页 https://example.com/a?b=1，很美吧").blocks[0].nodes;
    const a1 = n1.filter((n) => n.name === "a")[0];
    const n2 = md.parse("看 https://x.io. 结尾").blocks[0].nodes.map((n) => (n.name === "a" ? n.attrs.href : n.text));
    return a1 && a1.attrs.href === "https://example.com/a?b=1" && a1.children[0].text === "https://example.com/a?b=1" && n2.indexOf("https://x.io") >= 0 && !n2.some((x) => typeof x === "string" && x.indexOf("https://x.io.") >= 0);
  })(), "plain 段裸 URL 自动链接化（RFC3986 白名单不吃中文标点，尾句读标点剪除），链接文本与 href 同为裸 URL");
  ok("md.auto-edge", (() => {
    const bal = md.parse("括号 https://en.wikipedia.org/wiki/A_(b) 全保留").blocks[0].nodes;
    const cn = md.parse("中文括号（https://a.io）不吞").blocks[0].nodes;
    const bold = md.parse("**看 https://c.io/好了**").blocks[0].nodes[0].children.some((n) => n.name === "a");
    return bal.some((n) => n.name === "a" && n.attrs.href.endsWith("(b)")) && cn.some((n) => n.name === "a" && n.attrs.href === "https://a.io") && bold;
  })(), "配平括号全保留、中文括号边界不吞、粗体嵌套内同样链接化（inlineNodes 递归自动继承）");
  ok("md.auto-nodbl", md.parse("显式 [文字](https://a.io) 与裸 https://b.io 并存").blocks[0].nodes.filter((n) => n.name === "a").length === 2, "显式 [文字](url) 先被 INLINE_RE 吃走，autolink 只扫 plain 段不双吃；样式复用 md-a 零新增");
  ok("md.auto-js", require("fs").readFileSync(__dirname + "/../miniprogram/utils/markdown.js", "utf-8").indexOf("const linked = linkNodes(plain);") >= 0, "autolink 挂在 inlineNodes 的 flush 上——所有 plain 落点（含转义还原段）统一过链接化");

  // ---- 嵌套列表（v1.243.0，GFM 同构）：缩进子项挂父项 children，聊天气泡固定一层子级 ----
  ok("md.nest", (() => {
    const b = md.parse("- 顶层\n  - 子项甲\n  - 子项乙\n- 新顶层").blocks[0];
    const o = md.parse("1. 备料\n   1. 面粉\n2. 蒸制").blocks[0];
    const d = md.parse("  - 悬空缩进首行").blocks[0];
    const t = md.parse("- [x] 任务\n  - [ ] 子待办").blocks[0];
    return b.items[0].children.length === 2 && b.items[0].children[1].k === 1 && b.items[1].children.length === 0
      && o.items[0].children.length === 1 && o.items[0].children[0].k === 0
      && d.items.length === 1 && d.items[0].nodes[0].text === "悬空缩进首行"
      && t.items[0].children[0].done === false;
  })(), "缩进列表行挂父项 children（k 取子级序），ul/ol 同构，任务列表子项 done 透传；无父项悬空缩进降级顶层；顶格行 \\s* 前缀判定不炸");
  ok("md.nest-ui", wxml.indexOf('wx:if="{{li.children.length}}"') >= 0 && wxml.indexOf("md-dot-sub") >= 0 && wxml.indexOf("md-ol-n-sub") >= 0 && wxss.indexOf(".md-sub") >= 0 && wxss.indexOf(".md-dot-sub") >= 0, "子级渲染：md-sub 缩进列 + 弱色空心圆 ◦ / 弱序号（wxml ul 任务框透传、ol 子序号 sub.k+1；wxss opacity 降层次）");

  // ---- 有序列表起始编号（v1.244.0，GFM start 同构）：首项字面数字就是起点，AI 续写编号列表从断点开始不被重编号 ----
  ok("md.olstart", (() => {
    const b = md.parse("3. 第三步\n4. 第四步\n5. 第五步").blocks[0];
    const s = md.parse("10. 两位数\n11. 也对").blocks[0];
    const n = md.parse("1. 正常\n2. 序列").blocks[0];
    return b.start === 3 && (b.start + b.items[2].k) === 5 && s.start === 10 && n.start === 1 && md.parse("- 无序").blocks[0].start === undefined;
  })(), "ol 块挂 start=首项字面数字（10 两位数也认），渲染 (start||1)+k——3.4.5. 不再被重编成 1.2.3.，ul 无此属性");
  ok("md.olstart-ui", wxml.indexOf("(b.start || 1) + li.k") >= 0 && wxml.indexOf("sub.k + 1") >= 0, "wxml 顶层序号走 (b.start||1)+li.k（旧缓存/无 start 兜底 1），子级仍从 1 起编号（归并子列表同嵌套决策）");

  // ---- 标题 4-6 级（v1.245.0，GFM 同构补全）：聊天气泡只有三档视觉，4-6 级钳到 h3 同档渲染 ----
  ok("md.hdeep", (() => {
    const h4 = md.parse("#### 四级").blocks[0];
    const h6 = md.parse("###### 六级").blocks[0];
    const h7 = md.parse("####### 七个").blocks[0];
    return h4.type === "h" && h4.level === 3 && h6.level === 3 && h7.type === "p" && md.parse("### 三级").blocks[0].level === 3;
  })(), "#### 到 ###### 命中标题钳到 level 3（解析层钳位 wxml/样式零改），####### 七个仍非法落段落字面量，1-3 级语义不变");

  // ---- 继续生成（v1.239.0，SillyTavern/ChatGPT-Web Continue 同构）：她最后一条回复像被截断时长按「继续」，原文做前缀流式续写 ----
  ok("ct.menu", src.indexOf('if (last && last.id === m.id) items.push("重新生成");') >= 0 && src.indexOf('if (last && last.id === m.id) items.push("继续");') >= 0 && src.indexOf("this.continueReply(m);") >= 0, "长按菜单「继续」紧邻「重新生成」（last 守卫同款），pick 接线 continueReply");
  ok("ct.call", (src.indexOf("this._continuePending = { msg: m, base: m.content };") >= 0 && src.indexOf('content: "继续"') >= 0 && src.indexOf('id: "__cont"') >= 0) || (src.indexOf("prepareContinuation") >= 0 && src.indexOf("this._continuePending = next.pending;") >= 0 && src.indexOf("next.note") >= 0 && src.indexOf('content: "继续"') >= 0 && src.indexOf('id: "__cont"') >= 0), "continueReply 记原文前缀挂账 + requestAi 内部补临时「继续」user 消息（重试自动重带）+ sysExtra 续写指令");
  ok("ct.reuse", src.indexOf("const cont = this._continuePending || null;") >= 0 && src.indexOf("const aiMsg = cont ? cont.msg :") >= 0 && src.indexOf("this.setMessages(cont ? hist : hist.concat(aiMsg)") >= 0 && src.indexOf("attempt0 === 0 && !cont") >= 0, "requestAi 复用原气泡不新建（setMessages 不 concat 新 ai 气泡），浮条不重复计（同一轮延续）");
  ok("ct.merge", (src.indexOf('? cont.base + (finalText || "")') >= 0 && src.indexOf("this.updateBubble(aiMsg, content, failed && !cont);") >= 0 && src.indexOf('this.messages.filter((x) => x.id !== "__cont")') >= 0 && src.indexOf("this._continuePending = null;") >= 0) || (src.indexOf("chatSession.finalContent") >= 0 && session.indexOf("function finalContent") >= 0 && session.indexOf("function stripContinue") >= 0), "气泡内容=原文前缀+续写全文；失败/取消保留 base+已出部分不挂失败标记（原文永远在）；落库滤临时「继续」消息不入账本；落定即清挂账");
  ok("ct.settle", (src.indexOf("chatFlow.onAiReply(cont ? content.slice(cont.base.length) : finalText, Date.now());") >= 0 && src.indexOf("if (!cont) this.maybeSpeak(aiMsg, finalText);") >= 0 && src.indexOf('const msgs = cont ? this.messages.filter((x) => x.id !== "__cont") : this.messages.slice(0, -1);') >= 0) || (src.indexOf("chatSession.retryHistory") >= 0 && session.indexOf("function retryHistory") >= 0), "承诺账本只吃纯续写文本；续写不触发语音；自动重试不切掉原气泡（只滤临时消息，续写指令随 sysExtra 重带）");

  // ---- 流式打字机光标（v1.241.0，ChatGPT-Web 同构）：正在流式的气泡尾随闪烁竖条，落定即收 ----
  ok("cur.js", src.indexOf("this._typingId = aiMsg.id;") >= 0 && src.indexOf("this._typingId = null; // 光标随流式结束收掉") >= 0 && src.indexOf("it.typing = it.msg.id === this._typingId;") >= 0 && src.indexOf("this.setMessages(this.messages, { streaming: false, ghostTyping: false }); // 落定重装") >= 0, "_typingId 页面实例态驱动装配层 item.typing（不进 msg 防落库垃圾，同 md 铁律）；finish 落定即清+重装归位，cont 分支同帧自然归位");
  ok("cur.wxml", wxml.indexOf('wx:if="{{item.typing}}"') >= 0 && wxml.indexOf('class="stream-cursor"') >= 0 && wxml.indexOf("▍") >= 0, "content 区末尾（md 与纯文本分支之后）尾随光标，两种渲染模式都带");
  ok("cur.style", wxss.indexOf(".stream-cursor") >= 0 && wxss.indexOf("cursor-blink") >= 0 && wxss.indexOf("var(--wx-brand)") >= 0, "品牌色竖条 0.9s steps(1) 闪烁，--wx-brand token 收口亮暗同构");

  // ---- 深度思考（v1.246.0，SillyTavern reasoning 同构）：think 开关切 deepseek-reasoner，思考流经 onThink 折叠透出 ----
  const aiSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/ai.js", "utf-8");
  const cfgSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/config.js", "utf-8");
  const setWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxml", "utf-8");
  const setSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  ok("think.ai", aiSrc.indexOf('const model = settings.think ? "deepseek-reasoner" : settings.model;') >= 0 && aiSrc.indexOf("data: chatData(true)") >= 0 && aiSrc.indexOf("data: chatData(false)") >= 0 && aiSrc.indexOf("delta.reasoning_content") >= 0 && aiSrc.indexOf("onThink(thinkPiece, fullThink)") >= 0 && aiSrc.indexOf("msg0.reasoning_content") >= 0, "ai 层按 settings.think 切 deepseek-reasoner（流式/整段兜底两口共用 chatData 请求体，v1.423.0 原料形同款），reasoning_content 先于 content 收集经 onThink 透出，整段兜底一次性透出，非 reasoner 模型无该字段零影响");
  ok("think.chat", src.indexOf("onThink: (piece, full) =>") >= 0 && src.indexOf("aiMsg.think = thinkPending") >= 0 && src.indexOf('["renderList[" + ti + "].thinking"]: false, ["renderList[" + ti + "].thinkOpen"]: false') >= 0 && src.indexOf("onThinkTap(e)") >= 0, "chat 层思考流 120ms 节流挂 msg.think（随消息落库，重装/变体/重进都在，同 SillyTavern reasoning 语义），thinking/thinkOpen 瞬态挂 item 层；finish 落定思考中态与展开态一并收（重试轮不算，新 onThink 重新点亮）");
  ok("think.ui", wxml.indexOf('wx:if="{{item.msg.think || item.thinking}}"') >= 0 && wxml.indexOf("md-think-bar") >= 0 && wxml.indexOf("catchtap=\"onThinkTap\"") >= 0 && wxss.indexOf(".md-think") >= 0 && wxss.indexOf(".md-think-body") >= 0, "思考折叠块落 content 区首（md 渲染之前）：思考中默认展开实时流（DeepSeek 官网同构）落定收成「已深度思考 · N 字」折叠条，点条翻转展开收起；弱色左竖线淡底块亮暗双色收口");
  ok("think.cfg", cfgSrc.indexOf("think: false") >= 0 && setWxml.indexOf("深度思考") >= 0 && setSrc.indexOf("onThinkMode()") >= 0 && setSrc.indexOf("think: next") >= 0, "config 默认关；设置页「深度思考」开关行点击翻转写回 settings 本体（聊天页 onShow 刷新快照即生效，无需独立 storage 键）");
  ok("think.timeout", (aiSrc.match(/timeout: settings\.think \? 300000 : 120000/g) || []).length === 2, "深度思考放宽超时（v1.247.0）：流式主路与整段兜底两处请求 think 模式 timeout 300s（reasoner CoT 可能超 2 分钟被砍），非 think 模式仍 120s");
  ok("voice.prog", (wxml.match(/; --vp:' \+ voiceProg \+ '%'/g) || []).length === 2 && src.indexOf("onTimeUpdate") >= 0 && src.indexOf("voiceProg: 0") >= 0 && (src.match(/voiceProg: 0/g) || []).length >= 4 && wxss.indexOf(".voice-chip.playing::before") >= 0 && wxss.indexOf("width: var(--vp, 0%)") >= 0, "语音条播放进度填充（v1.248.0，iOS 微信语音条同构）：两侧语音 chip 共用 onTimeUpdate 算百分比经 --vp 下发，playing 态伪元素从左到右品牌淡粉推进（深色白系淡推进），值变化才 setData（_lastVoiceProg 守卫，以真实 duration 为准），停止/结束/失败/删除/多选删除五处收口清零，chip 建 stacking context 填充落背景上文字下");

  const storeSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  ok("anote", storeSrc.indexOf("aigf_author_note") >= 0 && storeSrc.indexOf("loadAuthorNote, saveAuthorNote") >= 0 && src.indexOf('store.loadAuthorNote()') >= 0 && src.indexOf("〔他常驻的叮嘱：") >= 0 && setWxml.indexOf("onAuthorNote") >= 0 && setSrc.indexOf("onAuthorNote(e)") >= 0 && setSrc.indexOf("store.saveAuthorNote(v)") >= 0 && setSrc.indexOf("authorNote: store.loadAuthorNote()") >= 0, "作者注释（v1.249.0，SillyTavern Author's Note 同构）：设置页 textarea 输入即存（同拍一拍后缀家族，storage 独立键），聊天页每轮请求读最新值拼进 extra「〔他常驻的叮嘱：…〕」，留空不注入零影响，模型侧常驻提示不用每次重复说");
  ok("lore.wire", storeSrc.indexOf("aigf_lorebook") >= 0 && storeSrc.indexOf("loadLorebook, saveLorebook") >= 0 && src.indexOf("const loreEntries = lorebook.parseLore(store.loadLorebook())") >= 0 && src.indexOf("lorebook.scanLore(lastUserText, loreEntries)") >= 0 && src.indexOf('if (hist[i].role === "user")') >= 0 && setWxml.indexOf("onLoreInput") >= 0 && setWxml.indexOf("loreText") >= 0 && setSrc.indexOf("onLoreInput(e)") >= 0 && setSrc.indexOf("store.saveLorebook(v)") >= 0 && setSrc.indexOf("loreText: store.loadLorebook()") >= 0, "世界书接线（v1.250.0+常驻 v1.252.0+粘滞 v1.256.0，SillyTavern Lorebook 同构）：设置页「世界书」textarea 输入即存（storage 独立键），聊天页每轮 parseLore 一次、常驻条目 pickConstant 无条件注入+触发条目扫历史最后一条他的消息 scanLore 拼进 extra——没碰到不占字数（世界书的「触发」语义），解析与扫描独立在 utils/lorebook.js 纯函数文件（lore.* 直测覆盖）");
});

asyncTests.push(async function testLoreSticky() {
  // v1.256.0 世界书粘滞（SillyTavern sticky 同构）：条目激活后下一条消息仍自动在场——
  // 他连着聊猫，第二条没提「猫」字设定也不掉，第三条自然退出。账本每轮先递减再判定在场，
  // 重复触发不刷新剩余时长（ST：consequent triggering does not refresh）。
  const lb = require("../miniprogram/utils/lorebook.js");
  // decaySticky：每轮 -1，<1 出局；非对象/负数防御
  const d1 = lb.decaySticky({ 猫: 2, 狗: 1 });
  eq("lore.sticky-decay-2", d1["猫"], 1);
  eq("lore.sticky-decay-expire", d1["狗"], undefined);
  eq("lore.sticky-decay-empty", Object.keys(lb.decaySticky({})).length, 0);
  eq("lore.sticky-decay-guard", Object.keys(lb.decaySticky(null)).length, 0);
  eq("lore.sticky-decay-garbage", Object.keys(lb.decaySticky({ 猫: "x" })).length, 0); // 非数即出局
  // pickSticky：计数>0 在场直出 v 不依赖关键词；常驻跳过；同值去重保序
  const es = lb.parseLore("猫=她养了团子\n*高亮=她的口头禅\n狗=邻居的柴犬");
  eq("lore.sticky-pick", lb.pickSticky(es, { 猫: 1, 狗: 2 }).join("|"), "她养了团子|邻居的柴犬");
  eq("lore.sticky-pick-const-skip", lb.pickSticky(es, { 高亮: 3 }).join(""), ""); // 常驻不占粘滞
  eq("lore.sticky-pick-dup", lb.pickSticky(lb.parseLore("猫=她养了团子\n喵=她养了团子"), { 猫: 1, 喵: 1 }).length, 1);
  // scanLore：hits 吐条目对象（接线写回要 k），inject 与 pickLore 壳一致
  const scan = lb.scanLore("他提到猫", es);
  eq("lore.sticky-scan-inject", scan.inject, lb.pickLore("他提到猫", es));
  eq("lore.sticky-scan-hits-k", scan.hits.map(function (e) { return e.k; }).join("|"), "猫");
  eq("lore.sticky-scan-empty", lb.scanLore("", es).hits.length, 0);
  // packHits：空数组零影响
  eq("lore.sticky-pack-empty", lb.packHits([]), "");
  // 接线：decay→在场→scan→fresh 去重合流→写回（在场条目不写回=ST 不刷新语义）
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const storeSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  ok("lore.sticky-wire", storeSrc.indexOf("aigf_lore_sticky") >= 0 && storeSrc.indexOf("loadLoreSticky, saveLoreSticky") >= 0 && src.indexOf("const stickyMap = lorebook.decaySticky(store.loadLoreSticky())") >= 0 && src.indexOf("const stickyVals = lorebook.pickSticky(loreEntries, stickyMap)") >= 0 && src.indexOf("const scan = lorebook.scanLore(lastUserText, loreEntries)") >= 0 && src.indexOf("return stickyVals.indexOf(v) < 0;") >= 0 && src.indexOf("if (stickyVals.indexOf(e.v) < 0) stickyMap[e.k] = lorebook.STICKY_ROUNDS + 1;") >= 0 && src.indexOf("store.saveLoreSticky(stickyMap)") >= 0 && src.indexOf("〔她还记得的相关设定：") >= 0, "粘滞接线：账本每轮先 decay（ST 计步），在场条目注入「〔她还记得的相关设定：…〕」不依赖关键词；触发段 fresh 过滤掉已在场的防同轮双份，只对不在场的新触发（含递归激活次级条目）写回 STICKY_ROUNDS+1——在场条目不写回即重复触发不刷新剩余时长，第三条自然退出；粘滞账本存独立键 aigf_lore_sticky");
});

asyncTests.push(async function testDigest() {
  // v1.257.0 滚动摘要（SillyTavern Summarize 同构）：窗口裁掉的旧对话攒批让模型增量重摘
  //（旧摘要+新消息一起送入，Raw 模式），脉络常驻注入，补上「今天聊了一天的整体线索」
  const dg = require("../miniprogram/utils/digest");
  const cfSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  const storeSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  const chatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const mk = (n) => Array.from({ length: n }, (_, i) => ({ id: "m" + i, role: i % 2 ? "ai" : "user", content: "c" + i }));

  eq("digest.count", dg.pendingCount(30, 0, 20), 10); // 窗口外未摘段长
  eq("digest.count-zero", dg.pendingCount(25, 5, 20), 0); // 账本已覆盖到窗口边
  eq("digest.slice", dg.pendingSlice(mk(30), 0, 20).length, 10);
  eq("digest.slice-cap", dg.pendingSlice(mk(50), 0, 20).length, 20); // 素材硬顶 20 条（最旧优先）
  ok("digest.should-first", dg.shouldDigest(mk(30), {}, 20) === true && dg.shouldDigest(mk(26), {}, 20) === false, "首摘门槛：被裁未摘条数攒够 DIGEST_BATCH(8) 才摘，不够不花请求（ST 按消息数定期触发同构）");
  ok("digest.should-next", dg.shouldDigest(mk(30), { upTo: 9, digest: "旧" }, 20) === false && dg.shouldDigest(mk(38), { upTo: 10, digest: "旧" }, 20) === true, "再摘按实际可取段判：账本已覆盖到 9 时 30 条只余 1 条不摘，38 条攒出 8 条新段才滚");
  eq("digest.msg-sys", dg.buildDigestMessages({}, ["他：a"]).length, 2);
  ok("digest.msg-roll", dg.buildDigestMessages({ digest: "旧脉络" }, ["他：a"])[0].content.indexOf("旧脉络") >= 0, "ST Raw 增量滚动：旧摘要+新消息一起送入重摘，脉络越滚越厚");
  eq("digest.msg-empty", dg.buildDigestMessages({}, [])[1].content, "（本批无新对话）"); // 防御：接线侧有门槛，纯函数兜底不炸
  ok("digest.settle", (function () { const s = dg.settleDigest({ upTo: 0 }, mk(30), 20, " 新摘 "); return s.upTo === 10 && s.digest === "新摘"; })(), "落定：digest=新摘要，upTo 推进到本批末尾（已覆盖条数），下次从这滚");
  eq("digest.pick", dg.pickDigest({ digest: "脉络x" }), "〔你们更早的对话脉络：脉络x〕");
  eq("digest.pick-empty", dg.pickDigest({}), "");
  eq("digest.to-img", dg.toDigestText({ role: "user", imgPath: "/x.jpg" }), "他：（发了一张图片）");
  ok("digest.wire", (cfSrc.indexOf("require(\"./digest\")") >= 0 || cfSrc.indexOf("conversationDomain.digest") >= 0) && cfSrc.indexOf("digest.shouldDigest(usable, state, limit)") >= 0 && cfSrc.indexOf("store.saveDigestState(digest.settleDigest(state, usable, limit, text))") >= 0 && cfSrc.indexOf("pickDigest: digest.pickDigest") >= 0 && storeSrc.indexOf("aigf_chat_digest") >= 0 && storeSrc.indexOf("loadDigestState, saveDigestState") >= 0 && chatSrc.indexOf("const digestBlock = chatFlow.pickDigest(store.loadDigestState())") >= 0 && chatSrc.indexOf("chatFlow.digestRound(this.settings, hist)") >= 0, "接线：chatFlow.digestRound 编排（非阻塞后台轮，失败静默下次再摘）+账本 aigf_chat_digest 独立键；chat 每轮 pickDigest 注入〔你们更早的对话脉络：…〕，回复成功落定后非阻塞触发 digestRound（ST non-blocking，聊天不等摘要）");

  // v1.258.0 对话脉络卡（Summarize UI 同构）：设置页只读展示+清除确认，onShow 刷新
  const setSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  const setWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxml", "utf-8");
  const setWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxss", "utf-8");
  ok("settings.digest-show", setSrc.indexOf("digestText: store.loadDigestState().digest || \"\"") >= 0 && setWxml.indexOf('wx:if="{{digestText}}" class="value digest-text">{{digestText}}') >= 0 && setWxml.indexOf("她记得的更早的聊天") >= 0 && setWxml.indexOf("还没有——聊天攒到一批被裁掉的旧消息") >= 0 && setWxss.indexOf(".digest-text") >= 0, "脉络卡只读展示：onShow 从账本刷 digestText，有摘要显全文块（digest-text 样式），无摘要显示攒批提示——摘要黑盒露出可见");
  ok("settings.digest-clear", setSrc.indexOf('title: "清除对话脉络"') >= 0 && setSrc.indexOf('confirmColor: "#fa5151"') >= 0 && setSrc.indexOf("store.saveDigestState({})") >= 0 && setSrc.indexOf("setData({ digestText: \"\" })") >= 0 && setWxml.indexOf('class="digest-clear" bindtap="onDigestClear"') >= 0, "清除走红字二次确认（她忘掉轮廓后攒新一批从头再滚），确认后账本清空+卡即隐；手动重摘不上（自动滚是日常态，个人裁剪）");
  // v1.259.0 摘要生命周期：清空聊天连脉络一起忘 + 备份往返
  ok("settings.digest-life", setSrc.indexOf("store.clearDraft(); // 清空记录连输入草稿一起清（v1.229.0，微信同款）\n          store.saveDigestState({}); // v1.259.0") >= 0 && setSrc.indexOf('digest: store.loadDigestState().digest || ""') >= 0 && setSrc.indexOf('store.saveDigestState({ upTo: 0, digest: x.digest })') >= 0, "生命周期收口：clearChat 连 saveDigestState({}) 一起清（清空=忘掉过去，摘要不能还记得已删对话）；备份出入口走 digest 字段（恢复 upTo 归 0 与新手机聊天从头对齐）");
});

asyncTests.push(async function testUnsay() {
  // v1.261.0 她撤回了一条消息（微信「打了又删」同构）：小概率、档位/轮数/冷却三重门控
  const us = require("../miniprogram/utils/unsay");
  const hit = us.decide({ tier: "low", rand: 0.01, rounds: 20, now: 1000, lastAt: 0 });
  ok("unsay.hit", hit && hit.note.indexOf("撤回") >= 0 && hit.note.indexOf("别把他没看到的内容复述出来") >= 0, "命中出戏票：note 带「撤回」灰字语义与不复述禁令（删掉的原文连模型都不知道，戏票不入账穿不了帮）");
  eq("unsay.happy", us.decide({ tier: "happy", rand: 0.001, rounds: 20, now: 1000 }), null); // 挺高兴她想说的都敢说，不演
  eq("unsay.rand", us.decide({ tier: "low", rand: 0.5, rounds: 20, now: 1000 }), null); // 概率外不演
  eq("unsay.rounds", us.decide({ tier: "low", rand: 0.01, rounds: us.MIN_ROUNDS - 1, now: 1000 }), null); // 轮数不够没有语境
  eq("unsay.cool-in", us.decide({ tier: "low", rand: 0.01, rounds: 20, now: us.COOLDOWN_MS, lastAt: 1 }), null); // 冷却期内（now-lastAt=4h-1s）不出
  ok("unsay.cool-out", !!us.decide({ tier: "low", rand: 0.01, rounds: 20, now: us.COOLDOWN_MS + 1, lastAt: 1 }), "冷却卡点过线（整 4h）即恢复出票");
  eq("unsay.chance-table", us.CHANCE.happy, 0); // 档位表：happy 恒 0
  const usStoreSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  const usChatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const usComposerSrc = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");
  const usCfSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  ok("unsay.wire", usCfSrc.indexOf("const unsay = require(\"./unsay\")") >= 0 && usCfSrc.indexOf("mood.moodTier(m).key") >= 0 && usCfSrc.indexOf("pat, maybeUnsay,") >= 0 && usStoreSrc.indexOf("aigf_chat_unsay") >= 0 && usStoreSrc.indexOf("loadUnsayAt, saveUnsayAt") >= 0 && usChatSrc.indexOf("chatFlow.maybeUnsay({ rand: Math.random(), lastAt: store.loadUnsayAt(), rounds: hist.length })") >= 0 && (usChatSrc.indexOf('role: "pat", content: "她撤回了一条消息"') >= 0 || (usChatSrc.indexOf("messageComposer.pat") >= 0 && usComposerSrc.indexOf("function pat") >= 0)) && usChatSrc.indexOf("store.saveUnsayAt(u.at)") >= 0 && usChatSrc.indexOf("(this._patPending || \"\") + (this._payReturn || \"\") + (this._cityShift || \"\") + (this._spanHint || \"\") + (this._dayArc || \"\") + (this._futureHint || \"\") + (this._visitHint || \"\") + unsayNote +") >= 0 && usChatSrc.indexOf("!this._variantsPending") >= 0, "接线：chatFlow.maybeUnsay 档位取她当前心情；chat 回复前小概率落灰字行（pat 家族不进 LLM 历史）+note 并进本轮 sysExtra；重答/续写/自动重试不演；4h 冷却账 aigf_chat_unsay 独立键跨开关页有效");
  // 她发红包（v1.264.0，微信 对方发红包 同构）：小概率回复前先落她发的红包卡（role:"ai"
  // 进 LLM 历史），sysExtra 轻锚「发了、等拆、别把钱挂嘴边」；72h 冷却账独立键
  const rp = require("../miniprogram/utils/redpacket.js");
  eq("rp.rounds", rp.decide({ tier: "upset", rand: 0.01, rounds: rp.MIN_ROUNDS - 1, now: 1000 }), null); // 轮数不够没有语境
  eq("rp.cool-in", rp.decide({ tier: "upset", rand: 0.01, rounds: 30, now: rp.COOLDOWN_MS, lastAt: 1 }), null); // 冷却期内（72h-1s）不发
  ok("rp.cool-out", !!rp.decide({ tier: "upset", rand: 0.01, pick: 0, rounds: 30, now: rp.COOLDOWN_MS + 1, lastAt: 1 }), "冷却卡点过线（整 72h）即恢复出手");
  eq("rp.rand", rp.decide({ tier: "good", rand: 0.5, rounds: 30, now: 1000 }), null); // 概率外不发
  const rpHit = rp.decide({ tier: "upset", rand: 0.01, pick: 0, rounds: 30, now: 1000 });
  ok("rp.hit", rpHit && rpHit.amount === 5.2 && rpHit.note === "别生气了嘛", "命中出票：pick=0 定值复现 upset 档首个吉利金额+首条留言");
  const rpFlat = rp.decide({ tier: "flat", rand: 0.01, pick: 0.9, rounds: 30, now: 1000 });
  ok("rp.flat", rpFlat && rpFlat.amount === 8.88 && rpFlat.note === "买杯奶茶", "flat 档单金额单留言：平淡时偶尔买杯奶茶");
  ok("rp.amounts", rp.TABLE.upset.amounts.indexOf(13.14) >= 0 && rp.TABLE.happy.amounts.indexOf(66.66) >= 0 && rp.TABLE.upset.amounts.length === rp.TABLE.upset.notes.length, "档位金额词表：哄人偏和好数字（5.20/13.14/66.66），高兴偏分喜，金额留言一一对应");
  ok("rp.note", rp.NOTE.indexOf("别把钱数挂在嘴边") >= 0 && rp.NOTE.indexOf("等他拆") >= 0, "sysExtra 轻锚：发了、等拆、别把钱挂嘴边（红包卡留言他点开就能看到）");
  const rpChatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const rpWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const rpWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  const rpCfSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  ok("rp.wire", (rpCfSrc.indexOf('require("./redpacket")') >= 0 || rpCfSrc.indexOf("messageDomain.redpacket") >= 0) && rpCfSrc.indexOf("maybeRedpacket,") >= 0 && usStoreSrc.indexOf("aigf_chat_redpacket") >= 0 && usStoreSrc.indexOf("loadRedpacketAt, saveRedpacketAt") >= 0 && rpChatSrc.indexOf("chatFlow.maybeRedpacket({ rand: Math.random(), pick: Math.random(), lastAt: store.loadRedpacketAt(), rounds: hist.length })") >= 0 && rpChatSrc.indexOf("store.saveHistory(hist); // 红包先入账") >= 0 && rpChatSrc.indexOf("store.saveRedpacketAt(r.at)") >= 0 && rpChatSrc.indexOf('content: "[红包] 「" + r.note + "」"') >= 0 && rpChatSrc.indexOf("+ unsayNote + redSys +") >= 0, "接线：chatFlow.maybeRedpacket 档位取她当前心情；chat 回复前落 role:\"ai\" 红包卡（进 LLM 历史）+落卡立即 saveHistory（流式失败红包也在账）+NOTE 并进本轮 sysExtra；72h 冷却账 aigf_chat_redpacket 独立键");
  ok("rp.guard", rpChatSrc.indexOf("let redSys = \"\"") >= 0 && rpChatSrc.split("!cont && attempt0 === 0 && !this._variantsPending").length - 1 >= 2, "同 unsay 守卫：重答轮/续写轮/自动重试不重演");
  ok("rp.wxml", rpWxml.indexOf('wx:if="{{item.msg.red && !item.msg.recalled}}" class="red-card" data-id="{{item.msg.id}}" bindtap="onRedTap"') >= 1 && rpWxml.indexOf("我已领取") >= 0 && rpWxml.indexOf("item.msg.content !== '' && !item.msg.voicePath && !item.msg.red") >= 0, "她侧橙卡镜像（我已领取/待领取状态字），content 文字层避让防双份；v1.410.0 起语音同链排除（语音正文收进长按转文字）");
  ok("rp.flip", rpWxml.indexOf('wx:if="{{openRed}}" class="rp-mask"') >= 0 && rpWxml.indexOf('catchtap="onRedOpen"') >= 0 && rpWxml.indexOf("rp-amt") >= 0 && rpWxml.indexOf("onRedClose") >= 0, "拆红包浮层：封面「開」钮→点开→金额落袋，遮罩/关闭收起");
  ok("rp.wxss", rpWxss.indexOf(".rp-flip") >= 0 && rpWxss.indexOf(".rp-amt") >= 0 && rpWxss.indexOf("#e6543c") >= 0, "浮层样式：橙红封面+金额落袋");
  ok("rp.split", rpChatSrc.indexOf('if (m.role !== "user") {') >= 0 && rpChatSrc.indexOf('title: "心意红包"') >= 0, "onRedTap 按 role 分流：她发的进拆红包浮层，我发的保持金额详情");
});

asyncTests.push(async function testHerpat() {
  // 她拍了拍你（v1.265.0，微信「对方拍了拍你」同构）：小概率回复前先伸手拍他一下，pat 家族
  // 灰字行（不进 LLM 历史），sysExtra 轻锚自然接住；他拍她早就有（v1.8.1/v1.204），补双向另一侧
  const hp = require("../miniprogram/utils/herpat.js");
  const usStoreSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  const rpChatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  eq("hp.rounds", hp.decide({ tier: "happy", rand: 0.01, rounds: hp.MIN_ROUNDS - 1, now: 1000 }), null); // 拍是熟络后的动作
  eq("hp.cool-in", hp.decide({ tier: "happy", rand: 0.01, rounds: 30, now: hp.COOLDOWN_MS, lastAt: 1 }), null); // 冷却期内不发
  ok("hp.cool-out", !!hp.decide({ tier: "happy", rand: 0.01, pick: 0, rounds: 30, now: hp.COOLDOWN_MS + 1, lastAt: 1 }), "冷却卡点过线（整 6h）即恢复出手");
  eq("hp.rand", hp.decide({ tier: "good", rand: 0.5, rounds: 30, now: 1000 }), null); // 概率外不拍
  eq("hp.upset", hp.decide({ tier: "upset", rand: 0, rounds: 30, now: 1000 }), null); // 气头上碰都不想碰，恒不拍
  const hpHit = hp.decide({ tier: "happy", rand: 0.01, pick: 0, rounds: 30, now: 1000 });
  ok("hp.hit", hpHit && hpHit.text === "她拍了拍你的肩膀", "命中出票：pick=0 定值复现首拍法「肩膀」");
  const hpPick = hp.decide({ tier: "happy", rand: 0.01, pick: 0.9, rounds: 30, now: 1000 });
  ok("hp.pick", hp.ACTIONS.length >= 5 && hp.ACTIONS.indexOf(hpPick.text.replace("她拍了拍你的", "")) >= 0, "拍法词表：微信「拍了拍你的 xxx」格式随档位随机走");
  ok("hp.note", hp.NOTE.indexOf("别郑重其事") >= 0 && hp.NOTE.indexOf("亲昵的小动作") >= 0, "sysExtra 轻锚：拍了拍、别郑重其事地提起（微信里被拍也没人郑重聊起）");
  const hpCfSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  ok("hp.wire", (hpCfSrc.indexOf('require("./herpat")') >= 0 || hpCfSrc.indexOf("messageDomain.herpat") >= 0) && hpCfSrc.indexOf("maybeHerpat,") >= 0 && usStoreSrc.indexOf("aigf_chat_herpat") >= 0 && usStoreSrc.indexOf("loadHerpatAt, saveHerpatAt") >= 0 && rpChatSrc.indexOf("chatFlow.maybeHerpat({ rand: Math.random(), pick: Math.random(), lastAt: store.loadHerpatAt(), rounds: hist.length })") >= 0 && rpChatSrc.indexOf('content: p.text') >= 0 && rpChatSrc.indexOf("store.saveHerpatAt(p.at)") >= 0 && rpChatSrc.indexOf("patSys +") >= 0, "接线：chatFlow.maybeHerpat 档位取她当前心情；chat 回复前落 role:\"pat\" 灰字行（pat 家族直出不改 wxml）+NOTE 并进本轮 sysExtra；6h 冷却账 aigf_chat_herpat 独立键");
  ok("hp.guard", rpChatSrc.split("!cont && attempt0 === 0 && !this._variantsPending").length - 1 >= 3, "同 unsay/红包守卫：重答轮/续写轮/自动重试不重演");
});

asyncTests.push(async function testDice() {
  // v1.266.0 骰子/猜拳（微信表情面板彩蛋同构）：他点面板甩一个，回复前她也甩一个回来
  //（role:"ai" 带 type 进 LLM 历史，同红包先例），note 带胜负并进 sysExtra 轻锚；游戏轮
  // 命中排他：撤回/红包/拍一拍三家自发戏码不重演。无冷却账（玩就玩，零 store 改动）。
  const d = require("../miniprogram/utils/dice.js");
  ok("dp.roll", d.rollValue("dice", 0) === 1 && d.rollValue("dice", 0.5) === 4 && d.rollValue("dice", 0.99) === 6 && d.rollValue("rps", 0) === 1 && d.rollValue("rps", 0.5) === 2 && d.rollValue("rps", 0.9) === 3, "rollValue 定值可复现：骰子 1-6 / 猜拳 1-3");
  let inRange = true;
  for (let i = 0; i < 100; i++) { const v = d.rollValue("dice", i / 100); if (v < 1 || v > 6) inRange = false; const r = d.rollValue("rps", i / 100); if (r < 1 || r > 3) inRange = false; }
  ok("dp.range", inRange, "100 档 rand 全程不越界");
  ok("dp.rps", d.RPS.length === 3 && d.RPS[0] === "石头" && d.RPS[1] === "剪刀" && d.RPS[2] === "布", "猜拳三态词表（微信同款）");

  const a = d.decide({ tier: "flat", rand: 0.1, vrand: 0.5, kind: "dice", his: 2, rounds: 20 });
  ok("dp.hit", a && a.value === 4 && a.text === "[骰子] 4" && a.note.indexOf("骰子") >= 0 && a.note.indexOf("2点") >= 0 && a.note.indexOf("4点") >= 0 && a.note.indexOf("别当真赌注") >= 0 && a.note.indexOf("调侃") >= 0, "hit 带双方点数+胜负+「别当真赌注/别把钱挂嘴边」分寸锚");
  const b = d.decide({ tier: "flat", rand: 0.1, vrand: 0.5, kind: "rps", his: 1, rounds: 20 });
  ok("dp.rps-lose", b && b.text === "[猜拳] 剪刀" && b.note.indexOf("你出了剪刀") >= 0 && b.note.indexOf("这把你输了") >= 0, "他石头她剪刀=他赢（(his-value+3)%3===2 微信猜拳规则）");
  const c = d.decide({ tier: "flat", rand: 0.1, vrand: 0.5, kind: "rps", his: 3, rounds: 20 });
  ok("dp.rps-win", c && c.note.indexOf("这把你赢了") >= 0, "他布她剪刀=她赢");
  ok("dp.draw", d.decide({ tier: "flat", rand: 0.1, vrand: 0.5, kind: "rps", his: 2, rounds: 20 }).note.indexOf("平") >= 0, "同拳平局也有话接");
  ok("dp.upset", d.decide({ tier: "upset", rand: 0.01, vrand: 0.5, kind: "dice", his: 1, rounds: 20 }) === null, "upset 恒不接——气头上没心思玩");
  ok("dp.rounds", d.decide({ tier: "flat", rand: 0.1, vrand: 0.5, kind: "dice", his: 1, rounds: 2 }) === null, "轮数不够不接（MIN_ROUNDS 3）");
  ok("dp.out", d.decide({ tier: "flat", rand: 0.99, vrand: 0.5, kind: "dice", his: 1, rounds: 20 }) === null && d.decide({ tier: "happy", rand: 0.95, vrand: 0.5, kind: "dice", his: 1, rounds: 20 }) === null, "概率外不接（flat 0.7 / happy 0.9 卡点）");
});

asyncTests.push(async function testDiceWire() {
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  const cp = require("fs").readFileSync(__dirname + "/chat-page.js", "utf-8");
  ok("dp.tail", src.indexOf('tailMsg.type === "dice"') >= 0 && src.indexOf('tailMsg.type === "rps"') >= 0 && src.indexOf("chatFlow.maybeDice({ rand: Math.random(), vrand: Math.random(), kind: tailMsg.type, his: tailMsg.value, rounds: hist.length })") >= 0 && src.indexOf("她上一把已经在账") >= 0, "tail 守卫：账本尾条是他的骰子/猜拳才接，自动重试不重甩");
  ok("dp.wire", src.indexOf('role: "ai", type: d.kind, value: d.value') >= 0 && src.indexOf("content: d.text") >= 0 && src.indexOf("store.saveHistory(hist);") >= 0 && (cf.indexOf('require("./dice")') >= 0 || cf.indexOf("messageDomain.dice") >= 0) && cf.indexOf("dice.decide") >= 0 && cf.indexOf("maybeDice,") >= 0, "接线：她甩的 role:\"ai\" 带 type 进 LLM 历史+落账立即 saveHistory；chatFlow.maybeDice 包装器+exports");
  ok("dp.excl", src.split("&& !diceSys").length - 1 === 10 && src.indexOf("patSys + diceSys") >= 0, "游戏轮排他：diceSys 命中则撤回/红包/拍一拍/她来电/她发名片/她发位置/她分享歌/她转账/她发文件/她转链接十家守卫全跳过，note 并进 extra 拼接链");
  ok("dp.entry", src.indexOf('onDiceTap() { this.sendGame("dice")') >= 0 && src.indexOf('onRpsTap() { this.sendGame("rps")') >= 0 && src.indexOf("game.rollValue(kind, Math.random())") >= 0 && src.indexOf("smileOpen: false") >= 0, "入口：点即甩出（随机值当场定死）+面板收起，content 文字层给模型看");
  ok("dp.wxml", wxml.indexOf("emoji-extras") >= 0 && wxml.indexOf('bindtap="onDiceTap"') >= 0 && wxml.indexOf('bindtap="onRpsTap"') >= 0 && (wxml.match(/dice-grid pips-/g) || []).length === 2 && (wxml.match(/!item\.msg\.type/g) || []).length === 2 && wxml.indexOf("wx:elif=\"{{item.msg.content === ''}}\" class=\"dots\"") >= 0, "两侧气泡骰面/拳面+文字层避让 type；pending dots 改 elif 不误显");
  ok("dp.wxss", wxss.indexOf(".emoji-extras") >= 0 && wxss.indexOf(".dice-face") >= 0 && wxss.indexOf(".pips-1 .d5") >= 0 && wxss.indexOf(".pips-6 .d9") >= 0 && wxss.indexOf(".rps-face") >= 0, "CSS 九宫点骰面（pips-N 点位亮子）+面板快捷行样式");
  ok("dp.chatpage", cp.indexOf("maybeDice: () => null") >= 0, "chat-page 概率门家族 stub 铁律：maybeDice 同 unsay/redpacket/herpat 钉死防随机命中顶断言");
});

asyncTests.push(async function testCallin() {
  // v1.267.0 她主动打来语音电话（微信「对方邀请你语音通话」同构）：回复前小概率她直接来电
  // ——来电是这轮回复的替代（弹浮条本轮不回话），接听→通话页她先开口，拒接→落灰字「未接听」。
  const d = require("../miniprogram/utils/callin.js");
  ok("ci.gate", d.decide({ tier: "flat", rand: 0.01, pick: 0, rounds: 5, now: 100000, lastAt: 0 }) === null && d.decide({ tier: "flat", rand: 0.01, pick: 0, rounds: 30, now: 100000, lastAt: 90000 }) === null && d.OPENERS.length === 4 && d.MIN_ROUNDS === 12, "门控：轮数不够不来电（MIN_ROUNDS 12 半熟不熟直接来电很冒昧）+24h 冷却+词表 4 条");
  const a = d.decide({ tier: "upset", rand: 0.01, pick: 0, rounds: 30, now: 100000, lastAt: 0 });
  ok("ci.hit", a && a.opener === "喂？" && a.note.indexOf("她主动打来了语音电话") >= 0 && a.note.indexOf("口语短句，一次一两句") >= 0 && a.note.indexOf("别郑重其事地提起") >= 0 && a.note.indexOf("别把这通电话说成打扰") >= 0, "hit 带接起开场白+通话语境轻锚（口语短句/别说成打扰/别郑重其事）");
  ok("ci.upset", d.CHANCE.upset > d.CHANCE.flat && d.CHANCE.upset > d.CHANCE.good, "upset 高位（0.12）：带情绪反而更想打电话当面说清，同红包和好诉求逻辑");
  ok("ci.out", d.decide({ tier: "flat", rand: 0.05, pick: 0, rounds: 30, now: 100000, lastAt: 0 }) === null, "概率外不来电（flat 0.03 卡点）");

  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const composer = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");
  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  const st = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  const cp = require("fs").readFileSync(__dirname + "/../test/chat-page.js", "utf-8");
  ok("ci.wire", src.indexOf("chatFlow.maybeCallin({ rand: Math.random(), pick: Math.random(), lastAt: store.loadCallinAt(), rounds: hist.length })") >= 0 && src.indexOf("store.saveCallinAt(Date.now());") >= 0 && src.indexOf("this.setData({ callin: { open: true, opener: ci.opener, note: ci.note } });") >= 0 && src.indexOf("this.setData({ callin: { open: true, opener: ci.opener, note: ci.note } });\n      return;") >= 0, "接线：来电是这轮回复的替代——弹浮条立即 return 本轮不回话，冷却账落账");
  ok("ci.excl", src.indexOf("!this._variantsPending && !diceSys && !contactSys && !locSys && !songSys && !paySys) {\n    const ci = chatFlow.maybeCallin") >= 0, "守卫串同家族：重答轮/续写轮/变体挂账/自动重试不演，骰子局/名片/位置/分享歌/转账九家优先（命中不来电，v1.271 paySys 同步）");
  ok("ci.answer", (src.indexOf('wx.setStorageSync("callIncoming", { opener: c.opener || "喂？", note: c.note || "" });') >= 0 || src.indexOf('handoffs.put("callIncoming"') >= 0) && src.indexOf('wx.navigateTo({ url: "/pages/call/call?mode=incoming" });') >= 0 && (src.indexOf('content: "未接听——她给你打了个语音通话"') >= 0 || (src.indexOf("messageComposer.missedCall") >= 0 && composer.indexOf("function missedCall") >= 0)) && (src.indexOf('role: "pat", content: "未接听') >= 0 || composer.indexOf('role: "pat"') >= 0), "浮条两钮：接听→交接键（opener/note）进通话页她先开口；拒接→灰字「未接听」（pat 家族不进 LLM，微信通话记录行同构）");
  ok("ci.store", st.indexOf('const CALLIN_KEY = "aigf_chat_callin";') >= 0 && st.indexOf("loadCallinAt, saveCallinAt,") >= 0 && (cf.indexOf('require("./callin")') >= 0 || cf.indexOf("messageDomain.callin") >= 0) && cf.indexOf("callin.decide") >= 0 && cf.indexOf("maybeCallin,") >= 0, "24h 冷却账 store 独立键跨开关页有效；chatFlow.maybeCallin 包装器+exports");
  ok("ci.chatpage", cp.indexOf("maybeCallin: () => null") >= 0, "chat-page 概率门家族第五员钉死（maybeCallin stub）");

  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  const callSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/call/call.js", "utf-8");
  ok("ci.banner", wxml.indexOf('wx:if="{{callin.open}}"') >= 0 && wxml.indexOf("她邀请你语音通话") >= 0 && wxml.indexOf('bindtap="callinAnswer"') >= 0 && wxml.indexOf('bindtap="callinDecline"') >= 0 && wxml.indexOf('binderror="onAvatarErr"') >= 0, "来电浮条（微信「对方邀请你语音通话」同构）：头像+文案+接听/挂断，头像加载失败走既有降级");
  ok("ci.wxss", wxss.indexOf(".callin-bar") >= 0 && wxss.indexOf(".callin-act.answer") >= 0 && wxss.indexOf(".callin-act.decline") >= 0 && wxss.indexOf("#07c160") >= 0, "浮条样式：微信绿接听/红挂断");
  ok("ci.call", callSrc.indexOf("onLoad(options)") >= 0 && callSrc.indexOf('options.mode === "incoming"') >= 0 && (callSrc.indexOf('wx.setStorageSync("callIncoming", "");') >= 0 || callSrc.indexOf('handoffs.take("callIncoming")') >= 0) && callSrc.indexOf("this.transcript.push({ role: \"ai\", content: ci.opener, ts: Date.now() });") >= 0 && callSrc.indexOf("this.speak(ci.opener);") >= 0 && callSrc.indexOf("CALL_EXTRA + (this.callinExtra || \"\")") >= 0, "通话页收她来电：接通即聊不振铃，开场白直出上屏+进 transcript（她说过的话在账里）+TTS 念出，语境轻锚并进通语境叮嘱，消费即删交接键");
});

asyncTests.push(async function testCall() {
  // v1.262.0 语音通话（微信 →语音通话 同构）：⊕ 面板进全屏通话页，免提打字说给她听，
  // 她的回应短句直出+TTS 念出来；挂断整段走 callTranscript 交接回聊天页统一入账
  const appJson = require("fs").readFileSync(__dirname + "/../miniprogram/app.json", "utf-8");
  const callSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/call/call.js", "utf-8");
  const callWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/call/call.wxml", "utf-8");
  const callJson = require("fs").readFileSync(__dirname + "/../miniprogram/pages/call/call.json", "utf-8");
  const chatWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const chatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");

  ok("call.files", appJson.indexOf('"pages/call/call"') >= 0 && callJson.indexOf('"navigationStyle": "custom"') >= 0 && callWxml.indexOf("call-hangup") >= 0 && callWxml.indexOf("等待对方接听") >= 0, "通话页四件套+app.json 注册：全屏深底（navigationStyle custom），振铃/计时/挂断键同构");
  ok("call.extra", callSrc.indexOf("【你们正在语音通话中】这不是打字聊天") >= 0 && callSrc.indexOf("口语、短句") >= 0 && callSrc.indexOf("一次只说一两句") >= 0, "通语境叮嘱 sysExtra 每轮带：电话里口语短句不说长篇（微信通话无字幕的说话节奏）");
  ok("call.wire", callSrc.indexOf('chatFlow.buildPayload(this.settings, this.hist.concat(this.transcript), null, CALL_EXTRA + (this.callinExtra || ""))') >= 0 && callSrc.indexOf("ai.chatStream({") >= 0 && callSrc.indexOf("this.streamHandle.abort()") >= 0 && callSrc.indexOf('tts.synthesize(text, this.settings.siliconKey || "")') >= 0 && (callSrc.indexOf("wx.setStorageSync(\"callTranscript\", { messages: this.transcript, duration })") >= 0 || callSrc.indexOf('handoffs.put("callTranscript"') >= 0) && callSrc.indexOf("onUnload() {\n    this.hangup(true);") >= 0, "通话一轮全走编排层 payload（图降级文字占位）+chatStream 流式收整段；挂断 abort 保留已生成部分（她话说到一半被打断，账里是她已出口的话）+整段落交接，onUnload 兜底同收（防返回手势漏交接）");
  ok("call.plus", chatWxml.indexOf('bindtap="onPlusCall"') >= 0 && chatWxml.indexOf('class="plus-icon-svg"') >= 0 && chatWxml.indexOf("语音通话") >= 0 && chatSrc.indexOf('wx.navigateTo({ url: "/pages/call/call", fail() {} })') >= 0, "⊕ 面板第六格语音通话入口（v1.429.4 图标换内联 SVG），点击进全屏通话页");
  ok("call.consume", chatSrc.indexOf("consumeCallTranscript() {") >= 0 && (chatSrc.indexOf('wx.removeStorageSync("callTranscript")') >= 0 || chatSrc.indexOf('handoffs.take("callTranscript")') >= 0) && chatSrc.indexOf('(m.role === "user" || m.role === "ai") && m.content') >= 0 && chatSrc.indexOf('role: "pat", content: "通话时长 " + call.duration') >= 0 && chatSrc.indexOf("if (this.data.streaming || this.unloaded) return;") >= 0 && chatSrc.indexOf("this.consumeCallTranscript();") >= 0, "聊天页 onShow 统一入账（唯一写入门）：通话原话逐条进账本（她记得聊过什么），尾落灰字「通话时长 xx:xx」（pat 家族不进 LLM，微信通话记录行同构）；流式中不插交接键留着下轮再消费零丢失");
  ok("call.no-write", callSrc.indexOf("saveHistory") < 0 && callSrc.indexOf("store.loadHistory()") >= 0, "通话页零直写账本：只读 loadHistory 快照，写入只发生在聊天页 setMessages 门（铁律）；写入门断言防后续改挂");
  eq("call.fmt", (callSrc.indexOf('return (m < 10 ? "0" + m : "" + m) + ":" + (s < 10 ? "0" + s : "" + s);') >= 0), true); // 时长两位补零 mm:ss（微信通话计时同款）
  ok("call.speaker", callWxml.indexOf("call-btns") >= 0 && callWxml.indexOf('bindtap="onSpeaker"') >= 0 && callWxml.indexOf("data:image/svg+xml;base64") >= 0 && callSrc.indexOf("onSpeaker() {") >= 0 && callSrc.indexOf("store.saveEarpiece(!on)") >= 0 && callSrc.indexOf("store.loadEarpiece()") >= 0 && callSrc.indexOf("wx.setInnerAudioOption({ speakerOn: on, fail() {} })") >= 0, "底部双圆钮（v1.429.6，微信语音通话同款：挂断红左+免提白右，图标内联 SVG）：免提态与设置页「听筒播放语音」同一 storage 键反相，进通话按存量生效+翻转即存+setInnerAudioOption 即时切换（下句 TTS 跟随），微信式静默换态不弹 toast");
});

asyncTests.push(async function testContactShare() {
  // v1.268.0 她分享朋友的名片（微信「推荐名片」同构）：他聊到她的朋友时，她偶尔顺手把
  // 那个朋友的名片发过来——名片是「我给你引荐一下」的动作，内容全来自人物志 friends 卷
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatflow.js", "utf-8");
  const store = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  const contact = require("../miniprogram/utils/contact.js");

  // 引擎：语境优先（他提到谁就发谁的名片，微信引荐同款）+pick 定值可复现+三卡点全 null
  eq("ct.decide", JSON.stringify([
    contact.decide({ rounds: 4, tier: "flat", rand: 0.05, pick: 0, content: "阿棠最近怎么样", lastAt: 0 })?.contact.name,
    contact.decide({ rounds: 4, tier: "flat", rand: 0.05, pick: 0.9, content: "今天好累", lastAt: 0 })?.contact.name,
    contact.decide({ rounds: 3, rand: 0.05, lastAt: 0 }),
    contact.decide({ rounds: 4, rand: 0.05, lastAt: Date.now() }),
    contact.decide({ rounds: 4, tier: "flat", rand: 0.09, lastAt: 0 }),
    contact.decide({ rounds: 4, tier: "upset", rand: 0.02, lastAt: 0, content: "老周说了啥" })?.contact.name
  ]), '["阿棠","小鹿",null,null,null,"老周"]');
  ok("ct.words", ["阿棠", "老周", "方姐", "圆圆", "小鹿"].every((n) => contact.CONTACTS.some((c) => c.name === n && c.line)), "词表锚：五张名片全来自人物志 friends 卷（阿棠/老周/方姐/圆圆/小鹿），导语是她自己的一句话");
  ok("ct.note", (() => { const r = contact.decide({ rounds: 4, rand: 0.05, pick: 0, content: "x", lastAt: 0 }); return r.text === "[名片] 阿棠" && r.note.indexOf("发名片是顺手一引荐") >= 0 && r.note.indexOf("别郑重其事") >= 0; })(), "note 轻锚：发名片是引荐不是介绍信——一句话带过关系，别郑重其事（微信里没人发名片配三段说明文）");
  ok("ct.wire", src.indexOf('chatFlow.maybeContact({ rand: Math.random(), pick: Math.random(), lastAt: store.loadContactAt(), rounds: hist.length, content: tailMsg.content })') >= 0 && src.indexOf('role: "ai",\n        contact: { name: ct.contact.name') >= 0 && src.indexOf("store.saveHistory(hist); // 名片先入账") >= 0 && src.indexOf("store.saveContactAt(Date.now());") >= 0 && (cf.indexOf('require("./contact")') >= 0 || cf.indexOf("messageDomain.contact") >= 0) && cf.indexOf("maybeContact,") >= 0, "接线：名片卡 role:\"ai\" 带 contact 进 LLM 历史（她真实分享过要被记住，同红包先例）+落账立即 saveHistory+48h 冷却账；chatFlow.maybeContact 包装器+exports");
  ok("ct.guard", src.split("&& !contactSys").length - 1 === 9 && src.indexOf("diceSys + contactSys") >= 0, "守卫：重答轮/续写轮/变体挂账/自动重试不演；骰子局优先（tail 段 !diceSys 才发名片），callin/unsay/red/pat/位置/分享歌/转账/文件/链接九段守卫全带 !contactSys 同轮不互顶，note 并进 extra 拼接链");
  ok("ct.store", store.indexOf('const CONTACT_KEY = "aigf_chat_contact";') >= 0 && store.indexOf("loadContactAt, saveContactAt,") >= 0, "48h 冷却账独立键 aigf_chat_contact，跨开关页仍有效");
  ok("ct.wxml", wxml.indexOf('class="ct-card" bindtap="onContactTap" data-idx="{{index}}"') >= 0 && wxml.indexOf("{{item.msg.contact.name[0]}}") >= 0 && wxml.indexOf('class="ct-badge">名片') >= 0 && wxml.indexOf('wx:if="{{item.ctOpen && item.msg.contact}}" class="ct-line"') >= 0 && wxml.indexOf("!item.msg.type && !item.msg.contact") >= 0, "名片卡：灰白卡+首字头像块+名字/身份行+「名片」徽标，点卡展开她的导语（ct-line 人物志原文级）；content 文字层避让防 [名片] 占位双份出");
  ok("ct.wxss", wxss.indexOf(".ct-card {") >= 0 && wxss.indexOf(".ct-ava {") >= 0 && wxss.indexOf(".ct-badge {") >= 0 && wxss.indexOf(".ct-line {") >= 0, "名片卡样式：微信灰白卡同构，头像块/徽标/导语小字齐备");
  ok("ct.chatpage", require("fs").readFileSync(__dirname + "/chat-page.js", "utf-8").indexOf("maybeContact: () => null") >= 0, "chat-page 概率门家族第六员钉死（对话轮数已过语境门，stub 保确定性，接线锚点归 smoke）");
});

asyncTests.push(async function testHerloc() {
  // v1.269.0 她发位置（微信「对方发来位置」同构）：他问她在哪/说等你/要来接时，她偶尔把
  // 此刻真实待的地方发过来——地点全从她的人物志来，地址行是人物志风的细节锚
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatflow.js", "utf-8");
  const store = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  const hl = require("../miniprogram/utils/herloc.js");

  eq("hl.decide", JSON.stringify([
    hl.decide({ rounds: 4, tier: "flat", rand: 0.2, pick: 0.2, content: "你到哪了", lastAt: 0 })?.location.name,
    hl.decide({ rounds: 4, rand: 0.2, pick: 0, content: "今天好累", lastAt: 0 }),
    hl.decide({ rounds: 3, rand: 0.2, lastAt: 0 }),
    hl.decide({ rounds: 4, rand: 0.2, lastAt: Date.now() }),
    hl.decide({ rounds: 4, rand: 0.9, content: "等你", lastAt: 0 }),
    hl.decide({ rounds: 4, tier: "good", rand: 0.4, pick: 0.9, content: "我来接你" })?.location.name
  ]), '["公司 · 游戏大楼",null,null,null,null,"地铁上"]');
  ok("hl.words", ["家", "公司", "茶水间", "肠粉店", "江边", "地铁"].every((k) => hl.SPOTS.some((s) => s.name.indexOf(k) >= 0 && s.address)), "词表锚：六个地点全从她的人物志来（燕子合租的家/公司工位/茶水间/老城区肠粉店/江边/地铁），地址行是人物志细节锚");
  ok("hl.trig", ["在哪", "等你", "来接", "导航"].every((t) => hl.TRIGGERS.some((x) => x.indexOf(t) >= 0)) && hl.decide({ rounds: 4, rand: 0, content: "晚饭吃什么", lastAt: 0 }) === null, "接招式语境门：TRIGGERS（在哪/等你/来接/导航等）不命中恒 null——没人问发定位很怪");
  ok("hl.note", (() => { const r = hl.decide({ rounds: 4, rand: 0.2, pick: 0, content: "你在哪", lastAt: 0 }); return r.text === "[位置] 家 · 两室一厅" && r.note.indexOf("真实待的地方") >= 0 && r.note.indexOf("别郑重其事") >= 0; })(), "note 轻锚：照坐标说话别念导游词，别郑重其事问「你要来吗」——她发定位就是让你知道她在哪");
  ok("hl.wire", src.indexOf('chatFlow.maybeHerloc({ rand: Math.random(), pick: Math.random(), lastAt: store.loadHerlocAt(), rounds: hist.length, content: tailMsg.content })') >= 0 && src.indexOf('role: "ai",\n        location: { name: hl.location.name') >= 0 && src.indexOf("store.saveHistory(hist); // 位置先入账") >= 0 && src.indexOf("store.saveHerlocAt(Date.now());") >= 0 && (cf.indexOf('require("./herloc")') >= 0 || cf.indexOf("messageDomain.herloc") >= 0) && cf.indexOf("maybeHerloc,") >= 0, "接线：位置卡 role:\"ai\" 带 location 进 LLM 历史（她真实在的地方要被记住，同红包先例）+落账立即 saveHistory+24h 冷却账；chatFlow.maybeHerloc 包装器+exports");
  ok("hl.guard", src.split("&& !locSys").length - 1 === 9 && src.indexOf("contactSys + locSys") >= 0, "守卫：重答轮/续写轮/变体挂账/自动重试不演；骰子局/名片局优先（tail 段 !diceSys && !contactSys 才发位置），分享歌/转账/文件/链接门+callin/unsay/red/pat 四段守卫全带 !locSys 同轮不互顶，note 并进 extra 拼接链");
  ok("hl.wxml", wxml.indexOf('wx:if="{{item.msg.location && !item.msg.recalled}}" class="loc-card"') >= 0, "位置卡零改镜像：loc-card 两侧共用（用户侧 v1.224 卡按 msg.location 渲染不看 role），她侧落 location 消息即上屏");
  ok("hl.store", store.indexOf('const HERLOC_KEY = "aigf_chat_herloc";') >= 0 && store.indexOf("loadHerlocAt, saveHerlocAt,") >= 0, "24h 冷却账独立键 aigf_chat_herloc，跨开关页仍有效");
  ok("hl.chatpage", require("fs").readFileSync(__dirname + "/chat-page.js", "utf-8").indexOf("maybeHerloc: () => null") >= 0, "chat-page 概率门家族第七员钉死（stub 保确定性，接线锚点归 smoke）");
});

asyncTests.push(async function testSong() {
  store._shared = {};
  const song = require("../miniprogram/utils/song.js");
  const r5 = song.decide({ rounds: 5, rand: 0.05, pick: 0.5, content: "安利", lastAt: 0 });
  const r6t = song.decide({ rounds: 6, rand: 0.07, pick: 0.5, content: "有什么歌安利吗", lastAt: 0 });
  ok("sg.gate", !r5 && !!r6t, "decide 门控：MIN_ROUNDS 6 之前恒 null，第 6 轮起语境命中才参与掷骰");
  ok("sg.hit", !!r6t && r6t.song.title === "雨声歌单" && r6t.text === "[歌曲] 雨声歌单" && r6t.note.indexOf("分享歌就是分享状态") >= 0 && r6t.note.indexOf("别当乐评人写听后感") >= 0 && r6t.note.indexOf("别郑重其事") >= 0, "decide 命中：语境词命中翻倍带内出歌（pick 0.5→失眠夜雨声歌单，人物志），note 轻锚：分享状态/别乐评人/别郑重其事");
  const flat = song.decide({ rounds: 6, rand: 0.0599, pick: 0.5, content: "" });
  const low = song.decide({ rounds: 6, rand: 0.0499, tier: "low", pick: 0.5, content: "" });
  const upset = song.decide({ rounds: 6, rand: 0.0799, tier: "upset", pick: 0.5, content: "" });
  const good = song.decide({ rounds: 6, rand: 0.0499, tier: "good", pick: 0.5, content: "" });
  const happy = song.decide({ rounds: 6, rand: 0.0599, tier: "happy", pick: 0.5, content: "" });
  ok("sg.mood", !!flat && !!low && !!upset && !!good && !!happy, "五档概率全过（tier 键，chatFlow.moodTier 传入）：flat 6%/low 5%/upset 8%/good 5%/happy 6%——每档取上限内可复现命中");
  const miss = song.decide({ rounds: 6, rand: 0.06, pick: 0.5, content: "" });
  ok("sg.prob", !miss, "概率外：flat 档 rand 恰在 0.06 上踩线不命中（>= 上限即 null）");
  const noTrig = song.decide({ rounds: 6, rand: 0.119, pick: 0.5, content: "今天好累" });
  const trig = song.decide({ rounds: 6, rand: 0.119, pick: 0.5, content: "最近单曲循环什么" });
  ok("sg.trig", !noTrig && !!trig, "语境翻倍实证：同一 rand 0.119——没聊歌时超出 flat 6% 上限不中，TRIGGERS 命中 ×2=12% 就中——聊到了才发更顺理成章");
  ok("sg.words", song.TRIGGERS.length === 8 && ["歌", "音乐", "听什么", "安利", "单曲循环", "旋律", "伴奏", "原唱"].every(w => song.TRIGGERS.indexOf(w) >= 0) && require("fs").readFileSync(__dirname + "/../miniprogram/utils/song.js", "utf-8").indexOf("base * 2") >= 0, "TRIGGERS 八词表全在（歌/音乐/听什么/安利/单曲循环/旋律/伴奏/原唱），语境命中 base×2 翻倍");
  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  ok("sg.note", cf.indexOf("function maybeSong") >= 0 && cf.indexOf("maybeSong,") >= 0 && cf.indexOf("moodTier(m).key") >= 0, "chatFlow.maybeSong 包装器 + exports 导出（tier 取 moodTier 同家族）");
  const chatjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("sg.wire", chatjs.indexOf("chatFlow.maybeSong({") >= 0 && chatjs.indexOf("store.loadSongAt()") >= 0 && chatjs.indexOf("store.saveSongAt(") >= 0 && /role: "ai"[\s\S]{0,200}song: \{ title: sg\.song\.title/.test(chatjs) && /sg\) [\s\S]{0,300}store\.saveHistory\(hist\)/.test(chatjs), "chat.requestAi 接线：maybeSong 调用（冷却账 loadSongAt/落账 saveSongAt 独立键 aigf_chat_song）、歌卡 role:\"ai\" 带 song 进 LLM 历史（她真实分享过要被记住，同红包先例）且落账立即 saveHistory（流式失败歌也在账）");
  ok("sg.guard", chatjs.split("&& !songSys && !paySys").length - 1 === 9 && chatjs.indexOf("+ songSys + paySys") >= 0, "守卫九家：骰子局/名片/位置优先门+callin/unsay/red/pat 四段+她的转账/文件/链接九处守卫全带 !songSys && !paySys 同轮互不顶位（v1.271 paySys 演进同步），songSys 并进 extra 拼接链");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("sg.wxml", wxml.indexOf("sg-card") >= 0 && wxml.indexOf("sg-cover") >= 0 && wxml.indexOf("sg-title") >= 0 && wxml.indexOf("sg-artist") >= 0 && wxml.indexOf("sg-badge") >= 0 && wxml.indexOf("item.msg.song && !item.msg.recalled") >= 0 && wxml.indexOf("&& !item.msg.song") >= 0, "歌卡 wxml：sg-card 灰白卡同构名片卡/红包卡（同宽 320rpx），♪封面块青灰底+歌名/歌手行+「音乐」徽标，纯展示不可点（她只是顺手分享不是让你点开的链接）；content 文字层避让 && !item.msg.song 防 [歌曲] 占位双份出");
  ok("sg.wxss", wxss.indexOf(".sg-card") >= 0 && wxss.indexOf(".sg-cover") >= 0 && wxss.indexOf(".sg-title") >= 0 && wxss.indexOf(".sg-artist") >= 0 && wxss.indexOf(".sg-badge") >= 0, "歌卡 wxss：sg-card 全套样式落位（灰白卡/封面块/歌名歌手/徽标）");
  const chatpage = require("fs").readFileSync(__dirname + "/chat-page.js", "utf-8");
  ok("sg.chatpage", chatpage.indexOf("maybeSong: () => null") >= 0, "chat-page 概率门家族第八员钉死（stub 保确定性，接线锚点归 smoke）");
});
asyncTests.push(async function testHerpay() {
  store._shared = {};
  const hp = require("../miniprogram/utils/herpay.js");
  const r3 = hp.decide({ rounds: 3, rand: 0.009, pick: 0.1, content: "没钱吃饭了", lastAt: 0 });
  const r4 = hp.decide({ rounds: 4, rand: 0.09, pick: 0.1, content: "没钱吃饭了", lastAt: 0 });
  ok("tp.gate", !r3 && !!r4, "decide 门控：MIN_ROUNDS 4 之前恒 null（不熟就转账很冒昧），第 4 轮起语境命中才参与掷骰");
  ok("tp.hit", !!r4 && r4.pay.amount === 52 && r4.pay.note === "拿去吃饭，别省" && r4.pay.state === "sent" && r4.text === "[转账] ¥52.00" && r4.note.indexOf("给你别推") >= 0 && r4.note.indexOf("拿着吧又不是多大数") >= 0 && r4.note.indexOf("不用还」「我养你」挂嘴边") >= 0, "decide 命中：语境词命中翻倍带内出转账（pick 0.1→52.0 拿去吃饭），note 轻锚：给你别推/他推让轻描淡写/别等千恩万谢/别把不用还我养你挂嘴边——她给钱有分寸");
  const flat = hp.decide({ rounds: 4, rand: 0.0499, pick: 0.1, content: "" });
  const low = hp.decide({ rounds: 4, rand: 0.0599, tier: "low", pick: 0.1, content: "" });
  const good = hp.decide({ rounds: 4, rand: 0.0599, tier: "good", pick: 0.1, content: "" });
  const happy = hp.decide({ rounds: 4, rand: 0.0799, tier: "happy", pick: 0.1, content: "" });
  ok("tp.mood", !!flat && !!low && !!good && !!happy, "四档概率全过（tier 键）：flat 5%/low 6%/good 6%/happy 8%——每档取上限内可复现命中");
  const upset = hp.decide({ rounds: 4, rand: 0.009, tier: "upset", pick: 0.1, content: "没钱吃饭了" });
  ok("tp.upset", !upset, "气头上恒 0：upset 档带语境词 rand 0.009 也不中——这时候转账=「拿钱打发我」，钱解决不了情绪问题");
  const miss = hp.decide({ rounds: 4, rand: 0.05, pick: 0.1, content: "" });
  ok("tp.prob", !miss, "概率外：flat 档 rand 恰在 0.05 上踩线不命中（>= 上限即 null）");
  const noTrig = hp.decide({ rounds: 4, rand: 0.099, pick: 0.1, content: "今天好累" });
  const trig = hp.decide({ rounds: 4, rand: 0.099, pick: 0.1, content: "这个月花呗还没还" });
  ok("tp.trig", !noTrig && !!trig, "语境翻倍实证：同一 rand 0.099——没哭穷时超出 flat 5% 上限不中，TRIGGERS 命中 ×2=10% 就中——接到了才转，顺理成章");
  ok("tp.words", hp.TRIGGERS.length === 9 && ["没钱", "吃土", "花呗", "房租", "破产", "穷", "工资", "生活费", "月底"].every(w => hp.TRIGGERS.indexOf(w) >= 0) && require("fs").readFileSync(__dirname + "/../miniprogram/utils/herpay.js", "utf-8").indexOf("base * 2") >= 0, "TRIGGERS 九词表全在（没钱/吃土/花呗/房租/破产/穷/工资/生活费/月底），语境命中 base×2 翻倍");
  ok("tp.amounts", hp.AMOUNTS.length === 5 && [52, 66.6, 88.8, 131.4, 200].every(v => hp.AMOUNTS.some(a => a.value === v)) && hp.AMOUNTS.every(a => a.note && a.note.length > 0) && Math.max.apply(null, hp.AMOUNTS.map(a => a.value)) <= 200, "金额表五笔全是有含义的数字（52.0/66.6/88.8/131.4/200.0）且各有留言，最大 200 贴人物志「急用给五百以下不用还」尺度");
  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  ok("tp.note", cf.indexOf("function maybeHerpay") >= 0 && cf.indexOf("maybeHerpay,") >= 0 && cf.indexOf("moodTier(m).key") >= 0, "chatFlow.maybeHerpay 包装器 + exports 导出（tier 取 moodTier 同家族）");
  const chatjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("tp.wire", chatjs.indexOf("chatFlow.maybeHerpay({") >= 0 && chatjs.indexOf("store.loadHerpayAt()") >= 0 && chatjs.indexOf("store.saveHerpayAt(") >= 0 && /role: "ai"[\s\S]{0,120}pay: \{ amount: py\.pay\.amount/.test(chatjs) && /py\) [\s\S]{0,300}store\.saveHistory\(hist\)/.test(chatjs) && chatjs.indexOf("let paySys = \"\"") >= 0, "chat.requestAi 接线：maybeHerpay 调用（冷却账 loadHerpayAt/落账 saveHerpayAt 独立键）、转账卡 role:\"ai\" 带 pay 进 LLM 历史（她真实转过要被记住，同红包先例）且落账立即 saveHistory（流式失败卡也在账）、paySys 声明前置防 TDZ（locSys 门引用它）");
  ok("tp.guard", chatjs.split("&& !songSys && !paySys").length - 1 === 9 && chatjs.indexOf("+ songSys + paySys") >= 0, "守卫十家：paySys 前置声明后，骰子局/名片/位置/分享歌优先门+callin/unsay/red/pat 四段九处守卫全带 !paySys 同轮互不顶位（diceSys 排除链 7→11 家），paySys 并进 extra 拼接链");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("tp.wxml", wxml.indexOf('class="pay-card {{item.msg.pay.state === \'got\' ? \'pay-got\' : \'\'}}"') >= 0 && wxml.indexOf("pay-label") >= 0 && wxml.indexOf("pay-amount") >= 0 && wxml.indexOf("已收钱") >= 0 && wxml.indexOf('bindtap="onPayTap"') >= 0 && wxml.indexOf("item.msg.pay && !item.msg.recalled") >= 0 && wxml.indexOf("&& !item.msg.pay") >= 0, "转账卡 wxml：pay-card 橙卡同构红包卡（微信转账+金额+底部收钱状态行），点卡 onPayTap 收钱 state=got 状态字变已收钱，撤回灰字不渲染卡；content 文字层避让 && !item.msg.pay 防 [转账] 占位双份出");
  ok("tp.wxss", wxss.indexOf(".pay-card") >= 0 && wxss.indexOf(".pay-amount") >= 0 && wxss.indexOf(".pay-foot") >= 0 && wxss.indexOf(".pay-got") >= 0, "转账卡 wxss：pay-card 全套样式落位（橙卡/金额/收钱行/已收钱态）");
  ok("tp.tap", chatjs.indexOf('m.pay.state !== "sent") return;') >= 0 && chatjs.indexOf('m.pay.state = "got";') >= 0 && chatjs.indexOf("store.saveHistory(this.messages)") >= 0 && chatjs.indexOf("已收下 ¥") >= 0, "onPayTap 收钱：sent-only 守卫（v1.421.0 收紧——收过/退过/过期都点不动），点卡落 state=got 立即 saveHistory 落账+renderList 定点 setData（不整页刷）+已收下 toast，同 receiveRed 领取翻转先例");
  const storejs = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  ok("tp.store", storejs.indexOf('aigf_chat_herpay') >= 0 && storejs.indexOf("function loadHerpayAt()") >= 0 && storejs.indexOf("function saveHerpayAt(") >= 0 && storejs.indexOf("loadHerpayAt, saveHerpayAt,") >= 0, "冷却账 store 独立键 aigf_chat_herpay：loadHerpayAt/saveHerpayAt 落位并导出（72h 冷却，钱的事不能频繁）");
  const chatpage = require("fs").readFileSync(__dirname + "/chat-page.js", "utf-8");
  ok("tp.chatpage", chatpage.indexOf("maybeHerpay: () => null") >= 0, "chat-page 概率门家族第九员钉死（stub 保确定性，接线锚点归 smoke）");
});

asyncTests.push(async function testHerFile() {
  const hf = require("../miniprogram/utils/herfile.js");
  eq("hf.gate-rounds", hf.decide({ tier: "flat", rand: 0.01, pick: 0, rounds: hf.MIN_ROUNDS - 1, now: 1000 }), null); // 文件是熟络之后的交接，刚开聊就甩合同很怪
  eq("hf.gate-cool", hf.decide({ tier: "happy", rand: 0.01, pick: 0, rounds: 30, now: hf.COOLDOWN_MS, lastAt: 1 }), null); // 24h 冷却期内不发
  const in1 = hf.decide({ tier: "happy", rand: 0.01, pick: 0, rounds: 30, now: hf.COOLDOWN_MS + 1, lastAt: 1 });
  ok("hf.gate", !in1 ? false : (in1.file.name === "枕边心跳_人设定稿v3.pdf"), "decide 门控：MIN_ROUNDS 6 之前/24h 冷却内恒 null，出窗即恢复掷骰（有事才发文件，天天甩像刷存在感）");
  const hit = hf.decide({ tier: "flat", rand: 0.03, pick: 0, rounds: 30 });
  ok("hf.hit", !!hit && hit.file.name === "枕边心跳_人设定稿v3.pdf" && hit.file.kind === "pdf" && hit.file.sizeKB === 2480 && hit.text === "[文件] 枕边心跳_人设定稿v3.pdf" && hit.note.indexOf("枕边心跳_人设定稿v3.pdf") >= 0 && hit.note.indexOf("别报文件格式细节") >= 0, "decide 命中：flat 档带内出文件卡（pick 0→人设定稿v3.pdf），content 文字层 [文件] 名字，note 轻锚：可以自然接住/催他打开看看/顺嘴带过都行/别报文件格式细节——她只是甩个文件不是播报");
  const pick9 = hf.decide({ tier: "flat", rand: 0.03, pick: 0.9, rounds: 30 });
  ok("hf.pick", !!pick9 && pick9.file.name === "周末采购清单.xlsx" && pick9.file.kind === "xlsx", "pick 选文件：pick 0.9→第 6 个采购清单.xlsx（六个文件按序取模，画师活+日常琐事都有档）");
  const flat = hf.decide({ tier: "flat", rand: 0.0399, pick: 0, rounds: 30 });
  const low = hf.decide({ tier: "low", rand: 0.0199, pick: 0, rounds: 30 });
  const good = hf.decide({ tier: "good", rand: 0.0699, pick: 0, rounds: 30 });
  const happy = hf.decide({ tier: "happy", rand: 0.0999, pick: 0, rounds: 30 });
  ok("hf.mood", !!flat && !!low && !!good && !!happy, "四档概率全过（tier 键）：flat 4%/low 2%/good 7%/happy 10%——每档取上限内可复现命中，心情不错更想分享成果");
  const upset = hf.decide({ tier: "upset", rand: 0.001, pick: 0, rounds: 30 });
  ok("hf.upset", !upset, "气头上恒 0：upset 档 rand 0.001 也不中——气头上甩文件像在打官腔，有情绪的时候她不发");
  const miss = hf.decide({ tier: "flat", rand: 0.04, pick: 0, rounds: 30 });
  ok("hf.prob", !miss, "概率外：flat 档 rand 恰在 0.04 上踩线不命中（>= 上限即 null）");
  const noTrig = hf.decide({ tier: "flat", rand: 0.079, pick: 0, rounds: 30, content: "今天好累" });
  const trig = hf.decide({ tier: "flat", rand: 0.079, pick: 0, rounds: 30, content: "画稿画完了吗" });
  ok("hf.trig", !noTrig && !!trig, "语境翻倍实证：同一 rand 0.079——没聊工作时超出 flat 4% 上限不中，HIT_RE 命中 ×2=8% 就中——他先提了画稿，她顺势把手头的真甩过来");
  ok("hf.words", ["画稿", "分镜", "作业", "文件", "合同", "设定稿", "速写", "约稿", "交稿"].every(w => hf.HIT_RE.test(w)) && !hf.HIT_RE.test("看图") && !hf.HIT_RE.test("画了一张稿") && require("fs").readFileSync(__dirname + "/../miniprogram/utils/herfile.js", "utf-8").indexOf("HIT_BOOST = 2") >= 0, "HIT_RE 九词表全在（画稿/分镜/作业/文件/合同/设定稿/速写/约稿/交稿）且窄词表防误中：单字「图」「稿」不中（撞朋友圈/表情包语境），语境命中 ×2 翻倍");
  ok("hf.files", hf.FILES.length === 6 && hf.FILES.every(f => f.name && f.kind && f.sizeKB > 0) && hf.FILES.every(f => ["pdf", "docx", "xlsx"].indexOf(f.kind) >= 0) && hf.FILES.every(f => hf.FILES.filter(g => g.name === f.name).length === 1), "FILES 六文件全带 name/kind/sizeKB 且名字唯一：四份画师活（设定稿/分镜练习/速写合集/报价单）+合同模板+采购清单，kind 全在 pdf/docx/xlsx 三色域，名字带版本号/月份的「活」味");
  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  ok("hf.note", cf.indexOf("function maybeHerFile") >= 0 && cf.indexOf("maybeHerFile,") >= 0 && cf.indexOf("moodTier(m).key") >= 0 && (cf.indexOf('require("./herfile")') >= 0 || cf.indexOf("messageDomain.herfile") >= 0), "chatFlow.maybeHerFile 包装器 + exports 导出（tier 取 moodTier 同家族，herfile 模块挂载）");
  const chatjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("hf.wire", chatjs.indexOf("chatFlow.maybeHerFile({") >= 0 && chatjs.indexOf("store.loadHerFileAt()") >= 0 && chatjs.indexOf("store.saveHerFileAt(") >= 0 && /role: "ai"[\s\S]{0,120}file: f\.file/.test(chatjs) && /f\) [\s\S]{0,300}store\.saveHistory\(hist\)/.test(chatjs) && chatjs.indexOf("let fileSys = \"\"") >= 0, "chat.requestAi 接线：maybeHerFile 调用（冷却账 loadHerFileAt/落账 saveHerFileAt 独立键）、文件卡 role:\"ai\" 带 file 进 LLM 历史（她真实发过的文件要被记住）且落账立即 saveHistory（流式失败卡也在账）、fileSys 声明前置");
  ok("hf.guard", chatjs.indexOf("&& !songSys && !paySys && !redSys) {\n    const f = chatFlow.maybeHerFile({") >= 0 && chatjs.indexOf("paySys || fileSys || linkSys; // 家族戏码任一在演") >= 0 && chatjs.indexOf("+ songSys + paySys + fileSys + linkSys") >= 0, "守卫十家：文件门排家族七卡（骰子/名片/位置/歌卡/转账/红包同轮互不顶位——文件和红包同条挂是两种语言）+重答轮/续写轮/变体挂账守卫，fileSys 并进 familyRound 汇总与 extra 拼接链（轻锚进本轮注入，链接卡同代排序在后）");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("hf.wxml", wxml.indexOf('item.msg.file && !item.msg.recalled') >= 0 && wxml.indexOf('class="file-ico fi-{{item.msg.file.kind}}"') >= 0 && wxml.indexOf("file-name") >= 0 && wxml.indexOf("file-size") >= 0 && wxml.indexOf('bindtap="onFileTap"') >= 0 && wxml.indexOf('wx:if="{{openFileCard}}"') >= 0 && wxml.indexOf('bindtap="onFileClose"') >= 0 && wxml.indexOf("{{openFileCard.sizeKB}} KB") >= 0 && wxml.indexOf("&& !item.msg.file") >= 0, "文件卡 wxml：file-card 灰白卡同构歌卡（同宽 320rpx），彩色后缀角标+文件名/大小行，点卡 onFileTap 进 openFileCard 预览浮层（点遮罩/关闭收起，微信文件预览页同构收窄）；content 文字层避让 && !item.msg.file 防 [文件] 占位双份出");
  ok("hf.wxss", wxss.indexOf(".file-card") >= 0 && wxss.indexOf(".fi-pdf") >= 0 && wxss.indexOf(".fi-docx") >= 0 && wxss.indexOf(".fi-xlsx") >= 0 && wxss.indexOf(".fo-card") >= 0 && wxss.indexOf(".fo-time") >= 0, "文件卡 wxss：file-card 全套样式落位（白卡/三色后缀角标 pdf红/docx蓝/xlsx绿/文件名大小行）+fo-* 预览浮层（复用 rp-mask 底座+发送时间行）");
  const storejs = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  ok("hf.store", storejs.indexOf("aigf_chat_herfile") >= 0 && storejs.indexOf("function loadHerFileAt()") >= 0 && storejs.indexOf("function saveHerFileAt(") >= 0 && storejs.indexOf("loadHerFileAt, saveHerFileAt,") >= 0, "冷却账 store 独立键 aigf_chat_herfile：loadHerFileAt/saveHerFileAt 落位并导出（24h 冷却，有事才发文件）");
  const chatpage = require("fs").readFileSync(__dirname + "/chat-page.js", "utf-8");
  ok("hf.chatpage", chatpage.indexOf("maybeHerFile: () => null") >= 0, "chat-page 概率门家族第十员钉死（stub 保确定性，接线锚点归 smoke）");
});

asyncTests.push(async function testHerLink() {
  // v1.416.0 她转发链接卡（微信「对方分享文章/链接卡」同构）：她刷到好文章顺手转给他——
  // 不是乐评投稿式的状态外露（song 卡），是「这篇你用得上/这篇说到我了」的动作。画师人设
  // 给了自然内容池（插画/配色/构图/展览），日常掺健康/手帐。点卡不真开文章（个人小程序
  // 不能跳外部链接，web-view 要企业主体），进自建预览浮层（同 herfile 文件浮层收窄手法）。
  const hl = require("./../miniprogram/utils/herlink");
  const H = 3600 * 1000;

  ok("lk.shape", typeof hl.decide === "function" && hl.COOLDOWN_MS === 48 * H && hl.MIN_ROUNDS === 6 && hl.HIT_BOOST === 2 && Array.isArray(hl.LINKS) && hl.LINKS.length === 6 && typeof hl.NOTE === "string" && hl.NOTE.indexOf("{title}") >= 0 && hl.NOTE.indexOf("{from}") >= 0, "导出形状：decide/48h 冷却/6 轮门槛/HIT_BOOST 2/LINKS 六篇/NOTE 模板带 {title}{from} 占位");
  ok("lk.chance", hl.CHANCE.flat === 0.03 && hl.CHANCE.low === 0.02 && hl.CHANCE.upset === 0 && hl.CHANCE.good === 0.06 && hl.CHANCE.happy === 0.09, "概率档位：flat 3%/low 2%/good 6%/happy 9%/upset 恒 0——气头上转篇「如何管理情绪」像在阴阳怪气，她不发");

  const base = { tier: "flat", rand: 0.029, pick: 0, rounds: 30, lastAt: 0, now: 1000000, content: "在忙什么" };
  ok("lk.hit", !!hl.decide(base) && !hl.decide({ ...base, rand: 0.03 }), "概率内 0.029<0.03 命中/踩线 0.03>=上限即 null");
  ok("lk.rounds", !hl.decide({ ...base, rounds: 5 }), "轮数门：5 条不中（刚开聊就甩链接像在推销）");
  ok("lk.cooldown", !hl.decide({ ...base, lastAt: 1000000 - 47 * H }) && !!hl.decide({ ...base, lastAt: 1000000 - 48 * H - 1 }), "冷却窗门两端：47h 内不中，48h+1ms 就放行（分享欲驱动比文件低频）");
  ok("lk.upset", !hl.decide({ ...base, tier: "upset", rand: 0 }), "upset 恒 0：rand 0 也不中");
  ok("lk.boost", !hl.decide({ ...base, content: "有没有画光的文章" }) === false && !hl.decide({ ...base, content: "画光的文章", rand: 0.059 }) === false && !hl.decide({ ...base, rand: 0.06 }), "语境翻倍实证：HIT_RE 命中 ×2，0.059<0.06 就中；没语境 0.03 上限不中");
  ok("lk.words", ["文章", "教程", "公众号", "安利", "干货", "链接", "攻略"].every(w => hl.HIT_RE.test(w)) && !hl.HIT_RE.test("推荐") && !hl.HIT_RE.test("看看"), "HIT_RE 七词表全在且窄词表防误中：单字「推荐」「看看」不中（撞歌/剧语境）");
  const l0 = hl.decide(base);
  const l5 = hl.decide({ ...base, pick: 5.999 / 6 });
  ok("lk.pick", hl.LINKS.every(l => l.title && l.from && hl.LINKS.filter(g => g.title === l.title).length === 1) && l0.link.title === hl.LINKS[0].title && l5.link.title === hl.LINKS[5].title && l0.text === "[链接] " + hl.LINKS[0].title, "LINKS 六篇全带 title/from 且标题唯一；pick 按下标命中首位/末位；content 文字层 [链接] 标题同构微信");
  ok("lk.note", l0.note.indexOf("「" + hl.LINKS[0].title + "」") >= 0 && l0.note.indexOf("来源 " + hl.LINKS[0].from) >= 0, "NOTE 插值落 {title}{from}：轻锚只说他转了篇什么，提醒模型自然接住别念标题播报");

  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  ok("lk.wire", cf.indexOf("function maybeHerLink") >= 0 && cf.indexOf("maybeHerLink,") >= 0 && (cf.indexOf('require("./herlink")') >= 0 || cf.indexOf("messageDomain.herlink") >= 0) && cf.indexOf("moodTier(m).key") >= 0, "chatFlow.maybeHerLink 包装器 + exports 导出（tier 取 moodTier 同家族，herlink 模块挂载）");

  const chatjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("lk.page", chatjs.indexOf("chatFlow.maybeHerLink({") >= 0 && chatjs.indexOf("store.loadHerlinkAt()") >= 0 && chatjs.indexOf("store.saveHerlinkAt(") >= 0 && /role: "ai"[\s\S]{0,120}link: lk\.link/.test(chatjs) && /lk\) [\s\S]{0,300}store\.saveHistory\(hist\)/.test(chatjs) && chatjs.indexOf('let linkSys = ""') >= 0 && chatjs.indexOf("openLinkCard: null,") >= 0, "chat.requestAi 接线：maybeHerLink 调用（冷却账独立键 loadHerlinkAt/saveHerlinkAt）、链接卡 role:\"ai\" 带 link 进 LLM 历史且落账立即 saveHistory（流式失败卡也在账）、linkSys 声明前置、openLinkCard 浮层态");

  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("lk.wxml", wxml.indexOf('item.msg.link && !item.msg.recalled') >= 0 && wxml.indexOf('class="link-card"') >= 0 && wxml.indexOf('bindtap="onLinkTap"') >= 0 && wxml.indexOf("link-from") >= 0 && wxml.indexOf('wx:if="{{openLinkCard}}"') >= 0 && wxml.indexOf('bindtap="onLinkClose"') >= 0 && wxml.indexOf("lk-ov-title") >= 0 && wxml.indexOf("lk-ov-note") >= 0 && wxml.indexOf("&& !item.msg.link") >= 0, "链接卡 wxml：link-card 灰白卡同构文件卡（标题两行+底部来源灰字+「链接」角标），点卡 onLinkTap 进 openLinkCard 预览浮层（点遮罩收起，豁免说明写死浮层灰字）；content 文字层避让 && !item.msg.link 防 [链接] 占位双份出");
  ok("lk.wxss", wxss.indexOf(".link-card") >= 0 && wxss.indexOf(".link-title") >= 0 && wxss.indexOf(".link-from") >= 0 && wxss.indexOf(".link-thumb") >= 0 && wxss.indexOf(".lk-ov-title") >= 0 && wxss.indexOf(".lk-ov-note") >= 0, "链接卡 wxss：link-card 全套样式落位（白卡/标题两行截断/来源灰字/「链接」角标缩略）+lk-ov-* 预览浮层（复用 rp-mask 底座+fo-time 发送时间行）");

  const storejs = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  ok("lk.store", storejs.indexOf('aigf_chat_herlink') >= 0 && storejs.indexOf("function loadHerlinkAt()") >= 0 && storejs.indexOf("function saveHerlinkAt(") >= 0 && storejs.indexOf("loadHerlinkAt, saveHerlinkAt,") >= 0, "冷却账 store 独立键 aigf_chat_herlink：loadHerlinkAt/saveHerlinkAt 落位并导出（48h 冷却，分享欲驱动）");
  const chatpage = require("fs").readFileSync(__dirname + "/chat-page.js", "utf-8");
  ok("lk.chatpage", chatpage.indexOf("maybeHerLink: () => null") >= 0, "chat-page 概率门家族第十一员钉死（stub 保确定性，接线锚点归 smoke）");
});

asyncTests.push(async function testTransfer() {
  // v1.417.0 我给她转账（微信 ⊕→转账 同构）：⊕ 面板第七格开转账面板，金额+说明落库成
  // 橙色转账卡（镜像她侧 v1.271 herpay 卡，复用 pay-card 样式零新增 wxss）；模型看到
  // "[转账] ¥xx" 文字照常回应，发出 2-5 秒后她「收钱」state 翻转只改卡零打扰。收钱是她
  // 的动作：我的卡不绑点击（微信我发出的转账卡我也点不动收款钮）。红包是节日心意（金额
  // 娱乐化+留言），转账是实打实的「给你打钱」（说明栏自由写），两种语言同轮并存。
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const composer = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");

  ok("tf.data", src.indexOf("transferOpen: false,") >= 0 && src.indexOf("transferAmount: \"\",") >= 0 && src.indexOf("transferNote: \"\",") >= 0, "页面态三字段落位（transferOpen/transferAmount/transferNote，红包面板同款互斥开合）");
  ok("tf.wire", src.indexOf("onPlusTransfer() {") >= 0 && src.indexOf("plusOpen: false, transferOpen: true") >= 0 && src.indexOf("redOpen: false });") >= 0 && src.indexOf("onTransferCancel() {") >= 0 && src.indexOf("onTransferAmount(e)") >= 0 && src.indexOf("onTransferNote(e)") >= 0, "⊕ 第七格 onPlusTransfer 开面板（plus/表情/笑脸/贴表情/红包五面板互斥清场）+取消/金额/说明三输入接线");
  ok("tf.send", (/onTransferSend\(\) \{\n    const amt = parseFloat\(this\.data\.transferAmount\);\n    if \(!\(amt > 0\) \|\| amt > 888\) \{\n      wx\.showToast\(\{ title: "金额要 0-888 元", icon: "none" \}\);\n      return;\n    \}\n    if \(this\.data\.streaming\) \{\n      wx\.showToast\(\{ title: "她正在回复，稍等", icon: "none" \}\);/.test(src) && /role: "user",\n      transfer: \{ amount: Math\.round\(amt \* 100\) \/ 100, note: note, state: "sent" \},\n      content: "\[转账\] ¥" \+ \(Math\.round\(amt \* 100\) \/ 100\)\.toFixed\(2\)/.test(src) && /onTransferSend[\s\S]{0,700}store\.saveHistory\(messages\);[\s\S]{0,120}this\.requestAi\(messages\);/.test(src) && src.indexOf("this._transferTimers.push(setTimeout(() => this.receiveTransfer(mid), 2000 + Math.floor(Math.random() * 3000)));") >= 0) || (src.indexOf("messageComposer.transfer") >= 0 && composer.indexOf("function transfer") >= 0 && composer.indexOf('content: "[转账] ¥"') >= 0), "onTransferSend：守卫四路（金额 0-888 拒/流式中拒）→落 user 卡 transfer {amount,note,state:sent}+content [转账] ¥xx.toFixed(2)（herpay 文字层同款格式）→saveHistory+requestAi（模型照常回应她收了钱自然会说）→2-5s 延时收钱（同红包 _redTimers 手法）");
  ok("tf.receive", /receiveTransfer\(mid\) \{\n    if \(this\.unloaded\) return;\n    const msg = this\.messages\.find\(\(x\) => x\.id === mid\);\n    if \(!msg \|\| !msg\.transfer \|\| msg\.transfer\.state !== "sent"\) return;\n    msg\.transfer\.state = "got";\n    store\.saveHistory\(this\.messages\);\n    const path = "renderList\[" \+ this\._renderIndex\[mid\] \+ "\]\.msg\.transfer\.state";/.test(src), "receiveTransfer 延时回调：unloaded 守卫（页面已卸不写）+state sent 守卫（重复回调不翻转）→state 翻 got 落库→微更新该气泡状态字（同她拆红包收口，只改卡零打扰不触发请求）");
  ok("tf.card", wxml.indexOf("item.msg.transfer && !item.msg.recalled") >= 0 && wxml.indexOf('class="pay-label">微信转账</view>') >= 0 && wxml.indexOf("¥{{item.msg.transfer.amount}}") >= 0 && wxml.indexOf('item.msg.transfer.state === \'got\' ? "已收钱" : item.msg.transfer.state === \'expired\' ? "已过期" : "待收钱"') >= 0 && wxml.indexOf('class="pay-card {{item.msg.transfer.state') >= 0 && wxml.indexOf("item.msg.transfer}}\"") >= 0 && wxml.indexOf("'pay-got' : ''}}\">") >= 0, "transfer 卡：复用她侧 pay-card 橙卡样式（label 微信转账+金额+底部状态行），状态字 待收钱→她收钱后 已收钱→24h 未收过期 已过期（v1.421.0 钱退回我），卡标签 class 后即闭合不绑 bindtap（收钱是她的动作我的卡点不动，微信同款；面板按钮照绑 onTransferSend/Cancel）+content 文字层避让 && !item.msg.transfer 防 [转账] 占位双份出");
  ok("tf.panel", wxml.indexOf('bindtap="onPlusTransfer"') >= 0 && wxml.indexOf('class="plus-icon-svg"') >= 0 && wxml.indexOf('wx:if="{{transferOpen}}"') >= 0 && wxml.indexOf("class=\"plus-panel red-panel {{transferOpen ? 'open' : ''}}\"") >= 0 && wxml.indexOf('bindtap="onTransferSend"') >= 0 && wxml.indexOf("确认转账（模拟）") >= 0 && wxml.indexOf("个人自用模拟转账 · 不动真钱") >= 0, "转账面板 wxml：⊕ 面板第七格转账 cell（v1.429.4 图标换内联 SVG）+ 半屏面板（复用红包面板样式类 red-panel/red-amount/red-note/red-send 零新增 wxss，金额+说明+确认钮+豁免说明写死 hint）");
});

asyncTests.push(async function testVoiceTranscript() {
  // v1.410.0 语音转文字（微信长按语音条→转文字 同构）：两侧语音正文不再直出（微信语音条不带字），
  // 长按语音条菜单动态三项——转文字（有内容时插首项）/速率/听筒，点转文字语音条下方出灰字块，点收起收回；
  // 只存内存不落库（同 v1.199 翻译灰字先例），重进即消
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("vt.state", src.indexOf("showTranscript: \"\",") >= 0 && src.indexOf("showTranscript 指消息 id") >= 0, "showTranscript 页面态落位（只存内存不落库，同翻译灰字先例重进即消）");
  ok("vt.menu", src.indexOf("onVoiceRate(e) {") >= 0 && src.indexOf('e.currentTarget.dataset.id') >= 0 && src.indexOf('m.content !== "[语音]"') >= 0, "onVoiceRate 收事件参按 data-id 定位消息，转文字门=有 content 且非 [语音] 占位（转写降级不出项）");
  ok("vt.idx", src.indexOf('if (hasTrans && res.tapIndex === 0) {') >= 0 && src.indexOf("const idx = hasTrans ? res.tapIndex - 1 : res.tapIndex;") >= 0, "转文字项插首时速率/听筒 tapIndex 整体后移一位（菜单三态位移）");
  ok("vt.hide", src.indexOf("onHideTranscript() {") >= 0 && src.indexOf('this.setData({ showTranscript: "" });') >= 0, "点灰字块收起：showTranscript 清空（展开另一条时换位，同播放态单例）");
  ok("vt.wxml-user", wxml.indexOf('item.msg.content && !item.msg.voicePath && !item.msg.videoPath') >= 0 && wxml.indexOf("item.msg.content !== '[语音]' && showTranscript === item.msg.id") >= 0 && wxml.indexOf('catchtap="onHideTranscript"') >= 0 && wxml.indexOf('class="vt-fold"') >= 0, "他侧 wxml：语音正文不再直出（!voicePath 排除收进长按菜单），vt-block 灰字块挂语音条同分支（占位 [语音] 不渲染，点收起收回）");
  ok("vt.wxml-ai", wxml.split("!item.msg.voicePath && !item.msg.red").length === 2 && (wxml.match(/catchtap="onHideTranscript"/g) || []).length === 2, "她侧 wxml：md 正文块同款 !voicePath 排除（她的语音原文收进长按菜单），两侧 vt-block 成对（微信长按任意语音条都能转文字）");
  ok("vt.wxss", wxss.indexOf(".vt-block") >= 0 && wxss.indexOf(".vt-fold") >= 0 && wxss.indexOf("border-top: 1rpx solid var(--wx-line);") >= 0 && wxss.indexOf(".vt-fold {\n  font-size: 22rpx;\n  color: var(--wx-link);\n}") >= 0, "vt-block 灰字块 wxss 落位：视觉同 v1.199 翻译灰字（细线分隔+弱灰 24rpx），vt-fold 链接蓝收起尾缀（re-edit 可点小字同款 token，暗色自适）");
});

// v1.272.0 她的世界扩容第一期（lorepack1/2 分包词条）+ 历期连扩：257 条 12.4 万字增量挂进 persona 检索池（v1.285.0 第十四期 12 条收口）。
// 总量 70 万（10 倍主包基线）走分期路线，本期钉架构+机制+增量下限。
asyncTests.push(async function testLorepacks() {
  const fsL = require("fs");
  const personaL = require("../miniprogram/utils/persona.js");
  const lpFiles = [
    "miniprogram/lorepack1/index.js", "miniprogram/lorepack1/childhood2.js", "miniprogram/lorepack1/school2.js", "miniprogram/lorepack1/wuhan.js", "miniprogram/lorepack1/shenzhen.js", "miniprogram/lorepack1/workmates.js", "miniprogram/lorepack1/drawlife.js",
    "miniprogram/lorepack1/newyear.js", "miniprogram/lorepack1/family2.js", "miniprogram/lorepack1/granny2.js", "miniprogram/lorepack1/childhood3.js", "miniprogram/lorepack1/artexam.js", "miniprogram/lorepack1/jiangxi.js",
    "miniprogram/lorepack1/gaokao.js", "miniprogram/lorepack1/oldstreet.js", "miniprogram/lorepack1/sketchtrip.js",
    "miniprogram/lorepack1/trainlog.js", "miniprogram/lorepack1/teachlog.js", "miniprogram/lorepack1/netage.js", "miniprogram/lorepack1/airlog.js",
    "miniprogram/lorepack2/index.js", "miniprogram/lorepack2/daily.js", "miniprogram/lorepack2/food.js", "miniprogram/lorepack2/moneybody.js", "miniprogram/lorepack2/weather.js", "miniprogram/lorepack2/viewslife.js", "miniprogram/lorepack2/hearts.js",
    "miniprogram/lorepack2/worknow.js", "miniprogram/lorepack2/citymap.js", "miniprogram/lorepack2/habits.js", "miniprogram/lorepack2/cameraroll.js", "miniprogram/lorepack2/poordays.js",
    "miniprogram/lorepack2/sidejob.js", "miniprogram/lorepack2/tongue.js",
    "miniprogram/lorepack2/clinic.js", "miniprogram/lorepack2/haul.js", "miniprogram/lorepack2/dreamlog.js", "miniprogram/lorepack2/fixit.js", "miniprogram/lorepack2/washday.js",
    "miniprogram/lorepack1/anime.js", "miniprogram/lorepack1/dgame.js", "miniprogram/lorepack2/gallery.js", "miniprogram/lorepack2/picnic.js",
    "miniprogram/lorepack1/summer.js", "miniprogram/lorepack2/sub.js", "miniprogram/lorepack2/scrap.js", "miniprogram/lorepack2/market.js",
    "miniprogram/lorepack1/birth.js", "miniprogram/lorepack1/garden.js", "miniprogram/lorepack1/kidpet.js", "miniprogram/lorepack2/house.js",
    "miniprogram/lorepack1/winter.js", "miniprogram/lorepack1/peddlar.js", "miniprogram/lorepack1/zoo.js", "miniprogram/lorepack2/ride.js",
    "miniprogram/lorepack1/sportday.js", "miniprogram/lorepack1/letters.js", "miniprogram/lorepack2/license.js",
    "miniprogram/lorepack1/fair.js", "miniprogram/lorepack1/gymclass.js", "miniprogram/lorepack2/umbrella.js",
    "miniprogram/lorepack1/radio.js", "miniprogram/lorepack1/vcd.js", "miniprogram/lorepack2/cardgame.js",
    "miniprogram/lorepack1/kw.js", "miniprogram/lorepack1/pf.js", "miniprogram/lorepack2/fs.js",
    "miniprogram/lorepack1/carpenter.js", "miniprogram/lorepack1/ferry.js", "miniprogram/lorepack2/kitchenapp.js",
    "miniprogram/lorepack1/collect.js", "miniprogram/lorepack1/ridebike.js", "miniprogram/lorepack2/breakfast.js",
    "miniprogram/lorepack1/bamboo.js", "miniprogram/lorepack1/well.js", "miniprogram/lorepack2/clocks.js",
    "miniprogram/lorepack1/fisher.js", "miniprogram/lorepack2/milktea.js",
    "miniprogram/lorepack1/tooth.js", "miniprogram/lorepack1/comics.js", "miniprogram/lorepack2/snow.js",
    "miniprogram/lorepack1/firewood.js", "miniprogram/lorepack1/hospit.js", "miniprogram/lorepack2/presents.js",
    "miniprogram/lorepack1/lantern.js", "miniprogram/lorepack1/photo.js", "miniprogram/lorepack2/comb.js",
    "miniprogram/lorepack1/mill.js", "miniprogram/lorepack1/tile.js", "miniprogram/lorepack2/slipper.js",
    "miniprogram/lorepack1/raingear.js", "miniprogram/lorepack1/pound.js", "miniprogram/lorepack2/soap.js",
    "miniprogram/lorepack1/pig.js", "miniprogram/lorepack1/plow.js", "miniprogram/lorepack2/lamp.js",
    "miniprogram/lorepack1/carry.js", "miniprogram/lorepack1/tree.js", "miniprogram/lorepack2/keyring.js",
    "miniprogram/lorepack1/sewing.js", "miniprogram/lorepack1/pickle.js", "miniprogram/lorepack2/headphone.js",
    "miniprogram/lorepack1/textbook.js", "miniprogram/lorepack1/stove.js", "miniprogram/lorepack2/fridge.js",
    "miniprogram/lorepack1/scale.js", "miniprogram/lorepack1/haircut.js", "miniprogram/lorepack2/piggybank.js",
    "miniprogram/lorepack1/smith.js", "miniprogram/lorepack1/cotton.js", "miniprogram/lorepack2/power.js"
  ];
  const missingF = lpFiles.filter((p) => { try { fsL.accessSync(p); return false; } catch (e) { return true; } });
  eq("lp.files", missingF.join(","), "");
  const p1 = require("../miniprogram/lorepack1/index.js");
  const p2 = require("../miniprogram/lorepack2/index.js");
  eq("lp.count1", p1.entries.length, 292);
  eq("lp.count2", p2.entries.length, 189);
  eq("lp.count", p1.entries.length + p2.entries.length, 481);
  const badPrefix = p1.entries.concat(p2.entries).filter((e) => String(e.id).indexOf("lp1-") !== 0 && String(e.id).indexOf("lp2-") !== 0);
  eq("lp.id-prefix", badPrefix.length, 0);
  const seenIds = new Set();
  let dupIn = 0;
  p1.entries.concat(p2.entries).forEach((e) => { if (seenIds.has(e.id)) dupIn += 1; seenIds.add(e.id); });
  eq("lp.id-dup", dupIn, 0);
  const mainIds = new Set(personaL.LORE.map((r) => r.id));
  const clashMain = p1.entries.concat(p2.entries).filter((e) => mainIds.has(e.id));
  eq("lp.id-clash-main", clashMain.length, 0);
  const badShape = p1.entries.concat(p2.entries).filter((e) => !Array.isArray(e.keys) || !e.keys.length || !e.text || e.text.length < 300);
  eq("lp.shape", badShape.length, 0);
  const n1 = personaL.addLore(p1.entries);
  const n2 = personaL.addLore(p2.entries);
  eq("lp.mount1", n1, 292);
  eq("lp.mount2", n2, 189);
  eq("lp.mount-idem", personaL.addLore(p1.entries) + personaL.addLore(p2.entries), 0);
  // v1.308.0 场景卷正路径：lorepack 挂载后，spot 填充吃到分包卷（sp2 段在此前只能断言落回轮换）
  eq("lp.spot-co", personaL.rotate(new Date(2026, 10, 27, 9, 0, 0).getTime(), "公司").id, "lp1-co-structure");
  eq("lp.spot-sel", personaL.selectVolumes("", new Date(2026, 10, 27, 9, 0, 0).getTime(), "公司").volumes[0].id, "lp1-co-structure");
  eq("lp.lore-size", personaL.LORE.length, 551);
  const lenAfter = personaL.totalLen();
  ok("lp.totalLen", lenAfter >= 273000, "挂载后总量 ≥ 27.3 万字符（主包 7.1 万 + 分包三十三期 20.2 万增量）；70 万 10 倍目标走分期路线，每期增一口");
  eq("lp.hit1", personaL.hits("外婆的针线盒里有什么").indexOf("lp1-grandma-needle") >= 0, true);
  eq("lp.hit2", personaL.hits("你们公司主美什么样").indexOf("lp1-co-boss") >= 0, true);
  eq("lp.hit3", personaL.hits("握手楼住的什么样的房子").indexOf("lp1-sz-village") >= 0, true);
  eq("lp.hit4", personaL.hits("跟燕子合租怎么分工").indexOf("lp2-swallow-life") >= 0, true);
  eq("lp.hit5", personaL.hits("你多能吃辣").indexOf("lp2-food-jiangxi") >= 0, true);
  eq("lp.hit6", personaL.hits("想养一只橘猫吗").indexOf("lp2-cat-plant") >= 0, true);
  eq("lp.hit7", personaL.hits("春运抢票有什么诀窍").indexOf("lp1-cny-ticket") >= 0, true);
  eq("lp.hit8", personaL.hits("过年走亲戚被问工资怎么办").indexOf("lp1-cny-visit") >= 0, true);
  eq("lp.hit9", personaL.hits("外婆留下了什么蒲扇还在吗").indexOf("lp1-gy-relic") >= 0, true);
  eq("lp.hit10", personaL.hits("你梦到外婆了吗").indexOf("lp1-gy-dream") >= 0, true);
  eq("lp.hit11", personaL.hits("你们公司晋升难不难").indexOf("lp2-wk-promo") >= 0, true);
  eq("lp.hit12", personaL.hits("你的职业规划是什么").indexOf("lp2-wk-end") >= 0, true);
  eq("lp.hit13", personaL.hits("你平时发表情用哪套").indexOf("lp2-hb-emoji") >= 0, true);
  eq("lp.hit14", personaL.hits("你有收纳强迫症吗").indexOf("lp2-hb-tidy") >= 0, true);
  eq("lp.hit15", personaL.hits("艺考集训的画室在市里吗").indexOf("lp1-ax-city") >= 0, true);
  eq("lp.hit16", personaL.hits("罗老师改画狠不狠").indexOf("lp1-ax-teacher") >= 0, true);
  eq("lp.hit17", personaL.hits("校考发挥失常怎么办").indexOf("lp1-ax-examday") >= 0, true);
  eq("lp.hit18", personaL.hits("集训月考排名倒数").indexOf("lp1-ax-days") >= 0, true);
  eq("lp.hit19", personaL.hits("你会说老家话吗").indexOf("lp1-jx-dialect") >= 0, true);
  eq("lp.hit20", personaL.hits("你的名字是谁起的").indexOf("lp1-jx-name") >= 0, true);
  eq("lp.hit21", personaL.hits("妈妈的味道是什么").indexOf("lp1-jx-taste") >= 0, true);
  eq("lp.hit22", personaL.hits("家里过生日吃什么面").indexOf("lp1-jx-birthday") >= 0, true);
  eq("lp.hit23", personaL.hits("你随手拍什么").indexOf("lp2-cr-shoot") >= 0, true);
  eq("lp.hit24", personaL.hits("你怎么什么都截图").indexOf("lp2-cr-shots") >= 0, true);
  eq("lp.hit25", personaL.hits("他发的照片你存不存").indexOf("lp2-cr-him") >= 0, true);
  eq("lp.hit26", personaL.hits("你最穷的时候卡里剩多少").indexOf("lp2-pd-poorest") >= 0, true);
  eq("lp.hit27", personaL.hits("第一笔工资给爸妈买了什么").indexOf("lp2-pd-firstpay") >= 0, true);
  eq("lp.hit28", personaL.hits("你的流水账怎么记的").indexOf("lp2-pd-ledger") >= 0, true);
  eq("lp.hit29", personaL.hits("你抠门吗").indexOf("lp2-pd-cheap") >= 0, true);
  eq("lp.hit30", personaL.hits("艺考完返校补文化课").indexOf("lp1-gk-back") >= 0, true);
  eq("lp.hit31", personaL.hits("高考那两天吃什么").indexOf("lp1-gk-sprint") >= 0, true);
  eq("lp.hit32", personaL.hits("高考成绩出分那天").indexOf("lp1-gk-score") >= 0, true);
  eq("lp.hit33", personaL.hits("志愿填报录取通知书").indexOf("lp1-gk-form") >= 0, true);
  eq("lp.hit34", personaL.hits("外婆家老街的铺子").indexOf("lp1-os-shops") >= 0, true);
  eq("lp.hit35", personaL.hits("老街豆腐坊王婶").indexOf("lp1-os-wang") >= 0, true);
  eq("lp.hit36", personaL.hits("老街街坊夏天竹床").indexOf("lp1-os-neighbors") >= 0, true);
  eq("lp.hit37", personaL.hits("老街现在变成什么样").indexOf("lp1-os-now") >= 0, true);
  eq("lp.hit38", personaL.hits("第一次外出写生画风景").indexOf("lp1-st-first") >= 0, true);
  eq("lp.hit39", personaL.hits("下乡写生宏村画水彩").indexOf("lp1-st-village") >= 0, true);
  eq("lp.hit40", personaL.hits("写生的规矩小马扎").indexOf("lp1-st-rules") >= 0, true);
  eq("lp.hit41", personaL.hits("有没有没画完的画").indexOf("lp1-st-unfinished") >= 0, true);
  eq("lp.hit42", personaL.hits("你摆摊卖画过吗").indexOf("lp2-sj-stall") >= 0, true);
  eq("lp.hit43", personaL.hits("街头画像兼职").indexOf("lp2-sj-portrait") >= 0, true);
  eq("lp.hit44", personaL.hits("给朋友画画收钱吗").indexOf("lp2-sj-friends") >= 0, true);
  eq("lp.hit45", personaL.hits("《南方》不卖吗你的画外收入").indexOf("lp2-sj-line") >= 0, true);
  eq("lp.hit46", personaL.hits("你的口头禅是什么").indexOf("lp2-tg-catch") >= 0, true);
  eq("lp.hit47", personaL.hits("你毒舌吗会损人吗").indexOf("lp2-tg-mock") >= 0, true);
  eq("lp.hit48", personaL.hits("你发语音条还是打电话").indexOf("lp2-tg-call") >= 0, true);
  eq("lp.hit49", personaL.hits("你怎么给人起外号称呼").indexOf("lp2-tg-name") >= 0, true);
  eq("lp.hit50", personaL.hits("坐长途车晕车吗你坐什么座位").indexOf("lp1-tr-seat") >= 0, true);
  eq("lp.hit51", personaL.hits("火车上画画长途速写").indexOf("lp1-tr-window") >= 0, true);
  eq("lp.hit52", personaL.hits("你坐过绿皮车硬座吗").indexOf("lp1-tr-people") >= 0, true);
  eq("lp.hit53", personaL.hits("你出门喜欢坐火车吗").indexOf("lp1-tr-views") >= 0, true);
  eq("lp.hit54", personaL.hits("你在画室代课吗").indexOf("lp1-tl-begin") >= 0, true);
  eq("lp.hit55", personaL.hits("你带少儿班的小孩都画什么").indexOf("lp1-tl-kids") >= 0, true);
  eq("lp.hit56", personaL.hits("你教画画有什么方法").indexOf("lp1-tl-three") >= 0, true);
  eq("lp.hit57", personaL.hits("网上有人求教画画你收徒吗").indexOf("lp1-tl-line") >= 0, true);
  eq("lp.hit58", personaL.hits("你感冒了怎么办").indexOf("lp2-cl-flu") >= 0, true);
  eq("lp.hit59", personaL.hits("吃坏肚子拉肚子怎么办").indexOf("lp2-cl-stomach") >= 0, true);
  eq("lp.hit60", personaL.hits("你的智齿拔了吗牙疼吗").indexOf("lp2-cl-tooth") >= 0, true);
  eq("lp.hit61", personaL.hits("你怕打针吗怕医院吗").indexOf("lp2-cl-hospital") >= 0, true);
  eq("lp.hit62", personaL.hits("双十一你买什么购物车躺灰吗").indexOf("lp2-hl-cart") >= 0, true);
  eq("lp.hit63", personaL.hits("你快递多吗常去驿站取件吗").indexOf("lp2-hl-express") >= 0, true);
  eq("lp.hit64", personaL.hits("网购踩雷你会退货吗").indexOf("lp2-hl-return") >= 0, true);
  eq("lp.hit65", personaL.hits("你网购比价吗怎么省钱").indexOf("lp2-hl-haggling") >= 0, true);
  eq("lp.hit66", personaL.hits("你做梦会飞吗").indexOf("lp2-dm-fly") >= 0, true);
  eq("lp.hit67", personaL.hits("你还会梦见考试吗").indexOf("lp2-dm-exam") >= 0, true);
  eq("lp.hit68", personaL.hits("你做噩梦了怎么办").indexOf("lp2-dm-nightmare") >= 0, true);
  eq("lp.hit69", personaL.hits("你说梦话吗").indexOf("lp2-dm-talk") >= 0, true);
  eq("lp.hit70", personaL.hits("初中QQ空间黑历史还在吗").indexOf("lp1-na-space") >= 0, true);
  eq("lp.hit71", personaL.hits("你在贴吧发过帖子吗").indexOf("lp1-na-forum") >= 0, true);
  eq("lp.hit72", personaL.hits("你以前的网名叫什么").indexOf("lp1-na-name") >= 0, true);
  eq("lp.hit73", personaL.hits("家里第一台电脑什么样").indexOf("lp1-na-pc") >= 0, true);
  eq("lp.hit74", personaL.hits("你第一次坐飞机什么感觉").indexOf("lp1-al-first") >= 0, true);
  eq("lp.hit75", personaL.hits("充电宝能不能托运").indexOf("lp1-al-check") >= 0, true);
  eq("lp.hit76", personaL.hits("在机场候机你都干嘛").indexOf("lp1-al-people") >= 0, true);
  eq("lp.hit77", personaL.hits("飞机靠窗看云好看吗").indexOf("lp1-al-view") >= 0, true);
  eq("lp.hit78", personaL.hits("灯泡坏了自己换吗").indexOf("lp2-fx-lamp") >= 0, true);
  eq("lp.hit79", personaL.hits("宜家家具你自己装吗").indexOf("lp2-fx-ikea") >= 0, true);
  eq("lp.hit80", personaL.hits("家里跳闸了怎么办").indexOf("lp2-fx-power") >= 0, true);
  eq("lp.hit81", personaL.hits("你有工具箱吗").indexOf("lp2-fx-box") >= 0, true);
  eq("lp.hit82", personaL.hits("你洗衣服有什么规矩").indexOf("lp2-wd-rules") >= 0, true);
  eq("lp.hit83", personaL.hits("阳台晾衣服谁的地盘").indexOf("lp2-wd-dry") >= 0, true);
  eq("lp.hit84", personaL.hits("被子多久晒一次").indexOf("lp2-wd-sun") >= 0, true);
  eq("lp.hit85", personaL.hits("大衣送干洗店吗").indexOf("lp2-wd-dryclean") >= 0, true);
  // v1.278.0 第七期 16 条：anime 追番志/dgame 单机游戏志（lp1）+ gallery 美术馆志/picnic 野餐志（lp2）
  eq("lp.hit86", personaL.hits("你在租书店借过漫画书吗").indexOf("lp1-an-comic") >= 0, true);
  eq("lp.hit87", personaL.hits("你平时追番吗下饭番是哪部").indexOf("lp1-an-binge") >= 0, true);
  eq("lp.hit88", personaL.hits("剧场版上大银幕你去过首映吗").indexOf("lp1-an-theater") >= 0, true);
  eq("lp.hit89", personaL.hits("你买过手办和盲盒吗").indexOf("lp1-an-figure") >= 0, true);
  eq("lp.hit90", personaL.hits("小时候玩什么游戏小霸王吗").indexOf("lp1-dg-xbw") >= 0, true);
  eq("lp.hit91", personaL.hits("超级玛丽坦克大战那种卡带你收吗").indexOf("lp1-dg-carts") >= 0, true);
  eq("lp.hit92", personaL.hits("你去过游戏厅打街机吗").indexOf("lp1-dg-arcade") >= 0, true);
  eq("lp.hit93", personaL.hits("你会玩游戏吗讲讲你的游戏史").indexOf("lp1-dg-now") >= 0, true);
  eq("lp.hit94", personaL.hits("你第一次看展是美术馆吗").indexOf("lp2-gl-first") >= 0, true);
  eq("lp.hit95", personaL.hits("看展规矩你讲究吗倒着看展").indexOf("lp2-gl-rules") >= 0, true);
  eq("lp.hit96", personaL.hits("逛过创意园那种艺术区吗").indexOf("lp2-gl-district") >= 0, true);
  eq("lp.hit97", personaL.hits("特展门票你买早鸟票吗").indexOf("lp2-gl-ticket") >= 0, true);
  eq("lp.hit98", personaL.hits("你第一次野餐是什么时候").indexOf("lp2-pc-first") >= 0, true);
  eq("lp.hit99", personaL.hits("野餐带什么野餐垫买多大").indexOf("lp2-pc-goods") >= 0, true);
  eq("lp.hit100", personaL.hits("你露营过吗帐篷会搭吗").indexOf("lp2-pc-camp") >= 0, true);
  eq("lp.hit101", personaL.hits("春天去踏青吗春游").indexOf("lp2-pc-trip") >= 0, true);
  // v1.279.0 第八期 16 条：summer 夏夜志（lp1）+ sub 订阅会员账/scrap 废稿志/market 超市志（lp2）
  eq("lp.hit102", personaL.hits("老家夏天睡凉席有蚊帐吗").indexOf("lp1-sm-rules") >= 0, true);
  eq("lp.hit103", personaL.hits("小时候暑假抓过知了吗").indexOf("lp1-sm-cicada") >= 0, true);
  eq("lp.hit104", personaL.hits("老家停电你们怎么过点蜡烛吗").indexOf("lp1-sm-blackout") >= 0, true);
  eq("lp.hit105", personaL.hits("江边涨水的年代你见过吗").indexOf("lp1-sm-water") >= 0, true);
  eq("lp.hit106", personaL.hits("你看剧开视频会员吗自动续费").indexOf("lp2-sub-video") >= 0, true);
  eq("lp.hit107", personaL.hits("画画软件订阅贵吗买正版吗").indexOf("lp2-sub-tools") >= 0, true);
  eq("lp.hit108", personaL.hits("你办过网盘会员吗会员价").indexOf("lp2-sub-value") >= 0, true);
  eq("lp.hit109", personaL.hits("你的订阅都有哪些自动续费关了吗").indexOf("lp2-sub-rules") >= 0, true);
  eq("lp.hit110", personaL.hits("你经常画坏吗废稿多吗").indexOf("lp2-sr-bad") >= 0, true);
  eq("lp.hit111", personaL.hits("画不满意会撕稿重画吗").indexOf("lp2-sr-tear") >= 0, true);
  eq("lp.hit112", personaL.hits("废纸背面你拿来练手吗").indexOf("lp2-sr-use") >= 0, true);
  eq("lp.hit113", personaL.hits("画砸的失败作品你留着吗").indexOf("lp2-sr-keep") >= 0, true);
  eq("lp.hit114", personaL.hits("你爱逛超市吗第一次去超市").indexOf("lp2-mk-first") >= 0, true);
  eq("lp.hit115", personaL.hits("你购物清单怎么列看小票吗").indexOf("lp2-mk-list") >= 0, true);
  eq("lp.hit116", personaL.hits("超市货架的摆货套路看穿没").indexOf("lp2-mk-zone") >= 0, true);
  eq("lp.hit117", personaL.hits("临期食品你买吗超市打折季").indexOf("lp2-mk-time") >= 0, true);
  // v1.280.0 第九期 16 条：birth 出生志/garden 菜园志/kidpet 小动物志（lp1）+ house 买房志（lp2）
  eq("lp.hit118", personaL.hits("你出生那天外公去接生了吗").indexOf("lp1-bb-day") >= 0, true);
  eq("lp.hit119", personaL.hits("你满月酒办了吗有百日照片吗").indexOf("lp1-bb-first") >= 0, true);
  eq("lp.hit120", personaL.hits("你的小名是什么家人喊你囡囡吗").indexOf("lp1-bb-nickname") >= 0, true);
  eq("lp.hit121", personaL.hits("小时候睡摇篮还是外婆家的摇窝").indexOf("lp1-bb-cradle") >= 0, true);
  eq("lp.hit122", personaL.hits("你家屋后菜园是谁在种菜").indexOf("lp1-gd-plot") >= 0, true);
  eq("lp.hit123", personaL.hits("吃面掐小葱是从自家扯的吗蒜苗呢").indexOf("lp1-gd-onion") >= 0, true);
  eq("lp.hit124", personaL.hits("小时候摘菜游戏玩过吗拔萝卜比赛").indexOf("lp1-gd-pick") >= 0, true);
  eq("lp.hit125", personaL.hits("外婆给邻居送菜都送啥后院的收成").indexOf("lp1-gd-share") >= 0, true);
  eq("lp.hit126", personaL.hits("小学养过蚕吗蚕宝宝吐丝你看过吗").indexOf("lp1-kp-silkworm") >= 0, true);
  eq("lp.hit127", personaL.hits("田沟里捞过蝌蚪吗捞鱼比赛").indexOf("lp1-kp-tadpole") >= 0, true);
  eq("lp.hit128", personaL.hits("外婆家的猫是只狸花吗").indexOf("lp1-kp-cat") >= 0, true);
  eq("lp.hit129", personaL.hits("你抓蜻蜓蚂蚱有规矩吗").indexOf("lp1-kp-rule") >= 0, true);
  eq("lp.hit130", personaL.hits("你打算买房吗现在房价怎么看").indexOf("lp2-hs-view") >= 0, true);
  eq("lp.hit131", personaL.hits("首付你打算怎么攒存首付").indexOf("lp2-hs-save") >= 0, true);
  eq("lp.hit132", personaL.hits("你去看房吗样板间评价一下").indexOf("lp2-hs-look") >= 0, true);
  eq("lp.hit133", personaL.hits("房贷和租房你算过账吗").indexOf("lp2-hs-rent") >= 0, true);
  // v1.281.0 第十期 16 条：winter 冬夜志/peddlar 市声志/zoo 动物园志（lp1）+ ride 打车志（lp2）
  eq("lp.hit134", personaL.hits("小时候冬天你们烤火用什么炉子蜂窝煤吗").indexOf("lp1-wnt-stove") >= 0, true);
  eq("lp.hit135", personaL.hits("冬天被窝里你放暖水袋还是热水袋").indexOf("lp1-wnt-bag") >= 0, true);
  eq("lp.hit136", personaL.hits("外婆灯下纳鞋底你在旁边干什么").indexOf("lp1-wnt-needle") >= 0, true);
  eq("lp.hit137", personaL.hits("你的寒假夜里有什么规矩").indexOf("lp1-wnt-holiday") >= 0, true);
  eq("lp.hit138", personaL.hits("街上磨剪子戗菜刀的你蹲着看过吗").indexOf("lp1-pdl-knife") >= 0, true);
  eq("lp.hit139", personaL.hits("老式爆米花机那一声嘭你捂过耳朵吗").indexOf("lp1-pdl-pop") >= 0, true);
  eq("lp.hit140", personaL.hits("你们家攒酒瓶卖废品吗收废品的来过吗").indexOf("lp1-pdl-scrap") >= 0, true);
  eq("lp.hit141", personaL.hits("叮叮糖麦芽糖和棉花糖你选哪个").indexOf("lp1-pdl-candy") >= 0, true);
  eq("lp.hit142", personaL.hits("你第一次去动物园是谁带去的").indexOf("lp1-zoo-first") >= 0, true);
  eq("lp.hit143", personaL.hits("猴山的猴子你给起过名字吗").indexOf("lp1-zoo-monkey") >= 0, true);
  eq("lp.hit144", personaL.hits("动物园里老虎和大象你更怕哪个").indexOf("lp1-zoo-beast") >= 0, true);
  eq("lp.hit145", personaL.hits("长大以后你重去过猴山动物园吗").indexOf("lp1-zoo-grown") >= 0, true);
  eq("lp.hit146", personaL.hits("还记得第一次打网约车吗").indexOf("lp2-rd-first") >= 0, true);
  eq("lp.hit147", personaL.hits("打车你坐副驾还是后排").indexOf("lp2-rd-seat") >= 0, true);
  eq("lp.hit148", personaL.hits("你的打车例外条款里雨天打车算不算").indexOf("lp2-rd-exception") >= 0, true);
  eq("lp.hit149", personaL.hits("两公里以内你都靠走路吗").indexOf("lp2-rd-walk") >= 0, true);
  eq("lp.hit150", personaL.hits("你第一次运动会报的什么项目是不是八百米").indexOf("lp1-sd-first") >= 0, true);
  eq("lp.hit151", personaL.hits("眼保健操你有没有偷睁眼被记过名").indexOf("lp1-sd-exercise") >= 0, true);
  eq("lp.hit152", personaL.hits("小学当值日生擦黑板是你负责吗").indexOf("lp1-sd-duty") >= 0, true);
  eq("lp.hit153", personaL.hits("运动会你在看台写过加油稿吗").indexOf("lp1-sd-cheer") >= 0, true);
  eq("lp.hit154", personaL.hits("你写过信吗第一封信是写给谁的").indexOf("lp1-lt-first") >= 0, true);
  eq("lp.hit155", personaL.hits("你有过笔友吗杂志上那种").indexOf("lp1-lt-penpal") >= 0, true);
  eq("lp.hit156", personaL.hits("大学寄过明信片给外婆吗").indexOf("lp1-lt-postcard") >= 0, true);
  eq("lp.hit157", personaL.hits("现在还有人写贺卡吗你收过手写的信吗").indexOf("lp1-lt-now") >= 0, true);
  eq("lp.hit158", personaL.hits("你驾照在哪学的车驾校教练凶吗").indexOf("lp2-lc-first") >= 0, true);
  eq("lp.hit159", personaL.hits("考驾照你挂过科吗科目三好过吗").indexOf("lp2-lc-exam") >= 0, true);
  eq("lp.hit160", personaL.hits("拿证到现在开过车吗租车自驾过吗").indexOf("lp2-lc-drive") >= 0, true);
  eq("lp.hit161", personaL.hits("你开车有路怒吗停车难不难").indexOf("lp2-lc-rules") >= 0, true);
  eq("lp.hit162", personaL.hits("镇上逢三六九的圩日你去过吗").indexOf("lp1-fair-day") >= 0, true);
  eq("lp.hit163", personaL.hits("庙会戏台底下听戏你爱看吗").indexOf("lp1-fair-temple") >= 0, true);
  eq("lp.hit164", personaL.hits("货郎拨浪鼓那种担子你见过吗").indexOf("lp1-fair-peddler") >= 0, true);
  eq("lp.hit165", personaL.hits("过年年货集跟着妈妈置年货").indexOf("lp1-fair-year") >= 0, true);
  eq("lp.hit166", personaL.hits("体育课体测你立定跳远跳多远").indexOf("lp1-gym-daily") >= 0, true);
  eq("lp.hit167", personaL.hits("课间打乒乓球羽毛球你捡球出名").indexOf("lp1-gym-pong") >= 0, true);
  eq("lp.hit168", personaL.hits("单杠双杠引体向上你能做几个").indexOf("lp1-gym-bar") >= 0, true);
  eq("lp.hit169", personaL.hits("体育老师有事这节课代课自由活动").indexOf("lp1-gym-free") >= 0, true);
  eq("lp.hit170", personaL.hits("夏天你为什么出门带遮阳伞防晒伞").indexOf("lp2-um-shade") >= 0, true);
  eq("lp.hit171", personaL.hits("你丢伞丢过多少把买伞什么标准").indexOf("lp2-um-lose") >= 0, true);
  eq("lp.hit172", personaL.hits("你挑伞看伞骨吗收伞晾伞什么规矩").indexOf("lp2-um-rules") >= 0, true);
  eq("lp.hit173", personaL.hits("两个人共伞你有什么讲究吗淋雨").indexOf("lp2-um-rain") >= 0, true);
  eq("lp.hit174", personaL.hits("你爸听评书那个收音机还在吗单田芳").indexOf("lp1-rd-book") >= 0, true);
  eq("lp.hit175", personaL.hits("镇广播站点歌节目你点过吗戏匣子").indexOf("lp1-rd-song") >= 0, true);
  eq("lp.hit176", personaL.hits("收音机坏了你拍两下还是拧螺丝天线").indexOf("lp1-rd-fix") >= 0, true);
  eq("lp.hit177", personaL.hits("你画画听播客还是听歌白噪音").indexOf("lp1-rd-podcast") >= 0, true);
  eq("lp.hit178", personaL.hits("镇上录像厅门口的海报你看过吗").indexOf("lp1-vd-hall") >= 0, true);
  eq("lp.hit179", personaL.hits("你们家影碟机放VCD光碟那种").indexOf("lp1-vd-machine") >= 0, true);
  eq("lp.hit180", personaL.hits("租碟要押金吗碟店你常去吗").indexOf("lp1-vd-rent") >= 0, true);
  eq("lp.hit181", personaL.hits("碟面划了跳帧光碟你怎么保养").indexOf("lp1-vd-care") >= 0, true);
  eq("lp.hit182", personaL.hits("你会打斗地主吗扑克算牌厉害吗").indexOf("lp2-cg-poker") >= 0, true);
  eq("lp.hit183", personaL.hits("你会打麻将吗过年牌桌看牌").indexOf("lp2-cg-mahjong") >= 0, true);
  eq("lp.hit184", personaL.hits("团建狼人杀桌游剧本杀你去吗").indexOf("lp2-cg-board") >= 0, true);
  eq("lp.hit185", personaL.hits("五子棋棋摊观棋支招你下得赢吗").indexOf("lp2-cg-watch") >= 0, true);
  eq("lp.hit186", personaL.hits("你家热水瓶暖壶灌开水什么规矩").indexOf("lp1-kw-flask") >= 0, true);
  eq("lp.hit187", personaL.hits("烧水要滚几遍阴阳水能喝吗水垢").indexOf("lp1-kw-boil") >= 0, true);
  eq("lp.hit188", personaL.hits("学校开水房打水排队大学提暖壶").indexOf("lp1-kw-school") >= 0, true);
  eq("lp.hit189", personaL.hits("你只喝温水不喝冰水恒温壶多少度").indexOf("lp1-kw-now") >= 0, true);
  eq("lp.hit190", personaL.hits("外婆家鸡窝掏蛋你干过吗下蛋").indexOf("lp1-pf-coop") >= 0, true);
  eq("lp.hit191", personaL.hits("喂鸡撒食有什么讲究鸡食配方").indexOf("lp1-pf-feed") >= 0, true);
  eq("lp.hit192", personaL.hits("公鸡打鸣杀年鸡鸡毛扎毽子").indexOf("lp1-pf-rooster") >= 0, true);
  eq("lp.hit193", personaL.hits("拾来的蛋都去哪了卖蛋换钱").indexOf("lp1-pf-egg") >= 0, true);
  eq("lp.hit194", personaL.hits("泡脚放艾草什么讲究水温").indexOf("lp2-fs-soak") >= 0, true);
  eq("lp.hit195", personaL.hits("你用什么牙刷刷牙够两分钟吗牙线").indexOf("lp2-fs-teeth") >= 0, true);
  eq("lp.hit196", personaL.hits("画画的人洗手勤护手霜常备吗洗脸").indexOf("lp2-fs-wash") >= 0, true);
  eq("lp.hit197", personaL.hits("你睡前洗漱流程固定吗晨间次序").indexOf("lp2-fs-flow") >= 0, true);
  eq("lp.hit198", personaL.hits("露天电影什么样幕布是布做的吗").indexOf("lp1-movie-first") >= 0, true);
  eq("lp.hit199", personaL.hits("放映员换片倒片什么手艺").indexOf("lp1-movie-man") >= 0, true);
  eq("lp.hit200", personaL.hits("露天电影要占座吗散场什么样").indexOf("lp1-movie-seat") >= 0, true);
  eq("lp.hit201", personaL.hits("老电影重映你还会去看吗").indexOf("lp1-movie-now") >= 0, true);
  eq("lp.hit202", personaL.hits("插秧为什么倒着走姨婆家").indexOf("lp1-rice-aunt") >= 0, true);
  eq("lp.hit203", personaL.hits("双抢打谷晒谷干过什么活").indexOf("lp1-rice-harvest") >= 0, true);
  eq("lp.hit204", personaL.hits("在草垛里睡过午觉吗稻草人").indexOf("lp1-rice-straw") >= 0, true);
  eq("lp.hit205", personaL.hits("碾米房新米锅巴留过吗").indexOf("lp1-rice-mill") >= 0, true);
  eq("lp.hit206", personaL.hits("豁口的搪瓷缸你还留着吗").indexOf("lp2-tb-enamel") >= 0, true);
  eq("lp.hit207", personaL.hits("盛饭不许压尖端碗有什么规矩").indexOf("lp2-tb-bowl") >= 0, true);
  eq("lp.hit208", personaL.hits("你的筷子为什么不换新的").indexOf("lp2-tb-chopstick") >= 0, true);
  eq("lp.hit209", personaL.hits("出租屋餐具要贴名字吗洗碗规矩").indexOf("lp2-tb-now") >= 0, true);
  eq("lp.hit210", personaL.hits("小时候抓过蛐蛐吗墙根").indexOf("lp1-cricket-catch") >= 0, true);
  eq("lp.hit211", personaL.hits("蛐蛐罐里铺什么土").indexOf("lp1-cricket-jar") >= 0, true);
  eq("lp.hit212", personaL.hits("蝈蝈和蛐蛐有什么区别").indexOf("lp1-cricket-guo") >= 0, true);
  eq("lp.hit213", personaL.hits("夏夜虫鸣你还在意吗").indexOf("lp1-cricket-now") >= 0, true);
  eq("lp.hit214", personaL.hits("外婆哼过什么童谣").indexOf("lp1-rhyme-lullaby") >= 0, true);
  eq("lp.hit215", personaL.hits("跟我玩个猜谜语吧").indexOf("lp1-rhyme-riddle") >= 0, true);
  eq("lp.hit216", personaL.hits("你乘法口诀怎么背的数数").indexOf("lp1-rhyme-counting") >= 0, true);
  eq("lp.hit217", personaL.hits("你会吹口哨吗哼调子").indexOf("lp1-rhyme-whistle") >= 0, true);
  eq("lp.hit218", personaL.hits("扫帚什么的好好扫地有讲究吗").indexOf("lp2-cl-broom") >= 0, true);
  eq("lp.hit219", personaL.hits("抹布用完要拧干擦桌子").indexOf("lp2-cl-dust") >= 0, true);
  eq("lp.hit220", personaL.hits("家里有鸡毛掸子吗掸灰").indexOf("lp2-cl-feather") >= 0, true);
  eq("lp.hit221", personaL.hits("拖把怎么选拖地有规矩吗").indexOf("lp2-cl-mop") >= 0, true);
  eq("lp.hit222", personaL.hits("小时候的书包是什么样子的").indexOf("lp1-st-bag") >= 0, true);
  eq("lp.hit223", personaL.hits("文具盒是铁皮的还是塑料的").indexOf("lp1-st-box") >= 0, true);
  eq("lp.hit224", personaL.hits("铅笔用转笔刀还是小刀削").indexOf("lp1-st-sharp") >= 0, true);
  eq("lp.hit225", personaL.hits("你有错题本吗怎么整理错题").indexOf("lp1-st-note") >= 0, true);
  eq("lp.hit226", personaL.hits("你们早读课都读什么").indexOf("lp1-cm-morning") >= 0, true);
  eq("lp.hit227", personaL.hits("周一升旗仪式在操场站队").indexOf("lp1-cm-flag") >= 0, true);
  eq("lp.hit228", personaL.hits("晚自习停电过吗自习课").indexOf("lp1-cm-study") >= 0, true);
  eq("lp.hit229", personaL.hits("家长会都是谁去开的").indexOf("lp1-cm-parent") >= 0, true);
  eq("lp.hit230", personaL.hits("垃圾分类你们小区怎么分").indexOf("lp2-ws-sort") >= 0, true);
  eq("lp.hit231", personaL.hits("倒垃圾扔垃圾有什么讲究").indexOf("lp2-ws-take") >= 0, true);
  eq("lp.hit232", personaL.hits("外卖盒快递箱怎么处理").indexOf("lp2-ws-box") >= 0, true);
  eq("lp.hit233", personaL.hits("分类站定时投放过时不候").indexOf("lp2-ws-now") >= 0, true);
  eq("lp.hit234", personaL.hits("夏天晚上见过萤火虫吗").indexOf("lp1-fd-firefly") >= 0, true);
  eq("lp.hit235", personaL.hits("抓过泥鳅黄鳝吗田里").indexOf("lp1-fd-loach") >= 0, true);
  eq("lp.hit236", personaL.hits("塘边钓龙虾用什么饵").indexOf("lp1-fd-crayfish") >= 0, true);
  eq("lp.hit237", personaL.hits("会打水漂吗蒲公英").indexOf("lp1-fd-skip") >= 0, true);
  eq("lp.hit238", personaL.hits("做过竹蜻蜓吗竹片削的").indexOf("lp1-tm-bamboo") >= 0, true);
  eq("lp.hit239", personaL.hits("柳笛是怎么做的春天").indexOf("lp1-tm-willow") >= 0, true);
  eq("lp.hit240", personaL.hits("纸飞机折过几种机翼").indexOf("lp1-tm-plane") >= 0, true);
  eq("lp.hit241", personaL.hits("纸风车怎么钉的转得匀").indexOf("lp1-tm-pinwheel") >= 0, true);
  eq("lp.hit242", personaL.hits("小时候的洗澡水怎么烧的").indexOf("lp2-bt-basin") >= 0, true);
  eq("lp.hit243", personaL.hits("搓背是什么感觉外婆").indexOf("lp2-bt-scrub") >= 0, true);
  eq("lp.hit244", personaL.hits("毛巾怎么挂脸巾脚巾").indexOf("lp2-bt-towel") >= 0, true);
  eq("lp.hit245", personaL.hits("花洒三档淋浴多久").indexOf("lp2-bt-now") >= 0, true);
  eq("lp.hit246", personaL.hits("你外公是木匠吗用过墨斗").indexOf("lp1-cp-tools") >= 0, true);
  eq("lp.hit247", personaL.hits("刨花是木头卷的吗好点").indexOf("lp1-cp-shavings") >= 0, true);
  eq("lp.hit248", personaL.hits("家里的小木凳鸡笼谁做的").indexOf("lp1-cp-furniture") >= 0, true);
  eq("lp.hit249", personaL.hits("外公的刨子锯子还在吗").indexOf("lp1-cp-legacy") >= 0, true);
  eq("lp.hit250", personaL.hits("坐过渡船过江吗渡口").indexOf("lp1-fy-cross") >= 0, true);
  eq("lp.hit251", personaL.hits("摆渡过江有什么规矩").indexOf("lp1-fy-rules") >= 0, true);
  eq("lp.hit252", personaL.hits("渡口船票多少钱艄公").indexOf("lp1-fy-people") >= 0, true);
  eq("lp.hit253", personaL.hits("轮渡后来停渡了吗").indexOf("lp1-fy-now") >= 0, true);
  eq("lp.hit254", personaL.hits("电饭煲焖饭中途揭盖吗").indexOf("lp2-ka-rice") >= 0, true);
  eq("lp.hit255", personaL.hits("烤箱烘培失败过吗").indexOf("lp2-ka-oven") >= 0, true);
  eq("lp.hit256", personaL.hits("微波炉热饭致癌是真的吗").indexOf("lp2-ka-micro") >= 0, true);
  eq("lp.hit257", personaL.hits("油烟机油网多久洗一次").indexOf("lp2-ka-hood") >= 0, true);
  eq("lp.hit258", personaL.hits("小时候攒过糖纸吗压平").indexOf("lp1-cl-candy") >= 0, true);
  eq("lp.hit259", personaL.hits("你集过邮吗集邮册还在吗").indexOf("lp1-cl-stamp") >= 0, true);
  eq("lp.hit260", personaL.hits("你的票根都留着吗门票").indexOf("lp1-cl-ticket") >= 0, true);
  eq("lp.hit261", personaL.hits("你现在还收集东西吗攒东西").indexOf("lp1-cl-now") >= 0, true);
  eq("lp.hit262", personaL.hits("你学骑车摔过吗掏腿").indexOf("lp1-rb-learn") >= 0, true);
  eq("lp.hit263", personaL.hits("你爸爸的自行车载过什么").indexOf("lp1-rb-dad") >= 0, true);
  eq("lp.hit264", personaL.hits("你的车铃是响的吗按铃").indexOf("lp1-rb-repair") >= 0, true);
  eq("lp.hit265", personaL.hits("你现在还骑自行车吗周末").indexOf("lp1-rb-now") >= 0, true);
  eq("lp.hit266", personaL.hits("豆浆油条你现在还吃吗早点摊").indexOf("lp2-bf-street") >= 0, true);
  eq("lp.hit267", personaL.hits("你小时候的早餐吃什么粥").indexOf("lp2-bf-childhood") >= 0, true);
  eq("lp.hit268", personaL.hits("大学食堂早餐多少钱抢吗").indexOf("lp2-bf-college") >= 0, true);
  eq("lp.hit269", personaL.hits("你吃早饭吗早餐重要吗").indexOf("lp2-bf-now") >= 0, true);
  eq("lp.hit270", personaL.hits("你老家屋后的竹林还在吗挖过笋吗").indexOf("lp1-ba-grove") >= 0, true);
  eq("lp.hit271", personaL.hits("竹篾条编的筛子簸箕").indexOf("lp1-ba-weave") >= 0, true);
  eq("lp.hit272", personaL.hits("夏天乘凉坐竹椅还是躺椅").indexOf("lp1-ba-chair") >= 0, true);
  eq("lp.hit273", personaL.hits("你家现在还有竹制品吗竹筷子").indexOf("lp1-ba-now") >= 0, true);
  eq("lp.hit274", personaL.hits("村口的井台打水用水桶").indexOf("lp1-wl-tai") >= 0, true);
  eq("lp.hit275", personaL.hits("压水井要先灌引水吗").indexOf("lp1-wl-ya") >= 0, true);
  eq("lp.hit276", personaL.hits("井水有什么讲究水缸盖吗").indexOf("lp1-wl-guiju") >= 0, true);
  eq("lp.hit277", personaL.hits("老家通了自来水老井还在吗").indexOf("lp1-wl-now") >= 0, true);
  eq("lp.hit278", personaL.hits("外婆家的挂钟整点报时准吗").indexOf("lp2-ck-gua") >= 0, true);
  eq("lp.hit279", personaL.hits("你戴过手表吗第一块表是什么").indexOf("lp2-ck-biao") >= 0, true);
  eq("lp.hit280", personaL.hits("你怎么对时的北京时间").indexOf("lp2-ck-duishi") >= 0, true);
  eq("lp.hit281", personaL.hits("家里没挂钟看时间用手机吗").indexOf("lp2-ck-now") >= 0, true);
  eq("lp.hit282", personaL.hits("你第一次钓鱼是谁教的鱼竿哪来的").indexOf("lp1-fisher-1") >= 0, true);
  eq("lp.hit283", personaL.hits("鱼漂顶漂黑漂怎么分辨").indexOf("lp1-fisher-2") >= 0, true);
  eq("lp.hit284", personaL.hits("钓到的鱼谁烧收竿有什么规矩").indexOf("lp1-fisher-3") >= 0, true);
  eq("lp.hit285", personaL.hits("你现在还钓鱼吗河边看人钓").indexOf("lp1-fisher-4") >= 0, true);
  eq("lp.hit286", personaL.hits("你喝的第一杯奶茶是珍珠奶茶吗").indexOf("lp2-milktea-1") >= 0, true);
  eq("lp.hit287", personaL.hits("奶茶点单三分糖去冰的理由").indexOf("lp2-milktea-2") >= 0, true);
  eq("lp.hit288", personaL.hits("你请人喝奶茶有什么规矩吗").indexOf("lp2-milktea-3") >= 0, true);
  eq("lp.hit289", personaL.hits("一杯奶茶两根炭笔你戒糖了吗").indexOf("lp2-milktea-4") >= 0, true);
  eq("lp.hit290", personaL.hits("你第一次掉牙换牙的时候什么样").indexOf("lp1-tooth-1") >= 0, true);
  eq("lp.hit291", personaL.hits("掉的上牙扔屋顶下牙扔哪").indexOf("lp1-tooth-2") >= 0, true);
  eq("lp.hit292", personaL.hits("换牙的时候门牙豁口漏风吗").indexOf("lp1-tooth-3") >= 0, true);
  eq("lp.hit293", personaL.hits("你现在的牙恒牙怎么样").indexOf("lp1-tooth-4") >= 0, true);
  eq("lp.hit294", personaL.hits("你小时候的连环画小人书哪来的").indexOf("lp1-comics-1") >= 0, true);
  eq("lp.hit295", personaL.hits("你画画的构图分镜感觉哪学的").indexOf("lp1-comics-2") >= 0, true);
  eq("lp.hit296", personaL.hits("拍画片你小时候玩过吗").indexOf("lp1-comics-3") >= 0, true);
  eq("lp.hit297", personaL.hits("你收藏的连环画报是哪来的").indexOf("lp1-comics-4") >= 0, true);
  eq("lp.hit298", personaL.hits("你人生第一次看见雪什么反应").indexOf("lp2-snow-1") >= 0, true);
  eq("lp.hit299", personaL.hits("南方人下雪结冰路怎么走").indexOf("lp2-snow-2") >= 0, true);
  eq("lp.hit300", personaL.hits("你画过雪景吗留白怎么留").indexOf("lp2-snow-3") >= 0, true);
  eq("lp.hit301", personaL.hits("下雪了你会激动吗等雪吗").indexOf("lp2-snow-4") >= 0, true);
  eq("lp.hit302", personaL.hits("你们家烧的柴哪来的要捡柴吗").indexOf("lp1-fw-1") >= 0, true);
  eq("lp.hit303", personaL.hits("你会劈柴吗柴刀怎么用").indexOf("lp1-fw-2") >= 0, true);
  eq("lp.hit304", personaL.hits("码柴有什么讲究柴堆怎么码").indexOf("lp1-fw-3") >= 0, true);
  eq("lp.hit305", personaL.hits("你还在烧柴吗燃气灶呢").indexOf("lp1-fw-4") >= 0, true);
  eq("lp.hit306", personaL.hits("家里来客人你们会留饭吗").indexOf("lp1-hp-1") >= 0, true);
  eq("lp.hit307", personaL.hits("来客人了要先添碗擦碗吗").indexOf("lp1-hp-2") >= 0, true);
  eq("lp.hit308", personaL.hits("吃饭坐席上座有什么规矩").indexOf("lp1-hp-3") >= 0, true);
  eq("lp.hit309", personaL.hits("家里来客人走的时候你怎么送客").indexOf("lp1-hp-4") >= 0, true);
  eq("lp.hit310", personaL.hits("去朋友家你会带伴手礼吗").indexOf("lp2-ps-1") >= 0, true);
  eq("lp.hit311", personaL.hits("你送人东西会自己做手作小卡吗").indexOf("lp2-ps-2") >= 0, true);
  eq("lp.hit312", personaL.hits("你出门会给爸妈带东西吗带给他什么").indexOf("lp2-ps-3") >= 0, true);
  eq("lp.hit313", personaL.hits("收到礼物你会还礼回礼吗").indexOf("lp2-ps-4") >= 0, true);
  eq("lp.hit314", personaL.hits("你小时候点的煤油灯还记得吗").indexOf("lp1-ln-1") >= 0, true);
  eq("lp.hit315", personaL.hits("灯芯烧出灯花你会怎么处理").indexOf("lp1-ln-2") >= 0, true);
  eq("lp.hit316", personaL.hits("洋火划火柴有什么讲究").indexOf("lp1-ln-3") >= 0, true);
  eq("lp.hit317", personaL.hits("你们村第一次来电的时候什么样").indexOf("lp1-ln-4") >= 0, true);
  eq("lp.hit318", personaL.hits("你小时候的照相馆是什么样").indexOf("lp1-ph-1") >= 0, true);
  eq("lp.hit319", personaL.hits("拍照的背景布布景有多少种").indexOf("lp1-ph-2") >= 0, true);
  eq("lp.hit320", personaL.hits("那时候洗照片要等多久").indexOf("lp1-ph-3") >= 0, true);
  eq("lp.hit321", personaL.hits("你的毕业照合影还在吗").indexOf("lp1-ph-4") >= 0, true);
  eq("lp.hit322", personaL.hits("你小时候谁给你梳头梳子").indexOf("lp2-cb-1") >= 0, true);
  eq("lp.hit323", personaL.hits("你会扎辫子吗辫子怎么扎").indexOf("lp2-cb-2") >= 0, true);
  eq("lp.hit324", personaL.hits("你的头绳橡皮筋是攒下来的吗").indexOf("lp2-cb-3") >= 0, true);
  eq("lp.hit325", personaL.hits("你平时护发有什么讲究发梢").indexOf("lp2-cb-4") >= 0, true);
  eq("lp.hit326", personaL.hits("你小时候推过石磨吗").indexOf("lp1-ml-1") >= 0, true);
  eq("lp.hit327", personaL.hits("磨盘的磨眼是干什么的").indexOf("lp1-ml-2") >= 0, true);
  eq("lp.hit328", personaL.hits("你外婆会磨豆浆点豆花吗").indexOf("lp1-ml-3") >= 0, true);
  eq("lp.hit329", personaL.hits("你家现在还用豆浆机吗石磨呢").indexOf("lp1-ml-4") >= 0, true);
  eq("lp.hit330", personaL.hits("你们老屋请人捡瓦过吗").indexOf("lp1-tl-1") >= 0, true);
  eq("lp.hit331", personaL.hits("老房子漏雨你们怎么办").indexOf("lp1-tl-2") >= 0, true);
  eq("lp.hit332", personaL.hits("瓦当滴水线你观察过吗").indexOf("lp1-tl-3") >= 0, true);
  eq("lp.hit333", personaL.hits("老家青瓦的老屋还在吗").indexOf("lp1-tl-4") >= 0, true);
  eq("lp.hit334", personaL.hits("你的第一双塑料拖鞋还记得吗").indexOf("lp2-sl-1") >= 0, true);
  eq("lp.hit335", personaL.hits("浴室拖鞋为什么单独放趿拉").indexOf("lp2-sl-2") >= 0, true);
  eq("lp.hit336", personaL.hits("冬天你的棉拖鞋哪来的").indexOf("lp2-sl-3") >= 0, true);
  eq("lp.hit337", personaL.hits("你进家门会换鞋吗一次几双").indexOf("lp2-sl-4") >= 0, true);
  eq("lp.hit338", personaL.hits("你外婆家的蓑衣是谁编的").indexOf("lp1-rg-1") >= 0, true);
  eq("lp.hit339", personaL.hits("斗笠和伞有什么区别").indexOf("lp1-rg-2") >= 0, true);
  eq("lp.hit340", personaL.hits("你小时候的黄雨衣还在吗").indexOf("lp1-rg-3") >= 0, true);
  eq("lp.hit341", personaL.hits("雨具用完要怎么收晾干再挂").indexOf("lp1-rg-4") >= 0, true);
  eq("lp.hit342", personaL.hits("你踩过碓吗舂米的碓").indexOf("lp1-pd-1") >= 0, true);
  eq("lp.hit343", personaL.hits("你家那只小石臼现在在哪").indexOf("lp1-pd-2") >= 0, true);
  eq("lp.hit344", personaL.hits("你打过糍粑吗糯米糍粑").indexOf("lp1-pd-3") >= 0, true);
  eq("lp.hit345", personaL.hits("外婆家的石磨和石臼谁分工").indexOf("lp1-pd-4") >= 0, true);
  eq("lp.hit346", personaL.hits("你外婆洗衣服用什么洗衣皂").indexOf("lp2-sp-1") >= 0, true);
  eq("lp.hit347", personaL.hits("你外婆的香皂什么味道皂香").indexOf("lp2-sp-2") >= 0, true);
  eq("lp.hit348", personaL.hits("用剩的皂你们怎么处理剩皂").indexOf("lp2-sp-3") >= 0, true);
  eq("lp.hit349", personaL.hits("你现在用洗手液还是香皂沐浴露").indexOf("lp2-sp-4") >= 0, true);
  eq("lp.hit350", personaL.hits("你家猪圈养过几头猪").indexOf("lp1-pg-1") >= 0, true);
  eq("lp.hit351", personaL.hits("猪食怎么配的喂猪几点").indexOf("lp1-pg-2") >= 0, true);
  eq("lp.hit352", personaL.hits("过年杀年猪熬油渣").indexOf("lp1-pg-3") >= 0, true);
  eq("lp.hit353", personaL.hits("腊肉怎么熏的腊味哪买").indexOf("lp1-pg-4") >= 0, true);
  eq("lp.hit354", personaL.hits("见过犁田吗耕牛使唤").indexOf("lp1-pw-1") >= 0, true);
  eq("lp.hit355", personaL.hits("放过牛吗骑牛背").indexOf("lp1-pw-2") >= 0, true);
  eq("lp.hit356", personaL.hits("牛栏过冬草料牛轭").indexOf("lp1-pw-3") >= 0, true);
  eq("lp.hit357", personaL.hits("村里耕牛后来哪去了旋耕机").indexOf("lp1-pw-4") >= 0, true);
  eq("lp.hit358", personaL.hits("家里灯泡瓦数白炽灯").indexOf("lp2-lp-1") >= 0, true);
  eq("lp.hit359", personaL.hits("画画台灯灯光讲究灯罩").indexOf("lp2-lp-2") >= 0, true);
  eq("lp.hit360", personaL.hits("床头灯睡前亮不亮").indexOf("lp2-lp-3") >= 0, true);
  eq("lp.hit361", personaL.hits("小夜灯感应灯家里灯").indexOf("lp2-lp-4") >= 0, true);
  eq("lp.hit362", personaL.hits("挑水扁担外婆挑水的样子").indexOf("lp1-cy-1") >= 0, true);
  eq("lp.hit363", personaL.hits("秋收挑谷晒场粮仓").indexOf("lp1-cy-2") >= 0, true);
  eq("lp.hit364", personaL.hits("挑担换肩歇肩怎么歇").indexOf("lp1-cy-3") >= 0, true);
  eq("lp.hit365", personaL.hits("扁担后来哪去了买菜车").indexOf("lp1-cy-4") >= 0, true);
  eq("lp.hit366", personaL.hits("院子枣树打枣").indexOf("lp1-tr-1") >= 0, true);
  eq("lp.hit367", personaL.hits("小时候爬树树杈").indexOf("lp1-tr-2") >= 0, true);
  eq("lp.hit368", personaL.hits("堤上老樟树量树围树").indexOf("lp1-tr-3") >= 0, true);
  eq("lp.hit369", personaL.hits("夏天树荫乘凉打盹").indexOf("lp1-tr-4") >= 0, true);
  eq("lp.hit370", personaL.hits("小时候挂钥匙红绳丢了钥匙").indexOf("lp2-ky-1") >= 0, true);
  eq("lp.hit371", personaL.hits("外婆钥匙串配钥匙").indexOf("lp2-ky-2") >= 0, true);
  eq("lp.hit372", personaL.hits("老门锁开锁口诀").indexOf("lp2-ky-3") >= 0, true);
  eq("lp.hit373", personaL.hits("手机密码指纹锁规矩").indexOf("lp2-ky-4") >= 0, true);
  eq("lp.hit374", personaL.hits("你家那台缝纫机是蜜蜂牌的吗").indexOf("lp1-sw-1") >= 0, true);
  eq("lp.hit375", personaL.hits("新裤子长了你会改裤脚吗").indexOf("lp1-sw-2") >= 0, true);
  eq("lp.hit376", personaL.hits("线轴见底要不要缠新卷").indexOf("lp1-sw-3") >= 0, true);
  eq("lp.hit377", personaL.hits("衣服掉扣子你自己钉回去吗").indexOf("lp1-sw-4") >= 0, true);
  eq("lp.hit378", personaL.hits("阳台那口腌菜坛是干什么的").indexOf("lp1-pk-1") >= 0, true);
  eq("lp.hit379", personaL.hits("你会腌雪里蕻萝卜干吗").indexOf("lp1-pk-2") >= 0, true);
  eq("lp.hit380", personaL.hits("你家咸菜上桌有什么讲究").indexOf("lp1-pk-3") >= 0, true);
  eq("lp.hit381", personaL.hits("外卖太油你配开胃小菜吗").indexOf("lp1-pk-4") >= 0, true);
  eq("lp.hit382", personaL.hits("你会买全降噪的耳机吗").indexOf("lp2-hp-1") >= 0, true);
  eq("lp.hit383", personaL.hits("画画时单曲循环不腻吗").indexOf("lp2-hp-2") >= 0, true);
  eq("lp.hit384", personaL.hits("地铁上外放的人你怎么看").indexOf("lp2-hp-3") >= 0, true);
  eq("lp.hit385", personaL.hits("你还留着旧的有线耳机吗").indexOf("lp2-hp-4") >= 0, true);
  eq("lp.hit386", personaL.hits("开学发新课本包书皮吗").indexOf("lp1-tx-1") >= 0, true);
  eq("lp.hit387", personaL.hits("语文课本插图你研究过吗").indexOf("lp1-tx-2") >= 0, true);
  eq("lp.hit388", personaL.hits("课本边角涂鸦画小人吗").indexOf("lp1-tx-3") >= 0, true);
  eq("lp.hit389", personaL.hits("毕业时那些旧课本卖了没").indexOf("lp1-tx-4") >= 0, true);
  eq("lp.hit390", personaL.hits("你外婆烧火灶膛有什么讲究").indexOf("lp1-stv-1") >= 0, true);
  eq("lp.hit391", personaL.hits("灶膛掏灰掏出来的灰有用吗").indexOf("lp1-stv-2") >= 0, true);
  eq("lp.hit392", personaL.hits("灶膛里煨红薯好吃吗").indexOf("lp1-stv-3") >= 0, true);
  eq("lp.hit393", personaL.hits("你老家屋顶的炊烟还记得吗").indexOf("lp1-stv-4") >= 0, true);
  eq("lp.hit394", personaL.hits("你冰箱里的东西怎么摆").indexOf("lp2-fr-1") >= 0, true);
  eq("lp.hit395", personaL.hits("老冰箱化霜你干过吗").indexOf("lp2-fr-2") >= 0, true);
  eq("lp.hit396", personaL.hits("你收集冰箱贴吗").indexOf("lp2-fr-3") >= 0, true);
  eq("lp.hit397", personaL.hits("你怎么保鲜剩的菜").indexOf("lp2-fr-4") >= 0, true);
  eq("lp.hit398", personaL.hits("你会用杆秤和秤砣吗").indexOf("lp1-sc-1") >= 0, true);
  eq("lp.hit399", personaL.hits("定盘星和秤星你认识吗").indexOf("lp1-sc-2") >= 0, true);
  eq("lp.hit400", personaL.hits("圩上过秤压秤有什么讲究").indexOf("lp1-sc-3") >= 0, true);
  eq("lp.hit401", personaL.hits("现在都用电子秤还在乎斤两吗").indexOf("lp1-sc-4") >= 0, true);
  eq("lp.hit402", personaL.hits("你小时候在哪儿剃头怕不怕推子").indexOf("lp1-hc-1") >= 0, true);
  eq("lp.hit403", personaL.hits("满月剃胎发有什么讲究").indexOf("lp1-hc-2") >= 0, true);
  eq("lp.hit404", personaL.hits("剃头系上围布什么感觉").indexOf("lp1-hc-3") >= 0, true);
  eq("lp.hit405", personaL.hits("你的刘海是自己剪的吗").indexOf("lp1-hc-4") >= 0, true);
  eq("lp.hit406", personaL.hits("你第一枚硬币投进存钱罐了吗").indexOf("lp2-pb-1") >= 0, true);
  eq("lp.hit407", personaL.hits("存钱罐满了是摔罐还是开罐").indexOf("lp2-pb-2") >= 0, true);
  eq("lp.hit408", personaL.hits("你的工资怎么分三罐子").indexOf("lp2-pb-3") >= 0, true);
  eq("lp.hit409", personaL.hits("手机余额和零钱你怎么存").indexOf("lp2-pb-4") >= 0, true);
  eq("lp.hit410", personaL.hits("镇上铁匠铺打铁什么样").indexOf("lp1-sm-1") >= 0, true);
  eq("lp.hit411", personaL.hits("铁砧和淬火有什么讲究").indexOf("lp1-sm-2") >= 0, true);
  eq("lp.hit412", personaL.hits("家里的锄头镰刀哪来的").indexOf("lp1-sm-3") >= 0, true);
  eq("lp.hit413", personaL.hits("白铁和不锈钢你怎么看").indexOf("lp1-sm-4") >= 0, true);
  eq("lp.hit414", personaL.hits("弹棉花铺子什么声音").indexOf("lp1-ct-1") >= 0, true);
  eq("lp.hit415", personaL.hits("被胎上罩纱线做什么").indexOf("lp1-ct-2") >= 0, true);
  eq("lp.hit416", personaL.hits("旧棉翻新值得吗").indexOf("lp1-ct-3") >= 0, true);
  eq("lp.hit417", personaL.hits("羽绒被和喜被哪床暖").indexOf("lp1-ct-4") >= 0, true);
  eq("lp.hit418", personaL.hits("出门充电宝数据线怎么带").indexOf("lp2-pw-1") >= 0, true);
  eq("lp.hit419", personaL.hits("电量红格省电模式怎么用").indexOf("lp2-pw-2") >= 0, true);
  eq("lp.hit420", personaL.hits("插线板插座有什么规矩").indexOf("lp2-pw-3") >= 0, true);
  eq("lp.hit421", personaL.hits("共享充电宝租借要还吗").indexOf("lp2-pw-4") >= 0, true);
  const cfL = fsL.readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  ok("lp.wire", cfL.indexOf('require.async("../../lorepack1/index.js")') >= 0 && cfL.indexOf('require.async("../../lorepack2/index.js")') >= 0 && cfL.indexOf("persona.addLore(m.entries)") >= 0 && cfL.indexOf(".catch(function () {})") >= 0 && cfL.indexOf("loadLorePacks,") >= 0, "chatFlow.loadLorePacks：require.async 字面量路径两包（变量路径会被静态分析摇掉整包）+ persona.addLore 挂载 + catch 静默降级（主包 70 卷照常服务）+ exports");
  const chatL = fsL.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8");
  ok("lp.chat-call", chatL.indexOf("chatFlow.loadLorePacks();") >= 0 && chatL.indexOf("不阻塞开屏，失败静默") >= 0, "chat.onLoad 预载调用：分包词条异步预载不阻塞开屏");
  const personaSrc = fsL.readFileSync(__dirname + "/../miniprogram/utils/persona.js", "utf8");
  ok("lp.addLore-impl", /function addLore\(entries\)/.test(personaSrc) && personaSrc.indexOf("lexCache = null; // 新词条进池，bigram 索引重建") >= 0 && personaSrc.indexOf("addLore: addLore") >= 0, "persona.addLore：按 id 幂等追加 + lexCache 置空重建索引（漏了置空检索永远看不到新词条）+ 导出");
  const appJsonL = JSON.parse(fsL.readFileSync(__dirname + "/../miniprogram/app.json", "utf8"));
  const roots = (appJsonL.subPackages || []).map((s) => s.root);
  eq("lp.appjson", roots.indexOf("lorepack1") >= 0 && roots.indexOf("lorepack2") >= 0, true);
  ok("lp.appjson-pages", (appJsonL.subPackages || []).every((s) => s.root.indexOf("lorepack") === 0 && Array.isArray(s.pages) && s.pages.length === 0), "app.json subPackages：lorepack1/2 纯资源分包声明（pages 空数组不参与路由）");
});

asyncTests.push(async function testMultiSelect() {
  // v1.226.0 多选（微信长按→多选 同构）：选择态勾选+底部工具栏批量删除（个人自用裁剪只留删除）
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("ms.menu", src.split('"多选"').length - 1 >= 4 && src.indexOf("if (!this.data.streaming) items.push(\"多选\")") >= 0, "两侧长按菜单都出「多选」，user 侧流式中不出（AI 侧本就在非流式分支）");
  ok("ms.tap", src.indexOf("onPreviewImg(e) {") >= 0 && src.indexOf("if (this.data.multiOpen) return this.toggleSel(e);") >= 0 && src.indexOf("toggleSel(e) {") >= 0, "多选态点圈/点气泡都切换勾选（两个 tap handler 开头守卫转 toggleSel）");
  ok("ms.state", src.indexOf("multiOpen: false,") >= 0 && src.indexOf("m.selected = !m.selected;") >= 0 && src.indexOf("this.messages.forEach((m) => { m.selected = false; });") >= 0, "selected 只挂内存不落库，exitMulti 窗口+账本双清防残留");
  ok("ms.del", src.indexOf("multiDelete() {") >= 0 && src.indexOf("this.messages.filter((m) => !m.selected)") >= 0 && src.indexOf("confirmColor: \"#fa5151\"") >= 0, "红字二次确认后整批移出账本+setMessages 重装窗口时间条重算");
  ok("ms.voice", src.indexOf("m.selected && m.voicePath && m.id === this.data.playingVoice") >= 0, "只在被删的正是回放中语音时先停（不动别的回放）");
  ok("ms.wxml", wxml.split("sel-circle").length - 1 >= 2 && wxml.indexOf('wx:if="{{!multiOpen}}" class="input-bar"') >= 0 && wxml.indexOf('class="multi-bar"') >= 0, "两行首勾选圈，多选态输入栏让位底部工具栏（微信同构）");
  ok("ms.wxss", wxss.indexOf(".sel-circle.on") >= 0 && wxss.indexOf(".multi-del") >= 0 && wxss.indexOf("var(--wx-brand)") >= 0, "选中品牌绿底白勾，删除红字零选灰");
});

asyncTests.push(async function testFavorite() {
  // v1.189.0 收藏（微信长按→收藏同构）：消息副本独立留存，清空聊天记录不动它
  const store = require("../miniprogram/utils/store");
  // store 层真行为：存取往返 + 上限 200 截尾（留最新的）
  store.saveFavorites([{ content: "旧" }]);
  const many = [];
  for (let i = 0; i < 205; i += 1) many.push({ content: "c" + i });
  store.saveFavorites(many);
  const favs = store.loadFavorites();
  ok("fv.store", favs.length === 200 && favs[199].content === "c204" && favs[0].content === "c5", "slice(-200) 留最新，读回与写入一致");
  store.saveFavorites([]);
  ok("fv.empty", store.loadFavorites().length === 0);
  // 聊天页 wx 胶水层：两个长按菜单都有「收藏」，照片收藏拷图进 /aigf_fav
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("fv.menu", src.split('pick === "收藏"').length - 1 === 2 && src.split("this.favoriteMsg(m)").length - 1 === 2, "她/他的长按菜单各挂一个收藏（用户菜单 v1.263 起尾缀搜一搜，菜单整串归 ss.menu 断言）");
  ok("fv.guard", src.indexOf("favoriteMsg(m)") >= 0 && src.indexOf("if (m.recalled) return;") >= 0 && src.indexOf('title: "已收藏"') >= 0);
  ok("fv.img-copy", src.indexOf('"/aigf_fav"') >= 0 && src.indexOf("fsm.copyFile({") >= 0 && src.indexOf("fsm.mkdir({") >= 0 && src.indexOf("fav.imgPath = dest") >= 0, "照片收藏自带原图，不随 /aigf_chat 清场");
  ok("fv.copy-fallback", src.indexOf("fail: done") >= 0, "图没拷成也收藏文字部分");
  // 清空聊天不清收藏：settings clearChat 只动账本+相册目录，不碰收藏
  const settings = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  ok("fv.clear-guard", settings.indexOf("store.clearHistory();") >= 0 && settings.indexOf("/aigf_chat") >= 0 && settings.indexOf("Favorites") < 0, "清空现场不出现收藏接口");
  // 收藏页：读副本清单出列表、长按删除、孤儿图卫生
  const page = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.js", "utf-8");
  ok("fv.page-glue", page.indexOf("store.loadFavorites()") >= 0 && page.indexOf("onItemLongPress") >= 0 && page.indexOf("favs.splice(index, 1)") >= 0 && page.indexOf("store.saveFavorites(favs)") >= 0 && page.indexOf("cleanDir(DIR") >= 0 && page.indexOf('"/aigf_fav"') >= 0);
  const appJson = JSON.parse(require("fs").readFileSync(__dirname + "/../miniprogram/app.json", "utf-8"));
  ok("fv.register", appJson.pages.indexOf("pages/favorites/favorites") >= 0);
  const profileJs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/profile/profile.js", "utf-8");
  const profileWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/profile/profile.wxml", "utf-8");
  ok("fv.entry", profileJs.indexOf("goFavorites") >= 0 && profileWxml.indexOf('bindtap="goFavorites"') >= 0 && profileWxml.indexOf("我的收藏") >= 0);
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxml", "utf-8");
  ok("fv.wxml", wxml.indexOf('bindlongpress="onItemLongPress"') >= 0 && wxml.indexOf('wx:if="{{item.imgPath}}"') >= 0 && wxml.indexOf("还没有收藏") >= 0);
});

asyncTests.push(async function testFavResend() {
  // v1.194.0 收藏转发回聊天（微信收藏→转发到聊天同构）：长按菜单升级为 [再发一次, 删除]
  const favSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.js", "utf-8");
  ok("fr.sheet", favSrc.indexOf('itemList: ["再发一次", "删除"]') >= 0 && favSrc.indexOf("res.tapIndex === 0") >= 0 && favSrc.indexOf("res.tapIndex === 1") >= 0, "长按菜单 [再发一次, 删除]");
  ok("fr.handoff", (favSrc.indexOf('setStorageSync("favResend"') >= 0 || favSrc.indexOf('handoffs.put("favResend"') >= 0) && favSrc.indexOf("wx.navigateBack()") >= 0 && favSrc.indexOf("{ content: target.content, imgPath: target.imgPath }") >= 0, "只交接不落库，回聊天页消费");
  ok("fr.del", favSrc.indexOf("this.removeItem(index)") >= 0 && favSrc.indexOf("favs.splice(index, 1)") >= 0, "删除仍只删收藏副本");
  const chat = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("fr.consume", chat.indexOf("this.consumeFavResend();") >= 0 && (chat.indexOf('removeStorageSync("favResend")') >= 0 || chat.indexOf('handoffs.take("favResend")') >= 0), "onShow 消费一次性交接");
  ok("fr.guard", chat.indexOf("streaming || this.unloaded || !this.checkApiKey()") >= 0, "流式/无密钥静默放弃不重投");
  ok("fr.img-copyback", chat.indexOf('"/r" + Date.now()') >= 0 && chat.indexOf("srcPath: fav.imgPath") >= 0 && chat.indexOf('fail: () => send("")') >= 0, "图拷回 /aigf_chat，拷不成也发文字");
  ok("fr.mood", (chat.indexOf("chatFlow.photoShare().mood") >= 0 && chat.indexOf("chatFlow.onUserText(userMsg.content)") >= 0) || (chat.indexOf("chatLifecycle.applyUserTurn") >= 0 && chat.indexOf('mode: imgPath ? "photo" : "text"') >= 0), "重发照片走分享管线，纯文字走话题引擎；onUserText 返回值带城市变迁轻锚（v1.312.0）");
});

// 拍一拍后缀（v1.204.0，微信 我→头像→拍一拍 同构）：设置页输入即存，拍时灰字「你拍了拍『小雅』+尾巴」
asyncTests.push(async function testPatSuffix() {
  const store = require("../miniprogram/utils/store");
  store.savePatSuffix(" 的小脸蛋 ");
  eq("pt.roundtrip", store.loadPatSuffix(), "的小脸蛋"); // 存取往返并 trim
  store.savePatSuffix("");
  eq("pt.empty", store.loadPatSuffix(), "");
  const storeSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  ok("pt.store", storeSrc.indexOf('"aigf_pat_suffix"') >= 0 && storeSrc.indexOf("String(text || \"\").trim()") >= 0 && storeSrc.indexOf("loadPatSuffix, savePatSuffix") >= 0, "storage 键+trim 落库+导出单点");
  const setSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  const setWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxml", "utf-8");
  ok("pt.set", setSrc.indexOf("patSuffix: store.loadPatSuffix()") >= 0 && setSrc.indexOf("onPatSuffix(e)") >= 0 && setSrc.indexOf("store.savePatSuffix(v);") >= 0 && setWxml.indexOf("拍一拍后缀") >= 0 && setWxml.indexOf('bindinput="onPatSuffix"') >= 0 && setWxml.indexOf('maxlength="10"') >= 0, "设置页输入框 onShow 初始化+输入即存（微信同款即时保存）");
  const chatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("pt.glue", chatSrc.indexOf('content: "你拍了拍『" + (this.settings.personaName || "小雅") + "』" + (store.loadPatSuffix() || "")') >= 0, "拍一拍灰字尾巴直接跟在名字后，留空=不带");
});

asyncTests.push(async function testFontSize() {
  // v1.196.0 聊天字体大小（微信 设置→聊天→字体大小 同构）：五档滑块，气泡/输入框跟随
  const store = require("../miniprogram/utils/store");
  ok("fs.default", store.loadFontSize() === 1, "未设置默认标准档");
  store.saveFontSize(0);
  ok("fs.store", store.loadFontSize() === 0);
  store.saveFontSize(4);
  ok("fs.store-top", store.loadFontSize() === 4);
  store.saveFontSize(9);
  ok("fs.clamp-high", store.loadFontSize() === 1, "越界回落标准档");
  store.saveFontSize(-1);
  ok("fs.clamp-low", store.loadFontSize() === 1);
  eq("fs.map", store.FONT_SIZES.join(","), "30,34,38,42,46");
  eq("fs.labels", store.FONT_LABELS.join(","), "小,标准,大,超大,特大");
  // 设置页入口：按钮进独立预览页
  const sjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  ok("fs.settings", sjs.indexOf("goFontsize") >= 0 && sjs.indexOf('"/pages/fontsize/fontsize"') >= 0);
  const swxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxml", "utf-8");
  ok("fs.entry", swxml.indexOf('bindtap="goFontsize"') >= 0 && swxml.indexOf("字体大小") >= 0);
  // 字号页真行为：拖动（changing/change 同一 handler）实时存档位，onLoad 读回
  const fjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/fontsize/fontsize.js", "utf-8");
  ok("fs.page", fjs.indexOf("store.loadFontSize()") >= 0 && fjs.indexOf("store.FONT_SIZES") >= 0 && fjs.indexOf("onLevelChange(e)") >= 0 && fjs.indexOf("store.saveFontSize(level)") >= 0);
  const fwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/fontsize/fontsize.wxml", "utf-8");
  ok("fs.wxml", fwxml.indexOf('bindchanging="onLevelChange"') >= 0 && fwxml.indexOf('bindchange="onLevelChange"') >= 0 && fwxml.indexOf("{{sizes[level]}}rpx") >= 0 && fwxml.indexOf("wx:for=\"{{labels}}\"") >= 0, "预览气泡与五档刻度");
  // 聊天页消费：onShow 读档位换 rpx（变了才 setData），经 CSS 变量下发到气泡与输入框
  const chat = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("fs.chat-glue", chat.indexOf("store.FONT_SIZES[store.loadFontSize()]") >= 0 && chat.indexOf("if (fs !== this.data.chatFs) this.setData({ chatFs: fs });") >= 0);
  const chatWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("fs.chat-wxml", chatWxml.indexOf('style="--chat-fs: {{chatFs}}rpx;"') >= 0);
  const chatWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("fs.chat-wxss", chatWxss.split("var(--chat-fs, 34rpx)").length - 1 === 2, "气泡与输入框同源跟随（v1.428.0 标准档 34rpx=微信 17px）");
  // v1.428.0 微信化钉子：输入栏控件抬到微信 40px（80rpx）规格 + 全局灰底 + settings 绿 slider/cell 按钮组
  ok("wx.inputbar-40px", /\.plus-btn\s*\{[^}]*width: 80rpx/.test(chatWxss) && /\.smile-btn\s*\{[^}]*width: 80rpx/.test(chatWxss) && /\.voice-btn\s*\{[^}]*width: 80rpx/.test(chatWxss) && /\.input\s*\{[^}]*min-height: 80rpx/.test(chatWxss) && chatWxss.split("height: 80rpx").length - 1 >= 4, "⊕/笑脸/话筒/按住/发送/输入框全部 80rpx（微信 40px 同款）");
  ok("wx.app-bg", (() => { const aw = require("fs").readFileSync(__dirname + "/../miniprogram/app.wxss", "utf-8"); return aw.indexOf("background: #ededed") >= 0 && aw.indexOf("background: #111111") >= 0 && aw.indexOf("ff7e9d") < 0; })(), "全局底色跟微信灰白体系（浅 #EDEDED/深 #111），粉点缀清零");
  ok("wx.settings-green", swxml.indexOf('activeColor="#07c160"') >= 0 && swxml.indexOf("ff7e9d") < 0, "设置页 slider 转微信品牌绿");
  ok("wx.settings-weui", (() => { const w = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxml", "utf-8"); const s = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxss", "utf-8"); const aw = require("fs").readFileSync(__dirname + "/../miniprogram/app.wxss", "utf-8"); const weui = require("fs").readFileSync(__dirname + "/../miniprogram/styles/weui.wxss", "utf-8"); return aw.indexOf('@import "styles/weui.wxss"') >= 0 && weui.indexOf(".weui-cell_access .weui-cell__ft::after") >= 0 && w.indexOf("weui-cell_access") >= 0 && w.indexOf('class="weui-btn weui-btn_primary"') >= 0 && w.indexOf('class="weui-btn weui-btn_warn"') >= 0 && w.indexOf("weui-cells__title") >= 0 && w.indexOf("weui-cells__tips") >= 0 && s.indexOf(".danger-text") >= 0 && s.indexOf("#3a2e39") < 0 && s.indexOf("#f7f4f8") < 0; })(), "设置页布局直接抄官方开源 WeUI（weui.wxss 全局引入 + weui-cells/weui-cell_access/weui-btn 原生结构，箭头/按压态/暗色全官方），旧手造壳清零");
});

asyncTests.push(async function testReport() {
  // v1.398.0 我们的故事（Spotify Wrapped 同构）：history 账本纯本地统计成年报页
  const report = require("../miniprogram/utils/report");
  // 空账 → null（页面走引导文案）
  ok("rp.empty", report.analyzeStory([], Date.now()) === null && report.analyzeStory(null, Date.now()) === null);
  ok("rp.empty-failed", report.analyzeStory([{ id: "m1", role: "user", content: "hi", ts: 1000, failed: true }], 2000) === null, "failed 消息不算数");
  // 三天三夜账本：天数按日历日去重、互发比、照片、深夜（0-4 点）、最热的一天。
  // 以本地零点为锚构造 ts——深夜判断走 getHours()，UTC 锚点在东八区会漂成上午（实测踩过）
  const H = 3600000, DAY = 86400000;
  const today0 = new Date(); today0.setHours(0, 0, 0, 0);
  const T0 = today0.getTime();
  const mk = (role, content, ts, extra) => Object.assign({ id: "m" + ts + role, role, content, ts }, extra || {});
  const history = [
    mk("user", "早", T0 + 9 * H),
    mk("ai", "早呀", T0 + 9 * H + 1000),
    mk("user", "", T0 + 10 * H, { imgPath: "/x/p1.jpg" }), // 发图无文字也计
    mk("ai", "好看", T0 + 10 * H + 1000),
    mk("user", "还没睡", T0 + DAY + 2 * H), // 次日 2:00 → 深夜
    mk("ai", "我也没", T0 + DAY + 2 * H + 1000),
    mk("user", "晚安", T0 + DAY * 2 + 22 * H)
  ];
  const s = report.analyzeStory(history, T0 + DAY * 3);
  ok("rp.days", s.days === 3 && s.spanDays === 3, "日历日去重 3 天");
  ok("rp.counts", s.msgs === 7 && s.his === 4 && s.hers === 3, "互发口径 4/3");
  ok("rp.photos", s.photos === 1, "user 发图计数");
  ok("rp.nights", s.nights === 2, "0-4 点两笔深夜账");
  ok("rp.hot", s.hotKey === report.dayKey(history[0].ts), "最热一天=第一条消息所在日历日");
  ok("rp.hot-count", s.hotCount === 4, "第一天 4 条最热");
  ok("rp.hot-text", s.hotText === report.monthDayOfKey(s.hotKey) && /月.*日/.test(s.hotText), "hotText 由 hotKey 派生成中文日期");
  ok("rp.month-day", /月/.test(report.monthDayOfKey("2026-2-5")) && report.monthDayOfKey("2026-2-5") === "3月5日", "0 基月份 +1 回人类月份");
  // 结语：三档口吻、空账空串
  ok("rp.closing-0", report.pickClosing(null) === "");
  ok("rp.closing-thin", report.pickClosing({ days: 5 }).indexOf("记性好") >= 0);
  ok("rp.closing-mid", report.pickClosing({ days: 90 }).indexOf("账本越来越厚") >= 0);
  ok("rp.closing-long", report.pickClosing({ days: 400 }).indexOf("别停啊") >= 0);
  // 页面：注册 + 设置入口 + 页源码消费链
  const appJson = JSON.parse(require("fs").readFileSync(__dirname + "/../miniprogram/app.json", "utf-8"));
  ok("rp.registered", appJson.pages.indexOf("pages/report/report") >= 0, "app.json 注册");
  const sjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  ok("rp.settings", sjs.indexOf("goReport") >= 0 && sjs.indexOf('"/pages/report/report"') >= 0);
  const swxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxml", "utf-8");
  const cjswxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("rp.entry", swxml.indexOf("goReport") < 0 && cjswxml.indexOf('bindtap="goReport"') >= 0, "「我们的故事」入口收进聊天 ⊕ 面板");
  const pjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/report/report.js", "utf-8");
  ok("rp.page", pjs.indexOf("report.analyzeStory(history, now)") >= 0 && pjs.indexOf("report.pickClosing(stats)") >= 0 && pjs.indexOf("empty: true") >= 0, "页面现场统计+空账引导");
  const pwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/report/report.wxml", "utf-8");
  ok("rp.wxml", pwxml.indexOf('wx:if="{{empty}}"') >= 0 && pwxml.indexOf('wx:for="{{rows}}"') >= 0 && pwxml.indexOf("{{closing}}") >= 0, "统计卡+结语节点");
  const tour = require("fs").readFileSync(__dirname + "/pages-tour.js", "utf-8");
  ok("rp.tour", tour.indexOf('["report", "/pages/report/report"]') >= 0, "巡访器收编第十页");
});

asyncTests.push(async function testReportMoments() {
  // v1.399.0 时刻卡：账本里挑三个最有故事的瞬间，缺哪样不放哪张卡
  const report = require("../miniprogram/utils/report");
  ok("rm.empty", report.pickMoments([]).length === 0 && report.pickMoments(null).length === 0);
  const H = 3600000, DAY = 86400000;
  const today0 = new Date(); today0.setHours(0, 0, 0, 0);
  const T0 = today0.getTime();
  const mk = (role, content, ts, extra) => Object.assign({ id: "m" + ts + role, role, content, ts }, extra || {});
  // 纯文字账（无图无深夜）：只给最长话一张卡
  const plain = [
    mk("ai", "短", T0 + 9 * H),
    mk("ai", "这句话长一点所以胜出", T0 + 10 * H),
    mk("user", "你说啥", T0 + 10 * H + 1000)
  ];
  const m1 = report.pickMoments(plain);
  ok("rm.longest-only", m1.length === 1 && m1[0].icon.indexOf("data:image/svg+xml;base64,") === 0 && m1[0].sub.indexOf("这句话长一点所以胜出") >= 0, "无图无深夜只剩最长话卡（v1.429.8 图标锚随去 emoji 口径反转：行首内联 SVG data URI）");
  ok("rm.longest-user-skip", m1[0].sub.indexOf("你说啥") < 0, "最长话只挑 ai 的");
  // 超 42 字截断加省略号
  const longText = "一".repeat(50);
  const m2 = report.pickMoments([mk("ai", longText, T0 + 9 * H)]);
  ok("rm.truncate", m2[0].sub.indexOf("…") >= 0 && m2[0].sub.indexOf("一".repeat(42)) >= 0 && m2[0].sub.indexOf("一".repeat(43)) < 0, "长话 42 字截断，省略号在引号内");
  // 全量时刻：最长话 + 深夜（02:03 格式）+ 首图日期，且首图取最早那天那条
  const full = [
    mk("user", "", T0 + DAY + 11 * H, { imgPath: "/x/second.jpg" }), // 次日才发 → 不当选首图
    mk("user", "", T0 + 10 * H, { imgPath: "/x/first.jpg" }), // 今天更早 → 当选首图
    mk("ai", "照片收到啦", T0 + 12 * H),
    mk("user", "睡不着", T0 + 2 * H + 3 * 60000), // 02:03 深夜
    mk("ai", "陪你", T0 + 2 * H + 4 * 60000)
  ];
  const m3 = report.pickMoments(full);
  ok("rm.full-count", m3.length === 3 && m3.every((x) => x.icon.indexOf("data:image/svg+xml;base64,") === 0) && new Set(m3.map((x) => x.icon)).size === 3, "三时刻齐发（v1.429.8：三枚行首均为内联 SVG data URI 且互不相同）");
  ok("rm.night-clock", /0[23]:0[34]/.test(m3[1].sub), "深夜钟点 02:03 补零格式");
  ok("rm.photo-first", m3[2].sub === report.monthDayOfKey(report.dayKey(T0)) + "，你发来了它", "首图取最早一条的日历日");
  // 页面消费链：report.js 调 pickMoments + wxml 时刻区 + 巡访器塞 moments
  const pjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/report/report.js", "utf-8");
  ok("rm.page", pjs.indexOf("moments: report.pickMoments(history)") >= 0, "页面现场挑时刻");
  const pwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/report/report.wxml", "utf-8");
  ok("rm.wxml", pwxml.indexOf('wx:if="{{moments.length}}"') >= 0 && pwxml.indexOf("几个值得记住的时刻") >= 0, "时刻区节点");
  const tour = require("fs").readFileSync(__dirname + "/pages-tour.js", "utf-8");
  ok("rm.tour", tour.indexOf("title: \"最长的一段话\"") >= 0 && tour.indexOf("moments: [") >= 0, "巡访器成型视图补时刻卡");
});

asyncTests.push(async function testReportHeartbeat() {
  // v1.400.0 心跳图：最近 30 天每日条数 → 30 根固定柱子（空洞补零占位，节奏感）
  const report = require("../miniprogram/utils/report");
  ok("rh.empty", report.heartbeat([], Date.now()) === null && report.heartbeat(null, Date.now()) === null, "空账没有心跳");
  // 本地零点锚（同 rp/rm 段：UTC 锚点在东八区把日历日漂偏的坑不重踩）
  const H = 3600000, DAY = 86400000;
  const today0 = new Date(); today0.setHours(0, 0, 0, 0);
  const T0 = today0.getTime();
  const mk = (role, content, ts, extra) => Object.assign({ id: "h" + ts + role + content, role, content, ts }, extra || {});
  // 近三天有账：今天 5 条（最热）、昨天 2 条、前天 1 条，再往前空洞
  const hist = [
    mk("user", "t0", T0 + 9 * H), mk("ai", "t1", T0 + 10 * H), mk("user", "t2", T0 + 11 * H),
    mk("ai", "t3", T0 + 12 * H), mk("user", "t4", T0 + 13 * H),
    mk("ai", "y1", T0 - DAY + 9 * H), mk("ai", "y2", T0 - DAY + 10 * H),
    mk("user", "b1", T0 - 2 * DAY + 9 * H)
  ];
  const hb = report.heartbeat(hist, T0 + 12 * H);
  ok("rh.bars", !!hb && hb.bars.length === 30, "30 根固定柱");
  ok("rh.keys", hb.bars[29].key === report.dayKey(T0) && hb.bars[0].key === report.dayKey(T0 - 29 * DAY), "尾桶=今天、头桶=29 天前");
  ok("rh.counts", hb.bars[29].count === 5 && hb.bars[28].count === 2 && hb.bars[27].count === 1, "近三天条数对账");
  ok("rh.holes", hb.bars[26].count === 0 && hb.bars[26].h === 0, "空白天补零占位 h=0");
  ok("rh.total", hb.total === 8, "30 天总条数");
  ok("rh.h-top", hb.bars[29].h === 100 && hb.bars[28].h >= 8 && hb.bars[28].h < 100, "最热柱 100%，小值柱保底 8%");
  ok("rh.best", hb.bestKey === hb.bars[29].key && hb.bestCount === 5 && hb.bars[29].best === true && hb.bars[28].best === false && hb.bestText === report.monthDayOfKey(hb.bestKey), "最热柱标记 + 中文日期派生");
  const stale = [mk("user", "old", T0 - 40 * DAY + 9 * H)];
  ok("rh.stale", report.heartbeat(stale, T0 + 12 * H) === null, "全是 30 天外的旧账不放区块");
  ok("rh.failed", report.heartbeat([mk("user", "x", T0 + 9 * H, { failed: true })], T0 + 12 * H) === null, "failed 消息不算心跳");
  // 页面消费链 + 巡访器成型视图
  const pjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/report/report.js", "utf-8");
  ok("rh.page", pjs.indexOf("beat: report.heartbeat(history, now)") >= 0, "页面现场算心跳");
  const pwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/report/report.wxml", "utf-8");
  ok("rh.wxml", pwxml.indexOf('wx:if="{{beat && beat.bars.length}}"') >= 0 && pwxml.indexOf("hb-bar") >= 0 && pwxml.indexOf("最近 30 天的心跳") >= 0, "心跳图节点");
  const tour = require("fs").readFileSync(__dirname + "/pages-tour.js", "utf-8");
  ok("rh.tour", tour.indexOf("fakeBeat()") >= 0 && tour.indexOf("beat: fakeBeat()") >= 0, "巡访器成型视图带心跳图");
});

asyncTests.push(async function testReportTics() {
  // v1.401.0 她的口头禅：她 ai 消息里 ≥3 次的高频短语 top3（复用 style.clauses 同口径切分）
  const report = require("../miniprogram/utils/report");
  const style = require("../miniprogram/utils/style");
  const hisMsg = [{ role: "user", content: "随便说点什么，好，哈哈，哈哈", ts: 1, id: "a" }];
  ok("hx.clauses-default", style.clauses(hisMsg).length === 1 && style.clauses(hisMsg, "ai").length === 0, "clauses 默认仍吃他（user），传 ai 才只吃她的——RE_STOP 排纯应答");
  ok("hx.empty", report.pickTics([]).length === 0 && report.pickTics(null).length === 0, "空账没有口头禅");
  const mk = (role, content, n) => ({ id: role + n + content.slice(0, 4), role, content, ts: 1000 + n });
  // 门槛：ai 消息少于 6 条不开挖（样本太少全是噪声）
  ok("hx.min-msgs", report.pickTics([mk("ai", "好的呀", 1), mk("ai", "好的呀", 2)]).length === 0, "ai 消息不足 6 条不开挖");
  // 正常挖：真的假的 ×5、画完了 ×3 过门槛；还行 ×2 不过
  const hist = [];
  for (let i = 0; i < 5; i += 1) hist.push(mk("ai", "真的假的？", i), mk("user", "真的啦" + i, i));
  for (let i = 0; i < 3; i += 1) hist.push(mk("ai", "画完了，给你看", 10 + i));
  hist.push(mk("ai", "还行", 20), mk("ai", "还行吧", 21));
  const tics = report.pickTics(hist);
  ok("hx.top", tics.length === 3 && tics[0].text === "真的假的" && tics[0].n === 5 && tics[1].text === "画完了" && tics[1].n === 3 && tics[2].text === "给你看" && tics[2].n === 3, "top 按次数降序同次按首现，「还行」2 次不过门槛");
  // 纯应答不算口头禅（学「哈哈哈」只会教出敷衍——与 style 同 RE_STOP）
  const laugh = [];
  for (let i = 0; i < 8; i += 1) laugh.push(mk("ai", i % 2 ? "哈哈哈" : "嗯嗯", i));
  ok("hx.stop", report.pickTics(laugh).length === 0, "纯应答不算口头禅");
  // 多口头禅只取 3 个：4 个词各 6 次，cap 后第三名是 ccc（按首现序）
  const many = [];
  for (let i = 0; i < 6; i += 1) many.push(mk("ai", "aaa，bbb，ccc，ddd", i));
  const mTics = report.pickTics(many);
  ok("hx.cap3", mTics.length === 3 && mTics[2].text === "ccc", "再多也只取 top3");
  // 页面消费链 + 巡访器成型视图
  const pjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/report/report.js", "utf-8");
  ok("hx.page", pjs.indexOf("tics: report.pickTics(history)") >= 0, "页面现场挑口头禅");
  const pwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/report/report.wxml", "utf-8");
  ok("hx.wxml", pwxml.indexOf('wx:if="{{tics.length}}"') >= 0 && pwxml.indexOf("她的口头禅") >= 0 && pwxml.indexOf('wx:for="{{tics}}"') >= 0, "口头禅卡节点（短语单元 wx:for 整块换行）");
  const tour = require("fs").readFileSync(__dirname + "/pages-tour.js", "utf-8");
  ok("hx.tour", tour.indexOf('tics: [{ text: "真的假的"') >= 0, "巡访器成型视图带口头禅行");
});

asyncTests.push(async function testReportSeasons() {
  // v1.402.0 四季账：账本按春夏秋冬分章，每季总条数+该季最忙的一天
  const report = require("../miniprogram/utils/report");
  const at = (y, mo, d) => new Date(y, mo, d, 10, 0, 0).getTime(); // 本地上午 10 点锚防时区漂
  const mk = (role, content, ts) => ({ id: role + ts, role, content, ts });
  ok("se.empty", report.pickSeasons([]).length === 0 && report.pickSeasons(null).length === 0, "空账没有四季");
  // 3 月→春、7 月→夏、10 月→秋、12 月与 1 月→冬（跨年 [11,0,1]）
  const all = [
    mk("ai", "春天真好", at(2026, 2, 15)),
    mk("ai", "夏天最好", at(2026, 6, 15)),
    mk("ai", "秋天也行", at(2026, 9, 15)),
    mk("ai", "冬天的雪", at(2026, 11, 15)),
    mk("ai", "一月还在聊", at(2027, 0, 15))
  ];
  const four = report.pickSeasons(all);
  ok("se.four", four.length === 4 && four[0].name === "春" && four[1].name === "夏" && four[2].name === "秋" && four[3].name === "冬", "3/7/10/12 月分四章，顺序固定春夏秋冬");
  ok("se.winter-wrap", four[3].count === 2 && four[3].span === "12月-2月", "12 月与 1 月同归冬章（months [11,0,1] 跨年映射）");
  // 最忙一天派生：春章两天（3/15 一条、3/20 三条）→ hotCount 3 hotText "3月20日"
  const spring = [
    mk("ai", "春天的一条", at(2026, 2, 15)),
    mk("ai", "忙的一天一", at(2026, 2, 20)),
    mk("ai", "忙的一天二", at(2026, 2, 20)),
    mk("ai", "忙的一天三", at(2026, 2, 20))
  ];
  const s1 = report.pickSeasons(spring);
  ok("se.hot", s1.length === 1 && s1[0].count === 4 && s1[0].hotCount === 3 && s1[0].hotText === "3月20日", "最忙一天按日历日聚合，中文日期派生");
  ok("se.empty-season", report.pickSeasons([mk("ai", "只有春天", at(2026, 2, 15))]).length === 1, "空季不放章");
  ok("se.failed", report.pickSeasons([{ id: "x", role: "ai", content: "发失败的", ts: at(2026, 2, 15), failed: true }]).length === 0, "failed 不算四季账");
  // 页面消费链 + 巡访器成型视图
  const pjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/report/report.js", "utf-8");
  ok("se.page", pjs.indexOf("seasons: report.pickSeasons(history)") >= 0, "页面现场算四季");
  const pwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/report/report.wxml", "utf-8");
  ok("se.wxml", pwxml.indexOf('wx:if="{{seasons.length}}"') >= 0 && pwxml.indexOf("一年四季") >= 0 && pwxml.indexOf('wx:for="{{seasons}}"') >= 0, "四季区块节点");
  const tour = require("fs").readFileSync(__dirname + "/pages-tour.js", "utf-8");
  ok("se.tour", tour.indexOf("seasons: [") >= 0, "巡访器成型视图带四季行");
});

asyncTests.push(async function testReportWeekday() {
  // v1.403.0 周节律卡：全账按周几分七桶（微信年报「聊天分布在周几」同构）
  const report = require("../miniprogram/utils/report");
  const DAY = 86400000;
  const mk = (role, content, ts) => ({ id: role + ts, role, content, ts });
  ok("wr.empty", report.pickWeekday([]) === null && report.pickWeekday(null) === null, "空账没有节律");
  // 锚日期不背日历：本地构造后以 getDay() 为准推周一/周六/周日（本地时区，UTC 锚会漂）
  const probe = new Date(2026, 10, 23, 10, 0, 0);
  const dayOf = (target) => { const d = new Date(probe.getTime()); while (d.getDay() !== target) d.setDate(d.getDate() + 1); return d; };
  const monD = dayOf(1), satD = dayOf(6), sunD = dayOf(0);
  // 桶映射：1 条落对 getDay 桶，其余六桶全空；getDay 0=周日重排在尾
  const one = report.pickWeekday([mk("user", "锚点一条", probe.getTime())]);
  const pd = probe.getDay();
  ok("wr.bucket", one && one.bars.length === 7 && one.bars.find((b) => b.key === "w" + pd).count === 1 && one.bars.filter((b) => b.count === 0).length === 6, "一条消息落对周几桶");
  ok("wr.order", one.bars.map((b) => b.label).join("") === "一二三四五六日" && one.bars[6].key === "w0", "七柱固定周一→周日（getDay 0=周日收尾）");
  // 全账不设时间窗：probe 往前 60 天的旧账也计入节律（与心跳图 30 天窗互补）
  const oldTs = new Date(probe.getTime() - 60 * DAY).getTime();
  const oldW = report.pickWeekday([mk("ai", "很久以前", oldTs), mk("user", "最近一条", probe.getTime())]);
  ok("wr.window", oldW.total === 2 && oldW.bars.filter((b) => b.count === 1).length === 2, "60 天前旧账也进节律");
  // 归一化：周一 20 条（100%）+ 周二 1 条（5%<8% 触发保底）+ 空桶 h=0
  const norm = [];
  for (let i = 0; i < 20; i += 1) norm.push(mk("ai", "周一" + i, monD.getTime()));
  norm.push(mk("user", "周二一条", dayOf(2).getTime()));
  const sp = report.pickWeekday(norm);
  ok("wr.norm", sp.bars[0].h === 100 && sp.bars[1].h === 8 && sp.bars[2].h === 0, "最高柱 100%，小值保底 8%，空柱 0");
  // best：周六 7 条压过周一 1 条 → best 落周六桶 + bestText 中文派生
  const best = [];
  for (let i = 0; i < 7; i += 1) best.push(mk("user", "周六" + i, satD.getTime()));
  best.push(mk("ai", "周一也聊", monD.getTime()));
  const bw = report.pickWeekday(best);
  const bb = bw.bars.find((b) => b.best);
  ok("wr.best", bb && bb.key === "w6" && bb.count === 7 && bw.bestText === "周六" && bw.bestCount === 7 && bw.bars[0].best === false, "best 标记最高柱，bestText 派生「周六」");
  // 并列取先到：周一 3 条 = 周日 3 条 → bestKey 落先扫到的周一
  const tie = report.pickWeekday([
    mk("user", "一1", monD.getTime()), mk("user", "一2", monD.getTime()), mk("user", "一3", monD.getTime()),
    mk("user", "日1", sunD.getTime()), mk("user", "日2", sunD.getTime()), mk("user", "日3", sunD.getTime())
  ]);
  ok("wr.tie", tie.bestKey === "w1" && tie.bars[0].best === true && tie.bars[6].best === false, "并列取先扫到（周一序）");
  ok("wr.failed", report.pickWeekday([{ id: "x", role: "ai", content: "发失败的", ts: monD.getTime(), failed: true }]) === null, "failed 不算节律");
  // 页面消费链 + 巡访器成型视图
  const pjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/report/report.js", "utf-8");
  ok("wr.page", pjs.indexOf("week: report.pickWeekday(history)") >= 0, "页面现场算周节律");
  const pwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/report/report.wxml", "utf-8");
  ok("wr.wxml", pwxml.indexOf("一周的节奏") >= 0 && pwxml.indexOf('wx:for="{{week.bars}}"') >= 0 && pwxml.indexOf("wk-barbox") >= 0 && pwxml.indexOf("wk-best") >= 0, "周节律卡节点（柱身+标签双结构）");
  const tour = require("fs").readFileSync(__dirname + "/pages-tour.js", "utf-8");
  ok("wr.tour", tour.indexOf("week: fakeWeek()") >= 0 && tour.indexOf("fakeWeek") >= 0, "巡访器成型视图带周节律");
});

asyncTests.push(async function testVariant() {
  // v1.195.0 回复变体切换（SillyTavern swipe 同构）：重新生成不丢旧答案
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const session = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatSession.js", "utf-8");
  ok("vt.pending", (src.indexOf("this._variantsPending = { variants: kept, turnId:") >= 0 && src.indexOf("m.variantIndex == null ? m.variants.length : m.variantIndex + 1") >= 0) || (src.indexOf("prepareRegeneration") >= 0 && session.indexOf("variantsPending") >= 0 && session.indexOf("variantIndex == null") >= 0), "重答前收进待挂库，按当前选中截断");
  ok("vt.attach", src.indexOf("prev && prev.id === this._variantsPending.turnId") >= 0 && src.indexOf("this._variantsPending.variants.concat([content])") >= 0, "同轮成功才追加新变体");
  ok("vt.clear-guard", src.split("this._variantsPending = null;").length - 1 === 2, "清空聊天连待挂库一起清（挂起态干净重置）");
  ok("vt.swipe", src.indexOf("onVariantSwipe(e)") >= 0 && src.indexOf("m.variantIndex + Number(e.currentTarget.dataset.dir)") >= 0 && src.indexOf("m.content = m.variants[idx];") >= 0, "箭头切换替换气泡与账本");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("vt.wxml", wxml.indexOf('catchtap="onVariantSwipe"') >= 0 && wxml.indexOf("item.msg.variants.length > 1") >= 0 && wxml.indexOf("{{item.msg.variantIndex + 1}}/{{item.msg.variants.length}}") >= 0, "气泡内 ‹ n/m › 条");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("vt.wxss", wxss.indexOf(".variant-bar") >= 0 && wxss.indexOf(".variant-arrow.off") >= 0 && wxss.indexOf(".variant-pos") >= 0);
});

asyncTests.push(async function testChatBg() {
  // v1.190.0 聊天背景（微信 设置→聊天背景 同构）：选图拷独立目录，聊天页铺底
  const store = require("../miniprogram/utils/store");
  store.saveChatBg("/test/aigf_chatbg/bg.jpg");
  ok("bg.store", store.loadChatBg() === "/test/aigf_chatbg/bg.jpg");
  store.saveChatBg("");
  ok("bg.reset", store.loadChatBg() === "");
  // 设置页：选一张拷 /aigf_chatbg/bg.jpg + 恢复默认；清空聊天记录不碰背景目录
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  ok("bg.settings", src.indexOf("setChatBg") >= 0 && src.indexOf('"/aigf_chatbg"') >= 0 && src.indexOf('DIR + "/bg.jpg"') >= 0 && src.indexOf("store.saveChatBg(dest)") >= 0 && src.indexOf("resetChatBg") >= 0);
  const swxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxml", "utf-8");
  ok("bg.entry", swxml.indexOf('bindtap="setChatBg"') >= 0 && swxml.indexOf('bindtap="resetChatBg"') >= 0 && swxml.indexOf("设置聊天背景") >= 0);
  // 聊天页：onShow 刷新路径（变了才 setData），背景层铺底，背景开启时导航透明
  const chat = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("bg.chat-glue", chat.indexOf("const bg = store.loadChatBg();") >= 0 && chat.indexOf("if (bg !== this.data.chatBg) this.setData({ chatBg: bg });") >= 0);
  const chatWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("bg.chat-wxml", chatWxml.indexOf('wx:if="{{chatBg}}"') >= 0 && chatWxml.indexOf('class="chat-bg"') >= 0 && chatWxml.indexOf("{{chatBg ? 'bg-on' : ''}}") >= 0);
  const chatWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("bg.chat-wxss", chatWxss.indexOf(".chat-bg") >= 0 && chatWxss.indexOf("z-index: 0") >= 0 && chatWxss.indexOf(".nav.bg-on") >= 0 && chatWxss.indexOf("background: transparent") >= 0);
});

asyncTests.push(async function testSticker() {
  // v1.191.0 表情包（微信表情面板同构）：贴纸清单独立留存，发送不进照片描述管线
  const store = require("../miniprogram/utils/store");
  store.saveStickers(["/test/aigf_sticker/s0.jpg"]);
  const many = [];
  for (let i = 0; i < 105; i += 1) many.push("/test/aigf_sticker/s" + i + ".jpg");
  store.saveStickers(many);
  const stickers = store.loadStickers();
  ok("st.store", stickers.length === 100 && stickers[99].endsWith("s104.jpg") && stickers[0].endsWith("s5.jpg"), "slice(-100) 留最新，读回与写入一致");
  store.saveStickers([]);
  ok("st.empty", store.loadStickers().length === 0);
  // 编排层真行为：贴纸不是给她看的照片，nextUndescribedPhoto 跳过，不进 vision 描述
  const chatFlow = require("../miniprogram/utils/chatFlow");
  eq("st.flow-skip", chatFlow.nextUndescribedPhoto([
    { role: "user", imgPath: "s", content: "[表情]", sticker: true, ts: 1 },
    { role: "user", imgPath: "p", content: "", ts: 2 }
  ]).imgPath, "p");
  eq("st.flow-skip-only", chatFlow.nextUndescribedPhoto([
    { role: "user", imgPath: "s", content: "[表情]", sticker: true, ts: 1 }
  ]), null);
  // 聊天页 wx 胶水：面板互斥、添加拷图独立目录、发送占位、长按删清单
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("st.glue", src.indexOf('"/aigf_sticker"') >= 0 && src.indexOf("toggleSticker") >= 0 && src.indexOf("addSticker") >= 0 && src.indexOf("sendSticker") >= 0 && src.indexOf("removeSticker") >= 0 && src.indexOf("store.loadStickers()") >= 0 && src.indexOf("store.saveStickers(stickers)") >= 0 && src.indexOf("cleanDir(STICKER_DIR") >= 0, "贴纸图拷独立目录，清单走 storage");
  ok("st.send", src.indexOf('content: "[表情]"') >= 0 && src.indexOf("sticker: true") >= 0 && src.indexOf("chatFlow.photoShare().mood") >= 0, "[表情] 占位内容，发表情=分享向互动");
  ok("st.mutual", src.indexOf("stickerOpen: false })") >= 0 && src.indexOf("plusOpen: false, stickerOpen: true") >= 0, "两个半屏面板互斥");
  ok("st.remove", src.indexOf('title: "删除表情"') >= 0 && src.indexOf("filter((p) => p !== path)") >= 0, "长按删贴纸只删清单");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("st.wxml", wxml.indexOf('bindtap="toggleSticker"') >= 0 && wxml.indexOf("表情包") >= 0 && wxml.indexOf('bindtap="sendSticker"') >= 0 && wxml.indexOf('bindlongpress="removeSticker"') >= 0 && wxml.indexOf('bindtap="addSticker"') >= 0 && wxml.indexOf("长按表情可删除") >= 0);
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("st.wxss", wxss.indexOf(".sticker-panel") >= 0 && wxss.indexOf(".sticker-grid") >= 0 && wxss.indexOf("repeat(4, 1fr)") >= 0 && wxss.indexOf(".sticker-cell") >= 0);
});

asyncTests.push(async function testQuoteReply() {
  // v1.186.0 引用回复（微信长按→引用同构）：页面 wx 胶水层，源码锚点审计
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const session = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatSession.js", "utf-8");
  ok("qr.menu", src.indexOf('items.push("引用")') >= 0 && src.indexOf("setQuote(m)") >= 0 && src.indexOf("onQuoteCancel") >= 0);
  ok("qr.truncate", src.indexOf("m.content.length > 40") >= 0 && src.indexOf('m.content.slice(0, 40) + "…"') >= 0);
  ok("qr.send-consume", (src.indexOf("userMsg.quote = this._quotePending;") >= 0 && src.indexOf("他引用了你说的「") >= 0 && src.indexOf("this.requestAi(messages, quoteExtra)") >= 0) || (src.indexOf("chatSession.createUserMessage") >= 0 && session.indexOf("message.quote = o.quote") >= 0 && session.indexOf("他引用了你说的「") >= 0 && src.indexOf("this.requestAi(messages, draft.quoteExtra)") >= 0));
  ok("qr.clear-guard", src.indexOf('this.setData({ inputText: "", quote: "" });') >= 0 && src.indexOf('this._quotePending = "";') >= 0);
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("qr.wxml", wxml.indexOf('class="quote-bar"') >= 0 && wxml.indexOf('class="quote-chip"') >= 0 && wxml.indexOf('bindtap="onQuoteCancel"') >= 0);
});

asyncTests.push(async function testNewMsgBadge() {
  // v1.192.0 「↓ N条新消息」浮条（微信同构）：回看历史时她回复计条，贴底不显，回底清零
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("nm.glue", src.indexOf("attempt0 === 0 && !cont") >= 0 && src.indexOf("this.data.newCount + 1") >= 0, "一轮一条，自动重试同一轮/继续生成延续均不重复计（v1.239.0）");
  ok("nm.reset", src.indexOf("{ follow: true, newCount: 0 }") >= 0 && src.indexOf("follow: true, newCount: 0 });") >= 0, "点浮条/滑回底部都清零");
  ok("nm.clear-guard", src.indexOf('quote: "", newCount: 0') >= 0, "清空聊天连浮条计数一起清");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("nm.wxml", wxml.indexOf("has-new") >= 0 && wxml.indexOf("条新消息") >= 0, "浮条条件类+计条文案");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("nm.wxss", wxss.indexOf(".to-bottom.has-new") >= 0 && wxss.indexOf("var(--wx-brand)") >= 0 && wxss.indexOf("white-space: nowrap") >= 0, "绿底 pill 走 --wx-brand");
});

asyncTests.push(async function testUserQuote() {
  // v1.193.0 长按自己的消息→引用（微信长按任意消息→引用同构）：来源区分，纯图不引用
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const session = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatSession.js", "utf-8");
  ok("uq.menu", src.indexOf('if (!m.videoPath && !this.data.streaming && m.content && m.content !== "[语音]") items.push("引用");') >= 0 && src.indexOf('this.setQuote(m, "self")') >= 0, "他菜单非流式+有文字才出引用（[语音] 占位无字不出），走 setQuote(self)");
  ok("uq.who", src.indexOf('this._quoteWho = who || "her";') >= 0 && (src.indexOf('this._quoteWho === "self" ? "他引用了自己说的「"') >= 0 || session.indexOf('o.quoteWho === "self" ? "他引用了自己说的「"') >= 0), "引用来源进模型文案，默认她");
  ok("uq.clear", src.indexOf('this._quoteWho = "";') >= 0, "取消与清空都连来源一起清");
});

asyncTests.push(async function testMemBudget() {
  // v1.183.0 记忆块条目级预算：新记忆优先入，超限丢旧条目而非整块失忆
  const memory = require("../miniprogram/utils/memory");
  const budget = require("../miniprogram/utils/budget");
  // 宽预算（不传 cap，默认 6000）：全量注入，行为与旧版一致（画像+记忆+过去账本都在）
  const wide = memory.memoryBlock(
    [{ ts: 20230101000000, text: "他生日在十月" }, { ts: 20230201000000, text: "他不吃香菜" }],
    "他叫小陈，程序员。",
    [{ until: 20220801000000, text: "他以前住城中村" }]
  );
  ok("mem.wide-profile", wide.indexOf("他叫小陈") > 0);
  ok("mem.wide-new", wide.indexOf("他不吃香菜") > 0);
  ok("mem.wide-old", wide.indexOf("他生日在十月") > 0);
  ok("mem.wide-past", wide.indexOf("他以前住城中村") > 0);
  ok("mem.wide-order", wide.indexOf("他不吃香菜") < wide.indexOf("他生日在十月")); // 从新到旧
  // 窄预算：部分旧条目被丢，但新条目与画像在——不是整块失忆
  const narrow = memory.memoryBlock(
    [
      { ts: 20230101000000, text: "他生日在十月" },
      { ts: 20230201000000, text: "他不吃香菜" },
      { ts: 20230301000000, text: "他最近在学吉他，每天练习半小时，已经会弹三首歌了" }
    ],
    "他叫小陈，程序员。",
    [{ until: 20220801000000, text: "他以前住城中村" }],
    85
  );
  ok("mem.narrow-profile", narrow.indexOf("他叫小陈") > 0);
  ok("mem.narrow-newest", narrow.indexOf("吉他") > 0);
  ok("mem.narrow-oldest-dropped", narrow.indexOf("他生日在十月") < 0);
  // 极窄预算：连记忆头都装不下 → 记忆节整体缺席但画像仍在
  const tiny = memory.memoryBlock([{ ts: 1, text: "他生日在十月" }], "他叫小陈。", null, 12);
  ok("mem.tiny-profile", tiny.indexOf("他叫小陈") > 0);
  ok("mem.tiny-mem-gone", tiny.indexOf("长期记忆") < 0);
  // 过去账本整组让位：预算紧张时不讲旧账
  const tight = memory.memoryBlock([{ ts: 1, text: "他生日在十月" }], "他叫小陈。", [{ until: 1, text: "旧账一" }], 30);
  ok("mem.past-yield", tight.indexOf("旧账一") < 0);
  // 默认 cap 兜底：240 条满仓注入也不超过 MEM_TOKEN_CAP
  eq("mem.default-cap", budget.estimateTokens(memory.memoryBlock(
    Array.from({ length: 240 }, (_, i) => ({ ts: 1700000000000 + i, text: "记忆条目" + i + "，内容若干字" }))
  )) <= memory.MEM_TOKEN_CAP, true);
  // chatFlow 调用点保持三参（默认 cap 生效）
  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  ok("mem.chatflow-anchor", cf.indexOf("memory.memoryBlock(memory.loadMemory(), memory.loadProfile(), memory.loadPast(), undefined, spot, now0)") >= 0); // v1.311.0 钉带 spot+now0 的六参字面量
});

asyncTests.push(async function testSysBudget() {
  // v1.182.0 系统提示词 token 预算（ST world info budget 同构）；v1.423.0 拼装上云——
  // 估算留在小程序（memory 注入上限用），装配搬进 bridge/assemble.js（服务端唯一拼装口）
  const budget = require("../miniprogram/utils/budget");
  // 估算：中文偏高估、英文按 3.3 字符/token、空串零（客户端只留 estimateTokens）
  eq("bud.estimate-empty", budget.estimateTokens(""), 0);
  ok("bud.estimate-cjk", budget.estimateTokens("他中午吃了牛肉面") > 0 && budget.estimateTokens("他中午吃了牛肉面") <= 7);
  ok("bud.estimate-en", budget.estimateTokens("hello world") >= 3 && budget.estimateTokens("hello world") <= 7);
  ok("bud.estimate-cjk-gt-en", budget.estimateTokens("你好") > budget.estimateTokens("hi"));
  eq("bud.client-assemble-gone", budget.assemble, undefined); // 装配撤出小程序包
  // 装配（bridge/assemble.js，/chatv2 服务端口径）：小预算下低优先级块整块放弃、core 永在、块不截半
  const core = "你是小雅。";
  const a = "\n【记忆】" + "很".repeat(200); // ~140 token
  const b = "\n【话题】今晚吃了火锅"; // ~9 token
  const r1 = asm.assemble(core, [a, b], 100);
  ok("asm.small-keeps-core", r1.sys.indexOf("你是小雅。") === 0);
  ok("asm.small-drops-big", r1.sys.indexOf("【记忆】") < 0);
  ok("asm.small-keeps-small", r1.sys.indexOf("【话题】") > 0);
  eq("asm.small-dropped", r1.dropped, 1);
  eq("asm.small-kept", r1.kept.length, 1);
  // 预算充裕：全保留
  const r2 = asm.assemble(core, [a, b], 16000);
  eq("asm.all-kept", r2.kept.length, 2);
  eq("asm.none-dropped", r2.dropped, 0);
  // 大小与拼接一致：assemble 输出 = core + kept 原文（无截半）
  ok("asm.roundtrip", r2.sys === core + a + b);
  // 块为零/空块跳过（非字符串块直接滤掉）
  eq("asm.empty-softs", asm.assemble(core, ["", null, undefined], 16000).kept.length, 0);
  // 无效预算回默认 16000：core 约 4 token，a 140 token 装得下
  eq("asm.bad-budget", asm.assemble(core, [a], 0).kept.length, 1);
  ok("asm.default-const", asm.DEFAULT_SYS_BUDGET === 16000);
  // chatFlow 接线锚点：buildPayload 产原料形（core/softs/messages）且不再引 budget 装配
  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  ok("asm.chatflow-ingredients", cf.indexOf("return { core: sysCore, softs: sysSofts, messages: apiRecent };") >= 0);
  ok("asm.chatflow-no-budget", cf.indexOf('require("./budget")') < 0);
});

asyncTests.push(async function testHisAutoSync() {
  // v1.181.0 静默自动同步：限流 6h/失败零打扰/首次同步仍手动
  const hisData = require("../miniprogram/utils/hisData");
  const fsAs = require("fs");
  const rootAs = __dirname + "/..";
  const savedReq = wx.request;
  const calls = [];
  // 未曾手动同步过（本地零档案）→ 跳过，一个请求都不发
  let done = false;
  await hisData.autoSync().then((v) => { done = v; });
  eq("auto.no-facts", done, false);
  eq("auto.no-req-empty", calls.length, 0);
  // 有档案但限流窗口内 → 跳过
  wx.setStorageSync(hisData.SYNC_KEY, [{ id: "x", source: "myfood", category: "food", key: "f", fact: "他中午吃了面", ts: 100 }]);
  wx.setStorageSync(hisData.SYNC_TS_KEY, 500); // 有水位 → 请求应带 ?since= 只拉新数据
  wx.setStorageSync("aigf_his_autosync_ts", Date.now() - 3600 * 1000); // 1h 前自动同步过
  await hisData.autoSync().then((v) => { done = v; });
  eq("auto.rate-limit", done, false);
  eq("auto.rate-limit-req", calls.length, 0);
  // 超窗 → 发请求：带 since 水位与 X-Pin；成功落库并更新水位
  wx.setStorageSync("aigf_his_autosync_ts", Date.now() - 7 * 3600 * 1000);
  wx.setStorageSync(hisData.BRIDGE_KEY, "https://aigf.example"); // v1.427.0 真机口径：storage 残留不生效，同步恒走内置公网
  wx.setStorageSync(hisData.PIN_KEY, "p9"); // saveBridgePin 已 trim，这里存净值
  wx.request = (opts) => {
    calls.push(opts);
    opts.success({ statusCode: 200, data: { facts: [{ id: "y", source: "blog", category: "blog", key: "p", fact: "他发了新文章", ts: 900 }] } });
  };
  await hisData.autoSync().then((v) => { done = v; });
  eq("auto.fired", done, true);
  eq("auto.url", calls[0].url, hisData.DEFAULT_BRIDGE + "/profile?since=500"); // 残留 base 不顶默认（端到端）
  ok("auto.pin-header", calls[0].header && calls[0].header["X-Pin"] === "p9");
  eq("auto.merged", hisData.loadFacts().find((f) => f.id === "y") ? 1 : 0, 1);
  eq("auto.ts-saved", hisData.loadSyncTs(), 900);
  // 401 与网络失败静默 false，不炸不提示
  wx.setStorageSync("aigf_his_autosync_ts", Date.now() - 7 * 3600 * 1000);
  wx.request = (opts) => opts.success({ statusCode: 401, data: {} });
  await hisData.autoSync().then((v) => { done = v; });
  eq("auto.401-silent", done, false);
  wx.setStorageSync("aigf_his_autosync_ts", Date.now() - 7 * 3600 * 1000);
  wx.request = (opts) => opts.fail({});
  await hisData.autoSync().then((v) => { done = v; });
  eq("auto.fail-silent", done, false);
  // clearFacts 连节拍一起清
  hisData.clearFacts();
  eq("auto.clear-beat", hisData.loadSyncTs(), 0);
  eq("auto.clear-autobeat", wx.getStorageSync("aigf_his_autosync_ts") === "" ? 1 : 0, 1);
  delete wx.request;
  wx.request = savedReq;
  // 接线锚点：chat onShow 调 autoSync（fire-and-forget 不 await）
  const chatSrc = fsAs.readFileSync(rootAs + "/miniprogram/pages/chat/chat.js", "utf-8");
  ok("auto.chat-wiring", chatSrc.indexOf('require("../../utils/hisData")') >= 0 && chatSrc.indexOf("hisData.autoSync();") >= 0);
});

asyncTests.push(async function testNeonCronWatcher() {
  // v1.179.0 自动新鲜度：计划任务包装器（PIN 不进任务 XML/代理自动重试/幂等补推）
  const fsCn = require("fs");
  const cpCn = require("child_process");
  const rootCn = __dirname + "/..";
  const cronMod = await import("file:///" + rootCn.replace(/\\/g, "/") + "/bridge/watchers/push-neon-cron.mjs");
  // extractPin：标准行/带空格/缺失
  eq("cron.pin", cronMod.extractPin("AIGF_PIN=abc123\nX=1"), "abc123");
  eq("cron.pin-spaces", cronMod.extractPin("# comment\nAIGF_PIN=  pin-with-space  \n"), "pin-with-space");
  eq("cron.pin-missing", cronMod.extractPin("X=1"), "");
  // main 守卫：被 import 时不触发真推送
  eq("cron.main-guard", cronMod.isMain(), false);
  // 源码锚点：读 .dev.vars / 代理重试 / pin 只进子进程环境不进参数
  const cronSrc = fsCn.readFileSync(rootCn + "/bridge/watchers/push-neon-cron.mjs", "utf-8");
  ok("cron.src", cronSrc.indexOf(".dev.vars") >= 0 && cronSrc.indexOf("127.0.0.1:7897") >= 0 && cronSrc.indexOf('spawnSync(process.execPath, [join(here, "push-neon.mjs")') >= 0 && cronSrc.indexOf("AIGF_PIN: cronPin") >= 0);
  // mjs 语法过检（.cmd/.ps1 不适用 --check）
  const chk = cpCn.spawnSync(process.execPath, ["--check", rootCn + "/bridge/watchers/push-neon-cron.mjs"], { encoding: "utf-8" });
  eq("cron.syntax", chk.status, 0);
  // 计划任务入口：cmd 只含 node + cron 脚本（PIN 不落命令行）
  const cmdSrc = fsCn.readFileSync(rootCn + "/bridge/watchers/push-neon-task.cmd", "utf-8");
  ok("cron.cmd", cmdSrc.indexOf("push-neon-cron.mjs") >= 0 && cmdSrc.indexOf("AIGF_PIN=") < 0);
  // 安装器：两条每日任务 + 指向 cmd
  const ps1 = fsCn.readFileSync(rootCn + "/bridge/watchers/install-schedule.ps1", "utf-8");
  ok("cron.ps1", ps1.indexOf("push-neon-task.cmd") >= 0 && ps1.indexOf("/SC DAILY") >= 0 && ps1.indexOf("AIGF push-neon am") >= 0 && ps1.indexOf("AIGF push-neon pm") >= 0);
});

// v1.255.0 九页巡访（test/pages-tour.js）：每页 .json 配置齐全——巡访 tour-08 抓出 storage.json
// 整个缺失（页面标题/主题全丢）真 bug，钉死防再犯。路由清单从巡访脚本源码提取，
// 巡访增页时 smoke 自动跟随不漂移。
asyncTests.push(async function testTourPages() {
  const fsT = require("fs");
  const tourSrc = fsT.readFileSync("test/pages-tour.js", "utf8");
  const routes = tourSrc.match(/"\/pages\/[a-z]+\/[a-z]+"/g) || [];
  eq("tour.routes", routes.length, 13); // 巡访清单十三页（v1.429.6 收编 call 补盲区，有意增页时同步改这里）
  const missing = routes
    .map((r) => "miniprogram" + r.replace(/"/g, "") + ".json")
    .filter((p) => { try { JSON.parse(fsT.readFileSync(p, "utf8")); return false; } catch (e) { return true; } });
  eq("tour.json-ok", missing.join(","), ""); // 每页 .json 存在且可 parse，缺失页列在期望串位置
  const storageCfg = JSON.parse(fsT.readFileSync("miniprogram/pages/storage/storage.json", "utf8"));
  ok("tour.storage-title", !!storageCfg.navigationBarTitleText); // 这次抓的真 bug 单独点名钉死
});

// v1.303.0 三件套：她会睡觉（行为层作息门）+ 我的资料（头像昵称实体化）+ 朋友圈原生化
// （相机发图文/九宫格/下拉刷新/长按删除）。isAsleepAt 纯函数边界直测；页面接线走源码审计。
asyncTests.push(async function testV1303() {
  const schedule = require("../miniprogram/utils/schedule");
  const me = require("../miniprogram/utils/me");
  const momentsMine = require("../miniprogram/utils/momentsMine");
  const fsV = require("fs");

  // ---- slp.*：isAsleepAt 边界（23:30–次日 8:00，含两端）----
  ok("slp.before-2330", schedule.isAsleepAt(new Date(2026, 10, 27, 23, 29, 59).getTime()) === false);
  ok("slp.at-2330", schedule.isAsleepAt(new Date(2026, 10, 27, 23, 30, 0).getTime()) === true);
  ok("slp.late-night", schedule.isAsleepAt(new Date(2026, 10, 28, 0, 30, 0).getTime()) === true);
  ok("slp.before-8", schedule.isAsleepAt(new Date(2026, 10, 28, 7, 59, 59).getTime()) === true);
  ok("slp.at-8", schedule.isAsleepAt(new Date(2026, 10, 28, 8, 0, 0).getTime()) === false);
  ok("slp.midday", schedule.isAsleepAt(new Date(2026, 10, 28, 12, 30, 0).getTime()) === false);

  // ---- sn.*：睡前预告（v1.319.0，GA bedtime 同构：硬睡觉窗前的自然收尾锚）----
  // 模板工作日睡段 23:30（1410）：窗口 [23:00, 23:30) 给锚，两端外不给
  const snLines = schedule.templateLines(new Date(2026, 10, 27, 12, 0, 0).getTime()); // 周五=工作日模板
  ok("sn.warn-2300", schedule.sleepNote(snLines, new Date(2026, 10, 27, 23, 0, 0).getTime()).indexOf("要去睡了") >= 0);
  ok("sn.warn-2320", schedule.sleepNote(snLines, new Date(2026, 10, 27, 23, 20, 0).getTime()).indexOf("23:30") >= 0);
  ok("sn.too-early", schedule.sleepNote(snLines, new Date(2026, 10, 27, 22, 59, 0).getTime()) === "");
  ok("sn.at-sleep", schedule.sleepNote(snLines, new Date(2026, 10, 27, 23, 30, 0).getTime()) === ""); // 已在睡段
  ok("sn.midday-quiet", schedule.sleepNote(snLines, new Date(2026, 10, 27, 12, 30, 0).getTime()) === "");
  // block() 接线：23:15 的常驻块带睡锚，正午不带
  ok("sn.block-wired", schedule.block(new Date(2026, 10, 27, 23, 15, 0).getTime()).indexOf("要去睡了") >= 0);
  ok("sn.block-day", schedule.block(new Date(2026, 10, 27, 14, 0, 0).getTime()).indexOf("要去睡了") < 0);
  // LLM 日程无晚睡段（f<20:00 的睡段不算）：宁缺勿错
  ok("sn.no-evening-sleep", schedule.sleepNote([{ a: "睡着", f: 300, t: 470 }, { a: "下午的活儿", f: 810, t: 960 }], new Date(2026, 10, 27, 23, 10, 0).getTime()) === "");

  // ---- v1.345.0 睡前一条账（时间二十期，persona:887 固定节目④，sleepNote 姊妹期）----
  ok("bn.in-2130", schedule.bedtimeNote(snLines, new Date(2026, 10, 27, 21, 30, 0).getTime()).indexOf("最好的事") >= 0);
  ok("bn.in-2259", schedule.bedtimeNote(snLines, new Date(2026, 10, 27, 22, 59, 0).getTime()).indexOf("最后一眼是你") >= 0);
  eq("bn.before", schedule.bedtimeNote(snLines, new Date(2026, 10, 27, 21, 29, 0).getTime()), "");
  eq("bn.handoff", schedule.bedtimeNote(snLines, new Date(2026, 10, 27, 23, 0, 0).getTime()), ""); // sleepNote 收尾锚接管处止
  eq("bn.midday", schedule.bedtimeNote(snLines, new Date(2026, 10, 27, 12, 30, 0).getTime()), "");
  eq("bn.no-sleepseg", schedule.bedtimeNote([{ a: "下午的活儿", f: 810, t: 960 }], new Date(2026, 10, 27, 22, 0, 0).getTime()), "");
  eq("bn.early-sleep", schedule.bedtimeNote([{ a: "睡着", f: 1260, t: 1440 }], new Date(2026, 10, 27, 21, 35, 0).getTime()), ""); // 21 点睡：窗口起不到
  ok("bn.block-wired", schedule.block(new Date(2026, 10, 27, 22, 0, 0).getTime()).indexOf("最好的事") >= 0);
  ok("bn.block-day", schedule.block(new Date(2026, 10, 27, 14, 0, 0).getTime()).indexOf("最好的事") < 0);

  // ---- v1.346.0 周日晚餐账（时间二十一期，persona:887 固定节目①，weekNote 姊妹期）----
  ok("dn.sun-in", schedule.dinnerNote(new Date(2026, 10, 29, 17, 0, 0).getTime()).indexOf("周日晚餐") >= 0);
  ok("dn.sun-menu", schedule.dinnerNote(new Date(2026, 10, 29, 19, 30, 0).getTime()).indexOf("谁输了下厨") >= 0);
  eq("dn.sun-noon", schedule.dinnerNote(new Date(2026, 10, 29, 12, 0, 0).getTime()), "");
  eq("dn.sun-1559", schedule.dinnerNote(new Date(2026, 10, 29, 15, 59, 0).getTime()), "");
  eq("dn.sun-2130", schedule.dinnerNote(new Date(2026, 10, 29, 21, 30, 0).getTime()), ""); // 睡前一条接管处止
  eq("dn.sat", schedule.dinnerNote(new Date(2026, 10, 28, 18, 0, 0).getTime()), "");
  eq("dn.mon", schedule.dinnerNote(new Date(2026, 10, 30, 18, 0, 0).getTime()), "");
  const cfDn = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.dinner-wired", cfDn.indexOf("schedule.dinnerNote(now0)") >= 0 && cfDn.indexOf("schedule.seasonNote(now0)") >= 0);

  // ---- v1.347.0 年度重访账（时间二十二期，persona:887 固定节目③，yearNote 姊妹期）----
  ok("rv.in", schedule.revisitNote(new Date(2027, 0, 5, 20, 0, 0).getTime()).indexOf("年度重访") >= 0);
  ok("rv.in-late", schedule.revisitNote(new Date(2027, 0, 11, 10, 0, 0).getTime()).indexOf("对比照") >= 0); // v1.393.0 右端收成 11 号：12 号起让位 tang 月中窗
  eq("rv.d1", schedule.revisitNote(new Date(2027, 0, 1, 20, 0, 0).getTime()), ""); // 元旦节日块地盘
  eq("rv.d3", schedule.revisitNote(new Date(2027, 0, 3, 20, 0, 0).getTime()), ""); // monthNote 月初买花段
  eq("rv.d13", schedule.revisitNote(new Date(2027, 0, 13, 20, 0, 0).getTime()), "");
  eq("rv.dec", schedule.revisitNote(new Date(2026, 11, 25, 20, 0, 0).getTime()), ""); // 年末三兄弟地盘
  eq("rv.feb", schedule.revisitNote(new Date(2027, 1, 5, 20, 0, 0).getTime()), "");
  ok("audit.revisit-wired", cfDn.indexOf("schedule.revisitNote(now0)") >= 0);

  // ---- v1.348.0 立冬汤账（时间二十三期，外婆立冬汤传统，revisitNote 年锚姊妹期）----
  ok("ws.pre", schedule.winterSoupNote(new Date(2026, 10, 6, 20, 0, 0).getTime()).indexOf("煨一锅汤") >= 0);
  ok("ws.day", schedule.winterSoupNote(new Date(2026, 10, 7, 20, 0, 0).getTime()).indexOf("存住一年的暖") >= 0);
  ok("ws.float", schedule.winterSoupNote(new Date(2026, 10, 8, 20, 0, 0).getTime()).indexOf("阿棠") >= 0); // 立冬 7/8 浮动年覆盖
  eq("ws.out", schedule.winterSoupNote(new Date(2026, 10, 9, 20, 0, 0).getTime()), "");
  eq("ws.oct", schedule.winterSoupNote(new Date(2026, 9, 7, 20, 0, 0).getTime()), "");
  eq("ws.dec", schedule.winterSoupNote(new Date(2026, 11, 7, 20, 0, 0).getTime()), "");
  eq("ws.nov5", schedule.winterSoupNote(new Date(2026, 10, 5, 20, 0, 0).getTime()), "");
  ok("audit.soup-wired", cfDn.indexOf("schedule.winterSoupNote(now0)") >= 0);

  // ---- v1.349.0 她生日账（时间二十四期，persona:27 十月十七，年锚姊妹期）----
  ok("hb.in", schedule.herBirthdayNote(new Date(2027, 9, 17, 15, 0, 0).getTime()).indexOf("小蛋糕") >= 0);
  ok("hb.wish", schedule.herBirthdayNote(new Date(2027, 9, 17, 21, 0, 0).getTime()).indexOf("说出来会飞") >= 0);
  eq("hb.d16", schedule.herBirthdayNote(new Date(2027, 9, 16, 20, 0, 0).getTime()), "");
  eq("hb.d18", schedule.herBirthdayNote(new Date(2027, 9, 18, 20, 0, 0).getTime()), "");
  eq("hb.nov", schedule.herBirthdayNote(new Date(2027, 10, 17, 20, 0, 0).getTime()), "");
  eq("hb.his-not-mine", schedule.herBirthdayNote(new Date(2027, 2, 8, 20, 0, 0).getTime()), ""); // 3月8是他的生日账，与她无关
  ok("audit.bday-wired", cfDn.indexOf("schedule.herBirthdayNote(now0)") >= 0);

  // ---- v1.350.0 跨年饭账（时间二十五期，persona:450③，年锚姊妹期）----
  ok("ny.in", schedule.newYearDinnerNote(new Date(2026, 11, 31, 15, 0, 0).getTime()).indexOf("一顿好的") >= 0);
  ok("ny.rule", schedule.newYearDinnerNote(new Date(2026, 11, 31, 20, 0, 0).getTime()).indexOf("糊弄它就是糊弄自己") >= 0);
  eq("ny.d30", schedule.newYearDinnerNote(new Date(2026, 11, 30, 20, 0, 0).getTime()), ""); // dueNote 交付日地盘
  eq("ny.jan1", schedule.newYearDinnerNote(new Date(2027, 0, 1, 20, 0, 0).getTime()), ""); // 元旦节日块地盘
  eq("ny.nov30", schedule.newYearDinnerNote(new Date(2026, 10, 30, 20, 0, 0).getTime()), "");
  ok("audit.newyear-wired", cfDn.indexOf("schedule.newYearDinnerNote(now0)") >= 0);

  // ---- v1.351.0 早高峰通勤账（时间二十六期，persona:173，weekNote 姊妹期）----
  ok("ct.in", schedule.commuteNote(new Date(2026, 10, 27, 8, 45, 0).getTime()).indexOf("消消乐") >= 0); // 周五早高峰
  ok("ct.blame", schedule.commuteNote(new Date(2026, 10, 27, 9, 10, 0).getTime()).indexOf("骂地铁") >= 0);
  ok("ct.transfer", schedule.commuteNote(new Date(2026, 10, 25, 8, 40, 0).getTime()).indexOf("发呆到换乘") >= 0); // 周三边界时刻
  eq("ct.before", schedule.commuteNote(new Date(2026, 10, 27, 8, 39, 0).getTime()), ""); // 8:40 前还在洗漱出门
  eq("ct.after", schedule.commuteNote(new Date(2026, 10, 27, 9, 20, 0).getTime()), ""); // 9:20 起进公司泡茶
  eq("ct.weekend", schedule.commuteNote(new Date(2026, 10, 28, 8, 45, 0).getTime()), ""); // 周六无通勤
  eq("ct.evening", schedule.commuteNote(new Date(2026, 10, 27, 21, 10, 0).getTime()), ""); // 晚高峰下班段不是早高峰账
  ok("audit.commute-wired", cfDn.indexOf("schedule.commuteNote(now0)") >= 0);

  // ---- v1.352.0 双十一清单账（时间二十七期，persona:237，yearNote 姊妹期）----
  ok("gy.pre", schedule.shoppingNote(new Date(2026, 10, 9, 20, 0, 0).getTime()).indexOf("清单") >= 0); // 提前加购期
  ok("gy.day", schedule.shoppingNote(new Date(2026, 10, 11, 15, 0, 0).getTime()).indexOf("凑单") >= 0); // 当天结算
  ok("gy.discipline", schedule.shoppingNote(new Date(2026, 10, 10, 21, 0, 0).getTime()).indexOf("不为面子花钱") >= 0);
  eq("gy.d8", schedule.shoppingNote(new Date(2026, 10, 8, 20, 0, 0).getTime()), ""); // 立冬汤账地盘
  eq("gy.d12", schedule.shoppingNote(new Date(2026, 10, 12, 20, 0, 0).getTime()), "");
  eq("gy.oct", schedule.shoppingNote(new Date(2026, 9, 11, 20, 0, 0).getTime()), ""); // 10 月 11 不算
  ok("audit.gy-wired", cfDn.indexOf("schedule.shoppingNote(now0)") >= 0);

  // ---- v1.353.0 美术馆月度账（时间二十八期，persona:381，shoppingNote 姊妹期）----
  ok("mu.in", schedule.museumNote(new Date(2026, 10, 19, 20, 0, 0).getTime()).indexOf("画册") >= 0); // 11 月 19 入界
  ok("mu.habit", schedule.museumNote(new Date(2026, 10, 18, 10, 0, 0).getTime()).indexOf("保安") >= 0);
  ok("mu.invite", schedule.museumNote(new Date(2026, 10, 20, 15, 0, 0).getTime()).indexOf("行动力从来不打折") >= 0);
  eq("mu.d17", schedule.museumNote(new Date(2026, 10, 17, 20, 0, 0).getTime()), "");
  eq("mu.d21", schedule.museumNote(new Date(2026, 10, 21, 20, 0, 0).getTime()), "");
  ok("mu.monthly", schedule.museumNote(new Date(2027, 2, 19, 20, 0, 0).getTime()).indexOf("美术馆") >= 0); // 月月生效，不挑月份
  ok("audit.mu-wired", cfDn.indexOf("schedule.museumNote(now0)") >= 0);

  // ---- v1.354.0 阿棠视频月度账（时间二十九期，persona:148，museumNote 姊妹期）----
  ok("at.in", schedule.tangNote(new Date(2026, 10, 13, 20, 0, 0).getTime()).indexOf("骂醒") >= 0); // 11 月 13 入界
  ok("at.support", schedule.tangNote(new Date(2026, 10, 12, 10, 0, 0).getTime()).indexOf("互相撑腰") >= 0);
  ok("at.monthly", schedule.tangNote(new Date(2027, 2, 14, 20, 0, 0).getTime()).indexOf("视频") >= 0); // 月月生效
  eq("at.d11", schedule.tangNote(new Date(2026, 10, 11, 20, 0, 0).getTime()), ""); // 双十一账地盘
  eq("at.d15", schedule.tangNote(new Date(2026, 10, 15, 20, 0, 0).getTime()), "");
  ok("audit.at-wired", cfDn.indexOf("schedule.tangNote(now0)") >= 0);

  // ---- v1.355.0 大促备战账（时间三十期，persona:293/301/744，shoppingNote 姊妹期）----
  ok("ru.june", schedule.rushNote(new Date(2026, 5, 17, 21, 0, 0).getTime()).indexOf("断线的风筝") >= 0); // 618 预售爆发
  ok("ru.oct", schedule.rushNote(new Date(2026, 9, 28, 10, 0, 0).getTime()).indexOf("咖啡两杯封顶") >= 0); // 双 11 预售备战
  ok("ru.rule", schedule.rushNote(new Date(2026, 5, 19, 22, 0, 0).getTime()).indexOf("旺季是行业规律") >= 0);
  eq("ru.june-gap", schedule.rushNote(new Date(2026, 5, 13, 21, 0, 0).getTime()), ""); // 6/14 前不算
  eq("ru.june-late", schedule.rushNote(new Date(2026, 5, 20, 21, 0, 0).getTime()), "");
  eq("ru.oct-early", schedule.rushNote(new Date(2026, 9, 24, 21, 0, 0).getTime()), "");
  eq("ru.nov-guard", schedule.rushNote(new Date(2026, 10, 9, 21, 0, 0).getTime()), ""); // 11 月起交给双十一购物账
  ok("audit.ru-wired", cfDn.indexOf("schedule.rushNote(now0)") >= 0);

  // ---- v1.356.0 周三红烧肉账（时间三十一期，persona:293，commuteNote 姊妹期）----
  ok("mt.in", schedule.meatNote(new Date(2026, 10, 25, 12, 10, 0).getTime()).indexOf("红烧肉") >= 0); // 周三午间
  ok("mt.faith", schedule.meatNote(new Date(2026, 10, 25, 13, 0, 0).getTime()).indexOf("全部门的信仰") >= 0);
  eq("mt.tue", schedule.meatNote(new Date(2026, 10, 24, 12, 10, 0).getTime()), ""); // 周二无信仰
  eq("mt.before", schedule.meatNote(new Date(2026, 10, 25, 11, 59, 0).getTime()), "");
  eq("mt.after", schedule.meatNote(new Date(2026, 10, 25, 13, 30, 0).getTime()), "");
  ok("audit.mt-wired", cfDn.indexOf("schedule.meatNote(now0)") >= 0);

  // ---- v1.357.0 周末形态账（时间三十二期，persona:931，weekNote 姊妹期）----
  ok("fw.in", schedule.weekendFormNote(new Date(2026, 10, 28, 10, 30, 0).getTime()).indexOf("充电型") >= 0); // 周六上午
  ok("fw.dual", schedule.weekendFormNote(new Date(2026, 10, 28, 11, 30, 0).getTime()).indexOf("出走型") >= 0);
  ok("fw.slogan", schedule.weekendFormNote(new Date(2026, 10, 28, 10, 0, 0).getTime()).indexOf("按电量活") >= 0);
  eq("fw.fri", schedule.weekendFormNote(new Date(2026, 10, 27, 10, 30, 0).getTime()), ""); // 周五不算
  eq("fw.sun", schedule.weekendFormNote(new Date(2026, 10, 29, 10, 30, 0).getTime()), ""); // 周日有晚餐/列计划地盘
  eq("fw.early", schedule.weekendFormNote(new Date(2026, 10, 28, 9, 59, 0).getTime()), "");
  eq("fw.late", schedule.weekendFormNote(new Date(2026, 10, 28, 12, 0, 0).getTime()), "");
  ok("audit.fw-wired", cfDn.indexOf("schedule.weekendFormNote(now0)") >= 0);

  // ---- v1.358.0 小雅闭关账：schedule.closeNote 工作日 10:00-11:59，黄金创作戴上耳机谁都不理 ----
  ok("fc.in", schedule.closeNote(new Date(2026, 10, 25, 10, 30, 0).getTime()).indexOf("小雅闭关") >= 0); // 周三上午
  ok("fc.gold", schedule.closeNote(new Date(2026, 10, 25, 11, 59, 0).getTime()).indexOf("黄金创作") >= 0);
  ok("fc.slogan", schedule.closeNote(new Date(2026, 10, 26, 10, 0, 0).getTime()).indexOf("戴上耳机谁都不理") >= 0); // 周四上午
  eq("fc.sat", schedule.closeNote(new Date(2026, 10, 28, 10, 30, 0).getTime()), ""); // 周六有 weekendFormNote 地盘
  eq("fc.sun", schedule.closeNote(new Date(2026, 10, 29, 10, 30, 0).getTime()), "");
  eq("fc.early", schedule.closeNote(new Date(2026, 10, 25, 9, 59, 0).getTime()), "");
  eq("fc.late", schedule.closeNote(new Date(2026, 10, 25, 12, 0, 0).getTime()), ""); // 12 点闭关出，周三紧接 meatNote
  ok("audit.fc-wired", cfDn.indexOf("schedule.closeNote(now0)") >= 0);

  // ---- v1.359.0 工位装死账：schedule.restNote 工作日 14:00-14:29，装死十分钟自嘲 ----
  ok("fr.in", schedule.restNote(new Date(2026, 10, 26, 14, 10, 0).getTime()).indexOf("工位装死十分钟") >= 0); // 周四下午
  ok("fr.slogan", schedule.restNote(new Date(2026, 10, 25, 14, 29, 0).getTime()).indexOf("自嘲") >= 0); // 周三边界内
  ok("fr.after", schedule.restNote(new Date(2026, 10, 27, 14, 0, 0).getTime()).indexOf("小鹿看稿") >= 0); // 周五
  eq("fr.sat", schedule.restNote(new Date(2026, 10, 28, 14, 10, 0).getTime()), ""); // 周六不算
  eq("fr.sun", schedule.restNote(new Date(2026, 10, 29, 14, 10, 0).getTime()), "");
  eq("fr.early", schedule.restNote(new Date(2026, 10, 26, 13, 59, 0).getTime()), "");
  eq("fr.late", schedule.restNote(new Date(2026, 10, 26, 14, 30, 0).getTime()), "");
  ok("audit.fr-wired", cfDn.indexOf("schedule.restNote(now0)") >= 0);

  // ---- v1.360.0 晚饭看命账：schedule.fateNote 工作日 18:00-18:59，六点晚饭后看命定走留 ----
  ok("ff.in", schedule.fateNote(new Date(2026, 10, 26, 18, 10, 0).getTime()).indexOf("看命") >= 0); // 周四傍晚
  ok("ff.rule", schedule.fateNote(new Date(2026, 10, 25, 18, 59, 0).getTime()).indexOf("七点半撤") >= 0); // 周三边界内
  ok("ff.attitude", schedule.fateNote(new Date(2026, 10, 27, 18, 0, 0).getTime()).indexOf("天天想辞职和真辞职是两回事") >= 0); // 周五
  eq("ff.sat", schedule.fateNote(new Date(2026, 10, 28, 18, 10, 0).getTime()), ""); // 周六不算
  eq("ff.sun", schedule.fateNote(new Date(2026, 10, 29, 18, 10, 0).getTime()), ""); // 周日是 dinnerNote 地盘
  eq("ff.early", schedule.fateNote(new Date(2026, 10, 26, 17, 59, 0).getTime()), "");
  eq("ff.late", schedule.fateNote(new Date(2026, 10, 26, 19, 0, 0).getTime()), "");
  ok("audit.ff-wired", cfDn.indexOf("schedule.fateNote(now0)") >= 0);

  // ---- v1.361.0 浪费配额账：schedule.idleNote 周日 13:00-15:59，不产出时间叫给自己的工资 ----
  ok("fi.in", schedule.idleNote(new Date(2026, 10, 29, 13, 30, 0).getTime()).indexOf("浪费配额") >= 0); // 周日下午
  ok("fi.slogan", schedule.idleNote(new Date(2026, 11, 6, 14, 0, 0).getTime()).indexOf("给自己的工资") >= 0); // 下周日
  ok("fi.quote", schedule.idleNote(new Date(2026, 10, 29, 15, 59, 0).getTime()).indexOf("机器还要保养") >= 0);
  eq("fi.sat", schedule.idleNote(new Date(2026, 10, 28, 14, 0, 0).getTime()), ""); // 周六是 weekendFormNote 地盘
  eq("fi.morning", schedule.idleNote(new Date(2026, 10, 29, 12, 59, 0).getTime()), "");
  eq("fi.dinner", schedule.idleNote(new Date(2026, 10, 29, 16, 0, 0).getTime()), ""); // 16 点起 dinnerNote 接管
  eq("fi.mon", schedule.idleNote(new Date(2026, 11, 2, 14, 0, 0).getTime()), ""); // 周一不算
  ok("audit.fi-wired", cfDn.indexOf("schedule.idleNote(now0)") >= 0);

  // ---- v1.362.0 六十秒语音方阵账：schedule.momNote 周六 20:00-21:59，妈妈一周不视频就轰炸 ----
  ok("fm.in", schedule.momNote(new Date(2026, 10, 28, 20, 30, 0).getTime()).indexOf("六十秒语音方阵") >= 0); // 周六晚
  ok("fm.box", schedule.momNote(new Date(2026, 11, 5, 21, 0, 0).getTime()).indexOf("辣椒酱") >= 0); // 下周六
  ok("fm.skill", schedule.momNote(new Date(2026, 10, 28, 21, 59, 0).getTime()).indexOf("听着唠叨画画") >= 0);
  eq("fm.sun", schedule.momNote(new Date(2026, 10, 29, 20, 30, 0).getTime()), ""); // 周日晚是 dinnerNote 地盘
  eq("fm.fri", schedule.momNote(new Date(2026, 10, 27, 20, 30, 0).getTime()), "");
  eq("fm.early", schedule.momNote(new Date(2026, 10, 28, 19, 59, 0).getTime()), "");
  eq("fm.late", schedule.momNote(new Date(2026, 10, 28, 22, 0, 0).getTime()), "");
  ok("audit.fm-wired", cfDn.indexOf("schedule.momNote(now0)") >= 0);

  // ---- v1.363.0 第二个闹钟账：schedule.snoozeNote 工作日 8:00-8:19，响了就关赖到八点十分 ----
  ok("fz.in", schedule.snoozeNote(new Date(2026, 10, 26, 8, 10, 0).getTime()).indexOf("第二个闹钟") >= 0); // 周四早八
  ok("fz.mom", schedule.snoozeNote(new Date(2026, 11, 3, 8, 0, 0).getTime()).indexOf("给空中看的") >= 0); // 下周四边界内
  ok("fz.out", schedule.snoozeNote(new Date(2026, 10, 27, 8, 19, 0).getTime()).indexOf("头发一扎就出门") >= 0); // 周五
  eq("fz.sat", schedule.snoozeNote(new Date(2026, 10, 28, 8, 10, 0).getTime()), ""); // 周六不算
  eq("fz.sun", schedule.snoozeNote(new Date(2026, 10, 29, 8, 10, 0).getTime()), "");
  eq("fz.early", schedule.snoozeNote(new Date(2026, 10, 26, 7, 59, 0).getTime()), ""); // isAsleepAt 睡着段内也拒绝
  eq("fz.late", schedule.snoozeNote(new Date(2026, 10, 26, 8, 20, 0).getTime()), ""); // 出门段归 commuteNote
  ok("audit.fz-wired", cfDn.indexOf("schedule.snoozeNote(now0)") >= 0);

  // ---- v1.364.0 到岗账：schedule.deskNote 工作日 9:20-9:59，泡茶开电脑看新意见 ----
  ok("fd.in", schedule.deskNote(new Date(2026, 10, 26, 9, 25, 0).getTime()).indexOf("泡茶") >= 0); // 周四九点廿五
  ok("fd.prob", schedule.deskNote(new Date(2026, 11, 3, 9, 45, 0).getTime()).indexOf("心情好一上午") >= 0); // 下周四边界内
  ok("fd.luck", schedule.deskNote(new Date(2026, 10, 27, 9, 59, 0).getTime()).indexOf("运气不是惯例") >= 0); // 周五
  eq("fd.sat", schedule.deskNote(new Date(2026, 10, 28, 9, 25, 0).getTime()), ""); // 周六不算
  eq("fd.sun", schedule.deskNote(new Date(2026, 10, 29, 9, 25, 0).getTime()), "");
  eq("fd.early", schedule.deskNote(new Date(2026, 10, 26, 9, 19, 0).getTime()), ""); // commuteNote 地盘
  eq("fd.late", schedule.deskNote(new Date(2026, 10, 26, 10, 0, 0).getTime()), ""); // closeNote 地盘
  ok("audit.fd-wired", cfDn.indexOf("schedule.deskNote(now0)") >= 0);

  // ---- v1.365.0 食堂午饭账：schedule.lunchNote 工作日非周三 12:00-12:59，两荤一素十二块 ----
  ok("fl.in", schedule.lunchNote(new Date(2026, 10, 26, 12, 30, 0).getTime()).indexOf("十二块") >= 0); // 周四午
  ok("fl.mates", schedule.lunchNote(new Date(2026, 10, 27, 12, 0, 0).getTime()).indexOf("老周") >= 0); // 周五
  ok("fl.edge", schedule.lunchNote(new Date(2026, 11, 3, 12, 59, 0).getTime()).indexOf("拼桌") >= 0); // 下周四边界内
  eq("fl.wed", schedule.lunchNote(new Date(2026, 10, 25, 12, 30, 0).getTime()), ""); // 周三是 meatNote 地盘
  eq("fl.sat", schedule.lunchNote(new Date(2026, 10, 28, 12, 30, 0).getTime()), "");
  eq("fl.sun", schedule.lunchNote(new Date(2026, 10, 29, 12, 30, 0).getTime()), "");
  eq("fl.late", schedule.lunchNote(new Date(2026, 10, 26, 13, 0, 0).getTime()), "");
  ok("audit.fl-wired", cfDn.indexOf("schedule.lunchNote(now0)") >= 0);

  // ---- v1.366.0 五分钟法账：schedule.fiveNote 周六 16:00-17:59，启动是难的惯性是好的 ----
  ok("fv.in", schedule.fiveNote(new Date(2026, 10, 28, 16, 30, 0).getTime()).indexOf("五分钟法") >= 0); // 周六下午
  ok("fv.slogan", schedule.fiveNote(new Date(2026, 11, 5, 17, 0, 0).getTime()).indexOf("启动是难的，惯性是好的") >= 0); // 下周六
  ok("fv.edge", schedule.fiveNote(new Date(2026, 10, 28, 17, 59, 0).getTime()).indexOf("想想就累") >= 0);
  eq("fv.morning", schedule.fiveNote(new Date(2026, 10, 28, 15, 59, 0).getTime()), ""); // 上午是 weekendFormNote 地盘
  eq("fv.night", schedule.fiveNote(new Date(2026, 10, 28, 18, 0, 0).getTime()), ""); // momNote 20 点前这段也静默
  eq("fv.sun", schedule.fiveNote(new Date(2026, 10, 29, 16, 30, 0).getTime()), ""); // 周日是 idleNote/dinnerNote 地盘
  eq("fv.mon", schedule.fiveNote(new Date(2026, 11, 2, 16, 30, 0).getTime()), "");
  ok("audit.fv-wired", cfDn.indexOf("schedule.fiveNote(now0)") >= 0);

  // ---- v1.367.0 周末追剧账：schedule.dramaNote 周六 14:00-15:59，下午看剧或打游戏 ----
  ok("fr2.in", schedule.dramaNote(new Date(2026, 10, 28, 14, 30, 0).getTime()).indexOf("看剧或打游戏") >= 0); // 周六午后
  ok("fr2.long", schedule.dramaNote(new Date(2026, 11, 5, 15, 0, 0).getTime()).indexOf("漫长的季节") >= 0); // 下周六
  ok("fr2.sharp", schedule.dramaNote(new Date(2026, 10, 28, 15, 59, 0).getTime()).indexOf("弃剧率七成") >= 0);
  eq("fr2.morning", schedule.dramaNote(new Date(2026, 10, 28, 13, 59, 0).getTime()), "");
  eq("fr2.five", schedule.dramaNote(new Date(2026, 10, 28, 16, 0, 0).getTime()), ""); // 16 点起 fiveNote 地盘
  eq("fr2.sun", schedule.dramaNote(new Date(2026, 10, 29, 14, 30, 0).getTime()), ""); // 周日是 idleNote 地盘
  eq("fr2.mon", schedule.dramaNote(new Date(2026, 11, 2, 14, 30, 0).getTime()), "");
  ok("audit.fr2-wired", cfDn.indexOf("schedule.dramaNote(now0)") >= 0);

  // ---- v1.368.0 茶水间账：schedule.teaBreakNote 工作日 15:00-15:29，和老周接水的摸鱼默契 ----
  ok("cw.in", schedule.teaBreakNote(new Date(2026, 10, 25, 15, 10, 0).getTime()).indexOf("摸鱼搭子") >= 0); // 周三下午
  ok("cw.water", schedule.teaBreakNote(new Date(2026, 11, 2, 15, 0, 0).getTime()).indexOf("接水") >= 0); // 十二月初周三
  ok("cw.sharp", schedule.teaBreakNote(new Date(2026, 10, 25, 15, 29, 0).getTime()).indexOf("默契") >= 0);
  eq("cw.before", schedule.teaBreakNote(new Date(2026, 10, 25, 14, 59, 0).getTime()), ""); // restNote 尾后空档
  eq("cw.after", schedule.teaBreakNote(new Date(2026, 10, 25, 15, 30, 0).getTime()), ""); // 15:30 起收
  eq("cw.sat", schedule.teaBreakNote(new Date(2026, 10, 28, 15, 10, 0).getTime()), ""); // 周六是 dramaNote 地盘
  eq("cw.sun", schedule.teaBreakNote(new Date(2026, 10, 29, 15, 10, 0).getTime()), "");
  ok("audit.cw-wired", cfDn.indexOf("schedule.teaBreakNote(now0)") >= 0);

  // ---- v1.369.0 出门仪式账：schedule.stepOutNote 工作日 8:20-8:39，拉窗帘+今天也行+起床气 ----
  ok("so.in", schedule.stepOutNote(new Date(2026, 10, 25, 8, 25, 0).getTime()).indexOf("今天也行") >= 0); // 周三早
  ok("so.qi", schedule.stepOutNote(new Date(2026, 10, 26, 8, 30, 0).getTime()).indexOf("起床气") >= 0); // 周四
  ok("so.sharp", schedule.stepOutNote(new Date(2026, 10, 25, 8, 39, 0).getTime()).indexOf("响亮的开始") >= 0);
  eq("so.early", schedule.stepOutNote(new Date(2026, 10, 25, 8, 19, 0).getTime()), ""); // snoozeNote 地盘尾
  eq("so.late", schedule.stepOutNote(new Date(2026, 10, 25, 8, 40, 0).getTime()), ""); // commuteNote 起
  eq("so.sat", schedule.stepOutNote(new Date(2026, 10, 28, 8, 25, 0).getTime()), ""); // 周末赖到十点半还在睡
  eq("so.sun", schedule.stepOutNote(new Date(2026, 10, 29, 8, 25, 0).getTime()), "");
  ok("audit.so-wired", cfDn.indexOf("schedule.stepOutNote(now0)") >= 0);

  // ---- v1.370.0 改稿开会账：schedule.draftNote 工作日 16:00-16:59，KV第五版+画饼不行 ----
  ok("df.in", schedule.draftNote(new Date(2026, 10, 25, 16, 10, 0).getTime()).indexOf("第五版") >= 0); // 周三下午
  ok("df.bing", schedule.draftNote(new Date(2026, 10, 26, 16, 30, 0).getTime()).indexOf("画饼") >= 0); // 周四
  ok("df.sharp", schedule.draftNote(new Date(2026, 10, 25, 16, 59, 0).getTime()).indexOf("倒苦水") >= 0);
  eq("df.early", schedule.draftNote(new Date(2026, 10, 25, 15, 59, 0).getTime()), ""); // teaBreak 尾后空档
  eq("df.late", schedule.draftNote(new Date(2026, 10, 25, 17, 0, 0).getTime()), ""); // 17 点起收
  eq("df.sat", schedule.draftNote(new Date(2026, 10, 28, 16, 10, 0).getTime()), ""); // 周六是 fiveNote 地盘
  eq("df.sun", schedule.draftNote(new Date(2026, 10, 29, 16, 10, 0).getTime()), "");
  ok("audit.df-wired", cfDn.indexOf("schedule.draftNote(now0)") >= 0);

  // ---- v1.371.0 晚间加班账：schedule.eveningNote 工作日 19:00-20:59，赶就八九点+清醒的熬 ----
  ok("ev.in", schedule.eveningNote(new Date(2026, 10, 25, 19, 10, 0).getTime()).indexOf("赶活儿") >= 0); // 周三晚
  ok("ev.cheng", schedule.eveningNote(new Date(2026, 10, 26, 19, 30, 0).getTime()).indexOf("成本不能烧穿") >= 0); // 周四
  ok("ev.sharp", schedule.eveningNote(new Date(2026, 10, 25, 20, 59, 0).getTime()).indexOf("报复性") >= 0);
  eq("ev.early", schedule.eveningNote(new Date(2026, 10, 25, 18, 59, 0).getTime()), ""); // fateNote 尾后空档
  eq("ev.late", schedule.eveningNote(new Date(2026, 10, 25, 21, 0, 0).getTime()), ""); // 21 点进下班路上
  eq("ev.sat", schedule.eveningNote(new Date(2026, 10, 28, 19, 10, 0).getTime()), ""); // 周六是 momNote 地盘
  eq("ev.sun", schedule.eveningNote(new Date(2026, 10, 29, 19, 10, 0).getTime()), ""); // 周日是 dinnerNote 地盘
  ok("audit.ev-wired", cfDn.indexOf("schedule.eveningNote(now0)") >= 0);

  // ---- v1.372.0 周末早午饭账：schedule.brunchNote 周六 12:00-13:59，包子豆浆标配+肠粉店试金石 ----
  ok("bl.in", schedule.brunchNote(new Date(2026, 10, 28, 12, 10, 0).getTime()).indexOf("豆浆") >= 0); // 周六午间
  ok("bl.fen", schedule.brunchNote(new Date(2026, 11, 5, 12, 30, 0).getTime()).indexOf("肠粉") >= 0); // 下周六
  ok("bl.sharp", schedule.brunchNote(new Date(2026, 10, 28, 13, 59, 0).getTime()).indexOf("饭点本来就野") >= 0);
  eq("bl.early", schedule.brunchNote(new Date(2026, 10, 28, 11, 59, 0).getTime()), ""); // weekendFormNote 尾
  eq("bl.late", schedule.brunchNote(new Date(2026, 10, 28, 14, 0, 0).getTime()), ""); // dramaNote 起
  eq("bl.sun", schedule.brunchNote(new Date(2026, 10, 29, 12, 10, 0).getTime()), ""); // 周日 idleNote 前哨
  eq("bl.wed", schedule.brunchNote(new Date(2026, 10, 25, 12, 10, 0).getTime()), ""); // 工作日 lunchNote 地盘
  ok("audit.bl-wired", cfDn.indexOf("schedule.brunchNote(now0)") >= 0);

  // ---- v1.373.0 晚归月亮账：schedule.lateNote 工作日 21:00-21:29，月亮很低+通勤独处----
  ok("mg.in", schedule.lateNote(new Date(2026, 10, 25, 21, 5, 0).getTime()).indexOf("月亮很低") >= 0); // 周三晚
  ok("mg.sub", schedule.lateNote(new Date(2026, 10, 26, 21, 15, 0).getTime()).indexOf("谁也找不到她") >= 0); // 周四
  ok("mg.sharp", schedule.lateNote(new Date(2026, 10, 25, 21, 29, 0).getTime()).indexOf("路上慢点") >= 0);
  eq("mg.early", schedule.lateNote(new Date(2026, 10, 25, 20, 59, 0).getTime()), ""); // eveningNote 尾
  eq("mg.late", schedule.lateNote(new Date(2026, 10, 25, 21, 30, 0).getTime()), ""); // bedtimeNote 起
  eq("mg.sat", schedule.lateNote(new Date(2026, 10, 28, 21, 5, 0).getTime()), ""); // 周六是 momNote 地盘
  eq("mg.sun", schedule.lateNote(new Date(2026, 10, 29, 21, 5, 0).getTime()), ""); // 周日是 dinnerNote 地盘
  ok("audit.mg-wired", cfDn.indexOf("schedule.lateNote(now0)") >= 0);

  // ---- v1.374.0 砂糖橘季账：schedule.orangeNote 工作日 11-1 月 15:30-15:59，丑橘子+手会黄+养老院套餐 ----
  ok("or.in", schedule.orangeNote(new Date(2026, 10, 25, 15, 35, 0).getTime()).indexOf("砂糖橘") >= 0); // 周三冬令
  ok("or.sub", schedule.orangeNote(new Date(2026, 10, 26, 15, 40, 0).getTime()).indexOf("皮厚但甜") >= 0); // 周四
  ok("or.sharp", schedule.orangeNote(new Date(2026, 10, 27, 15, 55, 0).getTime()).indexOf("养老院") >= 0); // 周五
  eq("or.early", schedule.orangeNote(new Date(2026, 10, 25, 15, 29, 0).getTime()), ""); // teaBreakNote 尾
  eq("or.late", schedule.orangeNote(new Date(2026, 10, 25, 16, 0, 0).getTime()), ""); // draftNote 起
  eq("or.season", schedule.orangeNote(new Date(2026, 3, 15, 15, 35, 0).getTime()), ""); // 四月非冬令
  eq("or.sat", schedule.orangeNote(new Date(2026, 10, 28, 15, 35, 0).getTime()), ""); // 周六是 dramaNote 地盘
  ok("audit.or-wired", cfDn.indexOf("schedule.orangeNote(now0)") >= 0);

  // ---- v1.375.0 小事庆祝账：schedule.celebrateNote 工作日 17:00-17:59，小事不庆祝=一个月不庆祝+穷开心 ----
  ok("cb.in", schedule.celebrateNote(new Date(2026, 10, 25, 17, 5, 0).getTime()).indexOf("小事不庆祝") >= 0); // 周三
  ok("cb.sub", schedule.celebrateNote(new Date(2026, 10, 26, 17, 30, 0).getTime()).indexOf("穷得起") >= 0); // 周四
  ok("cb.sharp", schedule.celebrateNote(new Date(2026, 10, 27, 17, 55, 0).getTime()).indexOf("现结") >= 0); // 周五
  eq("cb.early", schedule.celebrateNote(new Date(2026, 10, 25, 16, 59, 0).getTime()), ""); // draftNote 尾
  eq("cb.late", schedule.celebrateNote(new Date(2026, 10, 25, 18, 0, 0).getTime()), ""); // fateNote 起
  eq("cb.sat", schedule.celebrateNote(new Date(2026, 10, 28, 17, 5, 0).getTime()), ""); // 周六是 fiveNote 尾
  eq("cb.sun", schedule.celebrateNote(new Date(2026, 10, 29, 17, 5, 0).getTime()), ""); // 周日是 dinnerNote 地盘
  ok("audit.cb-wired", cfDn.indexOf("schedule.celebrateNote(now0)") >= 0);

// ---- 50.x 晴天效率账（v1.376.0，persona:1018 晴天效率同构，dryNote 姊妹期）----
(function testSunEff() {
  const geoM = require("../miniprogram/utils/geo");
  const NOW_SF = new Date(2026, 10, 26, 13, 35, 0).getTime(); // 周四
  delete storage[geoM.WEATHER_KEY];
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_SF, city: "北京", cond: "晴", temp: 5, hum: 30 });
  const sb = geoM.sunEffNote(NOW_SF);
  ok("sf.block", sb.indexOf("晴天画的") >= 0 && sb.indexOf("效率莫名高") >= 0 && sb.indexOf("下午进度") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_SF, city: "北京", cond: "小雨", temp: 5, hum: 90 });
  eq("sf.rain-skip", geoM.sunEffNote(NOW_SF), ""); // 雨天不聊晴天效率
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_SF, city: "北京", cond: "多云", temp: 5, hum: 30 });
  eq("sf.cloud-skip", geoM.sunEffNote(NOW_SF), ""); // 多云不算晴
  eq("sf.wed-skip", geoM.sunEffNote(new Date(2026, 10, 25, 13, 35, 0).getTime()), ""); // 周三午间归 meatNote
  eq("sf.sat-skip", geoM.sunEffNote(new Date(2026, 10, 28, 13, 35, 0).getTime()), ""); // 周六周末账地盘
  eq("sf.time-skip", geoM.sunEffNote(new Date(2026, 10, 26, 14, 0, 0).getTime()), ""); // 14 点 restNote 起
  eq("sf.pre-skip", geoM.sunEffNote(new Date(2026, 10, 26, 13, 29, 0).getTime()), ""); // 13:29 前 meatNote 尾
  const cf9 = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.sf-wired", cf9.indexOf("geo.sunEffNote(now0)") >= 0);
  delete storage[geoM.WEATHER_KEY];
})();

// ---- 51.x 初雪限量款账（v1.377.0，persona:1018 限量款同构，dryNote 天气家族）----
(function testSnow() {
  const geoM = require("../miniprogram/utils/geo");
  const NOW_XS = new Date(2026, 11, 15, 10, 0, 0).getTime();
  delete storage[geoM.WEATHER_KEY];
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_XS, city: "南昌", cond: "小雪", temp: 0, hum: 80 });
  const xb = geoM.snowNote(NOW_XS);
  ok("xs.block", xb.indexOf("限量款") >= 0 && xb.indexOf("浅尝辄止") >= 0 && xb.indexOf("拍天空") >= 0);
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_XS, city: "南昌", cond: "雨夹雪", temp: 1, hum: 85 });
  ok("xs.mix", geoM.snowNote(NOW_XS).indexOf("限量款") >= 0); // 雨夹雪也算她的雪
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_XS, city: "南昌", cond: "小雨", temp: 8, hum: 90 });
  eq("xs.rain-skip", geoM.snowNote(NOW_XS), ""); // 雨不聊雪
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_XS, city: "南昌", cond: "多云", temp: 5, hum: 40 });
  eq("xs.cloud-skip", geoM.snowNote(NOW_XS), "");
  wx.setStorageSync(geoM.WEATHER_KEY, { at: NOW_XS, city: "南昌", cond: "晴", temp: -2, hum: 30 });
  eq("xs.clear-skip", geoM.snowNote(NOW_XS), ""); // 冷但晴也不算
  const cfa = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.xs-wired", cfa.indexOf("geo.snowNote(now0)") >= 0);
  delete storage[geoM.WEATHER_KEY];
})();

  // ---- v1.378.0 旧书店账：schedule.bookNote 周日 9:00-11:59，秘密据点+铅笔标价+绝版插画集+买书不心疼 ----
  ok("bk.sun-morning", schedule.bookNote(new Date(2026, 10, 29, 10, 0, 0).getTime()).indexOf("旧书店") >= 0 && schedule.bookNote(new Date(2026, 10, 29, 10, 0, 0).getTime()).indexOf("宰相") >= 0); // 11-29 是周日
  ok("bk.pen-price", schedule.bookNote(new Date(2026, 10, 29, 9, 30, 0).getTime()).indexOf("铅笔写在扉页") >= 0);
  ok("bk.heist", schedule.bookNote(new Date(2026, 10, 29, 11, 15, 0).getTime()).indexOf("抢劫了合法的书店") >= 0);
  ok("bk.family", schedule.bookNote(new Date(2026, 10, 29, 11, 58, 0).getTime()).indexOf("买书不心疼") >= 0);
  eq("bk.early", schedule.bookNote(new Date(2026, 10, 29, 8, 59, 0).getTime()), ""); // 睡醒前
  eq("bk.late", schedule.bookNote(new Date(2026, 10, 29, 12, 0, 0).getTime()), ""); // idleNote 13:00 起前还有午餐缝，但书店上午场收
  eq("bk.sat", schedule.bookNote(new Date(2026, 10, 28, 10, 0, 0).getTime()), ""); // 周六是 dramaNote 地盘
  eq("bk.wed", schedule.bookNote(new Date(2026, 11, 2, 10, 0, 0).getTime()), ""); // 工作日不聊
  const cfBk = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.bk-wired", cfBk.indexOf("schedule.bookNote(now0)") >= 0);

  // ---- v1.379.0 今日饭况引擎：meal.factsBlock 答「吃了什么」的当顿动态素材源 ----
  // 根因=food 卷静态菜名每次整体注入→回答雷同；修法=今日吃什么由日期确定性决定。
  const meal = require("../miniprogram/utils/meal");
  const mkD = (M, D, h, mi) => new Date(2026, M, D, h, mi, 0).getTime();
  ok("me.wed-brisket", meal.factsBlock("吃了什么", mkD(10, 25, 12, 30)).indexOf("红烧肉") >= 0); // 周三信仰恒定
  ok("me.canteen-anchor", meal.factsBlock("今天中午吃了什么", mkD(10, 26, 12, 30)).indexOf("两荤一素十二块") >= 0);
  ok("me.two-days-differ", meal.factsBlock("吃了什么", mkD(10, 26, 12, 30)) !== meal.factsBlock("吃了什么", mkD(10, 27, 12, 30))); // 隔日轮换防连续同款
  eq("me.det", meal.factsBlock("吃了什么", mkD(10, 26, 12, 30)), meal.factsBlock("吃了什么", mkD(10, 26, 15, 10))); // 同日一致
  ok("me.evening-plan", meal.factsBlock("晚上吃什么", mkD(10, 26, 17, 0)).indexOf("还没吃，打算点") >= 0); // 18:30 前未吃语态
  ok("me.evening-done", meal.factsBlock("晚饭吃了没", mkD(10, 26, 20, 30)).indexOf("晚饭") >= 0 && meal.factsBlock("晚饭吃了没", mkD(10, 26, 20, 30)).indexOf("点了") >= 0);
  ok("me.morning-weekend", meal.factsBlock("早饭吃了吗", mkD(10, 28, 8, 30)).indexOf("牛奶") >= 0);
  ok("me.weekend-lunch", meal.factsBlock("中午吃了什么", mkD(10, 28, 12, 30)).indexOf("中午自己") >= 0); // 周末开火口径
  eq("me.skip", meal.factsBlock("今天好累啊", mkD(10, 26, 12, 30)), ""); // 非吃饭话题零注入
  ok("me.fmt", meal.factsBlock("吃了什么", mkD(10, 26, 12, 30)).indexOf("拿手菜") >= 0); // 反重复指令在串
  ok("audit.me-wired", cfBk.indexOf("meal.factsBlock(triggerText, now0)") >= 0);

  // ---- v1.380.0 温度直报账：geo.tempAnswer 他问「多少度」时报实测数字，没缓存别编 ----
  // 根因=温度数字一直在 sysCore 此刻块，但尾句「别念稿」压着它→问句轮反而含糊。
  const geoT = require("../miniprogram/utils/geo");
  const c5 = { cond: "晴", temp: 5 };
  ok("tp.q-direct", geoT.tempAnswer("你们那现在多少度", c5).indexOf("现在 5 度左右") >= 0); // 直报实测数
  ok("tp.fl-wind", geoT.tempAnswer("多少度", { cond: "晴", temp: 2, wind: { dir: "北风", lv: 5 } }).indexOf("体感 -5 度左右") >= 0); // 风寒体感差 7 度必出
  ok("tp.fl-mild", geoT.tempAnswer("多少度", { cond: "晴", temp: 20 }).indexOf("体感") < 0); // 20 度无体感分支宁缺
  ok("tp.ask-cold", geoT.tempAnswer("你们那冷不冷", { cond: "阴", temp: 3 }).indexOf("3 度左右") >= 0);
  ok("tp.nocache", geoT.tempAnswer("多少度", null).indexOf("别编") >= 0); // 无缓存反向守卫：说没看，别报数
  eq("tp.stmt-skip", geoT.tempAnswer("我今天好冷啊", c5), ""); // 好冷=他说他那边，hisWeatherBlock 地盘
  eq("tp.topic-skip", geoT.tempAnswer("今天好累", c5), "");
  const geoSrc = require("fs").readFileSync("miniprogram/utils/geo.js", "utf8");
  ok("audit.tp-tail", geoSrc.indexOf("他直接问多少度/几度时才把数字报出来") >= 0); // 此刻块尾句例外
  ok("audit.tp-wired", cfBk.indexOf("geo.tempAnswer(triggerText, geo.loadWeather(now0))") >= 0);

  // ---- v1.381.0 午休摸两笔账：schedule.doodleNote 工作日非周三 13:00-13:29，persona:281/373 ----
  // 缝隙=lunchNote 12:59 收后 sunEffNote 13:30 起前的午休尾段；周三被 meatNote 盖住。
  const mkDD = (M, D, h, mi) => new Date(2026, M, D, h, mi, 0).getTime();
  ok("dd.hit", schedule.doodleNote(mkDD(10, 26, 13, 10)).indexOf("数位板") >= 0); // 周四午休
  ok("dd.road", schedule.doodleNote(mkDD(10, 26, 13, 10)).indexOf("路上看见") >= 0); // 备忘录三百多条锚
  ok("dd.close-guard", schedule.doodleNote(mkDD(10, 26, 13, 10)).indexOf("摸鱼") >= 0); // 与上午闭关切割
  eq("dd.wed", schedule.doodleNote(mkDD(10, 25, 13, 10)), ""); // 周三 meatNote 地盘
  eq("dd.sat", schedule.doodleNote(mkDD(10, 28, 13, 10)), ""); // 周末不聊
  eq("dd.early", schedule.doodleNote(mkDD(10, 26, 12, 59)), ""); // lunchNote 地盘
  eq("dd.late", schedule.doodleNote(mkDD(10, 26, 13, 30)), ""); // sunEffNote 起
  ok("audit.dd-wired", cfBk.indexOf("schedule.doodleNote(now0)") >= 0);

  // ---- v1.382.0 颈椎工间操账：schedule.stretchNote 周三 13:30-13:59，persona:712 ----
  // 缝隙=meatNote 13:29 收后、restNote 14:00 起前的红烧肉饭后起身段（sunEffNote 非周三独占）。
  ok("st.hit", schedule.stretchNote(mkDD(10, 25, 13, 35)).indexOf("工间操") >= 0); // 周三午后
  ok("st.ugly", schedule.stretchNote(mkDD(10, 25, 13, 35)).indexOf("丑但有效") >= 0);
  ok("st.card", schedule.stretchNote(mkDD(10, 25, 13, 35)).indexOf("一百二") >= 0); // 年卡伤心事
  ok("st.attitude", schedule.stretchNote(mkDD(10, 25, 13, 35)).indexOf("我爱运动完的自己") >= 0);
  eq("st.thu", schedule.stretchNote(mkDD(10, 26, 13, 35)), ""); // 周四 sunEffNote 地盘
  eq("st.meat", schedule.stretchNote(mkDD(10, 25, 13, 29)), ""); // meatNote 尾
  eq("st.late", schedule.stretchNote(mkDD(10, 25, 14, 0)), ""); // restNote 起
  eq("st.morning", schedule.stretchNote(mkDD(10, 25, 9, 30)), ""); // 非窗口
  ok("audit.st-wired", cfBk.indexOf("schedule.stretchNote(now0)") >= 0);

  // ---- v1.383.0 咖啡止痛药账：schedule.coffeeNote 工作日 15:30-15:59，persona:1075 ----
  // 缝隙=teaBreakNote 15:29 收后、draftNote 16:00 起前的续命缝；两杯封顶故事归 rushNote。
  // v1.389.0 全周对账修订：砂糖橘季（11/12/1 月）让位 orangeNote（同缝单声），断言挪到
  // 三月同星期几（2026-03-25 三 / 03-27 五 / 03-28 六 / 03-29 日）。
  ok("co.hit", schedule.coffeeNote(mkDD(2, 27, 15, 35)).indexOf("止痛药") >= 0); // 三月周五
  ok("co.americano", schedule.coffeeNote(mkDD(2, 27, 15, 35)).indexOf("冰美式") >= 0);
  ok("co.cap", schedule.coffeeNote(mkDD(2, 27, 15, 35)).indexOf("两杯封顶") >= 0);
  ok("co.wed", schedule.coffeeNote(mkDD(2, 25, 15, 35)).indexOf("冰美式") >= 0); // 周三午间外照常
  eq("co.sat", schedule.coffeeNote(mkDD(2, 28, 15, 35)), ""); // 周末不聊
  eq("co.sun", schedule.coffeeNote(mkDD(2, 29, 15, 35)), "");
  eq("co.early", schedule.coffeeNote(mkDD(2, 27, 15, 29)), ""); // teaBreakNote 尾
  eq("co.late", schedule.coffeeNote(mkDD(2, 27, 16, 0)), ""); // draftNote 起
  eq("co.orange-yield", schedule.coffeeNote(mkDD(10, 27, 15, 35)), ""); // 橙季周五让位 orangeNote（v1.389.0 同缝单声）
  eq("co.jan-yield", schedule.coffeeNote(mkDD(0, 16, 15, 35)), ""); // 一月周五同样让位
  ok("audit.co-wired", cfBk.indexOf("schedule.coffeeNote(now0)") >= 0);

  // ---- v1.385.0 河边跑步账：schedule.runNote 周六 18:00-19:59，persona:346/340 ----
  // 缝隙=fiveNote 17:59 收后、momNote 20:00 起前的周六傍晚跑步钟点。
  ok("run.hit", schedule.runNote(mkDD(10, 28, 18, 30)).indexOf("河堤") >= 0); // 周六傍晚
  ok("run.jog", schedule.runNote(mkDD(10, 28, 18, 30)).indexOf("两公里") >= 0);
  ok("run.self", schedule.runNote(mkDD(10, 28, 18, 30)).indexOf("有限自律") >= 0);
  ok("run.song", schedule.runNote(mkDD(10, 28, 19, 0)).indexOf("土嗨") >= 0); // 窗口后段
  eq("run.early", schedule.runNote(mkDD(10, 28, 17, 59)), ""); // fiveNote 尾
  eq("run.late", schedule.runNote(mkDD(10, 28, 20, 0)), ""); // momNote 起
  eq("run.sun", schedule.runNote(mkDD(10, 29, 18, 30)), ""); // 周日 dinnerNote 地盘
  eq("run.wed", schedule.runNote(mkDD(10, 25, 18, 30)), ""); // 周三 fateNote 地盘
  ok("audit.run-wired", cfBk.indexOf("schedule.runNote(now0)") >= 0);

  // ---- v1.386.0 城市抽卡账：schedule.cityWalkNote 周日 12:00-12:59，persona:935 ----
  // 缝隙=bookNote 11:59 收后、idleNote 13:00 起前的周日午间，书店出来顺路抽卡。
  ok("qk.hit", schedule.cityWalkNote(mkDD(10, 29, 12, 20)).indexOf("城市抽卡") >= 0); // 周日午间
  ok("qk.face", schedule.cityWalkNote(mkDD(10, 29, 12, 20)).indexOf("门脸") >= 0);
  ok("qk.rand", schedule.cityWalkNote(mkDD(10, 29, 12, 40)).indexOf("走到哪算哪") >= 0); // 窗口后段
  ok("qk.book", schedule.cityWalkNote(mkDD(10, 29, 12, 0)).indexOf("书店") >= 0); // 窗口起点，与 bookNote 衔接
  eq("qk.early", schedule.cityWalkNote(mkDD(10, 29, 11, 59)), ""); // bookNote 尾
  eq("qk.late", schedule.cityWalkNote(mkDD(10, 29, 13, 0)), ""); // idleNote 起
  eq("qk.sat", schedule.cityWalkNote(mkDD(10, 28, 12, 20)), ""); // 周六 brunchNote 地盘
  eq("qk.wed", schedule.cityWalkNote(mkDD(10, 25, 12, 20)), ""); // 周三 meatNote 地盘
  ok("audit.qk-wired", cfBk.indexOf("schedule.cityWalkNote(now0)") >= 0);

  // store 挂账 roundtrip
  delete storage.aigf_sleep_pending;
  eq("slp.pending-empty", store.loadSleepPending(), null);
  store.saveSleepPending({ ts: 1700000000000, count: 3 });
  eq("slp.pending-roundtrip", store.loadSleepPending(), { ts: 1700000000000, count: 3 });
  store.saveSleepPending(null);
  eq("slp.pending-clear", store.loadSleepPending(), null);
  store.saveSleepPending({ count: 0 }); // count<=0 视为清账
  eq("slp.pending-zero", store.loadSleepPending(), null);

  // chat.js 审计：门在 requestAi 里（attempt0 之后、aiMsg 之前），挂账写读+白天清账+睡醒补回
  const chatSrc = fsV.readFileSync("miniprogram/pages/chat/chat.js", "utf8");
  ok("slp.gate-present", chatSrc.indexOf("schedule.isAsleepAt(Date.now())") >= 0 && chatSrc.indexOf("store.saveSleepPending(pend)") >= 0);
  ok(
    "slp.gate-position",
    chatSrc.indexOf("attempt0 === 0 && !cont && !this._variantsPending && schedule.isAsleepAt(Date.now())") >= 0 &&
      chatSrc.indexOf("attempt0 === 0 && !cont && !this._variantsPending && schedule.isAsleepAt(Date.now())") <
        chatSrc.indexOf("const aiMsg = cont ? cont.msg")
  ); // 门在 aiMsg 创建之前（回复轮整体不产生文字），且只挡 attempt0===0 的新消息轮
  ok("slp.gate-day-clear", chatSrc.indexOf("store.saveSleepPending(null); // 白天正常回复") >= 0);
  ok("slp.catchup-onshow", chatSrc.indexOf("【睡醒补看】") >= 0 && chatSrc.indexOf("this.requestAi(this.messages, extra)") >= 0);
  ok("slp.catchup-gate", chatSrc.indexOf("this.messages[this.messages.length - 1].role === \"user\"") >= 0); // 账只在尾条是他时才补
  ok("slp.catchup-not-asleep", chatSrc.indexOf("!schedule.isAsleepAt(Date.now())") >= 0); // 还在窗内不提前补
  ok("slp.catchup-no-greet", chatSrc.indexOf("if (!doCatchup) this.maybeGreet()") >= 0); // 补回即招呼，不叠加问候
  // 门挡新消息不挡收尾：续写轮/重答轮/自动重试放行（字面钉死）
  ok("slp.gate-skip-cont", chatSrc.indexOf("attempt0 === 0 && !cont && !this._variantsPending && schedule.isAsleepAt(Date.now())") >= 0);

  // ---- me.*：我的资料（头像昵称）----
  delete storage.aigf_me;
  eq("me.default", me.displayMe(), { nickname: "我", avatar: "", hasAvatar: false });
  me.saveMe("阿图").then((next) => eq("me.nick-save", next.nickname, "阿图"));
  await new Promise((r) => setTimeout(r, 0)); // saveMe 是 Promise（头像分支），让微任务跑完
  eq("me.display-nick", me.displayMe().nickname, "阿图");
  me.saveMe("").then((next) => eq("me.nick-empty-default", next.nickname, "我"));
  await new Promise((r) => setTimeout(r, 0));
  eq("me.display-fallback", me.displayMe().nickname, "我");
  const avatarSaved = await me.saveMe("阿图", "D:/tmp/x.png");
  eq("me.avatar-disk", avatarSaved.avatar, "D:/u/aigf_avatar.png"); // temp 落盘 USER_DATA_PATH
  eq("me.avatar-display", me.displayMe(), { nickname: "阿图", avatar: "D:/u/aigf_avatar.png", hasAvatar: true });
  delete storage.aigf_me;

  // settings.wxml 审计：微信「头像昵称填写能力」原生节点
  const setWxml = fsV.readFileSync("miniprogram/pages/settings/settings.wxml", "utf8");
  ok("me.settings-nodes", setWxml.indexOf('open-type="chooseAvatar"') >= 0 && setWxml.indexOf("bindchooseavatar=\"onMeAvatar\"") >= 0 && setWxml.indexOf('type="nickname"') >= 0);
  // chat.wxml 审计：右侧头像跟随（有图用图，无图回退灰底「我」）
  const chatWxml = fsV.readFileSync("miniprogram/pages/chat/chat.wxml", "utf8");
  ok("me.chat-avatar", chatWxml.indexOf("{{meAvatar}}") >= 0 && chatWxml.indexOf("wx:else>我") >= 0); // 有图用图、无图回退灰底「我」（me-avatar-ph 占位类在 settings 页）
  // exporter：导出署名用昵称（缺省回退「我」）
  const { buildChatMarkdown } = require("../miniprogram/utils/exporter");
  ok("me.export-nick", buildChatMarkdown([{ role: "user", content: "hi" }], 0, "阿图").indexOf("**阿图**") >= 0);
  ok("me.export-fallback", buildChatMarkdown([{ role: "user", content: "hi" }], 0).indexOf("**我**") >= 0);

  // ---- mm.*：我的动态（朋友圈图文）----
  delete storage.aigf_moments_mine;
  fsmCalls.unlinked.length = 0;
  eq("mm.empty", momentsMine.load(), []);
  const p1 = await momentsMine.add("今天天气好", [], 1700000000000);
  eq("mm.add-text", p1 && p1.id, "me1700000000000");
  const p2 = await momentsMine.add("配图", ["D:/tmp/a.JPEG", "D:/tmp/b.png"], 1700000001000);
  eq("mm.add-images", p2.images, ["D:/u/aigf_moment/me1700000001000-0.jpeg", "D:/u/aigf_moment/me1700000001000-1.png"]); // temp 落盘+小写扩展名
  eq("mm.add-empty", await momentsMine.add("   ", []), null); // 无字无图不发
  eq("mm.load-count", momentsMine.load().length, 2);
  ok("mm.remove", momentsMine.remove("me1700000001000") === true && momentsMine.load().length === 1);
  ok("mm.remove-unlink", fsmCalls.unlinked.indexOf("D:/u/aigf_moment/me1700000001000-0.jpeg") >= 0); // 图文件一并清
  ok("mm.remove-miss", momentsMine.remove("me999") === false);
  // 脏数据白名单化：无 id 丢弃、空条目丢弃、图数组截 9
  storage.aigf_moments_mine = [
    { at: 1 },
    { id: "x", at: "s", text: "t" },
    { id: "y", at: 3, text: "", images: [] },
    { id: "z", at: 4, text: "", images: ["a", "b"] }
  ];
  const dirty = momentsMine.load();
  eq("mm.sanitize", dirty.map((x) => x.id), ["x", "z"]);
  eq("mm.sanitize-images", dirty[1].images, ["a", "b"]);

  // 朋友圈页审计：下拉刷新 / 相机 / 九宫格 / 长按删除 / 署名换人
  const mJson = JSON.parse(fsV.readFileSync("miniprogram/pages/moments/moments.json", "utf8"));
  ok("pm.pull-refresh", mJson.enablePullDownRefresh === true);
  const mJs = fsV.readFileSync("miniprogram/pages/moments/moments.js", "utf8");
  ok("pm.refresh-handler", mJs.indexOf("onPullDownRefresh()") >= 0 && mJs.indexOf("wx.stopPullDownRefresh()") >= 0);
  ok("pm.pick-media", mJs.indexOf("wx.chooseMedia") >= 0 && mJs.indexOf("sizeType: [\"compressed\"]") >= 0);
  ok("pm.mix-mine", mJs.indexOf("momentsMine.load()") >= 0 && mJs.indexOf("kind: \"mine\"") >= 0);
  const mWxml = fsV.readFileSync("miniprogram/pages/moments/moments.wxml", "utf8");
  ok("pm.camera-node", mWxml.indexOf("bindtap=\"onCamera\"") >= 0);
  ok("pm.grid-node", mWxml.indexOf("class=\"imgs") >= 0 && mWxml.indexOf("wx:for=\"{{item.images}}\"") >= 0);
  ok("pm.longpress-del", mWxml.indexOf("bindlongpress=\"onDelMine\"") >= 0);
  // v1.412.0 评论名换预拼 label（refresh 里用 meName/name 拼「我：/她：/xx 回复 xx：」），
  // wxml 只渲染 {{c.label}}——昵称正确性的钉改到 moments.js 的 label 拼接上
  ok("pm.me-attrib", mWxml.indexOf("{{meName}}觉得赞") >= 0 && mWxml.indexOf("{{c.label}}") >= 0 && mJs.indexOf('label: c.reply ? this.data.name + " 回复 " + this.data.meName + "：" : this.data.meName + "："') >= 0 && mWxml.indexOf("{{meName}}</view>") >= 0);
  const mmSrc = fsV.readFileSync("miniprogram/utils/momentsMine.js", "utf8");
  ok("pm.key-audit", mmSrc.indexOf("aigf_moments_mine") >= 0 && mJs.indexOf("momentsMine.load()") >= 0); // key 常量在 util 里，页面经 util 读写
});

// ═══ aw.* 全周对账守门（v1.390.0，时间感知六十四期）：第 63 期手工探针固化成 test/audit_week.js
// ——三种天气态 × 7 天 × 10 分钟步进扫钟点层×钟点层同刻双声，0 冲突才算账本干净（v1.374
// 砂糖橘季 × v1.383 咖啡止痛药就是这份裁决逮住的）。
(function () {
  const aw = require("./audit_week");
  eq("aw.tools", [aw.META.length, aw.ALLDAY.length, aw.CLOCK.length, aw.GEO_CLOCK.length, aw.GEO_ALL.length].join("/"), "11/10/26/1/6"); // 三层账本盘点：meta/全天/钟点/geo钟点/geo全天（v1.394.0 日落账归环境层）
  eq("aw.clock-covered", ["coffeeNote", "orangeNote", "fateNote", "eveningNote", "momNote"].every((n) => aw.CLOCK.indexOf(n) >= 0), true); // 续命缝双声当事账必在钟点层名册
  const r = aw.runAudit();
  eq("aw.zero-conflict", r.conflicts.length, 0); // 裁决：钟点层×钟点层全周全天气 0 冲突（v1.389.0 同缝单声后出生即绿）
  ok("aw.solo-peak", r.maxConcurrency <= 1); // 峰值单声：任一刻钟点层至多一账开口
  ok("aw.active-baseline", r.activeSlots > 1000); // 扫描是活的：钟点层激活槽位不至于归零（防全家名单被清空仍假绿）
  const ro = aw.checkRoster();
  eq("aw.roster-clean", [ro.missing.length, ro.ghost.length, ro.dup.length].join("/"), "0/0/0"); // 名册守门：每个 *Note 导出必收编、无幽灵无重复（v1.391.0）
  eq("aw.excluded-helper", aw.EXCLUDED.join(","), "outfitNote"); // 豁免单只收 weatherBlock 内联 helper
  ok("aw.roster-fresh", aw.ALLDAY.includes("museumNote") && aw.ALLDAY.includes("rushNote") && aw.CLOCK.includes("restNote") && aw.GEO_ALL.includes("sunsetNote")); // 五漏网账已归位（v1.394.0 sunset 归环境层）
  // awb.* 预算自饿审计（v1.392.0 预算对账期，v1.395.0 预算补层期）：三层口径——sysSofts
  // 直挂账（会被裁，drop 模拟主对象）+ sysCore 直挂账（sunsetNote）+ schedule.block 聚合体
  // （META 五账载体），后两层随 core 不裁但计入总占比；第 68 期接线守门暴露这两层不在
  // 预算视野（sunset 35 tok、block 最坏 226 tok 从没被模拟过），补层后 worst 633 tok/16K。
  const awb = aw.runBudgetAudit();
  eq("awb.zero-drop", awb.dropSlots, 0); // 全周×三天气逐刻模拟：账本族内部零整块丢弃
  ok("awb.worst-under-pin", awb.worstTotal < 1200); // 补层后最坏 633 tok/16K：破 1200 钉子=新账体量/窗口要复核
  eq("awb.order-covered", aw.extractSoftsOrder().order.length + aw.extractSoftsOrder().geoOrder.length + aw.extractSoftsOrder().coreOrder.length, 48); // 接线序提取=41 S+6 geo+1 sysCore 直挂（sunsetNote），漏提即报警
  eq("awb.core-covered", aw.extractSoftsOrder().coreOrder.join(","), "sunsetNote"); // sysCore 直挂账提取=仅日落账（v1.395.0 补层）
  ok("awb.block-covered", awb.blockWorst > 0 && awb.blockWorst < 400); // block 聚合层实测被扫（最坏 226 tok）：0=漏扫、破 400=META 巨账复核
  // ay.* 全年对账（v1.393.0 同缝单声三期）：周扫描只看 11/23 那周，月份窗跨月撞车由全年层兜底
  const ay = aw.runYearAudit();
  eq("ay.year-zero", ay.conflicts.length, 0); // 365 天×三天气 0 冲突（首跑逮住 tang+revisit/museum+rush 两对，裁决后归零）
  const S67 = require("../miniprogram/utils/schedule");
  const at = (mo, dd) => new Date(2026, mo, dd).getTime();
  eq("rv.window-trim", (String(S67.revisitNote(at(0, 12)) || "") ? 1 : 0) + "|" + (String(S67.revisitNote(at(0, 11)) || "") ? 1 : 0), "0|1"); // 年度重访收成 1/4-11：尾日让位 tang 月中窗（12-14）
  eq("ms.rush-yield", (String(S67.museumNote(at(5, 18)) || "") ? 1 : 0) + "|" + (String(S67.museumNote(at(9, 27)) || "") ? 1 : 0) + "|" + (String(S67.museumNote(at(4, 18)) || "") ? 1 : 0), "0|0|1"); // 大促月看展让位 rush（6/18、10/27），非大促月照旧开口（5/18）
  ok("ms.rush-kept", !!String(S67.rushNote(at(5, 18)) || "")); // 让位不删账：rush 自己照常开口
  // sv.* 日落账失明修复（v1.394.0 同缝单声四期）：两参签名 (geo, now) 此前被单参调用，
  // now 落 undefined 回退 Date.now()，叠加天气态没注入 sunset 字段——日落账在审计里恒哑；
  // 修复后开口可实测，归层 GEO_ALL（环境观察非钟点节目）后钟点层冲突归零。
  (function () {
    const prevWx = global.wx;
    const storeSv = {};
    global.wx = { getStorageSync(k) { const v = storeSv[k]; return v === undefined ? "" : v; }, setStorageSync(k, v) { storeSv[k] = v; }, removeStorageSync(k) { delete storeSv[k]; } };
    try {
      const geoV = require("../miniprogram/utils/geo");
      const tSv = new Date(2026, 10, 25, 16, 50, 0).getTime();
      storeSv["aigf_weather"] = { cond: "晴", temp: 9, dry: "适宜", sports: "适宜", cold: "较易", sunset: "17:05", at: tSv };
      ok("sv.sunset-alive", String(geoV.sunsetNote(null, tSv) || "").indexOf("天就黑了") >= 0); // 两参调用+字段注入链路活着（修复前恒哑）
      storeSv["aigf_weather"].sunset = "18:40";
      eq("sv.sunset-late-quiet", String(geoV.sunsetNote(null, tSv) || ""), ""); // 18:40 非早黑（sMin>17:30）不开口，窗条件实测
    } finally { global.wx = prevWx; }
  })();
  ok("sv.allday-active", r.allActive > 0); // 环境层活性实测有数（含日落账，归层后仍被扫描不落盲区）
  // wi.* 接线守门（v1.394.0）：名册收编≠接线——差额 7 条鉴定为 core 聚合接线非死账后固化守门
  const wi = aw.checkWiring();
  eq("wi.unwired-zero", wi.unwired.length, 0); // 名册每条必在 chatFlow 或 schedule block/futureHint 源有 *Note( 调用
  ok("wi.coverage", wi.wired >= 54); // 接线调用名 ≥ 名册账数（54）：守门扫描是活的
})();

asyncTests.push(async function testHerMoments() {
  // v1.411.0 她给我动态点赞评论（微信朋友圈双向互动同构）：此前朋友圈单向——我能赞评论她的
  // 动态，我发的她从不反应。utils/hermoments.react 纯函数：10min~72h 时间窗+情绪档位概率+
  // 词表池选评论，决策终身一次落 hr 账（看过没互动也落墓碑永不重掷）。
  const hm = require("../miniprogram/utils/hermoments");
  const mm = require("../miniprogram/utils/momentsMine");
  const fsV = require("fs");
  const NOW = 1800000000000;
  const at10 = NOW - hm.MIN_AGE_MS; // 恰好出窗（10min）
  const seq = (arr) => { let i = 0; return () => arr[Math.min(i++, arr.length - 1)]; };
  const run = (posts, tier, rng) => hm.react(posts, { now: NOW, tier: tier, rng: rng });
  ok("hr.export", typeof hm.react === "function" && typeof hm.pickComment === "function" && hm.MIN_AGE_MS === 600000 && hm.MAX_AGE_MS === 259200000 && hm.REACT_SPAN_MS === 21600000);
  ok("hr.tier", hm.LIKE_CHANCE.flat === 0.55 && hm.LIKE_CHANCE.low === 0.6 && hm.LIKE_CHANCE.good === 0.75 && hm.LIKE_CHANCE.happy === 0.8 && hm.LIKE_CHANCE.upset === 0.2 && hm.CMT_CHANCE.flat === 0.25 && hm.CMT_CHANCE.happy === 0.4 && hm.CMT_CHANCE.upset === 0.05 && hm.CMT_CAP === 0.5 && hm.CMT_BOOST_IMG === 0.1 && hm.CMT_BOOST_LONG === 0.1 && hm.LONG_TEXT === 40);
  // 窗门：发出未满 10min 不反应；恰好 10min 进决策（span=0，反应时刻定格当前时刻）
  const winPre = run([{ id: "w1", at: NOW - hm.MIN_AGE_MS + 1, text: "hi", images: [] }], "flat", seq([0]));
  const winIn = run([{ id: "w2", at: at10, text: "hi", images: [] }], "flat", seq([0.1, 0.9]));
  ok("hr.win", winPre.list[0].hr === undefined && winPre.changed === false && winIn.list[0].hr.like === 1 && winIn.list[0].hr.ts === NOW && winIn.list[0].hr.comments.length === 0);
  // 超 72h 不补反应；恰好 72h 进决策但概率落空 → 墓碑
  const maxOut = run([{ id: "m0", at: NOW - hm.MAX_AGE_MS - 1, text: "hi", images: [] }], "flat", seq([0]));
  const maxIn = run([{ id: "m1", at: NOW - hm.MAX_AGE_MS, text: "hi", images: [] }], "flat", seq([0.99, 0.99]));
  ok("hr.max", maxOut.list[0].hr === undefined && maxIn.list[0].hr.ts === 0 && maxIn.list[0].hr.like === 0);
  // 终身一次：已决策/墓碑/脏数据/越窗全原样过，随机函数一次都不该被调
  const seen = { id: "o1", at: at10, text: "hi", images: [], hr: { ts: 123, like: 1, comments: [] } };
  let calls = 0;
  const cnt = () => { calls += 1; return 0; };
  const ro = run([null, { at: 1 }, { id: "o2", at: 1 }, seen], "flat", cnt);
  ok("hr.once", ro.list[0] === null && ro.list[1].at === 1 && ro.list[2].id === "o2" && ro.list[2].hr === undefined && ro.list[3].hr.ts === 123 && calls === 0);
  // 看过没互动 → 墓碑账，且不计入本轮新增互动（页面不 toast）
  const tomb = run([{ id: "t1", at: at10, text: "hi", images: [] }], "flat", seq([0.99, 0.99]));
  eq("hr.tomb", tomb.list[0].hr, { ts: 0, like: 0, comments: [] });
  ok("hr.tomb-quiet", tomb.changed === false && tomb.likeCount === 0 && tomb.cmtCount === 0);
  // 只赞不评：恰好出窗时 span=0，ts 定格 NOW
  const lk = run([{ id: "l1", at: at10, text: "hi", images: [] }], "flat", seq([0.1, 0.9]));
  ok("hr.like", lk.changed === true && lk.likeCount === 1 && lk.cmtCount === 0 && lk.list[0].hr.like === 1 && lk.list[0].hr.ts === NOW);
  // 只评不赞：话题池文案，反应时刻落在窗内（at+10min+0.5*span）
  const cAt = NOW - 3600000;
  const cm = run([{ id: "c1", at: cAt, text: "昨晚去吃火锅", images: [] }], "flat", seq([0.6, 0.1, 0.5, 0]));
  ok("hr.cmt", cm.list[0].hr.like === 0 && cm.list[0].hr.comments.length === 1 && cm.list[0].hr.comments[0].text === "看饿了，下次带我去" && cm.cmtCount === 1 && cm.likeCount === 0 && cm.list[0].hr.ts === cAt + hm.MIN_AGE_MS + 1500000);
  // 加成：同概率读数下基线不评 → 带图评（+0.1，夸图池）→ 60 字长文评（+0.1，通用池）
  const b0 = run([{ id: "b0", at: at10, text: "hi", images: [] }], "flat", seq([0.9, 0.3]));
  const b1 = run([{ id: "b1", at: at10, text: "hi", images: ["a.jpg"] }], "flat", seq([0.9, 0.3, 0]));
  const b2 = run([{ id: "b2", at: at10, text: "我".repeat(60), images: [] }], "flat", seq([0.9, 0.3, 0]));
  ok("hr.boost", b0.list[0].hr.comments.length === 0 && b1.list[0].hr.comments[0].text === "这张构图绝了" && b2.list[0].hr.comments[0].text === "哈哈哈");
  // 封顶：happy+图+长文 0.4+0.1+0.1=0.6 → 压到 0.5，0.55 读数不评（不封顶就会评）
  const cap = run([{ id: "k1", at: at10, text: "我".repeat(60), images: ["a.jpg"] }], "happy", seq([0.2, 0.55]));
  ok("hr.cap", cap.list[0].hr.like === 1 && cap.list[0].hr.comments.length === 0);
  // 池优先级：话题池（旅行先于吃，按 POOLS 顺序）> 夸图池 > 通用池；窄词表不误中
  ok("hr.pool-topic", hm.pickComment({ text: "去老街逛了逛又吃了火锅", images: [] }, seq([0])) === "拍得真好，下次带我一起");
  ok("hr.pool-img", hm.pickComment({ text: "今天写了个总结", images: ["a.jpg"] }, seq([0])) === "这张构图绝了");
  ok("hr.pool-generic", hm.pickComment({ text: "今天写了个总结", images: [] }, seq([0])) === "哈哈哈");
  ok("hr.pool-size", hm.POOLS.length === 4 && hm.IMG_POOL.length === 3 && hm.GENERIC_POOL.length === 4);
  // 一批混排：赞 1 + 评 1 + 墓碑 1，likeCount/cmtCount 只数新增可见互动
  const ml = run([
    { id: "p1", at: at10, text: "hi", images: [] },
    { id: "p2", at: cAt, text: "出发去爬山了", images: [] },
    { id: "p3", at: at10, text: "hi", images: [] }
  ], "flat", seq([0.1, 0.9, 0.6, 0.1, 0.5, 0.5, 0.99, 0.99]));
  ok("hr.multi", ml.likeCount === 1 && ml.cmtCount === 1 && ml.changed === true && ml.list[0].hr.like === 1 && ml.list[1].hr.comments[0].text === "这里我也想去，记下了" && ml.list[1].hr.ts === cAt + hm.MIN_AGE_MS + 1500000 && ml.list[2].hr.ts === 0);
  // 生产路径（moments.js 不传 rng）：缺省 Math.random 也要能决策不炸
  const dr = hm.react([{ id: "d1", at: at10, text: "hi", images: [] }], { now: NOW, tier: "flat" });
  ok("hr.defaultrng", dr.list[0].hr !== undefined);

  // momentsMine 白名单：hr 三字段收紧（评论截 80/最多 5 条/墓碑保留/垃圾整体弃/缺 ts 补 0）
  const prevWx = global.wx;
  const storage = {};
  global.wx = { getStorageSync(k) { return k in storage ? storage[k] : ""; }, setStorageSync(k, v) { storage[k] = v; }, removeStorageSync(k) { delete storage[k]; } };
  try {
    const long = "好".repeat(100);
    storage[mm.KEY] = [
      { id: "s1", at: 1, text: "hi", images: [], hr: { ts: 5, like: 1, comments: [{ text: "  不错  ", ts: 6 }, { text: "" }, null] } },
      { id: "s2", at: 2, text: "hi", images: [], hr: {} },
      { id: "s3", at: 3, text: "hi", images: [], hr: { ts: 0, like: 0, comments: [] } },
      { id: "s4", at: 4, text: "hi", images: [], hr: { ts: 1, like: 0, comments: [{ text: long, ts: 2 }, { text: "b" }, { text: "c" }, { text: "d" }, { text: "e" }, { text: "f" }] } },
      { id: "s5", at: 5, text: "hi", images: [], hr: "junk" },
      { id: "s6", at: 6, text: "hi", images: [], hr: { like: 1 } }
    ];
    const loaded = mm.load();
    ok("hr.sanitize", loaded.length === 6 && loaded[0].hr.like === 1 && loaded[0].hr.comments.length === 1 && loaded[0].hr.comments[0].text === "不错" && loaded[0].hr.comments[0].ts === 6 && loaded[1].hr === undefined && loaded[2].hr.ts === 0 && loaded[3].hr.comments.length === 5 && loaded[3].hr.comments[0].text.length === 80 && loaded[4].hr === undefined && loaded[5].hr.like === 1 && loaded[5].hr.comments.length === 0);
  } finally { global.wx = prevWx; }

  // 编排层接线：决策过账+落账+toast 三态文案；wxml 她侧互动块与她的动态同款灰块（like/cmt 各两处）
  const mjs = fsV.readFileSync("miniprogram/pages/moments/moments.js", "utf8");
  ok("hr.wire", mjs.indexOf("hermoments.react(momentsMine.load()") >= 0 && mjs.indexOf("const tier = mood.moodTier(mood.loadMood()).key") >= 0 && mjs.indexOf("momentsMine.save(reacted.list)") >= 0 && mjs.indexOf("她给你的动态有了新互动") >= 0 && mjs.indexOf("她评论了你的动态") >= 0 && mjs.indexOf("她赞了你的动态") >= 0);
  const mwxml = fsV.readFileSync("miniprogram/pages/moments/moments.wxml", "utf8");
  ok("hr.wxml", mwxml.indexOf("item.kind === 'mine' && (item.herLike || item.herComments.length)") >= 0 && mwxml.indexOf("{{name}}觉得赞") >= 0 && mwxml.indexOf('wx:for="{{item.herComments}}"') >= 0 && (mwxml.match(/class="like-line"/g) || []).length === 2 && (mwxml.match(/class="cmt-line"/g) || []).length === 2);

  // ---- v1.412.0 朋友圈楼中楼回复（utils/herreply 双向，决策终身一次同 hermoments 一把尺）----
  const hrep = require("../miniprogram/utils/herreply");
  const reply = (list, tier, rng) => hrep.herReply(list, { now: NOW, tier: tier, rng: rng });
  const ans = (list, tier, rng) => hrep.herAnswer(list, { now: NOW, tier: tier, rng: rng });
  ok("hrep.export", typeof hrep.herReply === "function" && typeof hrep.herAnswer === "function" && typeof hrep.pickReply === "function" && hrep.REPLY_CAP === 0.7 && hrep.BOOST_PRAISE === 0.15 && hrep.POOLS.praise.length === 3 && hrep.POOLS.plan.length === 3 && hrep.POOLS.generic.length === 4 && hrep.ACK_POOL.length === 4);
  ok("hrep.tier", hrep.REPLY_CHANCE.flat === 0.4 && hrep.REPLY_CHANCE.low === 0.3 && hrep.REPLY_CHANCE.good === 0.55 && hrep.REPLY_CHANCE.happy === 0.6 && hrep.REPLY_CHANCE.upset === 0.1 && hrep.ANSWER_CHANCE.flat === 0.5 && hrep.ANSWER_CHANCE.low === 0.4 && hrep.ANSWER_CHANCE.good === 0.65 && hrep.ANSWER_CHANCE.happy === 0.7 && hrep.ANSWER_CHANCE.upset === 0.1);
  // 池优先级：被夸→谦虚池 > 被邀→约定池 > 共鸣池；窄词表不误中（普通问候落共鸣池）
  ok("hrep.pool", hrep.pickReply("画得真好看，绝了", seq([0])) === hrep.POOLS.praise[0] && hrep.pickReply("下次带我去海边呀", seq([0])) === hrep.POOLS.plan[0] && hrep.pickReply("今天好累", seq([0])) === hrep.POOLS.generic[0] && hrep.pickReply("早上好", seq([0])) === hrep.POOLS.generic[0]);
  // ①herReply 窗门：10min 内她还没刷到不动账（随机一次不该被调）；恰好 10min 命中，回复
  // 紧跟被回复那条（楼中楼贴着楼），原评论落 replied 墓碑，反应时刻 clamp 在当前时刻前
  const rPre = reply([{ id: "f1", at: NOW, text: "hi", comments: [{ text: "不错", at: NOW - hm.MIN_AGE_MS + 1 }] }], "flat", cnt);
  ok("hrep.reply-win", rPre.changed === false && rPre.replyCount === 0 && rPre.list[0].comments[0].replied === undefined && calls === 0);
  calls = 0;
  const rHit = reply([{ id: "f2", at: NOW - 3600000, text: "hi", comments: [{ text: "晚上想吃什么", at: NOW - hm.MIN_AGE_MS }] }], "flat", seq([0.1, 0, 0]));
  ok("hrep.reply-hit", rHit.changed === true && rHit.replyCount === 1 && rHit.list[0].comments.length === 2 && rHit.list[0].comments[0].text === "晚上想吃什么" && rHit.list[0].comments[0].replied === 1 && rHit.list[0].comments[1].reply === 1 && rHit.list[0].comments[1].text === "哈哈是的" && rHit.list[0].comments[1].at === NOW);
  // 超 72h 旧评论落墓碑（replied:1 不补回复）；恰好 72h 概率落空同样墓碑
  const rMaxOut = reply([{ id: "f3", at: NOW - 100000000, text: "hi", comments: [{ text: "早", at: NOW - hm.MAX_AGE_MS - 1 }] }], "flat", seq([0.99]));
  const rMaxIn = reply([{ id: "f4", at: NOW - 100000000, text: "hi", comments: [{ text: "早", at: NOW - hm.MAX_AGE_MS }] }], "flat", seq([0.99]));
  ok("hrep.reply-max", rMaxOut.changed === false && rMaxOut.list[0].comments[0].replied === 1 && rMaxOut.list[0].comments.length === 1 && rMaxIn.list[0].comments[0].replied === 1 && rMaxIn.list[0].comments.length === 1);
  // 终身一次：已决策（replied:1）/她的回复（reply:1）原样带过，随机零调用不重掷
  calls = 0;
  const rOnce = reply([{ id: "f5", at: NOW, text: "hi", comments: [{ text: "不错", at: NOW - 3600000, served: 1, replied: 1 }, { text: "好呀", at: NOW - 3600000, reply: 1 }] }], "flat", cnt);
  ok("hrep.reply-once", calls === 0 && rOnce.changed === false && rOnce.list[0].comments[0].served === 1 && rOnce.list[0].comments[0].replied === 1 && rOnce.list[0].comments[1].reply === 1);
  // 加成实证：0.54 读数基线 flat 0.4 不中（落墓碑），夸奖 0.4+0.15=0.55 中（谦虚池）；
  // 楼龄取 1h（span>0，时刻建模必耗一个 rng），rv 序列 chance/池/时刻 对齐三次调用
  const rPr = reply([
    { id: "f6", at: NOW - 3600000, text: "hi", comments: [{ text: "画得真厉害", at: NOW - 3600000 }] },
    { id: "f7", at: NOW - 3600000, text: "hi", comments: [{ text: "今天加班", at: NOW - 3600000 }] }
  ], "flat", seq([0.54, 0, 0, 0.54]));
  ok("hrep.reply-praise", rPr.replyCount === 1 && rPr.list[0].comments[1].text === "过奖啦" && rPr.list[0].comments[1].reply === 1 && rPr.list[0].comments[1].at === NOW - 3600000 + hm.MIN_AGE_MS && rPr.list[1].comments[0].replied === 1 && rPr.list[1].comments.length === 1);
  // 封顶：happy+夸奖 0.6+0.15=0.75 → 压到 0.7，0.71 读数不中（不封顶就会中）
  const rCap = reply([{ id: "f8", at: NOW - 3600000, text: "hi", comments: [{ text: "太强了", at: NOW - hm.MIN_AGE_MS }] }], "happy", seq([0.71]));
  ok("hrep.reply-cap", rCap.changed === false && rCap.list[0].comments[0].replied === 1 && rCap.list[0].comments.length === 1);
  // ②herAnswer 命中：我的回复（reply:1 无 ans）窗内掷中 → 落她的回回 reply:2 紧跟其后，
  // 我的回复落 ans 墓碑，重建保留 images/hr.like，她的普通评论原样带过
  const aHit = ans([{ id: "m1", at: NOW - 86400000, text: "hi", images: ["a.jpg"], hr: { ts: 5, like: 1, comments: [{ text: "不错嘛", ts: 3 }, { text: "必须的", ts: NOW - hm.MIN_AGE_MS, reply: 1 }] } }], "flat", seq([0.1, 0, 0]));
  ok("hrep.answer-hit", aHit.changed === true && aHit.answerCount === 1 && aHit.list[0].images.length === 1 && aHit.list[0].hr.like === 1 && aHit.list[0].hr.comments.length === 3 && aHit.list[0].hr.comments[0].reply === undefined && aHit.list[0].hr.comments[1].reply === 1 && aHit.list[0].hr.comments[1].ans === 1 && aHit.list[0].hr.comments[2].reply === 2 && aHit.list[0].hr.comments[2].text === "嘿嘿" && aHit.list[0].hr.comments[2].ts === NOW);
  // 终身一次：ans 墓碑/她的回回（reply:2）/她的普通评论/无 hr 的动态全零调用原样过
  calls = 0;
  const aOnce = ans([{ id: "m2", at: 1, text: "hi", images: [], hr: { ts: 0, like: 0, comments: [{ text: "s", ts: 1, reply: 1, ans: 1 }, { text: "h", ts: 2, reply: 2 }, { text: "plain", ts: 3 }] } }, { id: "m3", at: 1, text: "hi", images: [] }], "flat", cnt);
  ok("hrep.answer-once", calls === 0 && aOnce.changed === false && aOnce.list[0].hr.comments[2].ans === undefined && aOnce.list[1].hr === undefined);
  // 窗门：10min 内未决策不落账；超 72h 落 ans 墓碑不补回回
  const aPre = ans([{ id: "m4", at: 1, text: "hi", images: [], hr: { ts: 0, like: 0, comments: [{ text: "y", ts: NOW - hm.MIN_AGE_MS + 1, reply: 1 }] } }], "flat", seq([]));
  const aMax = ans([{ id: "m5", at: 1, text: "hi", images: [], hr: { ts: 0, like: 0, comments: [{ text: "y", ts: NOW - hm.MAX_AGE_MS - 1, reply: 1 }] } }], "flat", seq([0.99]));
  ok("hrep.answer-window", aPre.changed === false && aPre.list[0].hr.comments[0].ans === undefined && aMax.changed === false && aMax.list[0].hr.comments[0].ans === 1 && aMax.list[0].hr.comments.length === 1);
  // sanitizeHr 白名单收楼中楼：reply:1+ans 保留、光 ans 弃、reply:2 保留、非法 reply 弃、
  // 未决策我的回复（reply:1 无 ans）保留
  const prevWx2 = global.wx;
  const storage2 = {};
  global.wx = { getStorageSync(k) { return k in storage2 ? storage2[k] : ""; }, setStorageSync(k, v) { storage2[k] = v; }, removeStorageSync(k) { delete storage2[k]; } };
  try {
    storage2[mm.KEY] = [
      { id: "z1", at: 1, text: "hi", images: [], hr: { ts: 1, like: 0, comments: [
        { text: "a", ts: 1, reply: 1, ans: 1 },
        { text: "b", ts: 1, ans: 1 },
        { text: "c", ts: 1, reply: 2 },
        { text: "d", ts: 1, reply: 3 },
        { text: "e", ts: 1, reply: 1 }
      ] } }
    ];
    const zl = mm.load();
    ok("hrep.sanitize-reply", zl.length === 1 && zl[0].hr.comments.length === 5 && zl[0].hr.comments[0].reply === 1 && zl[0].hr.comments[0].ans === 1 && zl[0].hr.comments[1].reply === undefined && zl[0].hr.comments[1].ans === undefined && zl[0].hr.comments[2].reply === 2 && zl[0].hr.comments[3].reply === undefined && zl[0].hr.comments[4].reply === 1 && zl[0].hr.comments[4].ans === undefined);
    // addReply：没楼（无 hr/空 comments/没这条动态）/空文案拒发；成功落 reply:1 追尾部；
    // 楼满 5 拒发（push 第 6 条会被 sanitize 截掉，宁可不发）
    storage2[mm.KEY] = [
      { id: "ar1", at: 1, text: "hi", images: [], hr: { ts: 1, like: 0, comments: [{ text: "s1", ts: 1 }, { text: "s2", ts: 2 }, { text: "s3", ts: 3 }, { text: "s4", ts: 4 }] } },
      { id: "ar2", at: 1, text: "hi", images: [] },
      { id: "ar3", at: 1, text: "hi", images: [], hr: { ts: 1, like: 0, comments: [] } }
    ];
    ok("hrep.addreply", mm.addReply("nope", "x") === 0 && mm.addReply("ar2", "x") === 0 && mm.addReply("ar3", "x") === 0 && mm.addReply("ar1", "") === 0 && mm.addReply("ar1", "  回复啦  ") === 1 && mm.addReply("ar1", "挤") === 0);
    const after = mm.load().find((p) => p.id === "ar1");
    ok("hrep.addreply-land", after.hr.comments.length === 5 && after.hr.comments[4].text === "回复啦" && after.hr.comments[4].reply === 1 && after.hr.comments[4].ans === undefined && after.hr.comments[0].reply === undefined);
  } finally { global.wx = prevWx2; }
  // 编排层接线：双决策过账+落账+回回 toast+长按菜单/回复发送 handlers+tier 抽出换新
  ok("hrep.wire", mjs.indexOf("herreply.herReply(feed.load()") >= 0 && mjs.indexOf("herreply.herAnswer(reacted.list") >= 0 && mjs.indexOf("momentsMine.save(answered.list)") >= 0 && mjs.indexOf("momentsMine.addReply(id, t)") >= 0 && mjs.indexOf("她回复了你的评论") >= 0 && mjs.indexOf("onHerCmtPress") >= 0 && mjs.indexOf("onReplySend") >= 0);
  // wxml 楼中楼：她的行长按热区（data-hers）+ 两侧 label 行 + 我的动态回复框（comment-box 两处）
  ok("hrep.wxml", mwxml.indexOf('bindlongpress="onHerCmtPress"') >= 0 && mwxml.indexOf('data-hers="{{c.hers}}"') >= 0 && (mwxml.match(/\{\{c\.label\}\}/g) || []).length === 2 && mwxml.indexOf('bindconfirm="onReplySend"') >= 0 && (mwxml.match(/class="comment-box"/g) || []).length === 2);
});

// ---- v1.413.0 微信运动（utils/sport 步数榜 + 每日点赞账，决策终身一次只对「今日」生效）----
// sp.* 已被晾晒账占用，本期用 sw.* 前缀。
asyncTests.push(async function testSport() {
  const sport = require("../miniprogram/utils/sport");
  const NOW = 1800000000000;
  const seq = (arr) => { let i = 0; return () => arr[Math.min(i++, arr.length - 1)]; };
  const tick = (acc, tier, rng) => sport.tick(acc, { now: NOW, tier: tier, rng: rng });
  // 导出形状 + 档位概率钉
  ok("sw.export", typeof sport.herSteps === "function" && typeof sport.mySteps === "function" && typeof sport.board === "function" && typeof sport.tick === "function" && typeof sport.blockText === "function" && typeof sport.likeHer === "function" && sport.KEY === "aigf_sport" && sport.BACK_MIN_MS === 1800000 && sport.BACK_MAX_MS === 86400000 && sport.TANG_BONUS === 3000);
  ok("sw.tier", sport.HER_LIKE_CHANCE.flat === 0.12 && sport.HER_LIKE_CHANCE.low === 0.08 && sport.HER_LIKE_CHANCE.good === 0.2 && sport.HER_LIKE_CHANCE.happy === 0.25 && sport.HER_LIKE_CHANCE.upset === 0 && sport.BACK_CHANCE.flat === 0.4 && sport.BACK_CHANCE.low === 0.3 && sport.BACK_CHANCE.good === 0.55 && sport.BACK_CHANCE.happy === 0.6 && sport.BACK_CHANCE.upset === 0.1);
  // 步数确定性：同一天任意时刻同值、落在档位窗内、不同人种子不同；档位锚同 herStatus（周六跑步 > 工作日）
  const SAT = new Date(2026, 10, 21).getTime(); // 2026-11-21 周六，run-hash 命中进跑步档
  const SAT_LATER = SAT + 5 * 3600000; // 同一天晚 5 小时
  ok("sw.steps-deterministic", sport.herSteps(SAT) === sport.herSteps(SAT_LATER) && sport.mySteps(SAT) === sport.mySteps(SAT_LATER) && sport.friendSteps("唐唐", SAT) === sport.friendSteps("唐唐", SAT_LATER));
  ok("sw.steps-range", sport.herSteps(SAT) >= sport.RUN_RANGE[0] && sport.herSteps(SAT) <= sport.RUN_RANGE[1] && sport.herSteps(NOW) >= sport.WORK_RANGE[0] && sport.herSteps(NOW) <= sport.WORK_RANGE[1] && sport.mySteps(NOW) >= sport.MY_RANGE[0] && sport.mySteps(NOW) <= sport.MY_RANGE[1] && sport.friendSteps("路人甲", NOW) >= sport.FRIEND_RANGE[0] && sport.friendSteps("路人甲", NOW) <= sport.FRIEND_RANGE[1]);
  // 唐唐运动搭子步数偏高（+3000 落在全域窗之上半段）
  ok("sw.tang", sport.friendSteps("唐唐", SAT) >= sport.FRIEND_RANGE[0] + sport.TANG_BONUS);
  // 榜：我+她+ROSTER 全员、rank 1 起、步数倒序
  const bd = sport.board(SAT);
  const sorted = bd.every((r, i) => i === 0 || bd[i - 1].steps >= r.steps);
  ok("sw.board", Array.isArray(bd) && bd.length >= 8 && bd.some((r) => r.me === 1 && r.her === 0 && r.name === "我") && bd.some((r) => r.her === 1 && r.me === 0) && bd[0].rank === 1 && bd[bd.length - 1].rank === bd.length && sorted);
  // 主动赞：中→落赞+时刻=now；不中→seenActive 定案静默（今日永不重掷）；upset 恒 0
  const blank = sport.blankAcc(sport.dayKey(SAT));
  const w = tick(blank, "good", seq([0]));
  const l = tick(blank, "good", seq([1]));
  ok("sw.active-hit", w.changed === true && w.acc.herLiked === 1 && w.acc.herLikedTs === NOW && w.acc.seenActive === 1);
  ok("sw.active-miss", l.changed === false && l.acc.herLiked === 0 && l.acc.seenActive === 1);
  ok("sw.upset-zero", tick(blank, "upset", seq([0])).changed === false);
  // 终身一次（每日账）：已定案再 tick 零 rng——她不会今天没赞明天补赞
  const pre = l.acc;
  let calls = 0;
  const once = tick(pre, "happy", () => { calls += 1; return 0; });
  ok("sw.once", calls === 0 && once.changed === false && once.acc.herLiked === 0);
  // 回赞窗门两端：我赞后 <30min 不动账不落标记（下次刷新再过）；>=30min 掷（中→落赞）
  const afterLike = { date: "2026-06-20", mineLiked: 1, mineLikedTs: NOW - 60000, herLiked: 0, herLikedTs: 0, seenActive: 1, seenBack: 0, served: 0 };
  const early = tick(afterLike, "happy", seq([0]));
  const ripe = { ...afterLike, mineLikedTs: NOW - 3600000 };
  const backHit = tick(ripe, "happy", seq([0]));
  const backMiss = tick(ripe, "happy", seq([1]));
  ok("sw.back-early", early.changed === false && early.acc.seenBack === 0 && early.acc.herLiked === 0);
  ok("sw.back-hit", backHit.changed === true && backHit.acc.herLiked === 1 && backHit.acc.herLikedTs === NOW && backHit.acc.seenBack === 1);
  ok("sw.back-miss", backMiss.changed === false && backMiss.acc.herLiked === 0 && backMiss.acc.seenBack === 1);
  // 超 24h 旧赞不补：进决策（seenBack 定案）但不落赞
  const stale = { ...afterLike, mineLikedTs: NOW - 2 * sport.BACK_MAX_MS };
  ok("sw.back-stale", tick(stale, "happy", seq([0])).acc.herLiked === 0);
  // 她已赞过 → 主动赞决策不再掷（零 rng），回赞分支同跳过
  const already = { ...blank, herLiked: 1, seenActive: 0 };
  let calls2 = 0;
  ok("sw.active-skip", tick(already, "good", () => { calls2 += 1; return 0; }).changed === false && calls2 === 0);
  // 注入块：她赞且未 served → 文案带我的步数；served 过 → 静默；没赞 → 静默
  const hitAcc = { date: sport.dayKey(NOW), mineLiked: 0, mineLikedTs: 0, herLiked: 1, herLikedTs: NOW, seenActive: 1, seenBack: 0, served: 0 };
  const txt = sport.blockText(hitAcc, 9999);
  ok("sw.block-hit", txt.indexOf("点了个赞") >= 0 && txt.indexOf("9999") >= 0);
  ok("sw.block-served", sport.blockText({ ...hitAcc, served: 1 }, 9999) === "");
  ok("sw.block-none", sport.blockText(blank, 9999) === "");
  // wx 编排层（最小 mock）：likeHer 落账持久化 + 今日已赞拒重；跨日自动重置；block 注完 served 落库
  const prevWx = global.wx;
  try {
    const storage = {};
    global.wx = { getStorageSync: (k) => storage[k], setStorageSync: (k, v) => { storage[k] = v; }, removeStorageSync: (k) => { delete storage[k]; } };
    ok("sw.like-first", sport.likeHer(SAT) === 1 && sport.today(SAT).mineLiked === 1 && sport.today(SAT).mineLikedTs === SAT);
    ok("sw.like-twice", sport.likeHer(SAT_LATER) === 0 && sport.today(SAT_LATER).mineLikedTs === SAT);
    const nd = SAT + 86400000; // 次日：账自动重置，mineLiked 清零
    ok("sw.day-reset", sport.today(nd).date === sport.dayKey(nd) && sport.today(nd).mineLiked === 0 && sport.today(nd).mineLikedTs === 0);
    storage[sport.KEY] = hitAcc;
    const bt = sport.block(NOW);
    ok("sw.block-served-land", bt.indexOf("点了个赞") >= 0 && sport.today(NOW).served === 1);
    ok("sw.block-twice", sport.block(NOW) === "");
  } finally { global.wx = prevWx; }
  // 编排接线：chatFlow 注入链挂 sport.block；settings 入口 goSport；app.json 注册 sport 页
  const cjs = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  const sjs = require("fs").readFileSync("miniprogram/pages/settings/settings.js", "utf8");
  const awxml = require("fs").readFileSync("miniprogram/app.json", "utf8");
  const swxml = require("fs").readFileSync("miniprogram/pages/settings/settings.wxml", "utf8");
  ok("sw.wire", cjs.indexOf('require("./sport")') >= 0 && cjs.indexOf("sport.block(now0)") >= 0 && sjs.indexOf("goSport") >= 0 && awxml.indexOf("pages/sport/sport") >= 0 && swxml.indexOf('bindtap="goSport"') >= 0);
  // wxml/wxss 落位：头部大数+她赞灰字+她行点赞+排名列；豁免说明写死在页面
  const pwxml = require("fs").readFileSync("miniprogram/pages/sport/sport.wxml", "utf8");
  const pwxss = require("fs").readFileSync("miniprogram/pages/sport/sport.wxss", "utf8");
  const pjs = require("fs").readFileSync("miniprogram/pages/sport/sport.js", "utf8");
  ok("sw.page", pwxml.indexOf("今日步数") >= 0 && pwxml.indexOf("herLikedText") >= 0 && pwxml.indexOf('wx:if="{{item.her}}"') >= 0 && pwxml.indexOf('bindtap="onLike"') >= 0 && (pwxml.match(/\{\{item\.rank\}\}/g) || []).length === 1 && pwxss.indexOf(".btn-like.on") >= 0 && pjs.indexOf("sport.board(now)") >= 0 && pjs.indexOf("sport.likeHer") >= 0);
});

// ---- v1.414.0 置顶聊天（utils/herpin 她置顶我的要紧事决策 + chat 页手动置顶条）----
asyncTests.push(async function testHerPin() {
  const herpin = require("../miniprogram/utils/herpin");
  const store = require("../miniprogram/utils/store");
  const NOW = 1800000000000;
  const TS = NOW - 3600000; // 1h 前发出的我的消息：10min~72h 窗内
  const seq = (arr) => { let i = 0; return () => arr[Math.min(i++, arr.length - 1)]; };
  const msgs = (extra) => [{ id: "m1", role: "user", content: "记得周六带伞", ts: TS }].concat(extra || []);
  const tick = (acc, list, tier, rng) => herpin.tick(acc, list || msgs(), { now: NOW, tier: tier || "flat", rng: rng });
  // 导出形状 + 档位概率钉（置顶比点赞轻比评论轻，upset 恒 0）
  ok("pn.export", herpin.KEY === "aigf_herpin" && herpin.PIN_MIN_MS === 600000 && herpin.PIN_MAX_MS === 259200000 && herpin.PIN_PRE_CAP === 300 && herpin.PREVIEW_LEN === 18 && herpin.PIN_CHANCE.flat === 0.06 && herpin.PIN_CHANCE.low === 0.04 && herpin.PIN_CHANCE.good === 0.1 && herpin.PIN_CHANCE.happy === 0.12 && herpin.PIN_CHANCE.upset === 0 && typeof herpin.blankAcc === "function" && typeof herpin.previewOf === "function" && typeof herpin.tick === "function" && typeof herpin.blockText === "function" && typeof herpin.block === "function");
  // 预览口径：媒体占位/撤回空/文字截 18 字带省略号
  ok("pn.preview", herpin.previewOf({ imgPath: "a.jpg" }) === "[图片]" && herpin.previewOf({ voicePath: "v.aac", content: "你好" }) === "你好" && herpin.previewOf({ voicePath: "v.aac", content: "[语音]" }) === "[语音]" && herpin.previewOf({ videoPath: "v.mp4" }) === "[视频]" && herpin.previewOf({ red: 1 }) === "[红包]" && herpin.previewOf({ pay: 1 }) === "[转账]" && herpin.previewOf({ file: 1 }) === "[文件]" && herpin.previewOf({ contact: 1 }) === "[名片]" && herpin.previewOf({ recalled: 1, content: "x" }) === "" && herpin.previewOf({ content: "abcdefabcdefabcdefabcdef" }) === "abcdefabcdefabcdef…" && herpin.previewOf({ content: "刚好十八个字尾" }) === "刚好十八个字尾");
  // 窗门两端 + 词表：秒发出不决策（10min 前）、超 72h 不补、非要紧事不顶、窗内命中才进决策
  const early = tick(null, [{ id: "m1", role: "user", content: "记得周六带伞", ts: NOW - 60000 }]);
  const stale = tick(null, [{ id: "m1", role: "user", content: "记得周六带伞", ts: NOW - 73 * 3600000 }]);
  const plain = tick(null, [{ id: "m1", role: "user", content: "今天天气不错", ts: TS }]);
  ok("pn.window", early.rolled === false && early.changed === false && Object.keys(early.acc.decided).length === 0 && stale.rolled === false && plain.rolled === false);
  // 掷中落置顶（顶新的替旧的）/没中落墓碑——两边都终身一次（rng 只消费一次）
  let calls = 0;
  const hit = tick(null, msgs(), "flat", () => { calls += 1; return 0; });
  ok("pn.ts-key", hit.rolled === true && hit.changed === true && hit.acc.cur.key === String(TS) && hit.acc.cur.preview === "记得周六带伞" && hit.acc.cur.ts === NOW && hit.acc.served === 0 && Object.keys(hit.acc.decided).length === 1 && hit.acc.decided[String(TS)] === 1);
  const miss = tick(null, msgs(), "flat", seq([0.99]));
  ok("pn.miss-tombstone", miss.rolled === true && miss.changed === false && miss.acc.cur === null && miss.acc.decided[String(TS)] === 1);
  // 终身一次：决策过的消息不再重掷（rng 零消费）
  let calls2 = 0;
  const once = tick(miss.acc, msgs(), "happy", () => { calls2 += 1; return 0; });
  ok("pn.once", calls2 === 0 && once.rolled === false && once.acc.decided[String(TS)] === 1);
  // 微信同款：再置顶新的顶掉旧的，served 清零重新注入，两条都进墓碑（账本最新在数组末位，扫描从末尾往前）
  const A = { id: "m2", role: "user", content: "说好了不见不散", ts: TS - 600000 };
  const two = [A, { id: "m1", role: "user", content: "记得周六带伞", ts: TS }];
  const pinB = tick(null, two, "flat", seq([0]));
  const pinA = tick(pinB.acc, two, "flat", seq([0]));
  ok("pn.replace", pinB.acc.cur.key === String(TS) && pinA.rolled === true && pinA.acc.cur.key === String(A.ts) && pinA.acc.served === 0 && pinA.acc.decided[String(TS)] === 1 && pinA.acc.decided[String(A.ts)] === 1);
  // upset 恒 0：气头上不置顶但照落墓碑
  const up = tick(null, msgs(), "upset", seq([0]));
  ok("pn.upset-zero", up.changed === false && up.rolled === true && up.acc.cur === null && up.acc.decided[String(TS)] === 1);
  // 注入文案：有置顶未注入才出（含预览原文），注完/无置顶静默
  ok("pn.block-text", herpin.blockText({ cur: { key: "1", ts: 2, preview: "记得周六带伞" }, served: 0 }).indexOf("记得周六带伞") >= 0 && herpin.blockText({ cur: { key: "1", ts: 2, preview: "记得周六带伞" }, served: 1 }) === "" && herpin.blockText(herpin.blankAcc()) === "");
  // wx 编排层（最小 mock）：历史命中未注入也落 served 闭环（不依赖新决策），注完不重复
  const prevWx = global.wx;
  try {
    const storage = {};
    global.wx = { getStorageSync: (k) => storage[k], setStorageSync: (k, v) => { storage[k] = v; }, removeStorageSync: (k) => { delete storage[k]; } };
    storage[herpin.KEY] = { cur: { key: String(TS), ts: NOW, preview: "记得周六带伞" }, decided: { [String(TS)]: 1 }, served: 0 };
    const bt = herpin.block([{ id: "m9", role: "user", content: "今天天气不错", ts: TS }], NOW);
    ok("pn.block-land", bt.indexOf("记得周六带伞") >= 0 && herpin.load().served === 1);
    ok("pn.block-twice", herpin.block([{ id: "m9", role: "user", content: "今天天气不错", ts: TS }], NOW) === "");
    // store 置顶存档：ts 数字落取，非法入参归零
    store.savePin(TS);
    ok("pn.store", store.loadPin() === TS && (store.savePin("m1"), store.loadPin()) === 0 && (store.savePin(0), store.loadPin()) === 0);
  } finally { global.wx = prevWx; }
  // 编排接线：chatFlow 注入链挂 herpin.block；chat 页置顶条/菜单/跳转按 ts 口径
  const cjs = require("fs").readFileSync("miniprogram/utils/chatFlow.js", "utf8");
  const chjs = require("fs").readFileSync("miniprogram/pages/chat/chat.js", "utf8");
  const chxml = require("fs").readFileSync("miniprogram/pages/chat/chat.wxml", "utf8");
  const chxss = require("fs").readFileSync("miniprogram/pages/chat/chat.wxss", "utf8");
  const sjs2 = require("fs").readFileSync("miniprogram/utils/store.js", "utf8");
  ok("pn.wire", cjs.indexOf('require("./herpin")') >= 0 && cjs.indexOf("herpin.block(history, now0)") >= 0 && sjs2.indexOf("aigf_chat_pin") >= 0 && sjs2.indexOf("typeof v === \"number\" && v > 0 ? v : 0") >= 0);
  ok("pn.page", chjs.indexOf("togglePin(m)") >= 0 && chjs.indexOf("refreshPin()") >= 0 && chjs.indexOf("onPinJump()") >= 0 && chjs.indexOf("store.savePin(m.ts)") >= 0 && (chjs.match(/store\.loadPin\(\) === m\.ts/g) || []).length === 4 && chxml.indexOf('class="pin-bar"') >= 0 && chxml.indexOf('bindtap="onPinJump"') >= 0 && chxml.indexOf("置顶聊天") >= 0 && chxml.indexOf("{{pinPreview}}") >= 0 && chxss.indexOf(".pin-bar") >= 0 && chxss.indexOf(".pin-label") >= 0 && chxss.indexOf(".pin-txt") >= 0);
});

// ---- v1.415.0 消息提醒（utils/reminder 长按消息→提醒 到点灰字行）----
asyncTests.push(async function testReminder() {
  const reminder = require("../miniprogram/utils/reminder");
  ok("pr.export", reminder.KEY === "aigf_reminders" && reminder.MAX_REMS === 20 && typeof reminder.presetsOf === "function" && typeof reminder.add === "function" && typeof reminder.due === "function" && typeof reminder.load === "function" && typeof reminder.save === "function");
  // 预设四项（微信长按→提醒 同款）：1小时后/今晚21:00/明早9:00/明天此刻；21 点后无今晚项
  const noon = new Date(2026, 0, 15, 12, 0, 0, 0).getTime();
  const p1 = reminder.presetsOf(noon);
  ok("pr.presets", p1.length === 4 && p1[0].label === "1小时后" && p1[0].at === noon + 3600000 && p1[1].label === "今晚 21:00" && p1[1].at === new Date(2026, 0, 15, 21, 0, 0, 0).getTime() && p1[2].label === "明早 9:00" && p1[2].at === new Date(2026, 0, 16, 9, 0, 0, 0).getTime() && p1[3].label === "明天此刻" && p1[3].at === noon + 86400000);
  const late = new Date(2026, 0, 15, 22, 30, 0, 0).getTime();
  const p2 = reminder.presetsOf(late);
  ok("pr.presets-late", p2.length === 3 && p2[0].label === "1小时后" && p2[1].label === "明早 9:00" && p2[2].label === "明天此刻" && p2.every((p) => p.at > late));
  // 加账守卫：消息 ts/到点时刻/预览三项齐全才落账；id 按落账时刻生成
  const NOW = 1800000000000;
  const a1 = reminder.add([], { msgTs: 1, preview: "记得带伞", at: NOW + 3600000 }, NOW);
  ok("pr.add", a1.changed === true && a1.rec.id === "r" + NOW && a1.rec.msgTs === 1 && a1.rec.preview === "记得带伞" && a1.rec.at === NOW + 3600000 && a1.list.length === 1);
  ok("pr.add-guard", reminder.add([], { msgTs: 0, preview: "x", at: NOW + 1 }, NOW).changed === false && reminder.add([], { msgTs: 1, preview: "x", at: NOW }, NOW).changed === false && reminder.add([], { msgTs: 1, preview: "  ", at: NOW + 1 }, NOW).changed === false && reminder.add([], null, NOW).changed === false);
  // 上限 20 FIFO：第 21 条进来最早的一条被淘汰
  let capList = [];
  for (let i = 0; i < 21; i += 1) capList = reminder.add(capList, { msgTs: i + 1, preview: "p" + i, at: NOW + 3600000 + i }, NOW + i).list;
  ok("pr.cap", capList.length === 20 && capList[0].preview === "p1" && capList[19].preview === "p20");
  // 到点扫描：at<=now 全出（按 at 升序，先到先出），其余留账；空账零出
  const led = [
    { id: "r1", msgTs: 1, preview: "a", at: NOW + 5000 },
    { id: "r2", msgTs: 2, preview: "b", at: NOW - 1000 },
    { id: "r3", msgTs: 3, preview: "c", at: NOW - 9000 },
    { id: "r4", msgTs: 4, preview: "d", at: NOW - 1000 }
  ];
  const d1 = reminder.due(led, NOW);
  ok("pr.due", d1.fired.length === 3 && d1.fired[0].id === "r3" && d1.fired[1].id === "r2" && d1.fired[2].id === "r4" && d1.keep.length === 1 && d1.keep[0].id === "r1");
  ok("pr.due-empty", reminder.due([], NOW).fired.length === 0 && reminder.due(null, NOW).keep.length === 0);
  // wx 存档往返 + 非法归零
  const prevWx = global.wx;
  try {
    const storage = {};
    global.wx = { getStorageSync: (k) => storage[k], setStorageSync: (k, v) => { storage[k] = v; } };
    reminder.save([a1.rec]);
    ok("pr.wx", JSON.stringify(reminder.load()) === JSON.stringify([a1.rec]));
    storage[reminder.KEY] = "junk";
    ok("pr.wx-guard", JSON.stringify(reminder.load()) === "[]");
  } finally { global.wx = prevWx; }
  // chat 页接线：require/30s 步长+销毁收口/菜单两侧「提醒」/到点扫描落账/跳转按 ts 现解
  const chjs = require("fs").readFileSync("miniprogram/pages/chat/chat.js", "utf8");
  const chxml = require("fs").readFileSync("miniprogram/pages/chat/chat.wxml", "utf8");
  const chxss = require("fs").readFileSync("miniprogram/pages/chat/chat.wxss", "utf8");
  ok("pr.page", chjs.indexOf('require("../../utils/reminder")') >= 0 && chjs.indexOf("setInterval(() => this.refreshReminders(), REM_TICK_MS)") >= 0 && chjs.indexOf("clearInterval(this._remTimer)") >= 0 && chjs.indexOf("onRemind(m)") >= 0 && chjs.indexOf("reminder.presetsOf(Date.now())") >= 0 && chjs.indexOf("herpin.previewOf(m) || \"[消息]\"") >= 0 && chjs.indexOf("reminder.save(r.list)") >= 0 && chjs.indexOf("reminder.save(d.keep)") >= 0 && chjs.indexOf('concat(d.fired)') >= 0 && chjs.indexOf("到提醒时间了") >= 0 && chjs.indexOf("findIndex((x) => x.ts === ts)") >= 0 && (chjs.match(/items\.push\("提醒"\)/g) || []).length === 2);
  ok("pr.wxml", chxml.indexOf("item.kind === 'rem'") >= 0 && chxml.indexOf('bindtap="onRemJump"') >= 0 && chxml.indexOf("⏰ 提醒：") >= 0 && chxss.indexOf(".rem-line") >= 0 && chxss.indexOf("var(--wx-fg-weak)") >= 0);
});
// ---- v1.418.0 强提醒（utils/strong 资料页开关→3h 窗内她首条全屏浮层）----
asyncTests.push(async function testStrong() {
  const strong = require("../miniprogram/utils/strong");
  ok("stg.export", strong.KEY === "aigf_strong_remind" && strong.ARM_MS === 3 * 3600 * 1000 && typeof strong.load === "function" && typeof strong.arm === "function" && typeof strong.disarm === "function" && typeof strong.isArmed === "function" && typeof strong.consume === "function");
  const NOW = 1800000000000;
  // 窗门两端：武装后窗内有效；on=0/at=0/超 3h 整点全失效（isArmed 纯按窗判，旧账留着无害下次 arm 刷新时刻）
  ok("stg.window", strong.isArmed({ on: 1, at: NOW - 3 * 3600e3 + 1 }, NOW) === true
    && strong.isArmed({ on: 1, at: NOW - 3 * 3600e3 }, NOW) === false
    && strong.isArmed({ on: 1, at: NOW - 1 }, NOW) === true
    && strong.isArmed({ on: 0, at: NOW - 1 }, NOW) === false
    && strong.isArmed({ on: 1, at: 0 }, NOW) === false
    && strong.isArmed(null, NOW) === false);
  // wx 存档往返 + 非法归零（on===1 归一，at 非正数归 0；垃圾账静默清零）
  const prevWx = global.wx;
  try {
    const storage = {};
    global.wx = { getStorageSync: (k) => storage[k], setStorageSync: (k, v) => { storage[k] = v; } };
    strong.arm(NOW);
    ok("stg.wx", JSON.stringify(strong.load()) === JSON.stringify({ on: 1, at: NOW }));
    strong.disarm();
    ok("stg.wx-disarm", JSON.stringify(strong.load()) === JSON.stringify({ on: 0, at: 0 }));
    storage[strong.KEY] = "junk";
    ok("stg.wx-guard", JSON.stringify(strong.load()) === JSON.stringify({ on: 0, at: 0 }));
    // consume：武装→放行一次并自动关（微信提醒一次后自动关闭）；未武装→null 零写入
    strong.arm(NOW);
    const c1 = strong.consume(NOW);
    ok("stg.consume", c1 && c1.on === 1 && c1.at === NOW && strong.load().on === 0 && strong.consume(NOW) === null);
    storage[strong.KEY] = { on: 0, at: NOW };
    ok("stg.consume-idle", strong.consume(NOW) === null && JSON.stringify(strong.load()) === JSON.stringify({ on: 0, at: NOW }));
  } finally { global.wx = prevWx; }
  // profile 页接线：开关 cell（聊天详情同位）onShow 按窗刷新 + 点行翻转
  const pjs = require("fs").readFileSync("miniprogram/pages/profile/profile.js", "utf8");
  const pxml = require("fs").readFileSync("miniprogram/pages/profile/profile.wxml", "utf8");
  ok("stg.profile", pjs.indexOf('require("../../utils/strong")') >= 0 && pjs.indexOf("strongOn: false") >= 0 && pjs.indexOf("strong.isArmed(strong.load(), Date.now())") >= 0 && /onStrongToggle\(\) \{\n    if \(strong\.isArmed\(strong\.load\(\), Date\.now\(\)\)\) \{\n      strong\.disarm\(\);\n      this\.setData\(\{ strongOn: false \}\);\n    \} else \{\n      strong\.arm\(Date\.now\(\)\);\n      this\.setData\(\{ strongOn: true \}\);\n    \}/.test(pjs), "profile 页接线：onShow 每次进页按窗刷新（超 3h 自动失效），toggle 翻转 武装→拆/拆→武装（isArmed 现判不落额外态）");
  ok("stg.profile-wxml", pxml.indexOf('bindtap="onStrongToggle"') >= 0 && pxml.indexOf(">强提醒</text>") >= 0 && pxml.indexOf('strongOn ? "已开启 · 3小时内她的第一条消息全屏提醒" : "关"') >= 0 && (pxml.match(/class="chevron"[^>]*onStrongToggle/) === null), "开关 cell：label 强提醒+value 二态文案（开启时说清行为），无 chevron（开关不是跳转）");
  // chat 页接线：require/页面态/onStrongDismiss/回复落定 consume+振动+previewOf 共用口径
  const cjs = require("fs").readFileSync("miniprogram/pages/chat/chat.js", "utf8");
  const cxml = require("fs").readFileSync("miniprogram/pages/chat/chat.wxml", "utf8");
  const cxss = require("fs").readFileSync("miniprogram/pages/chat/chat.wxss", "utf8");
  ok("stg.chat", cjs.indexOf('const strong = require("../../utils/strong");') >= 0 && cjs.indexOf("strongAlert: null,") >= 0 && /onStrongDismiss\(\) \{\n    this\.setData\(\{ strongAlert: null \}\);\n  \}/.test(cjs) && ( /const sr = strong\.consume\(Date\.now\(\)\);\n        if \(sr\) \{\n          const last = this\.messages\[this\.messages\.length - 1\];\n          this\.setData\(\{ strongAlert: \{ preview: last \? \(herpin\.previewOf\(last\) \|\| "\[消息\]"\) : "\[消息\]" \} \}\);\n          wx\.vibrateLong\(\);\n        \}/.test(cjs) || (cjs.indexOf("chatSession.settleReply") >= 0 && cjs.indexOf("afterReply: () =>") >= 0 && cjs.indexOf("strong.consume(Date.now())") >= 0)), "chat 页接线：require+页面态 strongAlert+点任意处收起（consume 已自动关开关，收起只清页面态）+她这轮回复落定 consume（!failed 才判，同落账收口）触发浮层+振动，预览共用 previewOf 口径（家族卡/正文都接得住）");
  ok("stg.wxml", cxml.indexOf('wx:if="{{strongAlert}}"') >= 0 && cxml.indexOf('class="rp-mask sr-mask" bindtap="onStrongDismiss"') >= 0 && cxml.indexOf(">强提醒</view>") >= 0 && cxml.indexOf('class="sr-name">{{personaName}}</view>') >= 0 && cxml.indexOf("点任意处关闭 · 提醒一次后自动关闭") >= 0, "浮层 wxml：rp-mask 底座点任意处收起+白卡四件套（橙「强提醒」标/她的名字/消息预览/豁免灰字——个人小程序拿不到系统级全屏通知，应用内浮层收窄写死源码）");
  ok("stg.wxss", cxss.indexOf(".sr-card") >= 0 && cxss.indexOf(".sr-tag") >= 0 && cxss.indexOf(".sr-name") >= 0 && cxss.indexOf(".sr-line") >= 0 && cxss.indexOf(".sr-hint") >= 0 && cxss.indexOf("background: #fa9d3b;") >= 0, "浮层 wxss：白卡居中+橙色强提醒标（微信强提醒弹屏同色族），弱灰 hint 收口");
});
// ---- v1.416.0 她转发链接卡（utils/herlink 微信文章链接卡 到点前落卡）----
asyncTests.push(async function testHerlink() {
  const herlink = require("../miniprogram/utils/herlink");
  ok("lk.export", typeof herlink.decide === "function" && herlink.COOLDOWN_MS === 48 * 3600 * 1000 && herlink.MIN_ROUNDS === 6 && herlink.CHANCE.flat === 0.03 && herlink.CHANCE.low === 0.02 && herlink.CHANCE.upset === 0 && herlink.CHANCE.good === 0.06 && herlink.CHANCE.happy === 0.09 && herlink.HIT_BOOST === 2 && Array.isArray(herlink.LINKS) && herlink.LINKS.length === 6 && herlink.LINKS.every((l) => l.title && l.from) && typeof herlink.NOTE === "string");
  // 门控：轮数不足不转；48h 冷却内不转；upset 恒 0（气头上转文章像在阴阳怪气）
  const NOW = 1800000000000;
  ok("lk.gates", herlink.decide({ tier: "good", rand: 0.01, pick: 0, lastAt: 0, rounds: 5, content: "", now: NOW }) === null && herlink.decide({ tier: "good", rand: 0.01, pick: 0, lastAt: NOW - 47 * 3600e3, rounds: 10, content: "", now: NOW }) === null && herlink.decide({ tier: "good", rand: 0.01, pick: 0, lastAt: NOW - 48 * 3600e3, rounds: 10, content: "", now: NOW }) !== null && herlink.decide({ tier: "upset", rand: 0.0001, pick: 0, lastAt: 0, rounds: 10, content: "文章", now: NOW }) === null);
  // 概率档位：good 0.06 没语境 rand=0.06 不转（rand>=chance 拒）；upset 语境翻倍也是 0
  ok("lk.chance", herlink.decide({ tier: "good", rand: 0.06, pick: 0, lastAt: 0, rounds: 10, content: "", now: NOW }) === null && herlink.decide({ tier: "good", rand: 0.0599, pick: 0, lastAt: 0, rounds: 10, content: "", now: NOW }) !== null);
  // 语境双轨：他聊到文章/教程，good 0.06→0.12，rand=0.06 从不中变中
  ok("lk.hit-boost", herlink.decide({ tier: "good", rand: 0.06, pick: 0, lastAt: 0, rounds: 10, content: "", now: NOW }) === null && herlink.decide({ tier: "good", rand: 0.06, pick: 0, lastAt: 0, rounds: 10, content: "有没有好的构图教程", now: NOW }) !== null);
  // 出票：pick 定值选词表（0→首条，0.999→末条），text/note 带标题与来源插值
  const r0 = herlink.decide({ tier: "good", rand: 0.01, pick: 0, lastAt: 0, rounds: 10, content: "", now: NOW });
  const r9 = herlink.decide({ tier: "good", rand: 0.01, pick: 0.999, lastAt: 0, rounds: 10, content: "", now: NOW });
  ok("lk.out", r0.link.title === herlink.LINKS[0].title && r0.link.from === herlink.LINKS[0].from && r0.at === NOW && r0.text === "[链接] " + r0.link.title && r0.note.indexOf("「" + r0.link.title + "」") >= 0 && r0.note.indexOf(r0.link.from) >= 0 && r9.link.title === herlink.LINKS[5].title);
  // wx 存档往返 + 非法归零
  const prevWx = global.wx;
  try {
    const storage = {};
    global.wx = { getStorageSync: (k) => storage[k], setStorageSync: (k, v) => { storage[k] = v; } };
    store.saveHerlinkAt(NOW);
    ok("lk.wx", store.loadHerlinkAt() === NOW);
    storage["aigf_chat_herlink"] = "junk"; // 冷却账键名写死在 store.js，smoke 直接打这个键
    ok("lk.wx-guard", store.loadHerlinkAt() === 0 && store.saveHerlinkAt(0) === undefined && store.loadHerlinkAt() === 0);
  } finally { global.wx = prevWx; }
  // chatFlow 接线：require + maybeHerLink 导出且透传 rand/pick/lastAt/rounds/content。
  // tier 是编排层从 mood.loadMood 现读的（不走入参）——先在全局账上钉死 good 档跑完还原，
  // 免得上游用例留下的情绪档串进这条断言变成掷骰子（此前 lk.chatflow 时绿时红就是这个坑）
  const cf = require("../miniprogram/utils/chatFlow");
  const prevMood = storage["aigf_mood"];
  storage["aigf_mood"] = { valence: 0.2, energy: 0.6, closeness: 0, updatedAt: NOW, events: [], tier: -1 };
  ok("lk.chatflow", typeof cf.maybeHerLink === "function" && cf.maybeHerLink({ tier: "good", rand: 0.05, pick: 0.2, lastAt: 0, now: NOW, rounds: 10, content: "" }) !== null && cf.maybeHerLink({ rand: 0.99, pick: 0.2, lastAt: 0, now: NOW, rounds: 10, content: "" }) === null);
  storage["aigf_mood"] = prevMood;
  // chat 页接线：落卡块（maybeHerLink/loadHerlinkAt/saveHerlinkAt/link+text 入账）+ familyRound/extra 双路收口 + 浮层 handler
  const chjs = require("fs").readFileSync("miniprogram/pages/chat/chat.js", "utf8");
  const chxml = require("fs").readFileSync("miniprogram/pages/chat/chat.wxml", "utf8");
  const chxss = require("fs").readFileSync("miniprogram/pages/chat/chat.wxss", "utf8");
  ok("lk.page", chjs.indexOf("chatFlow.maybeHerLink(") >= 0 && chjs.indexOf("store.loadHerlinkAt()") >= 0 && chjs.indexOf("store.saveHerlinkAt(lk.at)") >= 0 && chjs.indexOf("link: lk.link") >= 0 && chjs.indexOf("content: lk.text") >= 0 && chjs.indexOf("paySys || fileSys || linkSys") >= 0 && chjs.indexOf("fileSys + linkSys + (myStatus") >= 0 && chjs.indexOf("onLinkTap(e)") >= 0 && chjs.indexOf("openLinkCard: { title: m.link.title") >= 0 && chjs.indexOf("openLinkCard: null") >= 0);
  ok("lk.wxml", chxml.indexOf("item.msg.link && !item.msg.recalled") >= 0 && chxml.indexOf('bindtap="onLinkTap"') >= 0 && chxml.indexOf("!item.msg.link}}") >= 0 && chxml.indexOf("openLinkCard") >= 0 && chxml.indexOf("个人小程序无法打开外部链接") >= 0 && chxss.indexOf(".link-card") >= 0 && chxss.indexOf(".link-title") >= 0 && chxss.indexOf(".lk-ov-note") >= 0);
});

// ---- v1.419.0 钱包·零钱（utils/wallet 三账本汇总 + wallet 页只读展示）----
asyncTests.push(async function testWallet() {
  const wallet = require("../miniprogram/utils/wallet");
  ok("wl.export", typeof wallet.pick === "function" && typeof wallet.rows === "function" && typeof wallet.summarize === "function" && typeof wallet.fmtDate === "function");
  // 金额守卫：正数两位小数收口，非法归零（0/负/NaN/非数不进账——零钱明细没有 0 元一笔）
  ok("wl.pick", wallet.pick(88.885) === 88.89 && wallet.pick(0) === 0 && wallet.pick(-5) === 0 && wallet.pick("x") === 0 && wallet.pick(NaN) === 0 && wallet.pick(10) === 10);
  // 三账本流水：red/transfer（role user）=我的支出，pay（role ai）=她的支出=我的收入；
  // role 串位不收（ai 带 red / user 带 pay 都跳过），0 元不进账；pay got-only（v1.421.0——
  // sent 未收不计收入，同红包口径）；ts 倒序最新在上（微信明细同款）
  const T0 = new Date(2026, 10, 27, 20, 0).getTime();
  const msgs = [
    { id: "a", role: "user", red: { amount: 8.88, note: "晚安", state: "sent" }, ts: T0 },
    { id: "b", role: "ai", pay: { amount: 52.00, note: "给你加鸡腿", state: "got" }, ts: T0 + 60000 },
    { id: "c", role: "user", transfer: { amount: 88, note: "请你吃火锅", state: "sent" }, ts: T0 + 120000 },
    { id: "d", role: "ai", red: { amount: 66, note: "串位不收", state: "sent" }, ts: T0 + 130000 },
    { id: "e", role: "user", pay: { amount: 77, note: "串位不收", state: "sent" }, ts: T0 + 140000 },
    { id: "f", role: "user", transfer: { amount: 0, note: "零元不进", state: "sent" }, ts: T0 + 150000 },
    { id: "g", role: "ai", pay: { amount: 9.99, note: "未收不计", state: "sent" }, ts: T0 + 160000 }
  ];
  const rs = wallet.rows(msgs);
  ok("wl.rows", rs.length === 3 && rs[0].key === "tc" && rs[0].kind === "out" && rs[0].title === "转账" && rs[0].note === "请你吃火锅" && rs[1].key === "pb" && rs[1].kind === "in" && rs[1].title === "小雅的转账" && rs[2].key === "ra" && rs[2].kind === "out" && rs[2].title === "红包" && rs.every((r, i) => i === 0 || rs[i - 1].ts >= r.ts));
  ok("wl.rows-empty", wallet.rows([]).length === 0 && wallet.rows(null).length === 0);
  // 汇总：收入 52 - 支出 8.88+88 = -44.88（负余额照实显示，模拟账允许透支）；收支分开计；
  // g（sent 未收）不计收入——pay got-only 与红包同口径
  const sm = wallet.summarize(msgs);
  ok("wl.summarize", sm.balance === -44.88 && sm.income === 52 && sm.spend === 96.88 && sm.rows.length === 3);
  // 日期行「11月27日 20:01」（微信明细同款格式）；非法 ts 空串
  ok("wl.fmt", wallet.fmtDate(T0 + 60000) === "11月27日 20:01" && wallet.fmtDate(NaN) === "");
  // wallet 页四件套：读账汇总+金额符号拼接；头部余额大数+明细行+空态+豁免说明；主题变量底座
  const wjs = require("fs").readFileSync("miniprogram/pages/wallet/wallet.js", "utf8");
  const wxml = require("fs").readFileSync("miniprogram/pages/wallet/wallet.wxml", "utf8");
  const wxss = require("fs").readFileSync("miniprogram/pages/wallet/wallet.wxss", "utf8");
  const wjson = require("fs").readFileSync("miniprogram/pages/wallet/wallet.json", "utf8");
  ok("wl.page", wjs.indexOf("wallet.summarize(store.loadHistory()") >= 0 && wjs.indexOf('(r.kind === "in" ? "+" : "-")') >= 0 && wxml.indexOf("零钱余额") >= 0 && wxml.indexOf("零钱明细") >= 0 && wxml.indexOf("暂无零钱明细") >= 0 && wxml.indexOf("不动真钱") >= 0 && wjson.indexOf("零钱") >= 0 && wxss.indexOf(".row-amount.in") >= 0 && wxss.indexOf("#07c160") >= 0);
  // 入口接线：settings 按钮流挂钱包（goSport 同款）+ app.json 注册
  const cjs2 = require("fs").readFileSync("miniprogram/pages/settings/settings.js", "utf8");
  const swxml2 = require("fs").readFileSync("miniprogram/pages/settings/settings.wxml", "utf8");
  const awxml2 = require("fs").readFileSync("miniprogram/app.json", "utf8");
  ok("wl.wire", cjs2.indexOf("goWallet") >= 0 && swxml2.indexOf('bindtap="goWallet"') >= 0 && swxml2.indexOf(">钱包<") >= 0 && awxml2.indexOf("pages/wallet/wallet") >= 0);
});

// ---- v1.420.0 红包过期退回（utils/redexp 24h 未领取自动退回 + wallet 过期对齐）----
asyncTests.push(async function testRedExpire() {
  const redexp = require("../miniprogram/utils/redexp");
  const H = 3600e3;
  ok("rx.export", typeof redexp.scan === "function" && redexp.EXPIRE_MS === 24 * H);
  const T0 = new Date(2026, 10, 27, 20, 0).getTime();
  const now = T0 + 25 * H;
  const msgs = [
    { id: "a", role: "user", red: { amount: 8.88, note: "超窗该翻", state: "sent" }, ts: T0 }, // 25h 前：过期
    { id: "b", role: "ai", red: { amount: 66, note: "窗内不动", state: "sent" }, ts: T0 + 23 * H }, // 2h 前：未过期
    { id: "c", role: "user", red: { amount: 10, note: "已领不翻", state: "got" }, ts: T0 }, // 已领：不翻
    { id: "d", role: "ai", red: { amount: 20, note: "已退不翻", state: "expired" }, ts: T0 }, // 已退：不翻
    { id: "e", role: "user", red: { amount: 30, note: "撤回不翻", state: "sent" }, ts: T0, recalled: true }, // 撤回即不存在
    { id: "f", role: "user", content: "没有红包", ts: T0 } // 无 red：不翻
  ];
  const hits = redexp.scan(msgs, now);
  ok("rx.scan", hits.length === 1 && hits[0].id === "a");
  ok("rx.scan-window", redexp.scan([{ id: "x", red: { amount: 1, state: "sent" }, ts: now - 24 * H }], now).length === 1 && redexp.scan([{ id: "y", red: { amount: 1, state: "sent" }, ts: now - 24 * H + 1 }], now).length === 0); // 24h 整点翻，差 1ms 不翻
  ok("rx.scan-empty", redexp.scan([], now).length === 0 && redexp.scan(null, now).length === 0 && redexp.scan(undefined, now).length === 0);
  // wallet 过期/退还对齐（v1.421.0 转账同款）：我发的 expired 零支出；她发的只有 got 计
  // 收入（sent/expired/returned 都不计）；我转出的 expired 零支出；她转来的 returned（我退还）
  // 零收入。sent 口径不变（发出即计支出）。四路齐跑：user red out + user transfer out + ai red in + ai pay in
  const wallet = require("../miniprogram/utils/wallet");
  const msgs2 = [
    { id: "a", role: "user", red: { amount: 8.88, note: "退回不计", state: "expired" }, ts: T0 },
    { id: "b", role: "user", red: { amount: 6.66, note: "发出即计", state: "sent" }, ts: T0 + H },
    { id: "c", role: "ai", red: { amount: 52, note: "我领了", state: "got" }, ts: T0 + 2 * H },
    { id: "d", role: "ai", red: { amount: 77, note: "没领不计", state: "sent" }, ts: T0 + 3 * H },
    { id: "e", role: "ai", red: { amount: 88, note: "退回不计", state: "expired" }, ts: T0 + 4 * H },
    { id: "f", role: "user", transfer: { amount: 20, note: "转账照计", state: "sent" }, ts: T0 + 5 * H },
    { id: "g", role: "ai", pay: { amount: 33, note: "她转我收了", state: "got" }, ts: T0 + 6 * H },
    { id: "h", role: "user", transfer: { amount: 15, note: "转账过期不计", state: "expired" }, ts: T0 + 7 * H },
    { id: "i", role: "ai", pay: { amount: 25, note: "退还了不计", state: "returned" }, ts: T0 + 8 * H }
  ];
  const rs = wallet.rows(msgs2);
  ok("rx.wallet", rs.length === 4 && rs[0].key === "pg" && rs[0].kind === "in" && rs[1].key === "tf" && rs[1].kind === "out" && rs[2].key === "rc" && rs[2].kind === "in" && rs[2].title === "红包" && rs[3].key === "rb" && rs[3].kind === "out");
  const sm = wallet.summarize(msgs2);
  ok("rx.wallet-sum", sm.income === 85 && sm.spend === 26.66 && sm.balance === 58.34); // 收 52+33=85，支 6.66+20=26.66，expired/未领/退还全不计（h/i 被排除数字不变即证明）
  // chat 页接线：sweepExpired 收口 onLoad（silent 装配）/onShow（补扫微更新）+ 浮层三态文案
  const cjs = require("fs").readFileSync("miniprogram/pages/chat/chat.js", "utf8");
  const cwxml = require("fs").readFileSync("miniprogram/pages/chat/chat.wxml", "utf8");
  ok("rx.chat-wire", cjs.indexOf('require("../../utils/redexp")') >= 0 && cjs.indexOf("sweepExpired(history, true)") >= 0 && cjs.indexOf("this.sweepExpired(this.messages || [])") >= 0 && cjs.indexOf('msg[h.field].state = "expired"') >= 0);
  ok("rx.chat-overlay", cjs.indexOf("已过期 · 金额已退回") >= 0);
  ok("rx.chat-wxml", (cwxml.match(/state === 'expired' \? "已过期" : "待领取"/g) || []).length === 2); // 两侧状态字都三态
  // wallet.js 注释钉住 v1.420/v1.421 口径（got 才计 + expired/returned/transfer expired 跳过）
  const wjs = require("fs").readFileSync("miniprogram/utils/wallet.js", "utf8");
  ok("rx.wallet-note", wjs.indexOf('m.red.state === "expired"') >= 0 && wjs.indexOf('m.red.state !== "got"') >= 0 && wjs.indexOf('m.transfer.state === "expired"') >= 0 && wjs.indexOf('m.pay.state !== "got"') >= 0);
});

// ---- v1.421.0 转账退还与过期（redexp 收口转账 + 长按退还 + 账本三态对齐）----
asyncTests.push(async function testPayReturn() {
  const redexp = require("../miniprogram/utils/redexp");
  const H = 3600e3;
  const T0 = new Date(2026, 10, 27, 20, 0).getTime();
  const now = T0 + 25 * H;
  // scan 覆盖转账两侧：pay（她转来的）超窗翻 field="pay"，transfer（我转出的）超窗翻
  // field="transfer"；got/expired/returned/撤回/无卡全不翻（与红包同规则，role 不参与判定）
  const txmsgs = [
    { id: "a", role: "ai", pay: { amount: 52, note: "超窗该翻", state: "sent" }, ts: T0 },
    { id: "b", role: "user", transfer: { amount: 88, note: "超窗该翻", state: "sent" }, ts: T0 },
    { id: "c", role: "ai", pay: { amount: 1, note: "已收不翻", state: "got" }, ts: T0 },
    { id: "d", role: "user", transfer: { amount: 1, note: "已退不翻", state: "expired" }, ts: T0 },
    { id: "e", role: "ai", pay: { amount: 1, note: "退过不翻", state: "returned" }, ts: T0 },
    { id: "f", role: "ai", pay: { amount: 1, note: "撤回不翻", state: "sent" }, ts: T0, recalled: true },
    { id: "g", role: "user", content: "没有转账", ts: T0 }
  ];
  const hits = redexp.scan(txmsgs, now);
  ok("py.scan", hits.length === 2 && hits.some((h) => h.id === "a" && h.field === "pay") && hits.some((h) => h.id === "b" && h.field === "transfer"));
  ok("py.scan-window", redexp.scan([{ id: "x", pay: { amount: 1, state: "sent" }, ts: now - 24 * H }], now).length === 1 && redexp.scan([{ id: "y", transfer: { amount: 1, state: "sent" }, ts: now - 24 * H + 1 }], now).length === 0); // 24h 整点翻，差 1ms 不翻
  // chat 页接线：长按菜单「退还转账」→onPayReturn 确认后翻 returned+轻锚并进 extra 用后即清
  const cjs = require("fs").readFileSync("miniprogram/pages/chat/chat.js", "utf8");
  ok("py.chat-wire", cjs.indexOf('if (m.pay && m.pay.state === "sent") items.push("退还转账");') >= 0 && cjs.indexOf('pick === "退还转账") this.onPayReturn(m);') >= 0 && cjs.indexOf("onPayReturn(m)") >= 0 && cjs.indexOf('m.pay.state = "returned";') >= 0 && cjs.indexOf("确定退还 ¥") >= 0 && cjs.indexOf("已退还 ¥") >= 0 && cjs.indexOf("(this._payReturn || \"\")") >= 0 && cjs.indexOf('this._payReturn = "";') >= 0 && cjs.indexOf("【他退还了你的转账】") >= 0, "退还接线：长按她转账卡出「退还转账」项（sent-only）→onPayReturn 弹确认→翻 state=returned 落库+微更新+toast；_payReturn 轻锚（她收到退还通知会愣一下/嘴硬，不追问到底）并进 extra 用后即清，同 _patPending 管道；过期是自动收尾她无感，退还是当面拒收她要知道——两路分开");
  // wxml：她侧转账卡四态（已收钱/已过期/已退还/收钱）
  const cwxml = require("fs").readFileSync("miniprogram/pages/chat/chat.wxml", "utf8");
  ok("py.chat-wxml", cwxml.indexOf('item.msg.pay.state === \'expired\' ? "已过期" : item.msg.pay.state === \'returned\' ? "已退还" : "收钱"') >= 0, "她侧转账卡状态字四态：已收钱/已过期（24h 未收钱退回她）/已退还（长按退还）/收钱——微信转账详情收钱/立即退还两钮同构，点卡直收保 v1.271 手感退还走长按菜单");
});

// 微信模块系统不做 Node 式 index.js 目录解析（v1.426.1 白屏实修）：目录 require 在
// Node/smoke 全绿，真机/IDE 编译期 module 'domain/memory.js' is not defined → 首页
// Page() 注册失败 → 整页白屏（chat-page/巡访的 evaluate 注入全被 catch 吞了，假绿放过）。
// 全仓扫描钉死：relative require 不带扩展名时必须落到文件，落目录一律抓出来。
{
  const fsMod = require("fs");
  const pathMod = require("path");
  const extRe = /\.(js|json|wxs)$/;
  // 先剥注释再扫：注释常引用「反例」require 路径（如 chatFlow v1.426.1 白屏注释原样写出坏写法），
  // 注释里的字面量不该触发断言。行注释按引号状态截断，避免把字符串里的 "https://" 当注释。
  const stripLineComment = (line) => {
    let q = null;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (q) {
        if (ch === "\\") { i += 1; continue; }
        if (ch === q) q = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") { q = ch; continue; }
      if (ch === "/" && line[i + 1] === "/") return line.slice(0, i);
    }
    return line;
  };
  const stripComments = (src) =>
    src.replace(/\/\*[\s\S]*?\*\//g, " ").split("\n").map(stripLineComment).join("\n");
  const bad = [];
  const walk = (dir) => {
    for (const f of fsMod.readdirSync(dir)) {
      const p = dir + "/" + f;
      if (fsMod.statSync(p).isDirectory()) walk(p);
      else if (/\.js$/.test(f)) {
        const src = stripComments(fsMod.readFileSync(p, "utf8"));
        const re = /require\((["'])([^"']+)\1\)/g;
        let m;
        while ((m = re.exec(src))) {
          const t = m[2];
          if (!t.startsWith(".") || extRe.test(t)) continue;
          const resolved = pathMod.resolve(dir, t);
          if (fsMod.existsSync(resolved) && fsMod.statSync(resolved).isDirectory()) {
            bad.push(p.replace(/\\/g, "/") + " -> " + t);
          }
        }
      }
    }
  };
  walk("miniprogram");
  ok("rq.dir-require-none", bad.length === 0, "relative require 不得指向目录——微信无 index.js 目录解析，Node 能过但真机/IDE 编译期 module not defined 白屏。当前违例：" + (bad.join(", ") || "无"));
}

(async () => {
  // 串行跑惰性 thunk（push 的是函数本体，调用才启动）：
  // v1.2.7 修「收尾丢断言」；v1.3.0 起改串行——原来 push 已启动的 IIFE，同步段立刻执行，
  // 多套都装自己的 wx.request 会互踩（trending 在 push 时就覆掉 LLM 精评套件的 mock）。
  for (const t of asyncTests) await t();
  console.log(`\nsmoke: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})();
