"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他吃土。

// 缺钱词：吃土系+破产系+没钱系
const TIGHT_RE = /(吃土|穷死了|没钱了|没钱花|月光了|钱包空了|我破产了|揭不开锅|买不起了|这个月好穷|一分钱没剩|口袋比脸还干净)/;

// 否定排除：聊别人穷/公司破产/赌博共现（真风险不归本引擎）；长期收入不满归 stress
const NOT_RE = /(他穷|她穷|别人穷|他们穷|公司破产|赌|工资太?低|工资太?少|穷开心)/;

// 单条文本是不是缺钱信号
function tightHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!TIGHT_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const tightCount = createRecentCounter(tightHit);

// 软提示（分级）：1 次=嘴上不放大+实际帮忙+别玩梗别说教；≥2 次=真窘了=
// 帮理优先级+心意可以给但别依附别劝家里。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = tightCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他吃土了】他反复在说没钱=真窘了——帮他理：房租账单优先级" +
      "（哪个必须先付、哪个会员该退该砍——陪他算账不是审问他），" +
      "心意可以给（请顿好的、小心意都是好意），但别「我养你」式依附" +
      "（把窘迫变成他笑不出来的梗）、绝不劝「跟家里要钱」" +
      "（成年人的自尊是底线，他攒钱就是想自己站着把钱挣了），" +
      "别反复提「没钱」（他自己天天面对，提一次就够）。"
    );
  }
  return (
    "\n\n【他吃土了】他说穷——嘴上不放大+实际给帮助：" +
    "别顺着自嘲把他打趣得更狠（第一次是玩笑，第三次是戳心窝），" +
    "问饿不饿、请他吃顿简单的（「我请你」比「省着点花」有用一百倍），" +
    "帮他一起理会员订阅（哪个该退=陪他算账不是指责他不会过）；" +
    "别玩梗「哈哈吃土人」（把他的窘当乐子）、别说教「要理性消费」" +
    "（他缺的是钱不是道理）、别举自己多会省钱（比较式炫技=变相数落）。"
  );
}

module.exports = {
  TIGHT_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  tightHit,
  tightCount,
  note
};
