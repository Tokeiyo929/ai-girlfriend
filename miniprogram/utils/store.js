// 聊天记录持久化（本地 storage）。
const storage = require("../platform/storage");
const tts = require("./tts"); // 她的音色白名单/缺省（v1.526.0）——tts 只依赖 http，无环

const HISTORY_KEY = "aigf_history";
const MAX_KEEP = 500;
const clearListeners = new Set();

function loadHistory() {
  return storage.get(HISTORY_KEY) || [];
}

// 照片即使尚无描述也要保留路径，开屏清理会以账本判断文件是否仍在使用。
function saveHistory(messages) {
  const keep = (messages || [])
    .filter((m) => m && !m.failed && (m.content || (m.role === "user" && m.imgPath)))
    .slice(-MAX_KEEP);
  try {
    storage.set(HISTORY_KEY, keep);
  } catch (e) {
    // storage 满/异常时静默，不影响聊天
  }
}

function clearHistory() {
  storage.remove(HISTORY_KEY);
  clearListeners.forEach((listener) => listener());
}

function onHistoryCleared(listener) {
  clearListeners.add(listener);
  return () => clearListeners.delete(listener);
}

// ---- 心动相册：照片文件存用户目录，清单存 storage ----

const GALLERY_KEY = "aigf_gallery";

function loadGallery() {
  return storage.get(GALLERY_KEY) || [];
}

function saveGallery(list) {
  try {
    storage.set(GALLERY_KEY, list);
  } catch (e) {
    // storage 异常静默，照片文件仍在用户目录
  }
}

// ---- 收藏（v1.189.0，微信长按→收藏同构）：消息副本独立留存，清空聊天不动它 ----

const FAV_KEY = "aigf_favorites";
const MAX_FAVS = 200;

function loadFavorites() {
  return storage.get(FAV_KEY) || [];
}

function saveFavorites(list) {
  try {
    storage.set(FAV_KEY, (list || []).slice(-MAX_FAVS));
  } catch (e) {
    // storage 异常静默
  }
}

// ---- 拍一拍后缀（v1.204.0 aigf_pat_suffix）与她的拍一拍冷却账（v1.265.0 aigf_chat_herpat）：
// v1.528.0 拍一拍全功能退役，两键不迁不读 ----

// ---- 她撤回冷却账（v1.261.0，微信「打了又删」同构）：只存上次出灰字行的时刻，4h 冷却判 ----

const UNSAY_KEY = "aigf_chat_unsay";

