// 查找聊天内容（v1.188.0，微信聊天信息→查找聊天记录同构）：搜自己的账本原文。
// 引擎直接复用 historySearch.searchHistory（她翻聊天记录的同一套抽词/AND→OR 放宽），
// 用户侧传大 limit 全量出结果；点结果原路跳回聊天页滚到那条消息（storage 单条交接）。
// v1.197.0 起加分类 tab（微信搜索页「全部/图片」同构）：点「图片」免关键词直接出照片墙。
// v1.200.0 补「日期」分类（微信搜索页 全部/图片/日期 三分类齐）：列出有消息的日子，点某天跳回那天第一条。
// v1.446.0 补「语音」分类（微信查找聊天内容语音 tab 同构）：账本里她念的 TTS 和我发的录音
// 想再听只能滚回原位，语音条此刻才有处翻——列表行内直接可播（点行跳回原消息）。
// v1.447.0 补「链接」「文件」分类（微信搜索页链接/文件 tab 同构）：她转的文章卡和发来的
// 文件卡点开只有浮层，翻旧卡同样只能滚——列表出标题/名字，点行跳回原消息再点开看。
// v1.448.0 日期分类下钻（微信点日子先看当天列表再跳同款）：此前点某天直接跳到那天第一条，
// 当天几十条想看中间还得自己滚——下钻列出当天全部消息一行摘要，点行跳回那条。
// v1.449.0 照片墙大图预览（微信图片分类点图全屏同款）：点图 wx.previewImage 左右滑全屏看
//（聊天页/心动相册同链），缩略图太小看不清字与细节；点图下署名行跳回原消息保留。
const store = require("../../utils/store");
const config = require("../../utils/config");
const hs = require("../../utils/historySearch");
const exporter = require("../../utils/exporter");
const { dayKey, dayLabel, firstLink } = require("../../utils/timeGroup");
const searchSession = require("../../application/searchSession");
const handoffs = require("../../application/handoffs");

