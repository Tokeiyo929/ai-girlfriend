"use strict";

const assert = require("node:assert/strict");
const storage = require("../miniprogram/platform/storage");
const files = require("../miniprogram/platform/files");
const http = require("../miniprogram/platform/http");
const clock = require("../miniprogram/platform/clock");

const values = new Map();
const manager = { readdir() {} };
let requestOptions = null;
global.wx = {
  env: { USER_DATA_PATH: "/test" },
  getStorageSync: (key) => values.get(key),
  setStorageSync: (key, value) => values.set(key, value),
  removeStorageSync: (key) => values.delete(key),
  getFileSystemManager: () => manager,
  request: (options) => { requestOptions = options; return { abort() {} }; }
};

storage.set("key", { value: 1 });
assert.deepEqual(storage.get("key"), { value: 1 });
storage.remove("key");
assert.equal(storage.get("key", "fallback"), "fallback");
assert.equal(files.root(), "/test");
assert.equal(files.manager(), manager);
http.request({ url: "/health" });
assert.equal(requestOptions.url, "/health");
assert.equal(typeof clock.now(), "number");

console.log("platform-contract: pass");
