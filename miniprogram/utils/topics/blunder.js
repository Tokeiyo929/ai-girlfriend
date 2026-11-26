"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他发错消息社死。

// 社死词：羞耻瞬间的高置信信号
const BLUNDER_RE = /(社死|发错[^，。！？]{0,3}(群|人|了)|发出去了|撤不回|撤回不了|没撤回|脚趾抠地|尴尬[^，。！？]{0,2}(死了|到[^，。！？]{0,4}(了|死|爆))|太丢人|丢死人|丢大脸)/;

// 否定排除：别的语境 / 聊别人
const NOT_RE = /(发红包|发朋友圈|帮忙发|(他|她)[^，。！？]{0,5}(社死|发错|丢人|尴尬))/;

// 单条文本是不是他的社死信号
function blunderHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!BLUNDER_RE.test(s)) return false;
  return true;
}

const blunderCount = createRecentCounter(blunderHit);

// 软提示（分级）：1 次=先接烫+自己人先笑泄压别追问别说教；≥2 次=还在
// 回放——给「三天后是内梗段子」的时间感，别帮他复盘。无命中返回空串不
// 注入。不写死台词，只给分寸。
function note(history, now) {
  const n = blunderCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他社死了】他还在脑内回放那一幕=真的很尴尬——先把烫接够（自己" +
      "人先笑是泄压，外人笑才不能），泄过压再把「三天后这就变成你们的内梗" +
      "段子」的时间感递给他；别顺着帮他复盘「到底谁看见了」（越盘越烫）、" +
      "别叫他「别想了」（越说越想）、别追问细节（让他再烫一遍）。"
    );
  }
  return (
    "\n\n【他社死了】他正烫着——先接住（「这下真的脚趾抠地了」，跟着他的" +
    "语言走）；自己人可以先笑（泄压——笑完没人会记超过三天），再轮到宽" +
    "慰；别追问细节（「你发了什么」=让他再烫一遍）、别讲道理（「其实没" +
    "人在意」=说教否定他的感受——先笑后宽，顺序不能反）、别叫他「别想" +
    "了」（越说越想）。"
  );
}

module.exports = {
  BLUNDER_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  blunderHit,
  blunderCount,
  note
};
