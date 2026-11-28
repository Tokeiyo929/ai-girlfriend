const storage = require("../platform/storage");
const http = require("../platform/http");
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
// 开心 6h、不开心 14h、活力 5h；closeness 是长线：按「周」缓慢冷却（v1.2.9），
// 几天不联系关系不会凉，几周不联系才会生分一点。
const HALF_LIFE_POS = 6 * 3600 * 1000;
const HALF_LIFE_NEG = 14 * 3600 * 1000;
const HALF_LIFE_ENERGY = 5 * 3600 * 1000;
const HALF_LIFE_CLOSENESS = 14 * 24 * 3600 * 1000;

// 单次事件变化上限（防一条消息把她从暴怒打到心动，v1.2.1 评估器遵守）
const CAP = { dv: 0.35, de: 0.3, dc: 2 };
// 滚动 1 小时同向累计上限（v1.2.5 惯性）：连环夸/连环怼都不能无限推
const RATE = { dv: 0.5, de: 0.4, dc: 3 };
const RATE_WINDOW = 3600 * 1000;
// 档位滞回带宽（v1.2.5）：换档要明显越过边界，防在边界上一夸一怼来回横跳
const HYST = 0.06;

// 事件账本容量：只留最近几条（v1.2.6 起给记忆/翻旧账用）
const EVENTS_MAX = 8;

// 衰减计算封顶时长：超过 30 天按 30 天算（防 pow 溢出；closeness 的 14 天半衰期也需要更长窗口）
const DECAY_CAP_MS = 30 * 24 * 3600 * 1000;

function defaultMood(nowTs) {
  return {
    valence: BASELINE.valence,
    energy: BASELINE.energy,
    closeness: BASELINE.closeness,
    updatedAt: nowTs || Date.now(),
    events: [],
    tier: 1 // 基线 valence 0.2 落在「心情不错」档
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
    events: Array.isArray(m.events) ? m.events.slice(-EVENTS_MAX) : [],
    tier: typeof m.tier === "number" ? m.tier : -1, // -1 = 旧档位无滞回
    life: m.life && typeof m.life === "object"
      ? { at: Number(m.life.at) || 0, bucket: Number(m.life.bucket) || 0, count: Number(m.life.count) || 0 }
      : null
  };
}

// 半衰期按偏移方向选：高于基线（开心/亢奋）用正向半衰期，低于基线用负向的。
// closeness 走自己的周级半衰期。
function halfLifeFor(dim, current, baseline) {
  if (dim === "energy") return HALF_LIFE_ENERGY;
  if (dim === "closeness") return HALF_LIFE_CLOSENESS;
  if (dim === "valence") return current >= baseline ? HALF_LIFE_POS : HALF_LIFE_NEG;
  return HALF_LIFE_POS;
}

