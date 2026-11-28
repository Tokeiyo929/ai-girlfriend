// 微信同款联系人主页（v1.8.0）：她的静态名片 + 朋友圈/相册两个入口。
// 事实源铁律：名字/签名/老家/职业/生日全部取自 persona.PROFILE（文案即 CORE 自介原文），
// 页面不造人设文本；城市动态值用 geo.herCity 覆盖；心情用 mood.js 的五档档位名。
const persona = require("../../utils/persona");
const mood = require("../../utils/mood");
const geo = require("../../utils/geo");
const diary = require("../../utils/diary");
const store = require("../../utils/store");
const schedule = require("../../utils/schedule");
const strong = require("../../utils/strong");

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
    avatarSrc: "/assets/avatar.png",
    // 强提醒武装态（v1.418.0）：聊天详情同位开关，每次进页按窗刷新（超 3h 自动失效）
    strongOn: false
  },

  onShow() {
    const m = mood.loadMood();
    const g = geo.loadGeo();
    const arc = diary.loadArchive();
    const latest = arc.length ? arc[arc.length - 1] : null;
    const photos = store.loadGallery();
    this.setData({
      profile: persona.PROFILE,
      moodName: mood.moodTier(m).name,
      city: g.herCity || persona.PROFILE.region,
      latestDiary: latest ? "「" + latest.text + "」" : "还没有动态",
      photoThumbs: photos.slice(0, 3),
      photoCount: photos.length,
      herStatus: schedule.herStatus(new Date()),
      strongOn: strong.isArmed(strong.load(), Date.now())
    });
  },

  // 强提醒开关（v1.418.0，微信 聊天详情→强提醒 同构）：点行翻转，武装 3 小时窗，
  // 窗内她第一条消息在聊天页全屏提醒（consume 消费一次自动关，同微信提醒后自动关闭）
  onStrongToggle() {
    if (strong.isArmed(strong.load(), Date.now())) {
      strong.disarm();
      this.setData({ strongOn: false });
    } else {
      strong.arm(Date.now());
      this.setData({ strongOn: true });
    }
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
