"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他团建被迫参加。

// 团建词：强制欢乐的高置信信号
const TEAM_RE = /(团建|破冰|素质拓展|拓展训练|被迫[^，。！？]{0,4}(团建|参加)|不得不[^，。！？]{0,4}(团建|去)|团建[^，。！？]{0,8}(爬山|拓展|徒步|聚餐|周末|周日|又要|想逃|想溜|烦)|又要[^，。！？]{0,4}(团建|去集体活动)|(公司|单位)[^，。！？]{0,6}(爬山|拓展|徒步|集体活动|出游))/;

// 否定排除：解脱态 / 正面陈述 / 聊别人
const NOT_RE = /(取消|不用去|不用团建|改期|没去成|没去|好想取消|好玩|挺开心|真开心|蛮开心|开心死了|(他|她)[^，。！？]{0,5}团建)/;

// 单条文本是不是他的团建信号
function teamHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!TEAM_RE.test(s)) return false;
  return true;
}

const teamCount = createRecentCounter(teamHit);

// 软提示（分级）：1 次=接身不由己+陪损活动+接社恐苦+陪他熬；≥2 次=
// 这团建把他耗干了——递终点「散场后有可回的地方」。无命中返回空串
// 不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = teamCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他团建耗竭】他连着在说=这团建把他耗干了——把「熬完散场我" +
      "等你，给你留点好吃的」递给他（散场后有可回的地方）；让他今晚好" +
      "好瘫（假笑一天的电量回不回来补）；别劝他「下次多参加」。"
    );
  }
  return (
    "\n\n【他团建】先接身不由己（「不想去但不去又显得不合群，这最磨" +
    "人」）；陪他损一句活动本身（「破冰那套谁想出来的」随他损）；接社" +
    "恐的具体苦（自我介绍最尬/互夸环节脚趾抠地/被推上台表演）；陪他熬" +
    "（「熬到散场就算完」）；别劝参加（「团建挺好的多处处关系」=他不想" +
    "去的判断被否定）、别戳穿假开心（「你就装吧」=补刀）、别轻描淡写" +
    "（「就当出去玩呗」=他不想玩）。"
  );
}

module.exports = {
  TEAM_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  teamHit,
  teamCount,
  note
};
