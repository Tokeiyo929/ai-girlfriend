const config = require("../../utils/config");
const store = require("../../utils/store");
const ai = require("../../utils/ai");
const { buildChatView, label: timeLabel, firstLink } = require("../../utils/timeGroup");
const mdParse = require("../../utils/markdown");
const { cleanDir } = require("../../utils/cleanup");
const chatFlow = require("../../utils/chatFlow");
const game = require("../../utils/dice");
const lorebook = require("../../utils/lorebook");
const hisData = require("../../utils/hisData");
const tts = require("../../utils/tts");
const asr = require("../../utils/asr");
const meStore = require("../../utils/me");
const herStore = require("../../utils/her"); // 她的头像（v1.665.0）
const { EMOJI_GROUPS, EMOJIS, isPureEmoji } = require("../../utils/emoji");
const reminder = require("../../utils/reminder"); // 消息提醒（v1.415.0，微信长按消息→提醒 同构）
const days = require("../../utils/days"); // 纪念日账（v1.442.0）；v1.443.0 当天提醒条走 banner()
const myfile = require("../../utils/myfile"); // 我发文件（v1.450.0，微信 ⊕→文件 同构）：kind 角标+注入语
const contactBook = require("../../utils/contact"); // 我推荐名片（v1.458.0，微信 ⊕→名片 同构）：可推的人就是人物志 friends 卷五人
const songBook = require("../../utils/song"); // 我分享歌曲（v1.459.0，微信 ⊕→音乐 同构）：可发的就是人物志歌单四首，同名片双向用卷宗口径
const chatSession = require("../../application/chatSession");
const handoffs = require("../../application/handoffs");
const callBridge = require("../../utils/callBridge"); // 通话桥（v1.512.0）：栈内找通话页实例+回到通话
const messageComposer = require("../../application/messageComposer");
const chatLifecycle = require("../../application/chatLifecycle");
const files = require("../../platform/files");
const REM_TICK_MS = 30 * 1000; // 提醒到点扫描步长（v1.415.0）：前台 30s 扫一次，离开页面 onShow 补扫

// 关键词彩蛋（v1.531.0，微信聊天关键词特效同构）：文字命中关键词全屏表情雨——
// 「么么哒」亲亲雨、「生日快乐/happy birthday」蛋糕雨、「想你了」星星雨（微信 8.x
// 仍在生效的经典三连）。纯视觉：不落库、不进模型上下文、不进搜索/导出，播完即散。
const CHAT_FX = [
  { kw: "么么哒", emo: "💋" },
  { kw: "生日快乐", emo: "🎂" },
  { kw: "happy birthday", emo: "🎂" },
  { kw: "想你了", emo: "✨" }
];
const FX_CELLS = 14; // 一场雨的粒数（微信同量级十几粒），随机散点不铺满

// 聊天照片持久化目录：保存选择器返回的原图（temp 路径会失效），气泡和预览使用原图
const fsm = files.manager();
const CHAT_PHOTO_DIR = files.root() + "/aigf_chat";

// 消息短预览（v1.431.0 本地化，原 herpin.previewOf 同款口径；微信置顶条同款短预览）：
// 置顶条/提醒标签共用。撤回空、富媒体走方括号占位，文本截 18 字。
const PREVIEW_LEN = 18;
function previewOf(m) {
  if (!m) return "";
  if (m.recalled) return "";
  // 表情置顶条占位（v1.569.0，微信置顶表情显「[表情]」同款字面）：两侧表情 content 恒「[表情]」
  // （v1.527.0 sticker.decide / messageComposer，表情无配文），透传即同字——此前落 imgPath 分支错显
  // 「[图片]」；照片墙（collectPhotos !p.sticker）与长按菜单（v1.567.0 收窄）都早认 sticker，置顶条是漏网点
  // （v1.577.0 纠偏：原注「她跟甩的卡配文真实照显 recordTextOf 透传」两处皆错——recordTextOf imgPath
  // 行先拦返空串并无透传，她侧表情也无配文；同日 changelog v1.569 同句一并勘误）
  if (m.sticker) return (m.content || "").trim() || "[表情]";
  if (m.imgPath) return "[图片]";
  if (m.voicePath) return m.content && m.content !== "[语音]" ? m.content : "[语音]";
  if (m.videoPath) return "[视频]";
  if (m.file) return "[文件]";
  if (m.contact) return "[名片]";
  const t = (m.content || "").trim();
  if (!t) return "";
  return t.length > PREVIEW_LEN ? t.slice(0, PREVIEW_LEN) + "…" : t;
}

// 聊天记录卡逐条文本（v1.451.0 多选合并收藏用）：方括号占位同 previewOf 口径但不截 18 字——
// 置顶条只求一行短摘要，记录卡点开要能读全文；图片行不占字（有图走图，拷贝失败才显占位）；
// v1.564.0 文件/名片分支改透传（同链接/位置已行口径）——此前剥成裸「[文件]」「[名片]」，
// 合并卡里名字全丢，微信合并视图文件行/名片行都带名字，content 本就含名透传即得
function recordTextOf(m) {
  if (!m || m.recalled) return "";
  if (m.imgPath) return "";
  if (m.voicePath) return m.content && m.content !== "[语音]" ? m.content : "[语音]";
  if (m.videoPath) return "[视频]";
  if (m.song) return ""; // 歌卡不占字（v1.561.0，微信合并聊天记录音乐卡实卡渲染同构）："[歌曲] x" 是占位文本，title/artist 挂 it.song 卡面自带（同图行不占字口径）
  return (m.content || "").trim(); // 文件/名片/链接/位置都透传含名占位字（v1.564.0 保名口径）
}

// 卡牌消息判定（v1.563.0，微信长按文件/链接/名片/位置/歌曲无复制 同构）：五卡 content 是
// 方括号占位字（"[文件] 名字"），不是她要说的话——长按菜单据此收窄复制/朗读
// （[视频] 占位复制无意义 v1.462.0 同款先例，家族补齐）
function isCardMsg(m) {
  return !!(m && (m.file || m.link || m.contact || m.location || m.song));
}

function photoExtension(path) {
  const m = String(path || "").toLowerCase().match(/\.([a-z0-9]+)(?:\?|$)/);
  const ext = m && m[1];
  return ext === "jpeg" ? "jpg" : (ext || "jpg");
}

function photoMime(path) {
  const ext = photoExtension(path);
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  if (ext === "heic") return "image/heic";
  if (ext === "heif") return "image/heif";
  return "image/jpeg";
}

function normalizeImageMime(type, fallback) {
  const raw = String(type || "").toLowerCase();
  if (raw.indexOf("image/") === 0) {
    return normalizeImageMime(raw.slice(6), fallback);
  }
  if (raw === "jpg" || raw === "jpeg") return "image/jpeg";
  if (raw === "png" || raw === "webp" || raw === "gif" || raw === "heic" || raw === "heif") return "image/" + raw;
  return fallback || "image/jpeg";
}

function imageInfo(src) {
  return new Promise((resolve) => {
    const fallback = photoMime(src);
    if (!wx.getImageInfo) {
      resolve({ mime: fallback });
      return;
    }
    try {
      wx.getImageInfo({
        src,
        success: (info) => resolve({ mime: normalizeImageMime(info && info.type, fallback) }),
        fail: () => resolve({ mime: fallback })
      });
    } catch (e) {
      resolve({ mime: fallback });
    }
  });
}

// 表情包持久化目录：贴纸图拷进来（选图 temp 路径会失效），清单存 storage，图与清单分离同收藏页
const STICKER_DIR = files.root() + "/aigf_sticker";

// 快捷回应六格（v1.235.0，微信双击消息→回应 同构）：与微信回应条同组六 emoji，点同款取消
const REACT_QUICK = ["👍", "❤️", "😂", "😮", "😢", "🎉"];

// 视频消息持久化目录（v1.203.0）：独立于 /aigf_chat——清账本的 keepSet 只收照片路径，
// 视频混进去会被当孤儿清掉；与收藏/表情包同构各占一目录，清空间页可单独看占用
const VIDEO_DIR = files.root() + "/aigf_video";

// 语音消息持久化目录（v1.206.0）：录音拷进来（temp 路径会失效），独立于 /aigf_chat 同视频理由
const VOICE_DIR = files.root() + "/aigf_voice";

// 我发文件持久化目录（v1.450.0）：chooseMessageFromFile 的 temp 路径会失效必须拷，
// 独立于 /aigf_chat 同视频理由（清账本 keepSet 只收照片路径）
const MYFILE_DIR = files.root() + "/aigf_file";

// 聊天背景持久化目录（v1.466.0，微信 右上角→聊天信息→设置当前聊天背景 同构）：
// 选图 temp 路径会失效必须拷；独立目录不进任何 cleanDir——背景不是账本里的聊天图
const CHAT_BG_DIR = files.root() + "/aigf_bg";

// 分页渲染窗口（v1.210.0，微信翻聊天记录同构）：首屏与每次上滑装载的消息条数
const PAGE_SIZE = 60;

// 多选上限（v1.667.0，微信多选「最多支持选择100条消息」同构）：第 101 条拒勾、全选到 100 条为止
const MULTI_MAX = 100;

// 经典表情面板（v1.205.0，微信输入栏笑脸同构；v1.233.0 起按微信面板六分类分组 +
// 底部 tab 切换）：EMOJIS 全量池与 EMOJI_GROUPS 分组数据都在 utils/emoji.js

