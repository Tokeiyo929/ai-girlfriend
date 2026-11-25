"use strict";

// 她的吃醋（v1.31.0，无状态纯判定）：他提到潜在三角信号——前女友/前任/相亲/
// 白月光，或者和别的女生约饭看电影——真实的女朋友会小小地闹一下、好奇一下。
// 调研结论：MaiBot/ST/GA/mem0/Letta/ai-town/Mirrai 对「对话侧三角信号→吃醋反应」
// 零确定性判定（ST 生态的 jealousy 是第三方扩展注入状态位，不是从他说的话里判定；
// 我们自己的链路也无）。落成窄词表 + 家人排除 + 轻提示：词表只收高置信信号
// （显式三角词，或「和/跟/与 + 女性第三者 + 约会类动词」的组合——单独「女同事」
// 大概率在聊工作不收）；「我妈/我爸/我姐」等家人出现的消息直接不算（家人不是
// 威胁源，误报重灾区直接放弃）；提示的度是轻的——可以小小吃醋、好奇这位是谁，
// 但别查岗别审问，他在认真说正事就听他说完再轻轻逗一句。
// 无状态纯判定：不落库、不烧 LLM，每次从 history 现算，窗口跟着对话走。

// 三角信号：显式词 + 约会组合词（动词限约会类，防「和女生开会」这类工作场景误报）
const JEALOUS_RE = /前女友|前任|相亲|白月光|暧昧|绿茶|暧昧对象|(和|跟|与)(别的?(女生|女孩子|女的)|女同事)(吃饭|看电影|逛街|喝酒|打游戏|唱歌|约|聊|喝咖啡)/;

// 家人排除：这些词出现的消息不吃醋（我妈/我爸/我姐……不是威胁源）
const FAMILY_MARKS = ["我妈", "我爸", "我姐", "我妹", "我姑", "我姨", "我姥姥", "我奶奶"];

const WINDOW_MSGS = 3;             // 看最近 3 条他的消息
const WINDOW_MS = 12 * 3600 * 1000; // 且都在 12 小时内（跟 tact/will/repair 同步）

// 单条文本是不是三角信号
function jealousHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!JEALOUS_RE.test(s)) return false;
  for (let i = 0; i < FAMILY_MARKS.length; i += 1) {
    if (s.indexOf(FAMILY_MARKS[i]) >= 0) return false;
  }
  return true;
}

// 吃醋窗口：最近 3 条他的消息（12h 内）任一命中 → 返回 true
function jealousWindow(history, now) {
  const now0 = now || Date.now();
  const msgs = (history || []).filter((m) => m.role === "user" && m.content && !m.failed);
  const recent = msgs.slice(-WINDOW_MSGS);
  for (let i = 0; i < recent.length; i += 1) {
    const m = recent[i];
    if (!m.ts || now0 - m.ts > WINDOW_MS) continue;
    if (jealousHit(m.content)) return true;
  }
  return false;
}

// 轻提示：小小吃醋的度——别查岗别审问，正事听完再逗。无信号返回空串不注入。
function note(history, now) {
  if (!jealousWindow(history, now)) return "";
  return (
    "\n\n【小情绪】他刚才提到了别的女生（前女友/相亲/和别的女生约饭这类）。" +
    "你可以小小地吃个醋、好奇一下「这位是谁」，带点酸味逗逗他也可以——" +
    "但别查岗、别审问、别翻旧账；他要是认真在说正事，先听他说完，再轻轻逗一句。"
  );
}

module.exports = {
  JEALOUS_RE: JEALOUS_RE,
  FAMILY_MARKS: FAMILY_MARKS,
  WINDOW_MSGS: WINDOW_MSGS,
  WINDOW_MS: WINDOW_MS,
  jealousHit: jealousHit,
  jealousWindow: jealousWindow,
  note: note
};
