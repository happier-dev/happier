// Planet stage: one canonical field (field-worker.js → planet.mjs), many projections.
// The worker samples; this file only draws, at display rate, with the cursor lens and ripples on top.
// Round 3 adds optional layers under the marks, each one a separate option so they can be compared:
//   lattice  the product's fine dots behind the glyphs (0..1 opacity), `latticePitch` px apart; null fits the glyph grid
//            Round 5: `fill` { disc, halo, density } sets the dots' own alpha per zone and thins them inside the disc, so the
//            glyphs stay on top of a slight dithered fill and the dots around the planet keep their strength.
//   grid     Round 5: [sx, sy] whole-pixel glyph cell. With an integer `latticePitch` that divides it, the two grids are
//            locked at every device pixel ratio: no beat, which is what muddied Round 3's merge.
//   calm     Round 5: seconds a glyph holds before it may change again, and it changes only for a real move on the ramp.
//   body     a soft continuous colour body under everything (0..1 opacity)
//   limb     a hairline on the planet's edge, as lit as the sampler says (0..1 opacity)
//   detail   the sampler's surface-detail gain, `bandGain` the bands' share of it, `fleck` the share of dropped cells;
//            `spinRate` how fast bands drift; `drift` slow terminator movement
// Each defaults per style (LAYER_DEFAULTS). All shading still comes from planet.mjs#shadePlanetDot, via the worker.
import { PLANET_SAMPLER, planetLightForProgress } from './planet.mjs';
import { deepInk, chroma } from './ink.js';
const LIGHT_TURN_MAX = 0.7; // radians per second: a full swing of the lit side takes over two seconds
const GROW_HOLD = 240, GROW_JOB_MS = 16, GROW_CALM_MS = 140; // ms: how long after a follow() the stage counts as growing; job spacing and glyph hold while it does

const BAYER_INDEX = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const { lightForReveal } = PLANET_SAMPLER;
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const smooth = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const hash = (x, y) => { let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };

/** Styles: how a cell of the one field becomes a mark. `cell` is the user's size knob. */
export const STYLES = {
  daybreak: { label: 'Daybreak dots', note: 'The product planet: fine dot lattice, ordered dither', cell: 5, min: 3, max: 9 },
  glyph:    { label: 'ASCII',         note: 'Density ramp in mono, with bloom', cell: 11, min: 8, max: 22 },
  halftone: { label: 'Big dots',      note: 'Hex halftone, light per dot (Bots “Dots”)', cell: 26, min: 14, max: 48 },
  digits:   { label: 'Digits',        note: 'Big retyping digits (Bots “Digits”)', cell: 26, min: 14, max: 44 },
  pixel:    { label: 'Dither',        note: 'Coarse Bayer cells (Bots “Dither”)', cell: 12, min: 6, max: 24 },
  braille:  { label: 'Terminal',      note: 'Braille cells, the installer’s planet', cell: 15, min: 10, max: 26 },
  engrave:  { label: 'Engraving',     note: 'Scanlines whose weight is the light', cell: 9, min: 5, max: 16 },
};
// What the marks sit on. Styles other than glyph stay as round 2 had them unless a page asks for a layer.
export const LAYER_DEFAULTS = {
  glyph: { lattice: 0.3, latticePitch: null, body: 0.18, limb: 0.7, detail: 1.4, bandGain: 5, fleck: 0.025, spinRate: 0.055, drift: 1 },
  other: { lattice: 0, latticePitch: null, body: 0, limb: 0, detail: 1.4, bandGain: 1, fleck: 0.06, spinRate: 0.035, drift: 0 },
};
// Glyph's default cell lands on field.js's exact 7x13 grid, so at rest the planet's marks and the field share one lattice.
const RAMP = ' .·:-=+*%#@';
const DIGITS = '0123456789';
const BRAILLE_ORDER = [[0, 0], [1, 2], [1, 0], [0, 2], [0, 1], [1, 3], [1, 1], [0, 3]]; // dither order inside a 2x4 cell
const BRAILLE_BIT = [[1, 8], [2, 16], [4, 32], [64, 128]];