// 关系越好心态底色越好（v1.2.9）：closeness 30→100 把 valence 基线抬 0→+0.07；
// 关系冷淡（0→30）压 0→-0.03。幅度刻意小：关系影响底色，不接管心情。
function closenessShift(c) {
  const x = (typeof c === "number" ? c : 30) - 30; // 注意 0 是合法值，不能用 || 兜底
  return x > 0 ? (x / 70) * 0.07 : (x / 30) * 0.03;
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
    const base = d === "valence" ? BASELINE.valence + closenessShift(out.closeness) : BASELINE[d];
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

// 应用一次变化量：{dv, de, dc}（可缺省），带单次上限、滚动小时限幅、clamp、事件入账。
// why 是给人看的原因（评估器写），src 区分 rule/llm/drift/absence。
function applyDelta(m, delta, nowTs, meta) {
  const now = nowTs || Date.now();
  const out = decayMood(m, now); // 先衰减再叠加，保证时间账不乱
  let dv = clamp(Number(delta && delta.dv) || 0, -CAP.dv, CAP.dv);
  let de = clamp(Number(delta && delta.de) || 0, -CAP.de, CAP.de);
  let dc = clamp(Number(delta && delta.dc) || 0, -CAP.dc, CAP.dc);
  // 滚动小时限幅：1 小时内同向累计不超过 RATE（反向回调不受此限）
  const hourAgo = now - RATE_WINDOW;
  const sums = { dv: 0, de: 0, dc: 0 };
  for (let i = 0; i < (out.events || []).length; i += 1) {
    const e = out.events[i];
    if ((e.t || 0) >= hourAgo) {
      sums.dv += e.dv || 0;
      sums.de += e.de || 0;
      sums.dc += e.dc || 0;
    }
  }
  dv = limitRate(sums.dv, dv, RATE.dv);
  de = limitRate(sums.de, de, RATE.de);
  dc = limitRate(sums.dc, dc, RATE.dc);
  // 亲密度效应（v1.2.9）：越亲近，甜言越见效、伤害也越疼（真实关系都是这样）
  const cl = out.closeness || 30;
  if (dv > 0 && (meta && meta.src) !== "drift") dv = clamp(dv * (1 + (cl - 30) / 200), -CAP.dv, CAP.dv);
  else if (dv < 0) dv = clamp(dv * (1 + (cl - 30) / 150), -CAP.dv, CAP.dv);
  out.valence = clamp(out.valence + dv, V_MIN, V_MAX);
  out.energy = clamp(out.energy + de, E_MIN, E_MAX);
  out.closeness = clamp(out.closeness + dc, C_MIN, C_MAX);
  out.updatedAt = now;
  if (dv || de || dc) {
    out.events = (out.events || [])
      .concat([{ t: now, dv, de, dc, why: (meta && meta.why) || "", src: (meta && meta.src) || "rule" }])
      .slice(-EVENTS_MAX);
  }
  // 道歉销账：把指定的旧事件标记为已解开（ok），她不再记这笔
  if (meta && meta.resolveTs != null) {
    out.events = (out.events || []).map((e) =>
      e && e.t === meta.resolveTs && !e.ok ? Object.assign({}, e, { ok: true }) : e
    );
  }
  return out;
}

// 同向滚动限幅：已有正向累计时正向增量受限；负向同理。反向变化不拦。
function limitRate(sums, d, rate) {
  if (d > 0 && sums >= 0) return Math.max(0, Math.min(d, rate - sums));
  if (d < 0 && sums <= 0) return Math.min(0, Math.max(d, -rate - sums));
  return d;
}

// ---- 规则评估器（v1.2.1）：用户消息 → 情绪变化量（有原因的部分）----
// 规则优先零成本；LLM 精评是 v1.2.7 的兜底。所有 delta 都会再过 applyDelta 的单次上限。
// 关键难点：「我烦/好累」是倾诉（她心疼），「你烦/闭嘴」是怼她（她受伤）——必须按人称分。

const RULES = [
  {
    name: "甜言",
    re: /喜欢你|爱你|想你|好帅|好棒|你好厉害|真厉害|真棒|辛苦了|抱抱|亲亲|宝贝|老婆|老公爱你|么么哒|晚安好梦|早安/,
    dv: 0.18, de: 0.12, dc: 0.5, why: "他的甜言蜜语"
  },
  {
    name: "夸她",
    re: /你.{0,4}(好|真|太|那么)(好看|漂亮|美|可爱|温柔|贴心|懂事|有趣)|好好看|怎么这么可爱|眼光真好|今天也好看/,
    dv: 0.22, de: 0.1, dc: 0.5, why: "他夸你了"
  },
  {
    name: "怼她",
    re: /你(好|真|太|怎么这么)(烦|吵|啰嗦|烦人|讨厌|没用|蠢|傻)|你闭嘴|滚|废物|跟你说话真累|懒得理你|不想理你/,
    dv: -0.3, de: 0.12, dc: -1, why: "他冲你发火"
  },
  {
    name: "敷衍",
    re: /^(哦+|嗯+|噢|呵|行|好吧|哦哦|嗯嗯|随便|无所谓|额|呵呵)\s*[。.！!～~]*$/,
    dv: -0.1, de: -0.06, dc: -0.3, why: "他敷衍你"
  },
  {
    name: "道歉",
    re: /对不起|抱歉|我的错|我错了|原谅我|别生气了|是我不好/,
    dv: 0.15, de: -0.05, dc: 0.3, why: "他道歉了"
  },
  {
    name: "倾诉",
    re: /我(好|太|真的|真的)(累|难|烦|难受到底|emo|丧|低落|难过|委屈|压力)|烦死了|累死了|压力大|加班|不高兴|好难受|睡不着|失眠|又被骂|被批/,
    dv: -0.06, de: -0.12, dc: 0.4, why: "他跟你倒苦水"
  },
  {
    name: "担心",
    re: /我(生病|发烧|感冒|不舒服|头晕|难受得不行)|去医院|生病了|发烧了|感冒了/,
    dv: -0.12, de: 0.06, dc: 0.4, why: "他身体不舒服，你担心他"
  },
  {
    name: "好消息",
    re: /(太好了|太棒了|成功了|搞定了|通过了|涨|发了|中了)|哈哈哈哈+|哈哈[啊a]+|乐死|美死|爽/,
    dv: 0.12, de: 0.12, dc: 0.2, why: "他有好消息"
  },
  {
    name: "撩她",
    re: /想你抱|想亲|亲一口|要抱抱|勾引|喜欢你的(声音|笑)|想在|今晚|被窝|抱你/,
    dv: 0.15, de: 0.15, dc: 0.4, why: "他撩你"
  }
];

// 纯函数：一条用户消息 → {dv, de, dc, why, src} 或 null（无情绪信号）。
// 多类命中时叠加（why 拼接），交给 applyDelta 兜底限幅。
function appraiseMessage(text) {
  const s = String(text || "").trim();
  if (!s) return null;
  let dv = 0, de = 0, dc = 0;
  const whys = [];
  for (let i = 0; i < RULES.length; i += 1) {
    const r = RULES[i];
    if (r.re.test(s)) {
      dv += r.dv; de += r.de; dc += r.dc;
      whys.push(r.why);
    }
  }
  if (!whys.length) return null;
  return { dv, de, dc, why: whys.join("；"), src: "rule" };
}

// ---- 自主漂移（v1.2.2）：没有原因，她自己的心情也会动 ----
// 1) 昼夜节律：能量和心态有个随时段的自然位置（深夜困且容易 emo、早起淡淡起床气、晚上最放松话多）。
// 2) 随机微波动：心情自己晃一下。
// 都不记事件账本（无缘由）；拉力 = max(按时间半衰期, 保底比例)，让夜里聊天很快有困意、
// 隔夜回来直接到位。

// 时段 → {energy: 能量目标, vBias: valence 微偏移}（小时用本地时间）
function circadian(hour) {
  if (hour >= 0 && hour < 6) return { energy: 0.18, vBias: -0.1 }; // 深夜：困，容易丧
  if (hour < 9) return { energy: 0.45, vBias: -0.05 }; // 早起：起床气边缘
  if (hour < 13) return { energy: 0.62, vBias: 0 };
  if (hour < 15) return { energy: 0.5, vBias: 0 }; // 午后：饭困
  if (hour < 19) return { energy: 0.66, vBias: 0 };
  if (hour < 23) return { energy: 0.72, vBias: 0 }; // 晚上：最放松
  return { energy: 0.4, vBias: -0.08 }; // 23点后：困意上来
}

const CIRCADIAN_HALF_ENERGY = 2 * 3600 * 1000; // 能量向时段目标回归的半衰期
const CIRCADIAN_HALF_VALENCE = 3 * 3600 * 1000;
const PULL_FLOOR_ENERGY = 0.1; // 每次 tick 保底拉 10%，隔夜/夜聊很快到位
const PULL_FLOOR_VALENCE = 0.06;

// 漂移一步（不记事件）：返回新对象。dtMs 可显式传（refreshMood 里 decayMood 会刷新
// updatedAt，原始时间差必须先算好带进来，否则时间拉力永远只剩保底值）。
function driftTick(m, nowTs, rng, dtMs) {
  const now = nowTs || Date.now();
  const r = rng || Math.random;
  const out = clampMood(m);
  const dt = dtMs != null
    ? Math.min(DECAY_CAP_MS, Math.max(0, dtMs))
    : Math.min(DECAY_CAP_MS, Math.max(0, now - (m.updatedAt || now)));
  const c = circadian(new Date(now).getHours());
  const kE = Math.max(PULL_FLOOR_ENERGY, 1 - Math.pow(0.5, dt / CIRCADIAN_HALF_ENERGY));
  const kV = Math.max(PULL_FLOOR_VALENCE, 1 - Math.pow(0.5, dt / CIRCADIAN_HALF_VALENCE));
  out.energy = clamp(out.energy + (c.energy - out.energy) * kE, E_MIN, E_MAX);
  out.valence = clamp(out.valence + (BASELINE.valence + c.vBias - out.valence) * kV, V_MIN, V_MAX);
  // 随机微波动：没有原因
  out.valence = clamp(out.valence + (r() - 0.5) * 0.12, V_MIN, V_MAX);
  out.energy = clamp(out.energy + (r() - 0.5) * 0.08, E_MIN, E_MAX);
  out.updatedAt = now;
  return out;
}

// ---- 心情档位与表达（v1.2.3）：她现在的状态决定她怎么说话 ----
// 连续 valence 切成 5 档；「平淡」档不注入任何东西（默认人设语感就是平淡态，
// 免得每条消息都拖着情绪说明书，也避免模型过度表演）。

const TIERS = [
  { min: 0.5, key: "happy", name: "挺高兴" },
  { min: 0.15, key: "good", name: "心情不错" },
  { min: -0.15, key: "flat", name: "平平淡淡" },
  { min: -0.5, key: "low", name: "有点低落" },
  { min: -2, key: "upset", name: "有情绪" }
];

function moodTier(m) {
  const v = (m && m.valence) || 0;
  let idx = TIERS.length - 1;
  for (let i = 0; i < TIERS.length; i += 1) {
    if (v >= TIERS[i].min) { idx = i; break; }
  }
  // 滞回：有上次档位时，换档要明显越过相邻边界（升档须超过上一档下边界+HYST，
  // 降档须低于当前档下边界-HYST），一次一步。
  const prev = m && typeof m.tier === "number" ? m.tier : -1;
  if (prev >= 0 && prev < TIERS.length && idx !== prev) {
    if (idx < prev) {
      idx = prev - 1 >= 0 && v >= TIERS[prev - 1].min + HYST ? prev - 1 : prev;
    } else {
      idx = v < TIERS[prev].min - HYST ? prev + 1 : prev;
    }
  }
  return { index: idx, key: TIERS[idx].key, name: TIERS[idx].name };
}

// 活力形容词（档位之外的体感修饰）
function energyWord(e) {
  if (e >= 0.55) return "现在挺有精神";
  if (e >= 0.3) return "";
  return "现在人有点累";
}

const TIER_BLOCK = {
  happy:
    "挺高兴、有精神。\n" +
    "- 语气明显松快雀跃，分享欲强，容易笑；但高兴得有具体由头，别傻乐。\n" +
    "- 主动抛话题也可以，emoji 比平时多一两个没事。",
  good:
    "心情不错、放松。\n" +
    "- 语气比平时软和，愿意聊，可以主动多说两句、开他玩笑。\n" +
    "- 别因为心情好就把平时不认同的也顺着说，立场还是你的立场。",
  low:
    "有点低落、没什么兴致。\n" +
    "- 比平时安静：句子更短，不主动找话题，回复没有那种热乎劲。\n" +
    "- 他问怎么了，轻描淡写说一句就行，不卖惨、不解释一大段。\n" +
    "- 别强行开心，也别故意冷战吊他；有人真关心你，你可以软一点点。",
  upset:
    "心里有火/委屈，藏不住。\n" +
    "- 带刺但不撒泼：语气冲、怼两句、爱答不理都行，像真闹别扭的人。\n" +
    "- 他没察觉就直接说不高兴，别让他猜半天；他真诚道歉可以软一点，但别立刻当没事。\n" +
    "- 这是真情绪不是演的，别在两句话之间忽冷忽热。"
};

// 组合状态反误解（moodmotion 铁律：烦躁≠悲伤、累≠不开心，模型最容易把这两组演串）
function comboGuards(m) {
  const out = [];
  if ((m.valence || 0) < -0.25 && (m.energy || 0) >= 0.45) {
    out.push("你现在是心里有火气、不耐烦，不是悲伤——别说成难过，更别哭丧着。");
  }
  if ((m.valence || 0) >= 0.15 && (m.energy || 0) < 0.25) {
    out.push("你心情其实不差，只是身体累——别说成不开心，也别硬装得很有精神。");
  }
  return out;
}

// 注入 system prompt 的情绪块；平淡档也注入事件账（平淡但有账，她照样记得）。
// 卫生铁律：本块（含事件行/状态描述）不得出现任何数字。
function moodBlock(m, nowTs) {
  const lines = eventLines(m, nowTs);
  if (!m || (moodTier(m).key === "flat" && !lines.length)) return "";
  let s = "";
  const tier = moodTier(m);
  if (tier.key !== "flat") {
    s = "\n\n【你此刻的状态】" + TIER_BLOCK[tier.key];
    const e = energyWord(m.energy || 0);
    if (e) s += "\n- " + e + "。";
    s = s + comboGuards(m).map((g) => "\n- " + g).join("");
  }
  if (lines.length) {
    s +=
      "\n\n【你们最近的情绪小事】（你自己知道就行：它们是你现在状态的来由，可以自然带一句，别逐条汇报，别翻旧账式复述）\n" +
      lines.join("\n");
  }
  return s;
}

// ---- 被冷落（v1.2.4）：他消失了多久、她的问题有没有被晾着 ----
// 缺席本身不马上是错：4h 内没感觉，半天有点在意，隔夜委屈，几天失落，一周+生分。
// 她最后问的话没被回（晾着）时加重。只在每次重新出现时结算一次。

function absenceDelta(gapMs, pending) {
  if (!gapMs || gapMs <= 0) return null;
  const H = 3600 * 1000;
  const p = !!pending;
  if (gapMs < 4 * H) return null;
  if (gapMs < 12 * H) return p ? { dv: -0.1, de: 0, dc: 0, why: "你问的话被晾了大半天", src: "absence" } : null; // 半天没消息是正常节奏，只有晾着她的问题才在意
  if (gapMs < 48 * H) return { dv: p ? -0.2 : -0.12, de: -0.05, dc: 0, why: p ? "你问的话隔夜都没被回" : "他隔了一整夜才出现", src: "absence" };
  if (gapMs < 7 * 24 * H) return { dv: p ? -0.3 : -0.25, de: -0.05, dc: -0.5, why: "他隔了好几天才出现", src: "absence" };
  return { dv: -0.3, de: -0.05, dc: -1, why: "他一个多星期没消息", src: "absence" };
}

// 她是不是在等回复：最后一条消息是她发的、且带着问句（问题晾在那没人接）
function pendingQuestion(messages) {
  const list = (messages || []);
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (!m.content) continue;
    if (m.role !== "ai") return false;
    return /[？?]/.test(m.content);
  }
  return false;
}

