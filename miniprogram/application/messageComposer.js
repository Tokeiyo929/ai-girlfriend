"use strict";

// 消息对象构造器。页面只负责收集微信事件和展示反馈，消息形状在这里统一。

function timestamp(value) {
  return value || Date.now();
}

function location(options) {
  const o = options || {};
  const name = String(o.name || "").trim();
  if (!name) return null;
  const address = String(o.address || "");
  return {
    id: o.id,
    role: "user",
    location: { name, address },
    content: "[位置] " + name + (address && address !== name ? "（" + address + "）" : ""),
    ts: timestamp(o.ts)
  };
}

function amount(value) {
  const n = Number(value);
  return n > 0 && n <= 888 ? Math.round(n * 100) / 100 : null;
}

function redPacket(options) {
  const o = options || {};
  const value = amount(o.amount);
  if (value == null) return null;
  const note = String(o.note || "").trim();
  return {
    id: o.id,
    role: "user",
    red: { amount: value, note, state: "sent" },
    content: "[红包]" + (note ? " 「" + note + "」" : ""),
    ts: timestamp(o.ts)
  };
}

function transfer(options) {
  const o = options || {};
  const value = amount(o.amount);
  if (value == null) return null;
  const note = String(o.note || "").trim();
  return {
    id: o.id,
    role: "user",
    transfer: { amount: value, note, state: "sent" },
    content: "[转账] ¥" + value.toFixed(2) + (note ? "（" + note + "）" : ""),
    ts: timestamp(o.ts)
  };
}

function missedCall(options) {
  const o = options || {};
  return { id: o.id, role: "pat", content: "未接听——她给你打了个语音通话", ts: timestamp(o.ts) };
}

module.exports = { location, redPacket, transfer, missedCall };
