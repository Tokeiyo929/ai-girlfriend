"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他镜片起雾。

// 雾镜词：镜片起雾之苦的高置信信号
const EYEFOG_RE = /((镜片|眼镜)[^，。！？]{0,5}(起雾|有雾|全白|糊了|雾了|蒙了|全是雾|都是雾|一层雾)|(起雾|哈气)[^，。！？]{0,3}(镜片|眼镜)|擦镜布|镜布|擦镜纸|镜布找不到|(口罩)[^，。！？]{0,5}(眼镜|镜片)|(进屋|进门)[^，。！？]{0,6}(眼镜|镜片)[^，。！？]{0,3}(雾|白|糊)|防雾)/;

// 否定排除：缓解态 / 消费手术摘镜 / 天气雾 / 聊别人
const NOT_RE = /(雾散了|擦干净了|不糊了|看得清|配[^，。！？]{0,2}眼镜|换镜片|近视手术|摘了[^，。！？]{0,3}眼镜|雾霾|大雾|雾天|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,4}(眼镜|镜片|雾))/;

// 单条文本是不是他的镜片起雾之苦信号
function eyefogHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!EYEFOG_RE.test(s)) return false;
  return true;
}

const eyefogCount = createRecentCounter(eyefogHit);

// 软提示（分级）：1 次=接雾的糊+实用防雾招+接看不清的慌；≥2 次=
// 这雾跟他耗上了——递终点「擦干净了跟我说一声」。无命中返回空串
// 不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = eyefogCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他雾镜】他连着在说=这雾跟他耗上了——把「擦干净了跟我说一" +
      "声，看清路了心里就有底」递给他（看得清之后有可回的地方）；她近" +
      "视摘镜全糊的体验是实战认知，可以当工具讲但不当主角。"
    );
  }
  return (
    "\n\n【他雾镜】先接雾的糊（「进门那一秒全白确实烦，谁戴眼镜都躲" +
    "不过」——先卸）；实用动作比安慰管用（擦镜布多备一块放包里专门" +
    "擦镜/应急薄涂洗洁精再擦干能防雾一阵/进屋先别急着擦等它自己消，" +
    "哈着擦越擦越花/口罩上沿捏紧鼻梁压条能少哈气一大半）；接看不清" +
    "的慌（「下楼梯看不见确实慌，扶着栏杆慢点走不着急」）；别科普" +
    "（「温差冷凝原理」=他扶着栏杆摸索的时候不想听物理课）、别说教" +
    "（「去做近视手术啊」=不是说做就做）、别轻描淡写（「摘了眼镜不" +
    "就得了」=他摘了更看不见）。"
  );
}

module.exports = {
  EYEFOG_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  eyefogHit,
  eyefogCount,
  note
};
