"use strict";

const storage = require("../platform/storage");
const handoffs = require("./handoffs");

const HISTORY_KEY = "searchHist";
const MAX_HISTORY = 10;

function loadHistory() {
  const value = storage.get(HISTORY_KEY, []);
  return Array.isArray(value) ? value.filter((x) => typeof x === "string") : [];
}

function remember(value) {
  const word = String(value || "").trim();
  if (!word) return loadHistory();
  const list = [word].concat(loadHistory().filter((x) => x !== word)).slice(0, MAX_HISTORY);
  storage.set(HISTORY_KEY, list);
  return list;
}

function clearHistory() {
  storage.remove(HISTORY_KEY);
}

// 长按历史词单删（v1.674.0，微信搜索历史长按删除同构）：只摘该词其余原序保留，
// 整区清空仍走 clearHistory
function removeHistory(word) {
  const target = String(word || "");
  const list = loadHistory().filter((x) => x !== target);
  storage.set(HISTORY_KEY, list);
  return list;
}

// 跳转目标带身份快照（v1.632.0，账本回同步同族）：键挂箱延迟引爆（栈深自适应 backToChat
// 落不了页时）+storage 持久化横跨冷启，窗口里账本可任意变动——裸下标盲跳跳错条或账本
// 变短落空。role/content/ts 三元足够认回同条（账本条目无稳定 id，ts 同毫秒可撞但撞时
// role+content 仍稳），消费端原位不符按快照重定位
function putJump(index, m) {
  handoffs.put("searchJump", { index, role: m && m.role, content: m && m.content, ts: m && m.ts });
}

module.exports = { loadHistory, remember, clearHistory, removeHistory, putJump };
