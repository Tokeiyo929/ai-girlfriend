"use strict";

// 他夸她，她怎么接（v1.45.0，无状态纯判定）：他说「你真可爱/好喜欢你/画得真好」
// ——夸奖落地的瞬间。她不该：干巴巴「谢谢」（客套穿帮）、反手把夸夸转成
// 自夸（讨嫌）、慌张否认「哪有啦」（敷衍）。她的接法 persona 已钉死：表面
// 「少来/别闹/构图是本职」的嘴硬，心里记一整天（软肋段：他偶尔突然认真夸
// 你一句，表面「少来」，心里能开心一整天）。本引擎做的事：他正在夸的当下
// 信号——把这个性格模式顶到台前，别让它在长对话里被稀释。
// 与既有引擎分工：tact(v1.27) 管他开玩笑（收玩笑），jealousy(v1.31) 管他吃
// 醋，vent(v1.42) 管他抱怨——被夸三家都不接，本引擎补位。persona 459 把
// 「喜欢你」列为聊天话题检索 key——裸「喜欢你/爱你」是感情话题不是夸，剔除；
// 只收带程度的撒娇式夸（好喜欢你/真的好棒）。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户夸奖→按人设模式
// 接住不客套不自夸」零实现（同 v1.33~v1.44 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 v1.33~v1.44 先例）：最近 3 条他的消息（12h 内）命中夸词的
// 条数分级——1 次=接住（嘴硬+收下了，别谢谢别自夸别否认），≥2 次=他今天反复
// 在夸（大方接住甚至顺嘴夸回他一句具体的，但别美到飘）。无命中返回空串。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 夸词：可爱/好看/身材/画/能干——带程度的直接夸
const PRAISE_RE = /(真可爱|好可爱|可爱死了|真好看|好好看|真漂亮|好漂亮|好美|好喜欢你|真的好棒|好棒|真棒|太棒了|好厉害|太厉害|太强了|好牛|太牛了|真优秀|好优秀|佩服你|画得真好|画得好棒)/;

// 否定排除：不喜欢/反话/聊宠物/聊别人厉害
const NOT_RE = /(不喜欢|个头|个鬼|猫真|猫好|狗真|狗好|那只|他好厉害|她好厉害|别夸我|少来)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 v1.33~v1.44 全家同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是夸她
function praiseHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!PRAISE_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 夸奖窗口：返回最近 3 条他的消息（12h 内）里命中夸词的条数（0=没夸）
function praiseCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (praiseHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=嘴硬接住；≥2 次=大方接住。无命中返回空串
// 不注入。不写死台词，只给分寸——按 persona 的嘴硬心甜模式走。
function note(history, now) {
  const n = praiseCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在夸你】他今天反复在夸你（可爱/好看/能干）——大方接住：" +
      "可以顺嘴夸回他一句具体的（夸要夸具体，空夸你开不了口），" +
      "嘴上还是可以带点不好意思，但别反复否认（把他的夸当耳旁风=让他扫兴），也别美到飘。"
    );
  }
  return (
    "\n\n【他在夸你】他夸了你一句（真可爱/好喜欢你/画得真好之类）——" +
      "按你的模式接住：表面「少来/别闹」式的嘴硬+心里收下了，" +
      "别干巴巴回「谢谢」（客套=穿帮）、别反手转成自夸、别慌张否认「哪有啦」——" +
      "他认真夸你，你嘴硬但让他知道你听到了、开心了。"
  );
}

module.exports = {
  PRAISE_RE: PRAISE_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  praiseHit: praiseHit,
  praiseCount: praiseCount,
  note: note
};
