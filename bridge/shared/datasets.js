"use strict";

// 只有这里列出的业务字段可以读取。表名、列名来自固定列表，筛选值使用绑定参数。
const tables = {
  foods: ["myfood", "id name brand_name categories flavors preference worth_it modify_at comment"],
  quotes: ["myfood", "id text note created_at"],
  ingredients: ["myfood", "id name amount"],
  categories: ["myfood", "id name parentcategories"],
  music_tracks: ["myfood", "id title artist album bilibili_url"],
  contacts: ["contactapp", "id name description tags",
    "SELECT p.id, p.name, p.description, c.tags FROM contacts c JOIN people p ON p.id=c.id"],
  friends: ["friendsapp", "id name description resume",
    "SELECT p.id, p.name, p.description, f.resume FROM friends f JOIN people p ON p.id=f.id"],
  outfits: ["outfitscorer", "id created_at top_name bottom_name score grade comment top_like bottom_like"],
  garments: ["outfitscorer", "id created_at color_name like_level location note category name"],
  outfit_garments: ["outfitscorer", "outfit_id garment_id slot"],
  outfit_inspirations: ["outfitscorer", "id created_at note"],
  resume: ["resume", "id kind title subtitle detail start_date end_date"],
  track_points: ["track", "recorded_at lat lng"]
};

const documents = {
  posts: ["blog", "id title date category project excerpt"],
  journeys: ["travelarticles", "mode date from to no trip"],
  cities: ["travelarticles", "name country trip"],
  trips: ["travelarticles", "id title location spots date"]
};

// 地址只从服务配置读取，不接受模型提供的 URL。
function documentReaders(env, request = fetch) {
  const readers = {};
  for (const table of Object.keys(documents)) {
    const url = env[table.toUpperCase() + "_URL"];
    if (!url) continue;
    readers[table] = async () => {
      const source = new URL(url);
      if (source.protocol !== "https:") throw Error("需要 HTTPS");
      async function read(address, headers) {
        const response = await request(address, { headers, redirect: "error", signal: AbortSignal.timeout(8000) });
        if (!response.ok) throw Error("读取失败");
        const data = await response.json();
        if (!Array.isArray(data?.[table])) throw Error("文件格式错误");
        return data;
      }
      try { return await read(url); }
      catch (error) {
        // Same public file and branch, through GitHub's Contents API.
        const path = source.pathname.match(/^\/([\w.-]+\/[\w.-]+)\/main\/([\w.-]+\.json)$/);
        if (source.origin !== "https://raw.githubusercontent.com" || !path || source.search) throw error;
        return read("https://api.github.com/repos/" + path[1] + "/contents/" + path[2] + "?ref=main",
          { Accept: "application/vnd.github.raw+json", "User-Agent": "Zhixu" });
      }
    };
  }
  return readers;
}

