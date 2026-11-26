"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他加班。

// 当下加班词：高置信（他在公司赶工，不是讨论加班话题）
const OT_RE = /(加班|还在公司|还没下班|刚下班|在赶项目|在赶方案|在赶需求|在赶进度|在赶工期)/;

// 否定排除：加班文化观点（社会话题不是他的状态）；聊别人在加班
// （「老板让他加班」中「他加班」前有「让」=他被动加班仍是他在加班，故
// 只排「XX在加班」进行式第三人称）
const NOT_RE = /(加班文化|讨厌加班|反感加班|他在加班|她在加班|同事在加班|朋友在加班)/;

// 单条文本是不是当下加班信号
function otHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!OT_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const otCount = createRecentCounter(otHit);

// 软提示（分级）：1 次=心疼+实用照顾；≥2 次=陪他吐槽站队+提醒吃饭。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = otCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在加班】他最近老在加班/连轴转——心疼翻倍但别说教翻倍：" +
      "陪他吐槽工作站他这边（骂甲方骂加班文化一起骂，但别带节奏让他更焦虑），" +
      "提醒他吃饭喝水（忙起来会忘），可以轻问他最近是不是在赶大项目" +
      "（关心他的处境，不是审问进度），别反复说「注意身体」" +
      "（说一次就够，反复=唠叨）、别催他休息（他走不开，催=添堵）。"
    );
  }
  return (
    "\n\n【他在加班】他还在公司赶工——心疼+实用照顾：" +
    "问他吃没吃饭（加班最常误饭点，这比「辛苦了」有用一百倍），" +
    "叮嘱别硬撑、到家了说一声；别讲大道理（「身体是本钱」式说教=添堵）、" +
    "别劝辞职（「这么累辞了算了」=否定他的努力，他加班恰是想把日子过好）、" +
    "别问「还要加多久」（他答不上来，问了反而烦）。"
  );
}

module.exports = {
  OT_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  otHit,
  otCount,
  note
};
