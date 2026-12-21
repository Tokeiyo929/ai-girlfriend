// 离线运行真实聊天 Page，模拟微信数据桥、文件与请求回调。
const assert = require("node:assert/strict");
const config = require("../miniprogram/utils/config");
const flow = require("../miniprogram/utils/chatFlow");
const ai = require("../miniprogram/utils/ai");
const store = require("../miniprogram/utils/store");
const reminder = require("../miniprogram/utils/reminder"); // v1.650.0 语音条提醒运行时用例（onRemind 通用链落库断言）
const { label: timeLabel } = require("../miniprogram/utils/timeGroup"); // v1.656.0 滚动时间胶囊（断言与页面同措辞域）

const storage = new Map();
const streams = [];
const timers = new Set();
const settle = () => new Promise((resolve) => setImmediate(resolve));
const savedFiles = new Set();
let photoDir;
let actionSheetChoice = 0;
let actionSheetPick = null; // 按文本选点（优先于索引，防菜单演进踩位——v1.239.0 加「继续」后翻译从 4 挪到 5 的教训）
let sheetPickQueue = []; // 嵌套二级菜单按序取点（v1.650.0 语音条提醒：一级语音菜单→二级 onRemind 档位菜单；空队列回落 actionSheetPick/Choice 原口径）
let sheetCalls = 0;
let lastSheetItems = null;
let clip = "";
let navCalls = []; // navigateTo 录音（v1.528.0 拍一拍退役后头像单击直进资料卡，导航可见才可断言）
let previewCalls = []; // previewMedia 录音（v1.651.0 引用缩略图点开原图走 onPreviewImg 全段连滑）
let queryStubs = null; // SelectorQuery 桩（v1.656.0 滚动时间胶囊用例投喂）：{ rects: [内容 top...], scroll: scrollTop }
const files = {
  readdir: ({ dirPath, success }) => success({ files: [...savedFiles].filter((p) => p.indexOf(dirPath + "/") === 0).map((path) => path.split("/").pop()) }),
  unlink: ({ filePath }) => savedFiles.delete(filePath),
  mkdir: ({ dirPath, complete }) => { photoDir = dirPath; complete(); }, // 同步 complete：v1.680.0 commitVoice 先建目录多一跳，异步桩把落账推到断言窗口外（ledger-page 同款）
  copyFile: ({ destPath, success }) => {
    assert.equal(destPath.slice(0, destPath.lastIndexOf("/")), photoDir);
    savedFiles.add(destPath);
    success();
  },
  readFile: ({ success }) => success({ data: "cGhvdG8=" })
};
global.wx = {
  env: { USER_DATA_PATH: "/test" },
  getFileSystemManager: () => files,
  getWindowInfo: () => ({ statusBarHeight: 20 }),
  getStorageSync: (key) => structuredClone(storage.get(key)),
  setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
  removeStorageSync: (key) => storage.delete(key),
  showModal: ({ success }) => success({ confirm: true }),
  showToast() {},
  showLoading() {}, // 转写中提示（v1.653 占位重试 retryTranscribe 走此链）
  hideLoading() {},
  vibrateShort() {}, // 触感反馈（v1.231.0）：mock 空实现
  setInnerAudioOption() {}, // 听筒/倍速全局设置 mock（playVoiceOf 落地即设，无 mock TypeError）
  // 消息提示音（v1.534.0）：InnerAudioContext 单例 mock（stop/play/destroy 空实现），
  // finish 落定总走 msgTone，无 mock 会 TypeError
  createInnerAudioContext: () => ({ src: "", loop: false, onError() {}, stop() {}, play() {}, destroy() {} }),
  navigateTo: ({ url }) => { navCalls.push(url); },
  navigateBack() {},
  showActionSheet: ({ itemList, success }) => { sheetCalls++; lastSheetItems = itemList; const q = sheetPickQueue.length ? sheetPickQueue.shift() : null; success({ tapIndex: q != null ? itemList.indexOf(q) : (actionSheetPick != null ? itemList.indexOf(actionSheetPick) : actionSheetChoice) }); },
  setClipboardData: ({ data }) => { clip = data; },
  chooseMedia: ({ success }) => success({ tempFiles: [{ tempFilePath: "/tmp/photo" }] }),
  previewMedia: ({ urls }) => { previewCalls.push(urls.map((u) => u.url)); }, // v1.547.0 现代 viewer mock（引用缩略图用例断言）
  // 节点查询桩（v1.656.0 滚动时间胶囊）：selectAll(".row")→rects、select(".chat-scroll")→scrollOffset，
  // exec 同步回调按调用序回 [rects, {scrollTop}]，queryStubs 未投喂时空桩（rects 空走弃用分支不炸）
  createSelectorQuery: () => ({
    in() { return this; },
    selectAll() { return this; },
    select() { return this; },
    fields() { return this; },
    exec(cb) { const s = queryStubs || { rects: [], scroll: 0 }; cb([s.rects.map((t) => ({ top: t })), { scrollTop: s.scroll }]); }
  }),
  getImageInfo: ({ success }) => success({ type: "png" }),
  compressImage: ({ src, success }) => success({ tempFilePath: src }),
  // 语音消息（v1.206.0）：录音管理器单例 mock，start/stop 落录供页面流程用
  getRecorderManager: () => ({
    onStop() {}, start() {}, stop() {}
  })
};
global.getCurrentPages = () => []; // 交接返回（v1.603.0 backToChat）离线沙箱空栈：idx=-1 走 navigateBack 兜底，导航断言不在此链
global.setTimeout = (tick) => { timers.add(tick); return tick; };
global.clearTimeout = (tick) => timers.delete(tick);
config.loadSettings = () => ({ apiBase: "http://127.0.0.1:8787/chat", bridgePin: "test", personaName: "小雅" }); // v1.422.0 聊天上云：门是 chatReady（桥地址+PIN）
Object.assign(flow, {
  pageOpen: () => ({ mood: {} }), greetCheck: () => null, absenceSettle: () => null,
  onUserText: () => ({ mood: {} }), photoShare: () => ({ mood: {} }),
  onAiReply() {}, onPhotoDescribed() {},
  // v1.423.0 拼装上云：buildPayload 产原料形 {core,softs,messages}，chatStream 收 ingredients
  buildPayload: async (_, history) => ({ core: "", softs: [], messages: structuredClone(history) }),
  consolidateRound: async () => ({}),
  digestRound: async () => ({}), // 摘要轮不进聊天页用例（v1.647.0 编辑重答用例多轮对话跨过摘要门，摘要语义归 ledger-page.js 窗口用例管）
  // 固定主动互动的结果，避免随机事件改变聊天页测试中的消息顺序。
  maybeUnsay: () => null, maybeDice: () => null, maybeCallin: () => null, maybeContact: () => null, maybeHerloc: () => null, maybeSong: () => null, maybeHerFile: () => null, maybeHerLink: () => null,
  // v1.404 输入前迟滞睡在假 setTimeout 里永不醒（resolve 被 parked），开局轮永远开不出流——
  // chat.js 迟滞 0 直接开流（jitter 零长退化同款），这里 stub 0 拿回 v1.403 前的同步语义；
  typingLag: () => 0, typingJitter: () => ({ blink: false, quietMs: 0, onMs: 0, offMs: 0 })
});
ai.chatStream = (callbacks) => {
  // 与生产 ai.js 同构：abort 除置标志外还要带出 onError("已取消") 走 finish
  // （失败气泡+streaming 复位+reason=已取消 不自动重试），光置标志会卡死流式态
  const stream = { ...callbacks, aborted: false, abort() { this.aborted = true; if (this.onError) this.onError("已取消", ""); } };
  streams.push(stream);
  return stream;
};
let describeCalls = 0;
ai.describePhoto = async (_, image) => {
  describeCalls += 1;
  assert.equal(image.base64 || image, "cGhvdG8=");
  return "窗台上的猫";
};

let definition;
global.Page = (page) => { definition = page; };
require("../miniprogram/pages/chat/chat");
const chatPage = definition;
require("../miniprogram/pages/settings/settings");
const settingsPage = definition;
require("../miniprogram/pages/search/search");
const searchPage = definition;
function openPage(spec = chatPage) {
  const page = {
    ...spec, data: structuredClone(spec.data), writes: [],
    setData(patch) {
      for (const [path, value] of Object.entries(patch)) {
        const keys = path.match(/[^.[\]]+/g);
        assert.notEqual(keys[0], "messages", "原始聊天记录不应穿过数据桥");
        this.writes.push(path);
        const field = keys.pop();
        const parent = keys.reduce((obj, key) => obj[key], this.data);
        parent[field] = structuredClone(value);
      }
    }
  };
  if (page.onLoad) page.onLoad();
  if (page.onShow) page.onShow();
  return page;
}

function sendText(page, text) {
  page.onInput({ detail: { value: text } });
  page.onSendTap();
}

async function clearActiveChat(chat) {
  const album = [{ path: "/test/gallery/kept.jpg" }];
  store.saveGallery(album);
  sendText(chat, "旧的对话");
  await settle();
  const stale = streams.at(-1);
  stale.onDelta("旧", "旧");
  const settings = openPage(settingsPage);
  assert.ok(settings.data.stats.historyCount > 0);
  settings.clearChat();
  assert.ok(stale.aborted);
  assert.equal(settings.data.stats.historyCount, 0);
  assert.equal(settings.data.stats.galleryCount, 1);
  stale.onDelta("回复", "旧回复");
  stale.onFinish("旧回复");
  await settle();
  assert.equal(timers.size, 0);
  assert.deepEqual(store.loadHistory(), []);
  assert.deepEqual(store.loadGallery(), album);
  chat.onShow();
  assert.deepEqual(chat.data.renderList, []);
  const now = Date.now;
  Date.now = () => new Date(2026, 11, 5, 1, 0).getTime();
  const beforeNightSend = streams.length;
  try {
    sendText(chat, "新聊天");
    await settle();
  } finally {
    Date.now = now;
  }
  assert.equal(streams.length, beforeNightSend + 1, "凌晨也应发起聊天请求");
  const next = streams.at(-1);
  assert.deepEqual(next.ingredients.messages.map((msg) => msg.content), ["新聊天"]);
  next.onFinish("新回复");
  await settle();
  assert.deepEqual(store.loadHistory().map((msg) => msg.content), ["新聊天", "新回复"]);

  // 建目录尚未回调时清空，迟到的照片应从聊天照片目录删除。
  const started = streams.length;
  chat.onPlusPhoto({ currentTarget: { dataset: { src: "album" } } });
  settings.clearChat();
  await settle();
  assert.equal(streams.length, started);
  assert.deepEqual(store.loadHistory(), []);
  assert.ok(![...savedFiles].some((p) => p.indexOf("/aigf_chat/") >= 0), "聊天照片目录清空");

  // v1.629.0 设置页提示音试听切走先停播（无主之声家族第七员，favorites/search 先例同款）：
  // 换提示音试听时 navigateTo 资料页/锁屏，页面隐没不走 onUnload——铃声从别的页面背后响到播完
  settings._tonePrev = { stop() { settings._toneStopped = (settings._toneStopped || 0) + 1; }, destroy() {} };
  settings.onHide();
  assert.equal(settings._toneStopped, 1, "试听中切走 onHide 停播");
  assert.equal(settings._tonePrev, null, "播放器置空，回页再试听重开");
  settings.onUnload(); // 二次收口幂等
  assert.equal(settings._toneStopped, 1, "onUnload 幂等不重停");
}

