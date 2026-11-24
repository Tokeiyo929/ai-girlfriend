const config = require("../../utils/config");
const store = require("../../utils/store");
const ai = require("../../utils/ai");
const memory = require("../../utils/memory");

let msgSeq = 1;

Page({
  data: {
    messages: [],
    inputText: "",
    streaming: false,
    scrollInto: "",
    scrollAnim: false,
    personaName: ""
  },

  onLoad() {
    this.settings = config.loadSettings();
    this.applyPersona();
    // 载入历史并重排 id（保证页面内唯一、可恢复滚动锚点）
    const history = store.loadHistory().map((m, i) => Object.assign({}, m, { id: "m" + (i + 1) }));
    msgSeq = history.length + 1;
    this.setData({ messages: history });
    this.scrollBottom(false);
  },

  onShow() {
    // 从设置页回来后人设/接口配置可能变了
    this.applyPersona();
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
    const userMsg = { id: "m" + msgSeq++, role: "user", content: text };
    const messages = this.data.messages.concat(userMsg);
    this.setData({ messages, inputText: "" });
    store.saveHistory(messages);
    this.scrollBottom(true);
    this.requestAi(messages);
  },

  requestAi(history) {
    const aiMsg = { id: "m" + msgSeq++, role: "ai", content: "" };
    const aiIndex = this.data.messages.length;
    this.setData({ messages: this.data.messages.concat(aiMsg), streaming: true });
    this.scrollBottom(true);

    // 系统人设 + 最近 N 条（失败占位不进上下文）
    const limit = Math.max(2, this.settings.contextLimit || 20);
    const usable = history.filter((m) => !m.failed);
    const recent = usable.slice(-limit).map((m) => ({
      role: m.role === "user" ? "user" : "assistant",
      content: m.content
    }));
    const payloadMessages = [{
      role: "system",
      content: this.settings.personaPrompt + memory.memoryBlock(memory.loadMemory(), memory.loadProfile())
    }].concat(recent);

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
        ? (finalText || "呜……网络好像开小差了，稍后再试试？")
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
    this.setData({ ["messages[" + index + "].content"]: content });
    if (scroll) this.scrollBottom(true);
  },

  // 每轮成功回复后，后台提炼长期记忆（静默、不阻塞、失败即弃）；每 8 轮刷新一次用户画像
  consolidate() {
    if (this.consolidating) return;
    const usable = this.data.messages.filter((m) => !m.failed && m.content).slice(-6);
    if (!usable.length) return;
    const exchange = usable
      .map((m) => (m.role === "user" ? "他：" : "小雅：") + m.content)
      .join("\n");
    this.consolidating = true;
    const existing = memory.loadMemory();
    memory.consolidate(this.settings, existing, exchange).then((ops) => {
      this.consolidating = false;
      if (!ops || (!ops.add.length && !ops.del.length)) return;
      memory.saveMemory(memory.applyOps(existing, ops.add, ops.del));
      this.consolidateCount = (this.consolidateCount || 0) + 1;
      if (this.consolidateCount % 8 === 0) {
        memory
          .refreshProfile(this.settings, memory.loadProfile(), memory.loadMemory())
          .then((p) => p && memory.saveProfile(p));
      }
    });
  },

  // 两个交替锚点：内容增长时即使 id 不变也能持续滚到底
  scrollBottom(animate) {
    this.anchorFlip = !this.anchorFlip;
    this.setData({
      scrollInto: this.anchorFlip ? "anchor-a" : "anchor-b",
      scrollAnim: !!animate
    });
  }
});
