// Two castles on two hills, one on your laptop and one on the server, and a catapult on each. What you send flies straight across, from
// one computer to the other. The river of the internet runs below, and only ever sees something pass over it.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, hash, press, run, isDark } from '../scene.js';
import { box, disc, line, oval, words } from '../software-factory/parts.js';

const LOADS = [
  { name: 'Send a photo', what: 'croissant.jpg', hue: '#e5794e', dir: 1, say: '<b>Straight into the project.</b> No upload page, no cloud folder in between.' },
  { name: 'Send a folder', what: 'photos/', hue: '#4f79c9', dir: 1, say: '<b>214 files, one throw.</b> Is one there already? Skip, Replace or Keep both.' },
  { name: 'Fetch a folder', what: 'orders.zip', hue: '#f4b942', dir: -1, say: '<b>Any folder comes back as a .zip.</b> Same way, other direction.' },
];
export const html = `<div class="ca"><canvas aria-hidden="true"></canvas><div class="fl-k" role="group" aria-label="What to send">${LOADS.map((l, i) => `<button type="button" aria-pressed="${!i}">${l.name}</button>`).join('')}</div><p class="fl-say ed-reserve"><span aria-live="polite">${LOADS[0].say}</span>${reserveHTML(LOADS.map((l) => l.say))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ca'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], text = el.querySelector('.fl-say > span');
  let W, H, k, small, at = 0, since = 0, stay = 0, got = [0, 0];
  const go = (i, mine) => { at = i; since = STILL ? 1.1 : 0; stay = mine ? 4 : 0; press(keys, i); text.innerHTML = LOADS[i].say; scene.redraw(); };
  keys.forEach((b, i) => { b.onclick = () => go(i, true); });
  function castle(c, x, y, u, s, name, hue, flag, t) {
    const wall = (dx, w, h, fill) => { box(c, x + dx * u - (w * u) / 2, y - h * u, w * u, h * u, fill); for (let i = 0; i < w / 20; i += 1) if (i % 2 === 0) box(c, x + dx * u - (w * u) / 2 + i * 20 * u, y - (h + 13) * u, 20 * u, 14 * u, fill); }; wall(0, 220, 92, hue); wall(-104, 60, 150, flag); wall(104, 60, 150, flag); for (const d of [-104, 104]) box(c, x + d * u - 7 * u, y - 116 * u, 14 * u, 28 * u, isDark() ? '#ffd873' : '#2a2f4a', [7 * u, 7 * u, 0, 0]);
    // The computer is what the castle is built round.
    box(c, x - 56 * u, y - 84 * u, 112 * u, 72 * u, '#1d2140', 8 * u); box(c, x - 49 * u, y - 77 * u, 98 * u, 58 * u, '#dff1f6', 4 * u); words(c, small ? name.split('-')[1] : name, x, y - 48 * u, Math.max(11, 14.5 * u), '#1d2140'); box(c, x - 66 * u, y - 12 * u, 132 * u, 12 * u, '#c9ced8', [0, 0, 6 * u, 6 * u]); const fx = x + s * 104 * u, fy = y - 163 * u; line(c, [[fx, fy], [fx, fy - 50 * u]], '#5b4632', 4 * u); c.fillStyle = '#ffd66e'; c.beginPath(); c.moveTo(fx, fy - 50 * u); c.quadraticCurveTo(fx + 20 * u, fy - (56 + Math.sin(t * 4) * 4) * u, fx + 40 * u, fy - 44 * u); c.quadraticCurveTo(fx + 20 * u, fy - (30 - Math.sin(t * 4) * 4) * u, fx, fy - 26 * u); c.fill();
  }
  /** The arm of a catapult: `a` runs from pulled back (0) to thrown (1); gives back where its spoon is. */
  function catapult(c, x, y, u, s, a) { for (const d of [-26, 26]) { disc(c, x + d * u, y - 10 * u, 11 * u, '#5b3a20'); disc(c, x + d * u, y - 10 * u, 4 * u, '#c98b4a'); } box(c, x - 42 * u, y - 24 * u, 84 * u, 11 * u, '#8a5736', 3); line(c, [[x - 18 * u, y - 22 * u], [x, y - 58 * u], [x + 18 * u, y - 22 * u]], '#8a5736', 8 * u); const an = -Math.PI / 2 - s * (1.12 - a * 1.5), px = x + Math.cos(an) * 80 * u, py = y - 46 * u + Math.sin(an) * 80 * u; line(c, [[x - Math.cos(an) * 24 * u, y - 46 * u - Math.sin(an) * 24 * u], [px, py]], '#b9783e', 9 * u); c.fillStyle = '#7a4a26'; c.beginPath(); c.arc(px, py, 14 * u, 0, Math.PI * 2); c.fill(); return [px, py]; }
  function load(c, l, x, y, u, a) { c.save(); c.translate(x, y); c.rotate(a); if (l === LOADS[0]) { box(c, -25 * u, -21 * u, 50 * u, 42 * u, '#fffaf0', 4 * u); box(c, -20 * u, -16 * u, 40 * u, 27 * u, '#f3c98a', 2); c.fillStyle = '#c9772f'; c.beginPath(); c.arc(0, 8 * u, 14 * u, Math.PI, 0); c.fill(); } else if (l === LOADS[1]) { box(c, -28 * u, -23 * u, 26 * u, 14 * u, '#3a62ab', 4 * u); box(c, -28 * u, -16 * u, 56 * u, 38 * u, l.hue, 5 * u); } else { box(c, -26 * u, -22 * u, 52 * u, 44 * u, l.hue, 6 * u); for (let i = 0; i < 5; i++) box(c, (i % 2 ? 0 : -6) * u, (-20 + i * 8) * u, 6 * u, 6 * u, '#8a5b0c'); } c.restore(); }
  const scene = {
    el, canvas, still: 1.1, threshold: 0.25,
    layout(w, h, phone) { W = w; H = h; small = phone; k = phone ? 0.52 : clamp(W / 1700, 0.8, 1); },
    frame(c, t, dt) {
      if (!STILL) { const was = since; since += dt; if (was < 2 && since >= 2) got[LOADS[at].dir > 0 ? 1 : 0] += 1; if (since > 3.5 + stay) go((at + 1) % 3, false); } else since = 1.1;
      const l = LOADS[at], span = small ? W / 2 - 74 : Math.min(620 * k, W / 2 - 190 * k), xs = [W / 2 - span, W / 2 + span], river = H - 30 * k, top = H - 118 * k;
      const night = isDark(); if (night) for (let i = 0; i < 90; i++) disc(c, hash(i, 1) * W, hash(i, 3) * (top - 10), 0.7 + hash(i, 5), `rgba(235,240,255,${(0.3 + 0.45 * hash(i, 7) * (0.6 + 0.4 * Math.sin(t * 1.4 + i))).toFixed(2)})`); disc(c, W * 0.5, 110 * k, 40 * k, '#fff3cf'); if (night) for (const [mx, my, r] of [[-12, -8, 8], [11, 9, 6], [9, -17, 4]]) disc(c, W * 0.5 + mx * k, (110 + my) * k, r * k, '#e8d9ab'); const cloud = night ? '#34507a' : '#fff'; for (let i = 0; i < 7; i++) { const cx = (hash(i, 2) * (W + 300) + t * (5 + i * 2)) % (W + 300) - 150, cy = (24 + hash(i, 4) * 150) * k; c.globalAlpha = night ? 0.55 : 0.75; for (const [dx, r] of [[-26, 15], [0, 23], [28, 17]]) disc(c, cx + dx * k, cy, r * k, cloud); box(c, cx - 40 * k, cy, 84 * k, 17 * k, cloud, 9 * k); c.globalAlpha = 1; }
      const hills = (y0, amp, hue, ph) => { c.fillStyle = hue; c.beginPath(); c.moveTo(0, H); for (let q = 0; q <= W + 20; q += 20) c.lineTo(q, y0 + Math.sin(q / (210 * k) + ph) * amp * k); c.lineTo(W + 20, H); c.fill(); }; hills(top + 10 * k, 22, night ? '#1f4240' : '#7fb58c', 1.4);
      box(c, 0, river - 24 * k, W, H, night ? '#153258' : '#2766b8'); for (let i = 0; i < W / 70; i++) { const q = (i * 70 + t * 34) % (W + 70) - 40; box(c, q, river - 8 * k + (i % 3) * 13 * k, 34, 3.5, night ? 'rgba(200,220,255,.2)' : 'rgba(255,255,255,.35)', 2); } for (const [i, x] of xs.entries()) { const w = (small ? 150 : 330) * k * (small ? 1.5 : 1), s = i ? 1 : -1; c.fillStyle = night ? '#25533f' : '#4f9563'; c.beginPath(); c.moveTo(s < 0 ? -20 : W + 20, H); c.lineTo(s < 0 ? -20 : W + 20, top); c.lineTo(x - s * w * 0.3, top); c.bezierCurveTo(x - s * w * 0.75, top, x - s * w * 0.72, river + 10 * k, x - s * w * 1.02, H); c.fill(); }
      castle(c, xs[0] - 40 * k, top + 4, k, -1, 'maya-laptop', '#e9d8bb', '#d9c29a', t); castle(c, xs[1] + 40 * k, top + 4, k, 1, 'shop-server', '#d3d8ea', '#b7bfdb', t);
      // What has landed stays in front of the castle.
      for (const i of [0, 1]) for (let q = 0; q < Math.min(3, got[i]); q++) { const x = xs[i] + (i ? 1 : -1) * (20 + q * 46) * k; box(c, x - 17 * k, top - 24 * k, 34 * k, 28 * k, ['#e5794e', '#4f79c9', '#f4b942'][(q + i * 2) % 3], 4 * k); }
      const a = l.dir > 0 ? 0 : 1, b = 1 - a, s = l.dir, cx = [xs[0] + (small ? 30 : 120) * k, xs[1] - (small ? 30 : 120) * k], pull = since < 0.55 ? 0 : clamp((since - 0.55) / 0.13), back = since > 2.2 ? 1 - ease(clamp((since - 2.2) / 0.6)) : 1, spoon = catapult(c, cx[a], top + 2, k, s, pull * back); catapult(c, cx[b], top + 2, k, -s, 0);
      const u = clamp((since - 0.66) / 1.3), end = [cx[b] + s * 60 * k, top - 20 * k], start = [cx[a] + s * 30 * k, top - 122 * k], rise = Math.min(H * 0.62, (small ? 330 : 420) * k); if (u <= 0) load(c, l, spoon[0], spoon[1] - 20 * k, k * (small ? 1.25 : 1), 0); else if (u < 1) { const x = start[0] + (end[0] - start[0]) * u, y = start[1] + (end[1] - start[1]) * u - 4 * u * (1 - u) * rise * 0.55; c.setLineDash([3, 11]); c.lineCap = 'round'; c.strokeStyle = 'rgba(255,255,255,.85)'; c.lineWidth = 3.4; c.beginPath(); for (let q = 0; q <= u; q += 0.03) { const xx = start[0] + (end[0] - start[0]) * q, yy = start[1] + (end[1] - start[1]) * q - 4 * q * (1 - q) * rise * 0.55; if (q) c.lineTo(xx, yy); else c.moveTo(xx, yy); } c.stroke(); c.setLineDash([]); load(c, l, x, y, k * (small ? 1.5 : 1.15), s * u * 7.2); if (!small) box(c, x - 58 * k, y + 34 * k, 116 * k, 27 * k, '#fffaf0', 13 * k); if (!small) words(c, l.what, x, y + 48 * k, 14 * k, '#1d2140'); } else if (since < 2.5) { const p = clamp((since - 1.96) / 0.5); load(c, l, end[0], end[1] + 6 * k, k * (small ? 1.25 : 1), 0); c.globalAlpha = 1 - p; for (const d of [-1, 1]) oval(c, end[0] + d * (30 + p * 40) * k, top, 20 * k, 7 * k, '#fff'); c.globalAlpha = 1; }
    },
  };
  return run(scene);
}
