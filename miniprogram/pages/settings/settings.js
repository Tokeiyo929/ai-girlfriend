const config = require("../../utils/config");
const store = require("../../utils/store");
const memory = require("../../utils/memory");
const trending = require("../../utils/trending");
const hisData = require("../../utils/hisData");
const roles = require("../../utils/roles");
const { cleanDir } = require("../../utils/cleanup");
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
    bridgeStatus: "",
    effortIndex: 1,
    effortLabel: "均衡",
    aiVoiceOn: false,
    earpieceOn: false,
    roleLabels: roles.PRESETS.map((p) => p.label), // 身份预设选择器（v1.430.0 数字人架构）
    roleIndex: 0,
    roleLabel: roles.PRESETS[0].label,
    statusOpen: false,
    statusClosing: false,
    myStatus: null,
    statusPresets: STATUS_PRESETS,
    stats: { historyCount: 0, memoryCount: 0, galleryCount: 0 }
  },

  onUnload() {
    if (this._statusCloseTimer) clearTimeout(this._statusCloseTimer);
  },

  onShow() {
    // 每次进来都刷新状态与记忆（含从聊天/相册返回）
    const form = config.loadSettings();
    // v1.422.0 聊天上云：包里不再带模型 key（DeepSeek key 住 bridge Worker secret），这里只
    // 展示聊天桥的连通状态——本地 server 免鉴权，公网 Worker 走内置默认密码（v1.425.0 起开箱即聊）。
    const bridgeStatus = !form.apiBase
      ? "（未配置桥地址）"
      : config.chatReady(form)
        ? "已连通"
        : "缺访问密码（X-Pin）";
    const entries = memory.loadMemory();
    const effortIdx = Math.max(0, EFFORTS.indexOf(form.effort || "high"));
    const trend = trending.status();
    this.setData({
      form: Object.assign({}, form, { bridgePin: hisData.loadBridgePin() }), // v1.427.0 地址零配置：表单不再带 bridgeBase（真机恒内置公网）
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
      roleIndex: Math.max(0, roles.PRESETS.map((p) => p.key).indexOf(roles.loadRole())), // 回页即刷新（同设置页家族口径）
      roleLabel: roles.presetOf(roles.loadRole()).label,
      myStatus: store.loadMyStatus(),
      stats: {
        historyCount: store.loadHistory().length,
        memoryCount: entries.length,
        galleryCount: store.loadGallery().length,
        trendingCount: trend.count,
        trendingWhen: trend.when
      }
    });
  },

  // 通用字段绑定：data-field 指明写回哪个键
  onBind(e) {
    const field = e.currentTarget.dataset.field;
    this.setData({ ["form." + field]: e.detail.value });
  },

  onEffortChange(e) {
    const v = EFFORTS[e.detail.value];
    this.setData({ "form.effort": v, effortIndex: e.detail.value, effortLabel: EFFORT_LABELS[v] });
  },

  // 我的身份（v1.430.0 数字人架构）：预设选择即存（storage aigf_chat_role），下一轮
  // 聊天 sysCore 的【你们的关系】块就按新预设注入——女朋友/哥哥/弟弟/爸妈/朋友可换
  onRoleChange(e) {
    const idx = e.detail.value;
    const p = roles.PRESETS[idx] || roles.PRESETS[0];
    roles.saveRole(p.key);
    this.setData({ roleIndex: Math.max(0, idx), roleLabel: p.label });
    wx.showToast({ title: "你是他的" + p.label, icon: "none" });
  },

  save() {
    config.saveSettings(this.data.form);
    wx.showToast({ title: "已保存", icon: "success" });
    setTimeout(() => wx.navigateBack(), 500);
  },

  clearChat() {
    wx.showModal({
      title: "清空聊天记录",
      content: "确定要清空全部聊天吗？清空后不可恢复。",
      confirmColor: "#fa5151",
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
  // 拍对方时灰字「你拍了拍『TA』+ 后缀」（TA=personaName）直接跟在名字后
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
    if (this._statusCloseTimer) {
      clearTimeout(this._statusCloseTimer);
      this._statusCloseTimer = null;
    }
    this.setData({ statusOpen: true, statusClosing: false, myStatus: store.loadMyStatus() });
  },

  onStatusClose() {
    if (!this.data.statusOpen) return;
    this.setData({ statusOpen: false, statusClosing: true });
    this._statusCloseTimer = setTimeout(() => {
      this._statusCloseTimer = null;
      this.setData({ statusClosing: false });
    }, 230);
  },

  // 点选预设即存收面板（微信同款一步到位），同款再点不重复落时间戳直接收
  onStatusPick(e) {
    const rec = store.saveMyStatus({ emoji: e.currentTarget.dataset.emoji, label: e.currentTarget.dataset.label });
    this.setData({ statusOpen: false, statusClosing: true, myStatus: rec });
    if (this._statusCloseTimer) clearTimeout(this._statusCloseTimer);
    this._statusCloseTimer = setTimeout(() => {
      this._statusCloseTimer = null;
      this.setData({ statusClosing: false });
    }, 230);
    wx.showToast({ title: "她下一轮就会知道", icon: "none" });
  },

  onStatusClear() {
    store.saveMyStatus(null);
    this.setData({ myStatus: null });
  }
});
