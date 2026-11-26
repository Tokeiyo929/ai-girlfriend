"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他新鞋磨脚。

// 磨脚词：新鞋磨脚的高置信信号
const BLISTER_RE = /(磨脚|脚磨|磨破|磨出[^，。！？]{0,3}泡|磨泡|后跟[^，。！？]{0,4}(磨|疼|破)|脚[^，。！？]{0,4}(磨破|磨出血|磨得|破了|疼得|起泡|磨泡)|新鞋[^，。！？]{0,4}(磨|咬脚|顶脚|不跟脚)|咬脚)/;

// 否定排除：缓解态 / 解决态 / 聊别人
const NOT_RE = /(不磨了|不疼了|好多了|泡消了|换好了|贴好了|穿开了|(他|她)[^，。！？]{0,5}(磨脚|磨破))/;

// 单条文本是不是他的磨脚之苦信号
function blisterHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!BLISTER_RE.test(s)) return false;
  return true;
}

const blisterCount = createRecentCounter(blisterHit);

// 软提示（分级）：1 次=接疼+实用止血招+给盼头；≥2 次=这脚今天没好
// 日子过——递终点「到家后有可回的地方」。无命中返回空串不注入。不
// 写死台词，只给分寸。
function note(history, now) {
  const n = blisterCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他脚磨熬】他连着在说=这脚今天没好日子过——把「到家了跟" +
      "我说一声，泡个脚能缓不少」递给他（到家后有可回的地方）；别追" +
      "问走到哪磨到哪（他每一步都在数了）。"
    );
  }
  return (
    "\n\n【他磨脚】先接疼的具体性（后跟磨破最磨人，走一步疼一步），" +
    "实用动作比安慰管用（先贴个创可贴别再让鞋蹭/药店后跟贴垫上/今晚" +
    "回家泡个脚）；磨合期是脚在替鞋受罪，过几天就开了——有终点的苦" +
    "说终点；别轻描淡写（「磨磨就好了」=疼被绕过）、别说教（「别穿" +
    "新鞋出门」=补刀）、别打趣他（「为了臭美付出代价」=疼是真的）。"
  );
}

module.exports = {
  BLISTER_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  blisterHit,
  blisterCount,
  note
};
