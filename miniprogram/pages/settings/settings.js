const config = require("../../utils/config");
const store = require("../../utils/store");
const memory = require("../../utils/memory");
const mood = require("../../utils/mood");
const trending = require("../../utils/trending");
const geo = require("../../utils/geo");
const hisData = require("../../utils/hisData");
const { buildChatMarkdown } = require("../../utils/exporter");
const { buildBackup, parseBackup } = require("../../utils/backup");
const me = require("../../utils/me");
const { cleanDir } = require("../../utils/cleanup");
const http = require("../../platform/http");
const files = require("../../platform/files");

const EFFORTS = ["low", "high", "max"];
const EFFORT_LABELS = { low: "快", high: "均衡", max: "深想" };

// 我的状态预设（v1.234.0，微信 我→状态 同构）：emoji+文案 4 列网格，点选即存她下一轮就知道
const STATUS_PRESETS = [
  { emoji: "💼", label: "忙碌" },
  { emoji: "🐟", label: "摸鱼" },
  { emoji: "🧱", label: "搬砖" },
  { emoji: "🌙", label: "加班" },
  { emoji: "✈️", label: "出差" },
  { emoji: "🏠", label: "在家" },
  { emoji: "🍜", label: "干饭" },
  { emoji: "🥳", label: "开心" },
  { emoji: "😢", label: "低落" },
  { emoji: "🤒", label: "生病" },
  { emoji: "😴", label: "失眠" },
  { emoji: "💪", label: "冲鸭" },
  { emoji: "🎮", label: "打游戏" },
  { emoji: "❤️", label: "想她" }
];

