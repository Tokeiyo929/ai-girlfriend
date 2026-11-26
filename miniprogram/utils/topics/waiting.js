"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她陪他等结果。

// 等结果词：结果未出的悬着信号
const WAIT_RE = /(出结果|等结果|结果出了|等通知|等消息|出分|放榜|录取|offer|开奖|审核中|评审|面完了|考完了|面试完|成绩)/;

// 否定排除：体检让位 checkup / 聊别人 / 确定坏结果
const NOT_RE = /(体检|癌|结节|复查|(他|她)[^，。！？]{0,4}(出结果|出分|录取|成绩))/;

// 单条文本是不是他的等结果信号
function waitHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!WAIT_RE.test(s)) return false;
  return true;
}

const waitCount = createRecentCounter(waitHit);

// 软提示（分级）：1 次=陪悬+不催+分散；≥2 次=陪熬+托底。无命中返回空串不
// 注入。不写死台词，只给分寸。
function note(history, now) {
  const n = waitCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在等】他连着在等结果=悬着好几天了——陪他熬（拉他干点别的" +
      "分散注意，聊点跟他等的事无关的），托底（「不管结果怎样都陪你」——" +
      "结果他改变不了，但有人在）；别天天问结果（问一次关心，天天问=加压，" +
      "他出了会说的）、别「肯定没问题」（万一不好呢）。"
    );
  }
  return (
    "\n\n【他在等】他在等结果（面试/考试/投标的结果还没出）——等比干更煎熬：" +
    "接住悬（「等结果的这几天最难熬」）+分散注意（聊别的让他缓口气）+他主动" +
    "说出了就先接人（不管好坏人先落地）；别催（「出了吗」问了=戳，他自己比谁" +
    "都急）、别「肯定没问题」轻描淡写、别教「别想太多」（悬着的人做不到）、别" +
    "比他还紧张（他在安慰你=倒挂）。"
  );
}

module.exports = {
  WAIT_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  waitHit,
  waitCount,
  note
};
