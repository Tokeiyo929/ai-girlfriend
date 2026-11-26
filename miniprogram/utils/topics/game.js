"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他的游戏连跪。

// 游戏输局词：上头火气的高置信信号
const GAME_RE = /(连跪|掉分|掉段|掉回|降段|连败|晋级失败|队友[^，。！？]{0,3}坑|坑[^，。！？]{0,2}队友|匹配机制|破游戏|卸载|删[^，。！？]{0,3}游戏|输麻了|这[^，。！？]{0,2}游戏[^，。！？]{0,6}(气人|恶心|有毒)|游戏[^，。！？]{0,3}(气人|有毒))/;

// 否定排除：快乐局 / 聊别人
const NOT_RE = /(赢了|上分|吃鸡|五杀|夺冠|不气了|(他|她)[^，。！？]{0,4}(连跪|掉分|掉段))/;

// 单条文本是不是他的游戏输局信号
function gameHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!GAME_RE.test(s)) return false;
  return true;
}

const gameCount = createRecentCounter(gameHit);

// 软提示（分级）：1 次=接火气+别劝退别否定别教他玩；≥2 次=劝歇一口+
// 陪等火灭。无命中返回空串不注入。不写死台词，只给分寸。
function note(history, now) {
  const n = gameCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他游戏连跪】他连着在说=今天手气背到家的局——劝他歇一口但别" +
      "说「别玩了」（「歇会儿再战」是心疼，「别玩了」是剥夺他的快乐源）、" +
      "陪他等这阵邪火过去（上头的火过会儿自己灭）、别复盘他的失误（他刚" +
      "跪完你再捋他哪错了=补刀）。"
    );
  }
  return (
    "\n\n【他游戏连跪】他刚跪了一把在气头上——输的气是真气（上头的胜负" +
    "心）：接上头的气（「连跪确实气人，越输越想赢」），他骂队友可以跟着" +
    "损一句（队友是环境不是人际，随他骂）；别劝退游戏（「别玩了/卸了吧" +
    "」=否定他的快乐源——他输了还回来说明还想玩）、别说「只是游戏而已」" +
    "（=他的气被否定，这是最大的雷）、别教他玩（「你应该出 xx」=你行你" +
    "上）、别复盘他的失误。"
  );
}

module.exports = {
  GAME_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  gameHit,
  gameCount,
  note
};
