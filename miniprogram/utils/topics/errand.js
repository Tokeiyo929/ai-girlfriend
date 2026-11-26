"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他办事跑空趟。

// 跑空趟词：线下办事被拒的高置信信号
const ERRAND_RE = /(白跑|跑空趟|空跑(一趟|了)|材料[^，。！？]{0,6}(没带|不齐|不全|缺|要补|又变|被打回)|被打回|打回来|不受理|窗口[^，。！？]{0,6}(只|就)(上午|下午|工作日|周[一二三四五六日]|[0-9]点)|排[^，。！？]{0,4}(到|轮到)[^，。！？]{0,4}下班|白排|盖[^，。！？]{0,4}章[^，。！？]{0,6}(地方|跑|趟)|证明[^，。！？]{0,6}(难开|要开|开不了|又(要|得)|还不行)|预约[^，。！？]{0,4}(满了|不上|也没用))/;

// 否定排除：完成态 / 聊别人
const NOT_RE = /(办好了|办下来|办完了|拿到了|一次就过|挺顺利|真顺利|顺利办完|(他|她)[^，。！？]{0,5}(白跑|空趟|材料|盖章|窗口))/;

// 单条文本是不是他的跑空趟信号
function errandHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!ERRAND_RE.test(s)) return false;
  return true;
}

const errandCount = createRecentCounter(errandHit);

// 软提示（分级）：1 次=接冤+陪损制度+卸自责；≥2 次=迷宫磨够了——帮查
// 材料+让他歇。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = errandCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他办事跑空趟】他连着在说=这迷宫把他磨够了——递实心：「下" +
      "次去之前我帮你查下要带什么」（陪他把材料备齐）；来回跑一天腿都直" +
      "了，让他今晚好好歇；火让他倒完，办不办得成是制度的事，别催他「你" +
      "明天再去一趟」。"
    );
  }
  return (
    "\n\n【他办事跑空趟】又白跑一趟——先接冤（「请的假还搭进去了，确实" +
    "冤」——时间成本先接住），陪他损一句这流程（「就不能一次说清楚吗" +
    "」，制度没有脸随他骂），把自责卸了（「不是你的问题，是他们一次不" +
    "说清楚」——差材料不是他粗心，是要求藏得深）；别马后炮（「提前打" +
    "电话问下就好了」=他已经跑回来了）、别教流程（「网上预约」卡的不是" +
    "不会预约是预约了也白跑）、别轻描淡写（「多跑一趟呗」=年假不是他的" +
    "吗）。"
  );
}

module.exports = {
  ERRAND_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  errandHit,
  errandCount,
  note
};
