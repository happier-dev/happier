// The letter board over a bakery says FREE BREAD. It should say FRESH BREAD. Every goose in the county can read, and they come running from
// both edges of the screen until somebody changes two letters. Take the change back, and here they are again. One of them brought money.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, isDark, run, set } from '../scene.js';
import { box, line, oval, shape } from './paint.js';

const WORDS = { free: 'FREE  BREAD', fresh: 'FRESH BREAD' }, PRESS = { free: 'Fix the word', fresh: 'Take it back' };
const SAYS = { free: '<b>One wrong word,</b> live on a Friday evening.', fresh: '<b>Fixed on the live page.</b> The next visitor reads the right word.', back: '<b>Taken back.</b> The page says what it said before.' };
const FIX = 3, AGAIN = 13.5, FOOT = 26, SHOP = 176;

export const html = `<div class="gz" data-s="free"><div class="gz__s"><canvas aria-hidden="true"></canvas><div class="gz__b"><p>Rye &amp; Co.</p><div role="img" aria-label="Free bread">${[...WORDS.free].map((l) => `<i><b>${l.trim()}</b></i>`).join('')}<u></u></div></div></div>
  <div class="gz__f"><button type="button" class="go">${PRESS.free}</button><p class="ed-reserve"><span aria-live="polite">${SAYS.free}</span>${reserveHTML(Object.values(SAYS))}</p></div></div>`;

/** One goose, feet at (x, y). `rush` stretches the neck and lifts the wings, `step` moves the legs. */
function goose(c, x, y, s, dir, P, { rush = 0, step = 0, flap = 0, bag = false, nod = 0 }) {
  c.save(); c.translate(x, y); c.scale(dir * s, s); const up = Math.abs(Math.sin(step)) * 3 * (0.4 + rush); c.rotate(rush * 0.05);
  for (const [k, hip] of [[1, -3], [-1, 5]]) { const f = Math.sin(step) * 9 * k; line(c, [[hip, -14 - up], [hip + f * 0.5, -6], [hip + f, -1 - Math.max(0, Math.cos(step) * k) * 5]], P.foot, 2.6); line(c, [[hip + f, -1], [hip + f + 6, -1]], P.foot, 3); }
  c.translate(0, -up);
  if (rush) { c.save(); c.translate(-2, -30); c.rotate(-0.5 - flap * 0.8 * rush); oval(c, -12, -6, 17, 6.5, P.shade); c.restore(); }
  c.fillStyle = P.body; c.beginPath(); c.moveTo(-33, -31); c.quadraticCurveTo(-20, -33, -10, -35); c.quadraticCurveTo(10, -40, 19, -27); c.quadraticCurveTo(20, -13, 2, -12); c.quadraticCurveTo(-20, -12, -33, -31); c.fill();
  const hx = 21 + rush * 22 + nod * 6, hy = -62 + rush * 20 + nod * 26; c.strokeStyle = P.body; c.lineCap = 'round'; c.lineWidth = 9; c.beginPath(); c.moveTo(13, -27); c.bezierCurveTo(24, -34, 12 + rush * 14, hy + 12, hx, hy); c.stroke();
  oval(c, hx + 1, hy, 7.4, 6, P.body, 0.15); shape(c, [[hx + 6, hy - 4], [hx + 17, hy + 1.5 + (rush && flap > 0 ? -2 : 0)], [hx + 6, hy + 2]], P.beak); if (rush && flap > 0) shape(c, [[hx + 6, hy + 2], [hx + 14, hy + 6], [hx + 5, hy + 4.4]], P.beak); oval(c, hx + 3, hy - 1.4, 1.4, 1.4, P.eye);
  c.save(); c.translate(-3, -28); c.rotate(-rush * (0.35 + flap * 0.9)); c.fillStyle = P.wing; c.beginPath(); c.moveTo(12, -4); c.quadraticCurveTo(-6, -13, -24, -3); c.quadraticCurveTo(-8, 11, 9, 7); c.closePath(); c.fill(); c.restore();
  if (bag) { line(c, [[9, -42], [13, -27], [19, -40]], '#7f2436', 1.8); box(c, 5, -28, 17, 13, '#c43d54', 3); box(c, 12, -29, 3, 4, '#f3c65a', 1); }
  c.restore();
}

