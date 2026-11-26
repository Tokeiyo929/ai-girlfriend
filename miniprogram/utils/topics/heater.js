"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他屋里冷取暖之苦。

// 取暖词：屋里冷之苦的高置信信号
const HEAT_RE = /(暖气|供暖|地暖|供热|供热费|取暖费|排气阀|小太阳|电暖器|暖风机|电热毯|热水袋|暖手宝|湿冷|魔法攻击|(屋里|房间|卧室|室内)[^，。！？]{0,6}(冷|冰|不热)|(空调)[^，。！？]{0,8}(不制热|不热|吹冷风|冷风|没热|费电|热不起来))/;

// 否定排除：缓解报喜态 / 聊别人（含亲称）
const NOT_RE = /(暖和了|不冷了|热乎了|来暖气了|暖气来了|来热气了|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,5}(暖气|屋里冷|取暖))/;

// 单条文本是不是他的屋里冷之苦信号
function heatHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!HEAT_RE.test(s)) return false;
  return true;
}

const heatCount = createRecentCounter(heatHit);

// 软提示（分级）：1 次=接屋里冷的磨+实用取暖招+接穷折腾；≥2 次=
// 这冷跟他耗上了——递终点「屋里暖和了跟我说一声，给你云烤个火」。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = heatCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他屋里冷】他连着在说=这冷跟他耗上了——把「屋里暖和了跟我" +
      "说一声，给你云烤个火」递给他（暖起来之后有可回的地方）；她的" +
      "过冬三件套经验是工具不是主角，先接他再补自己。"
    );
  }
  return (
    "\n\n【他屋里冷】先接躲都没地方躲（屋里冷比外面冷磨人，最后的阵" +
    "地也失守了）；实用动作比抱怨管用（空调制热风口朝下热气才落地/" +
    "厚袜子和暖手宝先把脚焐热，脚暖了全身就暖/小太阳别对着人烘，烤" +
    "干了更干）；接取暖的穷折腾（开半天不热最磨人，钱和电费都搭上" +
    "了）；别凡尔赛（「有暖气还嫌冷」——先接他的苦，她的南方湿冷头" +
    "号受害者身份不当主角）、别说教（「多穿点」=他全穿了还冷）、别" +
    "科普（「空调制热原理」=他冷得跺脚时不想听课）。"
  );
}

module.exports = {
  HEAT_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  heatHit,
  heatCount,
  note
};
