"""
webdata.py - shared helpers that turn gridded (time, lat, lon) arrays into the
compact binary files + manifest.json that the website reads.

Format written for each variable
--------------------------------
data/<id>.json : {"dtype": "uint8"|"uint16le", "shape": [time, lat, lon], "data": <base64>}
                The decoded bytes are unsigned ints, C-order [time, lat, lon];
                lat runs NORTH -> SOUTH, lon runs EAST from lon0. (JSON + base64 is
                served everywhere, and GitHub Pages gzips it on the fly.)
                The largest integer (255 or 65535) means "missing" (land, ice, no data).
                Other integers map linearly onto [emin, emax] in *transformed* space
                (log10 for scale="log", identity for scale="linear").

data/manifest.json : site text, grid, time labels and per-variable metadata.

Only numpy is required here, so this module works without xarray.
"""
from __future__ import annotations

import base64
import json
import os
from typing import Sequence

import numpy as np


def _transform(x, scale):
    if scale == "log":
        with np.errstate(divide="ignore", invalid="ignore"):
            return np.log10(np.where(x > 0, x, np.nan))
    return x


def encode_variable(data: np.ndarray, vmin: float, vmax: float, scale: str = "linear",
                    bits: int = 8) -> tuple[bytes, dict]:
    """Quantize a (time, lat, lon) float array (lat north->south) into bytes.

    Returns (raw_bytes, encoding_dict) where encoding_dict goes into the manifest.
    Values outside [vmin, vmax] are clipped to the ends (the site shows them as
    '<= vmin' / '>= vmax').
    """
    if data.ndim != 3:
        raise ValueError(f"expected (time, lat, lon), got shape {data.shape}")
    if bits not in (8, 16):
        raise ValueError("bits must be 8 or 16")
    missing = 255 if bits == 8 else 65535
    levels = missing - 1  # usable integer range is 0..levels

    emin, emax = (float(v) for v in _transform(np.array([vmin, vmax], dtype=float), scale))
    if not np.isfinite([emin, emax]).all() or emax <= emin:
        raise ValueError(f"bad range vmin={vmin}, vmax={vmax} for scale={scale}")

    t = _transform(np.asarray(data, dtype=np.float64), scale)
    bad = ~np.isfinite(t)
    q = np.rint((np.clip(t, emin, emax) - emin) / (emax - emin) * levels)
    q = np.where(bad, missing, q)
    dtype = np.uint8 if bits == 8 else np.dtype("<u2")
    raw = q.astype(dtype).tobytes(order="C")
    return raw, {"bits": bits, "missing": missing, "emin": emin, "emax": emax}


def decode_variable(raw: bytes, shape, enc: dict, scale: str) -> np.ndarray:
    """Inverse of encode_variable (used for testing)."""
    dtype = np.uint8 if enc["bits"] == 8 else np.dtype("<u2")
    q = np.frombuffer(raw, dtype=dtype).reshape(shape).astype(float)
    levels = enc["missing"] - 1
    t = enc["emin"] + q / levels * (enc["emax"] - enc["emin"])
    t[q == enc["missing"]] = np.nan
    return 10 ** t if scale == "log" else t


def robust_range(data: np.ndarray, scale: str, lo_pct=1.0, hi_pct=99.0):
    """Percentile-based display range, computed in transformed space."""
    t = _transform(np.asarray(data, dtype=float), scale)
    t = t[np.isfinite(t)]
    lo, hi = np.percentile(t, [lo_pct, hi_pct])
    if scale == "log":
        return float(10 ** lo), float(10 ** hi)
    return float(lo), float(hi)


def normalize_grid(data: np.ndarray, lat: np.ndarray, lon: np.ndarray):
    """Return (data, lat, lon) with lat north->south and lon in [-180, 180) ascending.

    Assumes a regular lat/lon grid. Works on numpy arrays shaped (time, lat, lon).
    """
    lat = np.asarray(lat, dtype=float)
    lon = np.asarray(lon, dtype=float)
    if lat[0] < lat[-1]:  # south -> north: flip
        lat = lat[::-1]
        data = data[:, ::-1, :]
    lon = ((lon + 180.0) % 360.0) - 180.0
    order = np.argsort(lon, kind="stable")
    lon = lon[order]
    data = data[:, :, order]
    dlon = np.diff(lon)
    dlat = -np.diff(lat)
    if not (np.allclose(dlon, dlon[0], rtol=1e-3) and np.allclose(dlat, dlat[0], rtol=1e-3)):
        raise ValueError("grid is not regular in lat/lon; regrid before exporting "
                         "(e.g. xesmf or xarray.interp) - the site expects a regular grid")
    return data, lat, lon


def grid_dict(lat: np.ndarray, lon: np.ndarray) -> dict:
    return {
        "lon0": float(lon[0]), "dlon": float(lon[1] - lon[0]), "nlon": int(lon.size),
        "lat0": float(lat[0]), "dlat": float(lat[0] - lat[1]), "nlat": int(lat.size),
    }


def write_site_data(out_dir: str, site: dict, lat, lon, times: Sequence[str],
                    variables: Sequence[dict]) -> str:
    """Write <out_dir>/<id>.json for each variable plus <out_dir>/manifest.json.

    variables: dicts with keys
        id, name, units, data (time, lat, lon; lat north->south, lon from -180),
        and optionally scale ('linear'|'log'), vmin, vmax, colormap, description,
        bits (8|16), diverging_center (number, for anomaly maps).
    """
    os.makedirs(out_dir, exist_ok=True)
    manifest = {"site": site, "grid": grid_dict(np.asarray(lat), np.asarray(lon)),
                "times": list(times), "variables": []}
    for v in variables:
        data = np.asarray(v["data"])
        if data.shape != (len(times), len(lat), len(lon)):
            raise ValueError(f"{v['id']}: shape {data.shape} does not match "
                             f"(time={len(times)}, lat={len(lat)}, lon={len(lon)})")
        scale = v.get("scale", "linear")
        vmin, vmax = v.get("vmin"), v.get("vmax")
        if vmin is None or vmax is None:
            rlo, rhi = robust_range(data, scale)
            vmin = rlo if vmin is None else vmin
            vmax = rhi if vmax is None else vmax
        raw, enc = encode_variable(data, vmin, vmax, scale, v.get("bits", 8))
        fname = f"{v['id']}.json"
        with open(os.path.join(out_dir, fname), "w") as f:
            json.dump({"dtype": "uint8" if enc["bits"] == 8 else "uint16le",
                       "shape": list(data.shape),
                       "data": base64.b64encode(raw).decode("ascii")}, f)
        old = os.path.join(out_dir, f"{v['id']}.bin")
        if os.path.exists(old):
            os.remove(old)
        entry = {
            "id": v["id"], "name": v["name"], "units": v.get("units", ""),
            "description": v.get("description", ""), "file": fname,
            "scale": scale, "vmin": float(vmin), "vmax": float(vmax),
            "colormap": v.get("colormap", "blues"), "encoding": enc,
        }
        for key in ("short_name", "tip_name", "ts_color"):
            if v.get(key):
                entry[key] = v[key]
        if "diverging_center" in v:
            entry["diverging_center"] = float(v["diverging_center"])
        manifest["variables"].append(entry)
        print(f"  wrote {fname}: {len(raw)/1e6:.2f} MB of values  range [{vmin:.4g}, {vmax:.4g}] ({scale})")
    path = os.path.join(out_dir, "manifest.json")
    with open(path, "w") as f:
        json.dump(manifest, f, indent=1)
    print(f"  wrote {path}")
    return path
