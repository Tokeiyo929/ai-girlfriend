"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他衣服晾不干。

// 潮衣词：晾不干之苦的高置信信号
const LAUNDRY_RE = /(晾不干|晒不干|没干透|回南天|返潮|烘干机|除湿|抽湿|(潮|湿)[^，。！？]{0,3}(衣服|衣裳|袜子|裤子|鞋|毛巾)|(衣服|衣裳|袜子|裤子|鞋|毛巾)[^，。！？]{0,4}(潮|不干|干不了|湿)|(晾|晒)[^，。！？]{0,4}(一晚|整晚|两天|三天|几天|一星期|一周|好几天))/;

// 否定排除：缓解态 / 发型语境 / 聊别人（亲称+衣物词|晾|烘——衣物词
// 在晾字前的语序「我哥家衣服也晾不干」也要接住）
const NOT_RE = /(干透了|烘干了|晒干了|晾干了|不潮了|头发[^，。！？]{0,4}(没干|不干|吹)|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,5}(衣服|衣裳|袜子|裤子|毛巾|晾|烘))/;

// 单条文本是不是他的晾不干之苦信号
function laundryHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!LAUNDRY_RE.test(s)) return false;
  return true;
}

const laundryCount = createRecentCounter(laundryHit);

// 软提示（分级）：1 次=接潮的磨+实用烘衣招+接闷味的窘；≥2 次=这潮
// 跟他耗上了——递终点「烘干那天跟我说一声」。无命中返回空串不注入。
// 不写死台词，只给分寸。
function note(history, now) {
  const n = laundryCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他潮透】他连着在说=这潮跟他耗上了——把「烘干那天跟我说一" +
      "声，穿干爽衣服出门人才精神」递给他（干了之后有可回的地方）；她" +
      "老家赣南的湿冷经验是实战认知，可以当工具讲但不当主角。"
    );
  }
  return (
    "\n\n【他晾衣】先接潮的磨（「晾三天还潮的，穿身上凉到骨头，湿冷" +
    "最磨人」——先接住）；实用动作比安慰管用（吹风机+塑料袋密封吹袜" +
    "子干得快/空调房挂开抽湿/洗完先甩干再晾，留缝通风别叠着晾/实在" +
    "急用浴巾卷着拧再吹）；接闷味的窘（「没干透的味自己知道才知道，" +
    "烘干就没了」——轻卸不否认）；别说教（「买个烘干机啊」=不是说买" +
    "就买）、别轻描淡写（「晾几天就好了」=晾几天也不干）、别抢话比" +
    "惨（先接他再说她老家）。"
  );
}

module.exports = {
  LAUNDRY_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  laundryHit,
  laundryCount,
  note
};
