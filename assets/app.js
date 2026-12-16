/* Ocean model explorer - reads data/manifest.json + data/<var>.json (see tools/webdata.py).
   No libraries; everything is drawn on a canvas (map) and in SVG (time series). */
{
'use strict';
const $ = id => document.getElementById(id);
const PAD = {l: 40, r: 6, t: 6, b: 22};            // map frame margins (px)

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
const S = {m: null, v: null, t: 0, playing: false, fps: 4, last: 0, center: 0, pacific: -160,
           pt: null, hover: null, data: {}, pending: {}, lut: null, colMap: null,
           img: null, off: null, octx: null, col: {}};

/* resolve CSS colours (they use light-dark(), so read them through a probe) */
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
    const rgb = fromLab(a.map((x, i) => x + (b[i] - x) * f));
    lut.set(rgb, k * 3);
  }
  return lut;
}

/* ---------- number formatting ---------- */
const decode = (v, q) => {
  const e = v.encoding, t = e.emin + q / (e.missing - 1) * (e.emax - e.emin);
  return v.scale === 'log' ? 10 ** t : t;
};
function fmt(v, x) {
  if (!Number.isFinite(x)) return '–';
  const e = v.encoding;
  if (v.scale === 'log') return String(Number(x.toPrecision(e.bits === 16 ? 3 : 2)));
  const step = (e.emax - e.emin) / (e.missing - 1);
  const d = Math.min(3, Math.max(0, Math.ceil(-Math.log10(step))));
  return x.toFixed(d);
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
/* ticks in transformed space (log10 for log variables), returned as transformed values */
function ticksFor(v, lo, hi, n) {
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
function load(v, showProgress) {
  if (S.data[v.id]) return Promise.resolve(S.data[v.id]);
  if (S.pending[v.id]) return S.pending[v.id];
  S.pending[v.id] = (async () => {
    const res = await fetch('data/' + v.file);
    if (!res.ok) throw new Error(`could not load data/${v.file} (${res.status})`);
    let total = Number(res.headers.get('Content-Length')) || 0;
    const reader = res.body.getReader(), parts = [];
    let got = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      parts.push(value); got += value.length;
      if (got > total) total = 0;   // gzip: header counts compressed bytes
      if (showProgress) $('loading').textContent =
        `Loading ${v.name}… ${(got / 1e6).toFixed(1)}${total ? ' of ' + (total / 1e6).toFixed(1) : ''} MB`;
    }
    const text = new TextDecoder().decode(await new Blob(parts).arrayBuffer());
    const obj = JSON.parse(text);
    let bytes;
    if (typeof Uint8Array.fromBase64 === 'function') bytes = Uint8Array.fromBase64(obj.data);
    else {
      const bin = atob(obj.data);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    }
    const arr = obj.dtype === 'uint16le' ? new Uint16Array(bytes.buffer) : bytes;
    const g = S.m.grid;
    if (arr.length !== S.m.times.length * g.nlat * g.nlon)
      throw new Error(`data/${v.file} has ${arr.length} values; expected time × lat × lon = ${S.m.times.length * g.nlat * g.nlon}`);
    S.data[v.id] = arr;
    return arr;
  })();
  return S.pending[v.id];
}

/* ---------- geometry ---------- */
function setupGeom() {
  const g = S.m.grid;
  S.global = Math.abs(g.nlon * g.dlon - 360) < g.dlon * 0.51;
  S.west = S.global ? S.center - 180 : g.lon0 - g.dlon / 2;
  S.span = S.global ? 360 : g.nlon * g.dlon;
  S.north = g.lat0 + g.dlat / 2;
  S.latSpan = g.nlat * g.dlat;
  S.colMap = new Int32Array(g.nlon);
  for (let x = 0; x < g.nlon; x++) {
    const lon = S.west + (x + 0.5) * g.dlon;
    S.colMap[x] = S.global ? ((Math.round((lon - g.lon0) / g.dlon) % g.nlon) + g.nlon) % g.nlon : x;
  }
  $('center').hidden = !S.global;
  $('center').textContent = Math.abs(S.center) < 1 ? 'Center on Pacific' : 'Center on Atlantic';
  sizeMap();
}
function sizeMap() {
  const fig = $('mapfig'), W = fig.clientWidth;
  const ph = (W - PAD.l - PAD.r) * S.latSpan / S.span;
  fig.style.aspectRatio = 'auto';
  fig.style.height = Math.max(160, Math.round(ph + PAD.t + PAD.b)) + 'px';
}
const lonToX = (lon, pw) => (S.global ? (((lon - S.west) % 360) + 360) % 360 : lon - S.west) / S.span * pw;
const latToY = (lat, ph) => (S.north - lat) / S.latSpan * ph;

function cellAt(px, py) {
  const c = $('map'), pw = c.clientWidth - PAD.l - PAD.r, ph = c.clientHeight - PAD.t - PAD.b;
  const fx = (px - PAD.l) / pw, fy = (py - PAD.t) / ph;
  if (fx < 0 || fx >= 1 || fy < 0 || fy >= 1) return null;
  const g = S.m.grid, x = Math.floor(fx * g.nlon), j = Math.floor(fy * g.nlat);
  const i = S.colMap[x];
  return {i, j, lat: g.lat0 - j * g.dlat, lon: g.lon0 + i * g.dlon};
}

/* ---------- map drawing ---------- */
function paintFrame() {
  const g = S.m.grid, v = S.v, arr = S.data[v.id];
  if (!arr) return;
  if (!S.off) {
    S.off = document.createElement('canvas');
    S.off.width = g.nlon; S.off.height = g.nlat;
    S.octx = S.off.getContext('2d');
    S.img = S.octx.createImageData(g.nlon, g.nlat);
  }
  const d = S.img.data, n = g.nlat * g.nlon, base = S.t * n, miss = v.encoding.missing,
        scale = 1023 / (miss - 1), lut = S.lut, land = S.col.land, cm = S.colMap;
  for (let j = 0, p = 0; j < g.nlat; j++) {
    const row = base + j * g.nlon;
    for (let x = 0; x < g.nlon; x++, p += 4) {
      const q = arr[row + cm[x]];
      if (q === miss) { d[p] = land[0]; d[p+1] = land[1]; d[p+2] = land[2]; }
      else { const k = ((q * scale + 0.5) | 0) * 3; d[p] = lut[k]; d[p+1] = lut[k+1]; d[p+2] = lut[k+2]; }
      d[p+3] = 255;
    }
  }
  S.octx.putImageData(S.img, 0, 0);
}

function draw() {
  const c = $('map'), W = c.clientWidth, H = c.clientHeight, dpr = window.devicePixelRatio || 1;
  if (!W || !H) return;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
  }
  const ctx = c.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  const pw = W - PAD.l - PAD.r, ph = H - PAD.t - PAD.b;
  if (S.off) { ctx.imageSmoothingEnabled = false; ctx.drawImage(S.off, PAD.l, PAD.t, pw, ph); }

  // graticule + labels
  ctx.save();
  ctx.font = '12px Inter, system-ui, sans-serif';
  ctx.fillStyle = rgba(S.col.ink2);
  ctx.strokeStyle = rgba(S.col.ink, 0.18);
  ctx.lineWidth = 1;
  const latStep = S.latSpan > 90 ? 30 : S.latSpan > 30 ? 10 : 5;
  ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
  for (let la = Math.ceil((S.north - S.latSpan) / latStep) * latStep; la <= S.north; la += latStep) {
    const y = PAD.t + Math.round(latToY(la, ph)) + 0.5;
    if (y < PAD.t + 2 || y > PAD.t + ph - 2) continue;
    ctx.beginPath(); ctx.moveTo(PAD.l, y); ctx.lineTo(PAD.l + pw, y); ctx.stroke();
    ctx.fillText(la === 0 ? 'Eq' : `${Math.abs(la)}°${la > 0 ? 'N' : 'S'}`, PAD.l - 6, y);
  }
  const lonStep = S.span > 180 ? (pw > 640 ? 30 : 60) : S.span > 60 ? 20 : 10;
  ctx.textAlign = 'center'; ctx.textBaseline = 'top';
  for (let lo = Math.ceil(S.west / lonStep) * lonStep; lo <= S.west + S.span; lo += lonStep) {
    const x = PAD.l + Math.round((lo - S.west) / S.span * pw) + 0.5;
    if (x < PAD.l + 2 || x > PAD.l + pw - 2) continue;
    ctx.beginPath(); ctx.moveTo(x, PAD.t); ctx.lineTo(x, PAD.t + ph); ctx.stroke();
    if (pw > 420 || (lo / lonStep) % 2 === 0) ctx.fillText(lonTick(lo), x, PAD.t + ph + 5);
  }
  ctx.strokeStyle = rgba(S.col.axis);
  ctx.strokeRect(PAD.l + 0.5, PAD.t + 0.5, pw - 1, ph - 1);

  // selected point
  if (S.pt) {
    const x = PAD.l + lonToX(S.pt.lon, pw), y = PAD.t + latToY(S.pt.lat, ph);
    ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2);
    ctx.fillStyle = rgba(S.col.ink); ctx.fill();
    ctx.lineWidth = 2.5; ctx.strokeStyle = rgba(S.col.bg); ctx.stroke();
  }
  ctx.restore();
}

