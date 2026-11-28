"use strict";
const storage = require("../platform/storage");

// 她的朋友（v1.21.0）：她的社交圈有了固定的人——不再是只有他一个社交对象的孤岛。
// 调研锚定（子智能体源码级核实，四家无一让 LLM 自由起名）：
// - ai-town data/characters.ts：8 人写死 {name, identity, plan}，名字永不由模型生成；
// - Generative Agents scratch.py：社交状态涌现自记忆流，人名=文件夹名固定；
// - SillyTavern 世界书 Bessie/Rufus 官方例：按朋友名关键词 selective 触发拉入条目，
//   未命中不注入（省 token）；
// - MaiBot person_info：LLM 只对已注册名字追加记忆点，v1.x 加事实核验防编造他人
//   事实，且自己弃了数值好感度。
// 落成本模块：①roster 常量预置（名字一致性铁律=写死，模型只许用不许造）；②朋友事件
// 全本地确定性生成（同 feed.js hash 模式，零 LLM 回写=零编造风险），注入分两层——
// 常驻一行短名单（每轮在场，防她聊到朋友时模型现编）+ 名字命中才注入该朋友完整档案
// 与近期事件（selective，未命中不花 token）。served 闭环同 correct/feed：软素材带出
// 即标记，不重复复读。

const KEY = "aigf_friends";
const CAP = 60; // storage 保险丝（一天约 1 条，够存两个月）

// 预置朋友圈 roster（ai-town characters.ts 精神：常量写死，永不 LLM 生成）。
// tag=常驻短名单用（两三字标签省 token）；rel+bio=selective 命中时才展开的完整档案。
const ROSTER = [
  { name: "默默", rel: "大学同寝的闺蜜", tag: "大学闺蜜", bio: "现在做UI设计，周末总拉着她探店拍照" },
  { name: "阿岚", rel: "公司同事", tag: "同事画师", bio: "隔壁工位的插画师，一起赶稿一起吐槽甲方" },
  { name: "老周", rel: "公司同事", tag: "同事策划", bio: "对接项目的策划，甲方需求第一手受害人" },
  { name: "小鹿", rel: "高中起就认识的老朋友", tag: "发小", bio: "自己开花店，日常给她拍花花草草" },
  { name: "老白", rel: "网上认识的画圈同好", tag: "画圈网友", bio: "没见过面，互相点评作品的老网友" },
  { name: "唐唐", rel: "健身房认识的", tag: "运动搭子", bio: "约着一起夜跑撸铁的运动搭子" }
];

// 朋友事件池（第一人称生活流水，同 feed POOLS 文体；名字嵌在句里；中文数字防
// prompt 卫生违例——注入块禁阿拉伯数字铁律沿用 mood）
const EVENTS = {
  "默默": [
    "跟默默去吃了新开的川菜馆，辣到嘶哈",
    "默默说她们项目又改需求了，约她周末出来探店散心",
    "陪默默逛街，她拍照我在旁边看包",
    "默默给我发了一堆探店vlog，说下次带我去"
  ],
  "阿岚": [
    "跟阿岚赶同一张图，俩人对着甲方意见在线吵架（友好的那种）",
    "阿岚安利了她一个笔刷，说好用到哭",
    "午休跟阿岚吐槽甲方改稿，笑到被同事侧目",
    "阿岚说要换新平板，来问我值不值"
  ],
  "老周": [
    "老周又来传甲方的话，说这次要「大气一点」",
    "跟老周开会开到脑仁疼，散会互相叹气",
    "老周说项目验收过了，请全组喝了奶茶",
    "老周问我下周排期能不能挤一挤，我说挤不动"
  ],
  "小鹿": [
    "小鹿的花店进了新到的尤加利，给我拍了一堆照",
    "去小鹿店里坐了会儿，蹭了杯她泡的花茶",
    "小鹿说这周生意不错，高兴得请我吃了甜品",
    "小鹿问我情人节花束上不上架，我说考虑考虑"
  ],
  "老白": [
    "跟老白互批了对方的图，他挑了我三处构图",
    "老白又在肝新作品，凌晨还在群里发进度",
    "老白说要去参加一个画展投稿，给我打气",
    "跟老白聊了会儿上色思路，学到了"
  ],
  "唐唐": [
    "跟唐唐夜跑了五公里，她比我快半圈",
    "唐唐约这周去爬山，看她朋友圈早就在晒路线",
    "健身房撞见唐唐，她硬拉又破了自己纪录",
    "唐唐吐槽她加班，说运动时间都被挤没了"
  ]
};

