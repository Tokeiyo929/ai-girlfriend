"use strict";

const { resolveDay } = require("./day");

const periods = ["今天", "明天", "后天", "本周", "下周", "本月", "下月", "未来7天", "未来30天", "未来90天", "过去7天"];
const definition = { type: "function", function: {
  name: "birthdays",
  description: "按手机当地日期查询联系人、朋友和随手记中明确记录的生日。最近默认从今天起30天。区分资料不全、查询失败与范围内无匹配。手机通讯录由客户端在直接查询时单独核对。",
  parameters: { type: "object", properties: {
    period: { type: "string", enum: periods, description: "查询范围，未来天数包含今天，周一为每周首日" }
  }, required: [], additionalProperties: false }
} };

function birthdayQuestion(messages) {
  const q = messages.at(-1).content.normalize("NFKC").replace(/[\s,。?!！]/g, "")
    .replace(/^(?:请)?(?:帮我)?(?:查一下|看看|查查|告诉我)?/, "")
    .replace(/(?:最近|接下来|未来|近)(?:一周|七天|7天)/, "未来7天")
    .replace(/(?:最近|接下来|未来|近)(?:三个月|九十天|90天)/, "未来90天")
    .replace(/(?:最近|近期|接下来|未来|近)(?:一个月|三十天|30天)?(?!\d)/, "未来30天")
    .replace("这周", "本周").replace("这个月", "本月").replace("下个月", "下月");
  const period = periods.find(p => q.includes(p));
  const rest = (period ? q.replace(period, "") : q).replace(/(?:呢|吗|啊|么|来着)$/, "");
  if (period && /^(?:那|那么)?$/.test(rest) && messages.length >= 3 &&
      birthdayQuestion(messages.slice(0, -2))) return period;
  if (/^(?:那)?(?:有|有没有|都有)?(?:谁|哪些人|人|朋友|哪些朋友|哪些联系人|哪几位)?(?:的)?(?:快要|马上|即将|要|快)?(?:到|过|是)?生日(?:的)?(?:人|朋友|快到了|到了|了|有谁|都有谁|有哪些人)?$/.test(rest)) {
    return period || "未来30天";
  }
}

// Perform arithmetic on calendar dates, never elapsed hours in a local zone.
function windowFor(period, timeZone, clock) {
  const today = resolveDay("今天", timeZone, clock);
  const base = new Date(today + "T00:00:00Z");
  const shift = days => new Date(+base + days * 86400000).toISOString().slice(0, 10);
  let start = 0, length = 1;
  if (period === "本周" || period === "下周") {
    start = -((base.getUTCDay() + 6) % 7) + (period === "下周" ? 7 : 0);
    length = 7;
  } else if (period === "本月" || period === "下月") {
    const month = base.getUTCMonth() + (period === "下月" ? 1 : 0);
    start = (Date.UTC(base.getUTCFullYear(), month, 1) - base) / 86400000;
    length = new Date(Date.UTC(base.getUTCFullYear(), month + 1, 0)).getUTCDate();
  } else if (period.endsWith("天") && /\d/.test(period)) {
    length = Number(period.match(/\d+/)[0]);
    if (period.startsWith("过去")) start = -length;
  } else start = ["今天", "明天", "后天"].indexOf(period);
  return { today, from: shift(start), through: shift(start + length - 1) };
}

// The birth_year column alone never identifies a calendar day. Restrict
// extraction to explicit birthday statements, not event dates or chat history.
const datePart = "(?:(\\d{4})[年./-])?(\\d{1,2})[月./-](\\d{1,2})(?:日|号)?";
const person = "([\\p{L}·]{1,24}?)";
const after = new RegExp("^" + person + "(?:的)?(?:生日|出生日期|出生于|生于)(?:是|在|:|为)?" + datePart + "$", "u");
const before = new RegExp("^" + datePart + "(?:是)?" + person + "(?:的)?(?:生日|过生日|出生)$", "u");
const profile = new RegExp("^(?:生日|出生日期|出生于|生于)(?:是|在|:|为)?" + datePart + "$");

