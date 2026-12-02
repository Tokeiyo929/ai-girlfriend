// 微信同款联系人主页（v1.8.0）→ v1.431.0 数字人名片收口：persona.PROFILE 虚构卡面
// （签名/老家/职业/生日文案即「她的世界」自介原文）随其整体退役——名字吃设置页
// personaName（无性别默认 TA），微信号固定 aigf，地区/电话没有真数据就显示「未设置」；
// 照片/头像/各入口照旧（真账）。页面不造人设文本。
const config = require("../../utils/config");
const store = require("../../utils/store");
const me = require("../../utils/me");
const mood = require("../../utils/mood");
const callBridge = require("../../utils/callBridge"); // 通话桥（v1.512.0）：通话收起中回那通电话

Page({
  data: {
    profile: {},
    city: "",
    photoThumbs: [],
    photoCount: 0,
    // 头像图源：meAvatar 优先（我的资料），avatarSrc 兼容位保留，加载失败回退灰人像
    // SVG（与聊天页/朋友圈同款兜底）
    avatarSrc: "",
    meAvatar: "",
    statusBarH: 44
  },

  onLoad() {
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.setData({ statusBarH: Number(win.statusBarHeight) || 44 });
  },

  onShow() {
    const name = config.loadSettings().personaName || "TA";
    const photos = store.loadGallery();
    // 心情可见化（v1.438.0，微信头像状态标同构）：两轴引擎一直在算但界面从没透出，
    // 这里把此刻心情翻成 emoji+人话挂朋友资料行；点行看一句说明（系统知道的，人也要知道）
    const face = mood.moodFace(mood.loadMood(), Date.now());
    this.setData({
      profile: { name: name, nickname: name, wechatId: "aigf", phone: "未设置" },
      meAvatar: me.displayMe().avatar,
      city: "未设置",
      photoThumbs: photos.slice(0, 3),
      photoCount: photos.length,
      moodFace: face
    });
  },

  // 点心情行：全文+一句说明（会随聊天起落、也会慢慢回到她自己的底色）
  onMoodTap() {
    const f = this.data.moodFace || {};
    wx.showToast({ title: (f.line || "平静") + "（从你们聊天里来，会慢慢回到她自己的底色）", icon: "none", duration: 2600 });
  },

  goBack() {
    wx.navigateBack({ fail() {} });
  },

  // 头像图加载失败 → 回退 emoji 色块
  onAvatarErr() {
    this.setData({ avatarSrc: "" });
  },

  goChat() {
    wx.navigateBack({ fail: () => wx.redirectTo({ url: "/pages/chat/chat" }) });
  },

  goCall() {
    if (callBridge.backToCall()) return; // 通话收起中再点入口=回那通电话，不叠第二通（v1.512.0）
    wx.navigateTo({ url: "/pages/call/call", fail() {} });
  },

  goMoments() {
    // TA 的朋友圈相册（v1.481.0，微信资料页点「朋友圈」同构）：带 album=her 打开相册
    // 模式（只看她的动态带她的署名封面），不再是混合时间流
    wx.navigateTo({ url: "/pages/moments/moments?album=her" });
  },

  goGallery() {
    wx.navigateTo({ url: "/pages/gallery/gallery" });
  },

  // 查找聊天内容（v1.188.0，微信聊天信息→查找聊天记录同构）
  goSearch() {
    wx.navigateTo({ url: "/pages/search/search" });
  },

  // 我的收藏（v1.189.0，微信收藏同构）
  goFavorites() {
    wx.navigateTo({ url: "/pages/favorites/favorites" });
  },

  goSettings() {
    wx.navigateTo({ url: "/pages/settings/settings" });
  }
});
