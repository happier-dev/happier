// Two pans of popcorn, A and B. The first ones pop at once and the last ones need their time, exactly like visitors: somebody who came today
// orders tomorrow. So nothing goes in after the first date, and nobody counts before the second. Take them off too early and see.
import { STILL, clamp, ease, hash, isDark, run, set } from '../scene.js';
import { box, dot, line, oval, words } from '../insights/folk.js';

const N = 40, POUR = 3.6, DONE = 8, LEN = 14.5;
/** When a kernel goes in and when it pops, if it does. A is quick, B is slow and gets further. */
const KERNELS = { A: { rate: 0.33, wait: [0.5, 1.4] }, B: { rate: 0.58, wait: [1.2, 3.1] } };
export const kernels = (pan) => Array.from({ length: N }, (_, i) => { const s = pan === 'A' ? 3 : 8, K = KERNELS[pan], born = (i / N) * POUR; return { i, born, pops: hash(i, s) < K.rate ? born + K.wait[0] + hash(i, s + 1) * K.wait[1] : Infinity }; });
export const popped = (pan, t) => kernels(pan).filter((q) => q.pops <= t).length;
const END = [popped('A', DONE), popped('B', DONE)];
const SAY = { pour: '<b>Until 14 January new visitors come in.</b> A pops first.', last: '<b>Nobody new comes in.</b> The last ones get the same time as the first.', done: `<b>21 January: ${END[0]} for A, ${END[1]} for B.</b> That was worth the wait.` };
const early = (a, b) => `<b>${a} for A, ${b} for B.</b> ${a > b ? 'A wins? Most of B hadn’t had its time.' : a === b ? 'A draw? They weren’t finished.' : 'You were lucky. Some were still about to pop.'}`;

