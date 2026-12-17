# Ocean model explorer

A static website for showing gridded ocean model output: animated global maps with a time slider, a variable picker, hover readouts, and a time series for any point you click. It's plain HTML, CSS and JavaScript with no build step and no libraries, so GitHub Pages can host it as is.

```
index.html             page layout
assets/style.css       styling (light and dark mode)
assets/app.js          map, animation, colour scales, time series
data/manifest.json     site text, grid, time labels, variable metadata
data/<var>.json        one file per variable (quantized values, base64)
tools/prepare_data.py  NetCDF -> data/ converter (needs xarray)
tools/config_example.json
tools/webdata.py       shared encoder (numpy only)
tools/make_demo_data.py  writes the synthetic demo fields
.nojekyll              tells GitHub Pages to serve files as is
```

The `data/` folder ships with **synthetic demo fields** (with a rough hand-drawn coastline). Replace them with real output before you share the site.

## 1. Preview locally

Browsers won't load the data files from `file://`, so run a tiny server:

```bash
cd ocean-site
python -m http.server 8000
# open http://localhost:8000
```

## 2. Plug in model output

```bash
pip install xarray netCDF4 numpy
cp tools/config_example.json tools/my_config.json   # edit paths, variable names, ranges
python tools/prepare_data.py tools/my_config.json
```

The converter will:
- pick out the time range (`time.start` / `time.end` / `stride`),
- select one level of any extra dimension (`"isel": {"depth": 0}`),
- flip latitude and roll longitude into −180…180,
- optionally average N×N cells (`"coarsen": 2`) to keep the files small,
- quantize each field to 8 bits (or 16 with `"bits": 16`) and write `data/<id>.json` + `data/manifest.json`.

The grid has to be regular in lat/lon (1-D `lat` and `lon` coordinates). Regional grids work too: the map then shows just that domain. Leave out `vmin`/`vmax` to use the 1st–99th percentiles. Delete `"demo": true` (or set it to false) so the "demo data" note goes away.

**Colour maps:** `greens`, `blues`, `oranges`, `thermal`, `viridis`, `parula`, and `diverging` (for anomalies; set `"diverging_center": 0`). Use `"scale": "log"` for chlorophyll and other log-normal quantities.

**Other site options** (in the `site` block): `title`, `subtitle`, `authors` (list of `{"name": …, "url": …}`; a single `author` + `author_url` also works), `about`, `center_lon` (−160 gives a Pacific-centered map, 0 an Atlantic-centered one), `default_point` ([lat, lon] for the time series shown on load), `panels` (list of variable ids shown as side-by-side maps; default is the first two), `forecast_start` (time label where forecasts begin, e.g. `"Nov 2026"`, which is shaded on the time series and flagged next to the date). `map_sets` (buttons above the maps; each lists its map `panels` and its own `timeseries` charts, where series sharing units share one y axis and a second unit gets the right axis), `anomaly_modes` (an Absolute/Percent switch: any entry written as `{"abs": "chl_anom", "pct": "chl_pctanom"}` follows it; see `data/manifest.json` for a full example), `regions` (boxes such as `[{"name": "Niño 3.4", "lat": [-5, 5], "lon": [-170, -120]}]`, drawn on the maps, each with an area-weighted mean time series at the bottom of the page). Each variable can also have a `short_name` used in tooltips.

**File size:** each variable holds `n_time × n_lat × n_lon` values at 8 bits, stored as base64 (about 4/3 of that on disk; GitHub Pages compresses it in transit). A 1° global grid with 24 months is about 2 MB per file. Keep the whole repo under a few hundred MB. For long runs, use `stride` (for example, seasonal steps) or `coarsen`. Precision at 8 bits is 1/254 of the colour range, about 1.4% per step for chlorophyll over 0.02–10 mg m⁻³, or 0.13 °C over −2…31 °C. Use `"bits": 16` where that matters.

## 3. Publish on GitHub Pages

1. Create a repository on GitHub. Name it `<your-username>.github.io` to get the site at `https://<your-username>.github.io/`. Any other name puts it at `https://<your-username>.github.io/<repo-name>/`.
2. Push this folder:
   ```bash
   cd ocean-site
   git init && git add . && git commit -m "Ocean model explorer"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<repo-name>.git
   git push -u origin main
   ```
3. In the repository go to **Settings → Pages**, set *Source* to **Deploy from a branch**, then pick `main` and `/ (root)`. The site is live within a minute or two.

To update it later, re-run `prepare_data.py`, then commit and push.

## Using it on the page

- The maps animate together. If the manifest has more than two variables, each map gets a menu to pick its variable.
- Play/pause with the button or the space bar. ← → step one month. Drag the slider to scrub.
- Hover over either map to see the values of every map at that grid cell. Click the ocean to plot the time series there, then open *Show values as a table* for the numbers.
