// 语音通话（v1.262.0，微信 →语音通话 同构）：全屏通话页——振铃两秒她接起，通话里
// 按住说话讲给她听（v1.432.0 从免提打字升级，微信对讲同款），她的回应像打电话一样
// 短句直出 + TTS 直接念出来。挂断回聊天页整段原样入账 + 一条灰字「通话时长 xx:xx」
// （pat 家族，微信通话后只落一条通话记录同构）。账本写入只发生在聊天页（唯一写入门），
// 通话整段走 callTranscript 单条交接（同 searchJump 配方），通话页零直写。
// 视频通话（v1.460.0，微信 ⊕→视频通话 同构）同页视频态：她画面=心动相册照片轮播
// （无照片回退大头像），我画面=<camera> 小窗（拒绝授权只关窗不阻塞），语音链路全复用；
// v1.463.0 她主动打来的视频（mode=incoming&video=1）进页同态，灰字「视频通话时长」按
// 交接 video 标志分岔（聊天页入账侧）。
// 收起悬浮（v1.512.0，微信 通话中切回聊天页顶部绿条 同构）：左上收起箭头把通话「最小
// 化」——本页不销毁（navigateTo 再开一个聊天实例压顶），时钟/录音/TTS/流式在底下继续跑；
// 聊天页顶部绿条「通话中 xx:xx」点击 navigateBack 揭回。挂断链零改（挂断只发生在本页
// 可见=栈顶时，交接消费靠压顶实例销毁后的 onShow）。
const config = require("../../utils/config");
const chatFlow = require("../../utils/chatFlow");
const store = require("../../utils/store");
const her = require("../../utils/her"); // 她的头像（v1.665.0）：大头像与视频回退源
const tts = require("../../utils/tts");
const asr = require("../../utils/asr");
const ai = require("../../utils/ai");
const handoffs = require("../../application/handoffs");
const files = require("../../platform/files");
const { cleanDir } = require("../../utils/cleanup"); // 通话 TTS 缓存清收（v1.580.0，存储卫生家族）

const fsm = files.manager();
// 通语境叮嘱（sysExtra 每轮带）：电话里不长篇大论，一句一句说
const CALL_EXTRA =
  "\n\n【你们正在语音通话中】这不是打字聊天：回复要像打电话时说的话——口语、短句，" +
  "一次只说一两句；听不清就让他再说一遍，可以问「你说啥」；挂断前的最后一两句自然收尾。";
// 视频版叮嘱（v1.460.0）：同语音版口径只换场景词。她画面是这侧的视觉呈现（照片轮播），
// 不进提示词——模型不该知道自己对着照片墙
const VIDEO_EXTRA =
  "\n\n【你们正在视频通话中】这不是打字聊天：回复要像面对面视频时说的话——口语、短句，" +
  "一次只说一两句；听不清就让他再说一遍，可以问「你说啥」；挂断前的最后一两句自然收尾。";

function fmt(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return (m < 10 ? "0" + m : "" + m) + ":" + (s < 10 ? "0" + s : "" + s);
}

