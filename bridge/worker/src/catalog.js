import { documentReaders } from "../../shared/datasets.js";
import { resolveDay } from "../../shared/day.js";
import { loadJournals } from "./journals.js";

const tables = ["journeys", "cities", "trips"];
const nonEmpty = s => typeof s === "string" && !!s.trim();
const endpoint = point => nonEmpty(point?.name) && Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 &&
  Number.isFinite(point.lng) && Math.abs(point.lng) <= 180;

export function catalogSource(env) {
  const paths = [env.JOURNEYS_URL, env.CITIES_URL].map(url =>
    /^https:\/\/raw\.githubusercontent\.com\/([\w.-]+\/[\w.-]+)\/main\/([\w.-]+\.json)$/.exec(url));
  if (!paths[0] || paths[0][1] !== paths[1]?.[1]) throw Error("Invalid catalog source");
  return { repo: paths[0][1], key: paths.map(p => p[0]).join("\n") };
}

// Publish transport, cities and journals together, pinned to one revision.
export async function synchronize(env, previous, request = fetch) {
  const { repo, key } = catalogSource(env);
  const response = await request("https://api.github.com/repos/" + repo + "/commits/main", {
    headers: { Accept: "application/vnd.github.sha", "User-Agent": "Zhixu" },
    redirect: "manual", signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw Error("Catalog revision unavailable");
  const revision = (await response.text()).trim();
  if (!/^[a-f0-9]{40}$/.test(revision)) throw Error("Invalid catalog revision");
  const current = previous?.key === key && previous.trips?.length ? previous : null;
  if (current?.revision === revision) return current;
  const pin = url => url.replace("/main/", "/" + revision + "/");
  const read = documentReaders({ JOURNEYS_URL: pin(env.JOURNEYS_URL), CITIES_URL: pin(env.CITIES_URL) }, request);
  const [{ journeys }, { cities }, trips] = await Promise.all([
    read.journeys(), read.cities(), loadJournals(repo, revision, current, request)
  ]);
  const ids = new Set(trips.map(t => t.id));
  if (!journeys.length || !cities.length ||
      !journeys.every(r => endpoint(r?.from) && endpoint(r.to) && nonEmpty(r.mode) &&
        /^\d{4}-\d\d-\d\d$/.test(r.date) && resolveDay(r.date)) ||
      !cities.every(r => nonEmpty(r?.name) && nonEmpty(r.country)) ||
      [...cities, ...journeys].some(r => r.trip != null && !ids.has(r.trip))) throw Error("Invalid travel catalog");
  return { key, revision, asOf: new Date().toISOString(), journeys, cities, trips };
}

export function catalogObject(env) {
  return env.CATALOG.get(env.CATALOG.idFromName(catalogSource(env).key));
}

// The read path has no GitHub client. Even if a sync overlaps an agent run,
// every tool in that run sees the same revision.
export function catalogReaders(env, seed) {
  const readers = documentReaders(env);
  const { key } = catalogSource(env);
  let pending;
  async function version() {
    const response = await catalogObject(env).fetch("https://catalog/current");
    if (!response.ok) throw Error("Catalog unavailable");
    const stored = await response.json();
    if (seed?.key === key && (stored?.key !== key || !stored.trips?.length || seed.asOf > stored.asOf)) return seed;
    if (stored?.key !== key || !stored.trips?.length) throw Error("No valid travel catalog");
    return stored;
  }
  for (const table of tables) readers[table] = async () => {
    pending ??= version();
    const data = await pending;
    return { [table]: data[table], revision: data.revision, snapshotAt: data.asOf };
  };
  return readers;
}

export class TravelCatalog {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.env = env;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/current" && request.method === "GET") {
      return Response.json((await this.storage.get("current")) ?? null);
    }
    if (path !== "/sync" || request.method !== "POST") return new Response(null, { status: 404 });
    const before = await this.storage.get("current");
    const next = await synchronize(this.env, before);
    if (next !== before) {
      await this.storage.transaction(async tx => {
        const active = await tx.get("current");
        if (active?.revision === before?.revision) await tx.put("current", next);
      });
    }
    return new Response(null, { status: 204 });
  }
}