/* ---------- colour bar ---------- */
function drawColourbar() {
  const v = S.v, c = $('cbar');
  c.width = 512; c.height = 1;
  const ctx = c.getContext('2d'), im = ctx.createImageData(512, 1);
  for (let x = 0; x < 512; x++) {
    const k = Math.round(x / 511 * 1023) * 3;
    im.data.set([S.lut[k], S.lut[k+1], S.lut[k+2], 255], x * 4);
  }
  ctx.putImageData(im, 0, 0);
  const e = v.encoding, wrap = $('cticks');
  wrap.textContent = '';
  for (const t of ticksFor(v, e.emin, e.emax, 6)) {
    const pos = (t - e.emin) / (e.emax - e.emin);
    const s = document.createElement('span');
    s.style.left = (pos * 100) + '%';
    if (pos < 0.03) s.className = 'first'; else if (pos > 0.97) s.className = 'last';
    s.textContent = tickText(v.scale === 'log' ? 10 ** t : t);
    wrap.appendChild(s);
  }
  $('units').textContent = v.units ? `${v.name} (${v.units})${v.scale === 'log' ? ', log scale' : ''}` : v.name;
}

/* ---------- map tooltip ---------- */
function showTip(px, py) {
  const tip = $('tip'), cell = cellAt(px, py), arr = S.data[S.v.id];
  if (!cell || !arr) { tip.hidden = true; return; }
  const g = S.m.grid, q = arr[S.t * g.nlat * g.nlon + cell.j * g.nlon + cell.i], v = S.v;
  tip.textContent = '';
  const b = document.createElement('b');
  if (q === v.encoding.missing) b.textContent = 'No data';
  else {
    const pre = q === 0 ? '≤ ' : q === v.encoding.missing - 1 ? '≥ ' : '';
    b.textContent = pre + fmt(v, decode(v, q)) + (v.units ? ' ' + v.units : '');
  }
  tip.appendChild(b);
  tip.appendChild(document.createElement('br'));
  tip.appendChild(document.createTextNode(`${latText(cell.lat)}, ${lonText(cell.lon)} · ${S.m.times[S.t]}`));
  tip.hidden = false;
  const W = $('mapfig').clientWidth, tw = tip.offsetWidth;
  tip.style.left = (px + 14 + tw > W ? px - 14 - tw : px + 14) + 'px';
  tip.style.top = Math.max(0, py - 44) + 'px';
}

