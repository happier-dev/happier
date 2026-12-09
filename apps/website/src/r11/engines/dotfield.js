// Animated card dots: a live Daybreak dot field behind any element (the feature-card art).
// art.js owns the scenes and the sampling; this file only animates what it returns, so the still art and the live art
// are one picture. Slow waves travel through the dots (they swell and brighten) and they react softly around the
// pointer on hover.
//
// Same method as the page field: the dots are painted once and a tiny mask moves over them. Each card keeps two
// finished pictures, `rest` (sky plus small dots) and `lit` (the same dots larger and brighter). Per frame the card
// computes a coarse mask of wave + pointer, lets `lit` through that mask and lays `rest` behind it, three drawImage
// calls and no per-dot work, whatever the dot count. One shared loop serves every card and skips any card that is
// not near the viewport. Under reduced motion a card paints its still picture once and the loop never starts.
import { paintSky, paintSparkles, paintHaze, sceneDots, SCENES } from './art.js';
import { PLANET_SAMPLER } from './planet.mjs';

const { PLANET_PALETTES, gradient } = PLANET_SAMPLER;
const IDLE_FPS = 24;
const HOVER_FPS = 60;
const MASK_CELL = 10; // px per wave sample; the GPU's bilinear upscale smooths between them
const LENS_RADIUS = 92;

const cards = new Set();
const reduce = matchMedia('(prefers-reduced-motion: reduce)');
let timer = 0, raf = 0, last = 0;
const cost = { sum: 0, n: 0, peak: 0, paints: 0, since: performance.now() };

const anyHover = () => { for (const c of cards) if (c.on && c.hover) return true; return false; };
const anyLive = () => { if (document.hidden) return false; for (const c of cards) if (c.on && c.motion) return true; return false; };

function frame(now) {
  raf = 0; timer = 0;
  if (!anyLive()) return;
  const started = performance.now(); let painted = 0;
  for (const c of cards) {
    if (!c.on || !c.motion) continue;
    if (now - c.lastPaint < 1000 / (c.hover ? HOVER_FPS : IDLE_FPS) - 1) continue;
    const dt = Math.min(0.1, (now - c.lastPaint) / 1000); c.lastPaint = now;
    c.paint(now, dt); painted += 1;
  }
  if (painted) { const ms = performance.now() - started; cost.sum += ms; cost.n += 1; cost.paints += painted; if (ms > cost.peak) cost.peak = ms; last = now; }
  schedule();
}
function stopLoop() {
  if (raf) { cancelAnimationFrame(raf); raf = 0; }
  if (timer) { clearTimeout(timer); timer = 0; }
}
function schedule() {
  if (!anyLive()) { stopLoop(); return; }
  if (raf || timer) return;
  if (anyHover()) raf = requestAnimationFrame(frame);
  else timer = setTimeout(() => { timer = 0; if (anyLive() && !raf) raf = requestAnimationFrame(frame); }, Math.max(0, last + 1000 / IDLE_FPS - performance.now() - 4));
}
const nudge = () => { if (timer && anyHover()) { clearTimeout(timer); timer = 0; } schedule(); };
document.addEventListener('visibilitychange', schedule);
reduce.addEventListener?.('change', () => { for (const c of cards) c.refresh(); schedule(); });

let scrollListening = false;
const invalidateRects = () => { for (const c of cards) c.rectDirty = true; };
const syncScrollListener = () => {
  if (cards.size > 0 && !scrollListening) {
    scrollListening = true;
    addEventListener('scroll', invalidateRects, { passive: true });
  } else if (cards.size === 0 && scrollListening) {
    scrollListening = false;
    removeEventListener('scroll', invalidateRects);
  }
};

const io = new IntersectionObserver((entries) => {
  for (const e of entries) { const c = e.target.__dots; if (!c) continue; c.on = e.isIntersecting; if (c.on) c.ensure(); }
  schedule();
}, { rootMargin: '120px 0px' });

/**
 * Attach a live dot field behind `host`'s content. `host` must be positioned; the canvas goes first in it.
 * Options: scene (art.js SCENES key), seed, theme ('dark' | 'light'), pitch (px between dots), grid (faint lattice
 * across the whole card that the waves travel through), waves (0..1.5 strength), motion.
 * Returns { set(options), destroy() }.
 */
