"use strict";

// A city link or an explicit location is stronger evidence than a passing
// mention in the body. Keyword search is kept separate from attribution.
function journalMatches(trip, destination, cities) {
  const same = s => typeof s === "string" && s.trim().toLowerCase() === destination.toLowerCase();
  return trip.location?.split(/[·/，,]/).some(same) ||
    (Array.isArray(trip.spots) && trip.spots.some(same)) ||
    cities.some(c => c.trip != null && String(c.trip) === String(trip.id) && (same(c.name) || same(c.country)));
}

function citeJournal(trip, sources) {
  const id = "trips:" + trip.id;
  const previous = sources.findIndex(r => r.source === "travelarticles" && r.id === id);
  if (previous !== -1) return previous + 1;
  const spots = Array.isArray(trip.spots) ? trip.spots.join("、") : trip.spots;
  const text = [trip.title, trip.date + " · " + trip.location, spots, trip.excerpt, trip.body].filter(Boolean).join("\n\n");
  return sources.push({ id, source: "travelarticles", category: "trips", text, ts: Date.parse(trip.date) || 0 });
}

// Rank paragraphs, not whole documents. Chinese words have no mandatory
// separators. A shared bigram is stronger than two isolated characters.
// Partial matches are only leads within an already identified destination.
function passageFor(trip, query, scoped) {
  const body = trip.body || "";
  if (!query) return { passage: body.slice(0, 480), score: 0 };
  const at = body.toLowerCase().indexOf(query);
  if (at >= 0) {
    const start = Math.max(0, at - 160);
    return { passage: body.slice(start, start + 480), score: 2, match: "正文原词" };
  }
  if ([trip.title, trip.location, trip.spots, trip.excerpt].some(s => String(s || "").toLowerCase().includes(query))) {
    return { passage: body.slice(0, 480), score: 2, match: "游记信息原词" };
  }
  if (!scoped) return null;
  const chars = [...new Set(query.match(/\p{Script=Han}/gu))];
  if (chars.length < 2) return null;
  const pairs = [...new Set(Array.from(query.matchAll(/(?=(\p{Script=Han}{2}))/gu), m => m[1]))];
  let heading = "";
  const candidates = [];
  for (const line of body.split(/\n+/)) {
    if (line.startsWith("# ")) { heading = line.slice(2); continue; }
    const hits = chars.filter(c => line.includes(c));
    if (hits.length < Math.ceil(chars.length / 3)) continue;
    const weight = hits.reduce((sum, c) => sum + (heading.includes(c) ? 0.5 : 0) +
      Math.min(3, line.split(c).length - 2) * 0.1, 0);
    const score = (hits.length + weight + 3 * pairs.filter(p => line.includes(p)).length) / (chars.length + 3 * pairs.length);
    const start = Math.max(0, line.indexOf(hits[0]) - 120);
    candidates.push({ score, text: [heading, line.slice(start, start + 320)].filter(Boolean).join("\n") });
  }
  if (!candidates.length) return null;
  const ranked = candidates.sort((a, b) => b.score - a.score).slice(0, 3);
  return { score: ranked[0].score, passage: ranked.map(c => c.text).join("\n…\n"), match: "相关段落，需核实" };
}

module.exports = { journalMatches, citeJournal, passageFor };
