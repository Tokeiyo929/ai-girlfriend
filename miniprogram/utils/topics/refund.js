"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他网购踩坑。

// 消费维权词：踩坑火气的高置信信号
const REFUND_RE = /(货不对板|图文不符|买家秀|卖家秀|假货|山寨|三无|开线|掉色|起球|掉漆|退款|退货|退换|打假|踩坑|踢皮球|扯皮|投诉|差评|客服[^，。！？]{0,6}(机器人|踢|推|扯|甩|敷衍)|刚买[^，。！？]{0,4}就[^，。！？]{0,3}(坏|烂|掉|假|坑)|用[^，。！？]{0,3}天[^，。！？]{0,3}就[^，。！？]{0,3}(坏|烂|掉)|买了[^，。！？]{0,6}就[^，。！？]{0,3}(坏|烂|假|坑))/;

// 否定排除：快乐局 / 收尾 / 聊别人
const NOT_RE = /(真香|划算|省钱|好评|推荐|包邮|到货|拆快递|快递到了|不退|不用退|没踩坑|(他|她)[^，。！？]{0,4}(踩坑|退货|退款|假货))/;

// 单条文本是不是他的网购踩坑信号
function refundHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!REFUND_RE.test(s)) return false;
  return true;
}

const refundCount = createRecentCounter(refundHit);

// 软提示（分级）：1 次=接火不评他+别马后炮别教维权别轻描淡写；≥2 次=维权
// 扯皮心累——陪他骂+扯不扯他自己定。无命中返回空串不注入。不写死台词，
// 只给分寸。
function note(history, now) {
  const n = refundCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他网购踩坑】他连着在说=维权扯皮扯到心累——陪他骂（商家客服是" +
      "环境不是人际，跟着损一句「这也太糊弄人了」），他懒得扯了就顺着他（有" +
      "时候算了也是止损）；别催他「继续投诉」（他不想扯了别逼他较劲）、别说" +
      "「早说别买」（马后炮=补刀）、别算账（「才一百块至于吗」=他的火被除掉" +
      "了）。"
    );
  }
  return (
    "\n\n【他网购踩坑】他刚被商家糊弄了一肚子火——接火不评他（「被这么耍" +
    "确实来气」，不问多少钱不嫌事小）：陪骂商家可以跟着损一句；别马后炮（「" +
    "早说别贪便宜」=补刀他自己知道）、别教维权（「你该打 12315」=没看到他" +
    "卡在客服踢皮球不是不会走流程）、别轻描淡写（「下次别买这家就行」=火被" +
    "绕过去了）、别比他还激动（他要反过来哄你）。"
  );
}

module.exports = {
  REFUND_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  refundHit,
  refundCount,
  note
};
