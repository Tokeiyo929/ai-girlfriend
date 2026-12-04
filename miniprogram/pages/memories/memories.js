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
    // v1.640.0 账本回同步同族（窗前下标盲用收编）：行带 ts 身份下账，删除端重定位用
    const active = memory.loadMemory().map((m) => ({ text: m.text, stars: starsOf(m.w), ts: m.ts }));
    const past = memory.loadPast().map((m) => ({ text: m.text, until: m.until || "", ts: m.ts }));
    this.setData({ active, past });
  },

  // v1.640.0 账本回同步同族（窗前下标盲用收编）共用：按 text+ts 身份在当下账里定位——
  // 原位全同直接用，否则向外就近重定位（页面开着时后台提炼结算 v1.638 口/做梦整理落账，
  // onShow 渲染的下标错位）。text/ts 入账后不改（无编辑口），身份稳定。找不到=-1（窗里
  // 已被结算删掉/封存进过去账）
  locateMem(list, idx, text, ts) {
    const same = (m) => !!m && m.text === text && m.ts === ts;
    if (idx >= 0 && idx < list.length && same(list[idx])) return idx;
    for (let d = 1; d < list.length; d++) {
      if (idx - d >= 0 && same(list[idx - d])) return idx - d;
      if (idx + d < list.length && same(list[idx + d])) return idx + d;
    }
    return -1;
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
  // 与清空聊天那种不可逆大动作不是一个重量级。v1.640.0 账本回同步同族：删的是当下账里
  // text+ts 对上的那条（原位不符就近重定位），页面开着时后台提炼结算/做梦整理落账后
  // onShow 渲染的下标错位——盲删会错删邻居（手动删真删没痕迹，重启救不回）。找不到=
  // 这条在窗里已被结算删掉/封存，刷新回显当下账（意图已达成，静默）
  onDelete(e) {
    const d = e.currentTarget.dataset;
    const next = memory.loadMemory();
    const hit = this.locateMem(next, Number(d.index), d.text, d.ts == null ? null : Number(d.ts));
    if (hit < 0) {
      this.reload();
      return;
    }
    next.splice(hit, 1);
    memory.saveMemory(next);
    this.reload();
  },

  // 过去账本（她记得但已过时）：折叠收在现行记忆后面，删同款真删
  onTogglePast() {
    this.setData({ pastOpen: !this.data.pastOpen });
  },

  onDeletePast(e) {
    // v1.640.0 账本回同步同族：同 onDelete 口径——text+ts 身份重定位，找不到刷新回显
    const d = e.currentTarget.dataset;
    const next = memory.loadPast();
    const hit = this.locateMem(next, Number(d.index), d.text, d.ts == null ? null : Number(d.ts));
    if (hit < 0) {
      this.reload();
      return;
    }
    next.splice(hit, 1);
    memory.savePast(next);
    this.reload();
  }
});
