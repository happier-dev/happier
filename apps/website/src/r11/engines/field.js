// Living field: one fixed glyph layer behind the whole page. Waves and patterns drift through it, the pointer
// leaves a wake in it, clicks ripple through it, and the planet's atmosphere dissolves into it.
//
// Method adapted from Synara's AsciiWaveBackground (MIT licensed; refs/round3/synara-AsciiWaveBackground.MIT.tsx):
// a glyph atlas pre-rendered once, a layer filled a slice per frame, per-cell alpha cut with a tiny mask the GPU
// scales up, 3D value noise sampled every 2 cells and interpolated, blotches / currents / rings cross-fading,
// wobbling click ripples, and glyph scramble only where ink is visible.
//
// What differs from Synara:
// - Page-wide and scroll-aware. The grid stays fixed on screen, a sky at depth, while the pattern moves through it
//   at `parallax` speed, so glyphs never slide against body text and scrolling repaints nothing but one small mask.
// - The two masks (ink, accent) become one RGBA mask at lattice resolution: each sample carries its own colour.
//   That removes the scratch surface, the second composite and the per-cell JS loop, and hue can drift by position.
// - A pointer wake, built only from bounded, self-ending parts, as Synara's clicks are: a soft trail on a coarse grid
//   (capped per cell, fading in about a second) plus small ripples dropped along the pointer's path (capped in number,
//   each fading on its own). An earlier full-screen wave equation filled the viewport with interfering fronts that
//   shifted the whole pattern's phase and colour under heavy movement, and strobed.
// - Planet coupling (setPlanet): density and warmth rise toward the planet in the planet's own halo colours.
// - Quiet zones (setQuiet): the field dims softly behind running text, so it can stay plainly visible elsewhere.
//
// Round 4: one quiet material. `marks: 'dots'` (the default) swaps the glyphs for a fixed stipple of round dots on a
// square pitch, the same dot language as the planet and the card art. Each dot keeps its size for life (a hash of
// its cell), so nothing retypes or twinkles: the only motion is the mask drifting at `pace`, colour stays near the
// planet (`tint` scales the drifting hue elsewhere), the pointer leaves a soft bounded trail, and only clicks send
// ripples (`pathRipples: false`). Glyph mode remains for comparison.
import { PLANET_SAMPLER } from './planet.mjs';
import { deepInk } from './ink.js';

const { PLANET_PALETTES, gradient } = PLANET_SAMPLER;

const GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const FONT_SIZE_PX = 10;
const LINE_HEIGHT_PX = 13;
const MAX_BACKING_PIXELS = 4_000_000; // two full-size RGBA surfaces: about 32 MiB at most
const FIELD_STEP = 2; // pattern samples every N cells; the GPU's bilinear upscale of the mask interpolates between
const IDLE_FPS = 15;
const ACTIVE_FPS = 40;
const IDLE_SCRAMBLE = 0.025; // share of visible cells that retype per frame
const ACTIVE_SCRAMBLE = 0.35; // extra share inside a ripple or a wake
const PATCH_LOW = 0.36;
const PATCH_HIGH = 0.72;
const PATTERN_MS = 20_000;
const CROSSFADE_MS = 4_000;
const REVEAL_MS = 1200;
const START_DELAY_MS = 300;

const RIPPLE_SPEED = 0.55; // px per ms
const RIPPLE_BAND = 30;
const RIPPLE_LIFE_MS = 2600;
const RIPPLE_WOBBLE = 34;
const MAX_RIPPLES = 6;
const CLICK_SLOP = 4;
const INTERACTIVE = "a,button,input,textarea,select,label,summary,[contenteditable='true'],[role='button'],[role='combobox'],[role='menuitem'],[role='option'],[role='textbox'],[role='dialog'],[role='menu'],[role='listbox']";

const WAKE_CELL = 16; // px per trail-grid cell
const TRAIL_TAU = 1.1; // seconds for the trail to fall to 1/e
const WAKE_RADIUS = 2.6; // stamp radius in trail cells
const WAKE_FLOOR = 0.015; // below this the trail is cleared and stops costing anything
const WAKE_TRAIL = 0.3; // trail added per full-length stamp at full speed; follows distance, not event count
const TRAIL_MAX = 0.6; // per-cell ceiling, so scribbling can only ever reach a soft glow
const WAKE_STAMP_PX = WAKE_CELL * 1.5; // spacing between stamps along a stroke
// Ripples dropped along the pointer's path: smaller, quicker and fainter than a click's.
const TRAVEL_PX = 120; // pointer travel between two path ripples
const TRAVEL = { life: 1400, speed: 0.3, band: 18, gain: 0.55 };
const MAX_TRAVEL_RIPPLES = 5; // at the cap, new ones are skipped rather than old ones cut short
const CLICK = { life: RIPPLE_LIFE_MS, speed: RIPPLE_SPEED, band: RIPPLE_BAND, gain: 1 };
const DOT_RADII = [0.62, 0.78, 0.92, 1.08]; // css px; one is picked per cell, once
const dotHash = (i) => { let h = Math.imul(i ^ 0x9e3779b9, 2654435761); h ^= h >>> 15; h = Math.imul(h, 2246822519); return ((h ^ (h >>> 13)) >>> 0) / 4294967296; };

