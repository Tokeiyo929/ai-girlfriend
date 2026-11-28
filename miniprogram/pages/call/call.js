// 语音通话（v1.262.0，微信 →语音通话 同构）：全屏通话页——振铃两秒她接起，通话里
// 免提打字说给她听，她的回应像打电话一样短句直出 + TTS 直接念出来。挂断回聊天页
// 整段原样入账 + 一条灰字「通话时长 xx:xx」（pat 家族，微信通话后只落一条通话记录
// 同构）。账本写入只发生在聊天页（唯一写入门），通话整段走 callTranscript 单条
// 交接（同 searchJump 配方），通话页零直写。
const config = require("../../utils/config");
const chatFlow = require("../../utils/chatFlow");
const store = require("../../utils/store");
const tts = require("../../utils/tts");
const ai = require("../../utils/ai");
const handoffs = require("../../application/handoffs");
const files = require("../../platform/files");

const fsm = files.manager();
// 通语境叮嘱（sysExtra 每轮带）：电话里不长篇大论，一句一句说
const CALL_EXTRA =
  "\n\n【你们正在语音通话中】这不是打字聊天：回复要像打电话时说的话——口语、短句，" +
  "一次只说一两句；听不清就让他再说一遍，可以问「你说啥」；挂断前的最后一两句自然收尾。";

function fmt(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return (m < 10 ? "0" + m : "" + m) + ":" + (s < 10 ? "0" + s : "" + s);
}

