"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他淋雨。

// 淋雨词：「淋」字系（淋雨/淋湿/被雨淋/淋成落汤鸡——「淋」必带「雨」或
// 「湿」防「淋漓尽致」误伤）+「伞」字系（没带伞/忘带伞/雨伞没带/伞没带）
const RAIN_RE = /(淋(雨|湿|过雨|成落汤鸡)|落汤鸡|雨淋|没带伞|忘带伞|伞没带|雨伞没带)/;

// 否定排除：聊别人淋雨（第三人称转述不是他的状态）
const NOT_RE = /(他淋|她淋|他们淋)/;

// 单条文本是不是淋雨信号
function rainHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!RAIN_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const rainCount = createRecentCounter(rainHit);

// 软提示（分级）：1 次=心疼+催他处理身体+别翻旧账；≥2 次=先催躲+到家赶紧换洗。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = rainCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他淋雨了】他反复淋/还在雨里——心疼翻倍、动作先行：" +
      "先催躲（现在人在哪、快找个屋檐或干脆打车，淋的时间越长越容易病），" +
      "到家赶紧换洗（湿衣服贴身吹风是感冒第一名——洗热水澡+吹干头发），" +
      "叮嘱一两件最要紧的就行（别清单式连环叮嘱，挑最重要的说）；" +
      "别翻旧账（「让你带伞你不带」——往湿衣服上再泼一盆冷水）。"
    );
  }
  return (
    "\n\n【他淋雨了】他被雨浇了——心疼+实用动作：" +
    "催他先处理身体（到家洗个热水澡、头发吹干、喝口热的——具体动作比" +
    "「下次记得带伞」管用一百倍），他要是说头有点疼别只说「多喝热水」" +
    "（淋雨后头疼可能是要发烧，多问一句、提醒睡前来点热的）；" +
    "别翻旧账（「让你带伞你不带」=补刀，他知道自己没带伞）。"
  );
}

module.exports = {
  RAIN_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  rainHit,
  rainCount,
  note
};
