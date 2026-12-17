/* Ocean model explorer - side-by-side maps that animate together.
   Reads data/manifest.json + data/<var>.json (see tools/webdata.py).
   Which variables are shown: site.panels in the manifest (list of ids), else the first two.
   No libraries; maps are drawn on canvases, time series in SVG. */
{
'use strict';
const $ = id => document.getElementById(id);
const PAD = {l: 34, r: 4, t: 4, b: 20};            // map frame margins (px)

/* ---------- colour ramps (interpolated in OKLab) ---------- */
const RAMPS = {
  greens:  ['#e3f4ea','#b5e2c8','#7fcca3','#45b07f','#1e9063','#0d7050','#07523b','#033627'],
  blues:   ['#cce3fd','#9dc8f7','#6aabf1','#338ced','#2370cd','#1757ac','#0f4a96','#0e3d7e'],
  oranges: ['#fde6d2','#fbc79f','#f7a26b','#ef7a3c','#dc5520','#b83c14','#8c2a0e','#5e1b08'],
  thermal: ['#042333','#2c3395','#744992','#b15f82','#eb7958','#fbb43d','#e8fa5b'],
  viridis: ['#440154','#46327e','#365c8d','#277f8e','#1fa187','#4ac16d','#a0da39','#fde725'],
  parula:  ['#352a87','#0f5cdd','#1481d6','#06a4ca','#2eb7a4','#87bf77','#d1bb59','#fec832','#f9fb0e'],
};
const DIV_LO = ['#0e3d7e','#1b64be','#519ced','#b6d5f8'];
const DIV_HI = ['#f6c1c1','#ef7f80','#d93b3c','#9a1c1d'];

const hexRgb = h => { h = h.replace('#',''); return [0,2,4].map(i => parseInt(h.slice(i,i+2),16)); };
const s2l = c => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const l2s = c => Math.max(0, Math.min(255, Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1/2.4) - 0.055))));
function toLab(rgb) {
  const [r,g,b] = rgb.map(s2l);
  const l = Math.cbrt(0.4122214708*r + 0.5363325363*g + 0.0514459929*b);
  const m = Math.cbrt(0.2119034982*r + 0.6806995451*g + 0.1073969566*b);
  const s = Math.cbrt(0.0883024619*r + 0.2817188376*g + 0.6299787005*b);
  return [0.2104542553*l + 0.7936177850*m - 0.0040720468*s,
          1.9779984951*l - 2.4285922050*m + 0.4505937099*s,
          0.0259040371*l + 0.7827717662*m - 0.8086757660*s];
}
function fromLab([L,a,b]) {
  const l = (L + 0.3963377774*a + 0.2158037573*b) ** 3;
  const m = (L - 0.1055613458*a - 0.0638541728*b) ** 3;
  const s = (L - 0.0894841775*a - 1.2914855480*b) ** 3;
  return [l2s(4.0767416621*l - 3.3077115913*m + 0.2309699292*s),
          l2s(-1.2684380046*l + 2.6097574011*m - 0.3413193965*s),
          l2s(-0.0041960863*l - 0.7034186147*m + 1.7076147010*s)];
}

/* ---------- state ---------- */
const S = {m: null, t: 0, playing: false, fps: 4, last: 0, center: 0, pacific: -160,
           pt: null, hoverCell: null, data: {}, pending: {}, panels: [], col: {}, fcIndex: -1,
           groups: [], regions: [], sets: [], setIdx: 0, modes: [], mode: 'abs', summaries: []};

const probe = document.createElement('i');
probe.style.display = 'none';
document.body.appendChild(probe);
function cssRgb(name) {
  probe.style.color = `var(${name})`;
  const m = getComputedStyle(probe).color.match(/[\d.]+/g) || [0,0,0];
  return m.slice(0,3).map(Number);
}
function readColours() {
  for (const k of ['land','mid','ink','ink2','axis','bg','series']) S.col[k] = cssRgb('--' + k);
}
const rgba = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

function buildLut(v) {
  let stops;
  if (v.colormap === 'diverging') {
    const e = v.encoding, c = v.diverging_center ?? (v.vmin + v.vmax) / 2;
    const pc = Math.min(0.95, Math.max(0.05, (c - e.emin) / (e.emax - e.emin)));
    stops = DIV_LO.map((h, i) => [i / 4 * pc, hexRgb(h)]);
    stops.push([pc, S.col.mid]);
    DIV_HI.forEach((h, i) => stops.push([pc + (i + 1) / 4 * (1 - pc), hexRgb(h)]));
  } else {
    const r = RAMPS[v.colormap] || RAMPS.blues;
    stops = r.map((h, i) => [i / (r.length - 1), hexRgb(h)]);
  }
  const labs = stops.map(s => [s[0], toLab(s[1])]);
  const lut = new Uint8Array(1024 * 3);
  for (let k = 0, j = 0; k < 1024; k++) {
    const p = k / 1023;
    while (j < labs.length - 2 && p > labs[j + 1][0]) j++;
    const [p0, a] = labs[j], [p1, b] = labs[j + 1];
    const f = Math.min(1, Math.max(0, (p - p0) / (p1 - p0 || 1)));
    lut.set(fromLab(a.map((x, i) => x + (b[i] - x) * f)), k * 3);
  }
  return lut;
}

/* ---------- numbers ---------- */
const toReal = (v, t) => v.scale === 'log' ? 10 ** t : t;
const qToT = (v, q) => { const e = v.encoding; return e.emin + q / (e.missing - 1) * (e.emax - e.emin); };
function fmt(v, x) {
  if (!Number.isFinite(x)) return '–';
  const e = v.encoding;
  if (v.scale === 'log') return String(Number(x.toPrecision(e.bits === 16 ? 3 : 2)));
  const step = (e.emax - e.emin) / (e.missing - 1);
  const d = Math.min(3, Math.max(0, Math.ceil(-Math.log10(step))));
  const s = x.toFixed(d);
  return v.colormap === 'diverging' && x > 0 && Number(s) !== 0 ? '+' + s : s;
}
function qText(v, q) {
  if (q === undefined || q === v.encoding.missing) return 'No data';
  const pre = q === 0 ? '≤ ' : q === v.encoding.missing - 1 ? '≥ ' : '';
  return pre + fmt(v, toReal(v, qToT(v, q))) + (v.units ? ' ' + v.units : '');
}
const tickText = x => String(Number(x.toPrecision(3)));
const latText = la => `${Math.abs(la).toFixed(1)}°${la >= 0 ? 'N' : 'S'}`;
const lonText = lo => { lo = ((lo + 540) % 360) - 180; return `${Math.abs(lo).toFixed(1)}°${lo >= 0 ? 'E' : 'W'}`; };
const lonTick = lo => { lo = ((lo + 540) % 360) - 180; return lo === 0 || lo === -180 ? (lo ? '180°' : '0°') : `${Math.abs(lo)}°${lo > 0 ? 'E' : 'W'}`; };
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function niceTicks(lo, hi, n) {
  const span = hi - lo || 1, raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) || raw;
  const out = [];
  for (let x = Math.ceil(lo / step) * step; x <= hi + step * 1e-6; x += step) out.push(Math.abs(x) < step * 1e-9 ? 0 : x);
  return out;
}
function ticksFor(v, lo, hi, n) {               // transformed space in, transformed space out
  if (v.scale !== 'log') return niceTicks(lo, hi, n);
  if (hi - lo < 1) return niceTicks(10 ** lo, 10 ** hi, n).filter(x => x > 0).map(Math.log10);
  for (const mult of [[1], [1, 3], [1, 2, 5]]) {
    const out = [];
    for (let k = Math.floor(lo); k <= Math.ceil(hi); k++)
      for (const m of mult) { const t = k + Math.log10(m); if (t >= lo - 1e-9 && t <= hi + 1e-9) out.push(t); }
    if (out.length >= Math.min(3, n)) return out;
  }
  return niceTicks(lo, hi, n);
}