Page({
  data: {
    // 头像图源（v1.665.0 her.js 数据源，onLoad 读档）：加载失败回退灰人像 SVG（同聊天页）
    avatarSrc: "",
    name: "",
    ringing: true, // 振铃中（两秒后她接起）
    seconds: 0,
    timeLabel: "00:00",
    lines: [], // 通话对话 [{who:"me"|"her", text}]
    callAnchor: "call-end-a", // 字幕贴底锚（v1.585.0，聊天页 follow 体系同构）：零高哨兵交替当锚
    follow: true, // 贴底跟随中（上滑回看取消、下滑近底恢复，chatgpt-web 模式）
    draft: "",
    thinking: false, // 她正在说（流式接收中）
    broken: false, // 这轮没送出去/没收到（通话中断线提示，再说话即重试）
    speakerOn: true, // 免提开（v1.429.6，与设置页「听筒播放语音」同一 storage 键反相）
    muted: false, // 麦克风静音（v1.541.0，微信通话静音键 同构）：静音时按住说话发不出去
    voiceMode: true, // 语音输入态（v1.432.0 默认按住说话；切键盘兜底不方便出声时打字）
    recording: false, // 按住说话中
    transcribing: false, // 松手转写中（「她正在听…」）
    voiceReady: true, // siliconKey 已配置（false 时字幕区顶挂灰字提示，见 call-mute）
    video: false, // 视频通话态（v1.460.0，mode=video 进来即开；切语音可收、切视频可重开）
    camOpen: false, // 我画面开（scope.camera 授权后才真开，拒绝授权自动关窗降级）
    camPos: "front", // 摄像头朝向（v1.539.0，front/back 可翻；点小窗翻转，切语音再回来不重置）
    pipX: 0, // 我画面小窗位置（v1.543.0，微信拖动我画面 同构）：movable-view x/y，onLoad 算右下起手
    pipY: 0, // 同上 y 轴
    photoIdx: 0, // 她画面照片轮播下标
    photoSrc: "" // 当前她画面图源（心动相册照片，空=回退大头像）
  },

  onLoad(options) {
    this.settings = config.loadSettings();
    this.hist = store.loadHistory(); // 进通话时的账本快照（通话中聊天页被覆盖不会有新消息）
    this.transcript = []; // 通话整段，挂断统一交接回聊天页
    // 通话 TTS 缓存自洁（v1.580.0，gallery onShow 清单自洁同口径）：这些 mp3 是本通
    // 一次性播完即弃的播放缓存——通话音频不进账本（账里只有文字+灰字时长，无回看点），
    // 上一通挂断没走到清理（进程被杀等）就是纯死文件；进新通话即全清，不占本地配额
    cleanDir(files.root() + "/aigf_call", new Set());
    this.audio = wx.createInnerAudioContext();
    // 她的头像（v1.665.0）：her.js 数据源，大头像与视频态无照片回退同源（此前注释里的
    // 旧 assets 意图从未存在，源位一直空挂灰人像）
    this.setData({ avatarSrc: her.loadAvatar() });
    // 小窗起点（v1.543.0，微信拖动我画面 同构）：movable-view x/y 是画面层内绝对坐标，
    // 按窗口把原右下静态位（220/300rpx 窗 + 40/380rpx 边距）折算成 px 起手，之后任意拖
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const rpx = win.windowWidth / 750;
    this.setData({
      pipX: win.windowWidth - (220 + 40) * rpx,
      pipY: win.windowHeight - (300 + 380) * rpx
    });
    // 免提态与设置页听筒开关同源（v1.429.6）：进通话按存量开免提，音频选项即时生效
    const ear = store.loadEarpiece();
    this.setData({ name: this.settings.personaName || "她", speakerOn: !ear });
    wx.setInnerAudioOption({ speakerOn: !ear, fail() {} });
    // 语音输入（v1.432.0）：录音单例同聊天页口径（wx.getRecorderManager 全局单例），
    // 挂断/onUnload 收 stop（回调 destroyed 守卫丢弃）。语音就绪看 siliconKey——
    // 空串/占位文案（带「可选」字样）都算没配，字幕区顶挂灰字提示，终结静默降级无从排查。
    this.recorder = wx.getRecorderManager();
    this.recorder.onStop((res) => this.onVoiceRecorded(res));
    const vk = this.settings.siliconKey || "";
    this.setData({ voiceReady: !!vk && vk.indexOf("可选") < 0 });
    // 录音授权预热：未授权先弹一次 wx.authorize；拒绝过记档，按住时引导去设置页开
    wx.getSetting({
      success: (res) => {
        if (res.authSetting["scope.record"]) return;
        wx.authorize({
          scope: "scope.record",
          fail: () => { this.recordDenied = true; }
        });
      }
    });
    // 视频通话（v1.460.0；v1.463.0 来电视频同态）：mode=video 进来即视频态，她拨的视频
    // （mode=incoming&video=1）同样进页即开。她的画面=心动相册照片轮播（8s 一换，
    // 微信视频里她在动的感觉；无照片回退大头像），我画面=<camera> 小窗（授权拒绝只关窗
    // 不阻塞通话——还能看她+说话）。照片池进页快照：通话中加照片不换这轮的画面。
    if (options && (options.mode === "video" || (options.mode === "incoming" && options.video === "1"))) {
      this.photos = store.loadGallery();
      this.setData({ video: true, camOpen: true, photoSrc: this.photos[0] || "" });
      this.startPhotoWheel();
      this.warmCamera();
    }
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
    this.startRingback(); // 拨号回铃音（v1.535.0）：他拨的在等待接听里响铃，她接了即收
  },

  // 拨号回铃音（v1.535.0，微信拨号方回铃音同构）：他主动拨的语音/视频进页即响「嘟嘟」双音
  //（与聊天页来电振铃同一段 ring.wav——微信两侧铃声同族同款），等她 2s 接起即收；她主动
  // 打来的（mode=incoming 已在聊天页接听）不响——接听动作已发生，进页即聊同 v1.267 口径。
  // 惰性即用即建即毁（2s 一响不常驻），起播前 stop 防重入叠音
  startRingback() {
    if (this._backAudio) return;
    this._backAudio = wx.createInnerAudioContext();
    this._backAudio.src = "/assets/wechat-chat/ring.wav";
    this._backAudio.loop = true;
    this._backAudio.play();
  },
  stopRingback() {
    if (this._backAudio) {
      try { this._backAudio.stop(); } catch (e) { /* 已停 */ }
      this._backAudio.destroy();
      this._backAudio = null;
    }
  },

  onHide() {
    // 录音中切走先取消（v1.589.0，微信按住说话切后台=取消同构）：收起压顶（navigateTo
    // 聊天实例）/切后台都经此，touchend 已丢——60s 满自动 onStop 会把用户没想发的话转写
    // 发出；走 onTalkCancel 同款丢弃链只收录音，通话本体（时钟/流式/TTS）在底下继续跑
    if (this.data.recording) this.onTalkCancel();
  },

  // 返回手势兜底：同挂断收尾（交接照落，只是不 navigateBack）
  onUnload() {
    this.hangup(true);
  },

  connect() {
    this.ringTimer = null;
    this.stopRingback(); // 回铃音收口：她接了即停（通话中无声，接听铃声只属于拨号等待期）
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

  // 收起（v1.512.0，微信通话页收起箭头同构）：navigateTo 再开一个聊天实例压顶，本页
  // 原地全须存活（时钟/TTS/流式不停，微信通话后台化同款）；聊天页绿条点击回来。
  // 不挂断不清账——交接仍只在 hangup 一处发生
  onMinimize() {
    wx.navigateTo({ url: "/pages/chat/chat", fail() {} });
  },

  // ===== 视频通话（v1.460.0，微信 ⊕→视频通话 同构）=====

  // 她的画面轮播：心动相册照片 8s 一换（微信视频里她在动的感觉）；单张/无照不转。
  // 切语音收轮，切视频重开
  startPhotoWheel() {
    this.stopPhotoWheel();
    if (!this.photos || this.photos.length < 2) return;
    this.photoTimer = setInterval(() => {
      const idx = (this.data.photoIdx + 1) % this.photos.length;
      this.setData({ photoIdx: idx, photoSrc: this.photos[idx] });
    }, 8000);
  },

  stopPhotoWheel() {
    if (this.photoTimer) {
      clearInterval(this.photoTimer);
      this.photoTimer = null;
    }
  },

  // 照片加载失败：清图源回退大头像（同 avatarFail 降级口径），轮也收（坏了别闪）
  onPhotoFail() {
    this.stopPhotoWheel();
    this.setData({ photoSrc: "" });
  },

  // 摄像头授权预热（同录音权限口径）：未授权先弹一次 authorize；拒绝记档关窗，
  // 点「开画面」时引导去设置页开
  warmCamera() {
    wx.getSetting({
      success: (res) => {
        const granted = res.authSetting["scope.camera"];
        if (granted) return;
        if (granted === false) {
          this.camDenied = true;
          this.setData({ camOpen: false });
          return;
        }
        wx.authorize({
          scope: "scope.camera",
          fail: () => {
            this.camDenied = true;
            this.setData({ camOpen: false });
          }
        });
      }
    });
  },

  // 我画面开关：拒绝过权限引导去设置页；开着点窗收画面、关着点窗开画面（微信视频通话
  // 点自己小窗有动作——这里轻化成开关，点一下就知道在哪控制）
  onCamToggle() {
    if (this.camDenied) {
      wx.showModal({
        title: "需要摄像头权限",
        content: "开权限她才能看到你",
        confirmText: "去设置",
        success: (r) => {
          if (!r.confirm) return;
          wx.openSetting({
            success: (s) => {
              if (s.authSetting && s.authSetting["scope.camera"]) {
                this.camDenied = false;
                this.setData({ camOpen: true });
              }
            },
            fail() {}
          });
        }
      });
      return;
    }
    this.setData({ camOpen: !this.data.camOpen });
  },

  // 翻转摄像头（v1.539.0，微信视频通话点自己小窗翻转前后摄同款）：只翻朝向不动开窗——
  // 开窗态点小窗即翻（关窗态点仍走 onCamToggle 开画面）；切语音收画面再回来保持上次朝向
  onCamFlip() {
    this.setData({ camPos: this.data.camPos === "front" ? "back" : "front" });
  },

  // 切语音/视频（微信视频通话同款）：切语音收画面省电（轮播也停），切视频重开画面轮；
  // 照片下标跨切换保留（回到视频还是刚才那张，不闪跳）
  onModeToggle() {
    if (this.data.video) {
      this.stopPhotoWheel();
      this.setData({ video: false });
    } else {
      this.setData({ video: true, photoSrc: (this.photos && this.photos[this.data.photoIdx]) || "" });
      this.startPhotoWheel();
      if (this.data.camOpen && !this.camDenied) this.warmCamera();
    }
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

  // 麦克风静音（v1.541.0，微信通话静音键 同构）：静音=关他这侧的「麦克风」，按住说话
  // 压不响（微信同场景听不到你说话同款语义），键盘打字不走麦克风不受它管。录着/转写中
  // 不翻档（松手收尾后再说）；不弹 toast——微信静音键点了就换态，态在钮上
  onMute() {
    if (this.data.recording || this.data.transcribing) return;
    this.setData({ muted: !this.data.muted });
  },

  // 说话（免提打字）：他这句立即上屏 + 进 transcript，她听完再答
  onSend() {
    const text = (this.data.draft || "").trim();
    // 振铃中发不出字（v1.581.0，onTalkStart 振铃守卫同口径——键盘路径漏放）：
    // 微信同语义，对方未接听时说的话传不过去，她接起（connect 两秒）后才开这轮
    if (!text || this.data.thinking || this.data.ringing) return;
    this.setData({ draft: "", broken: false });
    this.push("me", text);
    this.transcript.push({ role: "user", content: text, ts: Date.now() });
    this.requestTurn();
  },

  // 语音/键盘两态切换（v1.432.0，聊天页 toggleVoice 同构）：右下小钮点击即换态，
  // draft 两态间保留（切回打字草稿还在）。录着/转写中不翻档（v1.582.0，onMute
  // mute.flip 同款守卫）：转写中切键盘带 draft 点发送，requestTurn 与转写完成链
  // 双轮并发（聊天页有 v1.404.0 迟滞令牌兜底，通话页无门）——态翻不动竞态起不来
  toggleInputMode() {
    if (this.data.recording || this.data.transcribing) return;
    this.setData({ voiceMode: !this.data.voiceMode });
  },

  // 按住说话（聊天页 onTalkStart 简化版：无上滑取消、无 60s 倒计时 UI——通话里
  // 一句一句说用不了 60s，recorder duration 60s 上限兜底）。振铃中/转写中不录；她在流式
  // 生成中提示稍等（别把她话打断——播放阶段例外，v1.584.0 按下即停播 barge-in）；拒绝过
  // 录音权限引导去设置页开（聊天页无此处理，通话页主打语音值得加）
  onTalkStart() {
    if (this.data.ringing || this.data.recording || this.data.transcribing) return;
    if (this.data.muted) {
      // 静音中压不响（v1.541.0，微信静音同语义）：他说的传不过去，轻提示一句在哪关
      wx.showToast({ title: "麦克风已静音", icon: "none" });
      return;
    }
    if (this.data.thinking) {
      wx.showToast({ title: "她在说话，稍等", icon: "none" });
      return;
    }
    if (this.recordDenied) {
      wx.showModal({
        title: "需要录音权限",
        content: "开权限才能和她说语音",
        confirmText: "去设置",
        success: (r) => {
          if (!r.confirm) return;
          wx.openSetting({
            success: (s) => {
              if (s.authSetting && s.authSetting["scope.record"]) this.recordDenied = false;
            },
            fail() {}
          });
        }
      });
      return;
    }
    this.setData({ recording: true, broken: false });
    // 打断她（v1.584.0，对讲机 barge-in 同构）：按住说话即停她的 TTS 播放——onFinish 先
    // thinking:false 再异步 speak()，播放窗内按住守卫全放行，录音会把她喇叭里的话混进
    // 转写；文字已上屏进账（先 push 后 speak），停播不丢账，只是这句没念完。未在播是
    // 无害空操作，静音/她在流式生成中被挡时不打断
    try { this.audio.stop(); } catch (e) { /* 未在播 */ }
    // 合成窗同刀（v1.594.0，barge-in 家族补进出生前）：speak() 是 async 链，合成 1-3s
    // 落地才 play——这窗里按住，守卫列全放行（thinking 已复位）、audio.stop() 又是空操作
    //（还没 src），她的话音合成落地直接在你录音中途开口，扬声器声灌进转写。作废令牌一跳，
    // 在途念白整句不发声（文字已进账，只是没念出——v1.584 同原则）
    this._speakSeq = (this._speakSeq || 0) + 1;
    this.recorder.start({ duration: 60000, format: "mp3", sampleRate: 16000, numberOfChannels: 1 });
  },

  // 松手发送：recorder.stop() → onStop 回调统一走 onVoiceRecorded（转写期间「她正在听…」）
  onTalkEnd() {
    if (!this.data.recording) return;
    this.setData({ recording: false, transcribing: true });
    this.recorder.stop();
  },

  // 系统打断（来电/切后台）按住中被踢：同松手收 stop，但结果丢弃不发
  onTalkCancel() {
    if (!this.data.recording) return;
    this._voiceDrop = true;
    this.setData({ recording: false });
    this.recorder.stop();
  },

  // 录音落定（onStop 唯一收口）：松手来的转写后发送，系统打断/挂断来的丢弃。
  // 有文案走 onSend 同链（push 上屏 + transcript + requestTurn，她听到的是文字）；
  // 空文案不发送——通话场景发 [语音] 占位没意义，提示重说
  onVoiceRecorded(res) {
    const drop = this._voiceDrop;
    this._voiceDrop = false;
    if (this.data.recording) this.setData({ recording: false }); // 60s 上限自动停的兜底复位
    if (this.destroyed || drop) return;
    const path = res && res.tempFilePath;
    if (!path) {
      this.setData({ transcribing: false });
      wx.showToast({ title: "没录上，再试一次", icon: "none" });
      return;
    }
    const key = this.settings.siliconKey || "";
    if (!key) {
      this.setData({ transcribing: false });
      wx.showToast({ title: "语音 key 未配置，转写不了", icon: "none" });
      return;
    }
    asr.transcribe(path, key).then((r) => {
      if (this.destroyed) return;
      const text = (r.text || "").trim();
      this.setData({ transcribing: false });
      if (r.status !== 200) {
        // v1.680.0 按 status 点名真因（tts.whyText 同一真相阶梯）：通话里最依赖声音，
        // 账单问题谎报「没听清」用户会对着话筒喊到挂断
        wx.showToast({ title: "转写不了（" + tts.whyText(r.status, key) + "）", icon: "none" });
        return;
      }
      if (!text) {
        wx.showToast({ title: "没听清，再说一遍", icon: "none" });
        return;
      }
      this.push("me", text);
      this.transcript.push({ role: "user", content: text, ts: Date.now() });
      this.requestTurn();
    });
  },

  push(who, text) {
    this.setData({ lines: this.data.lines.concat({ who, text }) });
    this.flipAnchor(); // 新行上屏贴底（v1.585.0，follow 时）
  },

  // 字幕贴底跟随（v1.585.0，聊天页 chatgpt-web 模式同构）：锚值不变 scroll-into-view
  // 不重触发——流式期间 curText 每增量长高而锚钉在最后一行已上屏文本，字幕尾巴顶出
  // 屏（听不清兜底看的就是尾）；两个零高哨兵交替当锚，翻转即重贴底。上滑回看取消跟随
  // （新行不拽人），下滑近底恢复（dist 口径同聊天页 520 保守视景折算，小视口更宽松无害）
  flipAnchor() {
    if (!this.data.follow) return;
    this._anchorFlip = !this._anchorFlip;
    this.setData({ callAnchor: this._anchorFlip ? "call-end-b" : "call-end-a" });
  },

  onCallScroll(e) {
    const top = e.detail.scrollTop;
    const last = this._lastTop === undefined ? top : this._lastTop;
    const delta = top - last;
    this._lastTop = top;
    if (delta < -10) {
      if (this.data.follow) this.setData({ follow: false });
    } else if (delta > 10 && !this.data.follow) {
      const dist = e.detail.scrollHeight - top - 520;
      if (dist < 80) this.setData({ follow: true });
    }
  },

  // 她的一轮：payload 全在编排层（系统块 + 窗口），通语境叮嘱走 sysExtra；
  // 通话里没法看照片，readBase64 传 null 降级文字占位（buildApiMessages 自带兜底）
  async requestTurn() {
    this.setData({ thinking: true, curText: "" });
    let payload;
    try {
      payload = await chatFlow.buildPayload(this.settings, this.hist.concat(this.transcript), null, (this.data.video ? VIDEO_EXTRA : CALL_EXTRA) + (this.callinExtra || ""));
    } catch (e) {
      this.setData({ thinking: false, broken: true });
      return;
    }
    const handle = ai.chatStream({
      settings: this.settings,
      ingredients: payload, // v1.423.0 拼装上云：buildPayload 产的原料，服务端拼 system
      onDelta: (piece, full) => {
        if (!this.destroyed) {
          this.setData({ curText: full });
          this.flipAnchor(); // 流式尾巴跟随（v1.585.0，锚值不变不重触发）
        }
      },
      onFinish: (full) => {
        const text = (full || "").trim();
        if (this.destroyed) {
          // 挂断打断的落定（v1.600.0）：ai 层 abort 在已收到内容时走 done() 同步兑现
          // 「账里是她已出口的话」——半截回复补进 transcript 再走交接，不随 destroyed
          // 守卫蒸发（守卫原本只护 UI，顺带把账也吞了）；页面已亡，上屏/setData/speak 全跳
          if (text) this.transcript.push({ role: "ai", content: text, ts: Date.now() });
          return;
        }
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
    // 在途念白令牌（v1.594.0）：合成是 1-3s 异步窗，按住说话（onTalkStart）/她的新句到点
    // 都会跳令牌作废旧句——v1.584 只停播放中的，合成窗里守卫全放行且 audio.stop() 是空
    // 操作（还没 src），落地就抢在你话中途开口。令牌跳变=整句不发声（账里已有，只是没念出）
    const seq = this._speakSeq = (this._speakSeq || 0) + 1;
    const r = await tts.synthesize(text, this.settings.siliconKey || "", store.loadTtsVoice());
    if (!r.buf) {
      // 发声降级可见（v1.586.0，voiceReady 灰字同族）：key 齐但合成失败（网络不通/
      // 服务端拒绝）——字幕照上声音整通静默，用户分不清网络断还是扬声器坏；一通只提示
      // 一次（句句弹是骚扰），后续失败继续静默。v1.679.0 起按合成上抛 status 点名真因
      //（tts.whyText：401 被拒/402 余额不足/403 未授权/0 网络不通），不再把欠费 402
      // 谎报成「网络不通」，与朗读链/设置页语音探针同一真相阶梯
      if (!this._ttsFailToasted && !this.destroyed) {
        this._ttsFailToasted = true;
        const vk = this.settings.siliconKey || "";
        wx.showToast({ title: "她暂时发不出声音（" + tts.whyText(r.status, vk) + "）", icon: "none" });
      }
      return;
    }
    if (this.destroyed || this._speakSeq !== seq) return; // 挂断或被作废：不写盘不播（v1.594.0 合成窗 barge-in）
    const dir = files.root() + "/aigf_call";
    await new Promise((resolve) => {
      fsm.mkdir({ dirPath: dir, recursive: true, complete: resolve });
    });
    const path = dir + "/c" + Date.now() + ".mp3";
    await new Promise((resolve) => {
      fsm.writeFile({ filePath: path, data: r.buf, success: resolve, fail: resolve });
    });
    if (this.destroyed || this._speakSeq !== seq) return; // 作废令牌：不播（文件即弃，下通 onLoad 自洁收走）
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
    this.stopRingback(); // 回铃音同收：振铃等待中挂断/onUnload 兜底都停干净
    this.stopPhotoWheel(); // 视频轮播同收（onUnload 兜底走这里）
    if (this.streamHandle && this.data.thinking) {
      try { this.streamHandle.abort(); } catch (e) { /* 已结束 */ }
    }
    if (this.data.recording) {
      this._voiceDrop = true; // 挂断打断按住：录音收尾但结果丢弃（onStop 回调 destroyed 守卫双保险）
      this.setData({ recording: false }); // 录态同步复位：不等异步 onStop，挂断瞬间 UI 就是对的
      try { this.recorder.stop(); } catch (e) { /* 未在录 */ }
    }
    try { this.audio.destroy(); } catch (e) { /* 未播放 */ }
    // 本通 TTS 缓存即弃（v1.580.0）：播完即无引用（音频不进账本），挂断点全清不留尾文件
    //——先 destroy 音频再 unlink（播着删会失败），与 onLoad 自洁/清空聊天第四目录三面合围
    cleanDir(files.root() + "/aigf_call", new Set());
    const duration = this.data.ringing ? "" : this.data.timeLabel; // 振铃中挂断=没接通，无时长
    // 接通就落账（v1.625.0，通话同族第十七钉）：交接键原以「有原话」为门——拨出接通后一言
    // 不发就挂（connect 只起时钟不开口）或整通语音转写全败（空文案一律不入 transcript），
    // transcript 空但 duration 非空，交接键整个不挂，这通电话在账本里零痕迹：没有原话行、
    // 没有通话时长灰字，重启后她完全不知道打过这通电话。微信通话列表接通就落「通话时长」，
    // 00:03 的空通话照记。修法零新机制一处：有原话或有时长都挂交接（振铃中挂断 duration=""，
    // 口径不变），消费侧同钉放宽空原话门（chat.js consumeCallTranscript 同版注锚）
    if (this.transcript.length || duration) {
      // v1.463.0 video 标志随段交接：聊天页灰字「视频通话时长」按这个分岔（微信通话记录行同构）
      handoffs.put("callTranscript", { messages: this.transcript, duration, video: this.data.video });
    }
    // 挂断返回（v1.604.0，栈深自适应）：资料页 goCall 是第二入口（chat→profile→call 栈深 3），
    // 裸一弹层落在资料页——head 注释承诺「挂断回聊天页」，callTranscript 却挂回箱里等下次
    // 聊天 onShow 才兑现（fr.return 同族换站重演）。backToChat 反推 delta 任意深度直达聊天页
    if (!silent) handoffs.backToChat();
  }
});
