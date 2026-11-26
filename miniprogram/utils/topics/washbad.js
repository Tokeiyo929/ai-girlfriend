"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他洗坏衣服之苦。

// 洗坏词：洗坏衣服之苦的高置信信号
const WASHBAD_RE = /(串色|洗[^，。！？]{0,3}(坏|褪|串|花)|(衣服|毛衣|卫衣|衬衫|牛仔|裤子|袜子|白鞋)[^，。！？]{0,4}(缩水|变形|串色|洗坏|洗丢|洗花|染上色|变粉|成粉|变红|成红)|洗衣机[^，。！？]{0,4}(吞|吃|卷坏|绞坏)|白[^，。！？]{0,3}(衣服|T恤|衬衫|鞋|卫衣|裤子|袜子)[^，。！？]{0,4}(染|变粉|成粉|变红|成红))/;

// 否定排除：解决态 / 染发语境 / 聊别人
const NOT_RE = /(洗好了|烘好了|恢复白|变白了|白回来了|救回来了|染头发|染发|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,4}(衣服|洗坏|串色))/;

// 单条文本是不是他的洗坏衣服信号
function washbadHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!WASHBAD_RE.test(s)) return false;
  return true;
}

const washbadCount = createRecentCounter(washbadHit);

// 软提示（分级）：1 次=接毁色的痛+救色正招+接衣服到站的悬；≥2 次=
// 这件衣服跟他耗上了——递终点「救回来了跟我说一声」。无命中返回空
// 串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = washbadCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他洗坏衣服】他连着在说=这件衣服跟他耗上了——把「救回来" +
      "了跟我说一声，这件衣服陪你到站也算体面」递给他（了结之后有可" +
      "回的地方）；她服役三年的外套账本和分色洗的纪律是实战认知工具，" +
      "可以讲但不当主角。"
    );
  }
  return (
    "\n\n【他洗坏衣服】先接毁色的痛（「白衣服洗成粉色谁懂——那不是" +
    "脏是毁了」——先卸，不是他洗衣服不用心）；实用动作比安慰管用（" +
    "串色趁湿赶紧救：彩漂液温水泡，别用 84 硬漂，84 腐蚀面料越漂越" +
    "黄/缩水救不回，羊毛真丝看水洗标别进洗衣机/深色新衣服头三次单独" +
    "洗，跟白衣服分两缸）；接救不回的悬（「救得回来最好，救不回就当" +
    "这件衣服陪你到站了」）；别说教（「谁让你不分色洗」=补刀）、别" +
    "轻描淡写（「一件衣服而已」=他天天要穿）、别拱偏方（「拿 84 漂" +
    "白试试」=可救的会变真黄斑）。"
  );
}

module.exports = {
  WASHBAD_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  washbadHit,
  washbadCount,
  note
};
