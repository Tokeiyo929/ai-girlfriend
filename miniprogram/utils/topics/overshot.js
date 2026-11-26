"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他坐过站之苦。

// 坐错词：坐错车之苦的高置信信号
const OVERSHOT_RE = /(坐过站|坐反|过站|过了站|多坐了|多坐[^，。！？]{0,2}站|下错站|下错了[^，。！？]{0,2}站|反方向[^，。！？]{0,3}(坐|地铁|公交|车)|坐[^，。！？]{0,3}(错车|错站|错方向)|(地铁|公交|车)[^，。！？]{0,3}坐反)/;

// 否定排除：解决态 / 票的语境 / 经过站误中 / 聊别人
const NOT_RE = /(到站了|下站了|赶上了|折回来了|到家了|没事了|抢票|买票|车票|票没了|经过|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,4}(坐过站|坐反|下错站))/;

// 单条文本是不是他的坐错车之苦信号
function overshotHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!OVERSHOT_RE.test(s)) return false;
  return true;
}

const overshotCount = createRecentCounter(overshotHit);

// 软提示（分级）：1 次=接坐错的懵+实用折返招+接到站的悬；≥2 次=
// 这一路跟他耗上了——递终点「到站了跟我说一声」。无命中返回空串
// 不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = overshotCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他坐过站】他连着在说=这一路跟他耗上了——把「到站了跟" +
      "我说一声，路再反也是在回来的路上」递给他（了结之后有可回的地" +
      "方）；她倒垃圾忘钥匙的忘性是同伙身份，可以讲但不当主角。"
    );
  }
  return (
    "\n\n【他坐过站】先接坐错车的懵（「车门开了才知道坐过站，那个" +
    "懵谁碰上谁懂」——先卸，不是他不长眼）；实用动作比安慰管用（" +
    "坐过站先看导航最近一站折返还是继续坐回来，别急着下车瞎跑/坐反" +
    "了先确认末班车时间，晚上别赌最后一班/手机玩着容易过站，导航定" +
    "个到站提醒比靠自己记靠谱）；接赶路的悬（「到站了跟我说一声，" +
    "路再反也是在回来的路上」）；别笑话他（「怎么坐反的」=他正懊" +
    "恼着，笑一句就是补刀）、别说教（「坐车要专心啊」=补刀）、别" +
    "轻描淡写（「下一站下呗」=反方向不是一站的事）、别科普（「怎么" +
    "不看线路图」=他正懵着不想上课）。"
  );
}

module.exports = {
  OVERSHOT_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  overshotHit,
  overshotCount,
  note
};