function loadUnsayAt() {
  try {
    const v = storage.get(UNSAY_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveUnsayAt(ts) {
  try {
    storage.set(UNSAY_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她发文件卡冷却账（v1.409.0）：独立键跨开关页仍有效，24h 内最多一次
const HERFILE_KEY = "aigf_chat_herfile";

function loadHerFileAt() {
  try {
    const v = storage.get(HERFILE_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveHerFileAt(ts) {
  try {
    storage.set(HERFILE_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她转发链接卡冷却账（v1.416.0）：独立键跨开关页仍有效，48h 内最多一次
const HERLINK_KEY = "aigf_chat_herlink";

function loadHerlinkAt() {
  try {
    const v = storage.get(HERLINK_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveHerlinkAt(ts) {
  try {
    storage.set(HERLINK_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 夜间挂账（v1.303.0）：她在睡觉窗（schedule.isAsleepAt）收到消息不回，挂个账，
// 睡醒后下次打开补回一次。只记 {ts, count}——消息正文已在 aigf_history 里，账只是触发器。
const SLEEP_PENDING_KEY = "aigf_sleep_pending";

function loadSleepPending() {
  try {
    const v = storage.get(SLEEP_PENDING_KEY);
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
      storage.set(SLEEP_PENDING_KEY, { ts: p.ts || 0, count: p.count });
    } else {
      storage.remove(SLEEP_PENDING_KEY);
    }
  } catch (e) {
    // storage 异常静默
  }
}

// 离开挂账（v1.599.0）：回复轮没走完他就离开了聊天页（返回弹栈/杀小程序/杀微信），
// 她的回复一个字没落库，账本尾条停在他说的话上——同睡觉门挂账（v1.303.0）的形状，
// 睡醒补看的离开版：回页尾条还是他、没撤回、没睡着，就补回一次。只记 {ts}——正文
// 已在 aigf_history 里，账只是触发器。
const EXIT_PENDING_KEY = "aigf_exit_pending";

function loadExitPending() {
  try {
    const v = storage.get(EXIT_PENDING_KEY);
    if (v && typeof v === "object" && typeof v.ts === "number" && v.ts > 0) {
      return { ts: v.ts };
    }
  } catch (e) {
    // storage 异常静默
  }
  return null;
}

function saveExitPending(p) {
  try {
    if (p && typeof p.ts === "number" && p.ts > 0) {
      storage.set(EXIT_PENDING_KEY, { ts: p.ts });
    } else {
      storage.remove(EXIT_PENDING_KEY);
    }
  } catch (e) {
    // storage 异常静默
  }
}

// 她主动来电冷却账（v1.267.0）：独立键跨开关页仍有效，24h 内最多一次
const CALLIN_KEY = "aigf_chat_callin";

function loadCallinAt() {
  try {
    const v = storage.get(CALLIN_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveCallinAt(ts) {
  try {
    storage.set(CALLIN_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她分享名片冷却账（v1.268.0）：独立键跨开关页仍有效，48h 内最多一次
const CONTACT_KEY = "aigf_chat_contact";

function loadContactAt() {
  try {
    const v = storage.get(CONTACT_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveContactAt(ts) {
  try {
    storage.set(CONTACT_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她发位置冷却账（v1.269.0）：独立键跨开关页仍有效，24h 内最多一次
const HERLOC_KEY = "aigf_chat_herloc";

function loadHerlocAt() {
  try {
    const v = storage.get(HERLOC_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveHerlocAt(ts) {
  try {
    storage.set(HERLOC_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 她分享歌曲冷却账（v1.270.0）：独立键跨开关页仍有效，36h 内最多一次
const SONG_KEY = "aigf_chat_song";

function loadSongAt() {
  try {
    const v = storage.get(SONG_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveSongAt(ts) {
  try {
    storage.set(SONG_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 作者注释（v1.249.0，SillyTavern Author's Note 同构）：常驻叮嘱每轮注入上下文
const NOTE_KEY = "aigf_author_note";

function loadAuthorNote() {
  return storage.get(NOTE_KEY) || "";
}

function saveAuthorNote(text) {
  try {
    storage.set(NOTE_KEY, String(text || "").trim());
  } catch (e) {
    // storage 异常静默
  }
}

// 世界书（v1.250.0，SillyTavern Lorebook 同构）：「关键词=内容」多行文本，命中才注入
const LORE_KEY = "aigf_lorebook";

function loadLorebook() {
  return storage.get(LORE_KEY) || "";
}

function saveLorebook(text) {
  try {
    storage.set(LORE_KEY, String(text || ""));
  } catch (e) {
    // storage 异常静默
  }
}

// 世界书粘滞账本（v1.256.0，SillyTavern sticky 同构）：{关键词: 剩余在场步数}，
// 激活后下一条消息仍自动在场不用等再提关键词；非对象一律缺省空账本
const LORE_STICKY_KEY = "aigf_lore_sticky";

function loadLoreSticky() {
  try {
    const v = storage.get(LORE_STICKY_KEY);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

function saveLoreSticky(map) {
  try {
    storage.set(LORE_STICKY_KEY, map && typeof map === "object" && !Array.isArray(map) ? map : {});
  } catch (e) {
    // storage 异常静默
  }
}

// 滚动摘要账本（v1.257.0，SillyTavern Summarize 同构）：{ upTo: 已摘要覆盖的消息条数,
// digest: 对话脉络文本 }，窗口外旧对话攒批摘要后常驻注入；非对象一律缺省空账本
const DIGEST_STATE_KEY = "aigf_chat_digest";

function loadDigestState() {
  try {
    const v = storage.get(DIGEST_STATE_KEY);
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

function saveDigestState(state) {
  try {
    storage.set(DIGEST_STATE_KEY, state && typeof state === "object" && !Array.isArray(state) ? state : {});
  } catch (e) {
    // storage 异常静默
  }
}

// ---- 她的语音（v1.207.0，SillyTavern TTS 同构）：开关存布尔，开着时她每轮回复自动转语音挂气泡 ----
const AI_VOICE_KEY = "aigf_ai_voice";

function loadAiVoice() {
  return storage.get(AI_VOICE_KEY) === true;
}

function saveAiVoice(on) {
  try {
    storage.set(AI_VOICE_KEY, on === true);
  } catch (e) {
    // storage 异常静默
  }
  return on === true;
}

// ---- 她的音色（v1.526.0，SillyTavern TTS voice 同构）：独立键即存即生效（同身份预设
// 家族口径），值是官方音色 id（bella/anna/…）；旧账无此键 → 缺省 bella 零行为变化 ----
const TTS_VOICE_KEY = "aigf_tts_voice";

function loadTtsVoice() {
  const v = storage.get(TTS_VOICE_KEY);
  return tts.VOICES.some((x) => x.id === v) ? v : tts.DEFAULT_VOICE;
}

function saveTtsVoice(id) {
  const v = tts.VOICES.some((x) => x.id === id) ? id : tts.DEFAULT_VOICE;
  try {
    storage.set(TTS_VOICE_KEY, v);
  } catch (e) {
    // storage 异常静默
  }
  return v;
}

// ---- 听筒播放语音（v1.227.0，微信 设置→聊天→使用听筒播放语音 同构）：开关存布尔，
// 开着时语音从听筒播放（像打电话），关了走扬声器；语音回放前按档设置即时生效 ----
const EARPIECE_KEY = "aigf_earpiece";

function loadEarpiece() {
  return storage.get(EARPIECE_KEY) === true;
}

function saveEarpiece(on) {
  try {
    storage.set(EARPIECE_KEY, on === true);
  } catch (e) {
    // storage 异常静默
  }
  return on === true;
}

// ---- 消息提示音（v1.534.0，微信 设置→新消息通知→声音 同构）：开关存布尔，默认开
//（微信声音档默认开同款）——她回复落定响短促双音；语音轮不冲突（语音气泡是点播不是自动播，
// 微信语音消息到达也是先通知音再点开） ----
const MSGSOUND_KEY = "aigf_msg_sound";

function loadMsgSound() {
  return storage.get(MSGSOUND_KEY) !== false; // 默认开（微信同款）
}

function saveMsgSound(on) {
  try {
    storage.set(MSGSOUND_KEY, on === true);
  } catch (e) {
    // storage 异常静默
  }
  return on === true;
}

// ---- 消息振动（v1.536.0，微信 设置→新消息通知→振动 同构）：开关存布尔，默认开
//（微信振动档默认开同款）——她回复落定短振一下；只管消息这一档，来电振铃
//（v1.532.0）独立不受它管（微信来电振动也是独立系统行为） ----
const MSGVIBRATE_KEY = "aigf_msg_vibrate";

function loadMsgVibrate() {
  return storage.get(MSGVIBRATE_KEY) !== false; // 默认开（微信同款）
}

function saveMsgVibrate(on) {
  try {
    storage.set(MSGVIBRATE_KEY, on === true);
  } catch (e) {
    // storage 异常静默
  }
  return on === true;
}

// ---- 来电铃声（v1.538.0，微信 设置→新消息通知→来电铃声 同构）：档位存键名字符串，
// 只认内置三档（ring 默认叮咚/ring2 清脆双音/ring3 柔和三音），非法值都归默认——
// 只管「她打来」的响铃档（chat 页来电振铃 v1.532.0 用它），拨号回铃音（v1.535.0）是
// 网络侧嘟嘟不受它管（微信铃声选择也是接听方本地响铃语义） ----
const RINGTONE_KEY = "aigf_ringtone";
const RING_TONES = ["ring", "ring2", "ring3"];

function loadRingTone() {
  const v = storage.get(RINGTONE_KEY);
  return RING_TONES.indexOf(v) >= 0 ? v : "ring"; // 非法/未设都归默认叮咚
}

function saveRingTone(v) {
  const ok = RING_TONES.indexOf(v) >= 0 ? v : "ring";
  try {
    storage.set(RINGTONE_KEY, ok);
  } catch (e) {
    // storage 异常静默
  }
  return ok;
}

// ---- 聊天背景（v1.466.0，微信 右上角→聊天信息→设置当前聊天背景 同构）：图路径存字符串，
// 空串即默认背景；路径挂 /aigf_bg 独立目录（聊天图清账本 cleanDir 不碰它） ----
const CHAT_BG_KEY = "aigf_chatbg";

function loadChatBg() {
  const bg = storage.get(CHAT_BG_KEY);
  return typeof bg === "string" ? bg : "";
}

function saveChatBg(path) {
  const bg = typeof path === "string" ? path : "";
  try {
    storage.set(CHAT_BG_KEY, bg);
  } catch (e) {
    // storage 异常静默
  }
  return bg;
}

// ---- 朋友圈封面（v1.470.0，微信 点封面→换封面 同构）：路径存字符串，空串=自动取
// 我最新动态首图/相册首图的默认口径；路径挂 /aigf_cover 独立目录（清账不碰，同背景口径） ----
const MOMENTS_COVER_KEY = "aigf_moment_cover";

// ---- 朋友圈互动通知账（v1.471.0，微信 朋友圈右上角消息 同构）：她的赞/评/回复决策器
// 每轮把新增明细 append 进来（新头插前，倒序渲染），最多留 50 条裁尾；read 置位即已读，
// 页面用有没有 read:0 判断红点。异常静默同封面账家族 ----
const MOMENT_NOTICE_KEY = "aigf_moment_notice";
const MOMENT_NOTICE_MAX = 50;

function loadMomentNotice() {
  try {
    const arr = storage.get(MOMENT_NOTICE_KEY);
    if (!Array.isArray(arr)) return [];
    return arr.filter(
      (n) => n && typeof n === "object" && typeof n.postId === "string" && typeof n.kind === "string"
    );
  } catch (e) {
    return [];
  }
}

function saveMomentNotice(list) {
  const out = Array.isArray(list) ? list.slice(0, MOMENT_NOTICE_MAX) : [];
  try {
    storage.set(MOMENT_NOTICE_KEY, out);
  } catch (e) {
    // storage 异常静默
  }
  return out;
}

// appendNotice(list, notices)：notices（{postId,kind,text}）转通知条插到账头并裁尾，
// 单独导出方便页面一函数落账
function appendMomentNotice(list, notices) {
  const arr = (Array.isArray(list) ? list : []).slice();
  (Array.isArray(notices) ? notices : []).forEach((n) => {
    if (!n || typeof n.postId !== "string" || typeof n.kind !== "string") return;
    arr.push({
      postId: n.postId,
      kind: n.kind,
      text: typeof n.text === "string" ? n.text : "",
      ts: typeof n.ts === "number" && n.ts > 0 ? n.ts : Date.now(),
      read: 0
    });
  });
  // 账序恒为 ts 倒序（最新在头）：调用方数组顺序无关，页面直接按账序渲染
  arr.sort((a, b) => ((b && b.ts) || 0) - ((a && a.ts) || 0));
  return saveMomentNotice(arr);
}

function markMomentNoticeRead(list) {
  const arr = (Array.isArray(list) ? list : []).map((n) =>
    n && typeof n === "object" ? { postId: n.postId, kind: n.kind, text: n.text, ts: n.ts, read: 1 } : n
  );
  return saveMomentNotice(arr);
}

// dropMomentNoticeByPost(postId)：动态删了消息页对应通知条跟着消失（v1.484.0，
// 微信朋友圈消息 同构），momentsMine.remove 删除成功时调用；返回保存后的账
function dropMomentNoticeByPost(postId) {
  const arr = loadMomentNotice().filter((n) => n.postId !== postId);
  return saveMomentNotice(arr);
}

function loadMomentsCover() {
  const c = storage.get(MOMENTS_COVER_KEY);
  return typeof c === "string" ? c : "";
}

function saveMomentsCover(path) {
  const c = typeof path === "string" ? path : "";
  try {
    storage.set(MOMENTS_COVER_KEY, c);
  } catch (e) {
    // storage 异常静默
  }
  return c;
}

// 上次看过朋友圈的时刻（v1.540.0，微信发现页朋友圈入口红点的「看过」账）：资料页
// 「朋友圈」行红点=她发过新动态（feed 账 at > lastRead）而我还没打开过朋友圈；打开即记
// now 清点。存数字时间戳，非法/未设归 0（首次安装视为还没看过，点一次即清）
const MOMENTS_LAST_READ_KEY = "aigf_moments_last_read";

function loadMomentsLastRead() {
  const v = storage.get(MOMENTS_LAST_READ_KEY);
  return typeof v === "number" && v >= 0 ? v : 0;
}

function saveMomentsLastRead(ts) {
  const t = typeof ts === "number" && ts > 0 ? Math.round(ts) : 0;
  try {
    storage.set(MOMENTS_LAST_READ_KEY, t);
  } catch (e) {
    // storage 异常静默
  }
  return t;
}

// ---- 我的状态（v1.234.0，微信 我→状态 同构）：emoji+文案+时间戳存对象，读时
// 超 24h 惰性过期返回 null（微信同款自动结束）；saveMyStatus(null) 即清除 ----
const MY_STATUS_KEY = "aigf_mystatus";

function loadMyStatus() {
  try {
    const raw = storage.get(MY_STATUS_KEY);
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
      storage.remove(MY_STATUS_KEY);
      return null;
    }
    const rec = { emoji: String(status.emoji), label: String(status.label), ts: Date.now() };
    storage.set(MY_STATUS_KEY, rec);
    return rec;
  } catch (e) {
    return null;
  }
}

// ---- 语音 2 倍速（v1.228.0，微信长按语音条→2倍速播放 同构）：开关存布尔，全局记忆回放速率 ----
const VOICE_FAST_KEY = "aigf_voice_fast";

function loadVoiceFast() {
  return storage.get(VOICE_FAST_KEY) === true;
}

function saveVoiceFast(on) {
  try {
    storage.set(VOICE_FAST_KEY, on === true);
  } catch (e) {
    // storage 异常静默
  }
  return on === true;
}

// ---- 输入草稿（v1.229.0，微信会话草稿同构）：输入一半退出，回来字还在。
// v1.431.2 起调用侧 500ms 防抖（chat.js flushDraft 兜底）——逐键 wx.setStorageSync 是
// 打字线程上的同步写盘，真机输入法直接卡死，本层保持纯存取不掺节流 ----
const DRAFT_KEY = "aigf_draft";

function loadDraft() {
  const v = storage.get(DRAFT_KEY);
  return typeof v === "string" ? v : "";
}

function saveDraft(text) {
  try {
    storage.set(DRAFT_KEY, typeof text === "string" ? text : "");
  } catch (e) {
    // storage 异常静默
  }
}

function clearDraft() {
  try {
    storage.remove(DRAFT_KEY);
  } catch (e) {
    // storage 异常静默
  }
}

// ---- 表情包（v1.191.0，微信表情面板同构）：贴纸清单只存路径，图由聊天页拷进用户目录 ----

const STICKER_KEY = "aigf_stickers";
const MAX_STICKERS = 100;

function loadStickers() {
  return storage.get(STICKER_KEY) || [];
}

function saveStickers(list) {
  try {
    storage.set(STICKER_KEY, (list || []).slice(-MAX_STICKERS));
  } catch (e) {
    // storage 异常静默
  }
}

// 她跟甩表情包冷却账（v1.527.0）：独立键跨开关页仍有效，30min 内最多跟一次
const STICKER_AT_KEY = "aigf_chat_sticker";

function loadStickerAt() {
  try {
    const v = storage.get(STICKER_AT_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveStickerAt(ts) {
  try {
    storage.set(STICKER_AT_KEY, typeof ts === "number" && ts > 0 ? ts : 0);
  } catch (e) {
    // storage 异常静默
  }
}

// ---- 经典表情面板（v1.205.0，微信输入栏笑脸同构）：最近使用只存 emoji 字符，去重前插留最新 ----

const RECENT_EMOJI_KEY = "aigf_recent_emoji";
const MAX_RECENT_EMOJIS = 24;

function loadRecentEmojis() {
  const list = storage.get(RECENT_EMOJI_KEY) || [];
  return list.filter((x) => typeof x === "string");
}

// 点过的去重前插，上限 24（微信同款留最新）；非法入参不动清单
function saveRecentEmoji(emoji) {
  if (typeof emoji !== "string" || !emoji) return loadRecentEmojis();
  const list = [emoji].concat(loadRecentEmojis().filter((x) => x !== emoji)).slice(0, MAX_RECENT_EMOJIS);
  try {
    storage.set(RECENT_EMOJI_KEY, list);
  } catch (e) {
    // storage 异常静默
  }
  return list;
}

// ---- 置顶聊天（v1.414.0，微信 v8.0.24 长按消息→置顶聊天 同构）：会话内手动置顶一条
// 消息，存消息 ts（每个会话只一条，微信同款再置顶新的会顶掉旧的）；置顶条点击跳原文。
// 按位次重排的消息 id 跨会话会漂移（loadHistory 每次重编），ts 落账后删/插都不动——
// 持久账一律按 ts 定位（herpin 决策账同口径）。
// ---- 状态赞（v1.514.0，微信状态卡点赞 同构）：资料页状态卡点「赞」落时刻，
// 24h 内一条状态只赞一次（微信状态 24h 生命周期内赞过的不再响应，换条状态重置）。
const STATUS_LIKE_KEY = "aigf_status_like_at";

function loadStatusLikeAt() {
  try {
    const v = storage.get(STATUS_LIKE_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveStatusLikeAt(ts) {
  const v = typeof ts === "number" && ts > 0 ? ts : 0;
  try {
    storage.set(STATUS_LIKE_KEY, v);
  } catch (e) {
    // storage 异常静默
  }
  return v;
}

const PIN_KEY = "aigf_chat_pin";

function loadPin() {
  try {
    const v = storage.get(PIN_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function savePin(ts) {
  const v = typeof ts === "number" && ts > 0 ? ts : 0;
  try {
    storage.set(PIN_KEY, v);
  } catch (e) {
    // storage 异常静默
  }
  return v;
}

const LAST_SEEN_KEY = "aigf_chat_last_seen";

// 上次看到哪（v1.552.0，微信未读堆定位 同构）：他「贴底看到最新」时刻的账本尾消息 ts。
// 按 ts 不按 id——onLoad 重排 id（"m"+序号）跨会话漂移，账按 ts 定位跨会话稳定（置顶/提醒同口径）。
function loadLastSeen() {
  try {
    const v = storage.get(LAST_SEEN_KEY);
    return typeof v === "number" && v > 0 ? v : 0;
  } catch (e) {
    return 0;
  }
}

function saveLastSeen(ts) {
  const v = typeof ts === "number" && ts > 0 ? ts : 0;
  try {
    storage.set(LAST_SEEN_KEY, v);
  } catch (e) {
    // storage 异常静默
  }
  return v;
}

module.exports = {
  loadHistory, saveHistory, clearHistory, onHistoryCleared,
  loadLastSeen, saveLastSeen,
  loadGallery, saveGallery,
  loadFavorites, saveFavorites,
  loadStickers, saveStickers, loadStickerAt, saveStickerAt,
  loadUnsayAt, saveUnsayAt,
  loadHerFileAt, saveHerFileAt,
  loadHerlinkAt, saveHerlinkAt,
  loadCallinAt, saveCallinAt,
  loadSleepPending, saveSleepPending, loadExitPending, saveExitPending,
  loadContactAt, saveContactAt,
  loadHerlocAt, saveHerlocAt,
  loadSongAt, saveSongAt,
  loadAuthorNote, saveAuthorNote,
  loadLorebook, saveLorebook, loadLoreSticky, saveLoreSticky,
  loadDigestState, saveDigestState,
  loadAiVoice, saveAiVoice, loadTtsVoice, saveTtsVoice,
  loadEarpiece, saveEarpiece,
  loadMsgSound, saveMsgSound,
  loadMsgVibrate, saveMsgVibrate,
  loadRingTone, saveRingTone,
  loadChatBg, saveChatBg,
  loadMomentsCover, saveMomentsCover,
  loadMomentsLastRead, saveMomentsLastRead,
  loadMomentNotice, saveMomentNotice, appendMomentNotice, markMomentNoticeRead, dropMomentNoticeByPost,
  loadMyStatus, saveMyStatus,
  loadVoiceFast, saveVoiceFast,
  loadDraft, saveDraft, clearDraft,
  loadRecentEmojis, saveRecentEmoji,
  loadPin, savePin,
  loadStatusLikeAt, saveStatusLikeAt
};
