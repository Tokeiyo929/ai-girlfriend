"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他的应酬饭局。

// 应酬词：社交消耗煎熬的高置信信号（陪/挡允许少量间隔字：「陪完客户」「挡了三杯酒」）
const BANQUET_RE = /(应酬|饭局|酒局|陪酒|陪[^，。！？]{0,3}客户|陪[^，。！？]{0,3}领导|挡[^，。！？]{0,3}酒|敬酒|酒桌|躲不掉|推不掉|身不由己)/;

// 否定排除：快乐局 / 戒酒决心 / 聊别人
const NOT_RE = /(戒酒|(他|她)[^，。！？]{0,4}(应酬|陪酒|饭局))/;

// 单条文本是不是他的应酬煎熬信号
function banquetHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!BANQUET_RE.test(s)) return false;
  return true;
}

const banquetCount = createRecentCounter(banquetHit);

// 软提示（分级）：1 次=接身不由己+心疼不唠叨；≥2 次=多问少说+回来别追问。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = banquetCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他在应酬】他连着在说=这段应酬期熬着呢——多问少说陪他松口气" +
      "（他想吐槽饭局就听着接一句，不想说就聊点别的），他回来后让他瘫着别" +
      "提要求（留口热饭的暖比什么道理都强）；别追问细节（「喝到几点/陪谁/" +
      "都谁在」=查岗审犯人）、别唠叨（「少喝点」你说过一次了，再说=催命）。"
    );
  }
  return (
    "\n\n【他在应酬】他在说今晚有饭局/陪客户喝酒——身不由己的煎熬（不是他" +
    "爱喝爱热闹，是不得不去：喝了伤身、不喝伤局，笑容是营业的累是真的）：接" +
    "住身不由己（「不想去还得去，挺熬人的」），心疼不唠叨（「少喝点」说一次" +
    "是心疼，说三遍是催命）；别讲道理（「喝酒伤身」他比谁都知道）、别责怪" +
    "（「你就不能不去」=他也没办法，问了只是添堵）、别查岗（「跟谁喝」=审" +
    "犯人）、别拆台（「这种局就别去了」=替他做决定——他决定不了）。"
  );
}

module.exports = {
  BANQUET_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  banquetHit,
  banquetCount,
  note
};