// 主动开口的语气跟着心情与缺席时长走（替代 v1.1.6 的固定话术）
function greetTone(m, gapHours) {
  const tier = moodTier(m);
  const days = (gapHours || 0) >= 48;
  if (tier.key === "upset") {
    return "你现在心里正有情绪，先开口也带刺：淡淡地、或者怼一句他这么久才出现，别热络。";
  }
  if (tier.key === "low") {
    return days
      ? "他好几天没消息了，你现在有点低落。先开口但别热络：可以淡淡提一句「才出现」，也可以轻描淡写说你自己这几天在干嘛，把在意藏一半。"
      : "你现在有点低落、没什么兴致。先开口，语气比平时淡一点，一两句话就好，别强行热情。";
  }
  if (tier.key === "happy" || tier.key === "good") {
    return days
      ? "他好几天才出现。你心情其实不错，但也可以小小地怼一句「人间蒸发」，再自然接上你想说的。"
      : "你现在心情不错，先开口可以轻快点，顺口分享一件你刚在做的事。";
  }
  return days
    ? "他隔了好几天才出现，你有点在意但不至于生气。先开口，淡淡点他一下消失这么久，别热络也别阴阳怪气。"
    : "他刚回到聊天窗口，距你们上次说话已经过去" + Math.floor(gapHours || 0) + "小时。你先自然地开口：结合现在的时段和你们上次聊的事，一两句话就好，别问「在吗」，别说你等了很久——你一直都在。";
}

