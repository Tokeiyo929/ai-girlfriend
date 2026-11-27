// 聊天记录持久化（本地 storage）。

const HISTORY_KEY = "aigf_history";
const MAX_KEEP = 500;
const clearListeners = new Set();

function loadHistory() {
  return wx.getStorageSync(HISTORY_KEY) || [];
}

// 照片即使尚无描述也要保留路径，开屏清理会以账本判断文件是否仍在使用。
function saveHistory(messages) {
  const keep = (messages || [])
    .filter((m) => m && !m.failed && (m.content || (m.role === "user" && m.imgPath)))
    .slice(-MAX_KEEP);
  try {
    wx.setStorageSync(HISTORY_KEY, keep);
  } catch (e) {
    // storage 满/异常时静默，不影响聊天
  }
}

function clearHistory() {
  wx.removeStorageSync(HISTORY_KEY);
  clearListeners.forEach((listener) => listener());
}

function onHistoryCleared(listener) {
  clearListeners.add(listener);
  return () => clearListeners.delete(listener);
}

// ---- 心动相册：照片文件存用户目录，清单存 storage ----

const GALLERY_KEY = "aigf_gallery";

function loadGallery() {
  return wx.getStorageSync(GALLERY_KEY) || [];
}

function saveGallery(list) {
  try {
    wx.setStorageSync(GALLERY_KEY, list);
  } catch (e) {
    // storage 异常静默，照片文件仍在用户目录
  }
}

// ---- 收藏（v1.189.0，微信长按→收藏同构）：消息副本独立留存，清空聊天不动它 ----

const FAV_KEY = "aigf_favorites";
const MAX_FAVS = 200;

function loadFavorites() {
  return wx.getStorageSync(FAV_KEY) || [];
}

function saveFavorites(list) {
  try {
    wx.setStorageSync(FAV_KEY, (list || []).slice(-MAX_FAVS));
  } catch (e) {
    // storage 异常静默
  }
}

// ---- 聊天背景（v1.190.0，微信 设置→聊天背景 同构）：只存图路径，图由设置页拷进用户目录 ----

const BG_KEY = "aigf_chatbg";

function loadChatBg() {
  return wx.getStorageSync(BG_KEY) || "";
}

function saveChatBg(path) {
  try {
    wx.setStorageSync(BG_KEY, path || "");
  } catch (e) {
    // storage 异常静默
  }
}

// ---- 拍一拍后缀（v1.204.0，微信 我→头像→拍一拍 同构）：只存尾巴文字，拍时灰字直接跟在名字后 ----

const PAT_KEY = "aigf_pat_suffix";

function loadPatSuffix() {
  return wx.getStorageSync(PAT_KEY) || "";
}

function savePatSuffix(text) {
  try {
    wx.setStorageSync(PAT_KEY, String(text || "").trim());
  } catch (e) {
    // storage 异常静默
  }
}

// ---- 她撤回冷却账（v1.261.0，微信「打了又删」同构）：只存上次出灰字行的时刻，4h 冷却判 ----

const UNSAY_KEY = "aigf_chat_unsay";

