// 语音链离线纯逻辑回归（v1.432.0）：逻辑与渲染分离——真实 asr.js / 聊天页 / 通话页
// 代码装进 mock wx 跑，按住说话→转写→上屏→她回应整链不打真机一枪。
const assert = require("node:assert/strict");
const config = require("../miniprogram/utils/config");
const flow = require("../miniprogram/utils/chatFlow");
const ai = require("../miniprogram/utils/ai");
const tts = require("../miniprogram/utils/tts");
const store = require("../miniprogram/utils/store");
const asr = require("../miniprogram/utils/asr");
const handoffs = require("../miniprogram/application/handoffs");

const storage = new Map();
const streams = [];
const timers = new Set();
const intervals = new Set();
const uploads = []; // wx.uploadFile 捕获：请求形状断言 + 用例手工回包
const toasts = [];
const loadings = [];
const starts = []; // recorder.start 参数
const authorizes = [];
const spoken = []; // TTS 念过的话
let recorderEvents = null; // 页面注册的 onStop 回调
let stops = 0;
const settle = () => new Promise((resolve) => setImmediate(resolve));

let photoDir;
const savedFiles = new Set();
const files = {
  readdir: ({ dirPath, success }) => success({ files: [...savedFiles].filter((p) => p.indexOf(dirPath + "/") === 0).map((path) => path.split("/").pop()) }),
  unlink: ({ filePath }) => savedFiles.delete(filePath),
  mkdir: ({ dirPath, complete }) => { photoDir = dirPath; complete(); }, // 同步 complete：v1.680.0 commitVoice 先建目录多一跳，异步桩把落账推到断言窗口外（ledger-page 同款）
  copyFile: ({ destPath, success }) => {
    savedFiles.add(destPath);
    success();
  },
  readFile: ({ success }) => success({ data: "cGhvdG8=" }),
  writeFile: ({ success }) => { savedFiles.add("write"); success(); }
};
global.wx = {
  env: { USER_DATA_PATH: "/test" },
  getFileSystemManager: () => files,
  getWindowInfo: () => ({ statusBarHeight: 20 }),
  getStorageSync: (key) => structuredClone(storage.get(key)),
  setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
  removeStorageSync: (key) => storage.delete(key),
  showModal: ({ success }) => success && success({ confirm: true }),
  showToast: (o) => toasts.push(o.title),
  showLoading: (o) => loadings.push(o.title),
  hideLoading() {},
  vibrateShort() {},
  navigateBack() {},
  showActionSheet: ({ success }) => success({ tapIndex: 0 }),
  setClipboardData() {},
  chooseMedia: ({ success }) => success({ tempFiles: [{ tempFilePath: "/tmp/photo" }] }),
  getImageInfo: ({ success }) => success({ type: "png" }),
  compressImage: ({ src, success }) => success({ tempFilePath: src }),
  // 录音管理器单例 mock：start/stop 记账，onStop 存回调由用例手动触发（模拟真机松手/60s 自动停）
  getRecorderManager: () => ({
    onStop(cb) { recorderEvents = cb; },
    start(opts) { starts.push(opts); },
    stop() { stops += 1; }
  }),
  // ASR 上传（utils/asr.js 唯一出口）：只捕获不回包，回包时机由用例掌握
  uploadFile(opts) { uploads.push(opts); },
  createInnerAudioContext: () => ({ src: "", play() {}, stop() {}, destroy() {}, onEnded() {}, onError() {}, onTimeUpdate() {} }),
  setInnerAudioOption() {},
  getSetting: ({ success }) => success({ authSetting: {} }),
  authorize: (o) => authorizes.push(o.scope),
  openSetting() {}
};
global.setTimeout = (tick) => { timers.add(tick); return tick; };
global.clearTimeout = (tick) => timers.delete(tick);
global.setInterval = (tick) => { intervals.add(tick); return tick; };
global.clearInterval = (tick) => intervals.delete(tick);

