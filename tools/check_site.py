#!/usr/bin/env python3
"""
check_site.py - run before every push. Confirms that data/manifest.json and the
data files agree, so the live site can't break with a "has N values; expected M" error.

    python3 tools/check_site.py          (from the site's top folder)

Prints OK, or a list of problems and exits with an error.
"""
import base64
import json
import os
import sys

root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
data = os.path.join(root, "data")
problems, warnings = [], []

try:
    m = json.load(open(os.path.join(data, "manifest.json"), encoding="utf-8"))
except Exception as e:  # noqa: BLE001
    print("FAIL: data/manifest.json can't be read as JSON:", e)
    sys.exit(1)

g, times = m["grid"], m["times"]
expected = [len(times), g["nlat"], g["nlon"]]
ids = {v["id"]: v for v in m["variables"]}

# every variable the page can ask for must exist and have the right shape
for v in m["variables"]:
    path = os.path.join(data, v["file"])
    if not os.path.exists(path):
        problems.append(f"{v['id']}: file data/{v['file']} is missing")
        continue
    try:
        o = json.load(open(path))
        n = len(base64.b64decode(o["data"])) // (2 if o.get("dtype") == "uint16le" else 1)
    except Exception as e:  # noqa: BLE001
        problems.append(f"{v['id']}: data/{v['file']} can't be read ({e})")
        continue
    if list(o.get("shape", [])) != expected or n != expected[0] * expected[1] * expected[2]:
        problems.append(f"{v['id']}: data/{v['file']} has shape {o.get('shape')} / {n} values; "
                        f"manifest expects {expected}")

# every id used by buttons, charts and summary panels must be a defined variable
def walk(x):
    if isinstance(x, str):
        yield x
    elif isinstance(x, dict):
        for val in x.values():
            yield from walk(val)
    elif isinstance(x, list):
        for val in x:
            yield from walk(val)

site = m.get("site", {})
used = set()
for st in site.get("map_sets", []):
    used |= set(walk(st.get("panels", [])))
    for ts in st.get("timeseries", []):
        used |= set(walk(ts.get("series", [])))
for sm in (site.get("summary") if isinstance(site.get("summary"), list) else [site.get("summary")] if site.get("summary") else []):
    for ch in sm.get("charts", []):
        used |= set(ch.get("series", []))
    if sm.get("region") not in [r.get("name") for r in site.get("regions", [])]:
        problems.append(f"summary panel refers to region '{sm.get('region')}', which isn't in site.regions")
for vid in sorted(used):
    if vid not in ids:
        problems.append(f"'{vid}' is used by a button or chart but isn't in the variables list")

if site.get("forecast_start") and site["forecast_start"] not in times:
    problems.append(f"forecast_start '{site['forecast_start']}' isn't one of the time labels")

# files in data/ that nothing uses (harmless, just bigger pushes)
listed = {v["file"] for v in m["variables"]} | {"manifest.json", "manifest_pace_version.json"}
for f in sorted(os.listdir(data)):
    if f.endswith(".json") and f not in listed:
        warnings.append(f"data/{f} isn't used by the manifest (safe to delete)")
for vid, v in ids.items():
    if vid not in used:
        warnings.append(f"variable '{vid}' isn't shown anywhere on the page")

for w in warnings:
    print("note:", w)
if problems:
    print("\nFAIL - fix these before pushing:")
    for p in problems:
        print("  -", p)
    sys.exit(1)
print(f"\nOK - {len(ids)} variables, {len(times)} months, grid {g['nlat']} x {g['nlon']}. Safe to push.")
