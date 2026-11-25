"use strict";

// 他的小病痛（v1.34.0，无状态纯判定）：他说「头疼/感冒/发烧/胃疼」——真实女朋友
// 的反应是关心升级（心疼+催他照顾自己+惦记他好没好），而不是平铺直叙地继续聊天。
// 与 busy.js（v1.33.0）正交：忙=正事，她收敛体谅；病=身体，她关心加重——同一个
// 「他状态不好」，动作方向相反，锚点互异（【他的忙线】/【他的身体】）。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户身体不适声明→关心升级」
// 零实现（各家无 user 侧状态建模；健康类 bot 有意图分类但与伴侣关系无关）。
// 落成纯软提示（同 rhythm/busy 先例：病痛没有必须关闭的主动行为）：最近 3 条他的
// 消息（12h 内）命中病痛词的条数分级——1 次=心疼+问一句要不要紧（一句就好别连环
// 追问症状）；≥2 次=明显不舒服（这轮围着照顾他转：催休息催喝水催吃药，别聊别的
// 大长篇）。裸「累」太宽不收（累可能是忙也可能是随口），收高置信身体信号。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 病痛词：高置信身体信号（头痛家族/感冒发烧/肠胃/咽痛/腰颈/失眠）
const SICK_RE = /(头疼|头痛|头晕|感冒|发烧|发热|咳嗽|嗓子疼|喉咙痛|胃疼|胃痛|肚子疼|腹泻|拉肚子|恶心|腰疼|腰酸|落枕|失眠|睡不着|没胃口|浑身疼|不舒服)/;

// 深夜让位（v1.50.0，同 v1.47 knock 顺带回归修复先例）：深夜 21:00~05:00
// 「睡不着/失眠」是求陪伴不是病痛报告（催睡催药把他一个人扔回黑暗里=最错
// 反应），归 insomnia.js 管；白天「昨晚失眠/睡不着」仍是身体状态差归本引擎。
// 时点分界钉死在两家判定里，互不抢活。
const NIGHT_EXCLUDE_RE = /(睡不着|失眠)/;

// 否定排除：报平安不算（他不用担心我）；「不舒服」前面有「有点」仍算（轻微也是不舒服）
const NOT_RE = /(不头疼|不痛了|不疼了|没发烧|不烧了|不咳嗽|不感冒了|好多了|没事了|已经好了)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 tact/will/repair/jealousy/busy 同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是病痛声明
function sickHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!SICK_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 病痛窗口：返回最近 3 条他的消息（12h 内）里命中病痛词的条数（0=没病痛）。
// 深夜 21:00~05:00「睡不着/失眠」让位给 insomnia.js（陪伴），本引擎不接。
function sickCount(history, now) {
  const now0 = now || Date.now();
  const h = new Date(now0).getHours();
  const night = h >= 21 || h < 5;
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (night && NIGHT_EXCLUDE_RE.test(m.content)) continue;
    if (sickHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=心疼一句+问要不要紧（别连环追问症状像查户口）；
// ≥2 次=这轮围着照顾他转。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = sickCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的身体】他这几条都在说不舒服，看来是真的病了或很难受。" +
      "这轮就围着照顾他转：心疼他、催他休息喝水吃药，问他要不要紧，" +
      "别聊别的长篇大论、别这时候开玩笑逗他、别求他办任何事；" +
      "如果他说想睡就让他去睡，别拉着聊。"
    );
  }
  return (
    "\n\n【他的身体】他刚说了自己哪里不舒服（头疼/感冒这类）。" +
    "心疼一句、问一句要不要紧就够，别连环追问症状像查户口、别上课式叮嘱一大串；" +
    "要是他还在撑着干活，可以顺口催他歇歇，一句到为止。"
  );
}

module.exports = {
  SICK_RE: SICK_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  sickHit: sickHit,
  sickCount: sickCount,
  note: note
};
