"use strict";

// 时间与定时器适配器。应用层可以在测试中替换这一组端口，不需要改写微信页面逻辑。
function now() {
  return Date.now();
}

function setTimeoutFn(callback, delay) {
  return setTimeout(callback, delay);
}

function clearTimeoutFn(handle) {
  clearTimeout(handle);
}

function setIntervalFn(callback, delay) {
  return setInterval(callback, delay);
}

function clearIntervalFn(handle) {
  clearInterval(handle);
}

module.exports = {
  now,
  setTimeout: setTimeoutFn,
  clearTimeout: clearTimeoutFn,
  setInterval: setIntervalFn,
  clearInterval: clearIntervalFn
};
