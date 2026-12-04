"use strict";
const storage = require("../platform/storage");

// 她发朋友圈（v1.17.0）：她的一天有了社交外显——午休/晚上各一个发帖时点，确定性
// 伪随机（日期+时段 hash）决定发不发，一天 0-2 条，不是机器人式每天准点播报。
// 调研对齐：MaiBot 主 README 无朋友圈/动态机制（只有对话时机/风格模仿/插件系统）；
// SillyTavern/ai-town/Generative Agents 原版也无社交 feed——agent 文献里「生活外显」
// 的标准做法是把 plan 变成可观察行为，这里就是她的日程×心情×天气写成一条动态。
// 没有现成轮子，自建轻量，模式锚定项目内已验证件：惰性幂等补发同 diary.refresh
// （当天到点即发、时间戳用发帖时点，他哪天打开哪天看到），点赞/评论的注入 served
// 闭环同 correct（全量带出+注完不重复+上限防刷屏），「他的动作她顺带反应」同 pat
// （软指令不写死台词）。互动闭环：他在朋友圈点赞/评论 → 她下次聊天时通过注入块
// 「看到」，想回应在聊天里自然提——她的生活不再只是他说她答，有了能被围观的角落。
// 穿帮防治（同 mood 铁律）：节日/涉他文案不写关系阶段依赖的话（她朋友圈是公开的，
// 早期就这样发会假）；心里话条目在 moments 页混排展示但保持只读，不吃互动。

const KEY = "aigf_feed";
const CAP = 300; // storage 保险丝（一天约 1 条，够存两年）；页面只渲染最近 RENDER_N 条
const RENDER_N = 60;
const PENDING_CAP = 5; // 单次注入的未回应互动上限（防刷屏，剩下的下轮继续）

// 发帖时点：午休 12:30 与晚上 20:30（发帖时刻即 at，窗口看分钟级 now >= from:30——
// 他当天晚些时候打开也能补看到她到点发的动态，像真的发过。判定必须卡到发帖整点：
// 只看 hour >= from 的话 20:00-20:29 之间打开会补发出一条 at=20:30 的未来动态）
const SLOTS = [
  { key: "noon", from: 12, threshold: 5 }, // 当天 50% 概率发
  { key: "night", from: 20, threshold: 6 } // 当天 60% 概率发
];

// 确定性 hash（无头测试可复现：同一天同 slot 的判定/选条永远一致）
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

