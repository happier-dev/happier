// The thread (Story) and the horizon (World), used once, for "First idea to production". The thread is a dithered ribbon in
// the planet's own ramp, dim ahead of you and lit behind, drawn as vector dots in two big SVG layers; the lit part is revealed
// by two opposing transforms, so scrolling never repaints it. The horizon is a small glass pill holding a shallow arc of dots
// with six stations; it lights left to right as the page passes each one. It repeats World's idea, not its moving windows:
// nothing bright moves here, and a station eases on and off over a third of a second.
import { isDark, reduced, onTheme } from './lab-shim.js';
import { PLANET_SAMPLER } from './planet.mjs';
import { STOPS, STATIONS } from './page-data.js';
import { setTrailActive } from './chapters.js';

const { PLANET_PALETTES, shadePlanetDot, gradient, inkDot } = PLANET_SAMPLER;
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const theme = () => (isDark() ? 'dark' : 'light');
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
const rampColour = (t, th) => { const dark = th !== 'light'; const palette = PLANET_PALETTES[dark ? 'dark' : 'light']; let c = gradient(palette.body, lerp(0.02, 0.86, clamp(t))); if (!dark) c = inkDot(c, 'light'); return `rgb(${c[0] | 0},${c[1] | 0},${c[2] | 0})`; };
function paintMarker(canvas, { size = 32, theme: th = 'dark' } = {}) {
  const dpr = Math.min(2, devicePixelRatio || 1); const dark = th !== 'light';
  canvas.width = Math.round(size * dpr); canvas.height = Math.round(size * dpr); canvas.style.width = canvas.style.height = size + 'px';
  const c = canvas.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, size, size);
  const palette = PLANET_PALETTES[dark ? 'dark' : 'light']; const pitch = 2, r = size * 0.33, cx = size / 2, cy = size / 2;
  const sample = { palette, light: norm([-0.2, -0.6, 0.76]), reveal: 1, breath: 0.5, spin: 1.2, glow: 0.8, reach: 6, gamma: dark ? 1 : 0.8, fleck: 0, detail: 0.4, full: 0.2 };
  const n = Math.ceil(size / pitch);
  for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
    const x = i * pitch, y = j * pitch; const px = (x - cx) / r, py = (y - cy) / r; const d2 = px * px + py * py; if (d2 > 2.1) continue;
    const s = shadePlanetDot(px, py, i & 3, j & 3, sample); if (!s.lit) continue;
    let k = d2 >= 1 ? gradient(palette.halo, clamp((py + 1) / 2 - px * 0.2)) : s.rgb; if (!dark) k = inkDot(k, 'light');
    c.fillStyle = `rgb(${k[0] | 0},${k[1] | 0},${k[2] | 0})`; c.beginPath(); c.arc(x, y, pitch * 0.38, 0, 7); c.fill();
  }
}

const trail = $('#trail'), threadEl = $('#thread');
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const NS = 'http://www.w3.org/2000/svg';
let endY = 0, samples = [], leaders = [], H = 1, trailTop = 0, clip, inner, marker;
const cubic = (a, b, c, d, t) => { const u = 1 - t; return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d; };

