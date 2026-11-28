"use strict";
const storage = require("../platform/storage");

// 微信「置顶聊天消息」（v1.414.0，微信 v8.0.24 长按消息→置顶聊天 同构）：会话里可以
// 把某条消息置顶，聊天页顶部出一条「置顶聊天」条，点击跳到那条消息，每个会话同时只有
// 一条置顶（再置顶新的会顶掉旧的）。我的侧是手动菜单操作（chat 页长按→置顶聊天）；
// 她的侧在这里：真实微信里置顶是她自己窗口里的私人动作，我看不见她的置顶条——但她
// 置顶了会自然说出来（「我把你那句置顶了怕忘」），同构为注入块消费。她置顶的是我的
// 「要紧事」消息（约定/叮嘱/日子），看到后掷一次情绪档位概率，终身一次（同 hermoments
// 一把尺：进决策就落墓碑，永不重掷——她不会今天置顶明天又补顶）。纯函数 Node 可测。
//
// 豁免说明写死在源码：①置顶是窗口私有态，她的置顶不在我这边渲染任何 UI（物理一致，
// 只有注入文案）；②每个会话只允许一条置顶（微信同款），她置顶新的会顶掉旧的（旧的
// 早进墓碑不重复决策）；③聊天页窗口分页（v1.210.0）下她只决策「账本里可见的近期」，
// 决策账只扫窗口近段，翻不到的历史不补。

const KEY = "aigf_herpin";
const mood = require("./mood");

// 「要紧事」词表：约定/叮嘱/日子/节点——她的画师+恋人口吻里这些怕忘的事才置顶。
// 窄词表防误中（同 hermoments/herreply 词表纪律），不收单字宽词。
const PIN_RE = /(记得|别忘|说好了|约好|不见不散|等你来接|到时候|生日|周年|纪念日|领证|体检|面试)/;

const PIN_MIN_MS = 10 * 60 * 1000; // 发出至少 10 分钟她才「看到」（秒置顶像机器人盯屏，同 hermoments 一把尺）
const PIN_MAX_MS = 72 * 60 * 60 * 1000; // 超 72h 旧消息不补置顶（往事翻旧账很怪）
const PIN_PRE_CAP = 300; // 墓碑账上限（FIFO 淘汰最老，防无限膨胀）
const PREVIEW_LEN = 18; // 注入里的消息预览截断（微信置顶条同款短预览口径）

// 情绪档位概率：置顶比点赞重（是「记住这件事」的表态）但不用说话，比评论轻；
// upset 恒 0——气头上还把你说的要紧事置顶很假。
const PIN_CHANCE = { flat: 0.06, low: 0.04, good: 0.1, happy: 0.12, upset: 0 };

function blankAcc() {
  return { cur: null, decided: {}, served: 0 };
}

// 消息定位键：账本消息 id 是 onLoad 按位次重排的（chat.js loadHistory），跨会话会漂移；
// ts 是落账时的真实时间戳，删/插都不动，持久账一律按 ts 定位消息。
function keyOf(m) {
  return m && typeof m.ts === "number" && m.ts > 0 ? String(m.ts) : "";
}

function trimDecided(map) {
  const keys = Object.keys(map);
  if (keys.length <= PIN_PRE_CAP) return map;
  const drop = keys.length - PIN_PRE_CAP;
  keys.sort();
  for (let i = 0; i < drop; i += 1) delete map[keys[i]];
  return map;
}

// 消息预览（微信置顶条同款短预览）：媒体消息用占位，文字截 18 字带省略号
function previewOf(m) {
  if (!m) return "";
  if (m.recalled) return "";
  if (m.imgPath) return "[图片]";
  if (m.voicePath) return m.content && m.content !== "[语音]" ? m.content : "[语音]";
  if (m.videoPath) return "[视频]";
  if (m.red) return "[红包]";
  if (m.pay) return "[转账]";
  if (m.file) return "[文件]";
  if (m.contact) return "[名片]";
  const t = (m.content || "").trim();
  if (!t) return "";
  return t.length > PREVIEW_LEN ? t.slice(0, PREVIEW_LEN) + "…" : t;
}

