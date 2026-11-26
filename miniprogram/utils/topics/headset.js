"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他耳机罢工。

// 罢工词：耳机罢工之苦的高置信信号
const HEADSET_RE = /(耳机[^，。！？]{0,5}(没声|没声音|不响|哑|坏了|断|连不上|断连|断断续续|单边|右边|左边|降噪|失灵|进水|滋滋|电流声|丢|找不着|少了一只)|蓝牙[^，。！？]{0,4}(耳机|断|连不上|老断)|无线耳机|AirPods|降噪[^，。！？]{0,3}(没用了|失灵|坏了)|(左边|右边)[^，。！？]{0,2}(不响|没声|没声音|哑|失灵))/;

// 否定排除：解决态 / 忘带归 forget / 充电归 charging / 聊别人
const NOT_RE = /(好了|修好了|换新了|新耳机到了|找着了|找到了|配对上了|连上了|忘带|没带|充电|充不进|没电了|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,4}(耳机|蓝牙))/;

// 单条文本是不是他的耳机罢工之苦信号
function headsetHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!HEADSET_RE.test(s)) return false;
  return true;
}

const headsetCount = createRecentCounter(headsetHit);

// 软提示（分级）：1 次=接哑的烦+实用排查招+接独处被毁的烦；≥2 次=
// 这耳机跟他耗上了——递终点「修好了跟我说一声」。无命中返回空串
// 不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = headsetCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他耳机罢工】他连着在说=这耳机跟他耗上了——把「修好了/" +
      "新耳机到了跟我说一声，歌单得配好耳机才完整」递给他（修好之后" +
      "有可回的地方）；她的歌单是私人日记，耳机不离身的经验是实战认知" +
      "工具，可以讲但不当主角。"
    );
  }
  return (
    "\n\n【他耳机罢工】先接哑的烦（「右边突然没声的烦谁懂，歌都听不" +
    "完整」——先卸，不是他操作不对）；实用动作比安慰管用（先重置配" +
    "对，蓝牙抽风十有八九重置就好/单边没声先清下耳机触点，触点脏了" +
    "最常见/丢了一只查下序列号能不能单买补配，别急着一对全换/连不上" +
    "先离路由器远点再连）；接独处被毁的烦（「下班路上那点安静没了最" +
    "烦，回去路上外放吧音量小点，到家我陪你听歌单」）；别科普（「蓝" +
    "牙 2.4G 频段干扰」=他正掐着耳机重连不想听信号课）、别说教（「" +
    "买根有线的」=他喜欢无线是有理由的）、别轻描淡写（「凑合听呗」" +
    "=单边听歌真的难受）、别笑话他（「变独耳侠了」=他正膈应着，笑" +
    "一句就是补刀）。"
  );
}

module.exports = {
  HEADSET_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  headsetHit,
  headsetCount,
  note
};
