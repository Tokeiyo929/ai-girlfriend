// 她最近刷到的实时热点（v1.3.0）。
// 调研结论（2026-11-25 实测）：vikiboss/60s（5.9k★）是唯一免钥可直连的聚合热榜——
// /v2/douyin 抖音热点、/v2/rednote 小红书热搜（签名头硬编码，随时可能坏）、/v2/weibo 微博热搜。
// 注入模式学 newsnow-mcp-server：只给标题、总量封顶、显式标注时效与非训练知识、禁播报员罗列。
// 客户端缓存 30 分钟（微博榜 2-5 分钟就换血，30 分钟足够"聊今天的话题"）；
// 无自建服务器，手机端直连官方实例——域名大概率不在合法域名白名单（.moe 未备案），
// 真机需体验版开调试模式；拉不到就静默降级（她只是"这会儿没刷手机"），绝不阻塞聊天。
"use strict";
const storage = require("../platform/storage");
const http = require("../platform/http");

const secret = (() => { try { return require("./secret"); } catch (e) { return {}; } })();

// 实例挂了/想换社区实例时改 secret.js 的 trendingApiBase 即可，不用动代码
const API_BASE = secret.trendingApiBase || "https://60s.viki.moe";
const CACHE_KEY = "aigf_trending";
const TTL = 30 * 60 * 1000;          // 缓存 30 分钟
const REQ_TIMEOUT = 6000;            // 单榜超时
const CAPS = { douyin: 5, weibo: 3, rednote: 3 }; // 用户主刷抖音，抖音给最多
const STALE_MAX = 72 * 60 * 60 * 1000; // 超过 3 天没刷到就闭嘴，别拿旧闻当新闻

// 60s 各榜响应外壳不一（v2 是 {code,data}，rednote 是 {data:{data?|items?}}），兜住所有形态
function extractItems(body) {
  const d = body && (body.data !== undefined ? body.data : body.items);
  if (Array.isArray(d)) return d;
  if (d && Array.isArray(d.data)) return d.data;
  if (d && Array.isArray(d.items)) return d.items;
  if (Array.isArray(body)) return body;
  return [];
}

function normalizeItems(items) {
  return items
    .map((it) => ({
      title: String((it && (it.title || it.name || it.word)) || "").replace(/\s+/g, " ").trim()
    }))
    .filter((x) => x.title.length >= 2);
}

// 拉单榜（fail-silent：任何异常都返回空数组）
function fetchBoard(board) {
  return new Promise((resolve) => {
    http.request({
      url: API_BASE + "/v2/" + board,
      method: "GET",
      timeout: REQ_TIMEOUT,
      success: (res) => resolve(normalizeItems(extractItems(res.data))),
      fail: () => resolve([])
    });
  });
}

// 各榜取前 N 条，跨榜按标题去重（同一个瓜三榜都挂很常见），抖音优先
function mergeTopics(lists) {
  const seen = new Set();
  const out = [];
  for (const board of Object.keys(CAPS)) {
    for (const it of (lists[board] || []).slice(0, CAPS[board])) {
      const k = it.title.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ p: board, t: it.title });
    }
  }
  return out;
}

function loadCache() {
  const c = storage.get(CACHE_KEY);
  return c && c.at && Array.isArray(c.topics) ? c : null;
}

function isFresh(cache, now) {
  return !!cache && now - cache.at < TTL;
}

// 模糊时效：刚刚（2h 内）/ 今天（24h 内）/ 这两天（72h 内）；更老返回 ""（不注入旧闻）
function freshWhen(at, now) {
  const d = now - at;
  if (d < 2 * 60 * 60 * 1000) return "刚刚";
  if (d < 24 * 60 * 60 * 1000) return "今天";
  if (d < STALE_MAX) return "这两天";
  return "";
}

const BOARD_NAMES = { douyin: "抖音", weibo: "微博", rednote: "小红书" };

// 组注入块：她"刷手机看到的"，不是知识库；用法约束防播报员模式
function block(now) {
  const cache = loadCache();
  if (!cache) return "";
  const when = freshWhen(cache.at, now || Date.now());
  if (!when || !cache.topics.length) return "";
  const lines = [];
  for (const board of Object.keys(CAPS)) {
    const ts = cache.topics.filter((x) => x.p === board).map((x) => x.t);
    if (ts.length) lines.push(BOARD_NAMES[board] + "：" + ts.join("／"));
  }
  if (!lines.length) return "";
  return (
    "\n【" + when + "刷到的热点】（真实热榜，不是你记忆里的旧闻，别说自己没听说过；" +
    "只在聊到相关话题或他问「最近有什么火的」时自然带出，一次最多主动提一个，" +
    "禁止像播报员一样罗列；你对这些话题有自己真实的看法，该吐槽就吐槽）\n" +
    lines.join("\n") + "\n"
  );
}

