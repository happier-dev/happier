// A laid table, from one edge of the screen to the other, and ants. You ask one of them. A crumb it brings by itself. The cake won't move,
// so it runs off, comes back with everybody it needs, and there is one answer at the end: ten of the twelve cherries, and what became of
// the other two.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, press, run, set } from '../scene.js';
import { MIX, PAINT, logos } from './crowd.js';

const WISH = [
  { name: 'The crumb, please.', says: '<b>One ant.</b> It just gets on with it.' },
  { name: 'The cake, please.', says: '<b>You asked one.</b> It found its own help, and one answer came back.' },
];
const TALK = [[[0.5, 'On it.'], [4.2, 'There you go.']], [[0.5, 'On it.'], [1.5, 'Hm.'], [2.1, 'I’ll get help with this.'], [9.4, 'Your cake. 10 of 12 cherries, two rolled away.']]], LEN = [8, 15.5];

export const html = `<div class="sw-an"><canvas aria-hidden="true"></canvas><p class="sw-an__t">${TALK[1].at(-1)[1]}</p>
  <div class="sw-an__f"><div class="sw-k" role="group" aria-label="What would you like?">${WISH.map((w, i) => `<button type="button" aria-pressed="${i === 1}">${w.name}</button>`).join('')}</div><p class="sw-say ed-reserve"><span role="status">${WISH[1].says}</span>${reserveHTML(WISH.map((w) => w.says))}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-an'), canvas = el.querySelector('canvas'), talk = el.querySelector('.sw-an__t'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.sw-say span');
  let W, H, k, top, marks, phone, wish = 1, from = 0, now = 0, held = false, crew = [], home, plate;
  const T = { try: 0.9, run: 2.1, help: 2.9, lift: 4.3, go: 4.7, there: 9 }, show = (i) => { wish = i; press(keys, i); if (says.innerHTML !== WISH[i].says) says.innerHTML = WISH[i].says; };
  keys.forEach((b, i) => { b.onclick = () => { held = true; from = now; show(i); scene.redraw(); }; });
  /** An ant from the side. `step` moves its legs, `carry` lifts its head. Its maker's mark is on its back. */
  function ant(c, e, x, y, s, dir, step, carry = 0) {
    c.save(); c.translate(x, y); c.scale(dir * s, s); c.strokeStyle = PAINT[e]; c.fillStyle = PAINT[e]; c.lineWidth = 2.6; c.lineCap = 'round'; c.lineJoin = 'round';
    for (let i = 0; i < 6; i++) { const far = i > 2, a = Math.sin(step + i * 2.1) * 5, hip = -3 + (i % 3) * 5; c.globalAlpha = far ? 0.55 : 1; c.beginPath(); c.moveTo(hip, -13); c.lineTo(hip + ((i % 3) - 1) * 9 + a * 0.5, -19); c.lineTo(hip + ((i % 3) - 1) * 14 + a, 0); c.stroke(); } c.globalAlpha = 1;
    c.beginPath(); c.ellipse(-19, -16, 14, 12, -0.16, 0, TAU); c.fill(); c.beginPath(); c.ellipse(1, -14, 8.4, 6.4, 0, 0, TAU); c.fill(); const hy = -19 - carry * 4; c.beginPath(); c.ellipse(15.5, hy, 8.2, 7.4, 0.12, 0, TAU); c.fill();
    c.lineWidth = 2; const w = Math.sin(step * 0.6) * 2; for (const q of [0, 4]) { c.beginPath(); c.moveTo(17 + q * 0.4, hy - 6); c.quadraticCurveTo(21 + q, hy - 14, 27 + q * 1.4, hy - 13 + w); c.stroke(); } c.fillStyle = '#fff'; c.beginPath(); c.arc(18, hy - 1.5, 2.7, 0, TAU); c.fill(); c.fillStyle = '#1b1512'; c.beginPath(); c.arc(18.9, hy - 1.5, 1.4, 0, TAU); c.fill();
    c.scale(dir, 1); c.drawImage(marks[e], -19 * dir - 7.5, -23.5, 15, 15); c.restore();
  }
  const cherry = (c, x, y, r, stalk = true) => { c.fillStyle = '#d0202f'; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); c.fillStyle = 'rgba(255,255,255,.65)'; c.beginPath(); c.arc(x - r * 0.35, y - r * 0.35, r * 0.24, 0, TAU); c.fill(); if (stalk) { c.strokeStyle = '#4c7a34'; c.lineWidth = r * 0.22; c.beginPath(); c.moveTo(x, y - r * 0.8); c.quadraticCurveTo(x + r * 0.2, y - r * 1.8, x + r * 0.9, y - r * 2.1); c.stroke(); } };
  /** Two layers, cream, and twelve cherries in two rows; `gone` of them are no longer there. */
  function cake(c, x, y, s, gone, tilt) {
    c.save(); c.translate(x, y); c.rotate(tilt); c.scale(s, s);
    const layer = (yy, w, h, body, cream) => { c.fillStyle = body; c.beginPath(); c.roundRect(-w / 2, yy - h, w, h, [0, 0, 10, 10]); c.fill(); c.fillStyle = 'rgba(0,0,0,.1)'; c.fillRect(-w / 2, yy - h * 0.42, w, 5); c.fillStyle = cream; c.beginPath(); c.moveTo(-w / 2 - 4, yy - h - 8); c.lineTo(w / 2 + 4, yy - h - 8); const n = Math.round(w / 26); for (let i = n; i > 0; i--) { const a = -w / 2 - 4 + (i / n) * (w + 8), b = a - (w + 8) / n; c.lineTo(a, yy - h + 8); c.quadraticCurveTo((a + b) / 2, yy - h + 20 + hash(i, w) * 22, b, yy - h + 8); } c.fill(); };
    layer(0, 236, 62, '#f3b7a4', '#fffaf1'); layer(-66, 172, 52, '#7a4630', '#fffaf1'); const at = (i) => (i < 5 ? [(i - 2) * 33, -137] : [(i - 8) * 27, -127]); for (let i = 0; i < 12; i++) if (!gone.includes(i)) cherry(c, ...at(i), 11); c.restore();
  }
  const say = (t) => { const line = TALK[wish].filter(([s]) => t >= s).at(-1); talk.style.opacity = line && !(wish && t > 3.1 && t < T.there + 0.4) ? 1 : 0; if (line) set(talk, line[1]); };
  const bubble = (x, y) => { const w = talk.offsetWidth / 2 + 10; talk.style.transform = `translate(${clamp(x, w, W - w).toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`; };
  /** What else stands on the table, left and right of the way. */
  function table(c) {
    c.fillStyle = 'rgba(0,0,0,.1)'; for (let x = (W / 2) % 150 - 150; x < W; x += 150) c.fillRect(x, 0, 2, top); c.fillStyle = '#fff8ee'; c.fillRect(0, top, W, H - top);
    const q = 34 * k; for (let r = 0; r * q < H - top; r++) for (let x = (W / 2) % (q * 2) - q * 2; x < W; x += q * 2) { c.fillStyle = 'rgba(214,72,88,.26)'; c.fillRect(x, top + r * q, q, q); if (r % 2) { c.fillStyle = 'rgba(214,72,88,.26)'; c.fillRect(x, top + r * q, q * 2, q); } } c.fillStyle = 'rgba(120,20,40,.12)'; c.fillRect(0, top, W, 4);
    const pot = (x, s) => { c.save(); c.translate(x, top + 4); c.scale(s, s); c.fillStyle = '#f6d25f'; c.beginPath(); c.ellipse(0, -74, 88, 76, 0, 0, TAU); c.fill(); c.lineWidth = 17; c.strokeStyle = '#f6d25f'; c.beginPath(); c.arc(-92, -80, 36, 1.1, 5.2); c.stroke(); c.beginPath(); c.moveTo(74, -54); c.quadraticCurveTo(112, -66, 124, -126); c.stroke(); c.fillRect(-46, -8, 92, 10); c.fillStyle = '#e2b83e'; c.beginPath(); c.ellipse(0, -144, 46, 13, 0, 0, TAU); c.fill(); c.beginPath(); c.arc(0, -164, 12, 0, TAU); c.fill(); for (const [a, b] of [[-34, -84], [6, -58], [38, -96], [-6, -108]]) { c.fillStyle = '#fff8ee'; c.beginPath(); c.arc(a, b, 11, 0, TAU); c.fill(); } c.restore(); };
    const cup = (x, s, hue) => { c.save(); c.translate(x, top + 6); c.scale(s, s); c.fillStyle = '#fffdf6'; c.beginPath(); c.ellipse(0, 0, 66, 8, 0, 0, TAU); c.fill(); c.strokeStyle = hue; c.lineWidth = 9; c.beginPath(); c.arc(40, -34, 17, -1.4, 1.5); c.stroke(); c.fillStyle = hue; c.beginPath(); c.moveTo(-42, -62); c.lineTo(42, -62); c.quadraticCurveTo(40, -4, 14, -4); c.lineTo(-14, -4); c.quadraticCurveTo(-40, -4, -42, -62); c.fill(); c.restore(); };
    const jar = (x, s) => { c.save(); c.translate(x, top + 4); c.scale(s, s); c.fillStyle = '#7e1f4c'; c.beginPath(); c.roundRect(-44, -98, 88, 100, 14); c.fill(); c.fillStyle = 'rgba(255,255,255,.2)'; c.fillRect(-34, -88, 9, 74); c.fillStyle = '#fffdf6'; c.fillRect(-44, -70, 88, 40); c.fillStyle = '#2b6c74'; c.beginPath(); c.roundRect(-49, -118, 98, 24, 6); c.fill(); c.restore(); };
    if (!phone) { pot(W * 0.075, 1.12 * k); if (W > 1500) jar(W * 0.075 + 226 * k, k); cup(W * 0.915, 1.1 * k, '#2b6c74'); if (W > 1500) { cup(W * 0.985, 0.94 * k, '#f6d25f'); } }
  }
  const scene = { el, canvas, still: 11, threshold: 0.35,
    async layout(w, h, small, dpr) {
      W = w; H = h; phone = small; k = small ? 0.66 : clamp(W / 1500, 0.86, 1.14); top = H - (small ? 96 : 104 * k); marks = await logos(MIX, 40 * dpr, () => '#ffffff'); home = W * (small ? 0.4 : 0.34); plate = W * (small ? 0.62 : 0.7);
      const n = small ? 15 : 32; crew = Array.from({ length: n }, (_, i) => { const under = i < n * 0.55, u = under ? (i / (n * 0.55 - 1)) * 2 - 1 : 0; return { e: MIX[Math.floor(hash(i, 21) * MIX.length)], dx: under ? u * 122 : -176 - (i - n * 0.55) * 50 - hash(i, 5) * 16, row: under ? i % 2 : i % 3, s: 0.92 + hash(i, 6) * 0.14, late: hash(i, 7) * 0.7, load: under ? 0 : 1 + (i % 4) }; });
    },
    frame(c, t) {
      now = t; let u = STILL ? scene.still : t - from; if (!STILL && u > LEN[wish]) { from = t; u = 0; if (!held) show(1); } say(u); table(c);
      const floor = top + 40 * k, wide = 236 * k, walk = t * 15, lead = { x: home + 170 * k, dir: -1, step: 0, y: floor };
      // The plate it is wanted on.
      c.fillStyle = 'rgba(120,20,40,.14)'; c.beginPath(); c.ellipse(plate, floor + 8 * k, 176 * k, 17 * k, 0, 0, TAU); c.fill(); c.fillStyle = '#fff'; c.beginPath(); c.ellipse(plate, floor + 1 * k, 170 * k, 15 * k, 0, 0, TAU); c.fill(); c.fillStyle = '#dfe9ea'; c.beginPath(); c.ellipse(plate, floor - 1 * k, 126 * k, 9 * k, 0, 0, TAU); c.fill();
      if (!wish) {
        // The crumb: there and back, alone. Everybody else has a look and stays where they are.
        cake(c, home, floor, k, [], 0); const a = ease((u - 0.7) / 0.7), b = ease((u - 1.7) / 2.4), x0 = home + 215 * k, x1 = home + 150 * k, x = u < 1.6 ? lerp(x0, x1, a) : lerp(x1, plate - 30 * k, b), moving = (a > 0 && a < 1) || (b > 0 && b < 1), dir = u < 1.6 ? -1 : 1, cx = u < 1.55 ? home + 126 * k : x + 24 * k, up = u < 1.55 || b >= 1 ? 0 : 20 * k;
        c.fillStyle = '#c98a4f'; c.beginPath(); c.arc(cx, floor + 8 * k - up, 7 * k, 0, TAU); c.fill(); ant(c, 'claude', x, floor + 14 * k, k * 1.34, dir, moving ? walk : 0, up ? 1 : 0); bubble(x, floor - 44 * k); return;
      }
      const lift = ease((u - T.lift) / 0.35) * (1 - ease((u - T.there) / 0.3)), go = ease((u - T.go) / (T.there - T.go)), x = lerp(home, plate, go), gone = u > 6 ? (u > 7.1 ? [4, 11] : [4]) : [], shove = u > T.try && u < T.run ? Math.sin(u * 26) * 1.6 * k : 0, sway = lift * Math.sin(u * 7) * 0.014;
      // Those behind it carry what belongs to it: a spoon, sugar, a candle.
      const people = crew.map((a, i) => { const come = clamp((u - T.help - a.late) / 1.35), away = -wide * 2.2 - (i % 9) * 60 * k, px = x + a.dx * k; return { ...a, come, x: lerp(px + away - home * 0.6, px, ease(come)), y: floor + (a.load ? 8 + a.row * 12 : 3 + a.row * 13) * k, busy: come > 0 && come < 1 || go > 0 && go < 1 }; });
      const drawn = (list) => list.sort((p, q) => p.y - q.y).forEach((a) => { if (a.come <= 0) return; ant(c, a.e, a.x, a.y, a.s * k, 1, a.busy ? walk + a.dx : a.dx, a.load ? 1 : 0.6); if (a.load) { const lx = a.x + 14 * k, ly = a.y - 32 * k; c.save(); c.translate(lx, ly); if (a.load === 1) { c.fillStyle = '#fff'; c.fillRect(-9 * k, -10 * k, 18 * k, 16 * k); c.fillStyle = '#e6e0d6'; c.fillRect(5 * k, -10 * k, 4 * k, 16 * k); } else if (a.load === 2) { c.fillStyle = '#f6d25f'; c.fillRect(-26 * k, -4 * k, 52 * k, 6 * k); c.fillStyle = '#ff8b3d'; c.beginPath(); c.ellipse(30 * k, -1 * k, 7 * k, 4 * k, 0, 0, TAU); c.fill(); } else if (a.load === 3) { c.fillStyle = '#c9d2d8'; c.fillRect(-34 * k, -3 * k, 52 * k, 4 * k); c.beginPath(); c.ellipse(26 * k, -1 * k, 14 * k, 7 * k, 0, 0, TAU); c.fill(); } else { c.fillStyle = '#c98a4f'; c.beginPath(); c.arc(0, -2 * k, 8 * k, 0, TAU); c.fill(); } c.restore(); } });
      drawn(people.filter((a) => !a.load && !a.row)); const tall = 30 * k * lift; cake(c, x + shove, floor - tall + 2 * k, k, gone, sway); drawn(people.filter((a) => a.load || a.row));
      // Two cherries leave.
      [[6, 66, -137], [7.1, 81, -127]].forEach(([s, dx, dy], i) => { if (u < s) return; const q = u - s, bx = lerp(home, plate, ease((s - T.go) / (T.there - T.go))) + dx * k, gy = floor + (16 + i * 16) * k, fall = Math.min(1, q / 0.42), hop = q > 0.42 ? Math.abs(Math.sin((q - 0.42) * 6)) * 22 * k * Math.exp(-(q - 0.42) * 1.8) : 0, rx = bx + (40 * fall + Math.max(0, q - 0.3) * 210) * k; if (rx < W + 30) { c.save(); c.translate(rx, lerp(floor + dy * k, gy, fall * fall) - hop - 9 * k); c.rotate(q * 7); cherry(c, 0, 0, 10 * k); c.restore(); if (!i && q > 0.5) ant(c, 'cursor', rx - (74 + q * 7) * k, gy + 2 * k, k * 0.86, 1, walk * 1.4); } });
      // The one you asked.
      if (u < T.run) { lead.x = home + (170 - 34 * ease((u - 0.3) / 0.5)) * k + shove; lead.step = u > T.try ? walk : u * 12; } else if (u < T.lift - 0.4) { const q = ease((u - T.run - 0.5) / 0.7), r = ease((u - T.help - 0.2) / 1.1); lead.x = r ? lerp(-60, home - 190 * k, r) : lerp(home + 136 * k, -60, q); lead.dir = r ? 1 : -1; lead.step = q ? walk * 1.3 : 0; if (q > 0 && q < 1) lead.y = floor + 34 * k; }
      else { const ahead = ease((u - T.lift + 0.4) / 0.9); lead.x = lerp(home - 190 * k, x + 176 * k, ahead); lead.dir = 1; lead.y = floor + 34 * k; lead.step = go < 1 ? walk : 0; if (go >= 1) lead.dir = -1; }
      ant(c, 'claude', lead.x, lead.y + 12 * k, k * 1.34, lead.dir, lead.step); bubble(go >= 1 ? plate + 30 * k : lead.x, go >= 1 ? floor - 196 * k : lead.y - 54 * k);
    } };
  return run(scene);
}