/** Blotch size per axis, drift in noise cells per second, band direction, spacing and speed. */
export const FIELD_PATTERNS = {
  blotches: { label: 'Blotches', scaleX: 190, scaleY: 150, driftX: 0.1, driftY: -0.06, waveX: 0.8, waveY: 0.6, waveLength: 70, waveSpeed: 1.3, radial: false },
  currents: { label: 'Currents', scaleX: 360, scaleY: 80, driftX: 0.16, driftY: 0.01, waveX: 0.25, waveY: 1, waveLength: 38, waveSpeed: 1.8, radial: false },
  rings: { label: 'Rings', scaleX: 150, scaleY: 150, driftX: -0.06, driftY: 0.09, waveX: 0, waveY: 0, waveLength: 55, waveSpeed: 1.5, radial: true },
};
const CYCLE = ['blotches', 'currents', 'rings'];

const hash3 = (x, y, z) => { let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1274126177)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const sstep = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
function noise3(x, y, z) {
  const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
  let fx = x - x0, fy = y - y0, fz = z - z0;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
  const a = hash3(x0, y0, z0), b = hash3(x0 + 1, y0, z0), c = hash3(x0, y0 + 1, z0), d = hash3(x0 + 1, y0 + 1, z0);
  const e = hash3(x0, y0, z0 + 1), f = hash3(x0 + 1, y0, z0 + 1), g = hash3(x0, y0 + 1, z0 + 1), h = hash3(x0 + 1, y0 + 1, z0 + 1);
  const p = a + (b - a) * fx, q = c + (d - c) * fx, r = e + (f - e) * fx, s = g + (h - g) * fx;
  const u = p + (q - p) * fy, v = r + (s - r) * fy;
  return u + (v - u) * fz;
}

const SAMPLE = { patch: 0, wave: 0 };
function sampleField(P, x, y, cx, cy, t) {
  const n = 0.68 * noise3(x / P.scaleX + t * P.driftX, y / P.scaleY + t * P.driftY, t * 0.18)
    + 0.32 * noise3(x / 70 - t * 0.08, y / 52, t * 0.35 + 17);
  const band = P.radial ? Math.hypot(x - cx, y - cy) : x * P.waveX + y * P.waveY;
  const wave = 0.5 + 0.5 * Math.sin(band / P.waveLength - t * P.waveSpeed + n * 5);
  SAMPLE.wave = wave;
  SAMPLE.patch = sstep(PATCH_LOW, PATCH_HIGH, n + 0.1 * (wave - 0.5));
  return SAMPLE;
}

// Colour tables from the planet's own palette, so the field and the planet can never disagree.
function buildTheme(theme, marks) {
  const dark = theme !== 'light';
  const palette = PLANET_PALETTES[dark ? 'dark' : 'light'];
  const hue = new Uint8ClampedArray(65 * 3), halo = new Uint8ClampedArray(65 * 3);
  for (let i = 0; i <= 64; i++) {
    // Skip the body gradient's darkest stops: at low alpha they would vanish into the page.
    let c = gradient(palette.body, 0.04 + (i / 64) * 0.82);
    let h = gradient(palette.halo, i / 64);
    if (dark) { c = lift(c, 0.34); h = lift(h, 0.14); } else { c = deepInk(c[0], c[1], c[2], 1); h = deepInk(h[0], h[1], h[2], 1); }
    hue.set(c, i * 3); halo.set(h, i * 3);
  }
  // Light is a white page (owner, round 12): neutral ink, no hue drift across the field, a quieter resting layer.
  // The planet's halo keeps its colours; only the field itself goes neutral.
  if (!dark) for (let i = 0; i <= 64; i++) hue.set([24, 24, 27], i * 3);
  if (marks === 'dots') return dark
    ? { dark, ink: [236, 230, 220], hue, halo, maxAlpha: 0.56, hueGain: 1.2, nearGain: 0.9 }
    : { dark, ink: [24, 24, 27], hue, halo, maxAlpha: 0.26, hueGain: 1, nearGain: 0.9 };
  return dark
    ? { dark, ink: [240, 238, 232], hue, halo, maxAlpha: 0.42, hueGain: 1.3, nearGain: 1.1 }
    : { dark, ink: [24, 24, 27], hue, halo, maxAlpha: 0.24, hueGain: 1, nearGain: 1.1 };
}
const lift = (c, k) => [c[0] + (255 - c[0]) * k, c[1] + (255 - c[1]) * k, c[2] + (255 - c[2]) * k];

