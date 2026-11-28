"use strict";

// 页面之间的一次性交接只经过这里，避免每个页面自行约定 storage 键的消费语义。
const storage = require("../platform/storage");

function take(key) {
  const value = storage.get(key, null);
  if (value !== null && value !== undefined) storage.remove(key);
  return value;
}

function put(key, value) {
  storage.set(key, value);
}

module.exports = { take, put };
