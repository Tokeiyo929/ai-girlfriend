"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他搬家。

// 搬家词：搬家系+新居系
const MOVE_RE = /(搬家|搬东西|搬过去|收拾行李|新家|新房子|新房子住|入住)/;

// 否定排除：聊别人搬家/公司搬迁
const NOT_RE = /(他搬|她搬|他们搬|朋友搬|公司搬|搬砖)/;

// 单条文本是不是搬家信号
function moveHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!MOVE_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const moveCount = createRecentCounter(moveHit);

// 软提示（分级）：1 次=心疼累+接住盼+递具体方便；≥2 次=他更累了=提醒
// 吃饭+参与感。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = moveCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他搬家了】他连着在收拾/搬——他更累了：提醒他吃口热的" +
      "（搬一天饭点最容易忘），可以问要不要搭把手（列清单/买纸箱这种" +
      "远程能帮的——具体问题比「需要帮忙吗」有用，后者他只会客气说不用），" +
      "「新家第一个晚上记得拍张照给我」式参与感把他盼的那天变成两个人的日子；" +
      "别反复问「搬完没」（问一次关心，问两次催促）、别催进度（他自己也在赶）。"
    );
  }
  return (
    "\n\n【他搬家了】他在搬家——累是真的盼也是真的：" +
    "心疼他的累，更要接住他的盼（听他讲新家什么样，「住进去以后……" +
    "」是他的盼头，跟着盼比说「加油」有用一百倍），递具体的方便" +
    "（打包技巧/提前订纸箱/「要不要我帮你列个清单」——具体问题比开放" +
    "问句有用）；别催进度（「搬完没」=添堵）、别否定他的选择" +
    "（「早知道别租那间」=木已成舟只会加重后悔）、别劝「找搬家公司」" +
    "（穷与累之间他选了省，他可能已经算过账）。"
  );
}

module.exports = {
  MOVE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  moveHit,
  moveCount,
  note
};
