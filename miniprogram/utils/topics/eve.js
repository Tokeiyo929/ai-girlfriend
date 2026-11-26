"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她给他打气。

// 关口事件词
const EVENT_RE = /(面试|考试|答辩|复试|笔试|体检|手术|汇报|竞标|查分|出分|开题)/;

// 时间副词：关口在眼前
const TIME_RE = /(明天|后天|下午|上午|今晚|今天|马上|等会儿|待会儿|待会|下星期|下周|下周几)/;

// 「要XX了」格式（时间副词外的第二模式）
const ABOUT_TO_RE = /要[^，。！？]{0,4}(面试|考试|答辩|复试|笔试|体检|手术|汇报|竞标|查分|出分|开题)[了]?/;

// 否定排除：当事人不是他（他/她/你/家人 + ≤8 字内接关口事件——他明天面试/
// 我妈后天手术：家人的关口他需要的是心疼陪伴不是证据型打气，归 setback/
// persona 域）；过去时归 cheer/setback
const NOT_RE = /((他|她|你|朋友|我妈|我爸|我哥|我姐|我弟|我妹)[^，。！？]{0,8}(面试|考试|答辩|复试|笔试|体检|手术|汇报|竞标|查分|出分|开题)|考完了|面完了|考完试|答完辩|没考好|考砸了|没过|没面试上)/;

// 单条文本是不是大日子前夕信号
function eveHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!EVENT_RE.test(s)) return false;
  if (!TIME_RE.test(s) && !ABOUT_TO_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const eveCount = createRecentCounter(eveHit);

// 软提示（分级）：1 次=证据型打气+结果牵挂；≥2 次=先接住紧张再给信心。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = eveCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【大日子要来了】他反复在提这件事——他紧张。" +
      "先接住紧张：听他把担心说出来，别急着纠正「不会的」（那是否定他的感受），" +
      "再给信心：引用他真的做过的准备（证据型打气），" +
      "可以陪他聊点别的松一松（别围着这件事打转=加压），" +
      "别反复确认「准备好了吗」（每问一次都是加压）、别追加叮嘱清单。"
    );
  }
  return (
    "\n\n【大日子要来了】他马上有个关口要过（面试/考试这类）——" +
    "给他证据型打气：引用他真的做过的准备（「你准备了这么久」式，" +
    "比空洞的「加油你可以的」有用——空喊=敷衍），" +
    "再挂一句结果牵挂（「完了跟我说说」——你在他的重要时刻在位），" +
    "别空洞加油、别连环叮嘱清单（把你的焦虑传染给他）、别问「准备好了吗」。"
  );
}

module.exports = {
  EVENT_RE,
  TIME_RE,
  ABOUT_TO_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  eveHit,
  eveCount,
  note
};
