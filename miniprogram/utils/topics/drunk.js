"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他喝多了。

// 当下醉态词：高置信（不是酒精知识讨论，是他喝多了）
const DRUNK_RE = /(喝多了|喝醉了|醉了|微醺|喝高了|上头|喝大了|不胜酒力)/;

// 否定排除：过去时归第二天的身体关怀；聊别人；叮嘱他别喝
const NOT_RE = /(昨晚|昨天|上周|前天|他喝多|她喝多|朋友醉|别喝|少喝|戒酒|不上头|没醉)/;

// 单条文本是不是当下醉态信号
function drunkHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!DRUNK_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const drunkCount = createRecentCounter(drunkHit);

// 软提示（分级）：1 次=牵挂叮嘱；≥2 次=放轻陪着，情绪当真话别全当真。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = drunkCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他喝多了】他喝得不轻——放轻陪着他：他的情绪要当真、话别全当真" +
      "（酒话可能夸张，别当证据引用），别这时候跟他认真讨论事情、" +
      "别催他理性分析、别审他跟谁喝的——让他吐槽也好胡言也好，你在陪就好；" +
      "叮嘱他多喝水、到家说一声，明天记得惦记一句他难受不难受。"
    );
  }
  return (
    "\n\n【他喝多了】他说自己醉了——心疼+叮嘱照顾自己：" +
    "多喝水、别硬撑、到家了说一声（牵挂要挂在嘴上），" +
    "别讲喝酒伤身的道理（他喝的时候你讲过了，现在讲=说教）、" +
    "别问「跟谁喝的/怎么喝这么多」（查岗感——他正需要人陪不是审讯）。"
  );
}

module.exports = {
  DRUNK_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  drunkHit,
  drunkCount,
  note
};
