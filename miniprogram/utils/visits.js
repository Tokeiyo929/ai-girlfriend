"use strict";
const storage = require("../platform/storage");

// 他的到访账（v1.316.0，GA movement event 感知侧同构 + mem0 spatial metadata）：
// v1.314 做了她自己的动线（movement event 自报侧），这期是另一半——旁人对移动的
// 感知：他发位置卡=他的移动事件，模型从聊天流水只能即时看到那张卡，隔几天只剩
// 全量 grep。空间记忆要有账：每张他发的位置卡落一笔（同名刷新 at 不加条——同一
// 地方去八次也是「那家常去的地方」，不是八条流水），他再提这个地名时她能自然回指。
// 铁律：时间只以模糊词出现（前几天/前些天/上个月/之前），不报日期不报次数；
// 回指是彩蛋，轻锚只递账不编他没说过的细节。
// 存储：aigf_his_visits [{ n: 地名, at: 最近一次 }] 最多 6 条，新条挤最旧。

const KEY = "aigf_his_visits";
const MAX_KEEP = 6;

function load() {
  try {
    const v = storage.get(KEY);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

function save(list) {
  try {
    storage.set(KEY, list);
  } catch (e) {}
}

// 他发位置卡落一笔：同名刷新时间，没见过的地名进账挤最旧。返回新列表供调试。
function record(name, now) {
  const n = String(name || "").trim();
  if (!n) return null;
  const list = load();
  const t = now || Date.now();
  const i = list.findIndex((v) => v.n === n);
  if (i >= 0) {
    list[i].at = t;
  } else {
    list.push({ n: n, at: t });
  }
  const out = list.slice(-MAX_KEEP);
  save(out);
  return out;
}

// 距今模糊词（卫生铁律不报数字不报日期）
function agoWord(at, now) {
  const d = (now || Date.now()) - at;
  if (d < 3 * 24 * 3600 * 1000) return "前几天";
  if (d < 10 * 24 * 3600 * 1000) return "前些天";
  if (d < 30 * 24 * 3600 * 1000) return "上个月";
  return "之前";
}

// 他提的地名有账，给轻锚；没账 null。地名命中=账内地名是他消息子串——宁漏勿错，
// 不做模糊匹配（「公司」这类泛词误中反而怪），账里的 name 本就是位置卡的地名字段。
function hint(text, now) {
  const s = String(text || "");
  if (!s) return null;
  const list = load();
  const hit = list.find((v) => v.n && s.indexOf(v.n) >= 0);
  if (!hit) return null;
  return "【他提的地方】他提到" + hit.n + "——" + agoWord(hit.at, now) + "他发过在那边的位置。" +
    "可以自然接一句你在那边附近的近况或感想，别翻旧账式重复，别报具体日期。";
}

module.exports = {
  KEY: KEY,
  MAX_KEEP: MAX_KEEP,
  load: load,
  save: save,
  record: record,
  agoWord: agoWord,
  hint: hint
};