const REAL_SETTINGS = { apiBase: "http://127.0.0.1:8787/chat", bridgePin: "test", personaName: "小雅", siliconKey: "sk-test" };
config.loadSettings = () => ({ ...REAL_SETTINGS });
Object.assign(flow, {
  pageOpen: () => ({ mood: {} }), greetCheck: () => null, absenceSettle: () => null,
  onUserText: () => ({ mood: {} }), photoShare: () => ({ mood: {} }), pat: () => ({ mood: {}, note: "" }),
  onAiReply() {}, onPhotoDescribed() {},
  // buildPayload 产原料形 {core,softs,messages}，chatStream 收 ingredients（v1.423.0 同构）
  buildPayload: async (_, history) => ({ core: "", softs: [], messages: structuredClone(history) }),
  consolidateRound: async () => ({}),
  maybeUnsay: () => null, maybeHerpat: () => null, maybeDice: () => null, maybeCallin: () => null, maybeContact: () => null, maybeHerloc: () => null, maybeSong: () => null, maybeHerFile: () => null, maybeHerLink: () => null,
  typingLag: () => 0, typingJitter: () => ({ blink: false, quietMs: 0, onMs: 0, offMs: 0 })
});
ai.chatStream = (callbacks) => {
  // abort 语义对齐真 ai.js（v1.600.0）：已收到内容（gotAny）→ done() 走 onFinish 保留
  // 已生成部分；一个字没到才 finishError("已取消")。旧的恒 onError 假语义盖不住挂断半截链
  const stream = {
    ...callbacks, aborted: false, _full: "",
    abort() {
      this.aborted = true;
      if (this._full) { if (this.onFinish) this.onFinish(this._full); }
      else if (this.onError) this.onError("已取消", "");
    }
  };
  const origDelta = stream.onDelta;
  if (origDelta) stream.onDelta = (piece, full) => { stream._full = full; origDelta(piece, full); };
  streams.push(stream);
  return stream;
};
ai.describePhoto = async () => "窗台上的猫";
tts.synthesize = async (text) => { spoken.push(text); return { buf: null, status: 0 }; }; // 念过即记账，不落音频文件（v1.679.0 契约 { buf, status }，失败同样 null buf）

let definition;
global.Page = (page) => { definition = page; };
require("../miniprogram/pages/chat/chat");
const chatPage = definition;
require("../miniprogram/pages/call/call");
const callPage = definition;

function openPage(spec, options) {
  const page = {
    ...spec, data: structuredClone(spec.data), writes: [],
    setData(patch) {
      for (const [path, value] of Object.entries(patch)) {
        const keys = path.match(/[^.[\]]+/g);
        this.writes.push(path);
        const field = keys.pop();
        const parent = keys.reduce((obj, key) => obj[key], this.data);
        parent[field] = structuredClone(value);
      }
    }
  };
  if (page.onLoad) page.onLoad(options);
  if (page.onShow) page.onShow();
  return page;
}

function sendText(page, text) {
  page.onInput({ detail: { value: text } });
  page.onSendTap();
}

const TALK_TOUCH = { touches: [{ clientY: 400 }] };

