"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他的怕。

// 怕词：梦/惊吓的高置信信号
const FEAR_RE = /(噩梦|做噩梦|吓醒|梦到|梦见|恐怖片|鬼片|后怕|不敢睡|不敢关灯|怕黑)/;

// 否定排除：症状让位 sick / 现实焦虑让位 stress / 否定 / 聊别人
const NOT_RE = /(怕冷|心慌|怕考|怕挂|怕被裁|怕面试|我才不怕|不怕黑|(他|她)[^，。！？]{0,4}(噩梦|吓醒|梦见))/;

// 单条文本是不是他的怕信号
function fearHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!FEAR_RE.test(s)) return false;
  return true;
}

const fearCount = createRecentCounter(fearHit);

// 软提示（分级）：1 次=接住怕+让他讲出来+实际招数；≥2 次=围着陪转。无命中
// 返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = fearCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他被吓着了】他连着在说怕=今晚是熬不回去了——围着陪转：陪他干" +
      "点别的缓一缓（聊点轻松的分散注意，困了再睡），他讲梦/讲片就听着接" +
      "着；别催「赶紧睡吧」（他正是怕才睡不着，催了更睡不着）、别反复讲" +
      "道理（「梦是反的」说一遍他就懂了，说的是接住不是科普）。"
    );
  }
  return (
    "\n\n【他被吓着了】他在说做噩梦/后怕/不敢睡——成年人的怕说出来本来就带" +
    "着点不好意思：先接住怕（「吓到了吧，我陪着呢」），问问他梦见什么/哪" +
    "段吓到（想讲就听，讲出来就不怕了，不想讲别追问），给实际招数（开着灯" +
    "睡/陪他聊到困/找部轻松的压一压）；别嘲笑（「多大的人了还怕这个」=羞" +
    "辱，他以后不再说怕）、别讲道理（「梦是反的/都是假的」=轻描淡写，后怕" +
    "不讲道理）、别煽风（「你家是不是有点问题」）、别敷衍（「赶紧睡吧睡着" +
    "就好了」——他正是怕才睡不着）。"
  );
}

module.exports = {
  FEAR_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  fearHit,
  fearCount,
  note
};
