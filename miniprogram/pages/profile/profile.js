// 微信同款联系人主页（v1.8.0）→ v1.431.0 数字人名片收口：persona.PROFILE 虚构卡面
// （签名/老家/职业/生日文案即「她的世界」自介原文）随其整体退役——名字吃设置页
// personaName（无性别默认 TA），微信号固定 aigf，地区/电话没有真数据就显示「未设置」；
// 照片/头像/各入口照旧（真账）。页面不造人设文本。
const config = require("../../utils/config");
const store = require("../../utils/store");
const her = require("../../utils/her"); // 她的头像（v1.665.0）：数据源与选图口
const mood = require("../../utils/mood");
const callBridge = require("../../utils/callBridge"); // 通话桥（v1.512.0）：通话收起中回那通电话
const feed = require("../../utils/feed"); // 她的动态账（v1.540.0 朋友圈入口红点判新用，纯读不补发）

// 状态赞 24h 生命周期（微信状态有效期同款口径）：同一条状态（同一 24h 窗口）赞过就不再响应
const STATUS_LIKE_WINDOW = 24 * 3600e3;

// 相对时间（状态卡时效行）：分钟/小时/天三档，刚更新按 1 分钟起
function relTime(ts, now) {
  const d = Math.max(0, now - ts);
  if (d < 3600e3) return Math.max(1, Math.round(d / 60e3)) + " 分钟前";
  if (d < 24 * 3600e3) return Math.round(d / 3600e3) + " 小时前";
  return Math.round(d / (24 * 3600e3)) + " 天前";
}

