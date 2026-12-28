// Five dishes on one kitchen counter, from instant noodles to a wedding cake: how far you go when you add something to Happier. Press a
// dish; it steams, and the recipe for it opens below.
import { STILL, TAU, clamp, hash, run } from '../scene.js';
import { box, disc, line, oval, poly } from '../cli-sdk/parts.js';

/** The dishes are the page's tabs: `rungs` are [id, name, effort]. */
export const html = (rungs) => `<div class="xs xs-kit"><canvas aria-hidden="true"></canvas><div class="xs-kit__k" role="tablist" aria-label="Ways to extend Happier">${rungs.map(([id, name, effort], i) => `<button type="button" role="tab" id="xl-t-${id}" aria-controls="xl-p-${id}" aria-selected="${!i}" tabindex="${i ? -1 : 0}" data-xlt="${i}"${i ? '' : ' data-on'}><b>${name}</b><small>${effort}</small></button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.xs-kit'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('[role="tab"]')], rail = el.querySelector('.xs-kit__k');
  let W, H, k, small, base, xs = [], was = 0, since = 9;
  const steam = (c, x, y, t, n) => { for (let i = 0; i < n; i++) { const q = (t * 0.45 + i / n) % 1; c.globalAlpha = Math.sin(q * Math.PI) * 0.75; c.strokeStyle = '#fff'; c.lineWidth = 5; c.lineCap = 'round'; c.beginPath(); const sx = x + (i - (n - 1) / 2) * 22, sy = y - q * 62; c.moveTo(sx, sy); c.bezierCurveTo(sx - 9, sy - 10, sx + 9, sy - 18, sx, sy - 28); c.stroke(); } c.globalAlpha = 1; };
  const plate = (c, w = 86) => { oval(c, 0, -3, w, 9, '#e9e4da'); oval(c, 0, -5, w - 12, 6, '#fffdf8'); };
  const DISH = [
    (c, t, on) => { oval(c, 0, 0, 50, 6, 'rgba(60,30,0,.2)'); poly(c, [[-48, -88], [48, -88], [36, -1], [-36, -1]], '#fffaf0'); poly(c, [[-46, -70], [46, -70], [41, -34], [-41, -34]], '#d9402f'); c.fillStyle = '#ffd873'; c.beginPath(); for (let x = -36; x <= 36; x += 3) c.lineTo(x, -52 + Math.sin(x / 5) * 6); c.lineTo(36, -46); for (let x = 36; x >= -36; x -= 3) c.lineTo(x, -45 + Math.sin(x / 5) * 6); c.fill(); oval(c, 0, -88, 50, 10, '#e9ddc6'); if (on) { oval(c, 0, -88, 43, 7, '#f2c14e'); for (let i = 0; i < 6; i++) { c.strokeStyle = '#ffe08a'; c.lineWidth = 3; c.beginPath(); c.arc(-27 + i * 11, -88, 6, 0, Math.PI); c.stroke(); } line(c, [[14, -92], [54, -150]], '#9a6b3f', 5); line(c, [[24, -91], [66, -146]], '#9a6b3f', 5); steam(c, -12, -100, t, 3); } else { c.save(); c.translate(-46, -90); c.rotate(-0.06); poly(c, [[0, 0], [94, 0], [100, -7], [2, -8]], '#f7f1e4'); c.restore(); } },
    (c, t, on) => { oval(c, 6, 0, 78, 7, 'rgba(60,30,0,.2)'); box(c, 58, -20, 86, 11, '#3c3740', 6); c.fillStyle = '#3c3740'; c.beginPath(); c.moveTo(-70, -22); c.lineTo(70, -22); c.quadraticCurveTo(62, -1, 42, -1); c.lineTo(-42, -1); c.quadraticCurveTo(-62, -1, -70, -22); c.fill(); oval(c, 0, -22, 70, 15, '#57515d'); oval(c, 0, -22, 60, 11, '#2c2830'); oval(c, -4, -24, 42, 9, '#fffdf8'); oval(c, 18, -22, 24, 6, '#fffdf8'); oval(c, -6, -27 - (on ? Math.abs(Math.sin(t * 4)) * 2 : 0), 16, 8, '#f6b52e'); oval(c, -11, -30, 5, 2.4, '#ffe08a'); if (on) steam(c, 0, -44, t, 3); },
    (c, t, on) => { oval(c, 0, 0, 92, 8, 'rgba(60,30,0,.2)'); box(c, -92, -14, 184, 14, '#a06a3c', 7); oval(c, 0, -17, 80, 17, '#d99a4e'); oval(c, 0, -20, 71, 13, '#e0523f'); oval(c, 0, -21, 66, 11, '#f7cf5e'); for (const [x, y] of [[-38, -22], [-12, -27], [14, -17], [40, -22], [-16, -15], [22, -28]]) oval(c, x, y, 9, 3.8, '#c4372f'); for (const [x, y] of [[-26, -18], [2, -21], [30, -26]]) oval(c, x, y, 6, 2.4, '#3f8f5a'); c.strokeStyle = 'rgba(120,60,10,.35)'; c.lineWidth = 2; for (const a of [0.15, 1.2, 2.2]) { c.beginPath(); c.moveTo(Math.cos(a) * 72, -20 + Math.sin(a) * 13); c.lineTo(-Math.cos(a) * 72, -20 - Math.sin(a) * 13); c.stroke(); } if (on) steam(c, 0, -46, t, 4); },
    (c, t, on) => { plate(c, 96); c.fillStyle = '#b8682f'; c.beginPath(); c.ellipse(-6, -36, 60, 34, -0.08, 0, TAU); c.fill(); c.fillStyle = '#cf8040'; c.beginPath(); c.ellipse(-14, -46, 42, 20, -0.12, 0, TAU); c.fill(); c.save(); c.translate(46, -40); c.rotate(-0.5); oval(c, 0, 0, 27, 17, '#b8682f'); line(c, [[22, 0], [42, 0]], '#fff6e4', 8); disc(c, 44, -5, 6, '#fff6e4'); disc(c, 44, 5, 6, '#fff6e4'); c.restore(); for (const [x, y] of [[-72, -12], [-58, -9], [66, -9], [78, -13], [30, -7]]) disc(c, x, y, 8, '#7fae4e'); for (const x of [-34, -8, 14]) oval(c, x, -9, 11, 6, '#f1c65b'); if (on) steam(c, -6, -78, t, 4); },
    (c, t, on) => { oval(c, 0, 0, 100, 9, 'rgba(60,30,0,.2)'); box(c, -96, -10, 192, 10, '#e9e4da', 5); for (const [w, y, h] of [[82, -10, 50], [60, -60, 44], [38, -104, 38]]) { box(c, -w, y - h, 2 * w, h, '#fff6ec', 6); c.fillStyle = '#f2a9b4'; c.beginPath(); c.moveTo(-w, y - h + 4); for (let x = -w; x < w; x += w / 4) c.quadraticCurveTo(x + w / 8, y - h + 24, x + w / 4, y - h + 5); c.lineTo(w, y - h); c.lineTo(-w, y - h); c.fill(); for (let x = -w + 10; x < w; x += 18) disc(c, x, y - 5, 4, '#f4c84f'); } for (const [d, hue] of [[-1, '#e5794e'], [1, '#5b82f2']]) { const y = -142 - (on ? Math.abs(Math.sin(t * 5 + d)) * 7 : 0); box(c, d * 14 - 8, y - 20, 16, 20, hue, 5); box(c, d * 14 - 11, y - 40, 22, 20, hue, 6); box(c, d * 14 - 8, y - 37, 16, 13, '#1a1c2e', 4); for (const e of [-1, 1]) disc(c, d * 14 + e * 3.4, y - 31, 1.9, '#fff'); } if (on) for (let i = 0; i < 9; i++) { const q = (t * 0.6 + i / 9) % 1; c.globalAlpha = 1 - q; disc(c, (hash(i, 2) - 0.5) * 190, -200 + q * 190, 3.4, ['#f4c84f', '#e5794e', '#5b82f2'][i % 3]); c.globalAlpha = 1; } },
  ];
  const at = () => keys.findIndex((b) => b.getAttribute('aria-selected') === 'true');
  const scene = {
    el, canvas, still: 1.4, threshold: 0.2,
    layout(w, h, phone) { W = w; H = h; small = phone; k = small ? 0.52 : clamp(W / 1500, 0.78, 1.06); base = H - (small ? 24 : 44); const a = canvas.getBoundingClientRect(); xs = small ? keys.map((_, i) => W * (i + 0.5) / 5) : keys.map((b) => { const r = b.getBoundingClientRect(); return r.left - a.left + r.width / 2; }); },
    frame(c, t, dt) {
      const i = at(); if (i !== was) { was = i; since = 0; } since += dt;
      // Tiles, a shelf with jars, the counter.
      c.strokeStyle = 'rgba(255,255,255,.28)'; c.lineWidth = 2; for (let x = (W / 2) % 92; x < W; x += 92) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, base); c.stroke(); } for (let y = base % 92; y < base; y += 92) { c.beginPath(); c.moveTo(0, y); c.lineTo(W, y); c.stroke(); }
      box(c, 0, base, W, H - base, '#8a5a35'); box(c, 0, base, W, 8, '#a87248');
      if (!small) { const hx = xs[i], glow = c.createRadialGradient(hx, base - 70 * k, 10, hx, base - 70 * k, 190 * k); glow.addColorStop(0, 'rgba(255,255,255,.4)'); glow.addColorStop(1, 'rgba(255,255,255,0)'); c.fillStyle = glow; c.fillRect(hx - 200 * k, 0, 400 * k, base); }
      DISH.forEach((draw, q) => { const on = q === i, hop = on && since < 0.5 ? Math.sin(since / 0.5 * Math.PI) * 24 : 0; c.save(); c.translate(xs[q], base + 4 - hop * k); c.scale(k * (on ? 1.06 : 0.94), k * (on ? 1.06 : 0.94)); draw(c, STILL ? 1.4 : t, on); c.restore(); });
    },
  };
  rail.addEventListener('click', () => scene.redraw()); rail.addEventListener('keydown', () => setTimeout(() => scene.redraw()));
  return run(scene);
}
