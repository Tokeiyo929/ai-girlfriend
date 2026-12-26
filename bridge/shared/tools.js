"use strict";

// 本机笔记、待办与历史只在本次请求中检索。
function localRecords(local, timeZone) {
  const format = new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit"
  });
  const records = local.map(record => ({
    record, day: format.format(record.ts), text: record.text.toLowerCase(),
    kind: record.isMemory ? "memory" : record.category
  }));
  return records.sort((a, b) => b.record.ts - a.record.ts || a.record.id.localeCompare(b.record.id));
}

const string = description => ({ type: "string", description, minLength: 1, maxLength: 80 });
const filters = {
  source: string("本机来源 local 或 tasks"),
  kind: string("本机类型 note、memory、task"),
  category: string("本机分类 note 或 task"),
  contains: string("正文包含的连续短词，不区分大小写，匹配不到时换词或去掉此条件"),
  from: string("起始记录日期 YYYY-MM-DD，含当天"),
  until: string("结束记录日期 YYYY-MM-DD，不含当天")
};
const offset = { type: "integer", minimum: 0, description: "从 0 起，下一页用返回的 next" };
const terms = { type: "array", items: string("词语"), minItems: 1, maxItems: 12 };
const registry = {
  search_history: ["回忆过去的问答，可按关键词和日期查询。历史回答不是个人事实，需要查原始资料核实。", {
    contains: filters.contains, from: filters.from, until: filters.until, offset
  }],
  search_records: ["仅查本机笔记、偏好和待办。每页 10 条，返回完整命中数和引用编号。", {
    ...filters, offset, order: { type: "string", enum: ["newest", "oldest"] }
  }],
  read_record: ["按搜索结果的 ref 阅读完整记录，长文可分段。", {
    ref: { type: "integer", minimum: 1 }, offset
  }, ["ref"]],
  group_counts: ["仅统计本机笔记、偏好和待办，按来源、类型、分类或日/月/年分组，不受检索页数影响。", {
    ...filters, by: { type: "string", enum: ["source", "kind", "category", "day", "month", "year"] }, offset
  }, ["by"]],
  compare_terms: ["统计本机笔记和待办中多个词的出现记录数。允许重叠。", {
    ...filters, terms
  }, ["terms"]],
  around_date: ["围绕某天，查前后几天的本机笔记和待办。先查到某件事的日期，再用此工具串起线索。", {
    source: filters.source, date: string("中心日期 YYYY-MM-DD"),
    days: { type: "integer", minimum: 0, maximum: 31 }, offset
  }, ["date", "days"]]
};
const definitions = Object.entries(registry).map(([name, [description, properties, required = []]]) => ({
  type: "function", function: { name, description, parameters: {
    type: "object", properties, required, additionalProperties: false
  } }
}));

function valid(value, schema) {
  if (schema.enum) return schema.enum.includes(value);
  if (schema.type === "integer") return Number.isSafeInteger(value) &&
    value >= schema.minimum && value <= (schema.maximum ?? 10000000);
  if (schema.type === "array") return Array.isArray(value) && value.length >= schema.minItems &&
    value.length <= schema.maxItems && value.every(v => valid(v, schema.items));
  return typeof value === "string" && value.trim().length > 0 && value.length <= schema.maxLength;
}