/* ---------- data loading ---------- */
function load(v, onProgress) {
  if (S.data[v.id]) return Promise.resolve(S.data[v.id]);
  if (S.pending[v.id]) return S.pending[v.id];
  S.pending[v.id] = (async () => {
    const res = await fetch('data/' + v.file, {cache: 'no-cache'});
    if (!res.ok) throw new Error(`could not load data/${v.file} (${res.status})`);
    let total = Number(res.headers.get('Content-Length')) || 0;
    const reader = res.body.getReader(), parts = [];
    let got = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      parts.push(value); got += value.length;
      if (got > total) total = 0;   // gzip: header counts compressed bytes
      if (onProgress) onProgress(got, total);
    }
    const obj = JSON.parse(new TextDecoder().decode(await new Blob(parts).arrayBuffer()));
    let bytes;
    if (typeof Uint8Array.fromBase64 === 'function') bytes = Uint8Array.fromBase64(obj.data);
    else {
      const bin = atob(obj.data);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    }
    const arr = obj.dtype === 'uint16le' ? new Uint16Array(bytes.buffer) : bytes;
    const g = S.m.grid, need = S.m.times.length * g.nlat * g.nlon;
    if (arr.length !== need)
      throw new Error(`data/${v.file} has ${arr.length} values; expected time × lat × lon = ${need}. ` +
                      'Re-run prepare_data.py so every file matches manifest.json');
    S.data[v.id] = arr;
    return arr;
  })();
  return S.pending[v.id];
}

/* ---------- geometry (shared by all maps) ---------- */
function setupGeom() {
  const g = S.m.grid;
  S.global = Math.abs(g.nlon * g.dlon - 360) < g.dlon * 0.51;
  S.west = S.global ? S.center - 180 : g.lon0 - g.dlon / 2;
  S.span = S.global ? 360 : g.nlon * g.dlon;
  S.north = Math.min(90, g.lat0 + g.dlat / 2);
  S.latSpan = Math.min(g.nlat * g.dlat, S.north + 90);
  S.colMap = new Int32Array(g.nlon);
  for (let x = 0; x < g.nlon; x++) {
    const lon = S.west + (x + 0.5) * g.dlon;
    S.colMap[x] = S.global ? ((Math.round((lon - g.lon0) / g.dlon) % g.nlon) + g.nlon) % g.nlon : x;
  }
  $('center').hidden = !S.global;
  $('center').textContent = Math.abs(S.center) < 1 ? 'Center on Pacific' : 'Center on Atlantic';
  sizeMaps();
}
function sizeMaps() {
  for (const P of S.panels) {
    const W = P.fig.clientWidth;
    const ph = (W - PAD.l - PAD.r) * S.latSpan / S.span;
    P.fig.style.aspectRatio = 'auto';
    P.fig.style.height = Math.max(120, Math.round(ph + PAD.t + PAD.b)) + 'px';
  }
}
const lonToX = (lon, pw) => (S.global ? (((lon - S.west) % 360) + 360) % 360 : lon - S.west) / S.span * pw;
const latToY = (lat, ph) => (S.north - lat) / S.latSpan * ph;

function cellAt(P, px, py) {
  const c = P.canvas, pw = c.clientWidth - PAD.l - PAD.r, ph = c.clientHeight - PAD.t - PAD.b;
  const fx = (px - PAD.l) / pw, fy = (py - PAD.t) / ph;
  if (fx < 0 || fx >= 1 || fy < 0 || fy >= 1) return null;
  const g = S.m.grid, x = Math.floor(fx * g.nlon), j = Math.floor(fy * g.nlat);
  const i = S.colMap[x];
  return {i, j, lat: g.lat0 - j * g.dlat, lon: g.lon0 + i * g.dlon};
}
const qAt = (v, cell, t) => {
  const arr = S.data[v.id], g = S.m.grid;
  return arr ? arr[t * g.nlat * g.nlon + cell.j * g.nlon + cell.i] : undefined;
};

/* ---------- map panels ---------- */
function makePanel(v, idx) {
  const el = document.createElement('section');
  el.className = 'panel';
  el.innerHTML = `<h2></h2><p class="vdesc"></p>
    <div class="fig map"><canvas></canvas><div class="tip" hidden></div><div class="loading">Loading…</div></div>
    <div class="cbar"><div class="cbar-track"><canvas></canvas></div><div class="cbar-ticks"></div>
      <div class="cbar-foot"><span class="units"></span><span class="land"><i></i>Land or no data</span></div></div>`;
  const P = {el, idx, v, h2: el.querySelector('h2'), desc: el.querySelector('.vdesc'),
             fig: el.querySelector('.fig'), canvas: el.querySelector('.fig canvas'),
             tip: el.querySelector('.tip'), loading: el.querySelector('.loading'),
             cbar: el.querySelector('.cbar canvas'), cticks: el.querySelector('.cbar-ticks'),
             units: el.querySelector('.units'), off: null};
  if (S.m.variables.length > 2 && !S.sets.length) {
    const sel = document.createElement('select');
    sel.setAttribute('aria-label', 'Variable for this map');
    for (const w of S.m.variables) {
      const o = document.createElement('option'); o.value = w.id; o.textContent = w.name; sel.appendChild(o);
    }
    sel.value = v.id;
    sel.addEventListener('change', () => setPanelVar(P, S.m.variables.find(w => w.id === sel.value)));
    P.h2.after(sel);
  }
  P.fig.addEventListener('pointermove', e => {
    const r = P.fig.getBoundingClientRect();
    hoverAt(P, e.clientX - r.left, e.clientY - r.top);
  });
  P.fig.addEventListener('pointerleave', () => { S.hoverCell = null; P.tip.hidden = true; redrawMaps(); });
  P.fig.addEventListener('click', e => {
    const r = P.fig.getBoundingClientRect(), cell = cellAt(P, e.clientX - r.left, e.clientY - r.top);
    if (cell) pickPoint(cell);
  });
  return P;
}

async function setPanelVar(P, v) {
  P.v = v;
  P.h2.textContent = v.name;
  P.desc.textContent = v.description || '';
  P.lut = buildLut(v);
  drawColourbar(P);
  updateTSText();
  if (!S.data[v.id]) P.loading.hidden = false;
  try {
    await load(v, (got, total) => {
      P.loading.textContent = `Loading ${v.name}… ${(got / 1e6).toFixed(1)}${total ? ' of ' + (total / 1e6).toFixed(1) : ''} MB`;
    });
  } catch (err) {
    P.loading.hidden = false;
    P.loading.textContent = 'Could not load the data: ' + err.message +
      (location.protocol === 'file:' ? '. Run "python -m http.server" in this folder and open http://localhost:8000.' : '');
    return;
  }
  if (P.v !== v) return;
  P.loading.hidden = true;
  paintFrame(P); drawMap(P); drawTS(); fillTables();
}

