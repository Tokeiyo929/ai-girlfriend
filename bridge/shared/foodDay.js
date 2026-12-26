"use strict";

// MyFood records calendar days, including repeat visits and edits. Camera time is
// a separate local wall clock. Neither is proof that a meal was consumed.
const query = [
  "SELECT id, name, brand_name, jsonb_exists(modify_at::jsonb, $1::text) AS recorded,",
  "CASE WHEN left(image_metadata::jsonb->>'taken_at',10) IN ($1::text, $2::text)",
  "THEN left(image_metadata::jsonb->>'taken_at',19) END AS photo",
  "FROM public.foods WHERE jsonb_exists(modify_at::jsonb, $1::text)",
  "OR left(image_metadata::jsonb->>'taken_at',10) IN ($1::text, $2::text)",
  "ORDER BY photo NULLS LAST, id"
].join(" ");

const definition = { type: "function", function: {
  name: "food_day",
  description: "查 MyFood 某天所有食品和饮料，按拍照时间和记录日期取并集。回顾饮食优先调用。拍照、编辑或复购记录不能证明实际进食。",
  parameters: { type: "object", properties: { day: {
    type: "string", description: "今天、昨天、前天或 YYYY-MM-DD"
  } }, required: ["day"], additionalProperties: false }
} };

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

function foodQuestion(text) {
  const match = text.replace(/[\s，。？?！!]/g, "").match(
    /^(?:帮我(?:查一下|看看|回顾一下))?我?(今天|昨天|前天|\d{4}-\d{2}-\d{2})我?(?:都)?吃(?:了|过|的)?(?:些)?(?:什么|啥|哪些)(?:东西|食物|美食)?(?:了|呢|啊|来着)?$/
  );
  return match?.[1];
}

async function foodDay(sql, day, timeZone, now, sources) {
  const date = resolveDay(day, timeZone, now);
  if (!date) return { error: "日期无效" };
  if (!sql) return { error: "未连接 MyFood 数据库" };
  try {
    const rows = await sql.query(query, [date, date.replaceAll("-", ":")]);
    const items = rows.map(row => {
      const name = row.name || "未命名食品";
      const photo = row.photo?.slice(11, 16) || (row.photo ? "时间未知" : null);
      const text = [name, row.brand_name, row.photo && "拍摄于 " + row.photo,
        row.recorded && "MyFood 记录日期 " + date].filter(Boolean).join("\n");
      const ref = sources.push({ id: "foods:" + row.id, source: "myfood", category: "foods", text, ts: 0 });
      return { name, brand: row.brand_name, photo, recorded: row.recorded, ref };
    });
    return { date, items };
  } catch {
    return { error: "MyFood 查询失败，暂时无法核对这一天的记录。" };
  }
}

function describeDay({ date, items }) {
  if (!items.length) return date + " 的 MyFood 记录和照片里都没有找到匹配项，无法确认当天吃了什么。";
  const groups = new Map();
  for (const item of items) {
    const hour = Number(item.photo?.slice(0, 2));
    const label = !item.photo ? "仅有当天的新增或更新记录" : !Number.isFinite(hour) ? "当天照片" :
      hour < 6 ? "凌晨" : hour < 11 ? "上午" : hour < 14 ? "中午" : hour < 18 ? "下午" : "晚上";
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(item.name + " [" + item.ref + "]");
  }
  const photos = items.filter(item => item.photo).length;
  const lines = [date + "，MyFood 有 " + items.length + " 条相关记录，其中 " + photos + " 条有当天的照片。"];
  for (const [label, names] of groups) lines.push(label + "：" + names.join("、"));
  lines.push("时段按拍照时间划分。照片和更新记录不能确认你实际吃了哪些。");
  return lines.join("\n\n");
}

module.exports = { definition, foodQuestion, foodDay, describeDay };
