// Card art: small Daybreak scenes drawn from the canonical planet sampler (planet.mjs#shadePlanetDot).
// Each lattice dot asks the sampler whether it is lit at its own ordered-dither threshold, exactly as the
// product's dot planet does, so the art is the brand planet at card scale rather than an illustration of it.
// Dark: luminous dots over a night gradient with a coloured bloom. Light: deep ink dots on paper over a
// pastel under-glow (ink.js). This file owns the scenes; paintArt draws them still, dotfield.js animates them.
import { PLANET_SAMPLER } from './planet.mjs';

const { PLANET_PALETTES, shadePlanetDot, gradient, inkDot } = PLANET_SAMPLER;
const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
const rand = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };

// Scenes: planets in art-box units. x is a share of width, r a share of width; the vertical position is given by
// `top` (the planet's top edge, as a share of height) so a planet shows the same curvature on any card shape.
export const SCENES = {
  horizon: { planets: [{ x: 0.5, top: 0.5, r: 0.9, light: [0.1, -0.95, 0.3] }], stars: 1 },
  rise:    { planets: [{ x: 0.8, top: 0.4, r: 0.3, light: [-0.55, -0.6, 0.55] }], stars: 1 },
  orbit:   { planets: [{ x: 0.76, top: 0.1, r: 0.17, light: [-0.6, -0.35, 0.7] }], ring: { x: 0.76, rx: 0.36, ry: 0.09, tilt: -0.2 }, stars: 1 },
  eclipse: { planets: [{ x: 0.5, top: 0.18, r: 0.2, light: [0.2, -0.3, -0.93] }], stars: 1.4 },
  twin:    { planets: [{ x: 0.16, top: 0.66, r: 0.12, light: [0.7, -0.4, 0.55] }, { x: 0.84, top: 0.08, r: 0.15, light: [-0.65, -0.2, 0.7] }], stars: 1 },
  low:     { planets: [{ x: 0.06, top: 0.46, r: 0.42, light: [0.6, -0.65, 0.4] }], stars: 1 },
  high:    { planets: [{ x: 0.5, bottom: 0.4, r: 0.62, light: [0.0, 0.85, 0.5] }], stars: 0.8 },
};
const centreY = (p, w, h) => (p.bottom != null ? p.bottom * h - p.r * w : p.top * h + p.r * w);

/** The card's static backdrop: sky gradient and the planets' coloured glow (dark: bloom, light: pastel under-glow). */
export function paintSky(ctx, { scene = 'rise', theme = 'dark', w, h }) {
  const S = SCENES[scene] || SCENES.rise; const dark = theme !== 'light';
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  if (dark) { bg.addColorStop(0, '#07070b'); bg.addColorStop(0.65, '#0a0a12'); bg.addColorStop(1, '#100c1c'); }
  else { bg.addColorStop(0, '#fbf8f3'); bg.addColorStop(0.7, '#f7f0e7'); bg.addColorStop(1, '#f4e9dd'); }
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  for (const p of S.planets) {
    const cx = p.x * w, cy = centreY(p, w, h), r = p.r * w;
    const lx = cx + p.light[0] * r * 0.5, ly = cy + p.light[1] * r * 0.5;
    const g = ctx.createRadialGradient(lx, ly, r * 0.2, cx, cy, r * 2.1);
    const [a, b, c] = dark ? [[255, 160, 80], [190, 60, 120], [40, 70, 170]] : [[255, 196, 120], [240, 160, 210], [150, 170, 250]];
    const k = dark ? 0.34 : 0.55;
    g.addColorStop(0, `rgba(${a},${k})`); g.addColorStop(0.45, `rgba(${b},${k * 0.45})`); g.addColorStop(0.75, `rgba(${c},${k * 0.18})`); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  }
}

/** Ground haze, so UI fragments set over the art sit on calm colour. */
export function paintHaze(ctx, { theme = 'dark', w, h }) {
  const dark = theme !== 'light'; const fog = ctx.createLinearGradient(0, h * 0.55, 0, h);
  fog.addColorStop(0, dark ? 'rgba(7,7,11,0)' : 'rgba(250,246,240,0)'); fog.addColorStop(1, dark ? 'rgba(7,7,11,.35)' : 'rgba(250,246,240,.3)');
  ctx.fillStyle = fog; ctx.fillRect(0, 0, w, h);
}

/**
 * Every dot of a scene, once. One list, in paint order: back of the ring, stars, planets, front of the ring.
 * Each dot is { x, y, r, rgb, a, kind }. kind: 'star' | 'night' | 'halo' | 'body' | 'ring'. The planets ask the
 * canonical sampler per lattice dot; nothing here shades on its own.
 */