/* an entry in map_sets is a variable id, or {"abs": id, "pct": id} chosen by the anomaly mode */
const byId = id => S.m.variables.find(v => v.id === id);
const resolve = e => e == null ? null : typeof e === 'string' ? e : (e[S.mode] ?? e.abs ?? Object.values(e)[0]);
const setVars = st => (st.panels || []).map(e => byId(resolve(e))).filter(Boolean);
const hashFor = () => { const st = S.sets[S.setIdx]; return st && st.id ? st.id + (S.mode !== (S.modes[0] || {}).id && S.modes.length ? '-' + S.mode : '') : ''; };
function parseHash() {
  const h = location.hash.slice(1);
  for (let k = 0; k < S.sets.length; k++) {
    const id = S.sets[k].id;
    if (!id) continue;
    if (h === id) return {k, mode: S.modes.length ? S.modes[0].id : S.mode};
    for (const md of S.modes) if (h === id + '-' + md.id) return {k, mode: md.id};
  }
  return null;
}
function applySelection() {
  for (const b of $('sets').children) b.setAttribute('aria-pressed', String(b.dataset.k === String(S.setIdx)));
  for (const b of $('modes').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.m === S.mode));
  try { const h = hashFor(); if (h && location.hash.slice(1) !== h) history.replaceState(null, '', '#' + h); } catch (e) { /* sandboxed */ }
  const st = S.sets[S.setIdx];
  if (st) setVars(st).forEach((v, i) => { if (S.panels[i] && S.panels[i].v !== v) setPanelVar(S.panels[i], v); });
  drawTS(); fillTables(); loadTS();
}
function chooseSet(k) { S.setIdx = k; applySelection(); }
function chooseMode(md) { S.mode = md; applySelection(); }
/* fetch every variable the current time series need, then redraw them */
function loadTS() {
  for (const v of specVars()) if (!S.data[v.id]) load(v).then(() => { drawTS(); fillTables(); }).catch(() => {});
}

function paintFrame(P) {
  const g = S.m.grid, v = P.v, arr = S.data[v.id];
  if (!arr) return;
  if (!P.off) {
    P.off = document.createElement('canvas');
    P.off.width = g.nlon; P.off.height = g.nlat;
    P.octx = P.off.getContext('2d');
    P.img = P.octx.createImageData(g.nlon, g.nlat);
  }
  const d = P.img.data, n = g.nlat * g.nlon, base = S.t * n, miss = v.encoding.missing,
        scale = 1023 / (miss - 1), lut = P.lut, land = S.col.land, cm = S.colMap;
  for (let j = 0, p = 0; j < g.nlat; j++) {
    const row = base + j * g.nlon;
    for (let x = 0; x < g.nlon; x++, p += 4) {
      const q = arr[row + cm[x]];
      if (q === miss) { d[p] = land[0]; d[p+1] = land[1]; d[p+2] = land[2]; }
      else { const k = ((q * scale + 0.5) | 0) * 3; d[p] = lut[k]; d[p+1] = lut[k+1]; d[p+2] = lut[k+2]; }
      d[p+3] = 255;
    }
  }
  P.octx.putImageData(P.img, 0, 0);
}

function drawMap(P) {
  const c = P.canvas, W = c.clientWidth, H = c.clientHeight, dpr = window.devicePixelRatio || 1;
  if (!W || !H) return;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
  }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const pw = W - PAD.l - PAD.r, ph = H - PAD.t - PAD.b;
  if (P.off && S.data[P.v.id]) { ctx.imageSmoothingEnabled = false; ctx.drawImage(P.off, PAD.l, PAD.t, pw, ph); }

  ctx.save();
  ctx.font = '11px Inter, system-ui, sans-serif';
  ctx.fillStyle = rgba(S.col.ink2);
  ctx.strokeStyle = rgba(S.col.ink, 0.16);
  ctx.lineWidth = 1;
  const latStep = S.latSpan > 90 ? 30 : S.latSpan > 30 ? 10 : 5;
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let la = Math.ceil((S.north - S.latSpan) / latStep) * latStep; la <= S.north; la += latStep) {
    const y = PAD.t + Math.round(latToY(la, ph)) + 0.5;
    if (y < PAD.t + 2 || y > PAD.t + ph - 2) continue;
    ctx.beginPath(); ctx.moveTo(PAD.l, y); ctx.lineTo(PAD.l + pw, y); ctx.stroke();
    if (ph > 160 || la % 60 === 0) ctx.fillText(la === 0 ? 'Eq' : `${Math.abs(la)}°${la > 0 ? 'N' : 'S'}`, PAD.l - 5, y);
  }
  const lonStep = S.span > 180 ? (pw > 560 ? 30 : 60) : S.span > 60 ? 20 : 10;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let lo = Math.ceil(S.west / lonStep) * lonStep; lo <= S.west + S.span; lo += lonStep) {
    const x = PAD.l + Math.round((lo - S.west) / S.span * pw) + 0.5;
    if (x < PAD.l + 2 || x > PAD.l + pw - 2) continue;
    ctx.beginPath(); ctx.moveTo(x, PAD.t); ctx.lineTo(x, PAD.t + ph); ctx.stroke();
    if (pw > 360 || (lo / lonStep) % 2 === 0) ctx.fillText(lonTick(lo), x, PAD.t + ph + 5);
  }
  ctx.strokeStyle = rgba(S.col.axis);
  ctx.strokeRect(PAD.l + 0.5, PAD.t + 0.5, pw - 1, ph - 1);

  drawRegions(ctx, pw, ph);

  // the cursor's location, mirrored onto the other map(s)
  if (S.hoverCell && S.hoverCell.from !== P) {
    const x = PAD.l + lonToX(S.hoverCell.lon, pw), y = PAD.t + latToY(S.hoverCell.lat, ph);
    ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.lineWidth = 3; ctx.strokeStyle = rgba(S.col.bg); ctx.stroke();
    ctx.lineWidth = 1.5; ctx.strokeStyle = rgba(S.col.ink); ctx.stroke();
  }
  if (S.pt) {
    const x = PAD.l + lonToX(S.pt.lon, pw), y = PAD.t + latToY(S.pt.lat, ph);
    ctx.beginPath(); ctx.arc(x, y, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = rgba(S.col.ink); ctx.fill();
    ctx.lineWidth = 2.5; ctx.strokeStyle = rgba(S.col.bg); ctx.stroke();
  }
  ctx.restore();
}
const redrawMaps = () => { for (const P of S.panels) drawMap(P); };

function drawColourbar(P) {
  const v = P.v, c = P.cbar;
  c.width = 512; c.height = 1;
  const ctx = c.getContext('2d'), im = ctx.createImageData(512, 1);
  for (let x = 0; x < 512; x++) {
    const k = Math.round(x / 511 * 1023) * 3;
    im.data.set([P.lut[k], P.lut[k+1], P.lut[k+2], 255], x * 4);
  }
  ctx.putImageData(im, 0, 0);
  const e = v.encoding;
  P.cticks.textContent = '';
  for (const t of ticksFor(v, e.emin, e.emax, P.fig.clientWidth < 420 ? 4 : 6)) {
    const pos = (t - e.emin) / (e.emax - e.emin);
    const s = document.createElement('span');
    s.style.left = (pos * 100) + '%';
    if (pos < 0.03) s.className = 'first'; else if (pos > 0.97) s.className = 'last';
    const val = toReal(v, t);
    s.textContent = (v.colormap === 'diverging' && val > 0 ? '+' : '') + tickText(val);
    P.cticks.appendChild(s);
  }
  P.units.textContent = (v.units ? v.units : '') + (v.scale === 'log' ? ', log scale' : '');
}

/* hover: tooltip on the map under the cursor lists every panel's value */
function hoverAt(P, px, py) {
  const cell = cellAt(P, px, py);
  if (!cell) { S.hoverCell = null; P.tip.hidden = true; redrawMaps(); return; }
  S.hoverCell = {...cell, from: P, px, py};
  const tip = P.tip;
  tip.textContent = '';
  const seen = new Set();
  for (const Q of S.panels) {
    if (seen.has(Q.v.id)) continue;
    seen.add(Q.v.id);
    const line = document.createElement('div');
    const b = document.createElement('b');
    b.textContent = qText(Q.v, qAt(Q.v, cell, S.t));
    line.append(S.panels.length > 1 ? (Q.v.tip_name || shortName(Q.v)) + ': ' : '', b);
    tip.appendChild(line);
  }
  const foot = document.createElement('div');
  foot.className = 'tipfoot';
  foot.textContent = `${latText(cell.lat)}, ${lonText(cell.lon)} · ${S.m.times[S.t]}`;
  tip.appendChild(foot);
  tip.hidden = false;
  const W = P.fig.clientWidth, tw = tip.offsetWidth, th = tip.offsetHeight;
  tip.style.left = (px + 14 + tw > W ? px - 14 - tw : px + 14) + 'px';
  tip.style.top = Math.max(0, py - th - 8) + 'px';
  redrawMaps();
}
const shortName = v => v.short_name || v.name.replace(/\s*\(.*\)\s*$/, '');