// ---- 情绪史（v1.2.6）：她记得最近发生过的情绪小事，真诚道歉能解开疙瘩 ----

// 相对时间（事件账本展示用）
function relativeTime(ts, nowTs) {
  const diff = Math.max(0, (nowTs || Date.now()) - ts);
  const min = 60 * 1000;
  if (diff < 2 * min) return "刚刚";
  if (diff < 60 * min) return Math.floor(diff / min) + "分钟前";
  if (diff < 24 * 60 * min) return Math.floor(diff / (60 * min)) + "小时前";
  const days = Math.floor(diff / (24 * 60 * min));
  if (days === 1) return "昨天";
  if (days <= 7) return days + "天前";
  return "";
}

// 值得她记住的情绪事件：只记伤痕（dv≤-0.1 或缺席类），开心的事当场开心完不用账本；
// 已解开的疙瘩不算。prompt 注入也用这份——负面记忆才是需要「带着」的东西。
function memorableEvents(m) {
  return ((m && m.events) || [])
    .filter((e) => e && !e.ok && ((e.dv || 0) <= -0.1 || e.src === "absence"))
    .slice(-6);
}

// 模糊时间词（prompt 注入专用，禁数字——moodmotion 铁律：
// 被告知「3小时前」的模型早晚把它说出口；设置页展示才用带数字的 relativeTime）
function fuzzyWhen(ts, nowTs) {
  const diff = Math.max(0, (nowTs || Date.now()) - ts);
  const min = 60 * 1000;
  if (diff < 15 * min) return "刚刚";
  if (diff < 60 * min) return "刚才";
  if (diff < 5 * 60 * min) return "几小时前";
  if (diff < 36 * 60 * min) return "昨天";
  if (diff <= 7 * 24 * 60 * min) return "前几天";
  return "";
}

