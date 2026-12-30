// Until you're satisfied. The candy floss is good enough at its usual size, so the seller stops and looks at you. "Bigger!" goes on from what is
// already on the stick, "No blue!" is never tried again, and it's finished when you say so, taller than the stall.
import { STILL, TAU, clamp, ease, hash, isDark, lerp, run } from '../scene.js';
import { box, bubble, disc, figure, line, logos, oval, poly, robot, says, sheet, words } from './parts.js';

const USUAL = 1, MOST = 3.1, SAY = {
  usual: '<b>Good enough.</b> It stops there, shows you what it has, and asks.', more: '<b>“Bigger!”</b> You raise the bar, and it goes on from the best it has.', blue: '<b>“No blue!”</b> It comes off again, and nobody tries it twice.', enough: '<b>“That’s perfect.”</b> You say when. This one is kept.', top: '<b>Bigger than the stall.</b> When nothing helps any more, it tells you.',
};
/** What happens by itself: [second, what you say]. */
const AUTO = [[2.1, 'more'], [4.3, 'blue'], [6.2, 'more'], [8.4, 'more'], [10.8, 'enough']], END = 14.5;
export const html = `<div class="gx gx-floss"><canvas aria-hidden="true"></canvas><div class="gx-f"><div class="gx-keys" role="group" aria-label="What you say"><button type="button" data-do="more">Bigger!</button><button type="button" data-do="blue">No blue!</button><button type="button" data-do="enough">That’s perfect.</button></div>${says(SAY.enough, Object.values(SAY))}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-floss'), canvas = el.querySelector('canvas'), buttons = [...el.querySelectorAll('button')], text = el.querySelector('.gx-say span');
  let W, H, k, G, cx, small, faces, kids, back, clock = 0, step = 0, held = false, size = STILL ? 2.7 : 0.35, want = STILL ? 2.7 : USUAL, blue = 0, noBlue = STILL, kept = STILL ? 9 : 0, word = STILL ? 'Perfect!' : '', when = -9, now = 0;
  const tell = (s) => { text.innerHTML = SAY[s]; };
  const reset = () => { clock = 0; step = 0; size = 0.35; want = USUAL; blue = 0; noBlue = false; kept = 0; word = ''; tell('usual'); };
  const act = (what) => {
    if (kept && !STILL) { if (what === 'enough') return; kept = 0; } when = now; word = { more: 'Bigger!', blue: 'No blue!', enough: 'Perfect!' }[what];
    if (what === 'more') { const full = want >= MOST; want = Math.min(MOST, want + 0.7); if (!noBlue && want > 1.5) blue = 1; tell(full ? 'top' : 'more'); } if (what === 'blue') { noBlue = true; blue = 0; tell('blue'); } if (what === 'enough') { want = size; kept = 0.001; tell('enough'); } if (STILL) size = want;
  };
  buttons.forEach((b) => { b.onclick = () => { held = true; act(b.dataset.do); scene.redraw(); }; });
  function paint(dpr) {
    const night = isDark(); let c; [back, c] = sheet(W, H, dpr); const low = night ? '#4a2036' : '#f4bccd';
    // Bunting over the square, and tents to both edges.
    for (let i = 0; i < W / 210 + 1; i++) { const x = i * 210, w = 150 * k, h = (74 + hash(i, 3) * 34) * k; if (Math.abs(x - cx) < 240 * k) continue; box(c, x - w / 2, G - h, w, h, low); poly(c, [[x - w / 2 - 12 * k, G - h], [x, G - h - 56 * k], [x + w / 2 + 12 * k, G - h]], low); } const hues = ['#e0523f', '#f4b942', '#2fa394', '#4a7fd6', '#fff6e6'];
    for (const [y, d] of [[22, 0], [52, 0.5]]) for (let s = -1; s < W / (300 * k); s++) { const a = (s + d) * 300 * k, b = a + 300 * k, sag = (q) => y * k + Math.sin(q * Math.PI) * 34 * k; c.strokeStyle = night ? '#8a5c72' : '#b9818f'; c.lineWidth = 1.6; c.beginPath(); for (let i = 0; i <= 12; i++) c.lineTo(lerp(a, b, i / 12), sag(i / 12)); c.stroke(); for (let i = 0; i < 8; i++) { const q = (i + 0.5) / 8, x = lerp(a, b, q); poly(c, [[x - 11 * k, sag(q)], [x + 11 * k, sag(q)], [x, sag(q) + 25 * k]], hues[(i + s + 9) % 5]); } }
    c.fillStyle = night ? '#6a3350' : '#eaa6bb'; c.fillRect(0, G - 4 * k, W, H);
    // The stall.
    const w = 236 * k, x = cx - w / 2; box(c, x + 6 * k, G - 236 * k, 9 * k, 236 * k, '#b98a5a'); box(c, x + w - 15 * k, G - 236 * k, 9 * k, 236 * k, '#b98a5a');
  }
  const stall = (c) => { const w = 236 * k, x = cx - w / 2; box(c, x, G - 98 * k, w, 98 * k, '#fff6e6', 4); for (let i = 0; i < 6; i++) box(c, x + (i * w) / 6, G - 86 * k, w / 12, 86 * k, '#f0a3b9'); box(c, x - 10 * k, G - 106 * k, w + 20 * k, 13 * k, '#c9688a', 4); for (let i = 0; i < 8; i++) { c.fillStyle = i % 2 ? '#fff6e6' : '#e0523f'; const a = x - 14 * k + (i * (w + 28 * k)) / 8, b = a + (w + 28 * k) / 8; c.beginPath(); c.moveTo(lerp(a, cx, 0.13), G - 272 * k); c.lineTo(lerp(b, cx, 0.13), G - 272 * k); c.lineTo(b, G - 226 * k); c.arc((a + b) / 2, G - 226 * k, (b - a) / 2, 0, Math.PI); c.closePath(); c.fill(); } };
  /** The cloud on its stick, its foot at (x, y). */
  const cloud = (c, x, y, r, t, hue, spots = 0, n = 26) => { const cy = y - r * 0.86 - 20 * k; line(c, [[x, y + 26 * k], [x, cy]], '#fff6e6', 5 * k); for (let ring = 2; ring >= 0; ring--) for (let i = 0; i < n; i++) { const a = (i / n) * TAU + ring * 0.7, d = r * (ring === 2 ? 0.74 : ring === 1 ? 0.5 : 0.24) * (0.94 + hash(i, ring) * 0.14), q = r * (0.3 + hash(i, ring + 4) * 0.1), s = 1 + Math.sin(t * 1.6 + i * 1.7 + ring) * 0.025; disc(c, x + Math.cos(a) * d * 0.92, cy + Math.sin(a) * d * 1.02, q * s, hue[ring]); } if (spots > 0) for (let i = 0; i < 6; i++) disc(c, x + r * (0.34 + hash(i, 8) * 0.44), cy - r * (0.5 - hash(i, 9) * 0.6), r * 0.17 * spots, i % 2 ? '#79b8f0' : '#9accf7'); return cy; };
  const PINK = ['#ffd3e2', '#ffbdd3', '#f7a4c1'], scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = small ? 0.76 : clamp(W / 1450, 0.82, 1.08); G = H - 26 * k; cx = small ? W / 2 + 62 * k : W / 2 + 60 * k; [faces, ...kids] = await Promise.all([logos(46 * dpr), ...['sam', 'priya', 'jules', 'alex', 'ben', 'ana', 'maya'].map((who, i) => figure(who, (i ? 60 : 64) * k * dpr, { full: true, arm: i ? 'hold' : 'up' }))]); paint(dpr); tell(STILL || kept ? 'enough' : 'usual'); },
    frame(c, t, dt) {
      now += dt; if (!STILL) { if (!held) { clock += dt; while (step < AUTO.length && clock > AUTO[step][0]) act(AUTO[step++][1]); if (clock > END) reset(); } size += clamp(want - size, -dt * 1.4, dt * (size < 1 ? 0.62 : 0.55)); if (kept) kept += dt; } c.drawImage(back, 0, 0, W, H); const growing = want - size > 0.02, night = isDark();
      // Others have theirs already, in the usual size.
      if (!small) [[1, -620], [2, -520], [3, 340], [4, 450], [5, 570], [6, 690]].forEach(([i, x], n) => { const px = cx + x * k, hop = Math.abs(Math.sin(t * 1.6 + n * 2)) * 3 * k; if (px < -60 * k || px > W + 60 * k) return; c.drawImage(kids[i], px - 30 * k, G - 118 * k - hop, 60 * k, 120 * k); cloud(c, px + 30 * k, G - 66 * k - hop, 21 * k, t + n, n % 3 === 1 ? ['#fff3c4', '#ffe9a0', '#f8da7c'] : n % 3 === 2 ? ['#d9f3e6', '#c0e8d4', '#a5dabf'] : PINK, 0, 9); });
      // Behind the counter the drum turns, and an agent holds the stick over it.
      const sx = cx + 28 * k, sy = G - 120 * k; robot(c, 'antigravity', cx - 44 * k, G - 92 * k, 104 * k, faces, { arms: [[cx - 76 * k, G - 118 * k], [sx - 3 * k, sy + 12 * k]] }); stall(c); oval(c, sx + 6 * k, G - 106 * k, 56 * k, 13 * k, '#cfd6e4'); oval(c, sx + 6 * k, G - 107 * k, 47 * k, 9 * k, '#7b84a8'); if (growing) for (let i = 0; i < 7; i++) { const a = t * 9 + i * 0.9; line(c, [[sx + 6 * k + Math.cos(a) * 40 * k, G - 108 * k + Math.sin(a) * 6 * k], [sx + Math.cos(a) * 12 * k, sy - 20 * k - size * 20 * k]], 'rgba(255,214,228,.75)', 1.8 * k); }
      const r = 46 * k * size; cloud(c, sx, sy, r, t * (growing ? 5 : 1), PINK, blue * ease((size - 1.05) / 0.35));
      // The usual size is a mark on the pole.
      const mx = sx + 118 * k * (small ? 0.94 : 1.5), my = sy - 46 * k * 1.8 - 20 * k; if (!small) { line(c, [[Math.min(mx + 76 * k, sx + Math.max(60 * k, r * 1.06)), my], [mx + 76 * k, my]], night ? 'rgba(255,255,255,.55)' : 'rgba(74,24,46,.5)', 2 * k); words(c, 'Good enough', mx + 84 * k, my, 17 * k, night ? '#fff' : '#4a182e', { align: 'left', weight: 500 }); }
      // You are the small one who looks up.
      const px = cx - (small ? 168 : 196) * k, up = growing || kept ? Math.abs(Math.sin(t * (kept ? 9 : 5))) * (kept ? 13 : 5) * k : 0; c.drawImage(kids[0], px - 32 * k, G - 128 * k - up, 64 * k, 128 * k); const age = now - when; if (word) bubble(c, word, px + 12 * k, G - 136 * k - up, (small ? 21 : 20) * k, STILL ? 1 : ease(age / 0.2) * (kept ? 1 : 1 - ease((age - 1.7) / 0.2)), { side: small ? 1 : -1 });
      if (!growing && !kept && age > 1.2) bubble(c, 'Like this?', cx - 52 * k, G - 200 * k, 17 * k, 1, { side: -1 });
    },
  };
  return run(scene);
}
