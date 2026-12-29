// "All done!" says the child, and holds the cupboard shut. Somebody else looks inside, everything falls out, and it goes back to tidying
// until all three lines on the note are true. The note is the goal: what has to be true. The one who looks isn't the one who tidied.
import { head } from '../../scenes/markup.js';
import { STILL, TAU, clamp, ease, hash, isDark, lerp, run, set } from '../../scenes/scene.js';
import { box, cross, disc, line, logos, oval, poly, robot, tick, words } from '../../scenes/software-factory/parts.js';

const DOER = { calm: 'All done!', fall: 'Nearly done.', tidy: 'One moment…', done: 'Now it is.' }, LOOKER = { calm: 'And in there?', fall: 'Not yet.', tidy: 'Not yet.', done: 'Done!' };
export const html = ({ id, more }) => `<canvas class="sc__c" aria-hidden="true"></canvas>${head({ id, more, h2: 'It’s done when it’s&nbsp;true.', p: 'Say what done means. Somebody else looks, and what isn’t true goes back.' })}
  <p class="gl__b gl__b--doer">${DOER.calm}</p><p class="gl__b gl__b--looker">${LOOKER.calm}</p><button type="button" class="gl__go">Look in the cupboard</button>`;

/** What was in there, each drawn in a square from -50 to 50. */
const R = '#e0523f', B = '#3f7fd0', Y = '#f4b942', G = '#3f9b74', K = '#2b2a3a', P = '#fffaf0', O = '#c98a4b';
const carton = (text) => (c) => { box(c, -50, -34, 100, 74, O, 4); box(c, -50, -34, 100, 16, '#dda566', 4); box(c, -9, -34, 18, 26, '#efcf9f'); words(c, text, 0, 17, text.length > 9 ? 14 : text.length > 6 ? 18 : 24, '#4b2c10', { weight: 700 }); };
const sock = (hue) => (c) => { line(c, [[-10, -34], [-10, 14], [24, 26]], hue, 30); box(c, -27, -50, 34, 15, P, 5); disc(c, 26, 26, 14, P); };
const THINGS = {
  sock: sock(R), sock2: sock(G), later: carton('Fix later'), todo: carton('To do'), tests: carton('Skipped tests'),
  ball(c) { disc(c, 0, 0, 46, P); for (let i = 0; i < 6; i++) { c.fillStyle = [R, P, B, P, Y, P][i]; c.beginPath(); c.moveTo(0, 0); c.arc(0, 0, 46, (i * TAU) / 6, ((i + 1) * TAU) / 6); c.fill(); } disc(c, 0, 0, 9, P); },
  teddy(c) { for (const s of [-1, 1]) { disc(c, s * 27, -30, 14, '#9a6236'); disc(c, s * 27, -30, 7, '#dcae7c'); } disc(c, 0, 0, 42, '#b47743'); oval(c, 0, 14, 20, 15, '#ecc79b'); disc(c, 0, 7, 6, K); for (const s of [-1, 1]) disc(c, s * 16, -8, 4.5, K); line(c, [[-7, 19], [0, 23], [7, 19]], K, 3); },
  book(c) { box(c, -44, -30, 88, 62, B, 5); box(c, -36, 22, 80, 9, P); box(c, -26, -18, 48, 8, Y, 2); box(c, -26, -4, 30, 6, '#a9c9f2', 2); },
  shoe(c) { c.fillStyle = Y; c.beginPath(); c.moveTo(-42, -26); c.lineTo(-6, -26); c.quadraticCurveTo(4, -2, 40, 4); c.quadraticCurveTo(48, 12, 44, 22); c.lineTo(-44, 22); c.fill(); box(c, -46, 18, 94, 13, P, 6); for (let i = 0; i < 3; i++) line(c, [[-6 + i * 10, -12 + i * 7], [4 + i * 10, -20 + i * 7]], P, 4); },
  block(c) { box(c, -34, -34, 68, 68, G, 8); box(c, -25, -25, 50, 50, P, 5); words(c, 'A', 0, 2, 44, G, { weight: 700 }); },
  pizza(c) { poly(c, [[0, 46], [-40, -30], [40, -30]], Y); line(c, [[-40, -32], [40, -32]], '#c07a35', 15); for (const [x, y] of [[-14, -10], [14, -14], [1, 14]]) disc(c, x, y, 8, R); },
  pad(c) { box(c, -46, -22, 92, 46, K, 23); box(c, -31, -5, 22, 7, P, 2); box(c, -23.5, -12.5, 7, 22, P, 2); disc(c, 18, 4, 6, R); disc(c, 31, -6, 6, Y); },
  banana(c) { c.strokeStyle = Y; c.lineWidth = 21; c.lineCap = 'round'; c.beginPath(); c.arc(0, -26, 46, 0.35, 2.5); c.stroke(); disc(c, 44, -9, 6, '#6b4a1c'); },
  cactus(c) { line(c, [[0, 10], [0, -34]], G, 24); line(c, [[-26, -14], [-26, 0], [0, 0]], G, 13); line(c, [[25, -24], [25, -8], [0, -8]], G, 13); poly(c, [[-26, 10], [26, 10], [19, 46], [-19, 46]], '#d06b45'); disc(c, 0, -46, 7, '#f39ab5'); },
  board(c) { box(c, -50, -8, 100, 13, '#8d6bd1', 7); for (const s of [-28, 28]) { disc(c, s, 13, 9, P); disc(c, s, 13, 4, K); } },
  mug(c) { c.strokeStyle = '#f39ab5'; c.lineWidth = 9; c.beginPath(); c.arc(25, 0, 15, 0, TAU); c.stroke(); box(c, -33, -32, 58, 66, '#f39ab5', 9); disc(c, -4, 2, 12, P); },
  pants(c) { poly(c, [[-31, -46], [31, -46], [41, 46], [9, 46], [0, -8], [-9, 46], [-41, 46]], '#4a6fa8'); box(c, -32, -48, 64, 13, '#34527f', 3); },
};
const duck = (c) => { oval(c, -4, 16, 40, 26, '#ffd23e'); disc(c, 14, -15, 23, '#ffd23e'); poly(c, [[32, -19], [52, -12], [32, -5]], '#ef8a2c'); disc(c, 20, -20, 4, K); oval(c, -12, 14, 18, 11, '#f0b920'); };
/** What was put off is done, not put away. */
const LATER = new Set(['later', 'todo', 'tests']), ticked = (c) => { carton('')(c); tick(c, 0, 8, 27); };
const KINDS = Object.keys(THINGS), BIG = { later: 1.3, todo: 1.15, tests: 1.55, teddy: 1.2, board: 1.35, pants: 1.2, ball: 1.1 };
const LOOK = { light: { wall: '#ffe2a6', stripe: '#ffdb95', floor: '#d99f63', plank: '#c98c50', skirt: '#fffaf0', wood: '#4aa79c', dark: '#358379', knob: '#ffe3b8', deep: '#1f514c', bed: '#fffaf0', quilt: '#4f8fd6', sky: '#bfe3f7', shade: 'rgba(90,50,10,.16)' }, dark: { wall: '#262645', stripe: '#2a2a4c', floor: '#4a3348', plank: '#3f2b3f', skirt: '#3b3a61', wood: '#3b8d86', dark: '#2a6a65', knob: '#ffe3b8', deep: '#143a38', bed: '#d9d3e6', quilt: '#35619c', sky: '#10122b', shade: 'rgba(0,0,0,.28)' } };

