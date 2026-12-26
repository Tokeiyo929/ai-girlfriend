"use strict";

function resolveDay(day, timeZone, now) {
  if (typeof day !== "string") return null;
  const delta = ["今天", "昨天", "前天"].indexOf(day);
  if (delta >= 0) {
    const local = new Intl.DateTimeFormat("sv-SE", { timeZone }).format(now);
    const date = new Date(local + "T00:00:00Z");
    date.setUTCDate(date.getUTCDate() - delta);
    return date.toISOString().slice(0, 10);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(day + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(day) ? day : null;
}

module.exports = { resolveDay };