function buildPath() {
  const box = trail.getBoundingClientRect(); const W = box.width; H = box.height; trailTop = box.top + scrollY;
  const small = innerWidth <= 680; const rs = parseFloat(getComputedStyle(trail).getPropertyValue('--rail')) || 56;
  const xL = small ? 8 : rs / 2, xR = small ? W - 8 : W - rs / 2; // phones cross the full width between stops too, through the gap above each one
  const yOf = (el) => el.getBoundingClientRect().top + scrollY - trailTop;
  const way = []; leaders = [];
  const intro = $('#stop-intro'); const introNode = $('[data-node]', intro);
  way.push({ x: small ? W * 0.32 : xL, y: 0, hw: 3.6, t: 0 });
  way.push({ x: xL, y: yOf(introNode), hw: 4.6, t: 0 });
  way.push({ x: xL, y: intro.getBoundingClientRect().bottom + scrollY - trailTop, hw: 4.6, t: 0, run: true });
  for (const s of STOPS) {
    const el = $(`#stop-${s.id}`); const nodeEl = $('[data-node]', el); if (!nodeEl.getClientRects().length) continue;
    const bottom = el.getBoundingClientRect().bottom + scrollY - trailTop; const hw = (small ? 0.7 : 1) * 4.6;
    const x = s.side === 'l' ? xL : xR, y = yOf(nodeEl); way.push({ x, y, hw, t: s.t });
    const st = $('.stamp time', el).getBoundingClientRect(); const near = s.side === 'l' ? st.left - box.left - 12 : st.right - box.left + 12;
    leaders.push({ x0: x, x1: near, y, t: s.t });
    way.push({ x, y: bottom, hw, t: s.t, run: true });
  }
  // The line ends by curving down into the closing sentence, not in a flat hook under the last picture.
  const last = ($('#trailEnd p') || $('#trailEnd')).getBoundingClientRect().top + scrollY - trailTop;
  way.push({ x: W / 2, y: last + 4, hw: 3, t: 1 });
  samples = [];
  for (let i = 0; i < way.length - 1; i++) {
    const a = way[i], b = way[i + 1]; const dy = b.y - a.y; if (dy <= 0) continue;
    if (b.run) { for (let y = a.y; y < b.y; y += 4) samples.push({ x: a.x, y, hw: a.hw, t: a.t + (b.t - a.t) * ((y - a.y) / dy) }); continue; }
    const n = Math.max(8, Math.ceil(Math.hypot(b.x - a.x, dy) / 4));
    const k1 = dy * 0.5;
    for (let k = 0; k < n; k++) { const q = k / n; samples.push({ x: cubic(a.x, a.x, b.x, b.x, q), y: cubic(a.y, a.y + k1, b.y - k1, b.y, q), hw: lerp(a.hw, b.hw, q), t: lerp(a.t, b.t, q) }); }
  }
  samples.sort((p, q) => p.y - q.y); endY = samples.at(-1)?.y ?? 0;
  return W;
}
function buildThread() {
  const W = buildPath(), t = theme(); const pitch = innerWidth <= 680 ? 4 : 5; const dots = new Map();
  for (const s of samples) {
    const reach = s.hw + pitch; const i0 = Math.floor((s.x - reach) / pitch), i1 = Math.ceil((s.x + reach) / pitch), j0 = Math.floor((s.y - reach) / pitch), j1 = Math.ceil((s.y + reach) / pitch);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const x = i * pitch, y = j * pitch; const v = 1 - Math.hypot(x - s.x, y - s.y) / (s.hw + 1); if (v <= 0) continue; const key = j * 4096 + i; const old = dots.get(key); if (!old || old.v < v) dots.set(key, { x, y, v, t: s.t, i, j }); }
  }
  for (const lead of leaders) { const j = Math.round(lead.y / pitch); const a = Math.round(Math.min(lead.x0, lead.x1) / pitch), b = Math.round(Math.max(lead.x0, lead.x1) / pitch); for (let i = a; i <= b; i++) { const key = j * 4096 + i; if (!dots.has(key) && (i & 1) === 0) dots.set(key, { x: i * pitch, y: j * pitch, v: 0.34, t: lead.t, i, j, lead: true }); } }
  const COLOURS = 36, SIZES = [0.3, 0.38, 0.46]; const lit = new Map(), dim = [[], [], []];
  for (const d of dots.values()) {
    if (!d.lead && d.v < 0.42 && (BAYER[(d.j & 3) * 4 + (d.i & 3)] + 0.5) / 16 > d.v / 0.42) continue;
    const size = d.v > 0.66 ? 2 : d.v > 0.33 ? 1 : 0; const c = Math.round(clamp(d.t) * (COLOURS - 1)); const key = c * 3 + size;
    (lit.get(key) || lit.set(key, []).get(key)).push(`M${d.x} ${d.y}h.01`); dim[size].push(`M${d.x} ${d.y}h.01`);
  }
  const svg = (paths) => { const e = document.createElementNS(NS, 'svg'); e.setAttribute('width', W); e.setAttribute('height', H); e.setAttribute('viewBox', `0 0 ${W} ${H}`); e.innerHTML = paths; return e; };
  const dimSvg = svg(dim.map((d, s) => `<path d="${d.join('')}" fill="none" stroke="var(--thread-dim)" stroke-linecap="round" stroke-width="${(pitch * SIZES[s] * 2).toFixed(2)}"/>`).join(''));
  const litSvg = svg([...lit.entries()].map(([key, d]) => { const c = Math.floor(key / 3), s = key % 3; return `<path d="${d.join('')}" fill="none" stroke="${rampColour(c / (COLOURS - 1), t)}" stroke-linecap="round" stroke-width="${(pitch * SIZES[s] * 2.1).toFixed(2)}"/>`; }).join(''));
  threadEl.replaceChildren(dimSvg);
  clip = document.createElement('div'); clip.className = 'thread__clip'; clip.style.height = H + 'px';
  inner = document.createElement('div'); inner.className = 'thread__inner'; inner.append(litSvg); clip.append(inner);
  marker = document.createElement('div'); marker.className = 'thread__marker'; const mc = document.createElement('canvas'); marker.append(mc); paintMarker(mc, { size: 32, theme: t });
  threadEl.append(clip, marker);
  STOPS.forEach((s) => document.documentElement.style.setProperty(`--ramp-${s.id}`, rampColour(s.t, t)));
  paintHorizon(); applyScroll();
}
const sampleAt = (y) => { let lo = 0, hi = samples.length - 1; while (lo < hi) { const m = (lo + hi) >> 1; if (samples[m].y < y) lo = m + 1; else hi = m; } return samples[lo] || { x: 0, y: 0, t: 0 }; };

