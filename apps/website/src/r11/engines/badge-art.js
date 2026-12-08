// Badge art: every supporter and plan mark, drawn from the canonical planet sampler (planet.mjs#shadePlanetDot).
// Same lattice, same ordered dither and the same Daybreak ramp as the hero planet, so a badge is the brand planet at
// badge scale rather than an illustration of it.
//
// Tiers follow the product's size-to-pitch rule (planet.mjs#planetMarkTier): at 22 px and below there are too few dots
// to carry a shape, so the mark is a plain vector (inline SVG, crisp at any device scale, static forever). From 24 px up
// it is real dots. Nothing here animates by itself; `liveBadge` adds a slow light on a surface that asks for it, and
// never under reduced motion.
import { PLANET_SAMPLER, planetLightForProgress } from './planet.mjs';

const { PLANET_PALETTES, BAYER, shadePlanetDot, gradient, inkDot, mixRgb } = PLANET_SAMPLER;
const TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
const rand = (seed) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
let uid = 0;

/** Artwork constants: a badge is an object, like an app icon. It does not change with the theme; its edge does. */
export const ART = {
  night: '#15141b', nightEdge: '#2b2935', ink: '#191714', paper: '#efebe3', graphite: '#171514',
  pale: '#ffe9a0', gold: '#ffc454', amber: '#fe9c38', ember: '#f06337', rose: '#cc4058', plum: '#7c2a70', azure: '#2856c4',
};

/* ── Scenes: light and colour for each mark ─────────────────────────────────────────────────────────────── */

/** The smile: the sun comes from under the planet, so its lit limb is the Happier smile. `lit` 0 thin .. 1 full. */
export const smileLight = (lit = 0.2) => { const z = -0.8 + clamp(lit) * 1.72; return norm([0, Math.sqrt(Math.max(0.1, 1 - z * z)), z]); };
/** Colour runs from the lit edge inward, so the smile holds the whole Daybreak ramp at any thickness. */
export const smileSurface = (lit) => { const a = 0.84 - clamp(lit) * 0.37; return [a, -a, 0]; };
/** How far past the sampler's terminator the smile may reach: a true crescent with its horns at the equator. */
export const smileCut = (lit) => -0.08 - clamp(lit) * 0.5;

const scene = {
  smile: (o) => ({ light: smileLight(o.lit ?? 0.2), surface: smileSurface(o.lit ?? 0.2), cut: smileCut(o.lit ?? 0.2), detail: 0.3, night: 0.3 }),
  phases: (o) => ({ light: planetLightForProgress(o.progress ?? 0.55), surface: [0.42, 0.6, 0.12], detail: 0.4, night: 0.3 }),
  own: (o) => {
    const R = rand((o.number ?? 42) * 2654435761 + 11); R();
    const az = -2.2 + R() * 1.25; // the sun stays up and to one side, so every planet is lit from the same sky
    return { light: norm([Math.cos(az), Math.sin(az) * 0.9, 0.5 + R() * 0.25]), surface: [0.34 + R() * 0.2, 0.52 + R() * 0.22, -0.3 + R() * 0.6],
      detail: 1.5, bandGain: 4 + R() * 5, spin: R() * TAU, night: 0.26, moon: R() < 0.62 ? R() * TAU : null, moon2: R() < 0.2 ? R() * TAU : null, ring: R() < 0.22 ? -0.5 + R() : null };
  },
  atmosphere: () => ({ light: norm([-0.55, -0.72, 0.42]), surface: [0.42, 0.6, 0.12], detail: 0.3, night: 0 }),
};