export function mount(host) {
  const el = host.querySelector('.gz'), canvas = el.querySelector('canvas'), board = el.querySelector('.gz__b div'), slots = [...board.querySelectorAll('i')], key = el.querySelector('button'), says = el.querySelector('.gz__f p span');
  let W, H, k, base, mid, P, flock = [], word = 'free', since = 0, now = 0, held = false, first = true;
  const gone = (g) => mid + g.side * (W / 2 + 60 * k + g.i * 30 * k), near = (g) => mid + g.side * (30 + g.i * 27 + hash(g.n, 4) * 12) * k;
  function go(next, taken = false) {
    word = next; since = now; el.dataset.s = next; board.setAttribute('aria-label', next === 'free' ? 'Free bread' : 'Fresh bread'); set(key, PRESS[next]); says.innerHTML = SAYS[taken ? 'back' : next];
    [...WORDS[next]].forEach((l, i) => { const slot = slots[i], old = slot.lastElementChild; if (old.textContent === l.trim()) return; slot.querySelectorAll('s').forEach((s) => s.remove()); if (!STILL && old.textContent) { const s = document.createElement('s'); s.textContent = old.textContent; s.onanimationend = () => s.remove(); slot.prepend(s); } const b = document.createElement('b'); b.textContent = l.trim(); if (!STILL) b.className = 'is-in'; old.replaceWith(b); });
  }
  function shop(c, t) {
    const w = 600 * k, x = mid - w / 2, top = base - SHOP * k, lamp = isDark();
    box(c, x - 10 * k, top - 10 * k, w + 20 * k, 12 * k, P.trim, 2); box(c, x, top, w, SHOP * k, P.wood); box(c, x, base - 34 * k, w, 34 * k, P.plinth);
    for (const [wx, n] of [[x + 20 * k, 0], [mid + 72 * k, 1]]) {
      const ww = 208 * k, wy = top + 52 * k; box(c, wx, wy, ww, 86 * k, P.pane, 3); box(c, wx, wy + 60 * k, ww, 5 * k, P.trim);
      for (let i = 0; i < 5; i++) { const lx = wx + (24 + i * 40) * k, ly = wy + 55 * k; if ((i + n) % 2) { oval(c, lx, ly - 3 * k, 15 * k, 9 * k, '#c9772f'); line(c, [[lx - 7 * k, ly - 8 * k], [lx - 4 * k, ly]], '#f4dcb4', 2 * k); line(c, [[lx + 1 * k, ly - 9 * k], [lx + 4 * k, ly - 1 * k]], '#f4dcb4', 2 * k); } else { box(c, lx - 5 * k, ly - 34 * k, 9 * k, 40 * k, '#dd9545', 4 * k); box(c, lx + 5 * k, ly - 28 * k, 8 * k, 34 * k, '#c9772f', 4 * k); } }
    }
    // The door, and the baker who sees them coming.
    box(c, mid - 46 * k, top + 48 * k, 92 * k, 128 * k, P.trim, 3); box(c, mid - 38 * k, top + 56 * k, 76 * k, 120 * k, lamp ? '#ffcf83' : '#f6d9a3');
    const fear = word === 'free' ? 1 : 0, shake = STILL ? 0 : Math.sin(t * 22) * 0.9 * fear * k, bx = mid + shake, by = base - 92 * k;
    box(c, bx - 21 * k, by + 13 * k, 42 * k, 80 * k, '#fdfaf3', 12 * k); if (fear) { line(c, [[bx - 19 * k, by + 24 * k], [bx - 29 * k, by + 2 * k], [bx - 14 * k, by - 7 * k]], '#e9e2d3', 8 * k); line(c, [[bx + 19 * k, by + 24 * k], [bx + 29 * k, by + 2 * k], [bx + 14 * k, by - 7 * k]], '#e9e2d3', 8 * k); } else { line(c, [[bx - 19 * k, by + 24 * k], [bx - 24 * k, by + 46 * k]], '#e9e2d3', 8 * k); const a = STILL ? 0 : Math.sin(t * 5) * 6 * k; line(c, [[bx + 19 * k, by + 24 * k], [bx + 31 * k, by + 12 * k], [bx + 30 * k + a, by - 8 * k]], '#e9e2d3', 8 * k); }
    oval(c, bx, by, 14 * k, 15 * k, '#eab98d'); box(c, bx - 14 * k, by - 24 * k, 28 * k, 12 * k, '#fdfaf3', 2 * k); oval(c, bx - 7 * k, by - 26 * k, 9 * k, 8 * k, '#fdfaf3'); oval(c, bx + 7 * k, by - 26 * k, 9 * k, 8 * k, '#fdfaf3'); oval(c, bx, by - 29 * k, 9 * k, 8 * k, '#fdfaf3');
    oval(c, bx - 5 * k, by - 1 * k, 1.8 * k, (fear ? 2.6 : 1.8) * k, '#33221a'); oval(c, bx + 5 * k, by - 1 * k, 1.8 * k, (fear ? 2.6 : 1.8) * k, '#33221a'); if (fear) oval(c, bx, by + 7 * k, 3.4 * k, 4.2 * k, '#7a2f22'); else line(c, [[bx - 4 * k, by + 6 * k], [bx, by + 8 * k], [bx + 4 * k, by + 6 * k]], '#7a2f22', 1.8 * k);
    for (let i = 0; i < 20; i++) { c.fillStyle = i % 2 ? P.cream : P.red; c.beginPath(); c.roundRect(x - 8 * k + (i * (w + 16 * k)) / 20, top + 6 * k, (w + 16 * k) / 20 + 0.6, 34 * k, [0, 0, 12 * k, 12 * k]); c.fill(); }
  }
  const scene = {
    el, canvas, still: 0, threshold: 0.15,
    layout(w, h, phone) {
      W = w; H = h; k = phone ? Math.min(0.62, W / 620) : clamp(W / 1440, 0.86, 1.02); base = H - FOOT; mid = W / 2; el.style.setProperty('--k', k);
      P = isDark() ? { wood: '#2f5d62', plinth: '#254a4e', trim: '#1b3639', pane: '#ffd793', red: '#c8553d', cream: '#f5e6cf', far: '#141a17', near: '#1a221d', road: '#26241f', body: '#efeae0', wing: '#cfc8ba', shade: '#b9b2a4', beak: '#f08c2e', foot: '#e07a22', eye: '#1c1713' }
        : { wood: '#3b7a80', plinth: '#2f666b', trim: '#24494d', pane: '#ffe6b5', red: '#d2573c', cream: '#fff3df', far: '#dbe8da', near: '#bdd3ba', road: '#d9d4c9', body: '#ffffff', wing: '#d9dfe2', shade: '#c3ccd1', beak: '#ee8420', foot: '#d9701a', eye: '#1c1713' };
      const n = phone ? 6 : Math.round(clamp(W / 108, 9, 17)); if (first || flock.length !== n * 2) { flock = Array.from({ length: n * 2 }, (_, j) => { const side = j % 2 ? 1 : -1, i = j >> 1; return { n: j, i, side, bag: j === 1, pace: 0.85 + hash(j, 2) * 0.35, deep: hash(j, 5) }; }); flock.forEach((g) => { g.x = STILL ? near(g) : mid + g.side * (W * 0.36 + g.i * 46 * k + hash(g.n, 7) * 30); }); first = false; } else if (STILL) flock.forEach((g) => { g.x = near(g); });
    },
    frame(c, t, dt) {
      now = t; if (!STILL && !held) { if (word === 'free' && t - since > FIX) go('fresh'); else if (word === 'fresh' && t - since > AGAIN - FIX) go('free', true); }
      const hill = (fill, y, a, b) => { c.fillStyle = fill; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 24; x += 24) c.lineTo(x, y - Math.sin(x * a + b) * 22 * k - Math.sin(x * a * 2.7) * 8 * k); c.lineTo(W, H); c.fill(); };
      hill(P.far, base - 82 * k, 0.0034, 1); hill(P.near, base - 44 * k, 0.0052, 3); box(c, 0, base - 12 * k, W, H, P.road); shop(c, t);
      for (const g of [...flock].sort((a, b) => a.deep - b.deep)) {
        const wait = word === 'fresh' && t - since < 0.25 + hash(g.n, 9) * 1.1, stays = g.bag && word === 'fresh', aim = word === 'free' || stays ? near(g) : gone(g), gap = aim - g.x, rush = word === 'free'; let moves = false, dir = Math.sign(mid - g.x) || 1;
        if (STILL) { if (word === 'fresh' && !stays) continue; } else if (!wait && Math.abs(gap) > 2) { moves = true; dir = Math.sign(gap); g.x += dir * Math.min(Math.abs(gap), (rush ? 330 : 92) * g.pace * k * dt); }
        if (g.x < -70 || g.x > W + 70) continue; const step = moves ? t * (rush ? 19 : 8) * g.pace + g.n : 0, peck = rush && !moves && !STILL ? Math.max(0, Math.sin(t * 5 * g.pace + g.n * 2)) : 0;
        goose(c, g.x, base + (g.deep - 0.35) * 24 * k, k * (0.92 + g.deep * 0.16), dir, P, { rush: rush ? (moves ? 1 : 0.45) : 0, step, flap: rush ? Math.sin(t * (moves ? 24 : 13) + g.n) : 0, bag: g.bag, nod: rush ? 0 : wait ? -0.2 : peck });
      }
    },
  };
  // The board itself can be pressed, too; the button below says it for everybody.
  el.querySelector('.gz__b').onclick = () => key.click();
  key.onclick = () => { held = true; go(word === 'free' ? 'fresh' : 'free', word === 'fresh'); scene.redraw(); };
  return run(scene);
}