async function run() {
  // ---- utils/asr.js：录音文件 → SiliconFlow SenseVoice → {text,status}（v1.680.0 契约），页面按 status 分流真因 ----
  let p = asr.transcribe("/tmp/v1.mp3", "sk-test");
  await settle();
  const up = uploads.at(-1);
  assert.equal(up.url, "https://api.siliconflow.cn/v1/audio/transcriptions");
  assert.equal(up.filePath, "/tmp/v1.mp3");
  assert.equal(up.name, "file");
  assert.deepEqual(up.formData, { model: "FunAudioLLM/SenseVoiceSmall" });
  assert.equal(up.header.Authorization, "Bearer sk-test");
  assert.equal(up.timeout, 20000);
  up.success({ statusCode: 200, data: JSON.stringify({ text: " 今晚吃啥 " }) });
  assert.deepEqual(await p, { text: " 今晚吃啥 ", status: 200 }, "v1.680.0 契约 {text,status}：原文透传+status 透传，trim 是页面侧职责");
  p = asr.transcribe("/tmp/v2.mp3", "sk-test");
  await settle();
  uploads.at(-1).success({ statusCode: 200, data: "<html>bad</html>" });
  assert.deepEqual(await p, { text: "", status: 200 }, "坏回包空文案但 status 透传（页面按 200 空文案走没听清）");
  p = asr.transcribe("/tmp/v3.mp3", "sk-test");
  await settle();
  uploads.at(-1).fail(new Error("offline"));
  assert.deepEqual(await p, { text: "", status: 0 }, "上传失败 status 0（页面 whyText 点名网络不通）");

  // ---- 聊天页按住说话整链 ----
  const chat = openPage(chatPage);
  chat.onTalkStart(TALK_TOUCH);
  assert.equal(chat.data.recording, true);
  assert.deepEqual(starts.at(-1), { duration: 60000, format: "mp3", sampleRate: 16000, numberOfChannels: 1 }, "60s mp3 16k 单声道同微信口径");
  chat.onTalkEnd();
  assert.equal(stops, 1);
  assert.equal(chat.data.recording, true, "松手后 recording 等 onStop 回调复位");
  recorderEvents({ tempFilePath: "/tmp/talk1.mp3", duration: 1500 });
  await settle();
  assert.equal(loadings.at(-1), "正在听…", "转写等待态可见");
  uploads.at(-1).success({ statusCode: 200, data: JSON.stringify({ text: " 你睡了吗 " }) });
  await settle();
  const voiceMsg = store.loadHistory().at(-1);
  assert.equal(voiceMsg.content, "你睡了吗", "转写文案直接作为消息内容");
  assert.ok(voiceMsg.voicePath, "录音拷进独立目录随账本");
  assert.equal(voiceMsg.voiceSec, 2, "1500ms → 2s");
  streams.at(-1).onFinish("还没呢");
  await settle();
  assert.equal(chat.data.streaming, false);

  // 转写失败：空文案 → [语音] 占位照发 + 失败可见 toast（v1.424.0 口径）
  chat.onTalkStart(TALK_TOUCH);
  chat.onTalkEnd();
  recorderEvents({ tempFilePath: "/tmp/talk2.mp3", duration: 800 });
  await settle();
  uploads.at(-1).success({ statusCode: 200, data: "not json" });
  await settle();
  assert.equal(store.loadHistory().at(-1).content, "[语音]");
  assert.ok(toasts.includes("转写没成功，她听不到内容"));
  streams.at(-1).onFinish("好");
  await settle();

  // 未配 key：不发起上传直接落 [语音]（asr 降级收口在页面侧）
  chat.settings = { ...chat.settings, siliconKey: "" };
  const upBefore = uploads.length;
  // 防同毫秒假对位：上一条转写失败的 [语音] 占位与本条 role+content 全同，alignLedgerSave
  // 的 ts+content 对位（v1.633/637 口径，账本无稳定 id）在同毫秒时把本条误判「轮内已入账」
  // 整条吞掉。真机录语音隔秒 ts 必不同，测试两条落库可同毫秒——把上一条 ts 拉开一秒恢复真机时序
  const hVoice = store.loadHistory();
  if (hVoice.length >= 2 && hVoice.at(-2).content === "[语音]") {
    hVoice.at(-2).ts -= 1000;
    store.saveHistory(hVoice);
  }
  chat.onTalkStart(TALK_TOUCH);
  chat.onTalkEnd();
  recorderEvents({ tempFilePath: "/tmp/talk3.mp3", duration: 700 });
  await settle();
  assert.equal(uploads.length, upBefore, "无 key 不上传");
  assert.equal(store.loadHistory().at(-1).content, "[语音]");
  streams.at(-1).onFinish("嗯");
  await settle();
  chat.settings = { ...chat.settings, siliconKey: "sk-test" };

  // 上滑取消区松手：录了但不发送（v1.214.0 滞回）
  const histBefore = store.loadHistory().length;
  chat.onTalkStart(TALK_TOUCH);
  chat.onTalkMove({ touches: [{ clientY: 300 }] }); // 上滑 100px 进区
  assert.equal(chat.data.talkCancel, true);
  chat.onTalkEnd();
  recorderEvents({ tempFilePath: "/tmp/talk4.mp3", duration: 900 });
  await settle();
  assert.equal(store.loadHistory().length, histBefore, "取消区松手不发送");

  // 没录上（duration 0）丢弃 + toast
  chat.onTalkStart(TALK_TOUCH);
  chat.onTalkEnd();
  recorderEvents({ tempFilePath: "/tmp/talk5.mp3", duration: 0 });
  await settle();
  assert.ok(toasts.includes("没录上，再试一次"));

  // 她在说话（streaming）时按住被拦
  sendText(chat, "在吗");
  await settle();
  assert.equal(chat.data.streaming, true);
  chat.onTalkStart(TALK_TOUCH);
  assert.equal(chat.data.recording, false, "她在说话时按住不录");
  assert.ok(toasts.includes("她在说话，稍等"));
  streams.at(-1).onFinish("嗯嗯");
  await settle();
  chat.onUnload();
  assert.equal(timers.size, 0);
  assert.equal(intervals.size, 0, "倒计时定时器全收");

  // ---- 通话页按住说话整链（v1.432.0）----
  const call = openPage(callPage);
  assert.equal(call.data.ringing, true);
  assert.equal(call.data.voiceMode, true, "默认按住说话态");
  assert.equal(call.data.voiceReady, true, "key 已配置语音就绪");
  assert.ok(authorizes.includes("scope.record"), "进页录音授权预热");
  for (const tick of [...timers]) { timers.delete(tick); tick(); } // 两秒振铃她接起
  assert.equal(call.data.ringing, false);
  assert.equal(intervals.size, 1, "通话计时钟已开");

  call.onTalkStart();
  assert.equal(call.data.recording, true);
  assert.deepEqual(starts.at(-1), { duration: 60000, format: "mp3", sampleRate: 16000, numberOfChannels: 1 });
  call.onTalkEnd();
  assert.equal(call.data.recording, false);
  assert.equal(call.data.transcribing, true, "松手即转写等待态");
  recorderEvents({ tempFilePath: "/tmp/c1.mp3" });
  await settle();
  uploads.at(-1).success({ statusCode: 200, data: JSON.stringify({ text: "晚饭吃了吗" }) });
  await settle();
  assert.equal(call.data.lines.at(-1).who, "me");
  assert.equal(call.data.lines.at(-1).text, "晚饭吃了吗");
  const turnStream = streams.at(-1);
  assert.equal(turnStream.ingredients.messages.at(-1).content, "晚饭吃了吗");
  turnStream.onFinish("刚吃完");
  await settle();
  assert.equal(call.data.lines.at(-1).who, "her");
  assert.equal(call.data.lines.at(-1).text, "刚吃完");
  assert.ok(spoken.includes("刚吃完"), "她的回复走 TTS 念出来");
  assert.equal(call.data.thinking, false);

  // 通语境叮嘱随轮带上（电话里短句口语）
  let capturedExtra = "";
  flow.buildPayload = async (s, h, r, extra) => { capturedExtra = extra || ""; return { core: "", softs: [], messages: structuredClone(h) }; };
  call.onTalkStart();
  call.onTalkEnd();
  recorderEvents({ tempFilePath: "/tmp/c1b.mp3" });
  await settle();
  uploads.at(-1).success({ statusCode: 200, data: JSON.stringify({ text: "忙啥呢" }) });
  await settle();
  assert.ok(capturedExtra.indexOf("【你们正在语音通话中】") >= 0, "通话叮嘱进 sysExtra");
  flow.buildPayload = async (_, history) => ({ core: "", softs: [], messages: structuredClone(history) });
  streams.at(-1).onFinish("刚下班");
  await settle();

  // 空文案不发送：不上屏、不发起她的一轮，提示重说
  const linesBefore = call.data.lines.length;
  const streamsBefore = streams.length;
  call.onTalkStart();
  call.onTalkEnd();
  recorderEvents({ tempFilePath: "/tmp/c2.mp3" });
  await settle();
  uploads.at(-1).success({ statusCode: 200, data: JSON.stringify({ text: "   " }) });
  await settle();
  assert.equal(call.data.lines.length, linesBefore, "空文案不上屏");
  assert.equal(streams.length, streamsBefore, "空文案不发起她的一轮");
  assert.ok(toasts.includes("没听清，再说一遍"));

  // 没录上：等待态复位 + toast
  call.onTalkStart();
  call.onTalkEnd();
  recorderEvents({});
  await settle();
  assert.equal(call.data.transcribing, false);
  assert.ok(toasts.includes("没录上，再试一次"));

  // 系统打断（touchcancel）：录音收 stop 但结果丢弃，不发起上传
  const upBefore2 = uploads.length;
  call.onTalkStart();
  call.onTalkCancel();
  assert.equal(call.data.recording, false);
  recorderEvents({ tempFilePath: "/tmp/c3.mp3" });
  await settle();
  assert.equal(uploads.length, upBefore2, "打断的录音不上传");
  assert.equal(streams.length, streamsBefore, "打断的录音不发送");

  // 60s 上限自动停：onStop 来时还按着 → 复位并正常发送
  call.onTalkStart(); // 不松手
  recorderEvents({ tempFilePath: "/tmp/c4.mp3" });
  await settle();
  assert.equal(call.data.recording, false, "自动停复位");
  uploads.at(-1).success({ statusCode: 200, data: JSON.stringify({ text: "还在吗" }) });
  await settle();
  assert.equal(call.data.lines.at(-1).text, "还在吗");
  streams.at(-1).onFinish("在呢");
  await settle();

  // 她在说话（thinking）时按住被拦
  call.onTalkStart();
  call.onTalkEnd();
  recorderEvents({ tempFilePath: "/tmp/c6.mp3" });
  await settle();
  uploads.at(-1).success({ statusCode: 200, data: JSON.stringify({ text: "忙吗" }) });
  await settle();
  assert.equal(call.data.thinking, true);
  const startsBefore = starts.length;
  call.onTalkStart();
  assert.equal(starts.length, startsBefore, "她在说话时按住不录");
  assert.ok(toasts.includes("她在说话，稍等"));
  streams.at(-1).onFinish("不忙");
  await settle();

  // 免提翻档 + 两态切换 + 键盘兜底
  call.onSpeaker();
  assert.equal(call.data.speakerOn, false);
  assert.equal(store.loadEarpiece(), true, "与设置页听筒开关同一 storage 键反相存储");
  call.toggleInputMode();
  assert.equal(call.data.voiceMode, false);
  call.onInput({ detail: { value: "打字也说" } });
  call.onSend();
  assert.equal(call.data.lines.at(-1).text, "打字也说", "键盘态打字照走一轮");
  streams.at(-1).onFinish("好");
  await settle();
  call.toggleInputMode();
  assert.equal(call.data.voiceMode, true);

  // 挂断收尾：录音中挂断 → stop + 丢弃；整段交接回聊天页
  for (const tick of [...intervals]) { intervals.delete(tick); tick(); } // 计时钟走一秒
  assert.equal(call.data.timeLabel, "00:01");
  call.onTalkStart();
  assert.equal(call.data.recording, true);
  const upBefore3 = uploads.length;
  const streamsBefore3 = streams.length;
  call.hangup(true); // silent：测试里不真 navigateBack
  assert.equal(call.data.recording, false);
  assert.equal(intervals.size, 0, "计时钟已清");
  recorderEvents({ tempFilePath: "/tmp/c5.mp3" }); // 挂断后 onStop 才到
  await settle();
  assert.equal(uploads.length, upBefore3, "挂断打断的录音不上传（destroyed/drop 双守卫）");
  assert.equal(streams.length, streamsBefore3, "挂断后不发送");
  const handed = storage.get("callTranscript");
  assert.ok(handed, "通话整段交接");
  assert.equal(handed.messages.at(-1).role, "ai");
  assert.equal(handed.messages.at(-1).content, "好", "最后一轮（键盘态打字）入交接");
  assert.ok(handed.messages.some((m) => m.role === "user" && m.content === "还在吗"), "语音转写的话也在交接里");
  assert.equal(handed.duration, "00:01");

  // 挂断打断她在说的话（v1.600.0）：流式半截时挂断，ai 层 abort 在已收到内容时走 done()
  // 同步兑现 hangup 注释承诺的「账里是她已出口的话」——半截补进 transcript 再交接，
  // 不随 destroyed 守卫蒸发（守卫原本只护 UI，顺带把账也吞了）
  const call4 = openPage(callPage);
  for (const tick of [...timers]) { timers.delete(tick); tick(); } // 接起
  call4.toggleInputMode();
  call4.onInput({ detail: { value: "说到一半我挂了啊" } });
  call4.onSend();
  await settle();
  const midStream = streams.at(-1);
  midStream.onDelta("我", "我");
  midStream.onDelta("正想说", "我正想说");
  call4.hangup(true); // 流式半截挂断
  await settle();
  const handed4 = storage.get("callTranscript");
  assert.equal(handed4.messages.at(-1).role, "ai");
  assert.equal(handed4.messages.at(-1).content, "我正想说", "半截回复入交接（abort 保留已生成部分）");
  assert.ok(!spoken.includes("我正想说"), "挂断后半截不发声不写盘（UI/TTS 全跳）");

  // 她主动打来的电话：接听即聊 + 开场白上屏 + TTS（v1.267.0 链路语音页同口径）
  handoffs.put("callIncoming", { opener: "喂，睡了吗", note: "夜聊" });
  const call2 = openPage(callPage, { mode: "incoming" });
  assert.equal(call2.data.ringing, false, "她拨的，接听即通不振铃");
  assert.equal(call2.data.lines.at(-1).who, "her");
  assert.equal(call2.data.lines.at(-1).text, "喂，睡了吗");
  assert.ok(spoken.includes("喂，睡了吗"), "开场白 TTS");
  assert.ok(!storage.has("callIncoming"), "交接消费即清");
  call2.hangup(true);

  // 语音未就绪：占位 key（带「可选」字样）也算没配，灰字提示顶挂
  config.loadSettings = () => ({ personaName: "小雅", siliconKey: "语义检索/语音转写/她发语音用（可选）" });
  const call3 = openPage(callPage);
  assert.equal(call3.data.voiceReady, false, "占位 key 判未就绪");
  for (const tick of [...timers]) { timers.delete(tick); tick(); }
  call3.hangup(true);

  assert.equal(timers.size, 0);
  assert.equal(intervals.size, 0);
  console.log("voice-flow: pass");
}

run().catch((error) => { console.error(error); process.exit(1); }); // 必须硬退：假定时器闭包不占事件循环（chat-page.js 同款）