Page({
  data: {
    tab: "all", // all=全部（文字搜索） img=图片（照片墙） date=日期（日子列表） voice=语音（语音列表） link=链接（文章卡列表） file=文件（文件卡列表） music=音乐（歌曲卡列表） location=位置（位置卡列表） sticker=表情（表情墙，v1.673.0）
    imgFilter: "all", // 照片墙时间筛选（v1.671.0，微信搜索图片分类 今天/本周/本月/全部 同构）：切 tab 重置
    videoFilter: "all", // 视频墙时间筛选（v1.671.0 同款）：切 tab 重置
    keyword: "",
    results: [],
    searched: false,
    photos: [],
    stickers: [], // 表情墙（v1.673.0，微信搜索表情分类同构）：sticker 消息倒序，点图全屏预览
    dates: [],
    voices: [],
    links: [],
    files: [],
    songs: [],
    locations: [],
    cardKw: "", // 卡片分类次级搜索词（v1.672.0，微信链接/文件/音乐/位置分类顶部搜索框同构）
    videos: [],
    dayMsgs: [],
    dayLabelOpen: "",
    playingVoice: "",
    hist: []
  },

  audio: null, // 语音 tab 播放器单例（InnerAudioContext 惰性建，离开语音 tab 销毁）

  onLoad(options) {
    this.setData({ hist: searchSession.loadHistory() });
    // 带分类跳入（v1.553.0，微信 聊天信息→图片、视频与文件 同构）：聊天信息浮层直达，
    // tab 参数直开对应分类（白名单内才生效，未知值走默认「全部」）；复用 onTabTap 同款
    // 收集逻辑，与手点 tab 完全同链
    if (options && options.tab && ["img", "video", "date", "voice", "link", "file", "music", "location", "sticker"].indexOf(options.tab) >= 0) {
      this.onTabTap({ currentTarget: { dataset: { tab: options.tab } } });
    }
    // 带词跳入（v1.263.0，微信长按→搜一搜 同构）：带 q 参数进页直接查一发（微信搜一搜
    // 同款直出结果），并按确认搜索同款入历史
    if (options && options.q) {
      const word = decodeURIComponent(options.q).trim();
      if (word) {
        this.setData({ keyword: word });
        this.runSearch(word);
        this.pushHist(word);
      }
    }
  },

  // 键盘搜索键确认才记历史（v1.222.0，微信搜索历史同构）：逐键不记防中间态入账
  onConfirm(e) {
    this.pushHist(e.detail.value);
  },

  onInput(e) {
    const q = e.detail.value;
    this.setData({ keyword: q });
    this.runSearch(q);
  },

  // 搜索历史（v1.222.0，微信搜索历史同构）：确认搜索或点中结果才记，去重前插
  // 上限 10 留最新，storage 持久化重进还在；空词不记
  pushHist(q) {
    const word = String(q).trim();
    if (!word) return;
    const cut = searchSession.remember(word);
    this.setData({ hist: cut });
  },

  // 点历史词直接按该词再搜一次（词已在历史里，不重复记）
  onHistTap(e) {
    const q = e.currentTarget.dataset.q;
    this.setData({ keyword: q });
    this.runSearch(q);
  },

  // 清空历史：modal 二次确认（微信同款），清 storage 清视图
  onHistClear() {
    wx.showModal({
      title: "清空搜索历史",
      content: "确定清空全部搜索历史？",
      success: (r) => {
        if (!r.confirm) return;
        searchSession.clearHistory();
        this.setData({ hist: [] });
      }
    });
  },

  // 长按历史词单删（v1.674.0，微信搜索历史长按删除同构）：确认后只摘该词，
  // 其余原序保留——整区清空仍是 onHistClear 那条路，两条删法各管各的口
  onHistLongPress(e) {
    const word = e.currentTarget.dataset.q;
    if (!word) return;
    wx.showModal({
      title: "删除搜索记录",
      content: `删除「${word}」这条搜索记录？`,
      confirmText: "删除",
      success: (r) => {
        if (!r.confirm) return;
        this.setData({ hist: searchSession.removeHistory(word) });
      }
    });
  },

  // 微信搜索分类同构：tab 切换，点「图片」收照片墙、点「视频」收视频墙、点「日期」收日子列表、
  // 点「语音」收语音列表、点「链接/文件」收卡片列表（均无需关键词）。离开语音 tab 停掉播放
  onTabTap(e) {
    const tab = e.currentTarget.dataset.tab;
    if (tab === this.data.tab) return;
    if (this.data.tab === "voice") this.stopVoice();
    this.setData({ tab, imgFilter: "all", videoFilter: "all", cardKw: "", dayMsgs: [], dayLabelOpen: "" }); // 下钻态/时间筛选/次级搜索词只属于各自 tab，切走即清重置
    if (tab === "img") this.collectPhotos();
    if (tab === "video") this.collectVideos();
    if (tab === "date") this.collectDates();
    if (tab === "voice") this.collectVoices();
    if (tab === "link") this.collectLinks();
    if (tab === "file") this.collectFiles();
    if (tab === "music") this.collectSongs();
    if (tab === "location") this.collectLocations();
    if (tab === "sticker") this.collectStickers();
  },

  // 卡片分类次级搜索（v1.672.0，微信链接/文件/音乐/位置分类顶部搜索框同构）：输入即按
  // 名字字段过滤当前 tab 卡片列表（词取 trim 后不区分大小写），换词重收当墙；筛选只管
  // 视图不落库，切 tab 重置（同 imgFilter/videoFilter 家族清法）
  onCardKwInput(e) {
    this.setData({ cardKw: e.detail.value });
    const tab = this.data.tab;
    if (tab === "link") this.collectLinks();
    if (tab === "file") this.collectFiles();
    if (tab === "music") this.collectSongs();
    if (tab === "location") this.collectLocations();
  },

  // 照片墙：账本里所有带图消息倒序（最新在前）。表情包不算图片（sticker 标志排除），
  // 撤回消息 imgPath 已清空，天然不出现；照片收藏的副本在 /aigf_fav，不进聊天账本。
  // 微信同款时间筛选（v1.671.0，微信搜索图片/视频分类顶部「今天/本周/本月/全部」同构）：
  // 窗口起点取自然日/本周一/本月一号零点，all 不筛；只管墙不落库，切 tab 重置全部
  wallCutoff(k) {
    if (k === "all") return 0;
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    if (k === "day") return d.getTime();
    if (k === "week") d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // 周一为本周起点
    else if (k === "month") d.setDate(1);
    return d.getTime();
  },

  // 照片墙：账本里所有带图消息倒序（最新在前）。表情包不算图片（sticker 标志排除，
  // map 必须透传 sticker——v1.197 起 map 漏带、!p.sticker 恒真，表情包一直混墙，本次修），
  // 撤回消息 imgPath 已清空，天然不出现；照片收藏的副本在 /aigf_fav，不进聊天账本。
  collectPhotos() {
    const history = store.loadHistory();
    const cutoff = this.wallCutoff(this.data.imgFilter);
    const photos = history
      .map((m, index) => ({
        index,
        imgPath: m.imgPath || "",
        sticker: m.sticker || false,
        ts: m.ts || 0,
        who: m.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
        when: exporter.fmtTime(m.ts)
      }))
      .filter((p) => p.imgPath && !p.sticker && p.ts >= cutoff)
      .reverse();
    this.setData({ photos });
  },

  // 时间筛选条点按（v1.671.0）：换窗口即重收，墙与筛选态都只挂内存
  onImgFilterTap(e) {
    this.setData({ imgFilter: e.currentTarget.dataset.k });
    this.collectPhotos();
  },

  onVideoFilterTap(e) {
    this.setData({ videoFilter: e.currentTarget.dataset.k });
    this.collectVideos();
  },

  // 表情墙（v1.673.0，微信搜索页表情分类同构）：账本里所有表情消息倒序（sticker 标志
  // 排他与图片墙互斥——v1.671.0 修复把 sticker 排除出照片墙后表情必须有家，否则搜索页
  // 不可达；撤回 imgPath 已清空天然不出现）。配文表情墙格同微信只显图不显字；微信表情
  // 分类顶部无时间筛选条，纯墙同构
  collectStickers() {
    const history = store.loadHistory();
    const stickers = history
      .map((m, index) => ({
        index,
        imgPath: m.imgPath || "",
        sticker: m.sticker || false,
        who: m.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
        when: exporter.fmtTime(m.ts)
      }))
      .filter((s) => s.imgPath && s.sticker)
      .reverse();
    this.setData({ stickers });
  },

  // 点表情墙的图全屏预览（照片墙 onPhotoTap 同款现代 viewer）：urls 收表情墙全部图
  onStickerTap(e) {
    const index = Number(e.currentTarget.dataset.index) || 0;
    const list = this.data.stickers.map((s) => s.imgPath);
    wx.previewMedia({ urls: list.map((u) => ({ url: u })), current: index });
  },

  onStickerMetaTap(e) {
    this.jumpBack(e.currentTarget.dataset.index);
  },

  // 视频墙（v1.468.0，微信搜索页视频 tab 同构）：账本里所有带视频消息倒序（她拍给我看的、
  // 我发的视频都在，撤回 videoPath 已清空天然不出现）。点格 wx.previewMedia 全屏播
  //（type:"video"，微信视频分类点开即播同款，比照片墙多带 type），点署名行跳回原消息
  collectVideos() {
    const history = store.loadHistory();
    const cutoff = this.wallCutoff(this.data.videoFilter);
    const videos = history
      .map((m, index) => ({
        index,
        videoPath: m.videoPath || "",
        ts: m.ts || 0,
        who: m.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
        when: exporter.fmtTime(m.ts)
      }))
      .filter((v) => v.videoPath && v.ts >= cutoff)
      .reverse();
    this.setData({ videos });
  },

  // 点视频全屏预览：previewMedia 收全部视频连贯左右滑（sources type:"video"），current 指当前条
  onVideoTap(e) {
    const index = e.currentTarget.dataset.index;
    wx.previewMedia({
      sources: this.data.videos.map((v) => ({ url: v.videoPath, type: "video" })),
      current: index
    });
  },

  // 点署名行走 jumpBack 跳回原消息（照片墙 onPhotoMetaTap 同款互不串扰）
  onVideoMetaTap(e) {
    this.jumpBack(e.currentTarget.dataset.index);
  },

  // 点结果/点图/点日子共用的跳转通道：把目标消息的历史下标交给聊天页（onShow 消费），原路返回
  jumpBack(index) {
    // 身份快照（v1.632.0）：键挂箱延迟引爆窗口里账本可变动，消费端按快照对位不盲跳
    searchSession.putJump(index, store.loadHistory()[index]);
    handoffs.backToChat(); // 栈深自适应（v1.603.0）：delta-2 硬编码在朋友圈→资料页深栈（深度 5）落在 moments，键挂回箱里延迟引爆
  },

  // 日期分类：账本按自然日分组（dayKey 稳定键），列出有消息的日子倒序（最新在前），
  // 每天记首条消息的下标作跳转目标（历史按时间追加，首见即当天最早）；撤回灰字也是
  // 那天在聊天里可见的记录，照常计入。标签措辞与聊天页时间条同源（timeGroup.dayLabel）。
  collectDates() {
    const history = store.loadHistory();
    const byDay = {};
    const dates = [];
    for (let i = 0; i < history.length; i++) {
      const m = history[i];
      if (!m.ts) continue;
      const key = dayKey(m.ts);
      if (!byDay[key]) {
        const item = {
          key,
          index: i,
          label: dayLabel(m.ts, Date.now()),
          count: 1
        };
        byDay[key] = item;
        dates.push(item);
      } else {
        byDay[key].count += 1;
      }
    }
    this.setData({ dates: dates.reverse() });
  },

  // 账本原文搜索：只收 user/ai 文字（纯图/失败/撤回灰字没字可搜，引擎已滤），
  // 命中零条且有关键词时给空态提示。结果带上聊天页跳转所需的历史下标。
  runSearch(q) {
    if (!String(q).trim()) {
      this.setData({ results: [], searched: false });
      return;
    }
    const history = store.loadHistory();
    const found = hs.searchHistory(history, q, { limit: 50 });
    const results = found
      ? found.hits.map((h) => {
        const snip = hs.makeSnippet(h.text, q);
        return {
          index: h.index,
          who: h.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
          when: exporter.fmtTime(h.ts),
          snippet: snip,
          parts: hs.highlight(snip, q) // v1.202.0 命中词高亮段（微信绿色高亮同构）
        };
      })
      : [];
    this.setData({ results, searched: true });
  },

  // 点文字结果跳回那条消息（搜到并选中，这次搜索值得记进历史）
  onResultTap(e) {
    this.pushHist(this.data.keyword);
    this.jumpBack(e.currentTarget.dataset.index);
  },

  // 点照片墙的图全屏预览（v1.449.0，微信图片分类同款）：urls 收全部照片墙图，
  // current 指当前这张，左右滑连贯翻看；点图下署名行走 jumpBack 跳回原消息
  onPhotoTap(e) {
    const index = Number(e.currentTarget.dataset.index) || 0;
    const list = this.data.photos.map((p) => p.imgPath);
    wx.previewMedia({ urls: list.map((u) => ({ url: u })), current: index }); // v1.547.0 现代 viewer（朋友圈 v1.497.0 同款，自带 N/N 计数条）
  },

  onPhotoMetaTap(e) {
    this.jumpBack(e.currentTarget.dataset.index);
  },

  // 点某天下钻（v1.448.0，微信点日子先看当天列表同款）：列出当天全部消息一行摘要，
  // 点行跳回那条；关闭回日期列表
  onDateTap(e) {
    this.collectDay(Number(e.currentTarget.dataset.index));
  },

  onDayBack() {
    this.setData({ dayMsgs: [], dayLabelOpen: "" });
  },

  // 当天消息一行摘要（口径同聊天页 previewOf，v1.431.0 同款：撤回空、富媒体方括号占位、
  // 文本截断）。比置顶条略放宽到 24 字——列表行比置顶条长
  dayPreview(m) {
    if (!m) return "";
    if (m.recalled) return "撤回了一条消息";
    if (m.type === "dice") return "[骰子]";
    if (m.type === "rps") return "[猜拳]";
    // 表情占位字统一「[表情]」（v1.569.0，微信同款字面）：此前硬编码「[表情包]」是家族漂移字
    //（置顶条 previewOf/合并卡 recordTextOf 都不这么写）；配文真实照显同 previewOf 透传口径
    if (m.sticker) return (m.content || "").trim() || "[表情]";
    if (m.imgPath) return "[图片]";
    if (m.voicePath) return "[语音] " + Math.max(1, m.voiceSec || 1) + "″";
    if (m.videoPath) return "[视频]";
    if (m.file) return "[文件] " + (m.file.name || "");
    if (m.contact) return "[名片] " + (m.contact.name || "");
    if (m.song) return "[歌曲] " + (m.song.title || "");
    if (m.location) return "[位置] " + (m.location.name || "");
    if (m.link) return "[链接] " + (m.link.title || "");
    const t = (m.content || "").trim();
    if (!t) return "";
    return t.length > 24 ? t.slice(0, 24) + "…" : t;
  },

  collectDay(index) {
    const history = store.loadHistory();
    if (!history[index]) return;
    const label = dayLabel(history[index].ts, Date.now());
    const msgs = [];
    for (let i = index; i < history.length; i++) {
      const m = history[i];
      if (!m.ts || dayKey(m.ts) !== dayKey(history[index].ts)) break;
      const d = new Date(m.ts);
      const pad = (n) => (n < 10 ? "0" + n : "" + n);
      msgs.push({
        index: i,
        preview: this.dayPreview(m),
        who: m.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
        when: pad(d.getHours()) + ":" + pad(d.getMinutes())
      });
    }
    this.setData({ dayMsgs: msgs, dayLabelOpen: label });
  },

  // 语音分类（v1.446.0，微信查找聊天内容语音 tab 同构）：账本里全部语音消息倒序
  //（她念的 TTS 和我发的录音一并列出）。撤回时 voicePath 已清空，天然不出现；
  // [语音] 占位（转写失败/没开 ASR 的录音）不冒充文字，转写行留空只显示时长。
  collectVoices() {
    const history = store.loadHistory();
    const voices = history
      .map((m, index) => ({
        index,
        who: m.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
        when: exporter.fmtTime(m.ts),
        sec: Math.max(1, m.voiceSec || 1),
        text: m.content === "[语音]" ? "" : (m.content || "")
      }))
      .filter((v) => history[v.index].voicePath)
      .reverse();
    this.setData({ voices });
  },

  // 行内直接播（翻到就想听，不该逼用户先跳回聊天页再点气泡）：InnerAudioContext
  // 惰性单例，点同一条即停，播完自动复位；跳转/切 tab/离页统一走 stopVoice 收口
  playVoice(e) {
    const index = e.currentTarget.dataset.index;
    if (this.data.playingVoice === index) { this.stopVoice(); return; }
    const m = store.loadHistory()[index];
    if (!m || !m.voicePath) return;
    this.stopVoice();
    this.audio = wx.createInnerAudioContext();
    this.audio.src = m.voicePath;
    this.audio.onEnded(() => this.setData({ playingVoice: "" }));
    this.audio.onError(() => {
      wx.showToast({ title: "播放失败（录音文件可能已被清理）", icon: "none" });
      this.setData({ playingVoice: "" });
    });
    this.audio.play();
    this.setData({ playingVoice: index });
  },

  stopVoice() {
    if (this.audio) {
      this.audio.stop();
      this.audio.destroy();
      this.audio = null;
    }
    this.setData({ playingVoice: "" });
  },

  // 点语音行跳回原消息（与结果/照片/日子同一跳转通道），播放中先停
  onVoiceTap(e) {
    this.stopVoice();
    this.jumpBack(e.currentTarget.dataset.index);
  },

  // 链接分类（v1.447.0，微信搜索页链接 tab 同构）：她转的链接卡倒序列出，
  // 标题+来源；点行跳回原消息（浮层看详情是聊天页职责，搜索页不重复做）。
  // v1.662.0 补文字裸 URL 入列（微信查找聊天内容→链接里文字消息中的链接同样列出，
  // 此前只收文章卡——v1.657-661 把两侧文本链接做成一等公民后搜索侧还看不见它们）：
  // 标题取消息里首个链接原文（firstLink 与聊天侧切段同一套口径），from 留空
  // （文字链没有来源公众号语义）；撤回消息两种形态都不列
  collectLinks() {
    const history = store.loadHistory();
    const kw = (this.data.cardKw || "").trim().toLowerCase();
    const links = history
      .map((m, index) => {
        if (m.recalled) return null;
        if (m.link)
          return {
            index,
            title: m.link.title || "",
            from: m.link.from || "",
            who: m.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
            when: exporter.fmtTime(m.ts)
          };
        const url = m.text && firstLink(m.text);
        if (url)
          return {
            index,
            title: url,
            from: "",
            who: m.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
            when: exporter.fmtTime(m.ts)
          };
        return null;
      })
      .filter(Boolean)
      .reverse()
      .filter((l) => !kw || l.title.toLowerCase().includes(kw)); // 次级搜索按标题过滤（v1.672.0）
    this.setData({ links });
  },

  // 文件分类（v1.447.0，微信搜索页文件 tab 同构）：文件卡倒序列出，名字+大小
  collectFiles() {
    const history = store.loadHistory();
    const kw = (this.data.cardKw || "").trim().toLowerCase();
    const files = history
      .map((m, index) => ({
        index,
        name: (m.file && m.file.name) || "",
        sizeKB: (m.file && m.file.sizeKB) || 0,
        who: m.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
        when: exporter.fmtTime(m.ts),
        keep: m.file && !m.recalled
      }))
      .filter((f) => f.keep)
      .reverse()
      .filter((f) => !kw || f.name.toLowerCase().includes(kw)); // 次级搜索按文件名过滤（v1.672.0）
    this.setData({ files });
  },

  // 音乐分类（v1.560.0，微信搜索页音乐 tab 同构）：账本里所有歌曲卡倒序（微信 ⊕→音乐
  // 分享的歌，userSong 落账 role:"user" 带 song{title,artist}）；歌卡无音频本体，
  // 点卡跳回原消息（同文件 tab 口径——微信分类点卡播放，这里没有播放去处收窄成跳转）
  collectSongs() {
    const history = store.loadHistory();
    const kw = (this.data.cardKw || "").trim().toLowerCase();
    const songs = history
      .map((m, index) => ({
        index,
        title: (m.song && m.song.title) || "",
        artist: (m.song && m.song.artist) || "",
        who: m.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
        when: exporter.fmtTime(m.ts),
        keep: m.song && !m.recalled
      }))
      .filter((s) => s.keep)
      .reverse()
      .filter((s) => !kw || (s.title + s.artist).toLowerCase().includes(kw)); // 次级搜索按歌名/歌手过滤（v1.672.0）
    this.setData({ songs });
  },

  // 位置分类（v1.664.0，微信搜索页位置 tab 同构）：账本里所有位置卡倒序（⊕→发送位置
  // 落账带 location{name,address}，chat 页 onLocTap 点开地图同款字段）；撤回不清 location
  // 字段（recallMsg 只改 content/recalled），keep 守卫同歌卡双条件；点卡跳回原消息
  // （同文件/歌卡 tab 口径——搜索页不直开地图，从聊天页卡片再点开，v1.560 收窄句式同款）
  collectLocations() {
    const history = store.loadHistory();
    const kw = (this.data.cardKw || "").trim().toLowerCase();
    const locations = history
      .map((m, index) => ({
        index,
        title: (m.location && m.location.name) || "位置",
        address: (m.location && m.location.address) || "",
        who: m.role === "user" ? "我" : (config.loadSettings().personaName || "TA"),
        when: exporter.fmtTime(m.ts),
        keep: m.location && !m.recalled
      }))
      .filter((l) => l.keep)
      .reverse()
      .filter((l) => !kw || (l.title + l.address).toLowerCase().includes(kw)); // 次级搜索按地名/地址过滤（v1.672.0）
    this.setData({ locations });
  },

  // 点链接/文件行跳回原消息（同一 jumpBack 通道）
  onLinkTap(e) {
    this.jumpBack(e.currentTarget.dataset.index);
  },

  onFileTap(e) {
    this.jumpBack(e.currentTarget.dataset.index);
  },

  onSongTap(e) {
    this.jumpBack(e.currentTarget.dataset.index);
  },

  // 点位置行跳回原消息（v1.664.0，同 link/file/song jumpBack 通道）
  onLocationTap(e) {
    this.jumpBack(e.currentTarget.dataset.index);
  },

  // 点当天列表行跳回那条消息
  onDayMsgTap(e) {
    this.jumpBack(e.currentTarget.dataset.index);
  },

  onHide() {
    // 试听中切走先停播（v1.628.0，微信语音离开会话即停 同构——chat 页 v1.593 收声家族
    // 同款，favorites 页 onPrompt 同款先例）：搜索页是语音试听页，她发的长语音播 1-2 分钟，
    // 试听中切后台（Home/锁屏/切别的 app）页面隐没，音频在背后继续无主播。stopVoice 连
    // playingVoice 态一并清，回页试听条不带残留高亮
    this.stopVoice();
  },

  onUnload() {
    this.stopVoice();
  }
});
