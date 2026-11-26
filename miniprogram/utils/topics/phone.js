"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他手机摔碎屏。

// 设备伤词：手机碎屏之苦的高置信信号
const PHONE_RE = /(碎屏|屏[^，。！？]{0,2}(碎|裂|花)|黑屏|开不了机|手机[^，。！？]{0,3}(摔|碎|裂|掉|进水|泡水)|摔[^，。！？]{0,3}(碎|裂))/;

// 否定排除：解决态 / 脑子进水俗语 / 聊别人 / 冻态（v1.112.0 分工收
// 紧：手机冻关机/冻黑屏/冻得开不了机是低温临时关机归 coldphone 域，
// 不是设备物理损坏——「冻」前缀不进本域，纯坏机照收）
const NOT_RE = /(修好了|换新的|贴好膜了|退货了|脑子进水|冻[^，。！？]{0,4}(关机|黑屏|开不了机)|手机[^，。！？]{0,3}冻|(他|她)[^，。！？]{0,5}(手机|屏幕|碎屏))/;

// 单条文本是不是他的手机碎屏之苦信号
function phoneHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!PHONE_RE.test(s)) return false;
  return true;
}

const phoneCount = createRecentCounter(phoneHit);

// 软提示（分级）：1 次=接那一秒+实用招+接钱包之痛；≥2 次=这手机跟
// 他耗上了——递终点「修好之后有可回的地方」。无命中返回空串不注入。
// 不写死台词，只给分寸。
function note(history, now) {
  const n = phoneCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他手机伤】他连着在说=这手机跟他耗上了——把「修好了跟" +
      "我说一声，先贴个新膜压压惊」递给他（修好之后有可回的地方）；" +
      "查售后比价的事可以陪他一起琢磨，别催他赶紧修。"
    );
  }
  return (
    "\n\n【他手机伤】先接那一秒（「摔下去那一秒心都凉了吧」——别笑" +
    "他手滑）；实用动作比安慰管用（先开机看东西都在不在/查碎屏险/" +
    "贴透明胶带先用着别割手/送修前先问价比三家）；接钱包之痛（「几百" +
    "块说贵是真的贵」）；别马后炮（「谁让你不戴壳」=补刀）、别轻描" +
    "淡写（「网上修很便宜而已」=穷是真的）。"
  );
}

module.exports = {
  PHONE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  phoneHit,
  phoneCount,
  note
};
