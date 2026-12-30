// A crowd from one edge of the screen to the other, and four of them are the ones you look for. Without an index somebody goes along the
// rows with a light and asks every single one. With an index you call out the number, and four hands go up.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, isDark, press, run, set } from '../scene.js';
import { sql } from './shop.js';

const ROWS = 19344, SCAN = 7, LAP = [11, 7.5], WAYS = [{ name: 'Read every row' }, { name: 'Test an index' }];
const SAYS = [(n) => `Estimated cost 494. ${n.toLocaleString('en-US')} rows read, to find four.`, () => 'Estimated cost 19, not 494. 19,344 rows stay unread, and the index is only a test.'];
const SHIRTS = ['#4b5a78', '#6b5360', '#4f6a62', '#7a6a4e', '#57536f', '#70564a'], HAIR = ['#2a2320', '#5b3a25', '#8c6a41', '#1d1d22', '#a98a5e', '#6d6a68'], SKIN = ['#f0cbaa', '#d9a57c', '#b27b52', '#8a5a3a', '#f6d9c2'];

export const html = `<div class="cr"><p class="cr__q"><code>${sql('SELECT * FROM orders WHERE customer_id = 2718;')}</code></p><canvas aria-hidden="true"></canvas>
  <div class="cr__k" role="group" aria-label="How to find them">${WAYS.map((w, i) => `<button type="button" aria-pressed="${i === 1}">${w.name}</button>`).join('')}</div>
  <p class="cr__s tnum ed-reserve"><span>${SAYS[1]()}</span>${reserveHTML(SAYS.map((says) => says(ROWS)))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.cr'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.cr__s > span'), dim = document.createElement('canvas'), lit = document.createElement('canvas');
  let W, H, people, found, cols, rows, all, dx, dy, r, way = STILL ? 1 : 0, since = 0, held = false, now = 0;
  /** One of the crowd: shoulders, neck, head, hair. `up` raises the arm, 0 to 1. */
  function person(c, p, up = 0, hop = 0) {
    const y = p.y - hop, shirt = up ? '#5b8cff' : SHIRTS[p.shirt]; c.fillStyle = shirt; if (up) { c.save(); c.strokeStyle = shirt; c.lineCap = 'round'; c.lineWidth = r * 0.62; c.beginPath(); c.moveTo(p.x + r * 1.05, y + r * 1.75); c.lineTo(p.x + r * (1.05 + 0.35 * up), y + r * (1.75 - 3.5 * up)); c.stroke(); c.fillStyle = SKIN[p.skin]; c.beginPath(); c.arc(p.x + r * (1.05 + 0.38 * up), y + r * (1.55 - 3.8 * up), r * 0.4, 0, TAU); c.fill(); c.restore(); }
    c.fillStyle = shirt; c.beginPath(); c.moveTo(p.x - r * 1.45, y + r * 6); c.lineTo(p.x - r * 1.45, y + r * 2.1); c.quadraticCurveTo(p.x - r * 1.35, y + r * 1.15, p.x, y + r * 1.05); c.quadraticCurveTo(p.x + r * 1.35, y + r * 1.15, p.x + r * 1.45, y + r * 2.1); c.lineTo(p.x + r * 1.45, y + r * 6); c.fill();
    c.fillStyle = SKIN[p.skin]; c.beginPath(); c.arc(p.x, y, r * 0.92, 0, TAU); c.fill();
    c.fillStyle = HAIR[p.hair]; c.beginPath(); if (p.cut === 0) c.arc(p.x, y - r * 0.12, r * 0.98, Math.PI * 1.02, Math.PI * 1.98); else if (p.cut === 1) { c.arc(p.x, y - r * 0.05, r * 1.06, Math.PI * 0.9, Math.PI * 2.1); c.quadraticCurveTo(p.x, y - r * 0.75, p.x - r, y + r * 0.28); } else if (p.cut === 2) { c.arc(p.x, y - r * 0.12, r * 0.98, Math.PI, 0); c.moveTo(p.x + r * 0.4, y - r * 1.2); c.arc(p.x, y - r * 1.2, r * 0.42, 0, TAU); } else c.arc(p.x, y - r * 0.2, r * 0.94, Math.PI * 1.12, Math.PI * 1.88); c.fill();
    c.fillStyle = '#1c1512'; for (const s of [-1, 1]) { c.beginPath(); c.arc(p.x + s * r * 0.32 + p.look, y + r * 0.14, r * 0.1, 0, TAU); c.fill(); }
    if (up) { c.strokeStyle = '#1c1512'; c.lineWidth = r * 0.11; c.lineCap = 'round'; c.beginPath(); c.arc(p.x, y + r * 0.3, r * 0.3, 0.25, Math.PI - 0.25); c.stroke(); }
  }
  /** The line between two rows, along the heads and shoulders of the one in front, from x0 to x1. */
  function outline(c, row, x0, x1) {
    if (row >= all) { c.lineTo(x0, H); c.lineTo(x1, H); return; }
    for (const p of people.slice(row * cols, (row + 1) * cols)) { if (p.x < x0 - dx / 2 || p.x > x1 + dx / 2) continue; const y = p.y + r * 1.2; c.lineTo(clamp(p.x - r * 1.45, x0, x1), y + r); if (p.x - r > x0 && p.x + r < x1) c.arc(p.x, p.y - r * 0.1, r * 1.12, Math.PI * 0.9, Math.PI * 2.1); c.lineTo(clamp(p.x + r * 1.45, x0, x1), y + r); }
  }
  const show = () => press(keys, way);
  const scene = {
    el, canvas, still: 5, threshold: 0.25,
    layout(w, h, phone, dpr) {
      W = w; H = h; dx = phone ? 40 : 50; dy = phone ? 44 : 48; r = phone ? 11.5 : 14.5; cols = Math.ceil(W / dx) + 1; all = Math.ceil((H - r * 2) / dy); rows = all - 1; // the last row stands in the haze at the foot of the picture
      people = [];
      for (let y = 0; y < all; y++) for (let x = 0; x < cols; x++) { const n = y * 131 + x; people.push({ n: people.length, row: y, x: (x + (y % 2 ? 0.5 : 0)) * dx - dx * 0.25 + (hash(n, 1) - 0.5) * 9, y: r * 4 + y * dy + (hash(n, 2) - 0.5) * 9, shirt: Math.floor(hash(n, 3) * SHIRTS.length), hair: Math.floor(hash(n, 4) * HAIR.length), skin: Math.floor(hash(n, 5) * SKIN.length), cut: Math.floor(hash(n, 6) * 4), look: (hash(n, 7) - 0.5) * r * 0.24 }); }
      // Four places spread over the crowd, never at the very edge of the screen.
      found = [[0.16, 0.34], [0.38, 0.72], [0.63, 0.12], [0.85, 0.55]].map(([a, b]) => Math.round(b * (rows - 1)) * cols + Math.round(clamp(a, 2 / cols, 1 - 3 / cols) * cols));
      for (const [layer, light] of [[dim, false], [lit, true]]) { layer.width = canvas.width; layer.height = canvas.height; const c = layer.getContext('2d'); c.scale(dpr, dpr); people.forEach((p) => person(c, p)); if (!light) { c.globalCompositeOperation = 'source-atop'; c.fillStyle = isDark() ? 'rgba(13,14,20,.74)' : 'rgba(238,240,246,.7)'; c.fillRect(0, 0, W, H); } }
    },
    frame(c, t) {
      now = t; if (!STILL && !held && t - since > LAP[way]) { way = 1 - way; since = t; show(); }
      const u = STILL ? 99 : t - since; c.drawImage(dim, 0, 0, W, H);
      const line = clamp((u - 0.4) / SCAN) * rows, row = Math.min(rows - 1, Math.floor(line)), back = row % 2, along = line - row, x = (back ? 1 - along : along) * W, y = r * 4 + row * dy, busy = !way && line < rows && u > 0.4;
      if (!way && line) { // everyone who has been asked, and the light that goes along the rows
        c.save(); c.globalAlpha = 0.42; c.beginPath(); c.moveTo(0, 0); if (line >= rows) outline(c, all, 0, W); else { outline(c, back ? row : row + 1, 0, x); outline(c, back ? row + 1 : row, x, W); } c.lineTo(W, 0); c.clip(); c.drawImage(lit, 0, 0, W, H); c.restore();
        if (busy) { const wide = dx * 1.55; c.save(); c.beginPath(); c.arc(x, y + r * 0.4, wide, 0, TAU); c.clip(); c.translate(x, y); c.scale(1.4, 1.4); c.translate(-x, -y); c.drawImage(lit, 0, 0, W, H); c.restore(); c.strokeStyle = '#ffce6b'; c.lineWidth = 3; c.beginPath(); c.arc(x, y + r * 0.4, wide, 0, TAU); c.stroke(); c.lineWidth = 8; c.lineCap = 'round'; c.beginPath(); c.moveTo(x + wide * 0.74, y + r * 0.4 + wide * 0.74); c.lineTo(x + wide * 1.25, y + r * 0.4 + wide * 1.25); c.stroke(); }
      }
      found.forEach((n, i) => { const p = people[n], when = way ? 0.75 + i * 0.13 : 0.4 + SCAN * ((p.row + (p.row % 2 ? 1 - p.x / W : p.x / W)) / rows), k = STILL ? 1 : ease((u - when) / 0.35); if (k <= 0) return; const beat = way && !STILL ? Math.max(0, Math.sin((u - when) * 5.2)) * Math.exp(-(u - when) * 0.28) * 9 : 0; c.save(); c.beginPath(); c.rect(0, 0, W, p.y + dy - r * 1.3); c.clip(); person(c, p, k, beat); c.restore(); });
      set(says, SAYS[way](Math.round(clamp(line / rows) * ROWS)));
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { way = i; held = true; since = now; show(); scene.redraw(); if (STILL) set(says, SAYS[i](ROWS)); }; });
  show(); return run(scene);
}