Page({
  data: {
    profile: {},
    city: "",
    photoThumbs: [],
    photoCount: 0,
    // 头像图源（v1.665.0 转正）：她的头像 her.js 数据源，加载失败回退灰人像 SVG
    //（与聊天页/朋友圈同款兜底）。此前 avatarSrc 兼容位永空、本页错误地 meAvatar（我的
    // 头像）优先——她的资料页挂我的头像归属错乱，随她头像源建成一并收回
    avatarSrc: "",
    statusBarH: 44,
    // 状态卡（v1.514.0，微信状态详情卡 同构）：点头像尾巴/心情行开卡，卡内赞一次落账
    statusOpen: false,
    statusLiked: false,
    statusTime: "",
    // 备注编辑浮层（v1.518.0，微信设置备注和标签 同构）：预填 personaName 即存即生效
    remarkOpen: false,
    remarkDraft: ""
  },

  onLoad() {
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    this.setData({ statusBarH: Number(win.statusBarHeight) || 44 });
  },

  onShow() {
    const name = config.loadSettings().personaName || "TA";
    const photos = store.loadGallery();
    // 心情可见化（v1.438.0，微信头像状态标同构）：两轴引擎一直在算但界面从没透出，
    // 这里把此刻心情翻成 emoji+人话挂朋友资料行。v1.514.0 起点行/点头像尾巴开状态卡
    //（不再 toast），卡内可赞；赞账 24h 内视为同一条状态已赞（微信状态 24h 生命周期口径）
    const m = mood.loadMood();
    const face = mood.moodFace(m, Date.now());
    const likeAt = store.loadStatusLikeAt();
    // 朋友圈入口红点（v1.540.0，微信发现页「朋友圈」项红点 同构）：她发过新动态
    //（feed 账最新条 at 晚于上次看过时刻）而我还没打开过朋友圈就亮；moments 打开即记
    // lastRead 清点，回页 onShow 重判自然熄。feed.load 是纯读账（补发在 chatFlow 聊天轮）
    const lastRead = store.loadMomentsLastRead();
    const posts = feed.load();
    this.setData({
      profile: { name: name, nickname: name, wechatId: "aigf", phone: "未设置" },
      avatarSrc: her.loadAvatar(),
      city: "未设置",
      photoThumbs: photos.slice(0, 3),
      photoCount: photos.length,
      moodFace: face,
      statusLiked: likeAt > 0 && Date.now() - likeAt < STATUS_LIKE_WINDOW,
      statusTime: relTime(Number(m.updatedAt) || Date.now(), Date.now()),
      momentsRed: posts.length > 0 && posts[posts.length - 1].at > lastRead
    });
  },

  // 点心情行/头像尾巴：开状态卡（v1.514.0 从 toast 升级，微信状态详情卡同构——
  // 大 emoji+词+说明+时效+赞），点遮罩关闭
  onMoodTap() {
    this.setData({ statusOpen: true });
  },

  onStatusClose() {
    this.setData({ statusOpen: false });
  },

  // 卡体拦截冒泡（catchtap 空处理）：只有点遮罩才关
  onStatusCardTap() {},

  // 状态卡「赞」（v1.514.0，微信状态卡点赞 同构）：落账时刻，24h 内一条状态只赞一次；
  // 她那边第一版只落账不回应（微信同场景点赞对方可见，这里「她看到」的叙事链留给后续）
  onStatusLike() {
    if (this.data.statusLiked) return;
    store.saveStatusLikeAt(Date.now());
    this.setData({ statusLiked: true });
  },

  // 设置备注和标签（v1.518.0，微信好友资料页 同构）：personaName 此前全局没有任何编辑
  // 入口（设置页无输入框，只有 config.js 默认值），微信里改称呼本来就在资料页设备注——
  // 备注即 personaName 显示名，保存后聊天顶/朋友圈署名随各页 onShow 重读全局同步。
  // 标签没有数据链，第一版只做备注，入口文案保留微信全称；清空备注=回默认 TA
  //（微信清备注恢复昵称同款语义，页面侧 || "TA" 口径）
  onEditRemark() {
    this.setData({ remarkOpen: true, remarkDraft: config.loadSettings().personaRemark || "" });
  },

  onRemarkDraft(e) {
    this.setData({ remarkDraft: e.detail.value });
  },

  onRemarkSave() {
    const draft = String(this.data.remarkDraft || "").trim();
    config.saveSettings({ personaRemark: draft });
    this.setData({
      remarkOpen: false,
      "profile.name": draft || "TA",
      "profile.nickname": draft || "TA"
    });
  },

  onRemarkClose() {
    this.setData({ remarkOpen: false });
  },

  // 资料页右上 ⋯ 菜单（v1.520.0，微信好友资料页 同构）：第一项「设置备注和标签」走
  // onEditRemark 同链（微信 ⋯ 菜单第一项同位）；加入黑名单/投诉无真账不造
  onMoreTap() {
    wx.showActionSheet({
      itemList: ["设置备注和标签"],
      success: (r) => {
        if (r.tapIndex === 0) this.onEditRemark();
      },
      fail() {}
    });
  },

  // 浮层面板拦冒泡（catchtap 空处理）：只有点遮罩才关
  onRemarkPanelTap() {},

  goBack() {
    wx.navigateBack({ fail() {} });
  },

  // 头像图加载失败 → 回退 emoji 色块
  onAvatarErr() {
    this.setData({ avatarSrc: "" });
  },

  // 点头像开大图预览（v1.519.0，微信点好友头像进头像大图 同构）：系统 previewImage 同形态
  // 可保存。v1.665.0 起头像有管理口：没设头像时 tap 直开选图（灰人像态预览无 URL），
  // 设过头像长按换图——微信联系头像不可换、她是自造 persona，同 meinfo 填写卡家族口径
  onAvatarPreview() {
    const src = this.data.avatarSrc;
    if (!src) return this.onAvatarChoose();
    wx.previewImage({ urls: [src], current: src });
  },

  // 选图→落盘→生效（v1.665.0）：chooseMedia 相册/拍摄一张，her.saveAvatar 落盘固定
  // 路径（temp 会失效必须拷），当页即时生效，其余页面回页 onShow 重读全链同步
  onAvatarChoose() {
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["album", "camera"],
      success: (res) => {
        const temp = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!temp) return;
        her.saveAvatar(temp).then((saved) => {
          if (saved) this.setData({ avatarSrc: saved });
        });
      }
    });
  },

  // 长按头像换图（v1.665.0）：同选图口，重选即覆盖
  onAvatarLongPress() {
    this.onAvatarChoose();
  },

  goChat() {
    wx.navigateBack({ fail: () => wx.redirectTo({ url: "/pages/chat/chat" }) });
  },

  goCall() {
    if (callBridge.backToCall()) return; // 通话收起中再点入口=回那通电话，不叠第二通（v1.512.0）
    callBridge.declineRinging(); // 拨出前收她的来电浮条（振铃中拨出=没接，v1.623.0 同 onPlusCall）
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