/* ---------- time series ----------
   A "group" is a stack of small charts (one per variable shown) sharing an x axis:
   one group for the clicked point, one per region in site.regions. */
function series(v) {                       // clicked point, transformed space
  const g = S.m.grid, arr = S.data[v.id], n = g.nlat * g.nlon, e = v.encoding, out = [];
  if (!arr || !S.pt) return null;
  for (let t = 0; t < S.m.times.length; t++) {
    const q = arr[t * n + S.pt.j * g.nlon + S.pt.i];
    out.push(q === e.missing ? NaN : qToT(v, q));
  }
  return out;
}

/* area-weighted (cos lat) mean over a lat/lon box, averaged in real units, ignoring missing cells */
function regionCells(R) {
  if (R.cells) return R.cells;
  const g = S.m.grid, cells = [], [s, n] = R.lat, [w, e] = R.lon;
  const full = e - w >= 360 - 1e-9;   // a band right round the globe
  const inLon = lo => { if (full) return true; const a = ((lo - w) % 360 + 360) % 360, span = ((e - w) % 360 + 360) % 360; return a <= span + 1e-9; };
  for (let j = 0; j < g.nlat; j++) {
    const la = g.lat0 - j * g.dlat;
    if (la < s - 1e-9 || la > n + 1e-9) continue;
    const wt = Math.cos(la * Math.PI / 180);
    for (let i = 0; i < g.nlon; i++) if (inLon(g.lon0 + i * g.dlon)) cells.push(j * g.nlon + i, wt);
  }
  return (R.cells = cells);
}
function regionSeries(R, v) {
  R.cache = R.cache || {};
  if (R.cache[v.id]) return R.cache[v.id];
  const arr = S.data[v.id];
  if (!arr) return null;
  const g = S.m.grid, n = g.nlat * g.nlon, e = v.encoding, cells = regionCells(R), out = [];
  for (let t = 0; t < S.m.times.length; t++) {
    let sum = 0, wsum = 0;
    for (let k = 0; k < cells.length; k += 2) {
      const q = arr[t * n + cells[k]];
      if (q === e.missing) continue;
      sum += toReal(v, qToT(v, q)) * cells[k + 1]; wsum += cells[k + 1];
    }
    const m = wsum ? sum / wsum : NaN;
    out.push(v.scale === 'log' ? (m > 0 ? Math.log10(m) : NaN) : m);
  }
  return (R.cache[v.id] = out);
}

/* Time-series specs. Preferred: map_sets[i].timeseries = [{title, series: [entries]}], so the charts
   follow the selected option. Older forms: site.timeseries [{title, left, right}], else one chart per map. */
function tsSpecs() {
  const st = S.sets[S.setIdx], title = t => typeof t === 'string' ? t : t ? (t[S.mode] ?? t.abs ?? '') : '';
  if (st && Array.isArray(st.timeseries) && st.timeseries.length)
    return st.timeseries.map(t => ({title: title(t.title), vars: (t.series || []).map(e => byId(resolve(e))).filter(Boolean)}))
                        .filter(t => t.vars.length);
  const ts = S.m.site && S.m.site.timeseries;
  if (Array.isArray(ts) && ts.length)
    return ts.map(t => ({title: title(t.title), vars: [byId(t.left), t.right ? byId(t.right) : null].filter(Boolean)})).filter(t => t.vars.length);
  const out = [];
  for (const P of S.panels) if (!out.some(t => t.vars[0] === P.v)) out.push({title: '', vars: [P.v]});
  return out;
}
const specVars = () => { const out = []; for (const t of tsSpecs()) for (const v of t.vars) if (!out.includes(v)) out.push(v); return out; };

function makeGroup(wrap, table, fn, emptyMsg) {
  return {wrap, table, fn, emptyMsg, blocks: []};
}

function drawGroup(G) {
  const specs = tsSpecs(), sig = specs.map(t => t.title + ':' + t.vars.map(v => v.id).join(',')).join('|');
  if (G.sig !== sig) {
    G.sig = sig;
    G.wrap.textContent = '';
    G.blocks = specs.map(() => {
      const b = document.createElement('div');
      b.className = 'tsblock';
      b.innerHTML = '<div class="tshead"><h3></h3><div class="legend"></div></div>' +
        '<div class="fig ts"><svg role="img"></svg><div class="tip" hidden></div></div>';
      G.wrap.appendChild(b);
      const T = {h3: b.querySelector('h3'), legend: b.querySelector('.legend'), svg: b.querySelector('svg'), tip: b.querySelector('.tip')};
      T.svg.addEventListener('pointermove', e => tsHover(G, T, e));
      T.svg.addEventListener('pointerleave', () => {
        for (const U of G.blocks) { U.tip.hidden = true; const h = U.svg.querySelector('.hov'); if (h) h.innerHTML = ''; }
      });
      return T;
    });
  }
  specs.forEach((sp, k) => drawPanelTS(G.blocks[k], sp, G, k === specs.length - 1));
}
function drawTS() { for (const G of S.groups) drawGroup(G); }

const unitText = v => v.units ? ` (${v.units})` : '';
const colourOf = (v, k) => 's' + (v.ts_color || k + 1);
/* y domain + ticks for one series, in transformed space */
function axisFor(v, ys) {
  const fin = ys.filter(Number.isFinite);
  let lo = Math.min(...fin), hi = Math.max(...fin);
  const c = v.colormap === 'diverging' ? (v.diverging_center ?? 0) : null;
  if (c !== null) { lo = Math.min(lo, c); hi = Math.max(hi, c); }
  if (hi - lo < 1e-9) { const d = v.scale === 'log' ? 0.05 : 0.5 * Math.max(1e-3, Math.abs(hi) || 1); lo -= d; hi += d; }
  const pad = (hi - lo) * 0.08;
  return {v, c, lo: lo - pad, hi: hi + pad};
}
function finishAxis(A) {
  A.ticks = ticksFor(A.v, A.lo, A.hi, 4);
  A.lo = Math.min(A.lo, A.ticks[0]); A.hi = Math.max(A.hi, A.ticks[A.ticks.length - 1]);
}
/* two anomaly axes: make each symmetric about its centre (0), so the zero lines coincide
   and each series still fills at least half the height */
function alignCentres(A, B) {
  for (const X of [A, B]) {
    const m = Math.max(X.hi - X.c, X.c - X.lo);
    X.lo = X.c - m; X.hi = X.c + m;
  }
}

