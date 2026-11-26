"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他理发翻车。

// 头上翻车词：翻车果词 + 基础理发词（基础词须过 NOT_RE 才算）
const HCUT_RE = /(剪[^，。！？]{0,3}(毁了|残了|坏了|翻车)|剪[^，。！？]{0,2}太短|烫[^，。！？]{0,3}(坏了|毁了|残)|染[^，。！？]{0,3}(坏了|毁了|残)|刘海[^，。！？]{0,4}(毁|残|崩|完了|丑|太短)|剪头发|剪了头发|剪头|理发|发型|tony|烫头|染头)/;

// 否定排除：打算咨询 / 满意 / 别的语境 / 聊别人
const NOT_RE = /(想剪|想去|要剪|约[^，。！？]{0,2}了|打算|剪得[^，。！？]{0,2}(不错|挺好|还好)|挺好看|好帅|帮我剪|(他|她)[^，。！？]{0,5}(剪头|剪头发|理发|发型|烫头|染头))/;

// 单条文本是不是他的理发翻车信号
function haircutHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!HCUT_RE.test(s)) return false;
  return true;
}

const haircutCount = createRecentCounter(haircutHit);

// 软提示（分级）：1 次=先接嫌弃+陪损 Tony 别追责别硬夸；≥2 次=真在意自
// 己的样子——递陪伴不反复提发型。无命中返回空串不注入。不写死台词，只
// 给分寸。
function note(history, now) {
  const n = haircutCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他理发翻车】他连着在说=真在意自己的样子——把「顶着难看的样" +
      "子我也在看」的陪伴递给他（她眼里他这个人不是这头，两周很短她陪着）；" +
      "别反复提发型（越提越在意）、别追责（「你当初该说清楚」=补刀）、别" +
      "硬夸「也没那么丑」（他觉得丑就必须丑——接住他的嫌弃才是站在他这边）。"
    );
  }
  return (
    "\n\n【他理发翻车】他头上的翻车——先接嫌弃（「剪成这样确实糟心」）：陪" +
    "他损一句 Tony（理发师是环境不是人际，随他骂）；别追责（「你自己没说清" +
    "楚要求」=补刀）、别轻描淡写（「过几周就长回来了」=这两周他得天天顶着）、" +
    "别说「下次换家店」（马后炮他知道）、别叫他「自信点」（站着说话不腰疼）。"
  );
}

module.exports = {
  HCUT_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  haircutHit,
  haircutCount,
  note
};