/* ---------- time series ---------- */
function seriesAt() {
  const g = S.m.grid, arr = S.data[S.v.id], n = g.nlat * g.nlon, e = S.v.encoding, out = [];
  if (!arr || !S.pt) return null;
  for (let t = 0; t < S.m.times.length; t++) {
    const q = arr[t * n + S.pt.j * g.nlon + S.pt.i];
    out.push(q === e.missing ? NaN : e.emin + q / (e.missing - 1) * (e.emax - e.emin));
  }
  return out;  // transformed space
}

function drawTS() {
  const svg = $('ts'), W = svg.clientWidth, H = svg.clientHeight, v = S.v;
  if (!W || !v) return;
  const ys = seriesAt(), times = S.m.times, real = t => v.scale === 'log' ? 10 ** t : t;
  const msg = m => { svg.innerHTML = `<text class="empty" x="${W/2}" y="${H/2}" text-anchor="middle">${esc(m)}</text>`; };
  if (!ys) return msg('Click the map to choose a location');
  const fin = ys.filter(Number.isFinite);
  if (!fin.length) return msg('No data at this location (land, ice or outside the model domain)');

  const M = {l: 52, r: 14, t: 12, b: 28}, pw = W - M.l - M.r, ph = H - M.t - M.b;
  let lo = Math.min(...fin), hi = Math.max(...fin);
  const c = v.colormap === 'diverging' ? (v.diverging_center ?? 0) : null;
  if (c !== null) { lo = Math.min(lo, c); hi = Math.max(hi, c); }
  if (hi - lo < 1e-9) { lo -= 0.5 * (v.scale === 'log' ? 0.1 : 1); hi += 0.5 * (v.scale === 'log' ? 0.1 : 1); }
  const padY = (hi - lo) * 0.08; lo -= padY; hi += padY;
  const yt = ticksFor(v, lo, hi, W < 520 ? 4 : 5);
  lo = Math.min(lo, yt[0]); hi = Math.max(hi, yt[yt.length - 1]);
  const n = times.length;
  const X = i => M.l + (n > 1 ? i / (n - 1) : 0.5) * pw;
  const Y = y => M.t + (1 - (y - lo) / (hi - lo)) * ph;

  let s = '';
  for (const t of yt) s += `<line class="grid" x1="${M.l}" x2="${M.l + pw}" y1="${Y(t)}" y2="${Y(t)}"/>` +
    `<text x="${M.l - 8}" y="${Y(t)}" dy="0.32em" text-anchor="end">${esc(tickText(real(t)))}</text>`;
  if (c !== null) s += `<line class="axis" x1="${M.l}" x2="${M.l + pw}" y1="${Y(c)}" y2="${Y(c)}"/>`;
  s += `<line class="axis" x1="${M.l}" x2="${M.l + pw}" y1="${M.t + ph}" y2="${M.t + ph}"/>`;
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(pw / 90))));
  for (let i = 0; i < n; i += every)
    s += `<text x="${X(i)}" y="${M.t + ph + 18}" text-anchor="${i === 0 ? 'start' : 'middle'}">${esc(times[i])}</text>`;
  s += `<line class="now" x1="${X(S.t)}" x2="${X(S.t)}" y1="${M.t}" y2="${M.t + ph}"/>`;
  let d = '', pen = false;
  ys.forEach((y, i) => { if (Number.isFinite(y)) { d += `${pen ? 'L' : 'M'}${X(i).toFixed(1)},${Y(y).toFixed(1)}`; pen = true; } else pen = false; });
  s += `<path class="line" d="${d}"/>`;
  if (Number.isFinite(ys[S.t])) s += `<circle class="dot" cx="${X(S.t)}" cy="${Y(ys[S.t])}" r="5"/>`;
  s += `<g id="tshover"></g><rect x="${M.l}" y="${M.t}" width="${pw}" height="${ph}" fill="transparent" id="tshit"/>`;
  svg.innerHTML = s;
  S.tsGeom = {X, Y, M, pw, n, ys};
}

