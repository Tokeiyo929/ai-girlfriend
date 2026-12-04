"use strict";

// 他的档案（v1.178.0 他的档案·真实数据接入）：他的信息原来只有 300 字画像 + 长期
// 记忆——比起她的世界（七万字）差两个数量级，随便问他点什么他都答不上来。现在由
// 他自己的项目（healthlog/blog/myfood/contactapp/travelarticle/outfit-scorer/
// friends-app）通过 bridge SDK 推送真实事实到本机 bridge server，设置页一键同步进
// storage，聊天时按话题检索组卷注入。
// 铁律：零虚构——这里只存各项目推来的事实，不做改写不编内容；零数据零注入——
// 没同步过就不出现这个块，AI 不知道的就是不知道。
// 组卷参照 ActivityWatch bucket 思想：category 即桶；取数参照 mem0 新算法：事实
// 只增不改，同 key 多条并存是时间线，注入时每 key 取最新一条当现状。

const SYNC_KEY = "aigf_his_facts";
const storage = require("../platform/storage");
const http = require("../platform/http");
const SYNC_TS_KEY = "aigf_his_sync_ts"; // 增量同步水位（v1.180.0）：本次返回 facts 的最大 ts
const BRIDGE_KEY = "aigf_bridge_base";
const PIN_KEY = "aigf_bridge_pin";
const DEFAULT_BRIDGE = "https://aigf.tuqingyu.xyz"; // 公网恒在（v1.384.0 起默认公网；v1.427.0 起真机锁死此值，本地调试走 devtools storage 覆盖口）
// 内置默认访问密码（v1.425.0 零配置化，与 Worker secret AIGF_PIN 同值）：v1.422 起 PIN 全靠
// 设置页手配，真机一个都没配——chatReady 门把每次发送拦在「去配置」，她永远不回话（真机
// 反馈：发消息没有反应）。本版把 PIN 兜底内置：storage 没配/配空一律落默认，开箱即聊即同步；
// 换密码在设置页覆盖（需同步 `wrangler secret put AIGF_PIN`）。包内可见=只防扫接口的脚本，
// 不防有心人——真要私有就换 secret 并在设置页覆盖。
const DEFAULT_BRIDGE_PIN = "47f10d24ea07808cbf9d6e588ba0efe1";

// 真机/工具判定（v1.427.0）：bridge 地址覆盖口只对开发者工具放行，判不了按真机办
function isDevtools() {
  try {
    const d = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync();
    return !!(d && d.platform === "devtools");
  } catch (e) {
    return false;
  }
}

// bridge 地址（v1.427.0 地址零配置收口）：真机一律内置公网、不读 storage——老版本把
// 127.0.0.1:8787 存进 storage 后（v1.384 前默认值被设置页一保存就固化），默认改公网也
// 轮不到它，真机上 127 指手机自己永远连不上（真机反馈：说什么都「请重试」）。
// 开发者工具保留 storage 覆盖口：本地 wrangler 调试在 storage 设 aigf_bridge_base。
function loadBridgeBase() {
  if (isDevtools()) {
    const v = storage.get(BRIDGE_KEY);
    if (typeof v === "string" && v) return v;
  }
  return DEFAULT_BRIDGE;
}

function saveBridgeBase(v) {
  try {
    storage.set(BRIDGE_KEY, String(v || "").trim() || DEFAULT_BRIDGE);
  } catch (e) {
    // storage 异常静默
  }
}

// X-Pin 鉴权存取（v1.425.0 零配置化）：没配/配空一律落内置默认（同上，与 Worker AIGF_PIN
// 同值）——设置页存空也不会把聊天掐死；本地 server 免鉴权，多发的头它不看。
function loadBridgePin() {
  const v = storage.get(PIN_KEY);
  return typeof v === "string" && v ? v : DEFAULT_BRIDGE_PIN;
}

function saveBridgePin(v) {
  try {
    storage.set(PIN_KEY, String(v || "").trim());
  } catch (e) {
    // storage 异常静默
  }
}

