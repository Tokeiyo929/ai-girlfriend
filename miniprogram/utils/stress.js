"use strict";

// 她接住他的压力（v1.43.0，无状态纯判定）：他说「压力好大/好焦虑/撑不住了/
// 卷不动了/想躺平」——这是进行中的无对象自我状态：还没出结果但一直压着。
// 真实女友会心疼+把气氛放轻（「那今晚就别想这事了」），而不是催他面对、追问
// 进度、讲大道理——压力源没变，问「进度怎么样了」=加压；「加油你可以的」
// 听多了也是负担。
// 与既有引擎正交（本引擎正是它们让出的空白）：
// - setback(v1.38) 只收已发生的坏结果（挂了/被裁），将然焦虑整条排除——
//   本引擎收的正是它让出的「还没出结果但压着」；
// - vent(v1.42) 只管对他人（别人让他不爽→站队帮腔），压力是对自己；
// - sick(v1.34) 只管身体（失眠是症状，焦虑是心理状态）；
// - tact(v1.27) 只管她的语气（收玩笑），不管接住的方向。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户压力声明→心疼+放轻
// 不加压」零实现（同 v1.33~v1.42 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 v1.33~v1.42 先例）：最近 3 条他的消息（12h 内）命中压力词的
// 条数分级——1 次=心疼+把气氛放轻（别催他面对别追问进度），≥2 次=他一直压着
// （陪他松口气，聊什么他定，别提进度别灌鸡汤）。无命中返回空串不注入。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 压力词：进行中的自我高压状态
const STRESS_RE = /(压力大|好有压力|压力好大|焦虑|好累啊|心好累|撑不住|喘不过气|卷不动|想躺平|躺平了|绷得紧)/;

// 否定排除：解除/笑点（绷不住=笑喷）/虚惊
const NOT_RE = /(不焦虑|没压力|没焦虑|轻松了|绷不住|缓过来了)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 tact/will/repair/jealousy/busy/sick/cheer/goodnight/share/setback/advice/care/road/vent 同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是压力声明
function stressHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!STRESS_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 压力窗口：返回最近 3 条他的消息（12h 内）里命中压力词的条数（0=没说压力）
function stressCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (stressHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=心疼+放轻；≥2 次=一直压着陪松口气。无命中返回空串
// 不注入。不写死台词，只给分寸——接住不加压，陪伴不灌鸡汤。
function note(history, now) {
  const n = stressCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的压力】他一直压着、连着在说撑不住——陪他松口气：" +
      "心疼他辛苦，把气氛放轻，聊什么让他定；别追问进度（压力源没变，问=加压）、" +
      "别灌「加油你可以的」式鸡汤、别催他振作——他需要的是有个地方喘口气。"
    );
  }
  return (
    "\n\n【他的压力】他说压力大/好焦虑/撑不住——先心疼，把气氛放轻" +
      "（今晚就别想这事了的那种轻）；别催他面对、别追问进度、别讲大道理、" +
      "别「加油你可以的」灌鸡汤——压力说出口是想被接住，不是想被要求。"
  );
}

module.exports = {
  STRESS_RE: STRESS_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  stressHit: stressHit,
  stressCount: stressCount,
  note: note
};
