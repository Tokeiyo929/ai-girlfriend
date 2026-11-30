// 微信同款联系人主页（v1.8.0）：她的静态名片 + 朋友圈/相册两个入口。
// 事实源铁律：名字/签名/老家/职业/生日全部取自 persona.PROFILE（文案即 CORE 自介原文），
// 页面不造人设文本；城市动态值用 geo.herCity 覆盖；心情用 mood.js 的五档档位名。
const persona = require("../../utils/persona");
const mood = require("../../utils/mood");
const geo = require("../../utils/geo");
const diary = require("../../utils/diary");
const store = require("../../utils/store");
const schedule = require("../../utils/schedule");
const me = require("../../utils/me");

Page({
  data: {
    profile: {},
    moodName: "",
    city: "",
    latestDiary: "",
    photoThumbs: [],
    photoCount: 0,
    // 她的实时状态档（v1.408.0）：schedule.herStatus 粗粒度读数，每次进页刷新
    herStatus: null,
    // 头像图源：assets/avatar.png 存在即启用，加载失败回退灰人像 SVG（与聊天页/朋友圈同款兜底）
    avatarSrc: "",
    meAvatar: "",
    statusBarH: 44
  },

  onLoad() {
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.setData({ statusBarH: Number(win.statusBarHeight) || 44 });
  },

  onShow() {
    const m = mood.loadMood();
    const g = geo.loadGeo();
    const arc = diary.loadArchive();
    const latest = arc.length ? arc[arc.length - 1] : null;
    const photos = store.loadGallery();
    this.setData({
      profile: Object.assign({}, persona.PROFILE, { nickname: persona.PROFILE.nickname || persona.PROFILE.name, wechatId: persona.PROFILE.wechatId || 'xiaoya', phone: persona.PROFILE.phone || '未设置' }),
      meAvatar: me.displayMe().avatar,
      moodName: mood.moodTier(m).name,
      city: g.herCity || persona.PROFILE.region,
      latestDiary: latest ? "「" + latest.text + "」" : "还没有动态",
      photoThumbs: photos.slice(0, 3),
      photoCount: photos.length,
      herStatus: schedule.herStatus(new Date())
    });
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
    wx.navigateTo({ url: "/pages/call/call", fail() {} });
  },

  goMoments() {
    wx.navigateTo({ url: "/pages/moments/moments" });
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
