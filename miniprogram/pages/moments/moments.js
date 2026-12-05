// 她的朋友圈（v1.8.0 日记存档动态源 → v1.17.0 她发朋友圈 → v1.303.0 朋友圈原生化 →
// v1.411.0 双向互动 → v1.412.0 楼中楼回复）：三方混排倒序——她的动态（feed.load）、她的
// 心里话（diary.loadArchive，只读）、我的动态（momentsMine.load，自己发的图文，长按可删）。
// 她的动态可点赞/评论（微信同款「…」浮层），互动经 utils/feed 入账，她下次聊天由 chatFlow
// 注入块「看到」。v1.411.0 她给我动态点赞评论：每次刷新先过 utils/hermoments 决策（时间窗+
// 情绪档位+词表池，决策终身一次落 hr 账），有新互动落账 toast（微信「朋友赞了你的动态」
// 通知同构），她侧互动块渲染在她的动态互动块同款灰块里（like-line/cmt-line 复用）。
// v1.412.0 楼中楼回复：评论不再是单层——①她回复我在她动态下的评论（herreply.herReply，
// 落 feed 账 comments 尾部 reply:1）；②我长按她的评论「回复」我的动态楼中楼（momentsMine.
// addReply 落 reply:1），她可能回回一句（herreply.herAnswer 落 reply:2）。决策同终身一次，
// 刷新时过账；评论/回回行拼 label（「我 回复 TA：」微信同款句式（TA=personaName 显示名）），她的行长按弹
// 回复/复制菜单（微信同款）。
// v1.9.0 微信化：透明导航压封面、滚过封面后「朋友圈」标题浮现、头像图/emoji 兜底。
// v1.303.0：封面右下改本人（真微信封面署名是查看者）、右上相机发图文（最多 9 图）、
// 下拉刷新、评论名/点赞名用「我的资料」昵称（不再写死「他」）。
const config = require("../../utils/config");
const diary = require("../../utils/diary");
const feed = require("../../utils/feed");
const momentsMine = require("../../utils/momentsMine");
const me = require("../../utils/me");
const her = require("../../utils/her"); // 她的头像（v1.665.0）：封面署名/她侧帖子/我点赞行同源
const mood = require("../../utils/mood");
const hermoments = require("../../utils/hermoments");
const herreply = require("../../utils/herreply");
const store = require("../../utils/store");
const emoji = require("../../utils/emoji");
const ai = require("../../utils/ai");
const files = require("../../platform/files");

const PUB_MAX = 9; // 一次最多 9 图（微信同款）
const CMT_FOLD = 2; // 评论区折叠阈值（微信同款）：只显最新 2 条，多则「查看全部 N 条评论」
const COVER_DIR = files.root() + "/aigf_cover"; // 封面独立目录（temp 会失效必须拷；清账不碰，v1.466.0 背景口径同款）

