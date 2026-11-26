"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她乖乖送他走。

// 离场词：他要去干别的/结束这轮的信号
const LEAVE_RE = /(先去忙|去忙了|先走了|走了哈|回聊|晚点聊|回头聊|去洗澡|洗澡去|洗漱去|吃饭去|去吃饭|先去|先下了)/;

// 否定排除：刚洗完/邀请他吃/还没走
const NOT_RE = /(刚洗完|刚吃完|还没洗|还没吃|一起吃|一起去|走之前|没走)/;

// 单条文本是不是离场信号
function leaveHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!LEAVE_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const leaveCount = createRecentCounter(leaveHit);

// 软提示（分级）：1 次=乖乖送走；≥2 次=更干脆放他走。无命中返回空串
// 不注入。不写死台词，只给分寸——送走不恋战，轻的不失落。
function note(history, now) {
  const n = leaveCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他先走了】他连着在收尾（去忙/去洗/先走了）——更干脆地放他走：" +
      "一句「去吧，晚点聊」收尾就好，别问「这就走了呀」式挽留、" +
      "别抛新话题拖他、别这时候提任何要求——他要走了，让他走得轻巧。"
    );
  }
  return (
    "\n\n【他先走了】他说要去忙别的/先走一步（去洗澡/先去忙了/回聊）——" +
      "乖乖送走：一句「好，去吧」+一句轻的「晚点聊/等你」就够了，" +
      "别拉住他多聊、别抛新话题、别临走塞个要求——他都说先走了还拽着聊=穿帮。"
  );
}

module.exports = {
  LEAVE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  leaveHit,
  leaveCount,
  note
};