function drawPanelTS(T, sp, G, showX) {
  const svg = T.svg, W = svg.clientWidth, H = svg.clientHeight, times = S.m.times, n = times.length;
  const units = [];
  for (const v of sp.vars) if (!units.includes(v.units || '') && units.length < 2) units.push(v.units || '');
  const vars = sp.vars.filter(v => units.includes(v.units || ''));
  const side = v => units.indexOf(v.units || '');           // 0 = left axis, 1 = right axis
  const twoAxes = units.length > 1;
  T.vars = vars;
  T.h3.textContent = (sp.title || shortName(vars[0])) + (!twoAxes && units[0] ? ` (${units[0]})` : '');
  T.legend.textContent = '';
  if (vars.length > 1) vars.forEach((v, k) => {
    const it = document.createElement('span');
    it.className = 'lg';
    it.innerHTML = `<i class="sw ${colourOf(v, k)}"></i>`;
    it.append(shortName(v) + (twoAxes ? `${unitText(v)}, ${side(v) ? 'right' : 'left'} axis` : ''));
    T.legend.appendChild(it);
  });
  svg.setAttribute('aria-label', `${vars.map(v => v.name).join(', ')} time series`);
  if (!W) return;
  const msg = m => { svg.innerHTML = `<text class="empty" x="${W/2}" y="${H/2}" text-anchor="middle">${esc(m)}</text>`; T.geom = null; };
  const yss = vars.map(v => G.fn(v));
  if (yss.some(ys => !ys)) return msg(vars.every(v => S.data[v.id]) ? G.emptyMsg : 'Loading…');
  if (yss.every(ys => !ys.some(Number.isFinite))) return msg('No data here');

  const M = {l: 54, r: twoAxes ? 58 : 14, t: 10, b: showX ? 26 : 8}, pw = W - M.l - M.r, ph = H - M.t - M.b;
  // one axis per unit, spanning every series that uses it
  const axes = units.map((u, a) => {
    const vs = vars.filter(v => side(v) === a), all = [];
    vs.forEach(v => yss[vars.indexOf(v)].forEach(y => all.push(y)));
    return all.some(Number.isFinite) ? axisFor(vs[0], all) : null;
  });
  axes.forEach(A => A && finishAxis(A));
  if (axes.length === 2 && axes[0] && axes[1] && axes[0].c !== null && axes[1].c !== null) {
    alignCentres(axes[0], axes[1]);
    axes.forEach(A => { A.ticks = ticksFor(A.v, A.lo, A.hi, 4).filter(t => t >= A.lo - 1e-9 && t <= A.hi + 1e-9); });
  }
  const X = i => M.l + (n > 1 ? i / (n - 1) : 0.5) * pw;
  const mkY = A => y => M.t + (1 - (y - A.lo) / (A.hi - A.lo)) * ph;
  const axY = axes.map(A => A ? mkY(A) : null);
  const Ys = vars.map(v => axY[side(v)]);
  const tl = (A, t) => (A.c !== null && toReal(A.v, t) > 0 ? '+' : '') + tickText(toReal(A.v, t));

  let s = '';
  if (S.fcIndex > 0) {
    const x0 = (X(S.fcIndex - 1) + X(S.fcIndex)) / 2;
    s += `<rect class="fcband" x="${x0}" y="${M.t}" width="${M.l + pw - x0}" height="${ph}"/>` +
         `<text class="fclab" x="${x0 + 6}" y="${M.t + ph - 6}">Forecast</text>`;
  }
  const A0 = axes[0] || axes[1], Y0 = axY[0] || axY[1];
  for (const t of A0.ticks) s += `<line class="grid" x1="${M.l}" x2="${M.l + pw}" y1="${Y0(t)}" y2="${Y0(t)}"/>`;
  axes.forEach((A, k) => {
    if (!A) return;
    const Y = axY[k], right = k === 1, x = right ? M.l + pw + 8 : M.l - 8;
    for (const t of A.ticks) {
      s += `<text x="${x}" y="${Y(t)}" dy="0.32em" text-anchor="${right ? 'start' : 'end'}">${esc(tl(A, t))}</text>`;
      if (right) s += `<line class="axis" x1="${M.l + pw}" x2="${M.l + pw + 4}" y1="${Y(t)}" y2="${Y(t)}"/>`;
    }
  });
  if (A0.c !== null) s += `<line class="axis" x1="${M.l}" x2="${M.l + pw}" y1="${Y0(A0.c)}" y2="${Y0(A0.c)}"/>`;
  s += `<line class="axis" x1="${M.l}" x2="${M.l + pw}" y1="${M.t + ph}" y2="${M.t + ph}"/>`;
  if (twoAxes) s += `<line class="axis" x1="${M.l + pw}" x2="${M.l + pw}" y1="${M.t}" y2="${M.t + ph}"/>`;
  if (showX) {
    const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(pw / 80))));
    for (let i = 0; i < n; i += every)
      s += `<text x="${X(i)}" y="${M.t + ph + 18}" text-anchor="${i === 0 ? 'start' : 'middle'}">${esc(times[i])}</text>`;
  }
  s += `<line class="now" x1="${X(S.t)}" x2="${X(S.t)}" y1="${M.t}" y2="${M.t + ph}"/>`;
  yss.forEach((ys, k) => {
    const Y = Ys[k];
    if (!Y) return;
    let d = '', pen = false, nPts = 0;
    ys.forEach((y, i) => { if (Number.isFinite(y)) { d += `${pen ? 'L' : 'M'}${X(i).toFixed(1)},${Y(y).toFixed(1)}`; pen = true; nPts++; } else pen = false; });
    const cl = colourOf(vars[k], k);
    s += `<path class="line ${cl}" d="${d}"/>`;
    if (nPts === 1) ys.forEach((y, i) => { if (Number.isFinite(y)) s += `<circle class="dot ${cl}" cx="${X(i)}" cy="${Y(y)}" r="3.5"/>`; });
    if (Number.isFinite(ys[S.t])) s += `<circle class="dot ${cl}" cx="${X(S.t)}" cy="${Y(ys[S.t])}" r="5"/>`;
  });
  s += `<g class="hov"></g><rect x="${M.l}" y="${M.t}" width="${pw}" height="${ph}" fill="transparent"/>`;
  svg.innerHTML = s;
  T.geom = {X, Ys, M, pw, ph, n, yss};
}

function tsHover(G, T, e) {
  if (!T.geom) return;
  const r = T.svg.getBoundingClientRect(), g0 = T.geom;
  const i = Math.max(0, Math.min(g0.n - 1, Math.round((e.clientX - r.left - g0.M.l) / g0.pw * (g0.n - 1))));
  for (const U of G.blocks) {
    const h = U.svg.querySelector('.hov');
    U.tip.hidden = U !== T;
    if (!h || !U.geom) continue;
    const x = U.geom.X(i);
    let s = `<line class="cross" x1="${x}" x2="${x}" y1="${U.geom.M.t}" y2="${U.geom.M.t + U.geom.ph}"/>`;
    U.geom.yss.forEach((ys, k) => {
      if (U.geom.Ys[k] && Number.isFinite(ys[i])) s += `<circle class="dot ${colourOf(U.vars[k], k)}" cx="${x}" cy="${U.geom.Ys[k](ys[i])}" r="4.5"/>`;
    });
    h.innerHTML = s;
  }
  const tip = T.tip;
  tip.textContent = '';
  T.vars.forEach((v, k) => {
    const y = g0.yss[k][i], line = document.createElement('div'), b = document.createElement('b');
    const sw = document.createElement('i'); sw.className = `sw ${colourOf(v, k)}`;
    b.textContent = Number.isFinite(y) ? fmt(v, toReal(v, y)) + (v.units ? ' ' + v.units : '') : 'No data';
    line.append(sw, shortName(v) + ': ', b);
    tip.appendChild(line);
  });
  const foot = document.createElement('div');
  foot.className = 'tipfoot';
  foot.textContent = S.m.times[i] + (S.fcIndex >= 0 && i >= S.fcIndex ? ' · forecast' : '');
  tip.appendChild(foot);
  tip.hidden = false;
  const x = g0.X(i), tw = tip.offsetWidth;
  tip.style.left = (x + 12 + tw > r.width ? x - 12 - tw : x + 12) + 'px';
  tip.style.top = '0px';
}

