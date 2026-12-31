"use strict";

const { createTools, definitions } = require("./tools");
const { datasets } = require("./datasets");
const food = require("./foodDay");
const track = require("./trackDay");
const travel = require("./travelDates");
const journal = require("./travelJournal");
const birthday = require("./birthdays");

// A request owns its tools, evidence, permissions and memoized reads. A tool
// has one implementation whether it was selected locally or by the model.
function createToolSession({ body, rows, sql, files, clock, signal }) {
  const { timeZone, excluded, messages } = body;
  const scope = [], sources = [], trace = [], registry = new Map(), reads = new Map();
  const allow = source => !excluded.includes(source);
  const include = source => { if (!scope.includes(source)) scope.push(source); };
  const live = datasets(sql, excluded, scope, trace, sources, files);
  let used = 0;
  function register(tool) {
    const name = tool.definition.function.name;
    if (registry.has(name)) throw Error("Duplicate tool " + name);
    registry.set(name, tool);
  }

  if (["contactapp", "friendsapp", "local"].some(allow)) register({
    definition: birthday.definition, label: "生日",
    match: () => birthday.birthdayQuestion(messages), argument: "period",
    async run(args) {
      const result = await birthday.birthdays({ sql, rows, allow, timeZone, clock }, args, sources);
      if (!result.error) {
        result.scope.forEach(include);
        trace.push(...result.trace, ...result.warnings);
      }
      return result;
    },
    answer: birthday.describe,
    // Send the same local date window to the on-device Contacts reader.
    metadata: ({ from, through, today, items, dated, warnings }) => ({
      birthdays: { from, through, today, items, dated, warnings }
    })
  });

  const access = {
    files: (files?.journeys || files?.trips) && allow("travelarticles") ? files : null,
    sql: allow("track") ? sql : null, timeZone
  };
  if (access.files || access.sql) register({
    definition: travel.definition, label: "行程",
    match: () => travel.destinationQuestion(messages),
    argument: "destination",
    async run({ destination }) {
      const result = await travel.travelDates(access, destination, sources);
      if (!result.error) {
        result.scope.forEach(include);
        trace.push(...result.trace, ...result.warnings);
      }
      return result;
    },
    answer: result => result.items.length || result.visits.length || result.journals.length ? travel.describeDates(result) : null
  });
  if (access.files?.trips) register({
    definition: journal.definition, label: "游记",
    match: () => journal.activityQuestion(messages), argument: "destination",
    async run(args) {
      const result = await journal.searchTrips(access.files, args, sources);
      if (!result.error) {
        include("travelarticles");
        trace.push(["检索游记", args.destination, args.contains, result.total + " 篇"].filter(Boolean).join(" · "));
        if (result.legs.length) trace.push("相关交通 · " + result.legs.length + " 条");
        if (result.snapshotAt) trace.push("游记版本 " + result.revision.slice(0, 8) + " · 同步于 " + result.snapshotAt.slice(0, 10));
        trace.push(...result.warnings);
      }
      return result;
    },
    answer: journal.describeTrips
  });

  function dayTool(source, label, service, match, lookup, summarize) {
    register({
      definition: service.definition, label, match, argument: "day",
      enabled: !!sql && allow(source),
      async run({ day }) {
        if (!allow(source)) return { error: label + "检索已关闭。" };
        const result = await lookup(sql, day, timeZone, clock, sources);
        if (!result.error) {
          include(source);
          trace.push(label + " · " + result.date + " · " + summarize(result));
        }
        return result;
      },
      answer: service.describeDay
    });
  }
  dayTool("track", "足迹", track, () => track.trackQuestion(messages), track.trackDay,
    r => r.total + " 个定位点，可用 " + r.usable + " 个");
  dayTool("myfood", "MyFood", food, () => food.foodQuestion(messages.at(-1).content), food.foodDay,
    r => "记录和照片去重后 " + r.items.length + " 条");

  // Local memories are attached only when a model turn needs them.
  function modelContext() {
    const local = createTools(rows, sources, trace);
    rows.forEach(r => include(r.record.source));
    let reference;
    if (body.reference) {
      const { id, category, source, text, ts } = body.reference;
      include(source);
      const ref = sources.push({ id, category, source, text, ts });
      reference = { ref, source, category, text: text.slice(0, 1200), partial: text.length > 1200 };
    }
    for (const [provider, specs] of [[local, definitions], [live, live.definitions]]) {
      for (const definition of specs) {
        register({ definition, run: args => provider.execute(definition.function.name, JSON.stringify(args)) });
      }
    }
    return {
      local, catalog: live.catalog, reference, scope,
      functions: [...registry.values()].filter(t => t.enabled !== false).map(t => t.definition)
    };
  }

  async function execute(tool, args) {
    signal.throwIfAborted();
    const { name, parameters } = tool.definition.function;
    if (!args || typeof args !== "object" || Array.isArray(args) ||
        Object.keys(args).some(k => !Object.hasOwn(parameters.properties, k)) ||
        parameters.required.some(k => !Object.hasOwn(args, k))) return { error: "工具参数无效" };
    const key = name + JSON.stringify(args, Object.keys(args).sort());
    if (reads.has(key)) return reads.get(key);
    const start = sources.length, before = trace.length;
    used++;
    let result;
    try { result = await tool.run(args); }
    catch { result = { error: "查询未完成，不能视为没有记录。", unavailable: true }; }
    signal.throwIfAborted();
    if (result.error) {
      sources.length = start;
      if (trace.length === before) trace.push(result.error);
    } else {
      reads.set(key, result);
    }
    return result;
  }

  async function invoke(name, raw) {
    const tool = registry.get(name);
    if (!tool || tool.enabled === false) return { error: "工具不存在或未授权" };
    let args;
    try { args = JSON.parse(raw); } catch { return { error: "参数需为 JSON 对象" }; }
    return execute(tool, args);
  }

  function finish(content, provider, summary) {
    return { content, scope, sources, trace: [summary, ...trace], provider, toolCount: used };
  }

  async function direct() {
    for (const tool of registry.values()) {
      const value = tool.match?.();
      if (!value) continue;
      const result = await execute(tool, { [tool.argument]: value });
      const content = result.error || tool.answer(result);
      if (content) return { ...finish(content, tool.definition.function.name, tool.label + " · 直接查询"),
        ...(!result.error && tool.metadata?.(result)) };
    }
    return null;
  }
  return { direct, modelContext, invoke, finish };
}

module.exports = { createToolSession };
