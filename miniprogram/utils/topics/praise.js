"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 他夸她，她怎么接。

// 夸词：可爱/好看/身材/画/能干——带程度的直接夸
const PRAISE_RE = /(真可爱|好可爱|可爱死了|真好看|好好看|真漂亮|好漂亮|好美|好喜欢你|真的好棒|好棒|真棒|太棒了|好厉害|太厉害|太强了|好牛|太牛了|真优秀|好优秀|佩服你|画得真好|画得好棒)/;

// 否定排除：不喜欢/反话/聊宠物/聊别人厉害
const NOT_RE = /(不喜欢|个头|个鬼|猫真|猫好|狗真|狗好|那只|他好厉害|她好厉害|别夸我|少来)/;

// 单条文本是不是夸她
function praiseHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!PRAISE_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const praiseCount = createRecentCounter(praiseHit);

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
  PRAISE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  praiseHit,
  praiseCount,
  note
};
