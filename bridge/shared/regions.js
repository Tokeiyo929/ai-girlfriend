"use strict";

const regions = require("./regions.json");
const airports = require("./airports.json");
const aliases = new Map(Object.entries({
  中国: "中华人民共和国", 台湾: "中华民国", 韩国: "大韩民国", 朝鲜: "朝鲜民主主义人民共和国",
  阿联酋: "阿拉伯联合酋长国", 印尼: "印度尼西亚", 蒙古: "蒙古国", 沙特: "沙特阿拉伯"
}));

function regionFor(name) {
  const key = aliases.get(name) || name;
  return Object.hasOwn(regions, key) ? { ...regions[key], airports: airports[key] || [] } : null;
}

function insideRing(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    const xi = ring[i], yi = ring[i + 1], xj = ring[j], yj = ring[j + 1];
    if ((yi > y) !== (yj > y) && x < xi + (xj - xi) * (y - yi) / (yj - yi)) inside = !inside;
  }
  return inside;
}

function endpointMatcher(region) {
  if (!region) return () => false;
  const [west, south, east, north] = region.bounds;
  let polygons;
  return point => {
    const x = point?.lng, y = point?.lat;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < west || x > east || y < south || y > north) return false;
    polygons ??= region.shapes.map(shape => shape.map(ring => ring.split(",").map(Number)));
    return polygons.some(([outer, ...holes]) => insideRing(outer, x, y) &&
      !holes.some(hole => insideRing(hole, x, y)));
  };
}

// Native PostgreSQL geometry, no extensions or schema changes. Filter on
// the full polygon (including islands and holes) before counting each day.
const query = [
  "WITH boundaries AS MATERIALIZED (",
  "SELECT (shape->>0)::polygon AS outline,",
  "ARRAY(SELECT ring::polygon FROM jsonb_array_elements_text(shape - 0) AS ring) AS holes",
  "FROM jsonb_array_elements($1::jsonb) AS shape),",
  "airports AS MATERIALIZED (SELECT a->>0 AS code, (a->>1)::float8 AS x, (a->>2)::float8 AS y",
  "FROM jsonb_array_elements($7::jsonb) AS a),",
  "fixes AS (SELECT to_char(recorded_at AT TIME ZONE $2::text, 'YYYY-MM-DD') AS day,",
  "CASE WHEN EXISTS (SELECT 1 FROM boundaries WHERE point(lng,lat) <@ box(outline)",
  "AND point(lng,lat) <@ outline AND NOT (point(lng,lat) <@ ANY(holes))) THEN ''",
  "ELSE (SELECT code FROM airports WHERE abs(lat-y) < 0.023",
  "AND point((lng-x)*cos(radians(y)), lat-y) <-> point(0,0) <= 2.5/111.195",
  "ORDER BY point((lng-x)*cos(radians(y)), lat-y) <-> point(0,0) LIMIT 1) END AS airport",
  "FROM public.track_points WHERE lng BETWEEN $3 AND $5 AND lat BETWEEN $4 AND $6",
  "AND (accuracy IS NULL OR accuracy BETWEEN 0 AND 150))",
  "SELECT day, airport, count(*)::int AS points FROM fixes WHERE airport IS NOT NULL",
  "GROUP BY day, airport ORDER BY day, airport"
].join(" ");

async function visitDates(sql, region, phoneZone) {
  const zone = region.zone || phoneZone;
  const [w, s, e, n] = region.bounds;
  const rows = await sql.query(query, [JSON.stringify(region.shapes), zone, w - 0.06, s - 0.03,
    e + 0.06, n + 0.03, JSON.stringify(region.airports)]);
  return { zone, rows };
}

// A generalized coastline can cut across a terminal. Only supplement a day
// with repeated nearby fixes and independent evidence of a flight that day.
function groupVisits(rows, flightDays) {
  const visits = [];
  for (const row of rows) {
    if (row.airport && (row.points < 3 || !flightDays.has(row.day))) continue;
    const last = visits.at(-1);
    if (!last || Date.parse(row.day) - Date.parse(last.end) > 86400000) {
      visits.push({ start: row.day, points: 0, airports: [] });
    }
    const visit = visits.at(-1);
    visit.end = row.day;
    visit.points += Number(row.points);
    if (row.airport && !visit.airports.includes(row.airport)) visit.airports.push(row.airport);
  }
  return visits;
}

module.exports = { regionFor, endpointMatcher, visitDates, groupVisits };
