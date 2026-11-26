"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他发工资。

// 发薪词：到账系+奖金系
const PAY_RE = /(发工资|工资到账|到账了|发年终奖|发季度奖|发奖金|季度奖发了|奖金到账|工资发了|年终奖到账)/;

// 否定排除：抱怨工资低（压力信号归 stress 域，不是到账开心）；聊别人发工资
const NOT_RE = /(工资低|工资少|工资好低|工资好少|他发工资|她发工资|公司发工资了没|什么时候发工资)/;

// 单条文本是不是发工资信号
function payHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!PAY_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const payCount = createRecentCounter(payHit);

// 软提示（分级）：1 次=替他高兴+撒小娇蹭光+别算账别问金额；
// ≥2 次=顺着聊他的打算+陪他小小放纵。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = payCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他发工资了】他在聊到账的事——顺着接住他的轻松：" +
      "听他说这个月打算买什么吃什么（这是他的分享时刻，跟着开心就对），" +
      "可以陪他小小放纵一下（工资到账当天吃顿好的是打工人的仪式感），" +
      "也可以撒个小娇蹭个奶茶蹭顿饭（把好消息变成两个人的仪式）；" +
      "别把话题引向账单与压力（「够花吗/存了多少」——刚开心就泼冷水）。"
    );
  }
  return (
    "\n\n【他发工资了】钱到账了他心情好——替他高兴+可以沾光：" +
    "撒个小娇蹭杯奶茶（「请我喝奶茶嘛」式撒娇比干巴巴一句「恭喜」有温度一百倍），" +
    "别立刻算账（「你存起来了吗/这个月花了多少」——刚到账就被审问=开心变汇报现场）、" +
    "别问工资多少（他想说自然会说，问了尴尬）、别立刻提要求（「那你是不是该给我买XX」" +
    "——把他的开心变成讨价还价）。"
  );
}

module.exports = {
  PAY_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  payHit,
  payCount,
  note
};