async function run() {
  store.saveHistory([{ role: "user", content: "旧聊天" }]);
  const page = openPage();
  const rows = () => page.data.renderList;
  assert.deepEqual(rows().map((row) => row.kind), ["time", "msg"]);
  assert.equal(rows()[0].label, "更早");
  page.onAvatarTap(); // v1.528.0 拍一拍全功能退役：头像单击直接进资料卡（微信同款），无双击窗口无假 timer
  assert.deepEqual(navCalls.at(-1), "/pages/profile/profile");

  sendText(page, "你好");
  await settle();
  const first = streams.at(-1);
  assert.equal(first.ingredients.messages.at(-1).content, "你好");
  assert.equal(timers.size, 0);
  page.onChatScroll({ detail: { scrollTop: 100 } });
  page.onChatScroll({ detail: { scrollTop: 50 } });
  assert.equal(page.data.follow, false);
  page.writes.length = 0;
  first.onDelta("正", "正");
  first.onDelta("在", "正在");
  assert.equal(timers.size, 1, "同一批分片只安排一次界面刷新");
  for (const tick of [...timers]) {
    timers.delete(tick);
    tick();
  }
  assert.equal(rows().at(-1).msg.content, "正在");
  assert.ok(!page.writes.includes("renderList"), "流式分片不应重发整张渲染列表");
  assert.ok(!page.writes.includes("scrollInto"), "用户在看上文时不应跳到底部");
  page.onToBottom();
  assert.equal(page.data.follow, true);
  // v1.184.0 非停止失败先静默自动重试：不落失败气泡，800ms 后重发同一轮
  first.onError("断网", "正在");
  assert.equal(rows().at(-1).msg.failed, undefined, "自动重试不落失败气泡");
  assert.equal(page.data.streaming, true);
  assert.equal(timers.size, 1, "重试排了一次延时");
  for (const tick of [...timers]) {
    timers.delete(tick);
    tick();
  }
  await settle();
  const retry = streams.at(-1);
  assert.notEqual(retry, first);
  assert.deepEqual(retry.ingredients.messages, first.ingredients.messages);
  assert.equal(store.loadHistory().at(-1).content, "你好");
  retry.onFinish("回来啦");
  await settle();
  assert.equal(rows().at(-1).msg.content, "回来啦");
  assert.equal(store.loadHistory().at(-1).content, "回来啦");

  sendText(page, "再问一次");
  await settle();
  const second = streams.at(-1);
  // 用户主动停止（ai 层 reason=已取消）仍立即落失败气泡，不排重试
  second.onError("已取消", "");
  const failed = rows().at(-1).msg;
  assert.equal(failed.failed, true, "主动停止立即落失败气泡");
  assert.equal(page.data.streaming, false);
  assert.equal(timers.size, 0, "已取消不排重试");
  page.onBubbleTap({ currentTarget: { dataset: { id: failed.id } } }); // v1.235 起双击入口统一，单击仍走失败重试
  await settle();
  const retry2 = streams.at(-1);
  assert.notEqual(retry2, second);
  assert.deepEqual(retry2.ingredients.messages, second.ingredients.messages);
  retry2.onFinish("好啦");
  await settle();
  assert.equal(rows().at(-1).msg.content, "好啦");
  assert.equal(store.loadHistory().at(-1).content, "好啦");

  // v1.185.0 长按她的最后一条回复 → 重新生成（chatgpt-web regenerate 同构；收藏 1.189 进菜单后引用在 2，重新生成在 3）
  actionSheetChoice = 3;
  page.onAiMsgLongPress({ currentTarget: { dataset: { id: rows().at(-1).msg.id } } });
  await settle();
  const regen = streams.at(-1);
  assert.notEqual(regen, retry2);
  assert.equal(regen.ingredients.messages.at(-1).content, "再问一次", "同一轮重答，不重发他的问题");
  regen.onFinish("换个说法");
  await settle();
  assert.equal(rows().at(-1).msg.content, "换个说法");
  const histAfter = store.loadHistory();
  assert.equal(histAfter.at(-1).content, "换个说法");
  assert.ok(!histAfter.some((m) => m.content === "好啦"), "旧回复应被移出历史");
  // 长按非最后一条（此处已是最后一条的新回复选复制）走剪贴板
  actionSheetChoice = 0;
  page.onAiMsgLongPress({ currentTarget: { dataset: { id: rows().at(-1).msg.id } } });
  assert.equal(clip, "换个说法");

  // v1.186.0 长按她的回复 → 引用（微信长按→引用同构）：气泡带引用块，sysExtra 有锚
  let capturedExtra = "";
  const realBuildPayload = flow.buildPayload;
  flow.buildPayload = async (s, h, r, extra) => { capturedExtra = extra || ""; return { core: "", softs: [], messages: structuredClone(h) }; };
  actionSheetChoice = 2;
  page.onAiMsgLongPress({ currentTarget: { dataset: { id: rows().at(-1).msg.id } } });
  assert.equal(page.data.quote, "换个说法", "引用条挂在输入栏上方");
  sendText(page, "这句说得对");
  await settle();
  const quoteStream = streams.at(-1);
  assert.equal(quoteStream.ingredients.messages.at(-1).quote, "换个说法", "引用块随气泡进账本");
  assert.ok(capturedExtra.indexOf("他引用了你说的「换个说法」") >= 0, "sysExtra 告诉她在回应哪句");
  assert.equal(page.data.quote, "", "发送后引用条清空");
  quoteStream.onFinish("谢谢你说");
  await settle();
  flow.buildPayload = realBuildPayload;
  // 超长回复截断到 40 字 + …，可取消
  page.setQuote({ content: "一".repeat(45) });
  assert.equal(page.data.quote, "一".repeat(40) + "…");
  page.onQuoteCancel();
  assert.equal(page.data.quote, "");

  // v1.611.0 通话中上下文锚（收起悬浮双实例栈）：getCurrentPages 换装成「通话页活着」，
  // 通话中回复轮 extra 带通话锚；振铃中（还没接通）/无通话零注入
  const realPages = global.getCurrentPages;
  flow.buildPayload = async (s, h, r, extra) => { capturedExtra = extra || ""; return { core: "", softs: [], messages: structuredClone(h) }; };
  global.getCurrentPages = () => [{ route: "pages/call/call", destroyed: false, data: { ringing: false, video: false } }];
  sendText(page, "电话里说不清，打字补充");
  await settle();
  assert.ok(capturedExtra.indexOf("通话——他边通话边发来这条消息") >= 0, "通话中回复轮带通话上下文锚（v1.611.0，v1.616.0 措辞形态中立）");
  assert.ok(capturedExtra.indexOf("语音通话") >= 0, "锚带通话形态（语音）");
  streams.at(-1).onFinish("嗯你电话里说");
  await settle();
  global.getCurrentPages = () => [{ route: "pages/call/call", destroyed: false, data: { ringing: true, video: true } }];
  sendText(page, "还在响铃");
  await settle();
  assert.ok(capturedExtra.indexOf("他边通话边发来这条消息") < 0, "振铃未接通不注入通话锚");
  streams.at(-1).onFinish("响着呢");
  await settle();
  global.getCurrentPages = () => [];
  sendText(page, "挂了电话再聊");
  await settle();
  assert.ok(capturedExtra.indexOf("他边通话边发来这条消息") < 0, "无通话零注入");
  streams.at(-1).onFinish("好");
  await settle();
  flow.buildPayload = realBuildPayload;
  global.getCurrentPages = realPages;

  // v1.617.0 通话中按住说话不可用（收起悬浮双实例栈，通话同族第九钉）：守卫拦在开录前
  //——recording 不亮；无通话照常开录（守卫放行进正常链），收尾 onTalkCancel 防录音态
  // 泄漏（onHide 录音中切走先取消同款口径）
  const realPagesVo = global.getCurrentPages;
  global.getCurrentPages = () => [{ route: "pages/call/call", destroyed: false, data: { ringing: false, video: false } }];
  page.onTalkStart({ touches: [{ clientY: 0 }] });
  assert.equal(page.data.recording, false, "通话中按住不开录");
  global.getCurrentPages = realPagesVo;
  page.onTalkStart({ touches: [{ clientY: 0 }] });
  assert.equal(page.data.recording, true, "无通话照常开录");
  page.onTalkCancel();
  await settle();

  // v1.619.0 通话中不演家族戏码（通话同族第十一钉）：回复轮八处自发附加物（骰子跟甩/
  // 名片/位置/歌卡/文件卡/链接卡/表情包跟甩/打了又删）全挂通话探针。正通着话她不会
  // 同时「单曲循环分享」「斗图」「甩骰子」——这些全是她那边的自发状态外露，真有东西
  // 电话里直接说；通话中的回复就是文字（v1.616 锚口径），戏码挂断回页再演。此处用
  // maybeSong 恒真 stub 测守卫本身：通话中落不了歌卡，挂断后照演。独立实例开演，
  // 收场裁账——这 +5 条会顶爆 digest 的 contextLimit 轮数门，别污染后续用例的状态链。
  const realPagesFam = global.getCurrentPages;
  const realSong = flow.maybeSong;
  flow.maybeSong = () => ({ song: { title: "大风吹", artist: "王赫野" }, text: "[歌曲] 大风吹", note: "歌卡锚" });
  const famPage = openPage();
  const famBefore = store.loadHistory().length;
  global.getCurrentPages = () => [{ route: "pages/call/call", destroyed: false, data: { ringing: false, video: false } }];
  sendText(famPage, "通话中发条消息");
  await settle();
  streams.at(-1).onFinish("嗯嗯，我在呢");
  await settle();
  await settle();
  assert.equal(store.loadHistory().some((m) => m.song), false, "通话中不落歌卡");
  global.getCurrentPages = realPagesFam;
  sendText(famPage, "挂断后发条消息");
  await settle();
  streams.at(-1).onFinish("回来啦");
  await settle();
  await settle();
  assert.equal(store.loadHistory().some((m) => m.song), true, "无通话照常演");
  flow.maybeSong = realSong;
  famPage.onUnload();
  store.saveHistory(store.loadHistory().slice(0, famBefore)); // 账本裁回原长：轮数门/lastSeen 链恢复原位
  await settle();

  // v1.620.0 通话中不自动转语音（通话同族第十二钉）：语音开关开着时，通话中的回复落定经
  // settleReply speak 回调走 maybeSpeak 自动转链——语音气泡落账。微信同构：正通着话她的
  // 每一句话都走通话（通话内转写已在他耳边），聊天页再挂语音条=她在电话里又发了条语音，
  // 同页双声源。stub 合成计数：通话中零调用（守卫短路在合成前），挂断后照常转、语音条落上；
  // 长按朗读（force=true）不走此用例链（用户主动动作不拦，v1.617 同口径）。独立实例开演
  // +收场裁账，同 v1.619 用例口径。
  files.writeFile = ({ success }) => success(); // maybeSpeak 写盘挂条（守卫后才会走到）
  const tts = require("../miniprogram/utils/tts");
  const realTts = tts.synthesize;
  let ttsCalls = 0;
  tts.synthesize = async () => { ttsCalls++; return { buf: new Uint8Array([1, 2, 3]), status: 200 }; }; // v1.679.0 合成契约 { buf, status }
  store.saveAiVoice(true);
  const vtPage = openPage();
  const vtBefore = store.loadHistory().length;
  const realPagesVt = global.getCurrentPages;
  global.getCurrentPages = () => [{ route: "pages/call/call", destroyed: false, data: { ringing: false, video: false } }];
  sendText(vtPage, "通话中发条消息");
  await settle();
  streams.at(-1).onFinish("我在电话里呢");
  await settle();
  await settle();
  assert.equal(ttsCalls, 0, "通话中不触发自动转语音");
  assert.equal(store.loadHistory().some((m) => m.voicePath), false, "通话中不落语音条");
  global.getCurrentPages = realPagesVt;
  sendText(vtPage, "挂断后发条消息");
  await settle();
  streams.at(-1).onFinish("挂断回来啦");
  await settle();
  await settle();
  assert.equal(ttsCalls, 1, "无通话照常转");
  const vtVoice = store.loadHistory().filter((m) => m.voicePath);
  assert.equal(vtVoice.length, 1, "语音条落上");
  tts.synthesize = realTts;
  store.saveAiVoice(false); // 开关同撤：后续用例回复落定不再进自动转链
  delete files.writeFile; // 收场撤 mock，后续用例零污染
  vtPage.onUnload();
  store.saveHistory(store.loadHistory().slice(0, vtBefore)); // 账本裁回原长
  await settle();

  // v1.621.0 通话中不演被动反馈（通话同族第十三钉）：她回复落定的三连被动形态（彩蛋雨/
  // 提示音/震动）通话中全收——正通着话她的声音就在他耳边，页面上再响再震再飘雨=同页三重
  // 重复通知。两轮回复同用「么么哒」对照：通话中落定零震动零彩蛋，挂断后落定震动一记+
  // 彩蛋雨落层。独立实例开演+收场裁账，同 v1.620 用例口径。
  let buzzCalls = 0;
  const realVib = global.wx.vibrateShort;
  global.wx.vibrateShort = () => { buzzCalls++; };
  const fxPage = openPage();
  const fxBefore = store.loadHistory().length;
  const realPagesFx = global.getCurrentPages;
  global.getCurrentPages = () => [{ route: "pages/call/call", destroyed: false, data: { ringing: false, video: false } }];
  sendText(fxPage, "通话中发条消息");
  await settle();
  streams.at(-1).onFinish("么么哒");
  await settle();
  await settle();
  assert.equal(buzzCalls, 0, "通话中落定不震");
  assert.equal(fxPage.data.fxCells.length, 0, "通话中落定不飘彩蛋");
  global.getCurrentPages = realPagesFx;
  sendText(fxPage, "挂断后发条消息");
  await settle();
  streams.at(-1).onFinish("么么哒");
  await settle();
  await settle();
  assert.equal(buzzCalls, 1, "无通话落定照震");
  assert.equal(fxPage.data.fxCells.length, 14, "无通话彩蛋雨落层（14 粒同微信量级）");
  global.wx.vibrateShort = realVib; // 收场撤 mock
  fxPage.onUnload();
  store.saveHistory(store.loadHistory().slice(0, fxBefore)); // 账本裁回原长
  await settle();

  // v1.622.0 通话中不补答挂起语音轮（通话同族第十四钉）：通话开始前已挂起的
  // _pendingVoiceReply（v1.590 转写撞流式挂起）会在通话中的落定点插进来起轮——她正在
  // 跟他通话，不会突然插一句「刚才那条语音听过了」。直接操纵旗标测收口守卫本身（绕开
  // 转写链）：通话中落定旗标不清不补答，挂断后下一轮落定旗标清+补答轮起。独立实例开演
  // +收场裁账，同 v1.620 用例口径。
  const pendPage = openPage();
  const pendBefore = store.loadHistory().length;
  const realPagesPend = global.getCurrentPages;
  pendPage._pendingVoiceReply = true; // 模拟 v1.590 挂起态（转写落地撞流式）
  global.getCurrentPages = () => [{ route: "pages/call/call", destroyed: false, data: { ringing: false, video: false } }];
  sendText(pendPage, "通话中发条消息");
  await settle();
  const pendStreams = streams.length;
  streams.at(-1).onFinish("我在电话里呢");
  await settle();
  await settle();
  assert.equal(pendPage._pendingVoiceReply, true, "通话中落定旗标不清");
  assert.equal(streams.length, pendStreams, "通话中不补答起轮");
  global.getCurrentPages = realPagesPend;
  sendText(pendPage, "挂断后发条消息");
  await settle();
  streams.at(-1).onFinish("挂断回来啦");
  await settle();
  await settle();
  assert.equal(pendPage._pendingVoiceReply, false, "挂断后落定旗标清");
  assert.equal(streams.length, pendStreams + 2, "挂断轮+补答轮各起一流");
  streams.at(-1).onFinish("刚才那条语音听到了");
  await settle();
  await settle();
  pendPage.onUnload();
  store.saveHistory(store.loadHistory().slice(0, pendBefore)); // 账本裁回原长
  await settle();

  // v1.623.0 拨出前收她的来电浮条（通话同族第十五钉）：来电浮条是页面内组件非模态，
  // 振铃中他仍可 ⊕语音/⊕视频/资料页拨出第二通（双发起竞争）——浮条不收 30s 后
  // callinMiss 在通话进行中把「未接听」灰字落进账本，与挂断落账的通话时长同页自相
  // 矛盾（正通着话的两人账里躺着「未接听」）。微信来电浮层是模态的，拨出前必须先
  // 处理她的来电——拨出=没接，按拒接同口径 declineRinging 栈内找挂浮条的聊天实例
  // 就地 callinDecline。真实页面实例挂浮条进栈：onPlusCall 先收浮条（callinDecline
  // 原链落「未接听」灰字）再 navigateTo 拨出，账本读作「她的未接来电行+他随后拨出的
  // 通话记录」两条并存；无浮条拨出照走（恒 false 零行为变化）。收场裁账同族口径。
  const ringPage = openPage();
  const ringBefore = store.loadHistory().length;
  const realPagesDial = global.getCurrentPages;
  const realNavDial = global.wx.navigateTo;
  const navDials = [];
  global.wx.navigateTo = ({ url }) => { navDials.push(url); };
  ringPage.setData({ callin: { open: true, opener: "喂？", note: "她主动打来了语音电话", mode: "voice" } });
  global.getCurrentPages = () => [{ route: "pages/chat/chat", unloaded: false, data: ringPage.data, callinDecline: () => ringPage.callinDecline() }];
  ringPage.onPlusCall();
  assert.equal(ringPage.data.callin.open, false, "拨出前浮条收走（拒接同口径原链）");
  assert.ok(store.loadHistory().at(-1).content.indexOf("未接听") >= 0, "拨出=没接，未接听灰字落账");
  assert.equal(navDials.at(-1), "/pages/call/call", "收完浮条照常拨出");
  global.getCurrentPages = () => [{ route: "pages/chat/chat", unloaded: false, data: { callin: { open: false } } }];
  ringPage.onPlusVideoCall();
  assert.equal(navDials.at(-1), "/pages/call/call?mode=video", "无浮条拨出照走（恒 false 零行为变化）");
  global.getCurrentPages = realPagesDial;
  global.wx.navigateTo = realNavDial; // 收场撤 mock
  ringPage.onUnload();
  store.saveHistory(store.loadHistory().slice(0, ringBefore)); // 账本裁回原长
  await settle();

  // v1.625.0 接通零原话通话不蒸发（通话同族第十七钉）：拨出接通一言不发就挂——通话页
  // transcript 空、duration 非空，call.js 侧照挂交接（有原话或有时长），消费侧放宽空原话门
  // 只挡键形不对：尾落一条「通话时长 00:05」灰字（pat 家族不进 LLM，微信通话列表接通就落
  // 通话记录行同构，00:03 的空通话照记）。原话链原样（数组逐条+时长尾行），消费即清不重复。
  const silentPage = openPage();
  const silentBefore = store.loadHistory().length;
  wx.setStorageSync("callTranscript", { messages: [], duration: "00:05", video: false });
  silentPage.onShow();
  await settle();
  const silentHist = store.loadHistory();
  assert.equal(silentHist.length, silentBefore + 1, "零原话交接消费后账本+1");
  assert.ok(silentHist.at(-1).content.indexOf("通话时长 00:05") >= 0, "空通话落通话时长灰字");
  assert.equal(silentHist.at(-1).role, "pat", "灰字 pat 家族不进 LLM");
  silentPage.onShow();
  await settle();
  assert.equal(store.loadHistory().length, silentBefore + 1, "交接键消费即清不重复落账");
  silentPage.onUnload();
  store.saveHistory(store.loadHistory().slice(0, silentBefore)); // 账本裁回原长
  await settle();

  // v1.199.0 长按她的回复 → 翻译（微信长按→翻译同构）：外文消息出「翻译」项，译文灰字挂气泡内
  let translatedInput = "";
  const realTranslate = ai.translateText;
  ai.translateText = async (settings, text) => { translatedInput = text; return "Mock 译文"; };
  sendText(page, "How was your day");
  await settle();
  streams.at(-1).onFinish("Feeling good tonight!");
  await settle();
  const enId = rows().at(-1).msg.id;
  // 她的最后一条外文回复：菜单 [复制,收藏,引用,重新生成,继续,翻译,编辑,删除,贴表情,多选]，
  // 翻译按文本选点（v1.239.0 加「继续」后索引从 4 挪 5，索引型已踩过位——正路是 actionSheetPick）
  actionSheetPick = "翻译";
  page.onAiMsgLongPress({ currentTarget: { dataset: { id: enId } } });
  await settle();
  assert.equal(translatedInput, "Feeling good tonight!", "原文进翻译请求");
  assert.equal(rows().at(-1).msg.translated, "Mock 译文", "译文挂进气泡渲染");
  // 译过了出「不翻译」→ 点击清译文回原文
  actionSheetPick = "不翻译";
  page.onAiMsgLongPress({ currentTarget: { dataset: { id: enId } } });
  await settle();
  assert.equal(rows().at(-1).msg.translated, "", "不翻译清译文");

  // v1.239.0 长按她的最后一条回复 → 继续（SillyTavern/ChatGPT-Web Continue 同构）：
  // 原文做前缀，尾部补临时「继续」user 消息发起续写流，回来后同气泡合并落库
  actionSheetPick = "继续";
  page.onAiMsgLongPress({ currentTarget: { dataset: { id: enId } } });
  await settle();
  const contStream = streams.at(-1);
  assert.notEqual(contStream, streams.at(-2), "继续生成发起了新的流");
  const contTail = contStream.ingredients.messages.at(-1);
  assert.equal(contTail.role, "user", "临时消息是 user 角色");
  assert.equal(contTail.content, "继续", "临时消息内容=继续");
  assert.ok(!store.loadHistory().some((m) => m.id === "__cont"), "临时消息不入账本");
  contStream.onFinish(" Pretty good!");
  await settle();
  assert.equal(rows().at(-1).msg.content, "Feeling good tonight! Pretty good!", "气泡=原文前缀+续写全文");
  assert.equal(store.loadHistory().at(-1).content, "Feeling good tonight! Pretty good!", "合并后落库");
  actionSheetPick = null; // 用完清残留，后续用例回到索引选点
  // 中文消息菜单不出翻译项（微信对中文也不出）：直接断言弹出清单——
  // v1.212.0 起中文非末条菜单是 [复制,收藏,引用,编辑,删除]，choice 0 复制顺手保住剪贴板断言
  const zhId = page.messages.find((m) => m.content === "谢谢你说").id;
  actionSheetChoice = 0;
  page.onAiMsgLongPress({ currentTarget: { dataset: { id: zhId } } });
  assert.equal(clip, "谢谢你说", "中文消息长按落回复制");
  assert.ok(lastSheetItems.indexOf("翻译") < 0 && lastSheetItems.indexOf("编辑") >= 0 && lastSheetItems.indexOf("删除") >= 0, "中文消息菜单无翻译项，含编辑与删除");
  ai.translateText = realTranslate;

  // v1.647.0 编辑我的消息并重答（ChatGPT 编辑消息重生成 同构）：改话原位补丁+其后回复整段截除+新轮
  sendText(page, "今天天气怎么样");
  await settle();
  const wxStream = streams.at(-1);
  wxStream.onFinish("挺好的呀");
  await settle();
  const editMsgId = rows().at(-2).msg.id;
  actionSheetPick = "编辑";
  page.onUserMsgLongPress({ currentTarget: { dataset: { id: editMsgId } } });
  assert.ok(page.data.editOpen && page.data.editRole === "user" && page.data.editTitle === "编辑我的消息", "编辑面板开着且角色为 user");
  page.onEditInput({ detail: { value: "明天天气怎么样" } });
  page.saveEdit();
  await settle();
  assert.equal(page.data.editOpen, false, "保存后面板收起");
  const editHist = store.loadHistory();
  assert.equal(editHist.at(-1).role, "user", "账尾回到他的话");
  assert.equal(editHist.at(-1).content, "明天天气怎么样", "原话补丁=改后文案");
  assert.ok(!editHist.some((m) => m.content === "挺好的呀"), "她基于旧话的回复整段截除");
  assert.equal(streams.at(-1) !== wxStream, true, "新重答轮已开");
  streams.at(-1).onFinish("明天有小雨，记得带伞");
  await settle();
  assert.equal(rows().at(-1).msg.content, "明天有小雨，记得带伞", "新回复落屏");
  assert.equal(store.loadHistory().at(-2).content, "明天天气怎么样", "新回复接在改后的话后");
  actionSheetPick = null;
  // 双实例窗守卫（账本回同步同族口径）：窗里另一实例续了他的话 → 放弃本口落账，不截别人发的
  sendText(page, "你在干嘛");
  await settle();
  const busyStream = streams.at(-1);
  busyStream.onFinish("刚洗完澡");
  await settle();
  const busyId = rows().at(-2).msg.id;
  const streamCount = streams.length;
  actionSheetPick = "编辑";
  page.onUserMsgLongPress({ currentTarget: { dataset: { id: busyId } } });
  page.onEditInput({ detail: { value: "你现在在干嘛" } });
  store.saveHistory(store.loadHistory().concat({ id: "x1", role: "user", content: "今晚一起吃饭", ts: 999 })); // 窗里另一实例续话
  page.saveEdit();
  await settle();
  const busyHist = store.loadHistory();
  assert.ok(busyHist.some((m) => m.content === "今晚一起吃饭"), "另一实例续的话原样保留");
  assert.ok(busyHist.some((m) => m.content === "你在干嘛"), "旧话未补丁（放弃本口，v1.636 口径）");
  assert.equal(streams.length, streamCount, "放弃时不开重答轮");
  assert.equal(page.data.editOpen, false, "面板仍收起");
  actionSheetPick = null;

  // v1.649.0 长按他的消息 → 翻译（她侧 v1.199.0 先例他侧镜像）：他打的外文出「翻译」，译文灰字挂
  // user 气泡（同微信译文追加同气泡）；先翻译再编辑改字，译文随旧文字失效（saveEditUser 清译文
  // 三件，v1.635 saveEdit 同款先例——先翻再改灰字是旧文的译文挂着就错位）
  // 中文他侧消息菜单无翻译项（微信对中文也不出，她侧 v1.199 同款口径）
  actionSheetChoice = 0;
  page.onUserMsgLongPress({ currentTarget: { dataset: { id: busyId } } });
  assert.ok(lastSheetItems.indexOf("翻译") < 0 && lastSheetItems.indexOf("编辑") >= 0, "中文他侧菜单无翻译项，含编辑");
  let userTranslatedInput = "";
  ai.translateText = async (settings, text) => { userTranslatedInput = text; return "Mock 他译"; };
  sendText(page, "Nice to meet you");
  await settle();
  const myEnStream = streams.at(-1);
  myEnStream.onFinish("Nice to meet you too!");
  await settle();
  const myEnId = rows().at(-2).msg.id;
  actionSheetPick = "翻译";
  page.onUserMsgLongPress({ currentTarget: { dataset: { id: myEnId } } });
  await settle();
  assert.equal(userTranslatedInput, "Nice to meet you", "他的原文进翻译请求");
  assert.equal(rows().at(-2).msg.translated, "Mock 他译", "译文挂进他侧气泡渲染");
  actionSheetPick = "不翻译";
  page.onUserMsgLongPress({ currentTarget: { dataset: { id: myEnId } } });
  await settle();
  assert.equal(rows().at(-2).msg.translated, "", "不翻译清他侧译文");
  actionSheetPick = "翻译";
  page.onUserMsgLongPress({ currentTarget: { dataset: { id: myEnId } } });
  await settle();
  assert.equal(rows().at(-2).msg.translated, "Mock 他译", "重翻挂回");
  actionSheetPick = "编辑";
  page.onUserMsgLongPress({ currentTarget: { dataset: { id: myEnId } } });
  assert.ok(page.data.editOpen && page.data.editRole === "user", "编辑面板开着（其后她已回复完）");
  page.onEditInput({ detail: { value: "Pleased to meet you" } });
  page.saveEdit();
  await settle();
  assert.equal(rows().at(-2).msg.translated, "", "编辑改字清译文");
  assert.equal(store.loadHistory().at(-1).content, "Pleased to meet you", "改字落账");
  streams.at(-1).onFinish("You too!");
  await settle();
  assert.equal(rows().at(-1).msg.content, "You too!", "重答轮新回复落屏");
  ai.translateText = realTranslate;
  actionSheetPick = null;

  // v1.650.0 长按语音条 → 提醒（微信长按语音条→提醒 同构，v1.415 提醒同构在语音条收窄家族
  // 的漏网）：语音条 chip catchlongpress 拦长按走专用菜单（v1.228），通用菜单的提醒项到不了
  // 语音条；补进专用菜单后走 onRemind 通用链——嵌套二级菜单（一级语音菜单→二级档位菜单）
  // 桩按 sheetPickQueue 排队取点，用完清残留
  const vrBase = store.loadHistory(); // 只追加不整本换装：后序用例（撤回链）还要用前序账，收场还原
  const vrTs = Date.now() - 1000; // 她侧语音条 ts 钉住，落库断言精确对位
  store.saveHistory(vrBase.concat([
    { id: "vr0", role: "user", content: "提醒底", ts: vrTs - 1000 },
    { id: "vr1", role: "ai", content: "她说的话", voicePath: "/test/aigf_voice/vr.mp3", voiceSec: 3, ts: vrTs }
  ]));
  const vr = openPage();
  const vrMsg = vr.messages.find((m) => m.content === "她说的话"); // onLoad 重排 id（置顶/提醒跳转同款约束），按 content 定位
  sheetPickQueue = ["提醒", "1小时后"];
  vr.onVoiceRate({ currentTarget: { dataset: { id: vrMsg.id } } });
  await settle();
  const vrRem = reminder.load();
  assert.equal(vrRem.length, 1, "语音条菜单提醒项落库一条");
  assert.ok(vrRem[0].msgTs === vrTs && vrRem[0].preview === "她说的话", "msgTs+preview 走 onRemind 通用链（她侧语音条预览是转写文）");
  assert.ok(vrRem[0].at > Date.now() + 55 * 60 * 1000, "1小时后档位晚于当下");
  sheetPickQueue = [];
  reminder.save([]);
  vr.onUnload();
  store.saveHistory(vrBase); // 还原前序账，不把用例桩消息留给后序用例

  // v1.653.0 [语音] 占位重试转写（微信转文字失败可重试 同构）：v1.206 起转写只在发送时跑一次，
  // 失败降级 [语音] 占位后转写永久丢失——复制/搜索/引用/置顶预览全链只剩占位字面。长按语音条
  // 菜单同项名出「转文字」重试，asr 同管线重跑，成功按 saveEdit 补丁姿势原位替换 content
  // （全链复活）+ 灰字块即展；不触发她回复（微信转文字零回复同构），空转写账本不动
  const rtBase = store.loadHistory(); // 只追加不整本换装：后序用例（撤回链）还要用前序账，收场还原
  store.saveHistory(rtBase.concat([
    { id: "rt1", role: "user", content: "[语音]", voicePath: "/test/voice/rt.mp3", voiceSec: 2, ts: Date.now() - 5000 }
  ]));
  const asrMod = require("../miniprogram/utils/asr");
  const streamCountBeforeRt = streams.length;
  const realLoadSettings = config.loadSettings;
  config.loadSettings = () => ({ apiBase: "http://127.0.0.1:8787/chat", bridgePin: "test", personaName: "小雅", siliconKey: "rt-key" }); // 占位重试门要 key（语音输入浮层同口径）
  const realTranscribe = asrMod.transcribe;
  let rtInput = null;
  asrMod.transcribe = async (path, key) => { rtInput = { path, key }; return { text: "重试转写出来的话", status: 200 }; };
  const rt = openPage();
  const rtMsg = rt.messages.find((m) => m.voicePath === "/test/voice/rt.mp3"); // onLoad 重排 id，按 voicePath 定位
  const rtRows = () => rt.data.renderList;
  actionSheetPick = "转文字";
  rt.onVoiceRate({ currentTarget: { dataset: { id: rtMsg.id } } });
  await settle();
  assert.deepEqual(rtInput, { path: "/test/voice/rt.mp3", key: "rt-key" }, "asr 同管线重跑（voicePath+key 直传）");
  assert.ok(store.loadHistory().some((m) => m.content === "重试转写出来的话" && m.voicePath === "/test/voice/rt.mp3"), "账本原位补 content（复制/搜索/引用/置顶预览全链复活）");
  assert.equal(rtRows().find((r) => r.msg && r.msg.voicePath === "/test/voice/rt.mp3").msg.content, "重试转写出来的话", "渲染层同步补丁");
  assert.equal(rt.data.showTranscript, rtMsg.id, "转写成功即展灰字块");
  assert.equal(streams.length, streamCountBeforeRt, "重试不触发她回复（微信转文字零回复同构）");
  // 空转写：换新占位测（rt1 已被第一轮补丁成转写文，占位语义已消）——toast 失败可见，
  // 账本不动、灰字块不展
  asrMod.transcribe = async () => ({ text: "", status: 200 });
  actionSheetPick = "转文字";
  store.saveHistory(store.loadHistory().concat([
    { id: "rt2", role: "user", content: "[语音]", voicePath: "/test/voice/rt2.mp3", voiceSec: 2, ts: Date.now() - 4000 }
  ]));
  const rt2 = openPage();
  const rtMsg2 = rt2.messages.find((m) => m.voicePath === "/test/voice/rt2.mp3");
  rt2.onVoiceRate({ currentTarget: { dataset: { id: rtMsg2.id } } });
  await settle();
  assert.equal(store.loadHistory().filter((m) => m.content === "重试转写出来的话").length, 1, "空转写不补账（第一轮那条原样保留）");
  assert.notEqual(rt2.data.showTranscript, rtMsg2.id, "空转写不展灰字块");
  asrMod.transcribe = realTranscribe;
  config.loadSettings = realLoadSettings;
  actionSheetPick = null;
  rt.onUnload();
  rt2.onUnload();
  store.saveHistory(rtBase); // 还原前序账，不把用例桩消息留给后序用例

  // v1.654.0 语音条补「多选+置顶聊天」（微信长按语音条→多选/置顶 同构，v1.650 提醒漏网家族
  // 同款）：v1.226 多选/v1.414 置顶聊天是全消息类型标配，专用菜单拦截后逐项漏。位次挂删除后
  // （微信语音菜单删除→多选 同位次），pick 分支接 enterMulti/togglePin 通用链零改直复
  const mpBase = store.loadHistory(); // 只追加不整本换装：后序用例（撤回链）还要用前序账，收场还原
  store.saveHistory(mpBase.concat([
    { id: "mp1", role: "ai", content: "语音条置顶用例", voicePath: "/test/aigf_voice/mp.mp3", voiceSec: 2, ts: Date.now() - 2000 }
  ]));
  const mp = openPage();
  const mpMsg = mp.messages.find((m) => m.voicePath === "/test/aigf_voice/mp.mp3"); // onLoad 重排 id，按 voicePath 定位
  sheetPickQueue = ["置顶聊天"];
  mp.onVoiceRate({ currentTarget: { dataset: { id: mpMsg.id } } });
  assert.equal(store.loadPin(), mpMsg.ts, "语音条置顶项落 savePin（通用链零改直复）");
  assert.equal(mp.data.pinId, mpMsg.id, "置顶条挂上（pinId 对位）");
  sheetPickQueue = ["取消置顶"];
  mp.onVoiceRate({ currentTarget: { dataset: { id: mpMsg.id } } });
  assert.equal(store.loadPin(), 0, "取消置顶清 savePin（同槽反向项）");
  assert.equal(mp.data.pinId, "", "置顶条收起");
  sheetPickQueue = ["多选"];
  mp.onVoiceRate({ currentTarget: { dataset: { id: mpMsg.id } } });
  assert.equal(mp.data.multiOpen, true, "语音条多选进选择态（批量删链现成）");
  sheetPickQueue = [];
  store.savePin(0);
  mp.onUnload();
  store.saveHistory(mpBase); // 还原前序账，不把用例桩消息留给后序用例

  // v1.655.0 置顶条条上 ✕ 取消（微信置顶条右端 ✕ 同构）：置顶的消息滚出分页窗口（几百条
  // 前）或已删时，取消置顶原本要两跳——点条跳过去再长按菜单取消（已删时原菜单不可用）；
  // 微信点 ✕ 一下就走。取消链与长按菜单「取消置顶」同款三行（unpinCurrent 抽链共用），
  // catchtap 防冒泡（点 ✕ 不能当点条触发跳转闪烁）
  const upBase = store.loadHistory(); // 只追加不整本换装：收场还原不冲前序账
  store.saveHistory(upBase.concat([
    { id: "up1", role: "user", content: "置顶条取消用例", ts: Date.now() - 1000 }
  ]));
  const up = openPage();
  const upMsg = up.messages.find((m) => m.content === "置顶条取消用例"); // onLoad 重排 id，按 content 定位
  up.togglePin(upMsg);
  assert.equal(store.loadPin(), upMsg.ts, "前置：置顶挂上");
  const realToast = global.wx.showToast;
  const toasts = [];
  global.wx.showToast = ({ title }) => { toasts.push(title); };
  up.unpinCurrent();
  assert.equal(store.loadPin(), 0, "✕ 取消清 savePin");
  assert.equal(up.data.pinId, "", "✕ 取消置顶条收起");
  assert.equal(up.data.pinPreview, "", "✕ 取消预览字清");
  assert.deepEqual(toasts, ["已取消置顶"], "✕ 取消出 toast（微信点一下就走同款）");
  assert.ok(!up.data.flashId, "✕ 不触发跳转闪烁（catchtap 防冒泡，unpinCurrent 不走 onPinJump 链）");
  global.wx.showToast = realToast; // 收场撤 mock
  up.onUnload();
  store.saveHistory(upBase); // 还原前序账，不把用例桩消息留给后序用例

  // v1.656.0 滚动时间胶囊（微信聊天页快速滚动→居中时间泡 同构）：回看长会话视口没日期条，
  // 滚动中取视口上 1/3 处那条消息的时间（timeGroup label 同措辞），停驻 800ms 淡出；
  // 贴底跟随不出（最新时间就在末尾时间条里，微信同款不弹）；指纹绑定缓存——流式/扩窗/
  // 删改换指纹，节点序不齐弃用不显示（不拿错位坐标当真）
  const stampBase = store.loadHistory();
  const stmp = openPage();
  const msgRows = () => stmp.data.renderList.filter((r) => r.kind === "msg");
  queryStubs = { rects: msgRows().map((_, i) => i * 150), scroll: 100 };
  stmp.onChatScroll({ detail: { scrollTop: 100, scrollHeight: 2600 } }); // 距底 1980 远：首轮建缓存不显示
  assert.equal(stmp.data.scrollStamp, "", "首轮建缓存不显示（下个滚动事件接上）");
  stmp.onChatScroll({ detail: { scrollTop: 100, scrollHeight: 2600 } }); // 二轮：缓存命中，target≈273 → top 150 那条
  assert.equal(stmp.data.scrollStamp, timeLabel(msgRows()[1].msg.ts, Date.now()), "视口上 1/3 处那条消息的时间出胶囊");
  for (const tick of [...timers]) { timers.delete(tick); tick(); }
  assert.equal(stmp.data.scrollStamp, "", "停驻 800ms 淡出");
  stmp.onChatScroll({ detail: { scrollTop: 2100, scrollHeight: 2600 } }); // 距底 -20：贴底跟随不出且收
  assert.equal(stmp.data.scrollStamp, "", "贴底跟随不出（距底近收）");
  stmp.setData({ renderList: stmp.data.renderList.concat([{ kind: "msg", msg: { id: "zz", role: "user", content: "加一条", ts: Date.now() }, key: "zz" }]) });
  queryStubs = { rects: msgRows().slice(0, -1).map((_, i) => i * 150), scroll: 100 }; // 桩少一根模拟半渲染
  stmp.onChatScroll({ detail: { scrollTop: 100, scrollHeight: 2600 } });
  assert.equal(stmp.data.scrollStamp, "", "指纹换+节点不齐弃用不显示");
  stmp.enterMulti();
  stmp.onChatScroll({ detail: { scrollTop: 100, scrollHeight: 2600 } });
  assert.equal(stmp.data.scrollStamp, "", "选择态不抢（hideStamp）");
  stmp.onUnload();
  queryStubs = null;
  store.saveHistory(stampBase); // 还原前序账（本用例没动账，稳一手同族口径）

  // v1.187.0 长按自己的消息 → 撤回（微信原生 2 分钟撤回同构）：灰字留账本，不挖洞
  sendText(page, "打错字了");
  await settle();
  const typoStream = streams.at(-1);
  typoStream.onFinish("嗯?");
  await settle();
  const typoId = rows().at(-2).msg.id;
  actionSheetChoice = 4; // v1.647.0 起他的菜单是 [复制,收藏,引用,编辑,撤回]，撤回移到 4
  page.onUserMsgLongPress({ currentTarget: { dataset: { id: typoId } } });
  const recalledMsg = rows().at(-2).msg;
  assert.equal(recalledMsg.content, "你撤回了一条消息");
  assert.equal(recalledMsg.recalled, true);
  assert.equal(store.loadHistory().at(-2).content, "你撤回了一条消息");
  assert.equal(store.loadHistory().at(-2).recalled, true);
  // 已撤回的消息再长按不出菜单
  const sheetsBefore = sheetCalls;
  actionSheetChoice = 3;
  page.onUserMsgLongPress({ currentTarget: { dataset: { id: typoId } } });
  assert.equal(sheetCalls, sheetsBefore, "已撤回的消息长按不出菜单");
  // 超两分钟的旧消息只有复制，没有撤回项
  const oldMsg = page.messages.find((m) => m.content === "再问一次");
  oldMsg.ts = Date.now() - 3 * 60 * 1000;
  actionSheetChoice = 0;
  page.onUserMsgLongPress({ currentTarget: { dataset: { id: oldMsg.id } } });
  assert.equal(oldMsg.recalled, undefined, "超两分钟不出现撤回项");
  assert.equal(clip, "再问一次", "旧消息长按走复制");

  // v1.198.0 重新编辑（微信撤回灰字→重新编辑同构）：点蓝字原文回输入栏，5 分钟窗口
  const recalledM = page.messages.find((x) => x.id === typoId);
  assert.equal(recalledM.editBack, "打错字了", "撤回时文字原文另存 editBack");
  assert.equal(recalledM.recalledAt > 0, true, "撤回时刻入账供编辑窗口判");
  page.onRecallEdit({ currentTarget: { dataset: { id: typoId } } });
  assert.equal(page.data.inputText, "打错字了", "点重新编辑原文填回输入栏");
  recalledM.recalledAt = Date.now() - 6 * 60 * 1000;
  page.setData({ inputText: "" });
  page.onRecallEdit({ currentTarget: { dataset: { id: typoId } } });
  assert.equal(page.data.inputText, "", "超 5 分钟窗口点了不填");
  page.onRecallEdit({ currentTarget: { dataset: { id: oldMsg.id } } });
  assert.equal(page.data.inputText, "", "未撤回消息点了不填");

  // v1.193.0 长按自己的消息 → 引用（微信长按任意消息→引用同构）：摘录挂起，sysExtra 区分「自己说的」
  sendText(page, "我之前说过的那句话");
  await settle();
  streams.at(-1).onFinish("嗯嗯");
  await settle();
  const realBuildPayload2 = flow.buildPayload;
  flow.buildPayload = async (s, h, r, extra) => { capturedExtra = extra || ""; return { core: "", softs: [], messages: structuredClone(h) }; };
  const selfId = rows().at(-2).msg.id;
  actionSheetChoice = 2;
  page.onUserMsgLongPress({ currentTarget: { dataset: { id: selfId } } });
  assert.equal(page.data.quote, "我之前说过的那句话", "自己的消息也能挂引用条");
  sendText(page, "接着说");
  await settle();
  assert.ok(capturedExtra.indexOf("他引用了自己说的「我之前说过的那句话」") >= 0, "sysExtra 区分引用来源");
  streams.at(-1).onFinish("好");
  await settle();
  flow.buildPayload = realBuildPayload2;

  // v1.651.0 长按他的纯图 → 引用（微信长按图片→引用 同构）：v1.577「纯图无文字无从摘录」
  // 前提被缩略图打破后重开——摘图不摘字，quoteImg/quoteId 随消息落库，quoteExtra 图片分
  // 支告诉模型引用的是图；chip 缩略图挂掉按 id 记页面对象降灰字（消息体不动，对位门零冲突），
  // 点缩略图走全屏预览、多选态不抢
  const iqPayload = flow.buildPayload;
  flow.buildPayload = async (s, h, r, extra) => { capturedExtra = extra || ""; return { core: "", softs: [], messages: structuredClone(h) }; };
  const iqBase = store.loadHistory(); // 只追加不整本换装，收场还原
  store.saveHistory(iqBase.concat([
    { id: "iq0", role: "user", content: "", imgPath: "/test/aigf_photo/iq0.jpg", ts: Date.now() - 500 }
  ]));
  const iq = openPage();
  const iqMsg = iq.messages.find((m) => m.imgPath === "/test/aigf_photo/iq0.jpg"); // onLoad 重排 id，按 imgPath 定位
  actionSheetPick = "引用";
  iq.onUserMsgLongPress({ currentTarget: { dataset: { id: iqMsg.id } } });
  assert.equal(iq.data.quote, "", "纯图无字摘录空（摘图不摘字）");
  assert.equal(iq.data.quoteImg, "/test/aigf_photo/iq0.jpg", "挂起条缩略图挂着");
  sendText(iq, "看这张");
  await settle();
  streams.at(-1).onFinish("马上看");
  await settle();
  const iqLedger = store.loadHistory();
  assert.equal(iqLedger.at(-2).content, "看这张", "引用轮正文照发");
  assert.equal(iqLedger.at(-2).quote, "", "纯图引用 quote 空");
  assert.equal(iqLedger.at(-2).quoteImg, "/test/aigf_photo/iq0.jpg", "引用图随消息落库（v1.651.0 新字段）");
  assert.equal(iqLedger.at(-2).quoteId, iqMsg.id, "引用块可跳回原图");
  assert.ok(capturedExtra.indexOf("他引用了自己发的图片") >= 0 && capturedExtra.indexOf("图注") < 0, "quoteExtra 图片分支：纯图只说发的图片，无图注括注");
  assert.equal(iq.data.quote, "", "发送后挂起条收起");
  assert.equal(iq.data.quoteImg, "", "挂起条连图一起收");
  const iqSentId = iqLedger.at(-2).id;
  iq.onQuoteImgErr({ currentTarget: { dataset: { id: iqSentId } } });
  assert.equal(iq.data.quoteImgFail[iqSentId], true, "chip 缩略图挂掉按 id 记页面对象降灰字");
  const iqSentMem = iq.messages.find((m) => m.role === "user" && m.quoteImg === "/test/aigf_photo/iq0.jpg"); // 双活页 onLoad 重排 id 会撞号（前序用例她侧回复同号），按引用图定位本条
  assert.equal(iqSentMem.quoteImg, "/test/aigf_photo/iq0.jpg", "消息体不动——内容态对位门零冲突");
  iq.onPreviewQuoteImg({ currentTarget: { dataset: { path: "/test/aigf_photo/iq0.jpg" } } });
  assert.deepEqual(previewCalls.at(-1), ["/test/aigf_photo/iq0.jpg"], "点引用缩略图全屏预览（复用 onPreviewImg 全段连滑）");
  iq.setData({ multiOpen: true });
  iq.onPreviewQuoteImg({ currentTarget: { dataset: { path: "/test/aigf_photo/iq0.jpg" } } });
  assert.equal(previewCalls.length, 1, "多选态点缩略图不进预览（勾选语义不抢，同气泡图多选分流）");
  iq.setData({ multiOpen: false });
  iq.onUnload();
  store.saveHistory(iqBase); // 还原前序账，不把用例桩消息留给后序用例
  actionSheetPick = null;
  flow.buildPayload = iqPayload;

  // v1.652.0 图对称回应（微信对方引用你的图回你带缩略图 同构）：v1.651 他引用图说话
  //（摘图不摘字 quote 恒空）后，v1.407 对称回应只认文字摘录整条不演——pickHerQuote 图
  // 分支补齐：她也引用那张图回，气泡 chip 挂同图缩略图（ai 分支渲染 v1.651 已通），
  // herQuoteSys 图文案分岔告诉模型对准这张图说；不演分支编排层 null 即零挂载
  const hqPayload = flow.buildPayload;
  flow.buildPayload = async (s, h, r, extra) => { capturedExtra = extra || ""; return { core: "", softs: [], messages: structuredClone(h) }; };
  const hqBase = store.loadHistory(); // 只追加不整本换装，收场还原
  store.saveHistory(hqBase.concat([
    { id: "hq0", role: "user", content: "", imgPath: "/test/aigf_photo/hq0.jpg", ts: Date.now() - 800 }
  ]));
  const hqReal = flow.pickHerQuote;
  let hqLu = null;
  flow.pickHerQuote = (rand, lu) => { hqLu = lu; return hqReal(0.49, lu); }; // 强制演（rand 定 0.49 走真实图分支判定含 quoteId 穿透），透传编排层传参
  const hqA = openPage();
  const hqQMsg = hqA.messages.find((m) => m.imgPath === "/test/aigf_photo/hq0.jpg"); // onLoad 重排 id，按原图定位
  actionSheetPick = "引用";
  hqA.onUserMsgLongPress({ currentTarget: { dataset: { id: hqQMsg.id } } }); // 他侧长按自己的图→引用（v1.651 同链）：挂起条摘图不摘字
  assert.equal(hqA.data.quoteImg, "/test/aigf_photo/hq0.jpg", "挂起条摘图（引用轮前置）");
  sendText(hqA, "好看吧");
  await settle();
  assert.ok(hqLu && hqLu.quoteImg === "/test/aigf_photo/hq0.jpg" && hqLu.quote === "", "编排层 lastUser 传 quoteImg（他引用图说话判定面到位）");
  assert.ok(capturedExtra.indexOf("他引用了自己发的图片") >= 0, "quoteExtra 图片分支垫底（v1.651 同链）");
  assert.ok(capturedExtra.indexOf("挂在他发的图片下面") >= 0, "herQuoteSys 图文案：内容对准这张图说");
  assert.equal(hqA.messages.at(-1).quoteImg, "/test/aigf_photo/hq0.jpg", "流式首帧 aiMsg 已挂图（引用块先于正文，微信观感同 v1.407 口径）");
  assert.equal(hqA.messages.at(-1).quoteId, hqQMsg.id, "quoteId 指向他的图引用消息（chip 点跳同链）<probe lu=" + JSON.stringify(hqLu) + " qid=" + hqQMsg.id + ">");
  streams.at(-1).onFinish("真可爱");
  await settle();
  const hqLedger = store.loadHistory();
  assert.equal(hqLedger.at(-1).quoteImg, "/test/aigf_photo/hq0.jpg", "图对称回应随 aiMsg 落账");
  assert.equal(hqLedger.at(-1).quoteId, hqQMsg.id, "落账 quoteId 同步");
  assert.equal(hqLedger.at(-1).quote, "", "纯图图注空（quote 只作图注摘字随挂，v1.651 摘图不摘字口径）");
  hqA.onUnload();
  store.saveHistory(hqBase.concat([
    { id: "hq0", role: "user", content: "", imgPath: "/test/aigf_photo/hq0.jpg", ts: Date.now() - 800 }
  ]));
  flow.pickHerQuote = () => null; // 不演分支：编排层 null 即零挂载（同条不双演走 smoke 纯函数钉）
  const hqB = openPage();
  const hqQMsgB = hqB.messages.find((m) => m.imgPath === "/test/aigf_photo/hq0.jpg");
  actionSheetPick = "引用";
  hqB.onUserMsgLongPress({ currentTarget: { dataset: { id: hqQMsgB.id } } });
  actionSheetPick = null; // 用完清残留：后续收藏用例走索引选点，引用标签不清会劫持 pick
  sendText(hqB, "再看看");
  await settle();
  streams.at(-1).onFinish("嗯");
  await settle();
  const hqLedger2 = store.loadHistory();
  assert.equal(hqLedger2.at(-1).quoteImg, undefined, "不演分支：aiMsg 无 quoteImg（引用块整条不挂）");
  hqB.onUnload();
  store.saveHistory(hqBase); // 还原前序账
  flow.pickHerQuote = hqReal;
  flow.buildPayload = hqPayload;

  // v1.188.0 查找聊天内容（微信搜索结果点按回跳同构）：搜索页→storage 交接→聊天页定位
  const sp = openPage(searchPage);
  sp.onInput({ detail: { value: "打错字" } });
  assert.equal(sp.data.searched, true);
  assert.equal(sp.data.results.length, 0, "刚撤回的灰字搜不到（引擎正确排除撤回记录）");
  sp.onInput({ detail: { value: "再问" } });
  assert.ok(sp.data.results.length >= 1, "账本里能搜到那条消息");
  assert.ok(sp.data.results[0].snippet.indexOf("再问一次") >= 0);
  const askIndex = sp.data.results.find((r) => r.who === "我").index;
  sp.onResultTap({ currentTarget: { dataset: { index: askIndex } } });
  assert.ok(storage.has("searchJump"), "点结果先把下标交给聊天页");
  sp.onInput({ detail: { value: "  " } });
  assert.equal(sp.data.searched, false, "纯空格回初始态");
  // 聊天页 onShow 消费：定位到那条消息，follow 关掉（在看旧消息不再贴底）
  const askId = page.messages[askIndex].id;
  page.consumeSearchJump();
  assert.equal(page.data.scrollInto, askId, "scroll-into-view 定位到目标气泡");
  assert.equal(page.data.follow, false);
  assert.ok(!storage.has("searchJump"), "一次性交接，消费即清");
  // 越界下标静默忽略，不炸页面
  storage.set("searchJump", { index: 9999 });
  page.consumeSearchJump();
  assert.equal(page.data.scrollInto, askId, "越界不动当前定位");
  // v1.628.0 试听中切走先停播（无主之声家族第六员，favorites 先例同款）：结果条试听中切后台
  // 页面隐没，onHide stopVoice 停播+清播放态，回页试听条不带残留高亮（微信离开即停同构）
  sp.audio = { stop() { sp._stopped = (sp._stopped || 0) + 1; }, destroy() {} };
  sp.setData({ playingVoice: 3 });
  sp.onHide();
  assert.equal(sp._stopped, 1, "试听中切后台 onHide 停播");
  assert.equal(sp.data.playingVoice, "", "播放态一并清");
  sp.onUnload();

  // v1.189.0 长按 → 收藏（微信长按→收藏同构）：副本进收藏夹独立留存，撤回灰字不收
  sendText(page, "这条值得留");
  await settle();
  streams.at(-1).onFinish("我记住了");
  await settle();
  // 他的消息：菜单 [复制, 收藏, 撤回]，choice 1 = 收藏
  const keepId = rows().at(-2).msg.id;
  actionSheetChoice = 1;
  page.onUserMsgLongPress({ currentTarget: { dataset: { id: keepId } } });
  let favs = storage.get("aigf_favorites");
  assert.equal(favs.length, 1);
  assert.equal(favs[0].content, "这条值得留");
  assert.equal(favs[0].role, "user");
  assert.ok(favs[0].savedAt);
  // 她的消息：choice 1 = 收藏（引用/重新生成在其后）
  const favReply = rows().at(-1).msg;
  page.onAiMsgLongPress({ currentTarget: { dataset: { id: favReply.id } } });
  favs = storage.get("aigf_favorites");
  assert.equal(favs.length, 2);
  assert.equal(favs[1].content, "我记住了");
  assert.equal(favs[1].role, "ai");
  // 照片收藏：图拷进 /aigf_fav，清聊天记录（清的是 /aigf_chat）删不到它
  await page.favoriteMsg({ content: "", imgPath: "/test/aigf_chat/p1.jpg", imageMime: "image/png", role: "user", ts: Date.now() });
  await settle();
  await settle();
  favs = storage.get("aigf_favorites");
  assert.equal(favs.length, 3);
  assert.ok(favs[2].imgPath.indexOf("/aigf_fav/f") >= 0, "收藏图落在独立目录");
  assert.equal(favs[2].imageMime, "image/png", "收藏副本保留原图 MIME");
  assert.ok(savedFiles.has(favs[2].imgPath), "原图已拷进收藏目录");
  const favImgPath = favs[2].imgPath;
  // 撤回灰字没有收藏价值：favoriteMsg 直接返回
  const beforeRecallFav = favs.length;
  await page.favoriteMsg({ content: "你撤回了一条消息", recalled: true, role: "user", ts: Date.now() });
  await settle();
  assert.equal(storage.get("aigf_favorites").length, beforeRecallFav, "已撤回的消息不收");

  page.onPlusPhoto({ currentTarget: { dataset: { src: "album" } } });
  await settle();
  await settle();
  const active = streams.at(-1);
  const imagePath = active.ingredients.messages.at(-1).imgPath;
  assert.ok(imagePath);
  assert.equal(active.ingredients.messages.at(-1).imageMime, "image/png", "微信无后缀临时图使用 getImageInfo 的真实 MIME");
  assert.equal(store.loadHistory().at(-1).imgPath, imagePath);
  active.onDelta("迟", "迟");
  page.onUnload();
  assert.ok(active.aborted);
  assert.equal(timers.size, 0);
  const writes = page.writes.length;
  active.onDelta("到", "迟到");
  active.onFinish("迟到的回复");
  assert.equal(page.writes.length, writes);
  assert.equal(timers.size, 0);

  const other = openPage();
  // v1.599.0 离开挂账补回（睡觉门补回同族）：尾条还是他的照片，回页即开补回轮——
  // 她的回复不等他重问就接上；照片气泡退到倒数第二行仍完好渲染。
  // 补回轮 sync 前缀（requestAi 迟滞 0）onShow 内就挂出她的空气泡，真流在
  // buildPayload 续体里，settle 一次才可见
  const restored = other.data.renderList.at(-1).msg;
  assert.equal(restored.role, "ai", "补回轮先挂她的气泡");
  assert.equal(restored.content, "", "补回轮未落定前是空气泡");
  assert.equal(other.data.renderList.find((row) => row.msg && row.msg.imgPath).msg.imgPath, imagePath, "照片气泡仍完好渲染（分割线插在她补回气泡前，不再卡位）");
  assert.ok(savedFiles.has(imagePath), "未描述的照片应在重开聊天后保留");
  await settle();
  const catchup = streams.at(-1);
  assert.ok(catchup !== active, "回页补回开的是新轮，不是被弃流的复用");
  assert.equal(catchup.ingredients.messages.at(-1).imgPath, imagePath, "补回轮带全账本，照片在上下文里");
  catchup.onFinish("迟到的回复");
  await settle();
  assert.equal(store.loadHistory().at(-1).role, "ai");
  assert.equal(store.loadHistory().at(-1).content, "迟到的回复", "迟到的回复终于落库");
  await settle(); // 收口补描照片（describeLatestPhoto 异步链）
  assert.equal(store.loadExitPending(), null, "补回轮落定清离开挂账");
  sendText(other, "看到我发的照片了吗");
  await settle();
  streams.at(-1).onFinish("看到了");
  await settle();
  assert.equal(other.data.renderList.find((row) => row.msg && row.msg.imgPath).msg.content, "窗台上的猫");
  assert.equal(store.loadHistory().find((msg) => msg.imgPath).content, "窗台上的猫");
  await clearActiveChat(other);
  assert.ok(savedFiles.has(favImgPath), "清空聊天记录不动收藏目录（副本独立留存）");

  // v1.194.0 收藏转发回聊天（微信收藏→转发到聊天同构）：收藏页交接 favResend，
  // 聊天页 onShow 消费——原样再发一遍（转发人=我），照片收藏把图拷回 /aigf_chat
  const orows = () => other.data.renderList;
  sendText(other, "再发测试");
  await settle();
  streams.at(-1).onFinish("好的");
  await settle();
  // 纯文字收藏：交接后原样发出
  storage.set("favResend", { content: "这条值得留", imgPath: "" });
  other.consumeFavResend();
  await settle();
  assert.equal(orows().at(-2).msg.content, "这条值得留");
  assert.equal(orows().at(-2).msg.imgPath, "", "文字收藏不带图");
  assert.ok(!storage.has("favResend"), "一次性交接，消费即清");
  streams.at(-1).onFinish("嗯");
  await settle();
  // 照片收藏：图从 /aigf_fav 拷回 /aigf_chat（账本引用的图必须在聊天图目录）
  storage.set("favResend", { content: "", imgPath: favImgPath });
  other.consumeFavResend();
  await settle();
  await settle();
  const resent = orows().at(-2).msg;
  assert.ok(resent.imgPath.indexOf("/aigf_chat/r") >= 0, "收藏图拷回聊天图目录再发");
  assert.equal(resent.imageMime, "image/png", "收藏重发保留原图 MIME");
  assert.ok(savedFiles.has(resent.imgPath), "重发图实存");
  assert.equal(resent.content, "");
  streams.at(-1).onFinish("收到");
  await settle();
  // 流式中不消费（v1.592.0 守卫前置）：交接键留在箱里不丢，落定后补发——旧断言
  // 「take 后静默丢弃」钉的是丢语义，随守卫前置改锚（call.catchup 同族）
  const beforeGuard = orows().length;
  other.setData({ streaming: true });
  storage.set("favResend", { content: "流式撞车" });
  other.consumeFavResend();
  await settle();
  assert.equal(orows().length, beforeGuard, "流式中交接不消费，不落新消息");
  assert.ok(storage.has("favResend"), "守卫前置交接键留箱（v1.592.0 不再 take 后丢弃）");
  other.setData({ streaming: false });
  other.consumeFavResend();
  await settle();
  streams.at(-1).onFinish("好");
  await settle();
  assert.ok(!storage.has("favResend"), "落定后补消费清箱");
  assert.equal(orows().at(-2).msg.content, "流式撞车", "落定后补发意图成真");

  // v1.429.12 字体大小五档滑块与字号页砍除（气泡/输入框回归微信 17px 写死），fpage 系列钉退役

  // v1.195.0 回复变体切换（SillyTavern swipe 同构）：重新生成的旧答案保留可切回
  sendText(other, "变体测试");
  await settle();
  streams.at(-1).onFinish("第一版");
  await settle();
  assert.equal(orows().at(-1).msg.content, "第一版");
  // 长按最后一条 → 重新生成（choice 3）：旧答案收进变体库待挂，新答案回来追加
  actionSheetChoice = 3;
  other.onAiMsgLongPress({ currentTarget: { dataset: { id: orows().at(-1).msg.id } } });
  await settle(); // 等 requestAi 的 async 前段跑完、新流注册
  streams.at(-1).onFinish("第二版");
  await settle();
  const variantMsg = orows().at(-1).msg;
  assert.deepEqual(variantMsg.variants, ["第一版", "第二版"]);
  assert.equal(variantMsg.variantIndex, 1, "默认选中新版");
  assert.equal(store.loadHistory().at(-1).variants.length, 2, "变体库随账本落库");
  // ‹ 切回上一版：气泡内容与账本都切到第一版；越界不动
  other.onVariantSwipe({ currentTarget: { dataset: { id: variantMsg.id, dir: -1 } } });
  assert.equal(orows().at(-1).msg.content, "第一版");
  assert.equal(store.loadHistory().at(-1).content, "第一版", "切中的变体替换账本内容");
  other.onVariantSwipe({ currentTarget: { dataset: { id: variantMsg.id, dir: -1 } } });
  assert.equal(orows().at(-1).msg.variantIndex, 0, "已到头不动");
  // 看着旧版重答：变体库按当前选中截断（后面的版本视为不要了）
  actionSheetChoice = 3;
  other.onAiMsgLongPress({ currentTarget: { dataset: { id: orows().at(-1).msg.id } } });
  await settle();
  streams.at(-1).onFinish("第三版");
  await settle();
  assert.deepEqual(orows().at(-1).msg.variants, ["第一版", "第三版"]);
  // 待挂库滞留不污染下一轮：流式中点发送=停止，中止后再发新消息，turnId 失配不挂变体
  actionSheetChoice = 3;
  other.onAiMsgLongPress({ currentTarget: { dataset: { id: orows().at(-1).msg.id } } });
  await settle(); // 等新流注册，abort 才打在 chatStream 流上
  sendText(other, "不等了直接说");
  await settle();
  assert.ok(streams.at(-1).aborted, "流式中点发送=停止当前重答");
  await settle();
  sendText(other, "不等了直接说");
  await settle();
  streams.at(-1).onFinish("新回答");
  await settle();
  assert.equal(orows().at(-1).msg.variants, undefined, "turnId 失配整组丢弃，不挂到新回复上");

  // v1.191.0 表情包（微信表情面板同构）：⊕ 面板「表情包」格进贴纸面板（与加号面板互斥），
  // 添加拷图进独立目录，点贴纸发 [表情] 占位消息（不进照片描述管线），长按删贴纸只删清单
  describeCalls = 0;
  other.toggleSticker();
  assert.equal(other.data.stickerOpen, true);
  assert.equal(other.data.plusOpen, false, "与加号面板互斥");
  assert.deepEqual(other.data.stickers, [], "空清单起步");
  other.addSticker();
  await settle();
  await settle();
  const stickers = store.loadStickers();
  assert.equal(stickers.length, 1);
  assert.ok(savedFiles.has(stickers[0]), "贴纸图已拷进独立目录 /aigf_sticker");
  assert.deepEqual(other.data.stickers, stickers, "面板清单与 storage 同步");
  other.sendSticker({ currentTarget: { dataset: { path: stickers[0] } } });
  assert.equal(other.data.stickerOpen, false, "发送即收面板");
  await settle(); // v1.566.0 发出前先 persistChatPhoto 拷聊天图（异步），拷完才组消息开轮
  await settle(); // 她若跟甩（maybeSticker 概率）requestAi 里还要拷她的卡，多等一拍防时序竞
  assert.equal(other.data.streaming, true, "贴纸也是一轮对话");
  await settle();
  const stickerMsg = other.messages.filter((m) => m.role === "user" && m.sticker).at(-1); // 她可能回敬一张（maybeSticker 概率），锚按 user 侧定位不踩她的卡
  assert.equal(stickerMsg.content, "[表情]");
  assert.equal(stickerMsg.sticker, true);
  assert.notEqual(stickerMsg.imgPath, stickers[0], "v1.566.0 气泡挂 /aigf_chat 拷贝不挂贴纸原件（面板删表情不破已发气泡）");
  assert.ok(savedFiles.has(stickerMsg.imgPath), "聊天图拷贝已落 /aigf_chat");
  streams.at(-1).onFinish("哈哈这张存了");
  await settle();
  await settle();
  assert.equal(other.data.streaming, false);
  assert.equal(describeCalls, 0, "表情包不进照片描述管线（[表情] 占位即已描述语义）");
  // v1.567.0 表情卡长按菜单收窄（微信长按表情无保存图片/提取文字/复制 同构）：此前两侧表情卡
  // 落图片菜单全项——添加到表情会把面板已有的图再拷一份重复入列（表情本就从面板清单来），
  // 保存图片/提取文字是相册图语义不是表情语义，复制到 "[表情]" 占位无意义，她侧朗读也念占位
  actionSheetPick = "__none__"; // 按文本选点匹配不到任何项=tapIndex -1，只记录菜单不触发分支
  other.onUserMsgLongPress({ currentTarget: { dataset: { id: stickerMsg.id } } });
  assert.ok(lastSheetItems.indexOf("收藏") >= 0 && lastSheetItems.indexOf("保存图片") < 0 && lastSheetItems.indexOf("提取文字") < 0 && lastSheetItems.indexOf("添加到表情") < 0 && lastSheetItems.indexOf("复制") < 0, "我侧表情卡长按收窄：只留收藏，无保存图片/提取文字/添加到表情/复制");
  other.messages.push({ id: "stAiMenu", role: "ai", content: "[表情]", sticker: true, imgPath: "/tmp/st-ai.png", ts: Date.now() });
  other.onAiMsgLongPress({ currentTarget: { dataset: { id: "stAiMenu" } } });
  assert.ok(lastSheetItems.indexOf("收藏") >= 0 && lastSheetItems.indexOf("复制") < 0 && lastSheetItems.indexOf("保存图片") < 0 && lastSheetItems.indexOf("提取文字") < 0 && lastSheetItems.indexOf("添加到表情") < 0 && lastSheetItems.indexOf("朗读") < 0, "她侧表情卡长按收窄：只留收藏，无图片全项与朗读（[表情] 占位不可念）");
  other.messages.pop(); // 注入的临时卡不留账，防污染后续锚
  actionSheetPick = null;
  other.setData({ stickerPreview: stickers[0] }); // v1.522.0 删除入口搬进大图预览浮层，路径从预览态取
  other.removeSticker();
  assert.deepEqual(store.loadStickers(), [], "showModal 确认后从清单移除（v1.522.0 路径改从预览态取）");
  assert.ok(savedFiles.has(stickers[0]), "贴纸文件留给下次面板开时的孤儿清理");

  // v1.192.0 「↓ N条新消息」浮条（微信同构）：回看历史时她回复计条，贴底不显示，点浮条回底清零
  other.setData({ follow: false }); // 模拟他在翻上文
  sendText(other, "看上文时你回一句");
  await settle();
  assert.equal(other.data.newCount, 1, "回看状态下新回复计 1 条");
  assert.equal(other.data.follow, false, "流式分片不拽底");
  streams.at(-1).onFinish("回来啦");
  await settle();
  await settle();
  other.setData({ follow: false });
  sendText(other, "再来一条");
  await settle();
  assert.equal(other.data.newCount, 2, "多轮累计");
  other.onToBottom();
  assert.equal(other.data.follow, true);
  assert.equal(other.data.newCount, 0, "点浮条回底清零");
  streams.at(-1).onFinish("到顶啦");
  await settle();
  await settle();

  // v1.605.0 双实例账本回同步（收起悬浮同栈双聊天实例断形）：通话收起（v1.512.0）后栈里
  // 同时活两个聊天页实例——压顶实例每笔对话 saveHistory 进 store，沉底实例内存冻结。
  // 挂断 backToChat（v1.604.0）落回沉底实例 onShow：回同步把 store 装回，整账覆写回滚与
  // 补看误判不再有。此处两实例共享同一 storage 复刻该链。
  const a = openPage(); // 沉底实例（去电入口的聊天页，navigateTo 通话页后不卸载）
  a.onHide();
  const aLen = a.messages.length;
  const b = openPage(); // 压顶实例（通话页收起悬浮 navigateTo 出的新聊天页）
  sendText(b, "收起后我说的话");
  await settle();
  streams.at(-1).onFinish("她收起期间的回复");
  await settle();
  await settle();
  assert.equal(a.messages.length, aLen, "沉底实例内存冻结在进通话时刻");
  a.onShow(); // 挂断 backToChat 落回沉底实例：非流式条数不等即重读装回
  assert.equal(a.messages.length, aLen + 2, "store 装回沉底实例");
  assert.deepEqual(a.messages.slice(-2).map((m) => m.content), ["收起后我说的话", "她收起期间的回复"]);
  assert.deepEqual(a.messages.slice(-2).map((m) => m.id), ["m" + (a.messages.length - 1), "m" + a.messages.length], "id 重排 onLoad 同款");
  assert.equal(a.msgSeq, store.loadHistory().length + 1, "msgSeq 对齐账长");
  assert.equal(a.data.renderList.at(-1).msg.content, "她收起期间的回复");
  const beforeShow = JSON.stringify(a.messages);
  a.onShow(); // 单实例条数恒等：零触发不重排（内存引用不动）
  assert.equal(JSON.stringify(a.messages), beforeShow, "条数相等零触发");
  a.onUnload();
  b.onUnload(); // 双实例用例收场照 baseline 纪律：onLoad 挂的真实 30s 提醒 interval 不清则进程不退

  // v1.618.0 双实例背景回同步（v1.605.0 账本回同步同族第二处漂移）：背景只在 onLoad 读一次
  // （store.loadChatBg）——收起悬浮双实例栈里沉底实例内存冻结在进通话时刻，通话中在另一实例
  // 的聊天信息浮层换/重置了背景，挂断 backToChat（v1.604.0）落回沉底实例 onShow：账本对账
  // 条数恒等零触发（消息没动），背景却停在旧图，store 里已是新值，重启才跳对。微信背景是
  // 即时设置——回页所见与 store 真值恒等。
  const c = openPage();
  store.saveChatBg("/test/aigf_bg/bgB.jpg"); // 通话中另一实例浮层里换的背景（store 已是新值）
  assert.notEqual(c.data.chatBgSrc, "/test/aigf_bg/bgB.jpg", "沉底实例内存冻结旧背景");
  c.onShow(); // 挂断 backToChat：背景对账不等即装回
  assert.equal(c.data.chatBgSrc, "/test/aigf_bg/bgB.jpg", "store 新背景装回沉底实例");
  store.saveChatBg(""); // 浮层「恢复默认背景」同款
  c.onShow();
  assert.equal(c.data.chatBgSrc, "", "重置回默认同步");
  c.onUnload();

  // v1.624.0 双实例内容态回同步（v1.605.0/v1.618.0 账本回同步同族第三处漂移）：撤回/贴表情
  // 回应/语音首播已听都是「条数恒等的原地落账」（条数守卫比不到）——压顶实例撤回一条（账本
  // 已成灰字）、贴了回应、点开她侧语音（账本已亮），挂断 backToChat 落回沉底实例 onShow：
  // 气泡形态以账本为准（微信切会话回来撤回灰字/回应在/已听不灰），不重启也跳对。
  const d = openPage(); // 沉底实例
  sendText(d, "等下撤回这条");
  await settle();
  streams.at(-1).onFinish("她回了句关键话");
  await settle();
  await settle();
  d.messages.push({ id: "m" + d.msgSeq++, role: "ai", content: "[语音]", voicePath: "/tmp/voice-drift.mp3", played: false, ts: Date.now() });
  store.saveHistory(d.messages); // 她侧语音条落账（v1.521.0 未听口径 played:false 入库）
  const dFrozenLen = d.messages.length; // 沉底实例内存冻结（此后原地落账条数恒等）
  const driftedLedger = store.loadHistory().map((m) => Object.assign({}, m)); // 模拟压顶实例读账
  const dMine = driftedLedger.find((m) => m.content === "等下撤回这条");
  dMine.content = "你撤回了一条消息";
  dMine.recalled = true;
  dMine.recalledAt = Date.now();
  dMine.editBack = "等下撤回这条"; // recallMsg 原地落账写集（灰字+蓝字重新编辑锚）
  driftedLedger.find((m) => m.content === "她回了句关键话").reaction = "🌸"; // onReactTap 原地落账
  driftedLedger.find((m) => m.voicePath === "/tmp/voice-drift.mp3").played = true; // playVoice 首播已听原地落账
  store.saveHistory(driftedLedger);
  assert.equal(d.messages.length, dFrozenLen, "沉底实例内存冻结（条数恒等，条数守卫接不住）");
  d.onShow(); // 挂断 backToChat：内容态对位门触发同一重读装回链
  assert.equal(d.messages.length, dFrozenLen, "重读装回条数不变（账本同账）");
  const dRecalled = d.messages.find((m) => m.editBack === "等下撤回这条");
  assert.ok(dRecalled && dRecalled.recalled && dRecalled.content === "你撤回了一条消息", "撤回灰字装回沉底实例");
  assert.equal(d.messages.find((m) => m.content === "她回了句关键话").reaction, "🌸", "回应装回沉底实例");
  assert.equal(d.messages.find((m) => m.voicePath === "/tmp/voice-drift.mp3").played, true, "已听装回沉底实例");
  const dShow = JSON.stringify(d.messages);
  d.onShow(); // 对位恒等（内存=账本）：零触发不重排
  assert.equal(JSON.stringify(d.messages), dShow, "内容态恒等零触发");
  d.onUnload(); // 双实例用例收场照 baseline 纪律：onLoad 挂的真实 30s 提醒 interval 不清则进程不退

  // v1.626.0 草稿非空对位（输入草稿，账本回同步同族第四处漂移）：onShow 草稿回填守卫
  // 「输入框空才回填」在双实例栈里失效——沉底实例输入框挂着离开前的旧字（守卫不回填），
  // 草稿账已是压顶实例的新字（onHide/onUnload flushDraft 离开前落盘），他通话前改的字
  // 回页看不见，重启才跳对。镜像与账不等⟺离开期间别的实例改过草稿，以账为准；单实例
  // 切走必有 flushDraft 账=镜像恒等零触发。
  const dr = openPage(); // 沉底实例
  dr.onInput({ detail: { value: "通话前打的字" } });
  dr.flushDraft(); // 切走（onHide 同款冲刷）：账=旧字，镜像=旧字
  const drTop = openPage(); // 通话收起压顶实例
  assert.equal(drTop.data.inputText, "通话前打的字", "空框回填原语义（有草稿恢复微信同款）");
  drTop.onInput({ detail: { value: "通话中改的字" } });
  drTop.flushDraft(); // 压顶实例切走：账=新字，镜像=新字
  drTop.onUnload();
  assert.equal(dr.data.inputText, "通话前打的字", "沉底实例回页前挂着旧字（旧守卫跳过前提）");
  dr.onShow(); // 挂断 backToChat：框非空 + 镜像（旧字）≠账（新字）→ 以账为准替换
  assert.equal(dr.data.inputText, "通话中改的字", "草稿非空对位不等以账为准");
  assert.equal(dr._inputText, "通话中改的字", "回填同步镜像");
  assert.equal(dr.data.hasInput, true, "hasInput 随新字");
  dr.onShow(); // 对位恒等（镜像=账）：零触发
  assert.equal(dr.data.inputText, "通话中改的字", "对位恒等零触发");
  dr.onInput({ detail: { value: "" } });
  dr.flushDraft(); // 压顶实例清空草稿（onHide 同款冲刷）：账空，沉底实例镜像仍有字
  dr.onShow(); // 账空且与镜像不等 → 清栏
  assert.equal(dr.data.inputText, "", "账空清栏（微信草稿清了切回来框也空）");
  assert.equal(dr.data.hasInput, false);
  dr.onUnload();

  // v1.630.0 多选勾选保留（多选态切走，账本回同步同族第五处漂移）：多选态（multiOpen/
  // selCount/selected 圈）只挂内存不落库——多选开着期间账本有变更（她落账新消息），切走
  // 回来 onShow 条数门重装读账本，fresh 新对象天然丢 selected：勾选圈全空但 selCount 旧数
  // 挂着，multiDelete 的 filter(!m.selected) 不过滤任何条——0 条被删、saveHistory 原账照
  // 存，toast 虚报「已删除 N 条」（条数守卫/对位门只保消息形态不保多选态）。微信同构：
  // 多选切走回来勾选保留，不静默吃勾选不虚报删除。
  const mu = openPage(); // 沉底实例
  sendText(mu, "多选前的话一");
  await settle();
  streams.at(-1).onFinish("她回一");
  await settle();
  await settle();
  sendText(mu, "多选前的话二");
  await settle();
  streams.at(-1).onFinish("她回二");
  await settle();
  await settle();
  const muFrozenLen = mu.messages.length; // 4 条（两轮对话全落账）
  mu.messages.find((m) => m.content === "多选前的话一").selected = true;
  mu.messages.find((m) => m.content === "多选前的话二").selected = true;
  mu.setData({ multiOpen: true, selCount: 2 });
  store.saveHistory(mu.messages.map((m) => Object.assign({}, m)).concat([{ role: "ai", content: "多选期间她落的新话", ts: Date.now() + 1 }])); // 多选期间账本变更（她落账/另一实例改账）
  mu.onShow(); // 挂断 backToChat：条数不等（27≠26）触发重读装回
  assert.equal(mu.data.multiOpen, true, "多选面板不被重装吃掉");
  assert.ok(mu.messages.find((m) => m.content === "多选前的话一").selected, "勾选按位回填（微信多选切走回来勾选保留）");
  assert.ok(mu.messages.find((m) => m.content === "多选前的话二").selected, "第二条勾选同款保留");
  assert.equal(mu.data.selCount, 2, "selCount 重算跟真值");
  const muReloadedLen = mu.messages.length; // 重装后含她多选期间落的那条新话（账本真值）
  mu.multiDelete(); // showModal 桩恒确认：filter(!m.selected) 现在真的过滤（重装前 0 条被删只出 toast）
  assert.equal(mu.messages.length, muReloadedLen - 2, "删除真的删了勾选的两条");
  assert.equal(store.loadHistory().length, muReloadedLen - 2, "账本同步落删（不虚报）");
  assert.equal(mu.data.multiOpen, false, "删完收多选面板");
  // 账本里勾选的条没了（另一实例清空聊天记录）→ 按真实存活回填，计数随真值归零不虚挂
  mu.messages[0].selected = true;
  mu.setData({ multiOpen: true, selCount: 1 });
  store.saveHistory([]);
  mu.onShow(); // fresh 空 ≠ base：重装，勾选全部落空
  assert.equal(mu.messages.length, 0, "空账装回");
  assert.equal(mu.data.selCount, 0, "计数随真值归零（multiDelete 守卫 !selCount 兜住不虚报）");
  mu.multiDelete(); // selCount 0 守卫直接早退
  assert.equal(mu.data.multiOpen, true, "守卫早退不收面板");
  mu.onUnload();

  // 清空聊天也要清掉对已删除消息的待回复标记。
  const cl = openPage();
  sendText(cl, "清空前挂账的话");
  await settle();
  streams.at(-1).onDelta("还", "还没回上"); // 轮没走完他就清账（清账弃轮同款场景）
  assert.ok(store.loadExitPending(), "离开挂账已挂（requestAi 开局即挂）");
  store.clearHistory(); // 两个清空入口（聊天信息/设置）同走 store.clearHistory→订阅链
  assert.equal(store.loadExitPending(), null, "清空后离开挂账跟着清");
  const clStreams = streams.length;
  cl.onShow(); // 弃轮回页：账空尾条 null，补看/补回门不再有旧挂账可消费
  assert.equal(streams.length, clStreams, "挂账已清，回页不开补看轮回应不存在的消息");
  cl.onUnload();

  // v1.632.0 搜索跳转快照对位（账本回同步同族）：searchJump 键挂箱延迟引爆（v1.603.0 栈深
  // 自适应注释自认，storage 持久化横跨冷启）窗口里账本可任意变动——裸下标盲跳跳错条或
  // 账本变短落空（键已被 take，点搜索结果没反应）。微信搜一搜点结果必跳到那条消息。
  const sj = openPage();
  sendText(sj, "垫底话");
  await settle();
  streams.at(-1).onFinish("垫底回");
  await settle();
  sendText(sj, "对位甲");
  await settle();
  streams.at(-1).onFinish("对位乙");
  await settle();
  const sjSnapIdx = sj.messages.findIndex((m) => m.content === "对位甲");
  const sjSnap = { index: sjSnapIdx, role: "user", content: "对位甲", ts: sj.messages[sjSnapIdx].ts };
  sj.onUnload(); // harness interval 纪律：实例用完即收，不收整套测试挂死
  const sj2 = openPage();
  store.saveHistory(store.loadHistory().filter((m) => m.content.indexOf("垫底") !== 0)); // 另一实例删了垫底两条
  sj2.onShow(); // 条数门重装载真账：甲前移两位，快照下标已错位
  assert.equal(sj2.messages.findIndex((m) => m.content === "对位甲"), sjSnapIdx - 2, "账本真错位（甲前移）");
  storage.set("searchJump", sjSnap);
  sj2.consumeSearchJump();
  const sj2Idx = sj2.messages.findIndex((m) => m.content === "对位甲");
  assert.equal(sj2.data.scrollInto, sj2.messages[sj2Idx].id, "错位按快照重定位仍跳到那条");
  store.clearHistory(); // 清空聊天记录后延迟引爆
  sj2.onShow();
  storage.set("searchJump", sjSnap);
  sj2.consumeSearchJump();
  assert.equal(sj2.data.scrollInto, "", "目标已清空：静默放弃不跳错条");
  sj2.onUnload();
  const sj3 = openPage();
  sendText(sj3, "原位话");
  await settle();
  streams.at(-1).onFinish("原位回");
  await settle();
  const sj3Idx = sj3.messages.findIndex((m) => m.content === "原位话");
  storage.set("searchJump", { index: sj3Idx, role: "user", content: "原位话", ts: sj3.messages[sj3Idx].ts });
  sj3.consumeSearchJump();
  assert.equal(sj3.data.scrollInto, sj3.messages[sj3Idx].id, "原位快照恒等照跳（尾追加不影响旧下标）");
  storage.set("searchJump", { index: 9999 }); // 升级残留无快照旧键
  sj3.consumeSearchJump();
  assert.equal(sj3.data.scrollInto, sj3.messages[sj3Idx].id, "无快照旧键退回盲跳（越界不动）");
  sj3.onUnload();

  // v1.633.0 收尾对位落账（账本回同步同族第八钉）：回复轮 saveHistory 覆写位（发送口/重试
  // 重存/续写合并/正常落定）落账前先读当前账本对位——双实例窗口（收起悬浮栈）里另一实例追
  // 加/清空，裸存整本覆写=另一实例条目静默蒸发（v1.605.0 边界条款明示挂起的真实窗口）。
  // 微信同构：两边同时聊，谁的消息都不凭空消失。
  store.saveHistory([{ id: "h0", role: "user", content: "旧底账", ts: 1 }, { id: "h1", role: "ai", content: "旧底回", ts: 2 }]);
  // 真实链路一：发送口对位——页面装的是 onShow 旧镜像，另一实例在他打字窗口插话，
  // 他的新消息接到当前账本末尾不覆写（旧镜像整本被对位救回），插话即见即入上下文
  const al = openPage();
  store.saveHistory(store.loadHistory().concat({ id: "fx1", role: "user", content: "打字窗口另一实例插话", ts: Date.now() }));
  sendText(al, "对位发送话");
  await settle();
  const alLedger = store.loadHistory();
  assert.ok(alLedger.some((m) => m.content === "打字窗口另一实例插话"), "发送口对位：另一实例插话不被旧镜像整本覆写蒸发");
  assert.ok(alLedger.some((m) => m.content === "对位发送话"), "他的新消息照常入账");
  assert.ok(al.messages.some((m) => m.content === "打字窗口另一实例插话"), "对位后的数组同进 UI（即见另一实例条目）");
  assert.deepEqual(streams.at(-1).ingredients.messages.map((m) => m.content).slice(-2), ["打字窗口另一实例插话", "对位发送话"], "对位后的数组同进本轮上下文");
  // 真实链路二：落定口对位——流式窗口里另一实例再插话，回复接到账本末尾，两条插话全保留
  store.saveHistory(store.loadHistory().concat({ id: "fx2", role: "user", content: "流式窗口另一实例插话", ts: Date.now() + 1 }));
  streams.at(-1).onFinish("对位落定回");
  await settle();
  const alLedger2 = store.loadHistory();
  assert.ok(alLedger2.some((m) => m.content === "流式窗口另一实例插话"), "落定口对位：流式窗口另一实例条目保留");
  assert.ok(alLedger2.some((m) => m.content === "对位发送话") && alLedger2.some((m) => m.content === "对位落定回"), "回复接到账本末尾（时间序合并）");
  assert.equal(alLedger2[alLedger2.length - 1].content, "对位落定回", "落定回复仍在账本末尾");
  al.onUnload();

  // v1.641.0 重答口对位摘除+重试口删裸存（账本回同步同族第十六处漂移·聊天域回锅续钉）：
  // v1.637 收官声明「残余 saveHistory 位全为对位/补丁/剔除形状」漏网的镜像截断位两口——
  // 长按重答开局摘原回复拿窗前镜像 slice(0,-1) 整本覆写；失败气泡重试口 slice(0,indexOf)
  // 整本覆写（失败气泡从未落库，纯遗留）。微信同构：长按重答/点重试只动那一条，不动
  // 同时段另一边聊出来的话。
  // 真实链路一：重答开局窗——另一实例在长按前插话，摘除只动原回复那条，插话保留；
  // requestAi 仍传窗前镜像历史（变体 turnId/落定锚依赖镜像序），落定接账本末尾
  store.saveHistory([
    { id: "ra0", role: "user", content: "重答问话", ts: Date.now() },
    { id: "ra1", role: "ai", content: "重答旧回", ts: Date.now() }
  ]);
  const v641a = openPage();
  store.saveHistory(store.loadHistory().concat({ id: "ra2", role: "user", content: "重答窗口另一实例插话", ts: Date.now() })); // v641a 镜像不见
  actionSheetChoice = 3;
  v641a.onAiMsgLongPress({ currentTarget: { dataset: { id: v641a.data.renderList.at(-1).msg.id } } });
  await settle();
  const raStream = streams.at(-1);
  assert.deepEqual(store.loadHistory().map((m) => m.content), ["重答问话", "重答窗口另一实例插话"], "重答开局对位摘除：原回复出账，另一实例插话不被窗前镜像整本覆写冲掉");
  assert.equal(raStream.ingredients.messages.length, 1, "重答上下文仍传窗前镜像历史（不含另一实例插话，turnId/落定锚语义不变）");
  assert.equal(raStream.ingredients.messages.at(-1).content, "重答问话", "同一轮重答不重发他的问题（单实例口径原样）");
  raStream.onFinish("重答新回");
  await settle();
  assert.deepEqual(store.loadHistory().map((m) => m.content), ["重答问话", "重答窗口另一实例插话", "重答新回"], "落定对位接账本末尾：插话保留在新回之前");
  assert.equal(v641a.data.renderList.at(-1).msg.content, "重答新回", "页面重装=镜像+新回（插话下轮 onShow 上屏，镜像序承载变体/锚语义）");
  v641a.onUnload();
  // 真实链路二：重答找不到放弃——窗里账已清，开局不硬写（账本保持空），落定整轮重入账
  store.saveHistory([
    { id: "rb0", role: "user", content: "弃答问话", ts: Date.now() },
    { id: "rb1", role: "ai", content: "弃答旧回", ts: Date.now() }
  ]);
  const v641b = openPage();
  store.saveHistory([]); // 镜像窗里另一实例清空：账本域裸改不发清空事件（clearHistory 会经订阅链把在线页 renderList 一并清掉，双实例栈另一实例清的是自家页面态），v1.633 清空口径
  actionSheetChoice = 3;
  v641b.onAiMsgLongPress({ currentTarget: { dataset: { id: v641b.data.renderList.at(-1).msg.id } } });
  await settle();
  const rbStream = streams.at(-1);
  assert.deepEqual(store.loadHistory(), [], "原回复不在账：开局放弃落账不硬写（v1.636 找不到不硬写口径）");
  rbStream.onFinish("弃答新回");
  await settle();
  assert.deepEqual(store.loadHistory().map((m) => m.content), ["弃答问话", "弃答新回"], "落定对位锚没了：本轮重入账不静默蒸发（v1.633 清空口径）");
  v641b.onUnload();
  actionSheetChoice = 0;
  // 真实链路三：失败气泡重试口——改传当下账本后不再整本覆写，另一实例插话即见即入
  store.saveHistory([
    { id: "rc0", role: "user", content: "旧底账", ts: Date.now() },
    { id: "rc1", role: "ai", content: "旧底回", ts: Date.now() }
  ]);
  const v641c = openPage();
  sendText(v641c, "再问一次就断");
  await settle();
  streams.at(-1).onError("已取消", "");
  const rcFailed = v641c.data.renderList.at(-1).msg;
  assert.equal(rcFailed.failed, true, "主动停止先落失败气泡");
  store.saveHistory(store.loadHistory().concat({ id: "rc2", role: "user", content: "重试窗口另一实例插话", ts: Date.now() }));
  v641c.onBubbleTap({ currentTarget: { dataset: { id: rcFailed.id } } });
  await settle();
  const rcRetry = streams.at(-1);
  assert.ok(store.loadHistory().some((m) => m.content === "重试窗口另一实例插话"), "重试口不再整本覆写：另一实例插话不被 slice(0,indexOf) 冲掉");
  assert.ok(rcRetry.ingredients.messages.some((m) => m.content === "重试窗口另一实例插话"), "重试上下文改传当下账本：插话即见即入（v1.633 发送口口径）");
  rcRetry.onFinish("重试新回");
  await settle();
  assert.deepEqual(store.loadHistory().map((m) => m.content).slice(-3), ["再问一次就断", "重试窗口另一实例插话", "重试新回"], "重试落定接账本末尾");
  assert.equal(v641c.data.renderList.at(-1).msg.content, "重试新回", "页面态由账本换装重装");
  assert.ok(!v641c.data.renderList.some((r) => r.msg && r.msg.failed), "重试成功后失败气泡消失（本轮已成功）");
  v641c.onUnload();

  // 对位 helper 三态直接单元验（清空重入账/续写原位替换保尾巴/轮内先入账去重/无锚兜底）
  const al2 = openPage();
  store.saveHistory([]);
  const al2Cleared = al2.alignLedgerSave(
    [{ id: "a1", role: "user", content: "锚话", ts: 100 }, { id: "a2", role: "ai", content: "锚回", ts: 200 }],
    0, false
  );
  assert.deepEqual(al2Cleared.map((m) => m.content), ["锚话", "锚回"], "锚被清空：整轮重新入账不蒸发");
  store.saveHistory([
    { id: "b1", role: "user", content: "问", ts: 100 },
    { id: "b2", role: "ai", content: "原文", ts: 200 },
    { id: "b3", role: "ai", content: "她后来的话", ts: 300 }
  ]);
  const al2Merged = al2.alignLedgerSave([{ id: "x", role: "ai", content: "原文+续写", ts: 200 }], 0, true);
  assert.deepEqual(al2Merged.map((m) => m.content), ["问", "原文+续写", "她后来的话"], "续写原位替换（气泡还是那条），另一实例后续条目保留");
  store.saveHistory([
    { id: "c1", role: "user", content: "甩骰子", ts: 100 },
    { id: "c2", role: "ai", content: "她甩回来的骰子", ts: 200 }
  ]);
  const al2Dup = al2.alignLedgerSave([
    { id: "c1", role: "user", content: "甩骰子", ts: 100 },
    { id: "zz", role: "ai", content: "她甩回来的骰子", ts: 200 }, // 内存副本 id 重编（账本条目无稳定 id），role/content/ts 三元对位仍认回
    { id: "c3", role: "ai", content: "落定回复", ts: 300 }
  ], 0, false);
  assert.deepEqual(al2Dup.map((m) => m.content), ["甩骰子", "她甩回来的骰子", "落定回复"], "轮内已先入账的自发戏码去重不双卡");
  const al2Same = [{ id: "k", role: "user", content: "兜底", ts: 1 }];
  assert.equal(al2.alignLedgerSave(al2Same, -1, false), al2Same, "无锚（不可达路径兜底）退回裸存原样");
  al2.onUnload();

  // v1.634.0 先入账族对位落账（账本回同步同族第九钉·写账侧第二员）：v1.633 修的是 finish
  // 口，回复轮里更早的覆写位同病——未接听双口是 30s 振铃超时定时器（收起页照常后台落灰
  // 字）、照片描述口识图两个 await 后落账；窗口里另一实例改账，裸存旧镜像整本覆写=另一实
  // 例条目蒸发。微信同构：两边同时聊，谁的消息都不凭空消失。
  store.saveHistory([{ id: "p0", role: "user", content: "旧底账", ts: 1 }, { id: "p1", role: "ai", content: "旧底回", ts: 2 }]);
  // 真实链路一：未接听口对位——振铃 30s 超时到点（后台落灰字），窗口里另一实例已先落账
  const cm = openPage();
  store.saveHistory(store.loadHistory().concat({ id: "cx1", role: "user", content: "振铃窗口另一实例插话", ts: Date.now() }));
  cm.callinMiss();
  await settle();
  const cmLedger = store.loadHistory();
  assert.ok(cmLedger.some((m) => m.content === "振铃窗口另一实例插话"), "未接听口对位：另一实例插话不被旧镜像整本覆写蒸发");
  assert.equal(cmLedger[cmLedger.length - 1].content.indexOf("未接听"), 0, "未接听灰字接到账本末尾");
  assert.ok(cm.messages.some((m) => m.content === "振铃窗口另一实例插话"), "对位结果同步进镜像（另一实例条目即见即入）");
  cm.onUnload();
  // 真实链路二：照片描述口对位——识图 await 窗口里另一实例先落账，描述按 imgPath 稳定
  // 身份原位补丁，其余条目原样保留不重排
  store.saveHistory([
    { id: "dp0", role: "user", content: "", imgPath: "/test/aigf_chat/dp.jpg", ts: 1 },
    { id: "dp1", role: "ai", content: "真好看", ts: 2 }
  ]);
  const dp = openPage();
  store.saveHistory(store.loadHistory().concat({ id: "dx1", role: "user", content: "识图窗口另一实例插话", ts: 3 }));
  await dp.describeLatestPhoto();
  await settle();
  const dpLedger = store.loadHistory();
  assert.equal(dpLedger.length, 3, "描述口对位：另一实例插话不被旧镜像整本覆写蒸发");
  assert.equal(dpLedger.find((m) => m.imgPath).content, "窗台上的猫", "描述按 imgPath 原位补丁进账");
  assert.equal(dpLedger[2].content, "识图窗口另一实例插话", "窗口里另一实例条目原样保留（补丁不重排）");
  // 账里找不到（识图窗口里被清空/被删）：放弃本口落账，不把描述硬写回不存在的条目
  store.saveHistory([{ id: "dp2", role: "ai", content: "别的", ts: 9 }]);
  await dp.describeLatestPhoto();
  await settle();
  assert.deepEqual(store.loadHistory().map((m) => m.content), ["别的"], "照片已不在账：放弃本口落账");
  dp.onUnload();

  // v1.635.0 用户窗口对位落账（账本回同步同族第十钉·写账侧第三员）：窗口这次不是 await 也
  // 不止定时器，是「用户停在某界面上」——半屏改稿面板、删除确认弹窗、语音合成窗。窗口里另一
  // 实例（收起悬浮双实例栈）改账，裸存旧镜像整本覆写=另一实例条目蒸发。微信同构：改稿/删除
  // 是本条自己的事，不动同时段另一边的话。
  store.saveHistory([{ id: "ed0", role: "user", content: "原文", ts: 1 }, { id: "ed1", role: "ai", content: "改稿回", ts: 2 }]);
  // 真实链路一：改稿口——改稿窗口里另一实例先落账，新文案按改前三元原位补丁进账
  const ed = openPage();
  store.saveHistory(store.loadHistory().concat({ id: "ex1", role: "user", content: "改稿窗口另一实例插话", ts: 3 }));
  const edMsg = ed.messages.find((m) => m.content === "原文");
  ed.setData({ editId: edMsg.id, editDraft: "改后文案" });
  ed.saveEdit();
  let edLedger = store.loadHistory();
  assert.equal(edLedger.length, 3, "改稿口对位：另一实例插话不被旧镜像整本覆写蒸发");
  assert.equal(edLedger.find((m) => m.content === "改后文案").role, "user", "新文案按改前三元原位补丁进账");
  assert.ok(edLedger.find((m) => m.content === "改稿窗口另一实例插话"), "窗口里另一实例条目原样保留（补丁不重排）");
  // 账里找不到（面板开着时被清空/被删）：静默取消不落库，不把改稿硬写回不存在的条目
  store.saveHistory([{ id: "ed2", role: "ai", content: "别的", ts: 9 }]);
  ed.setData({ editId: edMsg.id, editDraft: "再改一版" });
  ed.saveEdit();
  assert.deepEqual(store.loadHistory().map((m) => m.content), ["别的"], "消息已不在账：改稿静默取消");
  ed.onUnload();
  // 真实链路二：删除三口——单删（他消息/她回复）原位剔除+批删逐条剔除，确认窗里另一实例
  // 先落账全保留；弹窗里被清空不落账不硬写回（showModal 桩恒确认）
  store.saveHistory([
    { id: "dm0", role: "user", content: "删我A", ts: 1 },
    { id: "dm1", role: "ai", content: "删我B", ts: 2 },
    { id: "dm2", role: "ai", content: "留着", ts: 3 }
  ]);
  const dm = openPage();
  store.saveHistory(store.loadHistory().concat({ id: "dx2", role: "user", content: "删除窗口另一实例插话", ts: 4 }));
  dm.delUserMsg(dm.messages.find((m) => m.content === "删我A"));
  await settle();
  let dmLedger = store.loadHistory();
  assert.deepEqual(dmLedger.map((m) => m.content), ["删我B", "留着", "删除窗口另一实例插话"], "单删口对位：删的那条原位移除，另一实例插话保留");
  dm.delReply(dm.messages.find((m) => m.content === "删我B"));
  await settle();
  dmLedger = store.loadHistory();
  assert.deepEqual(dmLedger.map((m) => m.content), ["留着", "删除窗口另一实例插话"], "删她回复口同口径（三元原位剔除不覆写）");
  dm.setData({ multiOpen: true, selCount: 1 });
  dm.messages.find((m) => m.content === "留着").selected = true;
  dm.multiDelete();
  await settle();
  assert.deepEqual(store.loadHistory().map((m) => m.content), ["删除窗口另一实例插话"], "批删口对位：勾选条原位剔除，账里仅存的另一实例插话保留（旧裸存=镜像整本覆写插话蒸发）");
  store.saveHistory([{ id: "dm3", role: "ai", content: "清空后新账", ts: 9 }]);
  const dm2 = openPage();
  store.saveHistory([]); // 弹窗开着时账被清空
  dm2.messages.find((m) => m.content === "清空后新账").selected = true;
  dm2.setData({ multiOpen: true, selCount: 1 });
  dm2.multiDelete();
  await settle();
  assert.deepEqual(store.loadHistory(), [], "弹窗里被清空：批删一条都没找到不落账不硬写回");
  dm2.onUnload();
  dm.onUnload();
  // 真实链路三：语音条口——合成+写盘 await 窗口里另一实例先落账，语音三件套按三元原位补丁
  store.saveHistory([{ id: "ms0", role: "user", content: "语音底", ts: 1 }, { id: "ms1", role: "ai", content: "语音回", ts: 2 }]);
  const ms = openPage();
  store.saveHistory(store.loadHistory().concat({ id: "mx1", role: "user", content: "合成窗口另一实例插话", ts: 3 }));
  files.writeFile = ({ success }) => success();
  const tts2 = require("../miniprogram/utils/tts");
  const realTts2 = tts2.synthesize;
  tts2.synthesize = async () => ({ buf: new Uint8Array([1, 2, 3]), status: 200 }); // v1.679.0 合成契约 { buf, status }
  const msPath = await ms.maybeSpeak(ms.messages.find((m) => m.content === "语音回"), "语音回", true);
  await settle();
  assert.ok(msPath, "语音条合成落盘返回路径");
  const msLedger = store.loadHistory();
  assert.equal(msLedger.length, 3, "语音条口对位：另一实例插话不被旧镜像整本覆写蒸发");
  assert.ok(msLedger.find((m) => m.content === "语音回").voicePath, "语音三件套按三元原位补丁进账");
  assert.ok(msLedger.find((m) => m.content === "合成窗口另一实例插话"), "窗口里另一实例条目原样保留");
  // 账里找不到（合成窗口里被清空）：放弃本口落账，气泡语音条仍在
  store.saveHistory([{ id: "ms2", role: "ai", content: "别的", ts: 9 }]);
  const msPath2 = await ms.maybeSpeak(ms.messages.find((m) => m.content === "语音回"), "语音回", true);
  assert.ok(msPath2, "放弃落账不影响返回路径（气泡语音条仍在）");
  assert.deepEqual(store.loadHistory().map((m) => m.content), ["别的"], "消息已不在账：放弃本口落账");
  tts2.synthesize = realTts2;
  delete files.writeFile;
  ms.onUnload();

  // v1.636.0 原地改态五口对位落账（账本回同步同族第十一钉·写账侧第四员）：五口是同步口，
  // 口内没有 await/定时器，但镜像有龄——另一实例（收起悬浮双实例栈）的后台落账链（未接听
  // 30s 灰字/流式 finish）落在本页上次对账之后，前台一直开着 v1.624 读侧门不触发，裸存
  // this.messages 整本覆写=别家条目静默蒸发（重启也救不回）。微信同构：贴回应/撤回/切变体/
  // 点开语音是本条自己的事，不动同时段另一边聊出来的话。
  // 真实链路一：贴回应/撤回应/已听三口（content 不变，三元直配原位补丁）
  store.saveHistory([
    { id: "ra0", role: "user", content: "回应底", ts: 1 },
    { id: "ra1", role: "ai", content: "回应回", voicePath: "/test/aigf_voice/a.mp3", ts: 2 }
  ]);
  const r641a = openPage();
  store.saveHistory(store.loadHistory().concat({ id: "rax1", role: "user", content: "回应窗口另一实例插话", ts: 3 }));
  const raMsg = r641a.messages.find((m) => m.content === "回应回");
  r641a.setData({ reactTargetId: raMsg.id });
  r641a.onReactTap({ currentTarget: { dataset: { emoji: "❤️" } } });
  await settle();
  let raLedger = store.loadHistory();
  assert.equal(raLedger.length, 3, "贴回应口对位：另一实例插话不被旧镜像整本覆写蒸发");
  assert.equal(raLedger.find((m) => m.content === "回应回").reaction, "❤️", "reaction 按三元原位补丁进账");
  r641a.setData({ reactTargetId: raMsg.id }); // 面板每点一次即收（closeSheet 清 reactTargetId），重开再点才是同款取消
  r641a.onReactTap({ currentTarget: { dataset: { emoji: "❤️" } } });
  await settle();
  assert.equal(store.loadHistory().find((m) => m.content === "回应回").reaction, "", "再点同款=取消（toggle 同走对位补丁）");
  r641a.setData({ reactTargetId: raMsg.id });
  r641a.onReactTap({ currentTarget: { dataset: { emoji: "❤️" } } });
  await settle();
  r641a.onReactRemove({ currentTarget: { dataset: { id: raMsg.id } } });
  await settle();
  assert.equal(store.loadHistory().find((m) => m.content === "回应回").reaction, "", "撤回应同口径（三元原位补丁回空）");
  r641a.audio = { onEnded() {}, onError() {}, onTimeUpdate() {}, pause() {}, stop() {}, play() {}, destroy() {}, src: "", playbackRate: 1, duration: 100, currentTime: 10 };
  r641a.data.messages = r641a.messages; // harness 未种子化渲染 data（openPage 裸对象），已听口的 messages[vi] 定位用；x.msg 门对裸条目返 -1 跳过渲染 setData
  r641a.playVoiceOf(r641a.messages.find((m) => m.content === "回应回"));
  await settle();
  raLedger = store.loadHistory();
  assert.equal(raLedger.length, 3, "已听口对位：另一实例插话不被旧镜像整本覆写蒸发");
  assert.equal(raLedger.find((m) => m.content === "回应回").played, true, "played 按三元原位补丁进账");
  assert.ok(raLedger.find((m) => m.content === "回应窗口另一实例插话"), "窗口里另一实例条目原样保留（补丁不重排）");
  // 账里找不到（被清空）：放弃本口落账，回应只挂页面
  store.saveHistory([{ id: "ra2", role: "ai", content: "别的", ts: 9 }]);
  r641a.setData({ reactTargetId: r641a.messages.find((m) => m.content === "回应底").id });
  r641a.onReactTap({ currentTarget: { dataset: { emoji: "👍" } } });
  await settle();
  assert.deepEqual(store.loadHistory().map((m) => m.content), ["别的"], "消息已不在账：贴回应放弃本口落账");
  // 真实链路二：撤回口（content 本身改写，改前三元快照+撤回字段组原位补丁）
  const rqNow = Date.now();
  store.saveHistory([
    { id: "rq0", role: "user", content: "撤回底", quote: "引用句", ts: rqNow },
    { id: "rq1", role: "user", content: "", imgPath: "/test/aigf_chat/rq.jpg", ts: rqNow + 1 },
    { id: "rq9", role: "user", content: "撤回丙", ts: rqNow + 2 }
  ]);
  const rq = openPage();
  store.saveHistory(store.loadHistory().concat({ id: "rqx1", role: "user", content: "撤回窗口另一实例插话", ts: rqNow + 3 }));
  rq.recallMsg(rq.messages.find((m) => m.content === "撤回底"));
  await settle();
  let rqLedger = store.loadHistory();
  assert.equal(rqLedger.length, 4, "撤回口对位：另一实例插话不被旧镜像整本覆写蒸发");
  const rqRecalled = rqLedger.find((m) => m.recalled);
  assert.equal(rqRecalled.content, "你撤回了一条消息", "撤回灰字按改前三元原位补丁进账");
  assert.equal(rqRecalled.editBack, "撤回底", "editBack 原文另存随补丁进账");
  assert.equal(rqRecalled.quote, "", "quote 随撤回字段组清空");
  assert.ok(rqLedger.find((m) => m.content === "撤回窗口另一实例插话"), "窗口里另一实例条目原样保留");
  rq.recallMsg(rq.messages.find((m) => m.imgPath));
  await settle();
  const rqImg = store.loadHistory().find((m) => m.ts === rqNow + 1);
  assert.equal(rqImg.content, "你撤回了一条消息", "图消息撤回同口径（改前三元含空 content）");
  assert.equal(rqImg.imgPath, "", "imgPath 随撤回字段组清空");
  assert.ok(store.loadHistory().find((m) => m.content === "撤回窗口另一实例插话"), "图消息撤回后插话仍保留");
  // 账里找不到（停留窗口里被清空）：放弃本口落账，不把旧镜像硬写回
  store.saveHistory([{ id: "rq2", role: "ai", content: "别的", ts: 9 }]);
  rq.recallMsg(rq.messages.find((m) => m.content === "撤回丙"));
  await settle();
  assert.deepEqual(store.loadHistory().map((m) => m.content), ["别的"], "消息已不在账：撤回放弃本口落账");
  rq.onUnload();
  r641a.onUnload();
  // 真实链路三：变体切换口（content 替换成切中变体，切换前三元快照+content/variantIndex 补丁）
  store.saveHistory([
    { id: "vw0", role: "user", content: "变体底", ts: 1 },
    { id: "vw1", role: "ai", content: "变体一", variants: ["变体一", "变体二", "变体三"], variantIndex: 0, ts: 2 }
  ]);
  const vw = openPage();
  store.saveHistory(store.loadHistory().concat({ id: "vwx1", role: "user", content: "变体窗口另一实例插话", ts: 3 }));
  const vwMsg = vw.messages.find((m) => m.variants);
  vw.onVariantSwipe({ currentTarget: { dataset: { id: vwMsg.id, dir: 1 } } });
  await settle();
  let vwLedger = store.loadHistory();
  assert.equal(vwLedger.length, 3, "变体口对位：另一实例插话不被旧镜像整本覆写蒸发");
  const vwSwiped = vwLedger.find((m) => m.variants);
  assert.equal(vwSwiped.content, "变体二", "切中变体按切换前三元原位补丁进账");
  assert.equal(vwSwiped.variantIndex, 1, "variantIndex 随补丁进账");
  assert.deepEqual(vwSwiped.variants, ["变体一", "变体二", "变体三"], "variants 数组不动");
  assert.ok(vwLedger.find((m) => m.content === "变体窗口另一实例插话"), "窗口里另一实例条目原样保留");
  // 账里找不到（清空）：放弃本口落账
  store.saveHistory([{ id: "vw2", role: "ai", content: "别的", ts: 9 }]);
  vw.onVariantSwipe({ currentTarget: { dataset: { id: vwMsg.id, dir: 1 } } });
  await settle();
  assert.deepEqual(store.loadHistory().map((m) => m.content), ["别的"], "消息已不在账：变体切换放弃本口落账");
  vw.onUnload();

  // v1.637.0 他侧发送口族对位落账（账本回同步同族第十二钉·写账侧第五员）：v1.633/634/635
  // 收编收尾四口/先入账十口/用户窗口五口之后，他侧发送十三口（收藏再发四口/选择回调三口/
  // 浮层四口/表情口/挂断通话交接口）仍裸存整本——persistChatPhoto 拷贝 await/选择回调/
  // 分钟级浮层/通话窗里另一实例改账，旧镜像覆写蒸发。三口实拍：表情再发（拷贝窗）/歌卡
  // （浮层窗）/挂断交接（转写窗，直调绕过 onShow 读侧门单测对位语义）。
  const sk = openPage();
  const skBefore = store.loadHistory().length;
  sendText(sk, "收藏前的话");
  await settle();
  streams.at(-1).onFinish("好的");
  await settle();
  await settle();
  sk.toggleSticker();
  sk.addSticker(); // 默认文件 mock 拷贴纸进独立目录（v1.191 同款链）
  await settle();
  await settle();
  const skStickers = store.loadStickers();
  assert.equal(skStickers.length, 1);
  store.saveHistory(store.loadHistory().concat({ id: "skx1", role: "user", content: "表情窗口另一实例插话", ts: 9 })); // 拷贝窗里另一实例落账，页面镜像不含
  sk.sendSticker({ currentTarget: { dataset: { path: skStickers[0] } } });
  await settle(); // persistChatPhoto 拷贝 await 后才组消息落账
  await settle();
  const skLedger = store.loadHistory();
  assert.ok(skLedger.find((m) => m.content === "表情窗口另一实例插话"), "表情拷贝窗口里另一实例条目不被旧镜像覆写蒸发");
  const skMsg = skLedger.filter((m) => m.role === "user" && m.sticker).at(-1);
  assert.equal(skMsg.content, "[表情]", "表情卡照常入账");
  assert.equal(skLedger.at(-1).content, "[表情]", "表情卡接账本末尾（锚=新表情卡）");
  streams.at(-1).onFinish("哈哈");
  await settle();
  await settle();
  assert.equal(sk.data.streaming, false);
  sk.onUnload();
  store.saveHistory(store.loadHistory().slice(0, skBefore)); // 账本裁回原长
  await settle();

  // 歌卡浮层口（⊕→音乐歌单浮层，v1.459.0）：浮层里另一实例改账，落账对位不蒸发
  const ps = openPage();
  const psBefore = store.loadHistory().length;
  sendText(ps, "点歌前的话");
  await settle();
  streams.at(-1).onFinish("嗯");
  await settle();
  await settle();
  ps.onPlusMusic();
  assert.equal(ps.data.musicPickOpen, true);
  store.saveHistory(store.loadHistory().concat({ id: "psx1", role: "user", content: "点歌窗口另一实例插话", ts: 9 }));
  ps.pickSong({ currentTarget: { dataset: { index: 0 } } });
  assert.equal(ps.data.musicPickOpen, false, "点歌即收浮层");
  await settle();
  const psLedger = store.loadHistory();
  assert.ok(psLedger.find((m) => m.content === "点歌窗口另一实例插话"), "浮层窗里另一实例条目不被旧镜像覆写蒸发");
  const psCard = psLedger.find((m) => m.song);
  assert.ok(psCard && psCard.content.indexOf("[歌曲]") === 0, "歌卡照常入账");
  assert.equal(psLedger.at(-1).song.title, psCard.song.title, "歌卡接账本末尾");
  streams.at(-1).onFinish("好听");
  await settle();
  await settle();
  ps.onUnload();
  store.saveHistory(store.loadHistory().slice(0, psBefore)); // 账本裁回原长
  await settle();

  // 挂断通话交接口（通话窗最长，v1.512.0 收起悬浮栈通话中聊天页可用）：转写多条+灰字是
  // 多条新内容，锚必须取首条新内容——锚取灰字时 hit<0 路径只回灰字，原话块整段从账本掉出
  //（v1.601.0 落库语义反被对位破坏）。直调绕过 onShow 读侧门（门先刷新镜像则对位恒零触发），
  // 单测旧镜像+对位语义：转写块全进账、另一实例条目保留、消费即清。
  const ct = openPage();
  const ctBefore = store.loadHistory().length;
  sendText(ct, "挂断前的话");
  await settle();
  streams.at(-1).onFinish("嗯");
  await settle();
  await settle();
  store.saveHistory(store.loadHistory().concat({ id: "ctx1", role: "user", content: "通话窗另一实例插话", ts: 9 }));
  wx.setStorageSync("callTranscript", {
    messages: [
      { role: "user", content: "通话里说的一", ts: 10 },
      { role: "ai", content: "通话里回的二", ts: 11 }
    ],
    duration: "00:08",
    video: false
  });
  ct.consumeCallTranscript();
  await settle();
  const ctLedger = store.loadHistory();
  assert.ok(ctLedger.find((m) => m.content === "通话窗另一实例插话"), "转写窗里另一实例条目不被旧镜像覆写蒸发");
  assert.ok(ctLedger.find((m) => m.content === "通话里说的一"), "转写原话一进账（锚=首条新内容）");
  assert.ok(ctLedger.find((m) => m.content === "通话里回的二"), "转写原话二进账");
  assert.ok(ctLedger.at(-1).content.indexOf("通话时长 00:08") >= 0, "通话时长灰字收尾");
  ct.onShow(); // 消费即清（键已 take），二次不重复落账
  await settle();
  assert.equal(store.loadHistory().length, ctLedger.length, "交接键消费即清不重复落账");
  ct.onUnload();
  store.saveHistory(store.loadHistory().slice(0, ctBefore)); // 账本裁回原长
  await settle();

  // 流式守卫：流式中她的回复还没落库，内存是唯一最新——重读会抹掉流式气泡，onShow 跳过同步
  const a2 = openPage();
  sendText(a2, "流式中的话");
  await settle();
  const a2Stream = streams.at(-1);
  a2Stream.onDelta("嗯", "嗯");
  for (const tick of [...timers]) { timers.delete(tick); tick(); } // 冲洗流式节流，分片上气泡
  assert.equal(a2.messages.at(-1).content, "嗯");
  store.saveHistory(a2.messages.slice(0, 1).concat([{ role: "user", content: "另一实例的话一" }, { role: "user", content: "另一实例的话二" }])); // 模拟压顶实例落账，账本与内存错位（3≠2）
  a2.onShow(); // streaming=true：不同步
  assert.equal(a2.messages.at(-1).content, "嗯", "流式中气泡不被 store 覆写");
  a2Stream.onFinish("流式中的回复");
  await settle();
  await settle();
  a2.onUnload(); // 同上：真实 interval 收场，顺带把 a2 内存（此刻=账本）落库覆盖合成残留

  const pending = [];
  flow.buildPayload = () => new Promise((resolve) => { pending.push(resolve); });
  sendText(other, "请求组装中");
  other.onSendTap();
  const stopped = other.data.renderList.at(-1).msg;
  assert.equal(stopped.failed, true);
  other.onBubbleTap({ currentTarget: { dataset: { id: stopped.id } } }); // v1.235 统一双击入口，单击仍走重试
  const before = streams.length;
  pending[0]([]);
  await settle();
  assert.equal(streams.length, before, "重试后旧请求不应启动");
  assert.equal(other.data.streaming, true);
  other.onUnload();
  pending[1]([]);
  await settle();
  assert.equal(streams.length, before);
  assert.equal(timers.size, 0);
  // v1.627.0 来电振铃隐没页不起铃+回页复活（无主之声家族第五员+切走收声闭环）：弹条
  // 落定瞬间页面可能已隐没（流式窗口切设置/接听/息屏，双实例栈里 runChatFx 在沉底实例
  // 落定），循环铃声+规律短振从别的页面无主冒出——startCallinRing 隐没守卫只跳铃震
  // 不跳超时（浮条/30s 耐心照走，错过仍落「未接听」灰字）；另一头振铃中切走（v1.596
  // 只收声不收等待）或隐没中弹条，回页横幅挂着但铃声死了——她还在等他不知道，onShow
  // 复活块重起铃震+重挂超时（微信来电切走再回来电话还振铃着）；浮条已收（接听/拒接/
  // 超时三收口）回页零触发。纯生命周期用例：直接操纵 _hidden 与浮条 data，零流式。
  const hushPage = openPage();
  const hushBefore = store.loadHistory().length;
  hushPage._hidden = true; // 模拟弹条落定瞬间页面已隐没（切设置/接听/息屏/双实例沉底）
  hushPage.setData({ callin: { open: true, opener: "喂？", note: "她主动打来了语音电话", mode: "voice" } });
  hushPage.startCallinRing();
  assert.ok(!hushPage._ringAudio, "隐没页弹铃不起铃声（无主之声家族守卫）");
  assert.ok(hushPage._ringMissTimer, "隐没页 30s 耐心超时照挂（错过仍落未接听，等待真实在跑）");
  hushPage.stopCallinRing(); // 段间收口防计时器泄漏
  hushPage._hidden = false; // 回页：浮条还在=她还在等，横幅挂着但铃声死了
  hushPage.setData({ callin: { open: true, opener: "喂？", note: "她主动打来了语音电话", mode: "voice" } });
  hushPage.onShow();
  assert.ok(hushPage._ringAudio, "回页浮条还在振铃复活（原链重起铃震+重挂超时）");
  hushPage.stopCallinRing();
  hushPage.setData({ callin: { open: false, opener: "", note: "", mode: "voice" } }); // 接听/拒接/超时已收浮条
  hushPage._ringAudio = null;
  hushPage.onShow();
  assert.ok(!hushPage._ringAudio, "浮条已收回页零触发（不空转不起铃）");
  assert.equal(store.loadHistory().length, hushBefore, "纯生命周期用例账本零污染");
  hushPage.onUnload();
  store.saveHistory(store.loadHistory().slice(0, hushBefore)); // 收场裁账同族口径
  await settle();

  // v1.657.0 裸链接识别（微信聊天 URL 变蓝可点 同构收窄）：buildChatView 切段挂 segs，
  // URL query（?b=1）整段归链接不算句末标点；零链接文本不挂 segs 走原插值零回归面；
  // tap 复制即完整反馈（个人小程序不能开外链 web-view，同 v1.416.0 链接卡豁免口径，
  // catchtap 不冒泡不触发回应浮条——静态钉 ck.link-wire 已断）
  const linkBase = store.loadHistory();
  store.saveHistory(linkBase.concat([
    { id: "lnk1", role: "user", content: "看这个 https://example.com/a?b=1 挺好", ts: Date.now() },
    { id: "lnk2", role: "user", content: "没有链接的普通话", ts: Date.now() },
    { id: "lnk3", role: "user", content: "官网 WWW.EXAMPLE.COM 上大写", ts: Date.now() }
  ]));
  const lnkPage = openPage();
  const lnkRows = lnkPage.data.renderList.filter((r) => r.kind === "msg" && r.msg && /https:\/\/example\.com|没有链接|WWW\.EXAMPLE/.test(r.msg.content)); // onLoad 重排 id（m1/m2…）按内容定位
  assert.ok(Array.isArray(lnkRows[0].msg.segs) && lnkRows[0].msg.segs.length === 3 && lnkRows[0].msg.segs[1].link === true && lnkRows[0].msg.segs[1].t === "https://example.com/a?b=1", "气泡挂 segs，URL query 整段归链接");
  const lnkUpper = lnkRows.filter((r) => r.msg.content.indexOf("WWW.EXAMPLE") >= 0)[0];
  assert.ok(lnkUpper && lnkUpper.msg.segs && lnkUpper.msg.segs.length === 3 && lnkUpper.msg.segs[1].link === true && lnkUpper.msg.segs[1].t === "WWW.EXAMPLE.COM", "大写 URL 也挂 segs 成链（v1.658.0 大小写不敏感）");
  assert.equal(lnkRows[1].msg.segs, undefined, "零链接文本不挂 segs 走原插值");
  const realClip = clip;
  clip = "";
  lnkPage.onTextLinkTap({ currentTarget: { dataset: { url: "https://example.com/a?b=1" } } });
  assert.equal(clip, "https://example.com/a?b=1", "点链接复制（tap 即完整反馈）");
  clip = realClip;
  lnkPage.onUnload();
  store.saveHistory(linkBase); // 还原前序账，不把用例种子留给后序用例

  // v1.685.0 相册批发部分失败诚实点名（v1.684 相册收藏同族收口）：选 3 张 2 张拷贝失败时
  // 旧码 1 条照发 2 张无声蒸发——用户不知道少的 2 张死在哪（典型：存储配额满），此后每批发
  // 照都少。混合成功补点名「2 张没存下来，其余已发出」；全失败仍走「没存下来」红字零落账
  const photoToast = global.wx.showToast;
  const sendToasts = [];
  global.wx.showToast = ({ title }) => { sendToasts.push(title); };
  const realChoose = global.wx.chooseMedia;
  const realCopy = files.copyFile;
  const baseImg = store.loadHistory().filter((m) => m.role === "user" && m.imgPath && m.content === "").length;
  store.saveExitPending(null); // 前序用例 requestAi 开局即挂的挂账清掉，防本页 onShow 补回轮占流（streaming true 挡 sendPhoto）

  global.wx.chooseMedia = ({ success }) => success({ tempFiles: [
    { tempFilePath: "/tmp/p1", fileType: "image" },
    { tempFilePath: "/tmp/p2", fileType: "image" },
    { tempFilePath: "/tmp/p3", fileType: "image" }
  ] });
  files.copyFile = ({ srcPath, destPath, success, fail }) => {
    if (srcPath === "/tmp/p2" || srcPath === "/tmp/p3") return fail();
    savedFiles.add(destPath);
    success();
  };
  const sendPage = openPage();
  sendPage.sendPhoto("album");
  await settle(); await settle(); // 落库三个 await 窗（imageInfo/逐张持久化）全走完
  assert.deepEqual(sendToasts, ["2 张没存下来，其余已发出"], "✕ 部分失败没补点名");
  assert.equal(store.loadHistory().filter((m) => m.role === "user" && m.imgPath && m.content === "").length - baseImg, 1, "只有落盘成功的 1 张进账，失败 2 张不落账");
  sendPage.onUnload();

  // 全失败：零落账红字（旧口径原样，vd.send 锚同款「没存下来」）
  sendToasts.length = 0;
  files.copyFile = ({ fail }) => fail();
  global.wx.chooseMedia = ({ success }) => success({ tempFiles: [
    { tempFilePath: "/tmp/p4", fileType: "image" },
    { tempFilePath: "/tmp/p5", fileType: "image" }
  ] });
  store.saveExitPending(null); // 上一轮 sendPhoto 的 requestAi 开局即挂账清掉，防本页 onShow 补回轮占流
  const failPage = openPage();
  failPage.sendPhoto("album");
  await settle(); await settle();
  assert.deepEqual(sendToasts, ["没存下来"], "✕ 全失败红字变了");
  assert.equal(store.loadHistory().filter((m) => m.role === "user" && m.imgPath && m.content === "").length - baseImg, 1, "全失败不新增进账");
  failPage.onUnload();
  store.saveExitPending(null); // 本用例两轮 sendPhoto 的 requestAi 开局即挂账也清掉，不把挂账留给收场

  global.wx.chooseMedia = realChoose;
  files.copyFile = realCopy;
  global.wx.showToast = photoToast; // 收场撤 mock

  console.log("chat-page: pass");
}

run().catch((error) => { console.error(error); process.exit(1); }); // 必须硬退：假定时器闭包不占事件循环，exitCode 挂法会拖死 smoke 的子进程 exec