async function queryDocument(load, args, fields, size) {
  const { table, field, contains, by, offset = 0 } = args;
  const data = (await load())[table];
  if (!Array.isArray(data)) throw Error("文件格式错误");
  const needle = contains?.toLowerCase();
  const hits = data.filter(row => !needle || (field ? [field] : fields).some(k =>
    JSON.stringify(row[k] ?? "").toLowerCase().includes(needle)));
  if (by) {
    const counts = new Map();
    for (const row of hits) {
      const label = JSON.stringify(row[by] ?? null);
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    return Array.from(counts, ([key, n]) => ({ label: JSON.parse(key), n }))
      .sort((a, b) => b.n - a.n).slice(offset, offset + size + 1);
  }
  return hits.slice(offset, offset + size + 1).map(row => ({
    ...Object.fromEntries(fields.map(k => [k, row[k] ?? null])), match_count: hits.length
  }));
}

function datasets(sql, excluded, scope, trace, references = [], files = {}) {
  const catalog = Object.entries(tables).filter(([, [source]]) => sql && !excluded.includes(source))
    .map(([table, [source, columns]]) => ({ table, source, columns }));
  for (const [table, [source, columns]] of Object.entries(documents)) {
    if (files[table] && !excluded.includes(source)) catalog.push({ table, source, columns });
  }
  const names = catalog.map(d => d.table);
  const properties = {
    table: { type: "string", enum: names },
    field: { type: "string", description: "目录列名，省略时在该表所有允许读取的列中搜索" },
    contains: { type: "string", description: "该列包含的文字，如食物名、朋友名、YYYY-MM" },
    offset: { type: "integer", minimum: 0, description: "翻页起点，默认 0" }
  };
  const definitions = names.length ? [
    ["query_source", "直接查原始业务表，返回匹配总数和原始字段。每页 5 条，长字段可用 textOffset 继续读。", {
      textOffset: { type: "integer", minimum: 0, description: "长字段字符偏移，默认 0" }
    }, ["table"]],
    ["group_source", "按原始业务表某列统计完整匹配集，例如按歌手统计收藏。", {
      by: { type: "string", description: "需要统计的列名" }
    }, ["table", "by"]]
  ].map(([name, description, extra, required]) => ({ type: "function", function: {
    name, description, parameters: { type: "object", required, additionalProperties: false,
      properties: { ...properties, ...extra } }
  } })) : [];

  async function execute(name, raw) {
    let args;
    try { args = JSON.parse(raw); } catch { return { error: "参数需为 JSON 对象" }; }
    const spec = definitions.find(d => d.function.name === name)?.function.parameters;
    if (!spec || !names.includes(args?.table) ||
        Object.keys(args).some(k => !Object.hasOwn(spec.properties, k))) return { error: "表或参数无效" };
    const { table, by, field, contains, offset = 0, textOffset = 0 } = args;
    const [source, columns, join] = tables[table] ?? documents[table];
    const fields = columns.split(" ");
    const grouped = name === "group_source";
    const filter = field !== undefined || contains !== undefined;
    if ((grouped && !fields.includes(by)) ||
        (filter && ((field !== undefined && !fields.includes(field)) || typeof contains !== "string" || !contains.trim() || contains.length > 100)) ||
        ![offset, textOffset].every(n => Number.isSafeInteger(n) && n >= 0 && n <= 10000000)) {
      return { error: "请检查列名、筛选条件和分页参数" };
    }
    const params = [];
    const from = join ? "(" + join + ") AS business" : table;
    const where = filter ? " WHERE " + (field ? [field] : fields).map(column => {
      const value = params.push("%" + contains.replace(/[!%_]/g, "!$&") + "%");
      return "lower(CAST(" + column + " AS TEXT)) LIKE lower($" + value + ") ESCAPE '!'";
    }).join(" OR ") : "";
    const order = table === "track_points" ? "recorded_at DESC, lat, lng" :
      table === "outfit_garments" ? "outfit_id, garment_id, slot" : "id DESC";
    const size = grouped ? 30 : 5;
    const query = (grouped ?
      "SELECT " + by + " AS label, count(*) AS n FROM " + from + where + " GROUP BY " + by + " ORDER BY n DESC, " + by :
      "SELECT " + fields.join(", ") + ", count(*) OVER () AS match_count FROM " + from + where + " ORDER BY " + order) +
      " LIMIT " + (size + 1) + " OFFSET $" + params.push(offset);
    const title = [grouped ? "原表统计" : "查原表", table, filter && (field || "任意字段") + " 包含 " + contains,
      grouped && by, offset && "起点 " + offset].filter(Boolean).join(" · ");
    try {
      const rows = Object.hasOwn(documents, table) ?
        await queryDocument(files[table], args, fields, size) : await sql.query(query, params);
      const total = grouped ? undefined : rows.length ? Number(rows[0].match_count) : offset ? undefined : 0;
      let nextText = null;
      const items = rows.slice(0, size).map((row, i) => {
        const result = {};
        for (const [k, value] of Object.entries(row)) {
          if (k === "match_count") continue;
          const text = typeof value === "string" ? value : JSON.stringify(value);
          if (text.length > 500) {
            result[k] = text.slice(textOffset, textOffset + 500);
            if (text.length > textOffset + 500) nextText = textOffset + 500;
          } else result[k] = value;
        }
        if (!grouped) {
          const { match_count, ...original } = row;
          const id = table + ":" + (row.id ?? (offset + i));
          const time = Date.parse(row.recorded_at ?? row.created_at ?? row.start_date ?? row.date);
          result.ref = references.push({ id, source, category: table,
            text: JSON.stringify(original, null, 2), ts: Number.isFinite(time) ? time : 0 });
        }
        return result;
      });
      if (!scope.includes(source)) scope.push(source);
      trace.push(title + (total == null ? "" : " · 共 " + total + " 条") +
        " · 本页 " + items.length + (grouped ? " 组" : " 条") +
        (rows.length > size ? "（还有下一页）" : ""));
      return { table, total, items, next: rows.length > size ? offset + size : null, nextText };
    } catch {
      trace.push(title + " · 原表不可用");
      return { error: "原表未接入或查询失败，请告知用户，不能视为零条。", unavailable: true };
    }
  }

  return { catalog, definitions, execute };
}

async function library(sql, query, model, files) {
  const records = [];
  const live = datasets(sql, [], [], [], records, files);
  if (query === null) {
    // 登录只返回目录。只读查询延迟到浏览或调用工具时执行。
    return { status: 200, data: { model, tables: live.catalog.map(({ table, source }) => ({ table, source })) } };
  }
  const result = await live.execute("query_source", JSON.stringify(query));
  if (result.error) return { status: result.unavailable ? 503 : 400, data: { error: result.error } };
  return { status: 200, data: { records, next: result.next, total: result.total } };
}

module.exports = { datasets, library, documentReaders };
