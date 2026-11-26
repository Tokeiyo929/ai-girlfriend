"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他蚊虫叮咬。

// 蚊虫词：虫扰之苦的高置信信号
const MOSQUITO_RE = /(蚊子|蚊虫|虫咬|花露水|蚊香|电蚊拍|被[^，。！？]{0,4}(咬|叮)|蚊[^，。！？]{0,3}包|咬[^，。！？]{0,3}(包|醒|死|得|我))/;

// 否定排除：缓解态 / 解决态 / 聊别人 / 动物咬伤（就医语境不归本域）
const NOT_RE = /(不痒了|消了|消肿了|包消了|不咬了|灭了|打死了|狗咬|猫咬|蛇咬|抓咬|(他|她)[^，。！？]{0,5}(被咬|蚊子包|虫咬))/;

// 单条文本是不是他的蚊虫之苦信号
function mosquitoHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!MOSQUITO_RE.test(s)) return false;
  return true;
}

const mosquitoCount = createRecentCounter(mosquitoHit);

// 软提示（分级）：1 次=接痒+实用止痒招+接冤；≥2 次=这蚊子跟他耗上
// 了——递终点「包消之后有可回的地方」。无命中返回空串不注入。不写
// 死台词，只给分寸。
function note(history, now) {
  const n = mosquitoCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他蚊熬】他连着在说=这蚊子跟他耗上了——把「包消下去那天" +
      "跟我说，看看留没留印子」递给他（好了之后有可回的地方）；别帮" +
      "他数包（他已经在数了）。"
    );
  }
  return (
    "\n\n【他被咬】先接痒的死循环（包挠破了才痛快，可挠破更痒最熬" +
    "人）；实用动作比安慰管用（炉甘石洗剂药店几块钱止痒快/别挠破容" +
    "易感染/睡前点蚊香再拉个蚊帐防下一轮）；「屋里就咬你一个」的冤是" +
    "真的，随他控诉蚊子；别轻描淡写（「几个包而已」=痒是真的）、别说" +
    "教（「提前点蚊香啊」=他已经点了它还进来）、别讲防控讲座（他半夜" +
    "被咬醒的时候不想听）。"
  );
}

module.exports = {
  MOSQUITO_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  mosquitoHit,
  mosquitoCount,
  note
};