function loadUnsayAt() {
  try {
    const v = wx.getStorageSync(UNSAY_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveUnsayAt(ts) {
  try {
    wx.setStorageSync(UNSAY_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她发红包冷却账（v1.264.0）：独立键跨开关页仍有效，72h 内最多一次
const REDPACKET_KEY = "aigf_chat_redpacket";

function loadRedpacketAt() {
  try {
    const v = wx.getStorageSync(REDPACKET_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveRedpacketAt(ts) {
  try {
    wx.setStorageSync(REDPACKET_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她拍一拍冷却账（v1.265.0）：独立键跨开关页仍有效，6h 内最多一次
const HERPAT_KEY = "aigf_chat_herpat";

function loadHerpatAt() {
  try {
    const v = wx.getStorageSync(HERPAT_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveHerpatAt(ts) {
  try {
    wx.setStorageSync(HERPAT_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她发文件卡冷却账（v1.409.0）：独立键跨开关页仍有效，24h 内最多一次
const HERFILE_KEY = "aigf_chat_herfile";

function loadHerFileAt() {
  try {
    const v = wx.getStorageSync(HERFILE_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveHerFileAt(ts) {
  try {
    wx.setStorageSync(HERFILE_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她转发链接卡冷却账（v1.416.0）：独立键跨开关页仍有效，48h 内最多一次
const HERLINK_KEY = "aigf_chat_herlink";

function loadHerlinkAt() {
  try {
    const v = wx.getStorageSync(HERLINK_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveHerlinkAt(ts) {
  try {
    wx.setStorageSync(HERLINK_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 夜间挂账（v1.303.0）：她在睡觉窗（schedule.isAsleepAt）收到消息不回，挂个账，
// 睡醒后下次打开补回一次。只记 {ts, count}——消息正文已在 aigf_history 里，账只是触发器。
const SLEEP_PENDING_KEY = "aigf_sleep_pending";

function loadSleepPending() {
  try {
    const v = wx.getStorageSync(SLEEP_PENDING_KEY);
    if (v && typeof v === "object" && typeof v.count === "number" && v.count > 0) {
      return { ts: typeof v.ts === "number" ? v.ts : 0, count: v.count };
    }
  } catch (e) {
    // storage 异常静默
  }
  return null;
}

function saveSleepPending(p) {
  try {
    if (p && typeof p.count === "number" && p.count > 0) {
      wx.setStorageSync(SLEEP_PENDING_KEY, { ts: p.ts || 0, count: p.count });
    } else {
      wx.removeStorageSync(SLEEP_PENDING_KEY);
    }
  } catch (e) {
    // storage 异常静默
  }
}

// 她主动来电冷却账（v1.267.0）：独立键跨开关页仍有效，24h 内最多一次
const CALLIN_KEY = "aigf_chat_callin";

function loadCallinAt() {
  try {
    const v = wx.getStorageSync(CALLIN_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveCallinAt(ts) {
  try {
    wx.setStorageSync(CALLIN_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她分享名片冷却账（v1.268.0）：独立键跨开关页仍有效，48h 内最多一次
const CONTACT_KEY = "aigf_chat_contact";

function loadContactAt() {
  try {
    const v = wx.getStorageSync(CONTACT_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveContactAt(ts) {
  try {
    wx.setStorageSync(CONTACT_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她发位置冷却账（v1.269.0）：独立键跨开关页仍有效，24h 内最多一次
const HERLOC_KEY = "aigf_chat_herloc";

function loadHerlocAt() {
  try {
    const v = wx.getStorageSync(HERLOC_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveHerlocAt(ts) {
  try {
    wx.setStorageSync(HERLOC_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她分享歌曲冷却账（v1.270.0）：独立键跨开关页仍有效，36h 内最多一次
const SONG_KEY = "aigf_chat_song";

function loadSongAt() {
  try {
    const v = wx.getStorageSync(SONG_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveSongAt(ts) {
  try {
    wx.setStorageSync(SONG_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她发起转账冷却账（v1.271.0）：独立键跨开关页仍有效，72h 内最多一次
const HERPAY_KEY = "aigf_chat_herpay";

function loadHerpayAt() {
  try {
    const v = wx.getStorageSync(HERPAY_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveHerpayAt(ts) {
  try {
    wx.setStorageSync(HERPAY_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 作者注释（v1.249.0，SillyTavern Author's Note 同构）：常驻叮嘱每轮注入上下文
const NOTE_KEY = "aigf_author_note";

function loadAuthorNote() {
  return wx.getStorageSync(NOTE_KEY) || "";
}

function saveAuthorNote(text) {
  try {
    wx.setStorageSync(NOTE_KEY, String(text || "").trim());
  } catch (e) {
    // storage 异常静默
  }
}

// 世界书（v1.250.0，SillyTavern Lorebook 同构）：「关键词=内容」多行文本，命中才注入
const LORE_KEY = "aigf_lorebook";

function loadLorebook() {
  return wx.getStorageSync(LORE_KEY) || "";
}

function saveLorebook(text) {
  try {
    wx.setStorageSync(LORE_KEY, String(text || ""));
  } catch (e) {
    // storage 异常静默
  }
}

// 世界书粘滞账本（v1.256.0，SillyTavern sticky 同构）：{关键词: 剩余在场步数}，
// 激活后下一条消息仍自动在场不用等再提关键词；非对象一律缺省空账本
const LORE_STICKY_KEY = "aigf_lore_sticky";

function loadLoreSticky() {
  try {
    const v = wx.getStorageSync(LORE_STICKY_KEY);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

function saveLoreSticky(map) {
  try {
    wx.setStorageSync(LORE_STICKY_KEY, map && typeof map === "object" && !Array.isArray(map) ? map : {});
  } catch (e) {
    // storage 异常静默
  }
}

// 滚动摘要账本（v1.257.0，SillyTavern Summarize 同构）：{ upTo: 已摘要覆盖的消息条数,
// digest: 对话脉络文本 }，窗口外旧对话攒批摘要后常驻注入；非对象一律缺省空账本
const DIGEST_STATE_KEY = "aigf_chat_digest";

function loadDigestState() {
  try {
    const v = wx.getStorageSync(DIGEST_STATE_KEY);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

function saveDigestState(state) {
  try {
    wx.setStorageSync(DIGEST_STATE_KEY, state && typeof state === "object" && !Array.isArray(state) ? state : {});
  } catch (e) {
    // storage 异常静默
  }
}

// ---- 她的语音（v1.207.0，SillyTavern TTS 同构）：开关存布尔，开着时她每轮回复自动转语音挂气泡 ----
const AI_VOICE_KEY = "aigf_ai_voice";

function loadAiVoice() {
  return wx.getStorageSync(AI_VOICE_KEY) === true;
}

function saveAiVoice(on) {
  try {
    wx.setStorageSync(AI_VOICE_KEY, on === true);
  } catch (e) {
    // storage 异常静默
  }
  return on === true;
}

// ---- 听筒播放语音（v1.227.0，微信 设置→聊天→使用听筒播放语音 同构）：开关存布尔，
// 开着时语音从听筒播放（像打电话），关了走扬声器；语音回放前按档设置即时生效 ----
const EARPIECE_KEY = "aigf_earpiece";

function loadEarpiece() {
  return wx.getStorageSync(EARPIECE_KEY) === true;
}

function saveEarpiece(on) {
  try {
    wx.setStorageSync(EARPIECE_KEY, on === true);
  } catch (e) {
    // storage 异常静默
  }
  return on === true;
}

// ---- 我的状态（v1.234.0，微信 我→状态 同构）：emoji+文案+时间戳存对象，读时
// 超 24h 惰性过期返回 null（微信同款自动结束）；saveMyStatus(null) 即清除 ----
const MY_STATUS_KEY = "aigf_mystatus";

function loadMyStatus() {
  try {
    const raw = wx.getStorageSync(MY_STATUS_KEY);
    if (!raw || typeof raw !== "object" || !raw.emoji || !raw.label || typeof raw.ts !== "number") return null;
    if (Date.now() - raw.ts > 24 * 60 * 60 * 1000) return null;
    return { emoji: raw.emoji, label: raw.label, ts: raw.ts };
  } catch (e) {
    return null;
  }
}

function saveMyStatus(status) {
  try {
    if (!status || !status.emoji || !status.label) {
      wx.removeStorageSync(MY_STATUS_KEY);
      return null;
    }
    const rec = { emoji: String(status.emoji), label: String(status.label), ts: Date.now() };
    wx.setStorageSync(MY_STATUS_KEY, rec);
    return rec;
  } catch (e) {
    return null;
  }
}

// ---- 语音 2 倍速（v1.228.0，微信长按语音条→2倍速播放 同构）：开关存布尔，全局记忆回放速率 ----
const VOICE_FAST_KEY = "aigf_voice_fast";

function loadVoiceFast() {
  return wx.getStorageSync(VOICE_FAST_KEY) === true;
}

function saveVoiceFast(on) {
  try {
    wx.setStorageSync(VOICE_FAST_KEY, on === true);
  } catch (e) {
    // storage 异常静默
  }
  return on === true;
}

// ---- 输入草稿（v1.229.0，微信会话草稿同构）：输入一半退出，回来字还在——逐键入账 ----
const DRAFT_KEY = "aigf_draft";

function loadDraft() {
  const v = wx.getStorageSync(DRAFT_KEY);
  return typeof v === "string" ? v : "";
}

function saveDraft(text) {
  try {
    wx.setStorageSync(DRAFT_KEY, typeof text === "string" ? text : "");
  } catch (e) {
    // storage 异常静默
  }
}

function clearDraft() {
  try {
    wx.removeStorageSync(DRAFT_KEY);
  } catch (e) {
    // storage 异常静默
  }
}

// ---- 表情包（v1.191.0，微信表情面板同构）：贴纸清单只存路径，图由聊天页拷进用户目录 ----

const STICKER_KEY = "aigf_stickers";
const MAX_STICKERS = 100;

function loadStickers() {
  return wx.getStorageSync(STICKER_KEY) || [];
}

function saveStickers(list) {
  try {
    wx.setStorageSync(STICKER_KEY, (list || []).slice(-MAX_STICKERS));
  } catch (e) {
    // storage 异常静默
  }
}

// ---- 经典表情面板（v1.205.0，微信输入栏笑脸同构）：最近使用只存 emoji 字符，去重前插留最新 ----

const RECENT_EMOJI_KEY = "aigf_recent_emoji";
const MAX_RECENT_EMOJIS = 24;

function loadRecentEmojis() {
  const list = wx.getStorageSync(RECENT_EMOJI_KEY) || [];
  return list.filter((x) => typeof x === "string");
}

// 点过的去重前插，上限 24（微信同款留最新）；非法入参不动清单
function saveRecentEmoji(emoji) {
  if (typeof emoji !== "string" || !emoji) return loadRecentEmojis();
  const list = [emoji].concat(loadRecentEmojis().filter((x) => x !== emoji)).slice(0, MAX_RECENT_EMOJIS);
  try {
    wx.setStorageSync(RECENT_EMOJI_KEY, list);
  } catch (e) {
    // storage 异常静默
  }
  return list;
}

// ---- 聊天字号（v1.196.0，微信 设置→聊天→字体大小 同构）：存档位 0-4，rpx 映射两边共用 ----

const FONT_KEY = "aigf_fontsize";
// 微信同款五档：小/标准/大/超大/特大（标准 30rpx 即现状默认）
const FONT_SIZES = [26, 30, 34, 38, 42];
const FONT_LABELS = ["小", "标准", "大", "超大", "特大"];

function loadFontSize() {
  const v = wx.getStorageSync(FONT_KEY);
  return (typeof v === "number" && v >= 0 && v <= 4) ? v : 1;
}

function saveFontSize(level) {
  try {
    const n = Number(level);
    wx.setStorageSync(FONT_KEY, (n >= 0 && n <= 4) ? Math.round(n) : 1);
  } catch (e) {
    // storage 异常静默
  }
}

// ---- 置顶聊天（v1.414.0，微信 v8.0.24 长按消息→置顶聊天 同构）：会话内手动置顶一条
// 消息，存消息 ts（每个会话只一条，微信同款再置顶新的会顶掉旧的）；置顶条点击跳原文。
// 按位次重排的消息 id 跨会话会漂移（loadHistory 每次重编），ts 落账后删/插都不动——
// 持久账一律按 ts 定位（herpin 决策账同口径）。
const PIN_KEY = "aigf_chat_pin";

function loadPin() {
  try {
    const v = wx.getStorageSync(PIN_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function savePin(ts) {
  const v = typeof ts === "number" && ts > 0 ? ts : 0;
  try {
    wx.setStorageSync(PIN_KEY, v);
  } catch (e) {
    // storage 异常静默
  }
  return v;
}

module.exports = {
  loadHistory, saveHistory, clearHistory, onHistoryCleared,
  loadGallery, saveGallery,
  loadFavorites, saveFavorites,
  loadChatBg, saveChatBg,
  loadStickers, saveStickers,
  loadFontSize, saveFontSize, FONT_SIZES, FONT_LABELS,
  loadPatSuffix, savePatSuffix,
  loadUnsayAt, saveUnsayAt,
  loadRedpacketAt, saveRedpacketAt,
  loadHerFileAt, saveHerFileAt,
  loadHerlinkAt, saveHerlinkAt,
  loadHerpatAt, saveHerpatAt,
  loadCallinAt, saveCallinAt,
  loadSleepPending, saveSleepPending,
  loadContactAt, saveContactAt,
  loadHerlocAt, saveHerlocAt,
  loadSongAt, saveSongAt,
  loadHerpayAt, saveHerpayAt,
  loadAuthorNote, saveAuthorNote,
  loadLorebook, saveLorebook, loadLoreSticky, saveLoreSticky,
  loadDigestState, saveDigestState,
  loadAiVoice, saveAiVoice,
  loadEarpiece, saveEarpiece,
  loadMyStatus, saveMyStatus,
  loadVoiceFast, saveVoiceFast,
  loadDraft, saveDraft, clearDraft,
  loadRecentEmojis, saveRecentEmoji,
  loadPin, savePin
};