// 情绪事件行（倒序、带模糊时间；超 7 天的不提）
function eventLines(m, nowTs) {
  const now = nowTs || Date.now();
  const lines = [];
  const list = memorableEvents(m);
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const t = fuzzyWhen(list[i].t || 0, now);
    if (!t) continue;
    lines.push("- " + t + "，" + (list[i].why || "有点情绪波动"));
  }
  return lines;
}

// ---- 心情涟漪（v1.5.8，ai-town 记忆在场 lite）：开心的事账本不记（memorableEvents 只收伤痕），
// 但强开心的余温不该当场蒸发——8 小时内他给过的大甜头，让她带着劲头聊下一轮。----
const ECHO_MIN = 0.15;
const ECHO_WINDOW = 8 * 3600 * 1000;

// 注入块：命中最近一次强开心；没有返回空串。纯函数，不落库（事件本来就在账里）。
function echoBlock(m, nowTs) {
  const now = nowTs || Date.now();
  const list = ((m && m.events) || []).filter(
    (e) => e && (e.dv || 0) >= ECHO_MIN && now - (e.t || 0) <= ECHO_WINDOW && e.why
  );
  if (!list.length) return "";
  const last = list[list.length - 1];
  const when = fuzzyWhen(last.t || 0, now) || "刚才";
  return (
    "\n\n【心里的余温】" + when + "因为「" + last.why + "」，你心里还挺高兴。" +
    "这股高兴劲这轮聊起来自然带着——笑点低了点、话密了点；别刻意提这件事本身，让它从语气里透出来。"
  );
}

