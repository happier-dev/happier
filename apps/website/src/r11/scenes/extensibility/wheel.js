// The stunt where a car drives on while somebody outside changes its wheel. Save a file, and the new wheel is on before the car notices.
// Save a mistake, and the new wheel turns out to be square: it goes into the ditch, and the old one stays on.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, run } from '../scene.js';
import { bar, box, disc, faces, line, oval, poly, prompt, robot, tell } from '../cli-sdk/parts.js';

const GOOD = [['Save note', '#f4c84f'], ['Keep this note', '#e5794e'], ['Remember it', '#5fc78a']], BAD = 'Save note, ...';
const SAY = { roll: '<b>Your plugin runs.</b> Change a file whenever you like.', good: '<b>Active.</b> The new version is on your daemon, and nothing had to stop.', bad: '<b>That one doesn’t build.</b> The last good version stays on.' };
const PHASE = { good: ['observing', 'compiling', 'validating', 'active'], bad: ['observing', 'compiling', 'retained_incumbent'] };
const title = (text, bad) => `title: <span class="cs-s">'${text}${bad ? '' : "'"}</span>${bad ? '' : ','}`;
export const html = `<div class="xs xs-car"><canvas aria-hidden="true"></canvas>
  <div class="xs-car__t"><div class="xs-term">${bar('src/index.ts')}<pre><span class="cs-s">'save-note'</span>: {
  <span data-line>${title(GOOD[0][0])}</span></pre></div><div class="xs-term">${bar('zsh — ~/my-plugin')}<pre>${prompt('')}<span class="cs-k">happier</span> plugins dev
<span data-phase><b class="xs-ok">●</b> active</span></pre></div></div>
  <p class="xs-say ed-reserve"><span aria-live="polite">${SAY.roll}</span>${reserveHTML(Object.values(SAY))}</p>
  <div class="xs-row"><button type="button" class="xs-go">Save a change</button><button type="button" class="xs-go xs-go--2">Save a mistake</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.xs-car'), canvas = el.querySelector('canvas'), row = el.querySelector('[data-line]'), phase = el.querySelector('[data-phase]'), text = el.querySelector('.xs-say span'), [save, slip] = el.querySelectorAll('.xs-go');
  let W, H, k, small, road, art, car, job = 'good', since = STILL ? 9 : 0.2, now = 0, next = 1, extra = 0, way = 0, runs = 0, junk = null, asked = '';
  const start = (kind, mine) => { if (since < 1.9 && mine && !STILL) { asked = kind; return; } asked = ''; job = kind; next = (now + 1) % 3; since = STILL ? 9 : 0; junk = null; extra = mine ? 3 : 0; row.innerHTML = title(kind === 'bad' ? BAD : GOOD[next][0], kind === 'bad'); if (STILL) { if (kind === 'good') now = next; tell(text, SAY[kind]); state(9); } };
  const state = (s) => { const list = PHASE[job], i = Math.min(list.length - 1, s < 0.35 ? 0 : s < 1.25 ? 1 : s < 1.6 ? 2 : 3), word = list[i], hue = word === 'active' ? 'xs-ok' : word === 'retained_incumbent' ? 'xs-no' : 'xs-mid'; tell(phase, `<b class="${hue}">●</b> ${word}`); };
  save.onclick = () => { start('good', true); scene.redraw(); }; slip.onclick = () => { start('bad', true); scene.redraw(); };

  function wheel(c, x, y, r, spin, hue, square) { c.save(); c.translate(x, y); c.rotate(spin); if (square) { box(c, -r * 0.92, -r * 0.92, r * 1.84, r * 1.84, '#23242e', r * 0.16); box(c, -r * 0.5, -r * 0.5, r, r, hue, r * 0.1); } else { disc(c, 0, 0, r, '#23242e'); disc(c, 0, 0, r * 0.62, hue); for (let i = 0; i < 5; i++) { const a = (i * TAU) / 5; line(c, [[0, 0], [Math.cos(a) * r * 0.5, Math.sin(a) * r * 0.5]], 'rgba(40,20,10,.55)', r * 0.13); } } disc(c, 0, 0, r * 0.16, '#fff6e4'); c.restore(); }
  const scene = {
    el, canvas, still: 1, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = small ? 0.62 : clamp(W / 1220, 0.84, 1.28); road = H - (small ? 34 : 46) * k; art = await faces(['claude', 'codex', 'opencode'], 64 * dpr); car = { x: W / 2 + (small ? -30 : -60 * k) }; },
    frame(c, t, dt) {
      const before = since; since += dt; way += dt * 520 * k;
      const fit = 1.25, end = 1.75; if (!STILL) { state(since); if (before < fit && since >= fit) { if (job === 'good') now = next; else junk = { x: 0, y: 0, vx: -300, vy: -260, a: 0 }; } if (before < end && since >= end) { tell(text, SAY[job]); runs += 1; } if (asked && since > 1.9) start(asked, true); else if (since > 4 + extra) start(runs % 3 === 2 ? 'bad' : 'good', false); }
      const dark = isDark(), roll = (v, speed) => (((v - way * speed) % (W + 400)) + W + 400) % (W + 400) - 200;
      // Clouds, hills, trees and the road go by.
      for (let i = 0; i < 5; i++) { const x = roll(i * 420 + 90, 0.05), y = 34 + hash(i, 2) * 70; c.fillStyle = dark ? 'rgba(255,255,255,.13)' : '#fff'; for (const [dx, r] of [[-30, 17], [0, 26], [32, 19]]) { c.beginPath(); c.arc(x + dx * k, y - r * 0.3 * k, r * k, 0, TAU); c.fill(); } box(c, x - 48 * k, y - 6 * k, 98 * k, 16 * k, dark ? 'rgba(255,255,255,.13)' : '#fff', 8 * k); }
      c.fillStyle = dark ? '#2f6457' : '#8ecb8b'; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 16; x += 16) { const u = x + way * 0.16; c.lineTo(x, road - (74 + Math.sin(u / 170) * 28 + Math.sin(u / 71) * 9) * k); } c.lineTo(W + 16, H); c.fill();
      for (let i = 0; i < 9; i++) { const x = roll(i * 233 + hash(i, 4) * 90, 0.5), s = (0.8 + hash(i, 5) * 0.5) * k; box(c, x - 5 * s, road - 62 * s, 10 * s, 50 * s, '#7a4f33'); disc(c, x, road - 84 * s, 32 * s, dark ? '#38785f' : '#5faf72'); disc(c, x + 20 * s, road - 66 * s, 21 * s, dark ? '#38785f' : '#5faf72'); }
      box(c, 0, road - 14 * k, W, H - road + 14 * k, '#4a4f63'); box(c, 0, road - 14 * k, W, 5 * k, '#7a8098'); for (let x = -((way) % (120 * k)); x < W; x += 120 * k) box(c, x, road + 20 * k, 62 * k, 6 * k, '#e9e4d6', 2);
      // The car stands on its back wheel while the front one is off.
      const off = since < 0.3 ? ease(since / 0.3) : since < fit + 0.12 ? 1 : 1 - ease((since - fit - 0.12) / 0.3), bump = Math.abs(Math.sin(way / 46)) * 2 * k, tilt = -0.2 * off, r = 34 * k, bx = car.x - 92 * k, by = road - r - bump, spin = way / r;
      const at = (dx, dy) => [bx + (dx * Math.cos(tilt) - dy * Math.sin(tilt)) * k, by + (dx * Math.sin(tilt) + dy * Math.cos(tilt)) * k];
      oval(c, bx + 90 * k, road + 2 * k, 170 * k, 9 * k, 'rgba(0,0,0,.25)'); const [ex, ey] = at(-86, -8); for (let i = 0; i < 4; i++) { const q = (t * 2.2 + i / 4) % 1; c.globalAlpha = (1 - q) * 0.6; disc(c, ex - q * 74 * k, ey - q * 12 * k, (6 + q * 13) * k, '#fff'); c.globalAlpha = 1; }
      const seat = at(66, -34); robot(c, 'claude', seat[0], seat[1] + 12 * k, 96 * k, art, { turn: tilt, eyes: since > 0.3 && since < 1.6 ? 'open' : '' });
      c.save(); c.translate(bx, by); c.rotate(tilt); c.scale(k, k); c.fillStyle = '#d9402f'; c.beginPath(); c.moveTo(-90, 6); c.lineTo(-88, -34); c.quadraticCurveTo(-84, -48, -60, -48); c.lineTo(8, -46); c.lineTo(28, -30); c.lineTo(110, -30); c.lineTo(126, -40); c.lineTo(226, -30); c.quadraticCurveTo(252, -24, 252, 6); c.closePath(); c.fill(); poly(c, [[104, -30], [130, -76], [138, -74], [122, -30]], '#bfe3ee'); box(c, -90, -6, 342, 12, '#b2301f', 5); disc(c, 238, -16, 9, '#ffe9ae'); c.fillStyle = '#fff3dc'; c.font = '700 24px Inter, sans-serif'; c.textAlign = 'center'; c.fillText('0.1.0', 94, -4); for (const wx of [0, 190]) { c.fillStyle = '#5f1a10'; c.beginPath(); c.arc(wx, 4, 41, Math.PI, 0); c.fill(); } c.restore();
      wheel(c, bx, by, r, spin, GOOD[now][1]); const hub = at(190, 0), gone = off > 0.6 && since > 0.3 && since < fit; if (!gone && !(job === 'bad' && since > 0.3 && since < fit)) wheel(c, hub[0], hub[1] + 0, r, since < fit ? spin : spin, GOOD[now][1]);
      // The mechanic rolls beside it on a board, the old wheel in one hand, the new one in the other.
      const bring = since < 0.3 ? 0 : since < fit ? ease((since - 0.3) / 0.75) : 1, mx = bx + 292 * k, my = road + 14 * k, bad = job === 'bad', old = [mx + 62 * k, my - 96 * k], fresh = [lerp(mx + 78 * k, hub[0], bring), lerp(my - 34 * k, hub[1], bring) - Math.sin(bring * Math.PI) * 26 * k], busy = since < fit + 0.1;
      box(c, mx - 46 * k, my - 9 * k, 104 * k, 8 * k, '#f4b942', 4 * k); for (const d of [-30, 42]) disc(c, mx + d * k, my + 2 * k, 7 * k, '#23242e');
      const hands = busy && since > 0.05 ? [[fresh[0] + 6 * k, fresh[1] + 12 * k], bad && since > 0.3 ? [mx + 44 * k, my - 60 * k] : since > 0.3 ? old : [mx + 44 * k, my - 58 * k]] : [[mx - 20 * k, my - 34 * k], [mx + 36 * k, my - 92 * k]];
      if (since < fit && since > 0.05 && !(bad && bring === 0 && since < 0.1)) wheel(c, fresh[0], fresh[1], r * 0.98, bad ? 0.2 + bring * 0.4 : spin * 0.2, bad ? '#8a8fa3' : GOOD[next][1], bad); if (!bad && since > 0.3 && since < fit + 0.4) { c.globalAlpha = 1 - clamp((since - fit) / 0.4); wheel(c, old[0], old[1] - 22 * k, r * 0.86, spin * 0.1, GOOD[now === next ? (next + 2) % 3 : now][1]); c.globalAlpha = 1; }
      if (bad && since > 0.3 && since < fit) wheel(c, hub[0], hub[1], r, spin, GOOD[now][1]);
      robot(c, 'codex', mx, my - 8 * k, 100 * k, art, { arms: hands, eyes: since > fit && since < 2.6 ? (bad ? 'shut' : 'glad') : '' });
      if (junk) { junk.vy += 900 * dt; junk.x += (junk.vx - 140) * dt * k; junk.y += junk.vy * dt * k; junk.a -= dt * 7; if (hub[1] + junk.y > road - 10) { junk.y = road - 10 - hub[1]; junk.vy *= -0.55; } wheel(c, hub[0] + junk.x, hub[1] + junk.y, r * 0.98, junk.a, '#8a8fa3', true); }
      if (since > fit && since < fit + 0.4 && !STILL) for (let i = 0; i < 8; i++) { const a = (i * TAU) / 8, q = (since - fit) / 0.4; line(c, [[hub[0] + Math.cos(a) * (38 + q * 18) * k, hub[1] + Math.sin(a) * (38 + q * 18) * k], [hub[0] + Math.cos(a) * (46 + q * 34) * k, hub[1] + Math.sin(a) * (46 + q * 34) * k]], bad ? '#ff6a52' : '#ffe08a', 4 * k); }
    },
  };
  return run(scene);
}
