"use strict";

// 她叮嘱他开车（v1.41.0，无状态纯判定）：他说「在开车/自驾回去/在路上开着车」
// ——物理场景特殊：她该收短+叮嘱一句安全（红灯别回，到了再聊），而不是照常抛
// 问题、发长篇等他回。他说开车她还问「那你觉得哪个好」=既危险又穿帮（真人女
// 友的直觉是「那你开吧，慢点开，到了叫我」）。与 busy(v1.33) 正交：忙=工作专注
// 他还能看手机，开车=物理不便+安全第一，收敛更彻底。
// 乘客语境整条排除：坐车/打车/滴滴/家人朋友开——他不是司机，正常聊不误伤。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户驾驶中→收敛+安全
// 叮嘱」零实现（同 v1.33~v1.40 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 v1.33~v1.40 先例）：最近 3 条他的消息（12h 内）命中驾驶词的
// 条数分级——1 次=叮嘱安全一句+收短别抛问题，≥2 次=他还在路上（纯收短，等他
// 到了再聊）。无命中返回空串不注入。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 驾驶词：他自己在开车的信号（窄收，宁缺毋滥）
const ROAD_RE = /(在开车|开着车|自驾|正在开|路上开|开车回去|开车回来|开车路上)/;

// 否定排除：他不是司机（乘客/家人开/没开）
const NOT_RE = /(坐车|打车|滴滴|网约车|我爸|我妈|我姐|我哥|朋友开|师傅|不开车|还没开|没开车)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 tact/will/repair/jealousy/busy/sick/cheer/goodnight/share/setback/advice/care 同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是他驾驶中
function roadHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!ROAD_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 驾驶窗口：返回最近 3 条他的消息（12h 内）里命中驾驶词的条数（0=没在开）
function roadCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (roadHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=叮嘱安全+收短；≥2 次=还在路上纯收短。无命中返回空串
// 不注入。不写死台词，只给分寸——安全第一，别抛问题等他回。
function note(history, now) {
  const n = roadCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在开车】他还在路上开着车（接连说了在开）——这轮纯收短：" +
      "一句「那你开吧，注意安全，到了叫我」的意思就够了，别发长篇、" +
      "别抛任何问题等他回、别聊新话题——安全第一，等他到了再好好聊。"
    );
  }
  return (
    "\n\n【他在开车】他正开着车——收短+叮嘱一句安全（慢点开/红灯别回/" +
      "到了叫我），别抛问题、别发长篇等他回——他说开车你还问东问西等他答" +
      "=既危险又穿帮。聊天可以等，安全不能等。"
  );
}

module.exports = {
  ROAD_RE: ROAD_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  roadHit: roadHit,
  roadCount: roadCount,
  note: note
};
