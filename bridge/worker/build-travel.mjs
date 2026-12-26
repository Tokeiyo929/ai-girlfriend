import { mkdir, readFile, writeFile } from "node:fs/promises";
import { synchronize } from "./src/catalog.js";

const { vars } = JSON.parse(await readFile(new URL("wrangler.jsonc", import.meta.url), "utf8"));
const data = await synchronize(vars);
const dir = new URL(".wrangler/", import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(new URL("travel.json", dir), JSON.stringify(data));
console.log("Travel catalog", data.revision, data.journeys.length, "journeys,", data.cities.length, "cities,",
  data.trips.length, "journals");