function load() {
  try {
    const v = storage.get(KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function save(list) {
  try {
    storage.set(KEY, list);
  } catch (e) {}
}

// 素材池：正文跟时段吻合（午休=吃饭摸鱼困，晚上=下班到家瘫）。第一人称、朋友圈文体
// （短句、有生活颗粒感、不@他——她不是发给他看的，是晒自己的生活）。
const POOLS = {
  noon: [
    "午休一小时，一杯冰美式救我狗命",
    "今天的外卖踩雷了，差评",
    "困到不行，中午不睡下午崩溃",
    "中午出去晒了会儿太阳，舒服"
  ],
  night: [
    "下班了！今天必须吃顿好的",
    "到家，居家服一换，谁也别找我",
    "今天累成狗，洗完澡瘫着不动了",
    "晚风不错，回家路上慢悠悠走的",
    "追剧追到停不下来，明天还要上班"
  ],
  upset: [
    "烦，说不上来为什么",
    "今天有点丧，不想说话",
    "emo了，别问",
    "累，身心那种"
  ]
};

// 天气缀语（雨/雪天追加一句，让动态跟她所在城市的此刻对上；upset 不拼——emo就emo）
const WEATHER_LINES = {
  rain: ["下雨天就适合窝着", "出门忘带伞，狼狈"],
  snow: ["下雪了！！南方人激动", "好冷，钻进被窝不出来"]
};

// 节日动态（当天命中节日/节气时优先用节日池）。文案铁律：不写关系阶段依赖的话
// （她朋友圈是公开的，涉他的俏皮会跟 petname 阶段打架——穿帮防治优先）。
const FESTIVAL_POSTS = {
  "元旦": "新的一年，要好好的",
  "春节": "过年啦，在家吃好吃的",
  "除夕": "年夜饭走起",
  "元宵节": "汤圆吃了，甜的",
  "妇女节": "今天是我的节日，也是该被宠的一天",
  "清明": "假期，安静待着",
  "劳动节": "假期开始！谁也别找我",
  "立夏": "夏天要来了",
  "儿童节": "谁还不是个宝宝",
  "端午节": "粽子吃了，咸党",
  "夏至": "白天最长的今天，好像也变长了",
  "立秋": "秋天第一杯奶茶，安排",
  "七夕": "七夕，出门都是成双成对的",
  "中秋节": "月饼吃起来了",
  "国庆节": "假期！出去玩！",
  "万圣夜": "不给糖就捣乱",
  "立冬": "立冬了，冬天真的来了",
  "冬至": "今天冬至，该吃汤圆还是饺子，这是个问题",
  "平安夜": "平安夜，要平平安安的",
  "圣诞节": "圣诞快乐呀（虽然没什么礼物）",
  "跨年夜": "这一年就这样啦，明年也要好好的"
};

// 生成一条动态（确定性：同一天同 slot 同参数永远同一条）
function makePost(dk, slotKey, tierKey, weather, festivalName) {
  let pool;
  if (festivalName && FESTIVAL_POSTS[festivalName]) pool = [FESTIVAL_POSTS[festivalName]];
  else if (tierKey === "upset") pool = POOLS.upset;
  else pool = POOLS[slotKey] || POOLS.night;
  const h = hash(dk + "|" + slotKey);
  let text = pool[h % pool.length];
  if (tierKey !== "upset" && weather && weather.cond) {
    if (weather.cond.indexOf("雪") >= 0) text += "，" + WEATHER_LINES.snow[h % WEATHER_LINES.snow.length];
    else if (weather.cond.indexOf("雨") >= 0) text += "，" + WEATHER_LINES.rain[h % WEATHER_LINES.rain.length];
  }
  return text;
}

// 惰性补发（同 diary.refresh 当天幂等）：对每个 hour>=from 的 slot，判定今天要发且
// 未发 → 生成入库；重复调用不重发（id = 日期+slot 天然幂等）。返回新发条数。
function refresh(tierKey, weather, festivalName, now) {
  const now0 = now || Date.now();
  const d = new Date(now0);
  const mins = d.getHours() * 60 + d.getMinutes(); // 分钟级判定：卡到发帖整点（from:30）才补发，防 at 落在未来
  const dk = dayKey(now0);
  const list = load();
  let added = 0;
  for (let i = 0; i < SLOTS.length; i += 1) {
    const s = SLOTS[i];
    if (mins < s.from * 60 + 30) break; // SLOTS 按 from 升序，还没到第一个发帖时刻后面更没到
    const id = dk + "-" + s.key;
    if (list.some((x) => x.id === id)) continue; // 已发
    if (hash(dk + "|roll|" + s.key) % 10 >= s.threshold) continue; // 今天这个时点她没想发
    list.push({
      id: id,
      at: new Date(d.getFullYear(), d.getMonth(), d.getDate(), s.from, 30).getTime(),
      text: makePost(dk, s.key, tierKey, weather, festivalName),
      liked: 0,
      likeNote: null,
      comments: []
    });
    added += 1;
  }
  if (!added) return 0;
  while (list.length > CAP) list.shift();
  save(list);
  return added;
}

// 他点赞/取消（取消时未回应的赞撤回——她没看见就不用知道）。返回点赞后的 liked。
function like(id, now) {
  const now0 = now || Date.now();
  const list = load();
  const p = list.find((x) => x.id === id);
  if (!p) return null;
  if (p.liked) {
    p.liked = 0;
    p.likeNote = null;
  } else {
    p.liked = 1;
    p.likeNote = { at: now0, served: 0 };
  }
  save(list);
  return p.liked;
}

// 他评论一条动态（入账待她「看到」）。返回 1 成功 / 0 没发出去。
function comment(id, text, now) {
  const t = String(text || "").trim().slice(0, 100);
  if (!t) return 0;
  const list = load();
  const p = list.find((x) => x.id === id);
  if (!p) return 0;
  p.comments.push({ text: t, at: now || Date.now(), served: 0 });
  save(list);
  return 1;
}

// v1.639.0 账本回同步同族（窗前下标盲用收编）共用：长按快照 {text, at, reply} 与当前行
// 全同才算同条（reply 缺省当 0）
function sameCmt(c, snap) {
  return !!c && !!snap && c.text === snap.text && (c.reply || 0) === (snap.reply || 0) &&
    (snap.at == null || c.at === snap.at);
}

// v1.639.0 账本回同步同族（窗前下标盲用收编）共用：原位不符按快照就近重定位（原下标
// 向外扩找 text+at+reply 全同的行），找不到=-1
function relocCmt(arr, i, snap) {
  for (let d = 0; d < arr.length; d++) {
    if (i - d >= 0 && sameCmt(arr[i - d], snap)) return i - d;
    if (i + d < arr.length && i + d !== i && sameCmt(arr[i + d], snap)) return i + d;
  }
  return -1;
}

// 删除自己的评论（v1.479.0，微信长按自己的评论→删除 同构；v1.480.0 放行我自己的楼中楼
// 回复）：她的楼中楼回复（reply:1）删不得；我的评论（无 reply）连名下紧跟的楼中楼一并删
//（楼没了回复没处挂）；我的回复（reply:2）单删。snap=长按时账层快照（v1.639.0 账本回
// 同步同族）：确认弹窗是分钟级用户窗，窗里另一实例动过评论区时窗前 idx 错位——原位不符
// 按快照就近重定位，找不到（弹窗里已被删）放弃本口不硬删错行；snap 缺省走旧盲下标
//（老调用兼容）。返回 1 成功 / 0 没删。
function removeComment(id, idx, snap) {
  const list = load();
  const p = list.find((x) => x.id === id);
  if (!p || !Array.isArray(p.comments)) return 0;
  let i = Number(idx);
  if (snap && !sameCmt(p.comments[i], snap)) {
    i = relocCmt(p.comments, i, snap);
    if (i < 0) return 0;
  }
  const c = p.comments[i];
  if (!c || c.reply === 1) return 0;
  if (c.reply === 2) {
    p.comments.splice(i, 1);
    save(list);
    return 1;
  }
  let end = i + 1;
  while (end < p.comments.length && p.comments[end] && p.comments[end].reply) end += 1;
  p.comments.splice(i, end - i);
  save(list);
  return 1;
}

// 我回复她的楼中楼回复（v1.480.0，微信长按她的评论→回复 同构）：只回她的行（reply:1），
// 落 {text, at, reply: 2} 插到该楼紧跟条目连排的尾部（楼中楼贴着楼，同 herReply 落位纪律）。
// 她对我这条回复不再决策（herReply 跳过一切 reply 条目——楼到我这一层为止，她下次聊天
// 想接话走聊天，v1.431.0 去虚构口径）。snap=点「回复」时账层快照（v1.639.0 同族）：回复
// 框是分钟级输入窗，窗里另一实例插过评论时窗前 idx 错位——盲用会把回复贴到错的楼下去
//（reply:1 guard 恰好还放行），原位不符按快照就近重定位，找不到放弃不发。snap 缺省走旧
// 盲下标（老调用兼容）。返回 1 成功 / 0 没发出去。
function addReply(id, idx, text, now, snap) {
  const t = String(text || "").trim().slice(0, 100);
  if (!t) return 0;
  const list = load();
  const p = list.find((x) => x.id === id);
  if (!p || !Array.isArray(p.comments)) return 0;
  let i = Number(idx);
  if (snap && !sameCmt(p.comments[i], snap)) {
    i = relocCmt(p.comments, i, snap);
    if (i < 0) return 0; // 输入框窗里目标楼已被删：放弃，回复不落错楼
  }
  const c = p.comments[i];
  if (!c || c.reply !== 1) return 0; // 只回她的楼中楼回复，自己的楼不回自己
  let end = i + 1;
  while (end < p.comments.length && p.comments[end] && p.comments[end].reply) end += 1;
  p.comments.splice(end, 0, { text: t, at: now || Date.now(), reply: 2 });
  save(list);
  return 1;
}

module.exports = {
  KEY: KEY,
  CAP: CAP,
  RENDER_N: RENDER_N,
  PENDING_CAP: PENDING_CAP,
  SLOTS: SLOTS,
  POOLS: POOLS,
  WEATHER_LINES: WEATHER_LINES,
  FESTIVAL_POSTS: FESTIVAL_POSTS,
  hash: hash,
  dayKey: dayKey,
  load: load,
  save: save,
  makePost: makePost,
  refresh: refresh,
  like: like,
  comment: comment,
  removeComment: removeComment,
  addReply: addReply,

};