function tsHover(e) {
  const G = S.tsGeom, tip = S.tsTip;
  if (!G) return;
  const r = $('ts').getBoundingClientRect(), px = e.clientX - r.left;
  const i = Math.max(0, Math.min(G.n - 1, Math.round((px - G.M.l) / G.pw * (G.n - 1))));
  const y = G.ys[i], v = S.v, x = G.X(i);
  const hov = $('tshover');
  if (!hov) return;
  hov.innerHTML = `<line class="cross" x1="${x}" x2="${x}" y1="${G.M.t}" y2="${G.M.t + (r.height - G.M.t - G.M.b)}"/>` +
    (Number.isFinite(y) ? `<circle class="dot" cx="${x}" cy="${G.Y(y)}" r="4.5"/>` : '');
  tip.textContent = '';
  const b = document.createElement('b');
  b.textContent = Number.isFinite(y) ? fmt(v, v.scale === 'log' ? 10 ** y : y) + (v.units ? ' ' + v.units : '') : 'No data';
  tip.appendChild(b); tip.appendChild(document.createElement('br'));
  tip.appendChild(document.createTextNode(S.m.times[i]));
  tip.hidden = false;
  const tw = tip.offsetWidth;
  tip.style.left = (x + 12 + tw > r.width ? x - 12 - tw : x + 12) + 'px';
  tip.style.top = Math.max(0, (Number.isFinite(y) ? G.Y(y) : G.M.t) - 48) + 'px';
}

