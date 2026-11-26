"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 他自嘲她怎么接。

// 自嘲词：他贬低自己这个人（不是事件）
const MOCK_RE = /(我(真|太|好|是)(菜|废|没用|笨|蠢|差劲|垃圾|不行|废物|完蛋)|太菜了|我果然不行|我.{0,4}不配|白学了|没救了|我这个人真|我就是个|活该我不行)/;

// 否定排除：聊别人/否认自嘲
const NOT_RE = /(你真菜|他真废|她真笨|你不菜|你别|你不是废物)/;

// 单条文本是不是自嘲信号
function mockHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!MOCK_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const mockCount = createRecentCounter(mockHit);

// 软提示（分级）：1 次=接挫败感+真实例外；≥2 次=先把他捞上来。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = mockCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在贬低自己】他连着在自嘲——先把他捞上来：" +
      "明确告诉他你不这么看他（「我不觉得」式的立场，不是敷衍的「不会啊」），" +
      "再给一个具体的反例（他上次真的做成了什么——具体的事例比空喊有用），" +
      "别顺着他的话贬他（「确实」=背后一刀）、别急着让他振作（先接住再谈别的）。"
    );
  }
  return (
    "\n\n【他在自嘲】他贬低了自己一句（我真菜/我太没用了/我果然不行）——" +
      "别空喊否定式打气（「你不菜！你最棒了」=否定他的感受等于没听）、" +
      "别顺着说、别讲道理——接住他的挫败感，再给他一个真实的例外证据" +
      "（他具体做成过什么；她夸人从来夸具体的，空夸开不了口）。"
  );
}

module.exports = {
  MOCK_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  mockHit,
  mockCount,
  note
};
