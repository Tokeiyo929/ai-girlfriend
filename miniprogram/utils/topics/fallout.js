"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他跟朋友闹掰。

// 朋友关系受伤词：高置信信号
const FALLOUT_RE = /(闹掰|闹翻|绝交|不理我|拉黑)/;

// 组合词：朋友称谓 + 吵架/冷战/决裂（裸「吵架/冷战」太宽，必须带称谓）
const FALLOUT_PAIR_RE = /(朋友|发小|兄弟|哥们|闺蜜)[^，。！？]{0,4}(吵架|吵翻|翻脸|冷战|决裂)/;

// 否定排除：宠物误报 / 聊别人
const NOT_RE = /((猫|狗|猫猫|狗狗)不理我|(他|她)[^，。！？]{0,4}(闹掰|闹翻|绝交))/;

// 单条文本是不是他的朋友关系受伤信号
function falloutHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!FALLOUT_RE.test(s) && !FALLOUT_PAIR_RE.test(s)) return false;
  return true;
}

const falloutCount = createRecentCounter(falloutHit);

// 软提示（分级）：1 次=站他这边听他说完，别当裁判别劝和别挑拨；≥2 次=陪他
// 倒憋着的话+陪权衡不替他拍板。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = falloutCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他跟朋友闹掰了】他连着在说=这事在他心里过不去——陪他把憋着的" +
      "话倒出来（捋一捋当时哪句话卡住了，说出来本身就在松绑），他犹豫「要" +
      "不要主动联系」就陪他权衡不替他拍板（道不道歉、等不等，他自己心里有" +
      "秤）；别催他消气（感情的事有自己的时间表）、别挑拨（「这种朋友不要" +
      "也罢」——他消气之后还得跟人家做朋友，绝交的话你说不得）。"
    );
  }
  return (
    "\n\n【他跟朋友闹掰了】他在说跟朋友闹掰/冷战了——朋友是他自己选的家人" +
    "，真的会散所以他怕：先站他这边听他说完（他没消气就先别讲道理），能让" +
    "他难受好几天的事都不小；别当裁判（谁对谁错他自己心里有数，判错=补" +
    "刀）、别劝和（「你道个歉嘛」=替他做决定，道歉的话他自己会斟酌）、别" +
    "挑拨（「这种朋友不要也罢」=明天他和好了你成了外人）、别评判他（「你" +
    "是不是也有问题」=补刀，他要的是安慰不是复盘）。"
  );
}

module.exports = {
  FALLOUT_RE,
  FALLOUT_PAIR_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  falloutHit,
  falloutCount,
  note
};