// 决策（纯函数，不改入参）：扫我的消息里最新一条「未决策的要紧事」，进决策落墓碑，
// 掷中落置顶（顶掉旧的）。一次 tick 只决策一条——她不会一轮里连顶两件往事。
// messages 是账本近段（chatFlow buildPayload 的 history）；rng 缺省 Math.random 生产路径。
function tick(acc, messages, opts) {
  const o = opts || {};
  const now = typeof o.now === "number" && o.now > 0 ? o.now : Date.now();
  const rng = typeof o.rng === "function" ? o.rng : Math.random;
  const tier = o.tier || "flat";
  const a = blankAcc();
  a.served = acc && acc.served ? 1 : 0;
  a.cur = acc && acc.cur && typeof acc.cur === "object" && acc.cur.key
    ? { key: acc.cur.key, ts: acc.cur.ts, preview: acc.cur.preview || "" }
    : null;
  if (acc && acc.decided && typeof acc.decided === "object") {
    Object.keys(acc.decided).forEach((k) => {
      a.decided[k] = 1;
    });
  }
  const list = Array.isArray(messages) ? messages : [];
  // 最新往前找第一条未决策的「要紧事」（时间窗内、非撤回、有预览）
  let target = null;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (!m || m.role !== "user" || m.recalled) continue;
    const k = keyOf(m);
    if (!k || a.decided[k]) continue;
    const age = now - (m.ts || 0);
    if (age < PIN_MIN_MS || age > PIN_MAX_MS) continue;
    if (!PIN_RE.test(m.content || "")) continue;
    target = m;
    break;
  }
  if (!target) return { acc: a, changed: false, rolled: false };
  a.decided[keyOf(target)] = 1; // 进决策就定案（顶或不顶都落墓碑，永不重掷）
  trimDecided(a.decided);
  if (a.cur) a.decided[a.cur.key] = 1; // 旧置顶消息永久定案，防顶掉后回滚重掷
  const p = typeof PIN_CHANCE[tier] === "number" ? PIN_CHANCE[tier] : PIN_CHANCE.flat;
  if (rng() < p) {
    a.cur = { key: keyOf(target), ts: now, preview: previewOf(target) }; // 微信同款：顶新的替旧的
    a.served = 0; // 新置顶要重新注入（旧置顶的 served 是旧文案的账，跟着换）
    return { acc: a, changed: true, rolled: true };
  }
  return { acc: a, changed: false, rolled: true }; // 没中也是决策（墓碑落账）
}

// 注入块文案（同 sport.blockText 口径）：她置顶了我说的要紧事。served 已注入或无置顶
// 静默。
function blockText(acc) {
  const a = acc || {};
  if (!a.cur || !a.cur.preview || a.served) return "";
  return (
    "你把他说的「" +
    a.cur.preview +
    "」那条消息置顶了（长按→置顶聊天，怕忘了这件事）——他提起来就自然接，别装不知道"
  );
}

// ---- wx 编排层（chatFlow 注入链用，Node 测试走纯函数）----
function load() {
  try {
    const v = storage.get(KEY);
    return v && typeof v === "object" ? v : null;
  } catch (e) {
    return null;
  }
}

function save(acc) {
  try {
    storage.set(KEY, acc);
  } catch (e) {}
}

// 注入块（chatFlow sysSofts 用）：过决策账 → 有新置顶未注入才出一句话，注完 served
// 落库不重复（同 feed.block/sport.block 的 served 闭环）。
function block(messages, now) {
  const t = now || Date.now();
  const acc = load();
  let cur = acc || blankAcc();
  const tier = mood.moodTier(mood.loadMood(t)).key;
  const r = tick(cur, messages, { now: t, tier: tier });
  if (r.rolled) cur = r.acc; // 决策过就落账（命中落置顶/没中落墓碑，两边都是定案）
  const text = blockText(cur);
  // served 闭环跨两种来源：本轮新决策（r.rolled）与历史命中还没注入（seeding cur.served=0
  // 且本轮无新目标）——只要出了文案就落 served，绝不重复；没中落墓碑也照落账
  if (text) cur.served = 1;
  if (r.rolled || text) save(cur);
  return text;
}

module.exports = {
  KEY: KEY,
  PIN_RE: PIN_RE,
  PIN_MIN_MS: PIN_MIN_MS,
  PIN_MAX_MS: PIN_MAX_MS,
  PIN_PRE_CAP: PIN_PRE_CAP,
  PREVIEW_LEN: PREVIEW_LEN,
  PIN_CHANCE: PIN_CHANCE,
  blankAcc: blankAcc,
  previewOf: previewOf,
  tick: tick,
  blockText: blockText,
  load: load,
  save: save,
  block: block
};
