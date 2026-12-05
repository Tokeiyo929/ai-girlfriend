// 我的收藏（v1.189.0，微信收藏同构）：长按消息存下来的独立副本清单。
// 清空聊天记录不清收藏；长按条目弹菜单（v1.194.0）：再发一次转发回聊天 / 删除（只删收藏副本，账本不动）。
// v1.451.0 多选合并收藏：聊天页多选「收藏」合成一张「[聊天记录]」卡收进来，点卡浮层逐条回看
// （微信多选「合并转发」同构收窄：项目内没有第二个会话可转，收藏夹当落点）。
// v1.452.0 语音收藏：长按语音→收藏把音拷进来（微信收藏列表语音条同款），点条即播再点即停。
const store = require("../../utils/store");
const config = require("../../utils/config");
const exporter = require("../../utils/exporter");
const { cleanDir } = require("../../utils/cleanup");
const handoffs = require("../../application/handoffs");
const files = require("../../platform/files");

// 收藏图目录：与聊天图（/aigf_chat）分开，清账本删不到这里
const DIR = files.root() + "/aigf_fav";

// 分类 tab（v1.533.0，微信收藏页顶部横滑 tab 同构）：全部/图片/视频/语音/文件/链接/歌曲/聊天记录/笔记。
// 名片/位置/纯文字在微信没有专属 tab（只混在「全部」里），kindOf 返回空串即归「全部」专属
const FAV_TABS = ["全部", "图片", "视频", "语音", "文件", "链接", "歌曲", "聊天记录", "笔记"];

function favKindOf(x) {
  if (x.imgPath) return "图片";
  if (x.videoPath) return "视频";
  if (x.voicePath) return "语音";
  if (x.file) return "文件";
  if (x.link) return "链接";
  if (x.song) return "歌曲";
  if (x.merged) return "聊天记录";
  if (x.note) return "笔记";
  return "";
}

// v1.639.0 账本回同步同族（窗前下标盲用收编）共用：按身份快照在当前收藏账里定位条目
// ——原位全同直接用，否则向外就近重定位（窗里另一实例增删把下标挤位）；savedAt 是
// 创建时间戳（改条/编辑都不动它），旧条缺 savedAt 走 role+content+ts 三元兜底（v1.632
// 搜索跳转同款，ts 同毫秒可撞按序兜）。找不到=-1（窗里已被删/整表清了）
function locateFav(favs, idx, snap) {
  if (!snap) return -1;
  const same = (f) => !!f && snap.savedAt != null && f.savedAt === snap.savedAt &&
    f.role === snap.role && f.content === snap.content;
  if (idx >= 0 && idx < favs.length && same(favs[idx])) return idx;
  for (let d = 1; d < favs.length; d++) {
    if (idx - d >= 0 && same(favs[idx - d])) return idx - d;
    if (idx + d < favs.length && same(favs[idx + d])) return idx + d;
  }
  const sameLegacy = (f) => !!f && snap.savedAt == null && f.savedAt == null &&
    f.role === snap.role && f.content === snap.content && (snap.ts == null || f.ts === snap.ts);
  for (let j = 0; j < favs.length; j++) {
    if (sameLegacy(favs[j])) return j;
  }
  return -1;
}

// 收藏可搜文字（v1.571.0，v1.568/570 占位不冒充可搜文字同家族）：五卡 content 是「[标签] 信息」
// 复合结构，标签前缀不进 hay——结构化字段（file.name/link.title+from/contact.name+role+line/
// location.name+address/song.title+artist）本就单独在 hay，标签字面命中是噪音（搜「文件」不该
// 命中每张文件收藏，微信收藏搜索按名字/标题搜）；纯占位（表情 [表情]/视频 [视频]/转写空 [语音]）
// 同样不冒充文字；文字/笔记收藏 content 原样可搜。合并卡逐条 text 快照无类型锚不动（剥前缀会误伤
// 手打「[xx]」开头的真文字）
function favTextOf(x) {
  if (x.file || x.link || x.contact || x.location || x.song) return "";
  if (x.content === "[表情]" || x.content === "[视频]") return "";
  if (x.voicePath && x.content === "[语音]") return "";
  return x.content;
}

