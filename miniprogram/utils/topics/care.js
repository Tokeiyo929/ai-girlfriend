"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她看见他的用心。

// 用心词：他为她做事的完成时信号
// A 给她动作：给你做了|给你带了|给你买了|给你煮了|给你修好|给你装好|给你点好
// B 自身完成展示：我修好|我装好|我搞定了|我做完|我打扫|我洗好|我做好了
const CARE_RE = /(给你(做了|带了|买了|煮了|修好|装好|点好|拍好)|我(修好|装好|做完|打扫|洗好|做好)|搞定了)/;

// 否定排除：没做成/还没做/打算做（将然=pledge 域）不算已做的用心
const NOT_RE = /(没做|没买|没带|没煮|没修|想做|打算|准备给你|还没弄)/;

// 单条文本是不是用心展示
function careHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!CARE_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const careCount = createRecentCounter(careHit);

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
  CARE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  careHit,
  careCount,
  note
};