function fillTable() {
  const ys = seriesAt(), v = S.v, tb = $('tstable');
  tb.textContent = '';
  if (!ys) return;
  const head = tb.insertRow();
  for (const [t, cl] of [['Month', ''], [v.units ? `${v.name} (${v.units})` : v.name, 'n']]) {
    const th = document.createElement('th'); th.textContent = t; if (cl) th.className = cl; head.appendChild(th);
  }
  ys.forEach((y, i) => {
    const r = tb.insertRow();
    r.insertCell().textContent = S.m.times[i];
    const c = r.insertCell(); c.className = 'n';
    c.textContent = Number.isFinite(y) ? fmt(v, v.scale === 'log' ? 10 ** y : y) : 'no data';
  });
}

function updateTSText() {
  const v = S.v;
  $('tstitle').textContent = S.pt ? `${v.name} at ${latText(S.pt.lat)}, ${lonText(S.pt.lon)}` : `${v.name}: time series`;
  $('tssub').textContent = S.pt ? `Monthly values at the model grid cell you picked${v.units ? ', in ' + v.units : ''}. The dashed line marks the month shown on the map.` : '';
}

/* ---------- controls ---------- */
function setT(t) {
  S.t = t;
  $('slider').value = t;
  $('date').textContent = S.m.times[t];
  paintFrame(); draw(); drawTS();
  if (S.hover) showTip(S.hover[0], S.hover[1]);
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
const hashOf = v => v.id.replace(/[^A-Za-z0-9-]/g, '-');

async function selectVar(v) {
  S.v = v;
  for (const b of $('vars').children) b.setAttribute('aria-pressed', String(b.dataset.id === v.id));
  $('varname').textContent = v.name;
  $('vdesc').textContent = v.description || '';
  try { if (location.hash.slice(1) !== hashOf(v)) history.replaceState(null, '', '#' + hashOf(v)); } catch (e) { /* sandboxed */ }
  S.lut = buildLut(v);
  drawColourbar();
  updateTSText();
  if (!S.data[v.id]) $('loading').hidden = false;
  try {
    await load(v, true);
  } catch (err) {
    $('loading').textContent = 'Could not load the data: ' + err.message +
      '. If you opened index.html directly, run "python -m http.server" in this folder and open http://localhost:8000.';
    return;
  }
  if (S.v !== v) return;
  $('loading').hidden = true;
  paintFrame(); draw(); drawTS(); fillTable();
}

function pickPoint(cell) {
  S.pt = cell;
  updateTSText(); draw(); drawTS(); fillTable();
}

async function init() {
  let m;
  try {
    const r = await fetch('data/manifest.json');
    if (!r.ok) throw new Error(r.status);
    m = await r.json();
  } catch (e) {
    $('loading').textContent = 'Could not load data/manifest.json. Serve this folder over http (python -m http.server) or check the file exists.';
    return;
  }
  S.m = m;
  const site = m.site || {};
  if (site.title) { $('title').textContent = site.title; document.title = site.title; }
  $('subtitle').textContent = site.subtitle || '';
  $('demo').hidden = !site.demo;
  $('about').textContent = site.about || '';
  if (site.author) {
    const by = $('byline');
    if (site.author_url && /^https?:\/\//.test(site.author_url)) {
      const a = document.createElement('a'); a.href = site.author_url; a.textContent = site.author; by.appendChild(a);
    } else by.textContent = site.author;
  }
  $('foot').textContent = `${site.author ? site.author + ' · ' : ''}${m.times.length} time steps, ${m.grid.nlat} × ${m.grid.nlon} grid (${m.grid.dlat}° × ${m.grid.dlon}°).`;
  S.center = Number(site.center_lon) || 0;
  if (Math.abs(S.center) >= 1) S.pacific = S.center;
  readColours();
  setupGeom();

  const nav = $('vars');
  for (const v of m.variables) {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.id = v.id; b.textContent = v.name;
    b.addEventListener('click', () => selectVar(v));
    nav.appendChild(b);
  }
  const slider = $('slider');
  slider.max = m.times.length - 1;
  $('date').textContent = m.times[0];

  if (Array.isArray(site.default_point)) {
    const [la, lo] = site.default_point.map(Number), g = m.grid;
    const j = Math.round((g.lat0 - la) / g.dlat), i = ((Math.round((lo - g.lon0) / g.dlon) % g.nlon) + g.nlon) % g.nlon;
    if (j >= 0 && j < g.nlat) S.pt = {i, j, lat: g.lat0 - j * g.dlat, lon: g.lon0 + i * g.dlon};
  }
  const fromHash = m.variables.find(v => hashOf(v) === location.hash.slice(1));
  await selectVar(fromHash || m.variables[0]);
  for (const v of m.variables) load(v, false).catch(() => {});   // warm the cache
}

/* events */
$('play').addEventListener('click', () => setPlaying(!S.playing));
$('slider').addEventListener('input', e => { setPlaying(false); setT(Number(e.target.value)); });
$('speed').addEventListener('change', e => { S.fps = Number(e.target.value); });
$('center').addEventListener('click', () => {
  S.center = Math.abs(S.center) < 1 ? S.pacific : 0;
  setupGeom(); paintFrame(); draw();
});
const mapfig = $('mapfig');
mapfig.addEventListener('pointermove', e => {
  if (!S.m) return;
  const r = mapfig.getBoundingClientRect();
  S.hover = [e.clientX - r.left, e.clientY - r.top];
  showTip(S.hover[0], S.hover[1]);
});
mapfig.addEventListener('pointerleave', () => { S.hover = null; $('tip').hidden = true; });
mapfig.addEventListener('click', e => {
  if (!S.m) return;
  const r = mapfig.getBoundingClientRect(), cell = cellAt(e.clientX - r.left, e.clientY - r.top);
  if (cell) pickPoint(cell);
});
S.tsTip = document.createElement('div');
S.tsTip.className = 'tip'; S.tsTip.hidden = true;
$('tsfig').appendChild(S.tsTip);
$('ts').addEventListener('pointermove', tsHover);
$('ts').addEventListener('pointerleave', () => { S.tsTip.hidden = true; const h = $('tshover'); if (h) h.innerHTML = ''; });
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
const ro = new ResizeObserver(() => { if (S.m) { sizeMap(); draw(); drawTS(); } });
ro.observe(mapfig); ro.observe($('tsfig'));
const retheme = () => { if (!S.m || !S.v) return; readColours(); S.lut = buildLut(S.v); drawColourbar(); paintFrame(); draw(); drawTS(); };
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', retheme);
const themeObs = new MutationObserver(retheme);
themeObs.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
window.addEventListener('hashchange', () => {
  const v = S.m && S.m.variables.find(x => hashOf(x) === location.hash.slice(1));
  if (v && v !== S.v) selectVar(v);
});

init();
}