// ── The horizon ─────────────────────────────────────────────────────────────────────────────────────────────────────
const hz = $('#horizon'), hzTime = $('#hzTime');
$('#hzStations').innerHTML = STATIONS.map(([id, name], i) => `<button type="button" class="hz__st" data-st="${id}" style="--x:${((i + 0.5) / STATIONS.length).toFixed(4)}"><i></i><span>${name}</span></button>`).join('');
const hzBtns = $$('.hz__st', hz);
const hzC = $('#hzArc'), hzLitC = $('#hzArcLit'), hzClip = $('#hzClip'), hzInner = $('#hzInner');
let hzW = 1;
function paintHorizon() {
  const box = hz.querySelector('.hz__arc').getBoundingClientRect(); const W = Math.round(box.width), H2 = Math.round(box.height); if (!W) return; hzW = W;
  const k = Math.min(2, devicePixelRatio || 1), t = theme(); const dark = t !== 'light'; const pitch = 3;
  for (const [c, lit] of [[hzC, false], [hzLitC, true]]) {
    const pw = W * k, ph = H2 * k;
    if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; }
    c.style.width = W + 'px'; c.style.height = H2 + 'px'; const x = c.getContext('2d'); x.setTransform(k, 0, 0, k, 0, 0); x.clearRect(0, 0, W, H2);
    const R = (W * W) / 112, cx = W / 2, cy = 3 + R; // a shallow limb, highest in the middle, about 14 px lower at the ends
    const dotR = pitch * (lit ? 0.34 : 0.26);
    if (!lit) {
      x.fillStyle = dark ? 'rgba(242,239,233,.28)' : 'rgba(25,23,20,.26)';
      x.beginPath();
      let hasDim = false;
      for (let j = 0; j * pitch < H2 + pitch; j++) for (let i = 0; i * pitch < W; i++) {
        const px = (i + 0.5) * pitch, py = (j + 0.5) * pitch, d = Math.hypot(px - cx, py - cy) - R; if (d < -8 || d > 2) continue;
        const v = 1 - Math.abs(d) / 8, th = (BAYER[(j & 3) * 4 + (i & 3)] + 0.5) / 16; if (d < 0 && v < th * 0.9) continue;
        x.moveTo(px + dotR, py); x.arc(px, py, dotR, 0, 6.3); hasDim = true;
      }
      if (hasDim) x.fill();
    } else {
      for (let j = 0; j * pitch < H2 + pitch; j++) for (let i = 0; i * pitch < W; i++) {
        const px = (i + 0.5) * pitch, py = (j + 0.5) * pitch, d = Math.hypot(px - cx, py - cy) - R; if (d < -8 || d > 2) continue;
        const v = 1 - Math.abs(d) / 8, th = (BAYER[(j & 3) * 4 + (i & 3)] + 0.5) / 16; if (d < 0 && v < th * 0.9) continue;
        x.fillStyle = rampColour(px / W, t);
        x.beginPath(); x.arc(px, py, dotR, 0, 6.3); x.fill();
      }
    }
  }
  hzInner.style.width = W + 'px';
}
let hzStationAt = STATIONS.map(() => 0), stopTops = [], curStation = -1, curTime = '';
function measure() {
  stopTops = STOPS.map((s) => { const el = $(`#stop-${s.id}`); return { s, y: el.getBoundingClientRect().top + scrollY - trailTop }; });
  hzStationAt = STATIONS.map(([id]) => stopTops.find((x) => x.s.st === id)?.y ?? 0);
}
function setHorizon(y) {
  // Progress runs evenly between stations, so the arc reaches each label as its first stop arrives.
  const n = STATIONS.length; let p = 0;
  for (let i = 0; i < n; i++) { if (y >= hzStationAt[i]) { const next = i + 1 < n ? hzStationAt[i + 1] : endY; p = (i + 0.5 + clamp((y - hzStationAt[i]) / Math.max(1, next - hzStationAt[i]))) / n; } }
  if (y < hzStationAt[0]) p = 0.5 / n * clamp(y / Math.max(1, hzStationAt[0]));
  const x = clamp(p) * hzW;
  hzClip.style.transform = `translate3d(${(x - hzW).toFixed(1)}px, 0, 0)`; hzInner.style.transform = `translate3d(${(hzW - x).toFixed(1)}px, 0, 0)`;
  let st = -1; for (let i = 0; i < n; i++) if (y >= hzStationAt[i] - 40) st = i;
  if (st !== curStation) { curStation = st; hzBtns.forEach((b, i) => { b.toggleAttribute('data-past', i <= st); if (i === st) b.setAttribute('aria-current', 'step'); else b.removeAttribute('aria-current'); }); }
  let time = 'Lunch'; for (const t of stopTops) if (y >= t.y - 40) time = t.s.time;
  if (time !== curTime) { curTime = time; hzTime.textContent = time; }
}
hz.addEventListener('click', (e) => { const b = e.target.closest('[data-st]'); if (!b) return; const first = STOPS.find((s) => s.st === b.dataset.st); $(`#stop-${first.id}`).scrollIntoView({ behavior: reduced() ? 'auto' : 'smooth', block: 'start' }); });

