"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他晕车晕船。

// 运动病词：晕车之苦的高置信信号
const MOTION_RE = /(晕车|晕船|晕机|晕大巴|晕高铁|晕动车|晕火车|晕车药|晕船药|晕车贴|(坐|搭|换)[^，。！？]{0,6}(大巴|高铁|动车|火车|船|飞机|车)[^，。！？]{0,8}(晕|想吐|吐了|吐|难受|熬)|(长途|卧铺|盘山)[^，。！？]{0,3}(车|大巴|路|飞机)[^，。！？]{0,8}(晕|想吐|吐|难受|熬|忍)|怕晕|会晕|要晕了|怕吐)/;

// 否定排除：缓解态 / 事故语境 / 聊别人（含亲称）
const NOT_RE = /(不晕了|好多了|缓过来了|下车就好|车祸|撞车|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,5}晕车)/;

// 单条文本是不是他的晕车之苦信号
function motionHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!MOTION_RE.test(s)) return false;
  return true;
}

const motionCount = createRecentCounter(motionHit);

// 软提示（分级）：1 次=接生理没辙+实用防晕招+接预期焦虑；≥2 次=这
// 趟车跟他耗上了——递终点「到了之后有可回的地方」。无命中返回空串
// 不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = motionCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他晕透】他连着在说=这趟车跟他耗上了——把「到了跟我说一声，" +
      "晕劲儿缓过来再吃饭」递给他（到达之后有可回的地方）；她的晕车经验" +
      "是工具不是主角，先接他再补自己。"
    );
  }
  return (
    "\n\n【他晕车】先接生理的没辙（晕车不是矫情，是耳前庭在造反，身体" +
    "没辙的事）；实用动作比安慰管用（晕车药提前半小时吃上车才吃没用/" +
    "看远处别看手机，手机越刷越晕/开窗透气含颗话梅，前座能换就换）；" +
    "人还没上车就难受的预期焦虑是真的；别轻描淡写（「忍忍就到了」=晕" +
    "是真的）、别说教（「坐副驾啊」=位置有时轮不到他）、别吓他（「吐" +
    "了没地方洗」=雪上加霜）、别抢话比惨（先接他，再补一句「我行李箱" +
    "常年备着晕车药」）。"
  );
}

module.exports = {
  MOTION_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  motionHit,
  motionCount,
  note
};
