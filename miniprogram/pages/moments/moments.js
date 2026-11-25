// 她的朋友圈（v1.8.0 日记存档动态源 → v1.17.0 她发朋友圈）：feed.load 的动态（她晒的
// 生活）与 diary.loadArchive 的心里话混排倒序；动态可点赞/评论（微信同款「…」浮层），
// 心里话保持只读。互动经 utils/feed 入账，她下次聊天时由 chatFlow 注入块「看到」。
// 列表按时间倒序；下拉只做刷新视图，不做网络。
// v1.9.0 微信化：透明导航压封面、滚过封面后「朋友圈」标题浮现、头像图/emoji 兜底。
const persona = require("../../utils/persona");
const diary = require("../../utils/diary");
const feed = require("../../utils/feed");

Page({
  data: {
    name: "",
    items: [],
    empty: false,
    statusBarH: 20,
    navSolid: false,
    menuKey: "", // 当前展开「…」浮层的动态 id
    commentKey: "", // 当前显示评论输入框的动态 id
    draft: "",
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
    // 动态（storage 顺序即时间序，只取最近 N 条）+ 心里话存档，混排倒序
    const posts = feed.load().slice(-feed.RENDER_N).reverse();
    const arc = diary.loadArchive();
    const items = [];
    posts.forEach((p) => {
      items.push({
        kind: "post",
        key: p.id,
        at: p.at,
        text: p.text,
        liked: p.liked ? 1 : 0,
        comments: (p.comments || []).map((c) => ({ text: c.text }))
      });
    });
    arc.forEach((d) => {
      items.push({ kind: "diary", key: "d" + d.date, at: this.tsOfDay(d.date), text: d.text });
    });
    items.sort((a, b) => b.at - a.at);
    items.forEach((it) => {
      it.time = this.fmtTime(it.at);
    });
    this.setData({ items, empty: !items.length });
  },

  // "2026-11-25" → 当天中午的时间戳（心里话存档只有日期，取中午避免时区/临界）
  tsOfDay(s) {
    const p = String(s || "").split("-");
    if (p.length !== 3) return 0;
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 12).getTime();
  },

  // 今天 → "HH:MM"，昨天 → "昨天 HH:MM"，今年 → "M月D日"，往年带年份（微信同款）
  fmtTime(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    const now = new Date();
    const p2 = (n) => (n < 10 ? "0" + n : "" + n);
    const hm = p2(d.getHours()) + ":" + p2(d.getMinutes());
    const sameDay = (a, b) =>
      a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    if (sameDay(d, now)) return hm;
    if (sameDay(d, new Date(now.getTime() - 86400000))) return "昨天 " + hm;
    const md = d.getMonth() + 1 + "月" + d.getDate() + "日";
    return d.getFullYear() === now.getFullYear() ? md : d.getFullYear() + "年" + md;
  },

  // 「…」浮层：再点收起；展开浮层时收起评论框
  onMenu(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ menuKey: this.data.menuKey === id ? "" : id, commentKey: "", draft: "" });
  },

  // 点赞/取消（feed.like 内已处理 likeNote 撤回），收起浮层刷新视图
  onLike(e) {
    feed.like(e.currentTarget.dataset.id);
    this.setData({ menuKey: "" });
    this.refresh();
  },

  // 浮层里点「评论」→ 收起浮层展开输入框
  onComment(e) {
    this.setData({ commentKey: e.currentTarget.dataset.id, menuKey: "", draft: "" });
  },

  onDraft(e) {
    this.setData({ draft: e.detail.value });
  },

  // 发送评论（回车或点发送都走这里）；空串不入账
  onCommentSend(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset.id) || this.data.commentKey;
    const t = (this.data.draft || "").trim();
    if (id && t) feed.comment(id, t);
    this.setData({ commentKey: "", draft: "" });
    this.refresh();
  }
});
