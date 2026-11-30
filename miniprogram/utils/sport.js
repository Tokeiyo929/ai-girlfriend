"use strict";
const storage = require("../platform/storage");

// 微信运动（v1.413.0，微信「微信运动·步数排行榜」同构）：两人的一天多了一块共同社交场——
// 此前的互动都在动态里（v1.411 她给我点赞评论 / v1.412 楼中楼），真实微信里还有微信运动
// 这个日更榜：每天看彼此走了多少步，顺手点个赞，被点了大概率回一个。纯函数 Node 可测，
// 确定性伪随机同 feed（日期 hash，同一天重开页数字不跳）；好友榜同构（friends ROSTER
// 一起上榜，唐唐运动搭子步数偏高）。决策与 hermoments/herreply 同一把尺：情绪档位概率
// + 时间窗 + 终身一次（只对「今日」生效）。
//
// 豁免说明写死在源码：①个人小程序拿不到真实计步（wx.getWeRunData 需要微信运动数据，
// 开发者工具/模拟环境恒空）——两人的步数都走档位×日期 hash 模拟，档位锚与 schedule.
// herStatus 同窗（周六傍晚跑步 / 周日午间闲逛），粗档与精细内容账同向并存（同 herStatus
// 先例，不参与名册守门冲突扫描）；②榜单只她一行开放点赞（其余是氛围榜位——个人版只有
// 她一个真好友有互动，朋友的步数是背景）；③步数是日更数据：账按天重置（昨日榜今日清零，
// 微信运动排行榜同构），点赞决策终身一次只对「今日」生效——不存在跨日补赞，隔天榜都
// 换了，超 24h 的旧赞不补。

const KEY = "aigf_sport";
const config = require("./config");
const friends = require("./friends");

// 确定性 hash（同 feed：无头测试可复现，同一天同人的步数永远一致）
function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

