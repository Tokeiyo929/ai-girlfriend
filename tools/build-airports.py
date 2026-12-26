"""Build the public airport reference from OurAirports and Natural Earth."""
import csv
import json
import sys
from pathlib import Path

geojson, csv_file = map(Path, sys.argv[1:])
regions = json.loads(geojson.read_text(encoding="utf-8"))["features"]
names = {}
for feature in regions:
    p = feature["properties"]
    if p["TYPE"] != "Dependency" or p["ISO_A2_EH"] not in names:
        names[p["ISO_A2_EH"]] = p["NAME_ZH"]
airports = {}
with csv_file.open(encoding="utf-8-sig", newline="") as stream:
    for row in csv.DictReader(stream):
        if row["type"] != "large_airport" or row["scheduled_service"] != "yes":
            continue
        region = names.get(row["iso_country"])
        if region and row["iata_code"]:
            airports.setdefault(region, []).append([row["iata_code"], round(float(row["longitude_deg"]), 4),
                                                    round(float(row["latitude_deg"]), 4)])

output = Path(__file__).resolve().parents[1] / "bridge/shared/airports.json"
lines = [json.dumps(k, ensure_ascii=False) + ":" + json.dumps(sorted(v), separators=(",", ":"))
         for k, v in sorted(airports.items())]
output.write_text("{\n" + ",\n".join(lines) + "\n}\n", encoding="utf-8", newline="\n")
