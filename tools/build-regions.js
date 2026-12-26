"use strict";
// Regenerate with the public-domain inputs documented in bridge/README.md.
// Keep rings as flat PostgreSQL polygon strings. Workers only decode the
// requested region when matching named journey endpoints.
const fs = require("node:fs");
const path = require("node:path");
const [geojson, zoneTab] = process.argv.slice(2);
const zones = new Map();
for (const line of fs.readFileSync(zoneTab, "utf8").split(/\r?\n/)) {
  if (!line || line.startsWith("#")) continue;
  const [code, , zone] = line.split("\t");
  zones.set(code, zones.has(code) ? null : zone);
}
const regions = {};
for (const { properties, geometry } of JSON.parse(fs.readFileSync(geojson, "utf8")).features) {
  const { NAME_ZH: name, ISO_A2_EH: code } = properties;
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  const bounds = [180, 90, -180, -90];
  const shapes = polygons.map(poly => poly.map(ring => {
    const pairs = [];
    for (const [lon, lat] of ring) {
      const x = +lon.toFixed(3), y = +lat.toFixed(3);
      bounds[0] = Math.min(bounds[0], x);
      bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x);
      bounds[3] = Math.max(bounds[3], y);
      const pair = x + "," + y;
      if (pair !== pairs.at(-1)) pairs.push(pair);
    }
    if (pairs.at(-1) === pairs[0]) pairs.pop();
    if (pairs.length < 3) throw Error("degenerate ring in " + name);
    return pairs.join(",");
  }));
  if (!name || Object.hasOwn(regions, name)) throw Error("ambiguous region " + name);
  regions[name] = { zone: zones.get(code) || null, bounds, shapes };
}
const lines = Object.entries(regions).map(([name, value]) => JSON.stringify(name) + ":" + JSON.stringify(value));
fs.writeFileSync(path.join(__dirname, "../bridge/shared/regions.json"), "{\n" + lines.join(",\n") + "\n}\n");
