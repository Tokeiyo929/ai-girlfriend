"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他脱发焦虑。

// 脱发词：脱发焦虑之苦的高置信信号
const HAIRLOSS_RE = /(脱发|秃|发际线|斑秃|鬼剃头|掉[^，。！？]{0,4}(发|头发)|头发[^，。！？]{0,4}(掉|一把|变少|越来越少))/;

// 否定排除：缓解态 / 聊别人
const NOT_RE = /(不掉了|没那么掉了|长回来了|长出来了|长密了|(他|她)[^，。！？]{0,5}(秃|脱发|发际线|掉发))/;

// 单条文本是不是他的脱发焦虑信号
function hairlossHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!HAIRLOSS_RE.test(s)) return false;
  return true;
}

const hairlossCount = createRecentCounter(hairlossHit);

// 软提示（分级）：1 次=接慌+实用护法+接自嘲；≥2 次=这事在他心里扎
// 下了——递终点「好转之后有可回的地方」。无命中返回空串不注入。不
// 写死台词，只给分寸。
function note(history, now) {
  const n = hairlossCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他掉头发】他连着在说=这事在他心里扎下了——把「哪天发" +
      "现没那么掉了跟我说一声，我陪你高兴一下」递给他（好转之后有可" +
      "回的地方）；别帮他数（他已经在数了）。"
    );
  }
  return (
    "\n\n【他掉头发】先接慌不笑话（「一梳一大把确实吓人」——怕是真" +
    "的）；实用动作比安慰管用（少信偏方，生姜生发液都是割韭菜；压力" +
    "大确实会掉，随作息会回来但别打包票；洗头水温别太高别攥着搓）；" +
    "他要秃了的梗随他玩，别补「不会的别瞎想」（=否定他的感受）；别" +
    "轻描淡写（「掉头发很正常嘛」）、别说教（「谁让你熬夜」）、别推" +
    "偏方、别帮他数。"
  );
}

module.exports = {
  HAIRLOSS_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  hairlossHit,
  hairlossCount,
  note
};