// 增量同步水位（v1.180.0）：服务端 ?since= 过滤 ts >= since，两端同语义。
// 水位必须存「返回数据里的最大 ts」而不是客户端时刻——客户端时钟可能漂移，
// 且请求处理期间新推数据的 ts 可能小于客户端 now，用 now 当水位会漏拉。
function loadSyncTs() {
  const v = storage.get(SYNC_TS_KEY);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

function saveSyncTs(ts) {
  try {
    storage.set(SYNC_TS_KEY, Math.floor(ts) || 0);
  } catch (e) {
    // storage 异常静默
  }
}
const STORAGE_CAP = 3000; // storage 保险丝：同步总量上限（超了保留最新）。v1.429.13 Neon 全库
// 接入后总量约 2100 条，放宽到 3000 留增长余量；wx 单 key 1MB 上限内（3000×~230B≈700KB）
const AUTO_KEY = "aigf_his_autosync_ts"; // 自动同步节拍（v1.181.0）
const AUTO_MIN_MS = 6 * 3600 * 1000; // 限流：距上次自动同步 ≥6h 才发请求（ActivityWatch 式数据自动流动）
const VOLUME_LINES = 12; // 注入时每卷行数上限（取最新）
const VOLUME_BLOCKS = 4; // 一次注入的卷数上限
const LINE_LEN = 80; // 每行字数截断（防个别长事实撑爆 prompt）

// category → 卷名与检索词表。检索词表是「聊到这类话题才注入这卷」的门。
// 卷名「你的X」（v1.430.0 数字人架构）：AI 就是档案主人本人，事实第一人称属于 AI，
// 注入块对 AI 说「你」，不再隔一层「他」。
const CATALOG = {
  body: { label: "你的身体", keys: "身体|健康|腰|疼|痛|睡|失眠|体检|过敏|感冒|药|医生|医院|累|头晕|疲劳|体重" },
  food: { label: "你的饮食", keys: "吃|饭|菜|饿|食|味|外卖|做饭|忌口|辣|早餐|晚餐|午餐|胃" },
  travel: { label: "你的足迹", keys: "旅行|出差|去哪|玩|景点|游记|攻略|车票|飞机|高铁|旅程|周末|放假|爬山" },
  work: { label: "你的工作", keys: "工作|项目|上线|代码|加班|同事|老板|需求|开会|周报|交付|测试|发布|赶工" },
  social: { label: "你的朋友", keys: "朋友|哥们|同学|室友|聚会|约饭|兄弟|认识|叙旧" },
  blog: { label: "你的作品", keys: "文章|博客|写完|技术|开源|发布|复盘|记录|总结|读书" },
  style: { label: "你的穿搭", keys: "穿|衣|搭配|拍照|衣服|鞋|审美|显瘦|风格" },
  // contact 卷触发词含家人词（v1.431.9）：家人事实（族记关系/称呼）就在 contact 源里，
  // 但旧词表只有通讯录动作词——问「你爸妈是做什么的」零命中不注入，模型只能编职业
  // （探针实测两轮编得还不一样）。家人称谓单字「爸/妈」放宽进词表，宁多注不裸编。
  contact: { label: "你的联络人", keys: "联系|微信|通讯录|好友|名片|电话|备注|爸妈|父母|家人|亲戚|爸|妈|爷爷|奶奶|外公|外婆|哥哥|弟弟|姐姐|妹妹" },
  misc: { label: "你的近况", keys: "" } // 兜底卷：不靠词表，其他卷零命中时注入最新几条
};

function loadFacts() {
  const v = storage.get(SYNC_KEY);
  return Array.isArray(v) ? v : [];
}

// 同步落库：清洗 bridge 返回（缺字段剔除、按 ts 降序、截 cap）后整卷替换
function applyProfile(json) {
  const list = json && Array.isArray(json.facts) ? json.facts : null;
  if (!list) return false;
  const clean = list
    .filter((f) => f && f.source && f.fact && f.category)
    .map((f) => ({
      source: String(f.source).slice(0, 40),
      category: String(f.category).slice(0, 20),
      key: String(f.key || "").slice(0, 80),
      fact: String(f.fact).trim().slice(0, 500),
      ts: Number.isFinite(f.ts) && f.ts > 0 ? Math.floor(f.ts) : Date.now(),
      id: String(f.id || "")
    }))
    .sort((a, b) => b.ts - a.ts)
    .slice(0, STORAGE_CAP);
  if (!clean.length) return false;
  try {
    storage.set(SYNC_KEY, clean);
    return true;
  } catch (e) {
    return false;
  }
}

function clearFacts() {
  storage.remove(SYNC_KEY);
  // 水位必须一起清：本地空了还带着旧水位，增量同步永远拉不回全量
  storage.remove(SYNC_TS_KEY);
  storage.remove(AUTO_KEY);
}

// 本地账本直写（v1.440.0 档案管理页配套）：removeFact 纯函数产的新数组直存。
// 只删不改（档案铁律：事实只增不改，删除整条移除），不动同步水位——删掉的条目
// ts 小于水位，增量同步不会再拉回来；他的项目重推同事实（新 ts）当新事实进，合理。
function saveFacts(list) {
  if (!Array.isArray(list)) return false;
  try {
    storage.set(SYNC_KEY, list);
    return true;
  } catch (e) {
    return false;
  }
}

// 单条真删（v1.440.0 档案管理页，ChatGPT 记忆管理删除同构）：按幂等键定位——id 优先，
// 无 id 退化 source+key+fact 组合键（与 mergeProfile 合并键同款）。纯函数返回新数组，
// 未命中不动账。页面删的是本地这一条；档案只增不改，无封存语义，不走红字二次确认。
function removeFact(facts, target) {
  const t = target || {};
  const list = Array.isArray(facts) ? facts : [];
  const idx = list.findIndex((f) => {
    if (t.id) return f.id && f.id === t.id;
    return f.source === t.source && f.key === t.key && f.fact === t.fact;
  });
  if (idx < 0) return { ok: false, list: list, removed: 0 };
  const next = list.slice();
  next.splice(idx, 1);
  return { ok: true, list: next, removed: 1 };
}

// 按事分组时间线（v1.441.0 档案页配套，mem0 记忆更新历史同构）：同 source+key 的
// 多版本是她认知的演进（推送方每次推当前状态，同 key 新 ts 排前），注入侧每 key 取
// 最新已是时间线语义，平铺视图里却是一串雷同条目像 bug。分组键 source+"|"+key；
// key 为空不聚组（推送方没给主题键，没法判断是不是同一件事，逐条独立）。纯函数，
// 输入 loadFacts() 原序（ts 降序），组内 latest=首条、versions=其余（均 ts 降序），
// 组间按 latest.ts 降序=与平铺同序。when 是月份文本，页面直接渲染。零改写铁律：
// key/fact/source 原文透出，只在视图层聚合。
function groupFacts(facts) {
  const list = Array.isArray(facts) ? facts : [];
  const month = (ts) => {
    const d = new Date(ts || Date.now());
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
  };
  const toRow = (f) => ({
    id: f.id || "",
    source: f.source || "",
    key: f.key || "",
    fact: f.fact,
    ts: f.ts || 0,
    when: month(f.ts)
  });
  const groups = [];
  const index = {};
  list.forEach((f) => {
    const gk = f.key ? f.source + "|" + f.key : "solo|" + (f.id || f.source + "|" + f.fact + "|" + f.ts);
    let g = index[gk];
    if (!g) {
      g = {
        groupKey: gk,
        cat: f.category,
        catLabel: (CATALOG[f.category] || { label: "你的近况" }).label,
        latest: null,
        versions: []
      };
      index[gk] = g;
      groups.push(g);
    }
    if (!g.latest) g.latest = toRow(f);
    else g.versions.push(toRow(f));
  });
  groups.forEach((g) => {
    g.count = 1 + g.versions.length;
  });
  return groups;
}

// 增量合并（v1.180.0）：全量/增量统一入口——本地空时等价全量替换，有数据时按
// factId 幂等合并（id 相同取 ts 新者；无 id 退化用 source+key+fact 当键）。
// 返回 {ok, added, total, maxTs}：added 给设置页提示用，maxTs 是下次 ?since= 水位。
function mergeProfile(json) {
  const list = json && Array.isArray(json.facts) ? json.facts : null;
  if (!list) return { ok: false, added: 0, total: 0, maxTs: 0 };
  const clean = list
    .filter((f) => f && f.source && f.fact && f.category)
    .map((f) => ({
      source: String(f.source).slice(0, 40),
      category: String(f.category).slice(0, 20),
      key: String(f.key || "").slice(0, 80),
      fact: String(f.fact).trim().slice(0, 500),
      ts: Number.isFinite(f.ts) && f.ts > 0 ? Math.floor(f.ts) : Date.now(),
      id: String(f.id || "")
    }));
  const local = loadFacts();
  const byId = {};
  local.forEach((f) => {
    byId[f.id || f.source + "|" + f.key + "|" + f.fact] = f;
  });
  let maxTs = 0;
  let added = 0;
  clean.forEach((f) => {
    const k = f.id || f.source + "|" + f.key + "|" + f.fact;
    if (f.ts > maxTs) maxTs = f.ts;
    const prev = byId[k];
    if (!prev || f.ts > prev.ts) {
      // 新增与「同 id 内容更新」都算 added：设置页「增量 +N」的 N 是有变化的事实数
      added += 1;
      byId[k] = f;
    }
  });
  const merged = Object.keys(byId)
    .map((k) => byId[k])
    .sort((a, b) => b.ts - a.ts)
    .slice(0, STORAGE_CAP);
  try {
    storage.set(SYNC_KEY, merged);
    return { ok: true, added, total: merged.length, maxTs };
  } catch (e) {
    return { ok: false, added: 0, total: 0, maxTs: 0 };
  }
}

// 静默自动同步（v1.181.0）：聊天页 onShow 调用，限流 6h 一次，任何失败都不打扰。
// 铁律：
//   - 首次同步仍手动——自动不做服务发现，本地 server 手机多半连不上、地址/PIN 得先
//     在设置页配对一次；本地零档案直接跳过，不白打超时请求。
//   - 请求发出即记节拍（成败都等下一窗口）——连不上的地址不反复重试打扰网络。
//   - 401/PIN 错也静默——手动同步改对后自然恢复；全程零 toast。
// 返回 true 表示本次拉到了新数据（smoke/调用方可用，不弹任何提示）。
function autoSync() {
  if (!loadFacts().length) return Promise.resolve(false);
  const now = Date.now();
  if (now - (loadAutoTs() || 0) < AUTO_MIN_MS) return Promise.resolve(false);
  saveAutoTs(now);
  const base = loadBridgeBase();
  const pin = loadBridgePin();
  const sinceTs = loadSyncTs();
  return new Promise((resolve) => {
    http.request({
      url: base + "/profile" + (sinceTs ? "?since=" + sinceTs : ""),
      method: "GET",
      header: pin ? { "X-Pin": pin } : {},
      timeout: 6000,
      success: (res) => {
        if (res.statusCode !== 200 || !res.data) return resolve(false);
        const m = mergeProfile(res.data);
        if (m.ok) {
          saveSyncTs(m.maxTs || sinceTs);
          resolve(true);
        } else {
          resolve(false);
        }
      },
      fail: () => resolve(false)
    });
  });
}

function loadAutoTs() {
  const v = storage.get(AUTO_KEY);
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

function saveAutoTs(ts) {
  try {
    storage.set(AUTO_KEY, Math.floor(ts) || 0);
  } catch (e) {
    // storage 异常静默
  }
}

// 组卷原始数据：只增不改 → 每 key 取 ts 最新一条当现状（无 key 的全保留）
function currentFacts(facts) {
  const byKey = {};
  const noKey = [];
  (facts || []).forEach((f) => {
    if (f.key) {
      const prev = byKey[f.key];
      if (!prev || f.ts >= prev.ts) byKey[f.key] = f;
    } else {
      noKey.push(f);
    }
  });
  return Object.keys(byKey).map((k) => byKey[k]).concat(noKey);
}

const MONTH = (ts) => {
  const d = new Date(ts || Date.now());
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
};

// 组卷：facts 按 category 分桶、桶内 ts 降序，产出 {category, label, lines}
function buildVolumes(facts) {
  const buckets = {};
  facts.forEach((f) => {
    if (!buckets[f.category]) buckets[f.category] = [];
    buckets[f.category].push(f);
  });
  return Object.keys(buckets)
    .map((cat) => {
      const meta = CATALOG[cat] || { label: "你的近况", keys: "" };
      const lines = buckets[cat]
        .sort((a, b) => b.ts - a.ts)
        .slice(0, VOLUME_LINES)
        .map((f) => "- (" + MONTH(f.ts) + ") " + f.fact.slice(0, LINE_LEN));
      return lines.length ? { category: cat, label: meta.label, lines } : null;
    })
    .filter(Boolean);
}

// 检索注入（v1.429.13 双通道）：①卷级——最近消息文本对每卷词表做子串命中，命中卷才注入
// （misc 卷在零命中时兜底）；②事实级——最近一条用户消息对全部事实做 2-gram 实体重叠命中
// （见 matchedFacts），卷词表没聊到但点名了库里实体也能捞出。纯图轮零文本（v1.613.0）也算
// 零命中口径：没有可检索的 query，但档案不该整块缺席——空 text 直接落 misc 兜底卷。
// 返回系统提示词块；零数据/零命中返回空串——她不知道的就不出现。
// 事实级命中（v1.429.13 Neon 全库接入配套）：卷检索是分类级的——问他「我吃过螺蛳粉吗」，
// 那条事实不在饮食卷最新 12 行里她照样答不出。这里拿最近一条用户消息与全部事实做 2-gram
// 重叠命中：库里的命名实体（菜名/衣物/歌名/学校/家人…）只要被问到就捞出注入，保证
// 「理论上问到的库内数据必可达」。零虚构口径不变：捞出的也是原句直译。
const MATCH_LINES = 8; // 命中注入行数上限
const MATCH_MIN = 2; // 重叠 2-gram 数下限（单 gram 同形字噪声太大）

function matchedFacts(question, facts) {
  const q = String(question || "");
  if (!q || !facts || !facts.length) return [];
  const idx = new Map();
  facts.forEach((f, i) => {
    const s = String(f.fact || "");
    for (let k = 0; k + 2 <= s.length; k += 1) {
      const g = s.slice(k, k + 2);
      const a = idx.get(g);
      if (a) a.push(i);
      else idx.set(g, [i]);
    }
  });
  const grams = new Set();
  for (let k = 0; k + 2 <= q.length; k += 1) grams.add(q.slice(k, k + 2));
  const score = new Array(facts.length).fill(0);
  grams.forEach((g) => {
    const a = idx.get(g);
    if (a) for (let j = 0; j < a.length; j += 1) score[a[j]] += 1;
  });
  return facts
    .map((f, i) => ({ f: f, s: score[i] }))
    .filter((x) => x.s >= MATCH_MIN)
    .sort((a, b) => b.s - a.s || (b.f.ts || 0) - (a.f.ts || 0))
    .slice(0, MATCH_LINES)
    .map((x) => x.f);
}

// facts 是本轮去重后的档案快照。text 允许为空（v1.613.0 纯图轮）：零 query 等于零命中，
// 走 misc 兜底卷——他发图一个字没说，她照样认识他、知道他的近况，档案不能整块消失。
function hisLoreBlock(recentTexts, facts) {
  const text = (recentTexts || []).join(" ");
  if (!facts || !facts.length) return "";
  const volumes = buildVolumes(facts);
  const matched = matchedFacts((recentTexts && recentTexts.length ? recentTexts[recentTexts.length - 1] : "") || "", facts);
  if (!volumes.length && !matched.length) return "";
  // 空文本不做词表匹配（re.test("") 对空串语义不成立），直接落零命中分支选 misc 兜底卷
  const hit = text
    ? volumes.filter((v) => {
        if (v.category === "misc") return false;
        const meta = CATALOG[v.category];
        if (!meta.keys) return false;
        const re = new RegExp(meta.keys);
        return re.test(text);
      })
    : [];
  const picked = hit.length ? hit.slice(0, VOLUME_BLOCKS) : volumes.filter((v) => v.category === "misc").slice(0, 1);
  const seen = {};
  picked.forEach((v) => v.lines.forEach((l) => { seen[l] = 1; })); // 卷里已带的行不再重复注入
  const mLines = matched
    .map((f) => "- (" + MONTH(f.ts) + ") " + f.fact.slice(0, LINE_LEN))
    .filter((l) => !seen[l]);
  if (!picked.length && !mLines.length) return "";
  // 身份链写死（v1.430.0 数字人架构）：AI 就是档案主人本人——事实里的「他」= AI 自己
  // （第一人称亲身经历），不是别人、更不是聊天对象；聊天另一端的身份是可换预设
  // （utils/roles.js，当前默认女朋友）。事实由 AI 用「我」的口吻自然记得。卷名已直接
  // 改「你的X」，这句身份链再兜一次底，防止模型把事实往聊天对象身上安。
  let s =
    "\n\n以下是「他的档案」里与现在话题相关的真实记录——档案里的「他」就是你自己，" +
    "这些是你自己的真实经历（来自你自己各项目的数据同步，自然记得、自然运用，别逐条念，也别说破来源）：";
  picked.forEach((v) => {
    s += "\n【" + v.label + "】\n" + v.lines.join("\n");
  });
  if (mLines.length) s += "\n【对得上你话的记录】\n" + mLines.join("\n");
  return s;
}

// 文章注入（v1.431.0 数据库文本资料口径）：档案事实里可能带 http(s) 链接——他写过的
// 文章、收藏的文本资料，链接是入口，正文不在库里。对话踩到相关话题时把链接事实捞出，
// 经 bridge /fetch 代理抓正文（服务端抓：绕小程序域名校验+服务端拆 HTML 成纯文本），
// 截 1600 字注入【你的文章】。门控：链接事实（去链接后的正文）与问题 2-gram 重叠≥1
// 才抓才注——命不中不动网络；抓失败静默零注（AI 宁可说不知道，不许编文章内容）。
const URL_RE = /https?:\/\/[^\s，。、；；！？」』）)\]]+/;
const ARTICLE_LEN = 1600; // 正文截断（字符）
const ART_PICK = 1; // 单轮最多注入 1 篇（token 纪律）

