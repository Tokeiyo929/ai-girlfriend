"use strict";

const CATEGORIES = ["body", "food", "travel", "work", "social", "blog", "style", "contact", "misc"];
const MAX_FACT_LEN = 500;

function factId(f, createHash) {
  return createHash("sha1")
    .update(String(f.source) + "\u0000" + String(f.key || "") + "\u0000" + String(f.fact))
    .digest("hex")
    .slice(0, 20);
}

function normFact(raw) {
  if (!raw || typeof raw !== "object") return null;
  const source = String(raw.source || "").trim().slice(0, 40);
  const fact = String(raw.fact || "").trim().slice(0, MAX_FACT_LEN);
  const category = CATEGORIES.indexOf(raw.category) >= 0 ? raw.category : "misc";
  const key = String(raw.key || "").trim().slice(0, 80);
  if (!source || !fact) return null;
  const ts = Number.isFinite(raw.ts) && raw.ts > 0 ? Math.floor(raw.ts) : Date.now();
  return { source, category, key, fact, ts };
}

module.exports = { CATEGORIES, MAX_FACT_LEN, factId, normFact };
