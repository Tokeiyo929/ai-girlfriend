"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他共享充电宝之苦。

// 租苦词：共享充电宝之苦的高置信信号
const PB_RE = /(共享充电宝|共享充电|借充电宝|还充电宝|租充电宝|充电宝[^，。！？]{0,6}(扣|扣费|忘还|没还|还不了|还不出|还不进|找不到|满|押金|租金|计费|乱收|贵)|移动电源[^，。！？]{0,6}(扣|计费|押金|贵))/;

// 否定排除：解决态 / 购买中性 / 设备之锅 / 聊别人
const NOT_RE = /(退款|退回.{0,2}钱|退回来了|不扣了|解决了|搞定了|结清了|买.{0,2}充电宝|新充电宝|自带充电宝|充电宝(坏了|没电)|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,4}充电宝)/;

// 单条文本是不是他的共享充电宝之苦信号
function powerbankHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!PB_RE.test(s)) return false;
  return true;
}

const powerbankCount = createRecentCounter(powerbankHit);

// 软提示（分级）：1 次=接扣费的冤+实用止损招+接充上电的悬；≥2 次=
// 这单充电宝跟他耗上了——递终点「处理完了跟我说一声」。无命中返回
// 空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = powerbankCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他共享充电宝之苦】他连着在说=这单充电宝跟他耗上了——把" +
      "「处理完了跟我说一声，这口气出了才算完」递给他（了结之后有可" +
      "回的地方）；她自带充电宝的纪律和算账习惯是实战认知工具，可以讲" +
      "但不当主角。"
    );
  }
  return (
    "\n\n【他共享充电宝之苦】先接扣费的冤（「还了还在扣谁懂——明明" +
    "人都到家了」——先卸，不是他粗心）；实用动作比安慰管用（先看订" +
    "单结束没，没结束在 APP 点结束订单，有时是柜机没识别到插回；超" +
    "24h 还显示计费就是异常，截图订单打客服基本能退；还不了别硬找满" +
    "的柜机，地图搜同品牌换网点；以后出门自带充电宝比赌街边柜机靠谱" +
    "）；接失联的悬（「充上电了/处理完了跟我说一声」）；别说教（「" +
    "谁让你忘还」=失手不是懒）、别轻描淡写（「99 而已」=够买台新的" +
    "，钱也是他的钱）、别笑话（「99 买个充电宝」=他正肉疼是补刀）、" +
    "别科普（计费规则=他正冤着不想上课）。"
  );
}

module.exports = {
  PB_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  powerbankHit,
  powerbankCount,
  note
};