function pickLinkFacts(question, facts) {
  const q = String(question || "");
  if (!q || !facts || !facts.length) return [];
  return facts.filter((f) => {
    if (!URL_RE.test(String(f.fact || ""))) return false;
    const plain = String(f.fact || "").replace(URL_RE, "");
    for (let k = 0; k + 2 <= plain.length; k += 1) {
      if (q.indexOf(plain.slice(k, k + 2)) >= 0) return true;
    }
    return false;
  });
}

function fetchViaBridge(path) {
  return new Promise((resolve) => {
    const base = loadBridgeBase().replace(/\/+$/, "");
    const pin = loadBridgePin();
    http.request({
      url: base + path,
      method: "GET",
      header: pin ? { "X-Pin": pin } : {},
      timeout: 8000,
      success: (res) => {
        if (res.statusCode !== 200 || !res.data) return resolve("");
        resolve(String(res.data && res.data.text ? res.data.text : ""));
      },
      fail: () => resolve("")
    });
  });
}

// 返回系统提示词块；零命中/抓不到返回空串。question 传最近用户消息拼接文本。
async function articleBlock(question, facts) {
  const cands = pickLinkFacts(question, facts)
    .sort((a, b) => (b.ts || 0) - (a.ts || 0))
    .slice(0, ART_PICK);
  if (!cands.length) return "";
  let s = "";
  for (let i = 0; i < cands.length; i += 1) {
    const f = cands[i];
    const url = (String(f.fact).match(URL_RE) || [""])[0];
    if (!url) continue;
    const text = await fetchViaBridge("/fetch?url=" + encodeURIComponent(url));
    if (!text) continue;
    s +=
      "\n\n【你的文章】" + f.fact.slice(0, LINE_LEN) +
      "\n正文如下（写的是你自己写的东西，聊到时自然讲，别逐字背诵）：\n" + text.slice(0, ARTICLE_LEN);
  }
  return s;
}

module.exports = {
  SYNC_KEY,
  SYNC_TS_KEY,
  BRIDGE_KEY,
  PIN_KEY,
  CATALOG,
  STORAGE_CAP,
  VOLUME_LINES,
  VOLUME_BLOCKS,
  MATCH_LINES,
  matchedFacts,
  articleBlock,
  pickLinkFacts,
  DEFAULT_BRIDGE,
  DEFAULT_BRIDGE_PIN,
  loadBridgeBase,
  saveBridgeBase,
  loadBridgePin,
  saveBridgePin,
  loadSyncTs,
  saveSyncTs,
  autoSync,
  AUTO_MIN_MS,
  loadFacts,
  applyProfile,
  mergeProfile,
  clearFacts,
  currentFacts,
  saveFacts,
  removeFact,
  groupFacts,
  hisLoreBlock
};