export function createField(canvas, initial = {}) {
  const o = { theme: 'dark', motion: true, pattern: 'blotches', intensity: 1, parallax: 0.55, wake: 0.75, font: '"JetBrains Mono", ui-monospace, monospace', noRipple: null,
    marks: 'dots', pitch: 6, pace: 0.5, tint: 0.3, pathRipples: false, clickGain: 0.85,
    rest: 1, peak: Infinity, bands: 1, shine: 1, touch: 1, ...initial }; // rest..touch: engines/calm.js; the defaults are the earlier look
  const dots = () => o.marks === 'dots';
  const ctx = canvas.getContext('2d');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const seed = Math.random() * 1000;
  const firstPattern = Math.floor(Math.random() * CYCLE.length);
  const t0 = performance.now();

  let width = 0, height = 0, dpr = 1, f = null, atlas = null, tones = buildTheme(o.theme, o.marks);
  let timer = 0, raf = 0, lastDraw = 0, lastActive = -1e6, reveal0 = null, built = false, lastW = 0, maxH = 0, builtDpr = 1, dead = false;
  let planet = null, quiet = [], quietDirty = true, ripples = [], segments = [];
  let scrollY = window.scrollY, pageH = 1;
  const pointer = { x: 0, y: 0, t: 0, on: false };
  const wake = { cols: 0, rows: 0, trail: null, level: 0, last: 0, travel: 0 };
  const cost = { sum: 0, n: 0, peak: 0, frames: 0, since: t0 };

  const still = () => !o.motion || reduce.matches;

  function buildAtlas(cellW, cellH) {
    if (dots()) {
      const a = document.createElement('canvas'); a.width = DOT_RADII.length * cellW; a.height = cellH;
      const x = a.getContext('2d'); x.fillStyle = '#fff';
      DOT_RADII.forEach((r, i) => { x.beginPath(); x.arc(i * cellW + cellW / 2, cellH / 2, r * dpr, 0, Math.PI * 2); x.fill(); });
      return a;
    }
    const a = document.createElement('canvas'); a.width = GLYPHS.length * cellW; a.height = cellH;
    const x = a.getContext('2d'); x.font = `${FONT_SIZE_PX * dpr}px ${o.font}`; x.textBaseline = 'middle'; x.textAlign = 'center'; x.fillStyle = '#fff';
    for (let i = 0; i < GLYPHS.length; i++) x.fillText(GLYPHS[i], i * cellW + cellW / 2, cellH / 2);
    return a;
  }

  function build() {
    builtDpr = window.devicePixelRatio || 1;
    width = window.innerWidth; maxH = width === lastW ? Math.max(window.innerHeight, maxH) : window.innerHeight; lastW = width; height = maxH;
    dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(MAX_BACKING_PIXELS / Math.max(1, width * height)));
    canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
    canvas.style.width = width + 'px'; canvas.style.height = height + 'px';
    ctx.font = `${FONT_SIZE_PX}px ${o.font}`;
    const cellW = Math.max(1, Math.round((dots() ? o.pitch : ctx.measureText('M').width + 1) * dpr));
    const cellH = Math.max(1, Math.round((dots() ? o.pitch : LINE_HEIGHT_PX) * dpr));
    // Whole mask samples only: the mask maps exactly onto a whole number of cells.
    const lc = Math.max(1, Math.ceil(canvas.width / (cellW * FIELD_STEP))), lr = Math.max(1, Math.ceil(canvas.height / (cellH * FIELD_STEP))); // never 0: a window measured at zero size mid-resize made createImageData throw
    const cols = lc * FIELD_STEP, rows = lr * FIELD_STEP;
    atlas = buildAtlas(cellW, cellH);
    const layer = document.createElement('canvas'); layer.width = cols * cellW; layer.height = rows * cellH;
    const mask = document.createElement('canvas'); mask.width = lc; mask.height = lr;
    const glyphs = new Uint8Array(cols * rows);
    for (let i = 0; i < glyphs.length; i++) glyphs[i] = dots() ? Math.min(DOT_RADII.length - 1, (dotHash(i) * DOT_RADII.length) | 0) : Math.floor(Math.random() * GLYPHS.length);
    const maskCtx = mask.getContext('2d');
    f = { cols, rows, cellW, cellH, lc, lr, glyphs, layer, layerCtx: layer.getContext('2d'), mask, maskCtx, image: maskCtx.createImageData(lc, lr), quiet: new Float32Array(lc * lr), filled: 0 };
    wake.cols = Math.ceil(width / WAKE_CELL) + 2; wake.rows = Math.ceil(height / WAKE_CELL) + 2;
    wake.trail = new Float32Array(wake.cols * wake.rows); wake.level = 0;
    pageH = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    quietDirty = true;
    reveal0 = null; built = true;
  }

  const drawGlyph = (index) => {
    const x = (index % f.cols) * f.cellW, y = Math.floor(index / f.cols) * f.cellH;
    f.layerCtx.clearRect(x, y, f.cellW, f.cellH);
    f.layerCtx.drawImage(atlas, f.glyphs[index] * f.cellW, 0, f.cellW, f.cellH, x, y, f.cellW, f.cellH);
  };

  // ── Wake: pointer travel pushes a little water ────────────────────────────────────────────
  function stamp(px, py, amount, weight) {
    const gx = px / WAKE_CELL, gy = py / WAKE_CELL, R = Math.ceil(WAKE_RADIUS * 2);
    const x0 = Math.max(1, Math.floor(gx - R)), x1 = Math.min(wake.cols - 2, Math.ceil(gx + R));
    const y0 = Math.max(1, Math.floor(gy - R)), y1 = Math.min(wake.rows - 2, Math.ceil(gy + R));
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
      const d2 = (i - gx) ** 2 + (j - gy) ** 2; const g = Math.exp(-d2 / (2 * WAKE_RADIUS * WAKE_RADIUS));
      const k = j * wake.cols + i;
      wake.trail[k] = Math.min(TRAIL_MAX, wake.trail[k] + amount * g * WAKE_TRAIL * weight);
      if (wake.trail[k] > wake.level) wake.level = wake.trail[k];
    }
  }

  function stepWake(now) {
    const dt = Math.min(0.05, (now - (wake.last || now)) / 1000); wake.last = now;
    for (const s of segments) {
      // A fast flick and a slow drift both read: strength follows speed with a soft shoulder.
      const speed = s.d / Math.max(0.008, s.dt); const amount = (1 - Math.exp(-speed / 900)) * o.wake;
      const steps = Math.max(1, Math.ceil(s.d / WAKE_STAMP_PX)); const weight = Math.min(1, s.d / steps / WAKE_STAMP_PX);
      for (let q = 1; q <= steps; q++) stamp(s.x0 + ((s.x1 - s.x0) * q) / steps, s.y0 + ((s.y1 - s.y0) * q) / steps, amount, weight);
      wake.travel += s.d;
      if (wake.travel >= TRAVEL_PX) {
        wake.travel %= TRAVEL_PX;
        let live = 0; for (const r of ripples) if (r.kind === TRAVEL) live++;
        if (o.pathRipples && live < MAX_TRAVEL_RIPPLES && amount > 0.05) addRipple(s.x1, s.y1, TRAVEL, amount, now);
      }
    }
    segments.length = 0;
    if (wake.level < WAKE_FLOOR) return;
    const W = wake.cols, H = wake.rows, tr = wake.trail; const fall = Math.exp(-dt / TRAIL_TAU); let level = 0;
    for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
      const k = j * W + i; const a = tr[k];
      const v = (a + 0.09 * (tr[k - 1] + tr[k + 1] + tr[k - W] + tr[k + W] - 4 * a)) * fall; tr[k] = v; if (v > level) level = v;
    }
    wake.level = level;
    if (level < WAKE_FLOOR) { tr.fill(0); wake.level = 0; }
  }
  function addRipple(x, y, kind, gain, now) {
    ripples.push({ x, y, t: now, kind, gain: kind.gain * gain, a: Math.random() * Math.PI * 2, b: Math.random() * Math.PI * 2 });
  }
  function wakeAt(arr, x, y) {
    const gx = x / WAKE_CELL, gy = y / WAKE_CELL; const i = gx | 0, j = gy | 0;
    if (i < 0 || j < 0 || i >= wake.cols - 1 || j >= wake.rows - 1) return 0;
    const fx = gx - i, fy = gy - j, k = j * wake.cols + i;
    const a = arr[k] + (arr[k + 1] - arr[k]) * fx, b = arr[k + wake.cols] + (arr[k + wake.cols + 1] - arr[k + wake.cols]) * fx;
    return a + (b - a) * fy;
  }

  // ── Quiet zones ───────────────────────────────────────────────────────────────────────────
  function fillQuiet() {
    const q = f.quiet; q.fill(1);
    const sw = (f.cellW * FIELD_STEP) / dpr, sh = (f.cellH * FIELD_STEP) / dpr;
    for (const zone of quiet) {
      const r = zone.el.getBoundingClientRect();
      if (r.bottom < -60 || r.top > height + 60 || !r.width) continue;
      const feather = zone.feather, floor = zone.level;
      const x0 = Math.max(0, Math.floor((r.left - feather) / sw)), x1 = Math.min(f.lc - 1, Math.ceil((r.right + feather) / sw));
      const y0 = Math.max(0, Math.floor((r.top - feather) / sh)), y1 = Math.min(f.lr - 1, Math.ceil((r.bottom + feather) / sh));
      for (let j = y0; j <= y1; j++) {
        const y = (j + 0.5) * sh; const dy = Math.max(r.top - y, 0, y - r.bottom);
        for (let i = x0; i <= x1; i++) {
          const x = (i + 0.5) * sw; const dx = Math.max(r.left - x, 0, x - r.right);
          const v = floor + (1 - floor) * sstep(0, feather, Math.hypot(dx, dy));
          const k = j * f.lc + i; if (v < q[k]) q[k] = v;
        }
      }
    }
  }

  // ── Frame ─────────────────────────────────────────────────────────────────────────────────
  function draw(now) {
    const started = performance.now();
    if (f.filled < f.glyphs.length) {
      const end = Math.min(f.glyphs.length, f.filled + 2500);
      for (let i = f.filled; i < end; i++) drawGlyph(i);
      f.filled = end;
      if (f.filled < f.glyphs.length) return; // publish only a complete layer
    }
    if (reveal0 === null) reveal0 = now;
    const isStill = still();
    const reveal = isStill ? 1 : sstep(0, REVEAL_MS, now - reveal0);
    const clock = isStill ? t0 + 6000 : now;
    const t = (clock / 1000) * o.pace + seed;
    const elapsed = clock - t0;

    let P = null, Q = null, mix = 0;
    if (o.pattern === 'cycle') {
      const cycle = Math.floor(elapsed / PATTERN_MS);
      P = FIELD_PATTERNS[CYCLE[(firstPattern + cycle) % CYCLE.length]];
      mix = sstep(PATTERN_MS - CROSSFADE_MS, PATTERN_MS, elapsed % PATTERN_MS);
      if (mix > 0) Q = FIELD_PATTERNS[CYCLE[(firstPattern + cycle + 1) % CYCLE.length]];
    } else P = FIELD_PATTERNS[o.pattern] || FIELD_PATTERNS.blotches;

    ripples = ripples.filter((r) => now - r.t < r.kind.life);
    const wakeOn = wake.level >= WAKE_FLOOR;
    const scroll = isStill ? 0 : scrollY * o.parallax;
    const scrollP = isStill ? 0 : clamp01(scrollY / pageH);
    const { lc, lr, image, cellW, cellH, cols } = f;
    const bytes = image.data;
    const { ink, hue, halo, maxAlpha, hueGain, nearGain } = tones;
    const pl = planet, rx = pl ? pl.x : width / 2, ry = pl ? pl.y : height / 2;
    const lx = pl && pl.light ? pl.light[0] : -0.45, ly = pl && pl.light ? pl.light[1] : -0.55;
    const useQuiet = quiet.length > 0;
    if (useQuiet && quietDirty) { fillQuiet(); quietDirty = false; }
    const sw = (cellW * FIELD_STEP) / dpr, sh = (cellH * FIELD_STEP) / dpr;
    // Palette follows the page: a slow slide along the daybreak ramp from the top of the page to the bottom.
    const drift = scrollP * 0.34 + t * 0.006;

    let k = 0;
    for (let j = 0; j < lr; j++) {
      const y = (j + 0.5) * sh, yp = y + scroll;
      for (let i = 0; i < lc; i++, k++) {
        const x = (i + 0.5) * sw;
        const trail = wakeOn ? wakeAt(wake.trail, x, y) : 0;
        const a = sampleField(P, x, yp, rx, ry + scroll, t);
        let patch = a.patch, band = a.wave;
        if (Q) { const pa = patch, wa = band; const b = sampleField(Q, x, yp, rx, ry + scroll, t); patch = pa + (b.patch - pa) * mix; band = wa + (b.wave - wa) * mix; }

        // Planet: an atmosphere that thins out. Inside the disc the field gives way to the planet itself.
        let near = 0, inside = 1, haloT = 0, facing = 0;
        if (pl) {
          const dx = x - pl.x, dy = y - pl.y, d = Math.hypot(dx, dy) || 1, q = d / pl.r;
          inside = sstep(0.97, 1.16, q); // under the planet's own dense halo, the field makes way
          if (q < 5) {
            const alt = Math.max(0, q - 1);
            facing = clamp01(((dx * lx + dy * ly) / d) * 0.8 + 0.5);
            near = (0.62 * Math.exp(-alt * 3.4) + 0.38 * Math.exp(-alt * 1.05)) * (0.42 + 0.58 * facing);
            haloT = clamp01((dy / pl.r + 1) / 2 - (dx / pl.r) * 0.2); // the sampler's own halo position
          }
        }
        const fill = dots() ? patch : patch + (1 - patch) * near * 0.92; // glyphs: density rises toward the planet
        const bw = 0.7 * o.bands; // band contrast: 0.7 is the earlier swing between trough and crest
        let alpha = maxAlpha * fill * fill * (1 - bw + bw * (band + (1 - band) * near * 0.45));
        // Dots: the planet's halo is already dots on its own lattice. The field gives way, so the two grids never beat.
        alpha *= dots() ? 1 - clamp01(near * 2.4) : 1 + near * nearGain;

        // Hue drifts by position: slow, wide bands; most of the field stays neutral ink.
        const hx = Math.sin(x * 0.0021 + yp * 0.0013 + t * 0.021) + Math.sin(yp * 0.0017 - x * 0.0009 - t * 0.014 + 1.7);
        const tint = sstep(0.1, 1.15, Math.abs(hx)) * 0.72 * o.tint;
        let hueIdx = (0.5 + 0.3 * hx + drift) % 1; if (hueIdx < 0) hueIdx += 1;
        hueIdx = hueIdx < 0.5 ? hueIdx * 2 : 2 - hueIdx * 2; // mirrored, so the ramp never jumps
        const hi = Math.round(hueIdx * 64) * 3;
        let cr = ink[0] + (hue[hi] - ink[0]) * tint, cg = ink[1] + (hue[hi + 1] - ink[1]) * tint, cb = ink[2] + (hue[hi + 2] - ink[2]) * tint;
        alpha *= 1 + tint * (hueGain - 1) * o.shine;
        // Resting field done. A soft ceiling rounds the crests off (slope 1 near zero, so faint dots keep their level),
        // then `rest` sets the whole resting layer apart from the pointer response below.
        if (o.peak < 8) { const cap = maxAlpha * o.peak; alpha = cap * (1 - Math.exp(-alpha / cap)); }
        alpha *= o.rest;

        if (near > 0.004) {
          const ni = Math.round(haloT * 64) * 3; const w = clamp01(near * 1.9);
          cr += (halo[ni] - cr) * w; cg += (halo[ni + 1] - cg) * w; cb += (halo[ni + 2] - cb) * w;
        }

        // Pointer wake: the trail lifts ink softly and warms it. It only adds light where the pointer has just been.
        const active = trail;
        if (trail > 0.004) {
          alpha += maxAlpha * trail * (0.8 + 1.2 * patch) * o.intensity * 0.85 * o.touch;
          const w = Math.min(0.75, trail * 1.25);
          cr += (hue[hi] - cr) * w; cg += (hue[hi + 1] - cg) * w; cb += (hue[hi + 2] - cb) * w;
        }

        // Ripples, as in Synara: a wobbling ring, brightest where it crosses a blotch. Clicks send big ones, pointer
        // travel small ones; every ripple ends on its own.
        let ring = 0;
        if (ripples.length) {
          const warp = (noise3(x / 60, y / 60, t * 0.6) - 0.5) * RIPPLE_WOBBLE;
          for (const r of ripples) {
            const K = r.kind, age = now - r.t, rx0 = x - r.x, ry0 = y - r.y, dist = Math.hypot(rx0, ry0), rad = age * K.speed;
            if (Math.abs(dist - rad) > 2 * K.band + RIPPLE_WOBBLE + 0.1 * rad) continue;
            const ang = Math.atan2(ry0, rx0);
            const lobes = rad * (0.06 * Math.sin(3 * ang + r.a + t) + 0.04 * Math.sin(5 * ang + r.b - t * 1.3));
            const off = (dist - rad - lobes - warp) / K.band;
            if (off > -2 && off < 2) { const fade = 1 - age / K.life; ring += Math.exp(-off * off) * fade * fade * r.gain; }
          }
          if (ring > 1) ring = 1;
          if (ring > 0.04) {
            alpha += ring * (0.5 + 0.5 * patch) * o.touch;
            const w = Math.min(1, ring * 1.5);
            cr += (hue[hi] - cr) * w; cg += (hue[hi + 1] - cg) * w; cb += (hue[hi + 2] - cb) * w;
          }
        }

        alpha *= inside * reveal * o.intensity;
        if (useQuiet) alpha *= f.quiet[k];
        if (alpha > 1) alpha = 1;
        const b4 = k * 4;
        bytes[b4] = cr; bytes[b4 + 1] = cg; bytes[b4 + 2] = cb; bytes[b4 + 3] = alpha * 255;

        // Only visible cells need fresh glyphs. One draw per lattice sample at four times the per-cell rate.
        if (!isStill && !dots() && alpha > 0.01) {
          const rate = (IDLE_SCRAMBLE + ACTIVE_SCRAMBLE * Math.max(ring, active)) * 4;
          if (Math.random() < rate) {
            const cell = (j * FIELD_STEP + ((Math.random() * FIELD_STEP) | 0)) * cols + i * FIELD_STEP + ((Math.random() * FIELD_STEP) | 0);
            f.glyphs[cell] = Math.floor(Math.random() * GLYPHS.length);
            drawGlyph(cell);
          }
        }
      }
    }
    f.maskCtx.putImageData(image, 0, 0);
    // Glyph layer -> cut and coloured by the mask -> done. `source-in` takes colour and alpha from the mask.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'copy';
    ctx.drawImage(f.layer, 0, 0);
    ctx.globalCompositeOperation = 'source-in';
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(f.mask, 0, 0, lc, lr, 0, 0, f.layer.width, f.layer.height);
    ctx.globalCompositeOperation = 'source-over';

    const ms = performance.now() - started;
    cost.sum += ms; cost.n += 1; cost.frames += 1; if (ms > cost.peak) cost.peak = ms;
  }

  // ── Scheduling: 15 fps on a plain timer at idle; animation frames only while something is live ──
  const isActive = (now) => ripples.length > 0 || wake.level >= WAKE_FLOOR || segments.length > 0 || now - lastActive < 180;
  function tick(now) {
    raf = 0; timer = 0;
    if (dead || document.hidden || !f) return;
    const active = isActive(now);
    if (now - lastDraw >= 1000 / (active ? ACTIVE_FPS : IDLE_FPS) - 1) {
      if (!still()) stepWake(now);
      lastDraw = now; draw(now);
    }
    const filling = f.filled < f.glyphs.length;
    if (still() && !filling) return;
    if (active || isActive(performance.now())) raf = requestAnimationFrame(tick);
    else timer = setTimeout(() => tick(performance.now()), Math.max(0, lastDraw + 1000 / IDLE_FPS - now));
  }
  // Draw soon. A pending idle timer gives way to animation frames when something becomes live.
  function wakeUp() {
    if (dead || !f || document.hidden || raf) return;
    if (timer) { clearTimeout(timer); timer = 0; }
    raf = requestAnimationFrame(tick);
  }

  // ── Input ─────────────────────────────────────────────────────────────────────────────────
  let press = null;
  const onMove = (e) => {
    if (e.pointerType === 'touch' || still()) return;
    const now = performance.now();
    if (pointer.on) {
      const d = Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y);
      if (d > 0.5) segments.push({ x0: pointer.x, y0: pointer.y, x1: e.clientX, y1: e.clientY, d, dt: (now - pointer.t) / 1000 });
    }
    pointer.x = e.clientX; pointer.y = e.clientY; pointer.t = now; pointer.on = true;
    if (segments.length > 16) segments.splice(0, segments.length - 16);
    wakeUp();
  };
  const onLeave = () => { pointer.on = false; };
  const onDown = (e) => {
    press = null;
    if (e.button !== 0 || !e.isPrimary) return;
    if (e.target instanceof Element && (e.target.closest(INTERACTIVE) || (o.noRipple && e.target.closest(o.noRipple)))) return;
    press = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };
  const onUp = (e) => {
    const start = press; press = null;
    if (!start || start.id !== e.pointerId) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > CLICK_SLOP) return;
    const sel = window.getSelection(); if (sel && !sel.isCollapsed) return;
    api.ripple(e.clientX, e.clientY);
  };
  const onScroll = () => {
    const nextScrollY = window.scrollY;
    if (nextScrollY !== scrollY) { scrollY = nextScrollY; quietDirty = true; }
    lastActive = performance.now(); if (!still()) wakeUp();
  };
  const onVisibility = () => { wake.last = 0; lastDraw = 0; wakeUp(); };
  const onResize = () => {
    // A phone's address bar changes the height while scrolling; a taller canvas already covers it.
    const widthSame = window.innerWidth === lastW && (window.devicePixelRatio || 1) === builtDpr;
    pageH = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    quietDirty = true;
    if (widthSame && window.innerHeight <= maxH) return;
    build(); wakeUp();
  };
  const onMotionChange = () => { lastDraw = 0; wakeUp(); };
  const bodyObserver = typeof ResizeObserver === 'function' && document.body
    ? new ResizeObserver(() => { quietDirty = true; pageH = Math.max(1, document.documentElement.scrollHeight - window.innerHeight); })
    : null;
  bodyObserver?.observe(document.body);
  window.addEventListener('pointermove', onMove, { passive: true });
  document.documentElement.addEventListener('pointerleave', onLeave);
  window.addEventListener('pointerdown', onDown, { passive: true });
  window.addEventListener('pointerup', onUp, { passive: true });
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', onVisibility);
  reduce.addEventListener?.('change', onMotionChange);

  // Decoration must not compete with first paint: wait, build in an idle slot, then reveal. Rebuild once if the mono
  // face arrives later, so the atlas is never stuck on the fallback font.
  const startTimer = setTimeout(() => {
    const go = () => { if (!dead) { build(); wakeUp(); } };
    if (window.requestIdleCallback) requestIdleCallback(go, { timeout: 1200 }); else go();
  }, START_DELAY_MS);
  document.fonts?.load?.(`${FONT_SIZE_PX}px ${o.font}`).then(() => { if (built && !dead) { build(); wakeUp(); } }).catch(() => {});

  const api = {
    /** Update options: theme, motion, pattern ('cycle' | 'blotches' | 'currents' | 'rings'), intensity, parallax, wake, rest, peak, bands, shine, touch. */
    set(next) {
      const themed = 'theme' in next && next.theme !== o.theme;
      Object.assign(o, next);
      if (themed) tones = buildTheme(o.theme, o.marks);
      lastDraw = 0; wakeUp();
    },
    /** The planet as currently on screen, viewport px; `null` when it has left. Pass `stage.screen`. */
    setPlanet(next) {
      const moved = !planet !== !next || (next && (Math.abs(next.x - planet.x) > 1 || Math.abs(next.y - planet.y) > 1 || Math.abs(next.r - planet.r) > 1));
      planet = next;
      if (moved && still()) { lastDraw = 0; wakeUp(); }
    },
    /** Elements whose running text the field dims behind. `level` is the alpha kept at the centre, `feather` the soft edge in px. */
    setQuiet(elements, { level = 0.28, feather = 56 } = {}) {
      quiet = [...elements].map((el) => ({ el, level, feather }));
      quietDirty = true;
      lastDraw = 0; wakeUp();
    },
    /** Send a ripple from a viewport point (clicks do this on their own). */
    ripple(x, y) {
      if (still()) return;
      addRipple(x, y, CLICK, o.clickGain, performance.now());
      const clicks = ripples.filter((r) => r.kind === CLICK);
      if (clicks.length > MAX_RIPPLES) ripples.splice(ripples.indexOf(clicks[0]), 1);
      wakeUp();
    },
    /** Measured cost since the last call: JS ms per drawn frame (mean, peak), drawn frames per second, sizes. */
    stats() {
      const now = performance.now();
      const out = { ms: cost.n ? cost.sum / cost.n : 0, peak: cost.peak, fps: cost.frames / Math.max(0.001, (now - cost.since) / 1000), samples: f ? f.lc * f.lr : 0, cells: f ? f.cols * f.rows : 0, backing: canvas.width * canvas.height, active: isActive(now), wake: wake.level };
      cost.sum = 0; cost.n = 0; cost.peak = 0; cost.frames = 0; cost.since = now;
      return out;
    },
    destroy() {
      dead = true; clearTimeout(startTimer); clearTimeout(timer); cancelAnimationFrame(raf);
      bodyObserver?.disconnect();
      window.removeEventListener('pointermove', onMove); document.documentElement.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('pointerdown', onDown); window.removeEventListener('pointerup', onUp);
      window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility); reduce.removeEventListener?.('change', onMotionChange);
      ctx.clearRect(0, 0, canvas.width, canvas.height); f = null;
    },
  };
  return api;
}
