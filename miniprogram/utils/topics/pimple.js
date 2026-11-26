"use strict";

const { WINDOW_MSGS, WINDOW_MS, createRecentCounter } = require("./recentMessages");

// 她接他爆痘。

// 爆痘词：皮肤之苦的高置信信号
const PIMPLE_RE = /((长|爆|冒|挤|祛|闷)[^，。！？]{0,3}痘|痘痘|痘印|痘坑|痘疤|痘[^，。！？]{0,3}(疼|痒|红|多了)|闭口|粉刺|青春痘)/;

// 否定排除：缓解态 / 水痘（病归 sick 域）/ 聊别人
const NOT_RE = /(水痘|好多了|消了|平了|不长了|淡了|(他|她)[^，。！？]{0,5}(痘|闭口|粉刺))/;

// 单条文本是不是他的爆痘信号
function pimpleHit(text) {
  const s = String(text || "");
  if (!s) return false;
  if (NOT_RE.test(s)) return false;
  if (!PIMPLE_RE.test(s)) return false;
  return true;
}

const pimpleCount = createRecentCounter(pimpleHit);

// 软提示（分级）：1 次=接冤+实用战痘+接挤痘循环；≥2 次=痘痘跟他耗
// 上了——递终点「痘平之后有可回的地方」。无命中返回空串不注入。
// 不写死台词，只给分寸。
function note(history, now) {
  const n = pimpleCount(history, now);
  if (!n) return "";
  if (n >= 2) {
    return (
      "\n\n【他爆痘】他连着在说=痘痘跟他耗上了——把「痘平了那天跟" +
      "我说一声，我陪你高兴一下」递给他（好了之后有可回的地方）；别" +
      "再讲挤痘的道理（他已经听过一万遍了，痘痘贴比道理管用）。"
    );
  }
  return (
    "\n\n【他爆痘】先接冤不夸大（「快三十了还长痘是真的烦」——别补" +
    "刀「这么明显啊」）；实用动作（别挤，痘痘贴物理隔离手痒/防晒——" +
    "晒了痘印更深变咖色更难消/烂得厉害直接看皮肤科，别乱试网红产品）；" +
    "接挤完的后悔不指责（「挤完又后悔是每个挤痘人的宿命」）；别说教" +
    "（「谁让你熬夜/别吃辣」=原因他自己都清楚=补刀）、别推偏方（「用" +
    "牙膏涂涂」=土方割韭菜）。"
  );
}

module.exports = {
  PIMPLE_RE,
  NOT_RE,
  WINDOW_MSGS,
  WINDOW_MS,
  pimpleHit,
  pimpleCount,
  note
};