let raf = 0, active = false, lastY = -1, lastRm = null;
function applyScroll() {
  raf = 0; if (!clip) return; const rm = reduced();
  // The tip draws where the eye reads: a little below the middle on wide screens, just above it on phones.
  const y = clamp(scrollY + innerHeight * (innerWidth <= 680 ? 0.45 : 0.62) - trailTop, 0, H);
  if (y !== lastY || rm !== lastRm) {
    lastY = y; lastRm = rm;
    if (rm) { clip.style.transform = 'none'; inner.style.transform = 'none'; marker.style.display = 'none'; }
    else {
      clip.style.transform = `translate3d(0, ${(y - H).toFixed(1)}px, 0)`; inner.style.transform = `translate3d(0, ${(H - y).toFixed(1)}px, 0)`;
      const p = sampleAt(y); marker.style.transform = `translate3d(${(p.x - 16).toFixed(1)}px, ${(y - 16).toFixed(1)}px, 0)`; marker.style.opacity = y <= 0 || y > endY ? 0 : 1;
    }
    setHorizon(y);
  }
  const on = scrollY + innerHeight * 0.7 > trailTop && scrollY + innerHeight * 0.4 < trailTop + H;
  if (on !== active) { active = on; hz.toggleAttribute('data-show', on); setTrailActive(on); }
}
addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(applyScroll); }, { passive: true });
function rebuild() { lastY = -1; lastRm = null; buildThread(); measure(); applyScroll(); }
let timer = 0, lastW = innerWidth, lastH = 0;
new ResizeObserver(() => { const h = trail.offsetHeight; if (Math.abs(h - lastH) < 2 && innerWidth === lastW) return; lastH = h; lastW = innerWidth; clearTimeout(timer); timer = setTimeout(rebuild, 140); }).observe(trail);
onTheme(() => rebuild());
document.fonts?.ready.then(rebuild);
lastH = trail.offsetHeight; rebuild();
// Content above the trail can change height after the build (late layout, an opened ledger row, the depth control); the
// trail keeps its own size, so re-read only where it starts, or the tip drifts below the reading line by the shift.
let bodyRaf = 0;
new ResizeObserver(() => {
  if (!clip || bodyRaf) return;
  bodyRaf = requestAnimationFrame(() => {
    bodyRaf = 0;
    const top = trail.getBoundingClientRect().top + scrollY;
    if (Math.abs(top - trailTop) < 1) return;
    trailTop = top; lastY = -1; measure(); applyScroll();
  });
}).observe(document.body);
