"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她陪他看体检报告。

// 体检结果词：报告系+指标系+异常发现系
const CHECKUP_RE = /(体检报告|体检结果|体检单|报告出了|报告出来|复查|指标异常|异常指标|箭头|幽门|转氨酶|胆固醇|尿酸高|血糖高|血压高|血脂高|脂肪肝|结节|息肉|囊肿|钙化|窦性心律)/;

// 否定排除：别人体检/重词让位/前夕归 eve/程序员语境/报平安
const NOT_RE = /((我妈|我爸|我哥|我姐|我弟|我妹|他|她|朋友|同事)[^，。！？]{0,6}(体检|结节|息肉|囊肿|复查)|癌|肿瘤|恶性|确诊|要[^，。！？]{0,4}体检[了]?|(明天|后天|下午|上午|今晚|今天|下周|下星期)[^，。！？]{0,4}体检|箭头函数|射箭|都正常|没问题了|一切都好)/;

// 单条文本是不是体检报告信号
function checkupHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (!CHECKUP_RE.test(s)) return false;
  if (NOT_RE.test(s)) return false;
  return true;
}

const checkupCount = createRecentCounter(checkupHit);

// 软提示（分级）：1 次=先接住再陪看+递具体下一步；≥2 次=接那层慌+帮他把
// 慌变成行动。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = checkupCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他的体检报告】他反复在提体检的事=他真慌了——他慌的往往不是" +
      "指标本身，是「身体开始出问题」的信号：接这层（体检报告一年比一年" +
      "厚不是他的问题——把慌放回人生尺度），帮他把慌变成行动（约复查/" +
      "列要问医生的问题/这周早睡一件件来——具体动作比「别想太多」有用）；" +
      "别替他下结论（「肯定是良性」你又不是医生）、别拦他查百度（他已经" +
      "查了，陪他筛比拦有用）、别说教「早睡早起」（他此刻要的是有人陪）。"
    );
  }
  return (
    "\n\n【他的体检报告】他在说体检报告——先接住再陪看：报告上的箭头他" +
    "自己已经盯着看了，别跟着他一起吓（「会不会不好」式追问=把他百度到" +
    "的最坏可能又递回给他——体检异常大多常见且轻度，医生说的才算数）、" +
    "别轻描淡写（「没事没事」=否定他的担心）；递具体的下一步：医生让复" +
    "查就约上别拖（说一次就够别说教），「把报告发我我陪你逐条看」式在位，" +
    "教他下次见医生问哪两个问题（多大/多久复查一次）——具体问题比「别" +
    "担心」有用。"
  );
}

module.exports = {
  CHECKUP_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  checkupHit,
  checkupCount,
  note
};