export function attachDots(host, initial = {}) {
  const o = { scene: 'rise', seed: 7, theme: 'dark', pitch: 5, grid: true, waves: 1, motion: true, ...initial };
  const live = document.createElement('canvas'); live.setAttribute('aria-hidden', 'true');
  live.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none';
  host.prepend(live);
  const ctx = live.getContext('2d');
  const rest = document.createElement('canvas'), lit = document.createElement('canvas'), mask = document.createElement('canvas');
  const mctx = mask.getContext('2d', { willReadFrequently: false });
  let W = 0, H = 0, dpr = 1, built = false, image = null, P1 = null, P2 = null, mw = 0, mh = 0, hostRect = null;
  const lens = { x: 0, y: 0, tx: 0, ty: 0, on: false, k: 0 };

  function build() {
    W = Math.max(1, Math.round(host.clientWidth)); H = Math.max(1, Math.round(host.clientHeight));
    dpr = Math.min(2, devicePixelRatio || 1);
    const pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    for (const c of [live, rest, lit]) { if (c.width !== pw || c.height !== ph) { c.width = pw; c.height = ph; } }
    const dark = o.theme !== 'light'; const p = o.pitch;
    const dots = sceneDots({ scene: o.scene, theme: o.theme, seed: o.seed, pitch: p, w: W, h: H });
    if (o.grid) addGrid(dots, dark, p);
    const R = rest.getContext('2d'), L = lit.getContext('2d');
    R.setTransform(dpr, 0, 0, dpr, 0, 0); L.setTransform(dpr, 0, 0, dpr, 0, 0);
    R.clearRect(0, 0, W, H); L.clearRect(0, 0, W, H);
    paintSky(R, { scene: o.scene, theme: o.theme, w: W, h: H });
    paintSparkles(R, { theme: o.theme, seed: o.seed, w: W, h: H });
    const restByFill = new Map(), litByFill = new Map();
    for (const d of dots) {
      const s = LOOK[d.kind];
      const rf = `rgba(${d.rgb[0] | 0},${d.rgb[1] | 0},${d.rgb[2] | 0},${Math.min(1, d.a * s.restA).toFixed(3)})`;
      let rb = restByFill.get(rf); if (!rb) { rb = []; restByFill.set(rf, rb); }
      rb.push(d.x, d.y, d.r * s.restR);
      const lf = `rgba(${d.rgb[0] | 0},${d.rgb[1] | 0},${d.rgb[2] | 0},${Math.min(1, d.a * s.litA + s.litAdd).toFixed(3)})`;
      let lb = litByFill.get(lf); if (!lb) { lb = []; litByFill.set(lf, lb); }
      lb.push(d.x, d.y, Math.min(p * 0.49, d.r * s.litR));
    }
    for (const [fill, b] of restByFill) { R.fillStyle = fill; R.beginPath(); for (let k = 0; k < b.length; k += 3) { R.moveTo(b[k] + b[k + 2], b[k + 1]); R.arc(b[k], b[k + 1], b[k + 2], 0, 7); } R.fill(); }
    for (const [fill, b] of litByFill) { L.fillStyle = fill; L.beginPath(); for (let k = 0; k < b.length; k += 3) { L.moveTo(b[k] + b[k + 2], b[k + 1]); L.arc(b[k], b[k + 1], b[k + 2], 0, 7); } L.fill(); }
    paintHaze(R, { theme: o.theme, w: W, h: H });
    // The haze also calms the lit dots: same gradient, as a fade of their alpha.
    L.globalCompositeOperation = 'destination-out'; paintHazeOut(L, H, W); L.globalCompositeOperation = 'source-over';

    // Phases once: per frame only time changes. The waves' spacing follows the card, not the pixel.
    mw = Math.ceil(W / MASK_CELL) + 1; mh = Math.ceil(H / MASK_CELL) + 1;
    mask.width = mw; mask.height = mh; image = mctx.createImageData(mw, mh);
    for (let k = 0; k < image.data.length; k += 4) image.data[k] = image.data[k + 1] = image.data[k + 2] = 255;
    P1 = new Float32Array(mw * mh); P2 = new Float32Array(mw * mh);
    const S = SCENES[o.scene] || SCENES.rise; const c0 = planetAt(S.planets[0], W, H);
    const k1 = (Math.PI * 2) / Math.max(200, W * 0.55), k2 = (Math.PI * 2) / Math.max(130, W * 0.26);
    for (let j = 0; j < mh; j++) for (let i = 0; i < mw; i++) {
      const x = (i + 0.5) * MASK_CELL, y = (j + 0.5) * MASK_CELL, q = j * mw + i;
      P1[q] = (x * 0.86 + y * 0.5) * k1; P2[q] = Math.hypot(x - c0.x, y - c0.y) * k2;
    }
    built = true;
    api.paint(performance.now(), 0);
  }

  function addGrid(dots, dark, p) {
    const taken = new Set(dots.map((d) => (Math.round(d.y / p) << 12) | Math.round(d.x / p)));
    const S = SCENES[o.scene] || SCENES.rise; const planets = S.planets.map((q) => planetAt(q, W, H));
    const palette = PLANET_PALETTES[dark ? 'dark' : 'light'];
    const ink = dark ? [206, 208, 226] : [58, 50, 84];
    for (let j = 0; j * p <= H + p; j += 2) for (let i = 0; i * p <= W + p; i += 2) {
      if (taken.has((j << 12) | i)) continue;
      const x = i * p, y = j * p; let tint = 0, ht = 0;
      for (const q of planets) { const a = Math.hypot(x - q.x, y - q.y) / q.r - 1; const v = Math.exp(-Math.max(0, a) * 1.1); if (v > tint) { tint = v; ht = Math.min(1, Math.max(0, ((y - q.y) / q.r + 1) / 2 - ((x - q.x) / q.r) * 0.2)); } }
      let rgb = ink;
      if (tint > 0.12) { const h = gradient(palette.halo, ht); const c = dark ? h : h.map((v) => v * 0.62); rgb = [ink[0] + (c[0] - ink[0]) * tint, ink[1] + (c[1] - ink[1]) * tint, ink[2] + (c[2] - ink[2]) * tint]; }
      dots.push({ x, y, r: p * 0.2, rgb, a: 1, kind: 'grid' });
    }
  }

  const api = {
    on: false, hover: false, lastPaint: 0, rectDirty: true,
    get motion() { return o.motion && !reduce.matches; },
    ensure() { if (!built) build(); else if (!api.motion) api.paint(performance.now(), 0); },
    paint(now, dt) {
      if (!built) return;
      const moving = api.motion; const waves = moving ? o.waves : 0;
      if (moving) {
        const k = 1 - Math.exp(-dt * (lens.on ? 9 : 5));
        lens.k += ((lens.on ? 1 : 0) - lens.k) * k; lens.x += (lens.tx - lens.x) * k; lens.y += (lens.ty - lens.y) * k;
        if (!lens.on && lens.k < 0.01) { lens.k = 0; api.hover = false; }
      } else lens.k = 0;
      const t = moving ? now / 1000 : 0; const om1 = t * 0.62, om2 = t * 0.5;
      const bytes = image.data; const lr2 = 2 * LENS_RADIUS * LENS_RADIUS; const lk = lens.k;
      for (let j = 0, q = 0; j < mh; j++) {
        const y = (j + 0.5) * MASK_CELL;
        for (let i = 0; i < mw; i++, q++) {
          // Two swells: a long one crossing the card and a shorter one falling away from the planet.
          const s = 0.5 + 0.5 * (Math.sin(P1[q] - om1) * 0.62 + Math.sin(P2[q] - om2) * 0.38);
          let v = s * s * s * waves * 1.25;
          if (lk) { const dx = (i + 0.5) * MASK_CELL - lens.x, dy = y - lens.y; v += lk * Math.exp(-(dx * dx + dy * dy) / lr2); }
          bytes[q * 4 + 3] = (v > 1 ? 1 : v) * 255;
        }
      }
      mctx.putImageData(image, 0, 0);
      // Lit dots -> through the mask -> rest behind them.
      ctx.globalCompositeOperation = 'copy'; ctx.drawImage(lit, 0, 0);
      ctx.globalCompositeOperation = 'destination-in'; ctx.imageSmoothingEnabled = true;
      ctx.drawImage(mask, 0, 0, mw, mh, 0, 0, (mw * MASK_CELL) * dpr, (mh * MASK_CELL) * dpr);
      ctx.globalCompositeOperation = 'destination-over'; ctx.drawImage(rest, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
    },
    refresh() { if (built) api.paint(performance.now(), 0); },
    /** Update options; theme, scene, seed, pitch and grid repaint the card's pictures. */
    set(next) {
      const re = ['theme', 'scene', 'seed', 'pitch', 'grid'].some((k) => k in next && next[k] !== o[k]);
      Object.assign(o, next);
      if (re) { built = false; if (api.on) build(); } else api.refresh();
      schedule();
    },
    destroy() { io.unobserve(host); ro.disconnect(); cards.delete(api); delete host.__dots; host.removeEventListener('pointermove', onMove); host.removeEventListener('pointerleave', onLeave); live.remove(); syncScrollListener(); if (!anyLive()) stopLoop(); },
  };

  const readRect = () => { if (!hostRect || api.rectDirty) { hostRect = host.getBoundingClientRect(); api.rectDirty = false; } return hostRect; };
  const onMove = (e) => {
    if (e.pointerType === 'touch' || !api.motion) return;
    const r = readRect(); const k = W / (r.width || 1);
    lens.tx = (e.clientX - r.left) * k; lens.ty = (e.clientY - r.top) * k;
    if (!lens.on && lens.k < 0.02) { lens.x = lens.tx; lens.y = lens.ty; }
    lens.on = true; api.hover = true; nudge();
  };
  const onLeave = () => { lens.on = false; };
  host.addEventListener('pointermove', onMove, { passive: true });
  host.addEventListener('pointerleave', onLeave);
  const ro = new ResizeObserver(() => { api.rectDirty = true; if (built && (Math.abs(host.clientWidth - W) > 1 || Math.abs(host.clientHeight - H) > 1)) build(); });
  ro.observe(host);

  host.__dots = api; cards.add(api); syncScrollListener(); io.observe(host);
  return api;
}

// How each kind of dot looks at rest and when a wave lifts it. Open sky carries the waves; the planet's body moves least.
const LOOK = {
  body: { restR: 0.92, restA: 0.86, litR: 1.26, litA: 1, litAdd: 0 },
  halo: { restR: 0.86, restA: 0.72, litR: 1.3, litA: 1, litAdd: 0 },
  night: { restR: 0.9, restA: 1, litR: 1.2, litA: 2.2, litAdd: 0 },
  star: { restR: 0.92, restA: 0.85, litR: 1.3, litA: 1.3, litAdd: 0.22 },
  ring: { restR: 0.92, restA: 0.9, litR: 1.3, litA: 1.4, litAdd: 0.2 },
  grid: { restR: 0.8, restA: 0.1, litR: 1.3, litA: 0.46, litAdd: 0 },
};
const planetAt = (q, W, H) => ({ x: q.x * W, y: q.bottom != null ? q.bottom * H - q.r * W : q.top * H + q.r * W, r: q.r * W });
function paintHazeOut(ctx, H, W) { const g = ctx.createLinearGradient(0, H * 0.55, 0, H); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.35)'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); }

/** Shared-loop cost since the last call: JS ms per tick over all painted cards (mean, peak), ticks per second, cards per tick. */
export function dotsStats() {
  const now = performance.now(), s = Math.max(0.001, (now - cost.since) / 1000);
  const out = { ms: cost.n ? cost.sum / cost.n : 0, peak: cost.peak, ticks: cost.n / s, perTick: cost.n ? cost.paints / cost.n : 0, cards: cards.size, visible: [...cards].filter((c) => c.on).length };
  cost.sum = 0; cost.n = 0; cost.peak = 0; cost.paints = 0; cost.since = now;
  return out;
}