// 确定性 hash（同 feed.js 公式：同一天永远同判定同选条，无头测试可复现）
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

// 惰性补记（同 feed.refresh 当天幂等，id=日期）：每天最多 roll 一条「她和朋友的事」，
// 五成概率发生；谁/什么事/几点都由日期 hash 决定——同一天重复调用结果一致。
function refresh(now) {
  const now0 = now || Date.now();
  const dk = dayKey(now0);
  const list = load();
  if (list.some((x) => x.id === dk)) return 0;
  if (hash(dk + "|roll|friend") % 10 >= 5) return 0; // 今天没到点的事
  const who = ROSTER[hash(dk + "|who") % ROSTER.length];
  const pool = EVENTS[who.name];
  const d = new Date(now0);
  const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12 + (hash(dk + "|at") % 9), 30).getTime();
  list.push({ id: dk, who: who.name, text: pool[hash(dk + "|what") % pool.length], at: at, served: 0 });
  while (list.length > CAP) list.shift();
  save(list);
  return 1;
}

// 常驻注入（每轮在场）：一行短名单防现编名字 + 最近一条未带出的朋友动态软素材
//（served 闭环：带出即标记不复读）。名单铁律写进注入文本——MaiBot 事实核验的
// 本地化替代：源头零编造（事件全本地生成）+ 输出口约束（名单外的人不认识）。
function block(now) {
  void now;
  const names = ROSTER.map((r) => r.name + "（" + r.tag + "）").join("、");
  const list = load();
  let dirty = false;
  let note = "";
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (!list[i].served) {
      note = "你们最近的朋友动态：你" + list[i].text + "。想聊就自然带一句。";
      list[i].served = 1;
      dirty = true;
      break; // 一次只带出最近一条，剩下的等 selective 或之后的轮次
    }
  }
  if (dirty) save(list);
  return (
    "\n\n【你的朋友们】" + names + "。朋友就这几个人，名单外的人你不认识，" +
    "别现编名字和身份。" + (note ? "\n" + note : "")
  );
}

// selective 触发注入（SillyTavern 世界书 Bessie/Rufus 精神）：他的话里出现朋友名
// 才展开该朋友完整档案+近期事件；未命中返回空串不花 token。带出过的事件顺手标记
// served（她在对话里用过了，软素材不再复读）。
function selectBlock(text) {
  const s = String(text || "");
  if (!s) return "";
  const hits = ROSTER.filter((r) => s.indexOf(r.name) >= 0).slice(0, 2);
  if (!hits.length) return "";
  const list = load();
  let dirty = false;
  const parts = hits.map((r) => {
    const evs = list.filter((x) => x.who === r.name);
    evs.slice(-3).forEach((e) => {
      if (!e.served) {
        e.served = 1;
        dirty = true;
      }
    });
    const lines = evs.slice(-3).map((e) => "你" + e.text).join("；");
    return (
      "【他提到了" + r.name + "】" + r.name + "是你" + r.rel + "——" + r.bio +
      (lines ? "。你们最近：" + lines : "") + "。聊起来自然带细节。"
    );
  });
  if (dirty) save(list);
  return "\n\n" + parts.join("\n\n");
}

// 主动开场素材（v1.22.0，GA decide_to_talk / ai-town conversation 精神）：她先开口时
// 也聊起朋友——素材是社交事件检索，不是罐头指令（SillyTavern 官方 Idle 扩展=计时器+
// 随机罐头动作 prompt，完全不走记忆，反面教材）。取最近一条未带出且 48h 内的事件
//（朋友事件一天最多一条，比 2h 窗的泛泛小事经得起隔夜说——「昨天跟默默探店」是
// 自然开场）；带出即标 served，与 block/selectBlock 共用闭环（谁先消费谁标记）。
// 最近一条过窗不硬翻更旧的：开场要新鲜，旧账留给 block 的「朋友动态」位（那边不设
// 新鲜度门槛，随文带出更自然）。
function greetTopic(now) {
  const now0 = now || Date.now();
  const list = load();
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (!list[i].served) {
      if (now0 - (list[i].at || 0) >= 48 * 3600 * 1000) return "";
      list[i].served = 1;
      save(list);
      return "你" + list[i].text;
    }
  }
  return "";
}

module.exports = {
  KEY: KEY,
  CAP: CAP,
  ROSTER: ROSTER,
  EVENTS: EVENTS,
  hash: hash,
  dayKey: dayKey,
  load: load,
  save: save,
  refresh: refresh,
  block: block,
  selectBlock: selectBlock,
  greetTopic: greetTopic
};
