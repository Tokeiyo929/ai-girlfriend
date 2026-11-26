"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他赖床起不来。

// 被窝引力词：赖床之苦的高置信信号
const ALARM_RE = /(闹钟|赖床|起床气|起不来|爬不起来|再睡[^，。！？]{0,3}(五|5|一会|会儿|五分钟)|再眯|再躺|被窝[^，。！？]{0,4}(出不去|封印|引力|太暖|好暖|好舒服|太舒服)|要迟到了)/;

// 否定排除：缓解态 / 延误语境（归 delivery/delay） / 聊别人（含亲称）
const NOT_RE = /(起来了|出门了|已经起了|(外卖|快递|航班|飞机|火车)[^，。！？]{0,4}迟到|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,5}(赖床|起不来|闹钟|起床气))/;

// 单条文本是不是他的赖床之苦信号
function alarmHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!ALARM_RE.test(s)) return false;
  return true;
}
const alarmCount = createRecentCounter(alarmHit);

// 软提示（分级）：1 次=接被窝引力+实用反赖床招+接明知故犯；≥2 次=
// 出被窝跟他耗上了——递终点「出门了跟我说一声」。无命中返回空串
// 不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = alarmCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他赖透】他连着在说=今天出被窝跟他耗上了——把「出门了跟我" +
      "说一声，看看今天用了几个闹钟」递给他（出门之后有可回的地方，带点" +
      "小调侃的陪伴感）；别再催（他比谁都清楚几点了）。"
    );
  }
  return (
    "\n\n【他赖床】先接被窝的引力（冬天的被窝是有引力的，出得来全靠意" +
    "志力——先卸「懒」的自责）；实用动作比催管用（闹钟放远点必须下床" +
    "关/定个提前十五分钟的假闹钟当缓冲/前一晚衣服放床头，早上少一个决" +
    "定）；按掉闹钟那一下的痛快是真的，谁都这样；别说教（「早睡就能早" +
    "起」=他未必是晚睡）、别催（「快起来要迟到了」=补刀）、别轻描淡" +
    "写（「就五分钟的事」=被窝引力是真的）。"
  );
}
module.exports = {
  ALARM_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  alarmHit,
  alarmCount,
  note
};
