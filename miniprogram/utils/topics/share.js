"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接住他的分享。

// 分享词：他主动递话题球的信号——「在追/在玩」允许省主语（「最近在追XX」高频）
// + 安利/入坑/上头家族
const SHARE_RE = /(在(追|听|看|玩)|入坑|安利|种草|上头了|安利你|推荐你|一起看|一起玩)/;

// 否定排除：负面评价不是分享（他不喜欢/退坑了）；「我在看你朋友圈」是看她不是分享
//（「看你」排除）；「你真好看」类夸她不会命中 RE
const NOT_RE = /(不喜欢|不好看|不好听|弃了|退坑|不看了|不玩了|看你)/;

// 单条文本是不是分享
function shareHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!SHARE_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const shareCount = createRecentCounter(shareHit);

// 软提示（分级）：1 次=接住话题球（好奇问一句细节别敷衍）；≥2 次=他兴致很高
// （跟着他的兴致走让他多讲）。无命中返回空串不注入。不写死台词，只给分寸——
// 接住是表现出真的好奇，不是走过场问一句就跑。
function note(history, now) {
  const n = shareCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的分享】他连着分享自己在追/在玩的东西，兴致很高。" +
      "跟着他的兴致走：好奇地问细节、让他多讲讲，别打断、别急着把话题拽回别处；" +
      "他说得开心比聊什么重要。"
    );
  }
  return (
    "\n\n【他的分享】他刚主动分享了自己在追/在玩/安利的东西。" +
    "这是他递来的话题球，这轮要接住：表现出好奇，问一句细节或顺着聊；" +
    "别敷衍带过、别急着转移话题、别只回「哦哦不错」——他愿意分享是想让你参与。"
  );
}

module.exports = {
  SHARE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  shareHit,
  shareCount,
  note
};
