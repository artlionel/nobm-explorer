#!/usr/bin/env python3
"""
prepare_data.py - convert NetCDF model output into the website's data files.

Usage
-----
    pip install xarray netCDF4 numpy          # (dask optional, for big files)
    python tools/prepare_data.py tools/config_example.json

Everything is driven by the JSON config (see config_example.json):

  site        title / subtitle / about text shown on the page, plus center_lon
              (map center longitude; -160 gives a Pacific-centered map),
              panels (list of variable ids to show side by side; default: first two),
              forecast_start (time label where forecasts begin, e.g. "Nov 2026"; shaded
              on the time series and flagged next to the date), default_point [lat, lon],
              map_sets (buttons that switch the maps, each with its own time-series charts:
                [{"id": "chl", "name": "Chlorophyll",
                  "panels": ["chl", {"abs": "chl_anom", "pct": "chl_pctanom"}],
                  "timeseries": [{"title": "Chlorophyll", "series": ["chl", "pace_chl"]}]}]
              series with the same units share an axis; a second unit gets the right axis),
              anomaly_modes ([{"id": "abs", "name": "Absolute"}, {"id": "pct", "name": "Percent"}]:
              a switch that picks the "abs" or "pct" entry wherever one is given as {"abs": .., "pct": ..}),
              regions (boxes drawn on the maps with an area-mean time series each:
              [{"name": "Niño 3.4", "lat": [-5, 5], "lon": [-170, -120]}]; lon runs west to east).
  out_dir     where to write the data files and manifest.json (default: ../data
              relative to this config file).
  time        optional {"start": "2025-01", "end": "2026-12"} subset, optional
              "stride": N (keep every Nth step), "label_format": strftime format.
  coarsen     optional integer N: average NxN grid cells (keeps files small).
  variables   one entry per map layer:
                id           short name used for the file (letters/digits/_)
                file         path to the NetCDF file (or a glob, opened with open_mfdataset)
                var          variable name inside the file
                name, units, description   text shown on the site
                short_name   optional short label for tooltips and time series
                scale        "linear" or "log" (use log for chlorophyll etc.)
                vmin, vmax   color range; omit either to use the 1st/99th percentile
                colormap     greens | blues | oranges | thermal | viridis | parula | diverging
                diverging_center  e.g. 0 for anomalies (with colormap "diverging")
                isel         optional extra-dimension selection, e.g. {"depth": 0}
                scale_factor optional multiplier applied to the data (unit conversion)
                bits         8 (default, small) or 16 (finer precision, 2x size)

All variables must share the same grid and time axis after selection.
The grid must be regular lat/lon (1-D lat and lon coordinates).
"""
from __future__ import annotations

import glob
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from webdata import normalize_grid, write_site_data  # noqa: E402

LAT_NAMES = ("lat", "latitude", "nav_lat", "y", "lats")
LON_NAMES = ("lon", "longitude", "nav_lon", "x", "lons")
TIME_NAMES = ("time", "t", "month", "date")


def _find(names, candidates, what):
    for n in candidates:
        if n in names:
            return n
    raise KeyError(f"could not find a {what} dimension among {list(names)}; "
                   f"rename it to one of {candidates}")


def load_variable(spec, time_cfg, coarsen):
    import xarray as xr

    paths = sorted(glob.glob(spec["file"])) or [spec["file"]]
    ds = (xr.open_mfdataset(paths, combine="by_coords") if len(paths) > 1
          else xr.open_dataset(paths[0]))
    da = ds[spec["var"]]
    if spec.get("isel"):
        da = da.isel(**spec["isel"])

    lat_n = _find(da.dims, LAT_NAMES, "latitude")
    lon_n = _find(da.dims, LON_NAMES, "longitude")
    time_n = _find(da.dims, TIME_NAMES, "time")
    extra = [d for d in da.dims if d not in (lat_n, lon_n, time_n)]
    if extra:
        raise ValueError(f"{spec['id']}: extra dimensions {extra}; select one level with "
                         f'"isel", e.g. {{"{extra[0]}": 0}}')
    da = da.transpose(time_n, lat_n, lon_n)

    if time_cfg.get("start") or time_cfg.get("end"):
        da = da.sel({time_n: slice(time_cfg.get("start"), time_cfg.get("end"))})
    if time_cfg.get("stride"):
        da = da.isel({time_n: slice(None, None, int(time_cfg["stride"]))})
    if coarsen and int(coarsen) > 1:
        k = int(coarsen)
        da = da.coarsen({lat_n: k, lon_n: k}, boundary="trim").mean()

    fmt = time_cfg.get("label_format", "%b %Y")
    try:
        labels = [str(s) for s in da[time_n].dt.strftime(fmt).values]
    except (AttributeError, TypeError):
        labels = [str(v) for v in da[time_n].values]

    values = np.asarray(da.values, dtype=np.float32)
    fill = da.attrs.get("_FillValue", da.encoding.get("_FillValue"))
    if fill is not None:
        values[values == fill] = np.nan
    values[np.abs(values) > 1e20] = np.nan  # common "missing" sentinels
    if spec.get("scale_factor"):
        values = values * float(spec["scale_factor"])

    data, lat, lon = normalize_grid(values, da[lat_n].values, da[lon_n].values)
    return data, lat, lon, labels


def main(config_path):
    with open(config_path) as f:
        cfg = json.load(f)
    base = os.path.dirname(os.path.abspath(config_path))
    out_dir = os.path.normpath(os.path.join(base, cfg.get("out_dir", "../data")))
    time_cfg = cfg.get("time", {})

    grid_ref, labels_ref, layers = None, None, []
    for spec in cfg["variables"]:
        spec = dict(spec)
        if not os.path.isabs(spec["file"]):
            spec["file"] = os.path.join(base, spec["file"])
        print(f"reading {spec['id']} <- {spec['file']} :: {spec['var']}")
        data, lat, lon, labels = load_variable(spec, time_cfg, cfg.get("coarsen"))
        if grid_ref is None:
            grid_ref, labels_ref = (lat, lon), labels
        else:
            if lat.shape != grid_ref[0].shape or lon.shape != grid_ref[1].shape \
                    or not np.allclose(lat, grid_ref[0]) or not np.allclose(lon, grid_ref[1]):
                raise ValueError(f"{spec['id']}: grid differs from the first variable")
            if labels != labels_ref:
                raise ValueError(f"{spec['id']}: time axis differs from the first variable")
        spec["data"] = data
        layers.append(spec)

    write_site_data(out_dir, cfg.get("site", {}), grid_ref[0], grid_ref[1], labels_ref, layers)
    print("done - open the site with:  python -m http.server  (from the site folder)")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print(__doc__)
        sys.exit(1)
    main(sys.argv[1])
