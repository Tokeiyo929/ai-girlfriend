// 强提醒（v1.418.0，微信 聊天详情→强提醒 同构）：资料页（聊天详情同位）开开关，3 小时内
// 她的第一条消息全屏提醒，提醒一次自动关闭（微信同款），过窗自动失效（isArmed 按窗判，
// 旧账留着无害，下次 arm 刷新时刻）。我的侧纯手动开关：决策无 rng（同置顶/提醒/转账手动
// 家族），她侧不感知（开关是我的窗口私有态）。豁免说明写死在源码：个人小程序拿不到系统级
// 全屏通知（wx.requestSubscribeMessage 需一次性授权且模板受限，开发者工具恒失败），全屏
// 提醒收窄为应用内浮层——应用开着才见。
"use strict";
const storage = require("../platform/storage");

const KEY = "aigf_strong_remind";
const ARM_MS = 3 * 3600 * 1000; // 微信同款 3 小时窗

function load() {
  try {
    const v = storage.get(KEY);
    if (!v || typeof v !== "object") return { on: 0, at: 0 };
    return {
      on: v.on === 1 ? 1 : 0,
      at: typeof v.at === "number" && v.at > 0 ? v.at : 0
    };
  } catch (e) {
    return { on: 0, at: 0 };
  }
}

function save(rec) {
  try {
    storage.set(KEY, { on: rec.on === 1 ? 1 : 0, at: rec.at || 0 });
  } catch (e) {
    // storage 异常静默
  }
  return rec;
}

function arm(now) {
  return save({ on: 1, at: now });
}

function disarm() {
  return save({ on: 0, at: 0 });
}

// 窗内才算武装：开过但超 3 小时=自动失效（微信强提醒仅 3 小时内有效）
function isArmed(rec, now) {
  return !!(rec && rec.on === 1 && rec.at > 0 && now - rec.at < ARM_MS);
}

// 消费：窗内武装则关掉开关（提醒一次自动关闭，微信同款）并放行一次
function consume(now) {
  const rec = load();
  if (!isArmed(rec, now)) return null;
  disarm();
  return rec;
}

module.exports = {
  KEY,
  ARM_MS,
  load,
  arm,
  disarm,
  isArmed,
  consume
};
