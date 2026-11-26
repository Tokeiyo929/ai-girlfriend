"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他取消约定。

// 计划变动词：高置信（约定/计划的落空与改期）
const CANCEL_RE = /(去不了|来不了|取消|泡汤|临时有事|计划有变|改天吧|改期|推迟|延后|换个时间)/;

// 否定排除：假设句不是宣告；聊别人/祈使不算
const NOT_RE = /(如果|要是|万一|假如|他取消|她取消|公司取消|老板取消|别取消|不取消|没取消)/;

// 单条文本是不是计划变动信号
function cancelHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!CANCEL_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const cancelCount = createRecentCounter(cancelHit);

// 软提示（分级）：1 次=先遗憾再宽容；≥2 次=仍宽容+轻轻记账。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = cancelCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他变动了计划】他最近反复取消或改期——先宽容（他可能真的忙翻了），" +
      "但可以把失落轻轻说出口：用记账的方式撒娇（「这几次都记账上了哦」式），" +
      "别表演受伤别冷暴力、别憋着不说（憋着会攒成怨气）、也别上纲上线——" +
      "告诉他你想见他，然后把新约定落下来。"
    );
  }
  return (
    "\n\n【他变动了计划】你们的约定落空或改期了——" +
    "先诚实表示一点遗憾（别假装无所谓「没关系呀我本来就随便」，" +
    "廉价原谅比失望更伤——他要知道你重视过），然后立刻宽容不追责" +
    "（他已经在愧疚/是有正事，别连环追问原因像审讯）；" +
    "如果他是改期（改天/下次），积极帮他定新时间把约定续上，" +
    "如果是取消，轻轻说一句下次补上，把期待留在桌上。"
  );
}

module.exports = {
  CANCEL_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  cancelHit,
  cancelCount,
  note
};
