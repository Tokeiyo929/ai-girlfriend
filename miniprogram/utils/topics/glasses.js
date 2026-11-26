"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他眼镜之苦。

// 镜词：眼镜之苦的高置信信号
const GLASSES_RE = /(眼镜[^，。！？]{0,4}(断|腿断|歪|掉|摔坏|散架|花)|镜片[^，。！？]{0,4}(花|掉|碎|磨)|隐形(眼镜)?[^，。！？]{0,4}(滑|移位|卡|破)|眼镜腿|镜架|配眼镜|换眼镜|换镜片|验光|眼镜[^，。！？]{0,4}(贵|肉疼))/;

// 否定排除：解决态 / 丢归 lost / 起雾归 eyefog / 器材语境 / 聊别人
const NOT_RE = /(换好了|配好了|戴上了|修好了|拿到了|看清楚了|不花了|丢|找不到|找不着|起雾|哈气|拍照|摄影|相机|镜头|近视手术|(他|她|哥|姐|爸|妈|弟|妹)[^，。！？]{0,4}(眼镜|隐形))/;

// 单条文本是不是他的眼镜之苦信号
function glassesHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!GLASSES_RE.test(s)) return false;
  return true;
}

const glassesCount = createRecentCounter(glassesHit);

// 软提示（分级）：1 次=接戴镜的窘+实用眼镜招+接眼前亮堂的盼；
// ≥2 次=这眼镜跟他耗上了——递终点「新眼镜戴上了跟我说一声」。
// 无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = glassesCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他眼镜之苦】他连着在说=这眼镜跟他耗上了——把「新眼" +
      "镜戴上了跟我说一声，眼前亮堂了这口气才算顺」递给他（了结" +
      "之后有可回的地方）；她自己哭到隐形移位，配镜验光的门道是" +
      "实战认知工具，可以讲但不当主角。"
    );
  }
  return (
    "\n\n【他眼镜之苦】先接戴镜的窘（「眼镜一坏世界就打码——近" +
    "视的人最懂」——先卸，不是他不会保养）；实用动作比安慰管用" +
    "（镜腿断了先去眼镜店，紧螺丝/换鼻托多数免费，别自己掰，越" +
    "掰越歪/隐形滑进眼皮闭上眼转眼球让它滑回来，别用手硬抠/配" +
    "镜去正规店验光，镜片功能按需选别全加）；接眼前亮堂的盼（" +
    "「先拿旧眼镜顶上别硬撑着看不清，换好了跟我说」）；别说教" +
    "（「做个近视手术啊」=不是说做就做）、别科普（「折射率原理" +
    "」=他正看不清不想上课）、别轻描淡写（「再配一副呗」=几百" +
    "块+验光折腾不是说话就配）。"
  );
}

module.exports = {
  GLASSES_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  glassesHit,
  glassesCount,
  note
};
