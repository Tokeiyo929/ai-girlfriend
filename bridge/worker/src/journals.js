import { resolveDay } from "../../shared/day.js";

// The travel repository uses one flat front matter block per trip. Keep
// captions and paragraphs searchable, without downloading linked media.
export function parseJournal(id, markdown) {
  const match = /^---\n([\s\S]+?)\n---\n([\s\S]*)$/.exec(markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"));
  if (!match) throw Error("Missing journal metadata");
  const fields = new Map();
  for (const line of match[1].split("\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) fields.set(line.slice(0, colon).trim(), line.slice(colon + 1).trim());
  }
  const title = fields.get("title"), location = fields.get("location"), date = fields.get("date");
  const spots = (fields.get("spots") || "").split(/[,，]/).map(s => s.trim()).filter(Boolean);
  const excerpt = fields.get("excerpt") || "";
  const body = match[2].replace(/!\[([^\]\n]*)\]\([^\n)]*\)/g, "$1").trim();
  if (!title || !location || !/^\d{4}-\d\d-\d\d$/.test(date) || !resolveDay(date) || !body) {
    throw Error("Invalid trip" + id + ".md");
  }
  return { id, title, location, date, spots, excerpt, body };
}

// Discover all published journals, including those without a city or flight
// link. Only root-level tripN.md blobs can be fetched. The model supplies no URL.
export async function loadJournals(repo, revision, previous, request) {
  const api = "https://api.github.com/repos/" + repo;
  async function get(url, accept) {
    const response = await request(url, { headers: { "User-Agent": "Zhixu", Accept: accept },
      redirect: "manual", signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw Error("Journal download failed");
    return response;
  }
  const listing = await (await get(api + "/git/trees/" + revision, "application/vnd.github+json")).json();
  if (listing.truncated || !Array.isArray(listing.tree)) throw Error("Incomplete journal directory");
  const entries = listing.tree.filter(e => e.type === "blob" && /^trip[1-9]\d*\.md$/.test(e.path));
  if (!entries.length) throw Error("Missing journals");
  const existing = new Map(previous?.trips?.map(t => [t.id, t]));
  const trips = [];
  async function read({ path, sha }) {
    const id = Number(path.slice(4, -3));
    if (!Number.isSafeInteger(id) || !/^[a-f0-9]{40}$/.test(sha)) throw Error("Invalid journal entry");
    if (existing.get(id)?.blob === sha) return existing.get(id);
    const raw = "https://raw.githubusercontent.com/" + repo + "/" + revision + "/" + path;
    const response = await get(raw, "text/plain").catch(() =>
      get(api + "/contents/" + path + "?ref=" + revision, "application/vnd.github.raw+json"));
    return { ...parseJournal(id, await response.text()), blob: sha };
  }
  for (let i = 0; i < entries.length; i += 4) {
    trips.push(...await Promise.all(entries.slice(i, i + 4).map(read)));
  }
  return trips.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
}