// ---- 她主动分享热点（v1.26.0）----
// 调研结论（源码级）：whale-speakup shareService——本地抽签决定要不要主动分享，
// 不烧 token（基础概率 0.15、没发出去的尝试下次 +5pp 封顶 +20pp、冷却 180 分钟、
// 安静时段 23~8 点不打扰、每日上限、失败静默）；bili-topics pick_topic——used 表
// 一次性消费（同一条热点只主动推一次，不复读）+ 3 天时效（这里复用 STALE_MAX，
// 旧闻不当新闻）。只在开场发（chatFlow.greetCheck 接线），日常聊天仍走 block() 的
// 被动注入——主动分享是她"刚刷到想讲给他听"，不是每轮都要播报。
const SHARE_KEY = "aigf_trend_share"; // {at: 上次分享, misses: 连续没发出去几次, day, dayCount}
const USED_KEY = "aigf_trend_used";   // 分享过的热点标题（小写），一次性消费
const SHARE_COOLDOWN = 180 * 60 * 1000; // 两次分享至少隔 3 小时
const SHARE_CHANCE = 0.15;            // 基础抽中概率
const SHARE_BONUS = 0.05;             // 每次没发出去，下次 +5pp
const SHARE_CAP_MAX = 0.35;           // 加注封顶 +20pp（0.15+0.20）
const SHARE_DAILY = 2;                // 一天最多主动分享 2 次
const USED_MAX = 60;                  // 消费账本容量（榜 30 分钟换血，60 条足够）

function loadShare() {
  try {
    const v = storage.get(SHARE_KEY);
    return v && typeof v === "object" ? v : { at: 0, misses: 0, day: "", dayCount: 0 };
  } catch (e) {
    return { at: 0, misses: 0, day: "", dayCount: 0 };
  }
}

function loadUsed() {
  try {
    const v = storage.get(USED_KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function dayKey(now0) {
  const d = new Date(now0);
  return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
}

// 开场分享判定：抽中 → 返回分享指令块并把这条热点消费掉；没抽中/门控不过 → 空串。
// rand 参数留给测试注入（生产走 Math.random）；门控不过/没抽中都不烧任何请求。
// 顺序：有榜→够新鲜→不在安静时段→没超每日上限→过了冷却→抽签→挑没分享过的一条。
function greetShare(now, rand) {
  const now0 = now || Date.now();
  const cache = loadCache();
  if (!cache || !cache.topics.length) return "";
  const when = freshWhen(cache.at, now0);
  if (!when) return ""; // 超 3 天的榜不当新闻讲
  const h = new Date(now0).getHours();
  if (h >= 23 || h < 8) return ""; // 安静时段：深夜她不来找他分享热搜
  const st = loadShare();
  const today = dayKey(now0);
  if (st.day !== today) { st.day = today; st.dayCount = 0; } // 跨天重置每日上限
  if (st.dayCount >= SHARE_DAILY) return "";
  if (st.at && now0 - st.at < SHARE_COOLDOWN) return "";
  const chance = Math.min(SHARE_CHANCE + st.misses * SHARE_BONUS, SHARE_CAP_MAX);
  const roll = typeof rand === "number" ? rand : Math.random();
  if (roll >= chance) {
    st.misses += 1; // 没发出去的尝试给下次加注（whale missed attempt 机制）
    try { storage.set(SHARE_KEY, st); } catch (e) {}
    return "";
  }
  const used = loadUsed();
  const seen = {};
  for (let i = 0; i < used.length; i++) seen[used[i]] = 1;
  let pick = null;
  for (let i = 0; i < cache.topics.length; i++) {
    if (!seen[cache.topics[i].t.toLowerCase()]) { pick = cache.topics[i]; break; }
  }
  if (!pick) return ""; // 榜上的都分享过了：这轮不分享，状态也不动
  st.at = now0;
  st.misses = 0; // 发出去了就清加注
  st.dayCount += 1;
  try { storage.set(SHARE_KEY, st); } catch (e) {}
  used.push(pick.t.toLowerCase());
  try { storage.set(USED_KEY, used.slice(-USED_MAX)); } catch (e) {}
  return (
    "\n\n【刷到的热点】你刚看到一条热点「" + pick.t + "」（" + BOARD_NAMES[pick.p] + "榜上的）。" +
    "打招呼时可以顺口把这条分享给他，带上你自己的看法（该吐槽就吐槽，别像播报员念新闻；" +
    "就聊这一条，别把整个榜都罗列出来）。"
  );
}

// 状态卡用：{count, when}（失败/无缓存时 count=0）
function status(now) {
  const cache = loadCache();
  if (!cache) return { count: 0, when: "还没刷到" };
  const when = freshWhen(cache.at, now || Date.now());
  return { count: cache.topics.length, when: when || "超过两天没刷" };
}

let refreshing = false; // 防抖：在途不再叠加

// 刷榜（fire-and-forget，调用处不 await）：缓存新鲜就跳过；全挂就保留旧缓存
function refresh(now) {
  const now0 = now || Date.now();
  if (refreshing || isFresh(loadCache(), now0)) return Promise.resolve(false);
  refreshing = true;
  const boards = Object.keys(CAPS);
  return Promise.all(boards.map((b) => fetchBoard(b)))
    .then((rs) => {
      refreshing = false;
      const lists = {};
      boards.forEach((b, i) => { lists[b] = rs[i]; });
      const topics = mergeTopics(lists);
      if (!topics.length) return false; // 全挂：留旧缓存，别清空
      storage.set(CACHE_KEY, { at: now0, topics });
      return true;
    })
    .catch(() => { refreshing = false; return false; });
}

module.exports = {
  API_BASE, CACHE_KEY, TTL, CAPS,
  SHARE_KEY, USED_KEY, SHARE_COOLDOWN, SHARE_CHANCE, SHARE_BONUS, SHARE_CAP_MAX, SHARE_DAILY, USED_MAX,
  extractItems, normalizeItems, mergeTopics, freshWhen,
  loadCache, isFresh, block, greetShare, status, refresh
};