function fillTable(G) {
  const tb = G.table, vars = specVars();
  tb.textContent = '';
  const cols = vars.map(v => G.fn(v));
  if (!cols.some(Boolean)) return;
  const head = tb.insertRow();
  const add = (t, cl) => { const th = document.createElement('th'); th.textContent = t; if (cl) th.className = cl; head.appendChild(th); };
  add('Month');
  vars.forEach(v => add(shortName(v) + (v.units ? ` (${v.units})` : ''), 'n'));
  S.m.times.forEach((label, i) => {
    const r = tb.insertRow();  // one row per month
    r.insertCell().textContent = label + (S.fcIndex >= 0 && i >= S.fcIndex ? ' (forecast)' : '');
    vars.forEach((v, k) => {
      const c = r.insertCell(), y = cols[k] ? cols[k][i] : NaN;
      c.className = 'n';
      c.textContent = Number.isFinite(y) ? fmt(v, toReal(v, y)) : 'no data';
    });
  });
}
const fillTables = () => { for (const G of S.groups) fillTable(G); };

function updateTSText() {
  $('tstitle').textContent = S.pt ? `Time series at ${latText(S.pt.lat)}, ${lonText(S.pt.lon)}` : 'Time series';
  $('tssub').textContent = S.pt ? 'Monthly values at the model grid cell you picked. The dashed line marks the month shown on the maps.' : '';
}

const boxText = R => `${latText(R.lat[1]).replace('.0', '')}–${latText(R.lat[0]).replace('.0', '')}, ` +
                     `${lonText(R.lon[0]).replace('.0', '')}–${lonText(R.lon[1]).replace('.0', '')}`;
function buildRegions(regions) {
  const host = $('regions');
  for (const R of regions) {
    if (R.timeseries === false) continue;   // outline only (e.g. used by the summary panel)
    const sec = document.createElement('section');
    sec.className = 'tscard';
    sec.innerHTML = '<h2></h2><p class="vdesc"></p><div class="plots"></div>' +
      '<details class="tbl"><summary>Show values as a table</summary><div class="scroll"><table></table></div></details>';
    sec.querySelector('h2').textContent = R.title || `${R.name} region`;
    sec.querySelector('.vdesc').textContent = R.description ||
      `Area-weighted monthly mean over ${boxText(R)} (the dashed box on the maps), using ocean cells with data.`;
    host.appendChild(sec);
    S.groups.push(makeGroup(sec.querySelector('.plots'), sec.querySelector('table'), v => regionSeries(R, v), 'No data in this box'));
  }
}


/* ---------- regional summary: period-mean anomalies as grouped bars ----------
   site.summary = {region, title, description, periods: [{name, from, to, phase}],
                   charts: [{title, series: [ids]}]} */
const monthIdx = label => S.m.times.indexOf(label);
const periodSpan = pd => { const [m0, y0] = pd.from.split(' '), [m1, y1] = pd.to.split(' '); return y0 === y1 ? `${m0}–${m1} ${y1}` : `${pd.from}–${pd.to}`; };
function summaryStats(Sm) {
  const cfg = Sm.cfg, R = Sm.R;
  return cfg.charts.map(ch => {
    const vars = ch.series.map(byId).filter(Boolean);
    const rows = cfg.periods.map(pd => {
      const i0 = monthIdx(pd.from), i1 = monthIdx(pd.to), n = i1 - i0 + 1;
      return vars.map(v => {
        const ys = S.data[v.id] ? regionSeries(R, v) : null;
        if (!ys) return {v, val: null, used: 0, n, loading: true};
        const vals = ys.slice(i0, i1 + 1).map(y => toReal(v, y)).filter(Number.isFinite);
        return {v, val: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null, used: vals.length, n};
      });
    });
    return {title: ch.title, vars, rows};
  });
}
function buildSummary(Sm) {
  const cfg = Sm.cfg, R = Sm.R;
  const host = document.createElement('section');
  host.className = 'tscard';
  $('summaries').appendChild(host);
  Sm.host = host;
  host.innerHTML = '<h2></h2><p class="vdesc"></p><div class="sumgrid"></div>' +
    '<details class="tbl"><summary>Show values as a table</summary><div class="scroll"><table></table></div></details>';
  host.querySelector('h2').textContent = cfg.title || `${R.name}: chlorophyll anomalies by period`;
  host.querySelector('.vdesc').textContent = cfg.description ||
    `Mean anomaly over each period, averaged over ${boxText(R)} (the dashed box on the maps).`;
  const grid = host.querySelector('.sumgrid');
  Sm.charts = cfg.charts.map(() => {
    const b = document.createElement('div');
    b.className = 'sumchart';
    b.innerHTML = '<div class="tshead"><h3></h3><div class="legend"></div></div><div class="fig bars"><svg role="img"></svg><div class="tip" hidden></div></div>';
    grid.appendChild(b);
    return {h3: b.querySelector('h3'), legend: b.querySelector('.legend'), svg: b.querySelector('svg'), tip: b.querySelector('.tip'), fig: b.querySelector('.fig')};
  });
}
function drawSummary() { for (const Sm of S.summaries) drawOneSummary(Sm); }
function drawOneSummary(Sm) {
  if (!Sm.charts) return;
  const stats = summaryStats(Sm), periods = Sm.cfg.periods;
  stats.forEach((st, c) => {
    const C = Sm.charts[c], svg = C.svg, W = svg.clientWidth, H = svg.clientHeight;
    const units = st.vars[0] ? st.vars[0].units || '' : '';
    C.h3.textContent = st.title + (units ? ` (${units})` : '');
    C.legend.textContent = '';
    if (st.vars.length > 1) st.vars.forEach((v, k) => {
      const it = document.createElement('span'); it.className = 'lg';
      it.innerHTML = `<i class="sq ${colourOf(v, k)}"></i>`; it.append(shortName(v)); C.legend.appendChild(it);
    });
    svg.setAttribute('aria-label', `${st.title} by period: bar chart`);
    if (!W) return;
    if (st.rows.some(r => r.some(x => x.loading))) { svg.innerHTML = `<text class="empty" x="${W/2}" y="${H/2}" text-anchor="middle">Loading…</text>`; return; }
    const narrow = W < 460;
    const M = {l: narrow ? 40 : 46, r: 4, t: 22, b: narrow ? 26 : 44}, pw = W - M.l - M.r, ph = H - M.t - M.b;
    const vals = st.rows.flat().map(x => x.val).filter(Number.isFinite);
    let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
    const pad = (hi - lo || 1) * 0.18; if (lo < 0) lo -= pad; if (hi > 0) hi += pad;
    const ticks = niceTicks(lo, hi, 4);
    lo = Math.min(lo, ticks[0]); hi = Math.max(hi, ticks[ticks.length - 1]);
    const Y = y => M.t + (1 - (y - lo) / (hi - lo)) * ph;
    const gw = pw / periods.length, nb = st.vars.length, bw = Math.min(46, (gw - (narrow ? 6 : 18)) / nb);
    const fmtV = (v, x) => (x > 0 ? '+' : '') + (v.units === '%' ? x.toFixed(1) : Math.abs(x) >= 10 ? x.toFixed(0) : Math.abs(x) >= 1 ? x.toFixed(1) : x.toFixed(3));
    let s = '';
    periods.forEach((pd, i) => { if (pd.phase === 'Forecast') s += `<rect class="fcband" x="${M.l + i * gw}" y="${M.t - 18}" width="${gw}" height="${ph + 18}"/>`; });
    for (const t of ticks) s += `<line class="grid" x1="${M.l}" x2="${M.l + pw}" y1="${Y(t)}" y2="${Y(t)}"/>` +
      `<text x="${M.l - 8}" y="${Y(t)}" dy="0.32em" text-anchor="end">${esc((t > 0 ? '+' : '') + tickText(t))}</text>`;
    s += `<line class="axis" x1="${M.l}" x2="${M.l + pw}" y1="${Y(0)}" y2="${Y(0)}"/>`;
    const hits = [];
    periods.forEach((pd, i) => {
      const gx = M.l + i * gw, x0 = gx + (gw - bw * nb) / 2;
      st.rows[i].forEach((x, k) => {
        const bx = x0 + k * bw + 1, w = bw - 2;
        if (!Number.isFinite(x.val)) {
          hits.push({x: bx, w, y: M.t, h: ph, i, k}); return;
        }
        const y0 = Y(0), y1 = Y(x.val), top = Math.min(y0, y1), h = Math.max(1, Math.abs(y1 - y0));
        const partial = x.used < x.n;   // e.g. a series that ends part-way through the period
        s += `<rect class="bar ${colourOf(x.v, k)}${partial ? ' partial' : ''}" x="${bx}" y="${top}" width="${w}" height="${h}" rx="3"/>`;
        const ly = x.val >= 0 ? top - 5 : top + h + 13;
        s += `<text class="barlab${narrow ? ' sm' : ''}" x="${bx + w / 2}" y="${ly}" text-anchor="middle">${esc(fmtV(x.v, x.val))}</text>`;
        if (partial) s += `<text class="partlab" x="${bx + w / 2}" y="${ly + (x.val >= 0 ? -13 : 13)}" text-anchor="middle">${x.used} of ${x.n} mo</text>`;
        hits.push({x: bx, w, y: M.t, h: ph, i, k});
      });
      s += narrow
        ? `<text x="${gx + gw / 2}" y="${M.t + ph + 17}" text-anchor="middle" class="plab sm">${esc(pd.short || pd.name)}</text>`
        : `<text x="${gx + gw / 2}" y="${M.t + ph + 17}" text-anchor="middle" class="plab">${esc(pd.name)}</text>` +
          `<text x="${gx + gw / 2}" y="${M.t + ph + 33}" text-anchor="middle">${esc(periodSpan(pd))}</text>`;
    });
    const firstFc = periods.findIndex(p => p.phase === 'Forecast');
    if (firstFc > 0) s += `<text class="fclab" x="${M.l + firstFc * gw + 6}" y="${M.t - 6}">Forecast</text><text class="fclab" x="${M.l + 6}" y="${M.t - 6}">Nowcast</text>`;
    svg.innerHTML = s + hits.map((h, n) => `<rect class="hit" data-n="${n}" x="${h.x}" y="${h.y}" width="${h.w}" height="${h.h}" fill="transparent"/>`).join('');
    svg.onpointermove = e => {
      const t = e.target.closest('.hit');
      if (!t) { C.tip.hidden = true; return; }
      const h = hits[+t.dataset.n], x = st.rows[h.i][h.k], pd = periods[h.i];
      C.tip.textContent = '';
      const b = document.createElement('b');
      b.textContent = Number.isFinite(x.val) ? fmtV(x.v, x.val) + (x.v.units ? ' ' + x.v.units : '') : 'No data';
      const l1 = document.createElement('div'); l1.append(shortName(x.v) + ': ', b);
      const l2 = document.createElement('div'); l2.className = 'tipfoot';
      l2.textContent = `${pd.name} · ${pd.from}–${pd.to}` + (Number.isFinite(x.val) && x.used < x.n ? ` · ${x.used} of ${x.n} months` : '');
      C.tip.append(l1, l2); C.tip.hidden = false;
      const r = svg.getBoundingClientRect(), tw = C.tip.offsetWidth, px = h.x + h.w / 2;
      C.tip.style.left = Math.max(0, Math.min(r.width - tw, px - tw / 2)) + 'px';
      C.tip.style.top = '0px';
    };
    svg.onpointerleave = () => { C.tip.hidden = true; };
  });
  // table
  const tb = Sm.host.querySelector('table');
  tb.textContent = '';
  const head = tb.insertRow();
  const th = (t, cl) => { const e = document.createElement('th'); e.textContent = t; if (cl) e.className = cl; head.appendChild(e); };
  th('Period'); th('Months');
  stats.forEach(st => st.vars.forEach(v => th(`${shortName(v)} ${st.title.toLowerCase()}${v.units ? ` (${v.units})` : ''}`, 'n')));
  periods.forEach((pd, i) => {
    const r = tb.insertRow();
    r.insertCell().textContent = `${pd.name} (${pd.phase.toLowerCase()})`;
    r.insertCell().textContent = `${pd.from}–${pd.to}`;
    stats.forEach(st => st.rows[i].forEach(x => {
      const c = r.insertCell(); c.className = 'n';
      c.textContent = Number.isFinite(x.val) ? (x.val > 0 ? '+' : '') + x.val.toFixed(x.v.units === '%' || Math.abs(x.val) >= 1 ? 1 : 3) +
        (x.used < x.n ? ` (${x.used} of ${x.n} months)` : '') : '–';
    }));
  });
}