export function mount(el) {
  const canvas = el.querySelector('canvas'), go = el.querySelector('.gl__go'), [doer, looker] = [...el.querySelectorAll('.gl__b')], title = el.querySelector('.sc__h');
  let W, H, k, phone, at, faces, art = {}, things = [], state = 'calm', since = 0, open = 0, out = 0, quack = null;
  const to = (s) => { state = s; since = 0; set(doer, DOER[s]); set(looker, LOOKER[s]); el.dataset.state = s; };
  function fill() {
    const n = phone ? 44 : W < 1400 ? 92 : 112; out = 0; quack = null;
    things = Array.from({ length: n }, (_, i) => { const kind = i < 3 ? ['later', 'tests', 'todo'][i] : KINDS[i % KINDS.length], r = (20 + hash(i, 2) * 10) * k * (BIG[kind] ?? 1), side = i % 2 ? 1 : -1; return { kind, r, i, x: at.x + side * hash(i, 4) * at.w * 0.3, y: at.y - at.h * (0.12 + 0.8 * hash(i, 3)), vx: side * (20 + hash(i, 5) ** 4 * (phone ? 420 : W * 0.9)), vy: -80 - hash(i, 6) * 330, a: hash(i, 7) * TAU, va: (hash(i, 8) - 0.5) * 9 }; });
    const order = [...things].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind)), across = phone ? 7 : Math.ceil(n / 7); // tidy: the same things side by side
    order.forEach((q, i) => { q.home = [at.x + ((i % across) + 0.5 - across / 2) * ((at.w * 0.88) / across), at.y - at.h * 0.05 - (Math.floor(i / across) + 0.28) * ((at.h * 0.9) / Math.ceil(n / across))]; q.small = Math.min(1, (at.w * 0.62) / across / q.r); });
  }
  /** One step of the heap: they fall, roll, and push each other aside. */
  function step(dt) {
    const all = things.filter((q) => q.i < out); if (quack?.free) all.push(quack);
    for (const q of all) { q.vy += 1500 * k * dt; q.x += q.vx * dt; q.y += q.vy * dt; q.a += q.va * dt; }
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
        const a = all[i], b = all[j], dx = b.x - a.x, reach = (a.r + b.r) * 0.86; if (Math.abs(dx) > reach) continue; const dy = b.y - a.y, d = Math.hypot(dx, dy) || 1; if (d >= reach) continue;
        const push = (reach - d) / 2, nx = dx / d, ny = dy / d, v = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny; a.x -= nx * push; a.y -= ny * push; b.x += nx * push; b.y += ny * push;
        if (v < 0) { const f = v * 0.56; a.vx += f * nx; a.vy += f * ny; b.vx -= f * nx; b.vy -= f * ny; }
      }
      for (const q of all) { const floor = at.ground - q.r * 0.8; if (q.y > floor) { q.y = floor; if (q.vy > 0) q.vy *= -0.24; q.vx *= 0.93; q.va = lerp(q.va, q.vx / q.r, 0.2); } if (q.x < q.r || q.x > W - q.r) { q.x = clamp(q.x, q.r, W - q.r); q.vx *= -0.5; } }
    }
    for (const q of all) { q.va *= 0.985; if (Math.abs(q.vx) + Math.abs(q.vy) < 26) q.va *= 0.7; }
  }
  const look = () => { fill(); to('fall'); };
  go.onclick = () => { look(); if (STILL) settle(); };
  function settle() { out = 999; for (let i = 0; i < 260; i++) step(1 / 60); since = 9; open = 1; quack = null; scene.redraw(); }

  function room(c, L) {
    const floor = H - 246 * k; c.fillStyle = L.wall; c.fillRect(0, 0, W, floor); c.fillStyle = L.stripe; for (let x = (W / 2) % 96 - 96; x < W; x += 96) c.fillRect(x, 0, 48, floor);
    c.fillStyle = L.floor; c.fillRect(0, floor, W, H - floor); for (let i = 0; i < 5; i++) { c.fillStyle = L.plank; c.fillRect(0, floor + 14 + i * i * 13, W, 2); } c.fillStyle = L.skirt; c.fillRect(0, floor - 14 * k, W, 16 * k);
    if (phone) return;
    // A bed with not one crease in it, and a window.
    const bx = Math.max(24, W * 0.13 - 150 * k), by = H - 196 * k, bw = 300 * k; oval(c, bx + bw / 2, by + 6, bw * 0.56, 12 * k, L.shade); for (const x of [bx, bx + bw - 12 * k]) box(c, x, by - 84 * k, 14 * k, 88 * k, L.dark, 5); box(c, bx - 4 * k, by - 134 * k, 20 * k, 138 * k, L.dark, 7); box(c, bx + 6 * k, by - 68 * k, bw - 12 * k, 42 * k, L.bed, 8); box(c, bx + 104 * k, by - 80 * k, bw - 116 * k, 58 * k, L.quilt, 9); box(c, bx + 104 * k, by - 80 * k, 26 * k, 58 * k, L.bed, 5); box(c, bx + 22 * k, by - 94 * k, 72 * k, 30 * k, '#ffffff', 13);
    c.drawImage(art.teddy, bx + 34 * k, by - 144 * k, 58 * k, 58 * k);
    const wx = bx + 74 * k, wy = by - 366 * k; box(c, wx - 8, wy - 8, 166 * k + 16, 146 * k + 16, L.skirt, 6); box(c, wx, wy, 166 * k, 146 * k, L.sky, 3); disc(c, wx + 118 * k, wy + 46 * k, 20 * k, isDark() ? '#f3e2b4' : '#ffd34d'); c.fillStyle = L.skirt; c.fillRect(wx + 80 * k, wy, 6, 146 * k); c.fillRect(wx, wy + 70 * k, 166 * k, 6);
  }
  function lamp(c, L) {
    const x = phone ? W * 0.1 : Math.min(W - 80, W * 0.87), y = H - 200 * k, h = phone ? 210 * k : 300 * k; oval(c, x, y + 3, 44 * k, 8 * k, L.shade); line(c, [[x, y], [x, y - h]], '#8a5a34', 7 * k); oval(c, x, y, 32 * k, 7 * k, '#8a5a34');
    if (isDark()) { const g = c.createRadialGradient(x, y - h, 0, x, y - h, 210 * k); g.addColorStop(0, 'rgba(255,214,130,.34)'); g.addColorStop(1, 'rgba(255,214,130,0)'); c.fillStyle = g; c.fillRect(x - 210 * k, y - h - 210 * k, 420 * k, 420 * k); }
    poly(c, [[x - 30 * k, y - h - 34 * k], [x + 30 * k, y - h - 34 * k], [x + 52 * k, y - h + 34 * k], [x - 52 * k, y - h + 34 * k]], '#ffd98a'); return [x + 26 * k, y - h - 40 * k];
  }
  function cupboard(c, L, bulge) {
    const { x, y, w, h } = at, l = x - w / 2, dw = w / 2, a = Math.max(open * 1.95, bulge), cos = Math.cos(a), sin = Math.sin(a);
    oval(c, x, y + 4, w * 0.6, 12 * k, L.shade); box(c, l - 12 * k, y - h - 14 * k, w + 24 * k, h + 14 * k, L.dark, 8); box(c, l - 20 * k, y - h - 24 * k, w + 40 * k, 20 * k, L.wood, 6); box(c, l, y - h, w, h - 10 * k, L.deep);
    if (state !== 'calm') for (let i = 1; i < 7; i++) { c.fillStyle = L.dark; c.fillRect(l, y - h * 0.02 - (i * (h * 0.9)) / 7, w, 4); }
    return () => { for (const s of [-1, 1]) { const hinge = x + s * dw, free = hinge - s * dw * cos, lift = sin * 24 * k; poly(c, [[hinge, y - h], [free, y - h - lift], [free, y - 10 * k + lift], [hinge, y - 10 * k]], a > 1.57 ? L.dark : L.wood); if (a < 1.5) { const inset = 16 * k; c.strokeStyle = L.dark; c.lineWidth = 3 * k; c.beginPath(); c.moveTo(hinge - s * inset, y - h + inset); c.lineTo(free + s * inset * cos, y - h + inset - lift * 0.8); c.lineTo(free + s * inset * cos, y - 10 * k - inset + lift * 0.8); c.lineTo(hinge - s * inset, y - 10 * k - inset); c.closePath(); c.stroke(); disc(c, free + s * 13 * k * cos, y - h * 0.66, 6 * k, L.knob); } } };
  }
  /** The goal, as a note on the wall. */
  function note(c, x, y) {
    const u = phone ? 0.82 : 1, w = 176 * u, rows = [['Bed made', 1], ['Floor clear', state === 'calm' || state === 'done'], ['Cupboard', state === 'done' ? 1 : state === 'calm' ? null : 0]]; c.save(); c.translate(x, y); c.rotate(0.03); box(c, -w / 2 + 3, 5, w, 142 * u, 'rgba(0,0,0,.14)', 4); box(c, -w / 2, 0, w, 142 * u, P, 4); box(c, -26, -9, 52, 18, 'rgba(244,185,66,.85)', 2);
    words(c, 'Tidy means', -w / 2 + 18 * u, 27 * u, 15.5 * u, K, { align: 'left', weight: 700 }); rows.forEach(([text, ok], i) => { const yy = (58 + i * 30) * u; words(c, text, -w / 2 + 48 * u, yy, 16 * u, K, { align: 'left', weight: 500 }); if (ok === null) { c.strokeStyle = '#a89f92'; c.lineWidth = 2; c.beginPath(); c.arc(-w / 2 + 28 * u, yy, 9 * u, 0, TAU); c.stroke(); } else (ok ? tick : cross)(c, -w / 2 + 28 * u, yy, 10 * u); }); c.restore();
  }
  const put = (c, img, x, y, r, a) => { c.save(); c.translate(x, y); c.rotate(a); c.drawImage(img, -r, -r, r * 2, r * 2); c.restore(); };

  const scene = {
    el, canvas, still: 1, threshold: 0.35,
    async layout(w, h, small, dpr) {
      W = w; H = h; phone = small; k = phone ? 0.72 : clamp(H / 900, 0.86, 1.06); at = { x: phone ? W * 0.44 : W / 2, y: H - 222 * k, w: 270 * k, h: Math.min(372 * k, H - 222 * k - title.offsetTop - title.offsetHeight - 50), ground: H - (phone ? 98 : 92 * k) };
      faces = await logos(70 * dpr, []); const px = Math.round(80 * dpr); for (const [name, paint] of [...Object.entries(THINGS), ['duck', duck], ['ticked', ticked]]) { const im = document.createElement('canvas'), c = im.getContext('2d'); im.width = im.height = px; c.translate(px / 2, px / 2); c.scale(px / 108, px / 108); paint(c); art[name] = im; }
      const head = at.y + 30 * k - 214 * k; doer.style.left = `${at.x - (phone ? 14 : 78) * k}px`; doer.style.top = `${head}px`; looker.style.left = `${at.x + (phone ? 196 : 262) * k}px`; looker.style.top = `${head + 34 * k}px`;
      fill(); if (STILL) { to('fall'); settle(); } else to('calm');
    },
    frame(c, t, dt) {
      since += dt; const L = LOOK[isDark() ? 'dark' : 'light'];
      if (!STILL) {
        if (state === 'calm') { if (since > 4.2) look(); } else if (state === 'fall') { if (since > 5.6) { things.forEach((q) => { q.from = [q.x, q.y, q.a]; }); to('tidy'); } }
        else if (state === 'tidy') { if (since > 2.5) to('done'); } else if (since > 4.6) { fill(); to('calm'); }
      }
      const s = since;
      open = STILL ? open : state === 'calm' ? Math.max(0, open - dt * 4) : state === 'fall' ? Math.min(1, open + dt * 6) : 1;
      if (state === 'fall') { out = STILL ? 999 : Math.floor(ease(s / 1.25) * things.length); if (!STILL && s < 5.2) for (let i = 0; i < 2; i++) step(dt / 2); }
      const beat = state === 'calm' && !STILL ? Math.max(0, Math.sin(s * 5.2)) ** 6 * Math.min(1, s * 2) : 0, shake = state === 'fall' && s < 0.5 ? Math.sin(s * 70) * 5 * (0.5 - s) : 0; c.save(); c.translate(shake, 0);
      room(c, L); const hook = lamp(c, L); note(c, phone ? W / 2 : at.x + 290 * k, at.y - at.h - (phone ? 162 : 8 * k)); const doors = cupboard(c, L, 0.05 + beat * 0.3);
      if (state === 'tidy' || state === 'done') for (const q of things) { const v = state === 'done' ? 1 : ease((s - 0.1 - 1.7 * hash(q.i, 9)) / 0.6), [hx, hy] = q.home; put(c, art[v > 0.5 && LATER.has(q.kind) ? 'ticked' : q.kind], lerp(q.from[0], hx, v), lerp(q.from[1], hy, v) - Math.sin(v * Math.PI) * 130 * k, q.r * lerp(1, q.small, v), lerp(q.from[2] % TAU, 0, v)); }
      if (state === 'calm' || state === 'fall') { doors(); if (state === 'calm') { c.save(); c.translate(at.x + 2, at.y - at.h * 0.86); c.rotate(0.2 + beat * 0.5); c.drawImage(art.sock, -14 * k, -4 * k, 36 * k, 36 * k); c.restore(); } } else { c.save(); doors(); c.restore(); }
      // The one who looks: a step aside, in time.
      const lx = at.x + (phone ? 196 : 262) * k, ly = at.y + 30 * k, step2 = state === 'fall' ? ease(s / 0.3) * (phone ? 6 : 26) * k : 0, size = (phone ? 158 : 172) * k; robot(c, 'claude', lx + step2, ly, size, faces, { legs: true, lean: state === 'calm' && s > 1.1 ? -0.06 : 0, arms: [[lx + step2 - 62 * k, ly - (state === 'done' ? 128 : 66) * k], [lx + step2 + 34 * k, ly - 46 * k]] });
      // The one who tidied: holds the doors; goes under; comes up with a sock on; does it properly.
      const big = (phone ? 178 : 190) * k, push = beat * 7 * k; let x = at.x, y = at.y + 30 * k, lean = push * 0.004, arms = [[x - 98 * k, y - 142 * k - push], [x + 98 * k, y - 142 * k + push]];
      if (state === 'fall') { const down = STILL ? 0 : ease(s / 0.25) - ease((s - 1.9) / 0.35); y += down * 190 * k; lean = down * 0.5 + (s > 1.9 && !STILL ? Math.sin(s * 9) * 0.05 * Math.max(0, 3 - s) : 0); arms = null; }
      if (state === 'tidy') { x += Math.sin(s * 8) * (phone ? 90 : 230) * k; y -= Math.abs(Math.sin(s * 16)) * 14 * k; lean = Math.cos(s * 8) * 0.14; arms = [[x - 60 * k, y - 120 * k], [x + 60 * k, y - 120 * k]]; }
      if (state === 'done') { x -= ease(s / 0.6) * (phone ? 96 : 214) * k; arms = [[x - 56 * k, y - 44 * k], [x + 52 * k, y - (128 + Math.sin(s * 9) * 9 * Math.max(0, 1 - s / 3)) * k]]; }
      robot(c, 'antigravity', x, y, big, faces, { legs: true, lean, arms });
      if (state === 'fall') {
        if (STILL || s > 1.9) { c.save(); c.translate(x + Math.sin(lean) * big, y - big * 1.04); c.rotate(0.5 + lean); c.drawImage(art.sock2, -20 * k, -30 * k, 44 * k, 44 * k); c.restore(); }
        for (const q of things) if (q.i < out) put(c, art[q.kind], q.x, q.y, q.r, q.a);
        // And when it's quiet, the last one.
        if (!STILL && s > 3) { quack ??= { x: at.x - 4 * k, y: at.y - at.h, vx: 0, vy: 0, a: 0, va: 0, r: 25 * k }; const top = y - big * 1.12; if (!quack.free) { quack.y = at.y - at.h - 30 * k + 1400 * k * (s - 3) ** 2; if (quack.y > top) Object.assign(quack, { free: true, hit: s, y: top, vx: 95 * k, vy: -390 * k, va: 3 }); } put(c, art.duck, quack.x, quack.y, quack.r, quack.a); if (quack.hit && s - quack.hit < 0.9) { c.globalAlpha = 1 - (s - quack.hit) / 0.9; words(c, 'squeak', quack.x + 46 * k, top - 34 * k, 19 * k, isDark() ? '#fff' : K, { weight: 700 }); c.globalAlpha = 1; } }
      }
      if (state === 'tidy' || state === 'done') { c.save(); c.translate(...hook); c.rotate(0.35); c.drawImage(art.sock2, -20 * k, -16 * k, 44 * k, 44 * k); c.restore(); }
      c.restore();
    },
  };
  return run(scene);
}
