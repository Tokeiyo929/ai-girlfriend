"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他冬天路滑。

// 路滑词：冬天路况之苦的高置信信号
const SLIP_RE = /(结冰|冰面|企鹅步|(路|路面|路上)[^，。！？]{0,4}滑|差点[^，。！？]{0,3}(摔|滑|摔跤)|踩滑|打滑|摔[^，。！？]{0,4}(屁股蹲|没伤|丢人|社死))/;

// 否定排除：已伤归 injury（negation-aware——伤词前一位是没/不/无则
// 不排除，「摔了没伤丢死人了」的没伤窘态是本域核心正例）/ 手机归
// phone / 冰场运动 / 缓解 / 聊别人
const NOT_RE = /(摔[^，。！？]{0,3}(了|跤|跟头)(?:[^，。！？]{0,4}[^没不无])?(伤|疼|淤青|青|肿|破|流血|崴|擦伤)|手机[^，。！？]{0,3}(摔|碎|屏)|(滑冰|溜冰)|不打滑|不滑了|化了|融雪了|融雪剂|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,5}(摔|滑|结冰))/;

// 单条文本是不是他的路滑之苦信号
function slipHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!SLIP_RE.test(s)) return false;
  return true;
}

const slipCount = createRecentCounter(slipHit);

// 软提示（分级）：1 次=接路的坏+实用防滑招+接窘不笑话；≥2 次=这路
// 跟他耗上了——递终点「到家了跟我说一声」。无命中返回空串不注入。
// 不写死台词，只给分寸。
function note(history, now) {
  const n = slipCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他滑透】他连着在说=这路跟他耗上了——把「到家了跟我说一声，" +
      "路上稳着点」递给他（到家之后有可回的地方）；她的奶茶飞两米段子" +
      "是工具不是主角，先接他再笑自己。"
    );
  }
  return (
    "\n\n【他路滑】先接路的坏（「结冰的路谁来都得滑，不是你走姿问题」" +
    "——先卸自责）；实用动作比安慰管用（学企鹅步：小步慢走重心前倾/" +
    "鞋底深纹防滑，实在冰面天别硬出门；手别插兜，摔了还能撑一下）；" +
    "摔了没伤的窘是真的，先接住再一起笑（社死保质期一周，她的奶茶飞" +
    "两米她都能当段子讲）；别说教（「走路小心点」=他已经走成企鹅了）、" +
    "别轻描淡写（「没摔着就行」=窘是真的）、别先笑他（先接住再笑，她" +
    "可以先笑自己）。"
  );
}

module.exports = {
  SLIP_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  slipHit,
  slipCount,
  note
};
