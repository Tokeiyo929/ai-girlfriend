const config = require("../../utils/config");
const store = require("../../utils/store");
const ai = require("../../utils/ai");
const { buildChatView } = require("../../utils/timeGroup");
const { cleanDir } = require("../../utils/cleanup");
const chatFlow = require("../../utils/chatFlow");

let msgSeq = 1;

// 聊天照片持久化目录：压缩后拷进来（temp 路径会失效），气泡显示与发给模型同一份
const fsm = wx.getFileSystemManager();
const CHAT_PHOTO_DIR = wx.env.USER_DATA_PATH + "/aigf_chat";

// 本页自 v1.4.9 起只做渲染与 wx 胶水（流式 UI/相册/剪贴板/滚动）：
// 情绪/地理/热点/记忆的调度全部在 utils/chatFlow.js（Node 无头可测，见 smoke 页面审计用例）。
Page({
  data: {
    messages: [],
    renderList: [],
    inputText: "",
    streaming: false,
    scrollInto: "",
    scrollAnim: false,
    follow: true,
    personaName: "",
    statusBarH: 20,
    plusOpen: false,
    // 头像图源：assets/avatar.png 存在即启用，加载失败回退 🌸（换头像只需丢一张图进 assets）
    avatarSrc: "/assets/avatar.png"
  },

  onLoad() {
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.setData({ statusBarH: win.statusBarHeight || 20 });
    this.settings = config.loadSettings();
    this.applyPersona();
    // 引擎开屏：时间账+旅行落地+geo×mood+热点/天气刷新（编排层一手包办）
    const opened = chatFlow.pageOpen();
    this.mood = opened.mood;
    // 载入历史并重排 id（保证页面内唯一、可恢复滚动锚点）
    const history = store.loadHistory().map((m, i) => Object.assign({}, m, { id: "m" + (i + 1) }));
    msgSeq = history.length + 1;
    this.setData({ messages: history });
    this.rebuildView();
    this.scrollBottom(false);
    // 存储卫生：账本里已不存在的聊天照片文件清掉（temp 拷贝只增不减会吃光 200MB 配额）
    cleanDir(
      CHAT_PHOTO_DIR,
      new Set(history.filter((m) => m.imgPath).map((m) => m.imgPath))
    );
  },

  // 结构变化后重建渲染列表（含时间条）与 msg→render 下标映射
  rebuildView() {
    const { renderList, indexById } = buildChatView(this.data.messages);
    this._renderIndex = indexById;
    this.setData({ renderList });
  },

  onShow() {
    // 从设置页回来后人设/接口配置可能变了
    this.applyPersona();
    this.mood = chatFlow.reenter().mood;
    this.maybeGreet();
  },

  // 隔了几小时回来，她先开口（判定+缺席结算+语气素材全在编排层；一次生命周期最多一次，流式中不打断）
  maybeGreet() {
    if (this.greeted || this.data.streaming || this.unloaded) return;
    const g = chatFlow.greetCheck(this.mood, this.data.messages, this._absenceSettledAt);
    if (!g) return;
    this.greeted = true;
    this.mood = g.mood;
    this._absenceSettledAt = g.settledAt;
    this.requestAi(this.data.messages, g.sysExtra);
  },

  onUnload() {
    this.unloaded = true;
    if (this.streamHandle) this.streamHandle.abort();
  },

  applyPersona() {
    this.settings = config.loadSettings();
    this.setData({ personaName: this.settings.personaName || "小雅" });
  },

  // 头像图加载失败 → 回退 emoji 色块
  onAvatarErr() {
    this.setData({ avatarSrc: "" });
  },

  onInput(e) {
    this.setData({ inputText: e.detail.value });
  },

  // ⊕ 面板：微信同款半屏网格，只留消息能力（相册/拍摄）；特有功能都在资料页
  togglePlus() {
    this.setData({ plusOpen: !this.data.plusOpen });
  },

  onPlusPhoto(e) {
    this.setData({ plusOpen: false });
    this.sendPhoto(e.currentTarget.dataset.src === "camera" ? "camera" : "album");
  },

  goProfile() {
    wx.navigateTo({ url: "/pages/profile/profile" });
  },

  // 头像单击=看资料（延迟到双击窗口结束），双击=拍一拍（微信原生区分法）
  onAvatarTap() {
    const now = Date.now();
    if (this._avatarTapAt && now - this._avatarTapAt < 350) {
      this._avatarTapAt = 0;
      if (this._avatarTimer) {
        clearTimeout(this._avatarTimer);
        this._avatarTimer = null;
      }
      this.patHer();
      return;
    }
    this._avatarTapAt = now;
    if (this._avatarTimer) clearTimeout(this._avatarTimer);
    this._avatarTimer = setTimeout(() => {
      this._avatarTimer = null;
      this.goProfile();
    }, 350);
  },

  // 拍一拍：系统灰字行 + 情绪微动（编排层 pat）+ note 挂起等他下一次说话时她顺便反应
  patHer() {
    if (this.data.streaming) return;
    const res = chatFlow.pat();
    this.mood = res.mood;
    this._patPending = (this._patPending || "") + res.note;
    const patMsg = {
      id: "m" + msgSeq++,
      role: "pat",
      content: "你拍了拍『" + (this.settings.personaName || "小雅") + "』",
      ts: Date.now()
    };
    const messages = this.data.messages.concat(patMsg);
    this.setData({ messages });
    this.rebuildView();
    store.saveHistory(messages);
    this.scrollBottom(true);
  },

  // 发照片给她看：chooseMedia → 压缩(1280)持久化 → 带图消息 → 请求
  sendPhoto(sourceType) {
    if (this.data.streaming) return;
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: [sourceType || "album"],
      success: async (res) => {
        const src = res.tempFiles[0].tempFilePath;
        const saved = await this.persistChatPhoto(src);
        if (!saved) {
          wx.showToast({ title: "照片没存下来", icon: "none" });
          return;
        }
        const userMsg = { id: "m" + msgSeq++, role: "user", imgPath: saved, content: "", ts: Date.now() };
        const messages = this.data.messages.concat(userMsg);
        this.setData({ messages });
        this.rebuildView();
        store.saveHistory(messages);
        this.scrollBottom(true);
        this.mood = chatFlow.photoShare().mood; // 给她看照片=分享，正向互动
        this.requestAi(messages);
      }
    });
  },

  persistChatPhoto(src) {
    return new Promise((resolve) => {
      const save = (p) => {
        fsm.mkdir({ dirPath: CHAT_PHOTO_DIR, recursive: true, success: () => {}, fail: () => {} });
        const dest = CHAT_PHOTO_DIR + "/c" + Date.now() + ".jpg";
        fsm.copyFile({ srcPath: p, destPath: dest, success: () => resolve(dest), fail: () => resolve("") });
      };
      // 发图看的是内容不是收藏：压到 1280 宽给请求和气泡都省事（原图仍在手机相册）
      wx.compressImage({
        src,
        quality: 80,
        compressedWidth: 1280,
        success: (r) => save(r.tempFilePath),
        fail: () => save(src)
      });
    });
  },

  readPhotoBase64(path) {
    return new Promise((resolve) => {
      fsm.readFile({ filePath: path, encoding: "base64", success: (r) => resolve(r.data), fail: () => resolve("") });
    });
  },

  onPreviewImg(e) {
    const path = e.currentTarget.dataset.path;
    wx.previewImage({ urls: [path], current: path });
  },

  // 流式时按钮=停止，否则=发送
  onSendTap() {
    if (this.data.streaming) {
      if (this.streamHandle) this.streamHandle.abort();
      return;
    }
    this.send();
  },

  send() {
    const text = (this.data.inputText || "").trim();
    if (!text) return;
    if (!this.settings.apiKey) {
      wx.showModal({
        title: "还没填 API Key",
        content: "去「设置」里填入 API Key 就能开聊啦（默认智谱 glm-4-flash，免费）",
        confirmText: "去设置",
        success: (res) => {
          if (res.confirm) wx.navigateTo({ url: "/pages/settings/settings" });
        }
      });
      return;
    }
    const userMsg = { id: "m" + msgSeq++, role: "user", content: text, ts: Date.now() };
    const messages = this.data.messages.concat(userMsg);
    this.setData({ messages, inputText: "" });
    this.rebuildView();
    store.saveHistory(messages);
    this.scrollBottom(true);
    // 缺席结算 + 情绪/位置/愿望结算（直接发消息也可能隔了大半天）
    const settled = chatFlow.absenceSettle(this.mood, this.data.messages, this._absenceSettledAt);
    if (settled) {
      this.mood = settled.mood;
      this._absenceSettledAt = settled.settledAt;
    }
    this.mood = chatFlow.onUserText(text).mood;
    this.requestAi(messages);
  },

  async requestAi(history, sysExtra) {
    const aiMsg = { id: "m" + msgSeq++, role: "ai", content: "", ts: Date.now() };
    const aiIndex = this.data.messages.length;
    this.setData({ messages: this.data.messages.concat(aiMsg), streaming: true });
    this.rebuildView();
    this.scrollBottom(true);

    // payload 组装全在编排层（系统提示词各块 + 最近 N 条带图转 vision）；
    // 拍一拍 pending（v1.8.1）并入本轮 sysExtra，用后即清
    const extra = (sysExtra || "") + (this._patPending || "");
    this._patPending = "";
    const payloadMessages = await chatFlow.buildPayload(
      this.settings,
      history,
      (p) => this.readPhotoBase64(p),
      extra
    );

    // 打字机节流：AI 全文累积在 pending，每 120ms 刷一次 UI
    let pending = "";
    this.flushTimer = setInterval(() => {
      if (!pending) return;
      const text = pending;
      pending = "";
      this.updateAiBubble(aiIndex, text, true);
    }, 120);

    const finish = (finalText, failed) => {
      if (this.flushTimer) {
        clearInterval(this.flushTimer);
        this.flushTimer = null;
      }
      if (this.unloaded) return;
      const content = failed
        ? (finalText || "呜……网络好像开小差了，点我重试")
        : finalText;
      this.updateAiBubble(aiIndex, content, true);
      if (failed) {
        this.setData({ ["messages[" + aiIndex + "].failed"]: true });
      }
      this.setData({ streaming: false });
      this.streamHandle = null;
      store.saveHistory(this.data.messages);
      this.scrollBottom(true);
      if (!failed) {
        this.consolidate();
        chatFlow.onAiReply(finalText, Date.now()); // 她答应的事入承诺账本（v1.11.0）
      }
    };

    this.streamHandle = ai.chatStream({
      settings: this.settings,
      messages: payloadMessages,
      onDelta: (piece, full) => { pending = full; },
      onFinish: (full) => finish(full, !full),
      onError: (reason, partial) => finish(partial, true)
    });
  },

  updateAiBubble(index, content, scroll) {
    const m = this.data.messages[index];
    const patch = { ["messages[" + index + "].content"]: content };
    // 流式双路径同步：renderList 里的 msg 副本也要跟着走
    if (this._renderIndex && m && this._renderIndex[m.id] !== undefined) {
      patch["renderList[" + this._renderIndex[m.id] + "].msg.content"] = content;
    }
    this.setData(patch);
    if (scroll) this.scrollBottom(true);
  },

  // 每轮成功回复后：照片描述（视图侧）+ 后台结算（编排层：精评/记忆/画像，静默）
  async consolidate() {
    if (this.consolidating) return;
    this.consolidating = true;
    try {
      await this.describeLatestPhoto();
      const res = await chatFlow.consolidateRound(
        this.settings,
        this.data.messages,
        this.llmAppraiseCount,
        this.consolidateCount
      );
      this.llmAppraiseCount = res.llmAppraiseCount;
      this.consolidateCount = res.consolidateCount;
      if (res.mood) this.mood = res.mood;
    } finally {
      this.consolidating = false;
    }
  },

  // 最近一张没描述过的照片 → 一句话描述写进消息 content（气泡显示+进上下文/记忆）
  async describeLatestPhoto() {
    const m = chatFlow.nextUndescribedPhoto(this.data.messages);
    if (!m) return;
    const b64 = await this.readPhotoBase64(m.imgPath);
    if (!b64) return;
    const desc = await ai.describePhoto(this.settings, b64);
    if (desc) {
      this.updateAiBubble(this.data.messages.indexOf(m), desc, false);
      store.saveHistory(this.data.messages);
      chatFlow.onPhotoDescribed(this.settings, desc); // 照片提炼入她的记忆账（v1.24.0，静默）
    }
  },

  // 两个交替锚点：内容增长时即使 id 不变也能持续滚到底（仅跟随状态才滚）
  scrollBottom(animate) {
    this.anchorFlip = !this.anchorFlip;
    if (!this.data.follow) return;
    this.setData({
      scrollInto: this.anchorFlip ? "anchor-a" : "anchor-b",
      scrollAnim: !!animate
    });
  },

  // chatgpt-web 模式：用户上滑取消跟随，下滑近底恢复；回到底部按钮随时可点
  onChatScroll(e) {
    const top = e.detail.scrollTop;
    const last = this._lastTop === undefined ? top : this._lastTop;
    const delta = top - last;
    this._lastTop = top;
    if (delta < -10) {
      if (this.data.follow) this.setData({ follow: false });
    } else if (delta > 10 && !this.data.follow) {
      const dist = e.detail.scrollHeight - top - 520; // 520≈视口高(rpx→px 折算后的保守值)
      if (dist < 80) this.setData({ follow: true });
    }
  },

  onToBottom() {
    this._lastTop = undefined;
    this.setData({ follow: true });
    this.scrollBottom(true);
  },

  // 失败气泡点击重试（chatgpt-web「重新生成」的 tap 版）
  onAiBubbleTap(e) {
    if (this.data.streaming) return;
    const id = e.currentTarget.dataset.id;
    const idx = this.data.messages.findIndex((m) => m.id === id);
    if (idx < 0) return;
    const msgs = this.data.messages;
    const m = msgs[idx];
    if (!m || m.role !== "ai" || !m.failed) return;
    const history = msgs.slice(0, idx);
    this.setData({ messages: history });
    this.rebuildView();
    store.saveHistory(history);
    this.requestAi(history);
  },

  // 长按复制消息
  onCopyMsg(e) {
    const id = e.currentTarget.dataset.id;
    const m = this.data.messages.find((x) => x.id === id);
    if (!m || !m.content || m.failed) return;
    wx.setClipboardData({ data: m.content });
  },
});
