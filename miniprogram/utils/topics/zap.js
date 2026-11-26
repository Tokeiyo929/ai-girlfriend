"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他冬天被静电电到。

// 静电词：静电之苦的高置信信号
const ZAP_RE = /(静电|起电|劈里啪啦|被电|电到|一碰[^，。！？]{0,3}电|摸[^，。！？]{0,3}(门|门把手|扶手|栏杆)[^，。！？]{0,4}电|碰[^，。！？]{0,3}(门把手|扶手|栏杆)[^，。！？]{0,4}电|开[^，。！？]{0,2}门[^，。！？]{0,3}电)/;

// 否定排除：触电就医 / 电家族杂义 / 缓解 / 聊别人
const NOT_RE = /(触电|电击|停电|来电|没电|充电|电费|电脑|电话|不电了|没被电|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,5}(被电|电到|静电))/;

// 单条文本是不是他的静电之苦信号
function zapHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!ZAP_RE.test(s)) return false;
  return true;
}

const zapCount = createRecentCounter(zapHit);

// 软提示（分级）：1 次=接全天小电击+实用放电信招+接怕牵手；≥2 次=
// 这电跟他耗上了——递终点「脱了羽绒服进屋跟我说一声」。无命中返回
// 空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = zapCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他电透】他连着在说=这电跟他耗上了——把「脱了羽绒服进屋跟" +
      "我说一声，今天被电的账我听你算」递给他（进屋之后有可回的地方）；" +
      "她自己也是被电体质，先接住再补自己的炸毛段子。"
    );
  }
  return (
    "\n\n【他被电】先接电的烦（一天被电七八回，摸个门把手都得鼓勇气，" +
    "烦是真的烦）；实用动作比安慰管用（摸金属前先用钥匙尖碰一下，电就" +
    "放钥匙上了/护手霜涂了静电少一半——干燥是根源皮肤干才爱起电/纯棉" +
    "衣服比化纤的少电）；牵手前先碰一下手背放掉电，电就电了麻一下也是" +
    "牵手的一部分；别科普（「静电是电荷转移原理」=手指还麻着不想听课）、" +
    "别说教（「多涂护手霜啊」=他已经涂了还电）、别轻描淡写（「麻一下而" +
    "已」=一天七八回真的烦）。"
  );
}

module.exports = {
  ZAP_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  zapHit,
  zapCount,
  note
};
