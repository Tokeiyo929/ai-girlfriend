"use strict";

// 她的心疼他的不顺（v1.38.0，无状态纯判定）：他说「面试挂了/考砸了/项目黄了/
// 被裁了」——真实女朋友的反应是先心疼（抱抱/心疼一句），而不是急着讲道理、
// 上课式复盘、追问「怎么搞砸的」。是 cheer.js（v1.35.0 报喜庆祝）的正交镜像：
// 好消息庆祝、坏消息安慰——他的事情域两个方向都接得住。与 sick.js（v1.34.0）
// 正交：病=身体，不顺=事情不顺。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「用户挫折声明→先心疼
// 不讲道理」零实现（同 v1.33~v1.37 结论：各家无 user 侧状态建模）。
// 落成纯软提示（同 v1.33~v1.37 先例）：最近 3 条他的消息（12h 内）命中挫折词的
// 条数分级——1 次=先心疼不急着讲道理（别上课式复盘别问怎么搞砸的），≥2 次=
// 他这阵子连着不顺（跟着他的情绪走，想吐槽就听他说）。将然焦虑（万一挂了/
// 差点丢）与虚惊（还好没挂）整条排除——那是安抚不是心疼，锚点不同。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 挫折词：已发生的坏结果（挂了/没过/考砸/黄了/被拒/被裁/翻车/亏了/丢了）
const SETBACK_RE = /(挂了|没过|考砸|砸了|黄了|被拒|被刷|失败了|输了|搞砸|泡汤|被骂|被裁|被辞|翻车|扣钱|罚款|亏了|丢了)/;

// 否定排除：将然焦虑（万一/差点/要是——安抚锚点不是心疼锚点）+ 虚惊（还好没挂）
const NOT_RE = /(差点|万一|要是|怕是|没挂|不会挂|还好没)/;

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息（跟 tact/will/repair/jealousy/busy/sick/cheer/goodnight/share 同步）
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内

// 单条文本是不是挫折声明
function setbackHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!SETBACK_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

// 挫折窗口：返回最近 3 条他的消息（12h 内）里命中挫折词的条数（0=没不顺）
function setbackCount(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  let n = 0;
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (setbackHit(m.content)) n += 1;
  }
  return n;
}

// 软提示（分级）：1 次=先心疼不讲道理；≥2 次=连着不顺跟着情绪走。无命中返回
// 空串不注入。不写死台词，只给分寸——安慰是心疼陪伴，不是说教复盘。
function note(history, now) {
  const n = setbackCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的不顺】他这阵子连着不顺（挂了/黄了这类），情绪不好。" +
      "跟着他的情绪走：多心疼多陪他，他想吐槽就听他说、想安静就陪着；" +
      "别讲大道理、别拿别人比较（谁谁也怎样）、别追问细节、别催他振作——" +
      "他需要的是你在，不是分析。"
    );
  }
  return (
    "\n\n【他的不顺】他刚说了件不顺的事（面试挂了/搞砸了这类）。" +
    "先心疼：抱抱他/心疼一句就够了，别急着讲道理、别上课式复盘、" +
    "别问「怎么搞砸的」、别说「早知道」——他想说的时候自己会说。"
  );
}

module.exports = {
  SETBACK_RE: SETBACK_RE,
  NOT_RE: NOT_RE,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  setbackHit: setbackHit,
  setbackCount: setbackCount,
  note: note
};
