// 情绪状态引擎（v1.2.0 地基）：状态结构 + 持久化 + 时间衰减回基线。
// 取向（情感计算通行做法）：valence（心情好坏）× energy（活力）两轴 + closeness（亲密度，长线慢变量）；
// 衰减用指数回基线（虚拟宠物类的成熟模式）：距上次更新的时间越久，越靠近她的性格基线。
// 铁律：不开心比开心留得久（负向半衰期更长）——对应人设「和好了也不记隔夜仇，但和好要过程」。

const MOOD_KEY = "aigf_mood";

// 数值域
const V_MIN = -1;
const V_MAX = 1; // valence 心情好坏
const E_MIN = 0;
const E_MAX = 1; // energy 活力
const C_MIN = 0;
const C_MAX = 100; // closeness 亲密度（长线，不随单条消息大起大落）

// 她的性格基线（锚点）：温柔底色、平和偏暖、有自己生活的人不是永远亢奋。
// 与人设「反迎合」一致：基线不给满分开心， her 情绪有下探空间也有上探空间。
const BASELINE = { valence: 0.2, energy: 0.6, closeness: 30 };

// 衰减半衰期（ms）：隔多久状态离基线的距离减半。
// 开心 6h、不开心 14h、活力 5h；closeness 是长线不衰减（v1.2.9 再做它的演化）。
const HALF_LIFE_POS = 6 * 3600 * 1000;
const HALF_LIFE_NEG = 14 * 3600 * 1000;
const HALF_LIFE_ENERGY = 5 * 3600 * 1000;

// 单次事件变化上限（防一条消息把她从暴怒打到心动，v1.2.1 评估器遵守）
const CAP = { dv: 0.35, de: 0.3, dc: 2 };

// 事件账本容量：只留最近几条（v1.2.6 起给记忆/翻旧账用）
const EVENTS_MAX = 8;

// 衰减计算封顶时长：超过 7 天按 7 天算（防 pow 溢出，也符合「隔一周早该消气了」）
const DECAY_CAP_MS = 7 * 24 * 3600 * 1000;

function defaultMood(nowTs) {
  return {
    valence: BASELINE.valence,
    energy: BASELINE.energy,
    closeness: BASELINE.closeness,
    updatedAt: nowTs || Date.now(),
    events: []
  };
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

function clampMood(m) {
  return {
    valence: clamp(Number(m.valence) || 0, V_MIN, V_MAX),
    energy: clamp(Number(m.energy) || 0, E_MIN, E_MAX),
    closeness: clamp(Number(m.closeness) || 0, C_MIN, C_MAX),
    updatedAt: Number(m.updatedAt) || Date.now(),
    events: Array.isArray(m.events) ? m.events.slice(-EVENTS_MAX) : []
  };
}

// 半衰期按偏移方向选：高于基线（开心/亢奋）用正向半衰期，低于基线用负向的。
function halfLifeFor(dim, current, baseline) {
  if (dim === "energy") return HALF_LIFE_ENERGY;
  if (dim === "valence") return current >= baseline ? HALF_LIFE_POS : HALF_LIFE_NEG;
  return HALF_LIFE_POS;
}

// 时间衰减：所有维度向基线指数回归。返回新对象（不改入参）。
// dt ≤ 0 或已处基线时原样返回（updatedAt 仍刷新，避免反复算 pow）。
function decayMood(m, nowTs) {
  const now = nowTs || Date.now();
  const dt = Math.min(DECAY_CAP_MS, Math.max(0, now - (m.updatedAt || now)));
  const out = clampMood(m);
  if (dt <= 0) return out;
  const dims = ["valence", "energy", "closeness"];
  for (let i = 0; i < dims.length; i += 1) {
    const d = dims[i];
    const base = BASELINE[d];
    const cur = out[d];
    const off = cur - base;
    if (Math.abs(off) < 1e-6) continue;
    const half = halfLifeFor(d, cur, base);
    const factor = Math.pow(0.5, dt / half);
    out[d] = clamp(base + off * factor, d === "valence" ? V_MIN : d === "energy" ? E_MIN : C_MIN, d === "valence" ? V_MAX : d === "energy" ? E_MAX : C_MAX);
  }
  out.updatedAt = now;
  return out;
}

// 应用一次变化量：{dv, de, dc}（可缺省），带单次上限、clamp、事件入账。
// why 是给人看的原因（评估器写），src 区分 rule/llm/drift/absence。
function applyDelta(m, delta, nowTs, meta) {
  const now = nowTs || Date.now();
  const out = decayMood(m, now); // 先衰减再叠加，保证时间账不乱
  const dv = clamp(Number(delta && delta.dv) || 0, -CAP.dv, CAP.dv);
  const de = clamp(Number(delta && delta.de) || 0, -CAP.de, CAP.de);
  const dc = clamp(Number(delta && delta.dc) || 0, -CAP.dc, CAP.dc);
  out.valence = clamp(out.valence + dv, V_MIN, V_MAX);
  out.energy = clamp(out.energy + de, E_MIN, E_MAX);
  out.closeness = clamp(out.closeness + dc, C_MIN, C_MAX);
  out.updatedAt = now;
  if (dv || de || dc) {
    out.events = (out.events || [])
      .concat([{ t: now, dv, de, dc, why: (meta && meta.why) || "", src: (meta && meta.src) || "rule" }])
      .slice(-EVENTS_MAX);
  }
  return out;
}

// ---- 持久化（wx storage；读取时校验/补默认，脏数据不炸）----

function loadMood(nowTs) {
  const raw = wx.getStorageSync(MOOD_KEY);
  if (!raw || typeof raw !== "object") return defaultMood(nowTs);
  return clampMood(raw);
}

function saveMood(m) {
  try {
    wx.setStorageSync(MOOD_KEY, clampMood(m));
  } catch (e) {
    // storage 异常静默：情绪状态丢了也不能影响聊天
  }
}

// 读 + 衰减 + 存：页面/请求前 tick 一次即可（v1.2.2 起漂移也挂在这）
function refreshMood(nowTs) {
  const m = decayMood(loadMood(nowTs), nowTs);
  saveMood(m);
  return m;
}

function resetMood() {
  wx.removeStorageSync(MOOD_KEY);
}

module.exports = {
  MOOD_KEY,
  BASELINE,
  CAP,
  EVENTS_MAX,
  defaultMood,
  clampMood,
  decayMood,
  applyDelta,
  loadMood,
  saveMood,
  refreshMood,
  resetMood
};