function dayKey(now) {
  const d = new Date(now);
  const p = (n) => (n < 10 ? "0" + n : "" + n);
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

// 她的步数档位（与 schedule.herStatus / herloc runNote / cityWalkNote 同窗）：
const WORK_RANGE = [5200, 7800]; // 工作日：通勤+工位+午休散步
const RUN_RANGE = [12800, 16200]; // 周六跑步日（周六傍晚跑步窗锚，60% 真跑）
const WALK_RANGE = [9000, 11500]; // 闲逛日（周日午间老城区窗锚，40%）
const HOME_RANGE = [2800, 5200]; // 宅家兜底
const MY_RANGE = [3200, 12800]; // 我：日常波动大
const FRIEND_RANGE = [2000, 14000]; // 朋友：全域随机；唐唐（运动搭子）+3000
const TANG_BONUS = 3000;

function roll(range, seed) {
  return range[0] + (hash(seed) % (range[1] - range[0] + 1));
}

// 她的今日步数（纯函数，确定性）：同一天任何时刻打开都是同一个全天数
function herSteps(now) {
  const dk = dayKey(now);
  const dow = new Date(now).getDay();
  if (dow === 6) {
    // 周六：跑步日判定（同窗锚 herloc runNote），没跑再看闲逛/宅家
    if (hash(dk + "|run") % 10 < 6) return roll(RUN_RANGE, dk + "|her");
    return hash(dk + "|wk") % 10 < 4 ? roll(WALK_RANGE, dk + "|her") : roll(HOME_RANGE, dk + "|her");
  }
  if (dow === 0) {
    // 周日：老城区闲逛 / 宅家
    return hash(dk + "|wk") % 10 < 4 ? roll(WALK_RANGE, dk + "|her") : roll(HOME_RANGE, dk + "|her");
  }
  return roll(WORK_RANGE, dk + "|her");
}

// 我的今日步数（纯函数，同 hash 手法）
function mySteps(now) {
  return roll(MY_RANGE, dayKey(now) + "|me");
}

// 朋友的今日步数（纯函数）：唐唐运动搭子步数偏高
function friendSteps(name, now) {
  const dk = dayKey(now);
  let v = roll(FRIEND_RANGE, dk + "|f|" + name);
  if (name === "唐唐") v += TANG_BONUS;
  return v;
}

// 今日排行榜（纯函数）：我+她+ROSTER 全员，按步数倒序，rank 从 1 起
function board(now) {
  const rows = [{ name: config.loadSettings().personaName || "TA", steps: herSteps(now), me: 0, her: 1 }];
  friends.ROSTER.forEach((r) => {
    rows.push({ name: r.name, steps: friendSteps(r.name, now), me: 0, her: 0 });
  });
  rows.push({ name: "我", steps: mySteps(now), me: 1, her: 0 });
  rows.sort((a, b) => b.steps - a.steps);
  rows.forEach((r, i) => {
    r.rank = i + 1;
  });
  return rows;
}

// ---- 每日点赞账 ----
// 形状：{ date, mineLiked, mineLikedTs, herLiked, herLikedTs, seenActive, seenBack, served }
// mineLiked=我今天给她点过赞；herLiked=她今天给我点过赞（主动或回赞）；seenActive/seenBack
// 是两个决策的终身一次标记（每日账天然限今日）；served 是她赞的注入闭环标记（同 feed.block）。
function blankAcc(dk) {
  return { date: dk, mineLiked: 0, mineLikedTs: 0, herLiked: 0, herLikedTs: 0, seenActive: 0, seenBack: 0, served: 0 };
}

// 情绪档位概率：她主动赞——运动页她不天天刷，比朋友圈点赞（55-80%）门槛高；
// upset 恒 0——气头上还去点你的步数很假。回赞——看到回一个是最低成本社交动作，比主动赞高一截。
const HER_LIKE_CHANCE = { flat: 0.12, low: 0.08, good: 0.2, happy: 0.25, upset: 0 };
const BACK_CHANCE = { flat: 0.4, low: 0.3, good: 0.55, happy: 0.6, upset: 0.1 };
const BACK_MIN_MS = 30 * 60 * 1000; // 点完至少半小时她才「看到」（秒回赞像机器人盯榜）
const BACK_MAX_MS = 24 * 60 * 60 * 1000; // 超 24h 旧赞不补（隔天榜都换了，回赞很怪）

// 每日过账决策（纯函数，不改入参）：①她主动赞（每日独立决策，没赞过才掷）；
// ②回赞（我赞后 30min~24h 窗内掷一次，中了落赞）。返回 {acc, changed}。
// rng 消费顺序：主动赞只在「未决策且未赞过」时掷；回赞只在「我赞过+未决策+过 30min」时掷。
function tick(acc, opts) {
  const o = opts || {};
  const now = typeof o.now === "number" && o.now > 0 ? o.now : Date.now();
  const rng = typeof o.rng === "function" ? o.rng : Math.random;
  const tier = o.tier || "flat";
  const a = blankAcc(acc && acc.date ? acc.date : dayKey(now));
  if (acc && typeof acc === "object") {
    a.mineLiked = acc.mineLiked ? 1 : 0;
    a.mineLikedTs = typeof acc.mineLikedTs === "number" ? acc.mineLikedTs : 0;
    a.herLiked = acc.herLiked ? 1 : 0;
    a.herLikedTs = typeof acc.herLikedTs === "number" ? acc.herLikedTs : 0;
    a.seenActive = acc.seenActive ? 1 : 0;
    a.seenBack = acc.seenBack ? 1 : 0;
    a.served = acc.served ? 1 : 0;
  }
  let changed = false;
  // ①她主动赞
  if (!a.seenActive) {
    a.seenActive = 1; // 进决策就定案（赞或不赞都落标记，今日永不重掷）
    if (!a.herLiked) {
      const p = typeof HER_LIKE_CHANCE[tier] === "number" ? HER_LIKE_CHANCE[tier] : HER_LIKE_CHANCE.flat;
      if (rng() < p) {
        a.herLiked = 1;
        a.herLikedTs = now;
        changed = true;
      }
    }
  }
  // ②回赞：我赞过、她还没赞、未决策；没到 30min 不动账（下次刷新再过，不落标记）
  if (a.mineLiked && !a.herLiked && !a.seenBack) {
    const age = now - a.mineLikedTs;
    if (age >= BACK_MIN_MS) {
      a.seenBack = 1; // 进决策就定案
      if (age <= BACK_MAX_MS) {
        const p = typeof BACK_CHANCE[tier] === "number" ? BACK_CHANCE[tier] : BACK_CHANCE.flat;
        if (rng() < p) {
          a.herLiked = 1;
          a.herLikedTs = now;
          changed = true;
        }
      }
    }
  }
  return { acc: a, changed: changed };
}

// 注入块（同 feed.block 的 served 闭环）：她今天给我步数点过赞且未注入 → 一句话带出，
// 注完标记不重复。他给她点赞她「看到」的行为=回赞决策本身（没回赞=她没点开运动页，
// 物理一致，无需注入）。返回 "" 静默。
function blockText(acc, stepsOfMine) {
  const a = acc || {};
  if (!a.herLiked || a.served) return "";
  return "今天你在微信运动上给他步数点了个赞（他今天走了 " + (stepsOfMine || 0) + " 步）——他提起来就顺着聊，别装不知道";
}

// ---- wx 编排层（页面/注入用，Node 测试走纯函数）----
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

// 今日账（跨日自动重置，微信运动排行榜每日重来同构）
function today(now) {
  const dk = dayKey(now || Date.now());
  const v = load();
  return v && v.date === dk ? v : blankAcc(dk);
}

// 我给她点赞（页面用）：今日已赞过返回 0 不动账，否则落账返回 1
function likeHer(now) {
  const t = now || Date.now();
  const acc = today(t);
  if (acc.mineLiked) return 0;
  acc.mineLiked = 1;
  acc.mineLikedTs = t;
  save(acc);
  return 1;
}

// 注入块（chatFlow 用）：过账后的账 + 今日我的步数 → 文案 + served 标记
function block(now) {
  const t = now || Date.now();
  const acc = today(t);
  const text = blockText(acc, mySteps(t));
  if (text) {
    acc.served = 1;
    save(acc);
  }
  return text;
}

module.exports = {
  KEY: KEY,
  HER_LIKE_CHANCE: HER_LIKE_CHANCE,
  BACK_CHANCE: BACK_CHANCE,
  BACK_MIN_MS: BACK_MIN_MS,
  BACK_MAX_MS: BACK_MAX_MS,
  WORK_RANGE: WORK_RANGE,
  RUN_RANGE: RUN_RANGE,
  WALK_RANGE: WALK_RANGE,
  HOME_RANGE: HOME_RANGE,
  MY_RANGE: MY_RANGE,
  FRIEND_RANGE: FRIEND_RANGE,
  TANG_BONUS: TANG_BONUS,
  hash: hash,
  dayKey: dayKey,
  herSteps: herSteps,
  mySteps: mySteps,
  friendSteps: friendSteps,
  board: board,
  blankAcc: blankAcc,
  tick: tick,
  blockText: blockText,
  load: load,
  save: save,
  today: today,
  likeHer: likeHer,
  block: block
};