function dayNumber(value) {
  const ms = Date.parse(value + "T00:00:00Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value) throw Error("日期无效");
  return ms / 86400000;
}

function groups(rows, key) {
  const counts = new Map();
  for (const row of rows) {
    const k = key(row);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  return Array.from(counts, ([name, count]) => ({ name, count }));
}

function createTools(records) {
  const sources = [], trace = [];
  const catalog = groups(records, r => r.record.source + "/" + r.kind);
  function cite(row) {
    const index = sources.indexOf(row.record);
    return index < 0 ? sources.push(row.record) : index + 1;
  }
  const memories = records.filter(r => r.kind === "memory" && r.record.source === "local")
    .slice(0, 3).map(r => ({ ref: cite(r), text: r.record.text.slice(0, 500) }));

  function run(name, args) {
    if (!Object.hasOwn(registry, name)) throw Error("工具不存在");
    const [, properties, required = []] = registry[name];
    if (!args || Array.isArray(args) || typeof args !== "object" ||
        !required.every(k => Object.hasOwn(args, k)) ||
        !Object.entries(args).every(([k, v]) => Object.hasOwn(properties, k) && valid(v, properties[k]))) {
      throw Error("工具参数无效");
    }
    const start = args.offset || 0;
    if (name === "read_record") {
      const row = sources[args.ref - 1];
      if (!row) throw Error("引用不存在");
      return { ref: args.ref, text: row.text.slice(start, start + 2400),
        next: row.text.length > start + 2400 ? start + 2400 : null };
    }
    if (args.from) dayNumber(args.from);
    if (args.until) dayNumber(args.until);
    if (args.from && args.until && args.from >= args.until) throw Error("日期范围无效");
    const center = args.date && dayNumber(args.date);
    const word = args.contains?.toLowerCase();
    const hits = records.filter(r =>
      (name === "search_history" ? r.record.source === "history" : r.record.source !== "history") &&
      (!args.source || args.source === r.record.source) &&
      (!args.kind || args.kind === r.kind) &&
      (!args.category || args.category === r.record.category) &&
      (!word || r.text.includes(word)) &&
      (!args.from || r.day >= args.from) && (!args.until || r.day < args.until) &&
      (!args.date || Math.abs(dayNumber(r.day) - center) <= args.days));
    const total = hits.length;
    const page = (list, n) => ({ total, items: list.slice(start, start + n),
      next: list.length > start + n ? start + n : null });
    if (name === "group_counts") {
      const size = { day: 10, month: 7, year: 4 }[args.by];
      return page(groups(hits, r => size ? r.day.slice(0, size) :
        args.by === "kind" ? r.kind : r.record[args.by]), 48);
    }
    if (name === "compare_terms") {
      return { total, counts: args.terms.map(term => {
        const token = term.toLowerCase();
        return { term, count: hits.filter(r => r.text.includes(token)).length };
      }) };
    }
    if (args.order === "oldest") hits.reverse();
    const result = page(hits, 10);
    result.items = result.items.map(r => {
      const pos = word ? Math.max(0, r.text.indexOf(word) - 100) : 0;
      return { ref: cite(r), source: r.record.source, kind: r.kind, day: r.day,
        text: r.record.text.slice(pos, pos + 320), partial: r.record.text.length > 320 };
    });
    return result;
  }

  function execute(name, raw) {
    try {
      const args = JSON.parse(raw);
      const result = run(name, args);
      const labels = { search_history: "查历史问答", search_records: "搜索", read_record: "阅读原文", group_counts: "分组统计",
        compare_terms: "比较关键词", around_date: "查时间线" };
      const details = result.counts || (name === "group_counts" ? result.items : []);
      const summary = details.map(item => (item.term || item.name) + " " + item.count).join("、");
      const fields = { source: "来源", kind: "类型", category: "分类", contains: "含",
        from: "从", until: "早于", order: "排序", offset: "起点", by: "分组", terms: "词语",
        date: "日期", days: "前后天数", ref: "引用" };
      const conditions = Object.entries(args).map(([k,v]) => fields[k] + " " + v).join(" · ");
      trace.push([labels[name], conditions, result.total == null ? "" : "命中 " + result.total + " 条",
        summary].filter(Boolean).join(" · "));
      return result;
    } catch {
      return { error: "工具或参数无效，请检查名称、日期范围、分页和必填项后重试。" };
    }
  }
  return { catalog, memories, sources, trace, execute };
}

module.exports = { localRecords, createTools, definitions };
