"use strict";

// 他自嘲她怎么接（v1.49.0，无状态纯判定）：他说「我真菜/我太没用了/我果然
// 不行/白学了」——负面自我评价。她不该：空喊否定式打气（「你不菜！你最棒
// 了」——否定他的感受等于没听）、不顺着贬低（「确实」=背后一刀）、不讲大
// 道理（「你要自信」=废话）。她的接法：接住挫败感本身+给他一个真实的例外
// 证据（你上次 xx 就做得很好——具体的事例比空喊有用；persona 里她夸人从来
// 夸具体的，空夸开不了口）。
// 与既有引擎分工：cheer(v1.35) 管他报喜、setback(v1.38) 管坏结果发生、
// stress(v1.43) 管进行中压着的状态、vent(v1.42) 管抱怨他人——「他贬低自己
// 这个人」四家都不接，本引擎补位。自嘲有时跟着坏结果来（挂了→我果然不行），
// 两边同时命中兼容：setback 心疼事件 + selfmock 接自我评价，都对。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户自嘲→接挫败感+
// 给具体例外证据，不空喊不补刀」零实现（同 v1.33~v1.48 结论：各家无 user
// 侧状态建模）。
// 落成纯软提示（同 v1.33~v1.48 先例）：最近 3 条他的消息（12h 内）命中自嘲
// 词的条数分级——1 次=接挫败感+给真实例外（别空喊别顺着），≥2 次=他把自己
// 贬得很低（先把他捞上来：明确告诉他你不这么看他+一个具体的反例，别急着
// 让他振作）。无命中返回空串。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 自嘲词：他贬低自己这个人（不是事件）
const MOCK_RE = /(我(真|太|好|是)(菜|废|没用|笨|蠢|差劲|垃圾|不行|废物|完蛋)|太菜了|我果然不行|我.{0,4}不配|白学了|没救了|我这个人真|我就是个|活该我不行)/;

// 否定排除：聊别人/否认自嘲
const NOT_RE = /(你真菜|他真废|她真笨|你不菜|你别|你不是废物)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 v1.33~v1.48 全家同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是自嘲信号
function mockHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!MOCK_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 自嘲窗口：返回最近 3 条他的消息（12h 内）里命中自嘲词的条数（0=没自嘲）
function mockCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (mockHit(m.content)) n += 1;
  }
  return n;
}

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
  MOCK_RE: MOCK_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  mockHit: mockHit,
  mockCount: mockCount,
  note: note
};
