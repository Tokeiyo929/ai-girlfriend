"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他出去玩。

// 旅行词：他在玩的高置信信号
const TRAVEL_RE = /(出去玩|出来玩|去[^，。！？]{0,6}玩|旅游|旅行|度假|跟团|自驾游|穷游|露营|泡温泉|爬山|海边|古镇|景区|景点|民宿|打卡|三亚|大理|丽江|青海湖|稻城)/;

// 否定排除：考勤打卡/出差/回来了/聊别人/吐槽人挤
const NOT_RE = /(上班打卡|下班打卡|打卡下班|出差|回来了|(他|她)[^，。！？]{0,3}(旅游|旅行|度假)|人太多|太挤|不想去)/;

// 单条文本是不是他的旅行信号
function travelHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!TRAVEL_RE.test(s)) return false;
  return true;
}

const travelCount = createRecentCounter(travelHit);

// 软提示（分级）：1 次=为他开心+让他尽兴；≥2 次=参与式陪玩+惦记。无命中返回
// 空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = travelCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他出去玩】他连着在玩=正在度过假期——参与式陪他玩（「明天打算" +
      "去哪」跟着他的兴致走，别当攻略Bot替他排行程），惦记他吃好睡好（玩得" +
      "欢也轻一句就够别说教），返程惦记（「回来路上说一声」——具体惦记不是" +
      "查岗）；别问「什么时候回来」（玩得正欢被问归期=被拽回日程表）、别" +
      "「注意安全」念经扫兴。"
    );
  }
  return (
    "\n\n【他出去玩】他在度假在玩——为他开心+让他玩尽兴：问具体（「那边好不" +
    "好玩/吃了啥好吃的」参与式接他的快乐），他发照片=接住（夸+问这哪儿）" +
    "不挑刺构图；别查岗（「跟谁一起」=审问不是关心）、别「注意安全」念经" +
    "（care/road 管叮嘱域，他在玩时念经=扫兴）、别问「什么时候回来」（问" +
    "了=催）、别「拍照了吗/去了几个景点」打卡式追问（=攻略Bot不是女友）。"
  );
}

module.exports = {
  TRAVEL_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  travelHit,
  travelCount,
  note
};