/** Every dot of one planet at `r`, relative to its centre. kind: 'body' | 'night' | 'halo'. */
export function planetDots({ r, pitch, light, surface, cut = null, scheme = 'night', spin = 0.6, detail = 0.4, bandGain = 1, night = 0.3, halo = 1, reach = 7.5, glow = 0.8, dot = 0.38 }) {
  const dark = scheme !== 'paper';
  const palette = PLANET_PALETTES[dark ? 'dark' : 'light'];
  const sample = { palette, light, reveal: 1, breath: 0.5, spin, glow: glow * halo, reach, gamma: dark ? 1 : 0.8, fleck: 0, detail, full: 0, surface, bandGain };
  const out = []; const n = Math.ceil((r * (halo ? 1.5 : 1.02)) / pitch);
  for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
    const x = i * pitch, y = j * pitch, px = x / r, py = y / r, d2 = px * px + py * py;
    if (d2 > (halo ? 2.25 : 1)) continue;
    const s = shadePlanetDot(px, py, i & 3, j & 3, sample);
    if (cut != null && d2 < 1 && s.lit) { // the sampler's dither, exposed a little harder
      const lambert = px * light[0] + py * light[1] + Math.sqrt(1 - d2) * light[2];
      if ((lambert - cut) / 0.16 < BAYER[(j & 3) * 4 + (i & 3)]) s.lit = false;
    }
    if (!s.lit) {
      if (d2 < 1 && night > 0 && ((i + j) & 1) === 0) out.push({ x, y, r: pitch * dot * 0.72, rgb: dark ? [84, 98, 176] : [78, 84, 150], a: dark ? night * (0.7 + 0.5 * (1 - d2)) : night * 0.6, k: 'night' });
      continue;
    }
    let c = d2 >= 1 ? gradient(palette.halo, clamp((py + 1) / 2 - px * 0.2)) : s.rgb;
    if (!dark) c = inkDot(c, 'light');
    out.push({ x, y, r: d2 >= 1 ? pitch * dot * 0.76 : pitch * dot, rgb: [c[0] | 0, c[1] | 0, c[2] | 0], a: 1, k: d2 >= 1 ? 'halo' : 'body' });
  }
  return out;
}

function drawDots(c, dots, cx, cy, gain = null) {
  const byFill = new Map();
  for (const d of dots) {
    const fill = d._fill ?? (d._fill = `rgba(${d.rgb[0]},${d.rgb[1]},${d.rgb[2]},${d.a})`);
    let bucket = byFill.get(fill);
    if (!bucket) { bucket = []; byFill.set(fill, bucket); }
    bucket.push(d);
  }
  for (const [fill, bucket] of byFill) {
    c.fillStyle = fill;
    c.beginPath();
    for (const d of bucket) {
      const r = d.r * (gain ? gain(d) : 1);
      const x = cx + d.x, y = cy + d.y;
      c.moveTo(x + r, y); c.arc(x, y, r, 0, TAU);
    }
    c.fill();
  }
}

/** A canvas ready to draw on in CSS pixels. */
export function prep(canvas, w, h = w, { css = true } = {}) {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const bw = Math.round(w * dpr), bh = Math.round(h * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw; canvas.height = bh;
  }
  if (css) {
    const sw = w + 'px', sh = h + 'px';
    if (canvas.style.width !== sw) canvas.style.width = sw;
    if (canvas.style.height !== sh) canvas.style.height = sh;
  }
  const c = canvas.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
  return c;
}

const pitchFor = (size) => clamp(size / 34, 1.5, 4.2);

/** The night disc under a lit planet: an object with its own edge, so it holds on any page colour. */
function disc(c, cx, cy, r, scheme) {
  c.save(); c.beginPath(); c.arc(cx, cy, r, 0, TAU);
  const g = c.createRadialGradient(cx, cy - r * 0.2, r * 0.1, cx, cy, r);
  if (scheme === 'paper') { g.addColorStop(0, '#fbf8f2'); g.addColorStop(1, '#efe9de'); } else { g.addColorStop(0, '#1b1a24'); g.addColorStop(1, '#100f15'); }
  c.fillStyle = g; c.fill(); c.restore();
}

function moon(c, cx, cy, r, angle, size, rgb, scale = 1.32) {
  const x = cx + Math.cos(angle) * r * scale, y = cy + Math.sin(angle) * r * scale * 0.78;
  c.fillStyle = `rgb(${rgb})`; c.beginPath(); c.arc(x, y, size, 0, TAU); c.fill();
}

