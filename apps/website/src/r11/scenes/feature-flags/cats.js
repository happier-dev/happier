// A cat flap, and the wall it is in cut open: garden on one side, kitchen on the other. Point at the flap and a counter is clipped onto it.
// It counts whoever comes through from then on; the ones before it went in uncounted. You have one cat.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, isDark, run, set } from '../scene.js';
import { box, line, oval, shape } from './paint.js';

const FURS = [['#d98a45', '#b9692a'], ['#3a3a42', '#26262c'], ['#efe9de', '#cfc6b6'], ['#8c8f96', '#6c6f77'], ['#a7734a', '#7d5230'], ['#f1cf94', '#d8ab63'], ['#5b4a44', '#40332e']];
const SAYS = { off: '<b>Nobody knows how many come in.</b> Point at the flap.', on: (n) => (n ? `<b>${n} through the flap</b> since you pointed at it.` : '<b>It counts from now on.</b> Whoever came before isn’t in it.'), many: (n) => `<b>${n} through the flap</b> since you pointed at it. You have one cat.` };
const EVERY = 1.35, START = 2.2;

export const html = `<div class="cf"><canvas aria-hidden="true"></canvas><button type="button" class="cf__b" aria-pressed="true" aria-label="Count who comes through the flap"><i></i></button><p class="cf__n" data-on><b>7</b></p>
  <p class="cf__f ed-reserve"><span aria-live="off">${SAYS.many(7)}</span>${reserveHTML([SAYS.off, SAYS.on(0), SAYS.many(44)])}</p></div>`;

function cat(c, x, y, s, [fur, dark], t, i, walking, eat = 0) {
  const st = walking ? t * 9 + i : 0, bob = walking ? Math.abs(Math.sin(st)) * 1.6 : 0; c.save(); c.translate(x, y - bob * s); c.scale(s, s);
  for (const [a, f, q] of [[-20, 1, dark], [13, -1, dark], [-15, -1, fur], [18, 1, fur]]) line(c, [[a, -18], [a + Math.sin(st) * 7 * f, -2 + bob]], q, 6);
  const w = Math.sin(t * 2.3 + i) * 5; c.strokeStyle = fur; c.lineWidth = 6; c.lineCap = 'round'; c.beginPath(); c.moveTo(-24, -27); c.bezierCurveTo(-42, -30, -34, -54, -44 + w, -60); c.stroke();
  oval(c, -2, -25, 28, 13, fur); for (const a of [-14, -4, 6]) line(c, [[a, -36], [a + 2, -28]], dark, 3); c.translate(27, -36 + eat * 24); c.rotate(eat * 0.5); shape(c, [[-10, -7], [-9, -21], [0, -11]], fur); shape(c, [[2, -11], [10, -21], [11, -6]], fur); oval(c, 0, 0, 13, 11.5, fur); oval(c, 7, 4, 6, 4.4, '#fff'); oval(c, 3, -2, 1.9, 2.3, '#1b1713'); oval(c, 10.4, -1.8, 1.7, 2.2, '#1b1713'); oval(c, 10, 2.4, 1.7, 1.3, '#d9707a'); c.restore();
}

