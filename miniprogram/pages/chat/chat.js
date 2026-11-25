const config = require("../../utils/config");
const store = require("../../utils/store");
const ai = require("../../utils/ai");
const memory = require("../../utils/memory");
const { buildApiMessages } = require("../../utils/chatPayload");
const { buildChatView, nowBlock, shouldGreet } = require("../../utils/timeGroup");
const { cleanDir } = require("../../utils/cleanup");
const mood = require("../../utils/mood");
const trending = require("../../utils/trending");
const geo = require("../../utils/geo");

let msgSeq = 1;

// 聊天照片持久化目录：压缩后拷进来（temp 路径会失效），气泡显示与发给模型同一份
const fsm = wx.getFileSystemManager();
const CHAT_PHOTO_DIR = wx.env.USER_DATA_PATH + "/aigf_chat";

Page({
  data: {
    messages: [],
    renderList: [],
    inputText: "",
    streaming: false,
    scrollInto: "",
    scrollAnim: false,
    follow: true,
    personaName: ""
  },

  onLoad() {
    this.settings = config.loadSettings();
    this.applyPersona();
    // 情绪引擎：页面打开时先结算这段时间的自主衰减（v1.2.2 起漂移也挂这）
    this.mood = mood.refreshMood();
    // 旅行到点落地（v1.4.3）：在途时间够了她就"到了"，块里的城市随状态走
    const arrived = geo.tickTravel(geo.loadGeo());
    if (arrived) geo.saveGeo(arrived.geo);
    // geo×mood（v1.4.6）：在路上的兴奋/新鲜劲/坏天气，都是她此刻情绪的一部分
    const gg = geo.loadGeo();
    const gd = geo.geoMoodDelta(gg, geo.loadWeather());
    if (gd) {
      this.mood = mood.applyDelta(this.mood, gd, Date.now(), gd);
      mood.saveMood(this.mood);
    }
    // 顺手刷一下她"刷手机"看到的热点（异步不阻塞，失败静默；v1.3.0）+ 她所在城市的天气锚点（v1.4.5）
    trending.refresh();
    geo.refreshWeather(geo.loadGeo());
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
    this.mood = mood.refreshMood(); // 回到页面也算她"过了一段自己的时间"
    trending.refresh();
    this.maybeGreet();
  },

  // 隔了几小时回来，她先开口（时段+缺席+她此刻心情；一次页面生命周期最多一次，流式中不打断）
  maybeGreet() {
    if (this.greeted || this.data.streaming || this.unloaded) return;
    const msgs = this.data.messages;
    if (!msgs.length) return;
    const gap = shouldGreet(msgs[msgs.length - 1].ts, Date.now());
    if (!gap) return;
    // 深夜她真的睡了：不主动开口（不标记 greeted，早上醒来再开）
    if (mood.asleepNow(this.mood || mood.loadMood())) return;
    this.greeted = true;
    this.settleAbsence(); // 先结算被冷落，再按结算后的心情选语气
    const cur = this.mood || mood.loadMood();
    const pending = mood.pendingQuestion(msgs);
    const tone = mood.greetTone(cur, gap.hours);
    const life = mood.latestLifeTopic(cur); // 她自己的小事：主动分享的素材
    const gtopic = geo.openTopic(geo.loadGeo(), geo.loadWeather()); // 位置/愿望/天气素材（v1.4.7）
    const sysExtra =
      "（" + (pending ? "你们上次是你在等他回话，他一直没回。" : "") + tone +
      (life ? "另外，" + life + "，想分享的话自然带一句。" : "") +
      (gtopic ? "还有，" + gtopic + "，想说就自然提。" : "") + "）";
    this.requestAi(msgs, sysExtra);
  },

  // 缺席结算：他重新出现时按消失多久+她的问题是否被晾着扣情绪（一段缺席只结一次）
  settleAbsence() {
    const msgs = this.data.messages;
    if (!msgs.length) return;
    const last = msgs[msgs.length - 1].ts || 0;
    const gap = Date.now() - last;
    if (gap < 4 * 3600 * 1000) return;
    if (this._absenceSettledAt === last) return;
    this._absenceSettledAt = last;
    const delta = mood.absenceDelta(gap, mood.pendingQuestion(msgs));
    if (!delta) return;
    const cur = mood.refreshMood();
    this.mood = mood.applyDelta(cur, delta, Date.now(), delta);
    mood.saveMood(this.mood);
  },

  onUnload() {
    this.unloaded = true;
    if (this.streamHandle) this.streamHandle.abort();
  },

  applyPersona() {
    this.settings = config.loadSettings();
    this.setData({ personaName: this.settings.personaName || "小雅" });
    wx.setNavigationBarTitle({ title: this.settings.personaName || "小雅" });
  },

  onInput(e) {
    this.setData({ inputText: e.detail.value });
  },

  goGallery() {
    wx.navigateTo({ url: "/pages/gallery/gallery" });
  },

  goSettings() {
    wx.navigateTo({ url: "/pages/settings/settings" });
  },

  // 发照片给她看：chooseMedia → 压缩(1280)持久化 → 带图消息 → 请求
  sendPhoto() {
    if (this.data.streaming) return;
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["album", "camera"],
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
        // 给她看照片=分享，是正向互动（内容情绪等 vision 描述后 v1.2.7 再精评）
        const cur = mood.refreshMood();
        this.mood = mood.applyDelta(cur, { dv: 0.08, de: 0.05, dc: 0.3 }, Date.now(), { why: "他给她看了照片", src: "rule" });
        mood.saveMood(this.mood);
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
    this.settleAbsence(); // 直接发消息也可能隔了大半天
    this.trackMood(text);
    trending.refresh(); // 他提"最近很火的xx"之前保证榜单新鲜（异步，不阻塞）
    this.requestAi(messages);
  },

  // 情绪结算：先衰减时间账，再按规则评估这条消息的影响（静默，不阻塞聊天）
  trackMood(text) {
    const cur = mood.refreshMood();
    const delta = mood.appraiseRound(text, cur);
    this.mood = delta ? mood.applyDelta(cur, delta, Date.now(), delta) : cur;
    mood.saveMood(this.mood);
    // 位置事实规则层快判（v1.4.2）：他说"我在/搬到/回到某城"就更新他的城市（LLM 提炼兜底在 consolidate）
    const g = geo.loadGeo();
    const city = geo.userCityFromText(text);
    const next = geo.applyUserCity(g, city);
    // 愿望钩子（v1.4.4）：他聊到别城限定物+想去 → 她记下愿望（旅行/开话题素材）
    const wish = geo.wishFromText(text, g);
    const withWish = geo.addWish(next || g, wish);
    if (next || wish) geo.saveGeo(withWish);
  },

  async requestAi(history, sysExtra) {
    const aiMsg = { id: "m" + msgSeq++, role: "ai", content: "", ts: Date.now() };
    const aiIndex = this.data.messages.length;
    this.setData({ messages: this.data.messages.concat(aiMsg), streaming: true });
    this.rebuildView();
    this.scrollBottom(true);

    // 系统人设(含记忆/画像) + 最近 N 条；带图消息转 vision content 数组
    const limit = Math.max(2, this.settings.contextLimit || 20);
    const usable = history.filter((m) => !m.failed);
    const recent = usable.slice(-limit);
    const apiRecent = await buildApiMessages(recent, (p) => this.readPhotoBase64(p), 3);
    const lastUserMsg = history.slice().reverse().find((m) => m.role === "user" && m.content);
    const payloadMessages = [{
      role: "system",
      content:
        this.settings.personaPrompt +
        mood.moodBlock(mood.loadMood()) +
        mood.vibeBlock(mood.loadMood(), new Date()) +
        trending.block(Date.now()) +
        geo.placeBlock(geo.loadGeo()) +
        geo.cityBlock(geo.loadGeo(), lastUserMsg && lastUserMsg.content) +
        geo.weatherBlock(Date.now()) +
        nowBlock(new Date()) +
        memory.memoryBlock(memory.loadMemory(), memory.loadProfile()) +
        (sysExtra || "")
    }].concat(apiRecent);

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
      if (!failed) this.consolidate();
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

  // 每轮成功回复后，后台提炼长期记忆（静默、不阻塞、失败即弃）；每 8 轮刷新一次用户画像。
  // 照片轮：先让 vision 把照片说成一句话（写进气泡+账本），她才能跨会话记得你发过什么。
  async consolidate() {
    if (this.consolidating) return;
    this.consolidating = true;
    try {
      await this.describeLatestPhoto();
      // v1.2.7 每 6 轮 LLM 精评一次潜台词冲击（规则评估只抓字面；失败静默）
      this.llmAppraiseCount = (this.llmAppraiseCount || 0) + 1;
      if (this.llmAppraiseCount % 6 === 0) {
        const rev = this.data.messages.slice().reverse();
        const lastUser = rev.find((m) => m.role === "user" && m.content);
        const lastAi = rev.find((m) => m.role === "ai" && m.content && !m.failed);
        if (lastUser) {
          const delta = await mood.appraiseWithLlm(this.settings, lastUser.content, lastAi && lastAi.content, mood.loadMood());
          if (delta) {
            const cur = mood.refreshMood();
            this.mood = mood.applyDelta(cur, delta, Date.now(), delta);
            mood.saveMood(this.mood);
          }
        }
      }
      const usable = this.data.messages.filter((m) => !m.failed && m.content).slice(-6);
      if (!usable.length) return;
      const exchange = usable
        .map((m) => (m.role === "user" ? "他：" : "小雅：") + m.content)
        .join("\n");
      const existing = memory.loadMemory();
      const ops = await memory.consolidate(this.settings, existing, exchange);
      if (!ops || (!ops.add.length && !ops.del.length)) return;
      memory.saveMemory(memory.applyOps(existing, ops.add, ops.del));
      this.consolidateCount = (this.consolidateCount || 0) + 1;
      if (this.consolidateCount % 8 === 0) {
        memory
          .refreshProfile(this.settings, memory.loadProfile(), memory.loadMemory())
          .then((p) => p && memory.saveProfile(p));
      }
    } finally {
      this.consolidating = false;
    }
  },

  // 最近一张没描述过的照片 → 一句话描述写进消息 content（气泡显示+进上下文/记忆）
  async describeLatestPhoto() {
    const msgs = this.data.messages;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (!m.imgPath) continue;
      if (m.content || m.failed) return; // 已描述过/失败的不重复
      const b64 = await this.readPhotoBase64(m.imgPath);
      if (!b64) return;
      const desc = await ai.describePhoto(this.settings, b64);
      if (desc) {
        this.updateAiBubble(i, desc, false);
        store.saveHistory(this.data.messages);
      }
      return;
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
