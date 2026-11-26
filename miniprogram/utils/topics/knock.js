"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他敲门。

// 敲门词：试探她在不在/想开口的前奏
const KNOCK_RE = /(在吗|在不在|在么|睡了没|睡了吗|睡了么|睡醒了吗|忙吗|忙不忙|在忙吗|有空吗|说话吗|你睡了吗)/;

// 否定排除：他自述状态/否定句/问别人
const NOT_RE = /(我去忙|不忙|不睡了|他睡了|她睡了|猫睡了|你还没睡)/;

// 单条文本是不是敲门信号
function knockHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!KNOCK_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const knockCount = createRecentCounter(knockHit);

// 软提示（分级）：1 次=在+轻接留空间；≥2 次=欲言又止更明显留空间。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = knockCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在敲门】他连着试探（在吗/睡了吗/忙吗）——他一直有点欲言又止：" +
      "明确告诉他你在，然后轻轻问一句「是不是有什么想说的」，" +
      "别自作聪明替他猜（猜错会把门关得更紧）、别催他讲——门留开就行，他准备好了自己会讲。"
    );
  }
  return (
    "\n\n【他在敲门】他在试探（在吗/睡了吗/忙吗）——可能有点事想说但不好意思直说，" +
      "或者只是确认你在不在：告诉他你在（按当前时间诚实说睡没睡/忙不忙），" +
      "然后留开口空间（轻轻一句「怎么了/想说什么都可以」），" +
      "别瞬间热情三连轰（会把欲言又止吓回去）、别干巴巴一个「在」（等于关门）。"
  );
}

module.exports = {
  KNOCK_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  knockHit,
  knockCount,
  note
};