Page({
  data: {
    items: [],
    keyword: "",
    favTab: "全部",
    tabs: FAV_TABS,
    mergeOpen: false,
    mergeWho: "",
    mergeCount: 0,
    mergeItems: [],
    linkOpen: false,
    linkCur: null,
    contactOpen: false,
    contactCur: null,
    fileOpen: false,
    fileCur: null,
    textOpen: false,
    textCur: null,
    playingFav: -1,
    playingMerge: -1, // 合并卡浮层里正在播的语音（v1.558.0）：-1=没播
    noteOpen: false,
    noteText: "",
    noteIdx: -1, // -1=新建，>=0=改清单里这条（orig 真实下标）
    noteSnap: null, // 笔记面板打开时的身份快照（v1.639.0 账本回同步同族）：{savedAt, ts, role, content}，保存端重定位用
    noteFocus: false
  },

  onShow() {
    this.refresh();
    // 存储卫生：清单里已不存在的收藏图清掉（长按删除只删记录会留下孤儿文件）。
    // 聊天记录卡（v1.451.0）的图挂在 merged[].imgPath，语音（v1.452.0）的音挂在
    // f.voicePath——都不在 f.imgPath 上，不收进 keepSet 会被当孤儿误删。
    // v1.558.0 合并卡内语音/视频本体挂 merged[].voicePath/videoPath，同坑同收
    const favs = store.loadFavorites();
    const keep = new Set();
    favs.forEach((f) => {
      if (f.imgPath) keep.add(f.imgPath);
      if (f.voicePath) keep.add(f.voicePath);
      if (f.videoPath) keep.add(f.videoPath);
      if (f.file && f.file.path) keep.add(f.file.path);
      (f.merged || []).forEach((x) => {
        if (x.imgPath) keep.add(x.imgPath);
        if (x.voicePath) keep.add(x.voicePath);
        if (x.videoPath) keep.add(x.videoPath);
      });
    });
    cleanDir(DIR, keep);
  },

  // 下拉刷新（v1.670.0，微信收藏页下拉刷新 同构）：重读本地清单走 refresh 同链（含存储卫生
  // 顺跑），无网络；moments 页 v1.303.0 同款三行体
  onPullDownRefresh() {
    this.refresh();
    wx.stopPullDownRefresh();
  },

  refresh() {
    const favs = store.loadFavorites();
    const items = favs.map((f, i) => ({
      orig: i, // 收藏数组真实下标：搜索过滤后 wx:for 的 index 不再等于它，删除/再发按 orig 定位不错位
      who: f.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
      when: exporter.fmtTime(f.savedAt || f.ts),
      content: f.content === "[语音]" || f.file || f.link || f.contact || f.location || f.song ? "" : f.content, // 占位不冒充文字（v1.446 语音分类页同口径），文件名走文件条、链接/名片/位置/歌曲标题走卡条、语音有转写才显字
      imgPath: f.imgPath,
      imageMime: f.imageMime || "",
      voicePath: f.voicePath || "",
      videoPath: f.videoPath || "",
      file: f.file || null,
      link: f.link || null,
      contact: f.contact || null,
      location: f.location || null,
      song: f.song || null,
      note: f.note || false,
      voiceSec: f.voiceSec || 0,
      merged: f.merged || null,
      mergeCount: f.merged ? f.merged.length : 0
    }));
    this._full = items;
    this.applyFilter();
  },

  // 搜索过滤（v1.457.0，微信收藏页搜索框同构）：输入即时过滤，命中任一可搜字段即留——
  // 文字/署名/链接标题与来源/文件名/名片名与角色与导语/位置名与地址/歌名与歌手/聊天记录卡逐条文本。
  // v1.571.0 占位收窄：content 经 favTextOf 过——占位标签/纯占位不冒充可搜文字（v1.568/570 家族）
  // 过滤只动展示数组，收藏账本不动。
  // v1.533.0 分类先筛：非「全部」时只留该 kind 条目，关键词在分类结果里再筛（微信同场景当前 tab 内搜同款）
  applyFilter() {
    const tab = this.data.favTab || "全部";
    const byTab = tab === "全部" ? (this._full || []) : (this._full || []).filter((x) => favKindOf(x) === tab);
    const kw = (this.data.keyword || "").trim().toLowerCase();
    if (!kw) {
      this.setData({ items: byTab });
      return;
    }
    const items = byTab.filter((x) => {
      // 首字段用 favTextOf（v1.571.0 占位收窄）：占位标签不冒充可搜文字，结构化字段承担真信息
      const hay = [
        favTextOf(x), x.who,
        x.link && x.link.title, x.link && x.link.from,
        x.file && x.file.name,
        x.contact && x.contact.name, x.contact && x.contact.role, x.contact && x.contact.line,
        x.location && x.location.name, x.location && x.location.address,
        x.song && x.song.title, x.song && x.song.artist
      ].concat((x.merged || []).map((m) => m.text || ""));
      return hay.some((s) => s && String(s).toLowerCase().indexOf(kw) >= 0);
    });
    this.setData({ items });
  },

  onSearchInput(e) {
    this.setData({ keyword: e.detail.value });
    this.applyFilter();
  },

  // 分类 tab（v1.533.0，微信收藏页顶部横滑 tab 同构）：点 tab 切分类重过滤；同 tab 再点不动（微信同款无重复刷新）
  onTabTap(e) {
    const tab = e.currentTarget.dataset.tab;
    if (!tab || tab === this.data.favTab) return;
    this.setData({ favTab: tab });
    this.applyFilter();
  },

  // 点收藏语音条即播（微信收藏语音条同款）：再点同一条即停；InnerAudioContext 惰性单例，
  // 播完/出错收态同聊天页 playVoiceOf 口径；文件被清时 toast 明示
  playFavVoice(e) {
    const index = e.currentTarget.dataset.index;
    const target = this.data.items[index];
    if (!target || !target.voicePath) return;
    if (this.data.playingFav === index) {
      this.stopAudio();
      this.setData({ playingFav: -1 });
      return;
    }
    if (!this.audio) {
      this.audio = wx.createInnerAudioContext();
      this.audio.onEnded(() => this.setData({ playingFav: -1, playingMerge: -1 })); // 同一音频单例服务两侧，播完两侧态都清
      this.audio.onError(() => {
        this.setData({ playingFav: -1, playingMerge: -1 });
        wx.showToast({ title: "语音已清理", icon: "none" });
      });
    }
    this.audio.stop();
    this.audio.src = target.voicePath;
    this.audio.play();
    this.setData({ playingFav: index });
  },

  stopAudio() {
    if (!this.audio) return;
    this.audio.stop();
    this.audio.destroy();
    this.audio = null;
  },

  onHide() {
    this.stopAudio();
    this.setData({ playingFav: -1 });
  },

  onUnload() {
    this.stopAudio();
  },

  // 点开聊天记录卡（v1.451.0，微信合并转发卡点开同构）：浮层逐条回看，role 左右分侧同聊天页；
  // 顶部署名用她的名字（卡是「我」收藏的，但对话是两个人的）；笔记条（v1.530.0）点开进编辑浮层；
  // 纯文字条（v1.669.0）点开进详情浮层
  openMerge(e) {
    const index = e.currentTarget.dataset.index;
    const target = this.data.items[index];
    if (target && target.note) return this.openNoteEdit(target.orig);
    // 纯文字收藏详情（v1.669.0，微信点开文字收藏→详情页 同构）：正文全文+时间+来源行——
    // 链接/名片/文件各有浮层读口（v1.455/456/562），纯文字此前点开落空 return 是家族里唯一
    // no-op 的 tap；编辑不在这里（长按菜单→编辑 v1.668 同微信详情页 ⋯→编辑 位次）
    if (target && target.content && !target.merged && !target.imgPath && !target.videoPath && !target.voicePath && !target.file && !target.link && !target.contact && !target.location && !target.song) {
      this.setData({ textOpen: true, textCur: { content: target.content, who: config.loadSettings().personaName || "TA", when: target.when } });
      return;
    }
    if (!target || !target.merged) return;
    this.stopAudio(); // 进浮层先收列表侧播放（playingFav 同清），一条音频链不双态
    this.setData({
      mergeOpen: true,
      mergeWho: config.loadSettings().personaName || "TA",
      mergeCount: target.mergeCount,
      playingFav: -1,
      mergeItems: target.merged.map((x) => ({ role: x.role, text: x.text, imgPath: x.imgPath, voicePath: x.voicePath || "", voiceSec: x.voiceSec || 1, videoPath: x.videoPath || "", song: x.song || null, ts: x.ts }))
    });
  },

  // 点浮层里的图全屏预览（聊天页 onPreviewImg 同链）：urls 收本卡全部图，current 指当前这张
  previewMergeImg(e) {
    const index = e.currentTarget.dataset.index;
    const urls = this.data.mergeItems.map((x) => x.imgPath).filter(Boolean);
    if (!urls.length || !this.data.mergeItems[index].imgPath) return;
    wx.previewMedia({ urls: urls.map((u) => ({ url: u })), current: Math.max(urls.indexOf(this.data.mergeItems[index].imgPath), 0) }); // v1.547.0 现代 viewer（朋友圈 v1.497.0 同款，自带 N/N 计数条）
  },

  // 点单条图片收藏全屏预览（v1.557.0，微信收藏页点图片进大图 同构）：此前 fav-img 无点击链，
  // 点图冒泡到 cell 的 openMerge 又被 merged 守卫直接 return——单条图片收藏点开零响应，
  // 想细看只能干瞪缩略图。merged 卡内点图已有 previewMergeImg，这条补齐单条侧；
  // catchtap 拦冒泡不干扰 cell 的长按菜单与笔记/聊天记录卡分支
  onFavImg(e) {
    const index = e.currentTarget.dataset.index;
    const target = this.data.items[index];
    if (!target || !target.imgPath) return;
    wx.previewMedia({ urls: [target.imgPath], current: 0 }); // 现代 viewer 同链（previewMergeImg v1.547.0 同款）
  },

  // 点浮层里的语音条即播（v1.558.0，微信合并转发卡语音条可点播 同构）：再点同条即停，
  // 与列表侧 playFavVoice 共用音频单例与收态链（onEnded/onError 双侧清），点条收浮层由 catchtap 拦住不误触
  playMergeVoice(e) {
    const index = e.currentTarget.dataset.index;
    const cur = this.data.mergeItems[index];
    if (!cur || !cur.voicePath) return;
    if (this.data.playingMerge === index) {
      this.stopAudio();
      this.setData({ playingMerge: -1 });
      return;
    }
    if (!this.audio) {
      this.audio = wx.createInnerAudioContext();
      this.audio.onEnded(() => this.setData({ playingFav: -1, playingMerge: -1 }));
      this.audio.onError(() => {
        this.setData({ playingFav: -1, playingMerge: -1 });
        wx.showToast({ title: "语音已清理", icon: "none" });
      });
    }
    this.audio.stop();
    this.audio.src = cur.voicePath;
    this.audio.play();
    this.setData({ playingMerge: index });
  },

  closeMerge() {
    this.stopAudio(); // 收浮层连音收（微信离开合并卡声音即停同款），浮层不跨收尾
    this.setData({ mergeOpen: false, mergeItems: [], playingMerge: -1 });
  },

  // 点开链接条（v1.455.0，聊天页链接卡浮层同构）：标题+来源+时间+豁免灰字——
  // 个人小程序不能跳外链（web-view 要企业主体，聊天页 v1.416.0 同款豁免），浮层替代跳转
  openFavLink(e) {
    const index = e.currentTarget.dataset.index;
    const target = this.data.items[index];
    if (!target || !target.link) return;
    this.setData({
      linkOpen: true,
      linkCur: { title: target.link.title, from: target.link.from, time: target.when }
    });
  },

  closeFavLink() {
    this.setData({ linkOpen: false, linkCur: null });
  },

  // 点开名片条（v1.456.0，聊天页点名片卡出导语同构）：浮层显名字+角色+她的一句导语——
  // 导语只在这浮层能看到，同 link 浮层豁免收窄手法
  openFavContact(e) {
    const index = e.currentTarget.dataset.index;
    const target = this.data.items[index];
    if (!target || !target.contact) return;
    this.setData({
      contactOpen: true,
      contactCur: { name: target.contact.name, role: target.contact.role, line: target.contact.line, time: target.when }
    });
  },

  closeFavContact() {
    this.setData({ contactOpen: false, contactCur: null });
  },

  // 点开文件条（v1.562.0，微信收藏页点文件条进详情 同构收窄）：此前 fav-file 一直没有点击链——
  // 点条冒泡到 cell 的 openMerge 又被 merged 守卫直接 return，零响应（v1.557.0 fav-img 同病），
  // 想看名字大小只能干瞪列表条。同链接（v1.455.0）/名片（v1.456.0）的浮层替代手法：
  // 聊天页文件预览页（v1.409.0）同构收窄——色块字标+名字+大小+收藏于+豁免灰字，
  // 不真开文档（个人小程序 openDocument 要真文件，聊天页同款豁免）；本体被清（deadFile）
  // 也照开——浮层只读收藏记录里的元信息，不读文件
  openFavFile(e) {
    const index = e.currentTarget.dataset.index;
    const target = this.data.items[index];
    if (!target || !target.file) return;
    this.setData({
      fileOpen: true,
      fileCur: { name: target.file.name, kind: target.file.kind, sizeKB: target.file.sizeKB, time: target.when }
    });
  },

  closeFavFile() {
    this.setData({ fileOpen: false, fileCur: null });
  },

  // 纯文字详情浮层收起（v1.669.0，同 link/contact/file 浮层家族口）：点遮罩收
  closeFavText() {
    this.setData({ textOpen: false, textCur: null });
  },

  // ---- 新建笔记（v1.530.0，微信收藏右上角 + 建笔记 同构）：收藏清单不再只是聊天消息的
  // 仓库——微信收藏页右上角 + 直接开笔记编辑器，写完存成清单一条，点条可再编辑。
  // 项目收窄：笔记只收文字（图片/位置等微信笔记附件不造），编辑用 lk-panel 家族居中窄卡
  onNoteNew() {
    this.setData({ noteOpen: true, noteText: "", noteIdx: -1, noteFocus: true, noteSnap: null });
  },

  openNoteEdit(orig) {
    const favs = store.loadFavorites();
    const f = favs[orig];
    // v1.668.0 放开纯文字收藏：微信长按文字收藏→编辑 进同款编辑器改字保存（保存端只改
    // content 不动 note 标志，纯文字收藏编辑后仍是纯文字收藏）；笔记点条进编辑原行为不动
    if (!f) return;
    // v1.639.0 账本回同步同族：面板打开时抓身份快照，保存端重定位用（面板是分钟级用户窗，
    // 窗里另一实例增删收藏后窗前下标错位——盲用会改错条或越界）
    this.setData({ noteOpen: true, noteText: f.content || "", noteIdx: orig, noteFocus: true,
      noteSnap: { savedAt: f.savedAt || null, ts: f.ts || null, role: f.role, content: f.content || "" } });
  },

  onNoteInput(e) {
    this.setData({ noteText: e.detail.value });
  },

  onNoteSave() {
    const t = (this.data.noteText || "").trim();
    if (!t) {
      wx.showToast({ title: "先写点内容", icon: "none" });
      return;
    }
    const favs = store.loadFavorites();
    if (this.data.noteIdx >= 0) {
      // v1.639.0 账本回同步同族：保存时重定位（原位不符按 noteSnap 就近找/三元兜底），
      // 找不到=窗里这条已被删，放弃本口不硬写错条（改稿口 v1.635 放弃落账同款）
      const hit = locateFav(favs, this.data.noteIdx, this.data.noteSnap);
      if (hit < 0) {
        wx.showToast({ title: "这条收藏已不在，未保存", icon: "none" });
        this.setData({ noteOpen: false, noteText: "", noteIdx: -1, noteFocus: false, noteSnap: null });
        this.refresh();
        return;
      }
      favs[hit].content = t; // 改条保住原收藏时刻
    }
    else favs.push({ role: "user", content: t, note: true, savedAt: Date.now() });
    store.saveFavorites(favs);
    this.setData({ noteOpen: false, noteText: "", noteIdx: -1, noteFocus: false });
    this.refresh();
    wx.showToast({ title: "已保存", icon: "none" });
  },

  closeNote() {
    this.setData({ noteOpen: false, noteText: "", noteIdx: -1, noteFocus: false, noteSnap: null });
  },

  // 长按菜单（v1.194.0，微信长按菜单形态）：再发一次（转发回聊天）/ 编辑（v1.668.0，微信
  // 长按文字收藏→编辑 同构——纯文字收藏与笔记进同款编辑浮层改字保存）/ 删除。
  // 只出删除的家族（再发无处可发或没有价值）：聊天记录卡（v1.451.0，整卡重发会原样灌回
  // 一遍对话）；她发的文件卡（v1.454.0，无本体再发只会发出空卡）；链接/名片/位置/歌曲
  // （v1.455.0/v1.456.0，项目内我侧没有这些消息形态，再发无处可发）
  onItemLongPress(e) {
    const index = e.currentTarget.dataset.index;
    const target = this.data.items[index];
    if (!target) return;
    const merged = !!target.merged;
    const deadFile = !!(target.file && !target.file.path);
    const onlyDelete = merged || deadFile || !!target.link || !!target.contact || !!target.location || !!target.song;
    // 编辑位（v1.668.0，微信长按文字收藏→编辑 同构）：只有纯文字与笔记可编——图片/视频/
    // 语音/文件/名片/位置/歌曲/表情各有本体或专属卡不可改字（微信同款：编辑只对文字收
    // 藏与笔记出），聊天记录卡整卡重灌不重编
    const canEdit = !merged && !target.imgPath && !target.videoPath && !target.voicePath && !target.file && !target.link && !target.contact && !target.location && !target.song && !!target.content;
    // v1.639.0 账本回同步同族：长按时抓身份快照（确认弹窗是分钟级用户窗，窗里另一实例
    // 增删收藏后窗前下标错位——盲 splice 删错条）
    const f0 = store.loadFavorites()[target.orig];
    const snap = f0 ? { savedAt: f0.savedAt || null, ts: f0.ts || null, role: f0.role, content: f0.content || "" } : null;
    const menu = onlyDelete ? ["删除"] : ["再发一次"];
    if (canEdit) menu.push("编辑");
    menu.push("删除");
    wx.showActionSheet({
      itemList: menu,
      success: (res) => {
        if (!onlyDelete && res.tapIndex === 0) this.resend(target);
        else if (canEdit && res.tapIndex === (onlyDelete ? -1 : 1)) this.openNoteEdit(target.orig);
        else if (res.tapIndex === menu.length - 1) this.removeItem(target.orig, snap);
      }
    });
  },

  // 再发一次（微信收藏→转发到聊天同构）：内容存进一次性交接键返回聊天页，
  // 由聊天页 onShow 消费发出；这里只交接不落库。
  // 语音（v1.452.0）：交接 voicePath/voiceSec/转写，聊天页拷回 /aigf_voice 走 pushVoice 常规链——
  // 想让她「再听一遍我念的这段话」，收藏音回到聊天文件生命周期
  resend(target) {
    handoffs.put("favResend", {
      content: target.content,
      imgPath: target.imgPath,
      imageMime: target.imageMime,
      sticker: target.sticker || false, // v1.572.0 表情收藏再发认回表情语义（consumeFavResend 分支）
      videoPath: target.videoPath || "",
      voicePath: target.voicePath || "",
      voiceSec: target.voiceSec || 0,
      file: target.file || null
    });
    // 再发一次回聊天页（v1.602.0 错页落空修直，v1.603.0 升栈深自适应 backToChat）：
    // 裸 navigateBack 只弹一层，资料页/朋友圈中转深栈进来的再发一次落不到聊天页——
    // 交接键挂在箱里，等下次聊天页 onShow 才兑现（隔天冷启后无主冒出一条他早忘了要
    // 转发的话）。微信转发完你就站在会话里，当场兑现。
    handoffs.backToChat();
  },

  // 删除：确认弹窗后只从收藏清单移除，不动聊天账本。snap=长按时身份快照（v1.639.0 账本
  // 回同步同族）：确认弹窗分钟级窗里另一实例增删过收藏则窗前下标错位——按快照重定位后
  // 剔除，找不到（窗里已被删/整表清了）放弃本口不硬删错条，refresh 回显当下账；snap 缺省
  //（undefined，无快照调用方/测试直调）走旧盲下标
  removeItem(index, snap) {
    wx.showModal({
      title: "删除收藏",
      content: "把这条从收藏里删掉？",
      success: (res) => {
        if (!res.confirm) return;
        const favs = store.loadFavorites();
        let i = index;
        if (snap !== undefined) {
          i = locateFav(favs, index, snap);
          if (i < 0) {
            this.refresh();
            return;
          }
        }
        favs.splice(i, 1);
        store.saveFavorites(favs);
        this.refresh();
        wx.showToast({ title: "已删除", icon: "none" });
      }
    });
  }
});
