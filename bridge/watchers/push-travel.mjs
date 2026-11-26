import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const aigf = createRequire(import.meta.url)(process.env.AIGF_SDK_PATH || resolve(here, "..", "sdk", "aigf-sdk.js"));
const sourceDir = process.env.AIGF_TRAVEL_DIR || resolve(here, "..", "..", "..", "travel-articles");

const MODE = { train: "火车", flight: "飞机" };
const facts = [];
const j = JSON.parse(readFileSync(resolve(sourceDir, "journeys.json"), "utf-8"));
j.journeys.forEach((t, i) => {
  facts.push({
    source: "travelarticles", category: "travel",
    key: `journey:${t.date}:${i}`,
    fact: `他${t.date}乘${MODE[t.mode] || t.mode}从${t.from.name}到${t.to.name}${t.no ? `（${t.no}）` : ""}`,
    ts: new Date(t.date).getTime(),
  });
});
const c = JSON.parse(readFileSync(resolve(sourceDir, "trips-config.json"), "utf-8"));
for (const t of c.trips) {
  const spots = (t.spots || []).join("、");
  facts.push({
    source: "travelarticles", category: "travel", key: "trip:" + t.id,
    fact: `他写过游记《${t.title}》，地点${t.location}${spots ? `，去过${spots}` : ""}，${t.date}`,
    ts: new Date(t.date).getTime(),
  });
}
aigf.facts(facts);
await aigf.flush();
console.log("[aigf] travel pushed:", facts.length);