Page({
  data: {
    form: null,
    memoryText: "",
    profileText: "",
    bridgeStatus: "",
    effortIndex: 1,
    effortLabel: "均衡",
    aiVoiceOn: false,
    earpieceOn: false,
    statusOpen: false,
    myStatus: null,
    me: { nickname: me.DEFAULT_NICK, avatar: "", hasAvatar: false },
    statusPresets: STATUS_PRESETS,
    stats: { historyCount: 0, memoryCount: 0, profileLen: 0, galleryCount: 0 }
  },

  onShow() {
    // 每次进来都刷新状态与记忆（含从聊天/相册返回）
    const form = config.loadSettings();
    // v1.422.0 聊天上云：包里不再带模型 key（DeepSeek key 住 bridge Worker secret），这里只
    // 展示聊天桥的连通状态——本地 server 免鉴权，公网 Worker 需在「他的档案」配访问密码。
    const bridgeStatus = !form.apiBase
      ? "（未配置桥地址）"
      : config.chatReady(form)
        ? form.bridgePin
          ? "已连通 · X-Pin 已配置"
          : "已连通 · 本地免鉴权"
        : "缺访问密码（X-Pin）";
    const entries = memory.loadMemory();
    const profileText = memory.loadProfile();
    this.memoryEdited = false;
    this.profileEdited = false;
    const effortIdx = Math.max(0, EFFORTS.indexOf(form.effort || "high"));
    const hisFacts = hisData.loadFacts();
    // 她此刻的心情（先结算时间账再看，跟聊天页同一套引擎）
    const m = mood.refreshMood();
    const tier = mood.moodTier(m);
    const trend = trending.status();
    const g = geo.loadGeo();
    const REL_NAMES = { same: "同城", different: "异地", apart: "她在路上", unknown: "还没聊过城市" };
    const MODE_NAMES = { settled: "长居", traveling: "在路上", visiting: "在外地玩" };
    this.setData({
      geoData: {
        herCity: g.herCity,
        userCity: g.userCity,
        sameCity: g.sameCity,
        relName: REL_NAMES[geo.sameRelation(g)],
        modeName: MODE_NAMES[g.mode],
        tripDest: g.trip ? g.trip.dest : "",
        wishes: g.wishes.join("、"),
        tripInput: ""
      },
      form: Object.assign({}, form, { bridgePin: hisData.loadBridgePin() }), // v1.427.0 地址零配置：表单不再带 bridgeBase（真机恒内置公网）
      memoryText: entries.map((x) => x.text).join("\n"),
      profileText,
      bridgeStatus,
      effortIndex: effortIdx,
      effortLabel: EFFORT_LABELS[EFFORTS[effortIdx]],
      patSuffix: store.loadPatSuffix(),
      authorNote: store.loadAuthorNote(), // 作者注释（v1.249.0，SillyTavern Author's Note 同构）
      loreText: store.loadLorebook(), // 世界书（v1.250.0，SillyTavern Lorebook 同构）
      digestText: store.loadDigestState().digest || "", // 对话脉络（v1.258.0，Summarize UI 同构）：回页即刷新
      thinkOn: !!form.think, // 深度思考（v1.246.0）：走 settings 本体（ai 层按 think 切 reasoner）
      aiVoiceOn: store.loadAiVoice(),
      earpieceOn: store.loadEarpiece(),
      myStatus: store.loadMyStatus(),
      me: me.displayMe(), // 我的资料（v1.303.0）：头像昵称回页即刷新
      moodData: {
        tierName: tier.name,
        energyName: m.energy >= 0.55 ? "有精神" : m.energy >= 0.3 ? "状态一般" : "有点累",
        valenceText: (m.valence >= 0 ? "+" : "") + m.valence.toFixed(2),
        closenessText: Math.round(m.closeness),
        eventLines: mood.eventLines(m)
      },
      stats: {
        historyCount: store.loadHistory().length,
        memoryCount: entries.length,
        profileLen: profileText.length,
        galleryCount: store.loadGallery().length,
        trendingCount: trend.count,
        trendingWhen: trend.when,
        hisFactsCount: hisFacts.length
      }
    });
  },

  // ---- 他的档案（v1.178.0 同步接入；v1.180.0 增量化）：从 bridge 拉取各项目的真实事实 ----
  // 本地 server（http://127.0.0.1:8787）免鉴权；公网 Worker（https://aigf.tuqingyu.xyz）校验 X-Pin
  // 增量：本地有档案且带水位时带 ?since= 只拉新数据（两端 ts >= since 同语义）；
  // 本地空/刚清过则全量。落库统一 mergeProfile（本地空时等价全量替换），按 factId 幂等。
  syncHisProfile() {
    // v1.427.0 地址零配置：base 不再从表单取/存——真机恒走 loadBridgeBase（内置公网锁死），
    // 表单里连地址字段都没了，老版本存过的 127 残留在这里也翻不了案
    const base = hisData.loadBridgeBase().replace(/\/+$/, "");
    const pin = (this.data.form.bridgePin || "").trim();
    hisData.saveBridgePin(pin);
    const header = pin ? { "X-Pin": pin } : {};
    const sinceTs = hisData.loadFacts().length ? hisData.loadSyncTs() : 0;
    wx.showLoading({ title: "同步中" });
    http.request({
      url: base + "/profile" + (sinceTs ? "?since=" + sinceTs : ""),
      method: "GET",
      header,
      timeout: 8000,
      success: (res) => {
        wx.hideLoading();
        if (res.statusCode === 401) {
          wx.showToast({ title: "PIN 不对，公网 bridge 需要正确的访问密码", icon: "none" });
          return;
        }
        const m = hisData.mergeProfile(res.data);
        if (m.ok) {
          // 水位存返回数据里的最大 ts（防客户端时钟漂移与请求窗口漏拉）；空响应保住旧水位
          hisData.saveSyncTs(m.maxTs || sinceTs);
          wx.showToast({
            title: m.added > 0 ? (sinceTs ? "增量 +" + m.added : "已同步 " + m.total + " 条") : "已最新",
            icon: "success"
          });
          this.onShow();
        } else {
          wx.showToast({ title: "bridge 没有数据或未运行", icon: "none" });
        }
      },
      fail: () => {
        wx.hideLoading();
        wx.showToast({ title: "连不上 bridge，检查地址与 server", icon: "none" });
      }
    });
  },

  clearHisProfile() {
    hisData.clearFacts();
    this.onShow();
    wx.showToast({ title: "已清空", icon: "success" });
  },

  // 重置情绪状态（不动记忆/聊天）：调参或演示用
  resetMood() {
    wx.showModal({
      title: "重置情绪状态",
      content: "她的心情会回到平静基线，记忆和聊天记录不受影响。确定吗？",
      confirmColor: "#ff7e9d",
      success: (res) => {
        if (res.confirm) {
          mood.resetMood();
          this.onShow();
          wx.showToast({ title: "已重置", icon: "success" });
        }
      }
    });
  },

  // ---- 她在哪（v1.4.8）：位置状态可视化 + 手改 + 旅行入口 ----
  onBindGeo(e) {
    this.setData({ ["geoData." + e.currentTarget.dataset.field]: e.detail.value });
  },
  toggleSameCity() {
    this.setData({ "geoData.sameCity": !this.data.geoData.sameCity });
  },
  saveGeoChanges() {
    const d = this.data.geoData;
    const g = geo.loadGeo();
    g.herCity = d.herCity;
    g.userCity = d.userCity;
    g.sameCity = d.sameCity;
    if (g.homeCity && g.mode === "settled") g.homeCity = d.herCity; // 常住城跟着改（在路上时不动）
    geo.saveGeo(g);
    wx.showToast({ title: "已保存", icon: "success" });
    this.onShow();
  },
  startHerTrip() {
    const dest = (this.data.geoData.tripInput || "").trim();
    if (!dest) {
      wx.showToast({ title: "先填目的地城市", icon: "none" });
      return;
    }
    const g = geo.startTrip(geo.loadGeo(), dest);
    if (!g) {
      wx.showToast({ title: "目的地和常住城一样", icon: "none" });
      return;
    }
    geo.saveGeo(g);
    wx.showToast({ title: "她在路上了", icon: "success" });
    this.onShow();
  },
  bringHerHome() {
    geo.saveGeo(geo.settleHome(geo.loadGeo()));
    wx.showToast({ title: "她到家了", icon: "success" });
    this.onShow();
  },

  // 通用字段绑定：data-field 指明写回哪个键
  onBind(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ["form." + field]: e.detail.value });
  },

  onMemoryInput(e) {
    this.memoryEdited = true;
    this.setData({ memoryText: e.detail.value });
  },

  onEffortChange(e) {
    const v = EFFORTS[e.detail.value];
    this.setData({ "form.effort": v, effortIndex: e.detail.value, effortLabel: EFFORT_LABELS[v] });
  },

  onProfileInput(e) {
    this.profileEdited = true;
    this.setData({ profileText: e.detail.value });
  },

  resetPersona() {
    const d = config.DEFAULTS;
    this.setData({
      "form.personaName": d.personaName,
      "form.personaPrompt": d.personaPrompt
    });
  },

  save() {
    config.saveSettings(this.data.form);
    if (this.memoryEdited) {
      // 未改的条目沿用原记录，保留提炼时间和重要程度。
      const byText = new Map(memory.loadMemory().map((entry) => [entry.text, entry]));
      const lines = this.data.memoryText.split("\n").map((s) => s.trim()).filter(Boolean);
      memory.saveMemory(lines.map((line) => byText.get(line) || line));
    }
    if (this.profileEdited) memory.saveProfile(this.data.profileText.trim());
    wx.showToast({ title: "已保存", icon: "success" });
    setTimeout(() => wx.navigateBack(), 500);
  },

  // 导出聊天记录：写 Markdown 文件转发（失败兜底剪贴板全文）
  exportChat() {
    const list = store.loadHistory();
    if (!list.length) {
      wx.showToast({ title: "还没有聊天记录", icon: "none" });
      return;
    }
    const md = buildChatMarkdown(list, Date.now(), me.displayMe().nickname);
    const d = new Date();
    const two = (n) => (n < 10 ? "0" : "") + n;
    const name =
      "聊天记录-" + d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + "-" + two(d.getHours()) + two(d.getMinutes()) + ".md";
    const path = files.root() + "/" + name;
    const copyFallback = () => {
      wx.setClipboardData({
        data: md,
        success: () => wx.showToast({ title: "已复制到剪贴板", icon: "none" })
      });
    };
    files.manager().writeFile({
      filePath: path,
      data: md,
      encoding: "utf8",
      success: () => {
        wx.shareFileMessage({
          filePath: path,
          fileName: name,
          fail: copyFallback
        });
      },
      fail: copyFallback
    });
  },

  // 备份她的记忆：画像+记忆+可调设置 → JSON 文件转发（失败兜底剪贴板）
  // v1.251.0 备份扩容：世界书/作者注释/拍一拍后缀/他的档案/她的位置一并进备份
  backupMemory() {
    const json = buildBackup(memory.loadProfile(), memory.loadMemory(), config.loadSettings(), {
      lore: store.loadLorebook(),
      authorNote: store.loadAuthorNote(),
      digest: store.loadDigestState().digest || "", // v1.259.0：对话脉络一并进备份
      history: store.loadHistory(), // v1.260.0 备份扩容 v3：聊天记录一并进备份（微信聊天记录迁移同构）

      patSuffix: store.loadPatSuffix(),
      hisFacts: hisData.loadFacts(),
      geo: geo.loadGeo()
    });
    const d = new Date();
    const two = (n) => (n < 10 ? "0" : "") + n;
    const name = "小雅记忆备份-" + d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + ".json";
    const path = files.root() + "/" + name;
    const copyFallback = () => {
      wx.setClipboardData({
        data: json,
        success: () => wx.showToast({ title: "备份已复制到剪贴板", icon: "none" })
      });
    };
    files.manager().writeFile({
      filePath: path,
      data: json,
      encoding: "utf8",
      success: () => {
        wx.shareFileMessage({ filePath: path, fileName: name, fail: copyFallback });
      },
      fail: copyFallback
    });
  },

  // 从聊天记录选备份文件恢复（记忆整体替换，画像/设置按备份字段写回）
  restoreBackup() {
    wx.chooseMessageFile({
      count: 1,
      type: "file",
      extension: ["json"],
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f) return;
        files.manager().readFile({
          filePath: f.path,
          encoding: "utf8",
          success: (r) => {
            const parsed = parseBackup(r.data);
            if (!parsed) {
              wx.showToast({ title: "不是有效的备份文件", icon: "none" });
              return;
            }
            memory.saveMemory(parsed.memory);
            memory.saveProfile(parsed.profile);
            const cur = config.loadSettings();
            const s = parsed.settings || {};
            config.saveSettings({
              personaName: s.personaName || cur.personaName,
              personaPrompt: s.personaPrompt || cur.personaPrompt,
              temperature: typeof s.temperature === "number" ? s.temperature : cur.temperature,
              contextLimit: typeof s.contextLimit === "number" ? s.contextLimit : cur.contextLimit
            });
            // v1.251.0 备份扩容恢复：文本资产非空才写回（v1 老备份没有这些字段，空值不动现有配置）；
            // 他的档案走 mergeProfile 幂等合并（自带清洗+2000 上限），位置走 saveGeo（自带 normalize 清洗）
            const x = parsed.extras || {};
            if (x.lore) store.saveLorebook(x.lore);
            if (x.authorNote) store.saveAuthorNote(x.authorNote);
            if (x.digest) store.saveDigestState({ upTo: 0, digest: x.digest }); // v1.259.0 脉络写回（upTo 归 0 与恢复后的聊天从 0 数起对齐）
            // v1.260.0 聊天记录写回：非空才写（v1/v2 老备份缺字段不动现有聊天），
            // 走 saveHistory 唯一写入门（自带过滤 failed/空+500 条上限清洗）
            if (Array.isArray(x.history) && x.history.length) store.saveHistory(x.history);
            if (x.patSuffix) store.savePatSuffix(x.patSuffix);
            if (Array.isArray(x.hisFacts) && x.hisFacts.length) hisData.mergeProfile({ facts: x.hisFacts });
            if (x.geo) geo.saveGeo(x.geo);
            this.onShow(); // 刷新本页展示
            wx.showToast({ title: `已恢复 ${parsed.memory.length} 条记忆`, icon: "success" });
          },
          fail: () => wx.showToast({ title: "文件读取失败", icon: "none" })
        });
      }
    });
  },

  clearChat() {
    wx.showModal({
      title: "清空聊天记录",
      content: "确定要清空全部聊天吗？清空后不可恢复。",
      confirmColor: "#ff7e9d",
      success: (res) => {
        if (res.confirm) {
          store.clearHistory();
          store.clearDraft(); // 清空记录连输入草稿一起清（v1.229.0，微信同款）
          store.saveDigestState({}); // v1.259.0：清空聊天连对话脉络一起忘（清空=忘掉过去，摘要不能还记得已删对话）
          this.setData({ "stats.historyCount": 0 });
          // 聊天照片/视频/语音随账本一起清（keepSet 为空 = 全删，v1.203.0 补视频、v1.206.0 补语音）
          cleanDir(files.root() + "/aigf_chat", new Set());
          cleanDir(files.root() + "/aigf_video", new Set());
          cleanDir(files.root() + "/aigf_voice", new Set());
          wx.showToast({ title: "已清空", icon: "success" });
        }
      }
    });
  },

  // 聊天背景（v1.190.0，微信 设置→聊天背景 同构）：选一张拷进 /aigf_chatbg/bg.jpg，
  // 路径进 storage（图文件独立于聊天照片目录，清空聊天记录不动它）。
  setChatBg() {
    wx.chooseMedia({
      count: 1,
      mediaType: ["image"],
      sourceType: ["album", "camera"],
      success: (res) => {
        const src = res.tempFiles && res.tempFiles[0] && res.tempFiles[0].tempFilePath;
        if (!src) return;
        const fsm = files.manager();
        const DIR = files.root() + "/aigf_chatbg";
        const dest = DIR + "/bg.jpg";
        fsm.mkdir({
          dirPath: DIR,
          recursive: true,
          complete: () => fsm.copyFile({
            srcPath: src,
            destPath: dest,
            success: () => {
              store.saveChatBg(dest);
              wx.showToast({ title: "背景已设置", icon: "success" });
            },
            fail: () => wx.showToast({ title: "背景没保存上", icon: "none" })
          })
        });
      }
    });
  },

  // 恢复默认背景：只动背景，不动聊天
  resetChatBg() {
    store.saveChatBg("");
    wx.showToast({ title: "已恢复默认", icon: "none" });
  },

  // 字体大小（v1.196.0，微信 设置→聊天→字体大小 同构）：独立预览页拖档位，
  // 拖动即存，返回聊天页 onShow 生效
  goFontsize() {
    wx.navigateTo({ url: "/pages/fontsize/fontsize" });
  },

  // 我们的故事（v1.398.0，Spotify Wrapped 同构）：本地统计聊天账本成年报页
  goReport() {
    wx.navigateTo({ url: "/pages/report/report" });
  },

  // 微信运动（v1.413.0，微信运动·步数排行榜 同构）：两人今日步数榜 + 给她点赞
  goSport() {
    wx.navigateTo({ url: "/pages/sport/sport" });
  },

  // 钱包·零钱（v1.419.0，微信 我→服务→钱包 同构）：红包/转账/她的转账三账本汇总成
  // 余额+流水，wallet 页只读展示（账源在聊天记录，落账即真话）
  goWallet() {
    wx.navigateTo({ url: "/pages/wallet/wallet" });
  },

  // 拍一拍后缀（v1.204.0，微信 我→头像→拍一拍 同构）：输入即存（微信也是即时保存），
  // 拍她时灰字「你拍了拍『小雅』+ 后缀」直接跟在名字后
  // ---- 我的资料（v1.303.0，微信「头像昵称填写能力」同构）：头像 chooseAvatar 临时文件落盘，
  // 昵称 type="nickname" 输入即存；空串落成默认「我」，输入框不回写防打断打字 ----
  onMeAvatar(e) {
    const temp = e.detail.avatarUrl;
    me.saveMe(this.data.me.nickname, temp).then((next) => {
      this.setData({ me: { nickname: next.nickname, avatar: next.avatar, hasAvatar: !!next.avatar } });
      wx.showToast({ title: "头像已更新", icon: "none" });
    });
  },

  onMeNickname(e) {
    const v = e.detail.value;
    this.setData({ "me.nickname": v });
    me.saveMe(v).then(() => {});
  },

  onPatSuffix(e) {
    const v = e.detail.value;
    this.setData({ patSuffix: v });
    store.savePatSuffix(v);
  },

  // 作者注释（v1.249.0，SillyTavern Author's Note 同构）：输入即存（同拍一拍后缀家族），
  // 聊天页每轮请求时读最新值，无需保存按钮
  onAuthorNote(e) {
    const v = e.detail.value;
    this.setData({ authorNote: v });
    store.saveAuthorNote(v);
  },

  // 世界书（v1.250.0，SillyTavern Lorebook 同构）：输入即存，聊天页每轮扫他话里的关键词
  onLoreInput(e) {
    const v = e.detail.value;
    this.setData({ loreText: v });
    store.saveLorebook(v);
  },

  // 对话脉络（v1.258.0，SillyTavern Summarize UI 同构）：只读展示当前摘要全文，清除走红字
  // 二次确认——账本清空后她忘掉更早的脉络，攒够新一批被裁旧段会从头再滚；手动重摘不上
  //（摘要自动滚就是日常态，个人自用无单独重摘场景）
  onDigestClear() {
    wx.showModal({
      title: "清除对话脉络",
      content: "她会忘掉更早聊天的大概轮廓，之后聊天攒到一批旧消息时会重新记。",
      confirmColor: "#fa5151",
      success: (res) => {
        if (!res.confirm) return;
        store.saveDigestState({});
        this.setData({ digestText: "" });
        wx.showToast({ title: "脉络已清空", icon: "none" });
      }
    });
  },

  // 她发语音（v1.207.0，SillyTavern TTS 同构）：点击翻转即存，开着时她每轮回复自动转语音挂气泡
  onAiVoice() {
    const on = store.saveAiVoice(!store.loadAiVoice());
    this.setData({ aiVoiceOn: on });
    wx.showToast({ title: on ? "她会用语音回话" : "她只打字了", icon: "none" });
  },

  // 深度思考（v1.246.0，SillyTavern reasoning 同构）：点击翻转写回 settings（think 字段），
  // ai 层 chatStream 按 settings.think 切 deepseek-reasoner，聊天页 onShow 刷新快照即生效
  onThinkMode() {
    const cur = !!(config.loadSettings().think);
    const next = !cur;
    config.saveSettings(Object.assign({}, config.loadSettings(), { think: next }));
    this.setData({ thinkOn: next });
    wx.showToast({ title: next ? "她会先想清楚再回" : "她直接回复了", icon: "none" });
  },

  // 听筒播放语音（v1.227.0，微信 设置→聊天→使用听筒播放语音 同构）：点击翻转即存，
  // 开着时聊天页语音走听筒（像打电话）关了走扬声器，下次点播即生效
  onEarpiece() {
    const on = store.saveEarpiece(!store.loadEarpiece());
    this.setData({ earpieceOn: on });
    wx.showToast({ title: on ? "语音从听筒播放" : "语音从扬声器播放", icon: "none" });
  },

  // ---- 我的状态（v1.234.0，微信 我→状态 同构）：半屏预设面板点选即存，24h 自动结束 ----

  onStatusOpen() {
    this.setData({ statusOpen: true, myStatus: store.loadMyStatus() });
  },

  onStatusClose() {
    this.setData({ statusOpen: false });
  },

  // 点选预设即存收面板（微信同款一步到位），同款再点不重复落时间戳直接收
  onStatusPick(e) {
    const rec = store.saveMyStatus({ emoji: e.currentTarget.dataset.emoji, label: e.currentTarget.dataset.label });
    this.setData({ statusOpen: false, myStatus: rec });
    wx.showToast({ title: "她下一轮就会知道", icon: "none" });
  },

  onStatusClear() {
    store.saveMyStatus(null);
    this.setData({ myStatus: null });
  },

  // 存储空间（v1.201.0，微信 设置→通用→存储空间 同构）：算各图片资产占用，可清聊天图片
  goStorage() {
    wx.navigateTo({ url: "/pages/storage/storage" });
  }
});