export const html = `<div class="pc"><canvas aria-hidden="true"></canvas><div class="pc__d" aria-hidden="true"><p style="--at:100%"><i></i></p><span>Start</span><span>New visitors until 14 January</span><span>Result on 21 January</span></div>
  <p class="ab-t">${SAY.done}</p><div class="ab-k"><button type="button" aria-pressed="false">Take them off now</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.pc'), canvas = el.querySelector('canvas'), bar = el.querySelector('.pc__d p'), says = el.querySelector('.ab-t'), key = el.querySelector('button'), pans = { A: kernels('A'), B: kernels('B') };
  let W, H, k, P, base, gap, now = STILL ? DONE : 0, off = 0, taken = false, spoken = '';
  const speak = (s) => { if (s !== spoken) { spoken = s; says.innerHTML = s; } };
  key.onclick = () => { if (taken || now >= DONE) { taken = false; if (now >= DONE) now = STILL ? DONE : 0; } else taken = true; key.setAttribute('aria-pressed', String(taken)); set(key, taken ? 'Put them back' : 'Take them off now'); scene.redraw(); };
  const puff = (c, x, y, r, s) => { dot(c, x - r * 0.55, y + r * 0.1, r * 0.62, P.puff2); dot(c, x + r * 0.5, y + r * 0.2, r * 0.6, P.puff2); dot(c, x, y - r * 0.4, r * 0.66, P.puff); dot(c, x + r * 0.1 * s, y + r * 0.2, r * 0.6, P.puff); dot(c, x, y + r * 0.1, r * 0.2, '#e7b34c'); };
  /** Where the popped ones come to lie: rows from the bottom up. */
  const slot = (j) => { const per = 7, row = Math.floor(j / per), i = j % per; return [((i - 3) * 27 + (row % 2 ? 11 : 0) + (hash(j, 4) - 0.5) * 7) * k, -(22 + row * 21) * k]; };
  function pan(c, name, x, t) {
    const list = pans[name], w = 232 * k, h = 150 * k, y = base - 34 * k - off * 74 * k, hot = 1 - off, count = list.filter((q) => q.pops <= t).length, just = list.some((q) => t - q.pops > 0 && t - q.pops < 0.16);
    if (hot > 0.4) for (let i = 0; i < 9; i++) oval(c, x + (i - 4) * 20 * k, base - 31 * k, 6 * k, (9 + Math.sin(now * 14 + i * 2) * 2.4) * k, '#4f8fe8');
    box(c, x + w / 2 - 4, y - h * 0.72, W < 600 ? 22 : 108 * k, 17 * k, P.grip, 8 * k); box(c, x - w / 2, y - h, w, h, P.glass, [0, 0, 26 * k, 26 * k]); c.save(); c.beginPath(); c.roundRect(x - w / 2, y - h - 60 * k, w, h + 60 * k, [0, 0, 26 * k, 26 * k]); c.clip();
    let j = 0; list.forEach((q) => { if (t < q.born) return; const bx = ((hash(q.i, 12) - 0.5) * 196) * k, fall = clamp((t - q.born) / 0.3);
      if (t < q.pops) { const jig = t > q.pops - 0.5 ? Math.sin(now * 60 + q.i) * 2.5 * k : 0; oval(c, x + bx + jig, y - 9 * k - (1 - fall * fall) * 175 * k, 5.6 * k, 4.4 * k, P.corn, q.i); return; }
      const [sx, sy] = slot(j++), a = clamp((t - q.pops) / 0.55), hop = Math.sin(a * Math.PI) * (74 + hash(q.i, 2) * 40) * k; puff(c, x + bx + (sx - bx) * ease(a), y - 12 * k + (sy + 12 * k) * a - hop, (6 + 8 * clamp(a * 4)) * k, q.i % 2 ? 1 : -1); });
    c.restore(); c.strokeStyle = P.rim; c.lineWidth = 4 * k; c.beginPath(); c.roundRect(x - w / 2, y - h, w, h, [0, 0, 26 * k, 26 * k]); c.stroke();
    // The lid jumps whenever one pops, and comes off when you count.
    const open = off + (now >= DONE ? clamp((now - DONE) / 0.4) : 0), ly = y - h - (just ? 7 * k : 0) - Math.min(1, open) * 66 * k; if (t >= POUR) { c.save(); c.translate(x, ly); c.rotate(just ? 0.025 : Math.min(1, open) * -0.16); box(c, -w / 2 - 6 * k, -13 * k, w + 12 * k, 13 * k, P.rim, 6 * k); box(c, -16 * k, -29 * k, 32 * k, 17 * k, P.grip, 7 * k); c.restore(); }
    // The paper bag they are poured from.
    if (t < POUR + 0.4 && !STILL) { const gone = ease(clamp((t - POUR) / 0.4)), bx = x - 74 * k - gone * 60 * k; c.save(); c.globalAlpha = (1 - gone) * clamp(1 - off * 2.5); c.translate(bx, y - h - 92 * k); c.rotate(0.95 + Math.sin(now * 16) * 0.04); box(c, -34 * k, -72 * k, 68 * k, 92 * k, '#e9d6ae', 4); box(c, -34 * k, -34 * k, 68 * k, 22 * k, name === 'A' ? '#3f7fc4' : '#e07b39'); c.restore(); }
    const tag = 40 * k; dot(c, x, y - h * 0.5, tag * 0.62, name === 'A' ? '#3f7fc4' : '#e07b39'); words(c, name, x, y - h * 0.5 + tag * 0.26, tag * 0.74, '#fff', { weight: 600 }); return count;
  }
  const scene = {
    el, canvas, still: 0, threshold: 0.25,
    layout(w, h, phone) {
      W = w; H = h; k = phone ? 0.58 : clamp(W / 1500, 0.9, 1.16); base = H - 54 * k; gap = phone ? 92 : 210 * k;
      P = isDark() ? { tile: '#5e2a27', tile2: '#552522', top: '#2c1716', hob: '#120c0c', glass: 'rgba(255,255,255,.12)', rim: '#e7e0da', grip: '#1a1212', puff: '#fff9ea', puff2: '#ecdcbc', corn: '#eda83a', count: '#fbe9d9', shelf: '#8a4b3c', jar: ['#d99a4e', '#8fae8a', '#e8d7b0', '#b86a5a'] } : { tile: '#d9503f', tile2: '#cf4737', top: '#f7e7cf', hob: '#2a2022', glass: 'rgba(255,255,255,.3)', rim: '#fff7ea', grip: '#2a2022', puff: '#fffdf4', puff2: '#f3e4c3', corn: '#f4b33f', count: '#3c1c14', shelf: '#f7e7cf', jar: ['#f0b45c', '#a9c8a1', '#fbeccb', '#f08d6e'] };
    },
    frame(c, t, dt) {
      if (!STILL) { if (!taken) now += dt; if (now > LEN) now = 0; off += ((taken ? 1 : 0) - off) * clamp(dt * 9); } else off = taken ? 1 : 0;
      const at = Math.min(now, DONE), S = 58 * k; box(c, 0, 0, W, H, P.tile); for (let r = 0, y = base - S; y > -S; r++, y -= S) for (let x = ((W / 2) % S) - S + (r % 2 ? S / 2 : 0) - S; x < W; x += S) box(c, x + 1.5, y + 1.5, S - 3, S - 3, (Math.round(x / S) + r) % 3 ? P.tile : P.tile2, 3);
      for (const s of [-1, 1]) { const x0 = W / 2 + s * 520 * k; if (W < 900) continue; const a = s < 0 ? 0 : x0, z = s < 0 ? x0 : W; box(c, a, base - 176 * k, z - a, 9 * k, P.shelf, 2); for (let x = a + 34 * k, i = 0; x < z - 50 * k; x += 78 * k, i++) { const jh = (42 + hash(i, s + 5) * 30) * k; box(c, x, base - 176 * k - jh, 50 * k, jh, P.jar[(i + (s > 0 ? 2 : 0)) % 4], 5); box(c, x + 6 * k, base - 176 * k - jh - 9 * k, 38 * k, 10 * k, P.shelf, 3); } }
      box(c, 0, base, W, H - base, P.top); box(c, W / 2 - (W < 600 ? 176 : 440 * k), base - 24 * k, W < 600 ? 352 : 880 * k, 26 * k, P.hob, 6 * k);
      const a = pan(c, 'A', W / 2 - gap - 22 * k, at), b = pan(c, 'B', W / 2 + gap - 40 * k, at); for (let i = 0; i < 9; i++) if (at > 2 + i * 0.5) { const s = i % 2 ? 1 : -1, x = W / 2 + s * (W < 600 ? 172 : (380 + hash(i, 7) * 330) * k), q = clamp((at - 2 - i * 0.5) / 0.6); puff(c, x, base + (16 + hash(i, 9) * 22) * k - (1 - q) * 150 * k, 11 * k, 1); }
      bar.style.setProperty('--at', `${(at < POUR ? (at / POUR) * 58 : 58 + ((at - POUR) / (DONE - POUR)) * 42).toFixed(1)}%`);
      if (now >= DONE) { if (taken) taken = false; set(key, 'Pour again'); key.setAttribute('aria-pressed', 'false'); speak(SAY.done); } else { set(key, taken ? 'Put them back' : 'Take them off now'); speak(taken ? early(a, b) : at < POUR ? SAY.pour : SAY.last); }
      [[W / 2 - gap - 22 * k, a], [W / 2 + gap - 40 * k, b]].forEach(([x, v]) => words(c, `${v} popped`, x, base + Math.max(30 * k, 25), Math.max(17, 21 * k), P.count));
    },
  };
  return run(scene);
}