function ringDots(c, cx, cy, r, tilt, pitch, rgb, front) {
  const rx = r * 1.42, ry = r * 0.3; const n = Math.round((TAU * rx) / (pitch * 1.3));
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU; const isFront = Math.sin(a) > 0;
    if (isFront !== front) continue;
    const x0 = Math.cos(a) * rx, y0 = Math.sin(a) * ry;
    const x = cx + x0 * Math.cos(tilt) - y0 * Math.sin(tilt), y = cy + x0 * Math.sin(tilt) + y0 * Math.cos(tilt);
    c.fillStyle = `rgba(${rgb},${isFront ? 0.95 : 0.5})`; c.beginPath(); c.arc(x, y, pitch * 0.3, 0, TAU); c.fill();
  }
}

/**
 * Paint one mark at `size` CSS px, as dots, into `canvas`.
 * dir: 'smile' | 'phases' | 'own' | 'atmosphere'; scheme: 'night' (the default object) | 'paper'.
 */
export function paintBadge(canvas, dir, { size = 96, scheme = 'night', pitch, ...o } = {}) {
  const c = prep(canvas, size); const S = scene[dir](o); const cx = size / 2, cy = size / 2; const p = pitch || pitchFor(size);
  if (dir === 'atmosphere') {
    const r = size * 0.335;
    const dots = planetDots({ r, pitch: p, ...S, scheme, halo: 1.9, reach: 3.4, glow: 1, night: 0 }).filter((d) => d.k === 'halo');
    drawDots(c, dots, cx, cy);
    return { r };
  }
  const hasHalo = dir !== 'own';
  const r = size * (dir === 'own' ? 0.34 : 0.43);
  disc(c, cx, cy, r, scheme);
  const accent = scheme === 'paper' ? '150,80,20' : '255,205,140';
  if (S.ring != null) ringDots(c, cx, cy, r, S.ring, p, accent, false);
  drawDots(c, planetDots({ r, pitch: p, ...S, scheme, halo: hasHalo ? 0.72 : 0, reach: 11 }), cx, cy);
  if (S.ring != null) ringDots(c, cx, cy, r, S.ring, p, accent, true);
  if (S.moon != null) moon(c, cx, cy, r, S.moon, Math.max(1.2, size * 0.024), accent);
  if (S.moon2 != null) moon(c, cx, cy, r, S.moon2, Math.max(1, size * 0.016), accent, 1.2);
  return { r };
}

/**
 * The slow light for a surface that asks for it (a profile, a card, the wall hero): a band of larger dots drifts along
 * the lit limb. One canvas, one rAF while visible, nothing under reduced motion; the static paint is what shows first.
 */
export function liveBadge(canvas, dir, opts = {}) {
  const { size = 96, scheme = 'night', pitch, speed = 0.12, ...o } = opts;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const S = scene[dir](o); const p = pitch || pitchFor(size); const r = size * 0.43; const cx = size / 2, cy = size / 2;
  const dots = planetDots({ r, pitch: p, ...S, scheme, halo: 0.72, reach: 11 });
  const paint = (t) => {
    const c = prep(canvas, size); disc(c, cx, cy, r, scheme);
    const ph = Math.sin(t * speed) * 0.85;
    drawDots(c, dots, cx, cy, (d) => {
      if (d.k !== 'body') return 1;
      const q = d.x / r - ph; return 1 + 0.34 * Math.exp(-q * q * 9);
    });
  };
  paint(0.9); // the rest pose, a touch left of centre
  if (reduce.matches) return { stop() {} };
  let raf = 0, timer = 0, on = false, last = 0, stopped = false;
  const schedule = () => {
    if (stopped || raf || timer || !on || document.hidden) return;
    const wait = Math.max(0, last + 66 - performance.now());
    if (wait <= 4) raf = requestAnimationFrame(tick);
    else timer = setTimeout(() => { timer = 0; if (!stopped && on && !document.hidden && !raf) raf = requestAnimationFrame(tick); }, wait);
  };
  const tick = (now) => {
    raf = 0;
    if (stopped || !on || document.hidden) return;
    last = performance.now();
    paint(now / 1000);
    schedule();
  };
  const onVis = () => {
    if (document.hidden) {
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (timer) { clearTimeout(timer); timer = 0; }
    } else {
      schedule();
    }
  };
  document.addEventListener('visibilitychange', onVis);
  const io = new IntersectionObserver((es) => { on = es.some((e) => e.isIntersecting); schedule(); }, { threshold: 0.05 });
  io.observe(canvas);
  return {
    stop() {
      stopped = true; on = false;
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (timer) { clearTimeout(timer); timer = 0; }
      document.removeEventListener('visibilitychange', onVis);
      io.disconnect();
    },
  };
}

