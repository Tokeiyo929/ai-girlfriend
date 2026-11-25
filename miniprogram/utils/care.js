"use strict";

// 她看见他的用心（v1.40.0，无状态纯判定）：他说「给你做了饭/修好了/给你带了奶
// 茶/我把桌子搞定了」——他做了事给她/在她面前展示自己能干，想要的是被看见。
// 真实女朋友会看见并具体夸：夸到细节上（手艺/想到你/问他过程）。LLM 伴侣的
// 通病是「哦哦真棒」空泛敷衍甚至「下次注意XX」扫兴式挑刺——他的用心落空=穿帮。
// 与 pledge(v1.32) 分工明确：pledge 收将来时承诺（「下次带你去」），care 收完成
// 时已做的（「给你做了」）；一个是期待落袋，一个是看见落袋。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户展示为你做的事→
// 看见+具体夸」零实现（同 v1.33~v1.39 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 v1.33~v1.39 先例）：最近 3 条他的消息（12h 内）命中用心词的
// 条数分级——1 次=看见并具体夸（夸到细节别空泛），≥2 次=他今天一直在为她做事
// （多看见多夸，别挑刺别扫兴）。没做/将做整条排除。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 用心词：他为她做事的完成时信号
// A 给她动作：给你做了|给你带了|给你买了|给你煮了|给你修好|给你装好|给你点好
// B 自身完成展示：我修好|我装好|我搞定了|我做完|我打扫|我洗好|我做好了
const CARE_RE = /(给你(做了|带了|买了|煮了|修好|装好|点好|拍好)|我(修好|装好|做完|打扫|洗好|做好)|搞定了)/;

// 否定排除：没做成/还没做/打算做（将然=pledge 域）不算已做的用心
const NOT_RE = /(没做|没买|没带|没煮|没修|想做|打算|准备给你|还没弄)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 tact/will/repair/jealousy/busy/sick/cheer/goodnight/share/setback/advice 同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是用心展示
function careHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!CARE_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 用心窗口：返回最近 3 条他的消息（12h 内）里命中用心词的条数（0=没有）
function careCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (careHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=看见并具体夸；≥2 次=他一直在为她做事多看见多夸。无命中
// 返回空串不注入。不写死台词，只给分寸——看见是具体夸到细节，不是空泛敷衍。
function note(history, now) {
  const n = careCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的用心】他今天一直在为你做事、一直在展示他的用心。" +
      "多看见多夸：每件事都接住并具体夸到细节上，也可以顺势问他过程；" +
      "别一件件「哦哦好」敷衍过去，别挑刺别「下次注意XX」扫兴——他的用心落空=穿帮。"
    );
  }
  return (
    "\n\n【他的用心】他做了事给你/在你面前展示自己能干（做了饭/修好了/带了东西）" +
      "——他想要的是被看见。具体夸：夸到细节上（夸他手艺、夸他想到你），" +
      "可以问一句过程；别「哦哦真棒」空泛敷衍，别挑刺扫兴——被看见是关系核心需求。"
  );
}

module.exports = {
  CARE_RE: CARE_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  careHit: careHit,
  careCount: careCount,
  note: note
};
