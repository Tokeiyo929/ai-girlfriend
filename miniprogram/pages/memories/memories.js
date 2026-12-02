const memory = require("../../utils/memory");

// 长期记忆管理页（v1.437.0，ChatGPT 记忆管理/LobeChat 记忆列表同构）：她每轮都看这份清单，
// 此前只有设置页一行条数、看不见内容更动不了。这里看全部（现行+过去账本）、手动补一条
//（教她新事实）、删记错的（ChatGPT 是「删除记忆」红字；微信删除会话同款单字确认）。
// 语义分工沿用 memory.js 两条线：AI 自动 del=封存过时留时间线；用户手动删=真删
//（记错了就没必要留痕）。默认重要级 3（memory.wOf 同档），重要度排序淘汰归 memory 管。
function starsOf(w) {
  const n = Math.round(Number(w));
  return "★".repeat(n >= 1 && n <= 5 ? n : 3);
}

Page({
  data: {
    active: [],
    past: [],
    pastOpen: false,
    draft: ""
  },

  onShow() {
    this.reload();
  },

  reload() {
    const active = memory.loadMemory().map((m) => ({ text: m.text, stars: starsOf(m.w) }));
    const past = memory.loadPast().map((m) => ({ text: m.text, until: m.until || "" }));
    this.setData({ active, past });
  },

  onDraft(e) {
    this.setData({ draft: e.detail.value });
  },

  // 手动补一条：教她新事实，下一轮注入即生效；空文案不进账本
  onAdd() {
    const text = String(this.data.draft || "").trim();
    if (!text) {
      wx.showToast({ title: "先写点她想记住的事", icon: "none" });
      return;
    }
    memory.saveMemory(memory.loadMemory().concat([{ text, w: 3, ts: Date.now() }]));
    this.setData({ draft: "" });
    this.reload();
    wx.showToast({ title: "她记下了", icon: "none" });
  },

  // 删现行条目：手动删=真删（记错的没留痕必要），不走红字二次确认——单项删除轻，
  // 与清空聊天那种不可逆大动作不是一个重量级
  onDelete(e) {
    const idx = e.currentTarget.dataset.index;
    const next = memory.loadMemory();
    if (idx < 0 || idx >= next.length) return;
    next.splice(idx, 1);
    memory.saveMemory(next);
    this.reload();
  },

  // 过去账本（她记得但已过时）：折叠收在现行记忆后面，删同款真删
  onTogglePast() {
    this.setData({ pastOpen: !this.data.pastOpen });
  },

  onDeletePast(e) {
    const idx = e.currentTarget.dataset.index;
    const next = memory.loadPast();
    if (idx < 0 || idx >= next.length) return;
    next.splice(idx, 1);
    memory.savePast(next);
    this.reload();
  }
});
