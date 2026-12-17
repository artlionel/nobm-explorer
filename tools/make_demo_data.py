#!/usr/bin/env python3
"""
make_demo_data.py - writes SYNTHETIC placeholder fields so the site works before
real model output is plugged in. Nothing here is model output; the coastline is
a rough hand-drawn outline. Replace with:  python tools/prepare_data.py <config>
"""
import os
import sys

import numpy as np
from matplotlib.path import Path
from scipy.ndimage import gaussian_filter

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from webdata import write_site_data  # noqa: E402

rng = np.random.default_rng(7)
lat = np.arange(89.5, -90, -1.0)          # north -> south
lon = np.arange(-179.5, 180, 1.0)
LON, LAT = np.meshgrid(lon, lat)
months = [(2025 + i // 12, i % 12 + 1) for i in range(24)]
labels = [f"{['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][m-1]} {y}"
          for y, m in months]

# ---- rough land mask (hand-drawn polygons, demo only) -----------------------
POLYS = [
    # North America
    [(-168,66),(-162,71),(-140,70),(-125,72),(-95,74),(-80,72),(-62,60),(-55,52),(-66,45),
     (-70,42),(-76,35),(-81,31),(-80,25),(-82,28),(-85,30),(-90,29),(-97,27),(-97,22),(-92,18),
     (-87,21),(-88,16),(-83,10),(-79,9),(-82,8),(-86,12),(-92,14),(-105,20),(-110,24),(-112,30),
     (-115,30),(-117,33),(-121,35),(-124,40),(-124,48),(-130,55),(-138,59),(-150,60),(-158,57),
     (-165,60),(-168,66)],
    # Greenland
    [(-73,78),(-60,82),(-30,83),(-20,78),(-22,70),(-42,60),(-50,62),(-55,70),(-73,78)],
    # South America
    [(-80,9),(-77,8),(-72,12),(-62,11),(-52,5),(-50,0),(-44,-2),(-35,-6),(-39,-14),(-41,-22),
     (-48,-26),(-53,-34),(-58,-38),(-65,-41),(-68,-50),(-70,-54),(-75,-50),(-74,-40),(-71,-30),
     (-70,-18),(-76,-14),(-81,-5),(-80,0),(-78,4),(-80,9)],
    # Africa
    [(-17,21),(-10,30),(-6,36),(10,37),(20,32),(32,31),(34,28),(43,12),(51,12),(51,10),(42,0),
     (40,-10),(40,-16),(35,-24),(32,-29),(27,-34),(20,-35),(18,-30),(12,-18),(13,-10),(9,-1),
     (9,4),(4,6),(-8,4),(-13,8),(-17,14),(-17,21)],
    # Eurasia
    [(-10,36),(-9,43),(-1,44),(-4,48),(2,51),(8,54),(8,57),(5,62),(15,69),(28,71),(40,68),
     (60,70),(80,73),(100,77),(115,74),(140,72),(160,70),(180,68),(180,65),(170,60),(162,56),
     (156,51),(140,53),(135,43),(129,35),(126,37),(121,31),(122,25),(117,23),(108,21),(106,10),
     (100,13),(103,1),(98,8),(98,16),(92,21),(88,22),(80,15),(77,8),(73,20),(67,25),(57,25),
     (56,27),(50,30),(48,29),(52,24),(56,26),(59,22),(52,16),(44,13),(43,16),(38,22),(34,28),
     (35,32),(36,36),(28,36),(26,40),(22,37),(19,42),(13,45),(18,40),(16,38),(12,42),(9,44),
     (3,43),(-2,37),(-6,36),(-10,36)],
    [(-180,65),(-168,66),(-172,70),(-180,69)],                       # Chukotka
    [(114,-22),(114,-34),(118,-35),(124,-33),(131,-31),(138,-35),(141,-38),(147,-39),(150,-37),
     (153,-30),(153,-25),(146,-19),(142,-11),(136,-12),(131,-11),(126,-14),(122,-18),(114,-22)],
    [(-6,50),(2,51),(0,58),(-5,59),(-6,50)],                         # Britain
    [(44,-25),(47,-25),(50,-15),(49,-12),(44,-16),(44,-25)],         # Madagascar
    [(109,1),(117,7),(119,1),(116,-4),(110,-3),(109,1)],             # Borneo
    [(95,5),(98,4),(106,-6),(103,-5),(95,5)],                         # Sumatra
    [(130,31),(141,36),(142,45),(140,41),(130,34),(130,31)],         # Japan
    [(166,-46),(174,-41),(178,-38),(173,-34),(172,-41),(166,-46)],   # New Zealand
    [(131,-1),(141,-3),(150,-10),(142,-9),(138,-8),(131,-1)],        # New Guinea
]
pts = np.column_stack([LON.ravel(), LAT.ravel()])
land = np.zeros(LON.size, bool)
for p in POLYS:
    land |= Path(p).contains_points(pts)
land = land.reshape(LON.shape)
land |= LAT < -70
land |= (LAT < -63) & (LON > -65) & (LON < -57)


def smooth_noise(sigma, amp):
    n = rng.standard_normal(LON.shape)
    n = gaussian_filter(n, sigma, mode=("nearest", "wrap"))
    return n / n.std() * amp


def blob(lon0, lat0, rlon, rlat):
    dl = ((LON - lon0 + 180) % 360) - 180
    return np.exp(-(dl / rlon) ** 2 - ((LAT - lat0) / rlat) ** 2)


def coastal(dist_cells=3):
    return gaussian_filter(land.astype(float), dist_cells, mode=("nearest", "wrap"))


coast = coastal()
upw_peru = blob(-80, -12, 8, 10)
upw_benguela = blob(12, -22, 6, 10)
upw_calif = blob(-122, 36, 6, 8)
cold_tongue = blob(-110, 0, 40, 4)

sst, anom, chl, diat = [], [], [], []
static_noise = smooth_noise(6, 0.6)
n_sst = smooth_noise(4, 0.35)
n_chl = smooth_noise(3, 0.12)
for i, (y, m) in enumerate(months):
    phase = np.cos(2 * np.pi * (m - 2) / 12)          # +1 in NH winter (Feb)
    base = 29 * np.cos(np.deg2rad(LAT)) ** 1.6 - 1.5
    season = -3.5 * phase * np.sin(np.deg2rad(LAT)) * np.clip(np.abs(LAT) / 45, 0, 1)
    upw = -4 * (upw_peru + upw_benguela + upw_calif) - 3 * cold_tongue
    # synthetic events: NE Pacific heatwave (summer-fall 2025), El Nino building through 2026
    mhw = 3.0 * blob(-145, 45, 18, 9) * np.exp(-((i - 8) / 3.0) ** 2)
    nino = 2.6 * blob(-125, 0, 45, 9) * np.clip((i - 13) / 10, 0, 1)
    n_sst = 0.8 * n_sst + 0.6 * smooth_noise(4, 0.35)   # red noise in time
    n_chl = 0.8 * n_chl + 0.6 * smooth_noise(3, 0.12)
    a = mhw + nino + n_sst
    t = np.clip(base + season + upw + static_noise + a, -1.8, 31.5)

    bloom = np.where(LAT > 0, np.exp(-((m - 5) / 1.8) ** 2), np.exp(-((m - 11) / 1.8) ** 2))
    hl = np.clip((np.abs(LAT) - 35) / 25, 0, 1)
    logc = (-1.3 + 1.3 * hl * (0.3 + bloom) + 0.9 * (upw_peru + upw_benguela + upw_calif)
            + 0.5 * cold_tongue * (1 - np.clip((i - 13) / 10, 0, 1)) + 1.2 * coast
            + 0.35 * np.exp(-(LAT / 5) ** 2) + n_chl + 0.4 * static_noise / 0.6 * 0.3)
    c = 10 ** logc
    d = np.clip(100 / (1 + np.exp(-(logc + 0.3) * 3.2)) + smooth_noise(3, 4), 0, 95)

    for arr, val in ((sst, t), (anom, a), (chl, c), (diat, d)):
        v = val.astype(np.float32)
        v[land] = np.nan
        arr.append(v)

site = {
    "title": "Ocean Biogeochemical Model Explorer",
    "subtitle": "Monthly global fields. Press play to animate; click the ocean for a time series.",
    "author": "Lionel Arteaga",
    "author_url": "https://science.gsfc.nasa.gov/sci/bio/lionel.arteagaquintero",
    "about": ("This page displays monthly global fields from an ocean biogeochemical model. "
              "Replace this paragraph with a description of the run: forcing, period, "
              "resolution, and how to cite it."),
    "center_lon": -160,
    "default_point": [0.5, -125.5],
    "demo": True,
}
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
write_site_data(out, site, lat, lon, labels, [
    dict(id="chl", name="Surface chlorophyll", units="mg m⁻³", scale="log", vmin=0.02, vmax=10,
         colormap="greens", data=np.stack(chl),
         description="Total chlorophyll concentration in the surface layer (log scale)."),
    dict(id="sst", name="Sea surface temperature", units="°C", vmin=-2, vmax=31,
         colormap="thermal", data=np.stack(sst),
         description="Temperature of the upper model layer."),
    dict(id="sst_anom", name="SST anomaly", units="°C", vmin=-3, vmax=3, colormap="diverging",
         diverging_center=0, data=np.stack(anom),
         description="Departure from the monthly climatology. Marine heatwaves show as warm patches."),
    dict(id="diatoms", name="Diatom fraction", units="% of chlorophyll", vmin=0, vmax=90,
         colormap="blues", data=np.stack(diat),
         description="Share of total chlorophyll attributed to diatoms (a phytoplankton functional type)."),
])
