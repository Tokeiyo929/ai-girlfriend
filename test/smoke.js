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
    mkdir: ({ complete }) => { if (complete) complete(); }, // 同步直通：v1.681.0 momentsMine 拷图/视频先 ensureDir（chat-page/voice-flow 同款桩口径）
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

asyncTests.push(async function testBridgeResponses() {
  const ai = require("../miniprogram/utils/ai");
  const pending = [];
  const events = [];
  const previous = wx.request;
  wx.request = (options) => {
    const request = {
      options,
      onChunkReceived(fn) { this.chunk = (data) => fn({ data }); },
      abort() { options.fail({ errMsg: "abort" }); }
    };
    pending.push(request);
    return request;
  };
  const settings = { apiBase: "http://b/chat", chatV2: "http://b/chatv2", think: true, bridgePin: "p" };
  const start = (content = "嗨") => ai.chatStream({
    settings,
    ingredients: { core: "", softs: [], messages: [{ role: "user", content }] },
    onDelta: (_, text) => events.push(["delta", text]),
    onThink: (_, text) => events.push(["think", text]),
    onFinish: (text) => events.push(["finish", text]),
    onError: (...args) => events.push(["error", ...args])
  });
  try {
    start();
    pending[0].options.success({ statusCode: 401 });
    eq("ai.reject-http", events.splice(0), [["error", "聊天接口鉴权失败", "", false]]);
    eq("ai.reject-no-fallback", pending.length, 1);

    start();
    pending[1].options.success({ statusCode: 200, data: "" });
    eq("ai.empty-fallback", [pending[2].options.data.model, pending[2].options.timeout, pending[2].options.data.stream],
      ["deepseek-reasoner", 300000, false]);
    pending[2].options.success({ statusCode: 200, data: { choices: [{ message: { content: "回复", reasoning_content: "思路" } }] } });
    eq("ai.empty-then-whole", events.splice(0), [["think", "思路"], ["delta", "回复"], ["finish", "回复"]]);

    const partial = start();
    pending[3].chunk('data: {"choices":[{"delta":{"reasoning_content":"先想一想"}}]}\n\n');
    pending[3].chunk('data: {"choices":[{"delta":{"content":"片段"}}]}\n\n');
    partial.abort();
    eq("ai.stop-keeps-partial", events.splice(0), [["think", "先想一想"], ["delta", "片段"], ["finish", "片段"]]);

    start();
    pending[4].chunk('data: {"choices":[{"delta":{"content":"片段"}}]}\n\n');
    pending[4].chunk('data: {"error":{"message":"upstream"}}\n\n');
    eq("ai.partial-no-retry", events.splice(0), [["delta", "片段"], ["error", "模型生成中断", "片段", false]]);
    eq("ai.partial-no-fallback", pending.length, 5);

    const translation = ai.translateText(settings, "hello");
    pending[5].options.success({ statusCode: 200, data: { choices: [{ message: { content: " 你好 " } }] } });
    eq("ai.translate", await translation, "你好");
    const error = ai.complete(settings, { messages: [] });
    pending[6].options.success({ statusCode: 503, data: { choices: [{ message: { content: "错误体" } }] } });
    eq("ai.complete-http-failed", await error, null);
    const noText = ai.transcribeImage(settings, { base64: "AA==", mime: "image/png" });
    pending[7].options.success({ statusCode: 200, data: { choices: [{ message: { content: "无字。" } }] } });
    eq("ai.ocr-mime", pending[7].options.data.messages[0].content[1].image_url.url, "data:image/png;base64,AA==");
    eq("ai.ocr-empty", await noText, "");

    start([{ type: "text", text: "这张照片" }, { type: "image_url", image_url: { url: "data:bad" } }]);
    pending[8].options.success({ statusCode: 400 });
    eq("ai.bad-photo-retries-as-text", pending[9].options.data.ingredients.messages[0].content,
      "这张照片\n[图片无法读取，请按文字回复]");
    pending[9].options.success({ statusCode: 200, data: { choices: [{ message: { content: "可以继续聊天" } }] } });
    eq("ai.bad-photo-fallback", events, [["delta", "可以继续聊天"], ["finish", "可以继续聊天"]]);
  } finally {
    if (previous) wx.request = previous;
    else delete wx.request;
  }
});

// v1.583.0 流式死链看门狗（开源 SSE idle-timeout 同构）：success/fail 双不回调的死链三态
// 收尾——首块未到判死转整段兜底、有增量保留已生成落失败气泡不重发、健康流踢不被误杀
asyncTests.push(async function testStreamWatchdog() {
  const { chatStream } = require("../miniprogram/utils/ai");
  const requests = [];
  const events = [];
  const previousRequest = wx.request;
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  wx.request = (options) => {
    const task = {
      aborted: false,
      onChunkReceived(cb) { this._chunkCb = cb; },
      abort() { this.aborted = true; } // 死链 mock：success/fail 永不回调，abort 只置位
    };
    requests.push({ options, task });
    return task;
  };
  try {
    const start = () => chatStream({
      settings: { chatV2: "http://b/chatv2", bridgePin: "p", model: "deepseek-chat", sysBudget: 9000, temperature: 0.8, effort: "high" },
      ingredients: { core: "人设", softs: [], messages: [{ role: "user", content: "嗨" }] },
      watchdogMs: 25,
      onDelta: () => events.push("delta"), onFinish: () => events.push("finish"),
      onError: (reason) => events.push("error:" + reason)
    });
    // 场景一：首块未到死链 → 看门狗判死（死链任务 abort）→ 整段兜底重发 → success 收尾
    start();
    for (let i = 0; i < 40 && requests.length < 2; i += 1) await sleep(5); // 等判死转兜底（≈25ms）
    eq("ai.watchdog-fallback-req", requests.length, 2);
    eq("ai.watchdog-fallback-dead-aborted", requests[0].task.aborted, true);
    requests[1].options.success({ data: { choices: [{ message: { content: "整段回复" } }] } }); // 赶在兜底段看门狗（再 25ms）前收尾
    eq("ai.watchdog-fallback-events", events, ["delta", "finish"]);
    // 场景二：收到增量后断流 → 保留已生成部分落失败气泡，gotAny 路径不重发零新请求
    events.length = 0;
    start();
    requests[2].task._chunkCb({ data: 'data: {"choices":[{"delta":{"content":"她"}}]}\n\n' });
    await sleep(80);
    eq("ai.watchdog-partial-events", events, ["delta", "error:聊天请求超时"]);
    eq("ai.watchdog-partial-no-refetch", requests.length, 3);
    // 场景三：健康流增量连续 + 正常收尾 → 看门狗被踢不误杀，收尾后零残留零新请求
    events.length = 0;
    start();
    requests[3].task._chunkCb({ data: 'data: {"choices":[{"delta":{"content":"早"}}]}\n\n' });
    await sleep(10);
    requests[3].task._chunkCb({ data: 'data: {"choices":[{"delta":{"content":"上好"}}]}\n\n' });
    requests[3].options.success({});
    eq("ai.watchdog-healthy-events", events, ["delta", "delta", "finish"]);
    await sleep(80); // 若未清会再触发——零残留断言
    eq("ai.watchdog-healthy-stable", events, ["delta", "delta", "finish"]);
  } finally {
    if (previousRequest) wx.request = previousRequest;
    else delete wx.request;
  }
});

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

// ---- 2d''. consolidateRound 占位不冒充可结算文本（v1.574.0）：精评/提炼只对真文字，
// 裸占位（[语音]/[表情]/[视频] 标签独占）不冒充可结算文本、不错跳真文字
asyncTests.push(async function testConsolidatePlaceholder() {
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const settingsPh = { apiBase: "https://x", bridgePin: "k", model: "m" };
  const nowPh = Date.now();
  const rawPh = [];
  wx.request = (opts) => rawPh.push(opts);
  const histPh = [
    { role: "user", content: "我跟你说个事", ts: nowPh - 3 * 3600 * 1000 },
    { role: "ai", content: "嗯你说", ts: nowPh - 2 * 3600 * 1000 },
    { role: "user", content: "[语音]", voicePath: "/v1.mp3", ts: nowPh - 3600 * 1000 },
    { role: "ai", content: "[表情]", sticker: true, ts: nowPh - 30 * 60 * 1000 }
  ];
  // llmAppraiseCount=5 → 本轮 %6==0 精评触发：目标是真文字「我跟你说个事」不是最近一条的
  // [语音] 占位（旧版错目标选中——真文字永不参评）；她侧 [表情] 占位同理不进「她回了」
  const prPh = chatFlow.consolidateRound(settingsPh, histPh, 5, 0, nowPh);
  ok("cs2.ph-appraise", rawPh[0] && rawPh[0].data.messages[0].content.indexOf("他说：「我跟你说个事」") >= 0 && rawPh[0].data.messages[0].content.indexOf("[语音]") < 0 && rawPh[0].data.messages[0].content.indexOf("她回了：「嗯你说」") >= 0 && rawPh[0].data.messages[0].content.indexOf("[表情]") < 0, "精评目标跳裸占位取真文字（v1.574.0）：最近几条全占位时旧版拿占位字面当他说分析（空转甚至误账）且真文字被错跳");
  rawPh[0].success({ data: { choices: [{ message: { content: '{"kind":"none","intensity":0,"why":""}' } }] } });
  await new Promise((res) => setTimeout(res, 0)); // 精评结算微任务先过，提炼请求才发出（同步响应拿不到 rawPh[1]）
  ok("cs2.ph-exchange", rawPh[1] && rawPh[1].data.messages[0].content.indexOf("他：我跟你说个事") >= 0 && rawPh[1].data.messages[0].content.indexOf("TA：嗯你说") >= 0 && rawPh[1].data.messages[0].content.indexOf("[语音]") < 0 && rawPh[1].data.messages[0].content.indexOf("[表情]") < 0, "记忆提炼交换文本只含真文字：裸占位不混入「他：[语音]」类噪声行（v1.574.0，占位不冒充可结算文本家族收口）");
  rawPh[1].success({ data: { choices: [{ message: { content: '{"add":[],"del":[]}' } }] } });
  const rPh = await prPh;
  ok("cs2.ph-done", rPh && rPh.consolidateCount === 0, "空 ops 不触发做梦不落库（节流语义不动）");
  delete wx.request;
});

// ---- 2d'''. consolidateRound 提炼窗后账本重读（v1.638.0，账本回同步同族记忆域第一员）：
// existing 读于提炼 await 前，网络窗里记忆管理页（v1.437.0，设置页入口）手动增删照常落账，
// 结算不能拿窗前旧镜像整本覆写——手动增被蒸发/手动删被复活，重启才跳对
asyncTests.push(async function testConsolidateFreshReread() {
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const settingsFr = { apiBase: "https://x", bridgePin: "k", model: "m" };
  const nowFr = Date.now();
  const rawFr = [];
  wx.request = (opts) => rawFr.push(opts);
  storage[memory.MEMORY_KEY] = [{ id: "m1", text: "他不吃香菜", ts: nowFr - 3600 * 1000, w: 3 }];
  const histFr = [
    { role: "user", content: "我最近开始健身了", ts: nowFr - 3600 * 1000 },
    { role: "ai", content: "加油", ts: nowFr - 30 * 60 * 1000 }
  ];
  const prFr = chatFlow.consolidateRound(settingsFr, histFr, 0, 0, nowFr);
  await new Promise((res) => setTimeout(res, 0)); // 提炼请求发出，网络窗开着
  ok("mc.fresh-fired", rawFr.length === 1, "无精评轮提炼请求直发（0,0 计数不触发精评/做梦）");
  // 窗口里他打开记忆管理页手动增删（memories.js onAdd/onDelete 同款读写姿势）
  memory.saveMemory(memory.loadMemory().concat([{ id: "mu", text: "他对芒果过敏", ts: nowFr, w: 3 }]));
  const afterDel = memory.loadMemory();
  afterDel.splice(afterDel.findIndex((m) => m.text === "他不吃香菜"), 1);
  memory.saveMemory(afterDel);
  rawFr[0].success({ data: { choices: [{ message: { content: '{"add":[{"text":"他在健身"}],"del":["他不吃香菜"]}' } }] } });
  await prFr;
  const memFr = memory.loadMemory();
  ok("mc.fresh-manual-alive", memFr.some((m) => m.text === "他对芒果过敏"), "窗外手动增不被旧镜像覆写蒸发");
  ok("mc.fresh-manual-del-alive", !memFr.some((m) => m.text === "他不吃香菜"), "窗外手动删不被旧镜像复活（页面删了重进又回来=行动虚报）");
  ok("mc.fresh-ai-add", memFr.some((m) => m.text === "他在健身"), "提炼 add 照常入账，del 对已删条目匹配不到=无害跳过");
  delete wx.request;
  delete storage[memory.MEMORY_KEY];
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
  eq("pl.photo-detail", out1[0].content[1].image_url.detail, "original");
  const png = await buildApiMessages([{ role: "user", imgPath: "png", imageMime: "image/png", content: "原图" }], async () => ({ base64: "PNGDATA", mime: "image/png" }), 1);
  eq("pl.photo-mime", png[0].content[1].image_url.url, "data:image/png;base64,PNGDATA");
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

// ---- 3a-2. chatPayload 语音标注（v1.424.0）：语音带转写标「她听到了」防她把转写当打字，
// 没转写的 [语音] 占位注明听不到+自然接话（裸占位配 persona 语音方阵曾让她次次说没功夫听）。
// 转账卡标注（同版）随 v1.458.1 退役清理——模拟红包转账 v1.431.11 退役时漏收，m.transfer/m.pay
// 已无任何创建点，标注块纯字段幽灵（历史转账按 content 原文本回退与退役口径一致）。
asyncTests.push(async function testPayloadTransferVoice() {
  const outN = await buildApiMessages([{ role: "user", content: "普通话" }], null, 3);
  eq("pl.tf-plain", outN[0].content, "普通话"); // 普通文字不挂任何卡标注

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

(function testContextWithoutSimulatedLocations() {
  // v1.431.0 去虚构收口：placeBlock/schedule.currentAct spot 推断从 chatFlow 退役——
  // 模拟定位与模拟日程不是真实信息，位置块不再注入；herloc 位置卡走 chat.js 调用点原样不动。
  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  ok("sp.wire", cf.indexOf("geo.placeBlock(") < 0 && cf.indexOf("schedule.currentAct(") < 0 && cf.indexOf("roles.roleBlock() +") >= 0, "chatFlow 接线（v1.431.0 去虚构）：位置块/日程 spot 推断退役，身份预设块进 sysCore 紧跟人设");
  // 召回三处（memoryBlock/photoMemory.block/selectPhoto）空间标签同步退役：spot 恒空串
  ok("sp3.wire", cf.indexOf('memoryBlock(memory.loadMemory(), memory.loadProfile(), memory.loadPast(), undefined, "", now0)') >= 0 && cf.indexOf('photoMemory.block(now0, "")') >= 0 && cf.indexOf('photoMemory.selectPhoto(triggerText, now0, "")') >= 0 && cf.indexOf("memory.applyOps(memory.loadMemory(), ops.add, ops.del, now0, {})") >= 0, "chatFlow 接线（v1.431.0 去虚构，锚随 v1.638.0 账本重读换装移交）：记忆/照片账本不再盖模拟 spot，入账与召回的空间标签全部落空串；提炼结算重读当下账本再套 ops 不拿窗前旧镜像整本覆写");

})();

// ---- 4. config.js：v1.422.0 聊天上云 + v1.423.0 拼装上云双口 + v1.425.0 PIN 零配置化——apiBase 恒指桥 /chat（小口）、chatV2 恒指 /chatv2（主聊天），PIN 跟档案（没配落内置默认），storage 旧值不顶 + 用户可调项保留 ----
(function testConfig() {
  storage.aigf_settings = { apiKey: "", apiBase: "https://old.example.com", chatV2: "https://old.example.com/v1", bridgePin: "old-pin", model: "old-model", temperature: 0.5, personaPrompt: "你是小雅，用户的女朋友", personaName: "小雅" };
  const s = config.loadSettings();
  eq("cfg.model-forced", s.model, config.DEFAULTS.model);
  // v1.431.8 身份层只认内置配置：saveSettings 整包落盘曾把旧版提示词钉进 storage，旧值顶
  // 新默认——v1.430.0 数字人架构被旧存档整体覆盖，真机 AI 仍自称女朋友。两键无编辑入口，
  // 同 model 口径旧值一律不顶
  eq("cfg.persona-prompt-forced", s.personaPrompt, config.DEFAULTS.personaPrompt);
  eq("cfg.persona-name-forced", s.personaName, config.DEFAULTS.personaName);
  ok("cfg.persona-stale-dropped", s.personaPrompt.indexOf("小雅") < 0 && s.personaName === "TA", "storage 旧身份层不顶——v1.430.0 架构翻转不被旧存档覆盖");
  // v1.431.9 探针回归钉：日程/近况/位置块 v1.431.0 已退役，提示词不再引用（引用=诱导编造），
  // 换上「不编造的硬门」——具体经历只来自注入记录，没记过就说没记过
  ok("cfg.persona-nofabrication", config.DEFAULTS.personaPrompt.indexOf("不编造的硬门") >= 0 && config.DEFAULTS.personaPrompt.indexOf("日程、近况和位置") < 0, "人设去退役块引用 + 不编造门在场（探针两轮同题不同编的根子）");
  eq("cfg.base-forced", s.apiBase, hisData.loadBridgeBase().replace(/\/+$/, "") + "/chat"); // 聊天接口永远指桥（小口）
  eq("cfg.chatv2-forced", s.chatV2, hisData.loadBridgeBase().replace(/\/+$/, "") + "/chatv2"); // 拼装端点同桥（主聊天）
  eq("cfg.pin-from-his", s.bridgePin, hisData.loadBridgePin()); // 鉴权与档案同步同一把
  ok("cfg.old-base-dropped", s.apiBase.indexOf("old.example.com") < 0 && s.chatV2.indexOf("old.example.com") < 0, "storage 旧接口地址不顶——防换桥后残留");
  // v1.425.0 零配置化：PIN 没配也落内置默认——chatReady 门常态是开的，开箱即聊
  delete storage.aigf_bridge_pin; // 摘套件级 seed 还原零配置口径（块内摘块内还）
  eq("cfg.pin-zero-default", hisData.loadBridgePin(), hisData.DEFAULT_BRIDGE_PIN);
  ok("cfg.ready-zero-config", config.chatReady(config.loadSettings()), true, "零配置 loadSettings（无 PIN 存储）也能过 chatReady 门");
  storage.aigf_bridge_pin = "custom-pin-9";
  eq("cfg.pin-override", hisData.loadBridgePin(), "custom-pin-9");
  storage.aigf_bridge_pin = "smoke-pin"; // seed 还原，后续用例继续放行
  eq("cfg.saved-temp-kept", s.temperature, 0.5);
  eq("cfg.effort-default", config.DEFAULTS.effort, "high");
  // chatReady：公网需 PIN，本地免鉴权，缺地址不行
  eq("cfg.ready-public-no-pin", config.chatReady({ apiBase: "https://aigf.x/chat" }), false);
  eq("cfg.ready-public-pin", config.chatReady({ apiBase: "https://aigf.x/chat", bridgePin: "p" }), true);
  eq("cfg.ready-local", config.chatReady({ apiBase: "http://127.0.0.1:8787/chat" }), true);
  eq("cfg.ready-no-base", config.chatReady({ bridgePin: "p" }), false);
  storage.aigf_settings = { personaPrompt: config.DEFAULTS.personaPrompt, personaName: "已有备注" };
  eq("cfg.legacy-remark", config.loadSettings().personaName, "已有备注");
  config.saveSettings({ think: true });
  eq("cfg.saved-legacy-remark", storage.aigf_settings, { personaRemark: "已有备注", think: true });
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

// ---- 6. exporter.js：时间格式化（收藏/搜索行尾共用；导出功能 v1.429.12 砍除） ----
(function testExporter() {
  const { fmtTime } = require("../miniprogram/utils/exporter");
  eq(
    "exp.time",
    fmtTime(new Date("2026-03-05T09:08:00").getTime()),
    "2026-03-05 09:08"
  );
  eq("exp.time-empty", fmtTime(0), "");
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
  // 裸链接切段（v1.657.0，微信聊天 URL 变蓝可点 同构）：命中段标 link，尾标点留在链接外；
  // 零链接文本不生成 segs（渲染走原插值零开销），流式中的条目不切（content 未定防不同步）
  const { linkSegs } = require("../miniprogram/utils/timeGroup");
  eq("tg.link-none", linkSegs("没有链接的普通话"), null);
  const l1 = linkSegs("看这个 https://example.com/a?b=1 挺好");
  ok("tg.link-seg", l1 && l1.length === 3 && l1[0].t === "看这个 " && l1[1].link === true && l1[1].t === "https://example.com/a?b=1" && l1[2].t === " 挺好");
  const l2 = linkSegs("官网 www.baidu.com。再看");
  ok("tg.link-www-tail", l2 && l2.length === 3 && l2[1].link === true && l2[1].t === "www.baidu.com" && l2[2].t === "。再看");
  const l3 = linkSegs("https://example.com/a. 好");
  ok("tg.link-strip", l3 && l3.length === 2 && l3[0].link === true && l3[0].t === "https://example.com/a" && l3[1].t === ". 好");
  const v5 = buildChatView([{ id: "l", content: "看 https://example.com/a 挺好", ts: now }], now);
  ok("tg.link-view", v5.renderList[1].msg.segs && v5.renderList[1].msg.segs.length === 3 && v5.renderList[1].msg.segs[1].link === true);
  const plainMsg = { id: "p", content: "没有链接的普通话", ts: now };
  buildChatView([plainMsg], now);
  const v6 = buildChatView([plainMsg], now);
  ok("tg.link-plain-ref", v6.renderList[1].msg.segs === undefined && v6.renderList[1].msg === plainMsg);
  const typingMsg = { id: "tp", content: "https://example.com", ts: now };
  const v7 = buildChatView([typingMsg], now, 0, { typingId: "tp" });
  ok("tg.link-typing", v7.renderList[1].msg.segs === undefined);
  // 大小写不敏感（v1.658.0，微信/iOS 数据探测器同构）：WWW./HTTP(S):// 大写协议头也成链
  const lc1 = linkSegs("官网 WWW.EXAMPLE.COM 挺好");
  ok("tg.link-case-www", lc1 && lc1.length === 3 && lc1[1].link === true && lc1[1].t === "WWW.EXAMPLE.COM" && lc1[2].t === " 挺好");
  const lc2 = linkSegs("HTTPS://X.IO/A?B=1 带参");
  ok("tg.link-case-http", lc2 && lc2.length === 2 && lc2[0].link === true && lc2[0].t === "HTTPS://X.IO/A?B=1" && lc2[1].t === " 带参");
  const lc3 = linkSegs("混合 Www.Example.Com 路径保留");
  ok("tg.link-case-mix", lc3 && lc3[1].link === true && lc3[1].t === "Www.Example.Com");
  const lc4 = linkSegs("HTTPS://EXAMPLE.COM.");
  ok("tg.link-case-still", lc4 && lc4.length === 2 && lc4[0].link === true && lc4[0].t === "HTTPS://EXAMPLE.COM" && lc4[1].t === ".", "大写链接尾点照剥且落回普通文本（标点剥离不受 i 位影响，同 tg.link-strip 剥离回退口径，句末无字剩孤点归普通段）");
  // 首个裸链接（v1.662.0，搜索页「链接」tab 文字消息入列用）：吃 linkSegs 输出取首个
  // link 段，口径零复制——http/www/大写三形态与零命中守卫各钉一粒
  const { firstLink } = require("../miniprogram/utils/timeGroup");
  ok("se.fl-http", firstLink("看 https://x.io/a?b=1 好") === "https://x.io/a?b=1");
  ok("se.fl-www", firstLink("官网 www.tuqingyu.xyz/island 看看") === "www.tuqingyu.xyz/island");
  ok("se.fl-case", firstLink("WWW.EXAMPLE.COM 挺好") === "WWW.EXAMPLE.COM");
  ok("se.fl-none", firstLink("普通文本没有链接") === null && firstLink("") === null && firstLink("看 https://x.io. 好玩") === "https://x.io", "零命中 null 与尾点剥离同 linkSegs 口径");
  ok("se.fl-md", firstLink("[我的博客](www.tuqingyu.xyz/island)") === "www.tuqingyu.xyz/island" && firstLink("看 [文章](https://x.io/a) 吧") === "https://x.io/a", "md 显式链 href 括号天然落在截断列外，抽出的就是纯 URL（复制链接用，v1.663.0）");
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

  // v1.431.0 去虚构：moodBlock 表达注入块退役——档位引擎本体保留（petname 档位/
  // 精评闭环还吃 moodTier），但不再向模型虚构「她今天什么心情」的状态叙事。
  ok("tier.block-retired", mood.moodBlock === undefined, "moodBlock 不再导出（去虚构收口）");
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

// ---- 18. mood.js：睡了判定（深夜困意/主动行为注入块 v1.431.0 去虚构退役）----
(function testVibe() {
  const mood = require("../miniprogram/utils/mood");
  const d = (s) => new Date(s);

  // v1.431.0 去虚构：vibeBlock「她现在困/没力气」叙事块退役——判定仍在（睡了不开口走
  // asleepNow），但不再向模型虚构她的体感。
  ok("vibe.block-retired", mood.vibeBlock === undefined, "vibeBlock 不再导出（去虚构收口）");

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
  const cf8 = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.chatflow-share", cf8.indexOf("trending.greetShare(now0)") >= 0 && cf8.indexOf("|| repair.ruptureState(messages, now0)) ? \"\" : trending.greetShare") >= 0);
});

asyncTests.push(async function testTact() {
  // ---- tact.js：她的分寸感（v1.27.0，Mirrai 情绪引擎精神：软提示管语气 + 硬门控管行为）----
  const tact = require("../miniprogram/utils/tact");
  const chatFlow = require("../miniprogram/utils/chatFlow");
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

  // 软提示【他的状态】保留；v1.431.0 去虚构：玩笑类主动行为（jokes block/selectJoke）随
  // 翻梗模块整体退役——段子是编出来的「她刚看到」，不是真实互动，无门控可言
  delete storage[fu.KEY];
  delete storage[pmm.KEY];
  const downHist = [mk("昨天还好", now - 2 * H), { role: "ai", content: "怎么了" }, mk("有点难过，想看点测试的东西", now - H)];
  const pd = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, downHist, async () => "", "", now);
  ok("tc.gate-down", sysOf(pd).indexOf("【他的状态】") >= 0 && sysOf(pd).indexOf("【你们的梗】") < 0);
  // 控制组收口：没低落也没有【你们的梗】可递
  const ph = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, [mk("今天吃了火锅", now - H)], async () => "", "", now);
  ok("tc.jokes-retired", sysOf(ph).indexOf("【你们的梗】") < 0 && sysOf(ph).indexOf("【他的状态】") < 0);

  // 接线审计：greetCheck 低落不开场分享热搜；buildPayload 玩梗双路门控 + 软提示注入
  const cf9 = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.tc-wire", cf9.indexOf("tact.downWindow(messages, now0) || repair.ruptureState(messages, now0)") >= 0 && cf9.indexOf("? \"\" : trending.greetShare(now0)") >= 0); // v1.431.0：frTopic 话题域退役，低落门控并入裂痕窗
  ok("audit.tc-gate", cf9.indexOf("require(\"./jokes\")") < 0 && cf9.indexOf("jokes.block") < 0 && cf9.indexOf("jokes.selectJoke") < 0); // v1.431.0：翻梗双路门控随模块退役，低落窗只拦开场热搜分享
  ok("audit.tc-note", cf9.indexOf("tact.note(recentUsers, now0)") >= 0);
});

asyncTests.push(async function testWill() {
  // ---- will.js：她的聊天意愿（v1.28.0，MaiBot willingness 精神：敷衍连击→收着点）----
  const will = require("../miniprogram/utils/will");
  const chatFlow = require("../miniprogram/utils/chatFlow");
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

  // 软提示保留；v1.431.0 去虚构：敷衍连击内玩梗门控随翻梗模块退役，只剩软提示管语气
  const coldHist = [mk("嗯", now - 2 * H), { role: "ai", content: "怎么了" }, mk("哦", now - H)];
  const pc = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, coldHist, async () => "", "", now);
  ok("wl.gate-cold", sysOf(pc).indexOf("【他的兴致】") >= 0 && sysOf(pc).indexOf("【你们的梗】") < 0);
  // 控制组收口：他正经说话也没有【你们的梗】可递
  const ph2 = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, [mk("今天吃了火锅", now - H)], async () => "", "", now);
  ok("wl.jokes-retired", sysOf(ph2).indexOf("【你们的梗】") < 0 && sysOf(ph2).indexOf("【他的兴致】") < 0);

  // 接线审计：buildPayload 软提示注入保留；玩梗门控扩口随模块退役
  const cf10 = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.wl-wire", cf10.indexOf("will.note(history, now0)") >= 0 && cf10.indexOf("jokes.block") < 0 && cf10.indexOf("jokes.selectJoke") < 0);
  ok("audit.wl-note", cf10.indexOf("will.note(history, now0)") >= 0);
});

asyncTests.push(async function testRepair() {
  // ---- repair.js：她的和解弧线（v1.29.0，依恋理论 rupture-repair：气话→冷却→示好）----
  const repair = require("../miniprogram/utils/repair");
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

  // 软提示保留；v1.431.0 去虚构：裂痕窗内玩梗门控随翻梗模块退役（刚凶完还翻梗=没眼力见，现在压根没梗可翻）
  const rpHist = [mk("你真烦", now - 2 * H), { role: "ai", content: "好了好了" }, mk("今天吃了火锅", now - H)];
  const pr = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, rpHist, async () => "", "", now);
  ok("rp.gate-rupture", sysOf(pr).indexOf("【他的火气】") >= 0 && sysOf(pr).indexOf("【你们的梗】") < 0);
  // 控制组收口：他正常说话也没有【你们的梗】可递
  const ph3 = await chatFlow.buildPayload({ personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, [mk("今天吃了火锅", now - H)], async () => "", "", now);
  ok("rp.jokes-retired", sysOf(ph3).indexOf("【你们的梗】") < 0 && sysOf(ph3).indexOf("【他的火气】") < 0);

  // 接线审计：greetCheck 裂痕不开场分享热搜 + 软提示注入保留；玩梗门控随模块退役
  const cf11 = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.rp-wire", cf11.indexOf("repair.ruptureState(messages, now0)") >= 0 && cf11.indexOf("? \"\" : trending.greetShare(now0)") >= 0);
  ok("audit.rp-gate", cf11.indexOf("require(\"./jokes\")") < 0 && cf11.indexOf("jokes.block") < 0 && cf11.indexOf("jokes.selectJoke") < 0);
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
  const cf12 = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.rh-wire", cf12.indexOf("require(\"./rhythm\")") >= 0 && cf12.indexOf("rhythm.note(history, now0)") >= 0);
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
  const cf14 = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.pl-wire", (cf14.indexOf("require(\"./pledge\")") >= 0 || cf14.indexOf("relationshipDomain.pledge") >= 0) && cf14.indexOf("pledge.fromText(text, now0)") >= 0 && cf14.indexOf("pledge.block(now0)") >= 0);
});

(function testLegacyGeo() {
  const geo = require("../miniprogram/utils/geo");
  const legacy = { herCity: " 成都 ", userCity: "北京", mode: "traveling", trip: { dest: "上海" }, wishes: ["去上海"] };
  storage[geo.GEO_KEY] = legacy;
  eq("geo.legacy-city", geo.loadGeo(), { herCity: "成都", userCity: "北京" });
  geo.saveGeo(geo.applyUserCity(geo.loadGeo(), "重庆"));
  eq("geo.save-real-cities", storage[geo.GEO_KEY], { herCity: "成都", userCity: "重庆" });
  delete storage[geo.GEO_KEY];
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
  eq("uc.en-route", geo.userCityFromText("我在去北京的路上"), null);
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

  wx.removeStorageSync(geo.WEATHER_KEY);
  const gc = Object.assign({}, g0, { herCity: "" });
  eq("wt.nocity-skip", await geo.refreshWeather(gc, now), false);

  p = geo.refreshWeather(g0, now);
  raw[1].fail({ errMsg: "request:fail" });
  eq("wt.refresh-fail", await p, false); // 失败静默，不写缓存
  delete wx.request;
});

(function testWeatherMood() {
  const { weatherMoodDelta } = require("../miniprogram/utils/geo");
  ok("gm.rain", weatherMoodDelta({ cond: "小雨", temp: 15 }).dv < 0);
  ok("gm.snow", weatherMoodDelta({ cond: "小雪", temp: -2 }).de < 0);
  ok("gm.hot", weatherMoodDelta({ cond: "晴", temp: 36 }).de < 0);
  eq("gm.fine", weatherMoodDelta({ cond: "晴", temp: 22 }), null);
  eq("gm.noweather", weatherMoodDelta(null), null);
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
  delete storage[geo.GEO_KEY];
  const u1 = chatFlow.onUserText("我在北京出差，好想吃烤鸭", now);
  ok("cf.user-mood", u1.mood && typeof u1.mood.valence === "number");
  eq("cf.user-city", geo.loadGeo(now).userCity, "北京");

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
  ok("cf.payload-geo-retired", sysOf(payload).indexOf("位置状态") < 0); // v1.431.0 去虚构：模拟定位「位置状态」块退役，提示词只进真数据（天气/时刻文本仍走 geo）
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

  delete wx.request;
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
  // www. 裸域同守卫（v1.660.0，链接族口径收尾）：chat 侧 v1.657.0 起认 www. 为链接，
  // 含裸域的消息照旧不进文风样本（只发一句裸域消息也不会挖出「官网」口头禅）
  const histWww = [
    u("笑死"), u("笑死"), u("笑死"), u("绝了"), u("绝了"), u("绝了"),
    u("官网 www.example.com/a"), u("官网 www.example.com/b"), u("官网 www.example.com/c")
  ];
  eq("st.www-skip", style.phrases(histWww), ["笑死", "绝了"]);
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

// v1.431.0 去虚构收口：schedule.tuneDelta（日程×情绪）/mood.echoBlock（心情涟漪）/
// milestone.js（你们的日子）随模拟日程与里程碑虚构叙事一并退役，对应用例删除。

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
  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  ok("bd.wired", cf.indexOf("birthday.fromText(text, now0)") >= 0 && cf.indexOf("birthday.note(now0)") >= 0);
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
  eq("hw.wrong-city", geoM.hisWeatherBlock({ ...herGeo, userCity: "广州" }, NOW), "");
  eq("hw.same-guard", geoM.hisWeatherBlock(sameGeo, NOW), ""); // 同城缓存残留也不出块
  delete storage[geoM.WEATHER_KEY];
  ok("hw.no-mine", geoM.hisWeatherBlock(herGeo, NOW).indexOf("比这边") < 0 && geoM.hisWeatherBlock(herGeo, NOW).indexOf("10 度左右") >= 0);
  wx.setStorageSync("aigf_his_weather", { at: NOW - 40 * 60 * 1000, city: "北京", cond: "晴", temp: 10 });
  eq("hw.expired", geoM.hisWeatherBlock(herGeo, NOW), "");
  // 接线审计
  const cf2 = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  ok("audit.hisweather-wired", cf2.indexOf("geo.hisWeatherBlock(location, now0, weather)") >= 0 && cf2.indexOf("geo.refreshHisWeather(location, now0)") >= 0);
  delete storage[geoM.WEATHER_KEY]; delete storage["aigf_his_weather"]; delete storage["aigf_weather_hist"];
});

// ---- 38.x 日落字段解析（v1.336.0 引入；v1.431.0 去虚构：日落对比/吐槽块全线退役，
// 天气缓存仍保留 sunset 字段——解析口径照测，注记块不再存在）----
(function testSunset() {
  const geoM = require("../miniprogram/utils/geo");
  delete storage[geoM.WEATHER_KEY]; delete storage["aigf_his_weather"];
  // parse：带 sunset 的响应收；个位补零；坏值/无 sunrise 不收
  ok("ss.parse", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, sunrise: { sunset: "16:53", sunset_desc: "16:53" } } }).sunset === "16:53");
  ok("ss.pad", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, sunrise: { sunset_desc: "9:05" } } }).sunset === "09:05");
  ok("ss.bad-skip", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, sunrise: { sunset_desc: "x" } } }).sunset === undefined);
  ok("ss.no-sun", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 } } }).sunset === undefined);
  ok("ss.notes-retired", geoM.sunsetNote === undefined && geoM.rainIfNote === undefined && geoM.dryNote === undefined && geoM.sportNote === undefined && geoM.coldNote === undefined && geoM.sunEffNote === undefined && geoM.snowNote === undefined);
  delete storage[geoM.WEATHER_KEY]; delete storage["aigf_his_weather"];
})();

// ---- 41.x 自省账（v1.339.0 引入；v1.431.0 去虚构：reflectBlock 注入块退役，
// 复盘档案只喂朋友圈动态源——归档/校验/素材口径照测）----
(function testReflect() {
  const diaryM = require("../miniprogram/utils/diary");
  delete storage[diaryM.ARC_KEY];
  eq("rf.empty", diaryM.loadArchive().length, 0);
  diaryM.archiveOne("2026-11-20", "想画一张海，一直没动笔");
  diaryM.archiveOne("2026-11-21", "画稿改到第三版还是烦");
  diaryM.archiveOne("2026-11-22", "想到海边的光线就好一点");
  ok("rf.order", JSON.stringify(diaryM.loadArchive().map((d) => d.date)) === JSON.stringify(["2026-11-20", "2026-11-21", "2026-11-22"])); // 旧→新保持档案顺序
  diaryM.archiveOne("2026-11-22", "他说的话我想了一晚上");
  eq("rf.dedupe", diaryM.loadArchive().length, 3); // 同日期只留一条
  eq("rf.replace", diaryM.loadArchive()[2].text, "他说的话我想了一晚上");
  diaryM.archiveOne("2026-11-23", ""); // 空文案不进档案（宁缺毋滥）
  eq("rf.empty-skip", diaryM.loadArchive().length, 3);
  const over = [];
  for (let i = 0; i < diaryM.ARC_CAP + 3; i++) over.push({ date: "d" + i, text: "账" + i });
  wx.setStorageSync(diaryM.ARC_KEY, over);
  diaryM.archiveOne("d-new", "新账");
  const arcAfter = diaryM.loadArchive();
  eq("rf.cap", arcAfter.length, diaryM.ARC_CAP); // 超量从头砍
  eq("rf.cap-drop-old", arcAfter[0].text, "账4"); // 最旧 4 条被砍
  eq("rf.cap-keep-new", arcAfter[arcAfter.length - 1].text, "新账");
  // 校验卫生：剥引号，4~60 字，不带数字
  eq("rf.valid-strip", diaryM.validDiary("「今天有点想他」"), "今天有点想他");
  eq("rf.valid-short", diaryM.validDiary("嗯"), null);
  eq("rf.valid-digit", diaryM.validDiary("今天买了3个橘子"), null);
  eq("rf.valid-long", diaryM.validDiary("这" + "长".repeat(60)), null); // 超过 60 字不收
  // 素材：failed/空占位不进，只取最近 8 条，角色前缀
  const msgs = [
    { role: "user", content: "早" }, { role: "assistant", content: "早呀" },
    { role: "user", content: "", failed: true }, { role: "assistant", content: "" },
    { role: "user", content: "晚上吃什么" }, { role: "assistant", content: "想吃面" }
  ];
  eq("rf.exchange", diaryM.exchangeOf(msgs), "他：早\nTA：早呀\n他：晚上吃什么\nTA：想吃面");
  eq("rf.exchange-empty", diaryM.exchangeOf([]), "");
  ok("rf.prompt", diaryM.llmPrompt("他：早").indexOf("二十个字以内") >= 0 && diaryM.llmPrompt("他：早").indexOf("他：早") >= 0);
  eq("rf.block-retired", diaryM.reflectBlock, undefined); // 注入块已退役
  delete storage[diaryM.ARC_KEY];
})();

// ---- 44.x 湿度字段解析（v1.344.0 曾供雨天纪念块；v1.431.0 去虚构：注记块退役，
// humidity 湿度字段照收照测——体感/ outfitNote 还要用它）----
(function testRainIf() {
  const geoM = require("../miniprogram/utils/geo");
  ok("ri.parse-wet", geoM.weatherFromRes({ data: { weather: { condition: "小雨", temperature: 8, humidity: 90 } } }).hum === 90);
  ok("ri.parse-dry", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 8, humidity: 25 } } }).hum === 25);
  eq("ri.parse-mild", geoM.weatherFromRes({ data: { weather: { condition: "阴", temperature: 8, humidity: 70 } } }).hum, undefined); // 中间湿度不收
  eq("ri.parse-bad", geoM.weatherFromRes({ data: { weather: { condition: "阴", temperature: 8, humidity: "x" } } }).hum, undefined);
})();

// ---- 41.z 晾晒字段解析（v1.341.0 引入；v1.431.0 去虚构：dryNote 块退役，drying 指数照收）----
(function testDry() {
  const geoM = require("../miniprogram/utils/geo");
  // parse：适宜/很适宜收，基本适宜（大路货）不收，不宜不收
  ok("dy.parse-good", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "drying", name: "晾晒", level: "很适宜" }] } }).dry === "很适宜");
  ok("dy.parse-ok", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "drying", level: "适宜" }] } }).dry === "适宜");
  ok("dy.mild-skip", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "drying", level: "基本适宜" }] } }).dry === undefined);
  ok("dy.bad-skip", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "drying", level: "不宜" }] } }).dry === undefined);
})();

// ---- 41.y 运动字段解析（v1.340.0 引入；v1.431.0 去虚构：sportNote 块退役，sports 指数照收）----
(function testSport() {
  const geoM = require("../miniprogram/utils/geo");
  // parse：适宜/不宜收（反常门槛），较适宜大路货不收，无 sports 不收
  ok("sp.parse-good", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "sports", name: "运动", level: "适宜" }] } }).sports === "适宜");
  ok("sp.parse-bad", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "sports", name: "运动", level: "不宜" }] } }).sports === "不宜");
  ok("sp.mild-skip", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "sports", level: "较适宜" }] } }).sports === undefined);
  ok("sp.no-li", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 } } }).sports === undefined);
})();

// ---- 39.x 感冒字段解析（v1.337.0 引入；v1.431.0 去虚构：coldNote 块退役，cold 指数照收）----
(function testCold() {
  const geoM = require("../miniprogram/utils/geo");
  // parse：较易发以上收，一般不收，无 life_indices 不收，长 description 不带出
  ok("cd.parse", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "cold", name: "感冒", level: "较易发", description: "昼夜温差较大，较易发生感冒" }] } }).cold === "较易发");
  ok("cd.mild-skip", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "cold", level: "一般" }] } }).cold === undefined);
  ok("cd.no-li", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 } } }).cold === undefined);
  ok("cd.desc-drop", geoM.weatherFromRes({ data: { weather: { condition: "晴", temperature: 5 }, life_indices: [{ key: "cold", level: "易发", description: "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" }] } }).cold === "易发");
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
  delete storage["aigf_weather_hist"];
})();

// ---- 38.x 关系时距问答（v1.313.0 引入；v1.431.0 去虚构：milestone 纪念日模块整体退役，
// spanHint 注入通道随「他的世界」下线——冒烟只钉「不再存在」+ 编排层入口收口）----
(function testSpanHint() {
  let milestoneGone = false;
  try { require("../miniprogram/utils/milestone"); } catch (e) { milestoneGone = true; }
  ok("sp.module-retired", milestoneGone);
  const lifecycle = require("../miniprogram/application/chatLifecycle");
  ok("lc.apply", typeof lifecycle.applyUserTurn === "function");
})();

// ---- 38d. visits.js：他的到访账（v1.316.0 引入；v1.431.0 去虚构：模块整体退役，
// visitHint 编造近况的注入通道随「他的世界」下线——冒烟只钉「不再存在」）----
(function testVisits() {
  let visitsGone = false;
  try { require("../miniprogram/utils/visits"); } catch (e) { visitsGone = true; }
  ok("vs.module-retired", visitsGone);
})();

// ---- 39. diary.js：她的小日记（v1.5.10，GA reflection：当天一句没说出口的心里话，失败落空不重试）----
asyncTests.push(async function testDiary() {
  const diary = require("../miniprogram/utils/diary");
  const chatFlow = require("../miniprogram/utils/chatFlow");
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
  ok("di.block-retired", typeof diary.block === "undefined"); // v1.431.0 去虚构：小日记注入块退役（心里话是编的「她没说出口的话」）；refresh/账本仍在（moments 页 loadArchive 只读）

  // 复盘失败：当天落空标记，不烧第二次
  delete storage[diary.KEY];
  const raw2 = [];
  wx.request = (opts) => raw2.push(opts);
  const p2 = diary.refresh(cfg, [u("hi", now)], now);
  raw2[0].fail({ errMsg: "request:fail" });
  ok("di.fail-marked", await p2);
  ok("di.fail-empty", diary.load() && diary.load().text === "");
  ok("di.fail-block-retired", typeof diary.block === "undefined"); // v1.431.0 去虚构：注入块退役，失败标记行为仍由 refresh 守住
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

  // 编排接线（v1.431.0 去虚构收口）：pageOpen 仍静默复盘心里话（真对话提炼写账本，moments 页只读），
  // 但 LLM 排程通道退役（schedule 只剩睡觉窗/时刻文本/时段窗纯函数），心里话不再注入提示词
  delete storage[diary.KEY];
  store.clearHistory();
  store.saveHistory([u("今天好累", now - H), a("早点休息呀", now - H + 60000)]);
  const tOpen = new Date("2026-11-27T21:30:00").getTime();
  const raw6 = [];
  wx.request = (opts) => raw6.push(opts);
  chatFlow.pageOpen(tOpen);
  const hasPrompt = (o, word) => o && o.data && o.data.messages && o.data.messages[0].content.indexOf(word) >= 0;
  const dreq = raw6.find((o) => hasPrompt(o, "心里话"));
  ok("di.cf-diary-req", dreq); // 复盘仍在（账本仍在）
  ok("di.cf-sched-retired", !raw6.some((o) => hasPrompt(o, "排今天"))); // 排程通道退役
  dreq.success({ data: { choices: [{ message: { content: "想跟他说今天这句" } }] } });
  await new Promise((r) => setTimeout(r, 0));
  eq("di.cf-saved", diary.load().text, "想跟他说今天这句");
  const p = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    store.loadHistory(), async () => "", "", tOpen
  );
  ok("di.cf-payload-retired", sysOf(p).indexOf("你今天的心里话") < 0 && sysOf(p).indexOf("【你此刻的生活】") < 0); // 注入块全退役

  delete wx.request;
  delete storage[diary.KEY];
  store.clearHistory();
});

// ---- 40. persona.js（v1.431.0 去虚构收口：她的世界退役，只剩 isTrivial 废话判别）----
asyncTests.push(async function testPersona() {
  const persona = require("../miniprogram/utils/persona");
  // v1.431.0 去虚构收口：她的世界整体退役（v1.430.0 数字人架构走完最后一程）——AI=档案主人本人，
  // 人生事实来自「他的档案」（hisLoreBlock），不再从「小雅」虚构设定来。persona.js 只剩 isTrivial
  // 废话判别（still-live 纯函数），CORE/FAQ/LORE/PROFILE 与 block/hits/rotate/totalLen 全数下线。
  ok("ps.module-retired", Object.keys(persona).length === 1 && typeof persona.isTrivial === "function");
  ok("ps.isTrivial-live", persona.isTrivial("嗯嗯好的") && !persona.isTrivial("外婆最近身体怎么样"));
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const t1 = new Date("2026-11-25T21:00:00").getTime();
  const pay = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" }, [], async () => "", "", t1
  );
  ok("ps.cf-wired", sysOf(pay).indexOf("【她的世界】") < 0); // 聊天路径零注入
});

// ---- 41. 检索升级（v1.7.0；v1.431.0 去虚构收口：整族退役）----
// vecstore 语义召回/关键词卷随她的世界下线，聊天路径零 embedding 请求、零虚构块注入。
asyncTests.push(async function testRetrieval() {
  let vecstoreGone = false;
  try { require("../miniprogram/utils/vecstore"); } catch (e) { vecstoreGone = true; }
  ok("rt.vecstore-retired", vecstoreGone); // 模块本体删除，冒烟只钉「不再存在」
  const cfSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  ok("rt.cf-no-vec", cfSrc.indexOf("vecstore") < 0 && cfSrc.indexOf("semanticPick") < 0 && cfSrc.indexOf("persona.block") < 0);
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const t1 = new Date("2026-11-26T10:00:00").getTime();
  const apiCalls = [];
  wx.request = (opts) => apiCalls.push(opts);
  const pay1 = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k", siliconKey: "k" },
    [{ role: "user", content: "我妈最近身体不太好", ts: t1 }], async () => "", "", t1
  );
  ok("rt.cf-zero-embed", apiCalls.length === 0 && sysOf(pay1).indexOf("【她的世界】") < 0 && sysOf(pay1).indexOf("【你的家庭】") < 0); // 关键词命中也不注入、不发请求
  delete wx.request;
});


// 页面审计（v1.4.9 铁规）：chat.js 只许渲染+wx 胶水，引擎模块一律经 chatFlow——防逻辑又长回页面
(function testPageAudit() {
  const fs = require("fs");
  const src = fs.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8");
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
    try { return fs.readFileSync(__dirname + "/../" + p, "utf8"); } catch (e) { return ""; }
  };
  const appJson = read("miniprogram/app.json");
  ok("audit.app-pages", appJson.indexOf("pages/profile/profile") >= 0 && appJson.indexOf("pages/moments/moments") >= 0);

  const pj = read("miniprogram/pages/profile/profile.js");
  ok("audit.persona-emoji-core", read("miniprogram/utils/persona.js").indexOf("你发 emoji 的度量衡") < 0 && read("miniprogram/utils/residue.js").indexOf("emojispam") >= 0); // v1.431.0：persona 虚构话术收口，emoji 卫生守在 residue 脏记
  ok("audit.profile-fact-src", pj.indexOf("config.loadSettings().personaName") >= 0); // v1.431.0：名片名吃设置页同源 personaName，虚构卡面退役
  ok("audit.profile-card-plain", pj.indexOf('wechatId: "aigf"') >= 0 && pj.indexOf('phone: "未设置"') >= 0 && pj.indexOf('city: "未设置"') >= 0); // 没有真数据就显示「未设置」，页面不造人设
  ok("audit.profile-no-lore", pj.indexOf("persona.PROFILE") < 0 || pj.indexOf("persona.PROFILE 虚构卡面") >= 0); // 允许注释交代退役史，不允许再接线虚构卡
  ok("audit.profile-gallery", pj.indexOf("store.loadGallery") >= 0);
  ["小雅", "画插画的", "游戏公司插画师", "十月十七"].forEach((bad, i) =>
    ok("audit.profile-no-dup-" + i, pj.indexOf(bad) < 0));

  const mj = read("miniprogram/pages/moments/moments.js");
  ok("audit.moments-diary-src", mj.indexOf("diary.loadArchive") >= 0);
  ok("audit.moments-name-src", mj.indexOf("config.loadSettings().personaName") >= 0); // v1.431.0：署名同源设置页 personaName，不再吃 persona.PROFILE

  const mw = read("miniprogram/pages/moments/moments.wxml");
  ok("audit.moments-wxml-bind", mw.indexOf("? meName : name}}") >= 0 && mw.indexOf("{{item.text}}") >= 0); // v1.303.0 署名三元：她的动态仍用她名，封面/我的动态用本人

  const cw = read("miniprogram/pages/chat/chat.wxml");
  ok("audit.chat-avatar-entry", cw.indexOf("bindtap=\"onAvatarTap\"") >= 0);
  ok("audit.chat-pat-line", cw.indexOf("kind === 'pat'") >= 0);
})();

// 页面审计·微信外壳（v1.9.0）：外围三页微信原生化后的 UI 契约——
// 聊天页只留消息能力（特有功能入口外迁资料页）、custom 导航、颜色走 --wx token 不许硬编码。
(function testWechatShellAudit() {
  const fs = require("fs");
  const read = (p) => {
    try { return fs.readFileSync(__dirname + "/../" + p, "utf8"); } catch (e) { return ""; }
  };
  const cw = read("miniprogram/pages/chat/chat.wxml");
  // 特有功能全收编（v1.429.2）：正版微信没有的功能全住聊天 ⊕ 面板，不散在外面
  ok("audit.chat-plus-special", cw.indexOf('bindtap="goGallery"') >= 0 && cw.indexOf('bindtap="goReport"') < 0, "⊕ 面板收心动相册（我们的故事 v1.429.12 砍除不得回流）");
  ok("audit.chat-settings-in-plus", cw.indexOf("goSettings") >= 0);
  ok("audit.chat-no-welcome", cw.indexOf("welcome") < 0);
  ok("audit.chat-plus-panel", cw.indexOf("togglePlus") >= 0 && cw.indexOf("onPlusPhoto") >= 0);
  ok("audit.chat-photo-via-plus", cw.indexOf("bindtap=\"sendPhoto\"") < 0);
  ok("audit.chat-custom-nav", read("miniprogram/pages/chat/chat.json").indexOf("navigationStyle") >= 0);
  ok("audit.moments-custom-nav", read("miniprogram/pages/moments/moments.json").indexOf("navigationStyle") >= 0);
  ok("audit.moments-scroll-nav", read("miniprogram/pages/moments/moments.js").indexOf("onPageScroll") >= 0);
  // 特有功能搬走后（v1.429.2）：资料页只留微信同款入口，心动相册已进聊天 ⊕ 面板
  const pw = read("miniprogram/pages/profile/profile.wxml");
  ok("audit.profile-settings-removed", pw.indexOf("bindtap=\"goSettings\"") < 0);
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
  // v1.547.0 相册看图进现代 viewer（朋友圈 v1.497.0 同款 N/N 计数条，全项目看图链统一）
  const galjs = read("miniprogram/pages/gallery/gallery.js");
  ok("gl.media", galjs.indexOf("onPreview(e)") >= 0 && galjs.indexOf("const ii = Math.max(this.data.photos.indexOf(path), 0)") >= 0 && galjs.indexOf("wx.previewMedia({ urls: this.data.photos.map((u) => ({ url: u })), current: ii })") >= 0, "点相册图 wx.previewMedia 现代看图器：urls 转对象数组收全部照片连贯翻，current 折索引带 N/N 计数条（previewImage 旧式无计数已退役）");
  // v1.548.0 心动相册多选管理（微信图片管理页「选择」同构）：右上选择进多选态，点图切换勾选
  // （同聊天多选 v1.226.0 守卫同款），底条一次确认批量删——文件+清单同清（与长按删除同口径），删完退多选
  ok("gl.sel", galjs.indexOf("onManage() {") >= 0 && galjs.indexOf("if (this.data.selMode) return this.toggleSel(e);") >= 0 && galjs.indexOf("if (this.data.selMode) return; // 多选态长按不弹单删") >= 0 && galjs.indexOf("store.saveGallery(list);") >= 0 && galjs.indexOf("wx.showModal({") >= 0 && galjs.indexOf("this.setData({ photos: list, selMode: false, selSet: [], selMap: {} });") >= 0, "右上「选择」进多选：点图切换勾选/长按守卫退给底条，批量删一次确认后文件 unlink+清单重存（onShow 回页同退多选），删完 toast 不留态");
  ok("gl.sel-ui", read("miniprogram/pages/gallery/gallery.wxml").indexOf('class="mgmt" bindtap="onManage"') >= 0 && read("miniprogram/pages/gallery/gallery.wxml").indexOf('class="sel-circle {{selMap[item] ? \'on\' : \'\'}}"') >= 0 && read("miniprogram/pages/gallery/gallery.wxml").indexOf('class="sel-del {{selSet.length ? \'on\' : \'\'}}" bindtap="onDeleteSel"') >= 0 && read("miniprogram/pages/gallery/gallery.wxss").indexOf("var(--wx-brand)") >= 0 && read("miniprogram/pages/gallery/gallery.wxss").indexOf("env(safe-area-inset-bottom)") >= 0, "多选态 UI：右上选择/取消钮、图上勾选圈（selMap 驱动点亮）+已选底条红字删除（--wx-brand/多选底条 token 同聊天 v1.226.0 家族），多选态收「＋传照片」格防误触");
  // v1.549.0 提示随态切换：多选态点图=勾选、长按已守卫，旧提示在多选态是误导——selMode 三元换文案
  ok("gl.tip", read("miniprogram/pages/gallery/gallery.wxml").indexOf('{{selMode ? "点图勾选 · 底条批量删除" : "只存在手机本地，不上传任何服务器 · 点开预览 · 长按删除"}}') >= 0, "顶栏提示随态切换：多选态「点图勾选 · 底条批量删除」，看图态原提示原样——提示不再描述不存在的行为");
  // v1.666.0 相册多选全选（微信图片管理多选「全选」同构，聊天多选 v1.666 同批）：一键勾满全部，再点全满即清
  ok("gl.all", galjs.indexOf("onSelAll() {") >= 0 && galjs.indexOf("const full = this.data.photos.length > 0 && this.data.selSet.length === this.data.photos.length;") >= 0 && galjs.indexOf("const selSet = full ? [] : this.data.photos.slice();") >= 0, "底条「全选」一键勾满全部照片（selSet 整体重建+selMap 随重建，toggleSel 同姿势；几百张时免逐条 indexOf 白扫），全满再点即清空，删除底条复用 onDeleteSel 零改");
  ok("gl.allw", read("miniprogram/pages/gallery/gallery.wxml").indexOf('class="sel-all" bindtap="onSelAll"') >= 0 && read("miniprogram/pages/gallery/gallery.wxml").indexOf('{{photos.length && selSet.length === photos.length ? "取消全选" : "全选"}}') >= 0 && read("miniprogram/pages/gallery/gallery.wxss").indexOf(".sel-all {") >= 0, "多选底条全选钮随态换字（照片数与勾选数相等=全满出「取消全选」，空相册恒出「全选」），黑字可点观感同聊天 multi-all 家族");
  // v1.642.0 相册账本两口落账重读（账本回同步同族、跨域第三员：聊天账本→记忆→评论区/收藏→相册账本）：
  // ① 批量删确认弹窗是分钟级窗，窗前 this.data.photos 是 onShow 冻结快照，窗里另一实例落的账整本冲掉；
  // ② 导入逐张 stat+copy 文件 IO 窗（9 张可达秒级）且 showLoading 不挡交互，窗前 list 整本覆写冲掉窗里删除/导入
  ok("gl.del-fresh", galjs.indexOf("const list = store.loadGallery().filter((p) => !gone.has(p));") >= 0 && galjs.indexOf("确认窗里另一实例落的账原样保留") >= 0, "批量删落账重读当下账本（v1.642.0，账本回同步同族第十七处漂移）：showModal 确认窗窗前 photos 是冻结快照，盲滤整本覆写冲掉窗里另一实例落的账——改按 gone 路径身份滤当下账本（path 入账时生成不改，身份稳定），窗里已被删的选中项=无害跳过不硬删（v1.635 同款放弃），单实例窗口恒空零行为差，页面动作语义不变（只换落账姿势）");
  ok("gl.import-fresh", galjs.indexOf("const saved = [];") >= 0 && galjs.indexOf("if (saved.length) store.saveGallery(saved.concat(store.loadGallery()));") >= 0 && galjs.indexOf("拷贝窗里另一实例落的账原样保留") >= 0, "导入落账重读当下账本（v1.642.0 同族）：importFiles 逐张 stat+copy IO 窗且 showLoading 无 mask 不挡交互，窗里长按删除/另一实例导入落的账被窗前 list 整本冲掉——收成改 saved 收集循环内不落账，落账时 saved.concat(loadGallery()) 新条接当下账本头（新的在前口径原样）；空收成（全太大/全失败）不落账，消掉空覆写位；onAdd 回显本就 setData({ photos: store.loadGallery() }) 重读换装原样");
  // v1.684.0 收藏结果诚实三分支：importFiles 单独计 failed（copyFile fail 不再跟着数没了），
  // onAdd 全失败红字说真相（典型：相册目录 200MB 配额满）/全太大红字点名/混合成功补报没存下来+太大的张数
  ok("gl.import-honest", galjs.indexOf("let failed = 0;") >= 0 && galjs.indexOf("failed += 1;") >= 0 && galjs.indexOf("return { ok, tooBig, failed };") >= 0 && galjs.indexOf("if (ok === 0 && failed > 0) {") >= 0 && galjs.indexOf("一张都没存下来，相册目录可能满了（200MB），删几张再试") >= 0 && galjs.indexOf("张太大（>10MB）没收藏") >= 0 && galjs.indexOf("rest.push(") >= 0 && galjs.indexOf("icon: rest.length ? \"none\" : \"success\"") >= 0, "收藏结果诚实三分支（v1.684.0）：全失败不再静默——loading 收起后一个字不说，用户不知道收藏死在哪，此后每次收藏都无声死掉（典型：相册目录 200MB 配额满）；copyFile fail 单独计 failed 不跟着太大数走没，全失败红字说真相、全太大红字点名张数、混合成功「已收藏 N 张，X 张没存下来，Y 张太大没收藏」不让绿灯盖掉失败——旧码 ok>0 且 tooBig>0 时也只报太大、丢了收藏数，一并修");
  // v1.685.0 相册批发部分失败诚实点名（v1.684 同族收口）：sendPhoto 逐张持久化失败不再静默蒸发
  ok("cd.send-honest", require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8").indexOf("let dropped = 0;") >= 0 && require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8").indexOf("else dropped += 1;") >= 0 && require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8").indexOf("张没存下来，其余已发出") >= 0, "相册批发部分失败诚实点名（v1.685.0，v1.684 相册收藏同族收口）：sendPhoto 逐张拷贝失败旧码只发落盘成功的、失败张数无声蒸发——用户不知道少的几张死在哪（典型：存储配额满），此后每批发照都少；dropped 单独计数，混合成功补红字「N 张没存下来，其余已发出」不让照发盖掉失败，全失败红字「没存下来」零落账口径原样（vd.send 锚不动）");
  // v1.670.0 下拉刷新家族收口（微信收藏页/聊天图片页下拉刷新 同构，朋友圈 v1.303.0 同款三行体）：
  // favorites/gallery 两页开 enablePullDownRefresh + onPullDownRefresh 重读本地账（无网络）——
  // 此前全仓只有 moments 有下拉刷新，收藏/相册下拉无响应是微信标配缺席
  ok("pd.fav-json", JSON.parse(read("miniprogram/pages/favorites/favorites.json")).enablePullDownRefresh === true, "收藏页 json 开下拉刷新（enablePullDownRefresh true），下拉出原生转圈不再无响应");
  ok("pd.fav-handler", read("miniprogram/pages/favorites/favorites.js").indexOf("onPullDownRefresh() {") >= 0 && read("miniprogram/pages/favorites/favorites.js").indexOf("this.refresh();") >= 0 && read("miniprogram/pages/favorites/favorites.js").indexOf("wx.stopPullDownRefresh();") >= 0, "收藏页 onPullDownRefresh 走 refresh 同链（含存储卫生顺跑）后 stopPullDownRefresh 收口，moments v1.303.0 家族同款");
  ok("pd.gal-json", JSON.parse(read("miniprogram/pages/gallery/gallery.json")).enablePullDownRefresh === true, "相册页 json 开下拉刷新，@navProfileBg 主题引用原样保留（audit.theme-ref-2 同锚不吃）");
  ok("pd.gal-handler", galjs.indexOf("onPullDownRefresh() {") >= 0 && galjs.indexOf("this.setData({ photos: store.loadGallery() });") >= 0 && galjs.indexOf("wx.stopPullDownRefresh();") >= 0, "相册页 onPullDownRefresh 重读本地账本对账后收口；多选态不重置（刷新只对账不重置视图，selSet 锚 path 身份稳定）");
})();

// ── v1.550.0 以下是新消息：微信回会话未读分割线 同构 ──
(() => {
  const fs = require("fs");
  const read = (p) => fs.readFileSync(__dirname + "/../" + p, "utf8");
  const chatjs = read("miniprogram/pages/chat/chat.js");
  // v1.550.0 断形：离开期间她落账的话（提醒补扫/夜间挂账补回）回来直接插账本尾无标记——
  // 微信进有未读的会话，未读堆首条上方插灰字「以下是新消息」+时刻，重进若无新未读即消
  ok("nm.anchor", chatjs.indexOf("this._newBase = this.resolveNewBase();") >= 0 && chatjs.indexOf("const ls = store.loadLastSeen();") >= 0 && chatjs.indexOf("return { tailId: list[li].id, ts: Date.now(), anchorId: m.id };") >= 0 && chatjs.indexOf('tailId: list.length ? list[list.length - 1].id : "",') >= 0, "锚源升级（v1.552.0）：lastSeen（贴底看到最新时存的账尾 ts）定位到真未读堆（hidden 落账/冷启带账）优先，缺失/无新账走兜底进页时刻账尾（v1.550.0 原语义），每次回来重算");
  ok("nm.rule", chatjs.indexOf('if (m.role !== "ai" || m.recalled) return;') >= 0 && chatjs.indexOf("if (bIdx < 0 || bIdx + 1 >= this.messages.length) return;") >= 0 && chatjs.indexOf('if (rid === undefined || !renderList[rid] || renderList[rid].kind !== "msg") return;') >= 0, "判定规则：快照尾锚后的第一条账本消息是她的普通气泡（role===\"ai\" 且未撤回）才标——你回来先发话（首条 user）就不标（分割线只属于进入时刻的未读堆），尾锚被删/窗口外/撤回灰字都不标");
  ok("nm.wire", chatjs.indexOf("this.markNewLine(renderList, indexById); // 以下是新消息（v1.550.0）：装配重算同款，快照尾锚后她先说的话上方插行") >= 0 && chatjs.indexOf('renderList.splice(rid, 0, { kind: "newmark", key: "newmark", text: "以下是新消息", time: time });') >= 0, "setMessages 装配末尾重判插行（时间条之后消息之前，微信同款贴着第一条新消息正上方），每次重装按 _newBase 重判——下一次 onShow 快照刷新旧行自然消失");
  ok("nm.idx-shift", chatjs.indexOf('for (const k in indexById) if (indexById[k] >= rid) indexById[k] += 1; // 插行补位（v1.210 more 条 unshift 同款）') >= 0 && chatjs.indexOf('for (const k in indexById) if (indexById[k] >= rid) indexById[k] += 1;') > chatjs.indexOf('renderList.splice(rid, 0, { kind: "newmark"'), "v1.599.0 断形（v1.303/v1.550 交互洞同株）：补回轮 aiMsg 首帧挂在未读分割线之后，插行不补位则 _renderIndex 停在插行前——流式 120ms 节流与 finish 落定更新写歪到分割线行，她的回复在屏上永远空白（账本有字屏上没字）；插行后分割线之后的行下标全体 +1，more 条 unshift 同款补法");
  ok("nm.ui", read("miniprogram/pages/chat/chat.wxml").indexOf("<view wx:elif=\"{{item.kind === 'newmark'}}\" class=\"new-line\"><text class=\"new-line-txt\">{{item.text}}</text><text class=\"new-line-time\">{{item.time}}</text></view>") >= 0 && read("miniprogram/pages/chat/chat.wxss").indexOf(".new-line {") >= 0 && read("miniprogram/pages/chat/chat.wxss").indexOf("justify-content: space-between;") >= 0 && read("miniprogram/pages/chat/chat.wxss").indexOf("var(--wx-fg-weak)") >= 0, "UI：灰字行居左「以下是新消息」+右侧时刻（微信同款），token 同 rem-line 灰字家族（--wx-fg-weak/24rpx），无点击不跳");
  ok("nm.seen", chatjs.indexOf("markUserSeen() {\n    const list = Array.isArray(this.messages) ? this.messages : [];") >= 0 && chatjs.indexOf("store.saveLastSeen(tail.ts);") >= 0 && (chatjs.match(/this\.markUserSeen\(\);/g) || []).length === 4 && chatjs.indexOf("if (this.data.follow) this.markUserSeen(); // 贴底离开=看到最新（v1.552.0）；翻历史离开=没看完，lastSeen 不动（微信红点语义同款）") >= 0, "看到 latest 收口四点：滚到底恢复/点浮条回底/贴底 onHide/onUnload——lastSeen 推到当前账尾（微信未读清零同款），不贴底离开=没看完不存；分割线撤除走 onShow 重判原机制不在此处");
  ok("nm.anchor-ui", chatjs.indexOf("this._newBase = this.resolveNewBase(history);") >= 0 && chatjs.indexOf("const rid = idx >= 0 ? (this.revealIndex(idx) || this._newBase.anchorId) : \"\";") >= 0 && chatjs.indexOf("this.setData({ follow: false, scrollInto: this._newBase.anchorId });") >= 0, "进页/回页有真未读堆不贴底：onLoad 首屏锚定（窗口外先扩窗同 revealIndex 同款）、onShow 回页 follow 时锚到第一条新消息（微信进有未读的会话停在未读堆首 同款），他在看历史（follow=false）就不拉");
  ok("nm.seen-reset", chatjs.indexOf("store.saveLastSeen(0); // lastSeen 跟着清（v1.552.0）") >= 0, "清空聊天记录 lastSeen 一并重置（回页走兜底快照）");
})();

// ── v1.10.0 她翻聊天记录：historySearch 检索 + chatFlow 围栏注入 ──
(() => {
  const fs = require("fs");
  const read = (p) => fs.readFileSync(__dirname + "/../" + p, "utf8");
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
  // 占位表情不冒充可搜文字（v1.568.0）：我侧发出的恒 [表情] 占位（v1.203.0 视频收窄同家族，
  // 微信不索引表情）不进可检索池；她跟甩的卡 content 是真实配文照收——搜「表情」只中配文卡
  const Hs = H.concat([
    { role: "user", content: "[表情]", imgPath: "wxfile://s.png", sticker: true, ts: 1700000022000 },
    { role: "ai", content: "这个表情包太可爱了", imgPath: "wxfile://h.png", sticker: true, ts: 1700000023000 }
  ]);
  const r7 = hs.searchHistory(Hs, "表情", { excludeCount: 0 });
  ok("hs.sticker-hs", r7 && r7.hits.length === 1 && r7.hits[0].text.indexOf("[表情]") < 0 && r7.hits[0].text.indexOf("可爱") >= 0, "占位表情不进池，她侧配文卡照收");
  // 占位录音不冒充文字（v1.568.0）：转写空落 [语音] 占位，语音 tab（search.js）早已把占位留空，
  // 引擎口径对齐同库一致；转写成功的录音 content 是转写文照收
  const Hv = H.concat([
    { role: "user", content: "[语音]", voicePath: "wxfile://v1.mp3", voiceSec: 3, ts: 1700000024000 },
    { role: "user", content: "明天记得带伞", voicePath: "wxfile://v2.mp3", voiceSec: 5, ts: 1700000025000 }
  ]);
  const r8 = hs.searchHistory(Hv, "语音", { excludeCount: 0 });
  ok("hs.voice-hs", r8 === null, "搜「语音」零命中：占位录音不进池");
  const r9 = hs.searchHistory(Hv, "带伞", { excludeCount: 0 });
  ok("hs.voice-transcript", r9 && r9.hits.length === 1 && r9.hits[0].text.indexOf("带伞") >= 0, "转写文录音照收");
  // 摘要占位字统一「[表情]」（v1.569.0）：日期下钻 dayPreview 此前硬编码「[表情包]」是家族漂移字
  //（置顶条 previewOf/合并卡 recordTextOf 都不这么写，微信占位字面就是「[表情]」）；改同 previewOf
  // 透传口径——我侧占位透传即同字、她侧配文照显
  const sjs = read("miniprogram/pages/search/search.js");
  ok("sd.sticker", sjs.indexOf('if (m.sticker) return (m.content || "").trim() || "[表情]";') >= 0 && sjs.indexOf('return "[表情包]"') < 0, "dayPreview 表情分支统一「[表情]」占位字，旧硬编码 return 行删除");
  // 卡片标签前缀不冒充可搜文字（v1.570.0）：五卡（文件/链接/名片/位置/歌曲）与骰子/猜拳 content 是
  // 「[标签] 信息」复合结构（v1.563.0 五卡占位展示同家族），匹配层剥前缀只对真实信息段——微信按
  // 文件名/标题搜卡不按标签搜（搜「文件」不该命中每张文件卡）；展示层（toHit→snippet）仍用
  // content 全文留占位有信息量。文字消息不动（用户手打「[xx]」开头照全文可搜）
  const Hc = H.concat([
    { role: "ai", content: "[文件] 合同.docx", file: { name: "合同.docx", sizeKB: 120 }, ts: 1700000026000 },
    { role: "user", content: "[链接] 桂林旅游攻略", link: { title: "桂林旅游攻略", from: "公众号" }, ts: 1700000027000 },
    { role: "user", content: "[骰子] 4", type: "dice", ts: 1700000028000 }
  ]);
  const rc1 = hs.searchHistory(Hc, "文件", { excludeCount: 0 });
  ok("hs.prefix-strip", rc1 === null, "搜「文件」零命中：占位标签不冒充可搜文字");
  const rc2 = hs.searchHistory(Hc, "合同", { excludeCount: 0 });
  ok("hs.prefix-name", rc2 && rc2.hits.length === 1 && rc2.hits[0].text.indexOf("[文件] 合同.docx") >= 0, "搜真实信息段命中，展示仍留「[标签] 信息」全文");
  const rc3 = hs.searchHistory(Hc, "攻略", { excludeCount: 0 });
  ok("hs.prefix-link", rc3 && rc3.hits.length === 1 && rc3.hits[0].text.indexOf("桂林旅游攻略") >= 0, "链接卡按标题搜");
  const rc4 = hs.searchHistory(Hc, "骰子", { excludeCount: 0 });
  ok("hs.prefix-dice", rc4 === null, "骰子占位标签不冒充可搜文字");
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
  // 前瞻召回接线：memoryBlock 带 now0（临窗判定与场景卷同一时刻）；v1.431.0 第 5 参 spot（位置块）收口为空串
  ok("tm.wire", cf.indexOf('memoryBlock(memory.loadMemory(), memory.loadProfile(), memory.loadPast(), undefined, "", now0)') >= 0, "chatFlow 接线：memoryBlock 六参全量，now0 同源，位置块退役");
})();

// ── v1.11.0 她的承诺账本：promises（Mirrai openLoops 反向）+ chatFlow.onAiReply 接线 ──
(() => {
  const fs = require("fs");
  const read = (p) => fs.readFileSync(__dirname + "/../" + p, "utf8");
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
  // v1.12.0 时点感知接线（v1.431.0 收口：actMoment/actLine 开场槽位退役，开场只带真数据热搜
  // 且被 tact 情绪低落窗 / repair 裂痕窗双闸拦下）+ onAiReply 必须真导出（v1.11.0 曾漏导出，页面调用 undefined 直接 TypeError）
  ok("audit.chatflow-greet-act", cf2.indexOf("trending.greetShare(now0)") >= 0 && cf2.indexOf("tact.downWindow(messages, now0) || repair.ruptureState(messages, now0)") >= 0);
  ok("audit.chatflow-onaireply-export", typeof require("../miniprogram/utils/chatFlow").onAiReply === "function");
})();

// ── v1.14.0 她知道今天什么日子：festivals 静态日历 + chatFlow 注入 ──
(() => {
  const fs2 = require("fs");
  const read2 = (p) => fs2.readFileSync(__dirname + "/../" + p, "utf8");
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
  const read3 = (p) => fs3.readFileSync(__dirname + "/../" + p, "utf8");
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
  const read4 = (p) => fs4.readFileSync(__dirname + "/../" + p, "utf8");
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
  const read5 = (p) => fs5.readFileSync(__dirname + "/../" + p, "utf8");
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

  // v1.479.0 长按删除自己的评论（微信长按自己的评论→删除 同构）：我的评论连名下紧跟的
  // 她的楼中楼回复（reply:1）一并删（楼没了回复没处挂），她的行不可删
  fd.save([{ id: pid, at: mkTs(13), text: "p", liked: 0, likeNote: null, comments: [
    { text: "我评一", at: t0, served: 1 },
    { text: "她回一", at: t0 + 60000, reply: 1 },
    { text: "我评二", at: t0 + 120000, served: 1 },
    { text: "她回二", at: t0 + 180000, reply: 1 },
    { text: "我评三", at: t0 + 240000, served: 1 }
  ] }]);
  ok("fd.rm-cmt", fd.removeComment("nope", 0) === 0
    && fd.removeComment(pid, 0) === 1
    && fd.load().find((p) => p.id === pid).comments.length === 3
    && fd.load().find((p) => p.id === pid).comments[0].text === "我评二"
    && fd.load().find((p) => p.id === pid).comments[2].text === "我评三"
    && fd.removeComment(pid, 1) === 0
    && fd.load().find((p) => p.id === pid).comments.length === 3, "长按删除自己的评论（feed.removeComment）：idx=0 删「我评一」连同紧跟的她的楼中楼回复「她回一」（楼没了回复没处挂）剩三条，idx=1 落在她的楼中楼回复「她回二」上拒删——别人的评论删不得，找不到动态返回 0");

  // v1.480.0 楼中楼回复她的回复（微信长按她的评论→回复 同构）：只回她的 reply:1 行，落
  // {text, at, reply: 2} 插到该楼紧跟条目连排尾部（楼中楼贴着楼）；她对我这条回复不再决策
  fd.save([{ id: pid, at: mkTs(13), text: "p", liked: 0, likeNote: null, comments: [
    { text: "我评一", at: t0, served: 1 },
    { text: "她回一", at: t0 + 60000, reply: 1 },
    { text: "我评二", at: t0 + 120000, served: 1 }
  ] }]);
  ok("fd.reply-add", fd.addReply(pid, 1, "回她一句", t0 + 300000) === 1
    && fd.load().find((p) => p.id === pid).comments.length === 4
    && fd.load().find((p) => p.id === pid).comments[2].text === "回她一句"
    && fd.load().find((p) => p.id === pid).comments[2].reply === 2
    && fd.load().find((p) => p.id === pid).comments[3].text === "我评二"
    && fd.addReply(pid, 0, "回自己", t0) === 0
    && fd.addReply(pid, 1, "   ", t0) === 0
    && fd.addReply("nope", 1, "x", t0) === 0, "楼中楼回复她的回复（feed.addReply）：只回她的 reply:1 行，落 reply:2 插到该楼紧跟条目连排尾部（楼中楼贴着楼，插完「我评二」顺延）——回自己的评论行/空白文案/不存在的动态都拒收");

  // v1.480.0 放行删除我自己的楼中楼回复：reply:2 单删，不连她的楼、不伤前后评论
  fd.save([{ id: pid, at: mkTs(13), text: "p", liked: 0, likeNote: null, comments: [
    { text: "我评一", at: t0, served: 1 },
    { text: "她回一", at: t0 + 60000, reply: 1 },
    { text: "我回一", at: t0 + 180000, reply: 2 },
    { text: "我评二", at: t0 + 240000, served: 1 }
  ] }]);
  ok("fd.rm-reply2", fd.removeComment(pid, 2) === 1
    && fd.load().find((p) => p.id === pid).comments.length === 3
    && fd.load().find((p) => p.id === pid).comments[1].text === "她回一"
    && fd.load().find((p) => p.id === pid).comments[2].text === "我评二", "删除我自己的楼中楼回复（feed.removeComment reply:2 支路）：单删不连她的楼，前后评论不受牵连——说错话能收回，v1.479.0 口径「楼里只进不出」补全");

  // v1.639.0 账本回同步同族（窗前下标盲用收编）：确认弹窗/回复框是分钟级用户窗，窗里另一
  // 实例插过评论时窗前 idx 错位——原位不符按长按快照 {text,at,reply} 就近重定位，找不到
  // 放弃不硬删错行/不落错楼；snap 缺省走旧盲下标（上两钉的老调用兼容）
  fd.save([{ id: pid, at: mkTs(13), text: "p", liked: 0, likeNote: null, comments: [
    { text: "插话", at: t0 + 5000, served: 0 },
    { text: "我评一", at: t0, served: 1 },
    { text: "她回一", at: t0 + 60000, reply: 1 },
    { text: "我评二", at: t0 + 120000, served: 1 }
  ] }]);
  ok("fd.snap-reloc", fd.addReply(pid, 1, "回对楼", t0 + 300000, { text: "她回一", at: t0 + 60000, reply: 1 }) === 1
    && fd.load().find((p) => p.id === pid).comments.length === 5
    && fd.load().find((p) => p.id === pid).comments[3].text === "回对楼"
    && fd.load().find((p) => p.id === pid).comments[4].text === "我评二"
    && fd.removeComment(pid, 0, { text: "我评一", at: t0, reply: 0 }) === 1
    && fd.load().find((p) => p.id === pid).comments.length === 2
    && fd.load().find((p) => p.id === pid).comments[0].text === "插话"
    && fd.load().find((p) => p.id === pid).comments[1].text === "我评二"
    && fd.removeComment(pid, 0, { text: "不存在的", at: t0, reply: 0 }) === 0
    && fd.addReply(pid, 0, "落空", t0 + 1, { text: "不存在的", at: t0, reply: 1 }) === 0
    && fd.load().find((p) => p.id === pid).comments.length === 2, "窗前下标盲用收编·她的动态口（feed.removeComment/addReply，v1.639.0 账本回同步同族）：确认弹窗/回复输入框分钟级窗里另一实例插过评论，窗前 idx 错位——原位不符按长按快照 {text,at,reply} 就近重定位（回复贴回她回一的楼、删除我评一连名下楼），快照在窗里已被删放弃本口不硬删错行/不落错楼");


  // v1.431.0 去虚构：fd.block「他看到你的朋友圈了」注入整体退役——点赞/评论账只喂 moments 页
  // UI（她下轮聊天不再「看到」），导出已摘除
  ok("fd.block-retired", typeof fd.block === "undefined");
  wx.setStorageSync(fd.KEY, []);

  // 接线审计：pageOpen 惰性补发保留；buildPayload 注入退役；moments 页互动 UI 契约
  const cf6 = read5("miniprogram/utils/chatFlow.js");
  ok("audit.chatflow-feed", (cf6.indexOf("require(\"./feed\")") >= 0 || cf6.indexOf("socialDomain.feed") >= 0) && cf6.indexOf("feed.refresh(") >= 0 && cf6.indexOf("feed.block") < 0);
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
  ok("fd.cf-payload-clean", sysOf(payload).indexOf("【他看到你的朋友圈了】") < 0 && sysOf(payload).indexOf("下班了！") < 0 && sysOf(payload).indexOf("又吃好的") < 0); // v1.431.0：feed 账不再进 prompt（她不「看到」），只在 moments 页渲染
  wx.setStorageSync(fd.KEY, []);
  store.clearHistory();
});

asyncTests.push(async function testFriendsPayload() {
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const store = require("../miniprogram/utils/store");
  const oldFriendsKey = "aigf_friends";
  const now = new Date("2026-11-26T20:00:00").getTime();
  wx.setStorageSync(oldFriendsKey, [{ id: "p", who: "老白", text: "跟老白互批图", at: now, served: 0 }]);
  const payload = await chatFlow.buildPayload(
    { personaPrompt: "人设", contextLimit: 20, bridgePin: "k" },
    [{ role: "user", content: "老白最近怎么样", ts: now }],
    async () => "", "", now
  );
  ok("fr.cf-payload-retired", sysOf(payload).indexOf("【你的朋友们】") < 0 && sysOf(payload).indexOf("【他提到了老白】") < 0); // v1.431.0：朋友圈账双注入退役，负例钉死

  // greetCheck 接线（v1.431.0 收口）：开场槽位不再带朋友动态（不编「她的社交生活」），也不消费账本
  wx.setStorageSync(oldFriendsKey, [{ id: "g", who: "默默", text: "跟默默吃了火锅", at: now - 3600000, served: 0 }]);
  const mg = [{ role: "user", content: "在忙吗", ts: now - 5 * 3600 * 1000 }];
  const gr = chatFlow.greetCheck({ valence: 0.2, energy: 0.6, tier: 1, events: [] }, mg, 0, now);
  ok("fr.cf-greet-retired", gr && gr.sysExtra.indexOf("跟默默吃了火锅") < 0);
  ok("fr.cf-greet-unserved", wx.getStorageSync(oldFriendsKey).find((x) => x.id === "g").served === 0);
  wx.removeStorageSync(oldFriendsKey);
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
  const cfPm = fsPm.readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  const pagePm = fsPm.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8");
  ok("audit.chatflow-photomem", cfPm.indexOf('require("./photoMemory")') >= 0 && cfPm.indexOf("photoMemory.fromDescription(settings, desc, now0, \"\")") >= 0 && cfPm.indexOf("const fuBlock = followup.block(now0)") >= 0 && cfPm.indexOf("photoMemory.block(now0, \"\")") >= 0 && cfPm.indexOf("photoMemory.selectPhoto(triggerText, now0, \"\")") >= 0); // v1.431.0 三处调用点的 spot 参数退役为空串（地点钩子去虚构）
  ok("audit.chat-photomem", pagePm.indexOf("chatFlow.onPhotoDescribed(this.settings, desc)") >= 0);

  wx.setStorageSync(pm.KEY, []);
  wx.setStorageSync(fu.KEY, []);
  store.clearHistory();
  requestHandler = null;
  delete wx.request; // 还原，不影响其他用例
});


// ═══ testJokes 退役（v1.431.0 去虚构收口）：jokes 翻梗账本（挖掘/召回/双块注入/互斥门控）
// 整体退役——段子是编出来的「她刚看到」，不是真实互动；模块与 chatFlow 接线同摘，
// tc/wl/rp 三段的 *-jokes-retired 负例守门代其守门。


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
    // 撤档通道（v1.614.0）：DELETE /facts?source= 按 source 整源撤——上游整表改数据
    // （contacts/friends id 重发号）后的幽灵清口；未知 source 幂等 removed=0
    const d1 = await reqHp(base + "/facts?source=healthlog", "DELETE");
    eq("his.delete-ok", d1.ok, true);
    eq("his.delete-removed", d1.removed, 1); // healthlog 同 key 两条幂等后存 1 条，全撤
    const g3 = await reqHp(base + "/profile", "GET");
    eq("his.delete-after-count", g3.count, 1);
    eq("his.delete-after-fact", g3.facts[0].fact, "他写了一篇关于数据接入的文章");
    const d2 = await reqHp(base + "/facts?source=nosuch", "DELETE");
    eq("his.delete-absent", d2.removed, 0); // 不存在的源零害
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
  const hit = hisData.hisLoreBlock(["最近腰又疼了"], cur);
  ok("his.block-body-hit", hit.indexOf("【你的身体】") >= 0 && hit.indexOf("腰痛缓解了") >= 0); // 卷名「你的X」（v1.430.0 数字人架构：AI 就是档案主人）
  eq("his.block-skip-blog", hit.indexOf("【你的作品】") >= 0, false); // 没聊作品不注入
  const miss = hisData.hisLoreBlock(["今天天气真好"], cur);
  ok("his.block-misc-fallback", miss.indexOf("【你的近况】") >= 0 && miss.indexOf("缺 id 也收") >= 0);
  ok("his.block-nofact", hisData.hisLoreBlock(["腰疼"], []) === "");
  // 纯图轮零 query（v1.613.0）：他发图一个字没说，档案不该整块缺席——空 text 等于零命中
  // 口径，走 misc 兜底卷（她的近况照常在场）；零数据照旧零注入
  const pf = hisData.hisLoreBlock([], cur);
  ok("his.block-photo-fallback", pf.indexOf("【你的近况】") >= 0 && pf.indexOf("缺 id 也收") >= 0);
  eq("his.block-photo-nodata", hisData.hisLoreBlock([], []), "");

  // 事实级命中（v1.429.13 Neon 全库接入配套）：卷词表没聊到但点名了库里实体也能捞出——
  // 「理论上问到的库内数据必可达」。学历事实属 work 卷，问句不踩 work 词表，走 matched 通道
  const RESUME_FACT = { source: "resume", category: "work", key: "resume:6", fact: "他高中就读于南昌市外国语学校", ts: 1514764800000 };
  eq("his.match-picked", hisData.matchedFacts("他高中在哪读的", [RESUME_FACT]).length, 1); // 他高/高中 两 gram 重合
  eq("his.match-clean", hisData.matchedFacts("今天天气真好", [RESUME_FACT]).length, 0); // 零重合不乱捞
  const mh = hisData.hisLoreBlock(["他高中在哪读的"], [RESUME_FACT]);
  ok("his.block-entity-hit", mh.indexOf("南昌市外国语学校") >= 0 && mh.indexOf("【你的工作】") < 0, "实体命中走 matched 块，卷词表零命中不注入 work 卷");
  ok("his.block-entity-clean", hisData.hisLoreBlock(["今天天气真好"], [RESUME_FACT]).indexOf("南昌市外国语学校") < 0, "问句与实体零重合不注入");

  // contact 卷家人词（v1.431.9 探针回归钉）：家人事实（族记关系/称呼）就住 contact 源，
  // 旧词表只有通讯录动作词——问「你爸妈是做什么的」零命中不注入，模型两轮编的职业还不一样
  const CONTACT_KEYS = hisData.CATALOG.contact.keys;
  ok("his.contact-family-keys", ["爸妈|父母|家人", "爷爷|奶奶", "哥|弟|姐|妹"].every((g) => new RegExp(g).test(CONTACT_KEYS)) && CONTACT_KEYS.indexOf("联系") >= 0, "contact 卷触发词含家人称谓词，家人话题必走卷注入");

  // 3.5) 身份预设（v1.430.0 数字人架构）：AI=档案主人本人，聊天另一端是可换预设——
  //      默认女朋友；换预设只改「你们的关系」层，档案事实永远第一人称属于 AI
  const roles = require("../miniprogram/utils/roles.js");
  delete storage.aigf_chat_role; // 清残留，从默认态起测
  eq("role.default", roles.loadRole(), "girlfriend");
  eq("role.block-default", roles.roleBlock().indexOf("你的女朋友") >= 0, true);
  eq("role.block-anchor", roles.roleBlock().indexOf("【你们的关系】") >= 0, true); // sysCore 身份层
  roles.saveRole("older-brother");
  eq("role.save-load", roles.loadRole(), "older-brother");
  eq("role.block-brother", roles.roleBlock().indexOf("你的哥哥") >= 0 && roles.roleBlock().indexOf("女朋友") < 0, true);
  // v1.431.9 身份锚：探针两轮实测模型把「正在跟你聊天的人是XX」安到自己头上（问你是男
  // 是女答「女的啊」），块里补两侧钉死——预设描述对方、AI 恒为档案本人且男的
  ok("role.anchor-side", roles.roleBlock().indexOf("不是你的") >= 0 && roles.roleBlock().indexOf("本人，男的") >= 0, "身份两侧钉死：预设说的是对方、AI 恒为档案本人男的（堵性别漂移）");
  eq("role.block-brother-factfree", roles.roleBlock().indexOf("事实") < 0 && roles.roleBlock().indexOf("吃过") < 0, true); // 关系层只带身份锚不带档案事实（v1.431.9 提「档案」仅作身份指针）
  roles.saveRole("不存在的key");
  eq("role.unknown-fallback", roles.loadRole(), "girlfriend"); // 未知 key 兜底默认
  roles.saveRole("mother");
  eq("role.block-mother", roles.roleBlock().indexOf("你的妈妈") >= 0, true);
  roles.saveRole("girlfriend"); // 还原默认态
  eq("role.restore", roles.loadRole(), "girlfriend");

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
  storage.aigf_bridge_base = "";
  eq("his.bridge-reset", hisData.loadBridgeBase(), "https://aigf.tuqingyu.xyz");
  delete global.wx.getDeviceInfo; // 摘桩回真机口径
  delete storage.aigf_bridge_base; // 清残留，后续用例不受影响

  // 5) bridgePin 存取（v1.425.0 零配置化：默认内置 DEFAULT_BRIDGE_PIN，没配/配空一律落
  //    默认——设置页存空也不会把聊天掐死；换密码在设置页覆盖后需同步 Worker AIGF_PIN）
  delete storage.aigf_bridge_pin; // 先摘掉套件级 seed，还原"未配置"口径
  eq("his.pin-default", hisData.loadBridgePin(), hisData.DEFAULT_BRIDGE_PIN);
  ok("his.pin-default-nonempty", typeof hisData.DEFAULT_BRIDGE_PIN === "string" && hisData.DEFAULT_BRIDGE_PIN.length >= 32, "内置默认非空（与 Worker secret AIGF_PIN 同值）");
  storage.aigf_bridge_pin = "";
  eq("his.pin-reset", hisData.loadBridgePin(), hisData.DEFAULT_BRIDGE_PIN);
  storage.aigf_bridge_pin = "smoke-pin"; // seed 还原，后续 guard/chatReady 用例继续放行
  delete storage[hisData.SYNC_KEY];
});

// secret.js 生产包守门（v1.431.4 教训钉）：e2e 注入器强杀残留会把测试模型名带进上传包
// （v1.431.2/1.431.3 就这么带上去的——上游 400，真机端表现即「网络开小差」气泡，与网络
// 无关）。三特征：注入注释标记、glm-5.3-flash、model 覆盖字段，生产包一律不许出现。
const secretSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/secret.js", "utf8");
ok("me.secret-production-guard", secretSrc.indexOf("临时测试配置") < 0 && secretSrc.indexOf("glm-5.3-flash") < 0 && secretSrc.indexOf("model:") < 0, "secret.js 不带测试模型名/注入标记/model 覆盖（model 走 BASE_DEFAULTS）");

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
  ok("his.cf-inject", sysOf(p).indexOf("他的档案") >= 0 && sysOf(p).indexOf("【你的身体】") >= 0 && sysOf(p).indexOf("腰痛缓解了") >= 0);
  // 没聊作品时 blog 卷不进
  eq("his.cf-skip-blog", sysOf(p).indexOf("【你的作品】") >= 0, false);
  // 零数据零注入：档案卷块不出现在 sys（v1.431.9 指纹改卷块导语——roleBlock 身份锚
  // 现在合法引用「他的档案」四个字，零数据也该有身份层，不能再拿它当档案指纹）
  wx.setStorageSync(hisData.SYNC_KEY, []);
  store.saveHistory([{ role: "user", content: "腰又疼了", ts: Date.now() }]);
  const p2 = await chatFlow.buildPayload(SET, store.loadHistory(), () => "", "", Date.now() + 20);
  eq("his.cf-empty", sysOf(p2).indexOf("与现在话题相关的真实记录"), -1);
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

asyncTests.push(async function testPayloadSnapshots() {
  const chatFlow = require("../miniprogram/utils/chatFlow");
  const { SYNC_KEY } = require("../miniprogram/utils/hisData");
  const { WEATHER_KEY } = require("../miniprogram/utils/geo");
  const now = Date.now();
  const previousFacts = wx.getStorageSync(SYNC_KEY);
  const previousWeather = wx.getStorageSync(WEATHER_KEY);
  const getStorageSync = wx.getStorageSync;
  const request = wx.request;
  const reads = { [SYNC_KEY]: 0, [WEATHER_KEY]: 0 };
  const articleUrls = [];
  try {
    wx.setStorageSync(SYNC_KEY, [
      { key: "post:7", category: "blog", fact: "旧版海岛文章 https://example.com/old", ts: now - 1000 },
      { key: "post:7", category: "blog", fact: "新版海岛文章 https://example.com/new", ts: now }
    ]);
    wx.setStorageSync(WEATHER_KEY, { at: now, city: "成都", cond: "晴", temp: 19 });
    wx.getStorageSync = (key) => {
      if (Object.prototype.hasOwnProperty.call(reads, key)) reads[key] += 1;
      return getStorageSync(key);
    };
    wx.request = (options) => {
      articleUrls.push(new URL(options.url).searchParams.get("url"));
      options.success({ statusCode: 200, data: { text: "这是更新后的海岛正文。" } });
    };
    const history = [
      { role: "user", content: "你写的海岛文章" },
      { role: "ai", content: "我记得那篇" },
      { role: "ai", content: "失败的回复", failed: true },
      { role: "user", content: "现在几度" }
    ];
    const payload = await chatFlow.buildPayload({ personaPrompt: "", contextLimit: 2 }, history, null, "", now);
    eq("payload.window", JSON.stringify(payload.messages.map((m) => m.content)), JSON.stringify(["我记得那篇", "现在几度"]));
    eq("payload.facts-read", reads[SYNC_KEY], 1);
    eq("payload.weather-read", reads[WEATHER_KEY], 1);
    eq("payload.article-picked", articleUrls.join(","), "https://example.com/new");
    const system = sysOf(payload);
    ok("payload.fact-current", system.includes("新版海岛文章") && !system.includes("旧版海岛文章") && system.includes("这是更新后的海岛正文。"));
    ok("payload.same-weather", payload.core.includes("19 度") && payload.softs.some((block) => block.includes("19")));
  } finally {
    wx.getStorageSync = getStorageSync;
    wx.request = request;
    if (previousFacts === "") wx.removeStorageSync(SYNC_KEY);
    else wx.setStorageSync(SYNC_KEY, previousFacts);
    if (previousWeather === "") wx.removeStorageSync(WEATHER_KEY);
    else wx.setStorageSync(WEATHER_KEY, previousWeather);
  }
});

asyncTests.push(async function testArticleWwwLink() {
  // 文章注入认 www. 裸域事实（v1.660.0，v1.657/659 链接族同口径收尾）：档案里写
  // 「我的博客 www.tuqingyu.xyz/island」此前 URL_RE 只认 http(s)://，事实被当纯文本，
  // 话题踩中也不抓正文。修后：www. 事实照样进候选，抓取侧按 markdown /^www\./i
  // 同款补 https:// scheme（原文保留不折），大写 WWW. 同补。
  const request = wx.request;
  const urls = [];
  wx.request = (options) => {
    urls.push(new URL(options.url).searchParams.get("url"));
    options.success({ statusCode: 200, data: { text: "海岛正文内容。" } });
  };
  try {
    const b1 = await hisData.articleBlock(
      "你写的海岛攻略",
      [{ key: "p:1", category: "blog", fact: "我写的海岛攻略 www.tuqingyu.xyz/island", ts: 10 }]
    );
    ok("his.www-picked", b1.indexOf("www.tuqingyu.xyz/island") >= 0 && b1.indexOf("海岛正文内容") >= 0);
    eq("his.www-scheme", urls.join(","), "https://www.tuqingyu.xyz/island");

    urls.length = 0;
    await hisData.articleBlock(
      "你的跑步文章",
      [{ key: "p:2", category: "blog", fact: "跑步心得 WWW.EXAMPLE.COM/run", ts: 20 }]
    );
    eq("his.www-upper", urls.join(","), "https://WWW.EXAMPLE.COM/run");

    urls.length = 0;
    const b2 = await hisData.articleBlock(
      "海岛攻略",
      [{ key: "p:3", category: "blog", fact: "我写过一篇海岛攻略，没带链接", ts: 30 }]
    );
    eq("his.no-link-skip", b2 + urls.join(","), "");
  } finally {
    wx.request = request;
  }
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
  // 接线锚点：chat 每轮 hisData.autoSync（v1.181.0 静默增量，限流 6h 失败零打扰），?since= 水位住 hisData 层
  const chatSrc = fsSd.readFileSync(rootSd + "/miniprogram/pages/chat/chat.js", "utf-8");
  ok("his.chat-autosync", chatSrc.indexOf("hisData.autoSync()") >= 0);
  const hisSrc = fsSd.readFileSync(rootSd + "/miniprogram/utils/hisData.js", "utf-8");
  ok("his.delta-core", hisSrc.indexOf("?since=") >= 0 && hisSrc.indexOf("loadSyncTs()") >= 0 && hisSrc.indexOf("mergeProfile(res.data)") >= 0 && hisSrc.indexOf("saveSyncTs(m.maxTs || sinceTs)") >= 0);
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
});

asyncTests.push(async function testRegenerate() {
  // v1.185.0 重新生成她的最后一条回复（chatgpt-web regenerate 同构）：页面 wx 胶水层，源码锚点审计
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const session = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatSession.js", "utf-8");
  ok("rg.sheet", src.indexOf("onAiMsgLongPress") >= 0 && src.indexOf("wx.showActionSheet") >= 0 && src.indexOf('items.push("重新生成")') >= 0);
  ok("rg.last-guard", src.indexOf("const last = this.messages[this.messages.length - 1];") >= 0 && src.indexOf("last.id !== m.id") >= 0);
  ok("rg.streaming-guard", src.indexOf("if (!this.data.streaming) {") >= 0 && src.indexOf('if (last && last.id === m.id && isTextReply) items.push("重新生成")') >= 0);
  // v1.578.0 纯文本回复才出重新生成/继续：媒体/卡牌条不收进变体库——「[表情]」「[视频]」
  // 裸占位滑回旧变体时 m.content=variants[idx] 写回文本气泡并落账进模型上下文（v1.577 同家族）
  ok("rg.text-only", src.indexOf('const isTextReply = !m.sticker && !m.imgPath && !m.voicePath && !m.videoPath && !isCardMsg(m);') >= 0 && src.indexOf('if (last && last.id === m.id && isTextReply) items.push("继续")') >= 0, "重新生成/继续同守卫 isTextReply（媒体/卡牌条不出）：占位不冒充可续写/可变体文本，她的 TTS 语音滑回只剩转写文音频丢失，媒体回复没有纯文本变体语义");
  ok("rg.resend", (src.indexOf("const history = this.messages.slice(0, -1);") >= 0 && src.indexOf("store.saveHistory(history);") >= 0 && src.indexOf("this.requestAi(history);") >= 0) || (src.indexOf("prepareRegeneration") >= 0 && session.indexOf("history: list.slice(0, -1)") >= 0 && src.indexOf("this.requestAi(next.history);") >= 0 && src.indexOf("摘原回复前先读当下账本") >= 0)); // v1.641.0 账本写入锚随对位摘除换装移交（见 sync.regen-align）
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("rg.wxml-hook", wxml.indexOf('bindlongpress="onAiMsgLongPress"') >= 0 && wxml.indexOf('bindlongpress="onUserMsgLongPress"') >= 0); // 她的走菜单，他的走复制/撤回菜单
});

asyncTests.push(async function testRecall() {
  // v1.187.0 撤回（微信原生 2 分钟撤回同构）：页面 wx 胶水层，源码锚点审计
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("rc.menu", src.indexOf("onUserMsgLongPress") >= 0 && src.indexOf('items.push("撤回")') >= 0 && src.indexOf("m.recalled") >= 0);
  ok("rc.two-min", src.indexOf("Date.now() - m.ts < 2 * 60 * 1000") >= 0);
  ok("rc.swap", src.indexOf('m.content = "你撤回了一条消息";') >= 0 && src.indexOf("m.recalled = true;") >= 0 && src.indexOf('m.imgPath = "";') >= 0 && src.indexOf('m.quote = "";') >= 0);
  ok("rc.persist", src.indexOf("撤回对位落账（v1.636.0") >= 0 && src.indexOf("fresh[hit].recalledAt = m.recalledAt;") >= 0 && src.indexOf('title: "已撤回"') >= 0, "撤回落账对位补丁（v1.636.0 改态五口对位见 sync.recall-align，钉锚随换装移交）：裸存旧镜像整本覆写会蒸发另一实例条目，改前三元原位补丁撤回字段组");
  // 删除（v1.529.0，微信长按→删除 同构）：2 分钟撤回窗过后长按自己消息同位次出「删除」
  // （8.x 撤回/删除同槽互换，窗内以撤回为主不出删除）——此前窗后只剩多选批量删，单独入口缺着
  ok("rc.del", src.indexOf('else items.push("删除");') >= 0 && src.indexOf('if (pick === "删除") this.delUserMsg(m);') >= 0 && src.indexOf("delUserMsg(m) {") >= 0 && src.indexOf('title: "删除这条消息"') >= 0 && src.indexOf('this.setMessages(this.messages); // 分页渲染下重装窗口（v1.210.0），时间条重算') >= 0 && src.indexOf("delReply(m) {") >= 0, "撤回槽位换删+delUserMsg 二次确认落账（delReply 同款口径：播放中语音先停、refreshPin 置顶校验、媒体文件不删由孤儿回收兜底），流式中拦");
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
  ok("sp.menu", src.indexOf('items = ["收藏", "保存图片", "提取文字", "添加到表情"];') >= 0 && src.indexOf("} else if (m.imgPath) {") >= 0, "纯图分支在复制/收藏前拦截（v1.445.0 起带提取文字项，v1.461.0 起带添加到表情，ocr.wire 同域）");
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
  ok("sh.page-glue", page.indexOf("hs.searchHistory(history, q, { limit: 50 })") >= 0 && (page.indexOf('wx.setStorageSync("searchJump"') >= 0 || page.indexOf("searchSession.putJump(index, store.loadHistory()[index])") >= 0) && page.indexOf("handoffs.backToChat(); // 栈深自适应（v1.603.0）") >= 0 && page.indexOf("const snip = hs.makeSnippet(h.text, q)") >= 0 && page.indexOf("parts: hs.highlight(snip, q)") >= 0);
  const appJson = JSON.parse(require("fs").readFileSync(__dirname + "/../miniprogram/app.json", "utf-8"));
  ok("sh.register", appJson.pages.indexOf("pages/search/search") >= 0);
  const profileJs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/profile/profile.js", "utf-8");
  const profileWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/profile/profile.wxml", "utf-8");
  const chatEntryWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf8");
  ok("sh.entry", profileJs.indexOf("goSearch") >= 0 && chatEntryWxml.indexOf('bindtap="goSearch"') >= 0 && chatEntryWxml.indexOf("查找聊天") >= 0);
  // 她的状态档接线（v1.408.0）：profile 页 onShow 吃 schedule.herStatus，wxml 状态行置顶「更多信息」
  // 聊天页：onShow 消费 searchJump 定位消息，气泡挂 id 供 scroll-into-view
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("sh.jump-glue", src.indexOf("consumeSearchJump()") >= 0 && (src.indexOf('wx.getStorageSync("searchJump")') >= 0 || src.indexOf('handoffs.take("searchJump")') >= 0) && src.indexOf("scrollInto: id || m.id") >= 0);
  // v1.632.0 搜索跳转快照对位（账本回同步同族）：searchJump 键挂箱延迟引爆（v1.603.0 栈深
  // 自适应注释自认）+storage 持久化横跨冷启，窗口里账本可任意变动——裸下标盲跳跳错条
  // （闪烁还强化「就是这条」的错误认知）或账本变短落空（键已被 take，点搜索结果没反应）。
  // 微信搜一搜点结果必跳到那条消息。
  const sess = require("fs").readFileSync(__dirname + "/../miniprogram/application/searchSession.js", "utf-8");
  ok("sh.jump-snap", page.indexOf("// 身份快照（v1.632.0）：键挂箱延迟引爆窗口里账本可变动，消费端按快照对位不盲跳") >= 0 && page.indexOf("searchSession.putJump(index, store.loadHistory()[index]);") >= 0 && sess.indexOf("function putJump(index, m) {") >= 0 && sess.indexOf('handoffs.put("searchJump", { index, role: m && m.role, content: m && m.content, ts: m && m.ts });') >= 0, "put 端身份快照（v1.632.0）：jumpBack 把账本对象 role/content/ts 三元一并交箱——账本条目无稳定 id（ts 同毫秒可撞但撞时 role+content 仍稳），消费端才有认回同条的本钱");
  ok("sh.jump-align", src.indexOf("let idx = jump.index;") >= 0 && src.indexOf("if (jump.role == null) {") >= 0 && src.indexOf("x.role === jump.role && x.content === jump.content && x.ts === jump.ts") >= 0 && src.indexOf("if (idx < 0) return;") > src.indexOf("findIndex((x) => x.role === jump.role"), "消费端对位三态（v1.632.0）：原位快照恒等照跳（尾追加不影响旧下标零触发）/原位不符按快照重定位（中段删除错位救回）/账里无此条静默放弃（清空/删除后引爆不跳错条不落空），take 仍前置（unloaded 场景键消耗即终，v1.592 家族口径）；升级残留无快照旧键退回盲跳（有对象才跳）");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("sh.wxml-id", wxml.indexOf('id="{{item.msg.id}}"') >= 0, "消息气泡挂元素 id，scroll-into-view 可定位");
  // 查找聊天记录「图片」分类（v1.197.0，微信搜索页「全部/图片」tab 同构）：
  // tab 切换免关键词出照片墙（倒序最新在前，表情包不算图片），点图与文字结果走同一跳转通道
  ok("si.tab", page.indexOf('tab: "all"') >= 0 && page.indexOf("onTabTap") >= 0 && page.indexOf('if (tab === "img") this.collectPhotos()') >= 0, "tab 态+图片 tab 立即收集");
  ok("si.collect", page.indexOf(".filter((p) => p.imgPath && !p.sticker && p.ts >= cutoff)") >= 0 && page.indexOf("sticker: m.sticker || false") >= 0 && page.indexOf(".reverse()") >= 0 && page.indexOf('who: m.role === "user" ? "我" : (config.loadSettings().personaName || "TA")') >= 0, "照片墙收账本带图消息（表情包不算图片——v1.671.0 修 v1.197 起 map 漏带 sticker、!p.sticker 恒真表情包一直混墙的原样破：map 透传 sticker 才真排除），倒序最新在前；署名取 personaName（v1.431.0 去虚构）；ts 随行带出供时间窗口过滤");
  ok("si.jump", page.split("jumpBack(").length - 1 >= 3 && (page.indexOf('wx.setStorageSync("searchJump", { index })') >= 0 || page.indexOf("searchSession.putJump(index, store.loadHistory()[index])") >= 0), "onResultTap/onPhotoTap 共用 jumpBack，一个 storage 交接通道（v1.632.0 起带身份快照）");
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
  // 查找聊天记录「语音」分类（v1.446.0，微信搜索页语音 tab 同构）：账本全部语音消息
  // 倒序列出（她念的 TTS+我发的录音），行内 chip 直接播（翻到就想听不该逼用户跳回），
  // 播放态 chip 高亮，点行跳回原消息与结果/照片/日子同一 jumpBack
  ok("vs.tab", spage.indexOf('if (tab === "voice") this.collectVoices()') >= 0 && spage.indexOf("voices: []") >= 0 && spage.indexOf('if (this.data.tab === "voice") this.stopVoice()') >= 0, "语音 tab 切换即收集，离开语音 tab 停掉播放");
  ok("vs.collect", spage.indexOf(".filter((v) => history[v.index].voicePath)") >= 0 && spage.indexOf(".reverse()") >= 0 && spage.indexOf('m.content === "[语音]" ? "" : (m.content || "")') >= 0, "语音列表收账本带 voicePath 消息（撤回已清空天然不出现），[语音] 占位不冒充文字，倒序最新在前");
  ok("vs.play", spage.indexOf("wx.createInnerAudioContext()") >= 0 && spage.indexOf("audio.src = m.voicePath") >= 0 && spage.indexOf("onEnded") >= 0 && spage.indexOf("this.audio.stop()") >= 0 && spage.indexOf("this.audio.destroy()") >= 0, "行内播放单例：src 指账本 voicePath，播完/出错复位，停止销毁收口");
  ok("vs.stophide", spage.indexOf("onHide() {\n    // 试听中切走先停播（v1.628.0，微信语音离开会话即停 同构") >= 0 && spage.indexOf("this.stopVoice();\n  },\n\n  onUnload() {\n    this.stopVoice();") >= 0, "试听中切走先停播（v1.628.0，无主之声家族第六员——chat 页 v1.593 收播放/favorites 页 onHide 停播同款先例）：搜索页是她发的长语音试听页，播放 1-2 分钟很正常，试听中切后台（Home/锁屏/切别的 app）页面隐没，音频在背后继续无主播；stopVoice 连 playingVoice 态一并清，回页试听条不带残留高亮；注释原话「跳转/切 tab/离页统一走 stopVoice 收口」，跳转（jumpBack navigateBack→onUnload）/切 tab（vs.tab）/onUnload 全收，唯独 onHide 没挂——补齐注释承诺的最后一格");
  // v1.629.0 设置页试听同族收口（无主之声家族第七员）
  const setHide = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  ok("vs.tonehide", setHide.indexOf("stopTonePrev() {") >= 0 && setHide.indexOf("onHide() {\n    // 试听中切走先停播（v1.629.0") >= 0 && setHide.indexOf("this.stopTonePrev();\n  },\n\n  onUnload()") >= 0, "设置页提示音试听切走先停播（v1.629.0，无主之声家族第七员——v1.628 搜索页同款先例）：换提示音试听（v1.538.0 即用即建即毁，onUnload 兜底）时 navigateTo 资料页/锁屏/切别的 app，页面隐没不走 onUnload——铃声从别的页面背后继续响到播完；stopTonePrev 统一收口 onHide/onUnload 双挂幂等，无试听恒零触发");
  ok("vs.wxml", searchWxml.indexOf('data-tab="voice"') >= 0 && searchWxml.indexOf("wx:elif=\"{{tab === 'date'}}\"") >= 0 && searchWxml.indexOf('catchtap="playVoice"') >= 0 && searchWxml.indexOf('bindtap="onVoiceTap"') >= 0, "第四 tab+date 改显式 elif+新语音块收尾，chip catchtap 播放与整行跳回互不串扰");
  ok("vs.wxss", searchWxss.indexOf(".search-voice-chip") >= 0 && searchWxss.indexOf(".search-voice-chip.playing") >= 0 && searchWxss.indexOf("var(--wx-brand)") >= 0, "语音胶囊样式，播放中绿底高亮");
  // 查找聊天记录「链接/文件」分类（v1.447.0，微信搜索页链接/文件 tab 同构）：她转的文章卡
  // 和发来的文件卡此前翻旧只能滚，列表出标题/名字点行跳回原消息（浮层是聊天页职责不重复做）
  ok("lf.tab", spage.indexOf('if (tab === "link") this.collectLinks()') >= 0 && spage.indexOf('if (tab === "file") this.collectFiles()') >= 0 && spage.indexOf("links: []") >= 0 && spage.indexOf("files: []") >= 0, "链接/文件 tab 切换即收集");
  ok("lf.collect", spage.indexOf("keep: m.file && !m.recalled") >= 0 && spage.indexOf("(m.file && m.file.sizeKB) || 0") >= 0 && spage.indexOf('title: m.link.title || ""') >= 0 && spage.indexOf("if (m.recalled) return null;") >= 0, "卡片列表收 link/file 消息（撤回排除），安全取字段倒序最新在前；链接 tab 重构为早退分支后撤回守卫前置（v1.662.0）");
  ok("se.linktxt", spage.indexOf("dayKey, dayLabel, firstLink") >= 0 && spage.indexOf("firstLink(m.text)") >= 0 && spage.indexOf('from: ""') >= 0 && spage.indexOf(".filter(Boolean)") >= 0, "文字裸 URL 入列（v1.662.0，微信查找聊天内容→链接 文字消息同列同构）：firstLink 与聊天侧切段零复制同口径抽首个链接做标题，from 空（文字链无来源公众号），撤回两种形态都不列");
  ok("lf.wxml", searchWxml.indexOf('data-tab="link"') >= 0 && searchWxml.indexOf('data-tab="file"') >= 0 && searchWxml.indexOf('bindtap="onLinkTap"') >= 0 && searchWxml.indexOf('bindtap="onFileTap"') >= 0 && searchWxml.indexOf("card-title") >= 0, "第六/七 tab+两列表块，点行跳回同一通道");
  ok("lf.wxss", searchWxss.indexOf(".card-cell") >= 0 && searchWxss.indexOf(".card-title") >= 0 && searchWxss.indexOf("text-overflow: ellipsis") >= 0, "卡片行白底+标题超长省略");
  // 查找聊天记录「音乐」分类（v1.560.0，微信搜索页音乐 tab 同构）：账本里他分享的歌曲卡
  // 倒序列出（userSong 落账 song{title,artist}），♪ 封面块+歌名/歌手，点卡跳回原消息
  //（歌卡无音频本体，同文件 tab 跳转口径——微信分类点卡播放，这里没有播放去处收窄成跳转）
  ok("mc.tab", spage.indexOf('if (tab === "music") this.collectSongs()') >= 0 && spage.indexOf("songs: []") >= 0 && spage.indexOf('"link", "file", "music", "location", "sticker"]') >= 0, "音乐 tab 切换即收集：onTabTap 补 music 分支、data 声明 songs、onLoad tab 参数白名单随家族扩收（聊天信息/长按搜一搜同参数链同生效，v1.664.0 白名单随位置 tab 再扩、v1.673.0 随表情 tab 再扩）");
  ok("mc.collect", spage.indexOf("keep: m.song && !m.recalled") >= 0 && spage.indexOf("(m.song && m.song.title) || \"\"") >= 0 && spage.indexOf("(m.song && m.song.artist) || \"\"") >= 0 && spage.indexOf("this.setData({ songs })") >= 0, "歌曲卡列表收 song 消息（撤回排除同 link/file 口径），安全取歌名/歌手倒序最新在前，who/when 署名行同家族");
  ok("mc.wxml", searchWxml.indexOf('data-tab="music"') >= 0 && searchWxml.indexOf("wx:elif=\"{{tab === 'file'}}\"") >= 0 && searchWxml.indexOf('bindtap="onSongTap"') >= 0 && searchWxml.indexOf("wx:if=\"{{!songs.length}}\"") >= 0, "第八 tab+家族尾文件块 wx:else 拆显式 elif 防误兜底，歌卡行 ♪ 块+点行跳回同一 jumpBack 通道，空态还没有歌曲");
  ok("mc.wxss", searchWxss.indexOf(".sg-cover") >= 0 && searchWxss.indexOf("background: #6b7f8f") >= 0 && searchWxss.indexOf(".sg-main") >= 0, "歌卡行样式：♪ 封面块灰蓝同收藏页歌卡 sc-cover 色板，sg-main 收歌名/歌手两行");
  // 查找聊天记录「位置」分类（v1.664.0，微信搜索页位置 tab 同构）：账本里所有位置卡倒序
  // 列出（⊕→发送位置落账 location{name,address}，chat 页 onLocTap 点开地图同字段），
  // 📍 封面块+地名/地址灰字，点卡跳回原消息（同文件/歌卡 jumpBack 口径，地图从聊天页再开）
  ok("lc.tab", spage.indexOf('if (tab === "location") this.collectLocations()') >= 0 && spage.indexOf("locations: []") >= 0 && spage.indexOf('"link", "file", "music", "location", "sticker"]') >= 0, "位置 tab 接线：onTabTap 补 location 分支、data 声明 locations、onLoad tab 参数白名单随家族扩收（直开分类链同生效，v1.673.0 随表情 tab 再扩）");
  ok("lc.collect", spage.indexOf("keep: m.location && !m.recalled") >= 0 && spage.indexOf('(m.location && m.location.name) || "位置"') >= 0 && spage.indexOf("(m.location && m.location.address) || \"\"") >= 0 && spage.indexOf("this.setData({ locations })") >= 0, "位置卡列表收 location 消息（撤回只改 content 不清 location 字段，keep 双条件排除），安全取地名/地址倒序最新在前，who/when 署名行同家族");
  ok("lc.wxml", searchWxml.indexOf('data-tab="location"') >= 0 && searchWxml.indexOf("wx:elif=\"{{tab === 'location'}}\"") >= 0 && searchWxml.indexOf('bindtap="onLocationTap"') >= 0 && searchWxml.indexOf("wx:if=\"{{!locations.length}}\"") >= 0, "第九 tab+家族尾位置块（显式 elif 防误兜底），📍 块+地名/地址两行，点行跳回同一 jumpBack 通道，空态还没有位置");
  ok("lc.tap", spage.indexOf("onLocationTap(e)") >= 0 && spage.indexOf("this.jumpBack(e.currentTarget.dataset.index)") >= 0, "点位置行跳回原消息（同 link/file/song jumpBack 通道）");
  // 日期下钻（v1.448.0，微信点日子先看当天列表再跳同构）：此前点某天直接跳那天第一条，
  // 当天几十条想看中间还得滚——下钻列当天全部消息一行摘要，点行跳回那条
  ok("dd.preview", spage.indexOf('if (m.recalled) return "撤回了一条消息";') >= 0 && spage.indexOf('if (m.type === "dice") return "[骰子]";') >= 0 && spage.indexOf('return t.length > 24 ? t.slice(0, 24) + "…" : t;') >= 0, "当天行摘要覆盖全形态（撤回/骰子猜拳/图/语音秒数/视频/红包/转账/文件/名片/歌曲/位置/链接/文本截 24 字）");
  ok("dd.collect", spage.indexOf("collectDay(Number(e.currentTarget.dataset.index))") >= 0 && spage.indexOf("dayKey(m.ts) !== dayKey(history[index].ts)") >= 0 && spage.indexOf("dayMsgs: msgs, dayLabelOpen: label") >= 0, "从那天首条走到跨天为止，渲染就绪行+当天标签");
  ok("dd.back", spage.indexOf('this.setData({ tab, imgFilter: "all", videoFilter: "all", cardKw: "", dayMsgs: [], dayLabelOpen: "" })') >= 0 && spage.indexOf('this.setData({ dayMsgs: [], dayLabelOpen: "" })') >= 0 && spage.indexOf("onDayMsgTap(e)") >= 0, "返回头/切 tab 清下钻态（v1.671.0 同口顺带重置两墙时间筛选，v1.672.0 起同批清次级搜索词），点行与全部分类同一 jumpBack");
  ok("dd.wxml", searchWxml.indexOf('bindtap="onDayBack"') >= 0 && searchWxml.indexOf('bindtap="onDayMsgTap"') >= 0 && searchWxml.indexOf("wx:if=\"{{dayMsgs.length}}\"") >= 0 && searchWxml.indexOf("wx:else class=\"date-list\"") >= 0, "日期块两态互斥：下钻列表/日子列表，返回头+摘要行");
  ok("dd.wxss", searchWxss.indexOf(".day-head") >= 0 && searchWxss.indexOf(".day-msg-cell") >= 0 && searchWxss.indexOf(".day-msg-preview") >= 0, "返回头+时刻/署名/摘要三段行样式");
  // 照片墙大图预览（v1.449.0，微信图片分类点图全屏同款；v1.547.0 统一 previewMedia 现代
  // viewer 带 N/N 计数条）：点图全屏左右滑，点图下署名行才跳回原消息——缩略图太小看不清字与细节
  ok("pv.tap", spage.indexOf("onPhotoTap(e)") >= 0 && spage.indexOf("wx.previewMedia({ urls: list.map((u) => ({ url: u })), current: index })") >= 0, "点图全屏预览：urls 收全部照片墙图连贯翻，current 指当前这张（现代 viewer）");
  ok("pv.meta", spage.indexOf("onPhotoMetaTap(e)") >= 0 && spage.indexOf("this.jumpBack(e.currentTarget.dataset.index)") >= 0, "点署名行走 jumpBack 跳回原消息（结果/日子/语音同一通道）");
  ok("pv.wxml", searchWxml.indexOf('class="photo-img" src="{{item.imgPath}}" mode="aspectFill" bindtap="onPhotoTap"') >= 0 && searchWxml.indexOf('catchtap="onPhotoMetaTap"') >= 0 && searchWxml.indexOf("class=\"photo-cell\"\n      >") >= 0, "图与署名行各挂事件：photo-cell 不再整格 bindtap（防双触发），meta catchtap 阻冒泡");
  ok("pv.wxss", searchWxss.indexOf(".photo-img") >= 0 && searchWxss.indexOf(".photo-meta") >= 0 && searchWxss.indexOf("text-overflow: ellipsis") >= 0, "方图+署名行弱灰小字超长省略样式");
  // 搜一搜（v1.263.0，微信长按→搜一搜 同构）：纯文字消息长按菜单带「搜一搜」，带词跳搜索页
  // 自动查一发（q 参数进页即查+按确认同款入历史）；纯图/视频/[语音]占位不出词不演
  ok("ss.menu", src.split('pick === "搜一搜"').length - 1 === 2 && src.split("this.searchMsg(m)").length - 1 === 2 && src.split('items.push("搜一搜")').length - 1 === 2, "她/他的长按菜单各挂一个搜一搜，统一 items.push 挂菜单末尾（引用/重新生成/撤回位次不动）");
  ok("ss.glue", src.indexOf('searchMsg(m) {') >= 0 && src.indexOf('"/pages/search/search?q=" + encodeURIComponent(word)') >= 0 && src.indexOf("if (!word) return;") >= 0, "带词跳搜索页，空词不出手");
  ok("ss.q", spage.indexOf("options && options.q") >= 0 && spage.indexOf("decodeURIComponent(options.q).trim()") >= 0 && spage.indexOf("this.pushHist(word)") >= 0, "搜索页收 q 进页即查，入历史与键盘确认同款");
  ok("ss.tab", spage.indexOf('["img", "video", "date", "voice", "link", "file", "music", "location", "sticker"].indexOf(options.tab) >= 0') >= 0 && spage.indexOf("this.onTabTap({ currentTarget: { dataset: { tab: options.tab } } });") >= 0, "搜索页收 tab 直开分类（v1.553.0，聊天信息→图片、视频与文件 配套）：白名单分类内才生效（v1.560.0 扩 music、v1.664.0 扩 location、v1.673.0 扩 sticker）（未知值走默认「全部」），复用 onTabTap 同链（收集/清理与手点 tab 完全一致），与 q 参数并存不互斥");
});

// 搜索页视频 tab（v1.468.0，微信 查找聊天内容→视频 同构收尾）：微信搜索 tab 家族是
// 图片/视频/链接/文件/语音/日期，项目里五 tab 全齐（v1.197/200/446/447）唯独缺视频——
// 视频消息账本里在（v1.203.0 起，保存/静音播放链都已成），搜索页却没有去处
asyncTests.push(async function testSearchVideo() {
  const spage = require("fs").readFileSync(__dirname + "/../miniprogram/pages/search/search.js", "utf-8");
  const swxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/search/search.wxml", "utf-8");
  const swxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/search/search.wxss", "utf-8");
  ok("vd.tab", spage.indexOf('if (tab === "video") this.collectVideos();') >= 0 && spage.indexOf("videos: []") >= 0, "视频 tab 切换即收集（search.js onTabTap），data 默认 videos 空数组同 photos/links/files 家族");
  ok("vd.collect", spage.indexOf("collectVideos() {") >= 0 && spage.indexOf(".filter((v) => v.videoPath && v.ts >= cutoff)") >= 0 && spage.indexOf("videoPath: m.videoPath || \"\"") >= 0 && spage.indexOf(".reverse();") >= 0, "视频墙收账本带 videoPath 消息（撤回 videoPath 已清空天然不出现），安全取字段倒序最新在前（collectPhotos 同款口径）；ts >= cutoff 时间窗口门（v1.671.0）");
  ok("vd.preview", spage.indexOf("onVideoTap(e)") >= 0 && spage.indexOf('wx.previewMedia({') >= 0 && spage.indexOf('sources: this.data.videos.map((v) => ({ url: v.videoPath, type: "video" }))') >= 0 && spage.indexOf("onVideoMetaTap(e)") >= 0 && spage.indexOf("this.jumpBack(e.currentTarget.dataset.index);") >= 0, "点格 wx.previewMedia 全屏播（sources type:\"video\" 微信视频分类点开即播同款，收全部视频连贯左右滑 current 指当前条），点署名行 jumpBack 跳回原消息（照片墙 onPhotoMetaTap 同款互不串扰）");
  ok("vd.wxml", swxml.indexOf('data-tab="video"') >= 0 && swxml.indexOf("wx:elif=\"{{tab === 'video'}}\"") >= 0 && swxml.indexOf('class="video-thumb" src="{{item.videoPath}}"') >= 0 && swxml.indexOf('bindtap="onVideoTap"') >= 0 && swxml.indexOf('catchtap="onVideoMetaTap"') >= 0 && swxml.indexOf("还没有视频") >= 0, "第二 tab（图片后）+视频块（photo-grid 同骨架三列墙）：video 组件首帧当封面+静音+无控件+关进度手势（气泡渲染同款封面心智），点格/点署名行各挂事件（photo-cell 防双触发同款）");
  ok("vd.wxss", swxss.indexOf(".video-thumb {") >= 0 && swxss.indexOf("aspect-ratio: 1;") >= 0 && swxss.indexOf("background: #000;") >= 0, "方图铺满黑底圆角（封面心智），grid/cell/meta 全套复用 photo 墙零新增");
});


// 照片墙/视频墙时间筛选条（v1.671.0，微信搜索图片/视频分类顶部「今天/本周/本月/全部」同构）：
// 微信搜聊天记录进图片分类顶部有时间筛选，本仓两墙只收全量死水；顺带修 v1.197 起照片墙
// sticker 恒真混墙原样破（map 漏带 sticker，!p.sticker 永不过滤）
asyncTests.push(async function testSearchWallFilter() {
  const spage = require("fs").readFileSync(__dirname + "/../miniprogram/pages/search/search.js", "utf-8");
  const swxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/search/search.wxml", "utf-8");
  const swxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/search/search.wxss", "utf-8");
  ok("wf.state", spage.indexOf('imgFilter: "all"') >= 0 && spage.indexOf('videoFilter: "all"') >= 0 && spage.indexOf('this.setData({ tab, imgFilter: "all", videoFilter: "all", cardKw: "", dayMsgs: [], dayLabelOpen: "" })') >= 0, "两墙筛选态各挂 data 默认全部，切 tab 重置（v1.672.0 起次级搜索词 cardKw 同批清，下钻态只属于日期 tab 同款清法）");
  ok("wf.cut", spage.indexOf("wallCutoff(k) {") >= 0 && spage.indexOf('if (k === "all") return 0;') >= 0 && spage.indexOf('if (k === "day") return d.getTime();') >= 0 && spage.indexOf("(d.getDay() + 6) % 7") >= 0 && spage.indexOf('else if (k === "month") d.setDate(1);') >= 0, "窗口起点取自然日/本周一/本月一号零点（周一为本周起点），all 不筛——只算窗口不落库");
  ok("wf.collect", spage.indexOf("const cutoff = this.wallCutoff(this.data.imgFilter);") >= 0 && spage.indexOf("const cutoff = this.wallCutoff(this.data.videoFilter);") >= 0 && spage.indexOf(".filter((v) => v.videoPath && v.ts >= cutoff)") >= 0 && spage.indexOf("ts: m.ts || 0") >= 0, "照片墙/视频墙收账都带窗口门（p.ts/v.ts >= cutoff），map 透传 ts 供过滤；sticker 排除同块真生效（si.collect 详述）");
  ok("wf.tap", spage.indexOf("onImgFilterTap(e) {") >= 0 && spage.indexOf("onVideoFilterTap(e) {") >= 0 && spage.indexOf("this.setData({ imgFilter: e.currentTarget.dataset.k });") >= 0 && spage.indexOf("this.setData({ videoFilter: e.currentTarget.dataset.k });") >= 0, "点筛选换窗口即重收对应墙（collectPhotos/collectVideos 各自同口），筛选态只挂内存");
  ok("wf.ui", swxml.split("wall-segs").length - 1 === 2 && swxml.indexOf('data-k="day" bindtap="onImgFilterTap"') >= 0 && swxml.indexOf('data-k="month" bindtap="onVideoFilterTap"') >= 0 && swxml.indexOf("该时段没有图片") >= 0 && swxml.indexOf("该时段没有视频") >= 0 && swxml.indexOf("{{imgFilter === 'all' ? '还没有照片' : '该时段没有图片'}}") >= 0, "两墙块头各挂筛选条（全部/今天/本周/本月四钮 data-k），空态随筛选拼措辞（全部=还没有照片，窗内=该时段没有图片）");
  ok("wf.wxss", swxss.indexOf(".wall-segs {") >= 0 && swxss.indexOf(".wall-seg.on") >= 0 && swxss.indexOf("color: var(--wx-brand);") >= 0, "筛选条横排 panel 底同 tabs 家族，选中绿加粗无下划线（绿字即选中态）");
  ok(
    "sr.card-kw",
    spage.indexOf("cardKw: \"\", // 卡片分类次级搜索词") >= 0 &&
      spage.split('const kw = (this.data.cardKw || "").trim().toLowerCase();').length - 1 === 4 &&
      spage.indexOf("onCardKwInput(e) {") >= 0 &&
      spage.indexOf('this.setData({ cardKw: e.detail.value });') >= 0 &&
      spage.indexOf(".filter((l) => !kw || l.title.toLowerCase().includes(kw))") >= 0 &&
      spage.indexOf(".filter((f) => !kw || f.name.toLowerCase().includes(kw))") >= 0 &&
      spage.indexOf(".filter((s) => !kw || (s.title + s.artist).toLowerCase().includes(kw))") >= 0 &&
      spage.indexOf(".filter((l) => !kw || (l.title + l.address).toLowerCase().includes(kw))") >= 0,
    "卡片分类次级搜索（v1.672.0，微信链接/文件/音乐/位置分类顶部搜索框同构）：四 collector 各取 cardKw trim 转小写按名字字段过滤——链接按标题/文件按文件名/歌按歌名歌手/位置按地名地址；onCardKwInput 换词重收当墙，筛选只管视图不落库"
  );
  ok(
    "sr.card-kw-ui",
    swxml.split('bindinput="onCardKwInput"').length - 1 === 4 &&
      swxml.indexOf('placeholder="搜索链接"') >= 0 &&
      swxml.indexOf('placeholder="搜索文件"') >= 0 &&
      swxml.indexOf('placeholder="搜索歌曲"') >= 0 &&
      swxml.indexOf('placeholder="搜索位置"') >= 0 &&
      swxml.indexOf("{{cardKw ? '没有匹配的链接' : '还没有链接'}}") >= 0 &&
      swxml.indexOf("{{cardKw ? '没有匹配的文件' : '还没有文件'}}") >= 0 &&
      swxml.indexOf("{{cardKw ? '没有匹配的歌曲' : '还没有歌曲'}}") >= 0 &&
      swxml.indexOf("{{cardKw ? '没有匹配的位置' : '还没有位置'}}") >= 0,
    "四卡片 tab 块头各挂次级搜索条（复用 bar/input 家族样式，placeholder 按分类名），空态随筛选拼措辞（有词=没有匹配的×，无词=还没有×）"
  );
  ok(
    "sr.card-kw-reset",
    spage.indexOf('this.setData({ tab, imgFilter: "all", videoFilter: "all", cardKw: "", dayMsgs: [], dayLabelOpen: "" })') >= 0,
    "切 tab 次级搜索词同批重置（同 imgFilter/videoFilter 家族清法，下钻态只属于各自 tab）"
  );
  ok(
    "sr.hist-del",
    require("fs").readFileSync(__dirname + "/../miniprogram/application/searchSession.js", "utf-8").indexOf("function removeHistory(word) {") >= 0 &&
      require("fs").readFileSync(__dirname + "/../miniprogram/application/searchSession.js", "utf-8").indexOf('module.exports = { loadHistory, remember, clearHistory, removeHistory, putJump };') >= 0 &&
      spage.indexOf("onHistLongPress(e) {") >= 0 &&
      spage.indexOf('searchSession.removeHistory(word)') >= 0 &&
      swxml.indexOf('bindlongpress="onHistLongPress"') >= 0,
    "搜索历史长按单词单删（v1.674.0，微信搜索历史长按删除同构）：searchSession.removeHistory 只摘该词其余原序保留（整区清空仍走 clearHistory 两条删法各管各的口），页端长按出确认弹窗、确认后摘词刷新视图"
  );
  ok(
    "sr.hist-del-ui",
    spage.indexOf('title: "删除搜索记录"') >= 0 &&
      spage.indexOf("删除「${word}」这条搜索记录？") >= 0 &&
      spage.indexOf('confirmText: "删除"') >= 0 &&
      spage.indexOf("this.setData({ hist: searchSession.removeHistory(word) });") >= 0,
    "长按删除确认弹窗（v1.674.0 同构面）：标题+带词引用正文+删除确认钮（清空弹窗同款 modal 家族），confirm 才摘词 setData 刷新——取消不动历史"
  );
  ok(
    "sk.tab",
    spage.indexOf('"music", "location", "sticker"]') >= 0 &&
      spage.indexOf('if (tab === "sticker") this.collectStickers();') >= 0,
    "表情 tab 接入 tab 家族（v1.673.0，微信搜索表情分类同构）：onLoad 直达白名单收 sticker（v1.553 分类跳入同链），onTabTap 点 tab 收表情墙"
  );
  ok(
    "sk.collect",
    spage.indexOf("collectStickers() {") >= 0 &&
      spage.indexOf(".filter((s) => s.imgPath && s.sticker)") >= 0 &&
      spage.indexOf("stickers })") >= 0 &&
      spage.indexOf("onStickerTap(e) {") >= 0 &&
      spage.indexOf("onStickerMetaTap(e) {") >= 0,
    "表情墙收账本 sticker 消息倒序（与照片墙 !p.sticker 互斥成双——v1.671 排除后表情必须有家否则搜索页不可达），点图 previewMedia 全屏预览、点署名行跳回原消息"
  );
  ok(
    "sk.ui",
    swxml.indexOf("data-tab=\"sticker\"") >= 0 &&
      swxml.indexOf("wx:elif=\"{{tab === 'sticker'}}\"") >= 0 &&
      swxml.indexOf("bindtap=\"onStickerTap\"") >= 0 &&
      swxml.indexOf("catchtap=\"onStickerMetaTap\"") >= 0 &&
      swxml.indexOf("还没有表情") >= 0,
    "tab 行尾挂「表情」，表情墙块复用 photo-grid 骨架（三列图+署名行，零新样式），空态「还没有表情」"
  );
  ok(
    "sk.tabs-scroll",
    swxml.indexOf('<scroll-view class="tabs" scroll-x enhanced enable-flex show-scrollbar="{{false}}">') >= 0 &&
      swxml.indexOf("</scroll-view>") >= 0 &&
      swxss.indexOf(".tabs {") < swxss.indexOf("white-space: nowrap;") &&
      swxss.indexOf(".tab {") < swxss.indexOf("flex-shrink: 0;"),
    "tab 行 10 项超一屏改横滑（v1.673.0，fav-tabs scroll-x 家族同款）：wxml tabs 换 scroll-view scroll-x 隐藏滚动条，wxss .tab flex-shrink:0+nowrap 禁缩禁折行——第 10 个表情 tab 进场后全行曾折成两字竖排（876rpx>750rpx 溢出挤压），微信分类行单行横滑同构"
  );
});


// 图片失效灰块占位（v1.201.0 原为存储空间配套；v1.429.12 存储空间页砍除后仍留——清空记录/
// 相册清理都会让气泡图失效，onImgErr 内存态不落库，重进再报错再占位）
asyncTests.push(async function testImgFail() {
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
  ok("vd.glue", vdFn.indexOf("if (this.data.streaming || !this.checkApiKey()) return;") >= 0 && vdFn.indexOf("this.mood = chatFlow.photoShare().mood; // 给她看照片/视频=分享，正向互动") >= 0 && vdFn.indexOf("this.requestAi(aligned);") >= 0 && chatSrc.indexOf('VIDEO_DIR + "/v" + Date.now() + ".mp4"') >= 0, "流式守卫+分享情绪+落盘管线与发图同构");
  ok("vd.wxml", chatWxml.indexOf('bindtap="sendVideo"') < 0 && chatWxml.indexOf("item.msg.videoPath && !item.msg.recalled") >= 0 && chatWxml.indexOf('object-fit="cover"') >= 0 && chatWxml.indexOf("item.msg.content && !item.msg.voicePath && !item.msg.videoPath") >= 0 && chatWxml.indexOf("视频已清理") >= 0, "视频格已并入相册（v1.215.0），video 组件与灰块互斥+[视频]占位不重复渲染；v1.410.0 起语音同链排除（语音正文收进长按转文字）");
  ok("vd.wxss", chatWxss.indexOf(".chat-video") >= 0 && chatWxss.indexOf("height: 240rpx") >= 0 && chatWxml.indexOf("item.msg.imgPath || item.msg.videoPath ? 'img-bubble'") >= 0, "16:9 同宽播放器，无底色纯圆角气泡");
  ok("vd.search", require("fs").readFileSync(__dirname + "/../miniprogram/utils/historySearch.js", "utf-8").indexOf("if (m.videoPath) continue;") >= 0, "[视频] 占位不进文字搜索与她的记忆检索");
  const settingsSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  ok("vd.clean", (settingsSrc.indexOf('cleanDir(wx.env.USER_DATA_PATH + "/aigf_video", new Set())') >= 0 || settingsSrc.indexOf('cleanDir(files.root() + "/aigf_video", new Set())') >= 0) && chatSrc.indexOf("history.filter((m) => m.videoPath).map((m) => m.videoPath)") >= 0, "清空记录同清视频（settings）+聊天页孤儿回收（history.filter）");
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
  ok("em.list", src.indexOf('const { EMOJI_GROUPS, EMOJIS, isPureEmoji } = require("../../utils/emoji");') >= 0 && src.indexOf('emojis: EMOJIS,') >= 0, "emoji 全量清单进 data（v1.233.0 起由 utils/emoji.js 分组拼接供给；v1.509.0 解构补 isPureEmoji 供纯表情免气泡判定）");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("em.wxml", wxml.indexOf('class="smile-btn" bindtap="toggleSmile"') >= 0 && wxml.indexOf('wx:if="{{smileOpen || (sheetClosing && sheetKind === \'smile\')}}" class="plus-mask') >= 0 && wxml.indexOf("emoji-grid recent") >= 0 && wxml.indexOf('data-emoji="{{item}}" bindtap="onEmojiTap"') >= 0 && wxml.indexOf("最近使用") >= 0, "输入栏笑脸按钮+最近使用/全量双区网格");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("em.wxss", wxss.indexOf(".smile-btn::before") >= 0 && wxss.indexOf("box-shadow") >= 0 && wxss.indexOf(".smile-btn::after") >= 0 && wxss.indexOf("repeat(8, 1fr)") >= 0 && wxss.indexOf(".emoji-cell") >= 0, "线稿笑脸 CSS 画（眼睛 box-shadow+嘴弧）+8 列网格");
  ok("em.peek-wire", src.indexOf('emojiPeek: "", // 按住表情放大预览') >= 0 && src.indexOf("onEmojiTouchStart(e) {") >= 0 && src.indexOf('this.setData({ emojiPeek: e.currentTarget.dataset.emoji || "" });') >= 0 && src.indexOf('if (this.data.emojiPeek) this.setData({ emojiPeek: "" });') >= 0, "按住表情放大预览接线（v1.525.0，微信按住表情→面板上方放大 同构）：touchstart 显/touchend 收，插入仍走 tap（touchend 先清 tap 后到不双插），预览只是视觉陪伴不落账");
  ok("em.peek-ui", wxml.indexOf('bindtouchstart="onEmojiTouchStart" bindtouchend="onEmojiTouchEnd"') >= 0 && wxml.indexOf('wx:if="{{emojiPeek}}" class="emoji-peek"') >= 0, "双区网格 cell 挂 touchstart/touchend + 面板内 peek 浮层");
  ok("em.peek-css", wxss.indexOf("page .smile-panel {\n  position: relative;") >= 0 && wxss.indexOf(".emoji-peek") >= 0 && wxss.indexOf("pointer-events: none;") >= 0 && wxss.indexOf("font-size: 150rpx;") >= 0 && wxss.indexOf("@keyframes emojiPop") >= 0, "peek 浮层（v1.525.0）：面板定位锚+上半部居中大字 150rpx+不拦触摸+emojiPop 弹入");
});

asyncTests.push(async function testVoice() {
  // v1.206.0 语音消息（微信按住说话同构）：录音→SiliconFlow ASR 转写→她听到文字，气泡可回放
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const composer = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");
  const lifecycle = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatLifecycle.js", "utf-8");
  ok("vo.dir", (src.indexOf("VOICE_DIR = wx.env.USER_DATA_PATH") >= 0 || src.indexOf('VOICE_DIR = files.root() + "/aigf_voice"') >= 0) && src.indexOf("/aigf_voice") >= 0, "录音拷独立目录（temp 路径会失效，独立于 /aigf_chat 同视频理由）");
  ok("vo.rec", src.indexOf("duration: 60000") >= 0 && src.indexOf('format: "mp3"') >= 0 && src.indexOf("onTalkStart(e)") >= 0 && src.indexOf("onTalkCancel()") >= 0 && src.indexOf("_voiceCancel") >= 0, "按住开录 60s 上限 mp3，touchcancel/取消区松手取消不发送（v1.214.0 起起点 Y 随 touchstart 记）");
  // v1.617.0 断形（通话同族第九钉）：通话中聊天页按住说话照录——收起悬浮（v1.512.0）双
  // 实例栈输入面板全开，语音条与语音输入浮层（两条录音路都绑 onTalkStart）按住照录：麦克
  // 风正被通话占着，通话中再发一条 [语音] 消息自相矛盾——他已在电话里跟她说话，语音消息
  // 是给不在场的人听的；她说「听到你说的」指通话原话（挂断才入账），不是这条 [语音]。
  // 微信同构：通话本身就是语音，通话中想说话走通话页按住说话（v1.432.0 通话内转写），聊
  // 天页只能打字。修法：onTalkStart 守卫链并入同款探针（v1.607/608/609 家族探针），一处
  // 全挡两条录音路；toast「通话中使用不了」（streaming 守卫 toast 同款先例）——按住没反
  // 应会让人困惑；切模式/开浮层不挡（面板可见按住才拦，微信同款）；单实例旧世界埋底打不
  // 了字，此路不可达零行为变化。chat-page 行为用例：通话中 recording 不亮，无通话照常开录。
  ok(
    "vo.incall",
    src.indexOf("通话中不录音（v1.617.0，!callBridge.findCall() 同款探针，通话同族第九钉）") >= 0 &&
      src.indexOf("if (callBridge.findCall()) {\n      wx.showToast({ title: \"通话中使用不了\", icon: \"none\" });\n      return;\n    }\n    this._voiceCancel = false;") >= 0
  ); // 按住说话守卫：拦在开录前（recording 不亮），语音条+语音输入浮层同走此口一处全挡
  // v1.620.0 通话中不自动转语音（通话同族第十二钉）：收起悬浮（v1.512.0）里回复轮照跑，
  // 「她发语音」开关开着时落定的回复经 settleReply speak 回调走 maybeSpeak 自动转链——
  // 语音气泡落账。微信同构：正通着话她的每一句话都走通话（通话内转写已在他耳边），聊天页
  // 再挂一条她的语音条=她在电话里又给你发了条语音，同页双声源；真有话电话里说，挂断回页
  // 才轮到「发语音」。修法：maybeSpeak 自动转链入口加同款探针 return null——合成/写盘/挂
  // 条全在守卫后短路零开销；只拦自动转链，长按朗读（force=true）是用户主动点的动作通话中
  // 想回听照常可点（面板可见才点得到，同 v1.617 口径）。chat-page 行为用例：通话中 stub
  // 合成不触发，挂断后照常转。
  ok(
    "vo.incalltts",
    src.indexOf("通话中不自动转语音（v1.620.0，!callBridge.findCall() 同款探针，通话同族第十二钉）") >= 0 &&
      src.indexOf("if (!force && callBridge.findCall()) return null;") >= 0
  ); // maybeSpeak 自动转链守卫：force 朗读不拦（用户主动），挂账/补看轮挂断后照常转
  // v1.622.0 通话中不补答挂起语音轮（通话同族第十四钉）：v1.617 只挡了通话中录音入口，
  // 挡不住通话开始前已挂起的 _pendingVoiceReply 旗标——转写落地时她正流式（v1.590.0），
  // 这轮落定点若撞上活通话，补答轮照样起：她正在跟他通话，不会突然插一句「刚才那条语音
  // 听过了」。修法：finish 收口补答块挂同款探针——通话中旗标不清不补，挂断回页下一轮落
  // 定照常收口（v1.590「下一轮收口」语义原样，只是下一轮推到挂断后）。
  ok(
    "vo.incallpend",
    src.indexOf("通话中不补答（v1.622.0，!callBridge.findCall() 同款探针，通话同族第十四钉）") >= 0 &&
      src.indexOf("if (!callBridge.findCall()) {\n          this._pendingVoiceReply = false;\n          this.requestAi(this.messages);\n        }") >= 0
  ); // 挂起补答守卫：旗标不清留到挂断后，v1.590 旗标消耗语义不变
  const asrSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/asr.js", "utf-8");
  ok("vo.asr", asrSrc.indexOf("api.siliconflow.cn/v1/audio/transcriptions") >= 0 && asrSrc.indexOf("FunAudioLLM/SenseVoiceSmall") >= 0 && asrSrc.indexOf('"Bearer " + key') >= 0 && asrSrc.indexOf("resolve({ text: text, status: res.statusCode || 0 })") >= 0 && asrSrc.indexOf('fail: () => resolve({ text: "", status: 0 })') >= 0 && src.indexOf("asr.transcribe(tempPath, key).then((r) => {") >= 0, "SiliconFlow ASR 转写（v1.432.0 抽 utils/asr.js 供聊天页/通话页共用；与她发语音共用 siliconKey），v1.680.0 契约 {text,status}：200 带文（空=真没听清）、非 200 透传 statusCode、网络失败 0，聊天页接管线");
  const asrCallSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/call/call.js", "utf-8");
  ok("asr.why", (src.split("r.status !== 200").length - 1) === 3 && src.indexOf('title: "转不了文字（" + tts.whyText(r.status, key) + "）"') >= 0 && src.indexOf('title: "转写没成功（" + tts.whyText(r.status, key) + "），她听不到内容"') >= 0 && (asrCallSrc.split("r.status !== 200").length - 1) === 1 && asrCallSrc.indexOf('title: "转写不了（" + tts.whyText(r.status, key) + "）"') >= 0, "ASR 失败真因点名（v1.680.0，tts.whyText 同一真相阶梯）：chat 三口（语音输入浮层/sendVoice/retryTranscribe）+call onVoiceRecorded 按 status!==200 分流 whyText——欠费/被拒不再谎报「没听清」，200 空文案才是听觉问题；key 空分支各自守在前早退不变");
  const pushFn = src.slice(src.indexOf("pushVoice(dest"), src.indexOf("playVoice(e)"));
  ok("vo.glue", (pushFn.indexOf('content: text || "[语音]"') >= 0 && pushFn.indexOf("voicePath: dest") >= 0 || (pushFn.indexOf("messageComposer.voice") >= 0 && composer.indexOf("function voice") >= 0)) && (pushFn.indexOf("chatFlow.onUserText(userMsg.content)") >= 0 || (pushFn.indexOf("chatLifecycle.applyUserTurn") >= 0 && lifecycle.indexOf("chatFlow.onUserText") >= 0)) && pushFn.indexOf("this.requestAi(aligned);") >= 0, "转写落库进上下文（她听到文字），空转写 [语音] 占位同表情包语义；城市变迁轻锚经 onUserText 返回值带走（v1.312.0）");
  ok("vo.settle-text", pushFn.indexOf('const transcript = (text || "").trim();') >= 0 && pushFn.indexOf("text: transcript") >= 0 && pushFn.indexOf('content: transcript || "[语音]"') >= 0, "结算只吃转写真文字（v1.574.0，占位不冒充可结算文本家族）：占位补全只归落账层——转写空落账「[语音]」占位但结算拿空串，话题引擎六路不评占位字面，心跳节奏照旧；收藏语音再发同此口径（fw.wire 改锚）");
  ok("vo.guard", src.indexOf("if (this.unloaded || !this.checkApiKey()) return;") >= 0 && src.indexOf('"语音没存下来"') >= 0 && src.indexOf('"没录上，再试一次"') >= 0, "退出守卫+落盘失败/没录上 toast");
  ok("vo.menu", src.indexOf('items = m.content && m.content !== "[语音]" ? ["复制", "收藏"] : ["收藏"];') >= 0 && src.indexOf('const editBack = m.videoPath || m.voicePath ? "" : m.content || "";') >= 0 && src.indexOf('m.voicePath = "";') >= 0, "语音菜单收窄：带转写可复制、语音可收藏（v1.452.0 音拷进收藏夹），撤回清 voicePath 无重新编辑");
  ok("vo.play", src.indexOf("createInnerAudioContext") >= 0 && src.indexOf('playingVoice: ""') >= 0 && src.indexOf('"语音已清理"') >= 0, "回放单例+播放态切换，被清 onError 提示同视频灰块语义");
  ok("vo.barge-in", src.indexOf("barge-in 家族第二刀") >= 0 && src.indexOf("if (this.audio && this.data.playingVoice)") >= 0 && src.indexOf("try { this.audio.stop(); } catch") >= 0 && src.indexOf('"录音中，松手再听"') >= 0 && src.indexOf("录音中连播不接") >= 0, "按下即停播（v1.587.0，对讲机 barge-in 家族第二刀，通话页 v1.584.0 同款反馈回路）：她的语音/朗读正播时按住说话，录音把她喇叭里的话混进转写发回她——onTalkStart 守卫列前置 audio.stop()（未在播无害空操作），停播引出的连播被 chainVoiceNext 录音守卫静默拦住；反向半 playVoiceOf 录音中点语音条/朗读 toast「录音中，松手再听」不放声");
  ok("vo.barge-reset", src.indexOf("播放态同帧落位复位") >= 0 && src.indexOf("/* 已停 */ }\n      this.setData({ playingVoice: \"\", pausedVoice: \"\", voiceProg: 0 });") >= 0, "停播落态复位（v1.588.0，recallMsg 撤回同款 stop+三态清零连排）：stop() 触发的是 onStop 不是 onEnded，等 onEnded 清态永远等不来——barge-in 停播后语音条亮着播放中、进度色冻半路、再点同条先走暂停分支；停播同帧三态清零一步归位");
  ok("vo.rec-hide", src.indexOf("onHide() {\n    this._hidden = true; // 页面隐没旗标") >= 0 && src.indexOf("if (this.data.recording) this.onTalkCancel(); // 录音中切走先取消") >= 0 && src.indexOf("录音中切走先取消") >= 0, "录音中切走先取消（v1.589.0 聊天页半，微信按住说话切后台=取消同构）：onHide 裸放时 touchend 随页面隐没丢失，录音挂到 60s 满自动 onStop——onVoiceRecorded 的 wasRecording 守卫只挡 unloaded 不挡栈内存活页，用户没想发的话被转写发出+回前台卡录音态；走 onTalkCancel 同款丢弃链（点遮罩取消同口径先例），_voiceCancel 置真 onStop 回调丢弃（v1.595.0 起 onHide 首行让位 _hidden 旗标，录音取消紧随其后仍在最前——锚从双行 adjacency 改单行全注释防再断）");
  ok("vo.hide-stop", src.indexOf("播放中切走先停播") >= 0 && src.indexOf("if (this.data.playingVoice && this.audio) {") >= 0 && src.indexOf("/* 已隐没 */") >= 0 && src.indexOf("连播链不误进下一条") >= 0, "播放中切走先停播（v1.593.0，微信语音离开会话即停 同构）：音频单例是页面实例的，navigateTo 不销毁页面——切设置/相册/搜索/收藏/接听通话/切后台，她的语音一路串播到别的页面（接听那面同播串音最响）；onHide 播放中 audio.stop() 三态清零一步归位（recallMsg 撤回同款连排，catch 注释「已隐没」与 barge-in「已停」分钉防 indexOf 命中错块），stop 触发 onStop 无 handler 不触发 onEnded 连播链不断，暂停态不动（无声可漏，回页续播是 v1.554 暂停语义）");
  // v1.595.0 朗读合成窗切走不落地播放：v1.593 只盖「已在播」，合成窗（长按到落地 1-3s）内
  // 切走 onHide 时无可停，合成落地 playVoiceOf 直接起播——她的话音从别的 app/桌面漏出
  ok("vo.read-hide", src.indexOf("this._hidden = true; // 页面隐没旗标") >= 0 && src.indexOf("this._hidden = false; // 隐没旗标复位") >= 0 && src.indexOf("if (this.unloaded || this._hidden) {") >= 0 && src.indexOf("合成窗切走不落地播放") >= 0, "朗读合成窗切走不落地播放（v1.595.0，切走收声家族）：断形——长按朗读 showLoading(mask:true) 合成 1-3s，窗内切后台/来电/系统级手势离开（in-page 触碰全被 mask 挡死只有系统级路径能走），onHide 时还没播 playingVoice 为假 v1.593 守卫无可停，合成落地 playVoiceOf 直接起播，她的话音从别的 app/桌面上漏出来（微信语音离开会话即停被破；call 页 v1.594 同窗同族）；修法——_hidden 实例旗标 onHide 置真 onShow 复位，朗读落地守卫隐没即静默收（chip 已落回页想听再点，maybeSpeak 写盘挂条不受影响，自动转链本不自动播零改）");
  ok("vo.tone-hide", src.indexOf("if (!store.loadMsgSound() || this.unloaded || this._hidden) return;") >= 0 && src.indexOf("if (!store.loadMsgVibrate() || this.unloaded || this._hidden) return;") >= 0 && src.indexOf("页面隐没不响") >= 0 && src.indexOf("隐没页不振") >= 0, "提示音+振动隐没页不响（v1.597.0，无主之声家族第四员）：流式中切走（进搜索试听/进收藏/进设置/接听通话），她的回复在隐没页落定——msgTone 短音从别的页面无主冒出，撞上搜索页语音试听就是串音（v1.593「接听那面串音最响」同族），msgBuzz 隐没页莫名一震更吓人；守卫只加 _hidden（v1.595 旗标零新机制），unloaded 原样保留，落账/挂 chip 链路零改——只是隐没时不响不振，回页消息照见");
  ok("vo.pending-reply", src.indexOf("转写落地撞她流式生成") >= 0 && src.indexOf("if (this.data.streaming) { this._pendingVoiceReply = true; return; }") >= 0 && src.indexOf("挂起的语音轮补答") >= 0 && src.indexOf("this._pendingVoiceReply = false;") >= 0, "转写落地撞流式不丢轮（v1.590.0）：转写上传窗 mask:false 可抢发，她流式生成中语音先落账——迟滞 awake() 见 streaming 静默退出，气泡在、她永不回；pushVoice 挂 _pendingVoiceReply 旗标，finish 收口（成功/失败/取消/继续轮同口）统一补答，旗标消耗一次即清，跨轮重试/睡觉门挂账语义不变");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("vo.wxml", wxml.indexOf('class="voice-btn {{voiceMode') >= 0 && wxml.indexOf("hold-talk") >= 0 && wxml.indexOf("按住 说话") >= 0 && wxml.indexOf('catchtap="playVoice"') >= 0 && wxml.indexOf("voiceSec") >= 0, "话筒切换+按住说话按钮+气泡回放 chip（时长 N″）");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("vo.wxss", wxss.indexOf(".voice-btn::before") >= 0 && wxss.indexOf(".hold-talk") >= 0 && wxss.indexOf(".voice-chip") >= 0 && wxss.indexOf(".smile-btn {\n  margin-left: 16rpx;") >= 0, "线稿话筒 CSS 画+按住态+笑脸挪右（微信输入栏同款排布）");
  // 语音未读（v1.521.0，微信未听语音条浅色 同构）：她发的语音未点开前整条半透明，首播点亮。
  // 入库 played:false 挂 maybeSpeak（她的 TTS 语音；自己录的语音无未听语义不挂），播放核心
  // playVoiceOf 首播 m.played=true 落账 store.saveHistory + 局部 setData 点亮；旧账无 played
  //（undefined）不显未听不回溯变灰；wxml 未听态 === false 严格判，wxss .unread 半透明
  ok("vu.wire", src.indexOf("m.played = false; // 语音未读") >= 0 && src.indexOf("if (m.played !== true) {") >= 0 && src.indexOf("m.played = true;") >= 0 && src.indexOf('["messages[" + vi + "].msg.played"]: true') >= 0, "语音未读接线：她的语音入库 played:false，playVoiceOf 首播标已听落账 saveHistory+局部 setData 点亮（重进 app 未听的还是未听态，微信同款持久口径）");
  ok("vu.wxml", wxml.indexOf("item.msg.played === false ? 'unread' : ''") >= 0 && wxss.indexOf(".voice-chip.unread") >= 0 && wxss.indexOf("opacity: 0.72") >= 0, "未听形态：她侧 chip 挂 unread 条件类（===false 严格判旧账不回溯），整条半透明 0.72 首播回实色；他侧 chip 不挂（微信自己发的语音条不挂未读）");
  // 语音连播（v1.537.0，微信未听语音连播 同构）：一条未听语音播完自动接放后面第一条未听语音。
  // onEnded 挂 chainVoiceNext 接链；只往后找（idx+1 起扫）不回头；只链她侧未听（role==="ai" &&
  // played !== true，微信连播只串对方未读语音，自己发的从不自动续播）；playVoiceOf 起播记
  // _voiceChainFrom 起点；v1.554.0 暂停语义（微信 8.0.4x）再点=暂停不掐链——onPause 不触发
  // onEnded 连播本来就停着，续播后播完照常接链，卸载仍是唯一硬断；
  // 接链走 playVoiceOf 同一条播放核心（未读点亮/进度/听筒/倍速全复用零分叉）
  ok("vln.wire", src.indexOf("this.chainVoiceNext(); // 语音连播（v1.537.0）") >= 0 && src.indexOf("chainVoiceNext() {") >= 0 && src.indexOf("this._voiceChainFrom = m.id; // 连播起点（v1.537.0）") >= 0 && src.indexOf("const idx = this.messages.findIndex((x) => x && x.id === this._voiceChainFrom);") >= 0 && src.indexOf("for (let i = (idx < 0 ? 0 : idx + 1); i < this.messages.length; i++) {") >= 0, "连播接线：onEnded 挂 chainVoiceNext 接链，起播记 _voiceChainFrom 起点，从这条往后扫（idx<0 从头兜底）不回头");
  ok("vln.rule", src.indexOf('nx.role === "ai" && nx.voicePath && !nx.recalled && nx.played !== true') >= 0 && src.indexOf("this.playVoiceOf(nx);") >= 0, "连播只链她侧未听语音：role==='ai' 且未听（played !== true）且未撤回，接链复用 playVoiceOf 同一条播放核心——未读点亮/进度/听筒/倍速全共用零分叉（微信连播不串自己发的语音同款）");
  ok("vln.stop", src.indexOf('if (this.data.playingVoice === m.id) {') >= 0 && src.indexOf('this.setData({ playingVoice: "", pausedVoice: m.id });') >= 0 && src.indexOf('if (this.data.pausedVoice === m.id) {') >= 0 && src.indexOf('this.setData({ pausedVoice: "", playingVoice: m.id });') >= 0 && src.indexOf("if (this.unloaded) return;") >= 0 && src.indexOf("this.data.playingVoice === m.id || this.data.pausedVoice === m.id") >= 0 && src.indexOf("m.id === this.data.playingVoice || m.id === this.data.pausedVoice") >= 0, "v1.554.0 暂停语义改锚（微信 8.0.4x 语音条暂停 同构）：播放中再点=暂停（setData pausedVoice 保留 voiceProg），暂停态再点同条=续播（pausedVoice→playingVoice 接着放），连播守卫只留卸载——旧 _voiceManualStop 手停旗随「停止」态取消退役（onPause 不触发 onEnded 连播本来就停着，续播后播完照常接链）；单删/批量删守卫暂停态也收（playingVoice/pausedVoice 双查 stop+清零，暂停中的语音被删不留悬挂态）");
  const settingsSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  ok("vo.clean", (settingsSrc.indexOf('cleanDir(wx.env.USER_DATA_PATH + "/aigf_voice", new Set())') >= 0 || settingsSrc.indexOf('cleanDir(files.root() + "/aigf_voice", new Set())') >= 0) && src.indexOf("history.filter((m) => m.voicePath).map((m) => m.voicePath)") >= 0, "清空记录同清语音（settings）+聊天页孤儿回收（history.filter）");
});

asyncTests.push(async function testPureEmojiBubble() {
  // v1.509.0 纯 emoji 免气泡大字（微信纯表情消息 同构）：isPureEmoji 纯函数 + 装配挂层
  // + 两侧 bare 渲染 + 长按菜单收窄。断形：纯表情消息照样套绿/白气泡框小字号——微信同
  // 场景无气泡框大字直出，一眼微信一眼不是
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const em = require("../miniprogram/utils/emoji");
  ok("em.fn", em.isPureEmoji("😀") === true && em.isPureEmoji("😂🤣😄") === true && em.isPureEmoji("👍🏻") === true && em.isPureEmoji("1️⃣") === true && em.isPureEmoji("🇨🇳") === true && em.isPureEmoji("👨‍👩‍👧") === true, "isPureEmoji 纯函数：单枚/多枚/肤色修饰/keycap/旗帜/ZWJ 家庭序列全判纯表情");
  ok("em.neg", em.isPureEmoji("abc😀") === false && em.isPureEmoji("123") === false && em.isPureEmoji("©") === false && em.isPureEmoji("😊。") === false && em.isPureEmoji("") === false && em.isPureEmoji("  ") === false && em.isPureEmoji(null) === false, "反例逐路挡回：夹字/裸数字（Emoji_Component keycap 底字）/©（Emoji 但非 Extended_Pictographic，微信也按文字）/标点/空串/空白/null——「有文字就进气泡」分界线");
  const src = read("pages/chat/chat.js");
  ok("em.wire", src.indexOf('const { EMOJI_GROUPS, EMOJIS, isPureEmoji } = require("../../utils/emoji");') >= 0 && src.indexOf("it.pureEmoji = !it.msg.recalled && !it.msg.imgPath && !it.msg.videoPath && !it.msg.voicePath &&") >= 0 && src.indexOf("if (it.pureEmoji) it.md = null;") >= 0, "装配挂 item 层（v1.509.0）：setMessages 循环给纯文字消息挂 it.pureEmoji（不进 msg 防落库垃圾，md 挂 item 层同口径），纯 emoji 跳 md 解析走平文字分支 bare 大字才直出；撤回/图片/视频/语音/文件/名片/歌曲/位置/特殊类型不判");
  const wxml = read("pages/chat/chat.wxml");
  ok("em.wxml", wxml.split("{{item.pureEmoji ? 'bare' : ''}}").length === 3 && wxml.split("{{item.pureEmoji ? 'bare-emoji' : ''}}").length === 3, "两侧气泡挂 bare 去壳、文字节点挂 bare-emoji 大字（他/她两侧同改，split 计数=各 2 处）");
  const wxss = read("pages/chat/chat.wxss");
  ok("em.wxss", wxss.indexOf(".bubble.bare {") >= 0 && wxss.indexOf(".bubble.bare::before {") >= 0 && wxss.indexOf(".bare-emoji {") >= 0 && wxss.indexOf("font-size: 60rpx;") >= 0, "bare 掉背景/内边距/尾巴（微信纯表情无气泡框），bare-emoji 60rpx≈微信 30px 大字");
  ok("em.menu-self", src.indexOf("} else if (isPureEmoji(m.content)) {") >= 0 && src.indexOf('items = ["收藏"];') >= 0, "他侧长按菜单：纯 emoji 只收藏（无词可复制不出复制项，微信纯表情菜单同款）");
  ok("em.menu-ai", src.indexOf(': isPureEmoji(m.content) ? ["收藏"] : ["复制", "收藏"];') >= 0 && src.indexOf(".test(m.content) && !isPureEmoji(m.content)") >= 0, "她侧菜单：默认分支纯 emoji 只收藏、翻译项剔除纯 emoji（无词可翻）");
  // 复制链接（v1.663.0，她侧裸链 tap 复制的 AI 气泡兜底位）：rich-text 内 <a> 小程序天生
  // 不可点，AI 气泡里的链接蓝而点不动——长按菜单在「复制」后插「复制链接」，firstLink
  // 同一套口径抽首个链接（md 显式链 href 括号天然落在截断列外）；图文气泡不出，复制
  // www. 原样不补协议（同 onTextLinkTap 裸链接原文口径）
  ok("cp.link-menu", src.indexOf("const linkUrl = !m.imgPath && !m.videoPath && m.content ? firstLink(m.content) : null;") >= 0 && src.indexOf('if (linkUrl && items[0] === "复制") items.splice(1, 0, "复制链接");') >= 0 && src.indexOf('pick === "复制链接"') >= 0 && src.indexOf("wx.setClipboardData({ data: linkUrl })") >= 0, "AI 文本气泡长按「复制链接」：菜单构造、items[0]===复制 守卫（只在默认文本分支出位）、分发复制 firstLink 原文，三元链本体零动（em.menu-ai/sv.menu 钉文本不变）");
  ok("em.search", src.split('if (!isPureEmoji(m.content)) items.push("搜一搜")').length === 3, "两侧搜一搜条件收窄（split 计数=2 处，无词不搜微信同款），位次零挪动");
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

  ok("ts.tts", ttsSrc.indexOf("api.siliconflow.cn/v1/audio/speech") >= 0 && ttsSrc.indexOf("CosyVoice2-0.5B") >= 0 && ttsSrc.indexOf('responseType: "arraybuffer"') >= 0 && ttsSrc.indexOf("resolve({ buf: res.data, status: 200 })") >= 0 && ttsSrc.indexOf("resolve({ buf: null, status: res.statusCode || 0 })") >= 0 && ttsSrc.indexOf("resolve({ buf: null, status: 0 })") >= 0, "SiliconFlow TTS（CosyVoice2）arraybuffer 拿 mp3，合成契约改 { buf, status }——失败/非 200/网络断 status 上抛真因（v1.679.0 诊断口家族，页面侧据此点名不再装无事）");
  // v1.679.0 失败真因文案（诊断口家族收口）：旧一把「未配置或网络不通」把欠费 402 谎报成网络问题
  ok("tts.why", ttsSrc.indexOf("function whyText(status, key)") >= 0 && ttsSrc.indexOf('if (!key || key.indexOf("可选") >= 0) return "语音 key 未配置";') >= 0 && ttsSrc.indexOf('if (status === 401) return "语音 key 被拒";') >= 0 && ttsSrc.indexOf('if (status === 402) return "语音 key 余额不足";') >= 0 && ttsSrc.indexOf('if (status === 403) return "模型未授权";') >= 0 && ttsSrc.indexOf('if (status === 0) return "网络不通";') >= 0 && ttsSrc.indexOf("synthesize, VOICES, DEFAULT_VOICE, whyText") >= 0, "whyText 失败原因单点（朗读/通话共用一套话术）：空 key 不等 401 直接点明未配置，401 被拒/402 余额不足/403 未授权/0 网络不通/其他 HTTP N/未知「没合成出来」——与 v1.678 设置页语音探针六态同一真相阶梯");
  ok("ts.store", storeSrc.indexOf('AI_VOICE_KEY = "aigf_ai_voice"') >= 0 && storeSrc.indexOf("loadAiVoice, saveAiVoice") >= 0 && storeSrc.indexOf("on === true") >= 0, "开关存布尔（读回 === true 防呆），导出成对");
  // v1.526.0 她的音色可选（SillyTavern TTS voice 同构）：bella 固定女声升级官方八音色
  ok("tts.voice-param", ttsSrc.indexOf("function synthesize(text, key, voice)") >= 0 && ttsSrc.indexOf("VOICES.some((x) => x.id === voice) ? voice : DEFAULT_VOICE") >= 0 && ttsSrc.indexOf('voice: "FunAudioLLM/CosyVoice2-0.5B:" + v') >= 0 && ttsSrc.indexOf('DEFAULT_VOICE = "bella"') >= 0 && ttsSrc.indexOf('id: "claire"') >= 0 && ttsSrc.indexOf('id: "benjamin"') >= 0, "synthesize 音色参数化（非法值白名单拦回缺省 bella 零行为变化），voice 字符串按选值拼出；官方八音色女四男四（音色名写错上游 400 静默降级=她没声音，清单只收官方文档核对过的）");
  ok("tts.store-voice", storeSrc.indexOf('TTS_VOICE_KEY = "aigf_tts_voice"') >= 0 && storeSrc.indexOf("loadTtsVoice, saveTtsVoice") >= 0 && storeSrc.indexOf("tts.VOICES.some((x) => x.id === v) ? v : tts.DEFAULT_VOICE") >= 0, "音色独立键即存（同身份预设家族口径），读写都过白名单拦回缺省——旧账无键读回 bella 零迁移");
  ok("tts.settings-ui", settingsSrc.indexOf("onTtsVoiceChange(e)") >= 0 && settingsSrc.indexOf("store.saveTtsVoice(v.id)") >= 0 && settingsSrc.indexOf('require("../../utils/tts")') >= 0 && setWxml.indexOf("她的音色") >= 0 && setWxml.indexOf('bindchange="onTtsVoiceChange"') >= 0, "设置页音色 picker（她发语音行下）：选择即存即生效，聊天/通话同一把嗓");
  ok("tts.wire", src.indexOf('tts.synthesize(text, this.settings.siliconKey || "", store.loadTtsVoice())') >= 0, "聊天页 TTS 调用点传当前音色（自动转链与长按朗读同一处合成）");
  ok("ts.glue", src.indexOf("this.maybeSpeak(aiMsg, finalText)") >= 0 && src.indexOf("tts.synthesize(text") >= 0 && src.indexOf("if (!text || (!force && !store.loadAiVoice()) || this.unloaded) return null;") >= 0 && src.indexOf('VOICE_DIR + "/v" + Date.now() + ".mp3"') >= 0 && src.indexOf("this.setMessages(this.messages); // 整条重装") >= 0 && src.indexOf("fresh[hit].voicePath = path;") >= 0, "finish 成功分支接 maybeSpeak，落 VOICE_DIR（与他共目录）挂气泡后整条重装（v1.405.0 起带 voicePath 的消息必是完整一条不切片；v1.444.0 起 force 绕开关+返回路径，自动转链不传 force 语义不变；v1.635.0 起落账改对位补丁见 sync.userwin，钉锚随换装移交）");
  ok("ts.silent", src.indexOf("if (!r.buf || this.unloaded || this._renderIndex[m.id] === undefined) return { path: null, status: r.status };") >= 0 && src.indexOf("return { path: path, status: 200 };") >= 0 && src.indexOf("text.length / 4") >= 0, "TTS 失败/退出/清空守卫静默不 toast（纯文字照常在），合成契约 { path, status }——自动转链（settleReply speak 回调）fire-and-forget 不看返回零行为变化，失败 status 留给朗读侧 whyText 点名（v1.679.0）；时长按字数粗估");
  ok("ts.wxml", wxml.indexOf("wx:if=\"{{item.msg.voicePath}}\" class=\"voice-chip {{playingVoice === item.msg.id ? 'playing' : (pausedVoice === item.msg.id ? 'paused' : (item.msg.played === false ? 'unread' : ''))}}\"") >= 0, "她方气泡语音条 chip（与他侧共用样式与 playVoice 回放，v1.217.0 起挂播放波纹态；v1.521.0 起挂未听 unread 态——她发的语音未点开前半透明；v1.554.0 起三态 playing/paused 兜底 unread）");
  ok("ts.set", settingsSrc.indexOf("onAiVoice()") >= 0 && settingsSrc.indexOf("store.saveAiVoice(!store.loadAiVoice())") >= 0 && setWxml.indexOf("她发语音") >= 0 && setWxml.indexOf('bindtap="onAiVoice"') >= 0, "设置页开关行点击翻转即存");
  // v1.430.0 我的身份（数字人架构）：预设 picker 选择即存，激活预设下一轮 sysCore【你们的关系】层生效
  ok("ts.role", settingsSrc.indexOf("roles.loadRole()") >= 0 && settingsSrc.indexOf("roles.saveRole(p.key)") >= 0 && setWxml.indexOf("我的身份") >= 0 && setWxml.indexOf('bindchange="onRoleChange"') >= 0, "设置页身份预设 picker：选择即存 storage aigf_chat_role（v1.430.0 数字人架构）");
  // v1.444.0 长按朗读（SillyTavern 消息级 TTS 同构）：语音开关全开=每条都读太吵、不开=永远无声——按需填中间态
  ok("rd.mod", src.indexOf("async maybeSpeak(m, text, force)") >= 0 && src.indexOf("(!force && !store.loadAiVoice())") >= 0 && src.indexOf("playVoiceOf(m) {") >= 0 && src.indexOf("playVoiceOf(m);") >= 0 && src.indexOf("this.maybeSpeak(aiMsg, finalText)") >= 0, "maybeSpeak 加 force 绕开关+返回落盘路径（自动转链不传 force 语义不变），playVoice 抽出 playVoiceOf 共用播放核心（chip 点击与朗读自动播走同一条链零分叉）");
  ok("rd.demand", src.indexOf("async speakOnDemand(m)") >= 0 && src.indexOf("if (!m || m.voicePath) {") >= 0 && src.indexOf('wx.showLoading({ title: "正在读…", mask: true })') >= 0 && src.indexOf('String(m.content || "").slice(0, 200), true') >= 0 && src.indexOf("if (!r || !r.path) {") >= 0 && src.indexOf('tts.whyText(r ? r.status : null, this.settings.siliconKey || "")') >= 0, "speakOnDemand 主动动作要有反馈：已是语音条直接播、loading「正在读…」、截 200 字合成（CosyVoice2 长文本易超时，微信语音 60s 上限同道理）、失败 toast 按 maybeSpeak 上抛 status 经 whyText 点名真因（v1.679.0 起不再一把「未配置或网络不通」盖脸，不像自动转链全程静默）、成功自动播");
  ok("rd.mkdir", src.indexOf("fsm.mkdir({ dirPath: VOICE_DIR, recursive: true, complete: resolve });") >= 0 && src.indexOf("fsm.writeFile({ filePath: path, data: r.buf, success: resolve, fail: resolve });") >= 0, "TTS 落盘 mkdir 前置（v1.681.0，同 commitVoice v1.680.0/收藏语音再发口同族同目录）：maybeSpeak 合成后 writeFile 直写 VOICE_DIR——全新安装目录没人建过 writeFile 对不存在目录 fail 被 resolve 吞掉即静默丢语音（合成钱白花连红字都没有），同页三口同目录独漏本口；修法 write 前 mkdir recursive 先行（call 页通话 TTS 落盘同款形状）");
  ok("rd.ui", src.indexOf('if (!m.voicePath && !m.videoPath && !isCardMsg(m) && !m.sticker) items.push("朗读");') >= 0 && src.indexOf('pick === "朗读"') >= 0 && src.indexOf("this.speakOnDemand(m);") >= 0, "长按菜单「朗读」项（已是语音条不出——点气泡即播；v1.563.0 起卡牌占位也不出，cm.tts 同域；v1.567.0 表情卡同列，st.menu 同域；v1.575.0 视频条同列 rd.video 同域），pick 分支接 speakOnDemand；流式中也可出（播放不进流式约束）");
  ok("rd.video", src.indexOf('if (!m.voicePath && !m.videoPath && !isCardMsg(m) && !m.sticker) items.push("朗读");') >= 0, "朗读守卫补 videoPath（chat.js，v1.575.0）：「[视频]」占位不可念（占位不可念家族收口，v1.563.0 卡牌/v1.567.0 表情先例）——她侧视频创建链路已退役但账本遗留数据仍可能带 videoPath（她侧视频长按菜单 v1.462/464 就是同款防御位），守卫在 media 判定列 voicePath/videoPath 相邻");
  // v1.445.0 图片提取文字（微信长按图片→提取文字 同构）：截图发她之前先自查图里写了什么
  const aiOcrSrc = read("utils/ai.js");
  const ocrWxss = read("pages/chat/chat.wxss");
  ok("ocr.mod", aiOcrSrc.indexOf("function transcribeImage(settings, photo)") >= 0 && aiOcrSrc.indexOf("temperature: 0") >= 0 && aiOcrSrc.indexOf("detail: \"original\"") >= 0 && aiOcrSrc.indexOf("/^无字[。.\\s]*$/.test(text)") >= 0 && aiOcrSrc.indexOf("translateText, transcribeImage") >= 0, "ai 层识图逐字转录（describePhoto 同款请求形状+容错）：temperature 0 逐字精确，返回三态 null=失败/\"\"=无字哨兵/非空=转录全文，导出成对");
  ok("ocr.wire", src.indexOf('? ["复制", "收藏", "保存图片", "提取文字", "添加到表情"]') >= 0 && src.indexOf('items = ["收藏", "保存图片", "提取文字", "添加到表情"];') >= 0 && src.indexOf("async extractText(m)") >= 0 && src.indexOf("ai.transcribeImage(this.settings, photo)") >= 0 && src.indexOf('title: "正在识别…"') >= 0 && src.indexOf("提取失败（需要识图模型）") >= 0 && src.indexOf('title: "图里没有字"') >= 0 && src.indexOf("this.extractText(m);") >= 0 && src.indexOf("composerLifted: true") >= 0, "两处长按菜单出提取文字（她图复制描述+保存+提取、他图收藏+保存+提取；v1.461.0 起两菜单同插添加到表情，ae.* 同域）+extractText 链（读图复用 readPhotoData→loading→三态明示：失败/无字 toast、有字开面板），识图链与 describeLatestPhoto 同源零新配置，流式中拦");
  ok("ocr.ui", wxml.indexOf('class="plus-panel ocr-panel') >= 0 && wxml.indexOf('<text class="ocr-text" user-select>{{ocrText}}</text>') >= 0 && wxml.indexOf('bindtap="onOcrCopy"') >= 0 && wxml.indexOf("复制全文") >= 0 && ocrWxss.indexOf(".ocr-panel {") >= 0 && ocrWxss.indexOf(".ocr-body {") >= 0 && ocrWxss.indexOf("user-select: text;") >= 0 && src.indexOf('this.closeSheet("ocr", { ocrOpen: false, ocrText: "" });') >= 0, "结果面板复用 plus-panel 半屏骨架与 edit-actions 按钮族（同家族零新样式族）：全文 user-select 可长按自选复制 + 「复制全文」一键 + 关闭/点遮罩走 closeSheet 动画家族");
});

asyncTests.push(async function testVoiceWave() {
  // v1.217.0 语音播放波纹（微信播放语音同构）：播放中 chip 转品牌淡底+三根错相跳动条
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("vw.chip", (wxml.match(/voice-chip \{\{playingVoice === item\.msg\.id \? 'playing' : \(pausedVoice === item\.msg\.id \? 'paused' : ''\)\}\}/g) || []).length === 1 && (wxml.match(/playingVoice === item\.msg\.id \? 'playing' : \(pausedVoice === item\.msg\.id \? 'paused' : \(item\.msg\.played === false \? 'unread' : ''\)\)/g) || []).length === 1, "他/她两侧 chip 挂播放/暂停三态类名（v1.521.0 她侧挂未听 unread 兜底不裸——自己发的语音条不挂未读；v1.554.0 两侧升级 playing/paused/兜底 三态，暂停中 chip 走 paused 态样式）");
  ok("vw.wave", (wxml.match(/class="voice-wave"><view\/><view\/><view\/><\/view>/g) || []).length === 2, "播放中才渲染三根波纹条（wx:if 挂 playingVoice）");
  ok("vw.wxss", wxss.indexOf(".voice-chip.playing") >= 0 && wxss.indexOf(".voice-wave") >= 0 && wxss.indexOf("@keyframes voice-bar") >= 0 && wxss.indexOf("scaleY(0.35)") >= 0, "品牌淡底+错相 delay 三条+底部缩放 keyframes");
  ok("vw.text", wxml.indexOf('playingVoice === item.msg.id ? "暂停" : (pausedVoice === item.msg.id ? "继续" : "播放")') >= 0, "播放中波纹替符号位；v1.554.0 文字三态 暂停/继续/播放（微信 8.0.4x 同款：播放中=暂停、暂停中=继续、静置=播放），两侧 chip 同一表达式");
  // v1.221.0 语音条随时长变宽（微信语音气泡同构）：两侧 chip 挂 min-width 内联（72+秒*6，320rpx 封顶），内容居中
  ok("vw2.width", (wxml.match(/style="\{\{'min-width:' \+ \(72 \+ item\.msg\.voiceSec \* 6 > 320 \? 320 : 72 \+ item\.msg\.voiceSec \* 6\) \+ 'rpx'(\s*\+ \(\(playingVoice === item\.msg\.id \|\| pausedVoice === item\.msg\.id\) \? '; --vp:' \+ voiceProg \+ '%' : ''\))?\}\}"/g) || []).length === 2, "两侧 chip 同一映射，纯表达式零新增状态（v1.248.0 起表达式尾部可带播放进度 --vp 后缀；v1.554.0 暂停态同样保进度条，playing/paused 双条件挂 --vp）");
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
  // v1.534.0 消息到达提示音（微信 设置→新消息通知→声音 同构）：她回复落定响短促双音，
  // 默认开（微信声音档同款）；语音气泡点播不冲突（微信语音消息到达也是先通知音再点开）
  ok("snd.store", storeSrc.indexOf('MSGSOUND_KEY = "aigf_msg_sound"') >= 0 && storeSrc.indexOf("loadMsgSound, saveMsgSound") >= 0 && storeSrc.indexOf("return storage.get(MSGSOUND_KEY) !== false;") >= 0, "开关存布尔默认开（读回 !== false，微信声音档默认开同款），导出成对");
  ok("snd.wire", src.indexOf('this._toneAudio.src = "/assets/wechat-chat/msg.wav";') >= 0 && src.indexOf("msgTone() {") >= 0 && src.indexOf("if (!store.loadMsgSound() || this.unloaded || this._hidden) return;") >= 0 && src.indexOf("if (!failed && !cont && !callBridge.findCall()) { this.runChatFx(content); this.msgTone(); this.msgBuzz(); }") >= 0 && src.indexOf("this._toneAudio.destroy(); // 消息提示音单例随页面销毁一并收（v1.534.0）") >= 0, "落定点挂音（与 v1.531 彩蛋同门：失败/继续续写轮不响），惰性单例 _toneAudio 起播先 stop 防叠音，onUnload 随 audio 家族一并销毁（v1.536.0 落定行补 msgBuzz 改锚；v1.597.0 守卫补 _hidden 隐没页不响改锚；v1.621.0 落定行挂通话探针 tx.incallfx 同款改锚）");
  ok("snd.set", setJs.indexOf("onMsgSound()") >= 0 && setJs.indexOf("store.saveMsgSound(!store.loadMsgSound())") >= 0 && setJs.indexOf("msgSoundOn: store.loadMsgSound(),") >= 0 && setWxml.indexOf("消息提示音") >= 0 && setWxml.indexOf('bindtap="onMsgSound"') >= 0, "设置页开关行点击翻转即存（听筒行同款 weui-cell 家族），文案随档翻转");
  // v1.536.0 消息振动（微信 设置→新消息通知→振动 同构）：她回复落定短振一下，默认开
  //（微信振动档同款），与提示音两档独立各管各的；来电振铃（v1.532.0）独立不受它管
  ok("vb.store", storeSrc.indexOf('MSGVIBRATE_KEY = "aigf_msg_vibrate"') >= 0 && storeSrc.indexOf("loadMsgVibrate, saveMsgVibrate") >= 0 && storeSrc.indexOf("return storage.get(MSGVIBRATE_KEY) !== false;") >= 0, "开关存布尔默认开（读回 !== false，微信振动档默认开同款），导出成对（消息提示音 v1.534.0 同门同构）");
  ok("vb.wire", src.indexOf("msgBuzz() {") >= 0 && src.indexOf("if (!store.loadMsgVibrate() || this.unloaded || this._hidden) return;") >= 0 && src.indexOf('wx.vibrateShort({ type: "light", fail() {} });') >= 0 && src.indexOf("this.msgTone(); this.msgBuzz();") >= 0, "落定点挂振（与 msgTone 同门：失败/继续续写轮不振），light 短振（微信消息轻触感同款），振动档守卫同款读回即判（v1.597.0 守卫补 _hidden 隐没页不振改锚）");
  ok("vb.set", setJs.indexOf("onMsgVibrate()") >= 0 && setJs.indexOf("store.saveMsgVibrate(!store.loadMsgVibrate())") >= 0 && setJs.indexOf("msgVibrateOn: store.loadMsgVibrate(),") >= 0 && setWxml.indexOf('bindtap="onMsgVibrate"') >= 0 && setWxml.indexOf("振动") >= 0, "设置页「振动」行（消息提示音行同款 weui-cell 家族，声音/振动两档独立微信同款分立），文案随档翻转");

  // 来电铃声选择（v1.538.0，微信 设置→新消息通知→来电铃声 同构）：三档即存即试听，来电信
  // 即时生效；回铃音（v1.535.0）是网络侧不受它管（微信铃声选择也是接听方本地响铃语义）
  const ringWav2 = require("fs").statSync(__dirname + "/../miniprogram/assets/wechat-chat/ring2.wav");
  const ringWav3 = require("fs").statSync(__dirname + "/../miniprogram/assets/wechat-chat/ring3.wav");
  ok("rt.store", storeSrc.indexOf('RINGTONE_KEY = "aigf_ringtone"') >= 0 && storeSrc.indexOf('const RING_TONES = ["ring", "ring2", "ring3"];') >= 0 && storeSrc.indexOf("loadRingTone, saveRingTone") >= 0 && storeSrc.indexOf('RING_TONES.indexOf(v) >= 0 ? v : "ring"') >= 0, "档位存键名字符串只认内置三档，非法/未设都归默认叮咚（loadRingTone/saveRingTone 成对导出，异常静默同家族）");
  ok("rt.wire", src.indexOf('this._ringAudio.src = "/assets/wechat-chat/" + store.loadRingTone() + ".wav";') >= 0 && src.indexOf("startCallinRing()") >= 0, "来电振铃读铃声档：横幅弹出即按设置页选的档响铃（资产同名 wav 一一对应），v1.532.0 振铃链零分叉只换 src 来源");
  ok("rt.set", setJs.indexOf('const RING_NAMES = { ring: "叮咚（默认）", ring2: "清脆双音", ring3: "柔和三音" };') >= 0 && setJs.indexOf("onRingTone()") >= 0 && setJs.indexOf("store.saveRingTone(k);") >= 0 && setJs.indexOf("wx.createInnerAudioContext();") >= 0 && setJs.indexOf("if (this._tonePrev)") >= 0 && setWxml.indexOf('bindtap="onRingTone"') >= 0 && setWxml.indexOf("来电铃声") >= 0, "设置页「来电铃声」行（振动行同款 weui-cell 家族）：action sheet 三档带当前档 ✓，选中即存即试听（即用即建即毁，onUnload 兜底同收不留尾音），文案随档刷新");
  ok("rt.assets", ringWav2.size > 8000 && ringWav3.size > 8000, "新增两档铃声资产 ring2.wav 清脆双音（E6+A6 两记）/ring3.wav 柔和三音（C5-E5-G5 琶音）：PCM 8kHz 16-bit 单声道同 ring.wav 家族格式，20ms 淡入淡出防爆音+循环呼吸尾");

  // v1.675.0 设置页连接测试（微信 设置→帮助与反馈→🔧修复工具→网络诊断 同构）：档案自动同步
  // 全程静默、聊天发送失败只 toast「请重试」——出问题没有看得见的自测口。点行发一次
  // GET /profile?since=now 空集探测（不拉不写数据），v1.676.0 起一次请求验四件事「地址可达+
  // PIN 正确+服务活着+模型 key 已配」（bridge /profile 响应带 model 布尔 presence 声明）
  ok("ct.set", setJs.indexOf("onConnTest()") >= 0 && setJs.indexOf('base + "/profile?since="') >= 0 && setJs.indexOf('"X-Pin": pin') >= 0 && setJs.indexOf("hisData.loadBridgeBase()") >= 0 && setJs.indexOf("hisData.loadBridgePin()") >= 0 && setJs.indexOf("this._connTesting") >= 0 && setJs.indexOf("res.data.model === false") >= 0 && setWxml.indexOf('bindtap="onConnTest"') >= 0 && setWxml.indexOf("连接测试") >= 0, "设置页「连接测试」行（聊天接口区 API 地址/模型行同款 weui-cell 家族）：请求走 hisData 读 bridge 地址+PIN（与聊天/同步同源一份配置不另设），GET /profile?since=now 空集探测不拉不写任何数据，v1.676.0 响应 model===false 出「模型 key 未配置」红态（presence 验证老 bridge 无字段不误报），守卫 _connTesting 防连点并发探测");
  ok("ct.ui", setJs.indexOf('connLine: "正在连接…"') >= 0 && setJs.indexOf('"正常 · "') >= 0 && setJs.indexOf("地址可达 · PIN 不对") >= 0 && setJs.indexOf("服务异常 · HTTP ") >= 0 && setJs.indexOf("连不上 · 查网络/合法域名") >= 0 && setJs.indexOf("服务正常 · 模型 key 未配置") >= 0 && setWxml.indexOf("conn-ok") >= 0 && setWxml.indexOf("conn-bad") >= 0, "结果行五态措辞与着色（v1.676.0 补模型 key 态）：测试中/正常·耗时（绿 conn-ok）/PIN 不对与 HTTP 异常与连不上与 key 未配置（红 conn-bad，备份陈旧行同款红字警示家族），响应 ok:true 判活+model 布尔验 key（undefined≠false 不误报）");

  // v1.677.0 设置页语音测试（诊断口家族第三钉）：TTS/ASR/语义召回三链共用的 siliconKey 无
  // 自测口——过期/欠费时全链静默降级，「她突然不说话」无处排查（v1.431.4 事故同坑）。
  // 对端探针两段式（v1.678.0）：GET /v1/models 验 key 身份（零消耗）→ POST /v1/audio/speech
  // 1 字真探验「能发声」（tts.js 同款 CosyVoice2）——免费清单接口对欠费账户照样 200，抓不住 402
  ok("vt.set", setJs.indexOf("onVoiceTest()") >= 0 && setJs.indexOf("https://api.siliconflow.cn/v1/models") >= 0 && setJs.indexOf("https://api.siliconflow.cn/v1/audio/speech") >= 0 && setJs.indexOf("FunAudioLLM/CosyVoice2-0.5B") >= 0 && setJs.indexOf('Authorization: "Bearer " + key') >= 0 && setJs.indexOf("config.loadSettings().siliconKey") >= 0 && setJs.indexOf("this._voiceTesting") >= 0 && setWxml.indexOf('bindtap="onVoiceTest"') >= 0 && setWxml.indexOf("语音测试") >= 0, "设置页「语音测试」行（连接测试同款 weui-cell 家族，诊断口家族第三钉）：key 读 config.loadSettings().siliconKey（chat.js/call.js 同源一份不另设），两段式探针——GET /v1/models 零消耗验 key 身份，200 后 POST /v1/audio/speech 1 字真探验能发声（tts.js 同款 CosyVoice2，手动点击才发成本约零），守卫 _voiceTesting 防连点；没 key 不发请求分态提示（空 key 只会 401 误报成服务问题）");
  ok("vt.ui", setJs.indexOf('voiceLine: "正在测试…"') >= 0 && setJs.indexOf('"正常 · 能发声 · "') >= 0 && setJs.indexOf("key 被拒 · HTTP ") >= 0 && setJs.indexOf("key 有效 · 余额不足，充值后恢复") >= 0 && setJs.indexOf("key 有效 · 模型未授权 · HTTP 403") >= 0 && setJs.indexOf("服务异常 · HTTP ") >= 0 && setJs.indexOf("连不上 · 查网络/合法域名") >= 0 && setJs.indexOf("未配置 · utils/secret.js 填 siliconKey") >= 0 && setWxml.indexOf("voiceState === 'ok' ? 'conn-ok'") >= 0 && setWxml.indexOf("voiceState === 'bad' ? 'conn-bad'") >= 0, "语音结果行措辞与着色（v1.678.0 六态）：测试中/正常·能发声·耗时（绿 conn-ok）/key 被拒 HTTP、key 有效·余额不足（充值后恢复）、key 有效·模型未授权、服务异常 HTTP、连不上、未配置（红 conn-bad），着色复用连接测试家族类名不另设新样式");
});

asyncTests.push(async function testVoiceFast() {
  // v1.228.0 语音 2 倍速+长按语音条菜单（微信长按语音条 同构）：速率全局记忆，菜单速率+听筒双项
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const storeSrc = read("utils/store.js");
  const src = read("pages/chat/chat.js");
  const wxml = read("pages/chat/chat.wxml");

  ok("vf.store", storeSrc.indexOf('VOICE_FAST_KEY = "aigf_voice_fast"') >= 0 && storeSrc.indexOf("loadVoiceFast, saveVoiceFast") >= 0, "速率开关存布尔 storage，导出成对");
  ok("vf.play", src.indexOf("this.audio.playbackRate = store.loadVoiceFast() ? 2 : 1;") >= 0 && src.indexOf("playbackRate") < src.indexOf("this.audio.play();"), "每次回放前按全局档设 playbackRate（2/1），速率随档生效");
  ok("vf.menu", src.indexOf("onVoiceRate(e)") >= 0 && src.indexOf('fast ? "恢复正常速度" : "2倍速播放"') >= 0 && src.indexOf('ear ? "用扬声器播放" : "用听筒播放"') >= 0 && src.indexOf('store.saveVoiceFast(pick === "2倍速播放")') >= 0, "长按语音条 action sheet（速率项+听筒反项）动态文案，切档即存；v1.410.0 起收事件参按条定位（转文字项按内容在没在插首项）；v1.555.0 起分发按 pick 字符串不按下标");
  ok("vf.live", src.indexOf("if (this.audio) this.audio.playbackRate = on ? 2 : 1;") >= 0 && src.indexOf("wx.setInnerAudioOption({ speakerOn: !on, fail() {} });") >= 0, "回放中切换立即生效（热改速率/重设听筒）不重播");
  ok("vf.wxml", (wxml.match(/catchtap="playVoice" catchlongpress="onVoiceRate"/g) || []).length === 2, "两侧语音条挂长按（catch 阻断冒泡不触气泡菜单），点按回放照旧");
  ok("vl.menu", src.indexOf('items.push("收藏"); // 语音收藏') >= 0 && src.indexOf('m.role === "user" && Date.now() - m.ts < 2 * 60 * 1000 ? "撤回" : "删除"') >= 0, "长按语音条菜单尾两项补全（v1.555.0，微信同位次）：收藏直连 favoriteMsg（chip catchlongpress 拦走后收藏不再绕多选），我侧 2 分钟窗内同槽「撤回」窗后/她侧「删除」");
  ok("vl.pick", src.indexOf('if (pick === "收藏") {\n          this.favoriteMsg(m);') >= 0 && src.indexOf("if (m.role === \"user\") this.delUserMsg(m);") >= 0 && src.indexOf("else this.delReply(m);") >= 0 && src.indexOf('this.setData({ showTranscript: m.id })') >= 0, "pick 分发四向闭合：收藏→favoriteMsg（语音分支 v1.452.0 现成链）/删除按角色→delUserMsg|delReply（删除守卫 v1.554.0 已收暂停态）/撤回→recallMsg/转文字→showTranscript 灰字块");
  ok("rc.voice", src.indexOf("if ((this.data.playingVoice === m.id || this.data.pausedVoice === m.id) && this.audio) {\n      this.audio.stop();\n      this.setData({ playingVoice: \"\", pausedVoice: \"\", voiceProg: 0 });\n    }") >= 0, "撤回即收（v1.556.0，微信撤回正在播的语音条声音立停 同构）：recallMsg 补音频收链——播放中/暂停中的语音条被撤回时 audio.stop+playingVoice/pausedVoice/voiceProg 清零，删除守卫（v1.554.0）同款三行；v1.555.0 撤回才成语音条真实可达路径，此前无守卫声音照响");
  ok("vl.remind", src.indexOf('items.push("提醒");\n      items.push(m.role === "user" && Date.now() - m.ts < 2 * 60 * 1000 ? "撤回" : "删除");') >= 0 && src.indexOf('} else if (pick === "提醒") {\n          this.onRemind(m); // v1.650.0 语音条提醒（通用链零改直复，v1.415.0 通用菜单先例）') >= 0, "长按语音条菜单补「提醒」（v1.650.0，微信长按语音条→提醒 同构）：v1.415.0 提醒是全消息类型标配（通用菜单挂置顶后搜一搜前），语音条 chip catchlongpress 拦长按走专用菜单（v1.228.0）后漏网——两侧语音条都到不了提醒口；位次同微信 收藏→提醒→撤回|删除（转发单对话无语义同 v1.555 口径），onRemind 通用链零改直复（msgTs+previewOf 对语音条都有，转写降级占位「[语音]」也照落提醒预览），到点灰字行/跳回/清空保留全走 v1.415 现成链零新增");

  // v1.654.0 语音条补「多选+置顶聊天」（微信长按语音条→多选/置顶 同构）：v1.226 多选/v1.414
  // 置顶聊天是全消息类型标配，同 v1.650 提醒漏网家族——语音条 chip catchlongpress 拦长按走
  // 专用菜单（v1.228.0）后逐项漏。位次挂删除后（微信语音条菜单删除→多选 同位次），置顶/取消
  // 置顶同槽（v1.414 口径），pick 分支接 enterMulti/togglePin 通用链零改直复
  ok("vl.multi-pin", src.indexOf('if (!this.data.streaming) items.push("多选");\n      items.push(store.loadPin() === m.ts ? "取消置顶" : "置顶聊天");') >= 0, "语音条菜单尾补「多选+置顶聊天」（删除后位次同微信语音菜单）：多选流式中不进选择态（同通用菜单守卫），置顶/取消置顶同槽按 ts 定位");
  ok("vl.multi-pin-pick", src.indexOf('} else if (pick === "多选") {\n          this.enterMulti(); // v1.654.0 语音条多选（通用链零改直复，v1.226.0 通用菜单先例）') >= 0 && src.indexOf('this.togglePin(m); // v1.654.0 语音条置顶（通用链零改直复，v1.414.0 通用菜单先例）') >= 0, "pick 分支两向闭合：多选→enterMulti 进选择态（批量删链现成），置顶→togglePin（置顶条/跳原文/取消全走 v1.414 现成链零新增）");
});

asyncTests.push(async function testDraft() {
  // v1.229.0 输入草稿（微信会话草稿 同构）：逐键入账，重进恢复，发送/清空连清
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const storeSrc = read("utils/store.js");
  const src = read("pages/chat/chat.js");
  const setJs = read("pages/settings/settings.js");

  ok("dg.store", storeSrc.indexOf('DRAFT_KEY = "aigf_draft"') >= 0 && storeSrc.indexOf("loadDraft, saveDraft, clearDraft") >= 0 && storeSrc.indexOf('typeof v === "string" ? v : ""') >= 0, "草稿存原文（读回字符串防呆），导出成对");
  ok("dg.input", src.indexOf("store.saveDraft(e.detail.value);") < 0 && src.indexOf("this._draftTimer") >= 0 && src.indexOf("if (!this.data.inputText) {") >= 0 && src.indexOf("const draft = store.loadDraft();") >= 0, "onInput 草稿 500ms 防抖（v1.431.2 逐键 setStorageSync 真机卡输入法退役），onShow 输入框空才回填（不覆盖正在打的字）");
  ok("dg.clear", src.indexOf('this.setData({ inputText: "", quote: "", quoteImg: "" });\n    this._inputText = "";') >= 0 && src.indexOf("store.clearDraft();") >= 0 && src.indexOf("store.saveDraft(m.editBack);") >= 0, "发出即清草稿（镜像同步），撤回编辑填回输入栏同步入账");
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

  ok("hp.count", count === 12, "十二口同款轻震动（两侧长按菜单/语音条/贴纸长按/多选勾选/回应浮条/点文件卡/设提醒选定/到点出提醒行/点链接卡/v1.536.0 消息振动/v1.657.0 点裸链接；v1.528.0 拍一拍触感随全功能退役收走）");
  ok("hp.menu", src.indexOf('onUserMsgLongPress(e) {\n    wx.vibrateShort({ type: "light", fail() {} });') >= 0 && src.indexOf('onAiMsgLongPress(e) {\n    wx.vibrateShort({ type: "light", fail() {} });') >= 0, "两个长按菜单入口先震后判守卫（弹出必有触感）");
  ok("hp.tap", src.indexOf("toggleSel(e) {\n    if (!this.data.multiOpen) return;") >= 0 && src.indexOf('wx.vibrateShort({ type: "light", fail() {} }); // 勾选切换触感（v1.231.0，微信多选同款）') >= 0, "勾选在守卫后触发（无效操作不震动）");
});

asyncTests.push(async function testEmojiGroups() {
  // v1.233.0 表情面板分类 tab（微信表情面板同构）：六分组建组，底部 tab 条切换网格
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const groups = require(__dirname + "/../miniprogram/utils/emoji.js").EMOJI_GROUPS;
  const all = groups.reduce((a, g) => a.concat(g.emojis), []);
  const wxml = read("pages/chat/chat.wxml");
  const src = read("pages/chat/chat.js");

  ok("ec.data", groups.length === 6 && groups.every((g) => g.key && g.label && g.emojis.length >= 7), "六分组建组（smile/hand/animal/food/heart/symbol），每组非空");
  ok("ec.unique", new Set(all).size === all.length && src.indexOf('const { EMOJI_GROUPS, EMOJIS, isPureEmoji } = require("../../utils/emoji");') >= 0 && src.indexOf("const EMOJIS = [") < 0, "全量池由分组拼接去重，chat.js 不再自带平铺数组");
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

asyncTests.push(async function testJumpFlashFamily() {
  // v1.551.0 跳转落点高亮补全（微信 跳到历史消息带高亮 同构）：v1.208.0 flashMessage 只接了
  // 引用跳转一处，搜索回跳（v1.188.0）/置顶跳转/提醒跳回（v1.415.0）三处都是裸 scrollInto
  // 无视觉反馈——跳到几百条前的历史得自己找是哪条。三处各补一行 flashMessage（重复点也重闪）
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("jf.search", src.indexOf("scrollInto: id || m.id });\n    this.flashMessage(id || m.id);") >= 0, "consumeSearchJump 定位后闪高亮（搜索回跳同引用跳转同款）");
  ok("jf.pin", src.indexOf("const rid = this.revealIndex(idx) || id;\n    this.flashMessage(rid);") >= 0, "onPinJump 置顶跳转落点闪高亮，重复点也重闪");
  ok("jf.rem", src.indexOf("const rid = this.revealIndex(idx) || this.messages[idx].id;\n    this.flashMessage(rid);") >= 0, "onRemJump 提醒跳回落点闪高亮");
  ok("jf.family", (src.match(/this\.flashMessage\(/g) || []).length === 4, "flashMessage 四处调用全接上：引用+搜索+置顶+提醒，跳转高亮家族闭合");
});

asyncTests.push(async function testPreviewSwipe() {
  // v1.209.0 点图连滑（微信同构）：previewImage 收整段会话照片，点一张可左右滑到前后图；
  // v1.547.0 统一换 previewMedia 现代 viewer（朋友圈 v1.497.0 同款，自带 N/N 计数条）
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");

  ok("pj.multi", src.indexOf("onPreviewImg(e)") >= 0 && src.indexOf("m.imgPath && !m.recalled && !m.imgFail") >= 0 && src.indexOf(".map((m) => m.imgPath)") >= 0, "预览列表收全账本照片（撤回/已清理不进），current 指到点的这张");
  ok("pj.fallback", src.indexOf("const list = urls.length ? urls : [path]") >= 0 && src.indexOf('wx.previewMedia({ urls') >= 0, "空列表兜底只看本张，仍走现代 viewer（previewMedia）");
  ok("pj.media", src.indexOf("wx.previewMedia({ urls: list.map((u) => ({ url: u })), current: Math.max(list.indexOf(path), 0) })") >= 0, "点图进 previewMedia 现代看图器：urls 转对象数组，current 折成索引带 N/N 计数条（微信同款）");
});

asyncTests.push(async function testPagedRender() {
  // v1.210.0 聊天记录分页渲染（微信翻聊天记录同构）：首屏只装配尾部一页，滚到顶扩窗装载更早
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("pg.window", src.indexOf("const PAGE_SIZE = 60;") >= 0 && src.indexOf("this._visibleFrom = Math.max(0, history.length - PAGE_SIZE);") >= 0 && src.indexOf("buildChatView(messages.slice(from), null, null, { typingId") >= 0, "首屏只装配尾部一页（PAGE_SIZE 60），窗口外账本仍在");
  ok("pg.more", src.indexOf('renderList.unshift({ kind: "more", key: "more" });') >= 0 && src.indexOf("indexById[id] += 1") >= 0 && src.indexOf("if (this._visibleFrom > messages.length) this._visibleFrom = 0;") >= 0, "窗口头 more 条占位 + indexById 整体 +1 + 清空/重载防越界");
  ok("pg.load", src.indexOf("loadEarlier() {") >= 0 && src.indexOf("if (this._loadingEarlier || this._visibleFrom <= 0) return;") >= 0 && src.indexOf("this._visibleFrom = Math.max(0, this._visibleFrom - PAGE_SIZE);") >= 0 && src.indexOf("scrollInto: anchor ? anchor.id :") >= 0, "滚到顶向前扩一页并锚定原第一条不跳位，装载锁防重入，到头不再装");
  ok("pg.reveal", src.indexOf("revealIndex(idx) {") >= 0 && src.indexOf("if (idx < this._visibleFrom)") >= 0 && src.indexOf("this.revealIndex(idx)") >= 0 && src.indexOf("this.revealIndex(idx) || id") >= 0, "搜索/引用跳转窗口外先扩窗再锚定（v1.632.0 起对位后下标 idx 统一走扩窗）");
  ok("pg.wxml", wxml.indexOf('bindscrolltoupper="loadEarlier"') >= 0 && wxml.indexOf("item.kind === 'more'") >= 0 && wxml.indexOf("上滑加载更早的消息") >= 0 && wxss.indexOf(".load-earlier") >= 0, "scroll-view 挂上滑装载 + more 条灰字渲染与样式");
});

asyncTests.push(async function testEditReply() {
  // v1.211.0 编辑她的回复（SillyTavern Edit message 同构）：长按→编辑，半屏改稿保存落库
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("ed.menu", src.indexOf('items.push("编辑")') >= 0 && src.indexOf('pick === "编辑"') >= 0 && src.indexOf("onEditMsg(m)") >= 0, "长按菜单非流式出「编辑」，长按菜单→改稿面板");
  ok("ed.open", src.indexOf("onEditMsg(m) {") >= 0 && src.indexOf("editOpen: true, editId: m.id, editDraft: m.content") >= 0 && src.indexOf("onEditInput(e)") >= 0, "面板带原文案打开，textarea 输入进 editDraft");
  ok("ed.save", src.indexOf("saveEdit() {") >= 0 && src.indexOf("m.content = draft;") >= 0 && src.indexOf("fresh[hit].content = draft;") >= 0 && src.indexOf('[path + ".content"]: draft') >= 0, "保存改账本原位补丁（v1.635.0 改稿窗口对位见 sync.userwin，钉锚随换装移交），气泡路径同步新文案");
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
  ok("dm.voice", src.indexOf("if ((this.data.playingVoice === m.id || this.data.pausedVoice === m.id) && this.audio)") >= 0 && src.indexOf("delReply(m) {") >= 0, "正在回放或暂停中的语音先停再删，播放态含暂停态一并复位（v1.554.0 删除守卫收 pausedVoice 悬挂）");
  ok("dm.guard", src.indexOf("if (this.unloaded || this.data.streaming) return;") >= 0 && src.indexOf("if (!res.confirm || this.unloaded || this.data.streaming) return;") >= 0, "退出/流式在弹窗前后双守卫静默放弃");
});

asyncTests.push(async function testMultiPhoto() {
  // v1.213.0 相册多选连发（微信 ⊕→相册 count 9 同构）：一次勾多张逐条落库，只触发一轮回复
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const composer = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");

  ok("mc.count", src.indexOf('count: sourceType === "camera" ? 1 : 9') >= 0, "相册一次可选 9 张，拍摄仍单张");
  ok("mc.loop", src.indexOf("const pending = [];") >= 0 && src.indexOf("for (const f of files)") >= 0 && src.indexOf("this.persistChatPhoto(f.tempFilePath") >= 0, "逐张持久化进 pending");
  ok("mc.bail", src.indexOf("pending.forEach((p) => fsm.unlink") >= 0, "中途退出/流式开始清掉已存的一个不留");
  ok("mc.ledger", (src.indexOf('imgPath: p.path, content: "", ts: Date.now()') >= 0 || (src.indexOf("messageComposer.userMedia") >= 0 && composer.indexOf("function userMedia") >= 0)) && src.indexOf("this.requestAi(aligned)") >= 0, "逐条落库成多条消息，整组只触发一轮请求");
});

asyncTests.push(async function testMixedMedia() {
  // v1.215.0 相册混合多选（微信 ⊕→相册 图+视频混选同构）：一格通吃按 fileType 分流，视频格退役
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const composer = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");

  ok("mx.type", src.indexOf('mediaType: ["image", "video"],') >= 0 && src.indexOf("maxDuration: 60,") >= 0 && src.indexOf("sendVideo() {") < 0, "相册/拍摄一格通吃图+视频 60s，独立视频入口退役（微信 ⊕ 菜单本无此项）");
  ok("mx.split", src.indexOf('f.fileType === "video"') >= 0 && src.indexOf("await this.persistChatVideo(f.tempFilePath)") >= 0 && src.indexOf("this.persistChatPhoto(f.tempFilePath") >= 0, "按 fileType 分流落盘：图保存原图、视频直拷");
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
    const chip = 'class="quote-chip" data-id="{{item.msg.quoteId}}" bindtap="onQuoteJump"';
    const first = wxml.indexOf(chip);
    const aiMark = wxml.indexOf("她引用回复（v1.407.0）"); // AI 分支专属注释锚（user 分支在前、AI 骰面在后，不能用全局 dice-face 定位）
    const aiChip = aiMark >= 0 ? wxml.indexOf(chip, aiMark) : -1;
    return first >= 0 && aiMark > 0 && aiChip > aiMark && aiChip < wxml.indexOf("dice-face", aiMark) // AI 气泡顶：chip 在骰面卡之前
      && wxml.indexOf('class="quote-chip-thumb"', first) > 0; // v1.651.0 chip 内缩略图渲染位（wx:if 摘录或图）
  })(), "AI 气泡顶挂 quote-chip（类与 onQuoteJump 跳转全复用他侧链路；v1.651.0 图片引用缩略图同 chip），与 user 分支同款节点共两处");
  ok("hq.whole", tgSrc.indexOf('"quote"') >= 0, "REPLY_WHOLE_KEYS 含 quote——带引用的 AI 消息分条时整条保留（引用块不碎）");
  // v1.652.0 图对称回应：他引用图说话（v1.651 摘图不摘字口 quote 恒空），她也引用那张图回——
  // v1.407 对称回应只认文字摘录，图引用轮整条不演，微信「对方引用你的图回你带缩略图」缺失
  const imgSym = { id: "m9", quoteId: "m8", content: "这猫也太好玩了", quote: "", quoteImg: "/test/aigf_photo/q0.jpg" };
  ok("hq.img-sym", (function () { const r = cf.pickHerQuote(0.49, imgSym); return r && r.quoteId === "m8" && r.quoteImg === imgSym.quoteImg && r.quote === ""; })() && cf.pickHerQuote(0.5, imgSym) === null, "图对称回应：quoteImg 在场 rand<0.5 挂同图缩略图，quoteId 穿透他的引用轮落库指向被引原图（点跳回图的原文），边界 0.5 归不演");
  ok("hq.img-note", (function () { const r = cf.pickHerQuote(0.4, { id: "m8", content: "看图说话", quote: "图里的字", quoteImg: "/test/aigf_photo/q1.jpg" }); return r && r.quoteImg === "/test/aigf_photo/q1.jpg" && r.quote === "图里的字"; })(), "图分支在文字对称前：quoteImg 在场即以图为本体，quote 作图注摘字随挂不截断（他侧已按 40 字摘好）");
  ok("hq.img-nomiss", (function () { const long = long40 + long40; return cf.pickHerQuote(0.9, { id: "m7", content: long, quote: "", quoteImg: "/test/aigf_photo/q2.jpg" }) === null; })(), "图引用不落长文偶发：图分支没演（rand≥0.5）同条不双演——长文偶发守卫加 quoteImg 反拦");
  ok("hq.img-wire", (function () {
    const pass = src.indexOf("quoteImg: lastUser.quoteImg || \"\"") >= 0; // 编排层 lastUser 传参带图
    const mount = src.indexOf("aiMsg.quoteImg = hq.quoteImg || \"\";"); // aiMsg 挂载在流式开笔前同位
    const sysImg = src.indexOf("挂在他发的图片下面");
    const sysOld = src.indexOf("挂在他说的「\" + hq.quote + \"」下面");
    return pass >= 0 && mount >= 0 && sysImg >= 0 && sysOld >= 0 && sysImg < sysOld; // 文案分岔：图分支在前、文字对称照旧
  })(), "编排层：lastUser 传 quoteImg、aiMsg 挂 quoteImg（chip 缩略图 v1.651 渲染已通），herQuoteSys 图文两态分岔");
  ok("hq.img-whole", tgSrc.indexOf('"quoteImg"') >= 0, "REPLY_WHOLE_KEYS 含 quoteImg——她带图引用的长文分条整条保留（引用图块不碎）");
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
  ok("lc.wxml", wxml.indexOf("item.msg.location && !item.msg.recalled") >= 0 && wxml.indexOf("loc-name") >= 0 && wxml.indexOf('!item.msg.type && !item.msg.sticker}}"><block wx:if="{{item.msg.segs}}">') >= 0, "位置卡渲染（撤回灰字不渲染），文字分支排除 location/骰拳 type/表情包 sticker 防 [位置][骰子][表情] 占位重复出（红包退役 v1.431.11 后排除链已无 red；v1.527.0 补 sticker 排他侧表情包图下双显老账）；v1.509.0 文字节点包 bare-emoji 条件 text 纯表情大字直出；v1.657.0 排除链尾接 segs 嵌套渲染（裸链接切段 v1.657.0）");
  ok("lc.wxss", wxss.indexOf(".loc-name") >= 0 && wxss.indexOf(".loc-name {\n  color: var(--wx-link);") >= 0 && wxss.indexOf(".loc-addr") >= 0, "蓝字地名卡微信同款配色（名称蓝走链接 token 亮暗自适+地址弱灰）");
  // v1.473.0 位置卡补全（微信点位置卡→地图详情 同构）：我侧真坐标落账+点卡开地图；她侧裸文字补成蓝字卡
  ok("lc.geo", composer.indexOf("const lat = o.lat == null || o.lat === \"\" ? NaN : Number(o.lat);") >= 0 && composer.indexOf("hasGeo ? { name, address, lat, lon } : { name, address }") >= 0, "chooseLocation 真经纬度随卡落账（非法值/空串丢弃不带坐标，她侧虚构地点照旧纯展示）");
  ok("lc.open", src.indexOf("onLocTap(e) {") >= 0 && src.indexOf("Number.isFinite(Number(m.location.lat))") >= 0 && src.indexOf("wx.openLocation({") >= 0, "点位置卡开地图：带坐标才开 wx.openLocation（微信同款大图+POI+周边导航），无坐标/旧卡/她侧卡自守卫不动");
  ok("lc.tap-wire", wxml.indexOf("class=\"loc-card\" data-id=\"{{item.msg.id}}\" bindtap=\"onLocTap\"") >= 0 && wxml.split("class=\"loc-card\"").length - 1 === 2, "user 侧卡挂 onLocTap（唯一带 data-id 的一处），她侧卡同 class 无 tap");
  ok("lc.her", wxml.indexOf("!item.msg.file && !item.msg.location && !item.msg.link && !item.msg.sticker}}") >= 0 && wxml.split("item.msg.location && !item.msg.recalled").length - 1 === 2, "她发位置补蓝字地名卡（v1.322.0 落账一直裸文字 [位置] 名，收藏页 v1.456.0 有卡形态聊天页没有）：AI 正文排除链加 location 防双份；v1.527.0 排除链收编 sticker 防表情包图下 [表情] 占位双份");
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
  ok("rq.exclusive", src.split("reactQuickOpen: false").length - 1 >= 8, "全部面板开关互收浮条（⊕/转账/表情包/笑脸/贴表情/编辑/多选/语音切换，红包面板退役后退出互斥族）");
  ok("rq.wire", wxml.split('bindtap="onBubbleTap"').length - 1 >= 2 && src.indexOf("onAiBubbleTap") < 0, "两侧气泡统一双击入口，旧 onAiBubbleTap 无残留");
  ok("rt.wxml", wxml.indexOf('class="plus-panel react-panel') >= 0 && wxml.split("react-tag").length - 1 >= 2 && wxml.indexOf('catchtap="onReactRemove"') >= 0, "面板复用 plus-panel+emoji 网格，两侧气泡角挂贴纸点撤");
  ok("rt.wxss", wxss.indexOf(".react-tag") >= 0 && wxss.indexOf("rgba(0, 0, 0, 0.12)") >= 0, "白底圆角贴纸叠气泡外沿（微信同款阴影）");
});

asyncTests.push(async function testKeyboardPad() {
  // v1.431.7 自垫层退役（微信原生聊天同款回归）：adjust-position=false+margin-bottom 自垫层
  // 聚焦后必 setData（kbH），真机聚焦回调 setData 杀 IME——「输入不了/弹回/打不开」三轮全指向
  // 这条链且 devtools 无 keyboardheightchange 全程测不到；回归原生推页，聚焦路径零 JS 零 setData
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("kb.adjust", wxml.indexOf('adjust-position="{{true}}"') >= 0, "textarea 回归原生推页（聚焦零 JS，键盘由系统托管）");
  ok("kb.no-pad", wxml.indexOf("kbH") < 0 && wxml.indexOf("keyboardheightchange") < 0, "自垫层样式与高度事件全部退役");
  ok("kb.zero-js", src.indexOf("onKbChange") < 0 && src.indexOf("_kbTimer") < 0 && src.indexOf("kbH:") < 0, "js 无垫层 data 字段/事件处理器/挂起定时器");
  ok("kb.minh", wxss.indexOf("page .chat-dock { min-height: calc(92rpx + env(safe-area-inset-bottom)); }") >= 0 && wxss.indexOf("page .input-bar {\n  min-height:") >= 0, "dock/input-bar min-height：静息几何不变，多行长高不裁");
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
  ok("md.hltok", code.tokens && code.tokens[0][0].t === "const" && code.tokens[0][0].c === "kw" && code.tokens[0].some((s) => s.t === "1" && s.c === "num") && code.tokens.length === 2, "代码块随解析出逐行分段（markdown.js 接 highlight.lines，kw/num 类名就位）");
  const open = md.parse("```js\nconst a").blocks[0];
  ok("md.fenceopen", open.type === "code" && open.text === "const a", "未闭合围栏吃尾即停——流式半截渲染安全");

  const ls = md.parse("- 甲\n- 乙\n1. 一\n2. 二\n> 引一句\n## 小标题").blocks;
  ok("md.blocks", ls.map((b) => b.type).join(",") === "ul,ol,quote,h" && ls[0].items.length === 2 && ls[3].level === 2, "列表/引用/标题块级各归各类，连续行聚组");
  ok("md.safe", wxml.indexOf('<rich-text nodes="{{b.nodes}}" />') >= 0 && JSON.stringify(md.parse("<img>**x**")).indexOf('"name":"img"') < 0, "零 HTML 字符串产出——文本节点转义，标签仅 span/a 白名单");

  ok("md.wire", src.indexOf("mdOf(m, skipCache) {") >= 0 && src.split('["renderList[" + ').length - 1 >= 3 && wxml.indexOf('wx:for="{{item.md.blocks}}"') >= 0 && wxml.indexOf("<block wx:else><block wx:if=\"{{item.msg.segs}}\">") >= 0 && wxml.indexOf("<text wx:else class=\"{{item.pureEmoji ? 'bare-emoji' : ''}}\">{{item.msg.content}}</text>") >= 0, "装配/流式/编辑/变体 content 落点全挂 md，无 md 退回纯文本（v1.509.0 纯表情跳 md 走该分支 bare 大字直出；v1.657.0 else 兜底接 segs 嵌套，无 segs 原样 text 带 bare-emoji 条件）");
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

  // ---- 代码语法高亮（v1.435.0，ChatGPT-Web/SillyTavern highlight.js 同构，轻量自绘）----
  const hl = require("../miniprogram/utils/highlight");
  ok("hl.js", (() => {
    const ls = hl.lines('const a = "hi"; // 注释\nif (a === 42) return null;', "js");
    const l0 = ls[0].map((s) => s.t + (s.c ? ":" + s.c : "")).join("|");
    const l1 = ls[1].map((s) => s.t + (s.c ? ":" + s.c : "")).join("|");
    return l0.indexOf("const:kw") >= 0 && l0.indexOf('"hi":str') >= 0 && l0.indexOf("// 注释:com") >= 0 &&
      l1.indexOf("if:kw") >= 0 && l1.indexOf("42:num") >= 0 && l1.indexOf("return:kw") >= 0 && l1.indexOf("null:kw") >= 0;
  })(), "js 档：关键字/字符串/行注释/数字各上各色（标识符内数字不吃，var a2 的 2 不染）");
  ok("hl.py", (() => {
    const ls = hl.lines("def f(x):\n    # 你好\n    return x * 2.5", "python");
    const l2 = ls[2].map((s) => s.t + (s.c ? ":" + s.c : "")).join("|");
    return ls[0][0].t === "def" && ls[0][0].c === "kw" && ls[1].some((s) => s.t === "# 你好" && s.c === "com") && l2.indexOf("return:kw") >= 0 && l2.indexOf("2.5:num") >= 0;
  })(), "py 档：# 注释/None-True-False 关键字/浮点数（python 别名归位）");
  ok("hl.json", (() => {
    const ls = hl.lines('{\n  "name": "团子",\n  "count": 3,\n  "on": true\n}', "json");
    const l1 = ls[1].map((s) => s.t + (s.c ? ":" + s.c : "")).join("|");
    const l2 = ls[2].map((s) => s.t + (s.c ? ":" + s.c : "")).join("|");
    return l1.indexOf('"name":prop') >= 0 && l1.indexOf('"团子":str') >= 0 && l2.indexOf("3:num") >= 0 && ls[3].some((s) => s.t === "true" && s.c === "kw");
  })(), "json 档：引号后接冒号的是键（prop 红），值是字符串，true/false 走关键字");
  ok("hl.generic", (() => {
    const ls = hl.lines('echo "hi"  # 注释\nx=42', "bash");
    return ls[0].some((s) => s.t === '"hi"' && s.c === "str") && ls[0].some((s) => s.c === "com") && ls[1].some((s) => s.t === "42" && s.c === "num");
  })(), "通用档兜底：语言认不全仍有字符串/数字/# 注释三件套（bash 归位）");
  ok("hl.crossline", (() => {
    const ls = hl.lines("/* 块注释\n第一行 */\ncode", "js");
    return ls[0][0].c === "com" && ls[1][0].c === "com" && ls[2].every((s) => !s.c);
  })(), "块注释跨行状态保持——第二行仍灰，闭合后回到普通");
  ok("hl.render", wxml.indexOf('class="{{s.c ? \'md-tok-\' + s.c : \'\'}}"') >= 0 && wxml.indexOf('wx:else class="md-code-t"') >= 0 && wxss.indexOf(".md-tok-kw") >= 0 && wxss.indexOf(".md-tok-str") >= 0 && wxss.indexOf(".md-tok-com") >= 0 && wxss.indexOf(".md-tok-prop") >= 0, "渲染装配：逐行 view+嵌套 text 上色、tokens 缺失退回纯文本、五类色样式全落");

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
  ok("md.auto-case", (() => {
    const up = md.parse("看她主页 HTTPS://EXAMPLE.COM/A?B=1，很美吧").blocks[0].nodes;
    const au = up.filter((n) => n.name === "a")[0];
    return au && au.attrs.href === "HTTPS://EXAMPLE.COM/A?B=1" && au.children[0].text === "HTTPS://EXAMPLE.COM/A?B=1";
  })(), "大写协议头/域名也成链（v1.658.0 大小写不敏感，微信/iOS 数据探测器同构；href 保留原文大小写），重建正则 flags 继承 i 位；www. 自 v1.659.0 同入域");
  ok("md.auto-www", (() => {
    const n = md.parse("官网 www.baidu.com。再看").blocks[0].nodes;
    const a = n.filter((x) => x.name === "a")[0];
    const t = md.parse("去 www.example.com. 好吗").blocks[0].nodes;
    const a2 = t.filter((x) => x.name === "a")[0];
    const up = md.parse("复制来的 WWW.EXAMPLE.COM/POST 在这").blocks[0].nodes;
    const a3 = up.filter((x) => x.name === "a")[0];
    return a && a.attrs.href === "https://www.baidu.com" && a.children[0].text === "www.baidu.com" && a2 && a2.attrs.href === "https://www.example.com" && a2.children[0].text === "www.example.com" && a3 && a3.attrs.href === "https://WWW.EXAMPLE.COM/POST" && a3.children[0].text === "WWW.EXAMPLE.COM/POST";
  })(), "www. 裸链接也成链（v1.659.0 微信同构：收到的消息里 www. 开头同样变蓝），href 按 GFM autolink 同款补 https:// 前缀、链接文本保留 www. 原样；中文句号/尾点剥离同 URL 口径；大写 WWW. 前缀判定用 ^www\\.i（i 位正则大小写通吃，href/text 保留原文）");
  ok("md.auto-www-guard", (() => {
    const no = md.parse("一个 www. 裸头不成链").blocks[0].nodes;
    const mix = md.parse("路径混写 https://www.x.io/page").blocks[0].nodes;
    const a = mix.filter((x) => x.name === "a")[0];
    return !no.some((x) => x.name === "a") && a && a.attrs.href === "https://www.x.io/page" && a.children[0].text === "https://www.x.io/page";
  })(), "裸 www. 后无域不成链；alternation 顺序 https:// 优先整段吃掉（内嵌 www. 不二次成链、协议形态 href 不补前缀）");
  ok("md.auto-js", require("fs").readFileSync(__dirname + "/../miniprogram/utils/markdown.js", "utf-8").indexOf("const linked = linkNodes(plain);") >= 0, "autolink 挂在 inlineNodes 的 flush 上——所有 plain 落点（含转义还原段）统一过链接化");
  ok("md.bracket-www", (() => {
    const n = md.parse("推荐 [我的博客](www.tuqingyu.xyz/island) 看看").blocks[0].nodes;
    const a = n.filter((x) => x.name === "a")[0];
    const up = md.parse("[文章](WWW.EXAMPLE.COM/POST) 在这").blocks[0].nodes;
    const a2 = up.filter((x) => x.name === "a")[0];
    const http = md.parse("[旧文](https://a.io/x) 还在").blocks[0].nodes.filter((x) => x.name === "a")[0];
    return a && a.attrs.href === "https://www.tuqingyu.xyz/island" && a.children[0].text === "我的博客" && a2 && a2.attrs.href === "https://WWW.EXAMPLE.COM/POST" && a2.children[0].text === "文章" && http && http.attrs.href === "https://a.io/x" && http.children[0].text === "旧文";
  })(), "显式 [文字](www.x.io) 也成链（v1.661.0，链接族收尾：此前 INLINE_RE href 只认 http(s)://，www. 形态整段回退裸文本——方括号露出来、内层 www.x.io 还被 autolink 吃成带尾括号的畸形链）；href 按 v1.659.0 口径补 https://（CommonMark 会当相对路径渲染成死链），链接文本与大小写原样，http 形态零回归");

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
  ok("ct.menu", src.indexOf('if (last && last.id === m.id && isTextReply) items.push("重新生成");') >= 0 && src.indexOf('if (last && last.id === m.id && isTextReply) items.push("继续");') >= 0 && src.indexOf("this.continueReply(m);") >= 0, "长按菜单「继续」紧邻「重新生成」（last+isTextReply 守卫同款 v1.578.0），pick 接线 continueReply");
  ok("ct.call", (src.indexOf("this._continuePending = { msg: m, base: m.content };") >= 0 && src.indexOf('content: "继续"') >= 0 && src.indexOf('id: "__cont"') >= 0) || (src.indexOf("prepareContinuation") >= 0 && src.indexOf("this._continuePending = next.pending;") >= 0 && src.indexOf("next.note") >= 0 && src.indexOf('content: "继续"') >= 0 && src.indexOf('id: "__cont"') >= 0), "continueReply 记原文前缀挂账 + requestAi 内部补临时「继续」user 消息（重试自动重带）+ sysExtra 续写指令");
  ok("ct.reuse", src.indexOf("const cont = this._continuePending || null;") >= 0 && src.indexOf("const aiMsg = cont ? cont.msg :") >= 0 && src.indexOf("this.setMessages(cont ? hist : hist.concat(aiMsg)") >= 0 && src.indexOf("attempt0 === 0 && !cont") >= 0, "requestAi 复用原气泡不新建（setMessages 不 concat 新 ai 气泡），浮条不重复计（同一轮延续）");
  ok("ct.merge", (src.indexOf('? cont.base + (finalText || "")') >= 0 && src.indexOf("this.updateBubble(aiMsg, content, failed && !cont);") >= 0 && src.indexOf('this.messages.filter((x) => x.id !== "__cont")') >= 0 && src.indexOf("this._continuePending = null;") >= 0) || (src.indexOf("chatSession.finalContent") >= 0 && session.indexOf("function finalContent") >= 0 && session.indexOf("function stripContinue") >= 0), "气泡内容=原文前缀+续写全文；失败/取消保留 base+已出部分不挂失败标记（原文永远在）；落库滤临时「继续」消息不入账本；落定即清挂账");
  ok("ct.settle", (src.indexOf("chatFlow.onAiReply(cont ? content.slice(cont.base.length) : finalText, Date.now());") >= 0 && src.indexOf("if (!cont) this.maybeSpeak(aiMsg, finalText);") >= 0 && src.indexOf('const msgs = cont ? this.messages.filter((x) => x.id !== "__cont") : this.messages.slice(0, -1);') >= 0) || (src.indexOf("chatSession.retryHistory") >= 0 && session.indexOf("function retryHistory") >= 0), "承诺账本只吃纯续写文本；续写不触发语音；自动重试不切掉原气泡（只滤临时消息，续写指令随 sysExtra 重带）");

  // ---- 流式打字机光标（v1.241.0，ChatGPT-Web 同构）：正在流式的气泡尾随闪烁竖条，落定即收 ----
  ok("cur.js", src.indexOf("this._typingId = aiMsg.id;") >= 0 && src.indexOf("this._typingId = null; // 光标随流式结束收掉") >= 0 && src.indexOf("it.typing = it.msg.id === this._typingId;") >= 0 && src.indexOf("this.setMessages(this.messages, { streaming: false, ghostTyping: false }); // 落定重装") >= 0, "_typingId 页面实例态驱动装配层 item.typing（不进 msg 防落库垃圾，同 md 铁律）；finish 落定即清+重装归位，cont 分支同帧自然归位");
  ok("cur.wxml", wxml.indexOf('wx:if="{{item.typing}}"') >= 0 && wxml.indexOf('class="stream-cursor"') >= 0 && wxml.indexOf("▍") >= 0, "content 区末尾（md 与纯文本分支之后）尾随光标，两种渲染模式都带");
  ok("cur.style", wxss.indexOf(".stream-cursor") >= 0 && wxss.indexOf("cursor-blink") >= 0 && wxss.indexOf("var(--wx-brand)") >= 0, "品牌色竖条 0.9s steps(1) 闪烁，--wx-brand token 收口亮暗同构");

  // 深度思考的聊天界面。
  const setWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxml", "utf-8");
  const setSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  ok("think.chat", src.indexOf("onThink: (piece, full) =>") >= 0 && src.indexOf("aiMsg.think = thinkPending") >= 0 && src.indexOf('["renderList[" + ti + "].thinking"]: false, ["renderList[" + ti + "].thinkOpen"]: false') >= 0 && src.indexOf("onThinkTap(e)") >= 0, "chat 层思考流 120ms 节流挂 msg.think（随消息落库，重装/变体/重进都在，同 SillyTavern reasoning 语义），thinking/thinkOpen 瞬态挂 item 层；finish 落定思考中态与展开态一并收（重试轮不算，新 onThink 重新点亮）");
  ok("think.ui", wxml.indexOf('wx:if="{{item.msg.think || item.thinking}}"') >= 0 && wxml.indexOf("md-think-bar") >= 0 && wxml.indexOf("catchtap=\"onThinkTap\"") >= 0 && wxss.indexOf(".md-think") >= 0 && wxss.indexOf(".md-think-body") >= 0, "思考折叠块落 content 区首（md 渲染之前）：思考中默认展开实时流（DeepSeek 官网同构）落定收成「已深度思考 · N 字」折叠条，点条翻转展开收起；弱色左竖线淡底块亮暗双色收口");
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
  ok("settings.digest-life", setSrc.indexOf("store.clearDraft(); // 清空记录连输入草稿一起清（v1.229.0，微信同款）") >= 0 && setSrc.indexOf("store.saveDigestState({}); // v1.259.0：清空聊天连对话脉络一起忘") >= 0 && setSrc.indexOf('digestText: store.loadDigestState().digest || ""') >= 0, "生命周期收口：clearChat 连 saveDigestState({}) 一起清（清空=忘掉过去，摘要不能还记得已删对话），设置页回显走 digestText（v1.429.12 备份出入口砍除，恢复重摘不再存在）");

  // v1.643.0 后台链/IO 窗落账重读三口（账本回同步同族第十八处漂移）：摘要网络窗+画像精炼窗+头像拷贝窗
  ok("cf.digest-fresh", cfSrc.indexOf("const fresh = store.loadDigestState();") >= 0 && cfSrc.indexOf("JSON.stringify(fresh) !== JSON.stringify(state)") >= 0 && cfSrc.indexOf("if (!fresh.upTo && !fresh.digest) return false;") >= 0 && cfSrc.indexOf("digest.settleDigest(fresh, usable, limit, text)") >= 0, "digestRound 落账重读（v1.643.0，账本回同步同族）：摘要网络窗里清空聊天（v1.259 口径）/另一实例并发结算照常落账——账未被碰过原样落；清成空账=放弃本口落账（摘要不能复活已删对话，v1.636 找不到不硬写同族），并发轮推进过=从当下游标续算不冲回（旧码拿窗前 state 整本覆写=清空后摘要复活+游标回退重复摘）");
  ok("cf.profile-snap", cfSrc.indexOf("const profile0 = memory.loadProfile();") >= 0 && cfSrc.indexOf("if (memory.loadProfile() !== profile0) return;") >= 0, "做梦口画像精炼落账对位（v1.643.0 同族）：精炼网络窗里画像被另一实例同口并发改过则放弃本次落账（精炼基于窗前旧数据已过时，静默放弃 v1.635 同款，画像串全等=快照对位 v1.639 换形）；未被碰过才落，refreshProfile 传参窗前画像语义原样");
  ok("me.save-fresh", require("fs").readFileSync(__dirname + "/../miniprogram/utils/me.js", "utf-8").indexOf("nickname: fresh.nickname === me0.nickname ? nick0 : fresh.nickname") >= 0 && require("fs").readFileSync(__dirname + "/../miniprogram/utils/me.js", "utf-8").indexOf("avatar: saved || fresh.avatar") >= 0 && require("fs").readFileSync(__dirname + "/../miniprogram/pages/meinfo/meinfo.js", "utf-8").indexOf("me.saveMe(me.displayMe().nickname, temp)") >= 0, "saveMe 头像链落账对位（v1.643.0 同族）：unlink+copyFile IO 窗里另一实例改的头像/昵称原样保留——窗前快照 me0 做基准，昵称被别人动过取当下、未被碰过用参数（单实例窗口恒空两者恒等零行为差，快照对位 v1.639 换形）；头像落当下账本兜底，本口只交新头像路径（拷贝失败回退当下头像）；meinfo.onMeAvatar 昵称传当下账本值不走 onShow 冻结快照（页面龄窗同族收编），纯昵称口 IO 窗恒空读写同点");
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
  ok("unsay.wire", usCfSrc.indexOf("const unsay = require(\"./unsay\")") >= 0 && usCfSrc.indexOf("mood.moodTier(m).key") >= 0 && usCfSrc.indexOf("photoShare, maybeUnsay,") >= 0 && usStoreSrc.indexOf("aigf_chat_unsay") >= 0 && usStoreSrc.indexOf("loadUnsayAt, saveUnsayAt") >= 0 && usChatSrc.indexOf("chatFlow.maybeUnsay({ rand: Math.random(), lastAt: store.loadUnsayAt(), rounds: hist.length })") >= 0 && (usChatSrc.indexOf('role: "pat", content: "她撤回了一条消息"') >= 0 || (usChatSrc.indexOf("messageComposer.pat") >= 0 && usComposerSrc.indexOf("function pat") >= 0)) && usChatSrc.indexOf("store.saveUnsayAt(u.at)") >= 0 && usChatSrc.indexOf("(sysExtra || \"\") + (this._cityShift || \"\")") >= 0 && usChatSrc.indexOf("+ unsayNote") >= 0 && usChatSrc.indexOf("!this._variantsPending") >= 0, "接线：chatFlow.maybeUnsay 档位取她当前心情；chat 回复前小概率落灰字行（role:\"pat\" 系统行不进 LLM 历史）+note 并进本轮 extra；重答/续写/自动重试不演；4h 冷却账 aigf_chat_unsay 独立键跨开关页有效"); // v1.431.0 拼接串随 span/dayArc/future/visit 钩子退役收窄；v1.528.0 pat 家族退役出导出链，extra 拼接改锚 cityShift
});

asyncTests.push(async function testPatRetire() {
  // 拍一拍全功能退役（v1.528.0，同 v1.431.11 退役域口径）：他拍她（v1.8.1 语义+后缀 v1.204/v1.523）/
  // 她拍他（v1.265.0）+头像抖动（v1.524）四件套全下线——微信拍一拍是拍给通讯录里的真人看的
  // 小动作，对一个由档案定义的数字人拍，落出来只是一行编造的灰字，反馈链没有对象。头像回到
  // 单击进资料（微信同款无双击），role:"pat" 系统灰字行机制保留（撤回/通话记录还在用）。
  const fsR = require("fs");
  const rtCf = fsR.readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  const rtStore = fsR.readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  const rtChat = fsR.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const rtWxml = fsR.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const rtWxss = fsR.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  const rtMiJs = fsR.readFileSync(__dirname + "/../miniprogram/pages/meinfo/meinfo.js", "utf-8");
  const rtMiWxml = fsR.readFileSync(__dirname + "/../miniprogram/pages/meinfo/meinfo.wxml", "utf-8");
  ok("pt.retired", !fsR.existsSync(__dirname + "/../miniprogram/utils/herpat.js")
    && rtCf.indexOf("function pat(") < 0 && rtCf.indexOf("maybeHerpat") < 0 && rtCf.indexOf("./herpat") < 0
    && rtStore.indexOf("loadPatSuffix") < 0 && rtStore.indexOf("savePatSuffix") < 0 && rtStore.indexOf("loadHerpatAt") < 0 && rtStore.indexOf("saveHerpatAt") < 0 && rtStore.indexOf("HERPAT_KEY") < 0 && rtStore.indexOf("PAT_KEY") < 0
    && rtChat.indexOf("patHer") < 0 && rtChat.indexOf("patShake") < 0 && rtChat.indexOf("_patPending") < 0 && rtChat.indexOf("patSys") < 0 && rtChat.indexOf("loadPatSuffix") < 0 && rtChat.indexOf("onAvatarTap() {\n    this.goProfile();") >= 0
    && rtWxml.indexOf("pat-shake") < 0 && rtWxss.indexOf("patShake") < 0
    && rtMiJs.indexOf("patSuffix") < 0 && rtMiJs.indexOf("onPatTap") < 0 && rtMiWxml.indexOf('bindtap="onPatTap"') < 0 && rtMiWxml.indexOf("pat-mask") < 0, "拍一拍全功能退役（v1.528.0）：herpat.js 删；chatFlow pat/maybeHerpat 出函数与导出；store aigf_pat_suffix/aigf_chat_herpat 四函数两键名清；chat.js 双击拍/抖动/note 挂账/她拍编排全清，头像单击直接进资料（微信同款）；meinfo 拍一拍行+浮层全清；role:\"pat\" 系统行机制保留给撤回/通话记录灰字");
});

asyncTests.push(async function testDice() {
  // v1.266.0 骰子/猜拳（微信表情面板彩蛋同构）：他点面板甩一个，回复前她也甩一个回来
  //（role:"ai" 带 type 进 LLM 历史，同红包先例），note 带胜负并进 sysExtra 轻锚；游戏轮
  // 命中排他：撤回/红包两家自发戏码不重演（v1.528.0 拍一拍退役出列）。无冷却账（玩就玩，零 store 改动）。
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
  ok("dp.wire", src.indexOf('role: "ai", type: d.kind, value: d.value') >= 0 && src.indexOf("content: d.text") >= 0 && src.indexOf("store.saveHistory(this.alignLedgerSave(hist, hist.length - 1, false));") >= 0 && (cf.indexOf('require("./dice")') >= 0 || cf.indexOf("messageDomain.dice") >= 0) && cf.indexOf("dice.decide") >= 0 && cf.indexOf("maybeDice,") >= 0, "接线：她甩的 role:\"ai\" 带 type 进 LLM 历史+落账立即 saveHistory；chatFlow.maybeDice 包装器+exports");
  ok("dp.excl", src.split("&& !diceSys").length - 1 === 8 && src.indexOf("diceSys + contactSys") >= 0, "游戏轮优先，其他主动互动跳过（v1.527.0 表情包跟甩局入列；v1.528.0 拍一拍退役出列），游戏结果进入请求上下文");
  ok("dp.entry", src.indexOf('onDiceTap() { this.sendGame("dice")') >= 0 && src.indexOf('onRpsTap() { this.sendGame("rps")') >= 0 && src.indexOf("game.rollValue(kind, Math.random())") >= 0 && src.indexOf("smileOpen: false") >= 0, "入口：点即甩出（随机值当场定死）+面板收起，content 文字层给模型看");
  ok("dp.wxml", wxml.indexOf("emoji-extras") >= 0 && wxml.indexOf('bindtap="onDiceTap"') >= 0 && wxml.indexOf('bindtap="onRpsTap"') >= 0 && (wxml.match(/dice-grid pips-/g) || []).length === 2 && (wxml.match(/!item\.msg\.type/g) || []).length === 2 && wxml.indexOf("wx:elif=\"{{item.msg.content === ''}}\" class=\"dots\"") >= 0, "两侧气泡骰面/拳面+文字层避让 type；pending dots 改 elif 不误显");
  ok("dp.wxss", wxss.indexOf(".emoji-extras") >= 0 && wxss.indexOf(".dice-face") >= 0 && wxss.indexOf(".pips-1 .d5") >= 0 && wxss.indexOf(".pips-6 .d9") >= 0 && wxss.indexOf(".rps-face") >= 0, "CSS 九宫点骰面（pips-N 点位亮子）+面板快捷行样式");
  ok("dp.chatpage", cp.indexOf("maybeDice: () => null") >= 0, "chat-page 概率门家族 stub 铁律：maybeDice 同 unsay/redpacket 钉死防随机命中顶断言");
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
  ok("ci.wire", src.indexOf("chatFlow.maybeCallin({ rand: Math.random(), pick: Math.random(), vrand: Math.random(), lastAt: store.loadCallinAt(), rounds: hist.length })") >= 0 && src.indexOf("store.saveCallinAt(Date.now());") >= 0 && src.indexOf("this.setData({ callin: { open: true, opener: ci.opener, note: ci.note, mode: ci.mode || \"voice\" } });") >= 0 && src.indexOf("this.setData({ callin: { open: true, opener: ci.opener, note: ci.note, mode: ci.mode || \"voice\" } });\n      this.startCallinRing();") >= 0, "接线：来电是这轮回复的替代——弹浮条立即 return 本轮不回话，冷却账落账（v1.463.0 vrand 进决策+浮条带 mode 改锚；v1.532.0 弹条即振铃改锚）");
  ok("ci.excl", src.indexOf("!this._variantsPending && !callBridge.findCall() && !diceSys && !contactSys && !locSys && !songSys && !stickerSys) {\n    const ci = chatFlow.maybeCallin") >= 0, "守卫串同家族：重答轮/续写轮/变体挂账/自动重试不演，骰子局/名片/位置/分享歌/表情包跟甩优先（命中不来电，v1.271 paySys 同步；v1.607.0 守卫链并入通话中不打，ci.incall 详述）");
  ok("ci.incall", src.indexOf("通话中不打（v1.607.0，callBridge.findCall 同款探针）") >= 0 && src.indexOf("!this._variantsPending && !callBridge.findCall() && !diceSys") >= 0, "通话中不来第二通（v1.607.0）：收起悬浮（v1.512.0）开了他边通话边打字的路径——正和她通着话（chat(3) 压顶、绿条「通话中」还亮着）发消息走回复轮，maybeCallin 无活通话守卫，upset 档 12% 概率弹「她主动打来电话」浮条：微信同一个人通话中不会再来电的同构破（真有话电话里说），拒接/30s 无人接还会在通话中落「未接听」灰字+振铃无主一震；接听路径早有护（callinAnswer 的 callBridge.backToCall() 回正通话，v1.512.0），触发口才是漏的——守卫链并入 !callBridge.findCall()（栈内找活通话页的同款探针），通话中她只回文字不抢线；单实例旧时代埋底页打不了字，此路只在收起悬浮双实例栈可达（v1.605/v1.606 同族）");
  ok("ci.answer", (src.indexOf('wx.setStorageSync("callIncoming", { opener: c.opener || "喂？", note: c.note || "" });') >= 0 || src.indexOf('handoffs.put("callIncoming"') >= 0) && src.indexOf('"/pages/call/call?mode=incoming" + (c.mode === "video" ? "&video=1" : "")') >= 0 && (src.indexOf('content: "未接听——她给你打了个语音通话"') >= 0 || (src.indexOf("messageComposer.missedCall") >= 0 && composer.indexOf("function missedCall") >= 0)) && (src.indexOf('role: "pat", content: "未接听') >= 0 || composer.indexOf('role: "pat"') >= 0), "浮条两钮：接听→交接键（opener/note）进通话页她先开口（v1.463.0 视频带 video=1 改锚）；拒接→灰字「未接听」（pat 家族不进 LLM，微信通话记录行同构）");
  ok("ci.store", st.indexOf('const CALLIN_KEY = "aigf_chat_callin";') >= 0 && st.indexOf("loadCallinAt, saveCallinAt,") >= 0 && (cf.indexOf('require("./callin")') >= 0 || cf.indexOf("messageDomain.callin") >= 0) && cf.indexOf("callin.decide") >= 0 && cf.indexOf("maybeCallin,") >= 0, "24h 冷却账 store 独立键跨开关页有效；chatFlow.maybeCallin 包装器+exports");
  ok("ci.chatpage", cp.indexOf("maybeCallin: () => null") >= 0, "chat-page 概率门家族第五员钉死（maybeCallin stub）");
  // 她主动视频来电（v1.463.0，微信「对方邀请你视频通话」同构）：决策层分岔+全链交接
  ok("ci.vid", d.VIDEO_CHANCE.upset > d.VIDEO_CHANCE.happy && d.VIDEO_CHANCE.happy > d.VIDEO_CHANCE.good && d.VIDEO_CHANCE.good > 0 && d.decide({ tier: "low", rand: 0.01, pick: 0, rounds: 30, now: 100000, lastAt: 0, vrand: 0 }).mode === "voice" && d.decide({ tier: "flat", rand: 0.01, pick: 0, rounds: 30, now: 100000, lastAt: 0, vrand: 0 }).mode === "voice" && d.decide({ tier: "upset", rand: 0.01, pick: 0, rounds: 30, now: 100000, lastAt: 0, vrand: 1 }).mode === "voice", "视频占比档位：upset>happy>good（情绪越高越想被看见），low/flat 恒语音（低落时打视频太刻意），vrand 出界恒语音");
  const av = d.decide({ tier: "upset", rand: 0.01, pick: 0, rounds: 30, now: 100000, lastAt: 0, vrand: 0 });
  ok("ci.vid2", av && av.mode === "video" && av.note.indexOf("她主动打来了视频电话") >= 0 && av.note.indexOf("口语短句，一次一两句") >= 0 && d.decide({ tier: "upset", rand: 0.01, pick: 0, rounds: 30, now: 100000, lastAt: 0 }).mode === "voice", "video 命中带视频版通话语境头句（叮嘱同链），vrand 缺省恒语音（老调用路径不随机翻视频）");
  ok("ci.vidw", src.indexOf("callin: { open: false, opener: \"\", note: \"\", mode: \"voice\" }") >= 0 && src.indexOf("handoffs.put(\"callIncoming\", { opener: c.opener || \"喂？\", note: c.note || \"\", mode: c.mode || \"voice\" })") >= 0 && src.indexOf("messageComposer.missedCall({ id: \"m\" + this.msgSeq++, ts: Date.now(), video: c.mode === \"video\" })") >= 0 && src.indexOf("(call.video ? \"视频通话时长 \" : \"通话时长 \") + call.duration") >= 0, "chat.js 全链带 mode：浮条 data 默认 voice、接听交接带 mode、拒接按态落视频版未接听行、入账灰字按交接 video 标志分岔");

  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  const callSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/call/call.js", "utf-8");
  ok("ci.vidc", callSrc.indexOf('options.mode === "video" || (options.mode === "incoming" && options.video === "1")') >= 0 && callSrc.indexOf('handoffs.put("callTranscript", { messages: this.transcript, duration, video: this.data.video })') >= 0 && wxml.indexOf('{{callin.mode === "video" ? "她邀请你视频通话" : "她邀请你语音通话"}}') >= 0 && composer.indexOf('o.video ? "未接听——她给你打了个视频通话" : "未接听——她给你打了个语音通话"') >= 0, "来电视频同态（call.js incoming&video=1 进页即开她画面）+video 标志随段交接；浮条文案按 mode 分岔（微信「对方邀请你视频通话」同款）；composer 未接听行视频版文案");
  ok("ci.banner", wxml.indexOf('wx:if="{{callin.open}}"') >= 0 && wxml.indexOf("她邀请你语音通话") >= 0 && wxml.indexOf('bindtap="callinAnswer"') >= 0 && wxml.indexOf('bindtap="callinDecline"') >= 0 && wxml.indexOf('binderror="onAvatarErr"') >= 0 && wxml.indexOf('class="callin-full"') >= 0 && wxml.indexOf("微信语音通话请求") >= 0, "来电全屏页（v1.542.0，微信来电全屏 同构，v1.267.0 横幅条升级）：深底盖聊天页+顶部「微信语音/视频通话请求」+大头像（头像加载失败走既有降级）+接听/拒绝两钮，接听/拒接/30s 未接/振铃逻辑全在原链零改只换壳");
  ok("ci.wxss", wxss.indexOf(".callin-full {") >= 0 && wxss.indexOf("z-index: 340;") >= 0 && wxss.indexOf(".callin-btn-ico {") >= 0 && wxss.indexOf(".callin-btn-txt {") >= 0 && wxss.indexOf("#191919") >= 0, "全屏页样式：通话页同款深底盖过全部浮层（聊天页 z 顶格 320 之上取 340），白圆底大钮+钮下白字（微信来电同款规格）");
  ok("ci.btns", wxml.indexOf("callin.mode === 'video'") >= 0 && wxml.indexOf("I2ZhNTE1MSI+PHBhdGggZD0iTTEyIDlj") >= 0 && wxml.indexOf("IzA3YzE2MCI+PHBhdGggZD0iTTEyIDE0") >= 0 && wxml.indexOf("Ik0zIDNMMjEgMjEi") >= 0 && wxml.indexOf("IzA3YzE2MCIgZD0iTTUgNWg4") >= 0, "拒绝/接听钮图标按 mode 分岔（微信视频来电同款）：语音=红听筒/绿麦克风，视频=红摄像机斜线/绿摄像机，图标内联 SVG base64 彩色 fill（白圆底上见色，微信同款）");
  ok("ci.call", callSrc.indexOf("onLoad(options)") >= 0 && callSrc.indexOf('options.mode === "incoming"') >= 0 && (callSrc.indexOf('wx.setStorageSync("callIncoming", "");') >= 0 || callSrc.indexOf('handoffs.take("callIncoming")') >= 0) && callSrc.indexOf("this.transcript.push({ role: \"ai\", content: ci.opener, ts: Date.now() });") >= 0 && callSrc.indexOf("this.speak(ci.opener);") >= 0 && callSrc.indexOf('(this.data.video ? VIDEO_EXTRA : CALL_EXTRA) + (this.callinExtra || "")') >= 0, "通话页收她来电：接通即聊不振铃，开场白直出上屏+进 transcript（她说过的话在账里）+TTS 念出，语境轻锚并进通语境叮嘱，消费即删交接键（v1.460.0 叮嘱按语音/视频态选词改锚）");
  // 来电振铃（v1.532.0，微信来电响铃+持续振动 同构）：横幅弹出静默是断形——微信来电
  // 响铃+规律振动直到接听；30s 无人接对方取消，横幅自动收落「未接听」。
  ok("ci.ring", require("fs").existsSync(__dirname + "/../miniprogram/assets/wechat-chat/ring.wav") && src.indexOf('wx.createInnerAudioContext({ useWebAudioImplement: true })') >= 0 && src.indexOf('this._ringAudio.src = "/assets/wechat-chat/" + store.loadRingTone() + ".wav";') >= 0 && src.indexOf("this._ringAudio.loop = true") >= 0 && src.indexOf("setInterval(() => wx.vibrateShort({ type: \"medium\" }), 1200)") >= 0, "来电振铃：铃声资产（assets/wechat-chat/ring.wav 2.4s 双音叮咚，v1.538.0 起 src 改按设置页铃声档取——ring/ring2/ring3 同名资产一一对应）+useWebAudioImplement 低延迟实例+loop 循环+1.2s 规律 medium 短振（微信来电振动节奏同款），弹条即响");
  ok("ci.ringout", src.indexOf("callinAnswer() {\n    this.stopCallinRing();") >= 0 && src.indexOf("callinDecline() {\n    this.stopCallinRing();") >= 0 && src.indexOf("this.stopCallinRing(); // 来电振铃随页面销毁一并收（v1.532.0）") >= 0, "振铃收口全家：接听（回进行中通话也收）/挂断/30s 超时/页面销毁/切走全收（切走收口见 ci.ringhide，v1.596.0 补第五员）；起振先 stopCallinRing 防叠（重复来电不叠振铃），_ringAudio 即用即建即毁不占长生命周期（隐没页不起铃分支见 ci.ringhidden，v1.627.0）");
  ok("ci.ringhide", src.indexOf("if (this.data.callin && this.data.callin.open) {\n      // 来电振铃中切走先收铃") >= 0 && src.indexOf("this.stopCallinRing();\n      this._ringMissTimer = setTimeout(() => this.callinMiss(), 30000);\n    }\n    if (this.data.follow)") >= 0, "来电振铃中切走先收铃（v1.596.0，切走收声家族——v1.593 收播放、v1.595 收朗读落地之后第三员）：浮条压顶后看不见摸不着接听钮，循环铃声+规律短振却一路响进别的页面——onHide 收铃音+振动、横幅保留（回页静默挂着仍可接/拒）；stopCallinRing 是接听/拒接口径连 30s 超时一并收，切走只收声不收她的等待——重挂超时到点 callinMiss 照常后台落「未接听」，账面语义不变");
  ok("ci.missauto", src.indexOf("this._ringMissTimer = setTimeout(() => this.callinMiss(), 30000);") >= 0 && src.indexOf("callinMiss() {") >= 0 && (src.match(/missedCall\(\{ id: "m" \+ this\.msgSeq\+\+, ts: Date\.now\(\), video: c\.mode === "video" \}\)/g) || []).length >= 2, "30s 无人接→她等不住挂了（微信「对方已取消」同款）：横幅自动收+复用拒接同款 missedCall 落灰字「未接听」（视频版同文案分岔），账本写入门不变（pat 家族不进 LLM）");
  ok("ci.ringhidden", src.indexOf("if (!this._hidden) {\n      this._ringAudio = wx.createInnerAudioContext({ useWebAudioImplement: true });") >= 0 && src.indexOf("this._ringMissTimer = setTimeout(() => this.callinMiss(), 30000);\n  },\n  stopCallinRing") >= 0 && src.indexOf("// 来电振铃回页复活（v1.627.0，切走收声家族闭环）") >= 0 && src.indexOf("if (this.data.callin && this.data.callin.open) this.startCallinRing();") >= 0, "隐没页不起铃+回页振铃复活（v1.627.0，无主之声家族第五员+切走收声闭环）：弹条落定瞬间页面可能已隐没（流式窗口切设置/接听/息屏，双实例栈里 runChatFx 在沉底实例落定 v1.512.0 世界常态）——循环铃声+1.2s 规律短振从别的页面无主冒出（v1.597 msgTone/msgBuzz 同病，撞搜索页试听同 v1.596 串音最响），30s 后 callinMiss 在他看不见的页面落「未接听」；另一头振铃中切走（v1.596 只收声不收等待）或隐没中弹条，回页横幅挂着但铃声死了——她还在等他不知道，直到耐心耗尽默默变未接听。修法零新机制双侧各一处：startCallinRing 隐没守卫只跳铃震不跳超时（浮条/30s 耐心照走，错过仍落「未接听」，等待真实在跑），onShow 复活块走原链（startCallinRing 自带 stopCallinRing 前置幂等，接听/拒接/超时/销毁都收浮条恒不空转）；微信来电切走再回来电话还振铃着 同构");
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
  // 拨号回铃音（v1.535.0，微信拨号方回铃音同构）：他拨的语音/视频进通话页 2s 等待里全程
  // 无声是断形——微信同场景拨号方听「嘟嘟」回铃直到接通。铃声同族同段 ring.wav。
  ok("bt.wire", callSrc.indexOf('this.ringTimer = setTimeout(() => this.connect(), 2000);\n    this.startRingback();') >= 0 && callSrc.indexOf('this._backAudio.src = "/assets/wechat-chat/ring.wav"') >= 0 && callSrc.indexOf("this._backAudio.loop = true") >= 0 && callSrc.indexOf("if (this._backAudio) return;") >= 0, "拨号回铃音：他拨的进页即响（ringTimer 接 connect 同分支——她主动打来的已在聊天页接听不振铃），回铃复用 ring.wav 循环（微信两侧铃声同族同款），_backAudio 即用即建即毁不占长生命周期");
  ok("bt.stop", callSrc.indexOf("connect() {\n    this.ringTimer = null;\n    this.stopRingback();") >= 0 && callSrc.indexOf("this.stopRingback(); // 回铃音同收：振铃等待中挂断/onUnload 兜底都停干净") >= 0 && callSrc.indexOf("this._backAudio.destroy();\n      this._backAudio = null;") >= 0, "回铃音收口两路：她接了 connect 即停（接听铃声只属于拨号等待期，通话中无声）、挂断/onUnload 兜底同收；stop+destroy 后置 null 防重入叠音");
  ok("call.wire", callSrc.indexOf('chatFlow.buildPayload(this.settings, this.hist.concat(this.transcript), null, (this.data.video ? VIDEO_EXTRA : CALL_EXTRA) + (this.callinExtra || ""))') >= 0 && callSrc.indexOf("ai.chatStream({") >= 0 && callSrc.indexOf("this.streamHandle.abort()") >= 0 && callSrc.indexOf('tts.synthesize(text, this.settings.siliconKey || "", store.loadTtsVoice())') >= 0 && (callSrc.indexOf("wx.setStorageSync(\"callTranscript\", { messages: this.transcript, duration })") >= 0 || callSrc.indexOf('handoffs.put("callTranscript"') >= 0) && callSrc.indexOf("onUnload() {\n    this.hangup(true);") >= 0, "通话一轮全走编排层 payload（图降级文字占位）+chatStream 流式收整段；挂断 abort 保留已生成部分（她话说到一半被打断，账里是她已出口的话）+整段落交接，onUnload 兜底同收（防返回手势漏交接；v1.460.0 叮嘱按语音/视频态选词改锚）；v1.526.0 起 TTS 音色随设置页选择走同一把嗓");
  ok("call.plus", chatWxml.indexOf('bindtap="onPlusCall"') >= 0 && chatWxml.indexOf('class="plus-icon-svg"') >= 0 && chatWxml.indexOf("语音通话") >= 0 && chatSrc.indexOf('wx.navigateTo({ url: "/pages/call/call", fail() {} })') >= 0, "⊕ 面板第六格语音通话入口（v1.429.4 图标换内联 SVG），点击进全屏通话页");
  ok("call.consume", chatSrc.indexOf("consumeCallTranscript() {") >= 0 && (chatSrc.indexOf('wx.removeStorageSync("callTranscript")') >= 0 || chatSrc.indexOf('handoffs.take("callTranscript")') >= 0) && chatSrc.indexOf('(m.role === "user" || m.role === "ai") && m.content') >= 0 && chatSrc.indexOf('(call.video ? "视频通话时长 " : "通话时长 ") + call.duration') >= 0 && chatSrc.indexOf("if (this.data.streaming || this.unloaded) return;") >= 0 && chatSrc.indexOf("this.consumeCallTranscript();") >= 0, "聊天页 onShow 统一入账（唯一写入门）：通话原话逐条进账本（她记得聊过什么），尾落灰字「通话时长 xx:xx」（pat 家族不进 LLM，微信通话记录行同构；v1.463.0 视频按交接 video 标志分岔改锚）；流式中不插交接键留着下轮再消费零丢失");
  ok("call.catchup", chatSrc.indexOf("if (this.data.streaming || this.unloaded) return;") < chatSrc.indexOf('handoffs.take("callTranscript")') && chatSrc.indexOf("守卫必须在 take 前") >= 0 && chatSrc.indexOf("通话转录收口补消费") >= 0 && chatSrc.indexOf("this.consumeCallTranscript();\n      // 收藏再发收口补消费") >= 0, "挂断回页撞流式不丢整通（v1.591.0）：onPlusCall/来电入口都不拦流式，流式中挂断回页 onShow 时她那轮还在流——旧序 take 先消费再守卫，整段转录被拿走又静默丢弃，这通电话永远不进账本。修法零新机制：consumeCallTranscript 守卫前置（交接键留在箱里，卸载也活着走 storage），finish 收口（成功/失败/取消/继续轮同口）补消费，且排在语音补答前——合并后的账本才是补答轮的完整上下文（v1.592.0 改锚：收口队列隔出收藏再发位）");
  // v1.601.0 通话合并块落库+不标未读
  ok("call.ct-save", chatSrc.indexOf('store.saveHistory(hist); // 账本唯一写入门（v1.601.0）：挂断落账同 callinMiss/callinDecline 口径') >= 0, "通话合并块落库（v1.601.0，挂断落账蒸发断形）：consumeCallTranscript 只 setMessages 不 saveHistory——整段通话只进页面内存，回页后不再发一言就杀小程序（或交接留在箱里下次启动消费后再杀），整通电话原话+通话时长灰字重启即蒸发（callinMiss/callinDecline 同页同族都走账本唯一写入门，唯消费口裸奔）。修法零新机制：合并后即 store.saveHistory(hist)，通话落账本身即持久");
  ok("call.ct-newmark", chatSrc.indexOf("const base = this._newBase;\n    if (base && !base.anchorId && hist.length) {") >= 0 && chatSrc.indexOf("this._newBase = null;") >= 0 && chatSrc.indexOf("store.saveLastSeen(hist[hist.length - 1].ts)") >= 0 && chatSrc.indexOf("通话内容是他亲耳听过的（v1.601.0）") >= 0, "来电合并块不标未读分割线（v1.601.0）：onShow 先 resolveNewBase 快照（无未读堆时尾锚=当前账尾）再消费通话转录——合并后 markNewLine 在她通话开场白上方插「以下是新消息」，他刚在电话里亲耳听完的话被标成未读（微信通话记录不标未读 同构破）。修法：无未读堆（anchorId 不在）时压线 _newBase=null + lastSeen 推过通话块（本 visit 不标，下次回页 resolveNewBase 也不再标）；有未读堆时旧堆照标、通话块落堆后不标，lastSeen 不动（堆语义不碰）");
  ok("call.silent", callSrc.indexOf("if (this.transcript.length || duration) {") >= 0 && callSrc.indexOf("接通就落账（v1.625.0，通话同族第十七钉）") >= 0 && chatSrc.indexOf("if (!call || !Array.isArray(call.messages)) return;") >= 0 && chatSrc.indexOf("空原话照收（v1.625.0，通话同族第十七钉）") >= 0, "接通零原话通话不蒸发（v1.625.0，通话同族第十七钉）：拨出接通一言不发就挂（connect 只起时钟不开口）或整通语音转写全败（空文案不入 transcript），transcript 空但 duration 非空——旧门以「有原话」为交接条件，这通电话账本零痕迹（无原话行无时长灰字），重启后她不知道打过这通电话。微信通话列表接通就落「通话时长」，00:03 空通话照记。修法零新机制双侧各一处：call.js 有原话或有时长都挂交接（振铃中 duration=\"\" 照旧不挂），chat.js 消费侧放宽空原话门只挡键形不对");
  ok("fav.catchup", chatSrc.indexOf("this.data.streaming || this.unloaded || !this.checkApiKey()") < chatSrc.indexOf('handoffs.take("favResend")') && chatSrc.indexOf("再发一次撞流式") >= 0 && chatSrc.indexOf("this.consumeCallTranscript();\n      // 收藏再发收口补消费") >= 0 && chatSrc.indexOf("this.consumeFavResend();\n      // 挂起的语音轮补答") >= 0, "收藏再发撞流式不丢意图（v1.592.0）：goFavorites 不拦流式，收藏夹长按「再发一次」返回聊天页时她那轮还在流——旧序 take 先消费再守卫，这条显式发送意图被拿走又静默丢弃（callTranscript 同族同病 v1.591.0）。修法同族同口：consumeFavResend 守卫前置（streaming/unloaded/无 key 全前置，交接键留在箱里；无 key 也留——配好 key 回页补发比静默丢强），finish 收口在转录收口后排 consumeFavResend 再接语音补答；同批双挂起不双开轮——requestAi 迟滞窗 _lagSeq 后到作废旧令牌（v1.404.0 口径），last-wins 回复轮 messages 带全账本，两份意图一次接住");
  ok("call.no-write", callSrc.indexOf("saveHistory") < 0 && callSrc.indexOf("store.loadHistory()") >= 0, "通话页零直写账本：只读 loadHistory 快照，写入只发生在聊天页 saveHistory+setMessages 门（铁律，v1.601.0 消费口补 saveHistory 后口径点名）；写入门断言防后续改挂");
  eq("call.fmt", (callSrc.indexOf('return (m < 10 ? "0" + m : "" + m) + ":" + (s < 10 ? "0" + s : "" + s);') >= 0), true); // 时长两位补零 mm:ss（微信通话计时同款）
  ok("call.speaker", callWxml.indexOf("call-btns") >= 0 && callWxml.indexOf('bindtap="onSpeaker"') >= 0 && callWxml.indexOf("data:image/svg+xml;base64") >= 0 && callSrc.indexOf("onSpeaker() {") >= 0 && callSrc.indexOf("store.saveEarpiece(!on)") >= 0 && callSrc.indexOf("store.loadEarpiece()") >= 0 && callSrc.indexOf("wx.setInnerAudioOption({ speakerOn: on, fail() {} })") >= 0, "底部双圆钮（v1.429.6，微信语音通话同款：挂断红左+免提白右，图标内联 SVG）：免提态与设置页「听筒播放语音」同一 storage 键反相，进通话按存量生效+翻转即存+setInnerAudioOption 即时切换（下句 TTS 跟随），微信式静默换态不弹 toast");

  // 视频态摄像头翻转（v1.539.0，微信视频通话点自己小窗翻转前后摄同款）：device-position
  // 从硬编码 front 改绑 camPos，开窗态点小窗即翻；关窗态点仍走 onCamToggle 开画面
  ok("cv.wire", callWxml.indexOf('device-position="{{camPos}}"') >= 0 && callWxml.indexOf('bindtap="onCamFlip"') >= 0 && callWxml.indexOf('class="call-video-cam-off" bindtap="onCamToggle"') >= 0 && callSrc.indexOf('camPos: "front"') >= 0, "摄像头朝向绑定 camPos（默认 front 微信视频通话同款起手）+开窗态小窗挂 onCamFlip、关窗态仍 onCamToggle——同一块小窗两个态两个动作（关窗点=开画面，开窗点=翻摄像头）");
  ok("cv.rule", callSrc.indexOf('onCamFlip() {') >= 0 && callSrc.indexOf('this.setData({ camPos: this.data.camPos === "front" ? "back" : "front" });') >= 0 && callSrc.indexOf("camPos === \"front\" ? \"back\" : \"front\"") >= 0 && callSrc.indexOf('camPos: "front", // 摄像头朝向') >= 0, "翻转只翻朝向不动开窗（camOpen 原样，翻过去再翻回来两个方向都有）；切语音收画面再切回视频不重置朝向（上次翻到哪还是哪，微信同款）");

  // v1.541.0 通话静音（微信 通话页静音键 同构）：白钮第三位，态家族同免提（半透白关态）
  const callWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/call/call.wxss", "utf-8");
  ok("mute.btn", callWxml.indexOf("class=\"call-btns {{video ? 'five' : 'four'}}\"") >= 0 && callWxml.indexOf("class=\"call-mic call-btn {{muted ? 'off' : ''}}\" bindtap=\"onMute\"") >= 0 && callWxss.indexOf(".call-mic {") >= 0 && callWxss.indexOf(".call-mic.off {") >= 0 && callWxss.indexOf(".call-mic.off .call-btn-ico") >= 0 && callWxss.indexOf(".call-btns.five {") >= 0, "静音钮（v1.541.0，微信通话静音键 同构）：恒挂第三位（语音态四钮=挂断+切视频+静音+免提 four 缩距，视频态五钮=挂断+摄像头+切语音+静音+免提 five 16rpx 缩距不出屏），态家族同免提——常态白底黑麦、静音半透白，微信同场景钮上见态不弹 toast");
  ok("mute.flip", callSrc.indexOf("onMute() {") >= 0 && callSrc.indexOf("if (this.data.recording || this.data.transcribing) return;") >= 0 && callSrc.indexOf("this.setData({ muted: !this.data.muted });") >= 0 && callSrc.indexOf("muted: false, // 麦克风静音（v1.541.0") >= 0, "翻档只翻麦克风不动通话：录着/转写中不翻档（松手收尾后再说），默认不静音起手微信同款；键盘打字不走麦克风不受它管，免提/听筒各自独立互不牵连");
  ok("mute.block", callSrc.indexOf("if (this.data.muted) {") >= 0 && callSrc.indexOf('wx.showToast({ title: "麦克风已静音", icon: "none" });') >= 0, "静音中按住说话压不响（微信静音同语义——他说的传不过去）：轻提示「麦克风已静音」点明在哪关，不发空语音不进转写链");
  // v1.581.0 振铃中发不出字：键盘路径补同款守卫（onTalkStart 早已挡振铃）
  ok("call.ring-send", callSrc.indexOf('if (!text || this.data.thinking || this.data.ringing) return;') >= 0 && callSrc.indexOf('if (this.data.ringing || this.data.recording || this.data.transcribing) return;') >= 0, "振铃中发不出字（v1.581.0，onTalkStart 振铃守卫同口径）：按住说话振铃中挡得住、键盘发送漏放——两秒振铃窗内把字发出去她接起后当轮照回，计时却从接通才起，微信同场景对方未接听发不出话；守卫列两路径齐");
  // v1.582.0 态切换翻档守卫：转写中切键盘带 draft 点发送与转写完成链双轮并发
  ok("call.mode-guard", callSrc.indexOf("toggleInputMode() {\n    if (this.data.recording || this.data.transcribing) return;") >= 0, "态切换录着/转写中不翻档（v1.582.0，onMute mute.flip 同款守卫串）：松手转写 2-3s 窗内切键盘态——draft 两态保留（v1.432.0）带着旧草稿点发送，requestTurn 与转写完成链（.then 无 thinking 检查）双轮并发，两个 chatStream 句柄第二个覆盖 streamHandle 她连回两条（聊天页有 v1.404.0 迟滞令牌撞车作废旧轮兜底，通话页 requestTurn 无门）；守卫一行堵死整类竞态，转写结束才能切态零输入丢失");
  // v1.584.0 barge-in：按住说话即停她的 TTS 播放，录音不吃喇叭里的话
  ok("call.barge-in", callSrc.indexOf("对讲机 barge-in 同构") >= 0 && callSrc.indexOf("try { this.audio.stop(); } catch (e) { /* 未在播 */ }") >= 0 && callSrc.indexOf("this.recorder.start({ duration: 60000, format: \"mp3\", sampleRate: 16000, numberOfChannels: 1 });") >= 0, "按下即停播（v1.584.0，对讲机 barge-in 同构）：onFinish 先 thinking:false 再异步 speak()，TTS 播放窗内按住说话守卫全放行——录音把她喇叭里的话混进转写当用户消息发回；守卫后置 audio.stop() 再开录，文字已上屏进账（先 push 后 speak）停播不丢账，未在播无害空操作，静音/流式生成中被挡时不打断");
  // v1.594.0 合成窗 barge-in：按住说话作废在途念白令牌，她的话音不再抢在你录音中途落地
  ok("call.talk-void", callSrc.indexOf("合成窗同刀") >= 0 && callSrc.indexOf("this._speakSeq = (this._speakSeq || 0) + 1;\n    this.recorder.start") >= 0 && callSrc.indexOf("const seq = this._speakSeq = (this._speakSeq || 0) + 1;") >= 0 && callSrc.indexOf("if (this.destroyed || this._speakSeq !== seq) return; // 挂断或被作废：不写盘不播") >= 0 && callSrc.indexOf("if (this.destroyed || this._speakSeq !== seq) return; // 作废令牌：不播") >= 0, "合成窗作废令牌（v1.594.0，barge-in 家族补进出生前）：断形——speak() 是 async 链，合成 1-3s 落地才 play，这窗里按住说话守卫列全放行（thinking 已复位）、audio.stop() 又是空操作（还没 src），她的话音落地直接在你录音中途开口，扬声器声灌进转写；修法——speak 入口发 _speakSeq 令牌，onTalkStart 按住即跳令牌作废在途念白整句不发声（文字已进账只是没念出，v1.584 同原则），写盘前/起播前双查令牌，挂断守卫与令牌同行合并零新增分支");
  // v1.585.0 字幕贴底跟随：流式尾巴出屏 + 上滑被拽回（聊天页 chatgpt-web 模式同构）
  ok("call.follow", callWxml.indexOf('scroll-into-view="{{callAnchor}}"') >= 0 && callWxml.indexOf('id="call-end-a"') >= 0 && callWxml.indexOf('id="call-end-b"') >= 0 && callWxml.indexOf('bindscroll="onCallScroll"') >= 0 && callSrc.indexOf("flipAnchor() {") >= 0 && callSrc.indexOf("if (!this.data.follow) return;") >= 0 && callSrc.indexOf('this._anchorFlip ? "call-end-b" : "call-end-a"') >= 0 && callSrc.indexOf("push(who, text) {\n    this.setData({ lines: this.data.lines.concat({ who, text }) });\n    this.flipAnchor();") >= 0 && callSrc.indexOf("this.setData({ curText: full });\n          this.flipAnchor();") >= 0 && callSrc.indexOf("onCallScroll(e) {") >= 0 && require("fs").readFileSync(__dirname + "/../miniprogram/pages/call/call.wxss", "utf-8").indexOf(".call-end {") >= 0, "字幕贴底跟随（v1.585.0，聊天页 chatgpt-web 模式 follow 体系同构）：断形——裸 scroll-into-view 锚值 lines.length 不变时不重触发，流式期间 curText 每增量长高而锚钉在最后一行已上屏文本，字幕尾巴持续顶出屏（听不清兜底看的就是尾），且上滑回看时新行 push 硬拽回底无取消机制；修法——两个零高哨兵 call-end-a/b 交替当锚，翻转即重贴底（push 新行+onDelta 每增量双挂点），onCallScroll 镜像聊天页口径（上滑>10px 取消跟随、下滑>10px 且近底恢复），follow=false 时 flipAnchor 早退不拽人，dist 口径同聊天页 520 保守折算小视口更宽松无害");
  // v1.586.0 发声降级可见：合成失败整通静默，一通一次 toast 点明原因
  ok("call.tts-visible", callSrc.indexOf("if (!r.buf) {") >= 0 && callSrc.indexOf("if (!this._ttsFailToasted && !this.destroyed) {") >= 0 && callSrc.indexOf("this._ttsFailToasted = true;") >= 0 && callSrc.indexOf('tts.whyText(r.status, vk)') >= 0 && callSrc.indexOf('wx.showToast({ title: "她暂时发不出声音（" + tts.whyText(r.status, vk) + "）", icon: "none" });') >= 0, "发声降级可见（v1.586.0，voiceReady 灰字同族；v1.679.0 status 点名真因）：断形——speak() 合成失败直接静默 return，key 齐但网络断时她「说」的每句字幕照上声音整通没有，用户分不清网络断还是扬声器坏（voiceReady 灰字只盖进页时 key 没配的静态面，mid-call 动态失败零痕迹）；修法——一通只提示一次（句句弹是骚扰，页面实例天然按通隔离），失败按合成上抛 status 经 whyText 点名（401 被拒/402 余额不足/403 未授权/0 网络不通，不再把欠费 402 谎报成「网络不通」），聊天页朗读链失败 toast 同族口径（自动转链静默、主动/主通道要有反馈）");
  // v1.589.0 录音中切走先取消：touchend 随页隐丢失，60s 满自动转写会发出没想发的一条（微信按住说话切后台=取消同构）
  ok("call.rec-hide", callSrc.indexOf("onHide() {") >= 0 && callSrc.indexOf("录音中切走先取消") >= 0 && callSrc.indexOf("onUnload() {\n    this.hangup(true);") >= 0, "录音中切走先取消（v1.589.0 通话页半，微信按住说话切后台=取消同构）：收起压顶（navigateTo 聊天实例）/切后台都经 onHide，同款 onTalkCancel 丢弃链只收录音——通话本体（时钟/流式/TTS）在底下继续跑不碰，onUnload 挂断链零改");
  // v1.600.0 挂断半截入账：abort 保留已生成部分，destroyed 守卫只护 UI 不再吞账
  ok("call.hangup-partial", callSrc.indexOf("const text = (full || \"\").trim();\n        if (this.destroyed) {") >= 0 && callSrc.indexOf("挂断打断的落定（v1.600.0）") >= 0 && callSrc.indexOf("if (text) this.transcript.push({ role: \"ai\", content: text, ts: Date.now() });\n          return;") >= 0, "挂断半截入账（v1.600.0，离开挂账同族通话页版）：断形——hangup 先置 destroyed 再 abort，ai 层 abort 在已收到内容时走 done() 同步 onFinish(full)（注释承诺「账里是她已出口的话」），onFinish 首行 destroyed 守卫把回调整个吞掉——半截回复不进 transcript，handoffs.put 交接缺她半截话，挂断即蒸发；修法——destroyed 分支只留 transcript.push（账），上屏/setData/speak 全跳（守卫原本只护 UI 顺带吞了账），chat 页同族已由 v1.599 离开挂账补回盖住（补回轮重生成全文），通话页无补回机制只能落账保真");
  const callSettingsSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  ok("call.tts-clean", callSrc.indexOf('const { cleanDir } = require("../../utils/cleanup");') >= 0 && callSrc.indexOf('cleanDir(files.root() + "/aigf_call", new Set());') >= 0 && callSrc.indexOf("先 destroy 音频再 unlink") >= 0 && callSettingsSrc.indexOf('cleanDir(files.root() + "/aigf_call", new Set());') >= 0, "通话 TTS 缓存清收（v1.580.0，存储卫生家族）：aigf_call 的 mp3 是一次性播完即弃的播放缓存（通话音频不进账本，账里只有文字+灰字时长无回看点），此前全库零清理点每句话永生一个文件——onLoad 进页自洁清上一通遗留（gallery onShow 自洁同口径）+挂断先 destroy 音频再 unlink 本通即弃（播着删会失败）+清空聊天第四目录防御位（vd.clean/vo.clean 家族口径，覆盖挂断没走到的情况），三面合围不占本地配额");

  // v1.543.0 视频小窗可拖（微信 拖动我画面 同构）：movable-area 垫底 + movable-view 任意拖
  ok("cv.pip", callWxml.indexOf('<movable-area class="call-video-mv">') >= 0 && callWxml.indexOf('<movable-view class="call-video-cam" direction="all" x="{{pipX}}" y="{{pipY}}">') >= 0 && callWxml.indexOf('bindtap="onCamFlip"') >= 0 && callWxml.indexOf('bindtap="onCamToggle"') >= 0 && callWxss.indexOf(".call-video-mv {") >= 0 && callWxss.indexOf(".call-video-cam-live {") >= 0 && callSrc.indexOf("pipX: win.windowWidth - (220 + 40) * rpx") >= 0 && callSrc.indexOf("pipY: win.windowHeight - (300 + 380) * rpx") >= 0, "视频小窗可拖（v1.543.0，微信拖动我画面 同构）：movable-area 铺满画面层、movable-view direction=all 从右下起手任意拖（x/y onLoad 按窗口折算原静态位），点按不拖仍走翻摄/开窗原动作零改，camera 原生组件同层渲染跟随位移");

  // v1.512.0 通话收起悬浮条（微信 通话中切回聊天页顶部绿条 同构）：收起=通话页不销毁，
  // navigateTo 再开聊天实例压顶；绿条秒轮询跟通话计时，点击揭回；挂断链零改
  const cbSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/callBridge.js", "utf-8");
  const profileSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/profile/profile.js", "utf-8");
  ok("cb.bridge", cbSrc.indexOf("function findCall() {") >= 0 && cbSrc.indexOf('pages[i].route === "pages/call/call" && !pages[i].destroyed') >= 0 && cbSrc.indexOf("const delta = pages.length - 1 - idx;") >= 0 && cbSrc.indexOf("if (delta > 0) wx.navigateBack({ delta, fail() {} });") >= 0 && cbSrc.indexOf("if (idx < 0) return false;") >= 0, "通话桥（callBridge.js）：栈内自顶向下找未销毁通话页实例；backToCall 把通话页之上的页面全弹掉（delta=栈长-1-通话下标）回到通话，没有活通话返回 false 让调用方走原入口");
  ok("cb.min", callSrc.indexOf("onMinimize() {\n    wx.navigateTo({ url: \"/pages/chat/chat\", fail() {} });") >= 0 && callWxml.indexOf('class="call-min" bindtap="onMinimize"') >= 0 && callWxml.indexOf("call-min-ico") >= 0 && require("fs").readFileSync(__dirname + "/../miniprogram/pages/call/call.wxss", "utf-8").indexOf(".call-min {") >= 0, "收起钮（通话页左上小箭头，微信通话页收起同构）：navigateTo 再开聊天实例压顶，本页时钟/录音/TTS/流式原地全须存活；不挂断不清账——交接仍只在 hangup 一处发生");
  ok("cb.bar-ui", chatWxml.indexOf('wx:if="{{callbar.open}}"') >= 0 && chatWxml.indexOf('class="callbar" bindtap="onCallBarTap"') >= 0 && chatWxml.indexOf('{{callbar.ringing ? "等待接听" : "通话中"}} {{callbar.time}}') >= 0 && require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8").indexOf(".callbar {") >= 0 && require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8").indexOf("background: #07c160;") >= 0, "绿条 UI（chat.wxml/wxss）：顶部居中微信绿胶囊「通话中 xx:xx ›」，振铃中显「等待接听」；点击整条揭回通话页");
  ok("cb.bar-poll", chatSrc.indexOf("startCallBar() {\n    this.stopCallBar();\n    this.refreshCallBar(); // 先查一次再起轮：回页瞬间条就要在\n    this._callBarTimer = setInterval(() => this.refreshCallBar(), 1000);") >= 0 && chatSrc.indexOf("const call = callBridge.findCall();") >= 0 && chatSrc.indexOf('if (this.data.callbar.open) this.setData({ "callbar.open": false });') >= 0 && chatSrc.indexOf('label === this._callBarLabel) return; // 没变不刷（秒轮询防 setData 抖）') >= 0 && chatSrc.indexOf("onCallBarTap() {\n    callBridge.backToCall();") >= 0, "绿条轮询（chat.js）：onShow 先查一次再起 1s 轮询读栈内通话页计时；通话没了条即收（挂断回 chat0 无条）；label 没变不重复 setData；点击 backToCall 揭回");
  ok("cb.bar-life", chatSrc.indexOf("this.startCallBar(); // 通话中悬浮条（v1.512.0）：通话页收起压顶时绿条亮起（秒轮询跟通话实例）") >= 0 && chatSrc.indexOf("this.stopCallBar(); // 绿条轮询随页隐收（回前台 onShow 再起）") >= 0 && chatSrc.indexOf("this.stopCallBar(); // 绿条轮询随页面销毁一并收（v1.512.0）") >= 0, "绿条生命周期：onShow 起、onHide 收（切走停轮）、onUnload 收（销毁清定时器）——三处挂齐，轮询不悬空");
  ok("cb.guard", chatSrc.indexOf("if (callBridge.backToCall()) return; // 通话收起中再点入口=回那通电话，不叠第二通（v1.512.0）") >= 0 && (chatSrc.indexOf("if (callBridge.backToCall()) return; // 同上守卫：收起中的通话别被第二通盖掉（v1.512.0）") >= 0) && chatSrc.indexOf("if (callBridge.backToCall()) return; // 通话已在进行：回那通电话，不再叠一通（v1.512.0）") >= 0 && profileSrc.indexOf("if (callBridge.backToCall()) return; // 通话收起中再点入口=回那通电话，不叠第二通（v1.512.0）") >= 0, "四入口守卫（v1.512.0）：⊕语音/⊕视频/她来电接听/资料页通话——通话收起中再点任何入口都回那通电话（backToCall），不在栈上叠第二通（录音单例/TTS 会串）");
  ok("cb.dial-ring", cbSrc.indexOf("function declineRinging() {") >= 0 && cbSrc.indexOf("p.data.callin && p.data.callin.open") >= 0 && cbSrc.indexOf("p.callinDecline();") >= 0 && cbSrc.indexOf("module.exports = { findCall, backToCall, declineRinging };") >= 0 && (chatSrc.split("callBridge.declineRinging(); // 拨出前收她的来电浮条（振铃中拨出=没接，v1.623.0）").length - 1) === 2 && profileSrc.indexOf("callBridge.declineRinging(); // 拨出前收她的来电浮条（振铃中拨出=没接，v1.623.0 同 onPlusCall）") >= 0, "拨出前收来电浮条（v1.623.0，微信来电浮层模态 同构）：她来电振铃中他仍可 ⊕语音/⊕视频/资料页拨出第二通（双发起竞争）——浮条是页面内组件非模态，拨出照走，30s 后 callinMiss 在通话进行中把「未接听」灰字落进账本，与挂断落账的通话时长同页自相矛盾（正通着话的两人账里躺着「未接听」，通话同族第十五钉）；微信来电浮层是模态的，拨出前必须先处理她的来电——拨出=没接，按拒接同口径 declineRinging 栈内找挂浮条的聊天实例就地 callinDecline（停铃/清 30s 超时/收浮条/落「未接听」灰字原链，零新机制），账本读作「她的未接来电行+他随后拨出的通话记录」两条并存，微信通话列表同构；三拨出口全接线，无浮条恒 false 调用方照走（单实例旧世界/离线测试宿主空栈恒 false 零行为变化）");
});

asyncTests.push(async function testCallTalk() {
  // v1.432.0 通话页按住说话（微信对讲同构）：打字说给她听 → 按住说话松手即发——
  // 录音转写走共享 asr.js，有文案直进 transcript 走 requestTurn，空文案不发送提示重说；
  // siliconKey 没配时灰字提示降级可见（v1.431.4 key 丢失「没有语音」无从排查的坑）
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const callSrc = read("pages/call/call.js");
  const callWxml = read("pages/call/call.wxml");
  const callWxss = read("pages/call/call.wxss");

  ok("ct.ui", callWxml.indexOf("hold-talk") >= 0 && callWxml.indexOf("按住 说话") >= 0 && callWxml.indexOf("松开 发送") >= 0 && callWxml.indexOf("她正在听…") >= 0 && callWxml.indexOf('bindtouchstart="onTalkStart"') >= 0 && callWxml.indexOf('bindtouchend="onTalkEnd"') >= 0 && callWxml.indexOf('bindtouchcancel="onTalkCancel"') >= 0 && callWxml.indexOf('bindtap="toggleInputMode"') >= 0 && callWxml.indexOf('wx:if="{{voiceMode}}"') >= 0, "底部两态（聊天页 toggleVoice 同构）：默认按住说话条（touchstart 开录/touchend 松手发/touchcancel 丢弃），右端小钮切回打字兜底（不方便出声/转写失败时用）");
  ok("ct.rec", callSrc.indexOf("wx.getRecorderManager()") >= 0 && callSrc.indexOf("duration: 60000") >= 0 && callSrc.indexOf('format: "mp3"') >= 0 && callSrc.indexOf("this.recorder.onStop((res) => this.onVoiceRecorded(res));") >= 0 && callSrc.indexOf("this._voiceDrop = true; // 挂断打断按住") >= 0, "录音单例 onLoad 建（同聊天页口径）：60s mp3 上限，onStop 唯一收口；挂断/onUnload 收 stop 且结果丢弃（_voiceDrop+destroyed 双守卫），60s 自动停兜底复位 recording");
  ok("ct.auth", callSrc.indexOf("scope.record") >= 0 && callSrc.indexOf("wx.authorize") >= 0 && callSrc.indexOf("wx.openSetting") >= 0 && callSrc.indexOf("this.recordDenied") >= 0, "录音权限安全网：进页 getSetting 预热 authorize，拒绝过记档、按住时引导 openSetting（聊天页无此处理，通话页主打语音值得加）");
  ok("ct.send", callSrc.indexOf("asr.transcribe(path, key)") >= 0 && callSrc.indexOf("if (r.status !== 200) {") >= 0 && callSrc.indexOf('wx.showToast({ title: "没听清，再说一遍", icon: "none" });') >= 0 && callSrc.indexOf('this.transcript.push({ role: "user", content: text, ts: Date.now() });\n      this.requestTurn();') >= 0, "松手转写（v1.680.0 按 status 分流）：非 200 真因 toast 不发送（asr.why），200 有文案 push 上屏+transcript+requestTurn（她听到文字），200 空文案不发送只提示重说（通话场景 [语音] 占位没意义）");
  ok("ct.mute", callWxml.indexOf('wx:if="{{!voiceReady}}"') >= 0 && callWxml.indexOf("她暂时发不出声音（语音 key 未配置）") >= 0 && callSrc.indexOf('vk.indexOf("可选") < 0') >= 0, "语音就绪可见提示：siliconKey 空串/占位（带「可选」字样）都算没配，灰字顶挂终结静默降级无从排查");
  ok("ct.wxss", callWxss.indexOf(".hold-talk") >= 0 && callWxss.indexOf(".hold-talk.rec") >= 0 && callWxss.indexOf(".hold-talk.listening") >= 0 && callWxss.indexOf(".call-mode") >= 0 && callWxss.indexOf(".call-mode.kb::before") >= 0 && callWxss.indexOf(".call-mute") >= 0, "样式：深底按住条（按住变红/转写中灰字）+切换小钮 CSS 线稿（语音态画键盘/键盘态画话筒）+提示灰字");
});

asyncTests.push(async function testVideoCall() {
  // v1.460.0 视频通话（微信 ⊕→视频通话 同构）：语音通话旁加视频格，同页视频态——
  // 她画面=心动相册照片轮播（无照回退大头像），我画面=<camera> 小窗（授权拒绝只关窗
  // 不阻塞），切语音/视频互切，视频版叮嘱换场景词；语音链路（TTS/ASR/交接）全复用
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const callSrc = read("pages/call/call.js");
  const callWxml = read("pages/call/call.wxml");
  const callWxss = read("pages/call/call.wxss");
  const chatWxml = read("pages/chat/chat.wxml");
  const chatSrc = read("pages/chat/chat.js");

  ok("cv.compose", chatSrc.indexOf("onPlusVideoCall() {") >= 0 && chatSrc.indexOf('wx.navigateTo({ url: "/pages/call/call?mode=video", fail() {} })') >= 0 && chatSrc.indexOf('this.dismissPlus({ stickerOpen: false, smileOpen: false, reactOpen: false, reactQuickOpen: false })') >= 0, "⊕ 视频格接线（chat.js onPlusVideoCall）：dismissPlus 收 ⊕ 面板后同 onPlusCall 链进通话页带 mode=video 开视频态；账本交接同款零直写（挂断整段 callTranscript 回聊天页统一入账）");
  ok("cv.plus", chatWxml.indexOf('bindtap="onPlusVideoCall"') >= 0 && chatWxml.indexOf('src="/assets/wechat-chat/video-outline.svg"') >= 0 && chatWxml.indexOf("视频通话") >= 0, "⊕ 面板视频通话格（chat.wxml）：语音通话旁同 plus-icon-svg 素材家族（video-outline.svg 与 profile 页同款），不赌 weui 图标类存在性");
  ok("cv.mode", callSrc.indexOf('options.mode === "video" || (options.mode === "incoming" && options.video === "1")') >= 0 && callSrc.indexOf("store.loadGallery()") >= 0 && callSrc.indexOf("this.startPhotoWheel();") >= 0 && callSrc.indexOf("this.warmCamera();") >= 0, "视频态入口（call.js onLoad）：mode=video 进来即开（v1.463.0 她拨的 incoming&video=1 同态改锚，不再互斥）——她画面=心动相册照片池进页快照（通话中加照片不换这轮的画面，无照回退大头像）+8s 轮播+摄像头授权预热");
  ok("cv.page", callSrc.indexOf("const VIDEO_EXTRA =") >= 0 && callSrc.indexOf("【你们正在视频通话中】这不是打字聊天") >= 0 && callSrc.indexOf("(this.data.video ? VIDEO_EXTRA : CALL_EXTRA) + (this.callinExtra || \"\")") >= 0 && callSrc.indexOf("onModeToggle() {") >= 0 && callSrc.indexOf("onCamToggle() {") >= 0 && callSrc.indexOf("scope.camera") >= 0 && callSrc.indexOf("this.stopPhotoWheel(); // 视频轮播同收（onUnload 兜底走这里）") >= 0, "视频态核心（call.js）：视频版叮嘱同语音版口径只换场景词（她画面是这侧视觉呈现不进提示词——模型不该知道对着照片墙），requestTurn 按态选词；切语音/视频互切（照片下标跨切换保留不闪跳）、我画面开关（拒绝过权限引导 openSetting 同录音口径）、挂断/onUnload 收轮播");
  ok("cv.wxml", callWxml.indexOf('wx:if="{{video && !ringing}}"') >= 0 && callWxml.indexOf('class="call-video-feed"') >= 0 && callWxml.indexOf("<camera") >= 0 && callWxml.indexOf('bindtap="onCamToggle"') >= 0 && callWxml.indexOf('bindtap="onModeToggle"') >= 0 && callWxml.indexOf('binderror="onPhotoFail"') >= 0 && callWxml.indexOf('wx:if="{{!(video && !ringing)}}"') >= 0, "视频画面层（call.wxml）：接通后全屏她的画面（photoSrc||avatarSrc，再回退灰人像 SVG 同 call-top 口径）+右下 <camera> 小窗（关窗态虚线框点一下重开）+字幕/按钮全叠画面上（call-top 头像圆在视频态让位）；按钮组三/四钮：语音态中间切视频、视频态摄像头开关+切语音");
  ok("cv.wxss", callWxss.indexOf(".call-video {") >= 0 && callWxss.indexOf(".call-video-cam {") >= 0 && callWxss.indexOf(".call-video-cam-off") >= 0 && callWxss.indexOf(".call-btns.four {") >= 0 && callWxss.indexOf(".call-cam.off") >= 0 && callWxss.indexOf("z-index: 1;") >= 0, "视频层样式（call.wxss）：画面层 fixed 垫底 z-index:0，字幕/输入/按钮内容块统一抬层 relative+z-index:1（语音态无画面层抬层无感）；我画面小窗右下 220×300（字幕区上方，微信我画面位），关窗态虚线框；四钮 gap 收窄 648rpx 不出屏，摄像头关态半透白同免提关口径");
});

asyncTests.push(async function testStickerFromMsg() {
  // v1.461.0 长按图片→添加到表情（微信长按图片→添加到表情 同构）：聊天里的图拷进
  // /aigf_sticker 进表情包面板，消费端与 ⊕面板表情包格同一份清单同一套 keepSet 卫生
  const chatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");

  ok("ae.menu", (chatSrc.split("添加到表情").length - 1) >= 4, "双菜单四锚（chat.js）：她的图菜单+我的图菜单各出「添加到表情」项，两条分发链各接 stickerFromMsg（分发按 pick 字符串不按下标，插位不挪既有位次）");
  ok("ae.add", chatSrc.indexOf("stickerFromMsg(m) {") >= 0 && chatSrc.indexOf("srcPath: m.imgPath") >= 0 && chatSrc.indexOf('STICKER_DIR + "/s" + Date.now() + ".jpg"') >= 0 && chatSrc.indexOf("store.saveStickers(stickers)") >= 0 && chatSrc.indexOf('wx.showToast({ title: "已添加到表情", icon: "success" })') >= 0, "拷贝链（chat.js）：聊天图拷 /aigf_sticker/s+时间戳.jpg 落表情清单并 setData stickers（面板即时刷新），清单只存路径、文件由 toggleSticker 的 cleanDir keepSet 家族回收——拷贝只增不删，与收藏/视频/语音目录同构");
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
  ok("ct.wire", src.indexOf('chatFlow.maybeContact({ rand: Math.random(), pick: Math.random(), lastAt: store.loadContactAt(), rounds: hist.length, content: tailMsg.content })') >= 0 && src.indexOf('role: "ai",\n        contact: { name: ct.contact.name') >= 0 && src.indexOf("store.saveHistory(this.alignLedgerSave(hist, hist.length - 1, false)); // 名片先入账") >= 0 && src.indexOf("store.saveContactAt(Date.now());") >= 0 && (cf.indexOf('require("./contact")') >= 0 || cf.indexOf("messageDomain.contact") >= 0) && cf.indexOf("maybeContact,") >= 0, "接线：名片卡 role:\"ai\" 带 contact 进 LLM 历史（她真实分享过要被记住，同红包先例）+落账立即 saveHistory+48h 冷却账；chatFlow.maybeContact 包装器+exports");
  ok("ct.guard", src.split("&& !contactSys").length - 1 === 7 && src.indexOf("diceSys + contactSys") >= 0, "名片轮优先，其他主动互动跳过（v1.527.0 表情包跟甩局入列；v1.528.0 拍一拍退役出列），名片进入请求上下文");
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
  ok("hl.wire", src.indexOf('chatFlow.maybeHerloc({ rand: Math.random(), pick: Math.random(), lastAt: store.loadHerlocAt(), rounds: hist.length, content: tailMsg.content })') >= 0 && src.indexOf('role: "ai",\n        location: { name: hl.location.name') >= 0 && src.indexOf("store.saveHistory(this.alignLedgerSave(hist, hist.length - 1, false)); // 位置先入账") >= 0 && src.indexOf("store.saveHerlocAt(Date.now());") >= 0 && (cf.indexOf('require("./herloc")') >= 0 || cf.indexOf("messageDomain.herloc") >= 0) && cf.indexOf("maybeHerloc,") >= 0, "接线：位置卡 role:\"ai\" 带 location 进 LLM 历史（她真实在的地方要被记住，同红包先例）+落账立即 saveHistory+24h 冷却账；chatFlow.maybeHerloc 包装器+exports");
  ok("hl.guard", src.split("&& !locSys").length - 1 === 7 && src.indexOf("contactSys + locSys") >= 0, "位置轮优先，其他主动互动跳过（v1.527.0 表情包跟甩局入列；v1.528.0 拍一拍退役出列），位置进入请求上下文");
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
  // v1.612.0 真实歌池：Neon music_tracks→bridge facts（「他收藏的歌」固定文案）→hisData→解析成池
  const factsPool = song.poolFromFacts([
    { key: "music:1", fact: "他收藏的歌「Merry Christmas Mr. Lawrence」——坂本龙一（专辑《1996》），B 站有", ts: 3 },
    { key: "music:2", fact: "他收藏的歌「大风吹」——王赫野 / 刘惜君", ts: 2 },
    { key: "music:3", fact: "他收藏的歌「无歌手歌」", ts: 1 },
    { key: "misc:9", fact: "别的类目不进歌池", ts: 9 },
    { key: "music:4", fact: "残缺文案整条丢弃", ts: 8 },
    { key: "music:5", fact: "他收藏的歌「大风吹」——重复同题去重", ts: 7 }
  ]);
  ok("sg.facts", factsPool.length === 3 && factsPool[0].title === "Merry Christmas Mr. Lawrence" && factsPool[0].artist === "坂本龙一" && factsPool[1].artist === "王赫野 / 刘惜君" && factsPool[2].title === "无歌手歌" && factsPool[2].artist === "", "poolFromFacts 解析：只认 music: 键、push-neon 固定文案拆回 title/artist（——后到（或，或结尾，专辑《》不粘进歌手）、无歌手落空串、解析不出「」的残缺文案丢弃、同题去重，入参顺序保留=loadFacts 的 ts 降序即最近收藏优先");
  const rpool = song.decide({ rounds: 6, rand: 0.07, pick: 0, content: "安利", lastAt: 0, pool: factsPool });
  ok("sg.pool", !!rpool && rpool.song.title === "Merry Christmas Mr. Lawrence" && rpool.text === "[歌曲] Merry Christmas Mr. Lawrence" && rpool.note.indexOf("他收藏过的歌") >= 0 && rpool.note.indexOf("翻他的歌单循环上了") >= 0 && rpool.note.indexOf("分享歌就是分享状态") >= 0 && rpool.note.indexOf("别当乐评人写听后感") >= 0 && rpool.note.indexOf("别郑重其事") >= 0, "decide 真实池：pick 0 取池首真实收藏歌，note 锚「他收藏过的歌/翻他歌单循环上了」——数据本身是「他收藏的歌」，锚成她自己的新发现会同页自相矛盾；行为锚（分享状态/别乐评人/别郑重其事）两池同款");
  const rfb = song.decide({ rounds: 6, rand: 0.07, pick: 0.5, content: "安利", lastAt: 0, pool: [] });
  ok("sg.fallback", !!rfb && rfb.song.title === "雨声歌单" && rfb.note.indexOf("数呼吸数不下去") >= 0, "空池/零数据回落人物志池：pool: [] 走 SONGS（pick 0.5→雨声歌单），why 状态外露锚保留——没同步过 facts 的世界歌分享功能不死");
  const cf = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  ok("sg.note", cf.indexOf("function maybeSong") >= 0 && cf.indexOf("maybeSong,") >= 0 && cf.indexOf("moodTier(m).key") >= 0, "chatFlow.maybeSong 包装器 + exports 导出（tier 取 moodTier 同家族）");
  ok("sg.poolsrc", cf.indexOf("pool: song.poolFromFacts(hisData.currentFacts(hisData.loadFacts()))") >= 0, "chatFlow.maybeSong 注入真实歌池（v1.615.0 过 currentFacts）：每次决策现场解析（storage 读便宜、池随同步自动更新，决策纯函数不碰 storage 同家族口径），同 key 多版本并存下旧版收藏不进池——与档案注入 currentFacts 同家族口径；没同步过 facts 时池空回落人物志池");
  // v1.615.0 歌池多版本：myfood/music 不走 --prune（v1.614.0 迁移口径），升级靠同 key
  // 新旧文案共存——池子必须只吃每 key 最新（currentFacts 语义），旧版收藏留在池里
  // = 她分享他早就不在听的歌。
  const vpool = song.poolFromFacts(hisData.currentFacts([
    { source: "myfood", category: "misc", key: "music:5", fact: "他收藏的歌「大风吹」——旧版歌手名", ts: 100 },
    { source: "myfood", category: "misc", key: "music:5", fact: "他收藏的歌「大风吹」——王赫野 / 刘惜君", ts: 200 },
    { source: "myfood", category: "misc", key: "music:6", fact: "他收藏的歌「南方的秋天」——周子琰", ts: 150 }
  ]));
  ok("sg.poolkey", vpool.length === 2 && vpool[0].artist === "王赫野 / 刘惜君" && vpool.some(function (s) { return s.title === "南方的秋天"; }), "歌池多版本同 key 只进最新（currentFacts 每 key 取 ts 最新与档案注入同口径）：music:5 新旧两版只有新版歌手进池，旧版收藏不混入她翻的歌单");
  const chatjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("sg.wire", chatjs.indexOf("chatFlow.maybeSong({") >= 0 && chatjs.indexOf("store.loadSongAt()") >= 0 && chatjs.indexOf("store.saveSongAt(") >= 0 && /role: "ai"[\s\S]{0,200}song: \{ title: sg\.song\.title/.test(chatjs) && /sg\) [\s\S]{0,300}store\.saveHistory\(this\.alignLedgerSave\(hist, hist\.length - 1, false\)\)/.test(chatjs), "chat.requestAi 接线：maybeSong 调用（冷却账 loadSongAt/落账 saveSongAt 独立键 aigf_chat_song）、歌卡 role:\"ai\" 带 song 进 LLM 历史（她真实分享过要被记住，同红包先例）且落账立即 saveHistory（流式失败歌也在账）");
  ok("sg.guard", chatjs.split("&& !songSys").length - 1 === 7 && chatjs.indexOf("+ songSys") >= 0, "歌曲轮优先，其他主动互动跳过（v1.527.0 表情包跟甩局入列；v1.528.0 拍一拍退役出列），歌曲进入请求上下文");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("sg.wxml", wxml.indexOf("sg-card") >= 0 && wxml.indexOf("sg-cover") >= 0 && wxml.indexOf("sg-title") >= 0 && wxml.indexOf("sg-artist") >= 0 && wxml.indexOf("sg-badge") >= 0 && wxml.indexOf("item.msg.song && !item.msg.recalled") >= 0 && wxml.indexOf("&& !item.msg.song") >= 0, "歌卡 wxml：sg-card 灰白卡同构名片卡/红包卡（同宽 320rpx），♪封面块青灰底+歌名/歌手行+「音乐」徽标，纯展示不可点（她只是顺手分享不是让你点开的链接）；content 文字层避让 && !item.msg.song 防 [歌曲] 占位双份出");
  ok("sg.wxss", wxss.indexOf(".sg-card") >= 0 && wxss.indexOf(".sg-cover") >= 0 && wxss.indexOf(".sg-title") >= 0 && wxss.indexOf(".sg-artist") >= 0 && wxss.indexOf(".sg-badge") >= 0, "歌卡 wxss：sg-card 全套样式落位（灰白卡/封面块/歌名歌手/徽标）");
  const chatpage = require("fs").readFileSync(__dirname + "/chat-page.js", "utf-8");
  ok("sg.chatpage", chatpage.indexOf("maybeSong: () => null") >= 0, "chat-page 概率门家族第八员钉死（stub 保确定性，接线锚点归 smoke）");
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
  ok("hf.wire", chatjs.indexOf("chatFlow.maybeHerFile({") >= 0 && chatjs.indexOf("store.loadHerFileAt()") >= 0 && chatjs.indexOf("store.saveHerFileAt(") >= 0 && /role: "ai"[\s\S]{0,120}file: f\.file/.test(chatjs) && /f\) [\s\S]{0,300}store\.saveHistory\(this\.alignLedgerSave\(hist, hist\.length - 1, false\)\)/.test(chatjs) && chatjs.indexOf("let fileSys = \"\"") >= 0, "chat.requestAi 接线：maybeHerFile 调用（冷却账 loadHerFileAt/落账 saveHerFileAt 独立键）、文件卡 role:\"ai\" 带 file 进 LLM 历史（她真实发过的文件要被记住）且落账立即 saveHistory（流式失败卡也在账）、fileSys 声明前置");
  ok("hf.guard", chatjs.indexOf("&& !songSys) {\n    const f = chatFlow.maybeHerFile({") >= 0 && chatjs.indexOf("songSys || fileSys || linkSys || stickerSys; // 家族戏码任一在演") >= 0 && chatjs.indexOf("+ songSys + fileSys + linkSys") >= 0, "文件卡避开本轮已有的优先互动，提示词进入请求");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("hf.wxml", wxml.indexOf('item.msg.file && !item.msg.recalled') >= 0 && wxml.indexOf('class="file-ico fi-{{item.msg.file.kind}}"') >= 0 && wxml.indexOf("file-name") >= 0 && wxml.indexOf("file-size") >= 0 && wxml.indexOf('bindtap="onFileTap"') >= 0 && wxml.indexOf('wx:if="{{openFileCard}}"') >= 0 && wxml.indexOf('bindtap="onFileClose"') >= 0 && wxml.indexOf("{{openFileCard.sizeKB}} KB") >= 0 && wxml.indexOf("&& !item.msg.file") >= 0, "文件卡 wxml：file-card 灰白卡同构歌卡（同宽 320rpx），彩色后缀角标+文件名/大小行，点卡 onFileTap 进 openFileCard 预览浮层（点遮罩/关闭收起，微信文件预览页同构收窄）；content 文字层避让 && !item.msg.file 防 [文件] 占位双份出");
  ok("hf.wxss", wxss.indexOf(".file-card") >= 0 && wxss.indexOf(".fi-pdf") >= 0 && wxss.indexOf(".fi-docx") >= 0 && wxss.indexOf(".fi-xlsx") >= 0 && wxss.indexOf(".fo-card") >= 0 && wxss.indexOf(".fo-time") >= 0, "文件卡 wxss：file-card 全套样式落位（白卡/三色后缀角标 pdf红/docx蓝/xlsx绿/文件名大小行）+fo-* 预览浮层（复用 rp-mask 底座+发送时间行）");
  const storejs = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  ok("hf.store", storejs.indexOf("aigf_chat_herfile") >= 0 && storejs.indexOf("function loadHerFileAt()") >= 0 && storejs.indexOf("function saveHerFileAt(") >= 0 && storejs.indexOf("loadHerFileAt, saveHerFileAt,") >= 0, "冷却账 store 独立键 aigf_chat_herfile：loadHerFileAt/saveHerFileAt 落位并导出（24h 冷却，有事才发文件）");
  const chatpage = require("fs").readFileSync(__dirname + "/chat-page.js", "utf-8");
  ok("hf.chatpage", chatpage.indexOf("maybeHerFile: () => null") >= 0, "chat-page 概率门家族第十员钉死（stub 保确定性，接线锚点归 smoke）");
});

asyncTests.push(async function testMyFile() {
  // v1.450.0 我发文件卡（微信 ⊕→文件 同构）：她甩文件过来了（v1.409.0），他这边一直没有
  // 文件形态——想把一份作业/合同/素材发给她只能念文件名。⊕ 面板加「文件」格选真文件落卡。
  const uf = require("../miniprogram/utils/myfile.js");
  // 后缀 → 角标 kind：微信文件卡按后缀分色同款，认不全统一 other 不猜
  ok("uf.kind", uf.extKind("报价单.pdf") === "pdf" && uf.extKind("合同.DOCX") === "docx" && uf.extKind("采购.xlsx") === "xlsx" && uf.extKind("清单.csv") === "xlsx" && uf.extKind("讲稿.pptx") === "pptx" && uf.extKind("素材.zip") === "zip" && uf.extKind("包.7z") === "zip" && uf.extKind("随手拍.jpg") === "img" && uf.extKind("demo.mp3") === "audio" && uf.extKind("vlog.mkv") === "video" && uf.extKind("说明.txt") === "txt" && uf.extKind("无后缀") === "other" && uf.extKind("证书.pem") === "other", "extKind 后缀角标：pdf/docx(含 doc)/xlsx(含 xls+csv)/pptx/zip(zip+rar+7z)/img/audio/video/txt，大写后缀也认（微信按后缀分色同款），无后缀/认不全统一 other 不猜");
  // 本轮注入 sysExtra 的轻锚（她发文件 NOTE 同口径反转：他知道她发了个什么，她也该知道）
  const nt = uf.note("作业终稿.pdf", 2048);
  ok("uf.note", nt.indexOf("他发了一个文件给你") >= 0 && nt.indexOf("作业终稿.pdf") >= 0 && nt.indexOf("2MB") >= 0 && nt.indexOf("别报文件格式细节") >= 0, "note 轻锚：模型知道他刚发了什么文件（名字+MB/KB 自适应可读化，2048KB→2MB），可以自然接住（问这是什么/让他讲讲/顺嘴带过），别报文件格式细节——同她发文件 NOTE 反转口径");
  ok("uf.note-kb", uf.note("x.txt", 512).indexOf("512KB") >= 0, "KB 档不换算 MB（<1024 直读，511 四舍五入 512 同口径）");
  const cp = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");
  ok("uf.compose", cp.indexOf("function userFile(") >= 0 && cp.indexOf('file: { name, kind: o.kind || "other", sizeKB') >= 0 && cp.indexOf('content: "[文件] " + name') >= 0 && cp.indexOf("userFile,") >= 0, "messageComposer.userFile：role:\"user\" 带 file {name,kind,sizeKB,path} 进 LLM 历史（他真实发过的文件要被记住），content [文件] 名字 是给模型/搜索看的文字层，空名 null 拒发");
  const chatjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("uf.wire", chatjs.indexOf('require("../../utils/myfile")') >= 0 && chatjs.indexOf('const MYFILE_DIR = files.root() + "/aigf_file"') >= 0 && chatjs.indexOf("onPlusFile() {") >= 0 && chatjs.indexOf("wx.chooseMessageFromFile({") >= 0 && chatjs.indexOf("myfile.extKind(name)") >= 0 && chatjs.indexOf("messageComposer.userFile({") >= 0 && chatjs.indexOf("this.requestAi(aligned, myfile.note(name, sizeKB))") >= 0, "chat.onPlusFile 接线：chooseMessageFromFile 从会话选文件（小程序进不了系统文件管理器，微信「文件」入口同款）→ 拷进 /aigf_file（独立目录，视频语音同理由：账本 keepSet 只收照片，清账本不清文件）→ userFile 落账 → requestAi 带 note 轻锚进本轮 sysExtra");
  ok("uf.guard", chatjs.indexOf("if (this.data.streaming) { fsm.unlink({ filePath: dest, fail() {} }); return; }") >= 0 && chatjs.indexOf('fail: () => wx.showToast({ title: "没发出去", icon: "none" })') >= 0, "取消/流式中零落库（微信同款零打扰，拷完发现流式已开就撤文件不装作发成功）；没拷下来 toast 明示不静默");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("uf.wxml", wxml.indexOf('bindtap="onPlusFile"') >= 0 && wxml.indexOf("plus-icon-file") >= 0 && wxml.indexOf("文件</view>") >= 0 && wxml.indexOf('!item.msg.videoPath && !item.msg.file && !item.msg.contact && !item.msg.song && !item.msg.location') >= 0, "⊕ 面板文件格（CSS 文档图标，无位图资产不硬凑 emoji）+ 他侧文件卡复用 file-card 家族（同一 onFileTap 按 id 查不分角色）+ 他侧 content 文字层避让 !item.msg.file 防 [文件] 占位双份出（对齐她侧 193 行口径，v1.475.0 链上再插 contact/song，file 与 location 之间不破 vd/vt 既有锚）");
  ok("uf.wxss", wxss.indexOf(".fi-pptx") >= 0 && wxss.indexOf(".fi-zip") >= 0 && wxss.indexOf(".fi-img") >= 0 && wxss.indexOf(".fi-audio") >= 0 && wxss.indexOf(".fi-video") >= 0 && wxss.indexOf(".fi-txt") >= 0 && wxss.indexOf(".fi-other") >= 0 && wxss.indexOf(".plus-icon-file") >= 0, "wxss：七新后缀角标色（ppt橙/zip黄褐/图蓝/音紫/视频青/文本与未识别灰——她的固定文件表只有三色，他发的是真文件后缀任意）+ CSS 文档图标落位");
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
  ok("lk.page", chatjs.indexOf("chatFlow.maybeHerLink({") >= 0 && chatjs.indexOf("store.loadHerlinkAt()") >= 0 && chatjs.indexOf("store.saveHerlinkAt(") >= 0 && /role: "ai"[\s\S]{0,120}link: lk\.link/.test(chatjs) && /lk\) [\s\S]{0,300}store\.saveHistory\(this\.alignLedgerSave\(hist/.test(chatjs) && chatjs.indexOf('let linkSys = ""') >= 0 && chatjs.indexOf("openLinkCard: null,") >= 0, "chat.requestAi 接线：maybeHerLink 调用（冷却账独立键 loadHerlinkAt/saveHerlinkAt）、链接卡 role:\"ai\" 带 link 进 LLM 历史且落账立即 saveHistory（流式失败卡也在账）、linkSys 声明前置、openLinkCard 浮层态");

  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("lk.wxml", wxml.indexOf('item.msg.link && !item.msg.recalled') >= 0 && wxml.indexOf('class="link-card"') >= 0 && wxml.indexOf('bindtap="onLinkTap"') >= 0 && wxml.indexOf("link-from") >= 0 && wxml.indexOf('wx:if="{{openLinkCard}}"') >= 0 && wxml.indexOf('bindtap="onLinkClose"') >= 0 && wxml.indexOf("lk-ov-title") >= 0 && wxml.indexOf("lk-ov-note") >= 0 && wxml.indexOf("&& !item.msg.link") >= 0, "链接卡 wxml：link-card 灰白卡同构文件卡（标题两行+底部来源灰字+「链接」角标），点卡 onLinkTap 进 openLinkCard 预览浮层（点遮罩收起，豁免说明写死浮层灰字）；content 文字层避让 && !item.msg.link 防 [链接] 占位双份出");
  ok("lk.wxss", wxss.indexOf(".link-card") >= 0 && wxss.indexOf(".link-title") >= 0 && wxss.indexOf(".link-from") >= 0 && wxss.indexOf(".link-thumb") >= 0 && wxss.indexOf(".lk-ov-title") >= 0 && wxss.indexOf(".lk-ov-note") >= 0, "链接卡 wxss：link-card 全套样式落位（白卡/标题两行截断/来源灰字/「链接」角标缩略）+lk-ov-* 预览浮层（复用 rp-mask 底座+fo-time 发送时间行）");

  const storejs = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  ok("lk.store", storejs.indexOf('aigf_chat_herlink') >= 0 && storejs.indexOf("function loadHerlinkAt()") >= 0 && storejs.indexOf("function saveHerlinkAt(") >= 0 && storejs.indexOf("loadHerlinkAt, saveHerlinkAt,") >= 0, "冷却账 store 独立键 aigf_chat_herlink：loadHerlinkAt/saveHerlinkAt 落位并导出（48h 冷却，分享欲驱动）");
  const chatpage = require("fs").readFileSync(__dirname + "/chat-page.js", "utf-8");
  ok("lk.chatpage", chatpage.indexOf("maybeHerLink: () => null") >= 0, "chat-page 概率门家族第十一员钉死（stub 保确定性，接线锚点归 smoke）");
});

asyncTests.push(async function testVoiceTranscript() {
  // v1.410.0 语音转文字（微信长按语音条→转文字 同构）：两侧语音正文不再直出（微信语音条不带字），
  // 长按语音条菜单动态三项——转文字（有内容时插首项）/速率/听筒，点转文字语音条下方出灰字块，点收起收回；
  // 只存内存不落库（同 v1.199 翻译灰字先例），重进即消
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("vt.state", src.indexOf("showTranscript: \"\",") >= 0 && src.indexOf("showTranscript 指消息 id") >= 0, "showTranscript 页面态落位（只存内存不落库，同翻译灰字先例重进即消）");
  ok("vt.menu", src.indexOf("onVoiceRate(e) {") >= 0 && src.indexOf('e.currentTarget.dataset.id') >= 0 && src.indexOf('m.content !== "[语音]"') >= 0, "onVoiceRate 收事件参按 data-id 定位消息，转文字门=有 content 且非 [语音] 占位（转写降级出重试项 v1.653.0，见 vt.retry）");
  ok("vt.idx", src.indexOf('if (pick === "转文字") {') >= 0 && src.indexOf("const pick = items[res.tapIndex];") >= 0, "转文字分发按 pick 字符串（v1.555.0 起菜单含收藏/删除尾两项，无下标位移——按名取项不按位）");
  ok("vt.hide", src.indexOf("onHideTranscript() {") >= 0 && src.indexOf('this.setData({ showTranscript: "" });') >= 0, "点灰字块收起：showTranscript 清空（展开另一条时换位，同播放态单例）");
  ok("vt.wxml-user", wxml.indexOf('item.msg.content && !item.msg.voicePath && !item.msg.videoPath') >= 0 && wxml.indexOf("item.msg.content !== '[语音]' && showTranscript === item.msg.id") >= 0 && wxml.indexOf('catchtap="onHideTranscript"') >= 0 && wxml.indexOf('class="vt-fold"') >= 0, "他侧 wxml：语音正文不再直出（!voicePath 排除收进长按菜单），vt-block 灰字块挂语音条同分支（占位 [语音] 不渲染，点收起收回）");
  ok("vt.wxml-ai", wxml.includes("item.msg.content !== '' && !item.msg.voicePath && !item.msg.type") && (wxml.match(/catchtap="onHideTranscript"/g) || []).length === 2, "她侧 wxml：md 正文块同款 !voicePath 排除（她的语音原文收进长按菜单），两侧 vt-block 成对（微信长按任意语音条都能转文字）");
  ok("vt.wxss", wxss.indexOf(".vt-block") >= 0 && wxss.indexOf(".vt-fold") >= 0 && wxss.indexOf("border-top: 1rpx solid var(--wx-line);") >= 0 && wxss.indexOf(".vt-fold {\n  font-size: 22rpx;\n  color: var(--wx-link);\n}") >= 0, "vt-block 灰字块 wxss 落位：视觉同 v1.199 翻译灰字（细线分隔+弱灰 24rpx），vt-fold 链接蓝收起尾缀（re-edit 可点小字同款 token，暗色自适）");

  // v1.653.0 占位重试转写（微信转文字失败可重试 同构）：asr 只在发送时跑一次（v1.206.0），
  // 失败降级 [语音] 占位后转写永久丢失——复制/搜索/引用/置顶预览全链只剩占位字面。菜单同项名
  // 出「转文字」重试（仅他侧占位、未撤回、非流式），pick 分支占位走 retryTranscribe 落账补丁
  // （saveEdit 补丁姿势 v1.635），有转写文案照旧展灰字块
  ok("vt.retry", src.indexOf('else if (m && m.role === "user" && m.content === "[语音]" && !m.recalled && !this.data.streaming) items.push("转文字");') >= 0 && src.indexOf('if (m.content === "[语音]") this.retryTranscribe(m);') >= 0 && src.indexOf("retryTranscribe(m) {") >= 0, "占位出「转文字」重试项（他侧 [语音]+未撤回+非流式守卫，同编辑守卫口径），pick 分支占位 redirect retryTranscribe、有文案照旧展灰字块");
  ok("vt.retry-fix", src.indexOf("asr.transcribe(m.voicePath, key).then((r) => {") >= 0 && src.indexOf("if (hit < 0) {") >= 0 && src.indexOf("store.saveHistory(fresh);") >= 0 && src.indexOf("patch.showTranscript = m.id;") >= 0, "retryTranscribe 落账补丁：asr 同管线重试→改前三元（role+[语音]+ts）定位账本 hit<0 不硬写回旧镜像→原位补 content（复制/搜索/引用/置顶预览全链复活）→成功即展灰字块（不触发她回复，微信转文字零回复同构）");
});
// v1.431.0 去虚构收口：她的一生全部是虚构叙事，lorepack1/2 分包词条与 persona 检索池
// （FAQ 手册/LORE 卷库/PROFILE 卡面/vecstore 语义召回/lorepack 分包）整体退役——整段改为退役负例钉死。
asyncTests.push(async function testLorepacks() {
  const fsL = require("fs");
  const personaL = require("../miniprogram/utils/persona.js");
  ok("lp.retired", !fsL.existsSync(__dirname + "/../miniprogram/lorepack1") && !fsL.existsSync(__dirname + "/../miniprogram/lorepack2"), "lorepack1/2 分包目录删除：虚构场景卷不再存在"); // v1.431.0
  eq("lp.persona-exports", JSON.stringify(Object.keys(personaL).sort()), JSON.stringify(["isTrivial"])); // v1.431.0 检索池全退役，persona 只剩 isTrivial
  const cfL = fsL.readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  ok("lp.wire-retired", cfL.indexOf("loadLorePacks") < 0 && cfL.indexOf('require.async("../../lorepack1') < 0 && cfL.indexOf('require.async("../../lorepack2') < 0 && cfL.indexOf("persona.addLore") < 0, "chatFlow 不再挂载 lorepack 分包（require.async/addLore 全退）"); // v1.431.0
  const chatL = fsL.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8");
  ok("lp.chat-call-retired", chatL.indexOf("chatFlow.loadLorePacks()") < 0, "chat.onLoad 不再预载分包词条"); // v1.431.0
  const appJsonL = JSON.parse(fsL.readFileSync(__dirname + "/../miniprogram/app.json", "utf8"));
  ok("lp.appjson-retired", !(appJsonL.subPackages || []).some((s) => String(s.root).indexOf("lorepack") === 0), "app.json 不再声明 lorepack subPackages"); // v1.431.0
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
  ok("ms.voice", src.indexOf("m.selected && m.voicePath && (m.id === this.data.playingVoice || m.id === this.data.pausedVoice)") >= 0, "只在被删的正是回放中或暂停中语音时先停（不动别的回放，v1.554.0 守卫收暂停态）");
  ok("ms.wxml", wxml.split("sel-circle").length - 1 >= 2 && wxml.indexOf('wx:if="{{!multiOpen}}" class="input-bar"') >= 0 && wxml.indexOf('class="multi-bar"') >= 0, "两行首勾选圈，多选态输入栏让位底部工具栏（微信同构）");
  ok("ms.wxss", wxss.indexOf(".sel-circle.on") >= 0 && wxss.indexOf(".multi-del") >= 0 && wxss.indexOf("var(--wx-brand)") >= 0, "选中品牌绿底白勾，删除红字零选灰");
  // v1.666.0 多选全选（微信多选「全选/取消全选」同构，相册多选 v1.666 同批）：一键勾满窗内可选消息，
  // 再点全满即整窗清——批量删几百条旧消息不再逐条点
  ok("ms.all", src.indexOf("selAll() {") >= 0 && src.indexOf('const all = this.messages.filter((m) => m.role !== "pat");') >= 0 && src.indexOf("const full = all.length > 0 && all.every((m) => m.selected);") >= 0 && src.indexOf("take.forEach((m) => { m.selected = !full; });") >= 0 && src.indexOf('patch["renderList[" + i + "].msg.selected"] = !full;') >= 0 && src.indexOf("selCount: full ? 0 : take.length, allSel: !full && take.length === all.length") >= 0, "全选一键勾满窗内可选消息（pat 拍一拍灰字同 toggleSel 守卫不可选，撤回/失败行可勾同批量删价值），全满再点即整窗清零；落法同 exitMulti 双清姿势——账本对象直接改（setData 不碰 JS 对象）、renderList 行逐条 setData 落视图；窗口=分页渲染的全部（v1.210.0），合并收藏也只有窗口可收，全选与收藏同窗");
  // v1.667.0 多选 100 条上限（微信多选「最多支持选择100条消息」同构）：第 101 条拒勾、全选到 100 条为止
  ok("ms.cap", src.indexOf("const MULTI_MAX = 100;") >= 0 && src.indexOf("if (!m.selected && this.data.selCount >= MULTI_MAX) {") >= 0 && src.indexOf('wx.showToast({ title: "最多支持选择100条消息", icon: "none" }); // v1.667.0 微信多选 100 条上限同款提示') >= 0, "逐条勾第 101 条拒勾并 toast（已勾满上限不再触发触感，同微信），再点别的已勾条取消不受限；微信同款提示「最多支持选择100条消息」");
  ok("ms.cap-selall", src.indexOf("take = all.slice(-MULTI_MAX); // 上限内取窗口最新 100 条") >= 0 && src.indexOf("allSel: !full && take.length === all.length") >= 0, "全选撞上限只勾窗口最新 100 条并 toast，allSel 保持 false（「全选」钮不换字，再点重试同款微信）；取消全选零上限窗内全清不受限");
  ok("ms.all-state", src.indexOf("allSel: false, // 窗内可选消息已全勾满") >= 0 && src.indexOf("selCount: this.data.selCount + (m.selected ? 1 : -1), allSel: full") >= 0 && src.indexOf('const selectable = merged.filter((m) => m.role !== "pat");') >= 0, "「全选/取消全选」随态换字：data.allSel 只挂内存（同 selected 家族不落库），toggleSel 逐条勾恰好凑满整窗也换字，v1.630 账本回同步重装窗随真值回填（勾选按位保留可能恰好凑满，multiOpen 开着且字变了才 setData），enterMulti 进态复位");
  ok("ms.all-ui", wxml.indexOf('class="multi-all" bindtap="selAll"') >= 0 && wxml.indexOf('{{allSel ? "取消全选" : "全选"}}') >= 0 && wxss.indexOf(".multi-all {") >= 0, "多选底栏「全选/取消全选」钮（微信多选「全选」同构收窄落底栏同 v1.226 计数同栏口径），黑字同 multi-cancel 可点观感，收藏/删除零选灰链零动");
});

asyncTests.push(async function testMultiMerge() {
  // v1.451.0 多选→合并收藏（微信多选「合并转发」同构收窄）：微信多选后可把勾选条目合并转成
  // 一张「[聊天记录]」卡发往别处；项目内没有第二个会话可转，落点收窄成收藏夹——勾选条目按
  // 时间序合成一条卡，收藏夹点开浮层逐条回看。
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");

  ok("mu.text", src.indexOf("function recordTextOf(m) {") >= 0 && src.indexOf('if (m.videoPath) return "[视频]";') >= 0 && src.indexOf('if (m.song) return "";') >= 0 && /recordTextOf[\s\S]{0,600}return \(m\.content \|\| ""\)\.trim\(\);/.test(src) && src.indexOf('return (m.content || "").trim(); // 文件/名片/链接/位置都透传含名占位字（v1.564.0 保名口径）') >= 0, "recordTextOf 逐条文本：方括号占位同 previewOf 口径但不截 18 字（置顶条只求一行短摘要，记录卡点开要能读全文），图片行不占字有图走图，红包退役（v1.431.11）残骸已清不再出 [红包] 占位");
  const rtOf = src.slice(src.indexOf("function recordTextOf"), src.indexOf("function photoExtension")); // 锚域圈进 recordTextOf 函数体——previewOf 置顶条本就出裸占位，不在此钉管辖
  ok("mu.name", rtOf.indexOf('if (m.file)') < 0 && rtOf.indexOf('if (m.contact)') < 0 && rtOf.indexOf('文件/名片/链接/位置都透传含名占位字') >= 0, "合并卡文件/名片条保名（chat.js recordTextOf，v1.564.0，微信合并视图文件行/名片行都带名字 同构）：此前文件/名片显式分支剥成裸「[文件]」「[名片]」，合并卡里名字全丢（链接/位置一直透传含名，同函数内部不一致）——分支改透传 content，名字进合并卡、收藏页搜索（applyFilter 逐条 hay）也能搜到文件名；已存旧合并卡是落库快照不回填；previewOf 置顶条裸占位口径不动（置顶条只求短摘要同微信）");
  ok("mu.order", src.indexOf("multiMerge() {") >= 0 && src.indexOf('.filter((m) => m.selected && !m.recalled && !m.failed && m.role !== "pat")') >= 0 && src.indexOf(".sort((a, b) => a.ts - b.ts)") >= 0, "multiMerge 勾选条目按时间序进卡：撤回/失败/通话记录等灰字行不进（同单项收藏口径，灰字没有收藏价值）、ts 升序还原对话原貌");
  ok("mu.fail", src.indexOf('!m.recalled && !m.failed && m.role !== "pat"') >= 0, "多选合并收藏排除失败重试气泡（chat.js multiMerge picked 过滤补 !m.failed，v1.565.0）：toggleSel 只挡 pat，failed 气泡能被勾进卡——「呜……网络好像开小差了，点我重试」是临时界面态不是她的话，长按侧 onAiMsgLongPress 对 failed 本就早退，冻进永久收藏卡等于把重试按钮存档，同撤回灰字不进卡家族口径；全选皆失败 picked 空走既有「暂无可收藏内容」toast 兜底");
  ok("mu.copy", src.indexOf('files.root() + "/aigf_fav"') >= 0 && src.indexOf("fsm.copyFile({") >= 0 && src.indexOf("success: () => { job.it[job.field] = dest; if (!--left) finish(); }") >= 0 && src.indexOf("fail: () => { if (!--left) finish(); }") >= 0, "媒体逐份拷进 /aigf_fav（聊天图挂在 /aigf_chat 下清账本 cleanDir 会删，收藏媒体得独立存活），全部回调齐了才落库（finish 计数收口），拷不下来的那份留占位不让整卡空手而归");
  ok("mu.av", src.indexOf('if (m.imgPath) jobs.push({ src: m.imgPath, it, field: "imgPath" });') >= 0 && src.indexOf('else if (m.voicePath) { it.voiceSec = m.voiceSec || 1; jobs.push({ src: m.voicePath, it, field: "voicePath" }); }') >= 0 && src.indexOf('else if (m.videoPath) jobs.push({ src: m.videoPath, it, field: "videoPath" });') >= 0, "合并卡补收语音/视频本体（v1.558.0，微信多选合并转发点开语音可点播 同构）：imgJobs 泛化成 jobs {src,it,field}——图原链、语音带 voiceSec、视频带片，浮层才有得播（此前语音只剩转写字/[语音] 占位、视频只剩 [视频] 占位）；文件收窄不进（微信合并卡文件可点开，项目合并侧只收媒体家族，[文件] 占位如实记）");
  ok("mu.save", src.indexOf('content: "[聊天记录] 共" + items.length + "条消息"') >= 0 && src.indexOf("merged: items") >= 0 && src.indexOf("this.exitMulti();") >= 0 && src.indexOf('wx.showToast({ title: "已收藏", icon: "success" })') >= 0, "合成一条 fav 落收藏夹：content [聊天记录] 共N条消息、merged 数组收逐条 {role,text,imgPath,voicePath,videoPath,song,ts}（v1.558.0 语音/视频本体随卡收、v1.561.0 歌卡纯结构随卡收）、收藏成 exitMulti 收选择态（微信收藏完工具栏收起同款）");
  ok("mu.bar", wxml.indexOf('class="multi-fav {{selCount ? \'\' : \'off\'}}" bindtap="multiMerge"') >= 0 && wxml.indexOf(">收藏</view>") >= 0, "多选底栏加「收藏」（微信多选底部 合并转发/收藏/删除 三键同构收窄成 收藏/删除），零选灰 off 同删除键口径");
  ok("mu.wxss", wxss.indexOf(".multi-fav {") >= 0 && wxss.indexOf(".multi-fav.off {") >= 0 && wxss.indexOf("color: var(--wx-fg);") >= 0, "multi-fav 黑字同 multi-cancel（微信转发/收藏键黑字，删除才红字），零选同灰");

  const favjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.js", "utf-8");
  const favwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxml", "utf-8");
  const favwxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxss", "utf-8");
  ok("mu.keep", favjs.indexOf("if (x.imgPath) keep.add(x.imgPath);") >= 0 && favjs.indexOf("if (x.voicePath) keep.add(x.voicePath);") >= 0 && favjs.indexOf("if (x.videoPath) keep.add(x.videoPath);") >= 0 && favjs.indexOf("cleanDir(DIR, keep);") >= 0, "cleanDir keepSet 收聊天记录卡内媒体（图挂 merged[].imgPath、语音/视频本体 v1.558.0 起挂 merged[].voicePath/videoPath——都不在 f.imgPath 上，不收进来会被当孤儿误删，存储卫生的隐形坑家族）");
  ok("mu.page", favjs.indexOf("openMerge(e) {") >= 0 && favjs.indexOf("if (!target || !target.merged) return;") >= 0 && favjs.indexOf("const merged = !!target.merged;") >= 0 && favjs.indexOf('const menu = onlyDelete ? ["删除"] : ["再发一次"];') >= 0 && favjs.indexOf("previewMergeImg") >= 0 && favjs.indexOf("wx.previewMedia({ urls: urls.map((u) => ({ url: u })), current: Math.max(urls.indexOf(this.data.mergeItems[index].imgPath), 0) })") >= 0, "收藏页接线：点 merged 卡 openMerge 进浮层（非卡点开无效），长按菜单整卡只出删除（整卡重发会原样灌回一遍对话没有价值；v1.454.0 收窄扩到她发文件无本体卡），卡内图 previewMergeImg 全屏预览（urls 收本卡全部图 current 指当前，v1.547.0 现代 viewer 同聊天页照片墙）");
  ok("fm.av", favwxml.indexOf('class="merge-voice {{playingMerge === index ? \'on\' : \'\'}}"') >= 0 && favwxml.indexOf('catchtap="playMergeVoice"') >= 0 && favwxml.indexOf('<video wx:if="{{item.videoPath}}" class="merge-video"') >= 0 && favjs.indexOf("playMergeVoice(e) {") >= 0 && favjs.indexOf("this.data.playingMerge === index") >= 0 && favjs.indexOf("this.stopAudio(); // 收浮层连音收") >= 0 && favwxss.indexOf(".merge-voice.on .fv-sec {") >= 0, "合并卡浮层语音/视频回放（v1.558.0，微信合并转发卡语音可点播 同构）：浮层语音条 catchtap 即播再点即停（playMergeVoice 与 playFavVoice 共用音频单例，onEnded/onError 双侧清态），视频内联 video 同列表侧 fav-video 口径；进浮层 openMerge 先收列表侧播放防一条链双态，收浮层 closeMerge stopAudio 连音收（微信离开合并卡声音即停同款）");

  ok("mu.song", src.indexOf('if (m.song) return "";') >= 0 && src.indexOf('else if (m.song) it.song = { title: m.song.title, artist: m.song.artist };') >= 0, "合并卡补收歌曲卡（v1.561.0，微信合并聊天记录音乐卡实卡渲染 同构）：recordTextOf 歌卡不占字（「[歌曲] x」是占位文本，卡面自带歌名，同图行不占字口径），it.song 纯结构挂 title/artist（同单条收藏 v1.456.0 口径）无文件不用拷贝——此前两侧歌卡全降级成「[歌曲] 歌名」文本行，歌卡本身在合并卡里没了");
  ok("fm.song", favjs.indexOf("song: x.song || null") >= 0 && favwxml.indexOf('wx:if="{{item.song}}" class="merge-song"') >= 0 && favwxml.indexOf('class="ms-cover">♪</view>') >= 0 && favwxss.indexOf(".merge-song {") >= 0 && favwxss.indexOf(".ms-cover {") >= 0, "合并卡浮层歌卡渲染（v1.561.0，微信合并聊天记录音乐卡 同构）：openMerge 透传 song（x.song || null 旧卡兼容旧收藏照开），浮层 ♪ 封面块+歌名/歌手灰字（列表侧 fav-sg/sc-cover 同款色板浮层行内小一号），歌卡无音频本体不播不跳（浮层内没有播放去处，静卡同微信豁免口径）");
  ok("mu.fwxml", favwxml.indexOf("class=\"cell {{item.merged ? 'merge' : ''}}\"") >= 0 && favwxml.indexOf('class="merge-mask" bindtap="closeMerge"') >= 0 && favwxml.indexOf("merge-bubble {{item.role === 'user' ? 'me' : ''}}") >= 0 && favwxml.indexOf('wx:if="{{item.text}}"') >= 0 && favwxml.indexOf('catchtap="previewMergeImg"') >= 0, "收藏页 wxml：merged 卡可点+「点开查看 ›」链色提示，浮层 role 左右分侧同聊天页（她左他右），纯图行空气泡不渲染（text 有值才出泡），卡内图 catchtap 阻冒泡防点图收浮层");
  ok("mu.fwxss", favwxss.indexOf(".merge-panel") >= 0 && favwxss.indexOf(".merge-bubble.me {") >= 0 && favwxss.indexOf("background: var(--wx-brand);") >= 0 && favwxss.indexOf(".merge-img {") >= 0, "收藏页 wxss：merge-* 全套落位（白卡浮层/他侧品牌绿泡同聊天页 token/图块 aspectFit），卡描边区分普通收藏");
});

asyncTests.push(async function testFavImg() {
  const favjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.js", "utf-8");
  const favwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxml", "utf-8");
  ok("fi.wxml", favwxml.indexOf('class="fav-img" src="{{item.imgPath}}" mode="aspectFill" catchtap="onFavImg"') >= 0 && favwxml.indexOf('catchtap="onFavImg" data-index="{{index}}"') >= 0, "收藏页单条图 catchtap 进大图（v1.557.0，微信收藏页点图片进大图 同构）：catchtap 拦冒泡——不拦会冒泡到 cell 的 openMerge 再被 merged 守卫空 return（点图零响应的断形根因），也防误触 cell 长按菜单");
  ok("fi.js", favjs.indexOf("onFavImg(e) {") >= 0 && favjs.indexOf("if (!target || !target.imgPath) return;") >= 0 && favjs.indexOf("wx.previewMedia({ urls: [target.imgPath], current: 0 })") >= 0, "单图预览链（favorites.js onFavImg）：守卫后 wx.previewMedia 只看本张——单条收藏只有一张图，urls 收全部没有意义（merged 卡内多图才走 previewMergeImg 收全卡连贯翻）；现代 viewer 同链（v1.547.0 previewMergeImg 同款，自带 N/N 计数）");
});

asyncTests.push(async function testFavFile() {
  const favjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.js", "utf-8");
  const favwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxml", "utf-8");
  const favwxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxss", "utf-8");
  ok("fp.wxml", favwxml.indexOf('class="fav-file" catchtap="openFavFile" data-index="{{index}}"') >= 0 && favwxml.indexOf('wx:if="{{fileOpen}}" class="merge-mask" bindtap="closeFavFile"') >= 0 && favwxml.indexOf('wx:if="{{fileOpen}}" class="lk-panel"') >= 0 && favwxml.indexOf("收藏于 {{fileCur.time}}") >= 0, "收藏页文件条点开（v1.562.0，微信收藏页点文件条进详情 同构收窄）：fav-file catchtap 拦冒泡——不拦会冒泡到 cell 的 openMerge 再被 merged 守卫空 return（点条零响应，v1.557.0 fav-img 同病根因），浮层走 merge-mask+lk-panel 豁免家族（同链接/名片的浮层替代手法）");
  ok("fp.js", favjs.indexOf("openFavFile(e) {") >= 0 && favjs.indexOf("if (!target || !target.file) return;") >= 0 && favjs.indexOf("closeFavFile() {") >= 0 && favjs.indexOf("fileCur: { name: target.file.name, kind: target.file.kind, sizeKB: target.file.sizeKB, time: target.when }") >= 0, "文件预览链（favorites.js openFavFile）：守卫后浮层只读收藏记录元信息（名字/kind/大小/收藏于）——本体被清（deadFile）也照开，不读文件；不真开文档（个人小程序 openDocument 要真文件，聊天页 v1.409.0 同款豁免）");
  ok("fp.wxss", favwxss.indexOf(".ffp-head {") >= 0 && favwxss.indexOf(".ffp-close {") >= 0, "文件浮层样式（favorites.wxss）：lk-panel 家族居中窄卡，字标行复用列表侧 ff-badge 色板（pdf红/docx蓝/xlsx绿/other 灰），关闭灰字同 nt-cancel");
});

asyncTests.push(async function testFavVoice() {
  const chatjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const favjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.js", "utf-8");
  const favwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxml", "utf-8");
  const favwxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxss", "utf-8");
  ok("fw.fav", chatjs.indexOf("voicePath: \"\", voiceSec: 0") >= 0 && chatjs.indexOf("if (m.voicePath) {") >= 0 && chatjs.indexOf("const dest = DIR + \"/f\" + Date.now() + \".mp3\";") >= 0 && chatjs.indexOf("success: () => { fav.voicePath = dest; done(); },") >= 0 && chatjs.indexOf("fail: done") >= 0, "收藏语音落库（chat.js favoriteMsg）：语音分支把音拷进 /aigf_fav/f{ts}.mp3，voiceSec 同 messageComposer.voice 口径（>=1 整秒），拷不下来仍收藏转写字不让收藏空手而归（同图口径）");
  ok("fw.menu", chatjs.indexOf("items = m.content && m.content !== \"[语音]\" ? [\"复制\", \"收藏\"] : [\"收藏\"];") >= 0, "我的语音长按菜单：带转写出「复制+收藏」，占位无字只出「收藏」——此前我的语音连收藏入口都没有");
  ok("fw.wire", chatjs.indexOf("if (fav.voicePath) {") >= 0 && chatjs.indexOf("const dest = VOICE_DIR + \"/v\" + Date.now() + \".mp3\";") >= 0 && chatjs.indexOf("success: () => this.pushVoice(dest, (fav.voiceSec || 1) * 1000, fav.content),") >= 0, "收藏语音再发一次（chat.js consumeFavResend）：音拷回 /aigf_voice 回归聊天文件生命周期再走 pushVoice 常规链，转写随语走；v1.574.0 改锚：旧版 fav.content || \"[语音]\" 把占位字面当第三参喂进结算——占位补全收进 pushVoice，调用方只传真转写（vo.settle-text 同口径）");
  ok("fw.page", favjs.indexOf("playFavVoice(e) {") >= 0 && favjs.indexOf("if (this.data.playingFav === index) {") >= 0 && favjs.indexOf("this.audio = wx.createInnerAudioContext();") >= 0 && favjs.indexOf("if (f.voicePath) keep.add(f.voicePath);") >= 0 && favjs.indexOf("voicePath: target.voicePath || \"\",") >= 0, "收藏页语音条（favorites.js）：点条即播再点即停，InnerAudioContext 惰性单例播完/出错收态；onShow 存储卫生 keepSet 收 voicePath 防孤儿误删，resend 交接 voicePath/voiceSec/转写");
  ok("fw.wxml", favwxml.indexOf("class=\"fav-voice {{playingFav === index ? 'on' : ''}}\"") >= 0 && favwxml.indexOf('catchtap="playFavVoice"') >= 0 && favwxml.indexOf("fv-bar") >= 0 && favwxml.indexOf("{{item.voiceSec}}″") >= 0, "收藏页 wxml：语音条 catchtap 阻冒泡（防触发长按菜单/点卡），条+秒数同聊天页语音泡形态，播放态 on 类点亮");
  ok("fw.wxss", favwxss.indexOf(".fav-voice {") >= 0 && favwxss.indexOf(".fav-voice.on .fv-bar") >= 0 && favwxss.indexOf("background: var(--wx-brand);") >= 0, "收藏页 wxss：语音条样式落位，播放态波形转品牌绿同聊天页播放中口径");
});

asyncTests.push(async function testFavVideo() {
  const chatjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const chatwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const favjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.js", "utf-8");
  const favwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxml", "utf-8");
  const favwxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxss", "utf-8");
  ok("fq.fav", chatjs.indexOf("videoPath: \"\", voicePath: \"\"") >= 0 && chatjs.indexOf("if (m.videoPath) {\n      // 视频分支（v1.453.0）") >= 0 && chatjs.indexOf("const dest = DIR + \"/f\" + Date.now() + \".mp4\";") >= 0 && chatjs.indexOf("success: () => { fav.videoPath = dest; done(); },") >= 0, "收藏视频落库（chat.js favoriteMsg）：视频分支把片拷进 /aigf_fav/f{ts}.mp4，分支序同长按菜单链（video→voice→img），拷不下来仍收藏占位字不让收藏空手而归（同图/语音口径）");
  ok("fq.menu", chatjs.indexOf('items = ["收藏", "保存视频", "静音播放"];\n    } else if (m.voicePath) {') >= 0, "我的视频长按菜单：[视频] 占位无字可复制，出「收藏」——此前我的视频连收藏入口都没有；v1.462.0 起同插「保存视频」（sv.* 同域，微信长按视频→保存视频）；v1.464.0 起再插「静音播放」（mv.* 同域，微信长按视频→静音播放）");
  ok("sv.menu", chatjs.indexOf('items = ["收藏", "保存视频", "静音播放"];\n    } else if (m.voicePath) {') >= 0 && chatjs.indexOf(': m.videoPath && !m.recalled ? ["收藏", "保存视频", "静音播放"]\n      : isCardMsg(m) ? ["收藏"] // 卡牌菜单收窄（v1.563.0）：占位复制无意义（v1.462.0 视频同款先例），微信长按文件/链接/名片/位置/歌曲也无复制项\n      : isPureEmoji(m.content) ? ["收藏"] : ["复制", "收藏"];') >= 0, "双视频菜单（chat.js）：我的视频菜单+她的视频菜单各插「保存视频」项（她的视频收窄成收藏+保存——[视频] 占位复制无意义同纯图收窄口径），两条分发链各接 saveChatVideo（分发按 pick 字符串不按下标）；v1.464.0 起双菜单再各插「静音播放」；v1.509.0 她侧默认分支纯表情只收藏；v1.563.0 起视频分支后插卡牌收窄分支（cm.* 同域）");
  ok("cm.helper", chatjs.indexOf("function isCardMsg(m) {\n  return !!(m && (m.file || m.link || m.contact || m.location || m.song));\n}") >= 0, "卡牌判定（chat.js isCardMsg，v1.563.0）：文件/链接/名片/位置/歌曲五卡 content 是方括号占位字（\"[文件] 名字\"）不是正文——判定挂 recordTextOf 同层模块函数，两侧长按菜单与朗读守卫共用一把尺");
  ok("cm.menu", chatjs.indexOf(': isCardMsg(m) ? ["收藏"] // 卡牌菜单收窄（v1.563.0）') >= 0 && chatjs.indexOf('} else if (isCardMsg(m)) {') >= 0 && chatjs.split('items = ["收藏"];').length - 1 === 3, "卡牌菜单收窄（chat.js，v1.563.0，微信长按文件/链接/名片/位置/歌曲无复制 同构）：两侧菜单各插卡牌分支只留「收藏」——此前五卡落默认分支出「复制」，复制到的是占位字（v1.462.0 [视频] 占位复制无意义同款先例，家族补齐）；引用/搜一搜/置顶/提醒等家族项不动；v1.567.0 我侧收窄计随表情分支 2→3（st.menu 同域）");
  ok("cm.tts", chatjs.indexOf('if (!m.voicePath && !m.videoPath && !isCardMsg(m) && !m.sticker) items.push("朗读");') >= 0, "朗读守卫收窄（chat.js，v1.563.0）：卡牌占位不出朗读——TTS 念出来全是「文件」标签不是她的话，语音条原有 !voicePath 守卫同列；v1.567.0 守卫再补 !m.sticker（表情卡 [表情] 占位同理，st.menu 同域）；v1.575.0 再补 !m.videoPath（[视频] 占位不可念，rd.video 同域）");
  ok("sv.save", chatjs.indexOf("wx.saveVideoToPhotosAlbum({") >= 0 && chatjs.indexOf("filePath: m.videoPath,") >= 0 && chatjs.indexOf('title: "保存视频"') >= 0 && chatjs.indexOf('content: "需要相册权限才能保存，去设置里打开「添加到相册」权限"') >= 0 && chatjs.indexOf("if (r.confirm) wx.openSetting();") >= 0, "保存链（chat.js saveChatVideo）：wx.saveVideoToPhotosAlbum 直存相册，成功 toast「已保存」，deny 弹窗引导 openSetting——授权口径同 saveChatPhoto（图/视频同一条相册权限家族）");
  ok("mv.menu", chatjs.split('pick === "静音播放"').length - 1 === 2 && chatjs.split("this.mutePlayVideo(m)").length - 1 === 2, "双视频菜单分发（chat.js）：我的/她的长按菜单各接一处「静音播放」→mutePlayVideo（分发按 pick 字符串不按下标，插位不挪既有位次——保存视频之后提取文字之前，微信长按视频同款邻居）");
  ok("mv.play", chatjs.indexOf("muteVideoId: \"\", // 长按视频→静音播放（v1.464.0，微信同构）：命中的消息 id，播完/暂停即收") >= 0 && chatjs.indexOf("mutePlayVideo(m) {\n    this.setData({ muteVideoId: m.id });") >= 0 && chatwxml.indexOf('muted="{{item.msg.id === muteVideoId}}"') >= 0 && chatwxml.indexOf('autoplay="{{item.msg.id === muteVideoId}}"') >= 0, "静音播放链（chat.js+chat.wxml）：菜单命中把消息 id 落 muteVideoId，气泡内 video 组件 muted+autoplay 按命中绑定——点菜单即静音自动播这一条，零浮层（微信长按视频→静音播放同款直接开播）");
  ok("mv.clear", chatwxml.indexOf('bindended="onVideoMuteDone"') >= 0 && chatwxml.indexOf('bindpause="onVideoMuteDone"') >= 0 && chatjs.indexOf('onVideoMuteDone() {\n    this.setData({ muteVideoId: "" });') >= 0, "静音标志收口（chat.wxml+chat.js）：ended/pause 都收 muteVideoId——播完自然收；中途点暂停即出声口径（下一次播放回正常有声），页面同一时刻只有一条在静音播");
  ok("fq.wire", chatjs.indexOf("if (fav.videoPath) {\n      const dest = VIDEO_DIR + \"/v\" + Date.now() + \".mp4\";") >= 0 && chatjs.indexOf("success: () => this.sendFavVideo(dest),") >= 0 && chatjs.indexOf('kind: "video", path, content: "[视频]"') >= 0 && chatjs.indexOf("this.mood = chatFlow.photoShare().mood; // 给她看视频=分享（sendPhoto 相册分流同款）") >= 0 && chatjs.indexOf("absenceSettledAt: this._absenceSettledAt, text: userMsg.content });") < 0, "收藏视频再发一次（chat.js consumeFavResend）：片拷回 /aigf_video 回归聊天文件生命周期走 sendFavVideo 常规链（userMedia kind:video 同 ⊕ 相册口径），结算同 ⊕ 相册分流 photoShare 直落（v1.573.0 改锚：旧版「不传 mode 防 photoShare 错结算」与 sendPhoto 视频分流实况自相矛盾——同动作两通道且「[视频]」占位喂 onUserText 话题引擎，v1.572.0 表情收藏再发同口径家族）；无 mode 老通道的 applyUserTurn 行退场");
  ok("fq.page", favjs.indexOf("videoPath: f.videoPath || \"\",") >= 0 && favjs.indexOf("if (f.videoPath) keep.add(f.videoPath);") >= 0 && favjs.indexOf("videoPath: target.videoPath || \"\",") >= 0, "收藏页接线（favorites.js）：refresh 映射 videoPath，onShow 存储卫生 keepSet 收 videoPath 防孤儿误删（同 v1.452.0 voicePath/merged 图的隐形坑），resend 交接 videoPath");
  ok("fq.wxml", favwxml.indexOf('<video wx:if="{{item.videoPath}}" class="fav-video"') >= 0 && favwxml.indexOf("controls object-fit=\"contain\"") >= 0, "收藏页 wxml：视频条原生 video 直接回放（聊天页气泡视频同款口径，controls 自带拖动），语音条后文字前");
  ok("fq.wxss", favwxss.indexOf(".fav-video {") >= 0 && favwxss.indexOf("background: #000;") >= 0, "收藏页 wxss：视频条 16:9 视野（320×180rpx 比 240 方图贴视频形态），黑底圆角同图块");
});

asyncTests.push(async function testFavFile() {
  const chatjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const favjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.js", "utf-8");
  const favwxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxml", "utf-8");
  const favwxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxss", "utf-8");
  ok("ff.fav", chatjs.indexOf("file: null, link: null, contact: null, location: null, song: null, role: m.role") >= 0 && chatjs.indexOf("if (m.file) {\n      // 文件分支（v1.454.0）") >= 0 && chatjs.indexOf('const ext = /\\.([a-z0-9]+)$/i.exec(m.file.name);') >= 0 && chatjs.indexOf("success: () => { fav.file.path = dest; done(); },") >= 0 && chatjs.indexOf("if (!m.file.path) { done(); return; }") >= 0, "收藏文件落库（chat.js favoriteMsg）：file {name,kind,sizeKB,path} 落收藏记录，我发的本体拷进 /aigf_fav（后缀从名字取同 ⊕ 正则），她发的卡无本体只落名字角标（v1.409.0 同构收窄）；拷不下来仍收藏名字卡（v1.455.0 起同对象落 link: null，链接条 fk.fav；v1.456.0 起再落 contact/location/song: null，卡三形态 fc.fav）");
  ok("ff.wire", chatjs.indexOf("if (fav.file && fav.file.path) {") >= 0 && chatjs.indexOf("const dest = MYFILE_DIR + \"/c\" + Date.now()") >= 0 && chatjs.indexOf("success: () => this.sendFavFile(dest, fav.file),") >= 0 && chatjs.indexOf("this.requestAi(aligned, myfile.note(file.name, file.sizeKB));") >= 0, "收藏文件再发一次（chat.js consumeFavResend）：本体拷回 /aigf_file 走 sendFavFile 常规链（userFile 落账 + myfile.note 轻锚同 ⊕ 发文件口径），她的卡无本体长按已收窄成只删除到不了这里");
  ok("ff.page", favjs.indexOf("file: f.file || null,") >= 0 && favjs.indexOf("if (f.file && f.file.path) keep.add(f.file.path);") >= 0 && favjs.indexOf("const deadFile = !!(target.file && !target.file.path);") >= 0 && favjs.indexOf("file: target.file || null") >= 0, "收藏页接线（favorites.js）：refresh 映射 file 且 content 排除文件占位（文件名走文件条同语音占位不冒充文字口径），onShow 存储卫生 keepSet 收 file.path 防孤儿误删，resend 交接 file，长按菜单她发文件（无本体）收窄成只删除");
  ok("ff.wxml", favwxml.indexOf('class="ff-badge {{item.file.kind}}"') >= 0 && favwxml.indexOf('item.file.kind === "other" ? "文" : item.file.kind.toUpperCase()') >= 0 && favwxml.indexOf("{{item.file.name}}") >= 0 && favwxml.indexOf("{{item.file.sizeKB}}KB") >= 0, "收藏页 wxml：文件条聊天页文件卡同款形态——kind 色块字标（other 降级「文」）+名字+大小灰字");
  ok("ff.wxss", favwxss.indexOf(".fav-file {") >= 0 && favwxss.indexOf(".ff-badge.pdf") >= 0 && favwxss.indexOf(".ff-badge.docx") >= 0 && favwxss.indexOf(".ff-badge.xlsx") >= 0, "收藏页 wxss：文件条样式落位，pdf红/docx蓝/xlsx绿三色角标同聊天页她发文件色板，未识别灰底");
  ok("fk.fav", chatjs.indexOf("file: null, link: null, contact: null, location: null, song: null, role: m.role") >= 0 && chatjs.indexOf("if (m.link) {") >= 0 && chatjs.indexOf("fav.link = { title: m.link.title, from: m.link.from };") >= 0, "收藏链接落库（chat.js favoriteMsg，v1.455.0 微信长按链接→收藏同构）：link {title,from} 纯结构落收藏记录，无本体可拷（v1.416.0 链接卡本就无 url，个人小程序不能跳外链），content 保留「[链接] 标题」给搜索/置顶，分支挂 img 前同 video→file→voice 分支序心智（v1.456.0 起同对象落 contact/location/song: null，fc.fav）");
  ok("fk.page", favjs.indexOf("link: f.link || null,") >= 0 && favjs.indexOf('f.content === "[语音]" || f.file || f.link || f.contact || f.location || f.song ? "" : f.content') >= 0 && favjs.indexOf("const onlyDelete = merged || deadFile || !!target.link || !!target.contact || !!target.location || !!target.song;") >= 0 && favjs.indexOf("openFavLink(e)") >= 0 && favjs.indexOf("linkOpen: true,") >= 0, "收藏页接线（favorites.js）：refresh 映射 link 且 content 排除链接占位（标题走链接条同文件名走文件条口径），长按菜单链接条只出删除（再发无处可发），点条 openFavLink 开浮层（标题+来源+时间+豁免灰字，聊天页链接卡浮层同构；v1.456.0 content 排除与 onlyDelete 再收名片/位置/歌卡，fc.page/fr.sheet）");
  ok("fk.wxml", favwxml.indexOf('wx:if="{{item.link}}" class="fav-link"') >= 0 && favwxml.indexOf('catchtap="openFavLink"') >= 0 && favwxml.indexOf("{{item.link.title}}") >= 0 && favwxml.indexOf("{{item.link.from}}") >= 0 && favwxml.indexOf('wx:if="{{linkOpen}}" class="lk-panel"') >= 0 && favwxml.indexOf("收藏副本 · 小程序暂不支持打开外部链接") >= 0, "收藏页 wxml：链接条聊天页链接卡同款形态（标题两行截断+底部来源灰字+绿底 ✎ 角标），catchtap 阻冒泡防触发外层 openMerge，点开浮层豁免说明写死在灰字（个人小程序不能跳外链同聊天页 v1.416.0 收窄）");
  ok("fk.wxss", favwxss.indexOf(".fav-link {") >= 0 && favwxss.indexOf(".fl-title {") >= 0 && favwxss.indexOf(".fl-thumb {") >= 0 && favwxss.indexOf(".lk-panel {") >= 0 && favwxss.indexOf(".lk-note {") >= 0, "收藏页 wxss：链接条+浮层样式落位，标题两行截断同聊天页 link-card 口径，绿底 ✎ 角标同位同色，浮层窄卡居中复用 merge-mask 遮罩");
  ok("fc.fav", chatjs.indexOf("file: null, link: null, contact: null, location: null, song: null, role: m.role") >= 0 && chatjs.indexOf("fav.contact = { name: m.contact.name, role: m.contact.role, line: m.contact.line };") >= 0 && chatjs.indexOf("fav.location = { name: m.location.name, address: m.location.address };") >= 0 && chatjs.indexOf("fav.song = { title: m.song.title, artist: m.song.artist };") >= 0, "收藏卡三形态落库（chat.js favoriteMsg，v1.456.0 微信长按名片/位置/歌曲→收藏同构，一版收三个纯结构卡）：contact {name,role,line} / location {name,address} / song {title,artist} 各纯结构落收藏记录（v1.326.0 名片卡/v1.322.0 位置卡/v1.270.0 歌卡本就纯展示无外跳能力），content 保留占位字给搜索/置顶，分支续 link 后同分支序心智");
  ok("fc.page", favjs.indexOf("contact: f.contact || null,") >= 0 && favjs.indexOf("location: f.location || null,") >= 0 && favjs.indexOf("song: f.song || null,") >= 0 && favjs.indexOf("openFavContact(e)") >= 0 && favjs.indexOf("contactOpen: true,") >= 0 && favjs.indexOf("contactCur: { name: target.contact.name, role: target.contact.role, line: target.contact.line, time: target.when }") >= 0, "收藏页接线（favorites.js）：refresh 映射三字段（content 排除与 onlyDelete 已随 fk.page/fr.sheet 升级），点名片条 openFavContact 开浮层显名字+角色+她的那句导语（导语只在这浮层能看到，同 link 浮层豁免收窄手法），位置/歌卡纯展示不可点同聊天页口径");
  ok("fc.wxml", favwxml.indexOf('wx:if="{{item.contact}}" class="fav-ct"') >= 0 && favwxml.indexOf("{{item.contact.name[0]}}") >= 0 && favwxml.indexOf('wx:if="{{item.location}}" class="fav-loc"') >= 0 && favwxml.indexOf('wx:if="{{item.song}}" class="fav-sg"') >= 0 && favwxml.indexOf('wx:if="{{contactOpen}}" class="lk-panel"') >= 0, "收藏页 wxml：名片条聊天页名片卡同款形态（首字头像块+名字/角色+「名片」徽标，catchtap 阻冒泡）+位置条（名字+地址灰字）+歌卡条（♪封面块+歌名/歌手+「音乐」徽标），名片浮层复用 lk-panel+cc-line 导语块");
  ok("fc.wxss", favwxss.indexOf(".fav-ct {") >= 0 && favwxss.indexOf(".fc-ava {") >= 0 && favwxss.indexOf(".fav-loc {") >= 0 && favwxss.indexOf(".fav-sg {") >= 0 && favwxss.indexOf(".sc-cover {") >= 0 && favwxss.indexOf(".cc-line {") >= 0, "收藏页 wxss：三条卡样式落位同聊天页色板——名片首字块青绿 #4c9e8f、歌卡 ♪ 块灰蓝 #6b7f8f、位置名字链接蓝，浮层导语块 ct-line 同款灰底");
  ok("fs.fav", favjs.indexOf("orig: i,") >= 0 && favjs.indexOf("this._full = items;") >= 0 && favjs.indexOf("applyFilter()") >= 0 && favjs.indexOf("onSearchInput(e)") >= 0 && favjs.indexOf("this.removeItem(target.orig, snap)") >= 0, "收藏搜索（favorites.js，v1.457.0 微信收藏页搜索框同构）：refresh 全量出条目存 _full 再 applyFilter，onSearchInput 输入即时过滤（小写包含命中任一可搜字段即留：文字/署名/链接标题与来源/文件名/名片名与角色与导语/位置名与地址/歌名与歌手/聊天记录卡逐条文本），过滤只动展示数组收藏账本不动；条目带 orig 指回收藏数组真实下标，删除按 orig+身份快照定位不错位（v1.639.0 对位）");
  ok("fs.wxml", favwxml.indexOf('class="fav-search"') >= 0 && favwxml.indexOf('bindinput="onSearchInput"') >= 0 && favwxml.indexOf('placeholder="搜索"') >= 0, "收藏页 wxml：顶部灰底圆角搜索胶囊同微信收藏页搜索框，confirm-type=search");
  ok("fs.wxss", favwxss.indexOf(".fav-search {") >= 0 && favwxss.indexOf(".fs-input {") >= 0 && favwxss.indexOf(".fs-ph {") >= 0, "收藏页 wxss：搜索胶囊样式落位（64rpx 高圆角灰底，placeholder 弱字色）");
});

asyncTests.push(async function testUserContactSend() {
  // v1.458.0 我侧发名片（微信 ⊕→名片→通讯录选人 同构）：她能引荐他的人物志朋友，他也能把她
  // 的人物志朋友推荐给她——同一份 friends 卷宗双向用。composer 出形状、聊天页出浮层与发送链
  const composeSrc = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");
  ok("uc.compose", composeSrc.indexOf("function userContact(options)") >= 0 && composeSrc.indexOf('contact: { name, role: String(o.role || ""), line: "" }') >= 0 && composeSrc.indexOf('content: "[名片] " + name') >= 0 && composeSrc.indexOf("userContact,") >= 0, "消息构造（messageComposer.js userContact）：contact {name, role, line: \"\"} 纯结构落他侧名片消息——微信推荐名片卡上只有名字和头衔，没有长导语（导语是引荐人随卡配的聊天文字），line 恒空点卡浮层 wx:if 守空自然豁免；content 保留「[名片] 名字」占位给文字层/预览/搜索");
  const chatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("uc.plus", chatSrc.indexOf("onPlusContact() {") >= 0 && chatSrc.indexOf("contactPickOpen: true, contactList: contactBook.CONTACTS") >= 0, "⊕ 名片格接线（chat.js onPlusContact）：dismissPlus 收 ⊕ 面板后开名片选择浮层，数据源就是 utils/contact.js 的 CONTACTS 五人（她引荐谁、我推荐谁同一份 friends 卷宗）；streaming 与无密钥守卫同 onPlusFile 家族");
  ok("uc.send", chatSrc.indexOf("messageComposer.userContact({") >= 0 && chatSrc.indexOf('requestAi(aligned, "【他给你推荐了" + c.name + "的名片】') >= 0 && chatSrc.indexOf("closeContactPick() {") >= 0, "点选即发（chat.js pickContact）：userContact 落账 role:\"user\" 带 contact 进 LLM 历史（他真实推荐过的人要被记住），本轮 sysExtra 注入她能接住的轻锚（名片上只有名字和身份，line 是她的口吻导语不给模型）；点遮罩 closeContactPick 零落库（微信选人页取消同款零打扰）");
  const chatWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("uc.wxml", chatWxml.indexOf('bindtap="onPlusContact"') >= 0 && chatWxml.indexOf('wx:if="{{contactPickOpen}}"') >= 0 && chatWxml.indexOf('bindtap="pickContact"') >= 0 && chatWxml.indexOf('bindtap="closeContactPick"') >= 0, "⊕ 名片格 + 选择浮层（chat.wxml）：plus-cell 名片格挂 onPlusContact；浮层同 plus-mask/plus-panel 家族，人物志五人列表点选即发（data-index 定位），点遮罩取消");
  const chatWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("uc.wxss", chatWxss.indexOf(".plus-icon-contact {") >= 0 && chatWxss.indexOf(".contact-panel {") >= 0 && chatWxss.indexOf(".ctpick-ava {") >= 0, "浮层样式（chat.wxss）：plus-icon-contact 同 plus-icon-file 纯 css 块家族（名片卡上人形，头圆+肩弧）；contact-panel 首字圆头像（同聊天名片卡 ct-ava 青绿）+ 名字/身份两行，微信通讯录选人同构");
});

asyncTests.push(async function testUserSongSend() {
  // v1.459.0 我侧发歌（微信 ⊕→音乐→选歌 同构）：她能分享她的单曲循环（v1.270.0 她→他），
  // 他也能把音乐分享给她——同一份人物志歌单双向用，同名片 v1.458.0 双向口径整链复刻
  const composeSrc = require("fs").readFileSync(__dirname + "/../miniprogram/application/messageComposer.js", "utf-8");
  ok("us.compose", composeSrc.indexOf("function userSong(options)") >= 0 && composeSrc.indexOf("song: { title, artist: String(o.artist || \"\") }") >= 0 && composeSrc.indexOf('content: "[歌曲] " + title') >= 0 && composeSrc.indexOf("userSong,") >= 0, "消息构造（messageComposer.js userSong）：song {title, artist} 纯结构落他侧歌卡——微信音乐分享卡上只有歌名和歌手，推荐语（song.js why）是发的人随卡配的聊天文字不给模型（同 userContact line 恒空口径）；content 保留「[歌曲] 标题」占位给文字层/预览/搜索");
  const chatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("us.plus", chatSrc.indexOf("onPlusMusic() {") >= 0 && chatSrc.indexOf("musicPickOpen: true, songList: songBook.SONGS") >= 0 && chatSrc.indexOf('require("../../utils/song")') >= 0, "⊕ 音乐格接线（chat.js onPlusMusic）：dismissPlus 收 ⊕ 面板后开音乐选择浮层，数据源就是 utils/song.js 的 SONGS 四首（她分享什么、我分享什么同一份人物志歌单）；streaming 与无密钥守卫同 onPlusContact 家族");
  ok("us.send", chatSrc.indexOf("messageComposer.userSong({") >= 0 && chatSrc.indexOf('requestAi(aligned, "【他给你分享了一首歌】" + s.title') >= 0 && chatSrc.indexOf("closeMusicPick() {") >= 0, "点选即发（chat.js pickSong）：userSong 落账 role:\"user\" 带 song 进 LLM 历史（他真实分享过的歌要被记住），本轮 sysExtra 注入她能接住的轻锚（音乐分享卡上只有歌名和歌手，why 是她的口吻循环理由不给模型）；点遮罩 closeMusicPick 零落库（微信选歌页取消同款零打扰）");
  const chatWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("us.wxml", chatWxml.indexOf('bindtap="onPlusMusic"') >= 0 && chatWxml.indexOf('wx:if="{{musicPickOpen}}"') >= 0 && chatWxml.indexOf('bindtap="pickSong"') >= 0 && chatWxml.indexOf('bindtap="closeMusicPick"') >= 0, "⊕ 音乐格 + 选择浮层（chat.wxml）：plus-cell 音乐格挂 onPlusMusic；浮层同 contact 浮层骨架（复用 plus-mask/plus-panel/ctpick-* 家族），人物志歌单四首点选即发（data-index 定位），♪ 封面块，点遮罩取消");
  const chatWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("us.wxss", chatWxss.indexOf(".plus-icon-music {") >= 0 && chatWxss.indexOf(".music-ava {") >= 0 && chatWxss.indexOf("#6b7f8f") >= 0, "浮层样式（chat.wxss）：plus-icon-music 同纯 css 块家族（八分音符，竖杆微斜+左下圆头）；music-ava ♪ 封面块换她发歌卡 sg-cover 灰蓝色板（名片青绿是通讯录语义，音乐换音乐语义色），骨架复用 ctpick-* 零新增");
  ok("uc.render", chatWxml.indexOf("我推荐的名片（v1.475.0") >= 0 && chatWxml.indexOf('wx:if="{{item.msg.contact && !item.msg.recalled}}" class="ct-card"') >= 0 && chatWxml.indexOf('!item.msg.videoPath && !item.msg.file && !item.msg.contact && !item.msg.song && !item.msg.location') >= 0, "他侧名片卡渲染（chat.wxml，v1.475.0 微信 ⊕→名片 同构收尾）：v1.458.0 只落了结构没渲染卡气泡一直裸文字 [名片] 名——user 分支挂 ct-card（复用她侧 ct-ava/ct-main/ct-name/ct-role/ct-badge 全套样式零新增，line 恒空无 bindtap 纯展示）；content 文字层排除链补 !contact 防 [名片] 占位双份出（她侧 230 行链同款口径）");
  ok("us.render", chatWxml.indexOf("我分享的歌曲（v1.475.0") >= 0 && chatWxml.indexOf('wx:if="{{item.msg.song && !item.msg.recalled}}" class="sg-card"') >= 0 && chatWxml.indexOf("!item.msg.contact && !item.msg.song && !item.msg.location && !item.msg.type") >= 0, "他侧歌卡渲染（chat.wxml，v1.475.0 微信 ⊕→音乐 同构收尾）：v1.459.0 同款只落结构没渲染卡气泡一直裸文字 [歌曲] 标——user 分支挂 sg-card（复用她侧 sg-cover/sg-main/sg-title/sg-artist/sg-badge 全套，纯展示不可点她侧同款口径）；content 文字层排除链补 !song 防 [歌曲] 占位双份出");
});

asyncTests.push(async function testUserEditResend() {
  // v1.647.0 编辑我的消息并重答（ChatGPT 编辑消息重生成 同构，v1.185 重新生成/v1.239 继续生成同家族）：
  // 长按我的话→改文→保存并重答——她基于旧话的回复整段截掉重新生成
  const chatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("us.edit", chatSrc.indexOf("const uat = this.messages.findIndex((x) => x.id === id);") >= 0 && chatSrc.indexOf("!laterUser && !m.videoPath && !m.voicePath && !m.imgPath && !m.sticker && !m.type && !isCardMsg(m) && !isPureEmoji(m.content)") >= 0 && chatSrc.indexOf('else if (pick === "编辑") this.onEditUserMsg(m);') >= 0 && chatSrc.indexOf('editRole: "user", editTitle: "编辑我的消息"') >= 0, "菜单与面板（chat.js onUserMsgLongPress/onEditUserMsg）：编辑项只出在有字可改的纯文字条（视频/语音/图/表情/卡牌/骰子占位无字可改同 v1.509 收窄家族）且其后她已回复完（他已续话的旧话编辑重答落不回去，账本无稳定 id 同文多条三元定位会错位，v1.633 扫描方向同款约束）；editRole/editTitle 数据驱动半屏面板（v1.211 editOpen 家族复用，wxml 标题与按钮文案随角色切）");
  const chatWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("us.edit-wxml", chatWxml.indexOf("{{editTitle || '编辑她的回复'}}") >= 0 && chatWxml.indexOf("{{editRole === 'user' ? '保存并重答' : '保存'}}") >= 0, "面板动态（chat.wxml edit-panel）：标题 {{editTitle}}、按钮文案 user 角色切「保存并重答」——改话和重答一体提交（ChatGPT 同款），纯改字不重答会让对话历史与她的回复脱节不做");
  ok("us.edit-save", chatSrc.indexOf('if (this.data.editRole === "user") {\n      this.saveEditUser();') >= 0 && chatSrc.indexOf('if (x && x.role === "user" && x.content === origin.content && x.ts === origin.ts) { hit = i; break; }') >= 0 && chatSrc.indexOf("store.saveHistory(fresh.slice(0, hit + 1));") >= 0 && chatSrc.indexOf("不把另一实例发的话一起截掉=账本回同步家族禁形") >= 0 && chatSrc.indexOf("this.requestAi(this.messages.slice(0, midx + 1));") >= 0, "保存并重答链（chat.js saveEditUser）：改前三元倒序定位原位补丁（账本回同步同族口径，v1.635 saveEdit 同款窗里另一实例落的账保留）+hit 之后她基于旧话的回复整段截除；hit 后账里已有他的新话（窗里另一实例续话）=对话已往前走放弃本口落账（v1.636 找不到不硬写口径）；旧回复不收变体库（语境已变旧答案无意义，v1.195 swipe 语义是同轮不同答）；内存截断交 requestAi 开笔 setMessages 整本换装（regenerateReply 同款姿势），重答轮是开局轮迟滞/离开挂账/睡觉门全按开局轮走");

  // 翻译（v1.649.0，微信长按→翻译同构，她侧 v1.199.0 先例他侧镜像）：打的外文长按翻成中文
  // 自查（correct 纠错域同场景——发外文先看写得对不对再发），translateMsg/untranslateMsg
  // 通用链零改直复（_renderIndex 对两侧消息都有，.translated 样式与 .vt-block 绿底灰字同款
  // 零新增）
  ok("us.translate", chatSrc.indexOf("if (m.translated) items.push(\"不翻译\");") >= 0 && chatSrc.indexOf("else if (!/[\\u4e00-\\u9fff]/.test(m.content) && !isPureEmoji(m.content)) items.push(\"翻译\");") >= 0 && chatSrc.indexOf('else if (pick === "翻译") this.translateMsg(m); // v1.649.0 他侧翻译（同款通用链，她侧 v1.199.0 translateMsg 先例）') >= 0 && chatSrc.indexOf('else if (pick === "不翻译") this.untranslateMsg(m);') >= 0 && chatSrc.indexOf("m.translated = \"\";\n    const path") >= 0 && chatSrc.indexOf('[path + ".translated"]: "",') >= 0, "他侧翻译菜单+编辑清译文（chat.js onUserMsgLongPress/saveEditUser）：译过了出「不翻译」、无 CJK 才出「翻译」（中文含 CJK 视为已懂不出项，微信对中文也不出；纯 emoji 无词同 v1.509 收窄口径），只有纯文字条出（视频/语音/图/表情/卡牌/骰子占位无字可翻同 v1.509 收窄家族，语音条微信同场景也不出翻译）、流式中不出（同她侧 v1.199 守卫块口径）；pick 分支接同款通用链 translateMsg/untranslateMsg（她侧 v1.199.0 先例，_renderIndex 对两侧消息都有零改直复）；saveEditUser 补清译文三件（m.translated + setData patch，她侧 saveEdit v1.635 同款先例——先翻译再改字灰字是旧文的译文挂着就错位；译文不落库 v1.199 口径，账本条目本就无此字段）");
  ok("us.translate-wxml", chatWxml.indexOf('<view wx:if="{{item.msg.translated && !item.msg.recalled}}" class="translated">{{item.msg.translated}}</view>') >= 0, "他侧译文灰字渲染（chat.wxml user 气泡）：译文挂气泡内灰字（同微信译文追加在同气泡里），样式复用 .translated（与 .vt-block 完全同款 --wx-fg-sub+--wx-line，vt-block 是 user 气泡内绿底灰字现成先例 v1.410）；撤回灰字态不渲染（!item.msg.recalled 守卫同 vt-block 撤回收窄口径）；只存内存不落库重进即消");
});

asyncTests.push(async function testVoiceInput() {
  // v1.465.0 语音输入（微信 ⊕→语音输入 同构）：按住说话松手转文字进输入框可改再发（微信同款
  // 不直接发送、不出语音条）——录音/ASR 链全在（recorder 单例 + asr.transcribe），只差一格接法
  const chatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("vi.plus", chatSrc.indexOf("onPlusVoiceInput() {") >= 0 && chatSrc.indexOf("this._voiceInputMode = true;\n    this.setData({ voiceInputOpen: true });") >= 0 && chatSrc.indexOf("voiceInputOpen: false, // ⊕→语音输入浮层（v1.465.0，微信 ⊕→语音输入 同构）：按住说话转文字进输入框") >= 0, "⊕ 语音输入格接线（chat.js onPlusVoiceInput）：dismissPlus 收 ⊕ 面板后开语音输入浮层置 _voiceInputMode；streaming 与无密钥守卫同 onPlusMusic 家族");
  ok("vi.fork", chatSrc.indexOf('if (this._voiceInputMode) {\n      this.voiceInputTranscribe(res.tempFilePath);\n      return;\n    }\n    this.sendVoice(res.tempFilePath, res.duration);') >= 0 && chatSrc.indexOf("voiceInputTranscribe(tempPath) {") >= 0 && chatSrc.indexOf("this.setData({ inputText: (this.data.inputText || \"\") + t, voiceInputOpen: false });") >= 0, "onStop 回调分岔（chat.js onVoiceRecorded）：_voiceInputMode 命中走 voiceInputTranscribe（asr.transcribe 同管线），转写成功追加进输入框关浮层——不出语音条不落账本（微信语音输入同款，落 [语音] 占位是给她的提示，这里是给自己打的字）；没听清/key 未配 toast 且浮层留着可重说，等转写时点遮罩取消字不再进框（取消语义完整）");
  ok("vi.close", chatSrc.indexOf("closeVoiceInput() {") >= 0 && chatSrc.indexOf("if (this.data.recording) this.onTalkCancel();") >= 0 && chatSrc.indexOf("this._voiceInputMode = false;\n    this.setData({ voiceInputOpen: false });") >= 0, "收口（chat.js closeVoiceInput）：录到一半点遮罩先 onTalkCancel 丢弃录音再关浮层（取消口径同上滑），_voiceInputMode 复位防迟到转写串场");
  const chatWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("vi.wxml", chatWxml.indexOf('bindtap="onPlusVoiceInput"') >= 0 && chatWxml.indexOf('wx:if="{{voiceInputOpen}}"') >= 0 && chatWxml.indexOf('bindtouchstart="onTalkStart"') >= 0 && chatWxml.indexOf("松开 转文字") >= 0, "⊕ 语音输入格 + 浮层（chat.wxml）：plus-cell 语音输入格挂 onPlusVoiceInput；浮层复用 plus-mask/plus-panel/ctpick-* 骨架，按住说话条搬进浮层复用 onTalkStart/Move/End/Cancel 全套状态机（60s 倒计时/上滑取消同主输入区一根条），松手文案「松开 转文字」分岔（主输入区仍是「松开 发送」）");
  const chatWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("vi.wxss", chatWxss.indexOf(".plus-icon-mic {") >= 0 && chatWxss.indexOf(".plus-icon-mic::before") >= 0 && chatWxss.indexOf(".plus-icon-mic::after") >= 0 && chatWxss.indexOf(".vi-talk {") >= 0, "浮层样式（chat.wxss）：plus-icon-mic 同纯 css 块家族（麦克风，圆头胶囊+托架弧，微信语音输入同款形态）；vi-talk 按住说话条容器，条样式复用 hold-talk 零新增");
});

asyncTests.push(async function testChatBg() {
  // v1.466.0 聊天背景（微信 右上角→聊天信息→设置当前聊天背景 同构复活）：v1.190.0 曾以设置页
  // 两钮形态引入、v1.431.10 整链退役，这版按微信聊天信息收窄成浮层两行重回，入口走胶囊左侧 •••
  ok("cb.store", store.saveChatBg("/u/aigf_bg/bg1.jpg") === "/u/aigf_bg/bg1.jpg" && store.loadChatBg() === "/u/aigf_bg/bg1.jpg" && store.saveChatBg("") === "" && store.loadChatBg() === "" && store.saveChatBg(null) === "" && store.loadChatBg() === "", "store 背景键往返（store.js CHAT_BG_KEY=aigf_chatbg）：saveChatBg 返回落账值，空串/null 都归默认空串（loadChatBg 非字符串防御同口径），saveChatBg(\"\") 即恢复默认");
  const chatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("cb.wire", chatSrc.indexOf('const CHAT_BG_DIR = files.root() + "/aigf_bg";') >= 0 && chatSrc.indexOf('chatBgSrc: "", // 聊天背景（v1.466.0，微信 右上角→聊天信息→设置当前聊天背景 同构）：空串即默认') >= 0 && chatSrc.indexOf("this.setData({ chatBgSrc: store.loadChatBg() });") >= 0 && chatSrc.indexOf("onChatInfo() {") >= 0 && chatSrc.indexOf("closeChatInfo() {") >= 0, "chat 页接线（chat.js）：CHAT_BG_DIR 独立目录（聊天图清账本 cleanDir 不碰它，v1.190.0 背景独立目录口径同款），onLoad 读库即时铺开；聊天信息浮层开/关两 handler（⊕ 二页心智同构收窄）");
  ok("cb.pick", chatSrc.indexOf("pickChatBg() {") >= 0 && chatSrc.indexOf('sourceType: ["album"],') >= 0 && chatSrc.indexOf("store.saveChatBg(dest);") >= 0 && chatSrc.indexOf("this.setData({ chatBgSrc: dest, chatInfoOpen: false });") >= 0 && chatSrc.indexOf("if (old && old !== dest) fsm.unlink({ filePath: old, fail() {} });") >= 0 && chatSrc.indexOf("resetChatBg() {") >= 0 && chatSrc.indexOf('this.setData({ chatBgSrc: "", chatInfoOpen: false });') >= 0, "设背景/恢复默认（chat.js pickChatBg/resetChatBg）：chooseMedia 相册选图 → fsm.mkdir recursive + copyFile 落 /aigf_bg → store 落账 → setData 即时铺开（不用重进页面，微信同款换背景立即生效），换图/恢复后旧图孤儿 unlink 不留文件堆（cleanDir 卫生家族同口径）");
  const chatWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("cb.wxml", chatWxml.indexOf('wx:if="{{chatBgSrc}}" class="chat-bg"') >= 0 && chatWxml.indexOf("class=\"nav {{chatBgSrc ? 'bg-on' : ''}}\"") >= 0 && chatWxml.indexOf('class="nav-info" bindtap="onChatInfo"') >= 0 && chatWxml.indexOf('wx:if="{{chatInfoOpen}}"') >= 0 && chatWxml.indexOf('bindtap="pickChatBg"') >= 0 && chatWxml.indexOf('bindtap="resetChatBg"') >= 0 && chatWxml.indexOf("设置当前聊天背景") >= 0 && chatWxml.indexOf("恢复默认背景") >= 0, "背景层 + ⋯ 入口 + 浮层（chat.wxml）：image.chat-bg 铺满页面底、nav 挂 bg-on 条件类；nav-info ••• 落胶囊左侧（v1.431.1 死按钮教训右移让位，profile-edit 同款定位）挂 onChatInfo；聊天信息浮层复用 plus-mask/contact-panel/ctpick-* 骨架两行（设置当前聊天背景/恢复默认背景）");
  const chatWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("cb.wxss", chatWxss.indexOf(".chat-bg {") >= 0 && chatWxss.indexOf(".nav.bg-on {") >= 0 && chatWxss.indexOf(".nav-info {") >= 0 && chatWxss.indexOf("right: 108px;") >= 0 && chatWxss.indexOf("page .bg-ava {") >= 0, "背景层样式（chat.wxss）：chat-bg absolute 铺满 z-index:0、nav/chat-scroll relative z-index:1 内容浮底图上、nav.bg-on 透明（微信里背景也透到导航区）；nav-info right:108px 让位胶囊；bg-ava 灰蓝动作块同 ctpick-ava 家族");
});

asyncTests.push(async function testChatInfo() {
  // v1.467.0 聊天信息浮层补齐（微信 聊天信息→查找聊天内容/清空聊天记录 同构）：v1.466.0 浮层
  // 只有背景两行，这版补头像行（进资料页）+查找+清空成微信同款四行；清空账链搬 settings.clearChat
  const chatSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("cbi.search", chatSrc.indexOf("openSearchInInfo() {") >= 0 && chatSrc.indexOf('this.setData({ chatInfoOpen: false });\n    wx.navigateTo({ url: "/pages/search/search", fail() {} });') >= 0, "查找聊天内容（chat.js openSearchInInfo）：跳转已有搜索页（v1.446.0 同构链），入口从 ⊕ 搬到微信聊天信息同位置；先收浮层再跳（浮层不跨页残留）");
  ok("cbi.clear", chatSrc.indexOf("clearChatFromInfo() {") >= 0 && chatSrc.indexOf('title: "清空聊天记录"') >= 0 && chatSrc.indexOf('confirmColor: "#fa5151"') >= 0 && chatSrc.indexOf("store.clearHistory();") >= 0 && chatSrc.indexOf("store.clearDraft();") >= 0 && chatSrc.indexOf("store.saveDigestState({}); // 清空=忘掉过去，摘要不能还记得已删对话（v1.259.0 口径）") >= 0 && chatSrc.indexOf('this.setData({ inputText: "" });') >= 0 && chatSrc.indexOf("cleanDir(CHAT_PHOTO_DIR, new Set());") >= 0 && chatSrc.indexOf("cleanDir(VIDEO_DIR, new Set());") >= 0 && chatSrc.indexOf("cleanDir(VOICE_DIR, new Set());") >= 0 && chatSrc.indexOf('wx.showToast({ title: "已清空", icon: "success" });') >= 0, "清空聊天记录（chat.js clearChatFromInfo）：settings.clearChat（v1.229.0 起）同一条账链搬进聊天页——确认弹窗微信红、clearHistory 触发本页 onHistoryCleared 监听（取消流式/清置顶/清列表页内即时反馈）、草稿连着清、三媒体目录 cleanDir 全删（keepSet 空）；背景在 /aigf_bg 独立目录清账本不碰（v1.466.0 口径）");
  const chatWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("cbi.head", chatWxml.indexOf('class="ci-head" bindtap="goProfileFromInfo"') >= 0 && chatWxml.indexOf('wx:if="{{avatarSrc}}" class="ci-ava"') >= 0 && chatWxml.indexOf('wx:else class="ci-ava"') >= 0 && chatWxml.indexOf("点头像进资料页") >= 0 && chatWxml.indexOf('bindtap="goProfile"') < 0, "头像行（chat.wxml）：微信 聊天信息顶部头像+名字 同构，点进资料页（点聊天头像进资料页同构收窄）；真头像 wx:if + 灰人像兜底 wx:else（气泡 avatar-fb 同款 SVG）；入口走 goProfileFromInfo 裹层不再用 goProfile 直挂 wxml（me.nav-more-retired 钉守退役形态不复现）；先收浮层再跳（浮层不跨页残留）");
  const chatWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("cbi.rows", chatWxml.indexOf('bindtap="clearChatFromInfo"') >= 0 && chatWxml.indexOf("清空后不可恢复") >= 0 && chatWxml.indexOf('class="ctpick-ava ci-danger"') >= 0 && chatWxss.indexOf("page .ci-danger {") >= 0 && chatWxss.indexOf("background: #fa5151;") >= 0 && chatWxss.indexOf("page .ci-head {") >= 0 && chatWxss.indexOf("page .ci-ava {") >= 0, "清空行+样式（chat.wxml/wxss）：危险动作用微信红 ci-danger（showModal confirmColor 同色家族）；ci-head/ci-ava 头像行样式同 ctpick-cell 骨架");
  // v1.553.0 图片、视频与文件（微信 聊天信息→图片、视频与文件 同构收入口）：会话媒体汇总
  // 能力全在搜索页分类里（v1.222.0 起六分类），微信同位置直达——浮层查找行正下方挂行，
  // 跳搜索页带 tab=img（search onLoad 接）
  ok("cbi.media", chatSrc.indexOf("openMediaInInfo() {") >= 0 && chatSrc.indexOf('this.setData({ chatInfoOpen: false });\n    wx.navigateTo({ url: "/pages/search/search?tab=img", fail() {} });') >= 0 && chatWxml.indexOf('<view class="ctpick-cell" bindtap="openMediaInInfo">') >= 0 && chatWxml.indexOf("图片、视频与文件") >= 0 && chatWxml.indexOf("📷") >= 0, "图片、视频与文件行（chat.js openMediaInInfo + chat.wxml）：浮层查找聊天内容正下方（微信同位），📷 图标不与背景行 🖑 撞；先收浮层再跳（浮层不跨页残留），带 tab=img 直开照片墙");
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
  ok("fv.menu", src.split('pick === "收藏"').length - 1 === 3 && src.split("this.favoriteMsg(m)").length - 1 === 3, "她/他的长按菜单+语音条长按菜单各挂一个收藏（v1.555.0 语音菜单收编第三处；用户菜单 v1.263 起尾缀搜一搜，菜单整串归 ss.menu 断言）");
  ok("fv.guard", src.indexOf("favoriteMsg(m)") >= 0 && src.indexOf("if (m.recalled) return;") >= 0 && src.indexOf('title: "已收藏"') >= 0);
  ok("fv.img-copy", src.indexOf('"/aigf_fav"') >= 0 && src.indexOf("fsm.copyFile({") >= 0 && src.indexOf("fsm.mkdir({") >= 0 && src.indexOf("fav.imgPath = dest") >= 0, "照片收藏自带原图，不随 /aigf_chat 清场");
  ok("fv.copy-fallback", src.indexOf("fail: done") >= 0, "图没拷成也收藏文字部分");
  // 清空聊天不清收藏：settings clearChat 只动账本+相册目录，不碰收藏
  const settings = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.js", "utf-8");
  ok("fv.clear-guard", settings.indexOf("store.clearHistory();") >= 0 && settings.indexOf("/aigf_chat") >= 0 && settings.indexOf("Favorites") < 0, "清空现场不出现收藏接口");
  // 收藏页：读副本清单出列表、长按删除、孤儿图卫生
  const page = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.js", "utf-8");
  ok("fv.page-glue", page.indexOf("store.loadFavorites()") >= 0 && page.indexOf("onItemLongPress") >= 0 && page.indexOf("favs.splice(i, 1)") >= 0 && page.indexOf("store.saveFavorites(favs)") >= 0 && page.indexOf("cleanDir(DIR") >= 0 && page.indexOf('"/aigf_fav"') >= 0);
  const appJson = JSON.parse(require("fs").readFileSync(__dirname + "/../miniprogram/app.json", "utf-8"));
  ok("fv.register", appJson.pages.indexOf("pages/favorites/favorites") >= 0);
  const profileJs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/profile/profile.js", "utf-8");
  const profileWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/profile/profile.wxml", "utf-8");
  const chatFavoritesWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf8");
  ok("fv.entry", profileJs.indexOf("goFavorites") >= 0 && chatFavoritesWxml.indexOf('bindtap="goFavorites"') >= 0 && chatFavoritesWxml.indexOf("我的收藏") >= 0);
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxml", "utf-8");
  ok("fv.wxml", wxml.indexOf('bindlongpress="onItemLongPress"') >= 0 && wxml.indexOf('wx:if="{{item.imgPath}}"') >= 0 && wxml.indexOf("还没有收藏") >= 0);
  // 新建笔记（v1.530.0，微信收藏右上角 + 建笔记 同构）：搜索行右端 + 钮开编辑浮层，
  // 保存落收藏清单 note 条（点条再编辑保住原收藏时刻，空文本不出账），长按照走再发/删除
  ok("fv.note-add", page.indexOf('onNoteNew() {') >= 0 && page.indexOf("onNoteSave() {") >= 0 && page.indexOf('favs.push({ role: "user", content: t, note: true, savedAt: Date.now() })') >= 0 && page.indexOf("先写点内容") >= 0 && page.indexOf("openNoteEdit(target.orig)") >= 0 && page.indexOf("favs[hit].content = t; // 改条保住原收藏时刻") >= 0, "+ 钮新建（lk-panel 家族编辑浮层，textarea auto-height maxlength 2000），openMerge 分流笔记条进编辑，改条 locateFav 重定位后只换 content 保 savedAt（v1.639.0 窗前下标盲用收编），空文本 toast 不落账");
  ok("fv.note-ui", wxml.indexOf('class="fav-add" bindtap="onNoteNew"') >= 0 && wxml.indexOf('wx:if="{{noteOpen}}"') >= 0 && wxml.indexOf('bindtap="onNoteSave"') >= 0 && wxml.indexOf("新建笔记") >= 0 && wxml.indexOf("右上 ＋ 记笔记") >= 0, "+ 钮挂搜索行右端（默认导航栏挂不了右上角，页内最近位）+编辑浮层三态标题+空态文案带笔记入口");
  const favCss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.wxss", "utf-8");
  ok("fv.note-css", favCss.indexOf(".fav-add {") >= 0 && favCss.indexOf(".nt-panel {") >= 0 && favCss.indexOf(".nt-save {") >= 0 && favCss.indexOf("var(--wx-brand, #07c160)") >= 0, "绿底 + 钮与浮层保存钮同 --wx-brand 家族色，fs-input flex 补位");
  // 分类 tab（v1.533.0，微信收藏页顶部横滑 tab 同构）：全部/图片/视频/语音/文件/链接/歌曲/聊天记录/笔记九枚横滑，
  // kindOf 按字段归类（名片/位置/纯文字无专属 tab 只在「全部」），关键词在分类结果里再筛
  ok("fv.tab-model", page.indexOf('const FAV_TABS = ["全部", "图片", "视频", "语音", "文件", "链接", "歌曲", "聊天记录", "笔记"];') >= 0 && page.indexOf('function favKindOf(x) {') >= 0 && page.indexOf('if (x.merged) return "聊天记录";') >= 0 && page.indexOf('if (x.note) return "笔记";') >= 0 && page.indexOf('return "";') >= 0, "九枚 tab 常量+kindOf 字段序判类（imgPath/videoPath/voicePath/file/link/song/merged/note），空串归「全部」专属");
  ok("fv.tab-wire", page.indexOf('favTab: "全部"') >= 0 && page.indexOf("const byTab = tab === \"全部\" ? (this._full || []) : (this._full || []).filter((x) => favKindOf(x) === tab);") >= 0 && page.indexOf("const items = byTab.filter((x) => {") >= 0 && page.indexOf("if (!tab || tab === this.data.favTab) return;") >= 0, "分类先筛关键词再筛（微信同场景当前 tab 内搜同款），onTabTap 同 tab 再点不动，过滤只动展示数组账本不动");
  ok("fv.tab-ui", wxml.indexOf('<scroll-view class="fav-tabs" scroll-x') >= 0 && wxml.indexOf('class="fav-tab {{item === favTab ? \'on\' : \'\'}}"') >= 0 && wxml.indexOf('bindtap="onTabTap"') >= 0 && favCss.indexOf(".fav-tabs {") >= 0 && favCss.indexOf(".fav-tab.on {") >= 0 && favCss.indexOf("var(--wx-brand, #07c160)") >= 0, "横滑 scroll-view 一行 chips，选中绿字同 --wx-brand 家族色");
  // 收藏搜索占位收窄（v1.571.0，v1.568/570 占位不冒充可搜文字同家族）：五卡 content 是「[标签] 信息」
  // 复合结构，hay 首字段经 favTextOf——标签前缀不冒充可搜文字（搜「文件」不该命中每张文件收藏，
  // 结构化字段 file.name/link.title 等本就在 hay 承担真信息），纯占位（[表情]/[视频]/转写空 [语音]）
  // 同样不进；合并卡逐条 text 快照无类型锚不动（剥前缀会误伤手打「[xx]」开头的真文字）
  ok("fv.text-of", page.indexOf("function favTextOf(x) {") >= 0 && page.indexOf('if (x.file || x.link || x.contact || x.location || x.song) return "";') >= 0 && page.indexOf('if (x.content === "[表情]" || x.content === "[视频]") return "";') >= 0 && page.indexOf('if (x.voicePath && x.content === "[语音]") return "";') >= 0, "favTextOf 三层收窄：五卡前缀退场（结构化字段承担真信息）、纯占位退场、语音占位退场，文字/笔记原样可搜");
  ok("fv.filter-text", page.indexOf("favTextOf(x), x.who,") >= 0 && page.indexOf("x.content, x.who,") < 0, "applyFilter hay 首字段换 favTextOf，裸 content 出 hay");
  // 纯文字收藏详情（v1.669.0，微信点开文字收藏→详情页 同构）：链接/名片/文件/笔记/合并卡各有
  // 点开读口，纯文字此前点开落空 return 是家族里唯一 no-op 的 tap——openMerge 分流进 lk-panel
  // 家族详情浮层（正文全文+时间+「来自与她的聊天」来源行），编辑从长按菜单走（v1.668，微信详情页 ⋯→编辑 同位次）
  ok("fv.text-open", page.indexOf('this.setData({ textOpen: true, textCur: { content: target.content, who: config.loadSettings().personaName || "TA", when: target.when } });') >= 0 && page.indexOf("closeFavText() {") >= 0 && page.indexOf('this.setData({ textOpen: false, textCur: null });') >= 0, "openMerge 纯文字分流（note 编辑/merged 浮层分支之后、merged 空守卫之前：content 有且八类本体字段全无才进详情，图片/语音/视频/文件/链接/名片/位置/歌卡/表情各走原口），来源行同 mergeWho 取 personaName（收藏是我发的也写与她的聊天，微信 1v1 会话来源同款），closeFavText 点遮罩收同家族口");
  ok("fv.text-ui", wxml.indexOf('wx:if="{{textOpen}}" class="merge-mask" bindtap="closeFavText"') >= 0 && wxml.indexOf('class="tx-content">{{textCur.content}}') >= 0 && wxml.indexOf("来自与{{textCur.who}}的聊天") >= 0 && favCss.indexOf(".tx-content {") >= 0, "详情浮层挂 lk-panel 家族（mask+窄卡，链接触发词同款）：tx-content 正文 pre-wrap 32rpx 大字限高内滚（微信详情页大字排版同构收窄），lk-time 收藏时刻+lk-from 来源行灰字");
});

asyncTests.push(async function testFavResend() {
  // v1.194.0 收藏转发回聊天（微信收藏→转发到聊天同构）：长按菜单升级为 [再发一次, 删除]
  const favSrc = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.js", "utf-8");
  ok("fr.sheet", favSrc.indexOf("const onlyDelete = merged || deadFile || !!target.link || !!target.contact || !!target.location || !!target.song;") >= 0 && favSrc.indexOf('const menu = onlyDelete ? ["删除"] : ["再发一次"];') >= 0 && favSrc.indexOf('if (canEdit) menu.push("编辑");') >= 0 && favSrc.indexOf("itemList: menu,") >= 0 && favSrc.indexOf("if (!onlyDelete && res.tapIndex === 0) this.resend(target);") >= 0 && favSrc.indexOf("res.tapIndex === (onlyDelete ? -1 : 1)") >= 0 && favSrc.indexOf("res.tapIndex === menu.length - 1") >= 0, "长按菜单 [再发一次, (编辑), 删除] 构造成追加式 menu 数组（v1.668.0 编辑位插中间，删除 tapIndex 随 menu.length-1 伸缩——微信动作表追加同构）；聊天记录卡（v1.451.0 多选合并收藏）、她发文件卡（v1.454.0，无本体再发只会发出空卡）、链接条（v1.455.0，项目内我侧无链接消息形态再发无处可发）与名片/位置/歌卡（v1.456.0，同款再发无处可发）只出删除——没有再发一次的价值");
  ok("fv.edit", favSrc.indexOf("const canEdit = !merged && !target.imgPath && !target.videoPath && !target.voicePath && !target.file && !target.link && !target.contact && !target.location && !target.song && !!target.content;") >= 0 && favSrc.indexOf('if (canEdit) menu.push("编辑");') >= 0 && favSrc.indexOf("else if (canEdit && res.tapIndex === (onlyDelete ? -1 : 1)) this.openNoteEdit(target.orig);") >= 0 && favSrc.indexOf("if (target && target.note) return this.openNoteEdit(target.orig);") >= 0, "编辑位准入（v1.668.0，微信长按文字收藏→编辑 同构）：canEdit 白名单=纯文字（有 content 无任何本体字段）+笔记（note 标志，点条与长按双路同口），图片/视频/语音/文件/名片/位置/歌曲各有本体或专属卡不出编辑（微信同款：编辑只对文字收藏与笔记出），聊天记录卡整卡重灌不重编；onlyDelete 家族与 canEdit 天然互斥（onlyDelete 时编辑位 tapIndex=-1 永不触发，是守卫不是路径）");
  ok("fv.edit-open", favSrc.indexOf("openNoteEdit(orig) {") >= 0 && favSrc.indexOf("const f = favs[orig];") >= 0 && favSrc.indexOf("if (!f) return;") >= 0 && favSrc.indexOf('noteSnap: { savedAt: f.savedAt || null, ts: f.ts || null, role: f.role, content: f.content || "" }') >= 0 && favSrc.indexOf("favs[hit].content = t; // 改条保住原收藏时刻") >= 0, "编辑入口与保存端（v1.668.0）：openNoteEdit 收敛笔记点条与长按编辑两路同一 setData 家族口，带 v1.639.0 身份快照防账本回同步错条；保存端只改 content 不动 note 标志——纯文字收藏编辑后仍是纯文字收藏不升格笔记，locateFav 找不到=窗里这条已被删放弃不硬写（v1.635 改稿口放弃落账同款）");
  ok("fr.handoff", (favSrc.indexOf('setStorageSync("favResend"') >= 0 || favSrc.indexOf('handoffs.put("favResend"') >= 0) && favSrc.indexOf("handoffs.backToChat();") >= 0 && favSrc.indexOf("content: target.content") >= 0 && favSrc.indexOf("imgPath: target.imgPath") >= 0, "只交接不落库，回聊天页消费（v1.602.0 错页落空修直、v1.603.0 升栈深自适应 backToChat，fr.return/hf.backchat 断形钉详述）");
  ok("fr.return", favSrc.indexOf("handoffs.backToChat();") >= 0 && favSrc.indexOf("再发一次回聊天页（v1.602.0 错页落空修直，v1.603.0 升栈深自适应 backToChat）") >= 0, "再发一次错页落空修直（v1.602.0 深度 3、v1.603.0 升任意深度）：resend 注释承诺「返回聊天页」但裸 navigateBack 只弹一层——收藏页多个入口（聊天页 goFavorites 栈深 2 / 资料页 goFavorites 栈深 3 / 朋友圈→资料页中转栈深 5），落不到聊天页则交接键挂在箱里等下次聊天页 onShow 才兑现（隔天冷启后一条他早忘了要转发的话无主冒出+她还接话，微信转发当场完成 同构破）；v1.602 delta-2 只盖深度 3，深栈残留由 v1.603 backToChat 栈深自适应收口（hf.backchat 详述）");
  ok("hf.backchat", require("fs").readFileSync(__dirname + "/../miniprogram/application/handoffs.js", "utf-8").indexOf("function backToChat() {") >= 0 && require("fs").readFileSync(__dirname + "/../miniprogram/application/handoffs.js", "utf-8").indexOf('pages[i].route === "pages/chat/chat"') >= 0 && require("fs").readFileSync(__dirname + "/../miniprogram/application/handoffs.js", "utf-8").indexOf("pages.length - 1 - idx") >= 0 && require("fs").readFileSync(__dirname + "/../miniprogram/pages/search/search.js", "utf-8").indexOf("handoffs.backToChat(); // 栈深自适应（v1.603.0）") >= 0 && favSrc.indexOf("handoffs.backToChat();") >= 0, "交接返回栈深自适应（v1.603.0）：backToChat 用 getCurrentPages 找聊天页下标反推 delta（pages.length-1-idx），任意深度直达——delta-2 硬编码（v1.188.0 search jumpBack/v1.602.0 favorites resend）只盖栈深 ≤3，朋友圈中转深栈 chat→profile→moments→profile→search/favorites（深度 5，朋友圈相册点她头像再进资料页是微信同款路径）落在 moments，键挂回箱里延迟引爆（fr.return 同族残留）；栈里无聊天页（理论边界）退逐层弹+redirectTo 兜底（profile.js:157 同款尾）；search.jumpBack/favorites.resend 双站收口；扫描方向 v1.606.0 收口倒序找顶（hf.backtop 详述）");
  ok("hf.backtop", (() => { const h = require("fs").readFileSync(__dirname + "/../miniprogram/application/handoffs.js", "utf-8"); return h.indexOf("let idx = -1;") >= 0 && h.indexOf("for (let i = pages.length - 1; i >= 0; i--) {") >= 0 && h.indexOf('if (pages[i] && pages[i].route === "pages/chat/chat") { idx = i; break; }') >= 0 && h.indexOf("v1.606.0 扫描方向收口") >= 0; })(), "backToChat 倒序找顶（v1.606.0，callBridge.findCall 同款倒序）：正序 findIndex 在收起悬浮双实例栈（chat(1)沉底→call(2)→chat(3)压顶，v1.512.0）里从 chat(3) 进搜索/收藏再交接（search.jumpBack/favorites.resend 都走 backToChat）会跳过压顶实例直奔沉底 chat(1)，delta 3 把活着的 call(2) 一起弹穿——call 页 onUnload=hangup(true)（call.js:164）：通话还在进行中她话说到一半被静默挂断，微信通话是系统级小窗、离开会话去搜索不会挂断的同构破；转录靠 silent hangup 的交接键幸存但活通话被终止+落点错到他不在用的沉底实例；倒序从栈顶找最近的聊天页，delta 1 只弹搜索页落 chat(3)，通话尾随存活（收起悬浮设计注释原话「通话页全须尾随存活」），交接键由他正在用的实例 onShow 消费；单实例栈倒序=正序，零行为变化（hf.backchat 行为用例钉详述）");
  ok("hf.call-back", (() => { const c = require("fs").readFileSync(__dirname + "/../miniprogram/pages/call/call.js", "utf-8"); return c.indexOf("if (!silent) handoffs.backToChat();") >= 0 && c.indexOf("挂断返回（v1.604.0，栈深自适应）") >= 0 && c.indexOf("wx.navigateBack({ fail() {} });") < 0; })(), "挂断返回栈深自适应（v1.604.0）：资料页 goCall 是通话页第二入口（chat→profile→call 栈深 3），裸一弹层挂断落在资料页——call.js head 注释承诺「挂断回聊天页」，callTranscript 却挂回箱里等下次聊天 onShow 才兑现（fr.return 同族第三站：v1.602.0 收藏页、v1.603.0 搜索页、v1.604.0 通话页）；backToChat 反推 delta 任意深度直达聊天页，head 承诺从每个入口兑现；返回手势兜底（silent）落点由手势定，交接照落等下次 onShow 不属断形；绿条揭回（navigateBack 揭通话页）两流程下方都是通话页，零改");
  ok("fr.del", favSrc.indexOf("this.removeItem(target.orig, snap)") >= 0 && favSrc.indexOf("favs.splice(i, 1)") >= 0, "删除仍只删收藏副本，按 orig+身份快照定位（v1.457.0 起搜索过滤后 wx:for 的 index 不再等于收藏数组下标，删除按条目 orig 指回真实位置不错位；v1.639.0 起确认弹窗后 locateFav 重定位剔除，窗前下标盲用收编）");
  const chat = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("fr.consume", chat.indexOf("this.consumeFavResend();") >= 0 && (chat.indexOf('removeStorageSync("favResend")') >= 0 || chat.indexOf('handoffs.take("favResend")') >= 0), "onShow 消费一次性交接");
  ok("fr.guard", chat.indexOf("streaming || this.unloaded || !this.checkApiKey()") >= 0, "流式/无密钥静默放弃不重投");
  ok("fr.img-copyback", chat.indexOf('"/r" + Date.now()') >= 0 && chat.indexOf("srcPath: fav.imgPath") >= 0 && chat.indexOf('fail: () => send("")') >= 0, "图拷回 /aigf_chat，拷不成也发文字");
  ok("fr.mood", (chat.indexOf("chatFlow.photoShare().mood") >= 0 && chat.indexOf("chatFlow.onUserText(userMsg.content)") >= 0) || (chat.indexOf("chatLifecycle.applyUserTurn") >= 0 && chat.indexOf('mode: imgPath ? "photo" : "text"') >= 0), "重发照片走分享管线，纯文字走话题引擎；onUserText 返回值带城市变迁轻锚（v1.312.0）");
  // v1.572.0 收藏表情再发认回表情语义：favoriteMsg 落 sticker 标志，交接带回，consumeFavResend
  // 走 sendSticker 同款分支——不带 flag 再发落成普通照片，v1.567 菜单/v1.568 搜索/v1.569 摘要
  // 家族收窄全被旁路（照片墙混入、朗读念「[表情]」、搜「表情」又命中）
  ok("fr.sticker-flag", chat.indexOf("sticker: !!m.sticker") >= 0, "favoriteMsg 收藏记录落 sticker 标志（旧收藏无此字段，增量不补旧口径）");
  ok("fr.sticker-handoff", favSrc.indexOf("sticker: target.sticker || false") >= 0, "resend 交接带回 sticker，聊天页消费时才有判定依据");
  ok("fr.sticker-resend", chat.indexOf("if (fav.sticker) {") >= 0 && chat.indexOf('content: fav.content || "[表情]", sticker: true, ts: Date.now()') >= 0 && chat.indexOf("// 发表情包=分享（sendSticker 同款结算）") >= 0 && chat.indexOf('title: "表情没存下来"') >= 0, "表情收藏再发走 sendSticker 同款：带 sticker 标志落账（家族收窄全链认 flag）、photoShare 直落结算（表情=分享互动不走照片回合）、拷贝失败 toast 收窄不发空表情、拷回 CHAT_PHOTO_DIR 聊天图生命周期（v1.566 则）");
});

// v1.606.0 backToChat 倒序找顶行为用例（hf.backtop 的运行时半边）：收起悬浮双实例栈
// [chat(1),call(2),chat(3),search(4)] 里从搜索页交接只弹一层落压顶 chat(3)（call(2) 尾随
// 存活），不落沉底 chat(1) 弹穿活通话；挂断返回 [chat,call] 与朋友圈中转深栈（唯一聊天页在
// 栈底）同旧行为零变化；空栈 redirectTo 兜底同旧。
asyncTests.push(async function testBackToChatTop() {
  const handoffs = require("../miniprogram/application/handoffs.js");
  const stack = [];
  const backs = [];
  const realPages = global.getCurrentPages;
  global.wx.navigateBack = (o) => {
    const delta = o && o.delta;
    backs.push(delta === undefined ? null : delta);
    if (!delta || delta > stack.length) { if (o && o.fail) o.fail(); return; } // 无层可弹→fail 兜底
    stack.length -= delta; // 模拟真实弹层
  };
  global.wx.redirectTo = (o) => backs.push("r:" + o.url);
  global.getCurrentPages = () => stack;
  try {
    [{ route: "pages/chat/chat" }, { route: "pages/call/call" }, { route: "pages/chat/chat" }, { route: "pages/search/search" }].forEach((p) => stack.push(p));
    handoffs.backToChat();
    eq("hf.backtop.dual", backs, [1]); // 倒序命中压顶 chat(3)：delta 1 只弹搜索页
    stack.length = 0;
    [{ route: "pages/chat/chat" }, { route: "pages/call/call" }].forEach((p) => stack.push(p));
    handoffs.backToChat();
    eq("hf.backtop.hangup", backs, [1, 1]); // 挂断返回同旧
    stack.length = 0;
    ["pages/chat/chat", "pages/profile/profile", "pages/moments/moments", "pages/profile/profile", "pages/search/search"].forEach((r) => stack.push({ route: r }));
    handoffs.backToChat();
    eq("hf.backtop.deep", backs, [1, 1, 4]); // 朋友圈中转深栈同旧（栈里唯一聊天页在栈底）
    stack.length = 0;
    handoffs.backToChat();
    eq("hf.backtop.empty", backs, [1, 1, 4, null, "r:/pages/chat/chat"]); // 空栈：navigateBack 无 delta 落 fail→redirectTo 兜底同旧
  } finally {
    delete global.wx.navigateBack;
    delete global.wx.redirectTo;
    if (realPages === undefined) delete global.getCurrentPages; else global.getCurrentPages = realPages;
  }
});
asyncTests.push(async function testWxInputbar() {
  // v1.428.0 微信化钉子：输入栏控件抬到微信 40px（80rpx）规格 + 全局灰底 + settings 绿 slider/cell 按钮组
  // （v1.429.12 聊天字体大小五档滑块与字号页砍除，fs.* 钉随之退役；气泡/输入框字号回归微信 17px 写死）
  const chatWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  const swxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxml", "utf-8");
  ok("wx.inputbar-compact", /\.plus-btn\s*\{[^}]*width: 60rpx/.test(chatWxss) && /\.smile-btn\s*\{[^}]*width: 80rpx/.test(chatWxss) && /\.voice-btn\s*\{[^}]*width: 80rpx/.test(chatWxss) && /\.input\s*\{[^}]*min-height: 68rpx/.test(chatWxss) && chatWxss.indexOf("plus-panel") >= 0, "输入栏使用紧凑微信规格，面板仍保持分页入口");
  ok("wx.app-bg", (() => { const aw = require("fs").readFileSync(__dirname + "/../miniprogram/app.wxss", "utf-8"); return aw.indexOf("background: #ededed") >= 0 && aw.indexOf("background: #111111") >= 0 && aw.indexOf("ff7e9d") < 0; })(), "全局底色跟微信灰白体系（浅 #EDEDED/深 #111），粉点缀清零");
  ok("wx.settings-green", swxml.indexOf('activeColor="#07c160"') >= 0 && swxml.indexOf("ff7e9d") < 0, "设置页 slider 转微信品牌绿");
  ok("wx.settings-weui", (() => { const w = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxml", "utf-8"); const s = require("fs").readFileSync(__dirname + "/../miniprogram/pages/settings/settings.wxss", "utf-8"); const aw = require("fs").readFileSync(__dirname + "/../miniprogram/app.wxss", "utf-8"); const weui = require("fs").readFileSync(__dirname + "/../miniprogram/styles/weui.wxss", "utf-8"); return aw.indexOf('@import "styles/weui.wxss"') >= 0 && weui.indexOf(".weui-cell_access .weui-cell__ft::after") >= 0 && w.indexOf("weui-cell_access") >= 0 && w.indexOf('class="weui-btn weui-btn_primary"') >= 0 && w.indexOf('class="weui-btn weui-btn_warn"') >= 0 && w.indexOf("weui-cells__title") >= 0 && w.indexOf("weui-cells__tips") >= 0 && s.indexOf(".danger-text") >= 0 && s.indexOf("#3a2e39") < 0 && s.indexOf("#f7f4f8") < 0; })(), "设置页布局直接抄官方开源 WeUI（weui.wxss 全局引入 + weui-cells/weui-cell_access/weui-btn 原生结构，箭头/按压态/暗色全官方），旧手造壳清零");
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
  ok("st.live", src.indexOf("this.persistChatPhoto(path, null).then((dest) => {") >= 0 && src.indexOf("path: dest || path") >= 0 && src.indexOf("const herDest = await this.persistChatPhoto(st.sticker, null);") >= 0 && src.indexOf("imgPath: herDest || st.sticker") >= 0, "表情消息改引用聊天图拷贝（chat.js sendSticker+她跟甩落卡，v1.566.0）：账本引用的图必须在聊天图目录（consumeFavResend 同则）——表情原件挂 /aigf_sticker 且 keepSet=表情清单，面板删表情后下次 cleanDir 会回收原件，已发气泡破图（removeSticker 弹窗自述「聊天里已发的表情不受影响」被实现打脸）；我侧发出前 persistChatPhoto 拷一份进 /aigf_chat，她跟甩（v1.527.0 maybeSticker 挑的还是同一清单）落卡前同样拷——两侧气泡都跟聊天图生命周期走（删消息/清账本才回收），面板删表情只动清单与原件；拷贝失败退回原路径（旧口径）不因存储问题发不出去；已存旧表情消息是落库引用不回填（同 v1.558/561/564 增量不补旧口径）");
  ok("st.mutual", src.indexOf("stickerOpen: false })") >= 0 && src.indexOf("plusOpen: false, stickerOpen: true") >= 0, "两个半屏面板互斥");
  ok("st.remove", src.indexOf('title: "删除表情"') >= 0 && src.indexOf("filter((p) => p !== path)") >= 0, "删除只走清单不删文件（v1.522.0 起确认弹窗从长按第一步挪进预览浮层删除钮第二步，链路不变）");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("st.wxml", wxml.indexOf('bindtap="toggleSticker"') >= 0 && wxml.indexOf("表情包") >= 0 && wxml.indexOf('bindtap="sendSticker"') >= 0 && wxml.indexOf('bindlongpress="onStickerPreview"') >= 0 && wxml.indexOf('bindtap="addSticker"') >= 0 && wxml.indexOf("长按表情可预览，预览里删除") >= 0);
  ok("st.prev", wxml.indexOf('wx:if="{{stickerPreview}}" class="sticker-preview-mask" bindtap="closeStickerPreview"') >= 0 && wxml.indexOf('class="sticker-preview-img" src="{{stickerPreview}}" mode="aspectFit" catchtap="stickerPreviewTap"') >= 0 && wxml.indexOf('class="sticker-preview-del" catchtap="removeSticker"') >= 0 && src.indexOf("onStickerPreview(e)") >= 0 && src.indexOf("this.setData({ stickerPreview: path });") >= 0 && src.indexOf("const path = this.data.stickerPreview;") >= 0 && src.indexOf("this.setData({ stickers, stickerPreview: \"\" });") >= 0, "长按表情→大图预览（v1.522.0，微信长按表情→大图预览 同构）：黑罩浮层 aspectFit 居中原图（点图拦冒泡不关浮层，点罩关），删除白底红字钮从预览里走、确认后清预览态回面板");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("st.wxss", wxss.indexOf(".sticker-panel") >= 0 && wxss.indexOf(".sticker-grid") >= 0 && wxss.indexOf("repeat(4, 1fr)") >= 0 && wxss.indexOf(".sticker-cell") >= 0);
  ok("st.prev-css", wxss.indexOf(".sticker-preview-mask") >= 0 && wxss.indexOf(".sticker-preview-img") >= 0 && wxss.indexOf("rgba(0, 0, 0, 0.92)") >= 0 && wxss.indexOf(".sticker-preview-del") >= 0 && wxss.indexOf("color: #fa5151;") >= 0, "预览浮层样式：全屏深黑罩（z 60 盖住面板 mask z 10）、70vw 方形大图、删除钮白底红字在图下");
  // 她跟甩表情包（v1.527.0，微信斗图同构）：引擎门控/选图纯函数 + 编排接线 + 两侧渲染
  const stickerEngine = require("../miniprogram/utils/sticker");
  const FLIST = ["/test/aigf_sticker/a.jpg", "/test/aigf_sticker/b.jpg"];
  eq("st.follow-empty", stickerEngine.decide({ list: [], tier: "good", rand: 0.1, rounds: 9 }), null);
  eq("st.follow-rounds", stickerEngine.decide({ list: FLIST, tier: "good", rand: 0.1, rounds: 2 }), null);
  eq("st.follow-upset", stickerEngine.decide({ list: FLIST, tier: "upset", rand: 0.1, rounds: 9 }), null);
  eq("st.follow-chance", stickerEngine.decide({ list: FLIST, tier: "flat", rand: 0.31, rounds: 9 }), null);
  eq("st.follow-cd", stickerEngine.decide({ list: FLIST, tier: "good", rand: 0.1, rounds: 9, lastAt: Date.now() - 10 * 60 * 1000, now: Date.now() }), null);
  const fhit = stickerEngine.decide({ list: FLIST, tier: "happy", rand: 0.1, vrand: 0.5, rounds: 9, lastAt: Date.now() - 60 * 60 * 1000, now: Date.now() });
  ok("st.follow-hit", fhit && fhit.sticker === FLIST[1] && fhit.text === "[表情]" && fhit.note.indexOf("你跟甩了一个表情包") > 0, "命中跟甩：清单按 vrand 选图（她无自有收藏夹，甩的是他的收藏）、[表情] 占位文字层、note 斗图轻锚（模型看不见图不描述画面）");
  // 编排接线：尾条 sticker 触发（接招式，他没甩图不跟）、消息镜像 userMedia 字段（role:"ai"
  // 带 imgPath+sticker 进 LLM 历史）、冷却账独立键、同轮只演一出守卫链
  ok("st.follow-wire", src.indexOf('let stickerSys = "";') >= 0 && src.indexOf('tailMsg && !callBridge.findCall() && tailMsg.role === "user" && tailMsg.sticker') >= 0 && src.indexOf("chatFlow.maybeSticker({ rand: Math.random(), vrand: Math.random(), lastAt: store.loadStickerAt(), rounds: hist.length, list: store.loadStickers() })") >= 0 && src.indexOf("imgPath: herDest || st.sticker,") >= 0 && src.indexOf("store.saveStickerAt(Date.now());") >= 0 && src.indexOf("stickerSys = st.note;") >= 0, "接线：尾条 sticker 才跟（条件链挂通话探针 v1.619.0 通话同族第十一钉同款）、消息镜像 userMedia（imgPath+sticker role:\"ai\"）先入账、30min 冷却账 store 独立键；imgPath 改挂 /aigf_chat 拷贝（v1.566.0 herDest || st.sticker，面板删表情不破她历史气泡）");
  // 表情卡长按菜单收窄（chat.js 两侧，v1.567.0，微信长按表情无保存图片/提取文字/复制 同构）：
  // 表情本就从面板清单来（我侧 ⊕ 发出、她侧 decide 挑图），此前两侧表情卡落图片菜单全项——
  // 添加到表情会把面板已有的图再拷一份重复入列，保存图片/提取文字是相册图语义不是表情语义，
  // 复制到 "[表情]" 占位无意义（v1.462.0 视频收窄同款先例，v1.563.0 卡牌收窄同家族）
  ok("st.menu", src.indexOf('const items = m.sticker && !m.recalled\n      ? ["收藏"]') >= 0 && src.indexOf('} else if (m.sticker) {') >= 0 && src.indexOf('if (!m.voicePath && !m.videoPath && !isCardMsg(m) && !m.sticker) items.push("朗读");') >= 0, "表情卡长按菜单收窄（chat.js 两侧，v1.567.0）：两侧菜单各插表情分支只留「收藏」（她侧 ternary 头、我侧 imgPath 前位）；朗读守卫补 !m.sticker——「[表情]」占位不可念（v1.563.0 卡牌占位同病，v1.575.0 守卫再补 videoPath，rd.video 同域）；添加到表情/保存图片/提取文字/复制全出列；引用/搜一搜/置顶/提醒家族项不动（同 v1.563.0 五卡口径不碰）");
  const stsrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/store.js", "utf-8");
  ok("st.follow-guard", (src.match(/&& !stickerSys\)/g) || []).length === 2 && src.indexOf("|| linkSys || stickerSys;") >= 0 && stsrc.indexOf("loadStickers, saveStickers, loadStickerAt, saveStickerAt,") >= 0 && stsrc.indexOf('const STICKER_AT_KEY = "aigf_chat_sticker";') >= 0, "守卫链：来电/撤回两处同轮互斥（v1.528.0 拍一拍退役出列，原三处收两处）+ familyRound 收编（引用轮不与图卡同条）+ store 冷却键独立导出（aigf_chat_sticker）");
  const cfsrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf-8");
  ok("st.follow-flow", cfsrc.indexOf('require("./sticker")') >= 0 && cfsrc.indexOf("function maybeSticker(opts)") >= 0 && cfsrc.indexOf("tier: mood.moodTier(m).key,") >= 0 && cfsrc.indexOf("maybeSticker, typingLag") >= 0, "chatFlow.maybeSticker 包装器：档位取法同 pat 家族，导出收录");
  // 两侧渲染：她侧图块镜像 user 侧（img-bubble 透明底盖过 ai-bubble 绿底、点图全屏预览、
  // imgFail 灰块占位）；两侧 [表情] 文字层排除（user 侧 v1.191 起的图下双显老账一并补掉）
  ok("st.follow-wxml", wxml.indexOf('class="bubble ai-bubble {{item.msg.sticker && item.msg.imgPath ? \'img-bubble\' : \'\'}}') >= 0 && wxml.indexOf('wx:if="{{item.msg.sticker && item.msg.imgPath && !item.msg.recalled}}"') >= 0 && wxml.indexOf('data-path="{{item.msg.imgPath}}"') >= 0 && wxml.indexOf("binderror=\"onImgErr\"") >= 0 && wxml.indexOf('!item.msg.type && !item.msg.sticker}}') >= 0 && wxml.indexOf('!item.msg.link && !item.msg.sticker}}') >= 0, "她侧图块镜像 user 侧链路（img-bubble/chat-img/onPreviewImg/onImgErr 全复用）；两侧文字守卫排 sticker——他侧补 v1.191 起表情包图下双显 [表情] 老账，她侧防同款");
  ok("st.follow-css", wxss.indexOf("/* 图片消息：微信同款无气泡底、纯圆角图（放最后以盖过气泡底色，两种模式都生效） */") >= 0 && wxss.indexOf(".img-bubble {\n  padding: 0;\n  background: transparent;") >= 0, "样式零新增：img-bubble 后位覆盖同特异性 ai-bubble/user-bubble 底色（user 侧已验证机制，她侧同款）");
});

asyncTests.push(async function testQuoteReply() {
  // v1.186.0 引用回复（微信长按→引用同构）：页面 wx 胶水层，源码锚点审计
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const session = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatSession.js", "utf-8");
  // v1.577.0 她侧引用守卫：视频条+表情条不出引用（裸占位无从摘录，同他侧 uq.menu 口径镜像）
  ok("qr.menu", src.indexOf('if (!m.videoPath && !m.sticker) items.push("引用");') >= 0 && src.indexOf("setQuote(m)") >= 0 && src.indexOf("onQuoteCancel") >= 0, "引用菜单两侧口径齐（v1.577.0）：她侧非流式出引用但视频/表情条收窄——「[视频]」「[表情]」占位写进摘录+quoteExtra 送模型，占位不冒充可引用文本（v1.574 结算收窄家族）；两侧表情 content 恒「[表情]」无配文（v1.527.0），v1.576「表情 caption 摘原文」系错误前提；她侧视频创建链路已退役，防御位同 v1.575 朗读守卫；他侧 uq.menu 同口径镜像");
  ok("qr.truncate", src.indexOf('(m.content || "").length > 40') >= 0 && src.indexOf('m.content.slice(0, 40) + "…"') >= 0);
  ok("qr.send-consume", (src.indexOf("userMsg.quote = this._quotePending;") >= 0 && src.indexOf("他引用了你说的「") >= 0 && src.indexOf("this.requestAi(messages, quoteExtra)") >= 0) || (src.indexOf("chatSession.createUserMessage") >= 0 && session.indexOf("message.quote = o.quote") >= 0 && session.indexOf("他引用了你说的「") >= 0 && src.indexOf("this.requestAi(aligned, draft.quoteExtra)") >= 0)); // v1.633.0 发送口对位落账，requestAi 与上屏同用对位后的数组（引用随锚照交）
  ok("qr.clear-guard", src.indexOf('this.setData({ inputText: "", quote: "", quoteImg: "" });') >= 0 && src.indexOf('this._quotePending = "";') >= 0);
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("qr.wxml", wxml.indexOf('class="quote-bar"') >= 0 && wxml.indexOf('class="quote-chip"') >= 0 && wxml.indexOf('bindtap="onQuoteCancel"') >= 0);
  // v1.651.0 图片引用（微信长按图片→引用 同构）：纯图重开口+缩略图挂条/chip，摘字通道旁并摘图通道
  const qcss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("qr.img-set", src.indexOf('this._quotePendingImg = m.imgPath || "";') >= 0 && src.indexOf("quoteImg: this._quotePendingImg") >= 0 && session.indexOf("message.quoteImg = o.quoteImg") >= 0, "setQuote 挂图随引用落库（纯图无字 quote 空只挂 quoteImg），send 经 createUserMessage 进消息体——图注有字则 quote/quoteImg 双挂同条");
  ok("qr.img-extra", session.indexOf('(o.quoteWho === "self" ? "他引用了自己发的图片" : "他引用了你发的图片")') >= 0 && session.indexOf('（图注「" + o.quote + "」）') >= 0, "quoteExtra 图片分支：图注（配文/提取字）随括注带给模型，纯图只说「发的图片」——图片本体在上下文 vision image_url/文本层里，模型能对上哪张");
  ok("qr.img-bar", wxml.indexOf('wx:if="{{quote || quoteImg}}" class="quote-bar"') >= 0 && wxml.indexOf('class="quote-thumb"') >= 0 && wxml.indexOf('binderror="onQuoteThumbErr"') >= 0, "挂起条缩略图（纯图无字只显图，图挂 onQuoteThumbErr 灰字兜底）");
  ok("qr.img-chip", (wxml.match(/quoteImgFail\[item\.msg\.id\]/g) || []).length === 2 && wxml.indexOf('class="quote-chip-thumb"') >= 0 && wxml.indexOf('catchtap="onPreviewQuoteImg"') >= 0 && wxml.indexOf('binderror="onQuoteImgErr"') >= 0, "两侧 chip 缩略图点开原图（catchtap 不冒泡出 onQuoteJump），被清按 id 降灰字——页面对象 quoteImgFail 不碰消息体，内容态对位门零冲突（translated 同款不入门）；onShow 重载即清（消息 id 每次加载重排）");
  ok("qr.img-css", qcss.indexOf(".quote-thumb") >= 0 && qcss.indexOf(".quote-chip-thumb") >= 0 && qcss.indexOf(".quote-chip-text") >= 0, "缩略图样式：图左文右 flex 行，文字层单独收紧省略号");
});

asyncTests.push(async function testNewMsgBadge() {
  // v1.192.0 「↓ N条新消息」浮条（微信同构）：回看历史时她回复计条，贴底不显，回底清零
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  ok("nm.glue", src.indexOf("attempt0 === 0 && !cont") >= 0 && src.indexOf("this.data.newCount + 1") >= 0, "一轮一条，自动重试同一轮/继续生成延续均不重复计（v1.239.0）");
  ok("nm.reset", src.indexOf("{ follow: true, newCount: 0 }") >= 0 && src.indexOf("follow: true, newCount: 0 });") >= 0, "点浮条/滑回底部都清零");
  ok("nm.clear-guard", src.indexOf('quote: "", quoteImg: "", newCount: 0') >= 0, "清空聊天连浮条计数一起清");
  const wxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  ok("nm.wxml", wxml.indexOf("has-new") >= 0 && wxml.indexOf("条新消息") >= 0, "浮条条件类+计条文案");
  const wxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("nm.wxss", wxss.indexOf(".to-bottom.has-new") >= 0 && wxss.indexOf("var(--wx-brand)") >= 0 && wxss.indexOf("white-space: nowrap") >= 0, "绿底 pill 走 --wx-brand");
});

asyncTests.push(async function testUserQuote() {
  // v1.193.0 长按自己的消息→引用（微信长按任意消息→引用同构）：来源区分，纯图不引用
  const src = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const session = require("fs").readFileSync(__dirname + "/../miniprogram/application/chatSession.js", "utf-8");
  ok("uq.menu", src.indexOf('if (!m.videoPath && !m.sticker && !this.data.streaming && (m.imgPath || (m.content && m.content !== "[语音]"))) items.push("引用");') >= 0 && src.indexOf('this.setQuote(m, "self")') >= 0, "他菜单非流式+有文字或图才出引用（[语音]/[表情] 占位无字不出，v1.577.0 表情同她侧 qr.menu 口径；纯图 v1.651.0 重开——微信长按图片→引用，缩略图替代摘字后「无文字无从摘录」前提不成立），走 setQuote(self)");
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
  ok("mem.chatflow-anchor", cf.indexOf("memory.memoryBlock(memory.loadMemory(), memory.loadProfile(), memory.loadPast(), undefined, \"\", now0)") >= 0); // v1.431.0 spot 参数退役为空串（地点钩子去虚构），六参字面量保留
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

  // v1.614.0 push-neon 对齐 Neon 重构后 schema：people 基表+变体表 JOIN（contacts 变体
  // 只剩 tags jsonb 数组、friends 变体只剩 resume，name/description/starred 全在 people），
  // music_tracks 砍了 created_at/updated_at（SELECT 不带时间列，ts 交 normFact 兜底）——
  // 昨日上游改表，旧 SELECT 全 500，脚本整挂连 foods 都推不上
  const pnSrc = fsCn.readFileSync(rootCn + "/bridge/watchers/push-neon.mjs", "utf-8");
  ok("pn-v2.schema", pnSrc.indexOf("FROM contacts c JOIN people p ON p.id = c.id") >= 0
    && pnSrc.indexOf("FROM friends f JOIN people p ON p.id = f.id") >= 0
    && pnSrc.indexOf("SELECT id, title, artist, album, bilibili_url FROM music_tracks ORDER BY id") >= 0
    && pnSrc.indexOf("t.tags && t.tags.gen") >= 0, "contacts/friends 变体 JOIN people 基表；music_tracks 无时间列；tags 数组拆 gen 世代");
  // 分段 catch：任一表 SQL 炸不再整脚本退出（旧版 flush 在循环后，炸点前已排队的全丢）
  ok("pn-v2.catch", pnSrc.indexOf("catch (e) {\n      failed.push(name);") >= 0
    && pnSrc.indexOf("if (!run) continue;") >= 0
    && pnSrc.indexOf("部分表失败") >= 0, "逐表 try/catch：失败表进 failed、其余继续推，队列不白排（撤档失败置 null 的表由 !run 跳过）");
  // --prune=源1,源2：先撤后推的全量镜像（撤在 plan 循环前——「推完再撤」会把凑满 50
  // 自动 flush 批已插表的新键一起吃掉，首跑实测两源归零）；守卫=plan 成员检查
  ok("pn-v2.prune", pnSrc.indexOf('args.find((a) => a.startsWith("--prune="))') >= 0
    && pnSrc.indexOf("await aigf.prune(src)") >= 0
    && pnSrc.indexOf("planTables.has(table)") >= 0
    && pnSrc.indexOf("planTables.has(table)") > pnSrc.indexOf("const planTables") && pnSrc.indexOf("const planTables") < pnSrc.indexOf("for (const [name, run] of plan)"), "--prune 在 plan 循环前先撤后推（撤档是唯一 DELETE 写入方，后续 POST 全量镜像），plan 成员守卫：对应表没被选中就不撤，撤档失败则此源本次不推保持原样");
  const chkPn = cpCn.spawnSync(process.execPath, ["--check", rootCn + "/bridge/watchers/push-neon.mjs"], { encoding: "utf-8" });
  eq("pn-v2.syntax", chkPn.status, 0);
  // SDK 撤档口：prune(source) → DELETE /facts?source=（单次请求不重试，失败 {ok:false} 由 caller 决定）
  const sdkSrc = fsCn.readFileSync(rootCn + "/bridge/sdk/aigf-sdk.js", "utf-8");
  ok("sdk.prune", sdkSrc.indexOf("function prune(source)") >= 0
    && sdkSrc.indexOf('method: "DELETE"') >= 0
    && sdkSrc.indexOf("encodeURIComponent(s)") >= 0
    && sdkSrc.indexOf("configure, facts, flush, prune") >= 0, "SDK prune：DELETE /facts?source= 撤档通道导出，与 push-neon --prune 配套");
});

// 巡访页 .json 配置齐全审计（test/pages-tour.js）：路由清单从巡访脚本源码提取，
// 每页 .json 必须存在且可 parse（tour-08 曾抓出页面 json 整个缺失的真 bug），巡访增页时
// smoke 自动跟随不漂移。v1.429.12 十三页→十一页（fontsize/storage/report 三页砍除、meinfo 收编）。
asyncTests.push(async function testTourPages() {
  const fsT = require("fs");
  const tourSrc = fsT.readFileSync("test/pages-tour.js", "utf8");
  const routes = tourSrc.match(/"\/pages\/[a-z]+\/[a-z]+"/g) || [];
  eq("tour.routes", routes.length, 9);
  const missing = routes
    .map((r) => "miniprogram" + r.replace(/"/g, "") + ".json")
    .filter((p) => { try { JSON.parse(fsT.readFileSync(p, "utf8")); return false; } catch (e) { return true; } });
  eq("tour.json-ok", missing.join(","), ""); // 每页 .json 存在且可 parse，缺失页列在期望串位置
});

// 资料、朋友圈和中断恢复回归。
asyncTests.push(async function testV1303() {
  const me = require("../miniprogram/utils/me");
  const momentsMine = require("../miniprogram/utils/momentsMine");
  const fsV = require("fs");

  const cfBk = require("fs").readFileSync(__dirname + "/../miniprogram/utils/chatFlow.js", "utf8");
  // ---- 50.x/51.x 晴天效率与初雪限量款退役钉（v1.431.0 去虚构：她的天气小账不再存在）----
  const geoM2 = require("../miniprogram/utils/geo");
  eq("sf.retired", Object.keys(geoM2).indexOf("sunEffNote"), -1); // v1.431.0
  eq("xs.retired", Object.keys(geoM2).indexOf("snowNote"), -1); // v1.431.0
  ok("audit.weather-notes-unwired", cfBk.indexOf("geo.sunEffNote(now0)") < 0 && cfBk.indexOf("geo.snowNote(now0)") < 0, "chatFlow 不再挂晴天效率/初雪限量款"); // v1.431.0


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
  const geoSrc = require("fs").readFileSync(__dirname + "/../miniprogram/utils/geo.js", "utf8");
  ok("audit.tp-tail", geoSrc.indexOf("他直接问多少度/几度时才把数字报出来") >= 0); // 此刻块尾句例外


  const chatSrc = fsV.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8");
  delete storage.aigf_exit_pending;
  eq("exit.pending-empty", store.loadExitPending(), null);
  store.saveExitPending({ ts: 1700000000000 });
  eq("exit.pending-roundtrip", store.loadExitPending(), { ts: 1700000000000 });
  store.saveExitPending(null);
  eq("exit.pending-clear", store.loadExitPending(), null);
  store.saveExitPending({ ts: 0 }); // ts<=0 视为清账
  eq("exit.pending-zero", store.loadExitPending(), null);
  ok(
    "gt.incall",
    chatSrc.indexOf("if (callBridge.findCall()) return; // 通话中不问候（v1.609.0") >= 0
  ); // maybeGreet 同款探针：正通着话她不发文字招呼（真有话电话里说），挂断回页再补；greeted/缺席计时不动
  // v1.611.0 断形（同族第七钉）：通话中回复轮零通话上下文——收起悬浮（v1.512.0）开了他
  // 边通话边打字的路径，v1.608.0 放行「通话中她正常回」，但模型提示词层对通话态零感知：
  // 她正和他通着电话，回复却按普通文字轮展开（问「在忙吗」、长篇展开、说「好久没打电话
  // 了」，与她亲耳在讲的这通电话同页自相矛盾）。微信同构：通话中发微信她知道自己在电话
  // 里，回的是通话间隙的短句。修法：requestAi extra 装配口加 callSys 轻锚——只描述事实
  // 不夺轮（家族戏码照演照挂）；振铃中（还没接通）不注入；单实例旧世界聊天页埋底打不了
  // 字，此路只在收起悬浮双实例栈可达，锚恒空零行为变化。chat-page 行为用例三态换装
  //（通话中/振铃/无通话）断言锚注入与否。
  ok(
    "tx.incall",
    chatSrc.indexOf("通话中上下文锚（v1.611.0）") >= 0 &&
      chatSrc.indexOf("const callSys = liveCall && !liveCall.data.ringing") >= 0 &&
      chatSrc.indexOf("fileSys + linkSys + callSys") >= 0
  ); // requestAi 装配口注入通话锚：通话中她知道自己在电话里，回的是通话间隙的短句；振铃中不注入；家族戏码照演照挂
  // v1.616.0 断形（同族第八钉）：通话锚把他这条消息硬说成「这条文字」——收起悬浮路径
  // 聊天页输入面板全开，通话中发照片（v1.613 纯图轮同形态）/语音/视频同样可达，账本里是
  // 照片、锚却说「发这条文字」，提示词层同页自相矛盾。修法（零逻辑，措辞形态中立）：
  // 「发来这条消息」不点名形态——消息是什么模型在账本里看得见，锚只补「在通话中」这个
  // 事实；后半句「这条回复是通话间隙随手发的短文字」不动（她的回复本来就是文字）。
  ok(
    "tx.incallword",
    chatSrc.indexOf("他边通话边发来这条消息") >= 0 &&
      chatSrc.indexOf("他边通话边发这条文字") < 0
  ); // 通话锚措辞形态中立：不把照片/语音轮硬说成「这条文字」，同页不再自相矛盾
  ok(
    "tx.incallfamily",
    chatSrc.indexOf("// 通话中不演家族戏码（v1.619.0") >= 0 &&
      chatSrc.indexOf("if (tailMsg && !callBridge.findCall() && tailMsg.role === \"user\" && (tailMsg.type === \"dice\" || tailMsg.type === \"rps\")) {") >= 0 &&
      chatSrc.indexOf("if (tailMsg && !callBridge.findCall() && tailMsg.role === \"user\" && tailMsg.content && !diceSys) {") >= 0 &&
      chatSrc.indexOf("if (tailMsg && !callBridge.findCall() && tailMsg.role === \"user\" && tailMsg.content && !diceSys && !contactSys && !locSys && !songSys) {") >= 0 &&
      chatSrc.split("if (!cont && attempt0 === 0 && !this._variantsPending && !callBridge.findCall() && !diceSys && !contactSys && !locSys && !songSys) {").length - 1 >= 2 &&
      chatSrc.indexOf("if (!cont && attempt0 === 0 && !this._variantsPending && !callBridge.findCall() && !diceSys && !contactSys && !locSys && !songSys && !fileSys) {") >= 0 &&
      chatSrc.indexOf("tailMsg && !callBridge.findCall() && tailMsg.role === \"user\" && tailMsg.sticker") >= 0 &&
      chatSrc.indexOf("if (!cont && attempt0 === 0 && !this._variantsPending && !callBridge.findCall() && !diceSys && !contactSys && !locSys && !songSys && !stickerSys) {") >= 0
  ); // 通话同族第十一钉：回复轮八处自发戏码（骰子跟甩/名片/位置/歌卡/文件卡/链接卡/表情包跟甩/打了又删）全挂通话探针——正通着话她不演这些，文字回复照常；song/file 条件行同文用 split 计数钉双处


  // ---- sync.*：双实例账本回同步（v1.605.0，收起悬浮同栈双聊天实例断形）----
  // 通话收起（v1.512.0）后栈里同时活两个聊天页实例——压顶实例每笔对话 saveHistory 进 store，
  // 沉底实例内存冻结在进通话时刻；挂断 backToChat（v1.604.0）落回沉底实例 onShow，陈旧数组
  // 被当底账：consumeCallTranscript 合并后 saveHistory 整账覆写（收起期间他发的每句话回滚
  // 蒸发，重启也回不来）、补看判尾条误判、后续开口开局落账再覆写。修法：onShow 顶头非流式
  // 回同步——账本条数与内存（扣除不入账的失败气泡）不一致即重读装回；流式中跳过（内存是
  // 唯一最新，她的回复 finish 才落库，重读会抹掉流式气泡）。
  ok("sync.gate", chatSrc.indexOf("if (!this.data.streaming && !this._variantsPending) {") >= 0); // 流式/重答中内存唯一最新，跳过重读（重读抹流式气泡）
  ok(
    "sync.drift",
    chatSrc.indexOf("const lost = cur.filter((m) => m && m.failed);") >= 0 &&
      chatSrc.indexOf("const base = cur.length - lost.length;") >= 0 &&
      chatSrc.indexOf("if (fresh.length !== base || drifted) {") >= 0
  ); // 条数对账扣除不入账的失败气泡——单实例回页条数恒等零触发，双实例漂移即重读
  ok(
    "sync.content",
    chatSrc.indexOf("if (fresh.length === base) {") >= 0 &&
      chatSrc.indexOf("!!c.recalled !== !!f.recalled") >= 0 &&
      chatSrc.indexOf("(c.reaction || \"\") !== (f.reaction || \"\")") >= 0 &&
      chatSrc.indexOf("!!c.played !== !!f.played") >= 0
  ); // 内容态对位门（v1.624.0，账本回同步同族第三处漂移）：撤回/贴表情回应/语音首播已听是「条数恒等的原地落账」（recallMsg/onReactTap/onReactRemove/playVoice 四处 saveHistory），条数守卫比不到——双实例栈里压顶实例撤回一条（账本已成灰字）/贴了回应/点开她侧语音（账本已亮已听），挂断 backToChat 落回沉底实例 onShow 条数恒等零触发，气泡挂原文原图、没有回应、语音还挂未听浅色，重启才跳对；对位浅比较四处写的可见字段并集，任一不等走同一重读装回链，账本读本来就全量 O(n) 零边际
  ok(
    "sync.reload",
    chatSrc.indexOf("const o = Object.assign({}, m, { id: \"m\" + (i + 1) });") >= 0 &&
      chatSrc.indexOf("this.msgSeq = merged.length + 1;") >= 0
  ); // 重读装回 onLoad 同款 id 重排 + msgSeq 对齐；失败气泡原位保留尾部（微信发送失败的消息留在会话里等重试同款）；v1.630.0 起重装链同体内挂多选勾选按位回填（见 sync.multikept）
  ok(
    "sync.position",
    chatSrc.indexOf("// 双实例账本回同步（v1.605.0") < chatSrc.indexOf("this._newBase = this.resolveNewBase();")
  ); // 回同步在未读快照之前（无参 resolveNewBase 全文件唯此一处）——快照吃的是装回后的账，补看判尾不误判
  ok(
    "sync.bg",
    chatSrc.indexOf("const bgSrc = store.loadChatBg();") >= 0 &&
      chatSrc.indexOf("if (this.data.chatBgSrc !== bgSrc) this.setData({ chatBgSrc: bgSrc });") >= 0
  ); // 双实例背景回同步（v1.618.0，账本回同步同族第二处漂移）：背景只在 onLoad 读一次，onShow 对账不等即装回——通话中另一实例浮层换/重置背景，挂断落回沉底实例不重启也跳对
  ok(
    "sync.draft",
    chatSrc.indexOf("const draft = store.loadDraft() || \"\";") >= 0 &&
      chatSrc.indexOf("if (draft !== this._inputText) {") >= 0 &&
      chatSrc.indexOf("if (draft) this.syncInputTall(draft); // 替换现框内容同刷全屏钮（editBack 回填同款）") >= 0
  ); // 草稿非空对位门（v1.626.0，账本回同步同族第四处漂移）：onShow 草稿回填守卫「输入框空才回填」在双实例栈里失效——压顶实例改过草稿（onHide/onUnload flushDraft 离开前落账），挂断 backToChat 落回沉底实例，本框挂旧字、账已是新字，守卫不回填他通话前改的字回页看不见，重启才跳对；镜像与账不等⟺离开期间别的实例改过草稿，以账为准替换（含账空清栏），单实例恒等零触发零伤
  ok(
    "sync.multikept",
    chatSrc.indexOf("if (i < base && cur[i] && cur[i].selected) o.selected = true; // 勾选按位保留") >= 0 &&
      chatSrc.indexOf("const selCount = merged.filter((m) => m.selected).length;") >= 0 &&
      chatSrc.indexOf("if (this.data.multiOpen && (this.data.selCount !== selCount || this.data.allSel !== full)) this.setData({ selCount: selCount, allSel: full });") >= 0
  ); // 多选勾选保留（v1.630.0，账本回同步同族第五处漂移）：多选态只挂内存不落库——多选开着期间账本变更（她落账/通话灰字/另一实例改账），切走回来 onShow 条数门重装读账本，fresh 新对象天然丢 selected：勾选圈全空但 selCount 旧数挂着，multiDelete 的 filter(!m.selected) 不过滤任何条——0 条被删 saveHistory 原账照存，toast 虚报「已删除 N 条」（条数守卫/对位门只保消息形态不保多选态）。修法零新机制按位回填：账本条目无稳定唯一 id（ts 同毫秒可撞，按 ts 回填会过勾），与本门对位浅比较同口径（失败气泡只挂尾部/变更只有尾部追加与原地落账），cur[i].selected 原位落 merged[i]，selCount 数合并后真勾条数（multiOpen 开着且变了才 setData，账本里已不在的按真实存活回填计数随真值走）；微信多选切走回来勾选保留 同构。v1.666.0 allSel（「全选/取消全选」字）同随真值回填——按位保留可能恰好凑满整窗，只回填计数不回填字就虚挂
  ok(
    "sync.fin-align",
    chatSrc.indexOf("const aligned = this.alignLedgerSave(messages, messages.length - 1, false);") >= 0 &&
      chatSrc.indexOf("if (!a || !b || a.role !== b.role || a.ts !== b.ts) return false;") >= 0 &&
      chatSrc.indexOf("return !!(a.content && b.content && b.content.indexOf(a.content) === 0);") >= 0 &&
      chatSrc.indexOf("if (hit < 0) return fresh.concat([anchor], tail);") >= 0 &&
      chatSrc.indexOf("if (replaceTail) return fresh.slice(0, hit).concat([anchor], fresh.slice(hit + 1));") >= 0
  ); // 对位落账·helper 与发送口（v1.633.0，账本回同步同族第八钉）：回复轮链路的 saveHistory 覆写位落账前先读当前账本对位——窗口（迟滞 400–1200ms 起步/流式数分钟/重试 800ms）里另一实例（收起悬浮双实例栈）可追加或清空，裸存本地整本覆写=另一实例条目静默蒸发（双写丢数据，v1.605.0 边界条款明示挂起）。对位口径沿 v1.630/v1.632：无稳定 id（loadHistory 每次重编 id），role/content/ts 三元定身份；续写合并轮 content 放行「相等或账本原文是合并全文前缀」；锚在账里=本轮新内容接账本末尾（轮内已先入账的自发戏码去重、被覆写掉的同法补回），锚没了=清空/被删整轮重入账不蒸发。发送口同用此门（对位后的数组进 UI 与本轮上下文，情绪结算仍用本地口径零漂移）
  ok(
    "sync.fin-merge",
    chatSrc.indexOf("store.saveHistory(this.alignLedgerSave(msgs, msgs.length - 1, false));") >= 0 &&
      chatSrc.indexOf("this.requestAi(msgs, sysExtra, attempt0 + 1);") >= 0 &&
      chatSrc.indexOf("store.saveHistory(this.alignLedgerSave(clean, clean.length - 1, true));") >= 0 &&
      chatSrc.indexOf("store.saveHistory(this.alignLedgerSave(this.messages, anchorIdx, false));") >= 0
  ); // 对位落账·收尾三口接线（v1.633.0）：重试重存=失败气泡/「继续」条从未落库（saveHistory 滤 failed、__cont 落库前滤除），锚在账里就原样存（800ms 窗口另一实例追加全保留）且 requestAi 仍传 msgs 保持对象身份（续写轮 cont.msg 原地合并依赖同一对象，换账本深拷贝会丢合并）；续写合并=clean 尾气泡原位替换（replaceTail，另一实例追加的条目留在替换位之后）；正常落定=锚扫本轮他的消息（灰字 role:"pat"、卡片 role:"ai" 都不截走扫描），落定内容接账本末尾，账被清空则整轮重新入账——迟滞+流式几分钟窗口的双实例双写不再丢数据
  ok(
    "sync.preentry",
    (chatSrc.match(/store\.saveHistory\(this\.alignLedgerSave\(hist, hist\.length - 1, false\)\);/g) || []).length >= 7 &&
      chatSrc.indexOf("先入账对位落账（v1.634.0") >= 0
  ); // 先入账七口对位落账（v1.634.0，账本回同步同族第九钉·写账侧第二员）：骰子/名片/位置/歌/文件/链接/表情包七个先入账口的 saveHistory 都在迟滞/流式窗口内（ghost 打字三拍 await 之后、表情包 persistChatPhoto await 之后），窗口里页面可被收起（收起悬浮双实例栈）另一实例改账——裸存 hist（await 前冻结的旧镜像）整本覆写=另一实例条目静默蒸发（v1.633.0 修的是 finish 口，先入账口是同族下一层）。七口同接 alignLedgerSave：锚=刚 concat 的这张卡（还没落库，hit<0 接当前账本末尾，另一实例条目原样保留），清空/被删整口重入账不蒸发；卡片随 hist 进 setMessages 对位结果自然上屏；单实例恒零触发零伤
  ok(
    "sync.callin-align",
    (chatSrc.match(/this\.alignLedgerSave\(this\.messages\.concat\(missed\), this\.messages\.length, false\)/g) || []).length >= 2 &&
      chatSrc.indexOf("未接听对位落账（v1.634.0") >= 0
  ); // 未接听双口对位落账（v1.634.0 同族）：callinMiss 是 30s 振铃超时定时器到点——收起页照常后台落「未接听」（v1.532.0 起有意保留的窗口）、callinDecline 经 callBridge 拒接链可达，窗口里另一实例改账裸存 this.messages 旧镜像整本覆写=另一实例条目蒸发。双口同接 alignLedgerSave（锚=还没落库的这条灰字，hit<0 接当前账本末尾），对位结果同步 setMessages（另一实例条目即见即入）
  ok(
    "sync.photo-align",
    chatSrc.indexOf("照片描述对位落账（v1.634.0") >= 0 &&
      chatSrc.indexOf("x.role === m.role && x.imgPath === m.imgPath") >= 0 &&
      chatSrc.indexOf("fresh[hit].content = desc;") >= 0
  ); // 照片描述口对位落账（v1.634.0 同族）：describeLatestPhoto 识图两个 await（读文件+识图网络）后落账，窗口里另一实例改账裸存 this.messages 整本覆写=另一实例条目蒸发。被改写的是 content 本身（role/content/ts 三元对位不上），照片本体 imgPath 是稳定身份——按 role+imgPath 在当前账本原位补丁描述，其余条目原样保留；账里找不到（清空/被删）放弃本口落账（气泡描述仍在，回页重装按账本走）
  ok(
    "sync.userwin",
    chatSrc.indexOf("语音条对位落账（v1.635.0") >= 0 &&
      chatSrc.indexOf("fresh[hit].voicePath = path;") >= 0 &&
      chatSrc.indexOf("改稿窗口对位落账（v1.635.0") >= 0 &&
      chatSrc.indexOf("fresh[hit].content = draft;") >= 0
  ); // 用户窗口对位落账·改态两口（v1.635.0，账本回同步同族第十钉·写账侧第三员）：两个「窗口=用户停在某界面上」的改态口——语音条口（maybeSpeak 合成+写盘两个 await 窗口里挂 voicePath/played/voiceSec 三件套）与改稿口（saveEdit 半屏面板打字分钟级窗口里改 content+清语音 chip/译文+同步变体）都在窗口里裸存旧镜像整本覆写=另一实例条目蒸发。补丁口不走 alignLedgerSave（改的是属性/文案不是追加，role/content/ts 三元定位原位补丁，fresh 条目与内存对象分离只补本口字段防 selected/failed 页面字段漏进账本），账里找不到（窗口里被清空/被删）放弃本口落账不硬写回（语音条仍在气泡/改稿静默取消，回页重装按账本走）
  ok(
    "sync.userdel",
    (chatSrc.match(/删除确认窗对位落账（v1.635\.0/g) || []).length >= 2 &&
      (chatSrc.match(/fresh\.splice\(hit, 1\);/g) || []).length >= 2 &&
      chatSrc.indexOf("批删确认窗对位落账（v1.635.0") >= 0 &&
      chatSrc.indexOf("kept.length !== fresh.length) store.saveHistory(kept);") >= 0
  ); // 用户窗口对位落账·删除三口（v1.635.0 同族）：delUserMsg/delReply 单删与 multiDelete 批删的确认弹窗都是用户分钟级窗口，确认后裸存删完的 this.messages 整本覆写=窗口里另一实例条目蒸发。单删两口按改前三元在当前账本原位删除（fresh.splice），批删口勾选条目按三元逐条剔除（kept，一条都没找到=弹窗里被清空不落账）；账里找不到的放弃本口（页面同删即一致，不把旧镜像硬写回）
  ok(
    "sync.react-align",
    chatSrc.indexOf("回应对位落账（v1.636.0") >= 0 &&
      chatSrc.indexOf("fresh[hit].reaction = m.reaction;") >= 0 &&
      chatSrc.indexOf("已听对位落账（v1.636.0") >= 0 &&
      chatSrc.indexOf("fresh[hit].played = true;") >= 0 &&
      (chatSrc.match(/x\.role === m\.role && x\.content === m\.content && x\.ts === m\.ts/g) || []).length >= 4
  ); // 原地改态对位落账·三口（v1.636.0，账本回同步同族第十一钉·写账侧第四员前半）：贴回应（onReactTap 再点=取消）/撤回应（onReactRemove）/语音已听（playVoiceOf 首播点亮）三个同步口裸存 this.messages 整本覆写——口内无 await 但镜像有龄，另一实例（收起悬浮双实例栈 v1.512.0）的后台落账链（未接听 30s 灰字/流式 finish）落在本页上次对账之后，前台一直开着 v1.624 读侧门不触发，一存把别家条目覆写蒸发。三口 content 不变，role/content/ts 三元直配当前账本原位补丁本口字段（reaction/played），其余条目原样保留；账里找不到（被清空/被删）放弃本口落账（回应/浅色只挂页面，回页重装按账本走），不整对象替换防 selected 页面字段漏进账本
  ok(
    "sync.recall-align",
    (chatSrc.match(/x\.role === origin\.role && x\.content === origin\.content && x\.ts === origin\.ts/g) || []).length >= 3 &&
      chatSrc.indexOf("撤回对位落账（v1.636.0") >= 0 &&
      chatSrc.indexOf("fresh[hit].recalledAt = m.recalledAt;") >= 0 &&
      chatSrc.indexOf("if (editBack) fresh[hit].editBack = editBack;") >= 0 &&
      chatSrc.indexOf("变体切换对位落账（v1.636.0") >= 0 &&
      chatSrc.indexOf("fresh[hit].variantIndex = idx;") >= 0
  ); // 原地改态对位落账·content 改写两口（v1.636.0 同族后半）：撤回（recallMsg 把 content 本身改写成灰字+清 imgPath/videoPath/voicePath/quote+editBack 另挂）与变体切换（onVariantSwipe 把 content 替换成切中的变体）都是 content 被本口改写的改态口——三元身份取改前/切换前快照（改前 content 在账本里才找得到），在当前账本原位补丁本口字段组（撤回五清+recalled/recalledAt/editBack；变体 content+variantIndex，variants 数组不动），其余条目原样保留；账里找不到放弃本口落账不硬写回（灰字/新变体仍挂页面，回页重装按账本走）。origin 计数 ≥3 含 v1.635.0 改稿口同款改前三元快照（见 sync.userwin）
  ok(
    "sync.send-family",
    (chatSrc.match(/对位落账（v1\.637\.0/g) || []).length >= 13 &&
      chatSrc.indexOf("挂断交接对位落账（v1.637.0") >= 0 &&
      chatSrc.indexOf("hist = this.alignLedgerSave(hist, anchorIdx, false);") >= 0 &&
      chatSrc.indexOf("对位锚=第一条新内容") >= 0
  ); // 他侧发送口族对位落账（v1.637.0，账本回同步同族第十二钉·写账侧第五员）：v1.633 收编收尾四口/v1.634 先入账十口/v1.635 用户窗五口/v1.636 改态五口之后，还有「他自己发东西」的十三个口同形裸存——收藏再发四口（收藏表情 sendSticker 再发/收藏图片/收藏视频/收藏文件，persistChatPhoto 拷贝 IO 窗）、选择回调三口（选位置 wx.chooseLocation 回调/选文件拷贝窗/相册批发识图+落盘两 await 窗）、浮层四口（名片浮层分钟级窗/歌单浮层窗/骰子猜拳镜像龄/按住说话语音转写+上传窗）、表情发送口（拷贝窗）、挂断通话交接口（consumeCallTranscript，通话分钟级窗——收起悬浮栈通话中聊天页仍可用 v1.512.0，最长窗口）。十二口锚=刚 concat 的这张卡（hit<0 接当前账本末尾，另一实例条目原样保留，清空/被删整口重入账不蒸发）；挂断口 desired 是多条新内容（转录原话块+时长灰字），锚必须取首条新内容（anchorIdx=镜像长，空原话时=灰字）——锚取灰字时 hit<0 路径只回 fresh.concat([灰字])，原话块整段从账本掉出去（v1.601.0 落库语义反被本口对位破坏）；对位后的 hist 同进 setMessages 与 lastSeen 推进（v1.601.0 未读堆不标口径原样）；十二口 requestAi 同传对位后的数组（另一实例条目即见即入本轮上下文，v1.633 发送口口径；applyUserTurn 结算仍用本地 messages 页面视角零漂移）
  ok(
    "sync.blind-idx",
    (function () {
      const fd639 = require("fs").readFileSync(__dirname + "/../miniprogram/utils/feed.js", "utf8");
      const mm639 = require("fs").readFileSync(__dirname + "/../miniprogram/utils/momentsMine.js", "utf8");
      const fav639 = require("fs").readFileSync(__dirname + "/../miniprogram/pages/favorites/favorites.js", "utf8");
      return fd639.indexOf("function sameCmt(c, snap)") >= 0 &&
        fd639.indexOf("function relocCmt(arr, i, snap)") >= 0 &&
        fd639.indexOf("function removeComment(id, idx, snap)") >= 0 &&
        fd639.indexOf("function addReply(id, idx, text, now, snap)") >= 0 &&
        mm639.indexOf("function delReply(id, idx, snap)") >= 0 &&
        mm639.indexOf("function delHerComment(id, idx, snap)") >= 0 &&
        fav639.indexOf("function locateFav(favs, idx, snap)") >= 0 &&
        fav639.indexOf("const hit = locateFav(favs, this.data.noteIdx, this.data.noteSnap);") >= 0 &&
        fav639.indexOf("i = locateFav(favs, index, snap);") >= 0;
    })()
  ); // 窗前下标盲用收编（v1.639.0，账本回同步同族第十四钉·跨域第二员：聊天账本→朋友圈评论区+收藏账本）：v1.618 背景/v1.624 内容态/v1.626 草稿/v1.630 勾选/v1.631 清空挂账/v1.632 搜索跳转/v1.633 回复轮四口/v1.634 先入账+未接听+识图十口/v1.635 用户窗口五口/v1.636 改态五口/v1.637 他侧发送十三口之后写账侧收官、v1.638 记忆提炼结算口（跨域第一员）之后，全仓账本域「读→窗→save」链再无整本覆写位，但还有八个口的窗前下标盲用同根：朋友圈评论区与收藏账本的单点改口不吃整本覆写（落账函数本就 load→单点改→save），但身份锚是窗前下标——她的动态删评论/楼中楼回复（确认弹窗与回复输入框分钟级窗，各两调用位）、我的动态删自己的回复/楼主删她的评论（确认弹窗分钟级窗）、收藏笔记改条（编辑面板分钟级窗）/长按删除（确认弹窗分钟级窗）。窗里另一实例增删条目则窗前 idx 错位：盲删错行（把别人的楼删了/把插话删了）、回复贴错楼（reply:1 guard 恰好还放行）、改条改错、splice 越界炸页。修法（零新机制，快照对位同族换形）：长按/点回复/开面板时抓身份快照（评论区 {text,at|ts,reply} 全同才算同条；收藏 savedAt 创建戳不动+旧条 role+content+ts 三元兜底，v1.632 搜索跳转同款），确认/保存/发送时原位全同直接用、否则向外就近重定位，找不到（窗里已被删/整表清了）放弃本口不硬删错行不落错楼不硬写（改条 toast 后 refresh 回显当下账，放弃落账 v1.635 同款）；收藏快照对位 helper locateFav 原位向外扩找，评论区共用 sameCmt/relocCmt（feed 与 momentsMine 各一份，字段 at/ts 各按自家账形）。边界：snap 缺省走旧盲下标（老调用兼容）、她侧楼中楼回复注入（momentsMine.addReply 无下标口）与搜索过滤无关的页面展示态原样、八口页面动作语义不变（只换定位姿势）
  ok(
    "sync.regen-align",
    chatSrc.indexOf("摘原回复前先读当下账本") >= 0 &&
      chatSrc.indexOf('x.role === "ai" && x.content === m.content && x.ts === m.ts') >= 0 &&
      chatSrc.indexOf("if (hit >= 0) store.saveHistory(fresh.slice(0, hit).concat(fresh.slice(hit + 1)));") >= 0 &&
      chatSrc.indexOf("store.saveHistory(next.history);") < 0
  ); // 重答口对位摘除（v1.641.0，账本回同步同族第十六处漂移·聊天域回锅续钉）：长按重答开局摘原回复此前拿窗前镜像 prepareRegeneration 的 slice(0,-1) 整本覆写——v1.637 收官声明（残余 saveHistory 位全为对位/补丁/剔除形状）漏网的镜像截断位：页面开着时另一实例（收起悬浮双实例栈 v1.512.0）落的账（未接听灰字/结算落定）被整本冲掉，且清空后重答会把整本旧镜像复活进账本（v1.633 发送口清空口径=只本轮重入账）。修法（零新机制，对位同族换形）：fresh 里 role/content/ts 三元倒序定位（页尾这条=最近一次同文，同 alignLedgerSave 扫描方向）原位摘除单条，另一实例条目保留在摘除位之后；找不到（原回复已被别家撤回/账已清）放弃本口落账（v1.636 找不到不硬写口径），新回复由落定对位接账本末尾。requestAi 仍传窗前镜像历史：变体 turnId/落定锚（prev.id===turnId）依赖镜像序，单实例语义不变
  ok(
    "sync.retry-fresh",
    chatSrc.indexOf("this.requestAi(store.loadHistory() || []);") >= 0 &&
      chatSrc.indexOf("const history = this.messages.slice(0, this.messages.indexOf(m));") < 0
  ); // 失败气泡重试口删裸存（v1.641.0 同族·第二口）：失败气泡从未落库（store.saveHistory 滤 failed，v1.633 已钉「账本里没有要删的东西」），窗前镜像 slice(0, indexOf(m)) 整本覆写只为删一条账里没有的条目=纯遗留覆写位——镜像龄窗里另一实例落的账整本被冲掉，老失败气泡混在中间时其后成功消息也整段蒸发（截断覆写的另一面）。修法（零新机制，一行删写）：重试上下文改传当下账本（v1.633 发送口「即见即入」口径），顺带不再把历史失败气泡混进 LLM 上下文；页面态由 setMessages 从账本换装（view=账）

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

  // meinfo.wxml 审计：微信「头像昵称填写能力」原生节点（v1.429.12 自设置页迁个人信息卡页）
  const meWxml = fsV.readFileSync(__dirname + "/../miniprogram/pages/meinfo/meinfo.wxml", "utf8");
  ok("me.card-nodes", meWxml.indexOf('open-type="chooseAvatar"') >= 0 && meWxml.indexOf("bindchooseavatar=\"onMeAvatar\"") >= 0 && meWxml.indexOf('type="nickname"') >= 0);
  // chat.wxml 审计：右侧头像跟随（有图用图，无图回退灰人像——v1.431.0 微信同构，「我」字块退役）
  const chatWxml = fsV.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf8");
  ok("me.chat-avatar", chatWxml.indexOf("{{meAvatar}}") >= 0 && chatWxml.indexOf("avatar-fb") >= 0); // 有图用图、无图回退灰人像 SVG（同 ai-avatar 兜底款）
  // 导航右上 … 按钮退役（v1.431.1 微信同构）：与平台胶囊同位被盖死，微信人聊右上角无按钮，资料页入口走 AI 头像点击
  ok("me.nav-more-retired", chatWxml.indexOf("nav-more") < 0 && chatWxml.indexOf("weui-icon-more") < 0 && chatWxml.indexOf('bindtap="goProfile"') < 0 && chatWxml.indexOf("nav-title") >= 0);
  // 输入法救生（v1.431.2）：逐键 wx.setStorageSync 打字线程同步写盘真机卡死——草稿防抖落盘+隐藏/销毁冲刷兜底，键盘发送 confirm-hold 发完不收
  const chatJsInput = fsV.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8");
  const chatWxssFe = fsV.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf8");
  ok("me.ime-draft-debounce", chatJsInput.indexOf("store.saveDraft(e.detail.value)") < 0 && chatJsInput.indexOf("this._draftTimer") >= 0 && chatJsInput.indexOf("flushDraft") >= 0 && chatJsInput.indexOf("onHide()") >= 0);
  ok("me.ime-confirm-hold", chatWxml.indexOf("confirm-hold=\"{{true}}\"") >= 0 && chatWxml.indexOf("confirm-type=\"send\"") >= 0);
  // 用户气泡即时上屏（v1.431.3，微信同构）：send 内 setMessages(messages) 必须先于 requestAi——
  // 气泡渲染原来在 requestAi 深处，睡觉门静默 return 时消息「发出即蒸发」，迟滞期也有按了没反应的洞
  ok("me.bubble-instant-send", chatJsInput.indexOf("this.setMessages(aligned);\n    this.scrollBottom(true);\n    this.runChatFx(text); // 关键词彩蛋（v1.531.0）：发出即触发，不等她回（微信同款）\n    this.requestAi(aligned, draft.quoteExtra);") >= 0); // v1.633.0 起发送口对位落账，上屏/请求同用对位后的数组（即时上屏语义不变）
  // 受控同值同步（v1.431.6）：非受控下 data.inputText 滞留空串，打字期间任何 setData（首键
  // hasInput/表情面板）复渲染时 value 属性按旧值重设，原生 textarea 已输入内容被冲掉。
  // onInput 必须同值回写 inputText（与原生显示逐字一致，diff 零变化
  // 不重建组件），且同一次 setData 带上 hasInput
  ok("me.input-controlled-sync", /onInput\(e\) \{[\s\S]*?const value = e\.detail\.value \|\| "";[\s\S]*?this\.setData\(\{ inputText: value, hasInput: !!(?:!!)?value \}\);/.test(chatJsInput) && chatJsInput.indexOf("打字期间任何 setData") >= 0);

  // ---- fe.*：全屏输入（v1.545.0，微信 全屏输入 同构）----
  // 断形：输入框 auto-height 到 200rpx 就封顶——长文写下去只能在两三行高的小框里挪光标
  // 看前不着村后不着后，微信同场景输入框折行后右侧浮出「全屏显示」钮，点开全屏白底大字
  // 接着写。触发与开关（fe.btn）+ 全屏页壳（fe.page）两钉
  ok("fe.btn", chatWxml.indexOf('wx:if="{{inputTall}}" class="full-btn" bindtap="openFullEdit"') >= 0 && chatJsInput.indexOf("inputTall: false, // 全屏输入钮") >= 0 && chatJsInput.indexOf("syncInputTall(value) {") >= 0 && chatJsInput.indexOf("value.length >= 30 || (value.match(/\\n/g) || []).length >= 1") >= 0 && chatJsInput.indexOf("if (tall !== this.data.inputTall) this.setData({ inputTall: tall });") >= 0 && chatJsInput.indexOf("openFullEdit() {") >= 0 && chatJsInput.indexOf("closeFullEdit() {") >= 0 && chatJsInput.indexOf('this.syncInputTall(""); // 发出即收全屏钮（v1.545.0）') >= 0 && chatJsInput.indexOf("this.syncInputTall(m.editBack); // 回填长文同刷全屏钮（v1.545.0）") >= 0, "全屏输入·触发与开关（chat.wxml/js，v1.545.0）：微信 全屏输入 同构——onInput 后 syncInputTall 判折行（换行≥1 或长文≥30 字近似微信 textarea 折行触发），翻档才 setData（受控回写口径不碰 inputText 不杀 IME）；全屏钮挂笑脸右侧 56rpx 紧凑档（微信同位），发出清空/撤回重新编辑回填同刷钮态；openFullEdit/closeFullEdit 开关全屏页，草稿同步走 onInput 同一受控链（v1.431.6 契约零改）");
  ok("fe.page", chatWxml.indexOf('wx:if="{{fullEdit}}" class="fe-page"') >= 0 && chatWxml.indexOf('class="fe-input" value="{{inputText}}" bindinput="onInput" focus') >= 0 && chatWxml.indexOf('class="fe-done" bindtap="closeFullEdit"') >= 0 && chatWxssFe.indexOf(".fe-page {") >= 0 && chatWxssFe.indexOf("z-index: 320;") >= 0 && chatWxssFe.indexOf(".fe-done {") >= 0 && chatWxssFe.indexOf("background: #07c160;") >= 0 && chatWxssFe.indexOf(".full-btn {") >= 0, "全屏输入·全屏编辑页（chat.wxml/wxss，v1.545.0）：微信 全屏输入 同构——白底 fe-page 盖全屏（z 320 同浮层家族），textarea 顶起大字接着写（34rpx 同正文、value 受控绑定 onInput 同链），「完成」绿胶囊（#07c160 同发送绿家族）右下收回输入栏——发出仍在主输入栏（微信同款），草稿防抖/受控契约全在原链");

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
  // 视频动态（v1.469.0，微信相册混选同构）：纯视频+文字，图文/视频互斥，temp 落盘 id-v.ext
  fsmCalls.unlinked.length = 0;
  const pv1 = await momentsMine.add("看我拍的", [], 1700000002000, "D:/tmp/v.MOV");
  ok("mm.add-video", pv1 && pv1.video === "D:/u/aigf_moment/me1700000002000-v.mov" && pv1.images.length === 0); // 拷盘+小写扩展名+不带图
  const pv2 = await momentsMine.add("", [], 1700000003000, "D:/tmp/v2.mp4");
  ok("mm.add-video-only", pv2 && pv2.text === "" && pv2.video === "D:/u/aigf_moment/me1700000003000-v.mp4"); // 纯视频无文字可发
  const pv3 = await momentsMine.add("纯文字兜底", [], 1700000004000, "");
  ok("mm.add-video-empty", pv3 && pv3.text === "纯文字兜底" && !pv3.video); // videoPath 空走旧图文口径不变
  ok("mm.remove-video-unlink", momentsMine.remove("me1700000002000") === true && fsmCalls.unlinked.indexOf("D:/u/aigf_moment/me1700000002000-v.mov") >= 0); // 视频文件一并清
  const mm681 = require("fs").readFileSync(__dirname + "/../miniprogram/utils/momentsMine.js", "utf-8");
  ok("mm.dir-ensure", mm681.indexOf("function ensureDir(done) {") >= 0 && mm681.indexOf("ensureDir(() => next());") >= 0 && mm681.indexOf("ensureDir(() => {") >= 0 && mm681.indexOf('fsm().mkdir({ dirPath: DIR, recursive: true, complete: () => done() });') >= 0, "动态媒体目录确保（v1.681.0，同 chat.js TTS/commitVoice mkdir 前置同族）：DIR /aigf_moment 全仓无人 mkdir——全新安装第一次发动态 copyFile 对不存在目录直炸（图文口每张 fail 跳过=发出无图动态、视频口 fail 空串拒发+toast 重试永远炸死循环）；copyImages/copyVideo 两口共用 ensureDir 先行，上方 mm.add-images/mm.add-video 行为链同步验证（漏 mkdir 时 mock TypeError 整套挂）");
  // 所在位置（v1.474.0，微信发朋友圈带「所在位置」同构）：第五参 loc 随动态落账，
  // 坐标守卫同 messageComposer v1.473.0——非法值丢坐标降级纯文字，name 必填
  const pl1 = await momentsMine.add("带位置", [], 1700000005000, "", { name: "西湖", address: "杭州", lat: 30.24, lon: 120.15 });
  ok("mm.add-loc", pl1 && pl1.loc && pl1.loc.lat === 30.24 && pl1.loc.lon === 120.15); // 真实 POI 坐标随卡落账
  const pl2 = await momentsMine.add("坏位置", [], 1700000006000, "", { name: "极点", address: "", lat: 999, lon: "abc" });
  ok("mm.add-loc-dirty", pl2 && pl2.loc && pl2.loc.name === "极点" && pl2.loc.lat === undefined && pl2.loc.lon === undefined); // 越界/非数坐标丢整块
  const pl3 = await momentsMine.add("无名", [], 1700000007000, "", { address: "只有地址", lat: "", lon: 0 });
  ok("mm.add-loc-noname", pl3 && !pl3.loc); // 缺名/空串坐标（防 Number("")===0 伪造 (0,0)）整块丢弃
  // 置顶（v1.477.0，微信长按自己朋友圈→置顶 同构）：setPinned 落/删 pinned 字段（取消即删，
  // 账形归一），load 白名单只收 1
  ok("mm.pin", momentsMine.setPinned("me1700000005000", true) === 1 && momentsMine.load().find((x) => x.id === "me1700000005000").pinned === 1 && momentsMine.setPinned("me1700000005000", false) === 1 && momentsMine.load().find((x) => x.id === "me1700000005000").pinned === undefined, "置顶/取消置顶（momentsMine.setPinned）：置顶落 pinned:1、取消 delete 字段（sanitize 只收 1，未置顶无 pinned 账形归一），找不到 id 返回 0");
  // 私密动态（v1.485.0，微信发朋友圈「谁可以看→私密」同构）：add 第六参 vis=1 落账，
  // sanitize 只收 1——手改 vis:2 视作公开无字段（账形归一同 pinned 口径）
  const mv1 = await momentsMine.add("只有我能看", [], 1700000008000, "", null, 1);
  ok("mm.vis-add", mv1 && mv1.vis === 1 && momentsMine.load().find((x) => x.id === "me1700000008000").vis === 1, "私密动态落账（momentsMine.add 第六参 vis，v1.485.0）：vis===1 随动态入库（微信发朋友圈选「私密」同构），公开动态不落字段；图文/视频两分支都带 vis");
  storage.aigf_moments_mine[storage.aigf_moments_mine.length - 1].vis = 2;
  ok("mm.vis-san", momentsMine.load().find((x) => x.id === "me1700000008000").vis === undefined, "私密标白名单（momentsMine.sanitize，v1.485.0）：vis 只认 1，其余值（手改 2/负数）视作公开无字段——账形归一，公开态永不残留脏标记");
  // 编辑动态文字（v1.486.0，微信长按自己朋友圈→编辑 同构）：edit 只改 text，其余账全保留
  momentsMine.setPinned("me1700000008000", true);
  storage.aigf_moments_mine[storage.aigf_moments_mine.length - 1].hr = { ts: 5, like: 1, comments: [{ text: "夸", ts: 5 }] };
  ok("mm.edit", momentsMine.edit("me1700000008000", "改过的话") === 1
    && momentsMine.load().find((x) => x.id === "me1700000008000").text === "改过的话"
    && momentsMine.load().find((x) => x.id === "me1700000008000").edited === 1
    && momentsMine.load().find((x) => x.id === "me1700000008000").pinned === 1
    && momentsMine.load().find((x) => x.id === "me1700000008000").hr.like === 1
    && momentsMine.edit("me1700000008000", "  ") === 0
    && momentsMine.edit("me-no", "x") === 0, "编辑动态文字（momentsMine.edit，v1.486.0）：改文字落 edited:1（微信编辑朋友圈时间旁「已编辑」同构），位置/置顶/她的互动账（hr）全保留（微信同款编辑只改文字赞评不动）；纯文字动态编成空白拒收返回 0（没图没视频不能编成空条），找不到 id 返回 0");
  storage.aigf_moments_mine.push({ id: "me486", at: 6, text: "配图", images: ["a.jpg"] });
  ok("mm.edit-empty", momentsMine.edit("me486", "") === 1 && momentsMine.load().find((x) => x.id === "me486").text === "" && momentsMine.load().find((x) => x.id === "me486").edited === 1, "带图动态编成空文字放行（momentsMine.edit，v1.486.0）：纯图动态本来就没字（微信同款），空文字拒收只限没图没视频的纯文字条");
  storage.aigf_moments_mine[storage.aigf_moments_mine.length - 1].edited = 2;
  ok("mm.edit-san", momentsMine.load().find((x) => x.id === "me486").edited === undefined, "已编辑标白名单（momentsMine.sanitize，v1.486.0）：edited 只认 1，其余值（手改 2/负数）视作未编辑无字段——账形归一，未编辑态永不残留脏标记");
  // 删动态连带清通知（v1.484.0，微信 动态删了消息页对应通知条跟着消失 同构）
  const storeHere = require("../miniprogram/utils/store");
  storage.aigf_moments_mine = [{ id: "me484", at: 5, text: "要删的", images: [] }];
  storage.aigf_moment_notice = [
    { postId: "me484", kind: "like", text: "", ts: 30, read: 0 },
    { postId: "me484", kind: "comment", text: "夸夸", ts: 20, read: 0 },
    { postId: "me900", kind: "like", text: "", ts: 10, read: 0 }
  ];
  ok("mm.rm-notice", momentsMine.remove("me484") === true && storeHere.loadMomentNotice().every((n) => n.postId !== "me484") && storeHere.loadMomentNotice().length === 1 && momentsMine.remove("me484") === false, "删动态连带清通知（momentsMine.remove + store.dropMomentNoticeByPost）：删除成功时该动态的全部通知一并清掉（微信动态删了消息页对应条目跟着消失——账里留着只会点开落空），别的动态通知不动，重复删返回 false 不再清");
  // 删除自己的楼中楼回复（v1.479.0，微信长按自己的评论→删除 同构）：只删 reply:1 的我的
  // 回复行——她的评论（无 reply）/她的回回（reply:2）不是我的楼，删不得
  storage.aigf_moments_mine = [{ id: "me479", at: 1, text: "我的动态", images: [], hr: { ts: 1, like: 1, comments: [
    { text: "她评", ts: 1 },
    { text: "我回", ts: 2, reply: 1 },
    { text: "她回回", ts: 3, reply: 2 }
  ] } }];
  ok("mm.del-reply", momentsMine.delReply("me479", 0) === 0
    && momentsMine.delReply("me479", 2) === 0
    && momentsMine.delReply("me479", 1) === 1
    && momentsMine.load()[0].hr.comments.length === 2
    && momentsMine.load()[0].hr.comments[0].text === "她评"
    && momentsMine.load()[0].hr.comments[1].text === "她回回"
    && momentsMine.delReply("me999", 0) === 0, "长按删除自己的回复（momentsMine.delReply）：idx=0 她的评论/idx=2 她的回回都拒删（别人的话删不得），idx=1 我的回复行真删剩她评/她回回两条，找不到动态返回 0");
  // 楼主删除她的评论（v1.494.0，微信自己动态长按别人评论→删除 楼主特权 同构）：只删她的行
  // （无 reply / reply:2）——我的回复（reply:1）归 delReply，别在这误删
  storage.aigf_moments_mine = [{ id: "me494", at: 1, text: "我的动态", images: [], hr: { ts: 1, like: 1, comments: [
    { text: "她评", ts: 1 },
    { text: "我回", ts: 2, reply: 1 },
    { text: "她回回", ts: 3, reply: 2 }
  ] } }];
  ok("mm.del-hercmt", momentsMine.delHerComment("me494", 1) === 0
    && momentsMine.delHerComment("me494", 0) === 1
    && momentsMine.load()[0].hr.comments.length === 2
    && momentsMine.load()[0].hr.comments[0].text === "我回"
    && momentsMine.delHerComment("me494", 1) === 1
    && momentsMine.load()[0].hr.comments.length === 1
    && momentsMine.load()[0].hr.comments[0].text === "我回"
    && momentsMine.delHerComment("me999", 0) === 0, "楼主删除她的评论（momentsMine.delHerComment）：idx=1 我的回复拒删（reply:1 归 delReply 不误删），idx=0 她的评论真删、再 idx=1 她的回回真删剩我回一条（楼主特权两种她的行都能清），找不到动态返回 0");
  // v1.639.0 账本回同步同族（窗前下标盲用收编）：确认弹窗分钟级窗里另一实例插过评论，
  // 窗前 idx 错位——原位不符按长按快照 {text,ts,reply} 就近重定位，找不到放弃不硬删错行
  storage.aigf_moments_mine = [{ id: "me639", at: 1, text: "我的动态", images: [], hr: { ts: 1, like: 1, comments: [
    { text: "插话", ts: 9 },
    { text: "她评", ts: 1 },
    { text: "我回", ts: 2, reply: 1 },
    { text: "她回回", ts: 3, reply: 2 }
  ] } }];
  ok("mm.snap-reloc", momentsMine.delReply("me639", 1, { text: "我回", ts: 2, reply: 1 }) === 1
    && momentsMine.load()[0].hr.comments.length === 3
    && momentsMine.load()[0].hr.comments[1].text === "她评"
    && momentsMine.load()[0].hr.comments[2].text === "她回回"
    && momentsMine.delHerComment("me639", 1, { text: "她评", ts: 1, reply: 0 }) === 1
    && momentsMine.load()[0].hr.comments.length === 2
    && momentsMine.delReply("me639", 0, { text: "已删的", ts: 0, reply: 1 }) === 0
    && momentsMine.load()[0].hr.comments.length === 2, "窗前下标盲用收编·我的动态楼中楼口（momentsMine.delReply/delHerComment，v1.639.0 账本回同步同族）：确认弹窗分钟级窗里另一实例插过评论，窗前 idx 错位——原位不符按长按快照 {text,ts,reply} 就近重定位（删对行不误删别的行），快照在窗里已被删放弃本口不硬删错行");
  delete storage.aigf_moments_mine;
  // 决策器重建保真（v1.477.0）：hermoments.react/herreply.herAnswer 决策落账重建 post 时
  // 原来只挑 {id,at,text,images,hr}，把 video（v1.469）/loc（v1.474）在她互动那一刷全洗掉、
  // 动态掉成纯文字——改为 Object.assign({}, p, {...}) 全量带过只覆盖决策账
  const hmSrc = fsV.readFileSync(__dirname + "/../miniprogram/utils/hermoments.js", "utf8");
  const hrSrc = fsV.readFileSync(__dirname + "/../miniprogram/utils/herreply.js", "utf8");
  ok("mm.wash-keep", hmSrc.indexOf("Object.assign({}, p,") >= 0 && hmSrc.indexOf("return { id: p.id, at: at, text: p.text, images: p.images") < 0 && hrSrc.indexOf("Object.assign({}, p,") >= 0 && hrSrc.indexOf("return { id: p.id, at: p.at, text: p.text, images: p.images") < 0, "决策器重建保真（hermoments.react/herreply.herAnswer）：墓碑/反应/回回三处重建改 Object.assign({}, p, {决策账覆盖})——p 来自 load() 白名单，video/loc/pinned 等字段不再在她互动落账时被洗掉");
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
  const mJson = JSON.parse(fsV.readFileSync(__dirname + "/../miniprogram/pages/moments/moments.json", "utf8"));
  ok("pm.pull-refresh", mJson.enablePullDownRefresh === true);
  const mJs = fsV.readFileSync(__dirname + "/../miniprogram/pages/moments/moments.js", "utf8");
  ok("pm.refresh-handler", mJs.indexOf("onPullDownRefresh()") >= 0 && mJs.indexOf("wx.stopPullDownRefresh()") >= 0);
  ok("pm.pick-media", mJs.indexOf("wx.chooseMedia") >= 0 && mJs.indexOf("sizeType: [\"compressed\"]") >= 0);
  ok("pm.mix-mine", mJs.indexOf("momentsMine.load()") >= 0 && mJs.indexOf("kind: \"mine\"") >= 0);
  const mWxml = fsV.readFileSync(__dirname + "/../miniprogram/pages/moments/moments.wxml", "utf8");
  ok("pm.camera-node", mWxml.indexOf("bindtap=\"onCamera\"") >= 0);
  ok("pm.grid-node", mWxml.indexOf("class=\"imgs") >= 0 && mWxml.indexOf("wx:for=\"{{item.images}}\"") >= 0);
  ok("pm.longpress-del", mWxml.indexOf("bindlongpress=\"onPostLongPress\"") >= 0); // v1.476.0 长按热区上移容器，同域改锚
  // v1.412.0 评论名换预拼 label（refresh 里用 meName/name 拼「我：/她：/xx 回复 xx：」），
  // v1.508.0 拆 nameSeg/restSeg 点名字进相册——昵称正确性的钉改到 moments.js 的 nameSeg 拼接上
  ok("pm.me-attrib", mWxml.indexOf("{{meName}}觉得赞") >= 0 && mWxml.indexOf("{{c.nameSeg}}") >= 0 && mWxml.indexOf("{{c.restSeg}}") >= 0 && mJs.indexOf("nameSeg: c.reply === 1 ? this.data.name : this.data.meName") >= 0 && mJs.indexOf('? " 回复 " + this.data.meName + "："') >= 0 && mJs.indexOf('? " 回复 " + this.data.name + "："') >= 0 && mJs.indexOf("nameSeg: c.reply === 1 ? this.data.meName : this.data.name") >= 0 && mWxml.indexOf("{{album === 'her' ? name : meName}}") >= 0); // v1.482.0 封面署名改三态、v1.508.0 昵称拆段，同域改锚
  const mmSrc = fsV.readFileSync(__dirname + "/../miniprogram/utils/momentsMine.js", "utf8");
  ok("pm.key-audit", mmSrc.indexOf("aigf_moments_mine") >= 0 && mJs.indexOf("momentsMine.load()") >= 0); // key 常量在 util 里，页面经 util 读写
  // v1.469.0 视频动态：页面选媒体/预览/发表/渲染全链钉
  ok("pm.pub-video-wire", mJs.indexOf("pubVideo: \"\"") >= 0 && mJs.indexOf("mediaType: [\"image\", \"video\"]") >= 0 && mJs.indexOf("f.fileType === \"video\"") >= 0 && mJs.indexOf(".add(this.data.pubText, this.data.pubImages, undefined, this.data.pubVideo, this.data.pubLoc, this.data.pubVis)") >= 0 && mJs.indexOf("onPubRemoveVideo()") >= 0 && mJs.indexOf("video: p.video || \"\"") >= 0);
  ok("pm.post-video-wxml", mWxml.indexOf('wx:if="{{item.video}}"') >= 0 && mWxml.indexOf("class=\"post-video\"") >= 0 && mWxml.indexOf('wx:elif="{{item.images && item.images.length}}"') >= 0);
  ok("pm.pub-video-wxml", mWxml.indexOf('wx:if="{{pubVideo}}"') >= 0 && mWxml.indexOf("bindtap=\"onPubRemoveVideo\"") >= 0 && mWxml.indexOf("pubText || pubImages.length || pubVideo") >= 0);
  const mWxss = fsV.readFileSync(__dirname + "/../miniprogram/pages/moments/moments.wxss", "utf8");
  ok("pm.wxss-video", mWxss.indexOf(".post-video") >= 0 && mWxss.indexOf(".pub-video") >= 0);
  // 所在位置（v1.474.0，微信发朋友圈带「所在位置」同构）：面板选位链 + 动态位置行点开地图
  ok("pm.pub-loc-wire", mJs.indexOf("pubLoc: null") >= 0 && mJs.indexOf("onPubLoc()") >= 0 && mJs.indexOf("wx.chooseLocation") >= 0 && mJs.indexOf(".add(this.data.pubText, this.data.pubImages, undefined, this.data.pubVideo, this.data.pubLoc, this.data.pubVis)") >= 0 && mJs.indexOf("onPubClearLoc()") >= 0 && mJs.indexOf("loc: p.loc || null") >= 0); // 选位/发表带位/三路重置/渲染映射（v1.485.0 同域改锚 add 六参）
  ok("pm.pub-top-js", mJs.indexOf("this.refresh();") < mJs.indexOf("wx.pageScrollTo({ scrollTop: 0, duration: 0 });") && mJs.indexOf("wx.pageScrollTo({ scrollTop: 0, duration: 0 });") >= 0, "发完回顶（moments.js onPubSend，v1.487.0）：发表成功落账 refresh 后 pageScrollTo scrollTop:0 duration:0——新动态渲染在时间流顶部（置顶分桶照旧最前），翻到中下部发表后停在原处=刚发的看不见还以为自己没发出去（微信发完朋友圈回列表最上同款，无滚动动画立即到位）");
  ok("pm.time-rel", mJs.indexOf('"刚刚"') >= 0 && mJs.indexOf('+ "分钟前"') >= 0 && mJs.indexOf('+ "小时前"') >= 0 && mJs.indexOf('diff >= 0 && diff < 3600000') >= 0 && mJs.indexOf('diff >= 0 && diff < 86400000') >= 0 && mJs.indexOf('"昨天 " + hm') >= 0, "相对时间（moments.js fmtTime，v1.488.0）：24 小时内显「刚刚/N分钟前/N小时前」（微信朋友圈当天动态相对化同构，翻旧动态才落绝对日期），同一天内分界 1 小时/24 小时，diff>=0 守卫钟差未来时间戳不落负数小时；跨自然日立即落「昨天 HH:mm」（昨天 23:50 发的今天 00:05 看不显相对，微信同款边界），今年 M月D日/往年 年+月日 旧链零改；动态时间轴与通知浮层时间共用同函数");
  ok("pm.scroll-more", mJs.indexOf("renderN: feed.RENDER_N") >= 0 && mJs.indexOf("onReachBottom() {") >= 0 && mJs.indexOf("renderN: this.data.renderN + feed.RENDER_N") >= 0 && (mJs.match(/slice\(-this\.data\.renderN\)/g) || []).length === 2, "滚动加载更多（moments.js，v1.489.0）：时间流截断窗口 renderN 进 data（初始一页 feed.RENDER_N），onReachBottom 每次追加一页再 refresh——她的动态/我的动态两本账截断都吃它（动态攒过一页后时间流下段被截掉且无入口提示，只能在相册翻老动态；微信朋友圈滚到底静默追加同构，无 loading 行，截到头 slice 全量自然收敛）；相册年份分组/置顶分桶挂在最终 view 顺序上追加后照常正确");
  ok("pm.pin-tag-wxml", mWxml.indexOf("{{item.pinned ? '置顶' : item.time}}") >= 0, "置顶标（moments.wxml post-time，v1.490.0）：置顶动态时间行显灰字「置顶」替代时间（微信置顶动态同款——置顶条只有排序没有标，看不出哪条置顶了），已编辑/仅自己可见标并列共存互不影响");
  ok("pm.pub-loc-wxml", mWxml.indexOf("bindtap=\"onPubLoc\"") >= 0 && mWxml.indexOf("所在位置") >= 0 && mWxml.indexOf("catchtap=\"onPubClearLoc\"") >= 0);
  ok("pm.post-loc-wxml", mWxml.indexOf('wx:if="{{item.loc}}"') >= 0 && mWxml.indexOf("class=\"post-loc\"") >= 0 && mWxml.indexOf("bindtap=\"onPostLocTap\"") >= 0);
  ok("pm.loc-open", mJs.indexOf("onPostLocTap(e)") >= 0 && mJs.indexOf("wx.openLocation") >= 0 && mJs.indexOf("!Number.isFinite(lat) || !Number.isFinite(lon)") >= 0); // 无坐标自守卫不可点
  ok("pm.wxss-loc", mWxss.indexOf(".pub-loc") >= 0 && mWxss.indexOf(".post-loc") >= 0);
  // 点头像进资料页 + 长按热区上移（v1.476.0，微信朋友圈点头像进 TA 资料页 同构 + del-zone 死区修复）
  ok("pm.avatar-wire", mJs.indexOf("onPostAvatarTap(e)") >= 0 && mJs.indexOf('/pages/meinfo/meinfo" : "/pages/profile/profile"') >= 0, "动态头像/署名进资料页（moments.js onPostAvatarTap）：data-kind 分岔路由——她的动态进她资料页（聊天页 goProfile 同款 profile 路由），我的动态进我的资料页（goMyProfile 同款 meinfo 路由），头像和名字同 handler 两处都能点（微信朋友圈同款）");
  ok("pm.avatar-wxml", mWxml.indexOf('class="post-avatar {{item.kind === \'mine\' ? \'post-avatar-me\' : \'\'}}" data-kind="{{item.kind}}" bindtap="onPostAvatarTap"') >= 0 && mWxml.indexOf('data-kind="{{item.kind}}" bindtap="onPostAvatarTap">{{item.kind === \'mine\' ? meName : name}}') >= 0, "头像/名字两处挂点（moments.wxml）：post-avatar 与 post-name 都带 data-kind + bindtap=onPostAvatarTap，点开即进 TA 资料页不落 toast 占位");
  ok("pm.long-wire", mJs.indexOf("onPostLongPress(e)") >= 0 && mJs.indexOf('if (!it || it.kind !== "mine") return;') >= 0 && mJs.indexOf("this.onDelMine({ currentTarget: { dataset: { id: it.key } } });") >= 0 && mWxml.indexOf('bindlongpress="onPostLongPress"') >= 0, "长按热区上移 .post 容器（moments.js onPostLongPress + wxml）：del-zone 绝对定位铺整行把我侧点图预览/点位置地图全挡成死区（tap 命中最上层兄弟节点子 handler 不触发）——长按挂容器 tap 天然落子节点，她侧长按 kind 守卫 return 零动作（微信长按别人动态同款），删除确认仍走 onDelMine 原链");
  ok("pm.long-clean", mWxml.indexOf("del-zone") < 0 && mWxss.indexOf(".del-zone") < 0 && mWxml.indexOf("comment-box") < 0 && mWxml.indexOf("catchlongpress=\"onCmtLongStop\"") < 0, "del-zone 退役（v1.476.0）：wxml/wxss 零残留；v1.500.0 评论/回复输入框整体出动态进底部固定栏，内嵌 comment-box 与 catchlongpress=onCmtLongStop 断冒泡一并退役——动态容器长按只剩删除/置顶/编辑菜单，输入框长按编辑语义归 cmt-bar-input 自身");
  // 置顶（v1.477.0，微信长按自己朋友圈→置顶 同构）：长按弹菜单 + 置顶分桶排最上
  ok("pm.pin-wire", mJs.indexOf('pinned ? "取消置顶" : "置顶"') >= 0 && mJs.indexOf("momentsMine.setPinned(it.key, !pinned)") >= 0 && mJs.indexOf("this.refresh();") >= 0, "长按菜单（moments.js onPostLongPress）：mine 长按 wx.showActionSheet 三项——置顶（已置顶显「取消置顶」，setPinned 翻转后 refresh，v1.486.0 起居 tapIndex 0）/ 编辑（tapIndex 1，v1.486.0）/ 删除（tapIndex 2 走原 onDelMine 确认链零改），她侧 kind 守卫 return 依旧零动作");
  ok("pm.pin-sort", mJs.indexOf("pinned: p.pinned ? 1 : 0") >= 0 && mJs.indexOf("const pinnedTop = items.filter((x) => x.pinned)") >= 0 && mJs.indexOf("pinnedTop.concat(items.filter((x) => !x.pinned))") >= 0, "置顶排最上（moments.js refresh）：mine 映射带 pinned 字段，时间倒序排完后稳定分桶——置顶的我的动态提到列表头、桶内保持时间倒序，微信同款置顶无任何标记只挪序（空桶走原序零破坏）");
  // 长按删除自己的评论/回复（v1.479.0，微信长按自己的评论→删除 同构）：两侧楼中楼行长按分岔
  ok("pm.cmt-del-wire", mJs.indexOf("onCmtPress(e)") >= 0 && mJs.indexOf("if (e.currentTarget.dataset.her)") >= 0 && mJs.indexOf('"删除这条评论？"') >= 0 && mJs.indexOf("feed.removeComment(id, idx, snap)") >= 0 && mJs.indexOf("her: c.reply === 1 ? 1 : 0") >= 0 && mWxml.indexOf('bindlongpress="onCmtPress"') >= 0 && mWxml.indexOf('data-her="{{c.her}}"') >= 0, "她的动态评论行长按（moments.js onCmtPress + wxml）：cmt-line 挂 bindlongpress 带 data-her（her=她的楼中楼回复行），我的评论行弹「删除」确认后 feed.removeComment 真删（楼没了回复没处挂），她的回复行长按只复制——别人的评论删不得");
  ok("pm.cmt-reply-wire", mJs.indexOf('itemList: ["回复", "复制"]') >= 0 && mJs.indexOf('cmtPh: "回复 " + this.data.name') >= 0 && mJs.indexOf("this.data.replyIdx != null") >= 0 && mJs.indexOf("feed.addReply(id, this.data.replyIdx, t, null, this.data.replySnap)") >= 0 && mJs.indexOf('cmtPh: "评论"') >= 0 && mWxml.indexOf('placeholder="{{cmtPh}}"') >= 0, "她的动态楼中楼回复行长按→回复（v1.480.0，微信长按她的评论→回复 同构）：onCmtPress her 分岔弹「回复/复制」，回复目标落 replyIdx + 评论框占位「回复 她」，onCommentSend 有 replyIdx 走 feed.addReply（无则原 feed.comment），浮层/菜单收起链复位 replyIdx+占位，wxml 占位动态化 placeholder={{cmtPh}}——v1.412.0 断形「我的回复发不出去」收尾");
  // TA 的朋友圈相册（v1.481.0，微信资料页→朋友圈 同构）：album 模式账路/wxml/入口三钉
  const pjAlbum = fsV.readFileSync(__dirname + "/../miniprogram/pages/profile/profile.js", "utf8");
  ok("pm.album-onload", mJs.indexOf('options && (options.album === "her" || options.album === "mine")') >= 0 && mJs.indexOf("setData({ album: options.album })") >= 0 && mJs.indexOf("if (showMine) mine.forEach") >= 0 && mJs.indexOf("if (!this.data.album) arc.forEach") >= 0 && mJs.indexOf('const coverImage = this.data.album === "her" ? "" :') >= 0 && mJs.indexOf('if (this.data.album === "her") return;') >= 0 && mJs.indexOf("!this.data.album && (reacted.changed || repCount > 0)") >= 0, "TA 的朋友圈相册账路（moments.js album 模式）：onLoad 读 ?album=her/mine 置 album 位（三态 v1.482.0，只认合法值其余当混合流），refresh 只放她的动态（TA 相册 mine/arc 不入 items）、决策器照跑 toast 相册静默（她的楼中楼回复相册里也即时落账可见，通知账照记），onShow 封面不取我的账（她的封面账不存在不虚构，灰底默认），onCoverTap 守卫 TA 封面不可换（微信同款）");
  ok("pm.album-wxml", mWxml.indexOf('wx:if="{{!album}}" class="camera') >= 0 && mWxml.indexOf('wx:if="{{!album}}" class="notice') >= 0 && mWxml.indexOf("{{album === 'her' ? name : meName}}") >= 0 && mWxml.indexOf('<block wx:if="{{album === \'her\'}}">') >= 0, "TA 的朋友圈相册渲染（moments.wxml）：相机/铃铛 wx:if=!album 隐藏（相册没有发动态口，铃铛是我的消息箱），封面署名三态 album==='her' ? TA名 : 我名（v1.482.0 我的相册署名照旧我名我头像，微信自己的相册封面=自己的封面），头像块 album==='her' 分岔 TA 头像/兜底灰人像——微信 TA 相册封面署名是 TA");
  ok("pm.album-wire", pjAlbum.indexOf('"/pages/moments/moments?album=her"') >= 0, "资料页朋友圈条带参（profile.js goMoments）：?album=her 打开 TA 的相册模式（只看她的动态带她的署名封面），不再是混合时间流——微信资料页点「朋友圈」开 TA 的朋友圈相册同构");
  // 我的相册（v1.482.0，微信点自己朋友圈封面头像→自己的相册 同构）：复用 album 机制三钉
  ok("pm.album-mine-js", mJs.indexOf('options.album === "mine"') >= 0 && mJs.indexOf('!this.data.album || this.data.album === "mine"') >= 0 && mJs.indexOf("onCoverAvatarTap() {") >= 0 && mJs.indexOf('"/pages/moments/moments?album=mine"') >= 0 && mJs.indexOf("if (this.data.album) return;") >= 0 && mJs.indexOf('!this.data.album || this.data.album === "mine"') >= 0, "我的相册账路（moments.js album=mine 模式）：onLoad 只认 mine 合法值，refresh 我的动态全量入列（showMine=混合流或 mine 相册，含置顶——置顶分桶照跑），心里话只在混合流（微信相册只有朋友圈动态），onCoverAvatarTap 混合流跳 ?album=mine、相册里点不动（TA 相册守卫同口径）——决策器照跑 toast 静默通知账照记与 TA 相册同款");
  ok("pm.album-mine-wxml", mWxml.indexOf('catchtap="onCoverAvatarTap"') >= 0 && mWxml.indexOf("{{album === 'her' ? name : meName}}") >= 0 && mWxml.indexOf('<block wx:if="{{album === \'her\'}}">') >= 0, "我的相册渲染+入口（moments.wxml）：封面头像块 catchtap onCoverAvatarTap（断冒泡点头像不触发换封面），封面署名/头像块 album==='her' 三态——我的相册署名照旧我名我头像（微信自己的相册封面=自己的封面），混合流点头像进相册微信同款入口");
  ok("pm.reply-del-wire", mJs.indexOf('if (e.currentTarget.dataset.hers)') >= 0 && mJs.indexOf('"删除这条回复？"') >= 0 && mJs.indexOf("momentsMine.delReply(id, idx, snap)") >= 0 && mWxml.indexOf('data-hers="{{c.hers}}"') >= 0 && mWxml.indexOf('bindlongpress="onHerCmtPress"') >= 0, "我的动态楼中楼行长按（moments.js onHerCmtPress + wxml）：她的评论/回回行（hers）菜单「回复/复制/删除」（v1.494.0 楼主特权加删除），我的回复行弹「删除」确认后 momentsMine.delReply 真删——自己的楼自己清");
  ok("pm.owner-del-wire", mJs.indexOf('itemList: ["回复", "复制", "删除"]') >= 0 && mJs.indexOf('"删除这条评论？"') >= 0 && mJs.indexOf("momentsMine.delHerComment(id, idx, snap)") >= 0, "楼主删她的评论接线（moments.js onHerCmtPress hers 支，v1.494.0）：她的行菜单三态「回复/复制/删除」，删除态同她侧确认弹窗「删除这条评论？」红钮，确认后 momentsMine.delHerComment 真删 refresh——微信楼主长按别人评论可删 同构");
  ok("pm.video-fs-wxml", mWxml.indexOf('class="post-video-wrap"') >= 0 && mWxml.indexOf('wx:if="{{playKey !== item.key}}"') >= 0 && mWxml.indexOf('bindtap="onVideoTap"') >= 0 && mWxml.indexOf('class="video-fs"') >= 0 && mWxml.indexOf('bindtap="onVideoClose"') >= 0 && mWxml.indexOf('controls="{{false}}"') >= 0 && mWxml.indexOf("autoplay") >= 0 && mWxss.indexOf(".video-cover {") >= 0 && mWxss.indexOf(".video-fs {") >= 0, "视频全屏播放页（moments.wxml/wxss，v1.495.0 层级 v1.546.0 抬 85）：微信点视频封面进全屏播放 同构——feed 里 video 降封面态（controls 关+中心播放钮关，静帧当封面），.video-cover 遮罩挡自身点击挂白 ▶ 半透明黑圈，点开 playKey 定位动态；.video-fs 黑底 fixed 铺满 z-85（v1.546.0 详情页视频封面同入口，盖 dt-page 80）、video autoplay 带 controls、右上 × 收——v1.469.0 内联直播改两段式，账层零改");
  ok("pm.video-fs-wire", mJs.indexOf("playKey: \"\", // 视频全屏播放页") >= 0 && mJs.indexOf("onVideoTap(e)") >= 0 && mJs.indexOf("playSrc: it.video") >= 0 && mJs.indexOf("onVideoClose()") >= 0 && mJs.indexOf("playKey: \"\", playSrc: \"\"") >= 0, "视频点开接线（moments.js，v1.495.0）：onVideoTap 按 id 找条目校验 video 后落 playKey/playSrc（全屏层 autoplay 播），onVideoClose 双清回封面态——纯页面 UI 态零账层改动，refresh 重建 items 不影响全屏层（playSrc 独立持源）");
  // 相册时间轴年份分组（v1.483.0，微信翻相册跨年显年份行 同构）：相册模式跨年挂 showYear
  ok("pm.year-js", mJs.indexOf("if (this.data.album) {") >= 0 && mJs.indexOf("const y = new Date(it.at || Date.now()).getFullYear();") >= 0 && mJs.indexOf("it.showYear = y;") >= 0 && mJs.indexOf("it.showYear = 0;") >= 0, "相册年份分组映射（moments.js）：相册模式（TA 相册/我的相册）refresh 按最终 view 顺序逐条与前一条比年份，变化处（含首条）挂 showYear、同年清 0，混合流不分组（showYear 不置位）——纯时间流微信同款，置顶/心里话统一顺序不分家");
  ok("pm.year-wxml", mWxml.indexOf('<block wx:for="{{items}}" wx:key="key">') >= 0 && mWxml.indexOf('wx:if="{{item.showYear}}" class="year-line"') >= 0 && mWxml.indexOf('<view wx:if="{{item.showYear}}" class="year-line">{{item.showYear}}</view>') >= 0, "相册年份行渲染（moments.wxml）：wx:for 包 block，跨年处渲染灰字年份行（同年 showYear=0 自隐藏），post 容器通知跳转锚 id=p+动态id 不受影响");
  ok("pm.year-wxss", mWxss.indexOf(".year-line {") >= 0 && mWxss.indexOf("color: var(--wx-chev);") >= 0, "相册年份行样式（moments.wxss）：弱灰小字压动态流跨年处，色走 --wx-chev 同 post-time 灰阶家族");
  // 私密动态（v1.485.0，微信发朋友圈「谁可以看」同构）：发布口谁可以看行+选择浮层+决策器隔离+时间旁锁标
  ok("pm.vis-wire", mJs.indexOf("onPubVis()") >= 0 && mJs.indexOf("onVisPick(e)") >= 0 && mJs.indexOf("onVisClose()") >= 0 && mJs.indexOf("this.data.pubVis)") >= 0 && mJs.indexOf("vis: p.vis ? 1 : 0") >= 0 && (mJs.match(/pubVis: 0/g) || []).length === 1, "谁可以看接线（moments.js，v1.485.0）：onPubVis 开浮层、onVisPick 按 data-vis 落 pubVis 即收（微信同款点完即回发表时才生效）、onPubSend 传第六参 vis 给 momentsMine.add、items 映射带 vis 渲染锁标；v1.498.0 打开/取消/发表三处不再复位 pubVis（微信记住上次「谁可以看」选择 同构——选了私密再发表仍默认私密），只清 visOpen（浮层状态卫生），data 初值 pubVis: 0 全文唯一");
  ok("pm.vis-wxml", mWxml.indexOf('bindtap="onPubVis"') >= 0 && mWxml.indexOf("{{pubVis ? '私密' : '公开'}}") >= 0 && mWxml.indexOf('data-vis="0"') >= 0 && mWxml.indexOf('data-vis="1"') >= 0 && mWxml.indexOf('wx:if="{{item.vis}}" class="post-lock"') >= 0, "谁可以看 UI（moments.wxml，v1.485.0）：发布面板「谁可以看」行右值显当前选择（公开/私密，v1.498.0 起跨开合/发表保持上次选择重开面板即显上次口径），可见范围浮层公开/私密两行单选（data-vis 落点）、私密行注明「仅自己可见，她看不到」；动态时间旁挂私密标「仅自己可见」（微信私密动态小锁同位）");
  ok("pm.vis-wxss", mWxss.indexOf(".pub-vis {") >= 0 && mWxss.indexOf(".post-lock") >= 0 && mWxss.indexOf(".vis-item {") >= 0 && mWxss.indexOf(".vis-check {") >= 0, "谁可以看样式（moments.wxss）：行壳复用 pub-loc 家族（justify-content 拉开左右），浮层选项行 head 复用 nt 家族，✓ 走 --wx-link 链接蓝同 post-name 灰阶家族");
  // 编辑动态（v1.486.0，微信长按自己朋友圈→编辑 同构）
  ok("pm.edit-wire", mJs.indexOf('"编辑", "删除"') >= 0 && mJs.indexOf("onEditMine(it)") >= 0 && mJs.indexOf("onEditMine(it) {") >= 0 && mJs.indexOf("momentsMine.edit(this.data.editKey, this.data.editText)") >= 0 && mJs.indexOf("edited: p.edited ? 1 : 0") >= 0, "编辑接线（moments.js，v1.486.0/1.491.0 同域改锚）：长按菜单三态（置顶/编辑/删除，微信 8.0.37 长按自己朋友圈可编辑同构），onEditMine 开编辑浮层带原文预填，onEditSave 走 momentsMine.edit 落账 refresh、拒收 toast 保持浮层开着（取消零改动），items 映射带 edited 渲染已编辑标");
  ok("pm.edit-wxml", mWxml.indexOf('wx:if="{{item.edited}}" class="post-edit"') >= 0 && mWxml.indexOf("已编辑") >= 0, "编辑 UI（moments.wxml，v1.486.0）：动态时间旁挂「已编辑」灰字（微信编辑朋友圈时间旁小字同位，同 post-lock 私密标排布）");
  ok("pm.edit-wxss", mWxss.indexOf(".post-edit {") >= 0, "编辑样式（moments.wxss，v1.486.0）：.post-edit 灰字小号同 post-lock/--wx-fg-weak 灰阶家族，margin 分隔时间轴标");
  ok("pm.edit-modal-wxml", mWxml.indexOf('wx:if="{{editOpen}}" class="nt-panel"') >= 0 && mWxml.indexOf('value="{{editText}}"') >= 0 && mWxml.indexOf('bindtap="onEditSave"') >= 0 && mWxml.indexOf('maxlength="600"') >= 0, "编辑浮层（moments.wxml，v1.491.0）：textarea 预填原文 {{editText}}（微信编辑朋友圈输入框带原文改一字直接保存同构——wx.showModal editable 无法预填，自定义浮层复用 nt 面板家族），maxlength 600 同 pub-text 口径，头右槽「保存」蓝字、取消/遮罩收浮层零改动");
  ok("pm.edit-modal-wire", mJs.indexOf("editOpen: false, editKey: \"\", editText: \"\"") >= 0 || (mJs.indexOf("editOpen: false") >= 0 && mJs.indexOf("onEditText(e)") >= 0 && mJs.indexOf("onEditClose()") >= 0 && mJs.indexOf("onEditSave()") >= 0 && mJs.indexOf("editText: it.text") >= 0), "编辑浮层接线（moments.js，v1.491.0）：onEditMine 开浮层落 editKey/editText（原文预填），onEditText 双向、onEditClose 收、onEditSave 账层拒收 toast 浮层保持打开（纯文字编成空条不收口），成功收浮层 refresh——浮层状态卫生同 nt/vis 家族");
  ok("pm.pub-count", mWxml.indexOf('pubText.length >= 540') >= 0 && mWxml.indexOf("还可以输入 {{600 - pubText.length}} 个字") >= 0 && mWxml.indexOf("pub-count") >= 0 && mWxss.indexOf(".pub-count {") >= 0 && mWxss.indexOf(".pub-count.full {") >= 0, "发表框字数提示（moments.wxml/wxss，v1.492.0）：maxlength 600 静默截断用户不知情（微信同款接近上限显剩余字数同构）——剩 60 字内显灰字「还可以输入 N 个字」（pubText 长度驱动零新状态），到 0 转红 .pub-count.full；编辑浮层 textarea 同口径但无计数行（编辑改字场景预填即知长度，微信同款只发表框有）");
  ok("pm.like-ava", mWxml.indexOf('wx:if="{{item.liked}}"><image wx:if="{{meAvatar}}" class="like-ava" src="{{meAvatar}}" mode="aspectFill" />') >= 0 && mWxml.indexOf('wx:if="{{item.herLike}}"><image wx:if="{{avatarSrc}}" class="like-ava" src="{{avatarSrc}}" mode="aspectFill" />') >= 0 && mWxml.indexOf("{{meName}}觉得赞") >= 0 && mWxml.indexOf("{{name}}觉得赞") >= 0 && mWxss.indexOf(".like-ava {") >= 0, "点赞头像（moments.wxml/wxss，v1.493.0）：微信点赞区显点赞人头像 同构——纯文字 like-line 升级头像+文字（她侧挂我头像 meAvatar、我侧挂她头像 avatarSrc，头像缺省 wx:if 退化纯文字不留空图），文案「xx觉得赞」零改；.like-ava 28rpx 行内小图圆角， hr.wxml like-line 计数锚不受影响（class 不动只添内容）");
  ok("pm.dot-mine", mWxml.indexOf('wx:if="{{item.kind === \'mine\'}}"') >= 0 && mWxml.indexOf('bindtap="onDelMine">删除</view>') >= 0 && mWxml.split('bindtap="onMenu">··</view>').length >= 3 && mWxml.split('class="menu-pop" wx:if="{{menuKey === item.key}}"').length >= 3, "我的动态「··」入口（moments.wxml，v1.499.0）：微信自己朋友圈右上角两点弹「删除」 同构——我的动态也挂 menu-dot「··」（kind==='mine' 守卫），点弹单层 menu-pop「删除」（onDelMine 带确认弹窗，复用 menuKey/onMenu 接线零改），置顶/编辑仍藏长按菜单（微信原生无此二功能，长按不占微信形态位）；她侧「⋯」三点改「··」横排两点同微信图标形态，menu-pop 带下箭头同款浮层全保留");
  ok("pm.cmt-bar", mWxml.indexOf('class="cmt-bar {{cmtEmojiOpen && emojiFor === \'list\' ? \'emoji-open\' : \'\'}}" wx:if="{{commentKey}}"') >= 0 && mWxml.indexOf('class="cmt-bar-input"') >= 0 && mWxml.indexOf('focus="{{cmtFocus}}"') >= 0 && mWxml.indexOf('adjust-position="{{false}}"') >= 0 && mWxml.indexOf('bindkeyboardheightchange="onKbH"') >= 0 && mWxml.indexOf('placeholder="{{cmtPh}}"') >= 0 && mWxml.indexOf('comment-box') < 0 && mJs.indexOf("onKbH(e)") >= 0 && mJs.indexOf('pageScrollTo({ selector: "#p" + id') >= 0 && mJs.indexOf("cmtFocus: false, kbH: 0") >= 0 && mJs.split("cmtFocus: true").length >= 4, "评论底部固定栏（moments.wxml/js，v1.500.0）：微信朋友圈点评论底部弹输入 同构——动态内不再内嵌 comment-box，页面根 fixed 白栏（wx:if commentKey），input focus=cmtFocus 点评论即弹键盘、adjust-position 关页面顶起、bindkeyboardheightchange=onKbH 上报键盘高度（栏 padding-bottom 贴键盘）、placeholder=cmtPh（评论/回复 xxx 楼中楼同款）；onComment 点评论 wx.nextTick pageScrollTo 滚到该条动态（微信评论态可见同款），onCommentSend 空文案不入账+发送后清 cmtFocus/kbH 原链零改，回复分岔（onCmtPress/onHerCmtPress）同步带 cmtFocus；v1.516.0 栏 class 挂 emoji-open（表情面板顶起栏）锚同步");
  ok("pm.send-dim", mWxml.indexOf('class="cmt-bar-send {{draft ? \'\' : \'dim\'}}"') >= 0 && mWxss.indexOf(".cmt-bar-send.dim {") >= 0 && mWxss.indexOf("rgba(0, 0, 0, 0.2)") >= 0, "评论栏发送钮灰态（moments.wxml/wxss，v1.504.0）：微信评论栏「发送」空文案灰显 同构——draft 空时 .dim 灰（输入即转蓝，draft 驱动零新状态），onCommentSend 空文案不入账守卫原口径（灰态是观感对齐，逻辑零改）；旧形态发送钮常蓝，空文案也像可发（点了却没反应）");
  ok("pm.cmt-emoji", mWxml.indexOf('class="cmt-emoji" data-for="list" bindtap="onCmtEmoji"') >= 0 && mWxml.indexOf('class="cmt-emoji" data-for="detail" bindtap="onCmtEmoji"') >= 0 && mWxml.indexOf("cmtEmojiOpen && emojiFor === 'detail'") >= 0 && mJs.indexOf("onCmtEmoji(e)") >= 0 && mJs.indexOf('emojiFor: open ? forBar : ""') >= 0 && mJs.indexOf("kbH: 0,\n      detailKbH: 0") >= 0 && mWxss.indexOf(".cmt-emoji-img") >= 0 && mWxss.indexOf(".cmt-bar.emoji-open") >= 0, "评论栏笑脸钮（moments.wxml/js/wxss，v1.516.0）：微信评论框右侧笑脸 同构——列表 cmt-bar 与详情 dt-bar 输入框右侧挂笑脸钮（聊天页 wx-input-face.png 同源图），data-for 区分服务对象（list/detail），onCmtEmoji 开面板同时键盘让位（cmtFocus/detailFocus 落 false + kbH/detailKbH 归零）、栏 emoji-open 顶到面板上沿同键盘位；再点同栏笑脸收面板，跨栏点按切服务对象，评论发送链零改");
  ok("pm.cmt-emoji-pick", mWxml.indexOf('wx:if="{{cmtEmojiOpen}}"') >= 0 && mWxml.indexOf('bindtap="onCmtEmojiClose"') >= 0 && mWxml.indexOf('class="emoji-grid"') >= 0 && mWxml.indexOf("{{emojiGroups[emojiTab].emojis}}") >= 0 && mWxml.indexOf('bindtap="onEmojiTab"') >= 0 && mJs.indexOf("emojiGroups: emoji.EMOJI_GROUPS") >= 0 && mJs.indexOf("recentEmojis: store.loadRecentEmojis()") >= 0 && mJs.indexOf("store.saveRecentEmoji(emo)") >= 0 && mJs.indexOf("detailDraft: this.data.detailDraft + emo") >= 0 && mJs.indexOf("draft: this.data.draft + emo") >= 0 && mJs.indexOf("onEmojiTab(e)") >= 0 && mWxss.indexOf(".emoji-panel") >= 0 && mWxss.indexOf(".emoji-tabs") >= 0, "评论框表情面板（moments.wxml/js/wxss，v1.516.0）：微信评论框点笑脸弹表情键盘 同构——面板最近使用+分组网格+底部 tab 条（组首 emoji 图标）复用聊天页面板形态，分组数据共用 utils/emoji.js、最近表情同 store 键（聊天页存的最近表情在朋友圈也熟）；onEmojiPick 点选追加当前草稿（emojiFor 分岔 draft/detailDraft）并入最近账、面板不收连点连插（微信表情键盘同款），mask 点击收，发送/关评论后面板随评论栏复位收起；旧形态评论框只能手打 emoji 字符，想发个表情无键盘可弹");
  ok("pm.cmt-name", mWxml.indexOf('catchtap="onCmtName" data-her="{{c.her}}"') >= 0 && mWxml.indexOf('catchtap="onCmtName" data-her="{{c.hers}}"') >= 0 && mWxml.indexOf("{{c.nameSeg}}") >= 0 && mWxml.indexOf("{{c.restSeg}}") >= 0 && mWxml.indexOf("{{c.label}}") < 0 && mJs.indexOf("onCmtName(e)") >= 0 && mJs.indexOf('"/pages/moments/moments?album=" + (her ? "her" : "mine")') >= 0 && mJs.indexOf("nameSeg: c.reply === 1 ? this.data.name : this.data.meName") >= 0, "点评论人昵称进相册（moments.wxml/js，v1.508.0）：微信点评论人名字打开对方朋友圈 同构——cmt-name 拆 nameSeg/restSeg（名字独立成 catchtap 热区，后缀「回复 xxx：」同款灰阶紧随），她的行进她的相册、我的行进我的相册（navigateTo 页面实例返回原生，onCoverAvatarTap v1.482.0 同款）；catchtap 断 tap 冒泡不碰长按菜单；旧形态评论行名字无行为，从互动直达 TA 空间缺最后一跳");
  ok("pm.pub-draft", mJs.indexOf("itemList: [\"保存草稿\", \"不保存\"]") >= 0 && mJs.indexOf("this._pubDraft = { text: this.data.pubText, images: this.data.pubImages, video: this.data.pubVideo, loc: this.data.pubLoc };") >= 0 && mJs.indexOf("const d = this._pubDraft || null;") >= 0 && mJs.indexOf("pubText: d ? d.text : \"\"") >= 0 && mJs.indexOf("this._pubDraft = null; // 发表成功草稿清零") >= 0 && mJs.indexOf("_closePub()") >= 0, "发表页取消保存草稿（moments.js，v1.507.0）：微信发表页取消弹「保存草稿/不保存」 同构——内容非空点取消先弹 ActionSheet（误触取消不再全丢，空内容直接关不弹），保存草稿留页面实例 _pubDraft、下次开面板自动带回（pubText/pubImages/pubVideo/pubLoc 四态恢复，恢复不清再关再弹、发表成功才清零），onPubCancel 关闭动画抽 _closePub 复用；旧形态点取消直接清空——配 9 图打 500 字手一滑全没；跨冷启动不落盘（temp 图路径失效存盘显破图，微信草稿跨冷启动、本 app 会话内恢复）");
  ok("pm.cam-text", mWxml.indexOf('catchlongpress="onCameraLong"') >= 0 && mWxml.indexOf('focus="{{pubFocus}}"') >= 0 && mJs.indexOf("onCameraLong()") >= 0 && mJs.indexOf("this.setData({ pubFocus: true });") >= 0 && mJs.split("pubFocus: false").length >= 4, "相机长按纯文字快发（moments.wxml/js，v1.506.0）：微信长按相机直接进纯文字输入 同构——camera 钮挂 catchlongpress=onCameraLong（长按开面板并聚焦文字框，跳过先想配图的九宫格路径，轻点 bindtap 路径不变不抢焦点），pub-text focus={{pubFocus}} 受控、data/onCamera/onPubClose/onPubSend 四处 pubFocus 卫生归 false；旧形态相机只有轻点一种入口，纯文字想法也要先进九宫格面板再点正文");
  ok("pm.cmt-fold", mJs.indexOf("const CMT_FOLD = 2;") >= 0 && mJs.indexOf("const cmtsAll = (p.comments || []).map((c, i) => ({") >= 0 && mJs.indexOf("comments: cmtsAll.length > CMT_FOLD ? cmtsAll.slice(-CMT_FOLD) : cmtsAll") >= 0 && mJs.indexOf("cmtMore: cmtsAll.length > CMT_FOLD ? 1 : 0") >= 0 && mJs.indexOf("onCmtAll(e)") >= 0 && mJs.indexOf("this.openDetail(e.currentTarget.dataset.id);") >= 0 && mWxml.indexOf('class="cmt-more" wx:if="{{item.cmtMore}}"') >= 0 && mWxml.indexOf('bindtap="onCmtAll"') >= 0 && mWxml.indexOf("查看全部 {{item.cmtCount}} 条评论") >= 0 && mWxss.indexOf(".cmt-more {") >= 0 && mWxml.split('data-cidx="{{c.cidx}}"').length >= 3 && mJs.indexOf("cidx: i,") >= 0, "评论区折叠（moments.js/wxml/wxss，v1.505.0 折叠语义 v1.510.0 钮改跳详情）：微信「查看全部 N 条评论」 同构——她侧动态评论区超 2 条只显最新 2 条（时间正序账取尾部），cmt-more 钮在微信同场景是打开动态详情页（全显评论+底部评论框）不是原地展开——cmtOpen 展开态退役，onCmtAll 直落 openDetail；折叠切片后 wx:for index 会错位，cmtsAll/herComments 映射带账层真实下标 cidx，data-cidx 都吃 c.cidx——回复/删除楼中楼以 cidx 打账层不错位（onCmtPress v1.510.0 改吃 cmtsAll：折叠切片用账层下标会错位/拿不到菜单）；我的动态楼中楼全显无折叠（微信详情页同款全显），心里话无评论区不涉");
  ok("pm.detail-open", mWxml.indexOf('catchtap="onPostText" data-kind="{{item.kind}}" data-id="{{item.key}}"') >= 0 && mJs.indexOf("onPostText(e)") >= 0 && mJs.indexOf("if (e.currentTarget.dataset.kind !== \"post\") return;") >= 0 && mJs.indexOf("openDetail(id)") >= 0 && mJs.indexOf("const d = this.buildDetail(id);") >= 0 && mJs.indexOf("detailKey: id, detail: d,") >= 0 && mJs.indexOf("buildDetail(key)") >= 0 && mJs.indexOf("comments: it.cmtsAll, cmtCount: it.cmtCount") >= 0 && mJs.indexOf("closeDetail()") >= 0 && mJs.indexOf("detailKey: \"\", detail: null,") >= 0, "她的动态详情页·入口（moments.wxml/js，v1.510.0）：微信点动态正文/「查看全部 N 条评论」进详情 同构——post-text 挂 catchtap=onPostText（data-kind 只她侧动态放行：我的动态相册形态即详情态、心里话无评论区；fold-btn/图集/视频封面/定位是兄弟节点各有 tap 不冒泡），onPostText→openDetail：buildDetail 从 items（kind==='post'）同源构建详情视图（全文无折叠+fmtTime 时间+赞态+cmtsAll 全量评论），openDetail 收净浮层/列表评论栏（menuKey/commentKey/draft/replyIdx 复位），closeDetail 全量复位——详情视图对象永远一份账层，refresh 尾部同步重建");
  ok("pm.detail-view", mWxml.indexOf('wx:if="{{detail}}" class="dt-page"') >= 0 && mWxml.indexOf('class="nav-back dark" bindtap="closeDetail"') >= 0 && mWxml.indexOf('bindtap="onDetailLike"') >= 0 && mWxml.indexOf('bindlongpress="onDetailPress"') >= 0 && mWxml.indexOf('catchtap="onCmtName" data-her="{{c.her}}"') >= 0 && mWxml.indexOf('class="cmt-bar dt-bar {{cmtEmojiOpen && emojiFor === \'detail\' ? \'emoji-open\' : \'\'}}"') >= 0 && mWxml.indexOf('value="{{detailDraft}}"') >= 0 && mWxml.indexOf('focus="{{detailFocus}}"') >= 0 && mWxml.indexOf('bindkeyboardheightchange="onDetailKbH"') >= 0 && mWxml.indexOf('bindconfirm="onDetailSend"') >= 0 && mWxml.indexOf('class="cmt-bar-send {{detailDraft ? \'\' : \'dim\'}}"') >= 0 && mJs.indexOf("onDetailPress(e)") >= 0 && mJs.indexOf('detailPh: "回复 " + this.data.name') >= 0 && mJs.indexOf("onDetailLike()") >= 0 && mJs.indexOf("feed.like(this.data.detailKey);") >= 0 && mJs.indexOf("onDetailKbH(e)") >= 0 && mWxss.indexOf(".dt-page {") >= 0 && mWxss.indexOf(".dt-bar {") >= 0, "她的动态详情页·视图（moments.wxml/wxss/js，v1.510.0）：微信动态详情页 同构——全屏白页 overlay（dt-page z-index 80，导航 statusBarH 内联 + 返回钮 closeDetail + 「详情」题），正文卡头像名/全文（无折叠）/时间，互动灰块复用 interact/cmt-line：❤ 赞行点切换 onDetailLike（feed.like 内处理 likeNote 撤回，点赞显头像+名同列表）、全量评论行长按 onDetailPress 同列表口径（我的行「删除」确认连删楼中楼、她的回复行「回复/复制」占位「回复 她」落 detailReplyIdx）、点名字 onCmtName 进相册原链复用；底部固定评论框复用 cmt-bar 样式族（dt-bar 盖层级），focus=detailFocus 即点即弹键盘、adjust-position 关页面顶起、onDetailKbH 上报贴键盘、空文案发送钮灰态 dim 同 v1.500.0 口径——旧形态评论区只在列表内折叠，全文/全量评论/详情页评论框缺位");
  ok("pm.detail-send", mJs.indexOf("onDetailSend()") >= 0 && mJs.indexOf("if (this.data.detailReplyIdx != null) feed.addReply(this.data.detailKey, this.data.detailReplyIdx, t, null, this.data.detailReplySnap);") >= 0 && mJs.indexOf("else feed.comment(this.data.detailKey, t);") >= 0 && mJs.indexOf('this.setData({ detailDraft: "", detailPh: "评论", detailReplyIdx: null, detailReplySnap: null, detailFocus: false, detailKbH: 0, cmtEmojiOpen: false, emojiFor: "" });') >= 0 && mJs.indexOf("if (this.data.detailKey) {") >= 0 && mJs.indexOf("const d = this.buildDetail(this.data.detailKey);") >= 0 && mJs.indexOf("if (d) this.setData({ detail: d });") >= 0, "她的动态详情页·发送与同步（moments.js，v1.510.0）：微信详情页评论框发送落账 同构——onDetailSend 空文案不入账（feed.comment/addReply 同列表口径分岔：detailReplyIdx 有值走楼中楼回复 feed.addReply 账层下标，否则普通评论），发送后清占位/回复目标/聚焦/键盘高度（微信发送后输入框复位同款），refresh 同步列表；refresh 尾部详情活着就同步重建 detail（评论/赞落账后列表与详情同源即时可见，微信详情页停留时互动即时可见同款），动态没了顺手关门防悬空");
  ok("pm.dt-swipe", mWxml.indexOf('class="dt-page" bindtouchstart="onDetailTouchStart" bindtouchend="onDetailTouchEnd"') >= 0 && mJs.indexOf("onDetailTouchStart(e)") >= 0 && mJs.indexOf("if (t) this._dtSwipe = { x: t.clientX, y: t.clientY };") >= 0 && mJs.indexOf("if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;") >= 0 && mJs.indexOf('this.data.items.filter((x) => x.kind === "post").map((x) => x.key)') >= 0 && mJs.indexOf("const next = dx < 0 ? idx + 1 : idx - 1;") >= 0 && mJs.indexOf("if (next < 0 || next >= keys.length) return;") >= 0 && mJs.indexOf("this.openDetail(keys[next]);") >= 0, "详情页滑切相邻动态（moments.wxml/js，v1.513.0）：微信朋友圈详情左右滑切换 同构——dt-page 挂横向手势（touchstart 记起点、touchend 算位移：横向主导且 ≥60px 才算滑，竖向滚动不抢），相邻动态 = items 里她侧动态（kind==='post'）有序键列 + 当前 detailKey 下标 ±1，切换走 openDetail 全量复位（评论框/回复目标/聚焦清零，微信切条同款），到头不动");
  eq("pm.dt-swipe-dir", (mJs.indexOf("const next = dx < 0 ? idx + 1 : idx - 1;") >= 0), true); // 口径钉：左滑=列表下一条（时间更早），右滑=上一条（更新），阅读顺序推进同相册滑看
  // 她的动态详情页带媒体（v1.546.0，微信动态详情页 图组/视频/位置 同构）：buildDetail 字段
  // （pm.dt-media）+ 详情视图渲染（pm.dt-media-ui）两钉——详情 key 同列表 key，媒体链原样复用
  ok("pm.dt-media", mJs.indexOf('return { key: it.key, text: it.text, time: it.time, liked: it.liked, comments: it.cmtsAll, cmtCount: it.cmtCount, images: it.images || null, video: it.video || "", loc: it.loc || null };') >= 0 && mJs.indexOf("v1.546.0 详情页带媒体") >= 0, "详情页带媒体·账层（moments.js buildDetail，v1.546.0）：微信动态详情页 图组/视频/位置 同构——详情视图对象此前只带 text/time/liked/comments，图文割裂（feed 里有图详情页反而看不到），buildDetail 补 images/video/loc 直带账层同源字段（|| null/\"\" 兜底图文互斥渲染视频优先同 feed 口径）；详情 key 就是列表 key，onPostImgTap/onVideoTap/onPostLocTap 按 key 找 items 原链零改，refresh 尾部同步重建照旧");
  ok("pm.dt-media-ui", mWxml.indexOf('wx:if="{{detail.video}}" class="post-video-wrap"') >= 0 && mWxml.indexOf('wx:if="{{playKey !== detail.key}}" data-id="{{detail.key}}" bindtap="onVideoTap"') >= 0 && mWxml.indexOf("wx:elif=\"{{detail.images && detail.images.length}}\" class=\"imgs {{detail.images.length === 1 ? 'one' : ''}} {{detail.images.length === 4 ? 'four' : ''}}\"") >= 0 && mWxml.split('bindtap="onPostImgTap"').length >= 3 && mWxml.indexOf('wx:if="{{heartKey === detail.key}}" class="heart-pop"') >= 0 && mWxml.indexOf('wx:if="{{detail.loc}}" class="post-loc" data-key="{{detail.key}}" bindtap="onPostLocTap"') >= 0 && mWxss.indexOf("z-index: 85;") >= 0 && mWxss.indexOf("60 抬到 85") >= 0, "详情页带媒体·视图（moments.wxml/wxss，v1.546.0）：详情正文下复用 feed 同款 post-video-wrap（封面态点开进 v1.495.0 全屏播放页）/imgs 九宫格（1 图大图 4 图两列，onPostImgTap 预览+双击红心 v1.544.0 同判定 heartKey 同键复用）/post-loc 位置行（onPostLocTap 开地图 v1.474.0 同链）——class 零新样式全复用，图文/视频互斥渲染视频优先同 feed；.video-fs z 60→85（详情页 dt-page 80/dt-bar 81 之上、铃铛浮层 90/95 之下），详情里点视频封面全屏层才盖得住详情页");
  // 朋友圈头像状态尾巴（v1.515.0，微信状态延伸 同构）：v1.514.0 状态形态只落在资料页——
  // 微信里发状态的人头像右下小圆徽在朋友圈列表同位出现，她的动态头像右下挂心情 emoji
  //（v1.514.0 profile 尾巴同族小号 32rpx），我侧动态是我无状态机制不挂；详情页全是她
  // 的动态无条件挂。overflow:hidden 裁尾巴 → post-avatar/dt-ava 收壳层（profile 同解法）
  ok("pm.hs-list", mWxml.indexOf('class="post-ava-wrap"') >= 0 && mWxml.indexOf('wx:if="{{item.kind !== \'mine\'}}" class="ava-tail"') >= 0 && mWxml.indexOf("{{statusFace}}") >= 0 && mJs.indexOf("mood.moodFace(mood.loadMood(), Date.now()).emoji") >= 0 && mJs.indexOf("statusFace: mood.moodFace") >= 0 && mWxss.indexOf(".ava-tail") >= 0 && mWxss.indexOf("right: -4rpx") >= 0 && mWxss.indexOf(".post-ava-wrap .post-avatar") >= 0, "列表头像状态尾巴（moments.wxml/js/wxss，v1.515.0）：她侧动态头像右下白底小圆徽挂心情 emoji（statusFace onShow 现算零落库），我侧 wx:if 不渲染；壳层扛 margin/flex 尾巴悬边不被 avatar overflow 裁切，点头像进资料页 tap 链零改");
  ok("pm.hs-detail", mWxml.indexOf('class="dt-ava-wrap"') >= 0 && mWxml.indexOf("<view class=\"ava-tail\">{{statusFace}}</view>") >= 0 && mWxss.indexOf(".dt-ava-wrap") >= 0 && mWxss.indexOf(".dt-ava-wrap .dt-ava") >= 0, "详情页头像状态尾巴（moments.wxml/wxss，v1.515.0）：详情页都是她的动态无条件挂，dt-ava 收壳层同解法（原 image 无 overflow 但 margin 移壳，尾巴绝对定位右下）");
  ok("pm.pub-preview", mWxml.indexOf('bindtap="onPubPreview"') >= 0 && mJs.indexOf("onPubPreview(e)") >= 0 && mJs.indexOf("urls: this.data.pubImages.map((u) => ({ url: u }))") >= 0 && mJs.indexOf("current: i") >= 0 && mWxml.indexOf('class="pub-x" data-index="{{index}}" bindtap="onPubRemove"') >= 0, "发布页点已选图看大图（moments.wxml/js，v1.501.0）：微信发布页轻点图看大图 同构——发布面板 pub-img 轻点 onPubPreview（wx.previewMedia 吃整套已选图可滑看，current 落下标，与九宫格点图 v1.497.0 同组件），删除只走格内 × onPubRemove——旧形态点图直接删图误触即丢（想看看结果图没了）");
  ok("pm.text-copy", mWxml.indexOf('catchlongpress="onTextCopy" catchtap="onPostText"') >= 0 && mJs.indexOf("onTextCopy(e)") >= 0 && mJs.indexOf("wx.setClipboardData({ data: it.text });") >= 0 && mJs.indexOf('if (!it || !it.text) return;') >= 0, "长按正文复制（moments.wxml/js，v1.502.0）：微信长按朋友圈文字弹复制 同构——post-text 挂 catchlongpress=onTextCopy（断容器冒泡：文字区长按=复制，置顶/编辑/删除菜单只在容器空白/图/时间区长按出现，微信长按文字同款语义；v1.510.0 同容器加 catchtap=onPostText 轻点进她的动态详情页，长按/轻点各走各链），onTextCopy 找条目空文案 return、setClipboardData 带原生「内容已复制」toast；pm.text-copy 与 pm.long-wire 长按分工共存（文字区 vs 容器其余区域）");
  ok("pm.trans-menu", mWxml.indexOf('catchlongpress="onTextCopy" catchtap="onPostText"') >= 0 && mWxml.indexOf('catchlongpress="onTextCopy" data-key="{{detailKey}}"') >= 0 && mJs.indexOf('itemList: ["翻译", "复制"]') >= 0 && mJs.indexOf("ai.translateText(config.loadSettings(), it.text)") >= 0 && mJs.indexOf("transMap[it.key]") >= 0 && mJs.indexOf("翻译失败") >= 0 && mJs.indexOf("wx.setClipboardData({ data: it.text });") >= 0, "长按正文菜单「翻译/复制」（moments.wxml/js，v1.517.0）：微信长按朋友圈文字弹「翻译/复制」 同构——v1.502.0 直贴复制升级菜单，翻译走 ai.translateText（聊天长按翻译 v1.199.0 同链，config.loadSettings 现取），列表 post-text 与详情 dt-text 同挂 catchlongpress（data-key 分列 detailKey），译文挂 transMap 内存不落库（微信译文不持久同款），失败 toast 零打扰，复制分支保持原口径；详情页正文原长按无菜单，翻译/复制同权");
  ok("pm.trans-line", mWxml.indexOf('class="post-trans" wx:if="{{transMap[item.key]}}"') >= 0 && mWxml.indexOf('class="post-trans dt-trans" wx:if="{{transMap[detailKey]}}"') >= 0 && mWxss.indexOf(".post-trans {") >= 0 && mWxss.indexOf(".dt-trans {") >= 0 && mJs.indexOf("delete transMap[it.key];") >= 0 && mJs.indexOf("showLoading({ title: \"翻译中\"") >= 0, "译文灰字行（moments.wxml/wxss/js，v1.517.0）：微信译文原文下浅色行 同构——列表正文下 post-trans / 详情 dt-text 下 dt-trans（同族复用）渲染 transMap 译文（同字号行高 fg-sub 浅色），已显译文再点长按→翻译=收起（delete transMap 键 toggle，微信显/收切换近似口径），翻译中 loading 遮罩；旧形态无译文载体，长按只有复制");
  ok("pm.menu-scroll", mJs.indexOf("onPageScroll(e)") >= 0 && mJs.indexOf("if (this.data.menuKey) this.setData({ menuKey: \"\" });") >= 0 && mJs.indexOf("const solid = e.scrollTop > 240;") >= 0, "滚动收「··」弹层（moments.js，v1.503.0）：微信滚动列表时弹层收起 同构——「··」menu-pop 开着滚动页面即收（onPageScroll 里 menuKey 非空即清，零新状态零新链路），透明导航 navSolid 切换原口径同行共存；旧形态弹层开着滚列表仍悬停挡内容，微信同场景滚动浮层即收不留残影");
  // 长文折叠（v1.478.0，微信朋友圈「全文/收起」同构）：超阈值折起 + 钮翻 open 位
  ok("pm.fold-js", mJs.indexOf("long: (p.text || \"\").length > 120") >= 0 && mJs.indexOf("long: (d.text || \"\").length > 120") >= 0 && mJs.indexOf("onFoldTap(e)") >= 0 && mJs.indexOf("items[idx].open = items[idx].open ? 0 : 1;") >= 0, "长文折叠映射+翻位（moments.js）：她侧/我侧/心里话三路 items 映射都带 long（>120 字约六行折起）与 open 位，onFoldTap 按 key 翻 open 整表 setData——赞/评等 refresh 重建回折叠态（操作即回列表态，不跨动作记忆）");
  ok("pm.fold-wxml", mWxml.indexOf("class=\"post-text {{item.long && !item.open ? 'fold' : ''}}\"") >= 0 && mWxml.indexOf("{{item.open ? '收起' : '全文'}}") >= 0 && mWxml.indexOf('bindtap="onFoldTap"') >= 0, "长文折叠挂点（moments.wxml）：post-text 折叠态条件 class（long 且未展开挂 fold），fold-btn 钮文案「全文/收起」按 open 翻转、data-key 回查条目，短文不渲染钮");
  ok("pm.fold-wxss", mWxss.indexOf(".post-text.fold") >= 0 && mWxss.indexOf("-webkit-line-clamp: 6;") >= 0 && mWxss.indexOf(".fold-btn") >= 0, "折叠样式（moments.wxss）：.post-text.fold 用 -webkit-line-clamp 六行截断（微信同款行数），.fold-btn 走 var(--wx-link) 链接蓝同 post-name 灰阶家族");
  // 朋友圈封面（v1.470.0，微信点封面可换同构）：store 账 + 页面选图链 + 只清封面目录旧图
  const storeV = require("../miniprogram/utils/store");
  delete storage.aigf_moment_cover;
  storeV.saveMomentsCover("D:/u/aigf_cover/cover1.jpg");
  ok("pm.cover-roundtrip", storeV.loadMomentsCover() === "D:/u/aigf_cover/cover1.jpg"); // 字符串路径存取
  ok("pm.cover-empty", storeV.saveMomentsCover("") === "" && storeV.loadMomentsCover() === "" && storeV.saveMomentsCover(null) === "" && storeV.loadMomentsCover() === ""); // 空串/非字符串归默认
  ok("pm.cover-wire", mJs.indexOf("aigf_cover") >= 0 && mJs.indexOf("onCoverEdit()") >= 0 && mJs.indexOf("store.loadMomentsCover() ||") >= 0 && mJs.indexOf("store.saveMomentsCover(dest)") >= 0 && mJs.indexOf("old.indexOf(COVER_DIR) === 0") >= 0); // 自选优先+旧图只清封面目录（自动借来的动态/相册图不动）；换封面链 v1.496.0 改长按触发，onCoverEdit 承接 chooser 主体
  ok("pm.cover-wxml", mWxml.indexOf('bindtap="onCoverTap"') >= 0 && mWxml.indexOf("class=\"cover ") >= 0);
  ok("pm.cover-preview", mJs.indexOf("onCoverTap() {\n    if (this.data.coverImage) wx.previewImage({ urls: [this.data.coverImage] });") >= 0 && mWxml.indexOf('bindlongpress="onCoverEdit"') >= 0 && mJs.indexOf("onCoverEdit() {") >= 0, "封面轻点看大图/长按换（moments.js onCoverTap/onCoverEdit + wxml，v1.496.0）：微信朋友圈轻点封面→大图预览 同构——轻点 wx.previewImage 原生全屏可保存（TA 相册封面同样能看大图，没设封面灰底无事可看直接返回），长按才换封面（v1.470.0 chooser 链零改只换触发方式，TA 守卫照旧）；bindlongpress 与 bindtap 并挂，长按触发后轻点不再误发（小程序长按吞 tap 语义）");
  // 互动通知铃铛（v1.471.0，微信朋友圈右上角消息 同构）：决策器带出 notices 明细 + 通知账 + 页面链
  const hmV = require("../miniprogram/utils/hermoments");
  const hrV = require("../miniprogram/utils/herreply");
  const NOW2 = 1800000000000;
  const seq2 = (arr) => { let i = 0; return () => arr[Math.min(i++, arr.length - 1)]; };
  const lkN = hmV.react([{ id: "n1", at: NOW2 - hmV.MIN_AGE_MS, text: "hi", images: [] }], { now: NOW2, tier: "flat", rng: seq2([0.1, 0.9]) });
  ok("nt.react-notice", lkN.notices.length === 1 && lkN.notices[0].postId === "n1" && lkN.notices[0].kind === "like" && lkN.notices[0].ts === NOW2); // 赞带出通知明细（ts=反应时刻）
  const cmN = hmV.react([{ id: "n2", at: NOW2 - 3600000, text: "昨晚去吃火锅", images: [] }], { now: NOW2, tier: "flat", rng: seq2([0.6, 0.1, 0.5, 0]) });
  ok("nt.cmt-notice", cmN.notices.length === 1 && cmN.notices[0].kind === "comment" && cmN.notices[0].text === "看饿了，下次带我去" && cmN.notices[0].ts === cmN.list[0].hr.comments[0].ts); // 评带出明细（ts=评论时刻）
  // 私密动态不进决策机（v1.485.0）：vis===1 她看不到，不互动也不落墓碑原样返回——
  // 同参数公开条照常决策，日后改回公开从零进决策
  const vsN = hmV.react([
    { id: "v1", at: NOW2 - hmV.MIN_AGE_MS, text: "公开的", images: [] },
    { id: "v2", at: NOW2 - hmV.MIN_AGE_MS, text: "私密的", images: [], vis: 1 }
  ], { now: NOW2, tier: "flat", rng: seq2([0.1, 0.9]) });
  ok("hm.vis-skip", vsN.list[1].hr === undefined && vsN.list[1].vis === 1 && vsN.list[0].hr && vsN.list[0].hr.like === 1, "私密动态不进决策机（hermoments.react，v1.485.0）：vis===1 条目原样返回（hr 不落——她看不到就不会互动，也不落「看过没兴趣」墓碑，墓碑=她看过没兴趣，私密条没有「看过」这一说），同参数公开条照常决策落 hr；私密条 rng 也不消耗（守卫在掷骰前）");
  const rpN = hrV.herReply([{ id: "n3", at: NOW2, text: "p", liked: 0, comments: [{ text: "好想去", at: NOW2 - 3600000 }] }], { now: NOW2, tier: "flat", rng: seq2([0, 0.5]) });
  const rpEntry = rpN.list[0].comments.find((c) => c.reply === 1);
  ok("nt.reply-notice", rpN.notices.length === 1 && rpN.notices[0].postId === "n3" && rpN.notices[0].kind === "reply" && rpN.notices[0].text === rpEntry.text && rpN.notices[0].ts === rpEntry.at); // 楼中楼回复带出明细
  const anN = hrV.herAnswer([{ id: "n4", at: NOW2, text: "p", images: [], hr: { ts: NOW2, like: 1, comments: [{ text: "我也想去", ts: NOW2 - 3600000, reply: 1 }] } }], { now: NOW2, tier: "flat", rng: seq2([0, 0.5]) });
  const anEntry = anN.list[0].hr.comments.find((c) => c.reply === 2);
  ok("nt.answer-notice", anN.notices.length === 1 && anN.notices[0].kind === "reply" && anN.notices[0].text === anEntry.text && anN.notices[0].ts === anEntry.ts); // 回回带出明细
  delete storage.aigf_moment_notice;
  const saved1 = storeV.appendMomentNotice(storeV.loadMomentNotice(), [{ postId: "p1", kind: "like", text: "", ts: 100 }, { postId: "p2", kind: "comment", text: "想吃火锅", ts: 200 }]);
  ok("nt.store", saved1.length === 2 && saved1[0].postId === "p2" && saved1[0].read === 0 && saved1.every((n) => typeof n.ts === "number" && n.read === 0) && storeV.loadMomentNotice().length === 2); // 新头插前倒序，全带 ts/read
  const saved2 = storeV.appendMomentNotice(saved1, [{ postId: "p3", kind: "reply", text: "哈哈", ts: 300 }, null, { postId: "p1", kind: "like", ts: 50 }]);
  ok("nt.store-cap", saved2.length === 4 && saved2[0].postId === "p3" && saved2.filter((n) => n.postId === "p1").length === 2 && storeV.appendMomentNotice(saved2, new Array(60).fill({ postId: "x", kind: "like", ts: 1 })).length === 50); // 脏条丢弃+按 ts 倒序+裁尾 50
  const readBack = storeV.markMomentNoticeRead(storeV.loadMomentNotice());
  ok("nt.read", readBack.every((n) => n.read === 1) && storeV.loadMomentNotice().every((n) => n.read === 1)); // 打开浮层即全量置 read 清红点
  const dropped = storeV.dropMomentNoticeByPost("p1");
  ok("nt.drop", dropped.length === 48 && dropped.every((n) => n.postId !== "p1") && storeV.loadMomentNotice().length === 48 && storeV.dropMomentNoticeByPost("x").length === 2 && storeV.loadMomentNotice().length === 2, "删动态连带清通知（store.dropMomentNoticeByPost）：按 postId 过滤后落账（起点是 nt.store-cap 留下的 4 p+46 x 共 50 条），p1 的 2 条清掉其余 48 条不动，再清 x 剩 p3/p2——微信 动态删了消息页对应通知条跟着消失 同构，动态侧删除链（momentsMine.remove）调用");
  ok("nt.wire", mJs.indexOf("store.appendMomentNotice(store.loadMomentNotice()") >= 0 && mJs.indexOf("reacted.notices || []") >= 0 && mJs.indexOf("onNoticeTap()") >= 0 && mJs.indexOf("store.markMomentNoticeRead(list)") >= 0 && mJs.indexOf('selector: "#p" + id') >= 0 && mJs.indexOf("noticeRight: cameraRight + 42") >= 0); // 刷新落账+铃铛读账清红点+点条 pageScrollTo 定位
  ok("nt.wxml", mWxml.indexOf('bindtap="onNoticeTap"') >= 0 && mWxml.indexOf('wx:if="{{noticeUnread}}"') >= 0 && mWxml.indexOf('data-postid="{{item.postId}}"') >= 0 && mWxml.indexOf('id="p{{item.key}}"') >= 0 && mWxml.indexOf("bindtap=\"onNoticeItemTap\"") >= 0 && mWxml.indexOf('wx:if="{{!noticeList.length}}"') >= 0); // 铃铛+红点+浮层条+post 锚+空态
  ok("pm.notice-guard", mJs.indexOf("const it = (this.data.items || []).find((x) => x.key === id);") >= 0 && mJs.indexOf("这条动态不在列表里") >= 0, "通知点条落空守卫（moments.js onNoticeItemTap，v1.484.0 守卫 v1.511.0 改 find 复用条目）：列表只渲染最近 RENDER_N 条，通知指向更早的动态时锚不存在——先在 items 找到才收浮层，找不到 toast 提示、浮层保持打开可点别的（已删动态的通知账层已连带清，走不到这里）；找到的条目 v1.511.0 顺路分流她侧/我侧跳转，零额外查找");
  ok("pm.notice-detail", mJs.indexOf("if (it.kind === \"post\") this.openDetail(id);") >= 0 && mJs.indexOf("else wx.pageScrollTo({ selector: \"#p\" + id, duration: 300 });") >= 0 && mWxml.indexOf('data-postid="{{item.postId}}" bindtap="onNoticeItemTap"') >= 0, "通知点开进对应动态详情页（moments.js/wxml，v1.511.0）：微信朋友圈消息通知点开直达那条动态的详情页 同构——她侧动态通知（她发的新动态/我评论过 TA 的动态）点开走 openDetail 进 v1.510.0 详情页（全文+全部评论+评论框一屏到齐），我侧动态通知（她赞/评我的动态）无详情载体保持 pageScrollTo 滚动定位；旧形态通知只滚动定位——详情载体缺位时唯一可行，v1.510.0 详情页落地后补上最后一跳");
  ok("nt.wxss", mWxss.indexOf(".notice") >= 0 && mWxss.indexOf(".notice-dot") >= 0 && mWxss.indexOf(".nt-panel") >= 0 && mWxss.indexOf(".nt-item") >= 0); // 铃铛/红点/浮层样式
  // 朋友圈图片点开预览（v1.472.0 previewImage 改 v1.497.0 previewMedia，微信朋友圈点图
  // 同款 viewer 同构）：九宫格图挂点开 wx.previewMedia
  ok("pm.img-wire", mJs.indexOf("onPostImgTap(e)") >= 0 && mJs.indexOf("wx.previewMedia({ urls: imgs.map((u) => ({ url: u })), current: ii })") >= 0, "九宫格点图预览（moments.js onPostImgTap，v1.497.0）：previewImage 旧式 viewer 无计数，改 wx.previewMedia 微信朋友圈同款 viewer——左右滑看全套/双指缩放/顶部「N/N」计数条/长按保存原生（urls 吃 {url} 对象数组、current 吃下标），data-key 定位 items 拿整组 images 零改；封面大图（v1.496.0 单图）留 previewImage 无计数更贴微信封面预览形态");
  ok("pm.img-wxml", mWxml.indexOf('bindtap="onPostImgTap"') >= 0 && mWxml.indexOf('data-key="{{item.key}}"') >= 0 && mWxml.indexOf('data-ii="{{index}}"') >= 0); // 九宫格图挂点开事件
  // 双击图片点赞（v1.544.0，微信朋友圈双击图片出红心 同构）：断形——她动态的九宫格图只能
  // 单击开大图，微信同场景双击图片出红心+自动点赞，朋友圈的标志性小交互一直缺着。
  // 判定与账（pm.heart-tap）+ 红心动画壳（pm.heart-ui）两钉
  ok("pm.heart-tap", mJs.indexOf("onImgDoubleTap(key)") >= 0 && mJs.indexOf("now - this._imgTapAt < 300") >= 0 && mJs.indexOf('if (it.kind === "mine") {') >= 0 && mJs.indexOf("onImgDoubleTap(key) {") >= 0 && mJs.indexOf('if (it && it.kind === "post" && !it.liked) {') >= 0 && mJs.indexOf("feed.like(key);") >= 0 && mJs.indexOf("this._heartTimer = setTimeout(() => this.setData({ heartKey: \"\" }), 700);") >= 0 && mJs.indexOf('this.setData({ heartKey: key });') >= 0 && mJs.indexOf("if (this._imgTapTimer) clearTimeout(this._imgTapTimer);") >= 0 && mJs.indexOf("if (this._heartTimer) clearTimeout(this._heartTimer);") >= 0, "双击图片点赞·判定与账（moments.js onPostImgTap/onImgDoubleTap，v1.544.0）：微信朋友圈双击图片点赞 同构——300ms 内同图两击=双击，单击延迟 260ms 等双击判定后再开预览（微信同款时序：双击优先，单击微延迟换判定），我的动态（kind=mine）单击照旧零延迟直开预览（微信自己动态不能赞，双击无意义）；双击未赞即赞（走浮层「赞」同一条账 feed.like，likeNote 撤回口径不变，refresh 回账浮层态同步点亮），已赞只放动画不取消（微信双击不取消赞 同款）；红心态 heartKey 挂内存不落库，_imgTapTimer/_heartTimer onUnload 收尾不漏");
  ok("pm.heart-ui", mWxml.indexOf('wx:if="{{heartKey === item.key}}" class="heart-pop"') >= 0 && mWxss.indexOf(".heart-pop {") >= 0 && mWxss.indexOf("animation: heart-pop 0.7s ease-out forwards;") >= 0 && mWxss.indexOf("@keyframes heart-pop {") >= 0 && mWxss.indexOf(".imgs {\n  position: relative; /* v1.544.0 双击红心定位基准 */") >= 0, "双击图片点赞·红心动画（moments.wxml/wxss，v1.544.0）：微信朋友圈双击图片出红心 同构——❤ 红心（#fa5151 同点赞红家族）在图组中央弹出放大消散 0.7s ease-out（0.4→1.25→1.6 缩放，微信同款一闪而过），pointer-events 不挡图点击、z-index 浮图上；.imgs 补 position:relative 做定位基准，九宫格与单图大图两形态都中央弹出");
});


// ═══ aw.* 全周对账守门退役（v1.431.0 去虚构收口）：第 63 期固化成 test/audit_week.js 的 54 账
// 全周对账，审计对象（schedule/geo *Note 账本族、三层名册/接线序/预算视图）已整体退役，
// 连同助手文件 test/audit_week.js 一起摘除；schedule.js 剩余三件套在 §32 行为层直测。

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
  const mjs = fsV.readFileSync(__dirname + "/../miniprogram/pages/moments/moments.js", "utf8");
  ok("hr.wire", mjs.indexOf("hermoments.react(momentsMine.load()") >= 0 && mjs.indexOf("const tier = mood.moodTier(mood.loadMood()).key") >= 0 && mjs.indexOf("momentsMine.save(reacted.list)") >= 0 && mjs.indexOf("她给你的动态有了新互动") >= 0 && mjs.indexOf("她评论了你的动态") >= 0 && mjs.indexOf("她赞了你的动态") >= 0);
  const mwxml = fsV.readFileSync(__dirname + "/../miniprogram/pages/moments/moments.wxml", "utf8");
  ok("hr.wxml", mwxml.indexOf("item.kind === 'mine' && (item.herLike || item.herComments.length)") >= 0 && mwxml.indexOf("{{name}}觉得赞") >= 0 && mwxml.indexOf('wx:for="{{item.herComments}}"') >= 0 && (mwxml.match(/class="like-line"/g) || []).length >= 2 && (mwxml.match(/class="cmt-line"/g) || []).length >= 2, "我的动态互动区渲染：herLike/herComments 混合流条件，{{name}}觉得赞 文案，herComments 循环；like-line/cmt-line 原两处（列表她侧/我侧）起步——v1.510.0 她的动态详情页 dt-page 复用同款类名第三处，计数放宽为下限");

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
  // wxml 楼中楼：她的行长按热区（data-hers）+ 两侧 label 行 + 底部栏统一回复入口（v1.500.0
  // comment-box 退役：回复/评论都走 cmt-bar，占位 cmtPh 承载「回复」语义，onReplySend 链保留）
  ok("hrep.wxml", mwxml.indexOf('bindlongpress="onHerCmtPress"') >= 0 && mwxml.indexOf('data-hers="{{c.hers}}"') >= 0 && (mwxml.match(/\{\{c\.nameSeg\}\}/g) || []).length >= 2 && mwxml.indexOf('class="cmt-bar-input"') >= 0 && mwxml.indexOf('placeholder="{{cmtPh}}"') >= 0 && mwxml.indexOf("comment-box") < 0, "楼中楼回复挂点：herComments 行长按 onHerCmtPress（hers=她的行才可回），nameSeg 拆名两处起步（v1.510.0 详情页评论行第三处复用，下限断言），底部栏 cmt-bar-input 占位动态 cmtPh");
});

// ---- v1.414.0 置顶聊天退役收口（v1.431.0 去虚构：utils/herpin「她置顶我的要紧事」决策账整删；
// chat 页手动置顶条保留，短预览本地 previewOf 同口径）----
asyncTests.push(async function testHerPin() {
  const fsP = require("fs");
  ok("pn.retired", !fsP.existsSync(__dirname + "/../miniprogram/utils/herpin.js"), "utils/herpin.js 整删：她置顶我的要紧事决策不再存在"); // v1.431.0
  const chjs = fsP.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8");
  const chxml = fsP.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf8");
  const chxss = fsP.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf8");
  ok("pn.page", chjs.indexOf("togglePin(m)") >= 0 && chjs.indexOf("refreshPin()") >= 0 && chjs.indexOf("onPinJump()") >= 0 && chjs.indexOf("store.savePin(m.ts)") >= 0 && (chjs.match(/store\.loadPin\(\) === m\.ts/g) || []).length === 5 && chxml.indexOf('class="pin-bar"') >= 0 && chxml.indexOf('bindtap="onPinJump"') >= 0 && chxml.indexOf("置顶聊天") >= 0 && chxml.indexOf("{{pinPreview}}") >= 0 && chxss.indexOf(".pin-bar") >= 0 && chxss.indexOf(".pin-label") >= 0 && chxss.indexOf(".pin-txt") >= 0); // 手动置顶条保留；第 5 处是语音条置顶项（v1.654.0 漏网家族补位）
  ok("pn.preview-local", /function previewOf/.test(chjs), "置顶条短预览本地化：chat 页自带 previewOf（原 herpin.previewOf 口径同款）"); // v1.431.0
  // 表情置顶条占位错位收正（v1.569.0，微信置顶表情显「[表情]」同款字面）：此前表情落 imgPath
  // 分支错显「[图片]」——照片墙（collectPhotos !p.sticker）与长按菜单（v1.567.0 收窄）都早认
  // sticker，置顶条是漏网点；我侧「[表情]」占位透传即同字、她侧配文照显（recordTextOf 透传同构）
  const pvBody = (() => {
    const pi = chjs.indexOf("function previewOf");
    const pj = chjs.indexOf("function recordTextOf");
    return pi >= 0 && pj > pi ? chjs.slice(pi, pj) : "";
  })();
  ok("pn.sticker", pvBody.indexOf('if (m.sticker) return (m.content || "").trim() || "[表情]";') >= 0 && pvBody.indexOf('if (m.imgPath) return "[图片]";') > pvBody.indexOf("if (m.sticker)"), "previewOf imgPath 分支前插 sticker 分支，占位字「[表情]」配文透传");
  // 置顶条条上取消 ✕（v1.655.0，微信置顶条右端 ✕ 同构）：置顶的消息滚出分页窗口（几百条
  // 前）或已删时，取消置顶原本要两跳（点条跳过去→长按菜单取消，已删时原菜单不可用只剩
  // refreshPin 孤儿兜底），微信点 ✕ 一下就走；取消链 savePin(0)+条收+toast 与长按菜单
  // 「取消置顶」同款三行，catchtap 防冒泡（点 ✕ 不能当点条触发跳转）
  ok("pn.unpin", chjs.indexOf("unpinCurrent()") >= 0 && /unpinCurrent\(\)\s*\{[^}]*store\.savePin\(0\)/.test(chjs) && chjs.indexOf("已取消置顶") >= 0 && chxml.indexOf('catchtap="unpinCurrent"') >= 0 && chxml.indexOf('class="pin-x"') >= 0 && chxss.indexOf(".pin-x") >= 0 && chxss.indexOf(".pin-x-ico") >= 0);
});


// ---- v1.656.0 滚动时间胶囊（微信聊天页快速滚动→居中时间泡 同构）：回看长会话视口没
// 日期条，滚动中取视口上 1/3 处那条消息的时间（timeGroup label 同措辞），停驻 800ms
// 淡出；贴底跟随不出（最新时间就在末尾时间条里，微信同款不弹）----
asyncTests.push(async function testScrollStamp() {
  const fsP = require("fs");
  const chjs = fsP.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8");
  const chxml = fsP.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf8");
  const chxss = fsP.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf8");
  // 接线：onChatScroll 尾挂 stampScroll（跟随逻辑不动），data 挂 scrollStamp 文案位，
  // timeGroup label 改名 timeLabel 引入（复用同一措辞域），onUnload 收计时器
  ok("st.wire", chjs.indexOf("this.stampScroll(e.detail); // 滚动时间胶囊") >= 0 && chjs.indexOf("scrollStamp: \"\"") >= 0 && chjs.indexOf("label: timeLabel") >= 0 && chjs.indexOf("this.hideStamp(); // 滚动时间胶囊计时随页面销毁一并收") >= 0 && chxml.indexOf('wx:if="{{scrollStamp}}"') >= 0 && chxml.indexOf('class="stamp-bubble"') >= 0 && chxss.indexOf(".stamp-bubble") >= 0);
  // 定位：.row 全量 rect + scrollOffset 折内容坐标，指纹（长度+末条 id）绑定缓存——流式/
  // 扩窗换指纹下次滚动事件才重建，滚动事件本体只做二分查找不碰 query
  ok("st.rebuild", chjs.indexOf('q.selectAll(".row").fields({ rect: true });') >= 0 && chjs.indexOf('q.select(".chat-scroll").fields({ scrollOffset: true });') >= 0 && chjs.indexOf("const key = list.length + \":\" + (lastIt ? (lastIt.msg ? lastIt.msg.id : lastIt.key) : \"\");") >= 0 && chjs.indexOf("top: r.top - top, ts: tsList[i]") >= 0 && /while \(lo <= hi\)/.test(chjs));
  // 守卫：选择态/搜索不抢、距底 160 内不出、停驻 800ms 淡出、pointer-events 纯指示
  ok("st.guard", chjs.indexOf("if (this.data.multiOpen) { this.hideStamp(); return; }") >= 0 && chjs.indexOf("if (d.scrollHeight - d.scrollTop - vh < 160) { this.hideStamp(); return; }") >= 0 && chjs.indexOf("setTimeout(() => { if (!this.unloaded) this.setData({ scrollStamp: \"\" }); }, 800)") >= 0 && chxss.indexOf("pointer-events: none; /* 纯指示不拦手势 */") >= 0);
});

// ---- v1.657.0 裸链接识别（气泡 URL 变蓝可点：linkSegs 切段 + tap 复制）----
asyncTests.push(async function testTextLink() {
  const fsP = require("fs");
  const chjs = fsP.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8");
  const chxml = fsP.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf8");
  const chxss = fsP.readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf8");
  // 接线：tap 复制即完整反馈（个人小程序不能开外链 web-view，同 v1.416.0 链接卡豁免口径），
  // catchtap 不冒泡防触发 onBubbleTap 回应浮条；两侧气泡各一段嵌套渲染（seg.link 走 .txt-link）
  ok("ck.link-wire", chjs.indexOf("onTextLinkTap(e) {") >= 0 && chjs.indexOf('wx.setClipboardData({ data: e.currentTarget.dataset.url });') >= 0 && chxml.indexOf('class="txt-link" data-url="{{seg.t}}" catchtap="onTextLinkTap"') >= 0 && chxss.indexOf(".txt-link {") >= 0 && chxss.indexOf("color: var(--wx-link);") >= 0);
  // 渲染守卫：无 segs 走原插值（两处 wx:else 文本位齐），seg 段无 link 时普通 text 兜底；
  // wxml 读 item.msg.segs（segs 挂在 msg 下，v1.657.0 预览抓过 item.segs 层级错渲染不生效的老账）
  ok("ck.link-guard", (chxml.match(/<text wx:else class="\{\{item\.pureEmoji \? 'bare-emoji' : ''\}\}">\{\{item\.msg\.content\}\}<\/text>/g) || []).length === 2 && chxml.indexOf('<text wx:else>{{seg.t}}</text>') >= 0 && chxml.indexOf('wx:if="{{item.msg.segs}}"') >= 0 && chxml.indexOf('wx:for="{{item.msg.segs}}"') >= 0 && chxml.indexOf("{{item.segs}}") < 0);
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
  const chjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8");
  const chxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf8");
  const chxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf8");
  ok("pr.page", chjs.indexOf('require("../../utils/reminder")') >= 0 && chjs.indexOf("setInterval(() => this.refreshReminders(), REM_TICK_MS)") >= 0 && chjs.indexOf("clearInterval(this._remTimer)") >= 0 && chjs.indexOf("onRemind(m)") >= 0 && chjs.indexOf("reminder.presetsOf(Date.now())") >= 0 && chjs.indexOf("previewOf(m) || \"[消息]\"") >= 0 && chjs.indexOf("reminder.save(r.list)") >= 0 && chjs.indexOf("reminder.save(d.keep)") >= 0 && chjs.indexOf('concat(d.fired)') >= 0 && chjs.indexOf("到提醒时间了") >= 0 && chjs.indexOf("findIndex((x) => x.ts === ts)") >= 0 && (chjs.match(/items\.push\("提醒"\)/g) || []).length === 3, "提醒口计数三处（v1.650.0 起她侧/他侧通用菜单+语音条专用菜单——v1.415 只在通用菜单时语音条 chip 拦长按到不了，语音条补位后三口同一 onRemind 通用链）");
  ok("pr.hide", chjs.indexOf("refreshReminders() {\n    // 隐没页不扫不响") >= 0 && chjs.indexOf("if (this._hidden) return;") >= 0 && chjs.indexOf("隐没不消费提醒留库") >= 0, "提醒到点扫描隐没页不扫不响（v1.598.0，无主之声家族第五员）：_remTimer 只随 onUnload 收（v1.415），切走后照扫——到点震一下+toast「⏰ 到提醒时间了」从别的页面顶上弹（toast 是 app 级 UI），提醒行却在隐没页的账本里；onShow 补扫注释早写明应然「离开期间到点的回来一并出」——守卫补齐这半句：隐没不消费提醒留库，回页补扫一并出零丢失（store 持久，_hidden 旗标零新机制）");
  ok("pr.wxml", chxml.indexOf("item.kind === 'rem'") >= 0 && chxml.indexOf('bindtap="onRemJump"') >= 0 && chxml.indexOf("⏰ 提醒：") >= 0 && chxss.indexOf(".rem-line") >= 0 && chxss.indexOf("var(--wx-fg-weak)") >= 0);
});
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
  const chjs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf8");
  const chxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf8");
  const chxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf8");
  ok("lk.page", chjs.indexOf("chatFlow.maybeHerLink(") >= 0 && chjs.indexOf("store.loadHerlinkAt()") >= 0 && chjs.indexOf("store.saveHerlinkAt(lk.at)") >= 0 && chjs.indexOf("link: lk.link") >= 0 && chjs.indexOf("content: lk.text") >= 0 && chjs.indexOf("songSys || fileSys || linkSys") >= 0 && chjs.indexOf("fileSys + linkSys + callSys + (myStatus") >= 0 && chjs.indexOf("onLinkTap(e)") >= 0 && chjs.indexOf("openLinkCard: { title: m.link.title") >= 0 && chjs.indexOf("openLinkCard: null") >= 0);
  ok("lk.wxml", chxml.indexOf("item.msg.link && !item.msg.recalled") >= 0 && chxml.indexOf('bindtap="onLinkTap"') >= 0 && chxml.indexOf("!item.msg.link && !item.msg.sticker}}") >= 0 && chxml.indexOf("openLinkCard") >= 0 && chxml.indexOf("个人小程序无法打开外部链接") >= 0 && chxss.indexOf(".link-card") >= 0 && chxss.indexOf(".link-title") >= 0 && chxss.indexOf(".lk-ov-note") >= 0);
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

// 账本回同步同族禁形机械扫（v1.645.0，家族防回归守门钉，v1.633–644 十九钉收官后的反门）：
// 正面钉（sync.* 各钉钉「对位形状存在」）防不了新代码把已修形状改回去，加反面钉扫
// 「已收编禁形字面全仓零出现」。三禁形：① store.saveHistory(this.messages)——聊天页
// 旧镜像整本裸存（v1.636 改态口收编后全仓零出现，正确形是 alignLedgerSave 对位/三元
// 原位补丁/三元剔除，v1.605.0 边界条款明示双实例双写窗口里裸存=另一实例条目静默蒸发）；
// ② config.saveSettings(this.data.form)——设置页整包写回 onShow 冻结快照（v1.644 改
// form0 窗前基准+只交改动字段后零出现，双实例窗里另一实例改的参数被冲回陈旧值）；
// ③ wx.setStorageSync( 出现在 platform/storage.js 之外——存储旁路（v1.644 全仓清点：
// 唯一真实直调在 storage.js:15，chat.js:949/store.js:617 的命中都在防抖注释里）。
// 剥注释再扫（同 rq.dir-require-none 口径）：注释常引用反例字面，注释字面不该触发断言。
(function testLedgerBannedWrite() {
  const fsMod = require("fs");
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
  const strip = (src) => src.replace(/\/\*[\s\S]*?\*\//g, " ").split("\n").map(stripLineComment).join("\n");
  const badMirror = [];
  const badBypass = [];
  const walk = (dir) => {
    for (const f of fsMod.readdirSync(dir)) {
      const p = dir + "/" + f;
      if (fsMod.statSync(p).isDirectory()) walk(p);
      else if (/\.js$/.test(f)) {
        const src = strip(fsMod.readFileSync(p, "utf8"));
        if (src.indexOf("store.saveHistory(this.messages)") >= 0) badMirror.push(p + " #1");
        if (src.indexOf("config.saveSettings(this.data.form)") >= 0) badMirror.push(p + " #2");
        if (src.indexOf("wx.setStorageSync(") >= 0 && p.replace(/\\/g, "/").indexOf("platform/storage.js") < 0) badBypass.push(p);
      }
    }
  };
  walk("miniprogram");
  ok("sync.banned-mirror", badMirror.length === 0, "旧镜像整本裸存禁形回流：saveHistory(this.messages)/saveSettings(this.data.form) 已被对位/补丁/剔除形状收编（v1.636/v1.644），回锅=双实例窗里另一实例落的账静默蒸发。当前违例：" + (badMirror.join(", ") || "无"));
  ok("sync.banned-bypass", badBypass.length === 0, "存储旁路禁形：wx.setStorageSync 直调只许在 platform/storage.js 适配层内（v1.644 全仓清点），层外直调绕过存储适配。当前违例：" + (badBypass.join(", ") || "无"));
})();

// 三域双实例窗运行时用例接线钉（v1.646.0，test/ledger-page.js 的守门钉）：形状钉钉的是
// 「对位代码在」，但「确认窗/网络窗里另一实例落账」的窗口语义只有真跑一遍落账链才验得
// 出——ledger-page.js 用可控 showModal/wx.request 桩把窗内注入做进用例（相册批删/摘要
// 网络/设置保存三域）。此钉钉用例文件在、三桩三用例锚在、npm test 接线在：文件被删/
// 改名/掉出接线时这里先红，窗口语义不静默失守（v1.645 反门是字面层，本钉是接线层）。
(function testLedgerWindowCases() {
  let src = "";
  try { src = require("fs").readFileSync(__dirname + "/ledger-page.js", "utf8"); } catch (e) {}
  let scripts = "";
  try { scripts = JSON.parse(require("fs").readFileSync(__dirname + "/package.json", "utf8")).scripts.test; } catch (e) {}
  const anchors = ["modalCapture", "requestCapture", "galleryBatchDeleteWindow", "digestRoundNetworkWindow", "settingsSaveWindow"];
  const missing = anchors.filter((a) => src.indexOf(a) < 0);
  const wired = scripts.indexOf("ledger-page") >= 0;
  ok("sync.window-cases", missing.length === 0 && wired, "三域双实例窗运行时用例须在 test/ledger-page.js 且接入 npm test（可控确认窗/网络窗桩 + 相册批删/摘要网络/设置保存三用例；v1.642/643/644 形状钉的运行时补强，删用例=窗口语义失守）。当前缺：" + (missing.join(", ") || "无") + (wired ? "" : "；npm test 未接 ledger-page"));
})();

asyncTests.push(async function testBackup() {
  // v1.433.0 聊天备份（微信「聊天记录备份与迁移」同构；ChatGPT-Web/LobeChat 导出导入同款思路）：
  // 纯逻辑模块 + 设置页入口——全部 aigf_* 数据键打包 JSON shareFileMessage 转发出去，
  // chooseMessageFromFile 选回覆盖恢复（图片文件不包含，确认弹窗写明）。文字与清单才是丢不起的。
  const read = (p) => require("fs").readFileSync(__dirname + "/../miniprogram/" + p, "utf-8");
  const bkSrc = read("utils/backup.js");
  const settingsSrc = read("pages/settings/settings.js");
  const settingsWxml = read("pages/settings/settings.wxml");
  ok("bk.mod", bkSrc.indexOf('const APP = "aigf"') >= 0 && bkSrc.indexOf("const SCHEMA = 1") >= 0 && bkSrc.indexOf("pickDataKeys") >= 0 && bkSrc.indexOf("packPayload") >= 0 && bkSrc.indexOf("parsePayload") >= 0 && bkSrc.indexOf("planRestore") >= 0, "备份纯逻辑模块：app/schema 版本戳 + 数据键收集 + 打包/解析/恢复计划全纯函数（Node 可测，exporter.js 同家族）");
  ok("bk.pack", bkSrc.indexOf("app: APP") >= 0 && bkSrc.indexOf("schema: SCHEMA") >= 0 && bkSrc.indexOf("exportedAt") >= 0, "打包带 app/schema/exportedAt 版本戳，schema 升版本时 parse 拒旧拒新明示");
  ok("bk.parse", bkSrc.indexOf("文件不是合法的 JSON") >= 0 && bkSrc.indexOf("不是本应用的备份文件") >= 0 && bkSrc.indexOf("备份文件版本不兼容") >= 0 && bkSrc.indexOf("备份内容缺失") >= 0 && bkSrc.indexOf("pickDataKeys(Object.keys(obj.data))") >= 0, "解析四类不合法各有明示错误文案，外星键过滤（只收 aigf_* + girlfriend 遗留键）");
  ok("bk.plan", bkSrc.indexOf("planRestore(data, currentKeys)") >= 0 && bkSrc.indexOf("!inBackup[k]") >= 0, "恢复计划：备份有→写回，现在有备份没有→删（完整迁移不留残键，备份时的清空态恢复出来也是清空态）");
  ok("bk.ui", settingsWxml.indexOf('bindtap="onBackup"') >= 0 && settingsWxml.indexOf("聊天备份") >= 0 && settingsSrc.indexOf('require("../../utils/backup")') >= 0 && settingsSrc.indexOf("wx.getStorageInfoSync()") >= 0 && settingsSrc.indexOf("backup.pickDataKeys(info.keys)") >= 0, "设置页「更多」备份入口：全量收集 storage 键（键随版本增减不维护手写清单），actionSheet 二选一");
  ok("bk.export", settingsSrc.indexOf("aigf_backup") >= 0 && settingsSrc.indexOf("wx.shareFileMessage") >= 0 && settingsSrc.indexOf("backup.packPayload(data") >= 0 && settingsSrc.indexOf("没发出去（文件已留在手机）") >= 0, "导出：JSON 落盘用户目录 aigf_backup → shareFileMessage 转发（发文件传输助手=上电脑留存），发送取消不误导");
  ok("bk.import", settingsSrc.indexOf("wx.chooseMessageFromFile") >= 0 && settingsSrc.indexOf("backup.parsePayload(r.data)") >= 0 && settingsSrc.indexOf("backup.planRestore(parsed.data") >= 0 && settingsSrc.indexOf("覆盖导入") >= 0 && settingsSrc.indexOf("wx.reLaunch") >= 0, "导入：从聊天记录选文件 → 解析校验 → 红字确认覆盖 → 写回+删残键 → reLaunch 全页重载各页重读新账");
  ok("bk.stale", bkSrc.indexOf("STALE_DAYS = 14") >= 0 && bkSrc.indexOf("function staleDays(meta, now, thresholdDays)") >= 0 && bkSrc.indexOf("never: true, stale: true") >= 0 && bkSrc.indexOf("stale: days >= limit") >= 0, "备份陈旧度纯函数：从未备份=never+stale，超 14 天 stale，今天备份 0 天（微信「备份与迁移」提醒同构，Node 可测）");
  ok("bk.meta", settingsSrc.indexOf('storage.get("aigf_backup_meta", null)') >= 0 && settingsSrc.indexOf("backup.staleDays(meta, Date.now())") >= 0 && settingsSrc.indexOf("从未备份 · 建议现在导出一份") >= 0 && settingsSrc.indexOf("天前备份 · ") >= 0, "运行状态区常驻备份行：上次备份时间/数据量，从未备份与超期文案区分");
  ok("bk.remind", settingsWxml.indexOf("backupStale ? 'stale' : ''") >= 0 && settingsWxml.indexOf('bindtap="onBackup"') >= 0 && settingsSrc.indexOf("backupStale: false") >= 0, "备份行超期转红（.stat.stale）+ 点行直开备份菜单 + 导出成功即时刷新提示态");
  ok("bk.recycle", settingsSrc.indexOf("fsm.readdir({") >= 0 && settingsSrc.indexOf('fsm.unlink({ filePath: dir + "/" + f, fail() {} })') >= 0 && settingsSrc.indexOf("complete: () => {\n            fsm.writeFile") >= 0, "导出前回收 aigf_backup 旧备份文件（cleanDir 家族）：转发份在微信侧，本地不堆积占配额");
  ok("bk.import-gate", settingsSrc.indexOf("空间门（v1.682.0）") >= 0 && settingsSrc.indexOf("need > Math.max(0, info.limitSize - info.currentSize) * 1024") >= 0 && settingsSrc.indexOf("backup.utf8Bytes(JSON.stringify(plan.write[k]))") >= 0 && settingsSrc.indexOf("量纲按字节") >= 0 && settingsSrc.indexOf("手机剩余空间装不下这份备份，恢复不了，现有数据原样保留") >= 0, "恢复空间门前置（v1.682.0，v1.683.0 量纲修正）：按键算增量需求（新值比现值大才占新空间，删键只腾不占），按字节算不按字符数——中文一个字 3 字节 UTF-8，字符数把 CJK 重的备份需求低估约 3 倍，门会系统性放行后执行段照样炸成混合态；超剩余空间整口早退零键被动，算不出异常跳门交执行段兜");
  ok("bk.import-verify", settingsSrc.indexOf("执行段逐口查真（v1.682.0）") >= 0 && settingsSrc.indexOf("if (!storage.set(k, plan.write[k]))") >= 0 && settingsSrc.indexOf("if (!storage.remove(k))") >= 0 && settingsSrc.indexOf("恢复没写完（存储空间不足），现有数据可能剩一半，清出空间后重新导入") >= 0, "恢复执行段逐键查 set/remove 返回值（v1.682.0）：第一个 false 即停，不硬跑 removes、不「已恢复」绿灯、不 reLaunch（混合态不能装成恢复成功藏进新账本页）");
  ok("bk.export-name-guard", settingsSrc.indexOf("if (f === name) return;") >= 0, "导出 readdir 清旧备份跳过与本次同名的份（v1.682.0）：同一分钟连发两次 unlink 与 writeFile 完成序不保证，不错杀刚写好的份");
  const bk = require("../miniprogram/utils/backup");
  ok("bk.bytes", typeof bk.utf8Bytes === "function" && bk.utf8Bytes("") === 0 && bk.utf8Bytes("a") === 1 && bk.utf8Bytes("你好") === 6 && bk.utf8Bytes("𝄞") === 4 && bk.utf8Bytes("a你𝄞") === 8 && bk.utf8Bytes({ 你: "好" }) === bk.utf8Bytes(JSON.stringify({ 你: "好" })), "UTF-8 字节数纯函数（v1.683.0）：空串 0/ASCII 1/中文 3 字节/代理对 4 字节逐字符展开，非字符串走 JSON.stringify——空间门需求按字节算，utf8Bytes 换成 .length 这里当场翻车（中文 3 字节≠1 字符）");
  ok("bk.import-size", settingsSrc.indexOf("(f.size || 0) > 10 * 1024 * 1024") >= 0 && settingsSrc.indexOf("这份文件太大了，不是本应用的备份文件，没导入") >= 0, "选文件大小早退（v1.683.0）：备份是纯文本 JSON、内容全部来自 10MB 上限的 wx 存储，超 10MB 必然不是备份文件——误选大视频整串读进内存白卡死，f.size 现成先看再读");
  ok("bk.meta-bytes", settingsSrc.indexOf("sizeBytes: backup.utf8Bytes(json)") >= 0, "备份记账 sizeBytes 按 UTF-8 字节（v1.684.0，v1.683.0 空间门同族量纲修正）：.length 是 UTF-16 字符数，中文 3 字节/字会低估约 3 倍——现在只写不读，也要留给未来一个真的数");

  // ---- 聊天数据统计（v1.436.0，QQ/微信年度报告同构）----
  const stSrc = read("utils/stats.js");
  const stWxss = read("pages/settings/settings.wxss");
  const st = require("../miniprogram/utils/stats");
  ok("st.mod", stSrc.indexOf("function dayKey(ts)") >= 0 && stSrc.indexOf("function compute(list, nowTs)") >= 0 && typeof st.compute === "function" && typeof st.dayKey === "function", "统计纯函数模块：dayKey 日键 + compute 主聚合，只吃消息数组与当前时间戳（Node 可测）");
  ok("st.compute", (() => {
    // 构造 12 条跨 3 天：d2 你 2 她 1，d1 她 5（最活跃），d0 今天 你 2 她 2（含语音 40 秒+图片+视频各 1）。
    // 锚点取每天正午——Date.now()-n 天 的钟点跨午夜会串天（st.streak 案同时验证 streak 不受影响）
    const noon = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); return d.getTime() - n * 86400000; };
    const mk = (role, ts, extra) => Object.assign({ role, ts }, extra || {});
    const list = [
      mk("user", noon(2)), mk("assistant", noon(2) + 3600000), mk("user", noon(2) + 7200000),
      mk("assistant", noon(1)), mk("assistant", noon(1) + 1), mk("assistant", noon(1) + 2), mk("assistant", noon(1) + 3), mk("assistant", noon(1) + 4),
      mk("user", noon(0), { voicePath: "/v/1.mp3", voiceSec: 40 }), mk("assistant", noon(0), { imgPath: "/i/1.jpg" }), mk("user", noon(0), { videoPath: "/v/1.mp4" }), mk("assistant", noon(0))
    ];
    const r = st.compute(list, Date.now());
    return r.total === 12 && r.mine === 4 && r.hers === 8 && r.activeDays === 3 && r.busiest.count === 5 && r.streak === 3 && r.media === 3 && r.voiceSec === 40 && st.dayKey(noon(0)).length === 10;
  })(), "主聚合各归位：总量/双侧/活跃天数/最活跃一天（她那 5 条）/连聊 3 天/媒体 3 条·语音 40 秒");
  ok("st.streak", (() => {
    const t = Date.now();
    const mk = (n) => ({ role: "user", ts: t - n * 86400000 });
    const gap = st.compute([mk(0), mk(1), mk(3)], t).streak; // 今天+昨天有，前天断 → 2
    const noToday = st.compute([mk(1), mk(2), mk(3)], t).streak; // 今天没聊从昨天起算 → 3
    const empty = st.compute([], t).streak; // 空账本 → 0
    const badTs = st.compute([{ role: "user" }, { role: "user", ts: 0 }], t).total; // 无 ts 脏行剔除
    return gap === 2 && noToday === 3 && empty === 0 && badTs === 0;
  })(), "连聊天数口径：今天没聊从昨天起算不断档、断档归位、空账本 0、无 ts 脏行剔除");
  ok("st.ui", settingsWxml.indexOf('bindtap="onStatsOpen"') >= 0 && settingsWxml.indexOf("聊天数据") >= 0 && settingsWxml.indexOf("statsOpen") >= 0 && settingsSrc.indexOf('require("../../utils/stats")') >= 0 && settingsSrc.indexOf("stats.compute(store.loadHistory(), Date.now())") >= 0 && settingsWxml.indexOf("按手机里留存的最近 500 条统计") >= 0, "运行状态区点行开半屏面板（我的状态面板同款开合家族），打开即重算+口径底注写明");
  ok("st.style", settingsWxml.indexOf("stats-grid") >= 0 && stWxss.indexOf(".stats-grid") >= 0 && stWxss.indexOf(".stats-num") >= 0 && stWxss.indexOf(".stats-item") >= 0, "3 列数字网格样式落位（面板壳复用 status-panel，暗色补全同块）");
  // v1.644.0 账本回同步同族（窗前快照整包覆写收编）：save() 不再整包写回陈旧 form——
  // form 是 onShow 冻结快照，窗里另一实例改的参数被整包冲回陈旧值（v1.579 同实例 think
  // 先例的跨实例换域）。钉三件：form0 基准在 onShow 同源构造、save() 只交改动字段
  // （没动过的字段落当下账本值）、bridgePin 展示副本恒交保持旧同步语义
  // 注入可见化（v1.439.0，SillyTavern Prompt Inspector 同构）：她每轮收到的 system 拼装
  // 此前只有机器知道——21 块软注入按序过 token 预算，哪块上了哪块没上从没处看。
  // inject.js 纯函数翻人话：标签/字符数/预览/上没上，裁块判定与 bridge/assemble.js 同口径
  const ij = require("../miniprogram/utils/inject");
  ok("ij.mod", typeof ij.report === "function" && typeof ij.preview === "function" && Array.isArray(ij.LABELS) && ij.LABELS.length === 21 && ij.LABELS[0] === "长期记忆" && ij.LABELS[20] === "当下叮嘱" && ij.DEFAULT_BUDGET === 16000, "注入清单纯函数模块：21 块标签表（序=chatFlow sysSofts 装配序）+ 服务端缺省预算 16000 同源");
  ok("ij.labels", (() => {
    // 标签序必须与 chatFlow.buildPayload 的 sysSofts 装配序同步（fuBlock/pmBlock 提前算好
    // 引用进数组，按数组字面量里的引用名链查序）
    const cfSrc = read("utils/chatFlow.js");
    const seq = ["memory.memoryBlock(", "hisLoreBlock(", "articleBlk,", "histBlock,", "style.block(", "petname.block(", "tact.note(", "will.note(", "repair.note(", "rhythm.note(", "fuBlock,", "pmBlock,", "promises.block(", "pledge.block(", "correct.block(", "residue.block(", "selectPhoto(", "tempAnswer(", "birthday.note(", "festivals.block("];
    let pos = -1;
    return seq.every((k) => { const p = cfSrc.indexOf(k, pos + 1); if (p < 0) return false; pos = p; return true; }) && ij.LABELS.length === seq.length + 1;
  })(), "软块标签序与 buildPayload 装配序一一同链核对（改装配序必须连动 LABELS）");
  ok("ij.preview", ij.preview("  \n\n 今天去了阳朔\n后续行", 5) === "今天去了阳…" && ij.preview("短句", 10) === "短句" && ij.preview(null, 5) === "", "预览取首个非空行：截断加省略号、短句原样、空输入空串");
  ok("ij.report-keep", (() => {
    const r = ij.report("abc", ["块一内容较长一些", "块二"], 10000); // tok 1+6+2=9
    const dft = ij.report("abc", [], undefined).budget === 16000 && ij.report("abc", [], -5).budget === 16000 && ij.report("abc", [], NaN).budget === 16000;
    return dft && r.rows.length === 3 && r.rows[0].status === "core" && r.rows[0].label === "身份层（永不裁）" && r.rows[1].status === "kept" && r.rows[1].label === "长期记忆" && r.rows[2].status === "kept" && r.rows[2].label === "他的档案" && r.keptCount === 2 && r.droppedCount === 0 && r.usedTokens === 9 && r.rows[2].tokens === 2;
  })(), "预算充裕全装上：core 行打头、软块按标签翻人话、usedTokens 同口径累加；缺省/非法预算回 16000");
  ok("ij.report-drop", (() => {
    const big = new Array(2001).join("今"); // 2000 个 CJK → 1400 tok
    const r = ij.report("", [big, "你好"], 100); // 大块 1400 装不下，后面小块 2 tok 仍装上
    const half = ij.report("", ["你好"], 1); // 预算太小连小块都装不下 → 全弃
    return r.rows[1].status === "dropped" && r.rows[2].status === "kept" && r.keptCount === 1 && r.droppedCount === 1 && half.rows[1].status === "dropped" && half.keptCount === 0;
  })(), "镜像 assemble 裁块口径：整块装不下整块放弃（不截半块）、跳过大块继续装后面小块、小块也装不下全弃");
  ok("ij.report-empty", (() => {
    const r = ij.report("", ["", "块"], 100);
    const over = ij.report("", ["a", "b"], 10000); // 超出标签表的软块 → 兜底名
    return r.rows[1].status === "empty" && r.emptyCount === 1 && r.droppedCount === 0 && r.rows[2].status === "kept" && r.keptCount === 1 && over.rows.length === 3;
  })(), "空块不进流水线（不算装上也不算放弃，状态单列）；行数对齐软块数组");
  ok("ij.snapshot", (() => {
    const cfSrc = read("utils/chatFlow.js");
    return cfSrc.indexOf("let lastIngredients = null;") >= 0 && cfSrc.indexOf("lastIngredients = { core: sysCore, softs: sysSofts, at: now0 };") >= 0 && cfSrc.indexOf("lastIngredients: () => lastIngredients") >= 0;
  })(), "chatFlow 内存快照最近一轮 core/softs（进程内不落盘，messages 不留——聊天本来可见）");
  ok("ij.ui", settingsWxml.indexOf('bindtap="onInjectOpen"') >= 0 && settingsWxml.indexOf("本轮注入") >= 0 && settingsWxml.indexOf("injectOpen") >= 0 && settingsWxml.indexOf("injectReport.rows") >= 0 && settingsWxml.indexOf("与服务端裁块同口径") >= 0 && stWxss.indexOf(".inject-list") >= 0 && stWxss.indexOf(".inject-mark") >= 0, "运行状态区「本轮注入」行+半屏面板落位：块行清单（✓装上/✕装不下/—空/◆身份层）+同口径底注");
  ok("ij.wire", settingsSrc.indexOf('require("../../utils/inject")') >= 0 && settingsSrc.indexOf('require("../../utils/chatFlow")') >= 0 && settingsSrc.indexOf("chatFlow.lastIngredients()") >= 0 && settingsSrc.indexOf("inject.report(ing.core, ing.softs, settings.sysBudget)") >= 0 && settingsSrc.indexOf("buildPayload(config.loadSettings(), store.loadHistory() || [], null, \"\", Date.now())") >= 0 && settingsSrc.indexOf("_injectCloseTimer") >= 0, "面板数据接线：有快照用最近一轮、进程刚起现场 dry-run 兜底（articleBlock 空 facts 零网络），开合同款 230ms 家族");
  // 长期记忆管理页（v1.437.0，ChatGPT 记忆管理/LobeChat 记忆列表同构）：她每轮都看的账本
  // 此前只有设置页一行条数，看不见内容更动不了。新页看全部（现行+过去账本）、手动补一条、
  // 删记错的；语义分工沿用 memory.js：AI del=封存留痕，用户手动删=真删
  const memJs = read("pages/memories/memories.js");
  const memWxml = read("pages/memories/memories.wxml");
  const memWxss = read("pages/memories/memories.wxss");
  const appJsonM = read("app.json");
  ok("mm.mod", appJsonM.indexOf('"pages/memories/memories"') >= 0 && memJs.indexOf('require("../../utils/memory")') >= 0 && memJs.indexOf("onShow() {\n    this.reload();") >= 0 && memJs.indexOf("starsOf") >= 0, "记忆页四件套+app.json 注册：onShow 即载账本，重要级星级展示（wOf 同档默认 3）");
  ok("mm.save", memJs.indexOf('memory.saveMemory(memory.loadMemory().concat([{ text, w: 3, ts: Date.now() }]))') >= 0 && memJs.indexOf("先写点她想记住的事") >= 0 && memJs.indexOf("next.splice(hit, 1);\n    memory.saveMemory(next);") >= 0, "手动补一条默认 w=3 入账本（空文案不进）；删现行=真删走 saveMemory（记错的没留痕必要，与 AI 封存分工；v1.640.0 起删当下账里身份对上的那条，锚随重定位换装移交见 mm.del-locate）");
  ok("mm.past", memJs.indexOf("memory.loadPast()") >= 0 && memJs.indexOf("memory.savePast(next)") >= 0 && memWxml.indexOf("onTogglePast") >= 0 && memWxml.indexOf("为止") >= 0, "过去账本可视面：折叠收纳 AI 封存的旧事实（until 展示），可删同款真删");
  ok("mm.del-locate", memJs.indexOf("locateMem(list, idx, text, ts)") >= 0
    && memJs.indexOf("locateMem(next, Number(d.index), d.text, d.ts == null ? null : Number(d.ts))") >= 0
    && memJs.indexOf("ts: m.ts") >= 0
    && memWxml.indexOf('data-text="{{item.text}}" data-ts="{{item.ts}}"') >= 0
    && (memWxml.match(/data-text=/g) || []).length === 2
    && memJs.indexOf("if (hit < 0) {\n      this.reload();\n      return;\n    }") >= 0, "记忆管理页删除口身份重定位（v1.640.0，账本回同步同族第十五钉·记忆账本第二员，v1.639 评论区/收藏同族换形）：v1.638.0 边界曾记「记忆管理页三口无 await 无窗零改动」——那是从整本覆写角度（onAdd/onDelete fresh-load 不覆写别家条目），但删除两口的下标是 onShow 渲染时的冻结下标，页面开着时后台提炼结算（v1.638 口，秒级～数十秒窗）/做梦整理（%8）/城市变迁落账后账本增删移位，tap 时 loadMemory() 刷的是新账、idx 还是窗前旧下标——盲 splice 错删邻居（手动删=真删无痕迹，重启救不回，v1.635 放弃落账同款断形反相：账本真少了一条）。修法（零新机制，快照对位同族换形）：reload 行带 ts 身份下账+wxml 绑 data-text/data-ts，onDelete/onDeletePast 走 locateMem 原位全同直接用、否则 text+ts 向外就近重定位（text/ts 入账后不改无编辑口，身份稳定），找不到=窗里已被结算删掉/封存进过去账，刷新回显当下账（意图已达成，静默）。边界：onAdd 无下标口原样、过去账本同口径（del 封存也移位）、同 text+ts 撞条取首个（applyOps 单批去重+手动补记 ts 间隔，撞面为空）");
  ok("mm.ui", memWxml.indexOf('bindtap="onDelete"') >= 0 && memWxml.indexOf("教她记住") >= 0 && memWxml.indexOf('bindtap="onAdd"') >= 0 && memWxss.indexOf(".mem-del") >= 0 && memWxss.indexOf(".mem-add") >= 0, "记忆条目删除钮+输入区「记下」按钮样式落位（红字删除同 multiDelete 家族）");
  ok("mm.wire", settingsWxml.indexOf('bindtap="onMemories"') >= 0 && settingsWxml.indexOf("上限 240") >= 0 && settingsWxml.indexOf("上限 120") < 0 && settingsSrc.indexOf('wx.navigateTo({ url: "/pages/memories/memories" })') >= 0, "设置页长期记忆行改导航入口（ChatGPT 记忆管理同构），顺路修陈旧口径 120→240（v1.178.0 起就是 240）");
  // 他的档案管理页（v1.440.0，ChatGPT 记忆管理同构姊妹篇）：她了解的他此前只有设置页
  // 一行条数——2176 条事实整本黑箱。新页卷筛选+搜索逐条可见可删，铁律沿 hisData
  // 零虚构零改写；删除=真删本地这一条（档案只增不改无封存），重推同事实会再进来
  const factsJs = read("pages/facts/facts.js");
  const factsWxml = read("pages/facts/facts.wxml");
  const factsWxss = read("pages/facts/facts.wxss");
  ok("hf.mod", appJsonM.indexOf('"pages/facts/facts"') >= 0 && factsJs.indexOf('require("../../utils/hisData")') >= 0 && factsJs.indexOf("onShow() {\n    this.reload();") >= 0, "档案页四件套+app.json 注册（memories 同族骨架）：onShow 即载账本，回页刷新");
  ok("hf.cat", factsJs.indexOf('hisData.CATALOG[f.category] || { label: "你的近况" }') >= 0 && factsWxml.indexOf('bindtap="onCat"') >= 0 && factsJs.indexOf('const cats = ["全部"].concat(Object.keys(buckets))') >= 0, "卷筛选 chips：label 与注入组卷同源 CATALOG，未知卷兜底「你的近况」，全部+实际有事实的卷");
  ok("hf.filter", factsJs.indexOf("g.versions.some((v) => v.fact.indexOf(q) >= 0)") >= 0 && factsWxml.indexOf('bindinput="onQuery"') >= 0, "卷 chips+关键词双通道过滤（v1.441.0 组级）：关键词命中组内任一版本即整组保留（认知演进链掐一半看不见来龙去脉），来源/时间不搜——零加工");
  ok("hf.del", factsJs.indexOf("hisData.removeFact(hisData.loadFacts(), item)") >= 0 && factsJs.indexOf("if (r.ok) hisData.saveFacts(r.list);") >= 0 && factsWxml.indexOf('bindtap="onDelete"') >= 0, "删除单条=真删本地（removeFact 幂等键定位纯函数，ok 才直存），删后 reload 回页即刷新");
  ok("hf.ui", factsWxml.indexOf("还没有——他的项目推送后这里就有了") >= 0 && factsWxss.indexOf(".fact-chip") >= 0 && factsWxss.indexOf(".fact-search") >= 0 && factsWxss.indexOf(".fact-del") >= 0, "空态+卷 chips/搜索框/红字删除样式落位（红字同 multiDelete 家族）");
  ok("hf.sync", factsJs.indexOf("onSync(e) {") >= 0 && factsJs.indexOf('if (this.data.syncing) return;') >= 0 && factsJs.indexOf('url: base + "/profile"') >= 0 && factsJs.indexOf("hisData.applyProfile(res.data)") >= 0 && factsJs.indexOf("hisData.saveSyncTs(maxTs)") >= 0 && factsWxml.indexOf('bindtap="onSync"') >= 0 && factsWxml.indexOf("从服务端重建") >= 0 && factsWxss.indexOf(".fact-sync.busy") >= 0, "从服务端重建（v1.614.0）：全量拉 /profile 不带 since + applyProfile 整卷替换 + 水位重算落 saveSyncTs——autoSync 的 mergeProfile 是增量合并（factId 只增更），bridge 端撤档后的幽灵事实（上游 id 重发号前的旧键）本地永远清不掉，整卷替换是唯一清口；同步中 busy 灰字防连点，本地删过的条目会被服务端卷回来（重推同事实本来也会再进来，同族语义）");
  ok("hf.his", read("utils/hisData.js").indexOf("function saveFacts(list)") >= 0 && read("utils/hisData.js").indexOf("function removeFact(facts, target)") >= 0 && read("utils/hisData.js").indexOf("f.source === t.source && f.key === t.key && f.fact === t.fact") >= 0, "hisData 配套：saveFacts 直写不动同步水位（删的条目 ts 小于水位不会回拉），removeFact id 优先/退化组合键定位");
  ok("hf.wire", settingsWxml.indexOf('bindtap="onFacts"') >= 0 && settingsWxml.indexOf("他项目推送的真实事实") >= 0 && settingsSrc.indexOf('wx.navigateTo({ url: "/pages/facts/facts" })') >= 0 && settingsSrc.indexOf("factsCount: hisData.loadFacts().length") >= 0, "设置页运行状态新增「他的档案」行（点行进档案页），条数 factsCount 随回页刷新");
  // 按事分组时间线（v1.441.0，mem0 记忆更新历史同构）：同 source+key 多版本是她认知的
  // 演进（注入侧每 key 取最新已是时间线语义），平铺视图里却是一串雷同条目像 bug——
  // 最新平铺、旧版本折叠可展开；key 为空不聚组（零改写铁律：只在视图层聚合）
  const gfRun = hisData.groupFacts([
    { source: "food", key: "忌口", fact: "不吃香菜", category: "food", ts: 2000, id: "f2" },
    { source: "food", key: "忌口", fact: "以前吃香菜", category: "food", ts: 1000, id: "f1" },
    { source: "note", key: "", fact: "零散一条", category: "misc", ts: 500, id: "f3" }
  ]);
  ok("fg.run", gfRun.length === 2 && gfRun[0].versions.length === 1 && gfRun[0].latest.fact === "不吃香菜" && gfRun[0].count === 2 && gfRun[0].catLabel === "你的饮食" && gfRun[1].versions.length === 0 && gfRun[1].count === 1, "groupFacts 直测：同 source+key 聚组（输入 ts 降序保序，latest=首条），空 key 独立成组不聚（count=1+versions），catLabel 走 CATALOG 兜底");
  ok("fg.mod", read("utils/hisData.js").indexOf("function groupFacts(facts)") >= 0 && read("utils/hisData.js").indexOf('"solo|" + (f.id || f.source + "|" + f.fact + "|" + f.ts)') >= 0 && factsJs.indexOf(".groupFacts(hisData.loadFacts())") >= 0, "hisData.groupFacts 纯函数导出：分组键 source+key、key 空退 solo 键逐条独立（没给主题键没法判断是不是同一件事）；页面渲染改走分组");
  ok("fg.ui", factsWxml.indexOf('wx:key="groupKey"') >= 0 && factsWxml.indexOf("还有 \" + g.versions.length + \" 个旧版本") >= 0 && factsWxml.indexOf('data-v="{{vi + 1}}"') >= 0 && factsWxss.indexOf(".fact-old") >= 0 && factsWxss.indexOf(".fact-toggle") >= 0, "时间线 UI：组卡题头（卷·key·N 条）+旧版本折叠 toggle+展开行灰字，旧版本行尾小删除钮（data-v 编码 0=最新/vi+1=旧版本）");
  ok("fg.del", factsJs.indexOf("vi === 0 ? g.latest : g.versions[vi - 1]") >= 0 && factsJs.indexOf('["list[" + gi + "].open"]: !item.open') >= 0, "组内删除语义：最新/任一旧版本都可删（removeFact 幂等键定位照旧），删后 reload；展开态走路径 setData 不整页重排");
  // 纪念日账（v1.442.0，倒数日 App 同构）：生日有聊天自动提取，恋爱纪念日/发工资日
  // 这类没有——手动记下来，到点/前 3 天她自然提起。与生日拼同一注入块（零 LABELS 改动）
  const daysMod = require("../miniprogram/utils/days");
  const cfDays = read("utils/chatFlow.js");
  ok("dy.mod", appJsonM.indexOf('"pages/days/days"') >= 0 && cfDays.indexOf('require("./days")') >= 0 && cfDays.indexOf("birthday.note(now0) + (birthday.note(now0) && days.note(now0) ? \"\\n\" : \"\") + days.note(now0)") >= 0, "days.js 四件套+app.json 注册：纪念日 note 与生日 note 拼同一日历软块（双空整块空不占预算），零 LABELS 改动");
  const daysFix = new Date(2026, 5, 10).getTime();
  ok("dy.until", daysMod.daysUntil({ m: 6, d: 10 }, daysFix) === 0 && daysMod.daysUntil({ m: 6, d: 12 }, daysFix) === 2 && daysMod.daysUntil({ m: 6, d: 8 }, daysFix) > 350, "daysUntil 直测：当天=0、明天=2 内、今年过了看明年（gap 明显进三百多位）");
  const addOk = daysMod.add([], "恋爱纪念日", 5, 20);
  ok("dy.add", addOk.ok && addOk.list.length === 1 && addOk.list[0].m === 5 && addOk.list[0].d === 20 && addOk.list[0].yearly === true && !daysMod.add([], "", 5, 20).ok && !daysMod.add([], "x", 13, 1).ok && !daysMod.add([], "x", 4, 31).ok, "add 直测：合法入账（yearly 年年重复），空名/月越界/4-31 笔误全拦（dim 月天校验，JS 静默滚日会让她对不上你填的）");
  ok("dy.note", daysMod.note(new Date(2026, 5, 10).getTime()) === "" && daysMod.add.length === 4, "note 平时返回空串不占预算（当月无临近纪念日）");
  ok("dy.ui", read("pages/days/days.wxml").indexOf('bindtap="onAdd"') >= 0 && read("pages/days/days.wxml").indexOf('bindtap="onDelete"') >= 0 && read("pages/days/days.wxml").indexOf("就是今天") >= 0 && read("pages/days/days.wxss").indexOf(".day-del") >= 0 && read("pages/days/days.wxss").indexOf(".day-empty") >= 0, "纪念日页 UI 落位：倒计时右侧列（今天绿色高亮）+红字删除+空态+底部添加表单（名称/月/日三格即存）");
  ok("dy.wire", settingsWxml.indexOf('bindtap="onDays"') >= 0 && settingsWxml.indexOf("记下她该惦记的日子") >= 0 && settingsSrc.indexOf('wx.navigateTo({ url: "/pages/days/days" })') >= 0, "设置页「更多」区新增「纪念日」行（倒数日同构入口），点行进管理页");
  // 纪念日提醒条（v1.443.0，倒数日 App 桌面小组件同构）：note 只注给她让她提起，我自己
  // 也别忘——聊天页顶部常驻条补「我别忘」的半边。当天/临近 3 天窗同 note，多条取 gap 最小
  const chatWxmlDays = read("pages/chat/chat.wxml");
  const chatWxssDays = read("pages/chat/chat.wxss");
  const chatJsDays = read("pages/chat/chat.js");
  daysMod.save(daysMod.add(daysMod.load(), "恋爱纪念日", 6, 10).list);
  daysMod.save(daysMod.add(daysMod.load(), "发工资日", 6, 11).list);
  const bDay = daysMod.banner(daysFix);
  const bNext = daysMod.banner(new Date(2026, 5, 11).getTime()); // 6-11：发工资日当天 gap=0 压过恋爱 gap=1
  const bWin = daysMod.banner(new Date(2026, 5, 9).getTime()); // 6-9：恋爱 gap=1 < 发工资 gap=2
  ok("dy.banner", !!bDay && bDay.name === "恋爱纪念日" && bDay.gap === 0 && !!bNext && bNext.name === "发工资日" && bNext.gap === 0 && !!bWin && bWin.name === "恋爱纪念日" && bWin.gap === 1 && daysMod.banner(new Date(2026, 8, 1).getTime()) === null && daysMod.banner.length === 1, "banner 当天提醒条直测：窗内渲染就绪 {name,gap}，多条取 gap 最小（6-11 发工资日 gap=0 压过恋爱 gap=1、6-9 恋爱 gap=1 压过发工资 gap=2，谁近提谁不是取首条），窗外 null 不占布局；注：daysUntil 过了就翻年，6-12 视角两条都翻年出窗");
  daysMod.save([]);
  ok("dy.bar-ui", chatWxmlDays.indexOf('wx:if="{{dayBanner}}"') >= 0 && chatWxmlDays.indexOf('bindtap="onDayBannerTap"') >= 0 && chatWxmlDays.indexOf("就是今天") >= 0 && chatWxmlDays.indexOf("dayBanner.gap === 0 ? 'today' : 'soon'") >= 0 && chatWxssDays.indexOf(".day-bar") >= 0 && chatWxssDays.indexOf(".day-bar.today") >= 0 && chatWxssDays.indexOf("var(--wx-brand, #07c160)") >= 0 && chatWxssDays.indexOf("#fa9d3b") >= 0, "day-bar UI 落位：pin-bar 同家族 flex 条（当天绿 --wx-brand/临近橙 WeUI ORANGE），label「就是今天/快到了」+文案「今天是「名」/「名」还有 n 天」，点条进管理页");
  ok("dy.bar-wire", chatJsDays.indexOf('require("../../utils/days")') >= 0 && chatJsDays.indexOf("refreshDaysBanner() {") >= 0 && chatJsDays.indexOf("const b = days.banner(Date.now())") >= 0 && chatJsDays.indexOf("if (!!b !== !!cur || (b && cur && (b.name !== cur.name || b.gap !== cur.gap)))") >= 0 && chatJsDays.indexOf('wx.navigateTo({ url: "/pages/days/days" })') >= 0 && chatJsDays.indexOf("this.refreshDaysBanner(); // 纪念日提醒条") >= 0, "chat 页接线：onShow 现算零落库（变了才 setData 省渲染，过完窗静默消失同置顶条口径），点条 onDayBannerTap 跳管理页");
  // 心情可见化（v1.438.0，微信头像状态标同构）：两轴引擎一直在算但界面零透出——系统知道
  // 的，人也要知道（v1.434.0 备份可见化同族）。资料页朋友资料行挂 emoji+人话，点行看说明
  const moodM = require("../miniprogram/utils/mood");
  const nowF = Date.now();
  const fHappy = moodM.moodFace({ valence: 0.8, energy: 0.7, closeness: 40, updatedAt: nowF }, nowF);
  const fLow = moodM.moodFace({ valence: -0.4, energy: 0.2, closeness: 30, updatedAt: nowF }, nowF);
  const fFlat = moodM.moodFace({ valence: 0.2, energy: 0.4, closeness: 30, updatedAt: nowF }, nowF);
  const fUpset = moodM.moodFace({ valence: -0.9, energy: 0.1, closeness: 30, updatedAt: nowF }, nowF);
  const fDecay = moodM.moodFace({ valence: 0.9, energy: 0.9, closeness: 30, updatedAt: nowF - 30 * 24 * 3600e3 }, nowF);
  ok("mf.face", fHappy.emoji === "😄" && fHappy.line.indexOf("挺高兴") >= 0 && fHappy.line.indexOf("挺有精神") >= 0 && fLow.emoji === "😞" && fLow.line.indexOf("人有点累") >= 0 && fUpset.emoji === "😔", "moodFace 纯函数：五档 emoji+活力修饰逐档对（happy 挺高兴·挺有精神 / low 有点低落·人有点累 / upset 有情绪），closeness 不裸露数字");
  ok("mf.decay", fFlat.line === "心情不错" && fDecay.emoji !== "😄" && fDecay.emoji !== "😔", "看板按此刻算：先走时间账（30 天前的兴奋衰减回底色不再挂 😄），活力中段不修饰（心情不错 裸档位）；tier 滞回是聊天防抖、看板按纯 valence 定档（tier:-1 传入）");
  const profileJsM = read("pages/profile/profile.js");
  const profileWxmlM = read("pages/profile/profile.wxml");
  ok("mf.wire", profileJsM.indexOf('require("../../utils/mood")') >= 0 && profileJsM.indexOf("mood.moodFace(m, Date.now())") >= 0 && profileJsM.indexOf("onMoodTap") >= 0 && profileWxmlM.indexOf('bindtap="onMoodTap"') >= 0 && profileWxmlM.indexOf("心情") >= 0 && profileJsM.indexOf("herStatus") < 0, "资料页朋友资料行接线：心情行点开状态卡（v1.514.0 从 toast 升级，卡内可赞）；herStatus 退役钉保持干净（心情是真算的状态，不是虚构状态档）"); // v1.514.0 锚同步
  // 她的状态形态（v1.514.0，微信状态 同构）：v1.438.0 心情行只是资料页一行灰字——微信状态
  // 的辨识形态（头像右下状态尾巴、点开状态卡、卡内点赞）缺位。尾巴=心情 emoji 小圆徽悬头像
  // 右下，点尾巴/心情行开卡；卡=大 emoji+词+说明+时效+赞；赞落账 24h 一条状态只赞一次
  //（微信状态 24h 生命周期口径）。命名避 herStatus 退役钉（状态卡走 status* 族）。
  ok("hs.wire", profileJsM.indexOf("store.loadStatusLikeAt()") >= 0 && profileJsM.indexOf("store.saveStatusLikeAt(Date.now())") >= 0 && profileJsM.indexOf("Date.now() - likeAt < STATUS_LIKE_WINDOW") >= 0 && profileJsM.indexOf("onStatusLike() {") >= 0 && profileJsM.indexOf("if (this.data.statusLiked) return;") >= 0, "状态卡接线：onShow 判 24h 赞账、onMoodTap 开卡、onStatusLike 落账去重（赞过 return 不重复落）；命名走 status* 族避开 herStatus 退役钉");
  ok("hs.wxml", profileWxmlM.indexOf('class="status-tail"') >= 0 && profileWxmlM.indexOf('bindtap="onMoodTap"') >= 0 && profileWxmlM.indexOf('class="status-card"') >= 0 && profileWxmlM.indexOf('catchtap="onStatusLike"') >= 0 && profileWxmlM.indexOf('wx:if="{{statusOpen}}"') >= 0 && profileWxmlM.indexOf("24 小时内有效") >= 0, "状态形态落位：头像右下尾巴 + 全屏状态卡（大 emoji/词/说明/时效/赞钮），卡体 catchtap 拦截冒泡只有点遮罩关");
  const profileWxssM = read("pages/profile/profile.wxss");
  ok("hs.wxss", profileWxssM.indexOf(".status-tail") >= 0 && profileWxssM.indexOf(".status-mask") >= 0 && profileWxssM.indexOf(".status-like.on") >= 0 && profileWxssM.indexOf("right: -6rpx") >= 0 && profileWxssM.indexOf("bottom: -6rpx") >= 0, "尾巴悬边样式（右下 -6rpx 白底圆徽不被 avatar overflow 裁切，壳层 avatar-wrap 扛 margin）+ 卡族样式（mask/card/like.on 已赞转灰）");
  const storeSrcHs = read("utils/store.js");
  ok("hs.store", storeSrcHs.indexOf('const STATUS_LIKE_KEY = "aigf_status_like_at"') >= 0 && storeSrcHs.indexOf("loadStatusLikeAt, saveStatusLikeAt") >= 0, "赞账独立键 aigf_status_like_at 落 store（loadPin/savePin 同族 24h 时刻账）");
  // 设置备注和标签（v1.518.0，微信好友资料页 同构）：personaName 此前全局没有任何编辑入口
  //（设置页无输入框，全仓只有 config.js 默认值）——微信里改称呼本来就在资料页设备注。备注
  // 即 personaName 显示名，保存后聊天顶/朋友圈署名随各页 onShow 重读全局同步（零新接线）；
  // 清空备注=回默认 TA（微信清备注恢复昵称同款语义，页面侧 || "TA" 口径）；标签无数据链
  // 第一版只做备注，入口文案保留微信全称
  ok("rk.wire", profileJsM.indexOf("onEditRemark() {") >= 0 && profileJsM.indexOf('remarkDraft: config.loadSettings().personaRemark || ""') >= 0 && profileJsM.indexOf("config.saveSettings({ personaRemark: draft })") >= 0 && profileJsM.indexOf('"profile.name": draft || "TA"') >= 0 && profileJsM.indexOf("onRemarkDraft(e) {") >= 0 && profileJsM.indexOf("onRemarkPanelTap() {}") >= 0, "备注编辑接线：onEditRemark 开浮层预填 personaName、onRemarkSave trim 落 config.saveSettings 且资料页名字行即时跟上（聊天/朋友圈 onShow 重读同步）、面板 catchtap 拦冒泡只有点遮罩关");
  ok("rk.ui", profileWxmlM.indexOf('class="cell link remark-row"') >= 0 && profileWxmlM.indexOf('bindtap="onEditRemark"') >= 0 && profileWxmlM.indexOf("设置备注和标签") >= 0 && profileWxmlM.indexOf('wx:if="{{remarkOpen}}"') >= 0 && profileWxmlM.indexOf('bindinput="onRemarkDraft"') >= 0 && profileWxmlM.indexOf('bindtap="onRemarkSave"') >= 0 && profileWxmlM.indexOf('focus="{{remarkOpen}}"') >= 0 && profileWxssM.indexOf(".remark-mask") >= 0 && profileWxssM.indexOf(".remark-btn.primary") >= 0 && profileWxssM.indexOf("@keyframes remarkUp") >= 0, "备注形态落位：头像区下「设置备注和标签」独立白条 + 底部滑入编辑浮层（textarea 预填 maxlength=30、提示行说明改完全局跟名、取消/保存双钮绿底保存）");
  // 点头像开大图预览（v1.519.0，微信点好友头像进头像大图 同构）：系统 previewImage 同形态
  // 可保存。v1.665.0 起头像吃她的头像数据源（meAvatar 错挂退役），无图 tap 转选图口
  ok("av.wire", profileJsM.indexOf("onAvatarPreview() {") >= 0 && profileJsM.indexOf("const src = this.data.avatarSrc;") >= 0 && profileJsM.indexOf("if (!src) return this.onAvatarChoose();") >= 0 && profileJsM.indexOf("wx.previewImage({ urls: [src], current: src });") >= 0, "头像大图接线：onAvatarPreview 取她的头像真 URL 开 wx.previewImage（current=src 单图全屏），无图转 onAvatarChoose 选图口（灰人像态预览无 URL）");
  ok("av.wxml", profileWxmlM.indexOf('<view class="avatar" bindtap="onAvatarPreview" bindlongpress="onAvatarLongPress">') >= 0, "头像本体挂 tap+longpress（status-tail 尾巴兄弟节点自带 onMoodTap 不冲突，点尾巴开状态卡/点头像开大图各走各链）");
  // 她的头像（v1.665.0）：avatarSrc 数据位全链（气泡/浮层/来电浮条/通话页/朋友圈三处/
  // 资料页）早已备好但全仓零赋值——她的头像永远是灰人像；且她的资料页 wx:if 错误地
  // meAvatar（我的头像）优先，归属错乱。本轮：utils/her.js 数据源建成（镜像 me.js
  // unlink+copyFile 落盘，单字段单写者无对位窗）+ 资料页头像设置口（无图 tap 选图/有图
  // tap 大图/长按换图）+ 四页 onShow/onLoad 读源全链贯通
  const herSrc = read("utils/her.js");
  const chatSrcHa = read("pages/chat/chat.js");
  const momentsSrcHa = read("pages/moments/moments.js");
  const callSrcHa = read("pages/call/call.js");
  ok("ha.save", herSrc.indexOf('const HER_KEY = "aigf_her";') >= 0 && herSrc.indexOf('const AVATAR_PATH = files.root() + "/aigf_her_avatar.png";') >= 0 && herSrc.indexOf("unlink") >= 0 && herSrc.indexOf("copyFile") >= 0 && herSrc.indexOf("storage.set(HER_KEY, { avatar: AVATAR_PATH })") >= 0, "her.saveAvatar temp 落盘：unlink 旧+copyFile 新到 aigf_her_avatar.png（temp 路径会失效必须落盘，copyFile 不覆盖），storage 落账 aigf_her；拷贝失败回退当下账本头像，单字段单写者不需要 me.saveMe 多字段对位窗");
  const herMod = require("../miniprogram/utils/her.js");
  eq("ha.roundtrip", await herMod.saveAvatar("D:/tmp/her-x.png"), herMod.AVATAR_PATH);
  eq("ha.load", herMod.loadAvatar(), herMod.AVATAR_PATH);
  delete storage.aigf_her; // 空态：未设头像 loadAvatar 空串（各页灰人像兜底自行决定）
  eq("ha.empty", herMod.loadAvatar(), "");
  ok("ha.profile", profileJsM.indexOf("avatarSrc: her.loadAvatar(),") >= 0 && profileJsM.indexOf("onAvatarChoose() {") >= 0 && profileJsM.indexOf("onAvatarLongPress() {") >= 0 && profileJsM.indexOf("her.saveAvatar(temp).then((saved) => {") >= 0 && profileJsM.indexOf("me.displayMe") === -1 && profileJsM.indexOf("meAvatar:") === -1 && profileWxmlM.indexOf('wx:if="{{meAvatar}}"') === -1, "资料页接线：onShow 读 her 源、onAvatarChoose 选图落盘当页生效、长按换图同口；meAvatar（我的头像）错挂退役——她的资料页头像归属归正，wxml meAvatar wx:if 撤净");
  ok("ha.chat", chatSrcHa.indexOf("const herAvatar = herStore.loadAvatar();") >= 0 && chatSrcHa.indexOf("if (herAvatar !== this.data.avatarSrc) this.setData({ avatarSrc: herAvatar });") >= 0, "聊天页接线：onShow diff 读源（同 meAvatar 家族口径），气泡/聊天信息浮层/来电浮条同 data 共源，资料页选图返回即刷新");
  ok("ha.moments", momentsSrcHa.indexOf("this.setData({ avatarSrc: her.loadAvatar() });") >= 0, "朋友圈接线：onShow 读源，封面署名头像/她侧帖子头像/我点赞行三处同 data 共源");
  ok("ha.call", callSrcHa.indexOf("this.setData({ avatarSrc: her.loadAvatar() });") >= 0 && callSrcHa.indexOf("assets/avatar.png") === -1, "通话页接线：onLoad 读源，大头像与视频态无照片回退同源（注释里从未存在的 assets/avatar.png 意图随之落账）");
  // 资料页右上 ⋯ 菜单（v1.520.0，微信好友资料页 同构）：⋯ 此前死钮——微信资料页右上 ⋯
  // 是活的，菜单第一项「设置备注和标签」与 v1.518.0 备注浮层同链；加入黑名单/投诉无真账
  // 不造；笔形死钮退役（微信资料页无笔形钮，那是朋友圈个人主页元素，v1.429 时代残留）
  ok("mn.wire", profileJsM.indexOf("onMoreTap() {") >= 0 && profileJsM.indexOf('itemList: ["设置备注和标签"]') >= 0 && profileJsM.indexOf("if (r.tapIndex === 0) this.onEditRemark();") >= 0, "⋯ 菜单接线：onMoreTap 开 ActionSheet，第一项设置备注和标签复用 onEditRemark 同链（微信 ⋯ 菜单第一项同位）");
  ok("mn.wxml", profileWxmlM.indexOf('class="profile-more" bindtap="onMoreTap"') >= 0 && profileWxmlM.indexOf("profile-edit") < 0 && profileWxmlM.indexOf("user-edit-outline.svg") < 0, "⋯ 挂 tap 活钮 + 笔形死钮退役（profile-edit/user-edit-outline.svg 不在资料页 wxml）");
});

// 朋友圈入口红点（v1.540.0，微信发现页「朋友圈」项红点 同构）：她发过新动态没看过
// 才亮，点开朋友圈即算看过。资料页入口此前永远无新讯号——她发了新动态他不知道。
{
  const rdStore = require("../miniprogram/utils/store");
  const rdProfileJs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/profile/profile.js", "utf-8");
  const rdProfileWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/profile/profile.wxml", "utf-8");
  const rdProfileWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/profile/profile.wxss", "utf-8");
  const rdMomentsJs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/moments/moments.js", "utf-8");
  ok("rd.store", typeof rdStore.loadMomentsLastRead === "function" && typeof rdStore.saveMomentsLastRead === "function" && rdStore.loadMomentsLastRead() === 0, "红点账本：loadMomentsLastRead/saveMomentsLastRead（aigf_moments_last_read，未读过返回 0 即「永远比新动态旧」，异常静默同家族口径）");
  ok("rd.profile", rdProfileJs.indexOf('require("../../utils/feed")') >= 0 && rdProfileJs.indexOf("const lastRead = store.loadMomentsLastRead();") >= 0 && rdProfileJs.indexOf("const posts = feed.load();") >= 0 && rdProfileJs.indexOf("momentsRed: posts.length > 0 && posts[posts.length - 1].at > lastRead") >= 0 && rdProfileWxml.indexOf('wx:if="{{momentsRed}}" class="moments-dot"') >= 0 && rdProfileWxss.indexOf(".moments-dot") >= 0 && rdProfileWxss.indexOf("#fa5151") >= 0, "红点判新+落位：资料页 onShow 纯读 feed 账最新条 at 晚于上次看过才亮（feed.load 纯读不补发——补发归 chatFlow 聊天轮，红点只看账不造账），「朋友圈」标题右侧 16rpx 红圆点（#fa5151 同 moments 铃铛红点家族）");
  ok("rd.clear", rdMomentsJs.indexOf("store.saveMomentsLastRead(Date.now());") >= 0 && rdMomentsJs.indexOf("onShow() {") >= 0 && rdMomentsJs.indexOf("store.saveMomentsLastRead(Date.now());") < rdMomentsJs.indexOf("const meInfo"), "打开即看过：moments onShow 进页第一件事记 lastRead 清点（微信点开朋友圈红点即熄同款口径，不细到刷到哪条），回资料页 onShow 重判自然熄");
}

// 关键词彩蛋（v1.531.0，微信聊天关键词特效同构）：文字命中「么么哒/生日快乐/想你了」
// 全屏表情雨。纯视觉不落库不进模型上下文；三处触发（他发出/她落定/收藏再发）。
{
  const fxJs = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.js", "utf-8");
  const fxWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const fxWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("fx.map", fxJs.indexOf('{ kw: "么么哒", emo: "💋" }') >= 0 && fxJs.indexOf('{ kw: "生日快乐", emo: "🎂" }') >= 0 && fxJs.indexOf('{ kw: "happy birthday", emo: "🎂" }') >= 0 && fxJs.indexOf('{ kw: "想你了", emo: "✨" }') >= 0 && fxJs.indexOf("const FX_CELLS = 14;") >= 0, "关键词映射：微信 8.x 仍在生效的经典三连（么么哒💋/生日快乐🎂含英文/想你了✨），14 粒同微信量级");
  ok("fx.run", fxJs.indexOf("runChatFx(text) {") >= 0 && fxJs.indexOf("CHAT_FX.find((x) => t.indexOf(x.kw) >= 0)") >= 0 && fxJs.indexOf("if (this._fxTimer) clearTimeout(this._fxTimer);") >= 0 && fxJs.indexOf('this.setData({ fxCells: cells });') >= 0 && fxJs.indexOf("}, 4800);") >= 0 && fxJs.indexOf("if (!this.unloaded) this.setData({ fxCells: [] });") >= 0, "放雨：命中取第一条关键词→14 粒随机散点（left/delay/dur）setData，连发重复触发整场重开（先清旧 timer），4.8s 后收层归零、unloaded 守卫");
  ok("fx.both", fxJs.indexOf("this.runChatFx(text); // 关键词彩蛋（v1.531.0）：发出即触发，不等她回（微信同款）") >= 0 && fxJs.indexOf("if (!failed && !cont && !callBridge.findCall()) { this.runChatFx(content); this.msgTone(); this.msgBuzz(); }") >= 0, "双方触发：他发出即触发（气泡上屏后就放，不等她回不等问题）；她回复落定才触发——失败/继续续写轮不重放（一次命中一场雨）；v1.534.0 起落定行与消息提示音同门合并（v1.536.0 落定行补 msgBuzz 改锚）；v1.621.0 落定行挂通话探针（tx.incallfx 同款，他主动链不在此行）");
  // v1.621.0 通话中不演被动反馈（通话同族第十三钉）：她回复落定的三连被动形态（彩蛋雨/
  // 提示音/震动）通话中全收——正通着话她的声音就在他耳边（v1.432.0 通话内转写），页面上
  // 再响 msg.wav、再震、再飘一场雨=同页三重重复通知（v1.620 同页双声源家族同款论点）。
  // 修法：落定三连行挂同款探针一处全挡（msgTone/msgBuzz 调用点唯一，runChatFx 落定触发同
  // 此行）；他主动发的彩蛋（发出即触发的主动链）不拦——用户主动动作的即时反馈，同 v1.617
  // 口径；隐没页守卫原样。chat-page 行为用例：通话中落定不震不飘，挂断后照常三连。
  ok(
    "tx.incallfx",
    fxJs.indexOf("通话中不演被动反馈（v1.621.0，!callBridge.findCall() 同款探针，通话同族第十三钉）") >= 0 &&
      fxJs.indexOf("if (!failed && !cont && !callBridge.findCall()) { this.runChatFx(content); this.msgTone(); this.msgBuzz(); }") >= 0
  ); // 落定三连探针：一处全挡雨/音/震，主动链（他发出触发）与振铃链不在其列
  ok("fx.fwd", fxJs.indexOf("this.runChatFx(userMsg.content); // 关键词彩蛋（v1.531.0）：再发文字同款触发（微信转发同款）") >= 0, "收藏再发文字同款触发（consumeFavResend send 闭包，微信转发消息同款）");
  ok("fx.zctx", fxJs.indexOf("纯视觉：不落库、不进模型上下文、不进搜索/导出，播完即散") >= 0, "纯视觉口径声明：账本/模型上下文/搜索/导出全然不见这条链");
  ok("fx.clear", fxJs.indexOf("if (this._fxTimer) { clearTimeout(this._fxTimer); this._fxTimer = null; } // 彩蛋雨收尾随页面销毁一并收（v1.531.0）") >= 0, "onUnload 收尾计时器随页面销毁一并收（同 _flashTimer/_remTimer 家族口径）");
  ok("fx.wxml", fxWxml.indexOf('wx:if="{{fxCells.length}}" class="fx-rain"') >= 0 && fxWxml.indexOf('class="fx-drop"') >= 0 && fxWxml.indexOf("style=\"left:{{item.left}}%;animation-delay:{{item.delay}}s;animation-duration:{{item.dur}}s\"") >= 0 && fxWxml.indexOf("pointer-events none 不接事件、播完 js 清空归零") >= 0, "雨层落位：fx-rain 整层 wx:if 挂浮层家族之后，粒子 text 内联 left/delay/dur 随机散点");
  ok("fx.wxss", fxWxss.indexOf(".fx-rain {") >= 0 && fxWxss.indexOf("z-index: 50; /* 压过输入栏(dock 40)，让在浮层遮罩(60)之下 */") >= 0 && fxWxss.indexOf("pointer-events: none;") >= 0 && fxWxss.indexOf("@keyframes fxFall") >= 0 && fxWxss.indexOf("translateY(118vh)") >= 0, "雨层样式：fixed 全页不接事件 z 50（压过 dock 40、让在遮罩 60 之下），fxFall 从视口上方落到底部带轻摆");
}

// 语音播放头像摇动（v1.559.0，微信播放语音头像摇 同构）：谁的语音在播谁的头像摇（±8deg 0.6s），
// 暂停/播完/切条 class 自动摘即停。纯视觉零 js 态新增——绑定现成 playingVoice。
{
  const vaWxml = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxml", "utf-8");
  const vaWxss = require("fs").readFileSync(__dirname + "/../miniprogram/pages/chat/chat.wxss", "utf-8");
  ok("va.wxml", vaWxml.indexOf('class="avatar user-avatar {{playingVoice === item.msg.id ? \'vo-shake\' : \'\'}}"') >= 0 && vaWxml.indexOf("class=\"avatar ai-avatar {{item.groupTail === false ? 'ghost' : ''}} {{playingVoice === item.msg.id ? 'vo-shake' : ''}}\"") >= 0, "双侧头像挂播态：我侧/她侧头像都绑 playingVoice === item.msg.id（谁的消息在播谁的头像摇，groupTail ghost 口径不动），暂停不进绑定同微信暂停语义");
  ok("va.wxss", vaWxss.indexOf("@keyframes avaShake") >= 0 && vaWxss.indexOf("transform: rotate(8deg);") >= 0 && vaWxss.indexOf("transform: rotate(-8deg);") >= 0 && vaWxss.indexOf("animation: avaShake 0.6s ease-in-out infinite;") >= 0, "摇动样式：avaShake ±8deg 0.6s 循环（微信小幅快摇量级），.avatar.vo-shake 挂 infinite 播完自动停");
}


(async () => {
  // 串行跑惰性 thunk（push 的是函数本体，调用才启动）：
  // v1.2.7 修「收尾丢断言」；v1.3.0 起改串行——原来 push 已启动的 IIFE，同步段立刻执行，
  // 多套都装自己的 wx.request 会互踩（trending 在 push 时就覆掉 LLM 精评套件的 mock）。
  for (const t of asyncTests) await t();
  console.log(`\nsmoke: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
})();