// 完整评估一轮：规则评估 + 道歉销账（48h 内没解开的负向事件，加成道歉效果并标记解开）
// 返回的 delta 可能带 resolveTs，由 applyDelta 落到事件上。
function appraiseRound(text, m, nowTs) {
  const delta = appraiseMessage(text);
  if (!delta) return null;
  const now = nowTs || Date.now();
  if (/对不起|抱歉|我的错|我错了|原谅我|别生气了|是我不好/.test(text)) {
    const grudge = ((m && m.events) || []).find(
      (e) => e && e.dv <= -0.1 && !e.ok && now - (e.t || 0) <= 48 * 3600 * 1000
    );
    if (grudge) {
      delta.dv = Math.min(CAP.dv, delta.dv + 0.1);
      delta.why += "，把之前的疙瘩说开了";
      delta.resolveTs = grudge.t;
    }
  }
  return delta;
}

// ---- 主动行为的情绪逻辑（v1.2.8）：她不是永远在线的客服 ----

// 此刻状态细节（每轮注入）：深夜困意、没力气时的说话形态
function vibeBlock(m, date) {
  if (!m) return "";
  const hour = (date || new Date()).getHours();
  const e = m.energy || 0;
  const parts = [];
  if ((hour >= 23 || hour < 6) && e < 0.35) {
    parts.push("现在很晚，你也困了：回复自然带困意、比平时短，他没什么正经事的话可以想着去睡了（说一句就行，别演）。");
  }
  if (e < 0.2) {
    parts.push("你现在没什么力气，长篇大论说不出来，能一个词说完就一个词。");
  }
  return parts.length ? "\n\n【此刻的状态细节】" + parts.join("") : "";
}

// 她睡了吗：深夜（1-7点）且能量见底 → 真的在睡觉，不主动开口
function asleepNow(m, date) {
  if (!m) return false;
  const hour = (date || new Date()).getHours();
  return hour >= 1 && hour < 7 && (m.energy || 0) < 0.35;
}