export function sceneDots({ scene = 'rise', theme = 'dark', seed = 7, pitch = 5, w, h }) {
  const S = SCENES[scene] || SCENES.rise; const dark = theme !== 'light';
  const palette = PLANET_PALETTES[dark ? 'dark' : 'light'];
  const R = rand(seed * 977 + 13); const dots = [];
  const n = Math.round(((w * h) / 2600) * S.stars);
  for (let i = 0; i < n; i++) {
    const x = Math.round(R() * w / pitch) * pitch, y = Math.round(R() * h / pitch) * pitch; const a = 0.15 + R() * 0.45;
    dots.push({ x, y, r: pitch * (R() < 0.08 ? 0.42 : 0.26), rgb: dark ? [243, 241, 236] : [60, 40, 90], a: dark ? a : a * 0.6, kind: 'star' });
  }
  const ring = S.ring ? ringDots({ ...S.ring, cy: centreY(S.planets[0], w, h) }, w, h, pitch) : null;
  const ringRgb = dark ? [255, 205, 140] : [150, 70, 20];
  if (ring) for (const d of ring) if (d.back) dots.push({ x: d.x, y: d.y, r: pitch * 0.26, rgb: ringRgb, a: d.a, kind: 'ring' });
  for (const p of S.planets) {
    const cx = p.x * w, cy = centreY(p, w, h), r = p.r * w; const light = norm(p.light);
    const sample = { palette, light, reveal: 1, breath: 0.5, spin: 0.6 + seed * 0.7, glow: 0.8, reach: 7.5, gamma: dark ? 1 : 0.8, fleck: 0, detail: 0.4, full: 0 }; // a clean body, the same planet as the hero
    const ext = r * 1.55;
    const x0 = Math.max(0, Math.floor((cx - ext) / pitch)), x1 = Math.min(Math.ceil(w / pitch), Math.ceil((cx + ext) / pitch));
    const y0 = Math.max(0, Math.floor((cy - ext) / pitch)), y1 = Math.min(Math.ceil(h / pitch), Math.ceil((cy + ext) / pitch));
    const rad = pitch * 0.36;
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) {
      const x = i * pitch, y = j * pitch; const px = (x - cx) / r, py = (y - cy) / r; const d2 = px * px + py * py;
      if (d2 > 2.4) continue;
      const s = shadePlanetDot(px, py, i & 3, j & 3, sample);
      if (!s.lit) {
        if (d2 < 1 && ((i + j) & 1) === 0) dots.push({ x, y, r: rad * 0.8, rgb: dark ? [58, 72, 140] : [70, 80, 150], a: dark ? 0.32 : 0.16, kind: 'night' });
        continue;
      }
      let c = d2 >= 1 ? gradient(palette.halo, Math.min(1, Math.max(0, (py + 1) / 2 - px * 0.2))) : s.rgb;
      if (!dark) c = inkDot(c, 'light'); // the product's vivid dot ink, not the darker ink that read as khaki on paper
      dots.push({ x, y, r: d2 >= 1 ? rad * 0.82 : rad, rgb: [c[0] | 0, c[1] | 0, c[2] | 0], a: 1, kind: d2 >= 1 ? 'halo' : 'body' });
    }
  }
  if (ring) for (const d of ring) if (!d.back) dots.push({ x: d.x, y: d.y, r: pitch * 0.26, rgb: ringRgb, a: d.a, kind: 'ring' });
  return dots;
}

/** The art as one still picture: the round 2 call, kept for pages not yet on dotfield.js. */
export function paintArt(canvas, { scene = 'rise', theme = 'dark', seed = 7, pitch = 5 } = {}) {
  const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
  const dpr = Math.min(2, devicePixelRatio || 1);
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  const ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  paintSky(ctx, { scene, theme, w, h });
  for (const d of sceneDots({ scene, theme, seed, pitch, w, h })) {
    ctx.fillStyle = `rgba(${d.rgb[0]},${d.rgb[1]},${d.rgb[2]},${d.a})`;
    ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, 7); ctx.fill();
  }
  paintSparkles(ctx, { theme, seed, w, h });
  paintHaze(ctx, { theme, w, h });
}

/** Three small four-point sparkles, drawn as hairlines. */
export function paintSparkles(ctx, { theme = 'dark', seed = 7, w, h }) {
  const R = rand(seed * 331 + 5); const dark = theme !== 'light';
  ctx.strokeStyle = dark ? 'rgba(255,214,150,.55)' : 'rgba(170,80,20,.45)'; ctx.lineWidth = 1;
  for (let i = 0; i < 3; i++) {
    const x = R() * w, y = R() * h * 0.6, s = 3 + R() * 4;
    ctx.beginPath(); ctx.moveTo(x - s, y); ctx.lineTo(x + s, y); ctx.moveTo(x, y - s); ctx.lineTo(x, y + s); ctx.stroke();
  }
}

function ringDots({ x, cy, rx, ry, tilt }, w, h, pitch) {
  const cx = x * w, RX = rx * w, RY = ry * w; const out = []; const steps = Math.round((Math.PI * 2 * RX) / (pitch * 1.6));
  for (let k = 0; k < steps; k++) {
    const a = (k / steps) * Math.PI * 2; const ex = Math.cos(a) * RX, ey = Math.sin(a) * RY;
    const X = cx + ex * Math.cos(tilt) - ey * Math.sin(tilt), Y = cy + ex * Math.sin(tilt) + ey * Math.cos(tilt);
    out.push({ x: X, y: Y, back: Math.sin(a) < 0, a: 0.25 + 0.45 * (0.5 + 0.5 * Math.sin(a)) });
  }
  return out;
}
