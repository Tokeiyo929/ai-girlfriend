const config = require("../../utils/config");
const store = require("../../utils/store");
const memory = require("../../utils/memory");
const trending = require("../../utils/trending");
const hisData = require("../../utils/hisData");
const roles = require("../../utils/roles");
const tts = require("../../utils/tts"); // 她的音色清单（v1.526.0）
const backup = require("../../utils/backup");
const stats = require("../../utils/stats");
const inject = require("../../utils/inject");
const chatFlow = require("../../utils/chatFlow");
const { cleanDir } = require("../../utils/cleanup");
const files = require("../../platform/files");
const storage = require("../../platform/storage");
const http = require("../../platform/http"); // 连接测试（v1.675.0）探测请求复用网络适配器

const fsm = files.manager();

const EFFORTS = ["low", "high", "max"];
const EFFORT_LABELS = { low: "快", high: "均衡", max: "深想" };

// 来电铃声三档档名（v1.538.0，微信 设置→新消息通知→来电铃声 同构）：数据行初始化与
// action sheet 共用一份，store 存的是键名（ring/ring2/ring3），资产同名 wav 一一对应
const RING_NAMES = { ring: "叮咚（默认）", ring2: "清脆双音", ring3: "柔和三音" };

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
    effortIndex: 1,
    effortLabel: "均衡",
    aiVoiceOn: false,
    earpieceOn: false,
    ttsVoiceLabels: tts.VOICES.map((v) => v.id + " · " + v.label), // 她的音色选择器（v1.526.0）
    ttsVoiceIndex: tts.VOICES.map((v) => v.id).indexOf(tts.DEFAULT_VOICE),
    roleLabels: roles.PRESETS.map((p) => p.label), // 身份预设选择器（v1.430.0 数字人架构）
    roleIndex: 0,
    roleLabel: roles.PRESETS[0].label,
    statusOpen: false,
    statusClosing: false,
    statsOpen: false,
    statsClosing: false,
    chatStats: null,
    injectOpen: false,
    injectClosing: false,
    injectReport: null,
    injectAt: "",
    myStatus: null,
    connState: "idle", // 连接测试（v1.675.0）：idle/testing/ok/bad 四态管结果行着色
    connLine: "点击测试",
    voiceState: "idle", // 语音 key 测试（v1.677.0）：同连接测试四态家族，独立一套互不干扰
    voiceLine: "点击测试",
    statusPresets: STATUS_PRESETS,
    stats: { historyCount: 0, memoryCount: 0, factsCount: 0, galleryCount: 0 }
  },

  // 铃声试听即用即建即毁（v1.538.0）的统一收口：onHide/onUnload 都走这里，幂等
  stopTonePrev() {
    if (this._tonePrev) {
      try { this._tonePrev.stop(); this._tonePrev.destroy(); this._tonePrev = null; } catch (e) { /* 已毁 */ }
    }
  },

  onHide() {
    // 试听中切走先停播（v1.629.0，无主之声家族第七员，favorites/search 先例同款）：换提示音
    // 试听时 navigateTo 资料页/锁屏/切别的 app，页面隐没不走 onUnload——铃声从别的页面背后
    // 继续响到播完。微信设置里试听切走即停，离开当前页声音不延续
    this.stopTonePrev();
  },

  onUnload() {
    if (this._statusCloseTimer) clearTimeout(this._statusCloseTimer);
    if (this._statsCloseTimer) clearTimeout(this._statsCloseTimer);
    if (this._injectCloseTimer) clearTimeout(this._injectCloseTimer);
    this.stopTonePrev(); // 页面销毁兜底同收，不留尾音
  },

  onShow() {
    // 每次进来都刷新状态与记忆（含从聊天/相册返回）
    // 备份陈旧度（v1.434.0，微信「备份与迁移」提醒同构）：上次备份时间常驻可见，超 14 天
    // 或从没备份过转红提醒——数据只存在手机，这份提示是数据安全的最后一道网
    const meta = storage.get("aigf_backup_meta", null);
    const staleness = backup.staleDays(meta, Date.now());
    const { apiBase, model, temperature, contextLimit, effort, think } = config.loadSettings();
    const form = { apiBase, model, temperature, contextLimit, effort };
    const entries = memory.loadMemory();
    const hist = store.loadHistory(); // 聊天数据统计行（v1.436.0）与条数行共用一次读取
    const chatStats = stats.compute(hist, Date.now());
    const effortIdx = Math.max(0, EFFORTS.indexOf(form.effort || "high"));
    const trend = trending.status();
    this.form0 = { ...form };
    this.setData({
      form,
      effortIndex: effortIdx,
      effortLabel: EFFORT_LABELS[EFFORTS[effortIdx]],
      authorNote: store.loadAuthorNote(), // 作者注释（v1.249.0，SillyTavern Author's Note 同构）
      loreText: store.loadLorebook(), // 世界书（v1.250.0，SillyTavern Lorebook 同构）
      digestText: store.loadDigestState().digest || "", // 对话脉络（v1.258.0，Summarize UI 同构）：回页即刷新
      thinkOn: !!think, // 深度思考（v1.246.0）：走 settings 本体（ai 层按 think 切 reasoner）
      aiVoiceOn: store.loadAiVoice(),
      earpieceOn: store.loadEarpiece(),
      msgSoundOn: store.loadMsgSound(), // 消息提示音（v1.534.0，默认开微信同款）
      msgVibrateOn: store.loadMsgVibrate(), // 消息振动（v1.536.0，默认开微信同款）
      ringToneName: RING_NAMES[store.loadRingTone()], // 来电铃声（v1.538.0，账上档即时显示）
      ttsVoiceIndex: Math.max(0, tts.VOICES.map((v) => v.id).indexOf(store.loadTtsVoice())), // 回页即刷新（同设置页家族口径）
      roleIndex: Math.max(0, roles.PRESETS.map((p) => p.key).indexOf(roles.loadRole())), // 回页即刷新（同设置页家族口径）
      roleLabel: roles.presetOf(roles.loadRole()).label,
      myStatus: store.loadMyStatus(),
      stats: {
        historyCount: hist.length,
        memoryCount: entries.length,
        factsCount: hisData.loadFacts().length,
        galleryCount: store.loadGallery().length,
        trendingCount: trend.count,
        trendingWhen: trend.when
      },
      backupLine: staleness.never
        ? "从未备份 · 建议现在导出一份"
        : staleness.days + " 天前备份 · " + (meta.count || 0) + " 类数据",
      backupStale: staleness.stale,
      chatStats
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

  // ---- 连接测试（v1.675.0，微信 设置→帮助与反馈→🔧修复工具→网络诊断 同构）：出问题先 ----
  // 自测通不通。一次 GET /profile?since=now（空集探测，不拉不写任何数据）同时验四件事
  // （v1.676.0 补第四验）：地址可达（请求 fail）、PIN 正确（401）、服务活着（200+ok）、
  // 模型 key 已配（响应 model 布尔，v1.675 只验三件时 key 没配也绿灯，聊天照发照败——
  // 绿灯撒谎是诊断工具最坏的失败模式）。档案自动同步全程静默、聊天发送失败只 toast
  // 「请重试」——这里是唯一看得见断在哪一环的口。地址/PIN 读 hisData 同源档（与聊天/
  // 同步共用一份配置，不另设一套），守卫 _connTesting 防连点并发探测
  onConnTest() {
    if (this._connTesting) return;
    this._connTesting = true;
    this.setData({ connState: "testing", connLine: "正在连接…" });
    const t0 = Date.now();
    const base = hisData.loadBridgeBase().replace(/\/+$/, "");
    const pin = hisData.loadBridgePin();
    http.request({
      url: base + "/profile?since=" + Date.now(),
      method: "GET",
      header: pin ? { "X-Pin": pin } : {},
      timeout: 6000,
      success: (res) => {
        if (res.statusCode === 200 && res.data && res.data.ok === true) {
          // model === false 才报红（presence 验证）：老 bridge 没这字段是 undefined，
          // 不误报——key 验证是探针增强非契约破坏；key 配了但无效（DeepSeek 侧 401）
          // 只有真模型调用能验，presence 已抓住最常见事故（wrangler secret 忘配/配错项目）
          if (res.data.model === false) {
            this.setData({ connState: "bad", connLine: "服务正常 · 模型 key 未配置" });
          } else {
            this.setData({ connState: "ok", connLine: "正常 · " + (Date.now() - t0) + "ms" });
          }
        } else if (res.statusCode === 401 || res.statusCode === 403) {
          this.setData({ connState: "bad", connLine: "地址可达 · PIN 不对" });
        } else {
          this.setData({ connState: "bad", connLine: "服务异常 · HTTP " + res.statusCode });
        }
      },
      fail: () => this.setData({ connState: "bad", connLine: "连不上 · 查网络/合法域名" }),
      complete: () => { this._connTesting = false; }
    });
  },

  // ---- 语音测试（v1.677.0 诊断口家族第三钉；v1.678.0 补真实发声探针）：TTS（她发 ----
  // 语音/朗读）、ASR（按住说话转写）、语义召回（检索）三链共用的 siliconKey 无自测口。
  // v1.677 的探针 GET /v1/models 只验 key 身份——免费端点对欠费账户照样 200 绿（实测：
  // 探针绿「正常」的同时真 TTS /v1/audio/speech 402「account balance is insufficient」，
  // 她每轮静默不发语音，两层信号打架——绿灯撒谎家族第三例）；余额查询口已 deprecated
  // （410），便补第二段真实发声探针：1 个字走 tts.js 同款 CosyVoice2（手动点击才发，
  // 成本约零），「key 对但发不出声」的欠费/未授权态当场抓红。没 key 时不发请求分态
  // 提示「未配置」（空 key 只会 401，误报成服务问题）。
  onVoiceTest() {
    if (this._voiceTesting) return; // 防连点并发守卫，同 onConnTest
    this._voiceTesting = true;
    const key = (config.loadSettings().siliconKey || "").trim();
    if (!key) {
      this.setData({
        voiceState: "bad",
        voiceLine: "未配置 · utils/secret.js 填 siliconKey"
      });
      this._voiceTesting = false;
      return;
    }
    this.setData({ voiceState: "testing", voiceLine: "正在测试…" });
    const t0 = Date.now();
    const done = () => { this._voiceTesting = false; };
    // 第一段：GET /v1/models 验 key 身份 + 网络（零消耗）
    wx.request({
      url: "https://api.siliconflow.cn/v1/models",
      method: "GET",
      timeout: 6000,
      header: { Authorization: "Bearer " + key },
      success: (res) => {
        if (res.statusCode !== 200) {
          this.setData({ voiceState: "bad", voiceLine: "key 被拒 · HTTP " + res.statusCode });
          done();
          return;
        }
        // 第二段（v1.678.0）：真实发声探针，1 个字验「能出声」——免费清单接口到不了这层
        wx.request({
          url: "https://api.siliconflow.cn/v1/audio/speech",
          method: "POST",
          timeout: 6000,
          responseType: "arraybuffer",
          header: { Authorization: "Bearer " + key, "content-type": "application/json" },
          data: { model: "FunAudioLLM/CosyVoice2-0.5B", input: "嗯", response_format: "mp3" },
          success: (r2) => {
            if (r2.statusCode === 200) {
              this.setData({ voiceState: "ok", voiceLine: "正常 · 能发声 · " + (Date.now() - t0) + "ms" });
            } else if (r2.statusCode === 402) {
              this.setData({ voiceState: "bad", voiceLine: "key 有效 · 余额不足，充值后恢复" });
            } else if (r2.statusCode === 403) {
              this.setData({ voiceState: "bad", voiceLine: "key 有效 · 模型未授权 · HTTP 403" });
            } else {
              this.setData({ voiceState: "bad", voiceLine: "服务异常 · HTTP " + r2.statusCode });
            }
          },
          fail: () => this.setData({ voiceState: "bad", voiceLine: "连不上 · 查网络/合法域名" }),
          complete: done
        });
      },
      fail: () => {
        this.setData({ voiceState: "bad", voiceLine: "连不上 · 查网络/合法域名" });
        done();
      }
    });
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

  // 她的音色（v1.526.0，SillyTavern TTS voice 同构）：选择即存（storage aigf_tts_voice，
  // 同身份预设家族口径），下一句语音就换嗓——聊天页自动转/朗读、通话页共用同一音色；
  // 非法值落库被 saveTtsVoice 白名单拦回缺省 bella，零行为变化兜底
  onTtsVoiceChange(e) {
    const idx = e.detail.value;
    const v = tts.VOICES[idx] || tts.VOICES[tts.VOICES.map((x) => x.id).indexOf(tts.DEFAULT_VOICE)];
    const saved = store.saveTtsVoice(v.id);
    this.setData({ ttsVoiceIndex: Math.max(0, tts.VOICES.map((x) => x.id).indexOf(saved)) });
    wx.showToast({ title: "她换成" + v.label, icon: "none" });
  },

  save() {
    const changes = {};
    for (const key of ["temperature", "contextLimit", "effort"]) {
      if (this.data.form[key] !== this.form0[key]) changes[key] = this.data.form[key];
    }
    config.saveSettings(changes);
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
          // 聊天照片/视频/语音随账本一起清（keepSet 为空 = 全删，v1.203.0 补视频、v1.206.0 补语音、
          // v1.580.0 补通话 TTS 缓存——通话音频不进账本无回看点，清空=全清防御位覆盖挂断没走到的情况）
          cleanDir(files.root() + "/aigf_chat", new Set());
          cleanDir(files.root() + "/aigf_video", new Set());
          cleanDir(files.root() + "/aigf_voice", new Set());
          cleanDir(files.root() + "/aigf_call", new Set());
          wx.showToast({ title: "已清空", icon: "success" });
        }
      }
    });
  },

  // 作者注释（v1.249.0，SillyTavern Author's Note 同构）：输入即存，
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

  onThinkMode() {
    const cur = !!(config.loadSettings().think);
    const next = !cur;
    config.saveSettings({ think: next });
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

  // 消息提示音（v1.534.0，微信 设置→新消息通知→声音 同构）：点击翻转即存，默认开
  //（微信声音档默认开同款）；下一轮她回复落定即按新档生效，不用重进页面
  onMsgSound() {
    const on = store.saveMsgSound(!store.loadMsgSound());
    this.setData({ msgSoundOn: on });
    wx.showToast({ title: on ? "她回复时会响一声提示音" : "她回复时静音", icon: "none" });
  },

  // 消息振动（v1.536.0，微信 设置→新消息通知→振动 同构）：点击翻转即存，默认开
  //（微信振动档默认开同款）；与提示音两档独立（微信声音/振动同款分立），下一轮
  // 她回复落定即按新档生效，不用重进页面
  onMsgVibrate() {
    const on = store.saveMsgVibrate(!store.loadMsgVibrate());
    this.setData({ msgVibrateOn: on });
    wx.showToast({ title: on ? "她回复时振动一下" : "她回复时不再振动", icon: "none" });
  },

  // 来电铃声（v1.538.0，微信 设置→新消息通知→来电铃声 同构）：action sheet 选内置三档
  // 即存即预览（选中那档播一遍试听，即用即建即毁不占长生命周期）——下一通她打来即按新档
  // 响铃（chat 页 startCallinRing 读同一档），拨号回铃音是网络侧不受它管
  onRingTone() {
    const keys = Object.keys(RING_NAMES);
    const cur = store.loadRingTone();
    wx.showActionSheet({
      itemList: keys.map((k) => RING_NAMES[k] + (k === cur ? " ✓" : "")),
      success: (res) => {
        const k = keys[res.tapIndex];
        if (!k) return;
        store.saveRingTone(k);
        this.setData({ ringToneName: RING_NAMES[k] });
        // 预览试听（微信选铃声同款）：播一遍选中档，即用即建即毁
        if (this._tonePrev) {
          try { this._tonePrev.destroy(); } catch (e) { /* 已毁 */ }
        }
        this._tonePrev = wx.createInnerAudioContext();
        this._tonePrev.src = "/assets/wechat-chat/" + k + ".wav";
        this._tonePrev.onEnded(() => {
          try { this._tonePrev.destroy(); this._tonePrev = null; } catch (e) { /* 已毁 */ }
        });
        this._tonePrev.onError(() => {
          try { this._tonePrev.destroy(); this._tonePrev = null; } catch (e) { /* 已毁 */ }
        });
        this._tonePrev.play();
      },
      fail() {}
    });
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
  },

  // 长期记忆管理（v1.437.0，ChatGPT 记忆管理同构）：点行进记忆页看全部/删错的/补新的
  onMemories() {
    wx.navigateTo({ url: "/pages/memories/memories" });
  },

  // 他的档案管理（v1.440.0，ChatGPT 记忆管理同构姊妹篇）：点行进档案页看全部/搜/删
  onFacts() {
    wx.navigateTo({ url: "/pages/facts/facts" });
  },

  // 纪念日管理（v1.442.0，倒数日 App 同构）：点行进纪念日页记她该惦记的日子
  onDays() {
    wx.navigateTo({ url: "/pages/days/days" });
  },

  // ---- 聊天数据统计（v1.436.0，QQ/微信年度报告同构）：运行状态区点行开半屏面板， ----
  // 与我的状态面板同款开合动画家族（230ms closing）。面板每次打开都重算（刚聊完回来数据是新的）

  onStatsOpen() {
    if (this._statsCloseTimer) {
      clearTimeout(this._statsCloseTimer);
      this._statsCloseTimer = null;
    }
    this.setData({ statsOpen: true, statsClosing: false, chatStats: stats.compute(store.loadHistory(), Date.now()) });
  },

  onStatsClose() {
    if (!this.data.statsOpen) return;
    this.setData({ statsOpen: false, statsClosing: true });
    this._statsCloseTimer = setTimeout(() => {
      this._statsCloseTimer = null;
      this.setData({ statsClosing: false });
    }, 230);
  },

  // ---- 本轮注入面板（v1.439.0，SillyTavern Prompt Inspector 同构）：运行状态区点行
  // 开半屏面板，看她每轮实际被喂了什么、哪块装上哪块装不下。数据源：chatFlow 最近一轮
  // 内存快照（真实发送过的原料）；进程刚起还没聊过时现场 dry-run 组装一份兜底。
  onInjectOpen() {
    if (this._injectCloseTimer) {
      clearTimeout(this._injectCloseTimer);
      this._injectCloseTimer = null;
    }
    this.setData({ injectOpen: true, injectClosing: false });
    this.computeInject();
  },

  onInjectClose() {
    if (!this.data.injectOpen) return;
    this.setData({ injectOpen: false, injectClosing: true });
    this._injectCloseTimer = setTimeout(() => {
      this._injectCloseTimer = null;
      this.setData({ injectClosing: false });
    }, 230);
  },

  async computeInject() {
    let ing = chatFlow.lastIngredients();
    if (!ing) {
      try {
        ing = await chatFlow.buildPayload(config.loadSettings(), store.loadHistory() || [], null, "", Date.now());
      } catch (e) {
        return;
      }
    }
    const settings = config.loadSettings();
    const r = inject.report(ing.core, ing.softs, settings.sysBudget);
    const d = ing.at ? new Date(ing.at) : new Date();
    const pad = (n) => (n < 10 ? "0" + n : "" + n);
    this.setData({
      injectReport: r,
      injectAt: pad(d.getHours()) + ":" + pad(d.getMinutes())
    });
  },

  // ---- 聊天备份（v1.433.0，微信「聊天记录备份与迁移」同构；ChatGPT-Web/LobeChat 导出导入同款）：
  // 全部 aigf_* 数据键（聊天记录/记忆/档案/世界书/收藏清单…）打包 JSON 转发到微信，从聊天
  // 记录选回文件覆盖恢复。图片等用户目录文件不包含（JSON 装不下二进制），确认弹窗写明——
  // 文字与清单是丢不起的资产，聊天记录/记忆只存在手机，换机或误删全靠这一份。
  onBackup() {
    wx.showActionSheet({
      itemList: ["导出备份到微信", "从微信导入备份"],
      success: (res) => {
        if (res.tapIndex === 0) this.backupExport();
        else this.backupImport();
      }
    });
  },

  backupExport() {
    const info = wx.getStorageInfoSync();
    const data = {};
    backup.pickDataKeys(info.keys).forEach((k) => {
      data[k] = wx.getStorageSync(k);
    });
    const d = new Date();
    const two = (n) => (n < 10 ? "0" + n : "" + n);
    const stamp =
      d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + "_" + two(d.getHours()) + two(d.getMinutes());
    const dir = files.root() + "/aigf_backup";
    const name = "aigf_backup_" + stamp + ".json";
    const json = JSON.stringify(backup.packPayload(data, d.toISOString()));
    fsm.mkdir({
      dirPath: dir,
      recursive: true,
      complete: () => {
        // 旧备份文件回收（cleanDir 家族）：目录里只有备份文件，每次导出清旧只留刚写的，
        // 转发出去的那份在微信服务器/对方聊天记录里，本地不堆积占配额
        fsm.readdir({
          dirPath: dir,
          success: (lr) => {
            ((lr && lr.files) || []).forEach((f) => {
              if (f === name) return; // 同一分钟连发两次：旧份与本次要写的同名，unlink 排在 writeFile 前但完成序不保证——错杀刚写好的份，转发口拿不到文件
              fsm.unlink({ filePath: dir + "/" + f, fail() {} });
            });
          },
          fail() {},
          complete: () => {
            fsm.writeFile({
              filePath: dir + "/" + name,
              data: json,
              success: () => {
                // 备份记账：运行状态区显示上次备份时间/数据量，超 14 天转红提醒（staleDays 同源）。
                // sizeBytes 按 UTF-8 字节记账（v1.684.0，v1.683.0 空间门同族量纲修正）：.length 是
                // 字符数，中文 3 字节/字会低估约 3 倍——现在只写不读，也要留给未来一个真的数
                const rec = { at: d.getTime(), count: Object.keys(data).length, sizeBytes: backup.utf8Bytes(json) };
                storage.set("aigf_backup_meta", rec);
                this.setData({
                  backupLine: "0 天前备份 · " + rec.count + " 类数据",
                  backupStale: false
                });
                wx.shareFileMessage({
                  filePath: dir + "/" + name,
                  fileName: name,
                  fail: () => wx.showToast({ title: "没发出去（文件已留在手机）", icon: "none" })
                });
              },
              fail: () => wx.showToast({ title: "备份写盘失败", icon: "none" })
            });
          }
        });
      }
    });
  },

  backupImport() {
    wx.chooseMessageFromFile({
      count: 1,
      type: "file",
      success: (res) => {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f) return;
        // 大小早退（v1.683.0）：备份是纯文本 JSON，内容全部来自 10MB 上限的 wx 存储，文件
        // 超过 10MB 必然不是本应用的备份——误选大视频整串读进内存白卡死。f.size 现成，先看
        // 再读。
        if ((f.size || 0) > 10 * 1024 * 1024) {
          wx.showToast({
            title: "这份文件太大了，不是本应用的备份文件，没导入",
            icon: "none"
          });
          return;
        }
        fsm.readFile({
          filePath: f.path,
          encoding: "utf8",
          success: (r) => {
            const parsed = backup.parsePayload(r.data);
            if (!parsed.ok) {
              wx.showToast({ title: parsed.error, icon: "none" });
              return;
            }
            const plan = backup.planRestore(parsed.data, wx.getStorageInfoSync().keys);
            const when = parsed.exportedAt ? "，备份时间 " + parsed.exportedAt.slice(0, 10) : "";
            wx.showModal({
              title: "导入备份",
              content:
                "将覆盖现有全部数据（聊天记录、记忆、收藏等 " + parsed.count + " 类" + when +
                "），图片文件不包含。确定导入？",
              confirmText: "覆盖导入",
              confirmColor: "#fa5151",
              success: (m) => {
                if (!m.confirm) return;
                // 空间门（v1.682.0）：恢复是整本覆盖，配额中途炸=前半新账后半旧账混合态。
                // 落地前按键算增量需求（新值比现值大才占新空间，删键只腾不占），需求比剩余
                // 空间大就整口早退——现有数据一个键都没动，失败可重试不损坏。量纲按字节
                // （v1.683.0）：getStorageInfoSync 的 limitSize/currentSize 是 KB（字节），
                // 中文一个字 3 字节 UTF-8，拿 .length 字符数当字节数会把 CJK 重的备份需求
                // 低估约 3 倍，门系统性放行后执行段照样炸成混合态。算不出来
                // （getStorageInfoSync/getStorageSync 异常）就跳过门，交给下面执行段兜。
                try {
                  const info = wx.getStorageInfoSync();
                  let need = 0;
                  Object.keys(plan.write).forEach((k) => {
                    const curVal = wx.getStorageSync(k);
                    const cur = backup.utf8Bytes(JSON.stringify(curVal == null ? "" : curVal));
                    const inc = backup.utf8Bytes(JSON.stringify(plan.write[k]));
                    if (inc > cur) need += inc - cur;
                  });
                  if (need > Math.max(0, info.limitSize - info.currentSize) * 1024) {
                    wx.showToast({
                      title: "手机剩余空间装不下这份备份，恢复不了，现有数据原样保留",
                      icon: "none"
                    });
                    return;
                  }
                } catch (e) {}
                // 执行段逐口查真（v1.682.0）：storage.set/remove 吞错返回 false（平台适配器
                // 边界降级），逐键查返回值，第一个 false 即停——不硬跑完 removes、不「已恢复」
                // 绿灯、不 reLaunch（混合态不能装成恢复成功藏进新账本页），红字说真相。
                let broken = false;
                Object.keys(plan.write).some((k) => {
                  if (!storage.set(k, plan.write[k])) {
                    broken = true;
                    return true;
                  }
                  return false;
                });
                if (!broken) {
                  plan.remove.some((k) => {
                    if (!storage.remove(k)) {
                      broken = true;
                      return true;
                    }
                    return false;
                  });
                }
                if (broken) {
                  wx.showToast({
                    title: "恢复没写完（存储空间不足），现有数据可能剩一半，清出空间后重新导入",
                    icon: "none"
                  });
                  return;
                }
                wx.showToast({ title: "已恢复", icon: "success" });
                setTimeout(() => wx.reLaunch({ url: "/pages/chat/chat" }), 600); // 全页重载，各页回开屏读新账
              }
            });
          },
          fail: () => wx.showToast({ title: "文件读不出来", icon: "none" })
        });
      },
      fail() {}
    });
  }
});