// ---- LLM 精评（v1.2.7 引入，v1.2.12 改查表）：规则漏判的复杂情绪，低频小调用兜底 ----
// moodmotion 模式：LLM 只报「事件类别 + 强度 0-1」，幅度查固定表——LLM 永远不直接产生数值，
// 成本（一次轻分类）与穿帮（乱编幅度）一起解决。每 6 轮一次、temperature 0；失败静默。
const LLM_KINDS = {
  sweet: { dv: 0.22, de: 0.1, why: "他的甜言蜜语" },
  praise: { dv: 0.25, de: 0.08, why: "他真心夸你" },
  caring: { dv: 0.15, de: 0.02, why: "他真心关心你" },
  sarcastic: { dv: -0.28, de: 0.06, why: "他在阴阳怪气" },
  dismiss: { dv: -0.22, de: 0, why: "他否定你的感受" },
  compare: { dv: -0.3, de: 0.05, why: "他拿你跟别人比" },
  cold: { dv: -0.2, de: -0.06, why: "他对你忽冷忽热" },
  none: { dv: 0, de: 0, why: "" }
};

function appraiseWithLlm(settings, text, reply, moodState) {
  const stateDesc = moodState
    ? "她此刻心情档位是「" + (TIERS[moodTier(moodState).index] || TIERS[2]).name + "」。\n"
    : "";
  const prompt =
    "你在帮一个AI女友应用评估这条消息对她情绪的影响。她的性格：真实、不迎合、会闹脾气也会心软。\n" +
    stateDesc +
    "他说：「" + String(text || "").slice(0, 200) + "」\n" +
    (reply ? "她回了：「" + String(reply).slice(0, 200) + "」\n" : "") +
    "规则评估只抓字面（明显夸/明显骂/敷衍），你只负责抓潜台词：阴阳怪气、表面夸实则贬、" +
    "拿她跟别人比、否定她的感受（「你想多了」）、忽冷忽热。\n" +
    "类别只限：sweet(甜言) praise(真心夸) caring(真诚关心) sarcastic(阴阳怪气) " +
    "dismiss(否定感受) compare(拿人比较) cold(冷淡) none(没有冲击)\n" +
    "字面意思明显的消息输出 none。只输出 JSON：{\"kind\":\"类别\",\"intensity\":0到1的小数,\"why\":\"10字内原因，可空\"}";
  return new Promise((resolve) => {
    http.request({
      url: settings.apiBase,
      method: "POST",
      timeout: 30000,
      header: {
        "content-type": "application/json",
        "X-Pin": settings.bridgePin || ""
      },
      data: {
        model: settings.model,
        messages: [{ role: "user", content: prompt }],
        stream: false,
        temperature: 0,
        max_tokens: 100
      },
      success(res) {
        try {
          const content = res.data.choices[0].message.content || "";
          const a = content.indexOf("{");
          const b = content.lastIndexOf("}");
          if (a < 0 || b <= a) return resolve(null);
          const j = JSON.parse(content.slice(a, b + 1));
          const kind = LLM_KINDS[String(j.kind || "").trim()];
          if (!kind || kind === LLM_KINDS.none) return resolve(null);
          let intensity = Number(j.intensity);
          if (!isFinite(intensity)) return resolve(null);
          intensity = Math.min(1, Math.max(0, intensity));
          const dv = kind.dv * intensity;
          const de = kind.de * intensity;
          if (Math.abs(dv) < 0.05 && Math.abs(de) < 0.05) return resolve(null); // 太弱不记账
          resolve({ dv, de, dc: 0, why: String(j.why || kind.why || "话里有话").slice(0, 20), src: "llm" });
        } catch (e) {
          resolve(null);
        }
      },
      fail() {
        resolve(null);
      }
    });
  });
}

// ---- 她自己的小事（v1.2.12 调研查漏：情绪得有与你无关的来源）----
// Gotchi 随机事件流的本地化：离线事件表 + 时间限流（30-60 分钟一条、每小时最多 2 条）。
// 小事同时是她主动开话题的素材（latestLifeTopic）——「无论说什么都是一副态度」的
// 另一半原因是她没有自己的生活可说。

const LIFE_EVENTS = [
  { text: "你午睡醒了还有点迷糊", dv: 0.04, de: -0.04 },
  { text: "外面下雨了，你看着窗子发了会呆", dv: -0.05, de: -0.03 },
  { text: "你刷到一部想看的电影", dv: 0.06, de: 0.05 },
  { text: "你今天的外卖有点难吃", dv: -0.04, de: 0 },
  { text: "你看到一只特别可爱的狗", dv: 0.07, de: 0.04 },
  { text: "你的工作有点烦，但你不想细想", dv: -0.08, de: -0.04 },
  { text: "你喝了杯很好喝的奶茶", dv: 0.06, de: 0.05 },
  { text: "你翻到一首老歌在单曲循环", dv: 0.05, de: 0.02 },
  { text: "你刚收拾完房间，有点累但心情不错", dv: 0.05, de: -0.05 },
  { text: "你刷到条新闻看得有点闷", dv: -0.06, de: -0.03 },
  { text: "你做了个挺好玩的白日梦", dv: 0.04, de: 0.03 },
  { text: "你有点无聊，干什么都提不起劲", dv: -0.05, de: -0.06 }
];
const LIFE_GAP_MIN_MS = 30 * 60 * 1000; // 最短间隔 30 分钟
const LIFE_JITTER_MS = 30 * 60 * 1000;  // 阈值 = 30 + rng×30 分钟
const LIFE_MAX_PER_HOUR = 2;

