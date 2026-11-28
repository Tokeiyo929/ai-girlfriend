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

function putJump(index) {
  handoffs.put("searchJump", { index });
}

module.exports = { loadHistory, remember, clearHistory, putJump };
