import { createWorker } from "./worker.js";
import { catalogObject, catalogReaders } from "./catalog.js";
import seed from "../.wrangler/travel.json";

export { OwnerLogin } from "./worker.js";
export { TravelCatalog } from "./catalog.js";

const worker = createWorker(undefined, undefined, env => catalogReaders(env, seed));
export default {
  fetch: worker.fetch,
  async scheduled(_event, env) {
    const response = await catalogObject(env).fetch("https://catalog/sync", { method: "POST" });
    if (!response.ok) throw Error("Catalog sync failed");
  }
};