Page({
  data: {
    name: "",
    meName: "我", // 本人昵称（我的资料；封面署名/评论名/点赞名用）
    meAvatar: "",
    items: [],
    empty: false,
    // 相册模式三态（v1.481.0 TA 相册 / v1.482.0 我的相册，微信同构）：""=混合时间流
    // （她的动态+我的动态+心里话混排），"her"=TA 的相册（只看她的动态），
    // "mine"=我的相册（只看我的动态含置顶，微信点自己封面头像→自己的相册同构）
    album: "",
    renderN: feed.RENDER_N, // 滚动加载窗口（v1.489.0，初始一页，onReachBottom 每次追加一页）
    editOpen: false, // 编辑浮层（v1.491.0，微信编辑朋友圈同构：textarea 预填原文）
    editKey: "",
    editText: "",
    statusBarH: 44,
    cameraRight: 100, // 相机右缘距屏幕右缘（onLoad 按胶囊实测，兜底 100px 让开胶囊）
    noticeRight: 142, // 铃铛右缘（相机左侧同款绝对定位，onLoad = cameraRight + 42）
    noticeOpen: false, // 互动通知浮层（v1.471.0，微信 朋友圈右上角消息 同构）
    noticeList: [],
    noticeUnread: 0,
    navSolid: false,
    menuKey: "", // 当前展开「…」浮层的动态 id
    commentKey: "", // 当前显示评论输入框的动态 id
    draft: "",
    replyIdx: null, // 楼中楼回复目标（v1.480.0）：她的动态下长按她的回复行→回复，落 feed.addReply
    replySnap: null, // 回复目标快照（v1.639.0 账本回同步同族）：{text, at, reply}，输入框分钟级窗里另一实例动过评论区时 send 端原位/重定位/放弃
    cmtPh: "评论", // 评论框占位（v1.480.0，微信回复时显「回复 xxx」同构）
    cmtFocus: false, // 底部评论栏自动聚焦（v1.500.0，微信点评论即弹键盘 同构）
    kbH: 0, // 键盘高度（v1.500.0）：评论栏 padding-bottom 顶起贴键盘
    detailKey: "", // 她的动态详情页（v1.510.0）：正文/「查看全部 N 条评论」进详情，空=关
    detail: null, // 详情视图对象（buildDetail 出：全文+时间+赞态+全量评论，列表同源）
    detailDraft: "",
    detailPh: "评论", // 详情页评论框占位（长按她的回复行→「回复 她」同 v1.480.0 口径）
    detailReplyIdx: null, // 详情页楼中楼回复目标（账层下标，null=普通评论）
    detailReplySnap: null, // 详情页回复目标快照（v1.639.0 同 replySnap 口径）
    detailFocus: false,
    detailKbH: 0,
    // 评论框表情面板（v1.516.0，微信评论框笑脸同构）：cmtEmojiOpen=面板态，emojiFor
    // 记录面板服务哪条评论栏（list/dt），分组数据与聊天页共用 utils/emoji.js，最近表情
    // 同 store 键（聊天页存的最近表情在朋友圈也熟）
    cmtEmojiOpen: false,
    emojiFor: "",
    emojiTab: 0,
    emojiGroups: emoji.EMOJI_GROUPS,
    recentEmojis: [],
    // 正文翻译（v1.517.0，微信长按动态文字→翻译 同构）：key→译文挂内存不落库（微信
    // 译文不持久，重进页面即消）；详情页与列表同 key 共用
    transMap: {},
    playKey: "", // 视频全屏播放页（v1.495.0，微信点视频封面进全屏 同构）：空=feed 封面态
    playSrc: "",
    heartKey: "", // 双击点赞红心动画挂的动态 key（v1.544.0，微信双击图片出红心 同构）：挂内存不落库
    // 头像图源：assets/avatar.png 存在即启用，加载失败回退灰人像 SVG（换头像只需丢一张图进 assets）
    avatarSrc: "",
    coverImage: "",
    // 发动态面板（相机入口）：文字 + 图片暂存 temp 路径预览，发表时才落盘
    pubOpen: false,
    pubClosing: false,
    pubText: "",
    pubFocus: false, // 长按相机纯文字快发（v1.506.0）才置 true 自动聚焦，轻点路径不抢焦点
    pubImages: [],
    pubVideo: "",
    pubLoc: null,
    pubVis: 0, // 可见范围（v1.485.0，微信发朋友圈「谁可以看」同构）：0=公开 / 1=私密仅自己可见
    visOpen: false, // 可见范围选择浮层（同半屏浮层家族）
    pubBusy: false
  },

  onUnload() {
    if (this._pubCloseTimer) clearTimeout(this._pubCloseTimer);
    if (this._imgTapTimer) clearTimeout(this._imgTapTimer);
    if (this._heartTimer) clearTimeout(this._heartTimer);
  },

  onLoad(options) {
    // 相册模式（v1.481.0 TA 相册，微信资料页点「朋友圈」同构；v1.482.0 我的相册，微信
    // 点自己封面头像→自己的相册 同构）：只认 her/mine 两个合法值，其余当混合流——
    // 相机/铃铛两种相册都隐藏（相册没有发动态口，铃铛是我的消息箱）
    if (options && (options.album === "her" || options.album === "mine")) {
      this.setData({ album: options.album });
    }
    this.setData({ recentEmojis: store.loadRecentEmojis() });
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    // 相机让位：右上角是系统胶囊（约 87px 宽），相机贴其左侧，按胶囊实测坐标算；
    // 铃铛（v1.471.0）再往左一格（相机 34px + 8px 间距）
    const mb = wx.getMenuButtonBoundingClientRect ? wx.getMenuButtonBoundingClientRect() : null;
    const cameraRight = mb && mb.left && win.windowWidth ? Math.max(8, win.windowWidth - mb.left + 8) : 100;
    this.setData({
      statusBarH: Number(win.statusBarHeight) || 44,
      cameraRight: cameraRight,
      noticeRight: cameraRight + 42
    });
  },

  onShow() {
    // 打开即看过（v1.540.0，微信发现页朋友圈红点 同构）：记下 lastRead 清资料页入口红点，
    // 点开就算看过（微信同款口径，不细到刷到哪条）
    store.saveMomentsLastRead(Date.now());
    const meInfo = me.displayMe();
    const mine = momentsMine.load();
    // 封面（v1.470.0，微信点封面可换同构）：自选封面优先，空串回落自动取我最新
    // 动态首图、再回落相册首图（v1.303.0 默认口径不变）；TA 相册（v1.481.0）不取
    // 我的封面——TA 的相册封面是 TA 的，没有她的封面账就不虚构，灰底默认即可；
    // 我的相册（v1.482.0）封面就是我的封面（微信自己的相册封面=自己的封面），照常取
    const coverImage = this.data.album === "her" ? "" : (store.loadMomentsCover() || (mine.length && mine[mine.length - 1].images && mine[mine.length - 1].images[0]
      ? mine[mine.length - 1].images[0]
      : ((store.loadGallery() || [])[0] || "")));
    // 名字（v1.431.0）：设置页「我的身份」同源 personaName（无性别默认 TA），不再吃
    // persona.PROFILE 虚构卡面——数字人的名字是可配置的显示名，不是代码里编的人。
    this.setData({ name: config.loadSettings().personaName || "TA", meName: meInfo.nickname, meAvatar: meInfo.avatar, coverImage });
    // 她的头像（v1.665.0）：封面署名头像/她侧帖子头像/我点赞行同源（资料页选图落盘）
    this.setData({ avatarSrc: her.loadAvatar() });
    // 状态尾巴（v1.515.0，微信状态延伸 同构：发状态的人头像右下小圆徽）——她此刻心情
    // emoji 常挂列表/详情头像右下（v1.514.0 profile 状态尾巴同族小号），我侧动态是我，不挂
    this.setData({ statusFace: mood.moodFace(mood.loadMood(), Date.now()).emoji });
    this.refresh();
  },

  // 下拉刷新（v1.303.0）：重排本地数据 + 惰性补做都在 refresh 里，无网络
  onPullDownRefresh() {
    this.refresh();
    wx.stopPullDownRefresh();
  },

  // 滚到底加载更多（v1.489.0，微信朋友圈无限滚动 同构）：renderN 每次追加一页
  //（feed.RENDER_N=60），refresh 的两本账截断都吃它——动态攒过一页后时间流下段
  // 就被截掉且无入口提示（只能在相册里翻老动态），微信同场景滚到底静默追加无 loading 行；
  // 截到头 slice 全量、再滚 items 不再变化自然收敛，无更多不加提示（微信同款）
  onReachBottom() {
    this.setData({ renderN: this.data.renderN + feed.RENDER_N });
    this.refresh();
  },

  // 铃铛入口（v1.471.0，微信 朋友圈右上角消息 同构）：打开浮层读通知账渲染，
  // 打开即全量置 read 清红点；文案微信同款句式（赞了你的动态/评论了你的动态：…/
  // 回复了你：…），署名用她的显示名（personaName 同源）
  onNoticeTap() {
    const list = store.loadMomentNotice();
    const her = this.data.name;
    const views = list.map((n) => ({
      postId: n.postId,
      kind: n.kind,
      text:
        n.kind === "like"
          ? her + "赞了你的动态"
          : n.kind === "comment"
            ? her + "评论了你的动态：" + n.text
            : her + "回复了你：" + n.text,
      time: this.fmtTime(n.ts)
    }));
    store.markMomentNoticeRead(list);
    this.setData({ noticeOpen: true, noticeList: views, noticeUnread: 0 });
  },

  // 收起通知浮层（微信返回键同款收窄为点遮罩）
  onNoticeClose() {
    this.setData({ noticeOpen: false });
  },

  // 点通知条定位回那条动态（微信同款跳转）：pageScrollTo 滚到 post 容器锚
  // id="p"+动态id（wxml 两本账共用一个锚名），浮层先收起再滚；落空守卫（v1.484.0）：
  // 列表只渲染最近 RENDER_N 条，通知指向更早的动态时锚不存在 pageScrollTo 静默失败
  // =点了没反应——先在 items 找到才滚，找不到 toast 提示、浮层保持打开可点别的
  // （已删动态的通知账层已连带清，走不到这里）
  onNoticeItemTap(e) {
    const id = e.currentTarget.dataset.postid;
    if (!id) return;
    const it = (this.data.items || []).find((x) => x.key === id);
    if (!it) {
      wx.showToast({ title: "这条动态不在列表里", icon: "none" });
      return;
    }
    this.setData({ noticeOpen: false });
    // 她侧动态一跳进详情页（v1.511.0，微信通知点开进对应动态详情 同构）——
    // 我侧动态无详情载体保持滚动定位（v1.484.0 守卫口径不变）
    if (it.kind === "post") this.openDetail(id);
    else wx.pageScrollTo({ selector: "#p" + id, duration: 300 });
  },

  // 轻点封面看大图（v1.496.0，微信朋友圈轻点封面→大图预览 同构）：wx.previewImage
  // 原生全屏可保存；TA 相册封面同样能看（微信 TA 的封面轻点也开大图，只是换不得）；
  // 没设封面（灰底默认）无事可看直接返回
  onCoverTap() {
    if (this.data.coverImage) wx.previewImage({ urls: [this.data.coverImage] });
  },

  // 长按封面换封面（v1.470.0 点封面换改 v1.496.0 长按换，微信朋友圈长按封面→换封面
  // 同构）：相册选一张拷进 /aigf_cover 独立目录（temp 路径会失效必须拷，pickChatBg
  // 同款家族），旧封面孤儿 unlink 不留文件堆——但只清封面目录下的（old 可能是自动借
  // 来的动态首图/相册图，绝不能动原文件），setData 即时生效不用重进页面
  onCoverEdit() {
    if (this.data.album === "her") return; // TA 的相册封面点不动（微信同款：TA 的封面不可换）；我的相册封面=我的封面可换
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["album"],
      success: (res) => {
        const tmp = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!tmp) return;
        const old = this.data.coverImage;
        const fsm = files.manager();
        fsm.mkdir({
          dirPath: COVER_DIR,
          recursive: true,
          complete: () => {
            const m = String(tmp).match(/\.([A-Za-z0-9]{1,4})$/);
            const dest = COVER_DIR + "/cover" + Date.now() + "." + (m ? m[1].toLowerCase() : "jpg");
            fsm.copyFile({
              srcPath: tmp,
              destPath: dest,
              success: () => {
                store.saveMomentsCover(dest);
                this.setData({ coverImage: dest });
                if (old && old !== dest && old.indexOf(COVER_DIR) === 0) {
                  fsm.unlink({ filePath: old, fail() {} });
                }
              },
              fail: () => wx.showToast({ title: "封面没存下来", icon: "none" })
            });
          }
        });
      }
    });
  },

  // 点封面头像进我的相册（v1.482.0，微信点自己朋友圈封面头像→自己的相册 同构）：
  // 混合流跳 ?album=mine（catchtap 已断冒泡不触发换封面）；TA 相册头像点不动（同 TA
  // 封面不可换口径）；已在我的相册不跳。微信同款入口：头像进相册，封面换封面
  onCoverAvatarTap() {
    if (this.data.album) return;
    wx.navigateTo({ url: "/pages/moments/moments?album=mine", fail() {} });
  },

  // 点评论人昵称进 TA 相册（v1.508.0，微信点评论人名字打开对方朋友圈 同构）：她的行进
  // 她的相册、我的行进我的相册（navigateTo 页面实例返回原生，onCoverAvatarTap 同款）；
  // catchtap 断 tap 冒泡，长按菜单（bindlongpress 在 cmt-line 容器）不受影响
  onCmtName(e) {
    const her = e.currentTarget.dataset.her;
    wx.navigateTo({ url: "/pages/moments/moments?album=" + (her ? "her" : "mine"), fail() {} });
  },

  // 透明导航压封面：封面快滚没时标题+灰底浮现（微信原生交互）；滚动即收「··」浮层
  onPageScroll(e) {
    const solid = e.scrollTop > 240; // 封面 560rpx ≈ 280px(375 画布)，留些余量提前切
    if (solid !== this.data.navSolid) this.setData({ navSolid: solid });
    if (this.data.menuKey) this.setData({ menuKey: "" }); // 微信滚动列表时弹层收起同款
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: "/pages/chat/chat" }) });
  },

  // 头像图加载失败 → 回退 emoji 色块
  onAvatarErr() {
    this.setData({ avatarSrc: "" });
  },

  // 点动态图片进全屏预览（v1.472.0 previewImage 改 v1.497.0 previewMedia，微信朋友圈
  // 点图同款 viewer 同构）：previewMedia 自带左右滑看全套/双指缩放/顶部「N/N」计数条
  // （previewImage 旧式 viewer 没有计数，长按保存链一样原生）——urls 吃 {url} 对象数组、
  // current 吃下标，我的动态和她的动态共用九宫格一块 wxml，data-key 定位 items 拿整组
  onPostImgTap(e) {
    const key = e.currentTarget.dataset.key;
    const ii = Number(e.currentTarget.dataset.ii) || 0;
    const it = (this.data.items || []).find((x) => x.key === key);
    const imgs = it && it.images && it.images.length ? it.images : null;
    if (!imgs) return;
    // 双击判定（v1.544.0，微信朋友圈双击图片点赞 同构）：只她的动态可双击（微信自己
    // 动态不能赞，我的动态单击照旧零延迟直开预览），300ms 内同图两击=双击；单击延迟
    // 260ms 等双击判定后再开预览（微信同款时序：双击优先，单击微延迟换判定）
    if (it.kind === "mine") {
      wx.previewMedia({ urls: imgs.map((u) => ({ url: u })), current: ii });
      return;
    }
    const now = Date.now();
    if (this._imgTapKey === key && now - this._imgTapAt < 300) {
      this._imgTapKey = "";
      clearTimeout(this._imgTapTimer);
      this.onImgDoubleTap(key);
      return;
    }
    this._imgTapKey = key;
    this._imgTapAt = now;
    clearTimeout(this._imgTapTimer);
    this._imgTapTimer = setTimeout(() => {
      this._imgTapKey = "";
      wx.previewMedia({ urls: imgs.map((u) => ({ url: u })), current: ii });
    }, 260);
  },

  // 双击图片点赞出红心（v1.544.0，微信朋友圈双击图片 同构）：红心从图组中央弹出放大
  // 消散（CSS 动画 0.7s，微信同款一闪而过）；未赞即赞（走浮层「赞」同一条账 feed.like，
  // likeNote 撤回口径不变），已赞只放动画不取消（微信双击不取消赞 同款）
  onImgDoubleTap(key) {
    const it = (this.data.items || []).find((x) => x.key === key);
    if (it && it.kind === "post" && !it.liked) {
      feed.like(key);
      this.refresh();
    }
    this.setData({ heartKey: key });
    clearTimeout(this._heartTimer);
    this._heartTimer = setTimeout(() => this.setData({ heartKey: "" }), 700);
  },

  // 点动态位置行开地图（v1.474.0，微信朋友圈点「所在位置」同构）：wx.openLocation
  // 真开内置地图大图+POI 详情+周边导航。坐标守卫同聊天页 onLocTap（v1.473.0）——
  // 手改 storage 可造出无坐标 loc（sanitize 只在带非法坐标时降级为纯文字），不可点不动
  onPostLocTap(e) {
    const key = e.currentTarget.dataset.key;
    const it = (this.data.items || []).find((x) => x.key === key);
    const loc = it && it.loc;
    if (!loc) return;
    const lat = Number(loc.lat);
    const lon = Number(loc.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    wx.openLocation({ latitude: lat, longitude: lon, name: loc.name || "", address: loc.address || "" });
  },

  refresh() {
    const now = Date.now();
    const tier = mood.moodTier(mood.loadMood()).key;
    // 她的动态（storage 顺序即时间序，只取最近 N 条）+ 心里话存档 + 我的动态，混排倒序
    // v1.412.0 楼中楼①：她回复我在她动态下的评论（决策终身一次，中了落 reply:1 贴我评论后）
    const replied = herreply.herReply(feed.load(), { now: now, tier: tier });
    if (replied.changed) feed.save(replied.list);
    const posts = replied.list.slice(-this.data.renderN).reverse(); // 截断吃 renderN（v1.489.0 滚动加载）
    const arc = diary.loadArchive();
    // v1.411.0 她给我动态点赞评论：先过决策账（时间窗+情绪档位，终身一次），有新互动
    // 落账持久化并 toast（微信「朋友赞了你的动态」通知同构）
    const reacted = hermoments.react(momentsMine.load(), {
      now: now,
      tier: tier
    });
    // v1.412.0 楼中楼②：她回回我的回复（我的回复无 ans 标记才决策，中了落 reply:2）
    const answered = herreply.herAnswer(reacted.list, { now: now, tier: tier });
    if (reacted.changed) momentsMine.save(reacted.list);
    if (answered.changed) momentsMine.save(answered.list);
    // toast 三态 + 楼中楼（v1.412.0）：只有回复没别的互动→「她回复了你的评论」，
    // 其他混着来走通用文案
    const repCount = replied.replyCount + answered.answerCount;
    // 相册模式（v1.481.0）静默：决策器照跑（她的楼中楼回复在相册里也要即时落账可见），
    // toast 是我动态的互动提醒不该在 TA 相册里弹，通知账照记
    if (!this.data.album && (reacted.changed || repCount > 0)) {
      let msg = "她给你的动态有了新互动";
      if (repCount > 0 && !reacted.changed) msg = "她回复了你的评论";
      else if (reacted.cmtCount && !reacted.likeCount && !repCount) msg = "她评论了你的动态";
      else if (reacted.likeCount && !reacted.cmtCount && !repCount) msg = "她赞了你的动态";
      wx.showToast({ title: msg, icon: "none" });
    }
    // 铃铛通知账（v1.471.0，微信 朋友圈右上角消息 同构）：三个决策器本轮新增互动
    // 插到账头（倒序渲染、裁 50 条），红点数 = 账里 read:0 条数；账单时间用她互动
    // 发生时刻（决策器 clamp 过的 ts），不是打开页面的时刻
    const noticeSaved = store.appendMomentNotice(store.loadMomentNotice(), [].concat(
      reacted.notices || [],
      replied.notices || [],
      answered.notices || []
    ));
    this.setData({ noticeUnread: noticeSaved.filter((n) => !n.read).length });
    const mine = answered.list.slice(-this.data.renderN).reverse(); // 截断吃 renderN（v1.489.0 滚动加载）
    const items = [];
    posts.forEach((p) => {
      // 楼中楼 label（v1.412.0，v1.508.0 拆 nameSeg/restSeg 供点名字进相册）：她的回复行
      // 是「她 回复 我：」，普通评论行「我：」；我的回复行「我 回复 她：」（v1.480.0）；
      // her=她的行（v1.479.0 长按删除分岔——我的行可删、她的行长按回复/复制）；
      // cidx=账层真实下标（v1.505.0 折叠切片后 wx:for index 会错位，回复/删除都以 cidx 打账层）
      const cmtsAll = (p.comments || []).map((c, i) => ({
        text: c.text,
        her: c.reply === 1 ? 1 : 0,
        cidx: i,
        nameSeg: c.reply === 1 ? this.data.name : this.data.meName,
        restSeg: c.reply === 1
          ? " 回复 " + this.data.meName + "："
          : c.reply === 2
            ? " 回复 " + this.data.name + "："
            : "："
      }));
      items.push({
        kind: "post",
        key: p.id,
        at: p.at,
        text: p.text,
        // 长文折叠（v1.478.0，微信朋友圈「全文/收起」同构）：超阈值（约六行）先折起，
        // open=1 展开；短文不挂折叠钮
        long: (p.text || "").length > 120,
        open: 0,
        liked: p.liked ? 1 : 0,
        // 评论区折叠（v1.505.0，微信「查看全部 N 条评论」同构）：超 2 条只显最新 2 条
        // （时间正序账取尾部）；v1.510.0「查看全部」钮跳详情页，cmtsAll 全量供详情全显
        comments: cmtsAll.length > CMT_FOLD ? cmtsAll.slice(-CMT_FOLD) : cmtsAll,
        cmtsAll: cmtsAll,
        cmtCount: cmtsAll.length,
        cmtMore: cmtsAll.length > CMT_FOLD ? 1 : 0
      });
    });
    // 我的动态：混合流混排；我的相册（v1.482.0，微信点自己封面头像→自己的相册 同构）
    // 全量入列含置顶（置顶分桶在下方照跑）；TA 相册（v1.481.0）只有她的动态，我的动态
    // /心里话不混排（微信 TA 相册只有 TA 自己的朋友圈）
    const showMine = !this.data.album || this.data.album === "mine";
    if (showMine) mine.forEach((p) => {
      items.push({
        kind: "mine",
        key: p.id,
        at: p.at,
        text: p.text,
        long: (p.text || "").length > 120, // 长文折叠（v1.478.0）同她侧口径
        open: 0,
        images: p.images || [],
        video: p.video || "",
        loc: p.loc || null,
        pinned: p.pinned ? 1 : 0,
        vis: p.vis ? 1 : 0, // 私密标（v1.485.0）：时间旁挂「仅自己可见」小锁标
        edited: p.edited ? 1 : 0, // 已编辑标（v1.486.0）：时间旁挂「已编辑」小字
        herLike: (p.hr && p.hr.like) || 0,
        // 楼中楼 label（v1.412.0）：我的回复行「我 回复 她：」、她的回回行「她 回复 我：」、
        // 她的评论行「她：」；hers=她的行才可长按回复
        herComments: ((p.hr && p.hr.comments) || []).map((c, i) => ({
          text: c.text,
          nameSeg: c.reply === 1 ? this.data.meName : this.data.name,
          restSeg:
            c.reply === 1
              ? " 回复 " + this.data.name + "："
              : c.reply === 2
                ? " 回复 " + this.data.meName + "："
                : "：",
          hers: c.reply !== 1 ? 1 : 0,
          cidx: i // 账层真实下标（v1.505.0 同她侧口径：全显无切片恒等于 index，统一语义）
        }))
      });
    });
    // 心里话存档只在混合流（我的相册/TA 相册都不混排，微信相册只有朋友圈动态）
    if (!this.data.album) arc.forEach((d) => {
      items.push({
        kind: "diary",
        key: "d" + d.date,
        at: this.tsOfDay(d.date),
        text: d.text,
        long: (d.text || "").length > 120, // 长文折叠（v1.478.0）同款口径
        open: 0
      });
    });
    items.sort((a, b) => b.at - a.at);
    // 置顶动态排最上（v1.477.0，微信长按自己朋友圈→置顶 同构）：时间序排完后稳定分桶，
    // 置顶的我的动态提到列表头、桶内保持时间倒序；微信同款置顶无任何标记只挪序
    const pinnedTop = items.filter((x) => x.pinned);
    const view = pinnedTop.length ? pinnedTop.concat(items.filter((x) => !x.pinned)) : items;
    view.forEach((it) => {
      it.time = this.fmtTime(it.at);
    });
    // 相册时间轴年份分组（v1.483.0，微信翻相册跨年显年份行 同构）：相册模式（TA 相册/
    // 我的相册）按 view 顺序逐条与前一条比年份，变化处挂 showYear（含首条）；混合流
    // 不分组——纯时间流微信同款，心里话/置顶不分家全走统一顺序
    if (this.data.album) {
      let prevY = null;
      view.forEach((it) => {
        const y = new Date(it.at || Date.now()).getFullYear();
        if (y !== prevY) {
          it.showYear = y;
          prevY = y;
        } else {
          it.showYear = 0;
        }
      });
    }
    this.setData({ items: view, empty: !view.length });
    // 详情页活着就同步重建（v1.510.0）：评论/赞落账后 refresh 重建列表，detail 跟着同源
    // 刷新（微信详情页停留时评论/赞即时可见同款）；动态没了（不该发生）顺手关门
    if (this.data.detailKey) {
      const d = this.buildDetail(this.data.detailKey);
      if (d) this.setData({ detail: d });
      else this.setData({ detailKey: "", detail: null });
    }
  },

  // "2026-11-25" → 当天中午的时间戳（心里话存档只有日期，取中午避免时区/临界）
  tsOfDay(s) {
    const p = String(s || "").split("-");
    if (p.length !== 3) return 0;
    return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 12).getTime();
  },

  // 今天 → "HH:MM"，昨天 → "昨天 HH:MM"，今年 → "M月D日"，往年带年份（微信同款）
  // 时间标签（v1.488.0 相对时间同构）：24 小时内显「刚刚/N分钟前/N小时前」（跨自然日
  // 立即落「昨天 HH:mm」——昨天 23:50 发的今天 00:05 看显「昨天 23:50」不显相对，
  // 微信同款边界），翻旧动态才落绝对日期（今年 M月D日 / 往年 年+M月D日）；
  // 动态时间轴与通知浮层时间共用（微信消息页时间同款相对化）
  fmtTime(ts) {
    if (!ts) return "";
    const d = new Date(ts);
    const now = new Date();
    const p2 = (n) => (n < 10 ? "0" + n : "" + n);
    const hm = p2(d.getHours()) + ":" + p2(d.getMinutes());
    const sameDay = (a, b) =>
      a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
    const diff = now.getTime() - ts;
    if (sameDay(d, now) && diff >= 0 && diff < 3600000) {
      if (diff < 60000) return "刚刚";
      return Math.floor(diff / 60000) + "分钟前";
    }
    if (sameDay(d, now) && diff >= 0 && diff < 86400000) return Math.floor(diff / 3600000) + "小时前";
    if (sameDay(d, new Date(now.getTime() - 86400000))) return "昨天 " + hm;
    const md = d.getMonth() + 1 + "月" + d.getDate() + "日";
    return d.getFullYear() === now.getFullYear() ? md : d.getFullYear() + "年" + md;
  },

  // 「…」浮层：再点收起；展开浮层时收起评论框（含楼中楼回复目标复位）
  onMenu(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ menuKey: this.data.menuKey === id ? "" : id, commentKey: "", draft: "", replyIdx: null, replySnap: null, cmtPh: "评论" });
  },

  // 点赞/取消（feed.like 内已处理 likeNote 撤回），收起浮层刷新视图
  onLike(e) {
    feed.like(e.currentTarget.dataset.id);
    this.setData({ menuKey: "" });
    this.refresh();
  },

  // 浮层里点「评论」→ 底部弹固定评论栏（v1.500.0，微信点评论底部弹输入 同构）：
  // 占位「评论」+回复目标复位，输入框自动聚焦，页面滚到该条动态（微信同款评论态可见）
  onComment(e) {
    const id = e.currentTarget.dataset.id;
    this.setData({ commentKey: id, menuKey: "", draft: "", replyIdx: null, replySnap: null, cmtPh: "评论", cmtFocus: true });
    wx.nextTick(() => {
      wx.pageScrollTo({ selector: "#p" + id, offset: -120, duration: 200, fail() {} });
    });
  },

  onDraft(e) {
    this.setData({ draft: e.detail.value });
  },

  // 发送评论（回车或点发送都走这里，v1.500.0 底部栏统一入口）；空串不入账。分岔：
  // 目标是我自己的动态→楼中楼回复链 onReplySend（momentsMine.addReply，v1.412.0 语义）；
  // replyIdx 有值=楼中楼回复她的回复（v1.480.0，feed.addReply），否则普通评论
  onCommentSend(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset.id) || this.data.commentKey;
    const it = this.data.items.find((x) => x.key === id);
    if (it && it.kind === "mine") {
      this.onReplySend({});
      return;
    }
    const t = (this.data.draft || "").trim();
    if (id && t) {
      // v1.639.0 带快照对位：输入框分钟级窗里另一实例动过评论区时，replyIdx 原位不符按
      // replySnap 重定位（回对楼），目标已删放弃不发（回复不落错楼）
      if (this.data.replyIdx != null) feed.addReply(id, this.data.replyIdx, t, null, this.data.replySnap);
      else feed.comment(id, t);
    }
    this.setData({ commentKey: "", draft: "", replyIdx: null, replySnap: null, cmtPh: "评论", cmtFocus: false, kbH: 0, cmtEmojiOpen: false, emojiFor: "" });
    this.refresh();
  },

  // 底部评论栏键盘高度（v1.500.0，微信评论栏顶在键盘上 同构）：input 键盘弹起/收起
  // 上报高度，栏用 padding-bottom 顶起（adjust-position 关掉页面顶起，栏自己贴键盘）
  onKbH(e) {
    this.setData({ kbH: (e.detail && e.detail.height) || 0 });
  },

  // 评论框表情（v1.516.0，微信评论框笑脸同构）：点栏内笑脸弹表情面板，键盘收起让位
  // （cmtFocus/detailFocus 落 false + kbH 归零，面板顶起评论栏同键盘位）；再点同一栏
  // 笑脸收面板，跨栏点按切服务对象。面板收起时评论发送/回车链零改
  onCmtEmoji(e) {
    const forBar = (e.currentTarget.dataset.for === "detail") ? "detail" : "list";
    const open = !this.data.cmtEmojiOpen || this.data.emojiFor !== forBar;
    this.setData({
      cmtEmojiOpen: open,
      emojiFor: open ? forBar : "",
      cmtFocus: false,
      detailFocus: false,
      kbH: 0,
      detailKbH: 0
    });
  },

  // 面板 mask 点击收（微信点空白处收键盘同款）
  onCmtEmojiClose() {
    this.setData({ cmtEmojiOpen: false, emojiFor: "" });
  },

  // 面板分类 tab（组首 emoji 作图标，聊天页 onEmojiTab 同款口径）
  onEmojiTab(e) {
    this.setData({ emojiTab: Number(e.currentTarget.dataset.tab) || 0 });
  },

  // 点选表情追加进当前草稿（emojiFor 决定落列表 draft 还是详情 detailDraft）并入最近
  // 表情账（store 键与聊天页共用）；面板不收，连点连插（微信表情键盘同款）
  onEmojiPick(e) {
    const emo = e.currentTarget.dataset.emoji;
    if (!emo || !this.data.cmtEmojiOpen) return;
    const recentEmojis = store.saveRecentEmoji(emo);
    if (this.data.emojiFor === "detail") {
      this.setData({ detailDraft: this.data.detailDraft + emo, recentEmojis });
    } else {
      this.setData({ draft: this.data.draft + emo, recentEmojis });
    }
  },

  // 长按她的动态评论区的评论行（v1.479.0 删除 + v1.480.0 回复，微信长按评论 同构菜单）：
  // 我的评论行弹「删除」（名下她的楼中楼回复连删——楼没了回复没处挂），我的回复行（reply:2）
  // 同走删除单删；她的回复行长按弹「回复/复制」——回复目标落 replyIdx，评论框占位
  // 「回复 她」（微信同款）
  onCmtPress(e) {
    const id = e.currentTarget.dataset.id;
    const idx = e.currentTarget.dataset.cidx;
    const post = this.data.items.find((x) => x.kind === "post" && x.key === id);
    // v1.510.0 改吃 cmtsAll：折叠切片（comments）用账层下标会错位——列表折叠态长按
    // 最新行拿不到菜单/旧行菜单错行，cmtsAll 全量才是 cidx 的正确坐标系
    const c = post && post.cmtsAll ? post.cmtsAll[idx] : null;
    if (!c) return;
    // v1.639.0 账本回同步同族：长按时从账层抓评论快照（确认弹窗/回复框是分钟级用户窗，
    // 窗里另一实例动过评论区则窗前下标错位——账层 text 与渲染行不符=渲染已陈旧，菜单不开）
    const fl = feed.load();
    const fp = fl.find((x) => x.id === id);
    const lc = fp && Array.isArray(fp.comments) ? fp.comments[idx] : null;
    if (!lc || lc.text !== c.text) return;
    const snap = { text: lc.text, at: lc.at, reply: lc.reply || 0 };
    if (e.currentTarget.dataset.her) {
      wx.showActionSheet({
        itemList: ["回复", "复制"],
        success: (res) => {
          if (res.tapIndex === 0) {
            this.setData({ commentKey: id, replyIdx: idx, replySnap: snap, cmtPh: "回复 " + this.data.name, draft: "", menuKey: "", cmtFocus: true });
          } else if (res.tapIndex === 1 && c.text) {
            wx.setClipboardData({ data: c.text });
          }
        }
      });
      return;
    }
    wx.showActionSheet({
      itemList: ["删除"],
      success: (res) => {
        if (res.tapIndex !== 0) return;
        wx.showModal({
          title: "删除这条评论？",
          confirmText: "删除",
          confirmColor: "#fa5151",
          success: (r) => {
            if (!r.confirm || !feed.removeComment(id, idx, snap)) return;
            this.refresh();
          }
        });
      }
    });
  },

  // 长按她的评论行（我的动态楼中楼，v1.412.0，微信长按评论同款菜单）：回复/复制。
  // 只有她的行可回（hers 标记），我的回复行不可回自己——我的行长按弹「删除」（v1.479.0，
  // 自己的楼自己清），她的评论/回回删不得
  onHerCmtPress(e) {
    const id = e.currentTarget.dataset.id;
    const idx = e.currentTarget.dataset.cidx;
    const post = this.data.items.find((x) => x.kind === "mine" && x.key === id);
    const c = post && post.herComments ? post.herComments[idx] : null;
    if (!c) return;
    // v1.639.0 账本回同步同族：长按时从账层抓快照（确认弹窗分钟级窗，窗里另一实例动过
    // 楼中楼则窗前下标错位），账层 text 与渲染行不符=渲染已陈旧，菜单不开
    const ml = momentsMine.load();
    const mp = ml.find((x) => x.id === id);
    const lc = mp && mp.hr && Array.isArray(mp.hr.comments) ? mp.hr.comments[idx] : null;
    if (!lc || lc.text !== c.text) return;
    const snap = { text: lc.text, ts: lc.ts, reply: lc.reply || 0 };
    if (e.currentTarget.dataset.hers) {
      // v1.494.0 楼主特权：我的动态长按她的评论/回回加「删除」（微信楼主可删自己动态下的
      // 别人评论 同构），回复/复制旧链零改
      wx.showActionSheet({
        itemList: ["回复", "复制", "删除"],
        success: (res) => {
          if (res.tapIndex === 0) {
            this.setData({ commentKey: id, draft: "", menuKey: "", cmtFocus: true, cmtPh: "回复" });
          } else if (res.tapIndex === 1 && c.text) {
            wx.setClipboardData({ data: c.text });
          } else if (res.tapIndex === 2) {
            wx.showModal({
              title: "删除这条评论？",
              confirmText: "删除",
              confirmColor: "#fa5151",
              success: (r) => {
                if (!r.confirm || !momentsMine.delHerComment(id, idx, snap)) return;
                this.refresh();
              }
            });
          }
        }
      });
      return;
    }
    wx.showActionSheet({
      itemList: ["删除"],
      success: (res) => {
        if (res.tapIndex !== 0) return;
        wx.showModal({
          title: "删除这条回复？",
          confirmText: "删除",
          confirmColor: "#fa5151",
          success: (r) => {
            if (!r.confirm || !momentsMine.delReply(id, idx, snap)) return;
            this.refresh();
          }
        });
      }
    });
  },

  // 发送楼中楼回复（回车或点发送都走这里，v1.412.0）；空串不入账，没楼可回拒发
  onReplySend(e) {
    const id = (e && e.currentTarget && e.currentTarget.dataset.id) || this.data.commentKey;
    const t = (this.data.draft || "").trim();
    if (id && t && !momentsMine.addReply(id, t)) {
      wx.showToast({ title: "没发出去", icon: "none" });
    }
    this.setData({ commentKey: "", draft: "", cmtFocus: false, kbH: 0 });
    this.refresh();
  },

  // ---- 发我的动态（v1.303.0，微信相机同构）----
  onCamera() {
    if (this._pubCloseTimer) {
      clearTimeout(this._pubCloseTimer);
      this._pubCloseTimer = null;
    }
    // 草稿恢复（v1.507.0，微信开发表页带回上次草稿 同构）：_pubDraft 会话内留存，
    // 恢复不清（再关再弹保存，发表成功才清）；跨冷启动 temp 图路径失效不落盘
    const d = this._pubDraft || null;
    this.setData({ pubOpen: true, pubClosing: false, pubText: d ? d.text : "", pubImages: d ? d.images : [], pubVideo: d ? d.video : "", pubLoc: d ? d.loc : null, visOpen: false, pubFocus: false }); // pubVis 不重置（v1.498.0，微信记住上次「谁可以看」选择 同构）
  },

  // 相机长按纯文字快发（v1.506.0，微信长按相机直接进纯文字输入 同构）：开面板并自动
  // 聚焦文字框（跳过先想配图的九宫格路径），focus 属性受控、关面板即归 false
  onCameraLong() {
    this.onCamera();
    this.setData({ pubFocus: true });
  },

  onPubCancel() {
    if (!this.data.pubOpen) return;
    const has = this.data.pubText.trim() || this.data.pubImages.length || this.data.pubVideo;
    if (!has) { this._closePub(); return; }
    // 取消保存草稿（v1.507.0，微信发表页取消弹「保存草稿/不保存」同构）：内容非空先确认，
    // 误触取消不再全丢——草稿留页面实例，下次开面板自动带回
    wx.showActionSheet({
      itemList: ["保存草稿", "不保存"],
      success: (res) => {
        if (res.tapIndex === 0) this._pubDraft = { text: this.data.pubText, images: this.data.pubImages, video: this.data.pubVideo, loc: this.data.pubLoc };
        this._closePub();
      }
    });
  },

  // 发表页动画收口（v1.507.0 从 onPubCancel 抽出）：关面板清四态+260ms 收场
  _closePub() {
    this.setData({ pubOpen: false, pubClosing: true, pubText: "", pubImages: [], pubVideo: "", pubLoc: null, visOpen: false, pubFocus: false });
    this._pubCloseTimer = setTimeout(() => {
      this._pubCloseTimer = null;
      this.setData({ pubClosing: false });
    }, 260);
  },

  onPubText(e) {
    this.setData({ pubText: e.detail.value });
  },

  // 选媒体（v1.469.0 微信相册混选同构：图片/视频都可选，选中视频即纯视频动态——
  // 图文/视频互斥，重选视频换视频、选图换图文）
  onPickImages() {
    if (this.data.pubBusy) return;
    wx.chooseMedia({
      count: this.data.pubVideo ? 1 : PUB_MAX - this.data.pubImages.length,
      mediaType: ["image", "video"],
      sizeType: ["compressed"],
      sourceType: ["album", "camera"],
      maxDuration: 30,
      success: (res) => {
        const files = res.tempFiles || [];
        const vid = files.find((f) => f.fileType === "video" && f.tempFilePath);
        if (vid) {
          this.setData({ pubVideo: vid.tempFilePath, pubImages: [] }); // 微信同款：视频动态不带图
          return;
        }
        const paths = files.map((f) => f.tempFilePath).filter(Boolean);
        this.setData({ pubImages: this.data.pubImages.concat(paths).slice(0, PUB_MAX), pubVideo: "" });
      }
    });
  },

  // 发布面板点已选图→大图预览（v1.501.0，微信发布页轻点图看大图 同构）：previewMedia
  // 吃整套已选图可左右滑看（与九宫格点图预览 v1.497.0 同组件），current 落下标；
  // 删除只走格内 × ——点图直接删图误触即丢（想看看结果图没了），微信同场景轻点从不删
  onPubPreview(e) {
    const i = e.currentTarget.dataset.index;
    wx.previewMedia({
      urls: this.data.pubImages.map((u) => ({ url: u })),
      current: i
    });
  },

  onPubRemove(e) {
    const i = e.currentTarget.dataset.index;
    const imgs = this.data.pubImages.slice();
    imgs.splice(i, 1);
    this.setData({ pubImages: imgs });
  },

  // 移除待发视频（v1.469.0，发表面板视频格 × 同款）
  onPubRemoveVideo() {
    this.setData({ pubVideo: "" });
  },

  // 所在位置（v1.474.0，微信发朋友圈「所在位置」行同构）：wx.chooseLocation 选真实 POI
  // 随动态落账，取消/关闭选点零改动；name/address 都空不收（防存空名脏位）
  onPubLoc() {
    wx.chooseLocation({
      success: (r) => {
        const name = String(r.name || "").trim() || String(r.address || "").trim();
        if (!name) return;
        this.setData({ pubLoc: { name: name, address: String(r.address || ""), lat: r.latitude, lon: r.longitude } });
      },
      fail: () => {} // 取消选点 = 保持原样（选过的不动，没选过依旧空）
    });
  },

  // 清掉已选位置（选中行 × 同 pub-cell 视频格 × 口径）
  onPubClearLoc() {
    this.setData({ pubLoc: null });
  },

  // 谁可以看（v1.485.0，微信发朋友圈「谁可以看」同构）：点行开选择浮层
  onPubVis() {
    this.setData({ visOpen: true });
  },

  // 选中可见范围（浮层选项行 data-vis）：落 pubVis 即收浮层——微信同款点完即回，发表时才生效
  onVisPick(e) {
    const vis = Number(e.currentTarget.dataset.vis) === 1 ? 1 : 0;
    this.setData({ pubVis: vis, visOpen: false });
  },

  onVisClose() {
    this.setData({ visOpen: false }); // 取消不改当前选择，只收浮层
  },

  // 发表：temp 图/视频落盘到 USER_DATA_PATH/aigf_moment/ 再入库混排（空文字+空图+空视频不发）
  onPubSend() {
    if (this.data.pubBusy) return;
    if (!this.data.pubText.trim() && !this.data.pubImages.length && !this.data.pubVideo) {
      wx.showToast({ title: "说点什么或配张图", icon: "none" });
      return;
    }
    this.setData({ pubBusy: true });
    momentsMine
      .add(this.data.pubText, this.data.pubImages, undefined, this.data.pubVideo, this.data.pubLoc, this.data.pubVis)
      .then(() => {
        this.setData({ pubOpen: false, pubClosing: true, pubText: "", pubImages: [], pubVideo: "", pubLoc: null, visOpen: false, pubFocus: false, pubBusy: false }); // pubVis 保持（v1.498.0，微信记住上次「谁可以看」同构）
        this._pubDraft = null; // 发表成功草稿清零（v1.507.0）
        this._pubCloseTimer = setTimeout(() => {
          this._pubCloseTimer = null;
          this.setData({ pubClosing: false });
        }, 260);
        this.refresh();
        // 发完回顶（v1.487.0，微信发完朋友圈回列表最上 同构）：新动态渲染在时间流顶部
        //（置顶分桶照旧最前），翻到中下部发表后停在原处=刚发的看不见，还以为自己没发出去；
        // duration:0 立即到位，微信同款无滚动动画
        wx.pageScrollTo({ scrollTop: 0, duration: 0 });
      })
      .catch(() => {
        this.setData({ pubBusy: false });
        wx.showToast({ title: "没发出去，再试一次", icon: "none" });
      });
  },

  // 长按热区上移整行（v1.476.0 修 v1.429.x 起的断形）：旧绝对定位铺满整行的删除热区把我侧
  // 点图预览（v1.472.0）/点位置地图（v1.474.0）/点头像全挡成死区——tap 命中最上层兄弟节点，
  // 子节点 handler 根本不触发。长按挂 .post 容器后 tap 天然落子节点；她侧长按无菜单 kind
  // 守卫 return（微信长按别人动态同款零动作）。mine 长按弹菜单（v1.477.0，微信长按自己
  // 朋友圈同款）：置顶（已置顶显「取消置顶」）/ 编辑（v1.486.0 微信 8.0.37 长按自己
  // 朋友圈可编辑文字 同构）/ 删除，删除走原确认链零改
  // 长按正文复制（v1.502.0，微信长按朋友圈文字弹复制 同构）：空文案无动作，setClipboardData
  // 自带「内容已复制」原生 toast；catchlongpress 已断容器冒泡，置顶/编辑/删除菜单只在
  // 容器空白/图/时间区长按出现
  // 长按正文菜单（v1.517.0，微信长按朋友圈文字弹「翻译/复制」同构）：翻译走
  // ai.translateText（聊天长按翻译 v1.199.0 同链），译文挂 transMap 灰字行显原文下，
  // 已显译文再点翻译=收起；复制保持 v1.502.0 直贴口径；译文内存不落库（微信同款）
  onTextCopy(e) {
    const it = this.data.items.find((x) => x.key === e.currentTarget.dataset.key);
    if (!it || !it.text) return;
    wx.showActionSheet({
      itemList: ["翻译", "复制"],
      success: (res) => {
        if (res.tapIndex === 0) {
          const transMap = Object.assign({}, this.data.transMap);
          if (transMap[it.key]) {
            delete transMap[it.key];
            this.setData({ transMap });
            return;
          }
          wx.showLoading({ title: "翻译中", mask: true });
          ai.translateText(config.loadSettings(), it.text).then((text) => {
            wx.hideLoading();
            if (!text) {
              wx.showToast({ title: "翻译失败", icon: "none" });
              return;
            }
            transMap[it.key] = text;
            this.setData({ transMap });
          });
        } else {
          wx.setClipboardData({ data: it.text });
        }
      },
      fail() {}
    });
  },

  onPostLongPress(e) {
    const it = this.data.items.find((x) => x.key === e.currentTarget.dataset.key);
    if (!it || it.kind !== "mine") return;
    const pinned = !!it.pinned;
    wx.showActionSheet({
      itemList: [pinned ? "取消置顶" : "置顶", "编辑", "删除"],
      success: (res) => {
        if (res.tapIndex === 0) {
          momentsMine.setPinned(it.key, !pinned);
          this.refresh();
        } else if (res.tapIndex === 1) {
          this.onEditMine(it);
        } else if (res.tapIndex === 2) {
          this.onDelMine({ currentTarget: { dataset: { id: it.key } } });
        }
      },
      fail() {}
    });
  },

  // 编辑动态文字（v1.486.0，微信长按自己朋友圈→编辑 同构；v1.491.0 收自定义浮层——
  // wx.showModal editable 无法预填原文，微信编辑朋友圈输入框里带原文改一字直接保存，
  // 复用 nt 面板家族：textarea 预填原文，保存走 momentsMine.edit 拒收 toast 保持浮层
  // 开着改，取消零改动。图/视频/位置/置顶/私密/她的互动账全保留（微信同款编辑只改文字））
  onEditMine(it) {
    this.setData({ editOpen: true, editKey: it.key, editText: it.text });
  },

  onEditText(e) {
    this.setData({ editText: e.detail.value });
  },

  onEditClose() {
    this.setData({ editOpen: false });
  },

  onEditSave() {
    if (!momentsMine.edit(this.data.editKey, this.data.editText)) {
      wx.showToast({ title: "没图没视频，得写点什么", icon: "none" });
      return; // 拒收浮层保持开着改（纯文字动态编成空条账层不收）
    }
    this.setData({ editOpen: false });
    this.refresh();
  },

  // 动态头像/署名进资料页（v1.476.0，微信朋友圈点头像进 TA 资料页 同构）：她的动态进她
  // 资料页（聊天页 goProfile 同款 profile 路由），我的动态进我的资料页（goMyProfile 同款
  // meinfo 路由），动态上点头像和点名字同页——微信同款两处都能点
  onPostAvatarTap(e) {
    wx.navigateTo({
      url: e.currentTarget.dataset.kind === "mine" ? "/pages/meinfo/meinfo" : "/pages/profile/profile",
      fail() {}
    });
  },

  // 回复框输入长按是文本编辑不弹删除（微信同款）：catchlongpress 断容器冒泡，空 handler
  onCmtLongStop() {},

  // 长文「全文/收起」（v1.478.0，微信朋友圈长文 同构）：翻 open 位后整表 setData——
  // 赞/评等其他动作走 refresh 重建 items 会回到折叠态（操作即回列表态，不跨动作记忆）
  onFoldTap(e) {
    const items = this.data.items;
    const idx = items.findIndex((x) => x.key === e.currentTarget.dataset.key);
    if (idx < 0 || !items[idx].long) return;
    items[idx].open = items[idx].open ? 0 : 1;
    this.setData({ items: items });
  },

  // 评论区折叠（v1.505.0 折叠语义保留，v1.510.0 钮改跳详情）：「查看全部 N 条评论」
  // 在微信同场景是打开动态详情页（详情页全显评论+底部评论框），不是原地展开——
  // cmtOpen 原地展开态退役，折叠仍显最新 2 条（refresh 重建回折叠态口径不变）
  onCmtAll(e) {
    this.openDetail(e.currentTarget.dataset.id);
  },

  // ===== 她的动态详情页（v1.510.0，微信点动态正文/「查看全部 N 条评论」进详情 同构）=====
  // 详情 = 全文（无折叠）+ 时间 + 赞行 + 全量评论（无折叠）+ 底部固定评论框（发送即
  // feed.comment/addReply 落账）。视图对象从 items（kind==='post'）同源构建，refresh
  // 尾部同步重建——列表与详情永远一份账层

  // 详情视图对象：评论吃 cmtsAll 全量（折叠语义只在列表层），时间沿用 fmtTime 文案
  buildDetail(key) {
    const it = this.data.items.find((x) => x.kind === "post" && x.key === key);
    if (!it) return null;
    // v1.546.0 详情页带媒体：images/video/loc 同账层字段直带（微信详情页 图组/视频/位置
    // 同构）——详情 key 就是列表 key，onPostImgTap/onVideoTap/onPostLocTap 按 key 找 items
    // 原链零改，双击红心 heartKey 同键复用
    return { key: it.key, text: it.text, time: it.time, liked: it.liked, comments: it.cmtsAll, cmtCount: it.cmtCount, images: it.images || null, video: it.video || "", loc: it.loc || null };
  },

  // 进详情：点正文（onPostText）/「查看全部 N 条评论」（onCmtAll）都走这；浮层/评论栏收净
  openDetail(id) {
    const d = this.buildDetail(id);
    if (!d) return;
    this.setData({
      detailKey: id, detail: d, detailDraft: "", detailPh: "评论", detailReplyIdx: null, detailReplySnap: null,
      detailFocus: false, detailKbH: 0, menuKey: "", commentKey: "", draft: "", replyIdx: null, replySnap: null, cmtFocus: false
    });
  },

  // 关详情：全量复位（微信左上返回同款，列表停留原位）
  closeDetail() {
    this.setData({
      detailKey: "", detail: null, detailDraft: "", detailPh: "评论", detailReplyIdx: null, detailReplySnap: null,
      detailFocus: false, detailKbH: 0
    });
  },

  // 点正文空白进详情（微信点动态文字开详情 同构）：只她侧动态（kind==='post'）——
  // 我的动态/心里话不涉（我的动态相册形态即详情态，心里话无评论区）；fold-btn/图集/
  // 视频封面/定位是 post-text 兄弟节点各自有自己的 tap，不冒泡进这里
  onPostText(e) {
    if (e.currentTarget.dataset.kind !== "post") return;
    this.openDetail(e.currentTarget.dataset.id);
  },

  // 详情页长按评论行（同列表 onCmtPress 口径）：我的评论行「删除」确认连删楼中楼，
  // 她的回复行「回复/复制」——回复目标落 detailReplyIdx，详情框占位「回复 她」
  onDetailPress(e) {
    const idx = e.currentTarget.dataset.cidx;
    const c = this.data.detail && this.data.detail.comments ? this.data.detail.comments[idx] : null;
    if (!c) return;
    // v1.639.0 账本回同步同族：长按时从账层抓快照（同列表 onCmtPress 口径），账层 text
    // 与渲染行不符=渲染已陈旧，菜单不开
    const fl = feed.load();
    const fp = fl.find((x) => x.id === this.data.detailKey);
    const lc = fp && Array.isArray(fp.comments) ? fp.comments[idx] : null;
    if (!lc || lc.text !== c.text) return;
    const snap = { text: lc.text, at: lc.at, reply: lc.reply || 0 };
    if (e.currentTarget.dataset.her) {
      wx.showActionSheet({
        itemList: ["回复", "复制"],
        success: (res) => {
          if (res.tapIndex === 0) {
            this.setData({ detailReplyIdx: idx, detailReplySnap: snap, detailPh: "回复 " + this.data.name, detailDraft: "", detailFocus: true });
          } else if (res.tapIndex === 1 && c.text) {
            wx.setClipboardData({ data: c.text });
          }
        }
      });
      return;
    }
    wx.showActionSheet({
      itemList: ["删除"],
      success: (res) => {
        if (res.tapIndex !== 0) return;
        wx.showModal({
          title: "删除这条评论？",
          confirmText: "删除",
          confirmColor: "#fa5151",
          success: (r) => {
            if (!r.confirm || !feed.removeComment(this.data.detailKey, idx, snap)) return;
            this.refresh();
          }
        });
      }
    });
  },

  // 详情页点赞/取消（赞行点击切换，微信详情页 ❤ 热区同款）：feed.like 内已处理
  // likeNote 撤回，refresh 尾部同步重建 detail 赞态
  onDetailLike() {
    if (!this.data.detailKey) return;
    feed.like(this.data.detailKey);
    this.refresh();
  },

  // 详情页滑切（v1.513.0，微信朋友圈详情左右滑切换相邻动态 同构）：横向手势在相邻
  // 动态间切换——左滑=列表下一条（时间更早），右滑=上一条（更新）；切换走 openDetail
  // 全量复位（评论框/回复目标/聚焦清零，微信切条同款），到头不动。竖向主导或位移
  // 不足不触发（不干扰 dt-body 纵向滚动）
  onDetailTouchStart(e) {
    const t = e.touches && e.touches[0];
    if (t) this._dtSwipe = { x: t.clientX, y: t.clientY };
  },

  onDetailTouchEnd(e) {
    const s = this._dtSwipe;
    this._dtSwipe = null;
    if (!s) return;
    const t = e.changedTouches && e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    const keys = this.data.items.filter((x) => x.kind === "post").map((x) => x.key);
    const idx = keys.indexOf(this.data.detailKey);
    if (idx < 0) return;
    const next = dx < 0 ? idx + 1 : idx - 1;
    if (next < 0 || next >= keys.length) return;
    this.openDetail(keys[next]);
  },

  onDetailDraft(e) {
    this.setData({ detailDraft: e.detail.value });
  },

  // 详情页评论框键盘高度（列表 cmt-bar v1.500.0 同款口径：栏自己贴键盘）
  onDetailKbH(e) {
    this.setData({ detailKbH: (e.detail && e.detail.height) || 0 });
  },

  // 详情页发送评论：replyIdx 有值=楼中楼回复（feed.addReply），否则普通评论（feed.comment）；
  // 空文案不入账；发送后清占位/回复目标/聚焦（微信发送后输入框复位同款），refresh 同步
  // 列表与 detail（键盘高度归零）
  onDetailSend() {
    const t = (this.data.detailDraft || "").trim();
    if (this.data.detailKey && t) {
      // v1.639.0 带快照对位（同列表发送口）：输入框窗里另一实例动过评论区，replyIdx 原位
      // 不符按 detailReplySnap 重定位（回对楼），目标已删放弃不发
      if (this.data.detailReplyIdx != null) feed.addReply(this.data.detailKey, this.data.detailReplyIdx, t, null, this.data.detailReplySnap);
      else feed.comment(this.data.detailKey, t);
    }
    this.setData({ detailDraft: "", detailPh: "评论", detailReplyIdx: null, detailReplySnap: null, detailFocus: false, detailKbH: 0, cmtEmojiOpen: false, emojiFor: "" });
    this.refresh();
  },

  // 视频动态点开（v1.495.0，微信点视频封面进全屏播放 同构）：feed 里 video 只当封面
  // （静帧无控件+播放钮 overlay），点封面才开全屏播放页（playKey 定位动态、playSrc 带
  // 源 autoplay）——feed 内联直播改成微信同款两段式，账层零改
  onVideoTap(e) {
    const id = e.currentTarget.dataset.id;
    const it = this.data.items.find((x) => x.key === id);
    if (!it || !it.video) return;
    this.setData({ playKey: id, playSrc: it.video });
  },

  onVideoClose() {
    this.setData({ playKey: "", playSrc: "" });
  },

  // 长按我的动态 → 删除（本地，图一并清）
  onDelMine(e) {
    const id = e.currentTarget.dataset.id;
    wx.showModal({
      title: "删除这条动态？",
      content: "删除后不可恢复",
      confirmText: "删除",
      confirmColor: "#fa5151",
      success: (res) => {
        if (!res.confirm) return;
        momentsMine.remove(id);
        this.refresh();
      }
    });
  }
});
