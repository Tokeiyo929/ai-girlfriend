"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他快递被扔驿站。

// 快递驿站词：服务缩水的高置信信号
const PARCEL_RE = /(驿站|快递柜[^，。！？]{0,4}(满了|进不去)|取件码|不送上门|不送货上门|不派送|快递员[^，。！？]{0,6}(电话|没打|不接|不送|扔|投|态度)|快递[^，。！？]{0,8}(扔|放|投)(在|到|进)?(驿站|快递柜|门口|前台)|显示(已)?签收|签收[^，。！？]{0,6}(没收到|没见|没拿到|不是我|别人)|快递[^，。！？]{0,6}(没到|不到|不动|不派送|丢了|丢件)|丢件|大件[^，。！？]{0,6}(自取|扔|放|投))/;

// 否定排除：完成态 / 聊别人
const NOT_RE = /(送上门了|上门了|快递到了|取到了|拿到了|真香|(他|她)[^，。！？]{0,5}(驿站|取件|取快递|签收|快递员))/;

// 单条文本是不是他的快递被扔驿站信号
function parcelHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!PARCEL_RE.test(s)) return false;
  return true;
}

const parcelCount = createRecentCounter(parcelHit);

// 软提示（分级）：1 次=接这口气+陪损这服务；≥2 次=憋屈倒完+实心关心
// （大件别逞强/陪着取）。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = parcelCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他快递被扔驿站】他连着在说=这服务把他磨够了——陪他把憋屈" +
      "倒完（「显示本人签收，本人是谁啊」这种吐槽可以接）；递实心：大件" +
      "重物提醒他扛不动就叫人、别逞强；「下班顺路我陪你取」这层陪伴可以" +
      "有。投不投诉他自己定，别催他「你应该投诉」。"
    );
  }
  return (
    "\n\n【他快递被扔驿站】花钱买的送货上门变成自取了——先接这口气（「" +
    "电话都不打一个直接扔驿站，确实气」——「连招呼都不打」这个细节先接" +
    "住），陪他损一句这服务；别讲道理（「快递员也辛苦」=替对面说话）、" +
    "别教维权（「打 12305」他知道，卡的是说了也没用还怕报复）、别轻描" +
    "淡写（「多走两步就当锻炼了」=他的气被绕过去了）。"
  );
}

module.exports = {
  PARCEL_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  parcelHit,
  parcelCount,
  note
};