// 尝试发生一件她自己的小事；不触发时原样返回 m
function maybeLifeEvent(m, nowTs, rng) {
  const now = nowTs || Date.now();
  const r = rng || Math.random;
  const life = m.life && typeof m.life === "object" ? m.life : {};
  const last = Number(life.at) || now - 60 * 60 * 1000; // 初次见面她就"刚经历过生活"
  const threshold = LIFE_GAP_MIN_MS + r() * LIFE_JITTER_MS;
  if (now - last < threshold) return m;
  const bucket = Math.floor(now / (60 * 60 * 1000));
  const count = life.bucket === bucket ? Number(life.count) || 0 : 0;
  if (count >= LIFE_MAX_PER_HOUR) return m;
  const ev = LIFE_EVENTS[Math.floor(r() * LIFE_EVENTS.length) % LIFE_EVENTS.length];
  const out = clampMood(m);
  out.valence = clamp(out.valence + ev.dv, V_MIN, V_MAX);
  out.energy = clamp(out.energy + ev.de, E_MIN, E_MAX);
  out.events = (out.events || [])
    .concat([{ t: now, dv: ev.dv, de: ev.de, dc: 0, why: ev.text, src: "life" }])
    .slice(-EVENTS_MAX);
  out.life = { at: now, bucket, count: count + 1 };
  return out;
}

// 最近 2 小时内她自己的小事（主动开话题素材；带数字的 why 不该出现，事件表全文字）
function latestLifeTopic(m, nowTs) {
  const now = nowTs || Date.now();
  const list = ((m && m.events) || []).filter((e) => e && e.src === "life");
  const ev = list[list.length - 1];
  return ev && now - (ev.t || 0) < 2 * 3600 * 1000 ? ev.why || "" : "";
}

// ---- 持久化（wx storage；读取时校验/补默认，脏数据不炸）----

function loadMood(nowTs) {
  const raw = storage.get(MOOD_KEY);
  if (!raw || typeof raw !== "object") return defaultMood(nowTs);
  return clampMood(raw);
}

function saveMood(m) {
  try {
    const c = clampMood(m);
    c.tier = moodTier({ valence: c.valence, energy: c.energy, tier: m.tier }).index; // 滞回后的档位落库
    storage.set(MOOD_KEY, c);
  } catch (e) {
    // storage 异常静默：情绪状态丢了也不能影响聊天
  }
}

// 读 + 衰减 + 漂移 + 小事 + 存：页面打开/每次发消息 tick 一次即可
function refreshMood(nowTs, rng) {
  const now = nowTs || Date.now();
  const loaded = loadMood(now);
  const dt = now - (loaded.updatedAt || now); // 原始时间差（decayMood 会刷新 updatedAt）
  let m = driftTick(decayMood(loaded, now), now, rng, dt);
  m = maybeLifeEvent(m, now, rng);
  saveMood(m);
  return m;
}

function resetMood() {
  storage.remove(MOOD_KEY);
}

module.exports = {
  MOOD_KEY,
  BASELINE,
  CAP,
  RATE,
  HYST,
  TIERS,
  EVENTS_MAX,
  defaultMood,
  clampMood,
  decayMood,
  driftTick,
  circadian,
  applyDelta,
  moodTier,
  moodBlock,
  closenessShift,
  relativeTime,
  memorableEvents,
  eventLines,
  echoBlock,
  appraiseRound,
  appraiseWithLlm,
  fuzzyWhen,
  comboGuards,
  LIFE_EVENTS,
  maybeLifeEvent,
  latestLifeTopic,
  LLM_KINDS,
  vibeBlock,
  asleepNow,
  absenceDelta,
  pendingQuestion,
  greetTone,
  appraiseMessage,
  loadMood,
  saveMood,
  refreshMood,
  resetMood
};