export function createStage(host, initial = {}) {
  const o = { grid: null, fill: null, calm: 0, jobMs: 0, glyphInside: false, style: 'glyph', cell: null, comp: 'orbit', theme: 'dark', light: 'cursor', atmosphere: 1, bloom: true, motion: true, scrollEl: null, lattice: null, latticePitch: null, body: null, limb: null, detail: null, bandGain: null, fleck: null, spinRate: null, drift: null, ...initial };
  const main = document.createElement('canvas');
  const masked = document.createElement('canvas');
  const bloom = document.createElement('canvas');
  const under = document.createElement('canvas');
  for (const c of [bloom, under, masked, main]) { c.setAttribute('aria-hidden', 'true'); c.className = 'stage__layer'; c.style.position = 'absolute'; c.style.inset = '0'; host.appendChild(c); }
  bloom.classList.add('stage__bloom');
  const uctx = under.getContext('2d');
  const paintCanvas = document.createElement('canvas'); const pctx = paintCanvas.getContext('2d'); // the body, one pixel per cell
  const ctx = main.getContext('2d');
  const mctx = masked.getContext('2d');
  const bctx = bloom.getContext('2d');
  const color = document.createElement('canvas'); const cctx = color.getContext('2d');
  const bits = document.createElement('canvas'); const kctx = bits.getContext('2d');
  const glow = document.createElement('canvas'); const gctx = glow.getContext('2d'); // light theme: pastel under-glow

  const worker = new Worker(new URL('./field-worker.js', import.meta.url), { type: 'module' });
  let W = 0, H = 0, dpr = 1, underDpr = 1, geo = null, rest0 = null, geoAt = -1e9, field = null, pending = false, jobId = 0, dirty = true;
  let t0 = performance.now(), last = t0, raf = 0, idleTimer = 0, running = false, visible = true, onscreen = true;
  let pointer = { x: -1e4, y: -1e4, active: false, lastMove: 0, lens: 0 };
  let light = lightForReveal(0), ripples = [], scrollP = 0, atlas = null, atlasKey = '';
  let hostRect = null, hostRectDirty = true, toneBuf = null, pastelBuf = null, lastMaskKey = '', lastBloomKey = '';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const resizeCanvas = (c, w, h) => { if (c.width !== w || c.height !== h) { c.width = w; c.height = h; } };
  const readHostRect = () => { if (!hostRect || hostRectDirty) { hostRect = host.getBoundingClientRect(); hostRectDirty = false; } return hostRect; };

  function spec() { const s = STYLES[o.style]; return { ...s, cell: o.cell ?? s.cell }; }
  const layer = (key) => o[key] ?? (LAYER_DEFAULTS[o.style] || LAYER_DEFAULTS.other)[key];
  const glyphLayer = document.createElement('canvas'); const lctx = glyphLayer.getContext('2d'); let glyphCells = null; // marks persist; only cells whose mark changed are redrawn
  const cost = { draw: 0, draws: 0, peak: 0, job: 0, jobs: 0, flips: 0, since: t0 };

  function layout() {
    hostRect = host.getBoundingClientRect(); hostRectDirty = false;
    const r = hostRect;
    W = Math.max(1, Math.round(r.width)); H = Math.max(1, Math.round(r.height));
    dpr = Math.min(2, devicePixelRatio || 1);
    if (o.grid) { if (W * H * dpr * dpr > 6.4e6) dpr = Math.sqrt(6.4e6 / (W * H)); dpr = Math.max(1, Math.floor(dpr * 4) / 4); } // quarter steps, so an 8x16 cell stays whole device pixels
    else if (W * H * dpr * dpr > 4.2e6) dpr = Math.sqrt(4.2e6 / (W * H)); // backing store cap ~4 MP
    // The layers under the marks stay at 1x when marks are glyphs: the body is soft and the dots get their shape from the CSS mask.
    underDpr = o.style === 'daybreak' || o.style === 'pixel' ? dpr : Math.min(dpr, 1);
    resizeCanvas(main, Math.round(W * dpr), Math.round(H * dpr));
    for (const c of [masked, under]) resizeCanvas(c, Math.round(W * underDpr), Math.round(H * underDpr));
    for (const c of [main, masked, under]) { c.style.width = W + 'px'; c.style.height = H + 'px'; }
    resizeCanvas(bloom, Math.round(W / 4), Math.round(H / 4)); bloom.style.width = W + 'px'; bloom.style.height = H + 'px';
    const narrow = W < 760;
    if (o.comp === 'horizon') { const R = Math.max(W * (narrow ? 0.95 : 0.62), H * 0.85); geo = { cx: W / 2, cy: H + R * (narrow ? 0.5 : 0.66), R }; }
    else if (o.comp === 'eclipse') { const R = Math.min(W, H) * (narrow ? 0.42 : 0.38); geo = { cx: W / 2, cy: H * (narrow ? 0.44 : 0.5), R }; }
    else if (o.comp === 'arc') { const R = Math.max(Math.min(W * (narrow ? 0.62 : 0.34), H * 0.62), 220); geo = { cx: W / 2, cy: H * (narrow ? 0.42 : 0.5), R }; }
    else { const R = narrow ? W * 0.56 : Math.min(W * 0.27, H * 0.44); geo = narrow ? { cx: W * 0.7, cy: R * 0.9, R } : { cx: W * 0.76, cy: H * 0.52, R }; }
    if (typeof o.geo === 'function') geo = o.geo(W, H); // Round 4: a page can place the planet itself (the hero's sunrise)
    rest0 = geo;
    field = null; dirty = true; wantJob = true;
  }

  function cellGeometry() {
    const s = spec(); const c = s.cell;
    switch (o.style) {
      case 'glyph': if (o.grid) return { sx: o.grid[0], sy: o.grid[1] }; return { sx: Math.round(c * 0.62 * dpr) / dpr, sy: Math.round(c * 1.18 * dpr) / dpr }; // whole device pixels, so cells tile the persistent layer
      case 'digits': return { sx: c * 0.66, sy: c };
      case 'halftone': return { sx: c, sy: c * 0.866, hex: true };
      case 'braille': return { sx: c * 0.62 / 2, sy: c * 1.25 / 4, braille: 0 };
      case 'engrave': return { sx: Math.max(4, c * 0.6), sy: c };
      default: return { sx: c, sy: c };
    }
  }

  // Each composition has a resting sun: orbit lights the side facing the copy; arc and eclipse are lit from
  // behind, so the face under the headline stays dark and only the limb burns (the brand's eclipse pose);
  // horizon is lit from above. Every light source below moves relative to that rest.
  const REST = { orbit: [-0.42, -0.5, 0.76], horizon: [0.12, -0.92, 0.38], rise: [0.03, -0.52, -0.85], arc: [0.05, -0.75, -0.62], eclipse: [0.18, -0.28, -0.94] };
  function rest() { return norm(o.sun || REST[o.comp] || REST.orbit); } // `sun`: a page can place the resting sun itself
  // The terminator moves slowly on its own, so a resting planet is still a world under a moving sun.
  function driftedRest(t) {
    const b = rest(); const k = o.motion && !reduce.matches ? layer('drift') : 0;
    if (!k) return b;
    const a = 0.3 * k * Math.sin(t / 13), c = Math.cos(a), s = Math.sin(a), e = 0.16 * k * Math.sin(t / 19.5 + 1.2);
    return norm([b[0] * c - b[1] * s + e, b[0] * s + b[1] * c - e * 0.6, b[2]]);
  }
  function targetLight(t) {
    const b = driftedRest(t);
    if (o.light === 'dusk') return norm([b[0] * 0.4, b[1] * 0.6, -0.8]);
    if (o.light === 'auto') { const a = 0.55 * Math.sin(t / 6), e = 0.35 * Math.sin(t / 9.5); const c = Math.cos(a), s = Math.sin(a); return norm([b[0] * c - b[1] * s + e, b[0] * s + b[1] * c, b[2]]); }
    if (o.light === 'scroll') { const p = clamp(scrollP * 2.2); return norm([b[0] * (1 - p), b[1] * (1 - p) - 0.25 * p, b[2] * (1 - p) - 0.95 * p]); }
    if (o.light === 'cursor' && pointer.active && geo) {
      const dx = clamp((pointer.x - geo.cx) / geo.R, -1.6, 1.6), dy = clamp((pointer.y - geo.cy) / geo.R, -1.6, 1.6);
      const lean = o.lean ?? 0.7; // how far the light leans toward the cursor (Round 4 hero: half, so a back-lit limb never swings its whole glow)
      return norm([b[0] + dx * lean, b[1] + dy * lean, b[2]]);
    }
    return b;
  }

  function request(now) {
    if (pending || !geo) return;
    // The field moves slowly at rest, and resampling it faster only adds glyph churn. While the planet grows, resample at about 60 Hz (a job costs ~7 ms on the Mac).
    const growing = now - geoAt < GROW_HOLD, wait = growing ? Math.min(o.jobMs || GROW_JOB_MS, GROW_JOB_MS) : o.jobMs;
    if (wait && field && now - lastJob < wait) return;
    lastJob = now;
    const t = (now - t0) / 1000;
    const g = cellGeometry(); const extent = 1.55;
    // A whole-pixel grid (`grid`) covers the host and never changes, so cells keep their marks while the planet grows under them.
    const fixed = !!o.grid;
    const bx0 = fixed ? 0 : Math.max(0, geo.cx - extent * geo.R), by0 = fixed ? 0 : Math.max(0, geo.cy - extent * geo.R);
    const bx1 = fixed ? W : Math.min(W, geo.cx + extent * geo.R), by1 = fixed ? H : Math.min(H, geo.cy + extent * geo.R);
    if (bx1 <= bx0 || by1 <= by0) return;
    const x0 = Math.floor(bx0 / g.sx) * g.sx, y0 = Math.floor(by0 / g.sy) * g.sy; // grid anchored to the page, so it never swims
    const cols = Math.ceil((bx1 - x0) / g.sx) + 1, rows = Math.ceil((by1 - y0) / g.sy) + 1;
    const intro = o.motion && !reduce.matches ? smooth(t / 2.2) : 1;
    const breath = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / 9.6);
    pending = true; jobId += 1;
    // The lattice has its own grid, anchored to the page like the marks' grid, so its dots never swim.
    // By default its pitch divides the mark grid, which keeps two grids from beating into moire.
    const pitch = layer('latticePitch'); const wantLattice = o.style !== 'daybreak' && o.style !== 'pixel' && layer('lattice') > 0;
    latticeTurn = !latticeTurn; // resampled every other job: it changes slowly, and it is the worker's largest cost
    const lat = wantLattice && (latticeTurn || !field || !field.lat) ? (() => {
      const px = pitch ?? g.sx / Math.max(1, Math.round(g.sx / 3.6)), py = pitch ?? g.sy / Math.max(1, Math.round(g.sy / 3.6));
      const ext = 1.28; const i0 = fixed ? 0 : Math.floor(Math.max(0, geo.cx - ext * geo.R) / px), j0 = fixed ? 0 : Math.floor(Math.max(0, geo.cy - ext * geo.R) / py);
      const dc = Math.ceil(((fixed ? W : Math.min(W, geo.cx + ext * geo.R)) - i0 * px) / px) + 1, dr = Math.ceil(((fixed ? H : Math.min(H, geo.cy + ext * geo.R)) - j0 * py) / py) + 1;
      return { cols: dc, rows: dr, x0: i0 * px, y0: j0 * py, px, py, reach: ext * ext, i0, j0 };
    })() : null;
    worker.postMessage({ id: jobId, cols, rows, x0, y0, sx: g.sx, sy: g.sy, hex: !!g.hex, braille: 0, cx: geo.cx, cy: geo.cy, R: geo.R,
      theme: o.theme, light, spin: o.motion && !reduce.matches ? 0.35 + t * layer('spinRate') : 0.6, breath: o.motion ? breath : 0.5,
      glow: (1 + 0.25 * breath) * o.atmosphere, reach: (o.reach ?? 6.5) - breath, reveal: Math.max(0.02, intro), extent,
      detail: layer('detail'), bandGain: layer('bandGain'), fleck: layer('fleck'), wantBody: layer('body') > 0, lattice: lat, limbSegments: layer('limb') > 0 ? 180 : 0, haloPack: o.haloPack || null, surface: o.surface || null, fill: o.fill || null });
    worker._meta = { x0, y0, ...g, cols, rows, lat, geo: { cx: geo.cx, cy: geo.cy, R: geo.R } };
  }

  worker.onmessage = ({ data }) => {
    pending = false; sampled = true;
    if (data.id !== jobId) return;
    const meta = worker._meta;
    cost.job += data.ms; cost.jobs += 1;
    const n = data.cov.length;
    if (!toneBuf || toneBuf.length !== n) toneBuf = new Float32Array(n);
    field = { ...meta, cov: data.cov, rgb: data.rgb, tone: toneBuf, dots: data.dots, limb: data.limb, lat: meta.lat ?? (layer('lattice') > 0 ? field?.lat : null) };
    if (data.body) { resizeCanvas(paintCanvas, field.cols, field.rows); pctx.putImageData(new ImageData(data.body, field.cols, field.rows), 0, 0); }
    field.hasBody = !!data.body;
    const rgb = data.rgb, light = o.theme === 'light';
    let pastel = null;
    if (light) {
      if (!pastelBuf || pastelBuf.length !== rgb.length) pastelBuf = new Uint8ClampedArray(rgb.length);
      pastelBuf.set(rgb);
      pastel = pastelBuf;
    }
    for (let k = 0; k < n; k++) {
      const r = rgb[k * 4], g = rgb[k * 4 + 1], b = rgb[k * 4 + 2];
      const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      if (!light) { field.tone[k] = 0.25 + 0.95 * lum; continue; }
      // On paper the lit face carries the most colour, so density follows chroma instead of brightness.
      field.tone[k] = 0.28 + 0.85 * chroma(r, g, b) + 0.12 * (1 - lum);
      if (rgb[k * 4 + 3] && !o.productInk) { const d = deepInk(r, g, b, data.cov[k]); rgb[k * 4] = d[0]; rgb[k * 4 + 1] = d[1]; rgb[k * 4 + 2] = d[2]; }
      pastel[k * 4 + 3] = Math.round(255 * Math.min(1, data.cov[k] * 1.6 + (rgb[k * 4 + 3] ? 0.25 : 0)));
    }
    resizeCanvas(color, field.cols, field.rows);
    cctx.putImageData(new ImageData(field.rgb, field.cols, field.rows), 0, 0);
    if (light) { resizeCanvas(glow, field.cols, field.rows); gctx.putImageData(new ImageData(pastel, field.cols, field.rows), 0, 0); }
    dirty = true; kick();
  };

  function ensureAtlas(chars, size, cw, ch, weight = 500) {
    const key = chars + size + weight + dpr + cw + ch;
    if (atlas && atlasKey === key) return atlas;
    const a = document.createElement('canvas'); a.width = cw * chars.length; a.height = ch;
    const x = a.getContext('2d'); x.fillStyle = '#fff'; x.textBaseline = 'middle'; x.textAlign = 'center';
    x.font = `${weight} ${size * dpr}px "JetBrains Mono", ui-monospace, monospace`;
    [...chars].forEach((c, i) => x.fillText(c, i * cw + cw / 2, ch / 2 + dpr * 0.5));
    atlas = { canvas: a, cw, ch, chars }; atlasKey = key; return atlas;
  }

  // Lens + ripples: a 0..1 boost per point, shared by every style.
  function boostAt(x, y, now) {
    let b = 0;
    if (pointer.lens > 0.001) { const d = Math.hypot(x - pointer.x, y - pointer.y); b += pointer.lens * (o.lens ?? 1) * Math.exp(-(d * d) / (2 * 70 * 70)); } // Round 4: `lens` scales the cursor's local lift
    for (const r of ripples) {
      const age = (now - r.t) / 1400; if (age >= 1) continue;
      const rad = age * Math.max(W, H) * 0.55; const d = Math.hypot(x - r.x, y - r.y);
      b += (1 - age) * Math.exp(-((d - rad) ** 2) / (2 * 26 * 26)) * 0.9;
    }
    return b;
  }

  // Tone: the brand's dither density, shaped by the cell's own light, so a lit hemisphere still has texture
  // (the planet's bands, grain and colour ramp) instead of saturating to the densest mark.
  // Night side: the canonical sampler leaves an unlit hemisphere empty, which erases the silhouette in
  // sparse styles. Inside the disc, a faint floor keeps the whole sphere legible (the dark side "at night").
  function floorAt(x, y) { const dx = (x - drawn.cx) / drawn.R, dy = (y - drawn.cy) / drawn.R; const d = dx * dx + dy * dy; return d < 1 ? 0.09 * (1 - d * d) + 0.02 : 0; }
  function tone(f, k, c) { const v = c * f.tone[k]; return v > 1 ? 1 : v; }

  function draw(now) {
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, main.width, main.height);
    const keepLattice = field && field.lat && !field.dots && o.style !== 'daybreak' && o.style !== 'pixel';
    if (!keepLattice) {
      mctx.setTransform(1, 0, 0, 1, 0, 0); mctx.clearRect(0, 0, masked.width, masked.height);
      if (lastMaskKey !== 'none') {
        masked.style.maskImage = masked.style.webkitMaskImage = 'none'; masked.style.opacity = '';
        lastMaskKey = 'none';
      }
    }
    uctx.setTransform(1, 0, 0, 1, 0, 0); uctx.clearRect(0, 0, under.width, under.height);
    if (!field) return;
    const f = field; const { cols, rows, cov, x0, y0, sx, sy } = f; drawn = f.geo; // marks, dots and body all use the geometry this field was sampled at
    const s0 = spec();
    const t = (now - t0) / 1000; const lensOn = pointer.lens > 0.001 || ripples.length;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Layers under the marks: the body, then the fine lattice ("the dots behind the numbers").
    if (f.hasBody) {
      under.style.opacity = layer('body') * (o.theme === 'light' ? 0.72 : 1);
      uctx.setTransform(underDpr, 0, 0, underDpr, 0, 0); uctx.save(); uctx.beginPath(); uctx.arc(drawn.cx, drawn.cy, drawn.R, 0, Math.PI * 2); uctx.clip();
      uctx.imageSmoothingEnabled = true; uctx.imageSmoothingQuality = 'high'; uctx.drawImage(paintCanvas, x0, y0, cols * sx, rows * sy); uctx.restore();
    }
    if (f.dots) {
      const { cols: dc, rows: dr, x0: dx, y0: dy, px: pitchX, py: pitchY } = f.lat; const dot = Math.min(pitchX, pitchY) * 0.33;
      resizeCanvas(bits, dc, dr); kctx.putImageData(new ImageData(f.dots, dc, dr), 0, 0);
      mctx.imageSmoothingEnabled = false; mctx.setTransform(underDpr, 0, 0, underDpr, 0, 0); mctx.drawImage(bits, dx, dy, dc * pitchX, dr * pitchY);
      const latOpacity = layer('lattice');
      const maskKey = `lat|${dot}|${pitchX}|${pitchY}|${dx}|${dy}|${latOpacity}`;
      if (lastMaskKey !== maskKey) {
        masked.style.maskImage = masked.style.webkitMaskImage = `radial-gradient(circle at 50% 50%, #000 ${dot}px, transparent ${dot + 0.75}px)`;
        masked.style.maskSize = masked.style.webkitMaskSize = `${pitchX}px ${pitchY}px`;
        masked.style.maskRepeat = masked.style.webkitMaskRepeat = 'repeat';
        masked.style.maskPosition = masked.style.webkitMaskPosition = `${dx}px ${dy}px`;
        masked.style.opacity = latOpacity;
        lastMaskKey = maskKey;
      }
    }

    if (o.style === 'daybreak' || o.style === 'pixel') {
      // One pixel per cell (lit by the brand's ordered dither), scaled up crisp, then masked into dots or tiles.
      const img = new ImageData(cols, rows);
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        const k = j * cols + i; let c = cov[k]; if (c <= 0) continue;
        if (o.style === 'pixel') { const ddx = (x0 + (i + 0.5) * sx - geo.cx) / geo.R, ddy = (y0 + (j + 0.5) * sy - geo.cy) / geo.R; if (ddx * ddx + ddy * ddy >= 1) c *= 0.45; }
        if (lensOn) c = Math.min(1, c + boostAt(x0 + (i + 0.5) * sx, y0 + (j + 0.5) * sy, now) * 0.55);
        const thr = (BAYER_INDEX[(j & 3) * 4 + (i & 3)] + 0.5) / 16;
        if (c < thr) continue;
        let r = f.rgb[k * 4], g = f.rgb[k * 4 + 1], b = f.rgb[k * 4 + 2];
        if (o.style === 'pixel') { const q = 5; r = Math.round(r / 255 * q) / q * 255; g = Math.round(g / 255 * q) / q * 255; b = Math.round(b / 255 * q) / q * 255; }
        img.data[k * 4] = r; img.data[k * 4 + 1] = g; img.data[k * 4 + 2] = b; img.data[k * 4 + 3] = 255;
      }
      resizeCanvas(bits, cols, rows); kctx.putImageData(img, 0, 0);
      mctx.imageSmoothingEnabled = false;
      mctx.setTransform(underDpr, 0, 0, underDpr, 0, 0);
      mctx.drawImage(bits, x0, y0, cols * sx, rows * sy);
      const maskKey = `dp|${o.style}|${sx}|${sy}|${x0}|${y0}`;
      if (lastMaskKey !== maskKey) {
        const m = o.style === 'daybreak'
          ? `radial-gradient(circle at 50% 50%, #000 ${sx * 0.33}px, transparent ${sx * 0.33 + 0.75}px)`
          : `linear-gradient(#000, #000)`;
        masked.style.maskImage = masked.style.webkitMaskImage = m;
        const gap = o.style === 'pixel' ? 1 : 0;
        masked.style.maskSize = masked.style.webkitMaskSize = o.style === 'pixel' ? `${sx - gap}px ${sy - gap}px` : `${sx}px ${sy}px`;
        masked.style.maskRepeat = masked.style.webkitMaskRepeat = o.style === 'pixel' ? 'no-repeat' : 'repeat';
        if (o.style === 'pixel') masked.style.maskImage = masked.style.webkitMaskImage = 'none';
        masked.style.maskPosition = masked.style.webkitMaskPosition = `${x0}px ${y0}px`;
        lastMaskKey = maskKey;
      }
      if (o.style === 'pixel') drawPixelGaps();
    } else if (o.style === 'glyph') {
      const a = ensureAtlas(RAMP + '01#@%&', s0.cell, Math.round(sx * dpr), Math.round(sy * dpr));
      // While the planet grows a cell may change sooner, or the bright band at the limb would smear behind it. The ramp's hysteresis below still holds.
      const calmFor = o.calm && o.motion && !reduce.matches ? (now - geoAt < GROW_HOLD ? GROW_CALM_MS : o.calm * 1000) : 0;
      if (!glyphCells || glyphCells.cols !== cols || glyphCells.rows !== rows || glyphCells.atlas !== a || glyphCells.x0 !== x0 || glyphCells.y0 !== y0) {
        glyphCells = { cols, rows, atlas: a, mark: new Int8Array(cols * rows).fill(-1), at: new Float64Array(cols * rows), x0, y0 };
        glyphLayer.width = cols * a.cw; glyphLayer.height = rows * a.ch;
      }
      const mark = glyphCells.mark, at = glyphCells.at;
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        const k = j * cols + i; const x = x0 + i * sx, y = y0 + j * sy; const fl = floorAt(x + sx / 2, y + sy / 2);
        if ((cov[k] <= 0.02 && !fl) || (o.glyphInside && !fl)) { if (mark[k] >= 0) { lctx.clearRect(i * a.cw, j * a.ch, a.cw, a.ch); mark[k] = -1; } continue; }
        let c = Math.max(cov[k] > 0.02 ? tone(f, k, cov[k]) : 0, fl);
        const level = Math.pow(c, 1.55) * (RAMP.length - 1) + (hash(i, j) - 0.5) * 0.9;
        let idx = Math.min(RAMP.length - 1, Math.max(1, Math.round(level)));
        let lifted = false;
        if (lensOn) {
          const b = boostAt(x + sx / 2, y + sy / 2, now);
          if (b > 0.12) {
            lifted = true;
            // Near the cursor a few marks retype, each on its own slow clock, never in step with its neighbours.
            if (calmFor) { const clock = Math.floor(t * 4 + hash(i + 11, j) * 9); idx = b > 0.5 && hash(i * 7 + clock, j) < 0.32 ? RAMP.length + ((hash(i, j + clock) * 6) | 0) : Math.min(RAMP.length - 1, idx + Math.round(b * 3)); }
            else idx = b > 0.5 && hash(i * 7 + ((t * 18) | 0), j) < 0.6 ? RAMP.length + ((hash(i, j + ((t * 24) | 0)) * 6) | 0) : Math.min(RAMP.length - 1, idx + Math.round(b * 4));
          }
        }
        // Calm: a resting glyph holds until the light has really moved it on the ramp, then holds again. The planet's slow
        // drift can then only retype a cell every so often, instead of a shimmer of cells flipping at a threshold.
        if (calmFor && !lifted && mark[k] > 0 && mark[k] < RAMP.length && (Math.abs(level - mark[k]) < 1.05 || now - at[k] < calmFor)) idx = mark[k];
        if (idx !== mark[k]) { at[k] = now; cost.flips += 1; lctx.clearRect(i * a.cw, j * a.ch, a.cw, a.ch); lctx.drawImage(a.canvas, idx * a.cw, 0, a.cw, a.ch, i * a.cw, j * a.ch, a.cw, a.ch); mark[k] = idx; }
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.imageSmoothingEnabled = false; ctx.drawImage(glyphLayer, Math.round(x0 * dpr), Math.round(y0 * dpr)); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      colorize();
    } else if (o.style === 'halftone') {
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        let x = x0 + (i + 0.5) * sx + (j & 1 ? sx / 2 : 0), y = y0 + (j + 0.5) * sy;
        const k = j * cols + i; const fl = floorAt(x, y); if (cov[k] <= 0.03 && !fl) continue; let c = Math.max(cov[k] > 0.03 ? tone(f, k, cov[k]) : 0, fl * 0.8);
        const night = cov[k] <= 0.03;
        let r = sx * 0.5 * Math.sqrt(c) * 0.94;
        if (lensOn) { const b = boostAt(x, y, now); r *= 1 + b * 0.45; if (pointer.lens > 0.01) { const dx = x - pointer.x, dy = y - pointer.y, d = Math.hypot(dx, dy) || 1; const push = b * 10; x += (dx / d) * push; y += (dy / d) * push; } }
        ctx.fillStyle = night ? (o.theme === 'dark' ? 'rgb(44,54,104)' : 'rgb(118,124,170)') : `rgb(${f.rgb[k * 4]},${f.rgb[k * 4 + 1]},${f.rgb[k * 4 + 2]})`;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }
    } else if (o.style === 'digits') {
      ctx.font = `600 ${sy * 0.92}px "JetBrains Mono", ui-monospace, monospace`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
        const k = j * cols + i; if (cov[k] <= 0.06) continue; let c = tone(f, k, cov[k]);
        const x = x0 + (i + 0.5) * sx, y = y0 + (j + 0.5) * sy;
        const b = lensOn ? boostAt(x, y, now) : 0;
        const rate = 0.35 + b * 14; const live = hash(i + 3, j + 9) < 0.18 || b > 0.15;
        const epoch = live && o.motion ? Math.floor(t * rate + hash(i, j + 3) * 4) : 0;
        const ch = DIGITS[(hash(i + epoch * 7, j) * 10) | 0];
        ctx.globalAlpha = clamp(Math.pow(c, 0.85) + b * 0.4);
        ctx.fillStyle = `rgb(${f.rgb[k * 4]},${f.rgb[k * 4 + 1]},${f.rgb[k * 4 + 2]})`;
        ctx.fillText(ch, x, y);
      }
      ctx.globalAlpha = 1;
    } else if (o.style === 'braille') {
      // Each 2x4 group of dot samples is one character cell; dots light in a fixed dither order by the cell's density.
      const cw = sx * 2, chh = sy * 4; ctx.font = `${chh * 0.92}px "Noto Sans Symbols 2", "Apple Braille", "Segoe UI Symbol", "DejaVu Sans", monospace`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (let j = 0; j + 3 < rows; j += 4) for (let i = 0; i + 1 < cols; i += 2) {
        let sum = 0, n = 0, kr = 0, best = -1;
        for (let y = 0; y < 4; y++) for (let x = 0; x < 2; x++) { const k = (j + y) * cols + i + x; if (cov[k] > 0) { const v = tone(f, k, cov[k]); sum += v; n++; if (v > best) { best = v; kr = k; } } }
        if (!n) continue;
        let d = sum / 8; const cxp = x0 + i * sx + cw / 2, cyp = y0 + j * sy + chh / 2;
        if (lensOn) d = Math.min(1, d + boostAt(cxp, cyp, now) * 0.6);
        const lit = Math.round(d * 8); if (!lit) continue;
        let code = 0; for (let q = 0; q < lit; q++) { const [bx, by] = BRAILLE_ORDER[q]; code |= BRAILLE_BIT[by][bx]; }
        ctx.fillStyle = `rgb(${f.rgb[kr * 4]},${f.rgb[kr * 4 + 1]},${f.rgb[kr * 4 + 2]})`;
        ctx.fillText(String.fromCharCode(0x2800 + code), cxp, cyp);
      }
    } else if (o.style === 'engrave') {
      ctx.fillStyle = '#fff';
      for (let j = 0; j < rows; j++) {
        const y = y0 + (j + 0.5) * sy; let open = false; const top = [], bot = [];
        const flush = () => { if (top.length > 1) { ctx.beginPath(); ctx.moveTo(top[0][0], top[0][1]); for (const p of top) ctx.lineTo(p[0], p[1]); for (let q = bot.length - 1; q >= 0; q--) ctx.lineTo(bot[q][0], bot[q][1]); ctx.closePath(); ctx.fill(); } top.length = 0; bot.length = 0; };
        for (let i = 0; i < cols; i++) {
          const k = j * cols + i; let c = cov[k] > 0 ? tone(f, k, cov[k]) : 0; const x = x0 + (i + 0.5) * sx;
          if (lensOn && c > 0) c = Math.min(1, c + boostAt(x, y, now) * 0.5);
          const th = c > 0.03 ? sy * 0.86 * Math.pow(c, 0.9) : 0;
          if (th > 0.25) { top.push([x, y - th / 2]); bot.push([x, y + th / 2]); open = true; }
          else if (open) { flush(); open = false; }
        }
        flush();
      }
      colorize();
    }

    // Limb: a hairline on the edge, in the sampler's colour, as strong as the sampler lights it there.
    if (f.limb && layer('limb') > 0) {
      const n = f.limb.length / 4, seg = (Math.PI * 2) / n, gain = layer('limb');
      ctx.lineWidth = Math.max(0.75, geo.R * 0.0028); ctx.lineCap = 'butt';
      for (let q = 0; q < n; q++) {
        const a = f.limb[q * 4 + 3]; if (a <= 0.02) continue;
        ctx.strokeStyle = `rgba(${f.limb[q * 4] | 0},${f.limb[q * 4 + 1] | 0},${f.limb[q * 4 + 2] | 0},${(a * gain).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(geo.cx, geo.cy, geo.R - ctx.lineWidth / 2, q * seg - seg * 0.52, q * seg + seg * 0.52); ctx.stroke();
      }
    }

    const bloomFilter = o.theme === 'light' ? 'blur(22px) saturate(1.15)' : 'blur(14px) saturate(1.5)';
    const bloomBlend = o.theme === 'light' ? 'multiply' : 'screen';
    let bloomOpacity = '';
    if (o.bloom && o.theme === 'dark' && o.style !== 'daybreak') {
      bctx.clearRect(0, 0, bloom.width, bloom.height);
      bctx.drawImage(main, 0, 0, bloom.width, bloom.height);
      if (o.style === 'pixel') bctx.drawImage(masked, 0, 0, bloom.width, bloom.height);
      if (o.fill) { bctx.globalAlpha = 0.28; bctx.drawImage(masked, 0, 0, bloom.width, bloom.height); bctx.globalAlpha = 1; }
      bloomOpacity = o.style === 'engrave' ? '0.35' : o.style === 'pixel' ? '0.45' : '0.85';
    } else if (o.bloom && o.theme === 'dark') {
      bctx.clearRect(0, 0, bloom.width, bloom.height); bctx.drawImage(masked, 0, 0, bloom.width, bloom.height); bloomOpacity = '0.5';
    } else if (o.bloom && o.theme === 'light') {
      // Paper analogue of the bloom: the pastel planet, blurred and multiplied under the ink (see .stage__bloom).
      bctx.clearRect(0, 0, bloom.width, bloom.height); bctx.imageSmoothingEnabled = true;
      bctx.drawImage(glow, x0 / 4, y0 / 4, cols * sx / 4, rows * sy / 4); bloomOpacity = String(o.paperBloom ?? 0.34);
    } else { bctx.clearRect(0, 0, bloom.width, bloom.height); }
    const bloomKey = `${bloomFilter}|${bloomBlend}|${bloomOpacity}`;
    if (lastBloomKey !== bloomKey) {
      bloom.style.filter = bloomFilter;
      bloom.style.mixBlendMode = bloomBlend;
      if (bloomOpacity) bloom.style.opacity = bloomOpacity;
      lastBloomKey = bloomKey;
    }

    function colorize() {
      ctx.save(); ctx.globalCompositeOperation = 'source-in'; ctx.imageSmoothingEnabled = true;
      ctx.drawImage(color, x0, y0, cols * sx, rows * sy); ctx.restore();
    }
    function drawPixelGaps() {
      // Tiles with a hairline gutter: paint the scaled bitmap, then clear the gutters on a grid anchored at (x0, y0).
      mctx.setTransform(underDpr, 0, 0, underDpr, 0, 0); mctx.globalCompositeOperation = 'destination-out'; mctx.fillStyle = '#000';
      for (let i = 0; i <= cols; i++) mctx.fillRect(x0 + i * sx - 0.5, y0, 1, rows * sy);
      for (let j = 0; j <= rows; j++) mctx.fillRect(x0, y0 + j * sy - 0.5, cols * sx, 1);
      mctx.globalCompositeOperation = 'source-over';
    }
  }

  function frame(now) {
    raf = 0; if (!running) return;
    const dt = Math.min(0.05, (now - last) / 1000); last = now; const t = (now - t0) / 1000;
    const anim = o.motion && !reduce.matches;
    // light: eclipse → rest on arrival (the brand's rise), then follows the chosen source with a soft spring
    const intro = anim ? smooth(t / 2.2) : 1;
    const target = targetLight(t);
    const want = intro < 1 ? norm(lightForReveal(intro).map((v, i) => v * (1 - intro) + target[i] * intro)) : target;
    // The light leans toward the cursor slowly and can only turn so fast. Following it on a quick spring let a
    // scribbling pointer flip the lit side of the page's brightest, largest object several times a second.
    const k = 1 - Math.exp(-dt * 1.4);
    let next = norm(light.map((v, i) => v + (want[i] - v) * k));
    if (intro >= 1) {
      const turn = Math.acos(clamp(light[0] * next[0] + light[1] * next[1] + light[2] * next[2], -1, 1)), cap = LIGHT_TURN_MAX * dt;
      if (turn > cap) next = norm(light.map((v, i) => v + (next[i] - v) * (cap / turn)));
    }
    light = next;
    pointer.lens += ((pointer.active && o.light !== 'off' && performance.now() - pointer.lastMove < 2500 ? 1 : 0) - pointer.lens) * (1 - Math.exp(-dt * 6));
    ripples = ripples.filter((r) => now - r.t < 1400);
    if (anim || wantJob || pointer.active || ripples.length) { request(now); if (pending) wantJob = false; }
    // Draw only when something changed: a new field from the worker, a live lens or ripple, or retyping digits.
    if (dirty || pointer.lens > 0.001 || ripples.length || wasLens || (o.style === 'digits' && anim)) {
      const started = performance.now(); draw(now); const ms = performance.now() - started;
      cost.draw += ms; cost.draws += 1; if (ms > cost.peak) cost.peak = ms;
    }
    wasLens = pointer.lens > 0.001 || ripples.length > 0; dirty = false;
    const settled = !anim && !pointer.active && !ripples.length && pointer.lens < 0.01;
    if (!settled) {
      const slowIdle = o.jobMs > 16 && field && intro >= 1 && !pointer.active && !ripples.length && pointer.lens < 0.001 && !wasLens && o.style !== 'digits' && now - geoAt >= GROW_HOLD;
      if (slowIdle) {
        const wait = Math.max(4, o.jobMs - (now - lastJob));
        idleTimer = setTimeout(() => { idleTimer = 0; if (running && !raf) raf = requestAnimationFrame(frame); }, wait);
      } else {
        raf = requestAnimationFrame(frame);
      }
    }
  }

  let sampled = false; // sticky: the worker has answered once, so the planet can be drawn (the hero intro waits on it)
  let drawn = null, wasLens = false, wantJob = true, latticeTurn = false, lastJob = 0; // wantJob: something outside the animation changed, so resample once
  function start() { if (running) return; running = true; last = performance.now(); raf = requestAnimationFrame(frame); }
  function stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; } }
  function kick() { if (!running && visible && onscreen) start(); else if (running && !raf) { if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; } raf = requestAnimationFrame(frame); } }
  function sync() { if (visible && onscreen) { stop(); start(); } else stop(); } // restart cancels the old loop, so loops never stack

  const ro = new ResizeObserver(() => { layout(); kick(); }); ro.observe(host);
  const io = new IntersectionObserver(([e]) => { onscreen = e.isIntersecting; sync(); }); io.observe(host);
  const onVis = () => { visible = !document.hidden; sync(); }; document.addEventListener('visibilitychange', onVis);
  const zone = o.pointerZone || host;
  const toLocal = (e) => { const r = readHostRect(); return [(e.clientX - r.left) * W / (r.width || 1), (e.clientY - r.top) * H / (r.height || 1)]; };
  const still = () => !o.motion || reduce.matches;
  const onMove = (e) => { if (still()) return; [pointer.x, pointer.y] = toLocal(e); pointer.active = true; pointer.lastMove = performance.now(); kick(); };
  const onLeave = () => { pointer.active = false; kick(); };
  const onDown = (e) => { if (still() || e.target.closest('a,button,input,select,label,[role="button"]')) return; const [x, y] = toLocal(e); ripples.push({ x, y, t: performance.now() }); kick(); };
  zone.addEventListener('pointermove', onMove, { passive: true }); zone.addEventListener('pointerleave', onLeave); zone.addEventListener('pointerdown', onDown);
  const onScroll = () => {
    hostRectDirty = true;
    if (o.light !== 'scroll') return;
    const el = o.scrollEl || document.scrollingElement;
    scrollP = clamp(el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight));
    kick();
  };
  addEventListener('scroll', onScroll, { passive: true });

  layout(); start();
  return {
    set(next) { const relayout = next.relayout || ['comp', 'style', 'cell'].some((key) => key in next && next[key] !== o[key]); delete next.relayout; Object.assign(o, next); if ('cell' in next && next.cell == null) o.cell = null; if (relayout) layout(); dirty = true; wantJob = true; if (still()) { pointer.active = false; pointer.lens = 0; } field = relayout ? null : field; kick(); },
    get options() { return { ...o, cell: spec().cell }; },
    /** True once the first planet sample has arrived. */
    get ready() { return sampled; },
    /** The planet at the size the page placed it (`o.geo`), before any follow(). */
    get rest() { return rest0 ? { ...rest0, W, H } : null; },
    /** Grow or move the planet by adding cells: the canvases and their grids stay where they are and the field re-samples at this geometry. */
    follow(g) { if (!geo || (Math.abs(g.R - geo.R) < 0.25 && Math.abs(g.cy - geo.cy) < 0.25 && Math.abs(g.cx - geo.cx) < 0.25)) return; geo = { cx: g.cx, cy: g.cy, R: g.R }; geoAt = performance.now(); wantJob = true; kick(); },
    /** Planet centre and radius in the host's own (untransformed) pixels. */
    get geo() { return geo ? { ...geo, W, H } : null; },
    /** The planet as it is on screen right now, transforms included, in viewport px: what field.setPlanet takes. */
    get screen() { if (!geo) return null; const r = readHostRect(); const k = r.width / W; return { x: r.left + geo.cx * k, y: r.top + geo.cy * k, r: geo.R * k, light: [...light] }; },
    /** Measured cost since the last call: draw ms (mean, peak), draws per second, worker ms per job, jobs per second. */
    stats() { const now = performance.now(), s = Math.max(0.001, (now - cost.since) / 1000); const out = { drawMs: cost.draws ? cost.draw / cost.draws : 0, drawPeak: cost.peak, draws: cost.draws / s, jobMs: cost.jobs ? cost.job / cost.jobs : 0, jobs: cost.jobs / s, flips: cost.flips / s, cells: field ? field.cols * field.rows : 0, dots: field && field.lat ? field.lat.cols * field.lat.rows : 0 }; cost.flips = 0; cost.draw = 0; cost.draws = 0; cost.peak = 0; cost.job = 0; cost.jobs = 0; cost.since = now; return out; },
    destroy() { stop(); ro.disconnect(); io.disconnect(); worker.terminate(); document.removeEventListener('visibilitychange', onVis); zone.removeEventListener('pointermove', onMove); zone.removeEventListener('pointerleave', onLeave); zone.removeEventListener('pointerdown', onDown); removeEventListener('scroll', onScroll); host.replaceChildren(); },
  };
}
