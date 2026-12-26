"use strict";

const { regionFor } = require("./regions");
const { destinationQuestion, journeyDates } = require("./travelDates");
const { journalMatches, citeJournal, passageFor } = require("./journalRecords");

const definition = { type: "function", function: {
  name: "search_trips",
  description: "回忆在某国或城市做过什么、去过哪些地方。按目的地查游记、手记、景点和相关交通。contains 可在正文和图注中定位细节，read_record 可继续读原文。只在文中提到另一地不能证明到访。",
  parameters: { type: "object", properties: {
    destination: { type: "string", maxLength: 60, description: "国家、城市或景点。跨游记搜正文可省略。" },
    contains: { type: "string", maxLength: 80, description: "正文、图注、标题或景点中的短词。限定地点时也会返回相关段落，必须阅读并核实。" },
    offset: { type: "integer", minimum: 0 }
  }, required: [], additionalProperties: false }
} };

function activityQuestion(messages) {
  const q = messages.at(-1).content.replace(/[\s，。？?！!]/g, "").replace(/(?:呢|啊|来着)$/, "");
  const match = q.match(/^(?:帮我回忆一下|还记得|回顾一下)?我?(?:在|去|到)(.{1,40}?)(?:那次|的时候|期间)?(?:我)?(?:都|主要)?(?:(?:干|做|玩)(?:了|过)?(?:些)?(?:什么|啥)|去(?:了|过)(?:哪些地方|哪里|哪儿))(?:了|吗)?$/);
  const previous = messages.slice(0, -2);
  if (match) {
    if (!["那里", "那儿", "当地"].includes(match[1])) return match[1];
    if (previous.length) return activityQuestion(previous) || destinationQuestion(previous);
  }
  const follow = messages.at(-1).content.replace(/[\s，。？?！!]/g, "").match(/^那?(.{1,40}?)呢$/);
  if (follow && previous.length && activityQuestion(previous) && regionFor(follow[1])) return follow[1];
}

async function searchTrips(files, { destination, contains, offset = 0 }, sources) {
  if ((destination === undefined && contains === undefined) ||
      (destination !== undefined && (typeof destination !== "string" || !destination.trim() || destination.length > 60)) ||
      (contains !== undefined && (typeof contains !== "string" || !contains.trim() || contains.length > 80)) ||
      !Number.isSafeInteger(offset) || offset < 0) return { error: "请提供目的地或检索词，并检查分页参数" };
  destination = destination?.trim();
  const needle = contains?.trim().toLowerCase();
  const [journals, directory, routes] = await Promise.allSettled([
    Promise.resolve().then(() => files.trips()),
    Promise.resolve().then(() => files.cities?.()),
    Promise.resolve().then(() => destination && !needle && !offset ? files.journeys?.() : null)
  ]);
  if (!Array.isArray(journals.value?.trips)) return { error: "游记暂时不可用，无法核对活动。", unavailable: true };
  const cities = directory.value?.cities || [];
  const matches = journals.value.trips.filter(t => !destination || journalMatches(t, destination, cities))
    .map(t => ({ t, hit: passageFor(t, needle, !!destination) })).filter(row => row.hit)
    .sort((a, b) => b.hit.score - a.hit.score);
  const items = matches.slice(offset, offset + 5).map(({ t, hit }) => {
    const body = t.body || "";
    const note = body.match(/^# 手记\s*\n([^\n]+)/m)?.[1];
    return { date: t.date, title: t.title, location: t.location, spots: t.spots,
      excerpt: t.excerpt, note, match: hit.match, passage: hit.passage, ref: citeJournal(t, sources) };
  });
  const legs = routes.value?.journeys ? journeyDates(routes.value.journeys, cities, destination, regionFor(destination), sources) : [];
  const warnings = [];
  if (routes.status === "rejected") warnings.push("交通记录暂时不可用。");
  if (directory.status === "rejected") warnings.push("城市目录暂时不可用。");
  return { items, legs, warnings, total: matches.length, next: offset + items.length < matches.length ? offset + items.length : null,
    revision: journals.value.revision, snapshotAt: journals.value.snapshotAt };
}

function describeTrips({ items, legs, next }) {
  // Leave open-ended searches and multi-page comparisons to the agent.
  if (!items.length || next !== null) return null;
  const lines = items.map(t => {
    const stops = Array.isArray(t.spots) ? t.spots.join("、") : t.spots;
    return [t.date + " · " + t.location + " [" + t.ref + "]",
      stops && "你在游记里记下了" + stops + "。", "「" + (t.note || t.excerpt || t.passage) + "」"].filter(Boolean).join("\n");
  });
  if (legs.length) lines.push("另有交通记录，单凭这些记录无法确认具体活动。\n" +
    legs.map(l => l.date + " · " + l.from + " → " + l.to + "（" + l.mode + "）[" + l.ref + "]").join("\n"));
  return lines.join("\n\n");
}

module.exports = { definition, activityQuestion, searchTrips, describeTrips };