/* ── Tiny tier: 16 to 22 px. Plain vector, always static. ───────────────────────────────────────────────── */

const svg = (size, inner, label) => `<svg class="b-tiny" width="${size}" height="${size}" viewBox="0 0 20 20" ${label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"'}>${inner}</svg>`;

/** Night disc with a whisper of cool atmosphere on the unlit side: it reads as a planet, and it holds on either page colour. */
const tinyDisc = (id) => `<defs><linearGradient id="${id}e" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5b6fc8" stop-opacity=".62"/><stop offset=".55" stop-color="#5b6fc8" stop-opacity="0"/></linearGradient></defs>
  <circle cx="10" cy="10" r="10" fill="${ART.night}"/><circle cx="10" cy="10" r="9.5" fill="none" stroke="url(#${id}e)" stroke-width="1"/>`;

export const TINY = {
  /** The recommended mark: a gold smile on a night disc. */
  smile(size = 18, { label = 'Supporter' } = {}) {
    const id = `tb${++uid}`;
    const dots = size >= 18 ? [[6.4, 12.3], [10, 13.1], [13.6, 12.3]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r=".72" fill="#f06337" opacity=".85"/>`).join('') : '';
    return svg(size, `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${ART.ember}"/><stop offset=".3" stop-color="${ART.gold}"/><stop offset=".5" stop-color="${ART.pale}"/><stop offset=".7" stop-color="${ART.gold}"/><stop offset="1" stop-color="${ART.ember}"/></linearGradient></defs>
      ${tinyDisc(id)}${dots}<path d="M.5 12.6A10 10 0 0 0 19.5 12.6Q10 20.3 .5 12.6Z" fill="url(#${id})"/>`, label);
  },
  /** The Plus chip's mark: the same planet with most of its day lit. Only ever on the person's own page. */
  day(size = 18, { label = 'Plus' } = {}) {
    const id = `tb${++uid}`;
    return svg(size, `<defs><linearGradient id="${id}" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${ART.pale}"/><stop offset=".22" stop-color="${ART.gold}"/><stop offset=".42" stop-color="${ART.ember}"/><stop offset=".62" stop-color="${ART.plum}"/><stop offset=".82" stop-color="${ART.azure}"/></linearGradient></defs>
      ${tinyDisc(id)}<path d="M.05 9A10 10 0 0 0 19.95 9Q10 5.2 .05 9Z" fill="url(#${id})"/>`, label);
  },
  phases(size = 18, { label = 'Supporter' } = {}) {
    const id = `tb${++uid}`;
    return svg(size, `<defs><linearGradient id="${id}" x1=".2" y1="0" x2=".5" y2="1"><stop offset="0" stop-color="${ART.pale}"/><stop offset=".3" stop-color="${ART.amber}"/><stop offset=".58" stop-color="${ART.ember}"/><stop offset=".8" stop-color="${ART.plum}"/><stop offset="1" stop-color="${ART.azure}"/></linearGradient></defs>
      ${tinyDisc(id)}<path d="M10 0A10 10 0 0 0 10 20A5.5 10 0 0 1 10 0Z" fill="url(#${id})"/>`, label);
  },
  own(size = 18, { label = 'Supporter', number = 42 } = {}) {
    const id = `tb${++uid}`; const R = rand(number * 2654435761 + 11); R(); const a = R() * TAU; const band = 7 + R() * 5;
    return svg(size, `<defs><linearGradient id="${id}" x1=".1" y1="0" x2=".7" y2="1"><stop offset="0" stop-color="${ART.gold}"/><stop offset=".42" stop-color="${ART.ember}"/><stop offset=".72" stop-color="${ART.plum}"/><stop offset="1" stop-color="${ART.azure}"/></linearGradient><clipPath id="${id}c"><circle cx="9.4" cy="10.6" r="7.6"/></clipPath></defs>
      <circle cx="9.4" cy="10.6" r="7.6" fill="url(#${id})"/><path d="M0 ${band}Q10 ${band - 3} 20 ${band - 1}" stroke="#15141b" stroke-opacity=".4" stroke-width="1.5" fill="none" clip-path="url(#${id}c)"/>
      <circle cx="${(10 + Math.cos(a) * 8.4).toFixed(1)}" cy="${(10 + Math.sin(a) * 8.4 * 0.8).toFixed(1)}" r="1.5" fill="${ART.gold}"/>`, label);
  },
  atmosphere(size = 18, { label = 'Supporter' } = {}) {
    const id = `tb${++uid}`;
    return svg(size, `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${ART.pale}"/><stop offset=".34" stop-color="${ART.amber}"/><stop offset=".62" stop-color="${ART.rose}"/><stop offset="1" stop-color="${ART.azure}"/></linearGradient></defs>
      <circle cx="10" cy="10" r="8.2" fill="none" stroke="url(#${id})" stroke-width="2.4"/><circle cx="10" cy="10" r="3.2" fill="url(#${id})"/>`, label);
  },
};

/**
 * The ring: an avatar's quiet gold edge that swells at the bottom into the same smile. One outer circle minus one inner
 * circle moved up, so it is two circles in any renderer, with no layout change. `weight` follows the avatar's size.
 */
export function ringSvg(size) {
  const id = `tr${++uid}`; const t = clamp(size * 0.028, 1, 2.4); const swell = clamp(size * 0.075, 1.8, 7);
  const c = size / 2; const ro = c; const ri = c - (t + swell) / 2; const dy = (swell - t) / 2;
  return `<svg class="b-ring" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${ART.gold}" stop-opacity=".55"/><stop offset=".5" stop-color="${ART.amber}"/><stop offset=".8" stop-color="${ART.gold}"/><stop offset="1" stop-color="${ART.pale}"/></linearGradient></defs>
    <path fill="url(#${id})" fill-rule="evenodd" d="M${c} 0a${ro} ${ro} 0 1 0 0 ${size}a${ro} ${ro} 0 1 0 0 ${-size}ZM${c} ${c - dy - ri}a${ri} ${ri} 0 1 1 0 ${2 * ri}a${ri} ${ri} 0 1 1 0 ${-2 * ri}Z"/></svg>`;
}

/* ── Plan marks: private, on your own plan page and on /plans. Lit share says how much Happier Cloud keeps. ── */

/** Self-hosted is fully lit (your server, no limits); Free a thin first light; Lite a sunrise; Plus most of the day; Pro and Team nearly all of it. */
export const PLAN_LIT = { selfhosted: 1, free: 0.1, lite: 0.34, plus: 0.6, pro: 0.8, team: 0.8, night: 0 };
export const PLAN_PROGRESS = { selfhosted: 0.98, free: 0.36, lite: 0.5, plus: 0.72, pro: 0.86, team: 0.86, night: 0 };

/** How much is covered, as light: 0 is the thinnest first light, 1 is the whole day. Used by /open's money sheet. */
export function paintCoverMark(canvas, progress, { size = 200, pitch } = {}) {
  const p = clamp(progress); const lit = p; const c = prep(canvas, size); const r = size * 0.43;
  disc(c, size / 2, size / 2, r, 'night');
  const cut = 0.36 - p * 0.98; // from a sliver along the limb to the whole disc
  drawDots(c, planetDots({ r, pitch: pitch || pitchFor(size), light: smileLight(lit), surface: smileSurface(lit), cut, scheme: 'night', detail: 0.3, night: 0.3, halo: 0.2 + p * 0.6, reach: 11 }), size / 2, size / 2);
}

export function paintPlanMark(canvas, plan, { size = 56, scheme = 'night', dir = 'smile', pitch } = {}) {
  if (dir === 'phases') return paintBadge(canvas, 'phases', { size, scheme, progress: PLAN_PROGRESS[plan], pitch });
  return paintBadge(canvas, 'smile', { size, scheme, lit: PLAN_LIT[plan] ?? 0.2, pitch });
}

/** The small chip: a mark and one word. Only the person's own surfaces show a plan; the public label is Supporter. */
export const chip = (mark, word, cls = '') => `<span class="b-chip ${cls}">${mark}<span>${word}</span></span>`;

export { rand, clamp, norm, drawDots, mixRgb, disc };
