"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他门锁钥匙之苦。

// 锁词：门锁钥匙之苦的高置信信号
const DOORLOCK_RE = /(钥匙[^，。！？]{0,4}(断|断在|拧不动|拧不开|卡|涩|找不着|落(在)?(屋里|家里))|(门锁|锁芯)[^，。！？]{0,3}(坏|卡|涩|拧不动|换)|被锁(在)?门外|锁(在)?门外|锁外面|锁门外|进不去(门|家门)|进不了(门|家门)|反锁[^，。！？]{0,3}(里面|出不去)|出不去门|开锁|换锁芯|撬锁|开锁师傅|紧急开锁)/;

// 否定排除：解决态 / 忘带归 forget / 数字身份归 account / 聊别人
const NOT_RE = /(开了|打开了|换好了|修好了|配好了|找着了|拿到了|忘带|没带|忘了带|账号|密码|验证码|指纹|人脸|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,4}(钥匙|门锁|锁芯))/;

// 单条文本是不是他的门锁钥匙之苦信号
function doorlockHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!DOORLOCK_RE.test(s)) return false;
  return true;
}

const doorlockCount = createRecentCounter(doorlockHit);

// 软提示（分级）：1 次=接锁外的窘+实用开门招+接进不了门的悬；≥2
// 次=这锁跟他耗上了——递终点「进家门了跟我说一声」。无命中返回
// 空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = doorlockCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他门锁钥匙】他连着在说=这锁跟他耗上了——把「进家门了" +
      "跟我说一声，进门这口气才算落地」递给他（进门之后有可回的地" +
      "方）；她反锁两道的钥匙纪律是实战认知，可以当工具讲但不当主角。"
    );
  }
  return (
    "\n\n【他门锁钥匙】先接锁外的窘（「站在自家门口进不去的窘谁碰" +
    "上谁懂——到家了就差最后一步」——先卸，不是他倒霉体质）；实用" +
    "动作比安慰管用（先问问邻居物业有没有备用，别急着砸锁/紧急开锁" +
    "师傅先打电话问价再叫，别等人到了再谈/钥匙断锁里别自己拿东西撬" +
    "，容易把锁芯弄坏修得更贵/锁芯涩削支铅笔芯往锁眼里灌点石墨，别" +
    "用食用油，油粘灰越用越涩）；接进不了门的悬（「进不去先找个亮" +
    "堂地方坐着等师傅，别在楼道干等，站累了跟我说」）；别说教（「" +
    "装个指纹锁啊」=换锁不是说话就换）、别科普（「弹子锁原理」=他" +
    "正卡在门口不想听机械课）、别轻描淡写（「找开锁的不就好了」=说" +
    "了等于没说）、别笑话他（「把自己锁外面了」=他正窘着，笑一句就" +
    "是补刀）。"
  );
}

module.exports = {
  DOORLOCK_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  doorlockHit,
  doorlockCount,
  note
};