function facts(text, owner) {
  const list = [];
  for (let line of (text || "").normalize("NFKC").split(/[\n,;。；]/)) {
    line = line.trim().replace(/\s+/g, "");
    if (!line || /农历|阴历|闰月|不是|可能|好像|大概/.test(line)) continue;
    let name, year, month, day;
    const first = after.exec(line), last = before.exec(line), field = owner && profile.exec(line);
    if (field) {
      [, year, month, day] = field;
      name = owner;
    }
    else if (first) [, name, year, month, day] = first;
    else if (last) [, year, month, day, name] = last;
    if (!name || (owner && name !== owner)) continue;
    const suffix = month.padStart(2, "0") + "-" + day.padStart(2, "0");
    if (resolveDay((year || "2000") + "-" + suffix)) list.push({ name, suffix, year });
  }
  return list;
}

// No phone numbers, avatars or raw profiles are passed to the model.
const queries = {
  contactapp: "SELECT p.id, p.name, p.description, p.notes, c.birth_year FROM public.contacts c " +
    "JOIN public.people p ON p.id=c.id WHERE c.is_deceased IS NOT TRUE AND c.is_self IS NOT TRUE",
  friendsapp: "SELECT p.id, p.name, p.description, p.notes, f.resume FROM public.friends f JOIN public.people p ON p.id=f.id"
};

async function birthdays({ sql, rows, allow, timeZone, clock }, { period = "未来30天" }, sources) {
  if (!periods.includes(period)) return { error: "生日查询范围无效" };
  const range = windowFor(period, timeZone, clock);
  const scope = [], trace = [], warnings = [], items = [], seen = new Set();
  let dated = 0, yearOnly = 0;
  function collect(values, source, id) {
    for (const { name, suffix, year } of values) {
      const key = name + "\n" + suffix;
      if (seen.has(key)) continue;
      seen.add(key);
      dated++;
      let date = range.from.slice(0, 4) + "-" + suffix;
      if (date < range.from) date = (Number(range.from.slice(0, 4)) + 1) + "-" + suffix;
      if (date > range.through || !resolveDay(date) || (year && date.slice(0, 4) < year)) continue;
      const ref = sources.push({ id: "birthday:" + source + ":" + id + ":" + suffix, source,
        category: "birthday", text: name + " · 生日 " + suffix, ts: 0 });
      items.push({ name, date, ref });
    }
  }
  for (const [source, query] of Object.entries(queries)) {
    if (!allow(source)) continue;
    const label = source === "contactapp" ? "联系人" : "朋友";
    if (!sql) { warnings.push(label + "数据库未连接。"); continue; }
    try {
      const people = await sql.query(query, []);
      scope.push(source);
      trace.push(label + " · 核对 " + people.length + " 条资料");
      for (const p of people) {
        const values = facts([p.description, p.notes, p.resume].join("\n"), p.name);
        if (!values.length && p.birth_year) yearOnly++;
        collect(values, source, p.id);
      }
    } catch { warnings.push(label + "资料读取失败。"); }
  }
  if (allow("local")) {
    scope.push("local");
    const notes = rows.filter(r => r.record.source === "local");
    for (const { record } of notes) collect(facts(record.text), "local", record.id);
    trace.push("随手记 · 核对 " + notes.length + " 条");
  }
  items.sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name, "zh"));
  trace.push("有生日月日 " + dated + " 条 · 仅有出生年份 " + yearOnly + " 条");
  return { ...range, period, dated, yearOnly, items, scope, trace, warnings };
}

function describe({ from, through, today, dated, items, warnings }) {
  const range = from === through ? from : from + " 至 " + through;
  const lines = items.map(i => (i.date === today ? "今天" : i.date) + " · " + i.name + " [" + i.ref + "]");
  if (!lines.length) lines.push(dated ? "已记录的生日中，这段时间没有匹配项。" :
    "可查资料里缺少生日月日，无法确认谁过生日。可以说「记住小林的生日是3月8日」。");
  return [range, ...lines, ...warnings].join("\n");
}

module.exports = { definition, birthdayQuestion, birthdays, describe };
