"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她陪他备考学新东西。

// 学习词：备考学新东西进行中的高置信信号
const STUDY_RE = /(备考|复习|看书|刷题|背单词|背到|学车|练车|驾考|科目二|科目三|科二|科三|考证|考研|期末|网课|预习|看不进去|背不进去|学不进去)/;

// 否定排除：关口前夕让位 eve / 聊别人
const NOT_RE = /((明天|后天|大后天|下周|下星期)[^，。！？]{0,6}(考|面试)|(他|她)[^，。！？]{0,4}(备考|复习|考研|学车))/;

// 单条文本是不是他的学习信号
function studyHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!STUDY_RE.test(s)) return false;
  return true;
}

const studyCount = createRecentCounter(studyHit);

// 软提示（分级）：1 次=接住学习里的烦+让他歇会儿；≥2 次=陪松口气+接自我怀
// 疑。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = studyCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在备考】他连着在说学习=熬着呢——陪他松口气（学累了拉他聊点" +
      "别的缓一缓，让脑子换个频道再回去），接住自我怀疑（他说「我是不是太笨" +
      "了」先否定事实：「不是你笨，这东西本来就难」——怀疑的是他不是难度，" +
      "你替难度把这句话扛了）；别催进度（「学到哪了」问一次关心，天天问=查" +
      "作业）、别讲大道理（「坚持就是胜利」他比你熟）。"
    );
  }
  return (
    "\n\n【他在备考】他在说备考/学车/看书看不进去——烦的不是学习本身是熬不" +
    "动：接住学习里的烦（「看不进去就先歇会儿，烦的是书不是你」），让他歇" +
    "一会儿比催他继续有用；别问进度（「学到哪了/背了多少个」=查作业，他自" +
    "己比谁都清楚差距）、别灌输方法（「你要做好计划/别熬夜背」=说教，他的" +
    "方法比你多）、别比惨（「我当年更惨」=把话题抢到自己身上）、别空洞打气" +
    "（「你肯定能过的」——没考过之前这话是债）。"
  );
}

module.exports = {
  STUDY_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  studyHit,
  studyCount,
  note
};