export function mount(host) {
  const el = host.querySelector('.cf'), canvas = el.querySelector('canvas'), key = el.querySelector('.cf__b'), badge = el.querySelector('.cf__n'), number = badge.querySelector('b'), says = el.querySelector('.cf__f span');
  let W, H, k, base, wall, P, cats = [], born = 0, next = 0, count = STILL ? 7 : 0, on = STILL, held = false, now = 0, swing = 0, since = 0, said = '';
  const tell = () => { const text = !on ? SAYS.off : count > 2 ? SAYS.many(count) : SAYS.on(count); if (text !== said) { said = text; says.innerHTML = text; } set(number, String(count)); badge.toggleAttribute('data-on', on); key.setAttribute('aria-pressed', String(on)); };
  const flip = (v) => { on = v; count = STILL && v ? 7 : 0; since = now; tell(); };
  const scene = {
    el, canvas, still: 0, threshold: 0.25,
    layout(w, h, phone) {
      W = w; H = h; k = phone ? 0.72 : clamp(W / 1440, 0.86, 1.1); base = H - 34 * k; wall = Math.round(W * 0.5); el.style.setProperty('--fx', `${wall}px`); el.style.setProperty('--fy', `${base - 34 * k}px`); el.style.setProperty('--k', k);
      P = isDark() ? { sky: '#152b33', bush: '#1f4038', bush2: '#295246', grass: '#2f5b45', room: '#5b3b22', floor: '#7a5232', tile: '#67452a', brick: '#8d5340', brick2: '#7b4636', cap: '#e8dcc8', moon: '#f4e6bd', cup: '#40685f', cup2: '#345850' } : { sky: '#bfe0e6', bush: '#8fc0a2', bush2: '#76ab8b', grass: '#5f9a76', room: '#fbe0ae', floor: '#d59d63', tile: '#f5d294', brick: '#c9745a', brick2: '#b8634a', cap: '#fff7ea', moon: '#fff6d8', cup: '#6da89a', cup2: '#5b9486' };
      if (!cats.length) for (let i = 0; i < (STILL ? 9 : 4); i++) cats.push({ i: born++, x: STILL ? W * (0.05 + i * 0.112) : wall - (60 + i * 150) * k, y: 0, done: false, eat: 0 });
    },
    frame(c, t, dt) {
      now = t; if (!STILL && !held) { if (!on && t - since > START) flip(true); else if (on && t - since > 17) flip(false); }
      box(c, 0, 0, wall, H, P.sky); oval(c, W * 0.13, H * 0.24, 25 * k, 25 * k, P.moon); for (let i = 0; i < 14; i++) { const x = (i + 0.4) * (wall / 13); if (x > wall - 20) break; oval(c, x, base - 20 * k, (54 + hash(i, 1) * 36) * k, (62 + hash(i, 2) * 74) * k, i % 2 ? P.bush : P.bush2); } box(c, 0, base - 22 * k, wall, H, P.grass);
      box(c, wall, 0, W - wall, H, P.room); for (let x = wall; x < W; x += 58 * k) for (let j = 0; j < 4; j++) if ((Math.round((x - wall) / (58 * k)) + j) % 2) box(c, x, base - (238 - j * 52) * k, 58 * k, 52 * k, P.tile); box(c, wall, base - 22 * k, W - wall, H, P.floor);
      // The kitchen: a cupboard, a shelf, and four bowls for one cat's dinner.
      const cx = wall + 240 * k; if (W > 760) { box(c, cx, base - 178 * k, W - cx, 11 * k, P.cap); for (let i = 0; i < 9; i++) { const x = cx + i * 124 * k; if (x > W) break; box(c, x, base - 167 * k, 120 * k, 100 * k, i % 2 ? P.cup : P.cup2, 3); oval(c, x + 104 * k, base - 118 * k, 4 * k, 4 * k, P.cap); } }
      cats = cats.filter((q) => q.x < W + 80 * k); if (!STILL && t > next) { next = t + EVERY * (0.7 + hash(born, 6) * 0.7); const tail = Math.min(-50 * k, ...cats.map((q) => q.x - 78 * k)); if (cats.length < 16) cats.push({ i: born++, x: Math.max(tail, -260 * k), done: false, eat: 0 }); }
      const bowls = [0.62, 0.74, 0.86, 0.96].map((b) => W * b); bowls.forEach((x) => { shape(c, [[x - 17 * k, base - 9 * k], [x + 17 * k, base - 9 * k], [x + 12 * k, base + 2 * k], [x - 12 * k, base + 2 * k]], '#d2573c'); oval(c, x, base - 9 * k, 17 * k, 4 * k, '#7a4b28'); });
      let push = 0; for (const q of cats) {
        let v = 88 * k; const stop = bowls[q.i % 4] - 46 * k; if (q.x > stop && q.eat < 3.4) { q.eat += dt; v = 0; } if (!STILL) q.x += v * dt; if (!STILL && !q.done && q.x > wall + 6 * k) { q.done = true; if (on) { count++; tell(); badge.animate([{ transform: 'translate(-50%, 0) scale(1.22)' }, { transform: 'translate(-50%, 0) scale(1)' }], { duration: 260 }); } } push = Math.max(push, 1 - Math.abs(q.x + 18 * k - wall) / (46 * k));
        cat(c, q.x, base + (hash(q.i, 3) - 0.3) * 9 * k, k * (0.86 + hash(q.i, 4) * 0.2), FURS[q.i % 7], STILL ? 0 : t, q.i, v > 0 && !STILL, v ? 0 : clamp(q.eat * 3) * clamp((3.4 - q.eat) * 3));
      }
      // The wall, cut open, in front of whoever is just coming through; the flap swings with them.
      swing += (clamp(push) - swing) * Math.min(1, dt * 14); const half = 17 * k, hole = 66 * k; box(c, wall - half, 0, half * 2, base - hole, P.brick); for (let y = 0, j = 0; y < base - hole; y += 21 * k, j++) { box(c, wall - half, y, half * 2, 2 * k, P.brick2); box(c, wall + (j % 2 ? -6 : 7) * k, y, 2 * k, Math.min(21 * k, base - hole - y), P.brick2); } box(c, wall - half - 5 * k, base - hole - 9 * k, half * 2 + 10 * k, 11 * k, P.cap, 2); box(c, wall - half - 5 * k, base + 1 * k, half * 2 + 10 * k, 7 * k, P.cap, 2);
      c.save(); c.translate(wall, base - hole + 2 * k); c.rotate(-swing * 1.15); box(c, -2.6 * k, 0, 5.2 * k, hole - 4 * k, 'rgba(255,255,255,.72)', 2); c.restore();
    },
  };
  key.onclick = () => { held = true; flip(!on); scene.redraw(); }; tell(); return run(scene);
}
