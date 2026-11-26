"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他外卖超时。

// 外卖超时词：饿着等的高置信信号
const DELIV_RE = /(外卖|骑手|配送|派送|取餐|点的外卖)/;
const DELIV_STATE_RE = /(还没|没到|超时|多久了|不动了|卡在|一小时|俩小时|两个小时|饿死|迟迟)/;

// 否定排除：完成态 / 技术语境 / 聊别人
const NOT_RE = /(外卖到了|送到了|到了好吃|收到餐|代码|请求|接口|(他|她)[^，。！？]{0,5}(外卖|骑手|配送))/;

// 单条文本是不是他的外卖超时信号
function deliveryHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!DELIV_RE.test(s)) return false;
  if (!DELIV_STATE_RE.test(s)) return false;
  return true;
}

const deliveryCount = createRecentCounter(deliveryHit);

// 软提示（分级）：1 次=先接饿别道德审判别教投诉；≥2 次=递实心垫肚子+陪
// 等。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = deliveryCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他外卖超时】他连着在说=饿很久了——把「先垫点东西」递给他" +
      "（饼干水果喝口水别硬扛，饿可以先垫），催单还是投诉都是他的步子他" +
      "定（他不是不会催，是不想让骑手被扣钱），她陪着等就好。"
    );
  }
  return (
    "\n\n【他外卖超时】饿着等最熬人——先接饿（「饿着呢每一分钟都慢」——" +
    "胃空着的事实先接住）：陪他念叨一句配送地图（「十分钟不动一次也是离" +
    "谱」）；别替骑手说话（「人家爬楼不容易」=道德审判他的饿）、别怂恿" +
    "催爆（「直接投诉啊」）、别干巴巴「再等等」。"
  );
}

module.exports = {
  DELIV_RE,
  DELIV_STATE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  deliveryHit,
  deliveryCount,
  note
};