/* region outlines on a map */
function drawRegions(ctx, pw, ph) {
  for (const R of S.regions) {
    if (R.show_on_map === false) continue;
    const [s, n] = R.lat, [w, e] = R.lon;
    const y0 = PAD.t + latToY(n, ph), y1 = PAD.t + latToY(s, ph);
    const width = ((((e - w) % 360) + 360) % 360) / S.span * pw;
    const x0 = PAD.l + lonToX(w, pw);
    const pieces = x0 + width <= PAD.l + pw + 0.5 ? [[x0, width]] : [[x0, PAD.l + pw - x0], [PAD.l, x0 + width - PAD.l - pw]];
    ctx.save();
    ctx.beginPath(); ctx.rect(PAD.l, PAD.t, pw, ph); ctx.clip();
    for (const [x, wd] of pieces) {
      ctx.setLineDash([]); ctx.lineWidth = 3.5; ctx.strokeStyle = rgba(S.col.bg, 0.9); ctx.strokeRect(x, y0, wd, y1 - y0);
      ctx.setLineDash([4, 3]); ctx.lineWidth = 1.5; ctx.strokeStyle = rgba(S.col.ink); ctx.strokeRect(x, y0, wd, y1 - y0);
    }
    ctx.setLineDash([]);
    ctx.font = '600 11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.lineWidth = 3; ctx.strokeStyle = rgba(S.col.bg, 0.9); ctx.strokeText(R.name, pieces[0][0] + 1, y0 - 3);
    ctx.fillStyle = rgba(S.col.ink); ctx.fillText(R.name, pieces[0][0] + 1, y0 - 3);
    ctx.restore();
  }
}

/* ---------- controls ---------- */
function setT(t) {
  S.t = t;
  $('slider').value = t;
  $('date').textContent = S.m.times[t];
  $('fc').hidden = !(S.fcIndex >= 0 && t >= S.fcIndex);
  for (const P of S.panels) { paintFrame(P); drawMap(P); }
  drawTS();
  if (S.hoverCell) hoverAt(S.hoverCell.from, S.hoverCell.px, S.hoverCell.py);
}
function setPlaying(on) {
  S.playing = on;
  $('play').setAttribute('aria-label', on ? 'Pause animation' : 'Play animation');
  $('playicon').setAttribute('d', on ? 'M6 4.5h4.5v15H6zM13.5 4.5H18v15h-4.5z' : 'M7 4.5v15l12-7.5z');
  if (on) { S.last = 0; requestAnimationFrame(tick); }
}
function tick(ts) {
  if (!S.playing) return;
  if (ts - S.last >= 1000 / S.fps) { S.last = ts; setT((S.t + 1) % S.m.times.length); }
  requestAnimationFrame(tick);
}
function pickPoint(cell) {
  S.pt = cell;
  updateTSText(); redrawMaps(); drawGroup(S.groups[0]); fillTable(S.groups[0]);
}