// 本页自 v1.4.9 起只做渲染与 wx 胶水（流式 UI/相册/剪贴板/滚动）：
// 情绪/地理/热点/记忆的调度全部在 utils/chatFlow.js（Node 无头可测，见 smoke 页面审计用例）。
Page({
  // Compatibility contracts retained for the stateful closing animation:
  // stickerOpen: false })
  // plusOpen: false, stickerOpen: true
  data: {
    renderList: [],
    inputText: "",
    hasInput: false,
    inputTall: false, // 全屏输入钮（v1.545.0，微信 全屏输入 同构）：内容折行（换行≥1 或长文≥30 字）即浮出
    fullEdit: false, // 全屏编辑页（v1.545.0）：非空盖全屏层接着写，「完成」收回输入栏
    callin: { open: false, opener: "", note: "", mode: "voice" }, // 她主动来电浮条（v1.267.0 语音，v1.463.0 扩视频，接听/挂断）
    callbar: { open: false, ringing: false, time: "00:00", video: false }, // 通话中悬浮条（v1.512.0，微信 通话收起后聊天页顶部绿条 同构）
    streaming: false,
    muteVideoId: "", // 长按视频→静音播放（v1.464.0，微信同构）：命中的消息 id，播完/暂停即收
    pausedVoice: "", // 语音条暂停态（v1.554.0，微信 8.0.4x 语音条暂停续播 同构）：暂停中的消息 id，voiceProg 保留进度色停住
    ghostTyping: false, // 输入中抖动（v1.406.0）：迟滞期标题亮熄变奏的页面态，与 streaming 共用标题三元
    scrollInto: "",
    scrollAnim: false,
    follow: true,
    // 回看历史时她的新回复条数（v1.192.0，微信「↓ N条新消息」同构），贴底时恒 0
    newCount: 0,
    // 滚动时间胶囊文案（v1.656.0，微信聊天页快速滚动→居中时间泡 同构），停驻 800ms 后清空
    scrollStamp: "",
    personaName: "",
    statusBarH: 44,
    plusOpen: false,
    composerLifted: false,
    plusClosing: false,
    sheetClosing: false,
    sheetKind: "",
    plusPage: 0,
    plusPages: [0, 1, 2],
    // 文件和链接预览
    openFileCard: null,
    openLinkCard: null, // 她转的链接卡浮层（v1.416.0）：标题+来源+时间，点遮罩收起
    // 名片选择浮层（v1.458.0，微信推荐名片→选联系人同构收窄）：可推的人就是 friends 卷五人
    contactPickOpen: false,
    contactList: [],
    musicPickOpen: false,
    songList: [],
    voiceInputOpen: false, // ⊕→语音输入浮层（v1.465.0，微信 ⊕→语音输入 同构）：按住说话转文字进输入框
    chatBgSrc: "", // 聊天背景（v1.466.0，微信 右上角→聊天信息→设置当前聊天背景 同构）：空串即默认
    chatInfoOpen: false, // 聊天信息浮层（v1.466.0，微信 右上角→聊天信息 同构收窄）：设背景/恢复默认
    stickerPreview: "", // 表情包大图预览（v1.522.0，微信长按表情→大图预览 同构）：非空开浮层，删除在预览里走
    // 表情包面板（v1.191.0）：贴纸路径清单，面板打开时从 storage 刷新；与加号面板互斥
    stickers: [],
    stickerOpen: false,
    // 经典表情面板（v1.205.0，微信输入栏笑脸同构）：emoji 网格 + 最近使用，与 ⊕/表情包面板互斥
    smileOpen: false,
    recentEmojis: [],
    // 关键词彩蛋表情雨（v1.531.0）：命中的那场雨的粒子清单，播完 setTimeout 清空归零
    fxCells: [],
    // 提取文字结果面板（v1.445.0，微信长按图片→提取文字 同构）：识图转录全文半屏展示
    ocrOpen: false,
    ocrText: "",
    // 编辑她的回复（v1.211.0，SillyTavern Edit message 同构）：半屏改稿面板，editId 指向改哪条
    // editRole（v1.647.0）："ai" 改她的回复（纯改稿），"user" 改我的话保存并重答（ChatGPT 编辑重生成同构）
    editOpen: false,
    editId: "",
    editDraft: "",
    editRole: "",
    editTitle: "",
    // 贴表情面板（v1.225.0，微信长按消息→贴表情同构）：reactTargetId 指向贴哪条
    reactOpen: false,
    reactTargetId: "",
    // 快捷回应浮条（v1.235.0，微信双击消息→回应 同构）：六格 emoji 横条，reactCur 高亮当前回应
    reactQuick: REACT_QUICK,
    reactQuickOpen: false,
    reactCur: "",
    // 多选（v1.226.0，微信长按→多选 同构）：选择态勾选计数，selected 只挂内存不落库
    multiOpen: false,
    selCount: 0,
    allSel: false, // 窗内可选消息已全勾满（v1.666.0，微信多选「全选/取消全选」随态换字）
    emojis: EMOJIS,
    // 表情面板分类（v1.233.0，微信表情面板同构）：emojiTab 指向当前分组索引
    emojiGroups: EMOJI_GROUPS,
    emojiTab: 0,
    emojiPeek: "", // 按住表情放大预览（v1.525.0，微信按住表情→面板上方放大 同构）：touchstart 显/touchend 收，tap 照常插入
    // 语音消息（v1.206.0，微信按住说话同构）：voiceMode 按住说话/文字两态，recording 按住中，playingVoice 回放中的消息 id
    voiceMode: false,
    recording: false,
    talkLeft: 0, // 录音最后 10 秒倒计时（v1.223.0），0=不显示
    playingVoice: "",
    voiceProg: 0, // 语音条播放进度百分比（v1.248.0，iOS 微信语音条同构）：onTimeUpdate 驱动，经 --vp 下发填充
    // 语音转文字展开态（v1.410.0，微信长按语音条→转文字 同构）：showTranscript 指消息 id，
    // 语音条下方出灰字文本块（content 原文）；只存内存不落库（同 v1.199 翻译灰字先例），重进即消
    showTranscript: "",
    // 置顶聊天（v1.414.0，微信 v8.0.24 长按消息→置顶聊天 同构）：pinId 指向置顶的消息，
    // pinPreview 是置顶条短预览（本地 previewOf，v1.431.0 起 herpin 模块退役）；每会话一条
    pinId: "",
    pinPreview: "",
    // 纪念日提醒条（v1.443.0，倒数日 App 桌面小组件同构）：当天/临近 3 天才出 {name, gap}，
    // 点条跳纪念日管理页；onShow 现算零落库（跨零点回页即刷新，同 moodFace 时点口径）
    dayBanner: null,
    // 键盘垫层已退役（v1.431.7）：自垫层模式（adjust-position=false + margin-bottom）聚焦后
    // 必有两次 setData（kbH+scrollBottom），真机「输入不了/弹回/打不开」三轮全指向聚焦后复渲染
    // 杀 IME；回归 adjust-position 默认原生推页，聚焦路径零 setData
    // 引用回复挂起态（v1.186.0）：她的摘录显示在输入栏上方，发送时进气泡与上下文；
    // quoteImg 图片引用缩略图路径（v1.651.0，微信长按图片→引用 同构），quoteImgFail 记
    // 已挂 chip 缩略图的 id（文件被清后灰字降级，页面对象不碰消息体、对位门零冲突）
    quote: "",
    quoteImg: "",
    quoteImgFail: {},
    // 头像图源：assets/avatar.png 存在即启用，加载失败回退灰人像 SVG（换头像只需丢一张图进 assets）
    avatarSrc: "",
    // 我的资料（v1.303.0）：右侧头像跟随设置页；未设头像回退灰底「我」占位
    meAvatar: "",
    meName: "我"
  },

  onLoad() {
    this._inputText = ""; // 输入框真实内容镜像（v1.235.1）：打字路径不再 setData，防换行增高受控回写重建 textarea 收键盘
    this._mdCache = {}; // markdown 渲染缓存（v1.236.0）：id → {src, md}
    this._firedRems = []; // 消息提醒（v1.415.0）：本轮页面存续里已到点的提醒行（消费态，只内存不落库）
    this._remTimer = setInterval(() => this.refreshReminders(), REM_TICK_MS); // 前台 30s 扫一次到点
    const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    const meInfo = meStore.displayMe();
    this.setData({ statusBarH: Number(win.statusBarHeight) || 44, meAvatar: meInfo.avatar, meName: meInfo.nickname });
    // 引擎开屏：时间账+旅行落地+geo×mood+热点/天气刷新（编排层一手包办）
    const opened = chatFlow.pageOpen();
    this.mood = opened.mood;
    // 载入历史并重排 id（保证页面内唯一、可恢复滚动锚点）；缩略图失败记录按 id 记，
    // 重排后 id 语义变，重载即清（挂掉的图重挂重报，有效图不再被旧记录误伤）
    const history = store.loadHistory().map((m, i) => Object.assign({}, m, { id: "m" + (i + 1) }));
    this.setData({ quoteImgFail: {} });
    this.msgSeq = history.length + 1;
    this.historyVersion = 0;
    this.unsubscribeClear = store.onHistoryCleared(() => {
      this.cancelPending();
      this._quotePending = "";
      this._quoteWho = "";
      this._quotePendingId = "";
      this._quotePendingImg = "";
      this._variantsPending = null;
      store.savePin(""); // 清空聊天记录：置顶跟着清（v1.414.0，置顶条静默消失）
      store.saveLastSeen(0); // lastSeen 跟着清（v1.552.0）：清空后无「上次看到哪」可言，回页走兜底快照
      store.saveExitPending(null);
      this.setData({ pinId: "", pinPreview: "" });
      this.setData({ quoteImgFail: {} });
      this.setMessages([], { streaming: false, ghostTyping: false, follow: true, scrollInto: "", quote: "", quoteImg: "", newCount: 0 });
    });
    // 分页渲染（v1.210.0）：首屏只装配尾部一页，更早的滚到顶再装载
    this._visibleFrom = Math.max(0, history.length - PAGE_SIZE);
    // 以下是新消息（v1.552.0）：lastSeen 锚源重判——冷启带账/上次会话 hidden 落账的
    // 真未读堆（lastSeen 尾锚后她先说的话）不贴底，首屏锚定到第一条新消息
    // （微信进有未读的会话停在「以下是新消息」处 同构）；无未读堆走兜底快照（v1.550.0 语义）
    this._newBase = this.resolveNewBase(history);
    if (this._newBase.anchorId) {
      this.setMessages(history); // _newBase 已锚定未读堆，装配即插分割线（markNewLine 同款重判）
      const idx = this.messages.findIndex((x) => x.id === this._newBase.anchorId);
      const rid = idx >= 0 ? (this.revealIndex(idx) || this._newBase.anchorId) : ""; // 窗口外先扩窗（v1.210.0 同款）
      this.setData({ follow: false, scrollInto: rid }); // 不贴底，停在未读堆首
    } else {
      this.setMessages(history);
      this.scrollBottom(false);
    }
    // 存储卫生：账本里已不存在的聊天照片文件清掉（temp 拷贝只增不减会吃光 200MB 配额）
    cleanDir(
      CHAT_PHOTO_DIR,
      new Set(history.filter((m) => m.imgPath).map((m) => m.imgPath))
    );
    // 视频同理（v1.203.0）：账本里已不存在的视频文件清掉（撤回时 videoPath 已清空，自然成孤儿）
    cleanDir(
      VIDEO_DIR,
      new Set(history.filter((m) => m.videoPath).map((m) => m.videoPath))
    );
    // 语音同理（v1.206.0）：账本里已不存在的录音文件清掉（撤回时 voicePath 已清空，自然成孤儿）
    cleanDir(
      VOICE_DIR,
      new Set(history.filter((m) => m.voicePath).map((m) => m.voicePath))
    );
    // 录音管理器：全局单例，onStop 挂一次（松开 stop 后回调 onVoiceRecorded）
    this.recorder = wx.getRecorderManager();
    this.recorder.onStop((res) => this.onVoiceRecorded(res));
    // 聊天背景（v1.466.0，微信 右上角→聊天信息→设置当前聊天背景 同构）：路径挂 /aigf_bg
    // 独立目录不进任何 cleanDir keepSet——背景不是账本里的聊天图，清账本不碰它
    this.setData({ chatBgSrc: store.loadChatBg() });
  },

  // 结构变化后重建渲染列表（含时间条）与 msg→render 下标映射。
  // 分页渲染（v1.210.0，微信翻聊天记录同构）：只装配尾部窗口，头部灰字提示可上滑加载更早；
  // 窗口前 more 条占 1 位，indexById 下标相应 +1；窗口外消息的迟到更新由 _renderIndex
  // 守卫自然跳过（maybeSpeak/imgErr 同款），重装窗口时从全量账本带出
  // markdown 渲染缓存（v1.236.0，SillyTavern/ChatGPT-Web 同构）：content 做 src 指纹，
  // 变了才重算；md 挂 renderList item 层，不进 msg 对象防 saveHistory 持久化垃圾
  mdOf(m, skipCache) {
    if (!m || m.role !== "ai" || !m.content) return null;
    if (skipCache) return mdParse.parse(m.content); // 切片条目（v1.405.0）不读写缓存防同 id 串染
    const hit = this._mdCache[m.id];
    if (hit && hit.src === m.content) return hit.md;
    const md = mdParse.parse(m.content);
    this._mdCache[m.id] = { src: m.content, md };
    return md;
  },

  // 代码块复制（v1.238.0，SillyTavern/ChatGPT-Web 同构）：代码块右上角「复制」整块代码，
  // setClipboardData 微信原生自带「内容已复制」toast；catchtap 阻断气泡 tap 防双击误触回应浮条
  onCopyCode(e) {
    const code = e.currentTarget.dataset.code;
    if (!code) return;
    wx.setClipboardData({ data: code });
  },

  // 思考折叠块（v1.246.0，SillyTavern reasoning 同构）：点条翻转展开/收起（thinking 中
  // 也可手动收起实时流）；catchtap 阻断气泡 tap 防双击误触回应浮条
  onThinkTap(e) {
    const idx = e.currentTarget.dataset.idx;
    if (idx == null) return;
    this.setData({ ["renderList[" + idx + "].thinkOpen"]: !this.data.renderList[idx].thinkOpen });
  },

  setMessages(messages, pageData) {
    this.messages = messages;
    if (this._visibleFrom > messages.length) this._visibleFrom = 0; // 清空/重载防越界
    const from = Math.max(0, this._visibleFrom);
    const { renderList, indexById } = buildChatView(messages.slice(from), null, null, { typingId: this._typingId });
    // markdown 渲染（v1.236.0）：AI 气泡逐条挂 md 到 item 层（缓存命中零重算）；
    // 流式打字机光标（v1.241.0）同挂 item 层——正在流式的那条亮 typing，其余显式 false；
    // 切片条目（v1.405.0，key 带 #）跳缓存直接解析，防片段内容串染整条缓存
    for (const it of renderList) if (it.kind === "msg") {
      it.md = this.mdOf(it.msg, it.key.indexOf("#") >= 0); it.typing = it.msg.id === this._typingId;
      // 纯 emoji 免气泡（v1.509.0，微信纯表情消息 同构）：挂 item 层不进 msg 防落库垃圾；
      // 仅未撤回纯文字消息判；纯 emoji 跳 md 解析走平文字分支，bare 大字才能直出
      it.pureEmoji = !it.msg.recalled && !it.msg.imgPath && !it.msg.videoPath && !it.msg.voicePath &&
        !it.msg.file && !it.msg.contact && !it.msg.song && !it.msg.location && !it.msg.type && !it.msg.link &&
        isPureEmoji(it.msg.content);
      if (it.pureEmoji) it.md = null;
    }
    if (from > 0) {
      for (const id in indexById) indexById[id] += 1;
      renderList.unshift({ kind: "more", key: "more" });
    }
    // 消息提醒（v1.415.0，微信长按消息→提醒 同构）：已到点的提醒行挂列表尾（灰字
    // 「⏰ 提醒：预览」），点行跳回原消息（onRemJump）；消费态只内存不落库重进即消
    if (Array.isArray(this._firedRems) && this._firedRems.length) {
      for (const r of this._firedRems) {
        renderList.push({ kind: "rem", key: "rem" + r.id, text: r.preview, msgTs: r.msgTs });
      }
    }
    this.markNewLine(renderList, indexById); // 以下是新消息（v1.550.0）：装配重算同款，快照尾锚后她先说的话上方插行
    this._renderIndex = indexById;
    this.setData(Object.assign({ renderList }, pageData));
  },

  // 以下是新消息（v1.550.0，微信回会话未读分割线 同构）：装配时判定——快照尾锚之后的
  // 第一条账本消息是她的普通气泡（补扫出账的回复/夜间挂账补回）才在其上方插灰字行
  // （时间条之后消息之前，微信同款）；你回来先发了话（首条是 user）就不标——你已经在
  // 聊了，分割线只属于进入时刻的未读堆；尾锚被删/清空、她的话在分页窗口外都不标。
  // 重算模型：每次 setMessages 重装按 _newBase 重判，下一次 onShow 快照刷新旧行自然消失
  markNewLine(renderList, indexById) {
    const base = this._newBase;
    if (!base || !base.tailId) return;
    const bIdx = this.messages.findIndex((x) => x.id === base.tailId);
    if (bIdx < 0 || bIdx + 1 >= this.messages.length) return;
    const m = this.messages[bIdx + 1];
    if (m.role !== "ai" || m.recalled) return;
    const rid = indexById[m.id];
    if (rid === undefined || !renderList[rid] || renderList[rid].kind !== "msg") return;
    const d = new Date(base.ts);
    const time = (d.getHours() < 10 ? "0" : "") + d.getHours() + ":" + (d.getMinutes() < 10 ? "0" : "") + d.getMinutes();
    renderList.splice(rid, 0, { kind: "newmark", key: "newmark", text: "以下是新消息", time: time });
    for (const k in indexById) if (indexById[k] >= rid) indexById[k] += 1; // 插行补位（v1.210 more 条 unshift 同款）：分割线后的行下标全体 +1——补回轮（夜间挂账 v1.303.0/离开挂账 v1.599.0）的 aiMsg 首帧就挂在分割线之后，不补位则流式/落定更新写歪到分割线行，她的气泡在屏上永远空白
  },

  // 未读堆锚源（v1.552.0，微信进有未读的会话停在「以下是新消息」处 同构）：
  // lastSeen（贴底看到最新时存的账尾 ts）能定位且其后第一条是她的话=真未读堆
  // （上次会话 hidden 期间落的账/冷启带账——v1.550.0 内存快照罩不住这两种时序），
  // 返回 anchorId 供进页/回页锚定到第一条新消息；lastSeen 缺失（首次使用/被清空）、
  // 尾锚不在账本（被删）、其后无新账（无未读）都走兜底——进页时刻账尾做锚（v1.550.0
  // 原语义：之后异步落账（补扫/挂账补回）照样标线）。ts 按「账按 ts 定位跨会话稳定」
  // 同口径（置顶/提醒跳转同款——onLoad 重排 id 不能跨会话用）。
  resolveNewBase(msgs) {
    const list = Array.isArray(msgs) ? msgs : (Array.isArray(this.messages) ? this.messages : []);
    const ls = store.loadLastSeen();
    if (ls > 0) {
      const li = list.findIndex((x) => x.ts === ls);
      if (li >= 0 && li + 1 < list.length) {
        const m = list[li + 1];
        if (m.role === "ai" && !m.recalled) {
          return { tailId: list[li].id, ts: Date.now(), anchorId: m.id };
        }
      }
    }
    return {
      tailId: list.length ? list[list.length - 1].id : "",
      ts: Date.now()
    };
  },

  // 看到 latest（v1.552.0，微信未读清零 同构）：贴底看到最新时把 lastSeen 推到当前
  // 账尾——分割线不用这里撤（下一次 onShow resolveNewBase 重判自然消失，v1.550.0 原机制）。
  // 收口点：点浮条回底/手动滚到底/贴底状态 onHide/onUnload（不贴底离开=没看完，红点语义同微信）
  markUserSeen() {
    const list = Array.isArray(this.messages) ? this.messages : [];
    const tail = list.length ? list[list.length - 1] : null;
    if (!tail) return;
    store.saveLastSeen(tail.ts);
  },

  // 上滑加载更早（v1.210.0，微信同构）：滚到顶把窗口再向前扩一页，锚定原第一条不跳位
  loadEarlier() {
    if (this._loadingEarlier || this._visibleFrom <= 0) return;
    this._loadingEarlier = true;
    const anchor = this.messages[this._visibleFrom];
    this._visibleFrom = Math.max(0, this._visibleFrom - PAGE_SIZE);
    this.setMessages(this.messages, { scrollInto: anchor ? anchor.id : "" });
    this.setData({}, () => { this._loadingEarlier = false; });
  },

  // 确保某条消息在窗口内（v1.210.0 分页配套）：搜索/引用跳转用，目标在窗口外先扩窗再锚定
  revealIndex(idx) {
    const m = this.messages[idx];
    if (!m) return "";
    if (idx < this._visibleFrom) {
      this._visibleFrom = Math.max(0, idx);
      this.setMessages(this.messages, { scrollInto: m.id });
    }
    return m.id;
  },

  onShow() {
    this._hidden = false; // 隐没旗标复位（v1.595.0）：回页恢复正常播放路径
    // 双实例账本回同步（v1.605.0，收起悬浮同栈双聊天实例断形）：通话收起（v1.512.0）后
    // 栈里同时活两个聊天页实例——压顶实例期间每笔对话 saveHistory 进 store，沉底实例
    // 内存冻结在进通话时刻。挂断 backToChat（v1.604.0）落回沉底实例 onShow，陈旧数组被
    // 当底账：consumeCallTranscript 合并后 saveHistory 整账覆写（通话收起期间他发的每句
    // 话回滚蒸发，重启也回不来）、补看判尾条误判、后续开口开局落账再覆写。流式中内存是
    // 唯一最新（她的回复 finish 才落库，重读会抹掉流式气泡）不重读；非流式中双写不变量
    // 下内存=账本，漂移只来自另一实例——账本条数与内存（扣除不入账的失败气泡）不一致
    // 即重读装回（onLoad 同款 id 重排、msgSeq 对齐；内存独有的失败气泡尾部原位保留，
    // 微信发送失败的消息留在会话里等重试同款）。单实例回页条数恒等、内容态恒等（v1.624.0
    // 对位门），零触发零伤。
    if (!this.data.streaming && !this._variantsPending) {
      const cur = Array.isArray(this.messages) ? this.messages : [];
      const lost = cur.filter((m) => m && m.failed);
      const fresh = store.loadHistory();
      const base = cur.length - lost.length;
      // 内容态对位门（v1.624.0，账本回同步同族第三处漂移）：撤回/贴表情回应/语音首播已听
      // 是「条数恒等的原地落账」（recallMsg/onReactTap/onReactRemove/playVoice 四处
      // saveHistory），条数守卫比不到——双实例栈里压顶实例撤回一条（账本已成灰字）、贴了
      // 回应、点开她侧语音（账本已亮已听），挂断 backToChat（v1.604.0）落回沉底实例
      // onShow：条数恒等零触发，气泡还挂着原文原图、没有回应、语音还挂未听浅色，页面与
      // 账本自相矛盾，重启才跳对。微信同构：切会话回来消息形态以账本为准（撤回灰字/回应
      // 在/已听不灰），不会「撤回要重启才生效」。修法（零新机制，对位浅比较一处）：条数
      // 门旁挂第二门——fresh 与内存扣除尾部失败气泡后按序对位，逐条比四处原地落账写的
      // 可见字段并集，任一不等即走同一重读装回链（原链 id 重排/msgSeq 对齐/setMessages
      // 全带出）。账本读本来就全量，O(n) 浅比较零边际；单实例回页内存=账本恒等零触发零伤。
      // v1.636.0 起四处写账口本身已改三元原位补丁（sync.react-align/sync.recall-align），
      // 本门仍在——读侧门管另一实例后台改账后的回页装回，写口对位管别把别家条目覆写蒸发，
      // 两道互不相替。
      let drifted = false;
      if (fresh.length === base) {
        for (let i = 0; i < base; i++) {
          const c = cur[i] || {}, f = fresh[i] || {};
          if ((c.content || "") !== (f.content || "") || !!c.recalled !== !!f.recalled ||
              (c.imgPath || "") !== (f.imgPath || "") || (c.videoPath || "") !== (f.videoPath || "") ||
              (c.voicePath || "") !== (f.voicePath || "") || (c.quote || "") !== (f.quote || "") ||
              (c.editBack || "") !== (f.editBack || "") || (c.reaction || "") !== (f.reaction || "") ||
              !!c.played !== !!f.played) { drifted = true; break; }
        }
      }
      if (fresh.length !== base || drifted) {
        // 多选勾选保留（v1.630.0，账本回同步同族第五处漂移）：多选态（multiOpen/selCount/
        // selected 圈）只挂内存不落库——多选开着期间账本有变更（她落账新消息/通话灰字/
        // 另一实例改账），切走回来本门重装读账本，fresh 新对象天然丢 selected：勾选圈全空
        // 但 selCount 旧数挂着，点删除确认后 multiDelete 的 filter(!m.selected) 不过滤任何
        // 条——0 条被删、saveHistory 原账照存，toast 虚报「已删除 N 条」（条数守卫/对位门
        // 只保消息形态不保多选态，本门重装就是杀勾选的那一刀）。微信同构：多选切走回来
        // 勾选保留，不会静默吃掉勾选还虚报删除。修法（零新机制，重装链一行）：按位回填——
        // 账本条目无稳定唯一 id（ts 同毫秒可撞，按 ts 回填会过勾），本门对位浅比较同口径
        // （失败气泡只挂尾部、变更只有尾部追加与原地落账），内存扣除尾部失败气泡后与账本
        // 按序对位，cur[i].selected 原位落在 merged[i]；selCount 数合并后真勾的条数（含
        // lost 失败气泡原对象上的勾选），多选开着且计数变了才 setData（multiOpen 关着勾选
        // 本就清零不动）；账本里已不在的按真实存活回填，计数随真值走不虚挂。
        const merged = fresh.concat(lost).map((m, i) => {
          const o = Object.assign({}, m, { id: "m" + (i + 1) });
          if (i < base && cur[i] && cur[i].selected) o.selected = true; // 勾选按位保留
          return o;
        });
        const selCount = merged.filter((m) => m.selected).length;
        this.msgSeq = merged.length + 1;
        this.setMessages(merged);
        // 全选字随真值走（v1.666.0）：回填勾选可能恰好凑满窗，multiOpen 开着且计数或字变了才 setData
        const selectable = merged.filter((m) => m.role !== "pat");
        const full = selectable.length > 0 && selectable.every((m) => m.selected);
        if (this.data.multiOpen && (this.data.selCount !== selCount || this.data.allSel !== full)) this.setData({ selCount: selCount, allSel: full });
      }
    }
    // 双实例背景回同步（v1.618.0，账本回同步同族第二处漂移）：背景只在 onLoad 读一次——
    // 收起悬浮双实例栈里 chat(1) 沉底内存冻结在进通话时刻，通话中 chat(3) 换了背景（或
    // 重置回默认），挂断 backToChat（v1.604.0）落回 chat(1) onShow 显示的还是旧背景，
    // store 里已是新值（重启才跳对）。微信背景是即时设置——回页所见与 store 真值恒等；
    // storage 读便宜，不等才 setData（单实例恒等零触发零伤，不进上面 streaming 守卫块——
    // 背景无流式覆盖顾虑，其余会话级开关本就用时现读无此漂移）。
    const bgSrc = store.loadChatBg();
    if (this.data.chatBgSrc !== bgSrc) this.setData({ chatBgSrc: bgSrc });
    // 以下是新消息（v1.550.0，微信回会话未读分割线 同构；v1.552.0 锚源升级 lastSeen）：
    // 重判「上次看到哪」——lastSeen（贴底看到最新时存的账尾 ts）之后她先落账的话
    // （上次会话 hidden 期间落的/冷启带账/补扫/夜间挂账补回）首条上方插灰字行；
    // lastSeen 缺失或无新账走兜底快照（进页时刻账尾，之后异步落账照样标线，v1.550.0 原语义）。
    // 回页有真未读堆且他没在看历史（follow）就不贴底，锚到第一条新消息（微信停未读堆首 同款）
    this._newBase = this.resolveNewBase();
    if (this._newBase.anchorId && this.data.follow) {
      this.setData({ follow: false, scrollInto: this._newBase.anchorId });
    }
    // 首次展示已在 onLoad 结算过，返回时才补算离开期间的心情。
    if (this.settings) this.mood = chatFlow.reenter().mood;
    // 键盘垫层退役（v1.431.7）：原生推页随键盘自动落回，无残留垫高可清
    this.settings = config.loadSettings();
    this.setData({ personaName: this.settings.personaName || "TA" });
    // 聊天字号（v1.196.0）：onShow 读档位换 rpx，变了才 setData（字号页拖完返回即生效）
    // 我的资料（v1.303.0）：设置页改完头像昵称返回即生效
    const meInfo = meStore.displayMe();
    if (meInfo.avatar !== this.data.meAvatar || meInfo.nickname !== this.data.meName) {
      this.setData({ meAvatar: meInfo.avatar, meName: meInfo.nickname });
    }
    // 她的头像（v1.665.0）：her.js 数据源（资料页选图落盘），回页即刷新——气泡/聊天信息
    // 浮层/来电浮条同 data 共源
    const herAvatar = herStore.loadAvatar();
    if (herAvatar !== this.data.avatarSrc) this.setData({ avatarSrc: herAvatar });
    this.refreshPin(); // 置顶聊天（v1.414.0）：回来校验一遍（置顶消息被删/清空则置顶条静默消失）
    this.refreshDaysBanner(); // 纪念日提醒条（v1.443.0）：onShow 现算，跨零点回页即刷新
    this.refreshReminders(); // 消息提醒（v1.415.0）：离开期间到点的回来一并出（补扫）
    hisData.autoSync(); // 静默增量同步他的档案（限流 6h，失败零打扰，v1.181.0）
    const tail = this.messages[this.messages.length - 1];
    const interrupted = store.loadExitPending() && tail && tail.role === "user" && !tail.recalled;
    this.consumeCallTranscript();
    if (interrupted && !this.data.streaming && !callBridge.findCall()) {
      this.requestAi(this.messages);
    } else if (!interrupted) {
      this.maybeGreet();
    }
    this.consumeSearchJump();
    this.consumeFavResend();
    this.startCallBar(); // 通话中悬浮条（v1.512.0）：通话页收起压顶时绿条亮起（秒轮询跟通话实例）
    // 来电振铃回页复活（v1.627.0，切走收声家族闭环）：浮条还在=她还在等——振铃中切走
    // （v1.596.0 只收声不收等待，注释原话「回页静默挂着仍可接/拒」）或弹条落定就已隐没
    // （startCallinRing 隐没页不起铃），回页横幅挂着但铃声死了：她还在等，他不知道，直到
    // 30s 耐心耗尽默默变「未接听」。微信来电切走再回来电话还振铃着。修法零新机制：
    // startCallinRing 自带 stopCallinRing 前置（旧超时先收再重挂，幂等），接听/拒接/
    // 超时/销毁都收浮条（open=false），这里恒不空转
    if (this.data.callin && this.data.callin.open) this.startCallinRing();
    // 输入草稿（v1.229.0）：输入框空才回填（不覆盖正在打的字），有草稿恢复微信同款。
    // 非空对位（v1.626.0，同步家族第四钉）：守卫原以「本框有字=正在打」为不回填理由——
    // 收起悬浮双实例栈（v1.512.0）里压顶实例打的草稿挂断回沉底实例 onShow：本框挂着的
    // 是离开前的旧字，草稿账已是压顶实例的新字（onHide/onUnload flushDraft 离开前落盘）
    // ——旧守卫不回填，他通话前改的字回页看不见，重启才跳对（v1.624 内容态同家族第四种
    // 漂移）。微信同一会话草稿就一份，切回来显示最后在打的字，以账为准同构。修法零新
    // 机制一处：切走必有 flushDraft（账=离开时镜像精确值），非空且镜像与账不等⟺离开
    // 期间别的实例改过草稿——以账为准替换（含账空清栏），单实例恒等零触发零伤
    if (!this.data.inputText) {
      const draft = store.loadDraft();
      if (draft) {
        this.setData({ inputText: draft, hasInput: !!draft });
        this._inputText = draft; // 回填同步镜像（v1.235.1）
      }
    } else {
      const draft = store.loadDraft() || "";
      if (draft !== this._inputText) {
        this.setData({ inputText: draft, hasInput: !!draft });
        this._inputText = draft; // 回填同步镜像（v1.235.1）
        if (draft) this.syncInputTall(draft); // 替换现框内容同刷全屏钮（editBack 回填同款）
      }
    }
  },

  // 查找聊天内容跳转（v1.188.0，微信搜索结果点按回跳同构）：搜索页点结果把历史下标
  // 存进 searchJump，这里消费——定位到那条消息、把 follow 关掉（在看旧消息，不再贴底）；
  // 落点闪一下高亮（v1.551.0，搜索回跳同引用跳转同款闪烁——跳到几百条前的历史一眼看到是哪条）。
  consumeSearchJump() {
    const jump = handoffs.take("searchJump");
    if (!jump || jump.index == null) return;
    // 对位（v1.632.0，账本回同步同族）：键挂箱延迟引爆（v1.603.0 栈深自适应注释自认，
    // storage 持久化横跨冷启）窗口里账本可任意变动——裸下标盲跳跳错条（闪烁高亮还强化
    // 「就是这条」的错误认知）或账本变短落空（键已被 take，点搜索结果没反应）。微信
    // 搜一搜点结果必跳到那条消息。快照对位（put 端 searchSession.putJump 带三元）：
    // 原位不符就在账本里按 role+content+ts 重定位，都兜不住=那条消息真的没了（清空/
    // 删除），静默放弃；升级残留的无快照旧键退回旧盲跳（有对象才跳）
    let idx = jump.index;
    const at = this.messages[idx];
    if (jump.role == null) {
      if (!at) return;
    } else if (!at || at.role !== jump.role || at.content !== jump.content || at.ts !== jump.ts) {
      idx = this.messages.findIndex((x) => x.role === jump.role && x.content === jump.content && x.ts === jump.ts);
      if (idx < 0) return;
    }
    const m = this.messages[idx];
    if (!m || this.unloaded) return;
    const id = this.revealIndex(idx); // 分页渲染（v1.210.0）：目标在窗口外先扩窗
    this.setData({ follow: false, scrollInto: id || m.id });
    this.flashMessage(id || m.id);
  },

  // 收藏转发回聊天（v1.194.0，微信收藏→转发到聊天同构）：收藏页长按「再发一次」一次性交接，
  // 回到聊天页把内容原样再发一遍（转发人=我，role 固定 user）。照片收藏把图从 /aigf_fav
  // 拷回 /aigf_chat——账本引用的图必须在聊天图目录，cleanDir 的 keepSet 才罩得住；
  // 图没拷成也把文字部分发出去。流式/无密钥时一次性交接静默放弃，不重投。
  consumeFavResend() {
    // 再发一次撞流式（v1.592.0）：守卫必须在 take 前——先 take 再守卫，流式中回页
    // 这条「再发一次」被消费又静默丢弃（goFavorites 不拦流式，收藏夹长按返回即中招；
    // v1.591.0 callTranscript 同族同病）。守卫前置，交接键留在箱里，finish 收口/
    // 下一次 onShow 再收；无 key 也留——配置好 key 后回页补发，比静默丢强
    if (this.data.streaming || this.unloaded || !this.checkApiKey()) return;
    const fav = handoffs.take("favResend");
    if (!fav) return;
    // 文件收藏再发一次（v1.454.0，微信收藏文件→转发到聊天同构）：本体拷回 /aigf_file
    // 走 sendFavFile 常规链（userFile 落账 + myfile.note 轻锚同 ⊕ 发文件口径）；
    // 她发的卡无本体，收藏夹长按已收窄成只删除，到不了这里
    if (fav.file && fav.file.path) {
      const ext = /\.([a-z0-9]+)$/i.exec(fav.file.name);
      const dest = MYFILE_DIR + "/c" + Date.now() + (ext ? "." + ext[1].toLowerCase() : "");
      fsm.mkdir({
        dirPath: MYFILE_DIR,
        recursive: true,
        complete: () => fsm.copyFile({
          srcPath: fav.file.path,
          destPath: dest,
          success: () => this.sendFavFile(dest, fav.file),
          fail: () => wx.showToast({ title: "文件没存下来", icon: "none" })
        })
      });
      return;
    }
    // 视频收藏再发一次（v1.453.0，微信收藏视频→转发到聊天同构）：视频拷回 /aigf_video
    // （收藏视频在 /aigf_fav 独立存活，发出的视频回归聊天文件生命周期）走 sendFavVideo 常规链
    if (fav.videoPath) {
      const dest = VIDEO_DIR + "/v" + Date.now() + ".mp4";
      fsm.mkdir({
        dirPath: VIDEO_DIR,
        recursive: true,
        complete: () => fsm.copyFile({
          srcPath: fav.videoPath,
          destPath: dest,
          success: () => this.sendFavVideo(dest),
          fail: () => wx.showToast({ title: "视频没存下来", icon: "none" })
        })
      });
      return;
    }
    // 语音收藏再发一次（v1.452.0，微信收藏语音→转发到聊天同构）：音拷回 /aigf_voice
    // （收藏音在 /aigf_fav 独立存活，发出的语音回归聊天文件生命周期）再走 pushVoice 常规链
    if (fav.voicePath) {
      const dest = VOICE_DIR + "/v" + Date.now() + ".mp3";
      fsm.mkdir({
        dirPath: VOICE_DIR,
        recursive: true,
        complete: () => fsm.copyFile({
          srcPath: fav.voicePath,
          destPath: dest,
          success: () => this.pushVoice(dest, (fav.voiceSec || 1) * 1000, fav.content), // 空转写传空，占位补全归 pushVoice（v1.574.0 结算层不评占位）
          fail: () => wx.showToast({ title: "语音没存下来", icon: "none" })
        })
      });
      return;
    }
    // 收藏表情再发一次（v1.572.0，微信收藏表情→转发到聊天同构）：走 sendSticker 同款表情
    // 语义——带 sticker 标志落账（家族收窄全链认 flag），不然再发落成普通照片：照片墙混入
    //（collectPhotos 只滤 sticker）、长按出保存图片/提取文字、朗读念「[表情]」占位、搜索
    // 「表情」又命中。拷贝照回 CHAT_PHOTO_DIR（聊天图生命周期，v1.566 则同款）；表情没图没
    // 意义，拷贝失败 toast 收窄不发空表情。结算同 sendSticker：photoShare 直落（表情=分享
    // 互动，不走 applyUserTurn mode:"photo" 的照片回合语义），runChatFx 不跑（content 恒
    // [表情] 占位无关键词）
    if (fav.sticker) {
      if (!fav.imgPath) { wx.showToast({ title: "表情没存下来", icon: "none" }); return; }
      const ext = (fav.imageMime && fav.imageMime.indexOf("image/") === 0 ? fav.imageMime.slice(6).replace("jpeg", "jpg") : "png");
      const dest = CHAT_PHOTO_DIR + "/r" + Date.now() + "." + ext;
      fsm.mkdir({
        dirPath: CHAT_PHOTO_DIR,
        recursive: true,
        complete: () => fsm.copyFile({
          srcPath: fav.imgPath,
          destPath: dest,
          success: () => {
            if (this.unloaded) return;
            const userMsg = messageComposer.userMedia({ id: "m" + this.msgSeq++, path: dest, content: fav.content || "[表情]", sticker: true, ts: Date.now() });
            const messages = this.messages.concat(userMsg);
            const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
            store.saveHistory(aligned); // 收藏表情再发对位落账（v1.637.0 同发送口）：拷贝窗里另一实例落的账不被旧镜像整本覆写冲掉
            this.mood = chatFlow.photoShare().mood; // 发表情包=分享（sendSticker 同款结算）
            this.requestAi(aligned);
          },
          fail: () => wx.showToast({ title: "表情没存下来", icon: "none" })
        })
      });
      return;
    }
    const imageMime = fav.imageMime || (fav.imgPath ? photoMime(fav.imgPath) : "");
    const send = (imgPath) => {
      if (this.unloaded) return;
      const userMsg = messageComposer.userMedia({ id: "m" + this.msgSeq++, path: imgPath, imageMime, content: fav.content || "", ts: Date.now() });
      const messages = this.messages.concat(userMsg);
      const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
      store.saveHistory(aligned); // 收藏图片再发对位落账（v1.637.0 同发送口）：拷贝窗里另一实例落的账不被旧镜像整本覆写冲掉，结算仍用本地镜像零漂移
      const turn = chatLifecycle.applyUserTurn({ mood: this.mood, previousMessages: this.messages, messages, absenceSettledAt: this._absenceSettledAt, text: userMsg.content, mode: imgPath ? "photo" : "text" });
      this.mood = turn.mood;
      this._absenceSettledAt = turn.absenceSettledAt;
      if (turn.cityShift) this._cityShift = turn.cityShift;
      this.runChatFx(userMsg.content); // 关键词彩蛋（v1.531.0）：再发文字同款触发（微信转发同款）
      this.requestAi(aligned);
    };
    if (!fav.imgPath) { send(""); return; }
    const ext = imageMime && imageMime.indexOf("image/") === 0 ? imageMime.slice(6).replace("jpeg", "jpg") : "jpg";
    const dest = CHAT_PHOTO_DIR + "/r" + Date.now() + "." + ext;
    fsm.mkdir({
      dirPath: CHAT_PHOTO_DIR,
      recursive: true,
      complete: () => fsm.copyFile({
        srcPath: fav.imgPath,
        destPath: dest,
        success: () => send(dest),
        fail: () => send("")
      })
    });
  },

  // 收藏视频再发（v1.453.0，微信收藏视频→转发到聊天同构）：走 userMedia kind:"video"
  // 常规链发出，content [视频] 同 ⊕ 相册发视频口径；结算同 ⊕ 相册分流 photoShare 直落
  //（v1.573.0 内部一致化：同一动作同通道——旧版走 onUserText 把「[视频]」占位字面喂进
  // 话题引擎（情绪结算分析占位字=空转），而 ⊕ 相册分流对视频早是 photoShare 结算
  //（v1.215.0 分流起），v1.453.0「photo 是图专属通道」的判断与分流实况自相矛盾；微信
  // 转发收藏视频=发视频=分享互动同款，同 v1.572.0 表情收藏再发口径）
  sendFavVideo(path) {
    if (this.unloaded) return;
    const userMsg = messageComposer.userMedia({ id: "m" + this.msgSeq++, kind: "video", path, content: "[视频]", ts: Date.now() });
    const messages = this.messages.concat(userMsg);
    const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
    store.saveHistory(aligned); // 收藏视频再发对位落账（v1.637.0 同发送口）：镜像龄窗里另一实例落的账不被旧镜像整本覆写冲掉
    this.mood = chatFlow.photoShare().mood; // 给她看视频=分享（sendPhoto 相册分流同款）
    this.requestAi(aligned); // 对位后的数组同进本轮上下文（另一实例条目即见即入，v1.633 发送口口径）
  },

  // 收藏文件再发（v1.454.0，微信收藏文件→转发到聊天同构）：userFile 落账走常规链，
  // sysExtra 带 myfile.note 轻锚同 ⊕ 发文件口径（她主动接住这文件聊起来）
  sendFavFile(path, file) {
    if (this.unloaded || !file) return;
    const userMsg = messageComposer.userFile({ id: "m" + this.msgSeq++, name: file.name, kind: file.kind, sizeKB: file.sizeKB, path, ts: Date.now() });
    if (!userMsg) return;
    const messages = this.messages.concat(userMsg);
    const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
    store.saveHistory(aligned); // 收藏文件再发对位落账（v1.637.0 同发送口）：镜像龄窗里另一实例落的账不被旧镜像整本覆写冲掉
    this.requestAi(aligned, myfile.note(file.name, file.sizeKB)); // 对位后的数组同进本轮上下文（v1.633 发送口口径）
  },

  // 语音通话交接（v1.262.0）：通话页挂断把整段放 callTranscript（单条 storage 交接，
  // 同 searchJump 配方），这里统一入账——通话里的原话逐条进账本（她记得打过这通电话
  // 聊了什么），尾部落一条灰字「通话时长 xx:xx」（pat 家族不进 LLM，微信通话后只留
  // 一条通话记录同构）。流式中不插（交接键留着，下轮 onShow 再消费，零丢失）。
  consumeCallTranscript() {
    // 挂断回页撞流式（v1.591.0）：守卫必须在 take 前——先 take 再守卫，流式中整段
    // 转录被消费又静默丢弃，这通电话永远不进账本（onPlusCall/来电入口都不拦流式，
    // 窗口真实存在）。守卫前置，交接键留在箱里，finish 收口/下一次 onShow 再收
    if (this.data.streaming || this.unloaded) return;
    const call = handoffs.take("callTranscript");
    // 空原话照收（v1.625.0，通话同族第十七钉）：call.js 侧对「接通零原话」的通话也挂交接
    //（拨出接通一言不发/整通转写全败，微信空通话也落通话记录行同构）——原话数组允许为空，
    // 只挡没有交接键/键形不对；零原话时尾落「通话时长」灰字一条（pat 家族不进 LLM）
    if (!call || !Array.isArray(call.messages)) return;
    let hist = this.messages.slice();
    const anchorIdx = hist.length; // 对位锚=第一条新内容（v1.637.0 挂断交接）：desired 是多条新内容（转录原话块+时长灰字），锚必须取首条——锚取灰字时 hit<0 路径只回 fresh.concat([灰字])，原话块整段从账本掉出去（v1.601.0 落库语义反被本口对位破坏）；空原话时首条新内容就是灰字
    call.messages.forEach((m) => {
      if (m && (m.role === "user" || m.role === "ai") && m.content) {
        hist.push({ id: "m" + this.msgSeq++, role: m.role, content: m.content, ts: m.ts || Date.now() });
      }
    });
    if (call.duration) {
      hist.push({ id: "m" + this.msgSeq++, role: "pat", content: (call.video ? "视频通话时长 " : "通话时长 ") + call.duration, ts: Date.now() });
    }
    hist = this.alignLedgerSave(hist, anchorIdx, false); // 挂断交接对位落账（v1.637.0 同发送口）：通话分钟级窗里另一实例（收起悬浮栈通话中聊天页可用 v1.512.0）落的账不被通话前旧镜像整本覆写冲掉，原话块+灰字接当前账本末尾，清空时整段重新入账
    store.saveHistory(hist); // 账本唯一写入门（v1.601.0）：挂断落账同 callinMiss/callinDecline 口径——整段只进页面内存的话，回页后不再发一言就杀小程序，整通电话原话+通话时长灰字重启即蒸发；交接留在箱里下次启动消费的也在这落库
    const base = this._newBase;
    if (base && !base.anchorId && hist.length) {
      // 通话内容是他亲耳听过的（v1.601.0）：无未读堆时合并块不算「以下是新消息」（微信
      // 通话记录不标未读 同构）——本 visit 压线 + lastSeen 推过通话块，下次回页
      // resolveNewBase 也不再标；有未读堆（anchorId 在）时旧堆照标，通话块落堆后不标
      this._newBase = null;
      store.saveLastSeen(hist[hist.length - 1].ts);
    }
    this.setMessages(hist);
    this.scrollBottom(true);
  },

  // 隔了几小时回来，她先开口（判定+缺席结算+语气素材全在编排层；一次生命周期最多一次，流式中不打断）
  maybeGreet() {
    if (this.greeted || this.data.streaming || this.unloaded || !config.chatReady(this.settings)) return;
    if (callBridge.findCall()) return; // 通话中不问候（v1.609.0，!callBridge.findCall() 同款探针）：正通着话她不发文字招呼（真有话电话里说，微信同构），挂断回页再补问候；问候旗标不动，缺席计时不清——挂断后照常兑现
    const g = chatFlow.greetCheck(this.mood, this.messages, this._absenceSettledAt);
    if (!g) return;
    this.greeted = true;
    this.mood = g.mood;
    this._absenceSettledAt = g.settledAt;
    this.requestAi(this.messages, g.sysExtra);
  },

  onHide() {
    this._hidden = true; // 页面隐没旗标（v1.595.0）：朗读合成窗切走的落地播放守卫读它（onShow 复位）
    if (this.data.recording) this.onTalkCancel(); // 录音中切走先取消（v1.589.0，微信按住说话切后台=取消同构）：touchend 随页面隐没丢失，60s 满自动 onStop 会把用户没想发的话转写发出；走 onTalkCancel 同款丢弃链（点遮罩取消同口径先例）
    // 播放中切走先停播（v1.593.0，微信语音离开会话即停 同构）：音频单例是页面实例的，
    // navigateTo 不销毁页面——切设置/相册/搜索/收藏/接听通话/切后台，她的语音一路串播
    // 到别的页面（接听那面同播串音最响）。recallMsg 撤回同款 stop+三态清零连排——stop
    // 触发 onStop（无 handler）不触发 onEnded，连播链不误进下一条；暂停态不动（无声
    // 可漏，回页从暂停处续播是 v1.554 暂停语义）
    if (this.data.playingVoice && this.audio) {
      try { this.audio.stop(); } catch (e) { /* 已隐没 */ }
      this.setData({ playingVoice: "", pausedVoice: "", voiceProg: 0 });
    }
    if (this.data.callin && this.data.callin.open) {
      // 来电振铃中切走先收铃（v1.596.0，切走收声家族）：浮条是页面内组件，navigateTo 压顶
      // 后它看不见了（资料页/相册/搜索全摸不着接听钮），_ringAudio 循环铃声+1.2s 规律短振
      // 却在背后继续——无主之声一路响进别的页面。收铃音+振动，横幅保留：回页静默挂着仍可
      // 接/拒。stopCallinRing 连 30s 超时一并收走（那是接听/拒接的收口口径，横幅已落账才
      // 敢全收）——切走只收声不收她的等待，重挂超时，到点 callinMiss 照常后台落「未接听」
      this.stopCallinRing();
      this._ringMissTimer = setTimeout(() => this.callinMiss(), 30000);
    }
    if (this.data.follow) this.markUserSeen(); // 贴底离开=看到最新（v1.552.0）；翻历史离开=没看完，lastSeen 不动（微信红点语义同款）
    this.flushDraft(); // 防抖窗内的草稿在切走前落盘（v1.431.2）
    this.stopCallBar(); // 绿条轮询随页隐收（回前台 onShow 再起）
  },

  onUnload() {
    this.unloaded = true;
    if (this.data.follow) this.markUserSeen(); // 同 onHide（v1.552.0）
    this.flushDraft(); // 防抖窗内的草稿在销毁前落盘（v1.431.2）
    if (this._plusCloseTimer) clearTimeout(this._plusCloseTimer);
    if (this._sheetCloseTimer) clearTimeout(this._sheetCloseTimer);
    if (this._remTimer) { clearInterval(this._remTimer); this._remTimer = 0; } // 提醒扫描随页面销毁一并收（v1.415.0）
    if (this._flashTimer) { clearTimeout(this._flashTimer); this._flashTimer = null; }
    if (this._fxTimer) { clearTimeout(this._fxTimer); this._fxTimer = null; } // 彩蛋雨收尾随页面销毁一并收（v1.531.0）
    this.hideStamp(); // 滚动时间胶囊计时随页面销毁一并收（v1.656.0）
    this.stopCallinRing(); // 来电振铃随页面销毁一并收（v1.532.0）
    this.clearTalkCountdown(); // 录音倒计时随页面销毁一并收（v1.223.0）
    this.stopCallBar(); // 绿条轮询随页面销毁一并收（v1.512.0）
    if (this.data.recording && this.recorder) this.recorder.stop(); // 录到一半退出：停录，回调被 unloaded 守卫丢弃
    if (this.audio) {
      this.audio.destroy();
      this.audio = null;
    }
    if (this._toneAudio) {
      this._toneAudio.destroy(); // 消息提示音单例随页面销毁一并收（v1.534.0）
      this._toneAudio = null;
    }
    this.unsubscribeClear();
    this.cancelPending();
  },

  cancelPending() {
    // 即使中止请求时同步触发回调，旧一轮也不能再改聊天或写回存储。
    this.historyVersion++;
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (this.data.ghostTyping) this.setData({ ghostTyping: false }); // 迟滞抖动期被中止，ghost 态收掉防脏标题
    const handle = this.streamHandle;
    this.streamHandle = null;
    if (handle) handle.abort();
  },

  // 头像图加载失败 → 回退 emoji 色块
  onAvatarErr() {
    this.setData({ avatarSrc: "" });
  },

  onInput(e) {
    // 输入框受控同值同步（v1.431.6）：v1.235.1 起非受控——data.inputText 滞留空串、原生层
    // 已输入的字不回写。真机「输入不了」根因：打字期间任何 setData（首键 hasInput 翻转、
    // 表情面板）触发页面复渲染时，value 属性按 data 里的旧值（空串）重设，
    // 原生 textarea 已输入内容被冲掉、输入法组合被打断（微信 textarea 已知问题族，Android
    // 重灾区）。受控回写 data 与原生显示逐字一致 → value 属性 diff 零变化 → 不重建组件、
    // 不收键盘；v1.235.1 当年避开受控是因为回写值与显示值不一致（trim/变换）才触发重建。
    const value = e.detail.value || "";
    this._inputText = value;
    this.setData({ inputText: value, hasInput: !!value });
    this.syncInputTall(value);
    // 输入草稿（v1.229.0，微信会话草稿同构）：输入一半退出回来字还在。
    // v1.431.2 改 500ms 防抖：逐键 wx.setStorageSync 是打字线程上的同步写盘，
    // 真机拼音每个候选键落一次盘直接卡死输入法；防抖窗内的字由 onHide/onUnload 冲刷兜底
    if (this._draftTimer) clearTimeout(this._draftTimer);
    this._draftTimer = setTimeout(() => {
      this._draftTimer = null;
      store.saveDraft(this._inputText == null ? "" : this._inputText);
    }, 500);
  },

  // 草稿冲刷（v1.431.2）：页面隐藏/销毁前把防抖窗内最后输入落盘，不丢字
  flushDraft() {
    if (this._draftTimer) {
      clearTimeout(this._draftTimer);
      this._draftTimer = null;
    }
    store.saveDraft(this._inputText == null ? "" : this._inputText);
  },

  // 全屏输入钮显隐（v1.545.0，微信 全屏输入 同构）：内容折行即浮出——换行≥1（两行起）
  // 或长文≥30 字视为多行（微信触发条件是 textarea 折行，长度阈值近似）。翻档才 setData：
  // 受控回写口径（v1.431.6）打字期间 setData 不碰 inputText 就不重建组件不杀 IME
  syncInputTall(value) {
    const tall = value.length >= 30 || (value.match(/\n/g) || []).length >= 1;
    if (tall !== this.data.inputTall) this.setData({ inputTall: tall });
  },

  // 全屏编辑页（v1.545.0，微信 全屏输入 同构）：多行长文点全屏钮展开，白底大字接着写，
  // 草稿同步走 onInput 同一受控链；「完成」收回输入栏（发出仍在主输入栏，微信同款）
  openFullEdit() {
    this.setData({ fullEdit: true });
  },

  closeFullEdit() {
    this.setData({ fullEdit: false });
  },

  // ⊕ 面板：微信同款半屏网格，只留消息能力（相册/拍摄）；特有功能都在资料页
  togglePlus() {
    if (this._plusCloseTimer) {
      clearTimeout(this._plusCloseTimer);
      this._plusCloseTimer = null;
    }
    if (this.data.plusOpen) {
      this.setData({ plusOpen: false, plusClosing: true, composerLifted: true, stickerOpen: false, smileOpen: false, reactOpen: false, reactQuickOpen: false });
      this._plusCloseTimer = setTimeout(() => {
        this._plusCloseTimer = null;
        if (!this.unloaded) this.setData({ plusClosing: false, composerLifted: false });
      }, 230);
      return;
    }
    this.setData({ plusOpen: true, plusClosing: false, composerLifted: true, plusPage: 0, stickerOpen: false, smileOpen: false, reactOpen: false, reactQuickOpen: false });
  },

  closeSheet(kind, patch) {
    if (this._sheetCloseTimer) clearTimeout(this._sheetCloseTimer);
    this.setData(Object.assign({}, patch, { sheetClosing: true, composerLifted: true, sheetKind: kind }));
    this._sheetCloseTimer = setTimeout(() => {
      this._sheetCloseTimer = null;
      if (!this.unloaded) this.setData({ sheetClosing: false, composerLifted: false, sheetKind: "" });
    }, 230);
  },

  // Keep the composer mounted for the native slide-down duration before a
  // navigation or secondary sheet replaces it.
  dismissPlus(patch) {
    if (this.data.plusOpen) {
      this.togglePlus();
      if (patch && Object.keys(patch).length) this.setData(patch);
      return;
    }
    if (patch && Object.keys(patch).length) this.setData(patch);
  },

  replacePlus(patch) {
    if (this._plusCloseTimer) clearTimeout(this._plusCloseTimer);
    const next = patch || {};
    if (!this.data.plusOpen && !this.data.plusClosing) {
      this.setData(Object.assign({ composerLifted: true }, next));
      return;
    }
    this.setData({ plusOpen: false, plusClosing: true, composerLifted: true });
    this._plusCloseTimer = setTimeout(() => {
      this._plusCloseTimer = null;
      if (!this.unloaded) this.setData(Object.assign({ plusClosing: false, composerLifted: !!(next.stickerOpen || next.smileOpen || next.reactOpen || next.editOpen) }, next));
    }, 230);
  },

  onPlusPageChange(e) {
    const current = Number(e.detail && e.detail.current);
    if (!Number.isInteger(current)) return;
    this.setData({ plusPage: current });
  },

  onPlusPhoto(e) {
    this.dismissPlus();
    this.sendPhoto(e.currentTarget.dataset.src === "camera" ? "camera" : "album");
  },

  // 位置消息（v1.224.0，微信 ⊕→位置 同构）：wx.chooseLocation 选点落库，气泡渲染
  // 蓝字地名卡（名称+灰字地址）；模型看到的是 "[位置] 名称（地址）" 文字——content 直接
  // 承载，载荷/搜索/复制/引用/收藏零改。取消选点/拒授权定位静默关面板（微信同款零打扰）
  onPlusLocation() {
    this.dismissPlus();
    if (this.data.streaming || !this.checkApiKey()) return;
    wx.chooseLocation({
      success: (loc) => {
        const name = (loc && loc.name) || (loc && loc.address) || "";
        if (!name) return;
        const location = messageComposer.location({
          id: "m" + this.msgSeq++,
          name,
          address: (loc && loc.address) || "",
          lat: loc && loc.latitude, // v1.473.0（微信点位置卡→地图详情 同构）：真经纬度随卡落账，点卡 openLocation 用
          lon: loc && loc.longitude,
          ts: Date.now()
        });
        if (!location) return;
        const messages = this.messages.concat(location);
        const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
        store.saveHistory(aligned); // 位置对位落账（v1.637.0 同发送口）：地图选择窗里另一实例落的账不被旧镜像整本覆写冲掉
        this.requestAi(aligned); // 对位后的数组同进本轮上下文（v1.633 发送口口径）
      },
      fail() {}
    });
  },

  // 点位置卡开地图（v1.473.0，微信点位置消息→地图详情 同构）：带坐标的卡 wx.openLocation
  // 真开内置地图（微信同款：大图+POI 详情+周边导航），取消/返回即回聊天页零落账；她侧位置卡
  // 是虚构地点没坐标、旧卡也没存坐标，照旧纯展示不可点（v1.456.0 口径不变）
  onLocTap(e) {
    const id = e && e.currentTarget && e.currentTarget.dataset.id;
    const m = id ? this.messages.find((x) => x.id === id) : null;
    if (!m || !m.location || !Number.isFinite(Number(m.location.lat))) return;
    wx.openLocation({
      latitude: Number(m.location.lat),
      longitude: Number(m.location.lon),
      name: m.location.name || "",
      address: m.location.address || "",
      fail() {}
    });
  },

  // 语音通话（v1.262.0，微信 →语音通话 同构）：⊕ 面板进全屏通话页；账本零直写，
  // 挂断整段走 callTranscript 交接回这里统一入账（onShow consumeCallTranscript）。
  // 她来电振铃中再拨出先按拒接同口径收走浮条（v1.623.0，微信来电浮层模态同构）：
  // 拨出=没接，浮条不收 30s 后 callinMiss 会在通话进行中落「未接听」灰字与挂断
  // 落账的通话时长同页自相矛盾。
  onPlusCall() {
    this.dismissPlus({ stickerOpen: false, smileOpen: false, reactOpen: false, reactQuickOpen: false });
    if (callBridge.backToCall()) return; // 通话收起中再点入口=回那通电话，不叠第二通（v1.512.0）
    callBridge.declineRinging(); // 拨出前收她的来电浮条（振铃中拨出=没接，v1.623.0）
    wx.navigateTo({ url: "/pages/call/call", fail() {} });
  },

  // 视频通话（v1.460.0，微信 ⊕→视频通话 同构）：同 onPlusCall 链进通话页带 mode=video
  // 开视频态；账本交接同款零直写（挂断整段 callTranscript 回这里统一入账）；浮条收条
  // 同款（v1.623.0）
  onPlusVideoCall() {
    this.dismissPlus({ stickerOpen: false, smileOpen: false, reactOpen: false, reactQuickOpen: false });
    if (callBridge.backToCall()) return; // 同上守卫：收起中的通话别被第二通盖掉（v1.512.0）
    callBridge.declineRinging(); // 拨出前收她的来电浮条（振铃中拨出=没接，v1.623.0）
    wx.navigateTo({ url: "/pages/call/call?mode=video", fail() {} });
  },

  // 我发文件卡（v1.450.0，微信 ⊕→文件 同构）：小程序进不了系统文件管理器，微信「文件」
  // 入口同款从聊天会话选文件（wx.chooseMessageFromFile，转发给文件传输助手的文件就能选）。
  // 拷进 /aigf_file 落账 role:"user" 带 file（进 LLM 历史——他真实发过的文件要被记住），
  // content "[文件] 名字" 文字层；本轮 sysExtra 注入她能接住的轻锚（myfile.note，她主动
  // 发文件 NOTE 同口径反转）。点卡进文件预览浮层与她的卡同一 onFileTap（按 id 查不分角色）。
  // 取消/流式中零落库（微信同款零打扰）；没拷下来 toast 明示不装作发成功
  onPlusFile() {
    this.dismissPlus();
    if (this.data.streaming || !this.checkApiKey()) return;
    wx.chooseMessageFromFile({
      count: 1,
      type: "file",
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f || !f.path) return;
        const name = (f.name || f.path.split("/").pop() || "文件").trim();
        const sizeKB = Math.max(1, Math.round((f.size || 0) / 1024));
        const kind = myfile.extKind(name);
        const m = /\.([a-z0-9]+)$/i.exec(name);
        const dest = MYFILE_DIR + "/c" + Date.now() + (m ? "." + m[1].toLowerCase() : "");
        fsm.mkdir({ dirPath: MYFILE_DIR, recursive: true, complete: () => {
          fsm.copyFile({
            srcPath: f.path,
            destPath: dest,
            success: () => {
              if (this.data.streaming) { fsm.unlink({ filePath: dest, fail() {} }); return; }
              const userMsg = messageComposer.userFile({ id: "m" + this.msgSeq++, name, kind, sizeKB, path: dest, ts: Date.now() });
              if (!userMsg) return;
              const messages = this.messages.concat(userMsg);
              const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
              store.saveHistory(aligned); // 文件对位落账（v1.637.0 同发送口）：选文件+拷贝窗里另一实例落的账不被旧镜像整本覆写冲掉
              this.requestAi(aligned, myfile.note(name, sizeKB)); // 对位后的数组同进本轮上下文（v1.633 发送口口径）
            },
            fail: () => wx.showToast({ title: "没发出去", icon: "none" })
          });
        } });
      },
      fail() {}
    });
  },

  // 我推荐名片（v1.458.0，微信 ⊕→名片 同构收窄）：微信选联系人页进不了通讯录，项目内
  // 可推的人就是人物志 friends 卷五人（同 contact.js 数据源——她引荐谁、我推荐谁，同一份
  // 朋友卷宗）。浮层列出五人点选即发：userContact 落账 role:"user" 带 contact（进 LLM 历史
  // ——他真实推荐过的人要被记住），content "[名片] 名字" 文字层；本轮 sysExtra 注入她能接住
  // 的轻锚（名片上只有名字和身份，line 是她的口吻导语不给模型——他知道的是「你把人推给他」）。
  // 点遮罩取消零落库（微信同款零打扰）
  onPlusContact() {
    this.dismissPlus();
    if (this.data.streaming || !this.checkApiKey()) return;
    this.setData({ contactPickOpen: true, contactList: contactBook.CONTACTS });
  },

  pickContact(e) {
    const c = contactBook.CONTACTS[e.currentTarget.dataset.index];
    if (!c) return;
    this.setData({ contactPickOpen: false });
    const userMsg = messageComposer.userContact({ id: "m" + this.msgSeq++, name: c.name, role: c.role, ts: Date.now() });
    if (!userMsg) return;
    const messages = this.messages.concat(userMsg);
    const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
    store.saveHistory(aligned); // 名片对位落账（v1.637.0 同发送口）：名片浮层分钟级窗里另一实例落的账不被旧镜像整本覆写冲掉
    this.requestAi(aligned, "【他给你推荐了" + c.name + "的名片】（" + c.role + "）——他主动把这个人引荐给你，自然接话就好：名片上只有名字和身份，想知道更多你自己问。");
  },

  closeContactPick() {
    this.setData({ contactPickOpen: false });
  },

  // 我分享歌曲（v1.459.0，微信 ⊕→音乐 同构）：她能分享她的单曲循环（v1.270.0 她→他），
  // 他也能把音乐分享给她——同一份人物志歌单双向用，同名片 v1.458.0 双向口径。浮层列出
  // 四首点选即发：userSong 落账 role:"user" 带 song 进 LLM 历史（他真实分享过的歌要被
  // 记住），content "[歌曲] 标题" 文字层；本轮 sysExtra 注入她能接住的轻锚（音乐分享卡
  // 上只有歌名和歌手，why 是她的口吻循环理由不给模型——他知道的是「你把歌分享给他」）。
  // 点遮罩取消零落库（微信选歌页取消同款零打扰）
  onPlusMusic() {
    this.dismissPlus();
    if (this.data.streaming || !this.checkApiKey()) return;
    this.setData({ musicPickOpen: true, songList: songBook.SONGS });
  },

  pickSong(e) {
    const s = songBook.SONGS[e.currentTarget.dataset.index];
    if (!s) return;
    this.setData({ musicPickOpen: false });
    const userMsg = messageComposer.userSong({ id: "m" + this.msgSeq++, title: s.title, artist: s.artist, ts: Date.now() });
    if (!userMsg) return;
    const messages = this.messages.concat(userMsg);
    const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
    store.saveHistory(aligned); // 歌对位落账（v1.637.0 同发送口）：歌单浮层窗里另一实例落的账不被旧镜像整本覆写冲掉
    this.requestAi(aligned, "【他给你分享了一首歌】" + s.title + "（" + s.artist + "）——他主动把这首歌分享给你，自然接话就好：音乐分享卡上只有歌名和歌手，想知道他为什么推你自己问。");
  },

  closeMusicPick() {
    this.setData({ musicPickOpen: false });
  },

  // 语音输入（v1.465.0，微信 ⊕→语音输入 同构）：点格开浮层按住说话，松手转成文字填进
  // 输入框可改再发（微信同款不直接发送、不出语音条——同一段话打字累时说比敲快）。
  // 复用按住说话全链（recorder 单例/talk handlers/60s 倒计时/上滑取消），只在 onStop 回调
  // 按 _voiceInputMode 分岔去向：语音消息走 sendVoice 常规链，语音输入走转写填字
  onPlusVoiceInput() {
    this.dismissPlus();
    if (this.data.streaming || !this.checkApiKey()) return;
    this._voiceInputMode = true;
    this.setData({ voiceInputOpen: true });
  },

  closeVoiceInput() {
    if (this.data.recording) this.onTalkCancel(); // 录到一半点遮罩：先按取消收录再关浮层（录音丢弃同上滑取消口径）
    this._voiceInputMode = false;
    this.setData({ voiceInputOpen: false });
  },

  // 聊天信息浮层（v1.466.0，微信 右上角→聊天信息 同构收窄；v1.467.0 补齐成微信同款四行+头像行）：
  // 头像行进资料页，查找聊天内容/清空聊天记录从微信同位置收入口；我的收藏仍在 ⊕ 第二页不重复摆
  onChatInfo() {
    this.setData({ chatInfoOpen: true });
  },

  closeChatInfo() {
    this.setData({ chatInfoOpen: false });
  },

  // 设置当前聊天背景（微信同款）：选图 → 拷 /aigf_bg 落盘 → store 落账 → setData 即时铺开，
  // 换图后旧图孤儿 unlink（换背景不留文件堆，同 cleanDir 卫生家族）
  pickChatBg() {
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["album"],
      success: (res) => {
        const tmp = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!tmp) return;
        const old = this.data.chatBgSrc;
        const dest = CHAT_BG_DIR + "/bg" + Date.now() + ".jpg";
        fsm.mkdir({
          dirPath: CHAT_BG_DIR,
          recursive: true,
          complete: () => fsm.copyFile({
            srcPath: tmp,
            destPath: dest,
            success: () => {
              store.saveChatBg(dest);
              this.setData({ chatBgSrc: dest, chatInfoOpen: false });
              if (old && old !== dest) fsm.unlink({ filePath: old, fail() {} });
            },
            fail: () => wx.showToast({ title: "背景没存下来", icon: "none" })
          })
        });
      }
    });
  },

  resetChatBg() {
    const old = this.data.chatBgSrc;
    store.saveChatBg("");
    this.setData({ chatBgSrc: "", chatInfoOpen: false });
    if (old) fsm.unlink({ filePath: old, fail() {} });
  },

  // 查找聊天内容（v1.467.0，微信 聊天信息→查找聊天内容 同构收入口）：跳转已有搜索页
  //（v1.446.0 同构链），入口从 ⊕ 搬到微信同位置；先收浮层再跳（浮层不跨页残留）
  openSearchInInfo() {
    this.setData({ chatInfoOpen: false });
    wx.navigateTo({ url: "/pages/search/search", fail() {} });
  },

  // 图片、视频与文件（v1.553.0，微信 聊天信息→图片、视频与文件 同构收入口）：会话媒体汇总
  // 能力全在搜索页分类里（v1.222.0 起六分类），从微信同位置直达——跳搜索页带 tab 参数
  //（search onLoad 接），先收浮层再跳（浮层不跨页残留）
  openMediaInInfo() {
    this.setData({ chatInfoOpen: false });
    wx.navigateTo({ url: "/pages/search/search?tab=img", fail() {} });
  },

  // 清空聊天记录（v1.467.0，微信 聊天信息→清空聊天记录 同构收入口）：settings.clearChat
  //（v1.229.0 起）同一条账链搬进聊天页，页内即时反馈——store.clearHistory 触发本页
  // onHistoryCleared 监听（取消流式/清置顶/清列表），这里只管确认弹窗+账本+媒体文件；
  // 输入框草稿连着清（微信同款），背景在 /aigf_bg 独立目录清账本不碰（v1.466.0 口径）
  clearChatFromInfo() {
    wx.showModal({
      title: "清空聊天记录",
      content: "确定要清空全部聊天吗？清空后不可恢复。",
      confirmColor: "#fa5151",
      success: (res) => {
        if (res.confirm) {
          store.clearHistory();
          store.clearDraft();
          store.saveDigestState({}); // 清空=忘掉过去，摘要不能还记得已删对话（v1.259.0 口径）
          this.setData({ inputText: "" });
          cleanDir(CHAT_PHOTO_DIR, new Set());
          cleanDir(VIDEO_DIR, new Set());
          cleanDir(VOICE_DIR, new Set());
          this.setData({ chatInfoOpen: false });
          wx.showToast({ title: "已清空", icon: "success" });
        }
      }
    });
  },

  // 特有功能收编进 ⊕ 面板（v1.429.2）：正版微信没有的功能不再散在设置页/资料页做
  // 不三不四的入口，全部收进聊天加号栏——心动相册
  goGallery() {
    this.dismissPlus();
    wx.navigateTo({ url: "/pages/gallery/gallery", fail() {} });
  },

  goSearch() {
    this.dismissPlus();
    wx.navigateTo({ url: "/pages/search/search", fail() {} });
  },

  goFavorites() {
    this.dismissPlus();
    wx.navigateTo({ url: "/pages/favorites/favorites", fail() {} });
  },

  goSettings() {
    this.dismissPlus();
    wx.navigateTo({ url: "/pages/settings/settings", fail() {} });
  },

  // 点她发的名片卡（v1.268.0，微信推荐名片同构）：名片在微信里点开只是换个更大的展示，
  // 这里点卡翻转展开她的一句导语（人物志 friends 卷原文级）再点收起；per-item 翻转同
  // thinkOpen 先例（md 挂 item 层不进 msg，ctOpen 同理不入账本防持久化垃圾）。
  onContactTap(e) {
    const idx = e.currentTarget.dataset.idx;
    const it = this.data.renderList[idx];
    if (!it || !it.msg || !it.msg.contact) return;
    this.setData({ ["renderList[" + idx + "].ctOpen"]: !it.ctOpen });
  },

  // 点她发的文件卡（v1.409.0，微信文件预览页 同构）：浮层看类型角标+文件名+大小+时间，
  // 点遮罩收起。不真开文档（个人小程序 openDocument 需要真文件，本地造文件虚），
  // 浮层即完整反馈（微信里点开文件也是全屏预览页，这里是同构的收窄版）
  onFileTap(e) {
    const m = this.messages.find((x) => x.id === e.currentTarget.dataset.id);
    if (!m || !m.file) return;
    wx.vibrateShort({ type: "light", fail() {} });
    const d = new Date(m.ts);
    const pad = (n) => (n < 10 ? "0" + n : "" + n);
    this.setData({ openFileCard: { name: m.file.name, kind: m.file.kind, sizeKB: m.file.sizeKB, ts: m.ts, timeText: (d.getMonth() + 1) + "月" + d.getDate() + "日 " + pad(d.getHours()) + ":" + pad(d.getMinutes()) } });
  },

  onFileClose() {
    this.setData({ openFileCard: null });
  },

  // 点文字气泡里的裸链接（v1.657.0，微信聊天 URL 变蓝可点 同构收窄）：个人小程序不能开
  // 外链 web-view（同 v1.416.0 链接卡豁免口径），复制即完整反馈——wx.setClipboardData
  // 原生自带「内容已复制」toast。catchtap 不冒泡（防触发 onBubbleTap 回应浮条）
  onTextLinkTap(e) {
    wx.vibrateShort({ type: "light", fail() {} });
    wx.setClipboardData({ data: e.currentTarget.dataset.url });
  },

  // 点她转的链接卡（v1.416.0，微信文章链接卡点开进文章页 同构收窄）：浮层看标题+来源+
  // 时间，点遮罩或关闭收起。不真开文章（个人小程序不能跳外部链接，web-view 要企业主体，
  // 豁免说明写在浮层灰字），浮层即完整反馈（同 herfile 文件浮层先例）
  onLinkTap(e) {
    const m = this.messages.find((x) => x.id === e.currentTarget.dataset.id);
    if (!m || !m.link) return;
    wx.vibrateShort({ type: "light", fail() {} });
    const d = new Date(m.ts);
    const pad = (n) => (n < 10 ? "0" + n : "" + n);
    this.setData({ openLinkCard: { title: m.link.title, from: m.link.from, ts: m.ts, timeText: (d.getMonth() + 1) + "月" + d.getDate() + "日 " + pad(d.getHours()) + ":" + pad(d.getMinutes()) } });
  },

  onLinkClose() {
    this.setData({ openLinkCard: null });
  },

  goProfile() {
    wx.navigateTo({ url: "/pages/profile/profile" });
  },

  // 聊天信息头像行进资料页（v1.467.0）：裹一层不再用 goProfile 直挂 wxml——
  // me.nav-more-retired 钉守退役的导航 goProfile 形态不在 wxml 复现（v1.431.1 死按钮教训）
  goProfileFromInfo() {
    this.setData({ chatInfoOpen: false });
    wx.navigateTo({ url: "/pages/profile/profile", fail() {} });
  },

  // 我的头像单击=个人信息卡（微信同款：点自己头像进自己的资料页，v1.429.12 迁 pages/meinfo 卡页）
  goMyProfile() {
    wx.navigateTo({ url: "/pages/meinfo/meinfo", fail() {} });
  },

  // 头像单击=看资料（微信同款）
  onAvatarTap() {
    this.goProfile();
  },

  // 发照片/视频给她看（v1.215.0 相册混合多选，微信 ⊕→相册原生图+视频混选同构）：
  // chooseMedia → 按 fileType 分流持久化 → 逐条落库 → 请求。
  // 一次可勾多个（图视频混算 count 9），逐条落库成多条消息她一轮全看到（只对这组触发
  // 一轮回复，不逐张连环打请求）；拍摄仍单条。中途退出/流式开始时把已存下的全清掉，一个不留
  sendPhoto(sourceType) {
    if (this.data.streaming || !this.checkApiKey()) return;
    const version = this.historyVersion;
    wx.chooseMedia({
      count: sourceType === "camera" ? 1 : 9,
      mediaType: ["image", "video"],
      maxDuration: 60,
      sourceType: [sourceType || "album"],
      success: async (res) => {
        if (version !== this.historyVersion || this.data.streaming) return;
        const files = res.tempFiles || [];
        if (!files.length) return;
        const pending = [];
        let dropped = 0; // 拷贝失败没落盘的张数（v1.685.0）
        for (const f of files) {
          // 按 fileType 分流落盘：图片原图直存，视频走 chooseMedia 返回文件直拷
          const info = f.fileType === "video" ? null : await imageInfo(f.tempFilePath);
          const saved = f.fileType === "video"
            ? await this.persistChatVideo(f.tempFilePath)
            : await this.persistChatPhoto(f.tempFilePath, info.mime);
          if (saved) pending.push({ kind: f.fileType === "video" ? "video" : "image", path: saved, mime: info && info.mime });
          else dropped += 1;
          if (version !== this.historyVersion || this.data.streaming) {
            pending.forEach((p) => fsm.unlink({ filePath: p.path, fail() {} }));
            return;
          }
        }
        if (!pending.length) {
          wx.showToast({ title: "没存下来", icon: "none" });
          return;
        }
        // 部分失败诚实点名（v1.685.0，v1.684 相册收藏同族收口）：选 9 张 6 张拷贝失败时旧码
        // 3 条照发 6 张无声蒸发——用户不知道少的 6 张死在哪（典型：存储配额满），此后每批
        // 发照都少。全失败走上面的红字；混合成功补点名，不让照发把失败盖掉
        if (dropped > 0) wx.showToast({ title: dropped + " 张没存下来，其余已发出", icon: "none" });
        let messages = this.messages;
        for (const p of pending) {
          messages = messages.concat(messageComposer.userMedia({ id: "m" + this.msgSeq++, kind: p.kind, path: p.path, imageMime: p.mime, content: p.kind === "video" ? "[视频]" : "", ts: Date.now() }));
        }
        const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
        store.saveHistory(aligned); // 相册批发对位落账（v1.637.0 同发送口）：识图/落盘两 await 窗里另一实例落的账不被旧镜像整本覆写冲掉
        this.mood = chatFlow.photoShare().mood; // 给她看照片/视频=分享，正向互动
        this.requestAi(aligned); // 对位后的数组同进本轮上下文（v1.633 发送口口径）
      }
    });
  },

  persistChatPhoto(src, mime) {
    return new Promise((resolve) => {
      const ext = mime && mime.indexOf("image/") === 0 ? mime.slice(6).replace("jpeg", "jpg") : photoExtension(src);
      const dest = CHAT_PHOTO_DIR + "/c" + Date.now() + "." + ext;
      fsm.mkdir({
        dirPath: CHAT_PHOTO_DIR,
        recursive: true,
        complete: () => fsm.copyFile({
          srcPath: src,
          destPath: dest,
          success: () => resolve(dest),
          fail: () => resolve("")
        })
      });
    });
  },

  // 视频落盘（v1.215.0 起由相册混选分流调用；v1.203 独立视频格已删，微信 ⊕ 菜单本无此项）：
  // chooseMedia 默认已压缩，直接拷进独立目录（temp 路径会失效）
  persistChatVideo(src) {
    return new Promise((resolve) => {
      const dest = VIDEO_DIR + "/v" + Date.now() + ".mp4";
      fsm.mkdir({
        dirPath: VIDEO_DIR,
        recursive: true,
        complete: () => fsm.copyFile({
          srcPath: src,
          destPath: dest,
          success: () => resolve(dest),
          fail: () => resolve("")
        })
      });
    });
  },

  // ---- 表情包面板（v1.191.0，微信表情面板同构）：贴纸网格+添加格，与加号面板互斥 ----

  toggleSticker() {
    const open = !this.data.stickerOpen;
    if (!open) {
      // Contract: stickerOpen: false })
      this.closeSheet("sticker", { stickerOpen: false });
      return;
    }
    const stickers = store.loadStickers();
    // 存储卫生：清单里已不存在的贴纸文件清掉（同收藏页 onShow 模式，拷贝只增不删会吃配额）
    cleanDir(STICKER_DIR, new Set(stickers));
    this.replacePlus({ sheetClosing: false, sheetKind: "", stickerOpen: true, smileOpen: false, reactOpen: false, reactQuickOpen: false, stickers });
  },

  // ---- 经典表情面板（v1.205.0，微信输入栏笑脸同构）：emoji 网格点选插入输入栏，与 ⊕/表情包面板互斥 ----

  toggleSmile() {
    if (this.data.smileOpen) {
      this.closeSheet("smile", { smileOpen: false });
      return;
    }
    // Compatibility contract: plusOpen: false, stickerOpen: false.
    this.replacePlus({
      smileOpen: true,
      sheetClosing: false,
      sheetKind: "",
      stickerOpen: false,
      reactOpen: false,
      reactQuickOpen: false,
      recentEmojis: store.loadRecentEmojis()
    });
  },

  // 按住表情放大预览（v1.525.0，微信按住表情→面板上方放大 同构）：按下即显大字浮层、
  // 松手收浮层——插入仍走 tap（touchend 先清、tap 后到，不会双插），预览只是视觉陪伴不落账
  onEmojiTouchStart(e) {
    this.setData({ emojiPeek: e.currentTarget.dataset.emoji || "" });
  },

  onEmojiTouchEnd() {
    if (this.data.emojiPeek) this.setData({ emojiPeek: "" });
  },

  // 点选插入输入栏（面板不收，微信同款继续连点），并记进最近使用
  onEmojiTap(e) {
    const emoji = e.currentTarget.dataset.emoji;
    if (!emoji) return;
    // inputText: this.data.inputText + emoji is the programmatic insertion contract.
    const nextText = this.data.inputText + emoji;
    this.setData({ inputText: nextText, hasInput: !!nextText, recentEmojis: store.saveRecentEmoji(emoji) });
    this._inputText = nextText; // 程序性插入同步镜像（v1.235.1）
  },

  // 分类 tab 切换（v1.233.0，微信表情面板同构）：底部 tab 条点组换网格
  onEmojiTab(e) {
    const tab = Number(e.currentTarget.dataset.tab);
    if (!(tab >= 0) || tab >= EMOJI_GROUPS.length) return;
    this.setData({ emojiTab: tab });
  },

  // ---- 贴表情（v1.225.0，微信长按消息→贴表情同构）：气泡右下角挂回执表情，替换式（再贴换新），
  // 点贴纸撤销；模型侧由 chatPayload 双侧注入「他贴了个表情 X」，她看得见
  openReact(id) {
    this.replacePlus({ reactOpen: true, sheetClosing: false, sheetKind: "", reactTargetId: id, stickerOpen: false, smileOpen: false, editOpen: false, reactQuickOpen: false });
  },

  onReactClose() {
    this.closeSheet("react", { reactOpen: false, reactQuickOpen: false, reactTargetId: "", reactCur: "" });
  },

  // 点表情即贴并收面板（微信同款一步到位）；同一条已有贴纸直接覆盖，同款再点=取消
  // （v1.235.0，微信回应条同款 toggle），全量面板与六格浮条共用
  onReactTap(e) {
    const emoji = e.currentTarget.dataset.emoji;
    const id = this.data.reactTargetId;
    if (!emoji || !id) return;
    const m = this.messages.find((x) => x.id === id);
    if (!m) return this.onReactClose();
    m.reaction = m.reaction === emoji ? "" : emoji;
    // 回应对位落账（v1.636.0，账本回同步同族第十一钉·写账侧第四员）：贴回应是原地改态（content
    // 不变），同步口无自带窗口但镜像有龄——另一实例（收起悬浮双实例栈 v1.512.0）的后台落账链
    //（未接听 30s 灰字/流式 finish）落在本页上次对账之后，裸存 this.messages 整本覆写=那条静默
    // 蒸发（v1.624 读侧门只在 onShow 跑，前台一直开着触发不了）。按三元在当前账本原位补丁
    // reaction，其余条目原样保留；账里找不到（被清空/被删）放弃本口落账，回应只挂页面，回页
    // 重装按账本走
    const fresh = store.loadHistory() || [];
    const hit = fresh.findIndex((x) => x && x.role === m.role && x.content === m.content && x.ts === m.ts);
    if (hit >= 0) {
      fresh[hit].reaction = m.reaction;
      store.saveHistory(fresh);
    }
    const path = "renderList[" + this._renderIndex[id] + "].msg";
    this.closeSheet("react", { [path + ".reaction"]: m.reaction, reactOpen: false, reactQuickOpen: false, reactTargetId: "", reactCur: "" });
  },

  // 保存并重答（v1.647.0，ChatGPT 编辑消息重生成 同构，v1.185 重新生成/v1.239 继续生成同家族）：
  // 改我发的话，其后她基于旧话的回复整段截掉重新生成。旧回复不收变体库（v1.195.0 swipe 语义
  // 是「同轮不同答」，语境已变旧答案无意义），新回复落定为全新一条；变体挂账不设，落定链
  // _variantsPending 分支自然不触发
  saveEditUser() {
    const id = this.data.editId;
    const draft = (this.data.editDraft || "").trim();
    if (!id || !draft || this.unloaded || this.data.streaming) {
      this.cancelEdit();
      return;
    }
    const m = this.messages.find((x) => x.id === id);
    if (!m || m.content === draft) {
      this.cancelEdit();
      return;
    }
    const midx = this.messages.findIndex((x) => x.id === id);
    if (midx < 0) {
      this.cancelEdit();
      return;
    }
    // 改稿窗口对位落账（账本回同步同族口径，v1.635 saveEdit 同款）：半屏面板分钟级窗，
    // 改前三元快照（此处 m.content 还没动）在当下账本倒序定位（同 alignLedgerSave 扫描方向，
    // 同文可多条不按下标）原位补丁新文案——窗里另一实例落的账原样保留；账里找不到（面板开着
    // 时被清空/被删）静默取消不落库（v1.636 找不到不硬写口径）
    const origin = { role: "user", content: m.content, ts: m.ts };
    const fresh = store.loadHistory() || [];
    let hit = -1;
    for (let i = fresh.length - 1; i >= 0; i -= 1) {
      const x = fresh[i];
      if (x && x.role === "user" && x.content === origin.content && x.ts === origin.ts) { hit = i; break; }
    }
    if (hit < 0) {
      this.cancelEdit();
      return;
    }
    // hit 之后账里若已有他的新话（菜单按「后面没有他的消息」出项，此场景只能是双实例窗里
    // 另一实例续了话）——对话已往前走，旧话编辑重答落不回去，放弃本口落账（同 v1.636 口径，
    // 不把另一实例发的话一起截掉=账本回同步家族禁形）
    for (let i = hit + 1; i < fresh.length; i += 1) {
      if (fresh[i] && fresh[i].role === "user") {
        this.cancelEdit();
        return;
      }
    }
    // 原位补丁+整段截除合一：其后她基于旧话的回复全部不要（slice(0, hit+1)）；译文随旧文字
    // 失效一并清（v1.649.0 他侧翻译同家族，她侧 saveEdit v1.635 同款先例——先翻译再改字，
    // 灰字是旧文的译文，挂着就错位）；译文不落库（v1.199 口径），账本条目本就无此字段
    fresh[hit].content = draft;
    store.saveHistory(fresh.slice(0, hit + 1));
    m.content = draft;
    m.translated = "";
    const path = "renderList[" + this._renderIndex[id] + "].msg";
    this.cancelEdit();
    this.setData({
      [path + ".content"]: draft,
      [path + ".translated"]: "",
      ["renderList[" + this._renderIndex[id] + "].md"]: this.mdOf(m) // 编辑改稿 md 同步（v1.236.0）
    });
    // 内存截断交给 requestAi 开笔 setMessages 整本换装（regenerateReply 同款姿势）：hist 截到
    // 本条为止，旧回复随开笔出内存；落定对位接账本末尾。重答轮是 attempt0=0 开局轮（迟滞/
    // 离开挂账按开局轮走），被撞退出时账本已是改后截断态、旧回复留在屏上由 onShow
    // 对位门兜底（v1.605）
    this.requestAi(this.messages.slice(0, midx + 1));
  },

  // 双击消息气泡=弹快捷回应条（v1.235.0，微信双击消息→回应 同构）：350ms 双击窗（微信
  // 双击检测同款）；多选态点气泡仍走勾选（v1.226.0 原语义），流式中不弹；AI 失败气泡单击保持重试
  onBubbleTap(e) {
    const id = e.currentTarget.dataset.id;
    if (this.data.multiOpen) return this.toggleSel(e);
    if (this.data.streaming) return;
    const now = Date.now();
    if (this._bubbleTapAt && this._bubbleTapId === id && now - this._bubbleTapAt < 350) {
      this._bubbleTapAt = 0;
      return this.openQuickReact(id);
    }
    this._bubbleTapAt = now;
    this._bubbleTapId = id;
    const m = this.messages.find((x) => x.id === id);
    if (m && m.role === "ai" && m.failed && this.checkApiKey()) {
      // v1.641.0 账本回同步同族（窗前旧镜像截断覆写收编）：重试口删裸存——失败气泡从未
      // 落库（store.saveHistory 滤 failed，v1.633 已钉「账本里没有要删的东西」），窗前镜像
      // slice(0, indexOf(m)) 整本覆写只为删一条账里没有的条目，纯遗留覆写位：镜像龄窗里
      // 另一实例（收起悬浮双实例栈 v1.512.0）落的账被整本冲掉，且老失败气泡混在中间时
      // 其后成功消息也整段蒸发。重试上下文改传当下账本（v1.633 发送口「即见即入」口径），
      // 顺带不再把历史失败气泡混进 LLM 上下文；页面态由 setMessages 从账本换装（view=账）
      this.requestAi(store.loadHistory() || []);
    }
  },

  // 弹六格回应浮条（微信同款）：互收全部面板，reactCur 带出当前回应做高亮
  openQuickReact(id) {
    const m = this.messages.find((x) => x.id === id);
    if (!m) return;
    wx.vibrateShort({ type: "light", fail() {} }); // 回应浮条触感（v1.231.0 口）
    this.replacePlus({
      reactQuickOpen: true,
      reactOpen: false,
      stickerOpen: false,
      smileOpen: false,
      editOpen: false,
      reactTargetId: id,
      reactCur: m.reaction || ""
    });
  },

  // 点气泡角的贴纸撤销（微信点贴纸同款移除），撤销零打扰
  onReactRemove(e) {
    const id = e.currentTarget.dataset.id;
    const m = this.messages.find((x) => x.id === id);
    if (!m || !m.reaction) return;
    m.reaction = "";
    // 撤回应同贴回应口径（v1.636.0，sync.react-align 同族）：三元原位补丁 reaction，账里
    // 找不到（被清空/被删）放弃本口落账
    const fresh = store.loadHistory() || [];
    const hit = fresh.findIndex((x) => x && x.role === m.role && x.content === m.content && x.ts === m.ts);
    if (hit >= 0) {
      fresh[hit].reaction = "";
      store.saveHistory(fresh);
    }
    const path = "renderList[" + this._renderIndex[id] + "].msg";
    this.setData({ [path + ".reaction"]: "" });
  },

  // ---- 语音消息（v1.206.0，微信按住说话同构）：录音→SiliconFlow ASR 转写→她听到文字，气泡可回放 ----

  // 输入栏左侧话筒：按住说话/文字两态切换（微信同款），切走时互收全部面板
  toggleVoice() {
    this.dismissPlus({ voiceMode: !this.data.voiceMode, stickerOpen: false, smileOpen: false, reactOpen: false, reactQuickOpen: false });
  },

  // 按下开录（60s 上限同微信单条语音），松开走 recorder.onStop → onVoiceRecorded
  onTalkStart(e) {
    if (this.data.recording) return;
    if (this.data.streaming) {
      wx.showToast({ title: "她在说话，稍等", icon: "none" });
      return;
    }
    if (!this.checkApiKey()) return;
    // 通话中不录音（v1.617.0，!callBridge.findCall() 同款探针，通话同族第九钉）：收起悬浮
    //（v1.512.0）开了边通话边打字的路径，聊天页输入面板全开——语音条和语音输入浮层（两条
    // 录音路都绑 onTalkStart）按住照录：麦克风正被通话占着，录出来的东西发成 [语音] 消息
    // 还开着回复轮。微信同构：通话本身就是语音——他已在电话里跟她说话，再发一条语音消息
    // 是给不在场的人听的；她说「听到你说的」指通话原话（挂断才入账），不是这条 [语音]。
    // 通话中想说话走通话页按住说话（v1.432.0 通话内转写），想发字打字；切模式/开浮层不挡
    //（面板可见按住才拦，微信同款），单实例旧世界聊天页埋底打不了字，此路不可达守卫恒真
    // 零行为变化。
    if (callBridge.findCall()) {
      wx.showToast({ title: "通话中使用不了", icon: "none" });
      return;
    }
    this._voiceCancel = false;
    this._talkZone = false;
    this.setData({ recording: true, talkCancel: false, talkLeft: 0 });
    this._talkStartY = e && e.touches && e.touches[0] ? e.touches[0].clientY : 0;
    // 打断她的播（v1.587.0，对讲机 barge-in 家族第二刀，v1.584.0 通话页同款反馈回路）：
    // 她的语音气泡/朗读正从喇叭播出时按住说话，录音把她的话混进转写发回她（半双工变回
    // 全双工的幻听）——按下即停播；停播引出的连播被 chainVoiceNext 的录音守卫拦住不会
    // 接着放；未在播是无害空操作。播放态同帧落位复位（v1.588.0，recallMsg 撤回同款
    // stop+三态清零连排）：stop() 触发的是 onStop 不是 onEnded，等 onEnded 清态永远等
    // 不来——语音条亮着播放中、进度色冻在半路，再点同条还先走暂停分支
    if (this.audio && this.data.playingVoice) {
      try { this.audio.stop(); } catch (e) { /* 已停 */ }
      this.setData({ playingVoice: "", pausedVoice: "", voiceProg: 0 });
    }
    this.recorder.start({ duration: 60000, format: "mp3", sampleRate: 16000, numberOfChannels: 1 });
    // 最后 10 秒倒计时（v1.223.0，微信按住说话同构）：红字「还能说 N″」，0 即不显示
    this.startTalkCountdown();
  },

  // 录音 60s 上限的最后 10 秒提示：每秒算剩余，≤10 才亮；0 复位，stop 路径统一收
  startTalkCountdown() {
    this.clearTalkCountdown();
    const t0 = Date.now();
    this._talkTimer = setInterval(() => {
      const left = 60 - Math.floor((Date.now() - t0) / 1000);
      if (left > 0 && left <= 10) {
        if (this.data.talkLeft !== left) this.setData({ talkLeft: left });
      } else if (this.data.talkLeft !== 0) {
        this.setData({ talkLeft: 0 }); // 前段不亮/录音自动停后的余拍都归位
      }
    }, 500);
  },

  clearTalkCountdown() {
    if (this._talkTimer) {
      clearInterval(this._talkTimer);
      this._talkTimer = null;
    }
    if (this.data.talkLeft) this.setData({ talkLeft: 0 });
  },

  // 按住中上滑进取消区（v1.214.0，微信按住说话 touchmove 同构）：上滑 80px 进区，回落 40px 以下出区（滞回防边界抖动），只在状态翻转时 setData
  onTalkMove(e) {
    if (!this.data.recording || !e || !e.touches || !e.touches[0]) return;
    const deltaY = this._talkStartY - e.touches[0].clientY;
    if (!this._talkZone && deltaY >= 80) {
      this._talkZone = true;
      this.setData({ talkCancel: true });
    } else if (this._talkZone && deltaY < 40) {
      this._talkZone = false;
      this.setData({ talkCancel: false });
    }
  },

  // 松开发送；取消区松手同滑出/中断（touchcancel）按微信同款取消不发送
  onTalkEnd() {
    if (!this.data.recording) return;
    if (this._talkZone) {
      this._voiceCancel = true;
      this._talkZone = false;
    }
    this.recorder.stop();
  },

  onTalkCancel() {
    if (!this.data.recording) return;
    this._voiceCancel = true;
    this._talkZone = false;
    this.recorder.stop();
  },

  // onStop 回调：取消/没录上丢弃，否则转写后发送（talkCancel 与 recording 同帧复位，按钮文案一步归位）
  onVoiceRecorded(res) {
    const wasRecording = this.data.recording;
    this.setData({ recording: false, talkCancel: false });
    this.clearTalkCountdown(); // 松手/60s 自动停统一收倒计时（v1.223.0）
    if (!wasRecording) return;
    if (this._voiceCancel) {
      this._voiceCancel = false;
      return;
    }
    if (!res || !res.tempFilePath || !res.duration) {
      wx.showToast({ title: "没录上，再试一次", icon: "none" });
      return;
    }
    // 语音输入分岔（v1.465.0，微信 ⊕→语音输入 同构）：转成文字进输入框，不落语音消息
    if (this._voiceInputMode) {
      this.voiceInputTranscribe(res.tempFilePath);
      return;
    }
    this.sendVoice(res.tempFilePath, res.duration);
  },

  // 语音输入转写（v1.465.0，微信 ⊕→语音输入 同构）：SiliconFlow SenseVoice 同 asr 管线
  // （与按住说话转写共用一条），成功追加进输入框（现有文字后接着写，改完再发微信同款）；
  // 没配 key/没听清 toast 提示且浮层留着可重说——语音输入没有 [语音] 占位降级可言（落库
  // 的占位是给她的提示，这里是给自己打的字，落不了字就明说）
  voiceInputTranscribe(tempPath) {
    const key = this.settings ? this.settings.siliconKey : "";
    if (!key) {
      wx.showToast({ title: "语音 key 未配置，转不了文字", icon: "none" });
      return;
    }
    wx.showLoading({ title: "正在听…", mask: false });
    asr.transcribe(tempPath, key).then((r) => {
      wx.hideLoading();
      if (!this._voiceInputMode) return; // 等转写时点了遮罩取消：字不再进框（取消语义完整）
      const t = (r.text || "").trim();
      if (r.status !== 200) {
        // v1.680.0 按 status 点名真因（tts.whyText 同一真相阶梯）：欠费/被拒谎报「没听清」
        // 会让用户对着话筒喊三遍——账单问题不是听觉问题
        wx.showToast({ title: "转不了文字（" + tts.whyText(r.status, key) + "）", icon: "none" });
        return;
      }
      if (!t) {
        wx.showToast({ title: "没听清，再说一遍", icon: "none" });
        return;
      }
      this.setData({ inputText: (this.data.inputText || "") + t, voiceInputOpen: false });
      this._voiceInputMode = false;
    });
  },

  // 转写（SiliconFlow SenseVoice，与她发语音/TTS 共用 siliconKey）：失败/没配 key 空文案降级，
  // 语音照发——她看到 [语音] 知道你说了话（听不到内容），回放不依赖转写。
  // 松手到落库有几秒上传转写（微信语音即时可见，这条降级链补等待态 v1.218.0）；
  // 转写上传逻辑抽 utils/asr.js（v1.432.0，通话页按住说话同管线）
  sendVoice(tempPath, durationMs) {
    const key = this.settings ? this.settings.siliconKey : "";
    if (!key) {
      this.commitVoice(tempPath, durationMs, "");
      return;
    }
    wx.showLoading({ title: "正在听…", mask: false });
    asr.transcribe(tempPath, key).then((r) => {
      wx.hideLoading();
      const t = (r.text || "").trim();
      // v1.680.0 非 200 按 status 点真因；200 空文案才是真没听清（[语音] 占位照发不变）
      if (r.status !== 200) wx.showToast({ title: "转写没成功（" + tts.whyText(r.status, key) + "），她听不到内容", icon: "none" });
      else if (!t) wx.showToast({ title: "转写没成功，她听不到内容", icon: "none" }); // 失败可见（v1.424.0）：原静默降级让她不听时无从排查
      this.commitVoice(tempPath, durationMs, t);
    });
  },

  // 落库（发图同构：拷独立目录+账本+渲染+触发回复）；转写空 → [语音] 占位（同表情包语义）。
  // 拷前先建目录（v1.680.0）：全新安装首条语音时 /aigf_voice 还没人建（cleanDir 只清不建，
  // 收藏语音再发口同姿势），copyFile 直炸「语音没存下来」——红/绿态共用这条落库链
  commitVoice(tempPath, durationMs, text) {
    if (this.unloaded || !this.checkApiKey()) return;
    const dest = VOICE_DIR + "/v" + Date.now() + ".mp3";
    fsm.mkdir({
      dirPath: VOICE_DIR,
      recursive: true,
      complete: () => fsm.copyFile({
        srcPath: tempPath,
        destPath: dest,
        success: () => this.pushVoice(dest, durationMs, text),
        fail: () => wx.showToast({ title: "语音没存下来", icon: "none" })
      })
    });
  },

  pushVoice(dest, durationMs, text) {
    // 占位补全只归落账层：调用方（按住说话转写/收藏语音再发）只传真转写，空即 [语音] 占位
    const transcript = (text || "").trim();
    const userMsg = messageComposer.voice({ id: "m" + this.msgSeq++, content: transcript || "[语音]", path: dest, durationMs, ts: Date.now() });
    const messages = this.messages.concat(userMsg);
    const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
    store.saveHistory(aligned); // 语音对位落账（v1.637.0 同发送口）：转写/上传窗里另一实例落的账不被旧镜像整本覆写冲掉，结算仍用本地镜像零漂移
    // 结算只吃转写真文字（v1.574.0，占位不冒充可结算文本家族）：转写空时落账内容是
    // 「[语音]」占位，旧版占位字面整字喂进话题引擎——情绪规则/位置/惦记/承诺/纠错/生日
    // 六路对占位字面全部空转。结算层拿空串：字面无话即无话可评，心跳节奏照旧；
    // 展示/搜索占位收窄（v1.568/570/571）与模型叙事层（chatPayload 语音转写说明）不动。
    const turn = chatLifecycle.applyUserTurn({ mood: this.mood, previousMessages: this.messages, messages, text: transcript, settleAbsence: false });
    this.mood = turn.mood;
    if (turn.cityShift) this._cityShift = turn.cityShift;
    // 转写落地撞她流式生成（v1.590.0）：她上一轮还没说完时语音先落了账——迟滞 awake()
    // 见 streaming 在会静默退出，这条就永远没人接（气泡在、她不回）。转写上传窗 mask:false
    // 可抢发（loading 不挡手），窗口真实存在。挂一个旗标，她这轮落定（finish 收口，失败/
    // 取消/继续轮同口）后统一补答；旗标消耗一次即清，重试轮/后续消息的下一轮收口照样补
    if (this.data.streaming) { this._pendingVoiceReply = true; return; }
    this.requestAi(aligned); // 对位后的数组同进本轮上下文（v1.633 发送口口径）
  },

  // 点语音 chip 回放（微信点语音条同款）：再点停止；文件被清时 onError 提示同视频灰块语义
  playVoice(e) {
    const m = this.messages.find((x) => x.id === e.currentTarget.dataset.id);
    this.playVoiceOf(m);
  },

  // 播放核心（v1.444.0 从 playVoice 抽出）：气泡 chip 点击与长按「朗读」合成完自动播
  // 走同一条链（InnerAudioContext 单例/进度态/听筒/倍速全共用，零分叉）
  playVoiceOf(m) {
    if (!m || !m.voicePath || m.recalled) return;
    if (this.data.recording) {
      // 录音中不听（v1.587.0，barge-in 家族反向半）：按住说话时点语音条/朗读/连播都
      // 不放——播了就是把她喇叭里的话录进转写（按下停播的前向半同一条回路），轻提示在哪收
      wx.showToast({ title: "录音中，松手再听", icon: "none" });
      return;
    }
    if (!this.audio) {
      this.audio = wx.createInnerAudioContext();
      this.audio.onEnded(() => {
        this.setData({ playingVoice: "", pausedVoice: "", voiceProg: 0 });
        this.chainVoiceNext(); // 语音连播（v1.537.0）：播完接放后面第一条她侧未听语音
      });
      this.audio.onError(() => {
        this.setData({ playingVoice: "", pausedVoice: "", voiceProg: 0 });
        wx.showToast({ title: "语音已清理", icon: "none" });
      });
      // 播放进度（v1.248.0，iOS 微信语音条同构）：onTimeUpdate 算百分比整数经 --vp 下发，
      // 值变化才 setData（_lastVoiceProg 守卫）；以真实 duration 为准，与字数粗估的 voiceSec 无关
      this.audio.onTimeUpdate(() => {
        const dur = this.audio.duration || 0;
        const cur = this.audio.currentTime || 0;
        if (dur <= 0) return;
        const p = Math.min(100, Math.round((cur / dur) * 100));
        if (p !== this._lastVoiceProg) {
          this._lastVoiceProg = p;
          this.setData({ voiceProg: p });
        }
      });
    }
    if (this.data.playingVoice === m.id) {
      // 播放中→暂停（v1.554.0，微信 8.0.4x 语音条暂停 同构）：停在当前秒不重头，
      // voiceProg 保留（进度色停住），再点同条从暂停处续播；暂停不掐连播旗——
      // onPause 不触发 onEnded 连播不会误走，续播播完照常接链（微信同款）
      this.audio.pause();
      this.setData({ playingVoice: "", pausedVoice: m.id });
      return;
    }
    if (this.data.pausedVoice === m.id) {
      // 暂停中→续播（v1.554.0，微信同构）：InnerAudioContext pause 后 play 自动从
      // currentTime 接着放；听筒/倍速重设与起播同款（暂停期间切档续播即生效）
      this.setData({ pausedVoice: "", playingVoice: m.id });
      wx.setInnerAudioOption({ speakerOn: !store.loadEarpiece(), fail() {} });
      this.audio.playbackRate = store.loadVoiceFast() ? 2 : 1;
      this.audio.play();
      return;
    }
    this._lastVoiceProg = 0;
    this._voiceChainFrom = m.id; // 连播起点（v1.537.0）：播完后从这条往后找未听语音
    this.setData({ playingVoice: m.id, pausedVoice: "", voiceProg: 0 }); // 切条收旧暂停态（暂停唯一，微信同款）
    this.audio.src = m.voicePath;
    // 语音未读（v1.521.0，微信未听语音条浅色 同构）：点开播放即点亮已听——她侧语音入库
    // played:false，首播标 true 落账（重进 app 未听的还是未听态，微信同款持久口径）；
    // 旧账无 played 字段（undefined）不显未听，历史语音不回溯变灰。自己录的语音无未听语义
    //（微信自己发的语音条不挂未读），只她侧入库 played:false、两侧播放都可点亮
    if (m.played !== true) {
      m.played = true;
      // 已听对位落账（v1.636.0，同贴回应口径 sync.react-align）：三元原位补丁 played，账里
      // 找不到放弃本口落账（未听浅色回页重装按账本走）
      const fresh = store.loadHistory() || [];
      const hit = fresh.findIndex((x) => x && x.role === m.role && x.content === m.content && x.ts === m.ts);
      if (hit >= 0) {
        fresh[hit].played = true;
        store.saveHistory(fresh);
      }
      const vi = this.data.messages.findIndex((x) => x.msg && x.msg.id === m.id);
      if (vi >= 0) this.setData({ ["messages[" + vi + "].msg.played"]: true });
    }
    // 听筒播放（v1.227.0，微信 设置→聊天→使用听筒播放语音 同构）：播放前按开关档设置，
    // 开着走听筒（像打电话）关了走扬声器，切档即时生效；两侧语音（他的录音/她的 TTS）同管
    wx.setInnerAudioOption({ speakerOn: !store.loadEarpiece(), fail() {} });
    // 2 倍速（v1.228.0，微信长按语音条→2倍速播放 同构）：播放前按全局档设速率，长按语音条可切换
    this.audio.playbackRate = store.loadVoiceFast() ? 2 : 1;
    this.audio.play();
  },

  // 语音连播（v1.537.0，微信未听语音连播 同构）：一条未听语音播完自动接放它后面第一条
  // 未听语音——只往后找不回头（微信连播顺着聊天往下串），只链她侧（微信连播只串未读的
  // 对方语音，自己发的从不自动续播）；页面卸载掐断。v1.554.0 起暂停不再置手停旗——
  // onPause 不触发 onEnded 连播本来就停着，续播播完照常接链（微信暂停同款）。
  // 接链走 playVoiceOf 同一条播放核心——未读点亮/进度/听筒/倍速全复用零分叉；
  // 中间隔着别的消息类型不碍事（只认 voicePath），onError 语音已清理就地停住不跳条
  //（清理语音链上下一条也听不了，如实收窄）
  chainVoiceNext() {
    if (this.unloaded) return;
    if (this.data.recording) return; // 录音中连播不接（v1.587.0）：按下停播引出的 onEnded 不许自动续放（playVoiceOf 守卫的静默入口）
    const idx = this.messages.findIndex((x) => x && x.id === this._voiceChainFrom);
    for (let i = (idx < 0 ? 0 : idx + 1); i < this.messages.length; i++) {
      const nx = this.messages[i];
      if (nx && nx.role === "ai" && nx.voicePath && !nx.recalled && nx.played !== true) {
        this.playVoiceOf(nx);
        return;
      }
    }
  },

  // 长按语音条（v1.228.0，微信长按语音条菜单同构）：action sheet 动态项——转文字（v1.410.0，
  // 微信长按语音条→转文字同款：content 原文已在账，他侧是转写文本她侧是她说的话；转写降级
  // 空文案时不出此项）+ 速率切换（2倍速播放/恢复正常速度，全局记忆）+ 听筒切换（用听筒播放/
  // 用扬声器播放，与设置页开关同源）+ 收藏/提醒/删除（v1.555.0 尾两项+v1.650.0 补提醒，微信
  // 长按语音条菜单同位次——chip catchlongpress 把长按拦走后收藏只能绕多选，微信同场景菜单
  // 尾端就是这几项，提醒是 v1.415.0 全消息类型标配在语音条上的漏网补位；我侧 2 分钟撤回窗内
  // 同槽出「撤回」走通用菜单同一规则）；正在回放中切换立即生效（速率热改 playbackRate，
  // 听筒重设 setInnerAudioOption 不重播），点别处取消零打扰。分发按 pick 字符串不按下标（v1.461.0
  // 双菜单同款心智），速率/听筒项文案反着写（当前态的反向动作）
  onVoiceRate(e) {
    wx.vibrateShort({ type: "light", fail() {} }); // 触感反馈（v1.231.0，微信长按语音条同款）
    const m = e && e.currentTarget && e.currentTarget.dataset.id
      ? this.messages.find((x) => x.id === e.currentTarget.dataset.id)
      : null;
    const items = [];
    // 转文字（v1.410.0 微信长按语音条→转文字 同构）：转写有文案出项展开灰字块；[语音] 占位
    // （转写失败/无 key 降级）v1.653.0 同项名出「转文字」重试——微信转文字失败可重试同构，
    // 转写不再是发送时一次性机会（asr 重试补丁 content，复制/搜索/引用/置顶预览全链复活）。
    // 重试是落账补丁动作，流式中不出（同编辑守卫口径）；她侧语音 content 是 TTS 原文无占位
    // 语义（占位只在他侧录音转写降级），撤回灰字没有转写价值
    if (m && m.content && m.content !== "[语音]") items.push("转文字");
    else if (m && m.role === "user" && m.content === "[语音]" && !m.recalled && !this.data.streaming) items.push("转文字");
    const fast = store.loadVoiceFast();
    const ear = store.loadEarpiece();
    items.push(fast ? "恢复正常速度" : "2倍速播放");
    items.push(ear ? "用扬声器播放" : "用听筒播放");
    if (m) {
      items.push("收藏"); // 语音收藏（v1.452.0 favoriteMsg 分支，chip 拦长按后终于直连）
      // 提醒（v1.650.0，微信长按语音条→提醒 同构）：v1.415.0 提醒是全消息类型标配（通用菜单
      // 挂置顶后搜一搜前），语音条 chip catchlongpress 拦长按走专用菜单（v1.228.0）后漏网；
      // 位次同微信 收藏→提醒→删除（转发单对话无语义同 v1.555 口径），onRemind 通用链零改直复
      // （msgTs+previewOf 对语音条都有，转写降级占位「[语音]」也照落提醒预览）
      items.push("提醒");
      items.push(m.role === "user" && Date.now() - m.ts < 2 * 60 * 1000 ? "撤回" : "删除"); // 我侧窗内撤回/其余删除，同通用菜单撤回删除同槽口径
      // 多选+置顶聊天（v1.654.0，微信长按语音条→多选/置顶 同构）：v1.226 多选/v1.414 置顶聊天
      // 是全消息类型标配，同 v1.650 提醒漏网家族——专用菜单拦截后逐项补。多选流式中不进选择态
      // （同通用菜单守卫），置顶 togglePin 按 ts 定位对语音条照常；位次挂删除后（微信语音条
      // 菜单删除→多选 同位次），置顶/取消置顶同槽（v1.414 通用菜单口径）
      if (!this.data.streaming) items.push("多选");
      items.push(store.loadPin() === m.ts ? "取消置顶" : "置顶聊天");
    }
    wx.showActionSheet({
      itemList: items,
      success: (res) => {
        const pick = items[res.tapIndex];
        if (pick === "转文字") {
          if (m.content === "[语音]") this.retryTranscribe(m); // v1.653.0 占位重试转写（微信转文字失败可重试 同构）
          else this.setData({ showTranscript: m.id }); // 微信同款：语音条下方出灰字块，点收起或展开另一条时换位
        } else if (pick === "收藏") {
          this.favoriteMsg(m);
        } else if (pick === "提醒") {
          this.onRemind(m); // v1.650.0 语音条提醒（通用链零改直复，v1.415.0 通用菜单先例）
        } else if (pick === "多选") {
          this.enterMulti(); // v1.654.0 语音条多选（通用链零改直复，v1.226.0 通用菜单先例）
        } else if (pick === "置顶聊天" || pick === "取消置顶") {
          this.togglePin(m); // v1.654.0 语音条置顶（通用链零改直复，v1.414.0 通用菜单先例）
        } else if (pick === "删除") {
          if (m.role === "user") this.delUserMsg(m); // 删除守卫已收暂停态（v1.554.0，暂停中的也停）
          else this.delReply(m);
        } else if (pick === "撤回") {
          this.recallMsg(m);
        } else if (pick === "恢复正常速度" || pick === "2倍速播放") {
          const on = store.saveVoiceFast(pick === "2倍速播放");
          if (this.audio) this.audio.playbackRate = on ? 2 : 1;
          wx.showToast({ title: on ? "已切换 2 倍速" : "已恢复正常速度", icon: "none" });
        } else if (pick === "用扬声器播放" || pick === "用听筒播放") {
          const on = store.saveEarpiece(pick === "用听筒播放");
          wx.setInnerAudioOption({ speakerOn: !on, fail() {} });
          wx.showToast({ title: on ? "语音从听筒播放" : "语音从扬声器播放", icon: "none" });
        }
      },
      fail() {}
    });
  },

  // [语音] 占位重试转写（v1.653.0，微信转文字失败可重试 同构）：asr 只在发送时跑一次
  // （v1.206.0），失败降级 [语音] 占位后转写永久丢失——复制/搜索/引用/置顶预览全链只剩占位
  // 字面。重试走 asr 同管线（voicePath 账内本地文件 uploadFile 直传同 sendVoice），成功按
  // saveEdit 补丁姿势（v1.635.0）原位替换 content——改前三元（role+[语音]+ts，毫秒 ts 实际
  // 唯一）在当下账本定位，hit<0=转写窗里被删/清空 toast 放弃不硬写回旧镜像；不触发她回复
  // （微信转文字零回复同构，模型上下文下次请求自然吃到真文字），转写空 toast 失败可见
  // （v1.424.0 同款文案）。无 key 提示同语音输入浮层口径（v1.465.0）
  retryTranscribe(m) {
    const key = this.settings ? this.settings.siliconKey : "";
    if (!key) {
      wx.showToast({ title: "语音 key 未配置，转不了文字", icon: "none" });
      return;
    }
    wx.showLoading({ title: "正在听…", mask: false });
    asr.transcribe(m.voicePath, key).then((r) => {
      wx.hideLoading();
      if (this.unloaded) return;
      const t = (r.text || "").trim();
      if (r.status !== 200) {
        // v1.680.0 真因点名（tts.whyText 同一真相阶梯）：重试用户最需要知道为什么还不行
        wx.showToast({ title: "转写没成功（" + tts.whyText(r.status, key) + "）", icon: "none" });
        return;
      }
      if (!t) {
        wx.showToast({ title: "转写没成功，她听不到内容", icon: "none" });
        return;
      }
      const origin = { role: m.role, content: m.content, ts: m.ts };
      const fresh = store.loadHistory() || [];
      const hit = fresh.findIndex((x) => x && x.role === origin.role && x.content === origin.content && x.ts === origin.ts);
      if (hit < 0) {
        wx.showToast({ title: "这条语音已不在聊天里", icon: "none" });
        return;
      }
      m.content = t;
      fresh[hit].content = t;
      store.saveHistory(fresh);
      // 账本侧只补 content（fresh 条目与内存对象分离，同 saveEdit v1.635 口径）；renderList
      // 定位不到（转写窗里 onShow 重排 id 漂移的罕见口）账已落、灰字块等重排后自然可出
      const rid = this._renderIndex[m.id];
      const patch = rid != null
        ? { ["renderList[" + rid + "].msg.content"]: t, ["renderList[" + rid + "].md"]: this.mdOf(m) }
        : {};
      patch.showTranscript = m.id; // 微信转文字成功即显文字（vt 灰字块 v1.410 家族渲染两侧已通）
      this.setData(patch);
    });
  },

  // 收起转文字灰字块（v1.410.0，微信同款「收起文字」）
  onHideTranscript() {
    this.setData({ showTranscript: "" });
  },

  // 她发语音（v1.207.0，SillyTavern TTS 扩展同构）：开关开着时把这条回复转语音，
  // 落 /aigf_voice（与他共目录，onLoad 孤儿回收/存储页清语音一并覆盖）挂气泡 chip，
  // 回放与他的语音共用同一个 InnerAudioContext 单例和 playingVoice 态。
  // 失败/没开/退出/清空全程静默——纯文字照常在，不碰主聊天链路。
  // v1.444.0 起 force=true 绕过全局开关（长按「朗读」按需合成，开关只管自动转），返回落盘路径
  //（成功/失败都回传，调用方决定要不要反馈——自动转链静默，朗读链要 toast）。
  async maybeSpeak(m, text, force) {
    if (!text || (!force && !store.loadAiVoice()) || this.unloaded) return null;
    // 通话中不自动转语音（v1.620.0，!callBridge.findCall() 同款探针，通话同族第十二钉）：收起
    // 悬浮（v1.512.0）里回复轮照跑，语音开关开着时落定的回复经 settleReply speak 回调走自动
    // 转链——语音气泡落账。微信同构：正通着话她的每一句话都走通话（通话内转写已在他耳边），
    // 聊天页再挂一条她的语音条=她在电话里又给你发了条语音，同页双声源；真有话电话里说，
    // 挂断回页才轮到「发语音」。只拦自动转链——长按朗读（force=true）是用户主动点的动作，
    // 通话中想回听照常可点（面板可见才点得到，同 v1.617 口径）；合成/写盘/挂条全在守卫后，
    // 短路零开销。单实例旧世界通话时聊天页不可见，此路不可达守卫恒真零行为变化。
    if (!force && callBridge.findCall()) return null;
    const r = await tts.synthesize(text, this.settings.siliconKey || "", store.loadTtsVoice());
    if (!r.buf || this.unloaded || this._renderIndex[m.id] === undefined) return { path: null, status: r.status };
    const path = VOICE_DIR + "/v" + Date.now() + ".mp3";
    // 拷前先建目录（v1.681.0，同 commitVoice v1.680.0 口径——收藏语音再发口同姿势）：全新
    // 安装 VOICE_DIR 还没人建过时 writeFile 对不存在目录直炸，fail: resolve 吞掉即静默丢
    // 语音（合成钱白花连红字都没有）。同页三口同目录（收藏再发/commitVoice/本口），独漏本口。
    await new Promise((resolve) => {
      fsm.mkdir({ dirPath: VOICE_DIR, recursive: true, complete: resolve });
    });
    await new Promise((resolve) => {
      fsm.writeFile({ filePath: path, data: r.buf, success: resolve, fail: resolve });
    });
    if (this.unloaded || this._renderIndex[m.id] === undefined) return null;
    m.voicePath = path;
    m.played = false; // 语音未读（v1.521.0，微信未听语音条浅色 同构）：她发的语音未点开前挂未听，播过点亮
    m.voiceSec = Math.max(1, Math.round(text.length / 4)); // TTS 无时长元数据，按字数粗估
    // 语音条对位落账（v1.635.0，账本回同步同族第十钉·写账侧第三员）：合成+写盘两个 await
    // （网络秒级起）窗口里另一实例（收起悬浮双实例栈 v1.512.0）可改账，裸存 this.messages
    // 旧镜像整本覆写=窗口里另一实例的条目蒸发。patch 的是属性不是 content（role/content/
    // ts 三元恒等），按三元在当前账本原位补丁语音三件套，其余条目原样保留；账里找不到（窗
    // 口里被清空/被删）放弃本口落账（气泡语音条仍在，回页重装按账本走）
    const fresh = store.loadHistory() || [];
    const hit = fresh.findIndex((x) => x && x.role === m.role && x.content === m.content && x.ts === m.ts);
    if (hit >= 0) {
      fresh[hit].voicePath = path;
      fresh[hit].played = false;
      fresh[hit].voiceSec = m.voiceSec;
      store.saveHistory(fresh);
    }
    this.setMessages(this.messages); // 整条重装（v1.405.0）：带 voicePath 的消息不切片，语音气泡必是完整一条
    return { path: path, status: 200 };
  },

  // 长按朗读（v1.444.0，SillyTavern 消息级 TTS 同构）：用户主动点的动作要有反馈——
  // loading「正在读…」、失败 toast 明示，不像自动转链全程静默。v1.679.0 起失败按合成
  // 上抛的 status 点名真因（tts.whyText：401 被拒/402 余额不足/403 未授权/0 网络不通），
  // 不再一把「未配置或网络不通」盖脸——本仓 key 欠费 402 时旧文案谎报网络问题。
  // 截 200 字合成（CosyVoice2 长文本易超时失败，微信语音 60s 上限同道理）；合成完自动播
  //（朗读=她开口，不该再点一次气泡），chip 留着可重播/2 倍速/转文字全家族复用。
  async speakOnDemand(m) {
    if (!m || m.voicePath) {
      if (m) this.playVoiceOf(m);
      return;
    }
    wx.showLoading({ title: "正在读…", mask: true });
    const r = await this.maybeSpeak(m, String(m.content || "").slice(0, 200), true);
    wx.hideLoading();
    if (!r || !r.path) {
      wx.showToast({ title: "没合成出来（" + tts.whyText(r ? r.status : null, this.settings.siliconKey || "") + "）", icon: "none" });
      return;
    }
    if (this.unloaded || this._hidden) {
      // 合成窗切走不落地播放（v1.595.0，v1.593/v1.594 切走收声家族同族）：长按到落地隔
      // 1-3s 合成窗——窗内切后台/来电/系统级手势离开（in-page 触碰全被 mask 挡死，能走的
      // 只有系统级路径），onHide 时还没播 playingVoice 为假、v1.593 守卫无可停，合成落地
      // playVoiceOf 直接起播——她的话音从别的 app/桌面上漏出来（微信语音离开会话即停 同构
      // 被破）。隐没即收：chip 已落（maybeSpeak 照常写盘挂条），回页想听再点/再长按
      return;
    }
    this.playVoiceOf(m);
  },

  addSticker() {
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["album"],
      success: (res) => {
        const dest = STICKER_DIR + "/s" + Date.now() + ".jpg";
        fsm.mkdir({
          dirPath: STICKER_DIR,
          recursive: true,
          complete: () => fsm.copyFile({
            srcPath: res.tempFiles[0].tempFilePath,
            destPath: dest,
            success: () => {
              const stickers = store.loadStickers();
              stickers.push(dest);
              store.saveStickers(stickers);
              this.setData({ stickers });
              wx.showToast({ title: "已添加", icon: "success" });
            },
            fail: () => wx.showToast({ title: "没存下来", icon: "none" })
          })
        });
      }
    });
  },

  // 添加到表情（v1.461.0，微信长按图片→添加到表情 同构）：聊天里的图拷进 /aigf_sticker
  // 进表情包面板——消费端与 ⊕面板表情包格（addSticker）同一份清单、同一套 cleanDir
  // keepSet 卫生（清单里不在的文件会被当孤儿清掉），拷贝只增不删
  stickerFromMsg(m) {
    if (!m || !m.imgPath) return;
    const dest = STICKER_DIR + "/s" + Date.now() + ".jpg";
    fsm.mkdir({
      dirPath: STICKER_DIR,
      recursive: true,
      complete: () => fsm.copyFile({
        srcPath: m.imgPath,
        destPath: dest,
        success: () => {
          const stickers = store.loadStickers();
          stickers.push(dest);
          store.saveStickers(stickers);
          this.setData({ stickers });
          wx.showToast({ title: "已添加到表情", icon: "success" });
        },
        fail: () => wx.showToast({ title: "没存下来", icon: "none" })
      })
    });
  },

  sendSticker(e) {
    if (this.data.streaming || !this.checkApiKey()) return;
    const path = e.currentTarget.dataset.path;
    if (!path) return;
    this.setData({ stickerOpen: false });
    // 账本引用的图必须在聊天图目录（consumeFavResend 同则）：表情原件挂在 /aigf_sticker，
    // keepSet=表情清单——面板里删掉表情后下次打开面板的 cleanDir 会把原件回收，已发气泡
    // 就破图了（removeSticker 弹窗也自述「删除后聊天里已发的表情不受影响」v1.522.0 口径）。
    // 发出前拷一份进 /aigf_chat（persistChatPhoto 同管线），消息引用拷贝：面板删表情只动
    // 清单与原件，气泡跟着聊天图生命周期走（删消息/清账本才回收）；拷贝失败退回原路径
    // （v1.565.0 前旧口径，不至于因存储问题发不出去）
    this.persistChatPhoto(path, null).then((dest) => {
      // 模型看图走的是照片描述管线，表情包不是给她看的照片：内容固定 [表情] 占位（账本照常保留，撤回/搜索/导出与文字消息同构）
      const userMsg = messageComposer.userMedia({ id: "m" + this.msgSeq++, path: dest || path, content: "[表情]", sticker: true, ts: Date.now() });
      const messages = this.messages.concat(userMsg);
      const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
      store.saveHistory(aligned); // 表情发送对位落账（v1.637.0 同发送口）：拷贝窗里另一实例落的账不被旧镜像整本覆写冲掉
      this.mood = chatFlow.photoShare().mood; // 发表情包=分享，正向互动
      this.requestAi(aligned); // 对位后的数组同进本轮上下文（v1.633 发送口口径）
    });
  },

  // 甩骰子/猜拳（v1.266.0，微信表情面板彩蛋同构）：点即甩出（随机值当场定死），面板收起，
  // 走正常回复流——她接不接由 dice 引擎定（气头上不玩）。消息带 type+value 落账，渲染层
  // 按 type 出骰面/拳面，模型看 content "[骰子] 4" 文字层。
  onDiceTap() { this.sendGame("dice"); },
  onRpsTap() { this.sendGame("rps"); },

  // 通话中悬浮条（v1.512.0，微信 通话中切回聊天页顶部绿条 同构）：通话页收起后本实例
  // 压在通话页上，秒轮询读栈内通话页的计时亮绿条「通话中 xx:xx」；点击 navigateBack
  // 揭回通话页。通话页不可见时不销毁——时钟/录音/TTS/流式全在底下继续跑，挂断链零改。
  startCallBar() {
    this.stopCallBar();
    this.refreshCallBar(); // 先查一次再起轮：回页瞬间条就要在
    this._callBarTimer = setInterval(() => this.refreshCallBar(), 1000);
  },

  stopCallBar() {
    if (this._callBarTimer) {
      clearInterval(this._callBarTimer);
      this._callBarTimer = null;
    }
  },

  refreshCallBar() {
    const call = callBridge.findCall();
    if (!call) {
      if (this.data.callbar.open) this.setData({ "callbar.open": false });
      return;
    }
    const label = call.data.ringing ? "等待接听" : "通话中 " + call.data.timeLabel;
    if (this.data.callbar.open && label === this._callBarLabel) return; // 没变不刷（秒轮询防 setData 抖）
    this._callBarLabel = label;
    this.setData({ callbar: { open: true, ringing: !!call.data.ringing, time: call.data.timeLabel, video: !!call.data.video } });
  },

  // 点绿条回通话：把通话页之上的页面全弹掉（含本聊天实例），通话页回栈顶
  onCallBarTap() {
    callBridge.backToCall();
  },

  // 来电振铃（v1.532.0，微信来电响铃+持续振动 同构）：横幅弹出即起铃声循环+规律短振，
  // 接听/挂断/超时/页面销毁全收。30s 无人接→她等不住挂了（微信「对方已取消」同款），
  // 横幅自动收、落灰字「未接听」（复用拒接同款 missedCall，账本写入门同这里）。
  startCallinRing() {
    if (this.unloaded) return;
    this.stopCallinRing();
    // 隐没页不起铃（v1.627.0，无主之声家族第五员——v1.593 收播放/v1.595 收朗读落地/
    // v1.597 收提示音与振动之后）：弹条落定瞬间页面可能已隐没——流式窗口里切进设置/
    // 接听/息屏，或双实例栈里他正压顶另一聊天实例打字（runChatFx 在沉底实例落定，
    // v1.512.0 世界常态）——循环铃声+规律短振从别的页面无主冒出（撞搜索页试听同
    // v1.596 串音最响）。浮条与 30s 耐心超时照走：错过仍落「未接听」灰字，等待真实
    // 在跑；回页 onShow 复活块再起铃震（横幅还在=她还在等，回来即恢复听觉信号）
    if (!this._hidden) {
      this._ringAudio = wx.createInnerAudioContext({ useWebAudioImplement: true });
      // 来电铃声档（v1.538.0，微信 设置→新消息通知→来电铃声 同构）：设置页选的档即时生效，
      // 非法/未设归默认叮咚（store.loadRingTone 兜底）
      this._ringAudio.src = "/assets/wechat-chat/" + store.loadRingTone() + ".wav";
      this._ringAudio.loop = true;
      this._ringAudio.play();
      this._ringVibTimer = setInterval(() => wx.vibrateShort({ type: "medium" }), 1200);
    }
    this._ringMissTimer = setTimeout(() => this.callinMiss(), 30000);
  },
  stopCallinRing() {
    if (this._ringVibTimer) { clearInterval(this._ringVibTimer); this._ringVibTimer = null; }
    if (this._ringMissTimer) { clearTimeout(this._ringMissTimer); this._ringMissTimer = null; }
    if (this._ringAudio) {
      this._ringAudio.stop();
      this._ringAudio.destroy();
      this._ringAudio = null;
    }
  },
  // 消息到达提示音（v1.534.0，微信 设置→新消息通知→声音 同构）：她回复落定响短促双音
  //「嘟嘟」（微信每条进来的消息都带通知音同款，声音档默认开）；语音轮不冲突——语音气泡
  // 是点播不是自动播，微信语音消息到达也是先通知音再点开。惰性单例 _toneAudio 常驻
  //（这条音一回合一发，不像来电铃即用即建即毁），起播先 stop 防上条没放完叠音；设置页
  // 「消息提示音」可关。失败轮/继续续写轮不响（没进来新消息，微信同款无音）
  msgTone() {
    // 页面隐没不响（v1.597.0，无主之声家族——v1.593 收播放/v1.595 收朗读落地/v1.596 收来电振铃之后第四员）：
    // 流式中切走（进搜索试听/进收藏/进设置/接听通话），她的回复在隐没页落定——提示音从别的页面无主冒出，
    // 撞上搜索页语音试听就是串音（v1.593「接听那面串音最响」同族）；回页消息已挂条，响铃语义不缺
    if (!store.loadMsgSound() || this.unloaded || this._hidden) return;
    if (!this._toneAudio) {
      this._toneAudio = wx.createInnerAudioContext();
      this._toneAudio.src = "/assets/wechat-chat/msg.wav";
      this._toneAudio.onError(() => {}); // 合成/播放异常静默——提示音不该吵到主链路
    }
    try { this._toneAudio.stop(); } catch (e) {}
    this._toneAudio.play();
  },
  // 消息振动（v1.536.0，微信 设置→新消息通知→振动 同构）：她回复落定短振一下——微信
  // 每条进来的消息带轻触感同款，与提示音（v1.534.0）独立两档各管各的；失败轮/继续续写
  // 轮不振（没进来新消息，同 msgTone 口径），来电振铃（v1.532.0）独立不受它管
  msgBuzz() {
    // 隐没页不振（v1.597.0，同 msgTone 口径）：别的页面上手机莫名一震，比无声更吓人
    if (!store.loadMsgVibrate() || this.unloaded || this._hidden) return;
    wx.vibrateShort({ type: "light", fail() {} });
  },
  callinMiss() {
    if (this.unloaded) return;
    const c = this.data.callin || {};
    this.stopCallinRing();
    this.setData({ callin: { open: false, opener: "", note: "", mode: "voice" } });
    // 未接听对位落账（v1.634.0，账本回同步同族第九钉）：30s 振铃超时是定时器到点——收起
    // 页照常后台落「未接听」（v1.532.0 起有意保留的窗口），窗口里另一实例（双实例栈）可改
    // 账，裸存 this.messages 旧镜像整本覆写=另一实例条目蒸发。锚=这条灰字（还没落库，
    // hit<0 即接当前账本末尾），对位结果同步进镜像（另一实例条目即见即入）
    const missed = messageComposer.missedCall({ id: "m" + this.msgSeq++, ts: Date.now(), video: c.mode === "video" });
    const hist = this.alignLedgerSave(this.messages.concat(missed), this.messages.length, false);
    store.saveHistory(hist);
    this.setMessages(hist);
    this.scrollBottom(true);
  },
  // 她的来电浮条（v1.267.0 语音，v1.463.0 扩视频——微信来电浮条同构）：接听→通话页她先
  // 开口（opener/note/mode 单条交接键走 callTranscript 同配方，视频带 video=1 进页即开
  // 她画面态），拒接→落灰字「未接听」（pat 家族不进 LLM，通话记录行微信里也没人拿它
  // 聊天），横幅收起。挂断落账用账本唯一写入门（这里就是聊天页）。
  callinAnswer() {
    this.stopCallinRing(); // 接听即收振铃（回正在进行的通话也收，v1.532.0）
    if (callBridge.backToCall()) return; // 通话已在进行：回那通电话，不再叠一通（v1.512.0）
    const c = this.data.callin || {};
    this.setData({ callin: { open: false, opener: "", note: "", mode: "voice" } });
    handoffs.put("callIncoming", { opener: c.opener || "喂？", note: c.note || "", mode: c.mode || "voice" });
    wx.navigateTo({ url: "/pages/call/call?mode=incoming" + (c.mode === "video" ? "&video=1" : "") });
  },
  callinDecline() {
    this.stopCallinRing(); // 挂断即收振铃（v1.532.0）
    const c = this.data.callin || {};
    this.setData({ callin: { open: false, opener: "", note: "", mode: "voice" } });
    // 拒接对位落账（v1.634.0 同 callinMiss 口径）：callBridge 拒接链可达（双实例栈），同接
    // 对位门——单实例账本恒等镜像零触发零伤
    const missed = messageComposer.missedCall({ id: "m" + this.msgSeq++, ts: Date.now(), video: c.mode === "video" });
    const hist = this.alignLedgerSave(this.messages.concat(missed), this.messages.length, false);
    store.saveHistory(hist);
    this.setMessages(hist);
    this.scrollBottom(true);
  },

  sendGame(kind) {
    if (this.data.streaming || !this.checkApiKey()) return;
    const value = game.rollValue(kind, Math.random());
    const userMsg = messageComposer.game({
      id: "m" + this.msgSeq++, kind, value,
      content: kind === "rps" ? "[猜拳] " + game.RPS[value - 1] : "[骰子] " + value,
      ts: Date.now()
    });
    this.setData({ smileOpen: false });
    const messages = this.messages.concat(userMsg);
    const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
    store.saveHistory(aligned); // 骰子/猜拳对位落账（v1.637.0 同发送口）：镜像龄窗里另一实例落的账不被旧镜像整本覆写冲掉
    this.requestAi(aligned); // 对位后的数组同进本轮上下文（v1.633 发送口口径）
  },

  // 长按表情→大图预览（v1.522.0，微信长按表情→大图预览 同构）：黑罩浮层先看原图，删除从预览里走
  onStickerPreview(e) {
    wx.vibrateShort({ type: "light", fail() {} }); // 触感反馈（v1.231.0，微信长按菜单同款）
    const path = e.currentTarget.dataset.path;
    if (!path) return;
    this.setData({ stickerPreview: path });
  },

  closeStickerPreview() {
    this.setData({ stickerPreview: "" });
  },

  // 点图不关浮层（微信预览态点图无动作），空 handler 只为拦冒泡
  stickerPreviewTap() {},

  removeSticker() {
    const path = this.data.stickerPreview; // 路径来自预览态（v1.522.0 起删除入口在预览浮层里，长按不再直接弹确认）
    if (!path) return;
    wx.showModal({
      title: "删除表情",
      content: "删除后聊天里已发的表情不受影响",
      confirmText: "删除",
      success: (r) => {
        if (!r.confirm) return;
        const stickers = store.loadStickers().filter((p) => p !== path);
        store.saveStickers(stickers);
        this.setData({ stickers, stickerPreview: "" });
      }
    });
  },

  readPhotoBase64(path) {
    return new Promise((resolve) => {
      fsm.readFile({ filePath: path, encoding: "base64", success: (r) => resolve(r.data), fail: () => resolve("") });
    });
  },

  readPhotoData(path, mime) {
    return this.readPhotoBase64(path).then((base64) => ({ base64, mime: mime || photoMime(path) }));
  },

  // 点图全屏预览（v1.209.0，微信同构）：整段会话的照片连滑浏览——微信点一张可左右滑到
  // 前后图片，不再只看单张；撤回/已清理（imgFail）的不进列表，空列表兜底只看本张
  onPreviewImg(e) {
    if (this.data.multiOpen) return this.toggleSel(e); // 多选态点气泡=切换勾选（微信同款）
    const path = e.currentTarget.dataset.path;
    const urls = this.messages
      .filter((m) => m.imgPath && !m.recalled && !m.imgFail)
      .map((m) => m.imgPath);
    const list = urls.length ? urls : [path]; // 空列表兜底只看本张
    wx.previewMedia({ urls: list.map((u) => ({ url: u })), current: Math.max(list.indexOf(path), 0) }); // v1.547.0 现代 viewer（朋友圈 v1.497.0 同款，自带 N/N 计数条）
  },

  // 关键词彩蛋（v1.531.0，微信聊天关键词特效同构）：文字命中 CHAT_FX 关键词就放一场全屏
  // 表情雨（14 粒随机散点，落完 4.8s 整层收）。双方消息都触发（他发出即触发、她回复落定
  // 触发、收藏再发文字同款——微信发消息即放不等问题）；连发多条重复触发整场重开（换粒子
  // 重算重放）。纯视觉不落库：账本/模型上下文/搜索/导出全然不见这条链。
  runChatFx(text) {
    const t = String(text || "").toLowerCase();
    const hit = t ? CHAT_FX.find((x) => t.indexOf(x.kw) >= 0) : null;
    if (!hit) return;
    if (this._fxTimer) clearTimeout(this._fxTimer);
    const cells = [];
    for (let i = 0; i < FX_CELLS; i++) {
      cells.push({
        emo: hit.emo,
        left: Math.round(Math.random() * 96),
        delay: +(Math.random() * 1.2).toFixed(2),
        dur: +(2.2 + Math.random()).toFixed(2)
      });
    }
    this.setData({ fxCells: cells });
    this._fxTimer = setTimeout(() => {
      this._fxTimer = null;
      if (!this.unloaded) this.setData({ fxCells: [] });
    }, 4800);
  },

  // 流式时按钮=停止，否则=发送
  onSendTap() {
    if (this.data.streaming) {
      if (this.streamHandle) this.streamHandle.abort();
      return;
    }
    this.send();
  },

  checkApiKey() {
    if (config.chatReady(this.settings)) return true;
    wx.showModal({
      title: "聊天桥没通过",
      content: "请检查聊天接口地址和访问密码。",
      showCancel: false
    });
    return false;
  },

  send() {
    const text = ((this._inputText != null ? this._inputText : this.data.inputText) || "").trim(); // v1.235.1 读真实输入镜像
    if (!text || !this.checkApiKey()) return;
    const draft = chatSession.createUserMessage({
      id: "m" + this.msgSeq++,
      text,
      ts: Date.now(),
      quote: this._quotePending,
      quoteId: this._quotePendingId,
      quoteWho: this._quoteWho,
      quoteImg: this._quotePendingImg || ""
    });
    if (!draft) return;
    const userMsg = draft.message;
    const messages = this.messages.concat(userMsg);
    this.setData({ inputText: "", quote: "", quoteImg: "" });
    this._inputText = ""; // 清空同步镜像（v1.235.1）
    this.setData({ hasInput: false });
    this.syncInputTall(""); // 发出即收全屏钮（v1.545.0）
    if (this._draftTimer) { clearTimeout(this._draftTimer); this._draftTimer = null; } // 挂着的防抖先撤（v1.431.2），防旧字在发出后写回草稿
    store.clearDraft(); // 发出即清草稿（v1.229.0，微信同款）
    this._quotePending = "";
    this._quotePendingId = "";
    this._quotePendingImg = "";
    // 发送口对位落账（v1.633.0）：落账前先对位——双实例窗口（收起悬浮栈 v1.512.0）里另
    // 一实例在他打字期间落的账（消息/回复/清空）不被这份基于 onShow 旧镜像的整本覆写冲掉，
    // 他的新消息接到当前账本末尾；UI 与本轮上下文同用对位后的数组（另一实例的条目即见即入
    // 上下文）。情绪/缺席结算仍用本地 messages（页面视角口径零漂移）。
    const aligned = this.alignLedgerSave(messages, messages.length - 1, false);
    store.saveHistory(aligned);
    // 缺席结算 + 情绪/位置/愿望结算（直接发消息也可能隔了大半天）
    const turn = chatLifecycle.applyUserTurn({ mood: this.mood, previousMessages: this.messages, messages, absenceSettledAt: this._absenceSettledAt, text });
    this.mood = turn.mood;
    this._absenceSettledAt = turn.absenceSettledAt;
    if (turn.cityShift) this._cityShift = turn.cityShift;
    // 用户气泡即时上屏（v1.431.3，微信同构，同 pat 先例）：消息发出即见自己的话——气泡
    // 先显示用户消息，再请求回复。
    this.setMessages(aligned);
    this.scrollBottom(true);
    this.runChatFx(text); // 关键词彩蛋（v1.531.0）：发出即触发，不等她回（微信同款）
    this.requestAi(aligned, draft.quoteExtra);
  },

  // 收尾对位落账（v1.633.0，账本回同步同族第八钉）：回复轮链路上的 saveHistory 覆写位
  // （发送口/重试重存/续写合并/正常落定）落账前先读当前账本对位——窗口（迟滞 400–1200ms
  // 起步、流式数分钟、重试 800ms）里另一实例（收起悬浮双实例栈 v1.512.0）可追加消息或清
  // 空账本，裸存本地 desired 会整本覆写：另一实例的条目静默蒸发（双写丢数据，v1.605.0
  // 边界条款明示挂起的真实窗口，本钉收口）。对位口径沿 v1.630/v1.632：账本条目无稳定唯
  // 一 id（loadHistory 每次重编 id、msgSeq 双实例可撞、ts 同毫秒可撞），role/content/ts
  // 三元定身份；续写轮内容原地变更（原文前缀+续写全文），content 放行「相等或账本原文是
  // 合并全文前缀」。锚在账里：本轮新内容接到账本末尾（另一实例的条目全保留，时间序合并；
  // 轮内已先入账的自发戏码去重不重复追加，中途被覆写掉的同法补回）；续写轮原位替换（气
  // 泡还是那条气泡，微信长按没换）；锚不在账里（清空/被删）：整轮重新入账，轮次不静默蒸
  // 发。返回落账数组；无锚（不可达路径兜底）退回裸存原样。
  alignMsgSame(a, b) {
    if (!a || !b || a.role !== b.role || a.ts !== b.ts) return false;
    if (a.content === b.content) return true;
    return !!(a.content && b.content && b.content.indexOf(a.content) === 0);
  },
  alignLedgerSave(desired, anchorIdx, replaceTail) {
    if (anchorIdx < 0 || !desired || !desired[anchorIdx]) return desired;
    const fresh = store.loadHistory() || [];
    const anchor = desired[anchorIdx];
    let hit = -1;
    for (let i = fresh.length - 1; i >= 0; i -= 1) {
      if (this.alignMsgSame(fresh[i], anchor)) { hit = i; break; }
    }
    const tail = desired.slice(anchorIdx + 1).filter((m) => {
      for (let j = hit + 1; j < fresh.length; j += 1) {
        if (this.alignMsgSame(fresh[j], m)) return false; // 轮内已先入账（骰子/卡先入账口径），不重复追加
      }
      return true;
    });
    if (hit < 0) return fresh.concat([anchor], tail); // 锚已不在账里（清空/被删）：整轮重新入账
    if (replaceTail) return fresh.slice(0, hit).concat([anchor], fresh.slice(hit + 1)); // 续写原位替换，另一实例的后续条目保留
    return fresh.concat(tail);
  },

  async requestAi(history, sysExtra, attempt) {
    const attempt0 = attempt || 0; // 自动重试已用掉的次数（v1.184.0，最多 1 次）
    // 继续生成（v1.239.0）：挂账的续写请求复用原气泡（不新建），尾部补临时「继续」user 消息
    // （渲染窗口可见如他敲了继续，但落库前滤除不入账本；自动重试递归走这里自动重带）
    const cont = this._continuePending || null;
    let hist = cont ? history.concat({ id: "__cont", role: "user", content: "继续", ts: Date.now() }) : history;
    // 新消息对应的回复未结束时，保留恢复标记。
    if (attempt0 === 0 && !cont && !this._variantsPending) {
      store.saveExitPending({ ts: Date.now() });
    }
    // 输入前迟滞（v1.404.0，微信「对方正在输入…」时序同构）：她不是秒回的机器——消息发
    // 出后先静默一拍（400–1200ms，她还没看到/刚看到），迟滞结束流式才开始，标题此刻才翻
    // 「对方正在输入…」（v1.216.0 的绑定不变，只是开始得更晚）。只有开局轮等：续写/重答/
    // 自动重试是同一轮的延续，再等就假了。迟滞期被撞：streaming 还没亮、发送键还在，他
    // 连发第二条会开出新一轮——新轮自增 _lagSeq 作废旧令牌，旧轮醒来对不上号即静默退出
    // （此刻 aiMsg/家族卡都还没进 store，零孤儿）；离开页面走 cancelPending 弹 historyVersion，
    // 同样对不上号退出，不往已卸载的页面上 setData。
    if (attempt0 === 0 && !cont && !this._variantsPending) {
      const lagVersion = this.historyVersion;
      const lagSeq = (this._lagSeq || 0) + 1;
      this._lagSeq = lagSeq;
      const lagMs = chatFlow.typingLag(Math.random());
      // 输入中抖动（v1.406.0，微信「打了又删」时序同构）：五分之一轮迟滞拆三拍——亮一拍
      // （开始打字）、熄一拍（打了又删）、再亮（重打中），结尾停在亮等流式接管收掉。三拍
      // 全部从迟滞里切（纯函数按比例给拍），迟滞总时长一毫秒不变；每拍醒来都过同一把三重
      // 对号守卫，被撞即静默退出（ghost 态跟着作废，不脏标题）
      const jit = chatFlow.typingJitter(Math.random(), lagMs);
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const awake = () => lagSeq === this._lagSeq && lagVersion === this.historyVersion && !this.data.streaming;
      if (jit.blink) {
        await sleep(jit.quietMs); if (!awake()) return; // 头段安静（她还没打字），标题还是她的名字
        this.setData({ ghostTyping: true }); // 亮：她开始打字
        await sleep(jit.onMs); if (!awake()) return;
        this.setData({ ghostTyping: false }); // 熄：打了又删，标题收回她的名字
        await sleep(jit.offMs); if (!awake()) return;
        this.setData({ ghostTyping: true }); // 再亮：重打中，流式开始时 setMessages 会收掉
      } else {
        if (lagMs > 0) await sleep(lagMs); // 迟滞 0 直接开流（jitter 零长退化同款；chat-page 假时钟 stub 0 用）
        if (!awake()) return;
      }
    }
    const aiMsg = cont ? cont.msg : { id: "m" + this.msgSeq++, role: "ai", content: "", ts: Date.now() };
    // 她陪你玩骰子/猜拳（v1.266.0，微信表情面板骰子/猜拳彩蛋同构）：他刚甩了一个（账本尾
    // 条是他的骰子/猜拳），回复前她也甩一个回来——role:"ai" 带 type 进 LLM 历史（她真实
    // 玩了要被记住，同红包先例），落账立即 saveHistory（她真甩了，后面说什么都不影响这
    // 一把存在），note 带双方点数/胜负并进本轮 sysExtra 轻锚，她顺着调侃一句。游戏轮专注
    // 游戏：她接了就不演下面撤回/红包那些自发戏码。守卫同家族：重答轮/续写轮不接；
    // 自动重试（attempt0>0）不重甩——她上一把已经在账。无冷却账（玩就玩，零 store 改动）。
    let diceSys = "";
    // 通话中不演家族戏码（v1.619.0，!callBridge.findCall() 同款探针，通话同族第十一钉）：
    // 收起悬浮双实例栈（v1.512.0）聊天页输入面板全开，通话中回复轮可达——骰子跟甩/名片/
    // 位置/歌卡/文件卡/链接卡/表情包跟甩/打了又删八处自发附加物照常可触发。正通着话她
    // 不会同时「单曲循环分享」「发文件」「斗图」「甩骰子」——这些全是她那边的自发状态外露
    // （分享欲/接招式），真有东西电话里直接说；通话中的回复就是文字（v1.616 锚口径），
    // 戏码挂断回页再演。守卫各自挂条件链头（probe 便宜，与 v1.607-617 各守卫独立调用同款）。
    const tailMsg = (!cont && attempt0 === 0 && !this._variantsPending) ? hist[hist.length - 1] : null;
    if (tailMsg && !callBridge.findCall() && tailMsg.role === "user" && (tailMsg.type === "dice" || tailMsg.type === "rps")) {
      const d = chatFlow.maybeDice({ rand: Math.random(), vrand: Math.random(), kind: tailMsg.type, his: tailMsg.value, rounds: hist.length });
      if (d) {
        hist = hist.concat({ id: "m" + this.msgSeq++, role: "ai", type: d.kind, value: d.value, content: d.text, ts: Date.now() });
        // 先入账对位落账（v1.634.0，账本回同步同族第九钉·写账侧第二员）：本口在迟滞/流式
        // 窗口内（ghost 打字三拍 await 之后才到）且窗口里页面可被收起（收起悬浮双实例栈
        // v1.512.0）——另一实例改账后裸存 hist（await 前冻结的旧镜像）整本覆写=窗口里另一
        // 实例的条目静默蒸发（v1.633.0 修的是 finish 口，先入账口是同族下一层）。骰子/名片/
        // 位置/歌/文件/链接/表情包七口同接 alignLedgerSave：锚=刚 concat 的这张卡（还没
        // 落库，hit<0 即接当前账本末尾，另一实例条目原样保留），清空/被删整口重新入账不蒸
        // 发；单实例账本恒等镜像零触发零伤。卡片随后随 hist 进 setMessages（流式开笔），
        // 对位结果自然上屏
        store.saveHistory(this.alignLedgerSave(hist, hist.length - 1, false));
        diceSys = d.note;
      }
    }
  // 她分享朋友的名片（v1.268.0，微信「推荐名片」同构）：他聊到她的朋友时（账本尾条是他
  // 且提到朋友名），她偶尔顺手把那个朋友的名片发过来——名片卡 role:"ai" 带 contact 进 LLM
  // 历史（她真实分享过要被记住，同红包先例），落账立即 saveHistory，content 文字层「[名片]
  // 阿棠」给模型看。守卫同家族：重答轮/续写轮/变体挂账/自动重试不演；骰子局优先（她接了
  // 就专心玩不发名片）；48h 冷却账 store 独立键。导语全来自人物志 friends 卷（引荐不是推销）。
  let contactSys = "";
  if (tailMsg && !callBridge.findCall() && tailMsg.role === "user" && tailMsg.content && !diceSys) {
    const ct = chatFlow.maybeContact({ rand: Math.random(), pick: Math.random(), lastAt: store.loadContactAt(), rounds: hist.length, content: tailMsg.content });
    if (ct) {
      hist = hist.concat({
        id: "m" + this.msgSeq++,
        role: "ai",
        contact: { name: ct.contact.name, role: ct.contact.role, line: ct.contact.line },
        content: ct.text,
        ts: Date.now()
      });
      store.saveHistory(this.alignLedgerSave(hist, hist.length - 1, false)); // 名片先入账对位落账（v1.634.0 同骰子口）：她真的发了，后面说什么都不影响这张卡存在
      store.saveContactAt(Date.now());
      contactSys = ct.note;
    }
  }
  // 她发位置（v1.269.0，微信「对方发来位置」同构）：他问她在哪/说等你/要来接时（语境门
  // 在引擎，TRIGGERS 不命中恒 null——接招式，没人问发定位很怪），她偶尔把此刻真实待的
  // 地方发过来——位置卡 role:"ai" 带 location 进 LLM 历史（她真实在的地方要被记住，同
  // 红包先例），落账立即 saveHistory，content 文字层「[位置] 家 · 两室一厅」给模型看。
  // 地点全从她的人物志来（燕子合租的家/公司工位/茶水间/老城区肠粉店/江边/地铁）。守卫
  // 同家族：重答轮/续写轮/变体挂账/自动重试不演；骰子局优先；24h 冷却账 store 独立键。
  let songSys = ""; // 声明前置：位置局门（下一行 if）引用它，放歌曲块前会 TDZ
  let locSys = "";
  if (tailMsg && !callBridge.findCall() && tailMsg.role === "user" && tailMsg.content && !diceSys && !contactSys && !locSys && !songSys) {
    const hl = chatFlow.maybeHerloc({ rand: Math.random(), pick: Math.random(), lastAt: store.loadHerlocAt(), rounds: hist.length, content: tailMsg.content });
    if (hl) {
      hist = hist.concat({
        id: "m" + this.msgSeq++,
        role: "ai",
        location: { name: hl.location.name, address: hl.location.address },
        content: hl.text,
        ts: Date.now()
      });
      store.saveHistory(this.alignLedgerSave(hist, hist.length - 1, false)); // 位置先入账对位落账（v1.634.0 同骰子口）：她真的发了，后面说什么都不影响这张卡存在
      store.saveHerlocAt(Date.now());
      locSys = hl.note;
    }
  }
  // 她分享歌曲（v1.270.0，微信音乐分享卡同构）：她偶尔把正在单曲循环的那首发过来——
  // 歌卡 role:"ai" 带 song 进 LLM 历史（她真实分享过要被记住，同红包先例），落账立即
  // saveHistory，content 文字层「[歌曲] 大风吹」给模型看。歌单全从她的人物志来（《大风吹》
  // 到坂本龙一/画画单曲循环/失眠雨声歌单）。双轨：他聊到歌语境命中概率翻倍，没聊低频
  // 自发（听歌是状态外露）。守卫同家族：重答轮/续写轮/变体挂账/自动重试不演；骰子局/
  // 名片局/位置局优先；36h 冷却账 store 独立键。
  if (!cont && attempt0 === 0 && !this._variantsPending && !callBridge.findCall() && !diceSys && !contactSys && !locSys && !songSys) {
    const sg = chatFlow.maybeSong({ rand: Math.random(), pick: Math.random(), lastAt: store.loadSongAt(), rounds: hist.length, content: (tailMsg && tailMsg.content) || "" });
    if (sg) {
      hist = hist.concat({
        id: "m" + this.msgSeq++,
        role: "ai",
        song: { title: sg.song.title, artist: sg.song.artist },
        content: sg.text,
        ts: Date.now()
      });
      store.saveHistory(this.alignLedgerSave(hist, hist.length - 1, false)); // 歌先入账对位落账（v1.634.0 同骰子口）：她真的发了，后面说什么都不影响这张卡存在
      store.saveSongAt(Date.now());
      songSys = sg.note;
    }
  }
  // 她发文件卡（v1.409.0，微信「对方发送文件」同构）：小概率在这轮回复前先落一张她发的
  // 文件卡（role:"ai" 带 file，进 LLM 历史——她真实发过的文件要被记住），content
  // "[文件] 名字" 是给模型/搜索看的文字层。工作/画稿语境（他先提了画稿/合同/作业）命中
  // 概率翻倍，没聊低频自发。落卡立即 saveHistory（流式失败文件卡也在账），24h 冷却账在
  // store。
  let fileSys = "";
  if (!cont && attempt0 === 0 && !this._variantsPending && !callBridge.findCall() && !diceSys && !contactSys && !locSys && !songSys) {
    const f = chatFlow.maybeHerFile({ rand: Math.random(), pick: Math.random(), lastAt: store.loadHerFileAt(), rounds: hist.length, content: (tailMsg && tailMsg.content) || "" });
    if (f) {
      hist = hist.concat({
        id: "m" + this.msgSeq++,
        role: "ai",
        file: f.file,
        content: f.text,
        ts: Date.now()
      });
      store.saveHistory(this.alignLedgerSave(hist, hist.length - 1, false)); // 文件卡先入账对位落账（v1.634.0 同骰子口）：她真的发了，后面说什么都不影响这张卡存在
      store.saveHerFileAt(f.at);
      fileSys = f.note;
    }
  }
  // 她转发链接卡（v1.416.0，微信「对方分享文章/链接卡」同构）：小概率在这轮回复前先落
  // 一张她转的链接卡（role:"ai" 带 link，进 LLM 历史——她真实转过要被记住），content
  // "[链接] 标题" 是给模型/搜索看的文字层。文章/教程语境（他先提了教程/攻略）命中概率
  // 翻倍，没聊低频自发（分享欲驱动）。落卡立即 saveHistory（流式失败链接卡也在账），48h
  // 冷却账在 store。
  let linkSys = "";
  if (!cont && attempt0 === 0 && !this._variantsPending && !callBridge.findCall() && !diceSys && !contactSys && !locSys && !songSys && !fileSys) {
    const lk = chatFlow.maybeHerLink({ rand: Math.random(), pick: Math.random(), lastAt: store.loadHerlinkAt(), rounds: hist.length, content: (tailMsg && tailMsg.content) || "" });
    if (lk) {
      hist = hist.concat({
        id: "m" + this.msgSeq++,
        role: "ai",
        link: lk.link,
        content: lk.text,
        ts: Date.now()
      });
      store.saveHistory(this.alignLedgerSave(hist, hist.length - 1, false)); // 链接卡先入账对位落账（v1.634.0 同骰子口）：她真的转了，后面说什么都不影响这张卡存在
      store.saveHerlinkAt(lk.at);
      linkSys = lk.note;
    }
  }
  // 她跟甩表情包（v1.527.0，微信 聊天互发表情包 同构）：他从面板甩了表情包（账本尾条
  // sticker），她偶尔也随手跟一个回来——斗图是微信聊天最常见的语言，接住了比打字更近。
  // 表情包卡 role:"ai" 带 imgPath+sticker 进 LLM 历史（她真实甩过要被记住，同红包先例；
  // 字段镜像 user 侧 userMedia，全屏预览/vision 跳过/撤回搜索导出零额外接线），落账立即
  // saveHistory，content "[表情]" 占位文字层与 user 侧同构。图全从他的收藏清单挑
  //（loadStickers，她没有自己的收藏夹）。守卫同家族：重答轮/续写轮/变体挂账/自动重试
  // 不演；骰子局/名片局/位置局/歌曲局/文件局/链接局优先（同轮只演一出）；30min 冷却账
  // store 独立键。他没甩图这轮就不跟（接招式，自己凭空甩图没头没尾——表情包是斗图语言）。
  let stickerSys = "";
  if (!cont && attempt0 === 0 && !this._variantsPending && tailMsg && !callBridge.findCall() && tailMsg.role === "user" && tailMsg.sticker && !diceSys && !contactSys && !locSys && !songSys && !fileSys && !linkSys) {
    const st = chatFlow.maybeSticker({ rand: Math.random(), vrand: Math.random(), lastAt: store.loadStickerAt(), rounds: hist.length, list: store.loadStickers() });
    if (st) {
      // 她的卡同则（v1.566.0）：maybeSticker 从 /aigf_sticker 挑图，面板删掉那张后 cleanDir
      // 会回收原件，她的历史气泡同样破图（removeSticker 弹窗「聊天里已发的表情不受影响」
      // 对她侧同样打脸）——落卡前拷一份进 /aigf_chat，跟聊天图生命周期走；拷贝失败退回
      // 原路径（旧口径，不至于因存储问题发不出卡）
      const herDest = await this.persistChatPhoto(st.sticker, null);
      hist = hist.concat({
        id: "m" + this.msgSeq++,
        role: "ai",
        imgPath: herDest || st.sticker,
        sticker: true,
        content: st.text,
        ts: Date.now()
      });
      store.saveHistory(this.alignLedgerSave(hist, hist.length - 1, false)); // 表情包先入账对位落账（v1.634.0 同骰子口）：她真的甩了，后面说什么都不影响这张图存在
      store.saveStickerAt(Date.now());
      stickerSys = st.note;
    }
  }
  // 她主动打来语音电话（v1.267.0，微信「对方邀请你语音通话」同构）：有些时刻她不想打字，
  // 直接打了个电话过来——气头上想当面说清楚，难过时想听听声音。来电是「这轮回复的替代」：
  // 弹来电浮条（接听/挂断），本轮她不再发文字消息（话在电话里说），直接 return。守卫同
  // 家族：重答轮/续写轮/变体挂账/自动重试不演；骰子局（diceSys）优先——她接了就专心玩，
  // 不来电；通话中不打（v1.607.0，callBridge.findCall 同款探针）：收起悬浮开了他边通话边
  // 打字的路径，正和她通着话（绿条「通话中」还亮着）她再「主动打来电话」——微信同一个人
  // 通话中不会再来第二通，真有话电话里说；接听虽有 backToCall 回正通话兜底（v1.512.0），
  // 弹条/未接听灰字/振铃本身就不该发生；24h 冷却账 store 独立键。接听→通话页（mode=incoming，
  // 她先开口），拒接→落灰字「未接听」（pat 家族不进 LLM，微信拒接也只留一条通话记录行
  // 没人拿它聊天）。
  if (!cont && attempt0 === 0 && !this._variantsPending && !callBridge.findCall() && !diceSys && !contactSys && !locSys && !songSys && !stickerSys) {
    const ci = chatFlow.maybeCallin({ rand: Math.random(), pick: Math.random(), vrand: Math.random(), lastAt: store.loadCallinAt(), rounds: hist.length });
    if (ci) {
      store.saveCallinAt(Date.now());
      this.setData({ callin: { open: true, opener: ci.opener, note: ci.note, mode: ci.mode || "voice" } });
      this.startCallinRing(); // 弹条即振铃（响铃+规律短振，30s 无人接自动转未接听，v1.532.0）
      return; // 她这轮只来电不回话（微信来电同款，话到电话里说）
    }
  }
  // 她撤回了一条消息（v1.261.0，微信「打了又删」同构）：小概率在这轮回复前先落一条灰字
  // （pat 家族，不进 LLM 历史），sysExtra 只告诉模型「她打了又删」——删掉的原文连模型都
    // 不知道（戏票不入账，复述不出=穿不了帮）。重答轮（变体挂账认 [-2] 位是他，灰字插队
    // 会顶掉）/续写轮/自动重试（同一轮不双票）都不演；4h 冷却账在 store，跨开关页仍有效。
    let unsayNote = "";
    if (!cont && attempt0 === 0 && !this._variantsPending && !callBridge.findCall() && !diceSys && !contactSys && !locSys && !songSys && !stickerSys) {
      const u = chatFlow.maybeUnsay({ rand: Math.random(), lastAt: store.loadUnsayAt(), rounds: hist.length });
      if (u) {
        hist = hist.concat(messageComposer.pat({ id: "m" + this.msgSeq++, content: "她撤回了一条消息", ts: Date.now() }));
        unsayNote = u.note;
        store.saveUnsayAt(u.at);
      }
    }
    // 流式打字机光标（v1.241.0，ChatGPT-Web 同构）：_typingId 页面实例态，装配层据此给
    // 她引用回复（v1.407.0，微信引用回复他→她已有、她→他补齐同构）：他刚用引用块回应了
    // 她（对话惯性一半概率她也引用他的原句回），或他甩来一段 ≥60 字的长文偶发引用。
    // v1.652.0 图对称回应：他刚引用了图说话（v1.651 摘图不摘字口，quote 恒空图挂 quoteImg），
    // 同样一半概率她也引用那张图回，气泡 chip 挂同图缩略图——微信对方引用你的图回你同款。
    // 只演纯文本轮——本轮已被家族戏码占用（骰子/红包/撤回/卡任一在演）就放弃，引用块
    // 和卡同条挂是两种语言。摘录口径与他侧长按引用同款 40 字截断（pickHerQuote 内）；
    // 挂 aiMsg 在流式开笔之前，首帧气泡就先出引用块再打字（微信观感：引用块先于正文）；
    // 轻锚 herQuoteSys 告诉她内容对准被引用的那句/那张图说，随 extra 注入本轮
    let herQuoteSys = "";
    const familyRound = unsayNote || diceSys || contactSys || locSys || songSys || fileSys || linkSys || stickerSys; // 家族戏码任一在演，这轮就不是纯文本轮
    if (!cont && attempt0 === 0 && !this._variantsPending && !familyRound) {
      let lastUser = null;
      for (let i = hist.length - 1; i >= 0; i -= 1) {
        if (hist[i].role === "user") { lastUser = hist[i]; break; }
      }
      const hq = lastUser && !lastUser.imgPath && !lastUser.voicePath && lastUser.content
        ? chatFlow.pickHerQuote(Math.random(), { id: lastUser.id, content: lastUser.content, quote: lastUser.quote, quoteImg: lastUser.quoteImg || "", quoteId: lastUser.quoteId || "" }) : null; // quoteId 穿透（v1.652.0）：图对称回应的跳转锚是被引原图，白名单带出他引用轮的落库指向
      if (hq) {
        aiMsg.quote = hq.quote; // 落账随 aiMsg（finish saveHistory），流式开笔首帧即见
        aiMsg.quoteId = hq.quoteId;
        aiMsg.quoteImg = hq.quoteImg || ""; // 图对称回应挂载（v1.652.0）：她气泡 chip 挂同图缩略图（渲染 ai 分支 v1.651 已通），纯图时 quote 空串 chip 只显图不占灰字位
        herQuoteSys = hq.quoteImg
          ? "〔你这条回复会以「引用」形式挂在他发的图片下面（你会引用那张图回他），内容对准这张图说〕" // 图注在配文里，模型已有 quoteExtra 图片分支垫底（他引用了自己发的图片）
          : "〔你这条回复会以「引用」形式挂在他说的「" + hq.quote + "」下面，内容对准这句话说〕";
      }
    }
    // renderList item 挂 typing（不进 msg 对象防落库垃圾，同 md 铁律）；finish 落定即清
    this._typingId = aiMsg.id;
    this.setMessages(cont ? hist : hist.concat(aiMsg), { streaming: true, ghostTyping: false }); // 流式接管标题，ghost 态无论停在哪拍都清掉防脏标题
    // 回看历史时她开始回复：浮条按条计数（一轮一条）；自动重试是同一轮，不重复计；
    // 继续生成是同一轮的延续，也不重复计
    if (!this.data.follow && attempt0 === 0 && !cont) {
      this.setData({ newCount: this.data.newCount + 1 });
    }
    this.scrollBottom(true);

    // payload 组装全在编排层（系统提示词各块 + 最近 N 条带图转 vision）；
    // 我的状态（v1.234.0，微信 我→状态 同构）每轮随上下文让她知道你现在什么情况，
    // 24h 过期后自然消失（loadMyStatus 惰性判过期）；
    // 作者注释（v1.249.0，SillyTavern Author's Note 同构）：常驻叮嘱每轮注入，不用每次重复说；
    // 世界书（v1.250.0，SillyTavern Lorebook 同构）：他这轮话里命中关键词才注入对应设定，
    // 没碰到不占字数（世界书的「触发」语义）——取历史里最后一条他的消息扫关键词
    const myStatus = store.loadMyStatus();
    const authorNote = store.loadAuthorNote();
    let lastUserText = "";
    for (let i = hist.length - 1; i >= 0; i -= 1) {
      if (hist[i].role === "user") { lastUserText = hist[i].content || ""; break; }
    }
    // v1.252.0 世界书常驻条目：constant 每轮无条件注入，触发条目仍扫他的话（pickLore 内跳过常驻防双份）
    // v1.256.0 粘滞（SillyTavern sticky 同构）：账本每轮先递减（ST「保持 N 条消息」计步），
    // 在场条目（计数>0）直接注入不依赖关键词——他下一条没提「猫」字设定也不掉；
    // 重复触发不刷新剩余时长（ST：consequent triggering does not refresh），只对不在场的新
    // 触发写回（含递归激活的次级条目），第三条自然退出
    const loreEntries = lorebook.parseLore(store.loadLorebook());
    const stickyMap = lorebook.decaySticky(store.loadLoreSticky());
    const stickyVals = lorebook.pickSticky(loreEntries, stickyMap);
    const scan = lorebook.scanLore(lastUserText, loreEntries);
    const freshVals = scan.hits.map(function (e) { return e.v; }).filter(function (v) { return stickyVals.indexOf(v) < 0; }); // 触发段去掉已在场的，防同轮双份
    scan.hits.forEach(function (e) {
      if (stickyVals.indexOf(e.v) < 0) stickyMap[e.k] = lorebook.STICKY_ROUNDS + 1; // 在场条目不写回=不刷新
    });
    store.saveLoreSticky(stickyMap);
    const lore = lorebook.pickConstant(loreEntries)
      + (stickyVals.length ? "〔她还记得的相关设定：" + stickyVals.join("；") + "〕" : "")
      + lorebook.packHits(freshVals);
    // 滚动摘要（v1.257.0，SillyTavern Summarize 同构）：窗口外旧对话的脉络每轮常驻注入，
    // 账本有摘要才拼（pickDigest 空串零影响），补上「今天聊了一天的整体线索」
    const digestBlock = chatFlow.pickDigest(store.loadDigestState());
    // 通话中上下文锚（v1.611.0）：收起悬浮（v1.512.0）开了他边通话边打字的路径，v1.608.0
    // 放行「通话中她正常回」——但模型提示词层对通话态零感知：她正和他通着电话，回复却按
    // 普通文字轮展开（问「在忙吗」、长篇展开、说「好久没打电话了」，与她亲耳在讲的这通
    // 电话同页自相矛盾，v1.605-610 同族第七钉）。微信同构：通话中发微信她知道自己在电话
    // 里，回的是通话间隙的短句。轻锚只描述事实不夺轮（家族戏码照演照挂）；振铃中（还没
    // 接通）不注入；单实例旧世界聊天页埋底打不了字、此路只在收起悬浮双实例栈可达，锚恒
    // 空零行为变化。v1.616.0 措辞形态中立（同族第八钉）：锚原本把他的消息硬说成「这条
    // 文字」——收起悬浮路径聊天页输入面板全开，通话中发照片（v1.613 纯图轮同形态）/语音/
    // 视频同样可达，账本里是照片、锚却说「发这条文字」，提示词层同页自相矛盾。改「发来
    // 这条消息」不点名形态：消息是什么模型在账本里看得见，锚只补「在通话中」这个事实。
    const liveCall = callBridge.findCall();
    const callSys = liveCall && !liveCall.data.ringing
      ? "〔你们正在进行" + (liveCall.data.video ? "视频" : "语音") + "通话——他边通话边发来这条消息，你也知道自己在电话里：这条回复是通话间隙随手发的短文字，长话留到电话里说〕"
      : "";
    const extra = (sysExtra || "") + (this._cityShift || "") + unsayNote + diceSys + contactSys + locSys + songSys + fileSys + linkSys + callSys + (myStatus ? "〔他现在的状态是 " + myStatus.emoji + " " + myStatus.label + "〕" : "") + (authorNote ? "〔他常驻的叮嘱：" + authorNote + "〕" : "") + herQuoteSys + lore + digestBlock;
    this._cityShift = "";
    const version = this.historyVersion;
    const lifecycle = chatSession.createRequestLifecycle(version, () => this.historyVersion);
    const active = () => lifecycle.active();
    const finish = (finalText, failed, reason, retryable = true) => {
      if (!active()) return;
      lifecycle.finish();
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
      this.streamHandle = null;
      // 自动重试一次（v1.184.0，chatgpt-web 模式）：非用户主动停止的失败，800ms
      // 后静默重发同一轮（去掉未落库的失败气泡），重试仍失败才落「网络开小差」
      // 气泡——网络抖动多数一次就好，省去他手点重试。重试期间 streaming 保持
      // true（UI 还在转）；主动停止（ai 层 reason=已取消）与退出页面不重试。
      if (retryable && chatSession.shouldRetry(failed, reason, attempt0)) {
        // 继续生成轮：原气泡还在账本里（复用不新建），只滤临时「继续」消息；
        // 普通失败气泡未落库才切掉最后一条
        const msgs = chatSession.retryHistory(this.messages, !!cont);
        setTimeout(() => {
          if (version !== this.historyVersion) return;
          // 重试重存对位（v1.633.0）：失败气泡/「继续」临时条从未落库（saveHistory 滤 failed、
          // __cont 落库前滤除），这次重存剥离的是内存态——账本里没有要删的东西，对位后锚在账
          // 里就原样存（800ms 窗口里另一实例的追加全保留），锚没了才重入账。requestAi 仍传
          // msgs 保持对象身份（续写轮 cont.msg 原地合并依赖同一对象，换 fresh 深拷贝会丢合并）。
          store.saveHistory(this.alignLedgerSave(msgs, msgs.length - 1, false));
          this.requestAi(msgs, sysExtra, attempt0 + 1);
        }, 800);
        return;
      }
      // 继续生成（v1.239.0）：ai 层 full 只累积纯续写文本，气泡内容=原文前缀+续写；
      // 失败/取消落「原文+已出部分」（原文永远在，不落失败气泡），成功落「原文+续写全文」
      const content = chatSession.finalContent({ continuing: !!cont, base: cont && cont.base, finalText, failed, reason });
      // 变体库落定（v1.195.0）：重新生成轮成功才追加——同一轮（turnId 对得上）就挂，
      // 他没重答直接发了新消息则整组丢弃（待挂库滞留即清，不污染下一轮）；
      // 继续生成轮有变体库则把合并后的全文写回当前选中版（swipe 天然跟随）
      if (cont && !failed && aiMsg.variants && aiMsg.variantIndex != null) {
        aiMsg.variants[aiMsg.variantIndex] = content;
        const vpath = "renderList[" + this._renderIndex[aiMsg.id] + "].msg";
        this.setData({ [vpath + ".variants"]: aiMsg.variants });
      } else if (!failed && this._variantsPending) {
        const prev = this.messages[this.messages.length - 2];
        if (prev && prev.id === this._variantsPending.turnId) {
          aiMsg.variants = this._variantsPending.variants.concat([content]);
          aiMsg.variantIndex = aiMsg.variants.length - 1;
          const vpath = "renderList[" + this._renderIndex[aiMsg.id] + "].msg";
          this.setData({ [vpath + ".variants"]: aiMsg.variants, [vpath + ".variantIndex"]: aiMsg.variantIndex });
        }
        this._variantsPending = null;
      }
      // 继续生成失败/取消不挂失败标记（原文完好，重试交给再点一次「继续」）
      this.updateBubble(aiMsg, content, failed && !cont);
      // 关键词彩蛋（v1.531.0）：她这轮回复落定才触发——失败/继续续写轮不重放（微信同款
      // 一次命中一场雨）；她的语音转写同文同源照触发（文字层命中即触发口径）
      // 消息提示音（v1.534.0）：同一落定点——她回复到了响一声「嘟嘟」（微信每条进来的
      // 消息都带通知音同款），失败/继续续写轮不响（没进来新消息）
      // 通话中不演被动反馈（v1.621.0，!callBridge.findCall() 同款探针，通话同族第十三钉）：
      // 她回复落定的三连被动形态（彩蛋雨/提示音/震动）通话中全收——正通着话她的声音就在他
      // 耳边（v1.432.0 通话内转写），页面上再响 msg.wav、再震、再飘一场雨=同页三重重复通
      // 知（v1.620 同页双声源家族同款论点）；真有话电话里说，落定反馈只属于不在场的对话。
      // 他主动发的彩蛋（发出即触发的主动链）不拦——用户主动动作的即时反馈，同 v1.617 口
      // 径；隐没页守卫（_hidden）原样。单实例旧世界通话时聊天页不可见，此路不可达守卫恒真
      // 零行为变化。
      if (!failed && !cont && !callBridge.findCall()) { this.runChatFx(content); this.msgTone(); this.msgBuzz(); }
      this._continuePending = null; // 走到这里=本轮落定（重试分支已提前 return）
      store.saveExitPending(null); // 轮落定即清离开挂账（v1.599.0）：成功落了回复、失败落了「网络开小差」气泡、手动停止落了「原文+已出部分」——尾条不再是他的话，回页补回不该再触发；重试分支未到此提前 return，标留给最终落定清
      this._typingId = null; // 光标随流式结束收掉
      // 思考落定（v1.246.0）：thinking 瞬态收掉（think 全文已在 msg.think 落库）；
      // 重试轮不算（800ms 后重发时新 onThink 重新点亮）
      if (this.thinkTimer) { clearTimeout(this.thinkTimer); this.thinkTimer = null; }
      const ti = this._renderIndex[aiMsg.id];
      if (ti != null) this.setData({ ["renderList[" + ti + "].thinking"]: false, ["renderList[" + ti + "].thinkOpen"]: false });
      if (cont) {
        // 临时「继续」user 消息不入账本（渲染窗口一并滤除重装），账本=原文气泡合并续写全文
        const clean = chatSession.stripContinue(this.messages);
        this.messages = clean;
        this.setMessages(clean, { streaming: false, ghostTyping: false });
        // 续写合并对位（v1.633.0）：合并气泡原位替换（role/content/ts 前缀对位，账本原文是
        // 合并全文的前缀），窗口里另一实例追加的条目保留在替换位之后；锚被清掉则重入账
        store.saveHistory(this.alignLedgerSave(clean, clean.length - 1, true));
      } else {
        // 正常落定对位（v1.633.0）：锚=本轮他的消息（轮内自发戏码灰字 role:"pat"/卡片
        // role:"ai" 都不会截走扫描），落定内容（回复/失败文案/变体气泡）接到账本末尾——
        // 迟滞+流式几分钟窗口里另一实例追加的条目全保留；账被清空则整轮重新入账
        let anchorIdx = -1;
        for (let i = this.messages.length - 2; i >= 0; i -= 1) {
          if (this.messages[i] && this.messages[i].role === "user") { anchorIdx = i; break; }
        }
        store.saveHistory(this.alignLedgerSave(this.messages, anchorIdx, false));
        this.setMessages(this.messages, { streaming: false, ghostTyping: false }); // 落定重装（v1.405.0）：_typingId 已收，长回复此刻切成 2–3 条连发气泡
      }
      this.scrollBottom(true);
      if (!failed) {
        chatSession.settleReply({
          continuing: !!cont,
          base: cont && cont.base,
          content,
          finalText,
          consolidate: () => this.consolidate(),
          onAiReply: (reply) => chatFlow.onAiReply(reply, Date.now()),
          speak: () => this.maybeSpeak(aiMsg, finalText),
          digest: () => chatFlow.digestRound(this.settings, hist)
        });
      }
      // 通话转录收口补消费（v1.591.0）：挂断回页撞流式时交接键留在箱里（守卫前置），
      // 这轮落定后统一收——排在语音补答前，合并后的账本才是补答轮的完整上下文
      this.consumeCallTranscript();
      // 收藏再发收口补消费（v1.592.0）：守卫前置（同上族）后箱里留的这条这轮收——
      // 与语音补答同批双挂起不会双开轮：requestAi 迟滞窗 _lagSeq 后到作废旧令牌
      // （v1.404.0 口径），last-wins 的回复轮 messages 带全账本，两份意图一次接住
      this.consumeFavResend();
      // 挂起的语音轮补答（v1.590.0）：转写落地时她正在流式，这轮落定后补上——
      // 旗标消耗一次即清，失败/取消轮也在（下一轮收口照样补）；此刻 streaming 已
      // 落 false（同块 setMessages），守卫只防 cont 分支路径等异常时序重复起轮
      if (this._pendingVoiceReply && !this.data.streaming) {
        // 通话中不补答（v1.622.0，!callBridge.findCall() 同款探针，通话同族第十四钉）：
        // 通话开始前已挂起的语音轮会在通话中的落定点插进来起轮——v1.617 只挡了通话中录
        // 音入口，挡不住先挂起的这枚旗标。微信同构：她正在跟他通话，不会突然插一句「刚
        // 才那条语音听过了」——补答只属于不在场的对话，旗标不清，挂断回页下一轮落定照
        // 常收口（v1.590「下一轮收口」语义原样，只是下一轮推到挂断后）。
        if (!callBridge.findCall()) {
          this._pendingVoiceReply = false;
          this.requestAi(this.messages);
        }
      }
    };

    // 读照片和检索期间也可以按停止（reason=已取消，同 ai 层主动停止语义，不自动重试）；
    // 退出页面后不再启动聊天请求。
    this.streamHandle = { abort: () => finish("", true, "已取消") };
    try {
      const payload = await chatFlow.buildPayload(this.settings, hist, (p) => {
        const m = hist.find((item) => item && item.imgPath === p);
        return this.readPhotoData(p, m && m.imageMime);
      }, extra);
      if (!active()) return;
      let pending = "";
      let thinkPending = "";
      const thinkPath = () => "renderList[" + this._renderIndex[aiMsg.id] + "].msg.think";
      const handle = ai.chatStream({
        settings: this.settings,
        ingredients: payload, // v1.423.0 拼装上云：buildPayload 产的原料，服务端拼 system
        // 深度思考（v1.246.0，SillyTavern reasoning 同构）：reasoner 的思考流经 onThink
        // 透出，全文挂 msg.think 随消息落库（重装/变体/重进都在），thinking 瞬态挂 item 层
        // 驱动「思考中…」与折叠条；120ms 节流同主 content 流式同构
        onThink: (piece, full) => {
          if (!active()) return;
          aiMsg.think = thinkPending = full || piece;
          if (this.thinkTimer) return;
          this.thinkTimer = setTimeout(() => {
            this.thinkTimer = null;
            if (!active()) return;
            // 思考中默认展开实时流（DeepSeek 官网同构），落定在 finish 里一并收起
            this.setData({ [thinkPath()]: thinkPending, ["renderList[" + this._renderIndex[aiMsg.id] + "].thinking"]: true, ["renderList[" + this._renderIndex[aiMsg.id] + "].thinkOpen"]: true });
          }, 120);
        },
        onDelta: (piece, full) => {
          if (!active()) return;
          pending = full || piece;
          if (this.flushTimer) return;
          this.flushTimer = setTimeout(() => {
            if (!active()) return;
            this.flushTimer = null;
            this.updateBubble(aiMsg, pending);
            this.scrollBottom(true);
          }, 120);
        },
        onFinish: (full) => finish(full, !full),
        onError: (reason, partial, retryable) => finish(partial, true, reason, retryable)
      });
      if (active()) this.streamHandle = handle;
    } catch (e) {
      finish("", true);
    }
  },

  updateBubble(message, content, failed) {
    message.content = content;
    const idx = this._renderIndex[message.id];
    const path = "renderList[" + idx + "].msg";
    const patch = { [path + ".content"]: content, ["renderList[" + idx + "].md"]: this.mdOf(message) };
    if (failed) {
      message.failed = true;
      patch[path + ".failed"] = true;
    }
    this.setData(patch);
  },

  // 每轮成功回复后：照片描述（视图侧）+ 后台结算（编排层：精评/记忆/画像，静默）
  async consolidate() {
    const version = this.historyVersion;
    if (this.consolidatingVersion === version) return;
    this.consolidatingVersion = version;
    try {
      await this.describeLatestPhoto();
      if (version !== this.historyVersion) return;
      const res = await chatFlow.consolidateRound(
        this.settings,
        this.messages,
        this.llmAppraiseCount,
        this.consolidateCount
      );
      if (version !== this.historyVersion) return;
      this.llmAppraiseCount = res.llmAppraiseCount;
      this.consolidateCount = res.consolidateCount;
      if (res.mood) this.mood = res.mood;
    } finally {
      if (this.consolidatingVersion === version) this.consolidatingVersion = null;
    }
  },

  // 最近一张没描述过的照片 → 一句话描述写进消息 content（气泡显示+进上下文/记忆）
  async describeLatestPhoto() {
    const m = chatFlow.nextUndescribedPhoto(this.messages);
    if (!m) return;
    const photo = await this.readPhotoData(m.imgPath, m.imageMime);
    if (!photo.base64 || this.unloaded || this._renderIndex[m.id] === undefined) return;
    const desc = await ai.describePhoto(this.settings, photo);
    if (desc && !this.unloaded && this._renderIndex[m.id] !== undefined) {
      this.updateBubble(m, desc);
      // 照片描述对位落账（v1.634.0 同先入账族）：识图两个 await（读文件+识图网络）窗口里
      // 另一实例（双实例栈）可改账——裸存 this.messages 旧镜像整本覆写=窗口里另一实例的条
      // 目蒸发。被改写的恰是 content 本身（role/content/ts 三元对位不上），照片本体 imgPath
      // 是稳定身份：按 role+imgPath 在当前账本里原位补丁描述、其余条目原样保留；账里找不
      // 到（清空/被删）就放弃本口落账（气泡描述仍在，回页重装按账本走）
      const fresh = store.loadHistory() || [];
      const hit = fresh.findIndex((x) => x && x.role === m.role && x.imgPath === m.imgPath);
      if (hit >= 0) {
        fresh[hit].content = desc;
        store.saveHistory(fresh);
      }
      chatFlow.onPhotoDescribed(this.settings, desc); // 照片提炼入她的记忆账（v1.24.0，静默）
    }
  },

  // 两个交替锚点：内容增长时即使 id 不变也能持续滚到底（仅跟随状态才滚）
  scrollBottom(animate) {
    this.anchorFlip = !this.anchorFlip;
    if (!this.data.follow) return;
    this.setData({
      scrollInto: this.anchorFlip ? "anchor-a" : "anchor-b",
      scrollAnim: !!animate
    });
  },

  // chatgpt-web 模式：用户上滑取消跟随，下滑近底恢复；回到底部按钮随时可点
  onChatScroll(e) {
    const top = e.detail.scrollTop;
    const last = this._lastTop === undefined ? top : this._lastTop;
    const delta = top - last;
    this._lastTop = top;
    if (delta < -10) {
      if (this.data.follow) this.setData({ follow: false });
    } else if (delta > 10 && !this.data.follow) {
      const dist = e.detail.scrollHeight - top - 520; // 520≈视口高(rpx→px 折算后的保守值)
      if (dist < 80) { this.setData({ follow: true, newCount: 0 }); this.markUserSeen(); }
    }
    this.stampScroll(e.detail); // 滚动时间胶囊（v1.656.0，微信聊天页快速滚动→时间泡 同构）
  },

  onToBottom() {
    this._lastTop = undefined;
    this.setData({ follow: true, newCount: 0 });
    this.markUserSeen();
    this.scrollBottom(true);
    this.hideStamp(); // 回到底部即收胶囊（最新消息时间就在末尾时间条里）
  },

  // ---- 滚动时间胶囊（v1.656.0，微信聊天页快速滚动→居中时间泡 同构）----
  // 回看长会话时视口里没有日期条，看不出看到的是哪天的消息。滚动中取视口上 1/3 处
  // 那条消息的时间（timeGroup label 同措辞），停驻 800ms 淡出；距底近不出（贴底跟随
  // 时最新时间就在末尾时间条里，微信同款不弹）。节点位置缓存 _stampTops：.row 一次
  // query 全量 rect + 当时 scrollTop 折成内容坐标，与 renderList 指纹（长度+末条 id）
  // 绑定——流式/扩窗/删改会换指纹，下次滚动事件才重建，滚动中每次事件只做二分查找。
  stampScroll(d) {
    if (this.data.multiOpen) { this.hideStamp(); return; } // 选择态不抢（批量删工具栏让位，微信同款不弹）
    const vh = 520; // 视口高估算（onChatScroll 既有口径）
    if (d.scrollHeight - d.scrollTop - vh < 160) { this.hideStamp(); return; } // 距底近不出
    const list = this.data.renderList || [];
    const lastIt = list[list.length - 1];
    const key = list.length + ":" + (lastIt ? (lastIt.msg ? lastIt.msg.id : lastIt.key) : "");
    if (this._stampKey !== key) { this._stampKey = key; this._stampTops = undefined; }
    if (!this._stampTops) { this.stampRebuild(key); return; } // 无缓存先建（本轮不显示，下个滚动事件接上）
    const rows = this._stampTops;
    const target = d.scrollTop + vh / 3;
    let lo = 0, hi = rows.length - 1, idx = -1; // 找 content top ≤ 目标点的最后一条消息
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (rows[mid].top <= target) { idx = mid; lo = mid + 1; } else hi = mid - 1; }
    if (idx < 0) { this.hideStamp(); return; }
    const text = timeLabel(rows[idx].ts, Date.now());
    if (this.data.scrollStamp !== text) this.setData({ scrollStamp: text });
    clearTimeout(this._stampTimer);
    this._stampTimer = setTimeout(() => { if (!this.unloaded) this.setData({ scrollStamp: "" }); }, 800);
  },

  hideStamp() {
    if (this._stampTimer) { clearTimeout(this._stampTimer); this._stampTimer = null; }
    if (this.data.scrollStamp) this.setData({ scrollStamp: "" });
  },

  stampRebuild(key) {
    const q = wx.createSelectorQuery().in(this);
    q.selectAll(".row").fields({ rect: true });
    q.select(".chat-scroll").fields({ scrollOffset: true });
    q.exec((res) => {
      const rects = res && res[0];
      const off = res && res[1];
      if (!rects || !rects.length || !off) return;
      const list = this.data.renderList || [];
      const lastIt = list[list.length - 1];
      if (this._stampKey !== list.length + ":" + (lastIt ? (lastIt.msg ? lastIt.msg.id : lastIt.key) : "")) return; // 建完指纹已换，弃
      const ids = list.filter((it) => it && it.kind === "msg" && it.msg).map((it) => it.msg.id);
      if (rects.length !== ids.length) return; // 节点序与账目序不齐（半渲染/多选圈干扰），弃
      const top = off.scrollTop || 0;
      const tsList = list.filter((it) => it && it.kind === "msg" && it.msg).map((it) => it.msg.ts);
      this._stampTops = rects.map((r, i) => ({ top: r.top - top, ts: tsList[i] }));
    });
  },

  // 长按她的消息：action sheet（微信原生长按菜单形态）——复制/引用；非流式时的最后一条回复可重新生成
  onAiMsgLongPress(e) {
    wx.vibrateShort({ type: "light", fail() {} }); // 触感反馈（v1.231.0，微信长按菜单同款轻震动）
    const id = e.currentTarget.dataset.id;
    const m = this.messages.find((x) => x.id === id);
    if (!m || m.role !== "ai" || m.failed || !m.content) return;
    // 图片消息（v1.445.0，微信长按图片→保存图片/提取文字 同构）：她的图描述可复制，出微信同款保存+提取；
    // 添加到表情（v1.461.0，微信长按图片→添加到表情 同构）：她的表情包图也能收进表情面板；
    // 保存视频（v1.462.0，微信长按视频→保存视频 同构）：她的视频收窄成收藏+保存（[视频] 占位复制无意义，同纯图收窄口径）；
    // 静音播放（v1.464.0，微信长按视频→静音播放 同构）：先静音看再决定要不要出声
    const items = m.sticker && !m.recalled
      ? ["收藏"] // 表情卡收窄（v1.567.0，微信长按表情无保存图片/提取文字 同构）：表情本就从面板清单来（我侧 ⊕ 发出、她侧 decide 挑图），添加到表情会把面板已有的图再拷一份重复入列；保存图片/提取文字是相册图语义不是表情语义；复制到 "[表情]" 占位无意义（v1.462.0 视频收窄同款先例）
      : m.imgPath && !m.recalled
      ? ["复制", "收藏", "保存图片", "提取文字", "添加到表情"]
      : m.videoPath && !m.recalled ? ["收藏", "保存视频", "静音播放"]
      : isCardMsg(m) ? ["收藏"] // 卡牌菜单收窄（v1.563.0）：占位复制无意义（v1.462.0 视频同款先例），微信长按文件/链接/名片/位置/歌曲也无复制项
      : isPureEmoji(m.content) ? ["收藏"] : ["复制", "收藏"]; // 纯 emoji 无词可复制（v1.509.0 微信纯表情菜单同构）
    // 复制链接（v1.663.0，她侧裸链 tap 复制的 AI 气泡兜底位）：rich-text 内 <a> 小程序
    // 天生不可点（组件级限制），markdown 链接在 AI 气泡里蓝而点不动——长按菜单补
    // 「复制链接」，firstLink 与聊天侧切段同一套口径抽首个链接（md 显式链 href 的括号
    // 天然落在截断列外，抽出的就是纯 URL）；图文气泡不出（微信长按图片菜单无复制链接位）
    const linkUrl = !m.imgPath && !m.videoPath && m.content ? firstLink(m.content) : null;
    if (linkUrl && items[0] === "复制") items.splice(1, 0, "复制链接");
    const last = this.messages[this.messages.length - 1];
    // 纯文本回复判定（v1.578.0）：重新生成/继续是她的话的文字层动作，媒体/卡牌条不出——
    // 重新生成把「[表情]」「[视频]」裸占位收进变体库（prepareRegeneration variants:[m.content]），
    // 滑回旧变体 onVariantSwipe m.content=variants[idx] 把占位写回文本气泡并落账进模型上下文
    // （占位不冒充可引用文本 v1.577 同家族第四刀）；继续以占位为前缀续写同病。她的 TTS 语音
    // 同不出：变体滑回只剩转写文，音频层丢失（媒体回复没有纯文本变体语义）
    const isTextReply = !m.sticker && !m.imgPath && !m.voicePath && !m.videoPath && !isCardMsg(m);
    if (!this.data.streaming) {
      // 引用收窄（v1.576.0，他侧长按引用口径镜像）：视频条不出——「[视频]」占位无从摘录，引用会把
      // 占位字面写进摘录并随 quoteExtra 送进模型（占位不冒充可引用文本，v1.574 结算收窄家族）；
      // 她侧视频创建链路已退役，账本遗留数据仍可能带 videoPath，防御位同 v1.575 朗读守卫。
      // 表情条也不出（v1.577.0 同家族第三刀）：两侧表情 content 恒「[表情]」（v1.527.0 sticker.decide /
      // messageComposer）无配文可摘，引用条显裸占位、quoteExtra 送「她引用了你说的「[表情]」」——
      // v1.576 自述「表情 caption 摘原文」是错误前提（caption 从不存在），v1.563 五卡复合带文件名不算同款
      if (!m.videoPath && !m.sticker) items.push("引用");
      if (last && last.id === m.id && isTextReply) items.push("重新生成");
      // 继续（v1.239.0，SillyTavern/ChatGPT-Web Continue 同构）：她的最后一条回复像被截断时
      // 长按出「继续」——保留原文做前缀接着流式续写，与重新生成互为邻居（v1.578.0 同守卫）
      if (last && last.id === m.id && isTextReply) items.push("继续");
      // 翻译（v1.199.0，微信长按→翻译同构）：外文消息出「翻译」，译过了出「不翻译」；
      // 中文消息（含 CJK 即视为已懂）不出项，微信对中文也不出
      if (m.translated) items.push("不翻译");
      else if (!/[\u4e00-\u9fff]/.test(m.content) && !isPureEmoji(m.content)) items.push("翻译"); // 纯 emoji 无词可翻（v1.509.0 微信纯表情菜单同构）
      // 编辑（v1.211.0，SillyTavern Edit message 同构）：改她的回复文字，保存落库
      items.push("编辑");
      // 删除（v1.212.0，SillyTavern Delete message 同构）：二次确认后整条移出账本
      items.push("删除");
      // 贴表情（v1.225.0，微信长按消息→贴表情同构）：气泡角挂回执表情
      items.push("贴表情");
      // 多选（v1.226.0，微信长按→多选 同构）：进选择态批量删除
      items.push("多选");
    }
    // 置顶聊天（v1.414.0，微信 v8.0.24 长按消息→置顶聊天 同构）：置顶条点击跳原文，再点取消
    items.push(store.loadPin() === m.ts ? "取消置顶" : "置顶聊天"); // v1.414.0（微信长按消息→置顶聊天 同构）：置顶按 ts 定位（消息 id 跨会话重排会漂移）
    // 朗读（v1.444.0，SillyTavern 消息级 TTS 同构）：语音开关全开=每条都读太吵、不开=永远
    // 无声——按需填中间态。已是语音条不出（点气泡即播），卡牌占位也不出（v1.563.0：念出
    // 来全是"[文件]"标签不是她的话；v1.567.0 表情卡同理，"[表情]" 占位不可念），流式中也可出；
    // v1.575.0 视频条同列——"[视频]" 占位不可念（她侧视频创建链路已退役，账本遗留数据仍可能
    // 带 videoPath，占位不可念家族同款收口，v1.563/567 先例）
    if (!m.voicePath && !m.videoPath && !isCardMsg(m) && !m.sticker) items.push("朗读");
    // 提醒（v1.415.0，微信长按消息→提醒 同构）：选时间到点出提醒行（挂置顶后搜一搜前，不挪既有位次）
    items.push("提醒");
    // 搜一搜（v1.263.0，微信长按→搜一搜 同构）：带这句话去聊天记录搜索页；挂菜单末尾
    // 不挪既有位次（引用在 2 重新生成在 3），流式中也可（微信同款不受「对方正在输入」限制）
    if (!isPureEmoji(m.content)) items.push("搜一搜"); // 纯 emoji 无词不出（v1.509.0 微信纯表情菜单同构）
    wx.showActionSheet({
      itemList: items,
      success: (res) => {
        const pick = items[res.tapIndex];
        if (pick === "重新生成") this.regenerateReply(m);
        else if (pick === "继续") this.continueReply(m);
        else if (pick === "朗读") this.speakOnDemand(m);
        else if (pick === "引用") this.setQuote(m);
        else if (pick === "翻译") this.translateMsg(m);
        else if (pick === "不翻译") this.untranslateMsg(m);
        else if (pick === "贴表情") this.openReact(m.id);
        else if (pick === "多选") this.enterMulti();
        else if (pick === "编辑") this.onEditMsg(m);
        else if (pick === "删除") this.delReply(m);
        else if (pick === "置顶聊天" || pick === "取消置顶") this.togglePin(m);
        else if (pick === "提醒") this.onRemind(m);
        else if (pick === "搜一搜") this.searchMsg(m);
        else if (pick === "收藏") this.favoriteMsg(m);
        else if (pick === "保存图片") this.saveChatPhoto(m);
        else if (pick === "保存视频") this.saveChatVideo(m);
        else if (pick === "静音播放") this.mutePlayVideo(m);
        else if (pick === "提取文字") this.extractText(m);
        else if (pick === "添加到表情") this.stickerFromMsg(m);
        else if (pick === "复制链接") wx.setClipboardData({ data: linkUrl }); // v1.663.0：她侧 onTextLinkTap 复制裸链接原文同口径（www. 原样不补协议）
        else wx.setClipboardData({ data: m.content });
      }
    });
  },

  // 长按自己的消息：action sheet——复制/收藏/引用；两分钟内可撤回（微信原生）
  onUserMsgLongPress(e) {
    wx.vibrateShort({ type: "light", fail() {} }); // 触感反馈（v1.231.0，微信长按菜单同款轻震动）
    const id = e.currentTarget.dataset.id;
    const m = this.messages.find((x) => x.id === id);
    if (!m || m.role !== "user" || m.recalled) return;
    // 视频（v1.203.0）/语音（v1.206.0）消息菜单收窄：[视频] 占位与
    // [语音] 占位（转写失败）无字可复制，语音带转写文字时可复制；语音可收藏（v1.452.0，
    // 微信长按语音→收藏同构：音拷进 /aigf_fav 收藏夹里能点播——此前我的语音连收藏入口都没有）
    let items = [];
    if (m.videoPath) {
      // [视频] 占位没有复制价值，只留引用与撤回；可收藏（v1.453.0，微信长按视频→收藏
      // 同构：视频拷进 /aigf_fav 收藏夹里能看——此前我的视频连收藏入口都没有）；
      // 保存视频（v1.462.0，微信长按视频→保存视频 同构）：图有保存链视频没有，相册重存补齐；
      // 静音播放（v1.464.0，微信长按视频→静音播放 同构）：图书馆/地铁里点开先静音看，想听再点屏开声
      items = ["收藏", "保存视频", "静音播放"];
    } else if (m.voicePath) {
      items = m.content && m.content !== "[语音]" ? ["复制", "收藏"] : ["收藏"];
    } else if (m.sticker) {
      // 表情卡收窄（v1.567.0，微信长按表情无保存图片/提取文字 同构）：表情本就从 ⊕面板发出，
      // 添加到表情会把面板已有的图再拷一份重复入列；保存图片/提取文字是相册图语义不是表情
      // 语义；复制到 "[表情]" 占位无意义（v1.462.0 视频收窄同款先例），只留收藏
      items = ["收藏"];
    } else if (m.imgPath) {
      // 纯图消息（v1.220.0）：无字可复制不出复制项，出微信长按图片→保存图片；
      // 提取文字（v1.445.0，微信长按图片→提取文字 同构）：截图发她看之前先自查图里写了什么；
      // 添加到表情（v1.461.0，微信长按图片→添加到表情 同构）：同 ⊕面板表情包格同一份清单
      items = ["收藏", "保存图片", "提取文字", "添加到表情"];
    } else if (isCardMsg(m)) {
      // 卡牌菜单收窄（v1.563.0，微信长按文件/名片/位置/歌曲无复制 同构）：[文件] 等占位
      // 复制无意义（v1.462.0 我的视频同款先例），只留收藏
      items = ["收藏"];
    } else if (isPureEmoji(m.content)) {
      // 纯 emoji（v1.509.0，微信长按纯表情菜单 同构）：无词可复制不出复制项，微信同场景只有收藏
      items = ["收藏"];
    } else {
      items = ["复制", "收藏"];
    }
    if (!m.videoPath && !m.sticker && !this.data.streaming && (m.imgPath || (m.content && m.content !== "[语音]"))) items.push("引用"); // 微信长按任意消息都可引用；图片引用 v1.651.0 补齐（微信长按图片→引用 同构，缩略图挂条/chip，v1.577「纯图无文字无从摘录」的前提是摘字模型——缩略图替代摘字后口子重开）；表情 content 恒「[表情]」占位无字可摘（v1.577.0，她侧 qr.menu 同家族口径）
    // 编辑（v1.647.0，ChatGPT 编辑消息重生成 同构，v1.185 重新生成/v1.239 继续生成同家族）：改我
    // 发的话保存并重答——只有有字可改的纯文字条出（视频/语音/图/表情/卡牌/骰子占位无字可改，
    // 纯 emoji 无词同 v1.509 收窄口径）；流式中不出（同引用守卫）；其后她已回复完才出（他已
    // 续话的旧话编辑重答落不回去，ChatGPT 编辑中间消息同款不出——账本无稳定 id，同文多条
    // 三元定位会错位到最近同文条，v1.633 alignLedgerSave 扫描方向同款约束）
    const uat = this.messages.findIndex((x) => x.id === id);
    const laterUser = this.messages.some((x, i) => i > uat && x.role === "user");
    if (!laterUser && !m.videoPath && !m.voicePath && !m.imgPath && !m.sticker && !m.type && !isCardMsg(m) && !isPureEmoji(m.content) && !this.data.streaming && m.content && m.content !== "[语音]") items.push("编辑");
    // 翻译（v1.649.0，微信长按→翻译同构，她侧 v1.199.0 先例他侧镜像）：打的外文长按翻成中文
    // 自查（correct 纠错域同场景——发外文先看写得对不对再发）——译过了出「不翻译」收回；只有
    // 有字可翻的纯文字条出（视频/语音/图/表情/卡牌/骰子占位无字可翻，同 v1.509 收窄家族；
    // 语音条微信同场景也不出翻译）；中文含 CJK 视为已懂不出项（微信对中文也不出），纯 emoji
    // 无词同 v1.509 口径；流式中不出（同她侧 v1.199 守卫块口径）；译文只存内存不落库
    if (!m.videoPath && !m.voicePath && !m.imgPath && !m.sticker && !m.type && !isCardMsg(m) && m.content && m.content !== "[语音]" && !this.data.streaming) {
      if (m.translated) items.push("不翻译");
      else if (!/[\u4e00-\u9fff]/.test(m.content) && !isPureEmoji(m.content)) items.push("翻译");
    }
    if (Date.now() - m.ts < 2 * 60 * 1000) items.push("撤回"); // 微信 2 分钟撤回窗
    else items.push("删除"); // v1.529.0（微信长按→删除 同构）：窗过后微信同位次出「删除」——8.x 撤回/删除同槽互换，窗内以撤回为主；此前窗后只剩多选批量删，单独入口一直缺着
    items.push("贴表情"); // v1.225.0（微信长按消息→贴表情同构）：任何未撤回消息都可贴
    if (!this.data.streaming) items.push("多选"); // v1.226.0（微信长按→多选 同构）：流式中不进选择态
    items.push(store.loadPin() === m.ts ? "取消置顶" : "置顶聊天"); // v1.414.0（微信长按消息→置顶聊天 同构）：置顶按 ts 定位；置顶条点击跳原文
    items.push("提醒"); // v1.415.0（微信长按消息→提醒 同构）：选时间到点出提醒行，挂置顶后搜一搜前
    if (!isPureEmoji(m.content)) items.push("搜一搜"); // v1.263.0（微信长按→搜一搜 同构）：纯文字消息带词去搜索页，挂末尾不挪撤回位次；纯 emoji 无词不出（v1.509.0 微信纯表情菜单同构）
    if (!items.length) return;
    wx.showActionSheet({
      itemList: items,
      success: (res) => {
        const pick = items[res.tapIndex];
        if (pick === "撤回") this.recallMsg(m);
        else if (pick === "编辑") this.onEditUserMsg(m);
        else if (pick === "翻译") this.translateMsg(m); // v1.649.0 他侧翻译（同款通用链，她侧 v1.199.0 translateMsg 先例）
        else if (pick === "不翻译") this.untranslateMsg(m);
        else if (pick === "删除") this.delUserMsg(m);
        else if (pick === "引用") this.setQuote(m, "self");
        else if (pick === "贴表情") this.openReact(m.id);
        else if (pick === "多选") this.enterMulti();
        else if (pick === "置顶聊天" || pick === "取消置顶") this.togglePin(m);
        else if (pick === "提醒") this.onRemind(m);
        else if (pick === "搜一搜") this.searchMsg(m);
        else if (pick === "收藏") this.favoriteMsg(m);
        else if (pick === "保存图片") this.saveChatPhoto(m);
        else if (pick === "保存视频") this.saveChatVideo(m);
        else if (pick === "静音播放") this.mutePlayVideo(m);
        else if (pick === "提取文字") this.extractText(m);
        else if (pick === "添加到表情") this.stickerFromMsg(m);
        else wx.setClipboardData({ data: m.content || "" });
      }
    });
  },

  // 搜一搜（v1.263.0，微信长按→搜一搜 同构）：带词跳搜索页并自动查一发（微信搜一搜同款
  // 直出结果）；流式中词已被流式清空不查
  searchMsg(m) {
    const word = (m.content || "").trim();
    if (!word) return;
    wx.navigateTo({
      url: "/pages/search/search?q=" + encodeURIComponent(word),
      fail() {}
    });
  },

  // 删除（v1.529.0，微信长按→删除 同构）：撤回窗过后自己消息的单独删除入口，与 delReply
  // 同款口径——二次确认后整条移出账本（模型上下文/搜索/导出全然不见），媒体文件不删由
  // onLoad 孤儿回收兜底，播放中的语音先停，置顶的那条被删置顶条静默消失（refreshPin 校验）
  delUserMsg(m) {
    if (this.unloaded || this.data.streaming) return;
    wx.showModal({
      title: "删除这条消息",
      content: "删除后不再出现在聊天记录里，她的下一轮也看不到",
      confirmText: "删除",
      confirmColor: "#fa5151",
      success: (res) => {
        if (!res.confirm || this.unloaded || this.data.streaming) return;
        if ((this.data.playingVoice === m.id || this.data.pausedVoice === m.id) && this.audio) {
          this.audio.stop();
          this.setData({ playingVoice: "", pausedVoice: "", voiceProg: 0 });
        }
        const idx = this.messages.findIndex((x) => x.id === m.id);
        if (idx < 0) return;
        // 删除确认窗对位落账（v1.635.0，同 delReply 口）：确认弹窗开着（用户分钟级窗口）
        // 另一实例（收起悬浮双实例栈 v1.512.0）可改账，裸存 splice 后的 this.messages 整本
        // 覆写=窗口里另一实例的条目蒸发。按改前三元在当前账本原位删除，其余条目原样保留；
        // 账里找不到（弹窗里被清空/被删）放弃本口落账——那条消息已不在账里，页面同删即一致
        const doomed = { role: m.role, content: m.content, ts: m.ts };
        const fresh = store.loadHistory() || [];
        const hit = fresh.findIndex((x) => x && x.role === doomed.role && x.content === doomed.content && x.ts === doomed.ts);
        this.messages.splice(idx, 1);
        if (hit >= 0) {
          fresh.splice(hit, 1);
          store.saveHistory(fresh);
        }
        this.setMessages(this.messages); // 分页渲染下重装窗口（v1.210.0），时间条重算
        this.refreshPin();
      }
    });
  },

  // ---- 置顶聊天（v1.414.0，微信 v8.0.24 长按消息→置顶聊天 同构）：手动置顶一条消息，
  // 导航下方出置顶条，点击跳原文（onQuoteJump 同款路径），长按再点「取消置顶」收回。
  // 每个会话只一条（微信同款），置顶的消息被删/清空/撤回后置顶条静默消失（refreshPin 校验）。
  refreshPin() {
    const ts = store.loadPin();
    const m = ts ? this.messages.find((x) => x.ts === ts) : null;
    if (!m) {
      if (ts) store.savePin(0); // 置顶消息已被删/清空：账上孤儿一并清掉
      if (this.data.pinId) this.setData({ pinId: "", pinPreview: "" });
      return;
    }
    // pinId 仍是本会话消息 id（wxml 锚点/跳转用），每次从 ts 现解——账本跨会话持久，锚点跟着重编
    const pv = previewOf(m) || "[消息]";
    if (this.data.pinId !== m.id || this.data.pinPreview !== pv) this.setData({ pinId: m.id, pinPreview: pv });
  },

  // 纪念日提醒条（v1.443.0，倒数日 App 桌面小组件同构）：note 只把日子注给她让她提起，
  // 我自己也别忘——聊天页顶部常驻条补「我别忘」的半边。onShow 现算零落库：无条时清零
  // （过完窗静默消失，同置顶条口径），变了才 setData 省 render；点条跳纪念日管理页。
  refreshDaysBanner() {
    const b = days.banner(Date.now());
    const cur = this.data.dayBanner;
    if (!!b !== !!cur || (b && cur && (b.name !== cur.name || b.gap !== cur.gap))) {
      this.setData({ dayBanner: b });
    }
  },

  // 点纪念日条 → 管理页（增删改看全量；条上只显示 gap 最小的一条，微信提醒点条进列表同款）
  onDayBannerTap() {
    wx.navigateTo({ url: "/pages/days/days" });
  },

  // 置顶/取消置顶（长按菜单用）：已置顶这条=取消；置顶新的顶掉旧的（微信同款）。
  // 账本存 ts（跨会话稳定），页态 pinId 存会话消息 id（scroll-into-view 锚点用）
  togglePin(m) {
    if (store.loadPin() === m.ts) {
      this.unpinCurrent(); // 取消链同置顶条 ✕（v1.655.0 unpinCurrent 抽链）
      return;
    }
    store.savePin(m.ts);
    this.setData({ pinId: m.id, pinPreview: previewOf(m) || "[消息]" });
    wx.showToast({ title: "已置顶", icon: "none" });
  },

  // 置顶条 ✕ 直接取消（v1.655.0，微信置顶条右端 ✕ 同构）：置顶的消息滚出分页窗口（几百条
  // 前）时取消置顶要两跳——点条跳过去再长按菜单取消，消息被删后更没有原菜单可用（refreshPin
  // 静默清账兜底救的是孤儿不是主动取消）；微信点 ✕ 一下就走。取消链与长按菜单「取消置顶」
  // 同款三行（savePin(0)+置顶条收+toast），零确认（微信 ✕ 点一下即取消同款），catchtap 不冒
  // 泡出 onPinJump
  unpinCurrent() {
    store.savePin(0);
    this.setData({ pinId: "", pinPreview: "" });
    wx.showToast({ title: "已取消置顶", icon: "none" });
  },

  // 点置顶条跳原文：目标在分页窗口外先扩窗再锚定（revealIndex，引用跳转同款）；重复点
  // 同一条时 scroll-into-view 同值不重滚，先清再设一拍保证每次都定位。落点闪高亮
  // （v1.551.0，置顶跳转同引用跳转同款闪烁），重复点也重闪（flashMessage 连点重置计时器）
  onPinJump() {
    const id = this.data.pinId || (store.loadPin() ? (this.messages.find((x) => x.ts === store.loadPin()) || {}).id : "");
    const idx = this.messages.findIndex((x) => x.id === id);
    if (idx < 0) return;
    const rid = this.revealIndex(idx) || id;
    this.flashMessage(rid);
    if (this.data.scrollInto === rid) {
      this.setData({ scrollInto: "" }, () => { this.setData({ scrollInto: rid }); });
      return;
    }
    this.setData({ follow: false, scrollInto: rid });
  },

  // ---- 消息提醒（v1.415.0，微信 v8.0.24 长按消息→提醒 同构）：长按菜单选「提醒」→
  // 选预设时间（1小时后/今晚21:00/明早9:00/明天此刻），到点聊天页出灰字提醒行
  // 「⏰ 提醒：短预览」，点击跳回那条消息（onPinJump 同款路径），多条并存到一条消一条。
  // 豁免说明见 utils/reminder.js 头注：个人小程序拿不到系统级通知，同构收窄为前台
  // 灰字行+振动+toast，页面不在时 onShow 补扫；清空聊天记录后提醒账保留（跳转锚
  // 不到原消息就静默 no-op，微信清空记录后服务通知照样弹同构）。
  onRemind(m) {
    if (!m || m.recalled) return;
    const presets = reminder.presetsOf(Date.now());
    wx.showActionSheet({
      itemList: presets.map((p) => p.label),
      success: (res) => {
        const r = reminder.add(reminder.load(), { msgTs: m.ts, preview: previewOf(m) || "[消息]", at: presets[res.tapIndex].at }, Date.now());
        if (!r.changed) return;
        reminder.save(r.list);
        wx.vibrateShort({ type: "light", fail() {} });
        wx.showToast({ title: "已设提醒 " + presets[res.tapIndex].label, icon: "none" });
      }
    });
  },

  // 到点扫描（onLoad 挂 30s 步长 + onShow 补扫两路）：出一条少一条，提醒行挂列表尾；
  // 消费态只内存不落库（同 v1.410 转写灰字先例），页面重进即消——系统通知弹过一次即消
  refreshReminders() {
    // 隐没页不扫不响（v1.598.0，无主之声家族第五员——v1.593 播放/v1.595 朗读/v1.596 振铃/
    // v1.597 落定音振之后）：_remTimer 只随 onUnload 收（v1.415），切走后照扫——到点震一下
    // + toast「⏰ 到提醒时间了」从别的页面顶上弹（toast 是 app 级 UI），提醒行却在隐没页的
    // 账本里。onShow 补扫注释早写明应然「离开期间到点的回来一并出」——守卫补齐这半句：
    // 隐没不消费提醒留库，回页补扫一并出零丢失
    if (this._hidden) return;
    const d = reminder.due(reminder.load(), Date.now());
    if (!d.fired.length) return;
    reminder.save(d.keep);
    this._firedRems = (this._firedRems || []).concat(d.fired);
    this.setMessages(this.messages);
    wx.vibrateShort({ type: "light", fail() {} });
    wx.showToast({ title: "⏰ 到提醒时间了", icon: "none" });
  },

  // 点提醒行跳回原消息：账按 ts 定位（跨会话稳定，置顶同款），锚 id 每次现解；
  // 落点闪高亮（v1.551.0，提醒跳回同引用跳转同款闪烁）；
  // 原消息已被删/清空就静默 no-op（豁免说明③：清空后提醒照出、跳回自然失效）
  onRemJump(e) {
    const ts = Number(e.currentTarget.dataset.ts);
    const idx = this.messages.findIndex((x) => x.ts === ts);
    if (idx < 0) return;
    const rid = this.revealIndex(idx) || this.messages[idx].id;
    this.flashMessage(rid);
    if (this.data.scrollInto === rid) {
      this.setData({ scrollInto: "" }, () => { this.setData({ scrollInto: rid }); });
      return;
    }
    this.setData({ follow: false, scrollInto: rid });
  },

  // 保存图片到相册（v1.220.0，微信长按图片→保存图片同构）：saveImageToPhotosAlbum 直存
  // 原图；拒授权弹 modal 引导去设置开「添加到相册」（微信同款），其他失败零打扰
  // 提取文字（v1.445.0，微信长按图片→提取文字 同构）：识图转录结果开半屏面板（edit-panel
  // 同族骨架），user-select 全文可长按选复制+「复制全文」一键。三态明示：失败（识图模型
  // 不支持/网络不通）「提取失败（需要识图模型）」、图里没字「图里没有字」、有字才开面板；
  // 读图失败「图片已清理」。识图链与 describeLatestPhoto 同源（settings.model+bridgePin 零新配置）
  async extractText(m) {
    if (!m || !m.imgPath || this.data.streaming) return;
    wx.showLoading({ title: "正在识别…", mask: true });
    const photo = await this.readPhotoData(m.imgPath, m.imageMime);
    if (!photo.base64) {
      wx.hideLoading();
      wx.showToast({ title: "图片已清理", icon: "none" });
      return;
    }
    const text = await ai.transcribeImage(this.settings, photo);
    wx.hideLoading();
    if (this.unloaded) return;
    if (text === null) {
      wx.showToast({ title: "提取失败（需要识图模型）", icon: "none" });
      return;
    }
    if (!text) {
      wx.showToast({ title: "图里没有字", icon: "none" });
      return;
    }
    this.setData({ ocrOpen: true, ocrText: text, sheetClosing: false, sheetKind: "", composerLifted: true });
  },

  onOcrCopy() {
    wx.setClipboardData({ data: this.data.ocrText || "" });
  },

  onOcrClose() {
    this.closeSheet("ocr", { ocrOpen: false, ocrText: "" });
  },

  saveChatPhoto(m) {
    wx.saveImageToPhotosAlbum({
      filePath: m.imgPath,
      success: () => wx.showToast({ title: "已保存", icon: "success" }),
      fail: (err) => {
        if (!err || !err.errMsg || err.errMsg.indexOf("auth deny") < 0) return;
        wx.showModal({
          title: "保存图片",
          content: "需要相册权限才能保存，去设置里打开「添加到相册」权限",
          confirmText: "去设置",
          success: (r) => {
            if (r.confirm) wx.openSetting();
          }
        });
      }
    });
  },

  // 保存视频（v1.462.0，微信长按视频→保存视频 同构）：图有保存链视频没有——收进相册
  // 才能在微信里随手转发出去。授权口径同 saveChatPhoto（deny 弹窗引导 openSetting）
  saveChatVideo(m) {
    wx.saveVideoToPhotosAlbum({
      filePath: m.videoPath,
      success: () => wx.showToast({ title: "已保存", icon: "success" }),
      fail: (err) => {
        if (!err || !err.errMsg || err.errMsg.indexOf("auth deny") < 0) return;
        wx.showModal({
          title: "保存视频",
          content: "需要相册权限才能保存，去设置里打开「添加到相册」权限",
          confirmText: "去设置",
          success: (r) => {
            if (r.confirm) wx.openSetting();
          }
        });
      }
    });
  },

  // 静音播放（v1.464.0，微信长按视频→静音播放 同构）：点菜单即静音自动播这一条（公共场合
  // 先看画面不想外放）；页面同一时刻只有一条在静音播，想出声点暂停/再播即恢复有声
  mutePlayVideo(m) {
    this.setData({ muteVideoId: m.id });
  },

  onVideoMuteDone() {
    this.setData({ muteVideoId: "" }); // 静音播完/出错即收标志，下一次点击回正常有声播放
  },

  // 翻译（v1.199.0，微信长按→翻译同构）：一次性调用 translateText，译文挂气泡内
  // 灰字块。译文只存内存不落库（微信译文也不持久），重进页面即消失；失败 toast 零打扰。
  translateMsg(m) {
    const path = "renderList[" + this._renderIndex[m.id] + "].msg";
    ai.translateText(this.settings, m.content).then((text) => {
      if (!text) {
        wx.showToast({ title: "翻译失败", icon: "none" });
        return;
      }
      m.translated = text;
      this.setData({ [path + ".translated"]: text });
    });
  },

  // 不翻译：清译文，回原文气泡
  untranslateMsg(m) {
    m.translated = "";
    const path = "renderList[" + this._renderIndex[m.id] + "].msg";
    this.setData({ [path + ".translated"]: "" });
  },

  // 编辑她的回复（v1.211.0，SillyTavern Edit message 同构）：长按→编辑，半屏改稿面板。
  // 保存后改动进账本（模型上下文与导出 Markdown 看到的都是新文案）；语音 chip 与译文随旧文字
  // 失效一并清（语音是旧文字的朗读），变体条当前选中版同步改、其他版不动；空文案/没改/
  // 中途退出/流式中保存一律静默取消不落库
  onEditMsg(m) {
    // Contract: editOpen: true, editId: m.id, editDraft: m.content
    this.setData({ editOpen: true, sheetClosing: false, sheetKind: "", editId: m.id, editDraft: m.content, editRole: "ai", editTitle: "编辑她的回复", reactQuickOpen: false });
  },
  // 编辑我的消息（v1.647.0，ChatGPT 编辑消息重生成 同构）：半屏面板同款姿势（v1.211.0 editOpen
  // 家族），保存走 saveEditUser 改话并重答
  onEditUserMsg(m) {
    // Contract: editOpen: true, editId: m.id, editDraft: m.content
    this.setData({ editOpen: true, sheetClosing: false, sheetKind: "", editId: m.id, editDraft: m.content, editRole: "user", editTitle: "编辑我的消息", reactQuickOpen: false });
  },

  onEditInput(e) {
    this.setData({ editDraft: e.detail.value });
  },

  cancelEdit() {
    this.closeSheet("edit", { editOpen: false, editId: "", editDraft: "" });
  },

  saveEdit() {
    if (this.data.editRole === "user") {
      this.saveEditUser();
      return;
    }
    const id = this.data.editId;
    const draft = (this.data.editDraft || "").trim();
    if (!id || !draft || this.unloaded || this.data.streaming) {
      this.cancelEdit();
      return;
    }
    const m = this.messages.find((x) => x.id === id);
    if (!m || m.content === draft) {
      this.cancelEdit();
      return;
    }
    // 改稿窗口对位落账（v1.635.0，账本回同步同族第十钉·写账侧第三员）：半屏改稿面板开着
    // （打字分钟级窗口）另一实例（收起悬浮双实例栈 v1.512.0）可改账，裸存改后的 this.messages
    // 旧镜像整本覆写=窗口里另一实例的条目蒸发。定位取改前三元（此处 m 还没动，content 仍是
    // 旧文案），在当前账本原位补丁新文案+失效三件（语音 chip/译文随旧文字清）；账里找不到
    // （面板开着时被清空/被删）静默取消不落库——那条消息已经不在账里，不把改稿硬写回旧镜像
    const origin = { role: m.role, content: m.content, ts: m.ts };
    const fresh = store.loadHistory() || [];
    const hit = fresh.findIndex((x) => x && x.role === origin.role && x.content === origin.content && x.ts === origin.ts);
    if (hit < 0) {
      this.cancelEdit();
      return;
    }
    m.content = draft;
    m.voicePath = "";
    m.translated = "";
    const path = "renderList[" + this._renderIndex[id] + "].msg";
    const patch = {
      editOpen: false,
      editId: "",
      editDraft: "",
      [path + ".content"]: draft,
      ["renderList[" + this._renderIndex[id] + "].md"]: this.mdOf(m), // 编辑改稿 md 同步（v1.236.0）
      [path + ".voicePath"]: "",
      [path + ".translated"]: ""
    };
    if (m.variants && m.variantIndex != null && m.variants[m.variantIndex] != null) {
      m.variants[m.variantIndex] = draft;
      patch[path + ".variants"] = m.variants;
    }
    // 账本侧同补丁（fresh 条目与内存对象分离，loadHistory 每次重编 id 不能整对象替换——内存态
    // selected/failed 等页面字段会漏进账本，只补本口该动的字段）
    fresh[hit].content = draft;
    fresh[hit].voicePath = "";
    fresh[hit].translated = "";
    if (m.variants && m.variantIndex != null && m.variants[m.variantIndex] != null) {
      fresh[hit].variants = m.variants;
    }
    store.saveHistory(fresh);
    this.setData(patch);
  },

  // 删除她的回复（v1.212.0，SillyTavern Delete message 同构）：长按→删除，modal 二次确认
  // 后整条移出账本——上下文与导出 Markdown 都不再有这条；正在回放的语音先停再删，
  // 被引用的原话被删后引用块点击走「原话已不在账本」守卫不跳。退出/流式中静默放弃。
  delReply(m) {
    if (this.unloaded || this.data.streaming) return;
    wx.showModal({
      title: "删除这条回复",
      content: "删除后不再出现在聊天记录里，她的下一轮也看不到",
      confirmText: "删除",
      confirmColor: "#fa5151",
      success: (res) => {
        if (!res.confirm || this.unloaded || this.data.streaming) return;
        if ((this.data.playingVoice === m.id || this.data.pausedVoice === m.id) && this.audio) {
          this.audio.stop();
          this.setData({ playingVoice: "", pausedVoice: "", voiceProg: 0 });
        }
        const idx = this.messages.findIndex((x) => x.id === m.id);
        if (idx < 0) return;
        // 删除确认窗对位落账（v1.635.0，账本回同步同族第十钉·写账侧第三员）：确认弹窗开着
        // （用户分钟级窗口）另一实例（收起悬浮双实例栈 v1.512.0）可改账，裸存 splice 后的
        // this.messages 整本覆写=窗口里另一实例的条目蒸发。按改前三元在当前账本原位删除，
        // 其余条目原样保留；账里找不到（弹窗里被清空/被删）放弃本口落账——那条消息已不在
        // 账里，页面同删即与账本一致，不把旧镜像硬写回
        const doomed = { role: m.role, content: m.content, ts: m.ts };
        const fresh = store.loadHistory() || [];
        const hit = fresh.findIndex((x) => x && x.role === doomed.role && x.content === doomed.content && x.ts === doomed.ts);
        this.messages.splice(idx, 1);
        if (hit >= 0) {
          fresh.splice(hit, 1);
          store.saveHistory(fresh);
        }
        this.setMessages(this.messages); // 分页渲染下重装窗口（v1.210.0），时间条重算
        this.refreshPin(); // 置顶的那条被删：置顶条静默消失（v1.414.0 校验）
      }
    });
  },

  // ---- 多选（v1.226.0，微信长按→多选 同构）：选择态勾选+底部工具栏批量删除。
  // 个人自用裁剪只留「删除」（合并/逐条转发在单会话无意义）；selected 只挂内存不落库，
  // 模型上下文/导出/搜索全然不见；媒体文件不删（delReply 同构），由 onLoad 孤儿回收兜底
  enterMulti() {
    if (this.data.streaming || this.unloaded) return;
    this.setData({
      multiOpen: true,
      selCount: 0,
      allSel: false,
      plusOpen: false,
      stickerOpen: false,
      smileOpen: false,
      reactOpen: false,
      reactQuickOpen: false,
      editOpen: false,
    });
  },

  // 退出选择态：把窗口内勾选气泡归零（账本里的 selected 同步清，防重装窗口带出残留）
  exitMulti() {
    const patch = {};
    this.data.renderList.forEach((it, i) => {
      if (it.msg && it.msg.selected) patch["renderList[" + i + "].msg.selected"] = false;
    });
    this.messages.forEach((m) => { m.selected = false; });
    this.setData({ ...patch, multiOpen: false, selCount: 0 });
  },

  // 点选择圈或点气泡切换勾选（微信同款两处都能点），计数随动
  toggleSel(e) {
    if (!this.data.multiOpen) return;
    const id = e.currentTarget.dataset.id;
    const m = this.messages.find((x) => x.id === id);
    if (!m || m.role === "pat") return;
    if (!m.selected && this.data.selCount >= MULTI_MAX) {
      wx.showToast({ title: "最多支持选择100条消息", icon: "none" }); // v1.667.0 微信多选 100 条上限同款提示
      return;
    }
    wx.vibrateShort({ type: "light", fail() {} }); // 勾选切换触感（v1.231.0，微信多选同款）
    m.selected = !m.selected;
    // 全选字随真值走（v1.666.0）：逐条勾也可能恰好勾满整窗，「全选」要跟着换「取消全选」
    const all = this.messages.filter((x) => x.role !== "pat");
    const full = all.length > 0 && all.every((x) => x.selected);
    const path = "renderList[" + this._renderIndex[id] + "].msg";
    this.setData({ [path + ".selected"]: m.selected, selCount: this.data.selCount + (m.selected ? 1 : -1), allSel: full });
  },

  // 全选/取消全选（v1.666.0，微信多选「全选」同构）：一键勾满窗内可选消息，再点全满即整窗清。
  // 可选口径同 toggleSel——pat 拍一拍灰字不可选（旧账遗留行，长按/勾选全家族同守卫），撤回/
  // 失败行可勾（批量删除价值同 toggleSel 口径，multiMerge 自有 recalled/failed 过滤）；窗口=
  // 分页渲染的全部（v1.210.0），合并收藏也只有窗口可收，全选与收藏同窗。落法同 exitMulti 双清
  // 姿势：账本对象直接改（setData 不碰 JS 对象），renderList 行逐条 setData 落视图。
  // 100 条上限（v1.667.0，微信多选「最多支持选择100条消息」同构）：窗口装回超 100 时全选只
  // 勾窗口最新 100 条并 toast，allSel 保持 false（「全选」钮不换字，再点重试同款）
  selAll() {
    if (!this.data.multiOpen) return;
    const all = this.messages.filter((m) => m.role !== "pat");
    const full = all.length > 0 && all.every((m) => m.selected);
    let take = all;
    if (!full && all.length > MULTI_MAX) {
      take = all.slice(-MULTI_MAX); // 上限内取窗口最新 100 条
      wx.showToast({ title: "最多支持选择100条消息", icon: "none" });
    }
    take.forEach((m) => { m.selected = !full; });
    const patch = {};
    take.forEach((m) => {
      const i = this._renderIndex[m.id];
      if (i != null && this.data.renderList[i] && this.data.renderList[i].msg) patch["renderList[" + i + "].msg.selected"] = !full;
    });
    this.setData({ ...patch, selCount: full ? 0 : take.length, allSel: !full && take.length === all.length });
  },

  // 批量删除：红字二次确认（微信同款）后整批移出账本，重装窗口时间条重算
  multiDelete() {
    if (!this.data.multiOpen || !this.data.selCount) return;
    const n = this.data.selCount;
    wx.showModal({
      title: "删除所选消息",
      content: "删除 " + n + " 条消息？删除后不再出现在聊天记录里，她的下一轮也看不到",
      confirmText: "删除",
      confirmColor: "#fa5151",
      success: (res) => {
        if (!res.confirm || this.unloaded || this.data.streaming) return;
        // 正在回放的那条语音恰好被删才先停（delReply 同款守卫，不动别的回放）
        const dead = this.messages.find((m) => m.selected && m.voicePath && (m.id === this.data.playingVoice || m.id === this.data.pausedVoice));
        if (this.audio && dead) {
          this.audio.stop();
          this.setData({ playingVoice: "", pausedVoice: "", voiceProg: 0 });
        }
        // 批删确认窗对位落账（v1.635.0，同 delReply 口）：确认弹窗开着（用户分钟级窗口）
        // 另一实例（收起悬浮双实例栈 v1.512.0）可改账，裸存 filter 后的 this.messages 整本
        // 覆写=窗口里另一实例的条目蒸发。勾选条目按改前三元在当前账本逐条原位删除，其余条目
        // 原样保留；账里一条都没找到（弹窗里被清空/全被删）不落账——不把旧镜像硬写回
        const doomed = this.messages
          .filter((m) => m.selected)
          .map((m) => ({ role: m.role, content: m.content, ts: m.ts }));
        this.messages = this.messages.filter((m) => !m.selected);
        if (doomed.length) {
          const fresh = store.loadHistory() || [];
          const kept = fresh.filter((x) => !x || !doomed.some((d) => x.role === d.role && x.content === d.content && x.ts === d.ts));
          if (kept.length !== fresh.length) store.saveHistory(kept);
        }
        this.setData({ multiOpen: false, selCount: 0 });
        this.setMessages(this.messages); // 分页渲染下重装窗口（v1.210.0），时间条重算
        this.refreshPin(); // 置顶的那条被批量删：置顶条静默消失（v1.414.0 校验）
        wx.showToast({ title: "已删除 " + n + " 条", icon: "none" });
      }
    });
  },

  // 多选→合并收藏（v1.451.0，微信多选「合并转发」同构收窄）：微信多选后可把勾选条目
  // 合并转成一张「[聊天记录]」卡发往别处；项目内没有第二个会话可转，落点收窄成收藏夹——
  // 勾选条目按时间序合成一条聊天记录卡，收藏夹里点开浮层逐条回看。撤回灰字不进卡
  // （同单项收藏口径，灰字没有收藏价值）；失败重试气泡也不进卡（v1.565.0）——「点我重试」
  // 是临时界面态不是她的话，长按侧对 failed 直接早退（onAiMsgLongPress 同守卫），冻进
  // 永久收藏卡等于把重试按钮存档；全选皆失败时 picked 空，走既有「暂无可收藏内容」toast 兜底；
  // 图片逐张拷进 /aigf_fav（聊天图挂在 /aigf_chat 下，
  // 清账本 cleanDir 会删，收藏图得独立存活），拷不下来的那张留占位不让整卡空手而归。
  multiMerge() {
    if (!this.data.multiOpen || !this.data.selCount) return;
    const picked = this.messages
      .filter((m) => m.selected && !m.recalled && !m.failed && m.role !== "pat")
      .sort((a, b) => a.ts - b.ts);
    if (!picked.length) { wx.showToast({ title: "所选消息暂无可收藏内容", icon: "none" }); return; }
    const items = [];
    const jobs = []; // 媒体拷贝任务 {src, it, field}：图 v1.451.0 原链，语音/视频 v1.558.0 补收本体（拷不下来浮层少一条，收藏照落）；歌 v1.561.0 纯结构挂 it.song 不占拷贝位
    picked.forEach((m) => {
      const it = { role: m.role, text: recordTextOf(m), imgPath: "", ts: m.ts };
      if (m.imgPath) jobs.push({ src: m.imgPath, it, field: "imgPath" });
      else if (m.voicePath) { it.voiceSec = m.voiceSec || 1; jobs.push({ src: m.voicePath, it, field: "voicePath" }); }
      else if (m.videoPath) jobs.push({ src: m.videoPath, it, field: "videoPath" });
      else if (m.song) it.song = { title: m.song.title, artist: m.song.artist }; // 歌卡纯结构落卡（v1.561.0，同单条收藏 v1.456.0 口径），无文件不用拷贝
      items.push(it);
    });
    const DIR = files.root() + "/aigf_fav";
    const fsm = files.manager();
    fsm.mkdir({
      dirPath: DIR,
      recursive: true,
      complete: () => {
        let left = jobs.length;
        const finish = () => {
          const favs = store.loadFavorites();
          favs.push({
            content: "[聊天记录] 共" + items.length + "条消息",
            imgPath: "",
            imageMime: "",
            role: "user",
            ts: items[0].ts,
            savedAt: Date.now(),
            merged: items
          });
          store.saveFavorites(favs);
          this.exitMulti();
          wx.showToast({ title: "已收藏", icon: "success" });
        };
        if (!left) { finish(); return; }
        jobs.forEach((job, i) => {
          const ext = job.src.toLowerCase().match(/\.([a-z0-9]+)(?:\?|$)/);
          const dest = DIR + "/f" + Date.now() + "-" + i + "." + (ext && ext[1] === "jpeg" ? "jpg" : (ext ? ext[1] : "jpg"));
          fsm.copyFile({
            srcPath: job.src,
            destPath: dest,
            success: () => { job.it[job.field] = dest; if (!--left) finish(); },
            fail: () => { if (!--left) finish(); }
          });
        });
      }
    });
  },

  // 收藏（v1.189.0，微信长按→收藏同构）：消息副本进收藏夹，独立于账本——
  // 清空聊天记录不清收藏（留存的贴心话不该跟着清场），撤回灰字没有收藏价值。
  // 照片收藏把图拷进 /aigf_fav（聊天图挂在 /aigf_chat 下，清账本 cleanDir 会删），
  // 收藏夹因此自带原图，不随聊天文件生死；纯文字消息直接收藏。
  // 语音收藏（v1.452.0，微信长按语音→收藏同构）：音同样拷进 /aigf_fav——此前她的语音
  // 收藏只剩转写字、我的语音连收藏入口都没有；想反复听的那句话得把声音留住。
  // 视频收藏（v1.453.0，微信长按视频→收藏同构）：视频拷进 /aigf_fav——收藏夹里视频
  // 同样断形：只剩 [视频] 占位字，画面没处看。媒体分支序 video→file→voice→img。
  // 文件收藏（v1.454.0，微信长按文件→收藏同构）：file {name,kind,sizeKB,path} 落收藏
  // 记录——我发的文件本体在 /aigf_file，拷进 /aigf_fav 收藏夹里能再发；她发的卡只是
  // 展示（v1.409.0 同构收窄，无本体），收藏只落名字角标，path 空收藏夹不出再发。
  favoriteMsg(m) {
    if (m.recalled) return;
    // sticker 标志随收藏落账（v1.572.0，微信收藏表情→转发到聊天同构）：收藏表情再发一次
    // 得认出是表情走表情语义（consumeFavResend），不然再发落成普通照片——照片墙混入、长按
    // 出保存图片/提取文字、朗读念「[表情]」占位、搜索「表情」又命中（v1.567/568 家族收窄
    // 全被旁路）。旧收藏无此字段，增量不补旧口径
    const fav = { content: m.content || "", imgPath: "", imageMime: m.imageMime || "", sticker: !!m.sticker, videoPath: "", voicePath: "", voiceSec: 0, file: null, link: null, contact: null, location: null, song: null, role: m.role, ts: m.ts, savedAt: Date.now() };
    const done = () => {
      const favs = store.loadFavorites();
      favs.push(fav);
      store.saveFavorites(favs);
      wx.showToast({ title: "已收藏", icon: "success" });
    };
    if (m.videoPath) {
      // 视频分支（v1.453.0）：拷不下来仍收藏占位字，不让收藏空手而归（同图/语音口径）
      const fsm = files.manager();
      const DIR = files.root() + "/aigf_fav";
      const dest = DIR + "/f" + Date.now() + ".mp4";
      fsm.mkdir({
        dirPath: DIR,
        recursive: true,
        complete: () => fsm.copyFile({
          srcPath: m.videoPath,
          destPath: dest,
          success: () => { fav.videoPath = dest; done(); },
          fail: done
        })
      });
      return;
    }
    if (m.file) {
      // 文件分支（v1.454.0）：本体在的（我发的）拷进 /aigf_fav，后缀从名字取（⊕ 同款正则）；
      // 拷不下来仍收藏名字卡，不让收藏空手而归
      fav.file = { name: m.file.name, kind: m.file.kind, sizeKB: m.file.sizeKB, path: "" };
      if (!m.file.path) { done(); return; }
      const fsm = files.manager();
      const DIR = files.root() + "/aigf_fav";
      const ext = /\.([a-z0-9]+)$/i.exec(m.file.name);
      const dest = DIR + "/f" + Date.now() + (ext ? "." + ext[1].toLowerCase() : "");
      fsm.mkdir({
        dirPath: DIR,
        recursive: true,
        complete: () => fsm.copyFile({
          srcPath: m.file.path,
          destPath: dest,
          success: () => { fav.file.path = dest; done(); },
          fail: done
        })
      });
      return;
    }
    if (m.voicePath) {
      // 语音分支（v1.452.0）：voiceSec 同 messageComposer.voice 口径（>=1 整秒），
      // 拷不下来仍收藏转写字，不让收藏空手而归（同图口径）
      fav.voiceSec = m.voiceSec || 1;
      const fsm = files.manager();
      const DIR = files.root() + "/aigf_fav";
      const dest = DIR + "/f" + Date.now() + ".mp3";
      fsm.mkdir({
        dirPath: DIR,
        recursive: true,
        complete: () => fsm.copyFile({
          srcPath: m.voicePath,
          destPath: dest,
          success: () => { fav.voicePath = dest; done(); },
          fail: done
        })
      });
      return;
    }
    if (m.link) {
      // 链接分支（v1.455.0，微信长按链接→收藏同构）：link {title,from} 纯结构落收藏记录，
      // 无本体可拷（v1.416.0 链接卡本就无 url，个人小程序不能跳外链），content 保留
      // 「[链接] 标题」给搜索/置顶，收藏夹渲染走链接条
      fav.link = { title: m.link.title, from: m.link.from };
      done();
      return;
    }
    if (m.contact) {
      // 名片分支（v1.456.0，微信长按名片→收藏同构）：contact {name,role,line} 纯结构落收藏
      // 记录（v1.326.0 名片卡本就是展示卡），content 保留「[名片] 名字」给搜索/置顶
      fav.contact = { name: m.contact.name, role: m.contact.role, line: m.contact.line };
      done();
      return;
    }
    if (m.location) {
      // 位置分支（v1.456.0，微信长按位置→收藏同构）：location {name,address} 纯结构落收藏
      // 记录（v1.322.0 位置卡纯展示无地图能力，收藏同款口径），content 保留给搜索/置顶
      fav.location = { name: m.location.name, address: m.location.address };
      done();
      return;
    }
    if (m.song) {
      // 歌曲分支（v1.456.0，微信长按音乐卡→收藏同构）：song {title,artist} 纯结构落收藏
      // 记录（v1.270.0 歌卡纯展示），content 保留「[歌曲] 标题」给搜索/置顶
      fav.song = { title: m.song.title, artist: m.song.artist };
      done();
      return;
    }
    if (!m.imgPath) {
      done();
      return;
    }
    const fsm = files.manager();
    const DIR = files.root() + "/aigf_fav";
    const ext = m.imageMime && m.imageMime.indexOf("image/") === 0 ? m.imageMime.slice(6).replace("jpeg", "jpg") : "jpg";
    const dest = DIR + "/f" + Date.now() + "." + ext;
    fsm.mkdir({
      dirPath: DIR,
      recursive: true,
      complete: () => fsm.copyFile({
        srcPath: m.imgPath,
        destPath: dest,
        success: () => { fav.imgPath = dest; done(); },
        fail: done // 图没拷成也收藏文字部分，不让收藏空手而归
      })
    });
  },

  // 撤回（微信同款）：气泡原地变成灰字「你撤回了一条消息」留在账本里——模型照常
  // 看到撤回记录（微信里对方也看得见灰字），不挖洞不重排，后续轮次语义连续。
  // v1.198.0 起文字非空时原文另存 editBack（仅供点灰字重新编辑，模型/导出看到的仍是灰字），
  // 撤回时刻记 recalledAt 供 5 分钟编辑窗口判。
  recallMsg(m) {
    if (m.recalled || Date.now() - m.ts >= 2 * 60 * 1000) return;
    // 撤回即收（v1.556.0，微信撤回正在播的语音条声音立停 同构）：v1.555.0 把撤回接进语音条
    // 长按菜单后撤回成了语音条真实可达路径，此前 recallMsg 无音频收链——播放中撤回声音照响、
    // 暂停态残留。删除守卫（v1.554.0 已收暂停态）同款三行：命中播放/暂停即 stop+三态清零
    if ((this.data.playingVoice === m.id || this.data.pausedVoice === m.id) && this.audio) {
      this.audio.stop();
      this.setData({ playingVoice: "", pausedVoice: "", voiceProg: 0 });
    }
    const origin = { role: m.role, content: m.content, ts: m.ts }; // 改前三元（撤回对位身份，v1.636.0）——下面 content 本身要改写成灰字
    const editBack = m.videoPath || m.voicePath ? "" : m.content || ""; // 视频/语音撤回无字可恢复（占位与录音非文字话，同纯图）
    m.content = "你撤回了一条消息";
    m.recalled = true;
    m.recalledAt = Date.now();
    if (editBack) m.editBack = editBack;
    m.imgPath = "";
    m.videoPath = ""; // 撤回即成孤儿，下次 onLoad 的 VIDEO_DIR 孤儿清理由此回收文件
    m.voicePath = ""; // 语音同理（v1.206.0）：撤回即成孤儿，下次 onLoad 的 VOICE_DIR 孤儿清理由此回收
    m.quote = "";
    if (store.loadPin() === m.ts) { store.savePin(0); this.setData({ pinId: "", pinPreview: "" }); } // 置顶的撤回：置顶跟着撤（v1.414.0，撤回即孤儿同构）
    const path = "renderList[" + this._renderIndex[m.id] + "].msg";
    this.setData({
      [path + ".content"]: m.content,
      [path + ".recalled"]: true,
      [path + ".imgPath"]: "",
      [path + ".videoPath"]: "",
      [path + ".voicePath"]: "",
      [path + ".quote"]: "",
      ...(editBack ? { [path + ".editBack"]: editBack } : {})
    });
    // 撤回对位落账（v1.636.0，账本回同步同族第十一钉·写账侧第四员）：撤回把 content 本身改写
    // 成灰字（imgPath/videoPath/voicePath/quote 一并清、editBack 另挂），整对象替换会把内存态
    // 漏进账本（fresh 条目与内存对象分离，v1.635 口径）——按改前三元在当前账本原位补丁撤回字段
    // 组，其余条目原样保留；账里找不到（停留窗口里被清空/被删）放弃本口落账，不把旧镜像硬写
    // 回（灰字仍挂页面，回页重装按账本走）
    const fresh = store.loadHistory() || [];
    const hit = fresh.findIndex((x) => x && x.role === origin.role && x.content === origin.content && x.ts === origin.ts);
    if (hit >= 0) {
      fresh[hit].content = m.content;
      fresh[hit].recalled = true;
      fresh[hit].recalledAt = m.recalledAt;
      fresh[hit].imgPath = "";
      fresh[hit].videoPath = "";
      fresh[hit].voicePath = "";
      fresh[hit].quote = "";
      if (editBack) fresh[hit].editBack = editBack;
      store.saveHistory(fresh);
    }
    wx.showToast({ title: "已撤回", icon: "none" });
  },

  // 重新编辑（v1.198.0，微信撤回灰字→重新编辑同构）：点撤回气泡的蓝字（或灰字本身），
  // 原文填回输入栏。撤回后 5 分钟内有效（微信同款窗口），过期点了静默不填；
  // 纯图撤回无文字可恢复，没有 editBack 也就没有蓝字。可反复点（幂等覆盖输入栏）。
  onRecallEdit(e) {
    const id = e.currentTarget.dataset.id;
    const m = this.messages.find((x) => x.id === id);
    if (!m || !m.recalled || !m.editBack) return;
    if (Date.now() - (m.recalledAt || 0) > 5 * 60 * 1000) return;
    this.setData({ inputText: m.editBack });
    this.setData({ hasInput: !!m.editBack });
    this.syncInputTall(m.editBack); // 回填长文同刷全屏钮（v1.545.0）
    this._inputText = m.editBack; // 回填同步镜像（v1.235.1）
    store.saveDraft(m.editBack); // 撤回编辑填回输入栏同步入草稿账（v1.229.0）
  },

  // 引用回复（微信长按→引用，v1.186.0）：摘录挂起在输入栏上方，他下一条文字消息带上
  // 引用块，sysExtra 告诉她在回应哪句——他说「这句说得对」时她有锚可对。
  // 引用挂起（v1.186.0，微信长按→引用同款）：摘录截 40 字挂在输入栏上方，发送时进气泡与上下文。
  // v1.193.0 起她的消息（who=her，默认）与自己的消息（who=self）都可引用——模型侧文案区分来源。
  setQuote(m, who) {
    const q = (m.content || "").length > 40 ? m.content.slice(0, 40) + "…" : m.content || "";
    this._quotePending = q;
    this._quoteWho = who || "her";
    this._quotePendingId = m.id; // 原消息 id（v1.208.0）：随引用落库，点引用块跳回原文
    this._quotePendingImg = m.imgPath || ""; // 图片引用缩略图（v1.651.0）：纯图无字摘图，图+配文摘字带图
    this.setData({ quote: q, quoteImg: this._quotePendingImg });
  },

  onQuoteCancel() {
    this._quotePending = "";
    this._quoteWho = "";
    this._quotePendingId = "";
    this._quotePendingImg = "";
    this.setData({ quote: "", quoteImg: "" });
  },

  // 点引用块跳原文（v1.208.0，微信同构）：滚到被引用那条消息并短暂高亮。
  // quoteId v1.208.0 起才落库，旧消息的引用块无 id 点击不跳；原话撤回成灰字也在账本，照样可跳
  onQuoteJump(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || this.data.streaming || this.unloaded) return;
    const idx = this.messages.findIndex((x) => x.id === id);
    if (idx < 0) return;
    this.setData({ follow: false, scrollInto: this.revealIndex(idx) || id }); // 窗口外先扩窗（v1.210.0）
    this.flashMessage(id);
  },

  // 点引用缩略图开原图（v1.651.0，微信点引用图看原图 同构）：复用 onPreviewImg 全段连滑，
  // 引用的 path 本就是账内聊天图；多选态 chip 点按=勾选语义不抢（同气泡图多选分流）
  onPreviewQuoteImg(e) {
    if (this.data.multiOpen) return;
    this.onPreviewImg(e);
  },

  // 挂起条缩略图挂掉（v1.651.0）：文件秒级被清的罕见口，灰字「图片」兜底不开裂图
  onQuoteThumbErr() {
    this._quotePendingImg = "";
    if (!this.data.quote) this._quotePending = "图片";
    this.setData({ quoteImg: "", quote: this.data.quote || "图片" });
  },

  // 气泡引用缩略图挂掉（v1.651.0，原图被清空间/删消息后）：按 id 记进页面对象降灰字，
  // 不改消息体——对位门浅比较 quote/quote 系字段，内存改消息体会被判定漂移反复装回
  onQuoteImgErr(e) {
    const id = e.currentTarget.dataset.id;
    if (!id || this.data.quoteImgFail[id]) return;
    const patch = {};
    patch["quoteImgFail." + id] = true;
    this.setData(patch);
  },

  // 定位高亮（v1.208.0）：气泡外圈闪一下品牌浅光 1.2s 自退，滚过去了一眼能看到是哪条
  flashMessage(id) {
    if (this._flashTimer) clearTimeout(this._flashTimer);
    this.setData({ flashId: id });
    this._flashTimer = setTimeout(() => {
      this._flashTimer = null;
      if (!this.unloaded) this.setData({ flashId: "" });
    }, 1200);
  },

  // 重新生成她的最后一条回复（chatgpt-web regenerate 同构，v1.185.0）：去掉这条回复，
  // 让她就同一轮再答一次，不重发他的问题。上一轮的承诺/记忆等结算已发生，不回滚。
  // 变体库（v1.195.0，SillyTavern swipe 同构）：重答前把当前答案收进待挂变体库（按当前
  // 选中的版本截断——看着旧版重答，其后的版本视为不要了），新答案回来追加并选中，旧版本可切回。
  regenerateReply(m) {
    if (this.data.streaming || !this.checkApiKey()) return;
    const last = this.messages[this.messages.length - 1];
    if (!last || last.id !== m.id) return;
    const next = chatSession.prepareRegeneration(this.messages, m);
    if (!next) return;
    this._variantsPending = next.variantsPending;
    // v1.641.0 账本回同步同族（窗前旧镜像截断覆写收编）：摘原回复前先读当下账本，
    // role/content/ts 三元（v1.633 对位口径，账本无稳定 id）倒序定位（页尾这条=最近一次
    // 同文，同 alignLedgerSave 扫描方向）原位摘除——页面开着时另一实例落的账保留在摘除位
    // 之后，不再被窗前镜像 slice(0,-1) 整本覆写冲掉；找不到（原回复已被别家撤回/账已清）
    // 放弃本口落账（v1.636 找不到不硬写口径），新回复由落定对位接账本末尾。requestAi 仍传
    // 窗前镜像历史：变体 turnId/落定锚依赖镜像序，单实例语义不变
    const fresh = store.loadHistory() || [];
    let hit = -1;
    for (let i = fresh.length - 1; i >= 0; i -= 1) {
      const x = fresh[i];
      if (x && x.role === "ai" && x.content === m.content && x.ts === m.ts) { hit = i; break; }
    }
    if (hit >= 0) store.saveHistory(fresh.slice(0, hit).concat(fresh.slice(hit + 1)));
    this.requestAi(next.history);
  },

  // 继续生成（v1.239.0，SillyTavern/ChatGPT-Web Continue 同构）：她最后一条回复像被截断时
  // 长按出「继续」——原文保留做前缀，requestAi 内部补临时「继续」user 消息（不入账本）+
  // sysExtra 续写指令，流式续写逐帧接到原气泡（base + 续写全文），完成后合并落库。
  // 失败/取消保留原文+已出部分不落失败气泡（原文永远在）；承诺账本只吃纯续写文本；
  // 续写不触发语音（不另起一轮）；回看历史时不重复计浮条（同一轮的延续）。
  continueReply(m) {
    if (this.data.streaming || !this.checkApiKey()) return;
    const last = this.messages[this.messages.length - 1];
    if (!last || last.id !== m.id || !m.content) return;
    const next = chatSession.prepareContinuation(this.messages, m);
    if (!next) return;
    this._continuePending = next.pending;
    this.requestAi(next.history, next.note);
  },

  // 切换回复变体（SillyTavern swipe 同构）：气泡下缘 ‹ n/m › 前后翻她同一轮的多个答案，
  // 切中的变体替换气泡内容并随账本落库——发给模型的上下文天然跟随当前版本
  onVariantSwipe(e) {
    const m = this.messages.find((x) => x.id === e.currentTarget.dataset.id);
    if (!m || !m.variants || m.variants.length < 2 || this.data.streaming) return;
    const idx = m.variantIndex + Number(e.currentTarget.dataset.dir);
    if (idx < 0 || idx >= m.variants.length) return;
    const origin = { role: m.role, content: m.content, ts: m.ts }; // 切换前三元（变体对位身份，v1.636.0）——content 即将替换成新变体
    m.variantIndex = idx;
    m.content = m.variants[idx];
    // 变体切换对位落账（v1.636.0，同撤回口径 sync.recall-align）：切中的变体替换 content——
    // 按切换前三元在当前账本原位补丁 content+variantIndex，其余条目原样保留；账里找不到放弃
    // 本口落账（气泡已切，回页重装按账本走）
    const fresh = store.loadHistory() || [];
    const hit = fresh.findIndex((x) => x && x.role === origin.role && x.content === origin.content && x.ts === origin.ts);
    if (hit >= 0) {
      fresh[hit].content = m.content;
      fresh[hit].variantIndex = idx;
      store.saveHistory(fresh);
    }
    const path = "renderList[" + this._renderIndex[m.id] + "].msg";
    this.setData({ [path + ".content"]: m.content, ["renderList[" + this._renderIndex[m.id] + "].md"]: this.mdOf(m), [path + ".variantIndex"]: idx });
  },

  // 图片加载失败（v1.201.0 清理空间配套）：账本图被清理/文件丢失时气泡灰块占位（微信清理后同款）。
  // imgFail 只存内存不落库（translated 同模式），重进页面加载失败会重新报错再次占位
  onImgErr(e) {
    const id = e.currentTarget.dataset.id;
    if (id === undefined || this._renderIndex[id] === undefined) return;
    this.setData({ ["renderList[" + this._renderIndex[id] + "].msg.imgFail"]: true });
  },
});