Page({
  data: {
    // 头像图源：assets/avatar.png 存在即启用，加载失败回退灰人像 SVG（同聊天页）
    avatarSrc: "/assets/avatar.png",
    name: "",
    ringing: true, // 振铃中（两秒后她接起）
    seconds: 0,
    timeLabel: "00:00",
    lines: [], // 通话对话 [{who:"me"|"her", text}]
    draft: "",
    thinking: false, // 她正在说（流式接收中）
    broken: false, // 这轮没送出去/没收到（通话中断线提示，再说话即重试）
    speakerOn: true // 免提开（v1.429.6，与设置页「听筒播放语音」同一 storage 键反相）
  },

  onLoad(options) {
    this.settings = config.loadSettings();
    this.hist = store.loadHistory(); // 进通话时的账本快照（通话中聊天页被覆盖不会有新消息）
    this.transcript = []; // 通话整段，挂断统一交接回聊天页
    this.audio = wx.createInnerAudioContext();
    // 免提态与设置页听筒开关同源（v1.429.6）：进通话按存量开免提，音频选项即时生效
    const ear = store.loadEarpiece();
    this.setData({ name: this.settings.personaName || "她", speakerOn: !ear });
    wx.setInnerAudioOption({ speakerOn: !ear, fail() {} });
    // 她主动打来的电话（v1.267.0）：聊天页来电浮条接听后带 mode=incoming 进来，
    // 接通即聊（不振铃——她拨的，接听这个动作在聊天页浮条上已发生）；她的开场白
    // （opener）直出上屏+TTS，语境轻锚（note）并进这轮通语境叮嘱，消费即删交接键。
    this.callinExtra = "";
    const incoming = options && options.mode === "incoming";
    const ci = incoming ? handoffs.take("callIncoming") : null;
    if (ci && ci.opener) {
      this.callinExtra = ci.note || "";
      this.setData({ ringing: false });
      this.connect();
      this.push("her", ci.opener);
      this.transcript.push({ role: "ai", content: ci.opener, ts: Date.now() });
      this.speak(ci.opener);
      return;
    }
    this.ringTimer = setTimeout(() => this.connect(), 2000);
  },

  // 返回手势兜底：同挂断收尾（交接照落，只是不 navigateBack）
  onUnload() {
    this.hangup(true);
  },

  connect() {
    this.ringTimer = null;
    this.setData({ ringing: false });
    this.clock = setInterval(() => {
      const seconds = this.data.seconds + 1;
      this.setData({ seconds, timeLabel: fmt(seconds) });
    }, 1000);
  },

  onInput(e) {
    this.setData({ draft: e.detail.value });
  },

  avatarFail() {
    this.setData({ avatarSrc: "" }); // 加载失败回退灰人像 SVG（同聊天页降级）
  },

  // 免提翻档（v1.429.6，微信语音通话免提键同构）：与设置页「听筒播放语音」同一
  // storage 键反相存储，翻转即存 + setInnerAudioOption 即时生效（下句 TTS 跟随）。
  // 不弹 toast——微信免提键点了就换态，无字样提示。
  onSpeaker() {
    const on = !this.data.speakerOn;
    this.setData({ speakerOn: on });
    store.saveEarpiece(!on);
    wx.setInnerAudioOption({ speakerOn: on, fail() {} });
  },

  // 说话（免提打字）：他这句立即上屏 + 进 transcript，她听完再答
  onSend() {
    const text = (this.data.draft || "").trim();
    if (!text || this.data.thinking) return;
    this.setData({ draft: "", broken: false });
    this.push("me", text);
    this.transcript.push({ role: "user", content: text, ts: Date.now() });
    this.requestTurn();
  },

  push(who, text) {
    this.setData({ lines: this.data.lines.concat({ who, text }) });
  },

  // 她的一轮：payload 全在编排层（系统块 + 窗口），通语境叮嘱走 sysExtra；
  // 通话里没法看照片，readBase64 传 null 降级文字占位（buildApiMessages 自带兜底）
  async requestTurn() {
    this.setData({ thinking: true, curText: "" });
    let payload;
    try {
      payload = await chatFlow.buildPayload(this.settings, this.hist.concat(this.transcript), null, CALL_EXTRA + (this.callinExtra || ""));
    } catch (e) {
      this.setData({ thinking: false, broken: true });
      return;
    }
    const handle = ai.chatStream({
      settings: this.settings,
      ingredients: payload, // v1.423.0 拼装上云：buildPayload 产的原料，服务端拼 system
      onDelta: (piece, full) => {
        if (!this.destroyed) this.setData({ curText: full });
      },
      onFinish: (full) => {
        if (this.destroyed) return;
        const text = (full || "").trim();
        if (text) {
          this.push("her", text);
          this.transcript.push({ role: "ai", content: text, ts: Date.now() });
          this.speak(text);
        }
        this.setData({ thinking: false, curText: "" });
      },
      onError: () => {
        if (this.destroyed) return;
        this.setData({ thinking: false, broken: true });
      }
    });
    this.streamHandle = handle;
  },

  // 她在电话里说话：TTS 念出来（v1.207 同一管线；通话页自有 audio 实例，不碰聊天页单例）
  async speak(text) {
    if (!text || this.destroyed) return;
    const buf = await tts.synthesize(text, this.settings.siliconKey || "");
    if (!buf || this.destroyed) return;
    const dir = files.root() + "/aigf_call";
    await new Promise((resolve) => {
      fsm.mkdir({ dirPath: dir, recursive: true, complete: resolve });
    });
    const path = dir + "/c" + Date.now() + ".mp3";
    await new Promise((resolve) => {
      fsm.writeFile({ filePath: path, data: buf, success: resolve, fail: resolve });
    });
    if (this.destroyed) return;
    this.audio.src = path;
    this.audio.play();
  },

  // 挂断：音频时钟全清、整段落交接（同 searchJump 单条 storage 交接），回聊天页统一入账。
  // 流式没说完就挂= abort 保留已生成部分（她话说到一半被打断，账里是她已出口的话）
  hangup(silent) {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.ringTimer) clearTimeout(this.ringTimer);
    if (this.clock) clearInterval(this.clock);
    if (this.streamHandle && this.data.thinking) {
      try { this.streamHandle.abort(); } catch (e) { /* 已结束 */ }
    }
    try { this.audio.destroy(); } catch (e) { /* 未播放 */ }
    const duration = this.data.ringing ? "" : this.data.timeLabel; // 振铃中挂断=没接通，无时长
    if (this.transcript.length) {
      handoffs.put("callTranscript", { messages: this.transcript, duration });
    }
    if (!silent) wx.navigateBack({ fail() {} });
  }
});
