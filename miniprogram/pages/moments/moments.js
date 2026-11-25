// 她的朋友圈（v1.8.0）：日记存档当动态源（diary.loadArchive），头像是她自己的小名片。
// 列表按日期倒序（archive push 顺序即时间序，渲染时反转）；下拉只做刷新视图，不做网络。
// v1.9.0 微信化：透明导航压封面、滚过封面后「朋友圈」标题浮现、头像图/emoji 兜底。
const persona = require("../../utils/persona");
const diary = require("../../utils/diary");

Page({
  data: {
    name: "",
    items: [],
    empty: false,
    statusBarH: 20,
    navSolid: false,
    // 头像图源：assets/avatar.png 存在即启用，加载失败回退 🌸（换头像只需丢一张图进 assets）
    avatarSrc: "/assets/avatar.png"
  },

  onLoad() {
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.setData({ statusBarH: win.statusBarHeight || 20 });
  },

  onShow() {
    this.setData({ name: persona.PROFILE.name });
    this.refresh();
  },

  // 透明导航压封面：封面快滚没时标题+灰底浮现（微信原生交互）
  onPageScroll(e) {
    const solid = e.scrollTop > 240; // 封面 560rpx ≈ 280px(375 画布)，留些余量提前切
    if (solid !== this.data.navSolid) this.setData({ navSolid: solid });
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: "/pages/chat/chat" }) });
  },

  // 头像图加载失败 → 回退 emoji 色块
  onAvatarErr() {
    this.setData({ avatarSrc: "" });
  },

  refresh() {
    const arc = diary.loadArchive();
    const items = arc
      .slice()
      .reverse()
      .map((d, i) => ({
        key: "p" + (arc.length - i),
        date: this.fmtDate(d.date),
        text: d.text
      }));
    this.setData({ items, empty: !items.length });
  },

  // "2026-11-25" → "11月25日"；当年之外显示年份
  fmtDate(key) {
    const p = String(key || "").split("-");
    if (p.length !== 3) return key;
    const now = new Date();
    const yearPart = Number(p[0]) === now.getFullYear() ? "" : p[0] + "年";
    return yearPart + Number(p[1]) + "月" + Number(p[2]) + "日";
  }
});