async function init() {
  let m;
  try {
    const r = await fetch('data/manifest.json', {cache: 'no-cache'});
    if (!r.ok) throw new Error(r.status);
    m = await r.json();
  } catch (e) {
    $('date').textContent = '';
    $('maps').textContent = 'Could not load data/manifest.json. Serve this folder over http (python -m http.server) or check the file exists.';
    return;
  }
  S.m = m;
  const site = m.site || {};
  if (site.title) { $('title').textContent = site.title; document.title = site.title; }
  const sub = $('subtitle');
  sub.textContent = '';
  String(site.subtitle || '').split('\n').filter(x => x.trim()).forEach(par => {
    const el = document.createElement('p'); el.textContent = par; sub.appendChild(el);
  });
  $('demo').hidden = !site.demo;
  $('about').textContent = site.about || '';
  if (site.technical_note) { $('technote-text').textContent = site.technical_note; $('technote').hidden = false; }
  const authors = Array.isArray(site.authors) && site.authors.length ? site.authors
                : site.author ? [{name: site.author, url: site.author_url}] : [];
  const by = $('byline');
  authors.forEach((au, k) => {
    if (k) by.append(k === authors.length - 1 ? (authors.length > 2 ? ', and ' : ' and ') : ', ');
    if (au.url && /^https?:\/\//.test(au.url)) {
      const a = document.createElement('a'); a.href = au.url; a.textContent = au.name; by.appendChild(a);
    } else by.append(au.name || '');
  });
  const authorNames = authors.map(au => au.name).join(', ');
  $('foot').textContent = `${authorNames ? authorNames + ' · ' : ''}${m.times.length} time steps, ${m.grid.nlat} × ${m.grid.nlon} grid (${m.grid.dlat}° × ${m.grid.dlon}°).`;
  S.fcIndex = site.forecast_start ? m.times.indexOf(site.forecast_start) : -1;
  S.center = Number(site.center_lon) || 0;
  if (Math.abs(S.center) >= 1) S.pacific = S.center;
  readColours();

  S.modes = (Array.isArray(site.anomaly_modes) ? site.anomaly_modes : [])
    .map(md => ({id: String(md.id || '').replace(/[^A-Za-z0-9-]/g, '-'), name: md.name || md.id})).filter(md => md.id);
  if (S.modes.length) S.mode = S.modes[0].id;
  S.sets = (Array.isArray(site.map_sets) ? site.map_sets : [])
    .map(st => ({...st, id: String(st.id || '').replace(/[^A-Za-z0-9-]/g, '-'), name: st.name || ''}))
    .filter(st => setVars(st).length);
  const fromHash = parseHash();
  if (fromHash) { S.setIdx = fromHash.k; S.mode = fromHash.mode; }
  const ids = S.sets.length ? setVars(S.sets[S.setIdx]).map(v => v.id)
            : Array.isArray(site.panels) && site.panels.length ? site.panels : m.variables.slice(0, 2).map(v => v.id);
  const chosen = ids.map(byId).filter(Boolean);
  if (!chosen.length) chosen.push(m.variables[0]);
  const maps = $('maps');
  maps.style.setProperty('--cols', Math.min(chosen.length, 3));
  chosen.forEach((v, k) => { const P = makePanel(v, k); S.panels.push(P); maps.appendChild(P.el); });
  const setsNav = $('sets');
  setsNav.hidden = S.sets.length < 2;
  S.sets.forEach((st, k) => {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.k = String(k); b.textContent = st.name;
    b.setAttribute('aria-pressed', String(k === S.setIdx));
    b.addEventListener('click', () => chooseSet(k));
    setsNav.appendChild(b);
  });
  const modesNav = $('modes');
  modesNav.hidden = S.modes.length < 2;
  if (S.modes.length > 1) {
    const lab = document.createElement('span'); lab.className = 'modelab'; lab.textContent = 'Anomaly:'; modesNav.appendChild(lab);
    for (const md of S.modes) {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset.m = md.id; b.textContent = md.name;
      b.setAttribute('aria-pressed', String(md.id === S.mode));
      b.addEventListener('click', () => chooseMode(md.id));
      modesNav.appendChild(b);
    }
  }
  setupGeom();

  $('slider').max = m.times.length - 1;
  $('date').textContent = m.times[0];
  $('fc').hidden = !(S.fcIndex === 0);

  if (Array.isArray(site.default_point)) {
    const [la, lo] = site.default_point.map(Number), g = m.grid;
    const j = Math.round((g.lat0 - la) / g.dlat), i = ((Math.round((lo - g.lon0) / g.dlon) % g.nlon) + g.nlon) % g.nlon;
    if (j >= 0 && j < g.nlat) S.pt = {i, j, lat: g.lat0 - j * g.dlat, lon: g.lon0 + i * g.dlon};
  }
  S.groups.push(makeGroup($('tsplots'), $('tstable'), v => series(v), 'Click a map to choose a location'));
  S.regions = (Array.isArray(site.regions) ? site.regions : []).filter(R =>
    R && R.name && Array.isArray(R.lat) && Array.isArray(R.lon) && R.lat.length === 2 && R.lon.length === 2);
  buildRegions(S.regions);
  const sums = Array.isArray(site.summary) ? site.summary : site.summary ? [site.summary] : [];
  S.summaries = [];
  for (const cfg of sums) {
    if (!Array.isArray(cfg.periods) || !Array.isArray(cfg.charts)) continue;
    const R = S.regions.find(r => r.name === cfg.region) || S.regions[0];
    cfg.periods = cfg.periods.filter(p => monthIdx(p.from) >= 0 && monthIdx(p.to) >= monthIdx(p.from));
    if (!R || !cfg.periods.length) continue;
    const Sm = {cfg, R};
    buildSummary(Sm);
    S.summaries.push(Sm);
  }
  const need = [...new Set(S.summaries.flatMap(Sm => Sm.cfg.charts.flatMap(c => c.series)))].map(byId).filter(Boolean);
  Promise.all(need.map(v => load(v))).then(drawSummary).catch(() => {});
  updateTSText();
  await Promise.all(S.panels.map(P => setPanelVar(P, P.v)));
  loadTS();
}

/* events */
$('play').addEventListener('click', () => setPlaying(!S.playing));
$('slider').addEventListener('input', e => { setPlaying(false); setT(Number(e.target.value)); });
$('speed').addEventListener('change', e => { S.fps = Number(e.target.value); });
$('center').addEventListener('click', () => {
  S.center = Math.abs(S.center) < 1 ? S.pacific : 0;
  setupGeom();
  for (const P of S.panels) { paintFrame(P); drawMap(P); }
});
document.addEventListener('keydown', e => {
  if (!S.m || e.altKey || e.ctrlKey || e.metaKey) return;
  const tag = e.target.tagName;
  if (e.key === ' ' && !['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'SUMMARY'].includes(tag)) { e.preventDefault(); setPlaying(!S.playing); }
  else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) {
    e.preventDefault(); setPlaying(false);
    const n = S.m.times.length;
    setT((S.t + (e.key === 'ArrowRight' ? 1 : n - 1)) % n);
  }
});
const ro = new ResizeObserver(() => {
  if (S.m) drawSummary();
  if (!S.m) return;
  sizeMaps(); redrawMaps(); drawTS();
  for (const P of S.panels) if (P.lut) drawColourbar(P);
});
ro.observe($('maps')); ro.observe($('tsplots')); ro.observe($('regions')); ro.observe($('summaries'));
const retheme = () => {
  if (!S.m) return;
  readColours();
  for (const P of S.panels) { P.lut = buildLut(P.v); drawColourbar(P); paintFrame(P); drawMap(P); }
  drawTS();
};
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', retheme);
window.addEventListener('hashchange', () => {
  const h = S.m && parseHash();
  if (h && (h.k !== S.setIdx || h.mode !== S.mode)) { S.setIdx = h.k; S.mode = h.mode; applySelection(); }
});
const themeObs = new MutationObserver(retheme);
themeObs.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});

init();
}
