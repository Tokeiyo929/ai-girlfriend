"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他账号被锁。

// 账号被锁词：数字身份被关在门外的高置信信号
const ACCT_RE = /(登录不上|登不上|登不进去|登录不进|登录失败|(忘了|忘记)密码|密码[^，。！？]{0,4}(忘了|错了|不对|改了后|输了错)|改密码|重置密码|找回密码|账号[^，。！？]{0,4}(被锁|锁了|异常|被封|封了|没了)|封号|解封|号被封|被封号|验证码[^，。！？]{0,4}(收不到|没收到|过期|错误)|人脸识别[^，。！？]{0,4}(不过|失败|不通过)|转人工|客服[^，。！？]{0,6}(机器人|打不通|答非所问|不理人)|异地登录|被踢下线)/;

// 否定排除：完成 / 聊别人
const NOT_RE = /(登上了|登进去了|登录成功了|找回来了|解封了|改好了|密码改回来了|(他|她)[^，。！？]{0,5}(封号|被封|被锁|登不上|密码忘|验证码))/;

// 单条文本是不是他的账号被锁信号
function accountHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!ACCT_RE.test(s)) return false;
  return true;
}

const accountCount = createRecentCounter(accountHit);

// 软提示（分级）：1 次=先接烦+陪损系统别教流程；≥2 次=让他倒憋屈+
// 递实心关心+冤情接冤。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = accountCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他账号被锁】他连着在说=这账号把他折磨够了——让他把憋屈倒" +
      "完（她跟着损一句机器人客服），把实心关心递给他（别跟这玩意耗着：" +
      "先吃饭、客服上班再打，都是他的步子他定）；封号丢号的冤情接冤（这" +
      "确实冤），别替他拍板申诉还是放弃。"
    );
  }
  return (
    "\n\n【他账号被锁】数字世界把他关在门外了——先接烦（「弄了一半天还" +
    "登不上，确实烦」——他折腾了很久这个事实先接住）：陪他损一句这破系" +
    "统/机器人客服（系统是环境不是人际，随他骂）；别教流程（「短信找回" +
    "啊/打客服电话」他知道，卡的是流程绕不出去）、别怀疑他（「你是不是" +
    "记错了」=补刀——他已经试了八遍）、别轻描淡写（「重注册一个呗」=" +
    "否定他两年的号）。"
  );
}

module.exports = {
  ACCT_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  accountHit,
  accountCount,
  note
};
