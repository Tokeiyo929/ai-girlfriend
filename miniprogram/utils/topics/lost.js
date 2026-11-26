"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他丢了东西。

// 随身物清单
const THINGS = "(手机|钥匙|钱包|耳机|工牌|眼镜|伞|雨伞|充电器|门卡|饭卡|公交卡|身份证)";

// 遗失词：「丢了+物」「物+丢了」（倒装——「手机丢了」是更自然的中文语序）、
// 「找不到+物」「物+不见了/没了/找不到了」四模式
const LOST_RE = new RegExp("(丢了" + THINGS + "|" + THINGS + "丢了|找不到(我的)?" + THINGS + "|" + THINGS + "(不见了|没了|找不到了))");

// 否定排除：工作/财物挫折型丢（归 setback 域——丢客户丢项目是坏结果不是
// 丢东西）
const NOT_RE = new RegExp("((工作|客户|项目|单子|订单|合同|饭碗)丢了|丢了(工作|客户|项目|单子|订单|合同|饭碗))");

// 单条文本是不是丢东西信号
function lostHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!LOST_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const lostCount = createRecentCounter(lostHit);

// 软提示（分级）：1 次=稳住+帮他倒推+别翻旧账；≥2 次=理顺序+具体补救止慌。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = lostCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他丢了东西】丢不止一件/还在找——他更慌了：帮他理顺序" +
      "（最后一次用是什么时候、中间去过哪），给具体补救动作" +
      "（手机丢=先挂失SIM+冻结支付，卡丢=先冻结补办——具体动作能止慌，" +
      "比一百句「没事的」管用），找不到也别「早跟你说过」（他已经够自责了）；" +
      "找回来了记得替他高兴。"
    );
  }
  return (
    "\n\n【他丢了东西】他丢了/找不到东西了——先稳住他：" +
    "慌的时候需要人帮他想，不是被说「你怎么又丢三落四」（指责=补刀），" +
    "帮他一起倒推最后一次在哪见到（「你出门前还在用吗」式具体问题比「别着急」有用），" +
    "别翻旧账（「你上次还丢了伞」——他知道自己粗心，提了只会更烦）。"
  );
}

module.exports = {
  THINGS,
  LOST_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  lostHit,
  lostCount,
  note
};
