// The night run. An agent skips stones on a lake while you sleep, and every throw is counted the same way. What helped stays as a flag on the
// water, with what it brought; what didn't help goes under. The reeds are good enough, the other shore is what it aims for.
import { STILL, clamp, ease, hash, lerp, run } from '../scene.js';
import { disc, figure, line, logos, oval, poly, robot, says, words } from './parts.js';

const TRIES = [
  { at: '23:10', what: 'A round stone', hops: 2 }, { at: '00:40', what: 'A flatter one', hops: 4 }, { at: '02:15', what: 'A bigger one', hops: 1 }, { at: '03:30', what: 'A lower throw', hops: 7 }, { at: '04:50', what: 'The left hand', hops: 3 }, { at: '06:20', what: 'More spin', hops: 9 },
];
let top = 0; for (const x of TRIES) { x.gain = top && x.hops > top ? x.hops - top : 0; x.first = !top; top = Math.max(top, x.hops); }
const line1 = (x) => `<b>${x.at}. ${x.what}:</b> ${x.hops} ${x.hops === 1 ? 'hop' : 'hops'}${x.first ? ', to begin with.' : x.gain ? `, ${x.gain} more than before.` : '. That didn’t help.'}`;
const SAY = [...TRIES.map(line1), '<b>07:00. Good morning.</b> Nine hops instead of two. Three things helped.'], MINE = [5, 3, 8, 2, 6, 4], YOU = MINE.map((n) => `<b>You:</b> ${n} hops. Counted the same way.`);
const DONE = 1.9, EACH = 2.5, HOP = 0.17, MORNING = TRIES.length * EACH, END = MORNING + 6.5, FAR = 13;
export const html = `<div class="gx gx-lake"><canvas aria-hidden="true"></canvas><div class="gx-f"><button type="button" class="gx-go">Throw one yourself</button>${says(SAY.at(-1), [...SAY, ...YOU])}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-lake'), canvas = el.querySelector('canvas'), button = el.querySelector('button'), text = el.querySelector('.gx-say span');
  let W, H, k, Y, small, faces, maya, x0, x1, clock = STILL ? MORNING + 3 : 0, said = '', mine = null, count = 0;
  const tell = (s) => { if (said !== s) { said = s; text.innerHTML = s; } };
  button.onclick = () => { mine = { hops: MINE[count++ % MINE.length], age: STILL ? 4 : 0 }; scene.redraw(); };
  /** Where a stone comes down for the nth time. */
  const at = (n) => lerp(x0, x1, n / FAR);
  /** One throw, `age` seconds old: the hops as arcs over the water, rings where it touched, the count, and the end of it. */
  const stone = (c, hops, age, pale) => {
    const time = age / HOP, arc = (n) => { const a = n ? at(n) : x0 - 26 * k, b = at(n + 1), h = (n ? 40 - n * 2.6 : 20) * k; return (q) => [lerp(a, b, q), (n ? Y : lerp(Y - 62 * k, Y, q)) - Math.sin(q * Math.PI) * h]; };
    c.lineCap = 'round'; for (let n = 0; n < hops; n++) { const q = clamp(time - n); if (q <= 0) break; const f = arc(n); c.strokeStyle = `rgba(255,236,190,${0.6 * pale})`; c.lineWidth = 2.4 * k; c.setLineDash([2, 8 * k]); c.beginPath(); for (let i = 0; i <= 12; i++) c.lineTo(...f((i / 12) * q)); c.stroke(); c.setLineDash([]); if (q < 1) { const [x, y] = f(q); c.save(); c.translate(x, y); c.rotate(age * 14); oval(c, 0, 0, 9 * k, 5 * k, '#d9dbe6'); c.restore(); } }
    for (let n = 1; n <= hops; n++) { const q = time - n; if (q < 0) break; const last = n === hops, r = clamp(q / (last ? 9 : 7)); if (r < 1) for (const d of [0, 0.35]) if (r > d) { c.strokeStyle = `rgba(214,228,255,${(1 - r) * 0.75 * pale})`; c.lineWidth = 2 * k; c.beginPath(); c.ellipse(at(n), Y + 3 * k, (8 + (r - d) * 52) * k, (2.5 + (r - d) * 12) * k, 0, 0, 7); c.stroke(); } if (age !== DONE && (!small || last)) words(c, String(n), at(n) + (small ? 0 : 9 * k), Y - (58 - n * 2) * k - Math.min(1, q) * 6 * k, (small ? 15 : 17) * k, `rgba(255,255,255,${Math.min(1, q * 2) * pale * (last ? 1 : 0.62)})`, { weight: last ? 700 : 500 }); if (last && q < 3) for (const d of [-1, 0, 1]) disc(c, at(n) + d * q * 8 * k, Y - Math.sin(clamp(q / 3) * Math.PI) * (26 - Math.abs(d) * 8) * k, 3 * k * (1 - q / 3), '#cfe0ff'); }
  };
  const scene = {
    el, canvas, still: 0, threshold: 0.3,
    async layout(w, h, phone, dpr) { W = w; H = h; small = phone; k = small ? 0.8 : clamp(W / 1600, 0.82, 1.1); Y = H - (small ? 104 : 128) * k; x0 = small ? 84 * k : 236 * k; x1 = W - (small ? 26 : 130) * k; [faces, maya] = await Promise.all([logos(48 * dpr), figure('maya', 78 * k * dpr, { full: true, arm: 'hold' })]); },
    frame(c, t, dt) {
      if (mine) { mine.age += dt; if (mine.age > 4.2 && !STILL) { mine = null; if (clock >= MORNING) clock = Math.min(clock, MORNING + 2); } } else if (!STILL) { clock += dt; if (clock > END) clock = 0; }
      const u = clock, i = Math.min(TRIES.length - 1, Math.floor(u / EACH)), day = ease((u - MORNING + 0.6) / 1.8), age = u - i * EACH - 0.45, horizon = Y - 118 * k; tell(mine ? YOU[(count - 1) % YOU.length] : u >= MORNING ? SAY.at(-1) : SAY[i]);
      // Night, the moon on its way across, and the sun behind the hills in the end.
      for (let n = 0; n < 70; n++) { const x = hash(n) * W, y = hash(n, 2) * (horizon - 60 * k); c.fillStyle = `rgba(255,255,255,${(0.25 + 0.5 * hash(n, 3)) * (1 - day)})`; c.fillRect(x, y, 2, 2); } const m = clamp(u / MORNING), mx = lerp(W * 0.16, W * 0.9, m), my = horizon - (46 + Math.sin(m * Math.PI) * 0.72 * (horizon / k - 90)) * k; c.globalAlpha = 1 - day; c.save(); c.beginPath(); c.rect(mx - 40 * k, my - 40 * k, 80 * k, 80 * k); c.arc(mx + 11 * k, my - 7 * k, 22 * k, 0, 7); c.clip('evenodd'); disc(c, mx, my, 26 * k, '#f6edcf'); c.restore(); c.globalAlpha = 1;
      if (day > 0) for (const [r, hue] of [[1.02, 'rgba(214,92,96,.16)'], [0.74, 'rgba(240,132,88,.24)'], [0.47, 'rgba(250,176,96,.4)'], [0.22, '#ffd98a']]) { c.save(); c.beginPath(); c.rect(0, 0, W, horizon); c.clip(); disc(c, W * 0.72, horizon - 6 * k, r * horizon * 0.96 * day, hue); c.restore(); }
      c.fillStyle = '#18215a'; c.beginPath(); c.moveTo(0, horizon); for (let x = 0; x <= W + 60; x += 60) c.lineTo(x, horizon - (26 + Math.sin(x / 190) * 16 + Math.sin(x / 71) * 6) * k); c.lineTo(W, horizon + 2); c.fill();
      c.fillStyle = '#1f2f7a'; c.fillRect(0, horizon, W, H); c.fillStyle = `rgba(240,140,96,${0.3 * day})`; c.fillRect(0, horizon, W, 60 * k); for (let n = 0; n < 34; n++) { const y = horizon + (10 + hash(n, 5) * (H - horizon)), x = ((hash(n) * W + t * (6 + hash(n, 1) * 8)) % (W + 120)) - 60; c.fillStyle = 'rgba(170,196,255,.16)'; c.fillRect(x, y, (30 + hash(n, 2) * 60) * k, 2); } c.fillStyle = `rgba(246,237,207,${0.2 * (1 - day)})`; for (let n = 0; n < 8; n++) c.fillRect(mx - (34 - n * 3) * k + Math.sin(t * 1.5 + n) * 5, horizon + (8 + n * 15) * k, (68 - n * 6) * k, 3 * k);
      // Good enough: the reeds. The aim: the other shore, with a lamp in the window.
      const rx = at(6.45); for (let n = 0; n < 9; n++) { const x = rx + (n - 4) * 7 * k, h = (46 + hash(n, 8) * 34) * k, b = Math.sin(t * 1.2 + n) * 3 * k; line(c, [[x, Y + 16 * k], [x + b, Y + 16 * k - h]], '#4f8f6b', 3 * k); if (n % 2) line(c, [[x + b, Y + 14 * k - h], [x + b, Y + 30 * k - h]], '#8a5a34', 6 * k); }
      c.fillStyle = '#2f6b57'; c.beginPath(); c.moveTo(W, Y - 26 * k); c.quadraticCurveTo(x1 + 30 * k, Y - 30 * k, x1, Y + 14 * k); c.lineTo(W, Y + 40 * k); c.fill(); if (!small) { box2(c, x1 + 58 * k, Y - 74 * k); }
      const tag = (s, x, y) => words(c, s, x, y, (small ? 14 : 16) * k, 'rgba(255,255,255,.86)', { weight: 500 }); tag('Good enough', rx, Y + 44 * k); words(c, small ? 'The aim' : 'The aim: the other side', W - 18 * k, Y + 66 * k, (small ? 14 : 16) * k, 'rgba(255,255,255,.86)', { weight: 500, align: 'right' });
      // What helped so far stays on the water as a flag.
      TRIES.forEach((x, n) => { const shown = n < i || u >= MORNING || (n === i && age > (x.hops + 2) * HOP) ? 1 : 0; if (!shown || !(x.gain || x.first)) return; const px = at(x.hops), b = Math.sin(t * 1.8 + n) * 2.5 * k, h = (small ? 74 + (n % 4) * 14 : 96) * k; line(c, [[px, Y + 6 * k + b], [px, Y - h + b]], '#f3efe4', 3 * k); oval(c, px, Y + 7 * k + b, 11 * k, 5 * k, '#e0523f'); poly(c, [[px, Y - h + b], [px + 34 * k, Y - h + 10 * k + b], [px, Y - h + 20 * k + b]], x.gain ? '#f4b942' : '#cfd6ea'); if (!x.first) words(c, `+${x.gain}`, px + (small ? 2 : 0), Y - h - 14 * k + b, (small ? 15 : 18) * k, '#ffd98a', { weight: 700 }); });
      // A duck that has the lake to itself, more or less.
      const dive = ease((age > 0 ? Math.sin(clamp(age / 1.3) * Math.PI) : 0) * 1.6), dx = at(small ? 2.6 : 5) + Math.sin(t * 0.3) * 16 * k, dy = Y + (small ? 40 : 58) * k; c.save(); c.translate(dx, dy); c.scale(k, k); oval(c, 0, 0, 21, 10, '#e9e4d6'); poly(c, [[-18, -4], [-32, -13], [-16, 4]], '#e9e4d6'); c.translate(15, -5 + dive * 9); disc(c, 0, -9, 8, '#2f8a5c'); poly(c, [[6, -11], [17, -7], [6, -5]], '#f4b942'); disc(c, 2, -11, 1.5, '#111'); c.restore(); c.fillStyle = '#1f2f7a'; c.fillRect(dx - 40 * k, dy + 6 * k, 80 * k, 8 * k);
      if (mine) stone(c, mine.hops, mine.age - 0.35, 1 - ease((mine.age - 3.4) / 0.7)); else if (u < MORNING) stone(c, TRIES[i].hops, age, 1 - ease((age - 1.7) / 0.35)); else stone(c, 9, DONE, 0.9);
      // The jetty, who throws, and you in the morning.
      c.fillStyle = '#2f6b57'; c.beginPath(); c.moveTo(0, Y - 18 * k); c.quadraticCurveTo(70 * k, Y - 22 * k, 110 * k, Y + 22 * k); c.lineTo(0, H); c.fill(); for (const x of [70, 128, 186]) if (x * k < x0) line(c, [[x * k, Y - 14 * k], [x * k, Y + 24 * k]], '#5d3a28', 8 * k); line(c, [[0, Y - 16 * k], [x0 - 30 * k, Y - 16 * k]], '#8a5a3a', 11 * k); const who = mine ? 'you' : 'claude', wind = mine ? mine.age : u < MORNING ? age + 0.45 : 9, throwing = wind < 0.5, px = small ? 38 * k : x0 - 74 * k; if (who === 'you') c.drawImage(maya, px - 39 * k, Y - 176 * k, 78 * k, 156 * k); if (!(who === 'you' && small)) robot(c, 'claude', who === 'you' ? px - 76 * k : px, Y - 21 * k, (small ? 84 : 96) * k, faces, { legs: true, lean: throwing && who !== 'you' ? -0.12 : 0, arms: [[px - (throwing ? 44 : 30) * k - (who === 'you' ? 76 * k : 0), Y - (throwing ? 76 : 48) * k], [px + (wind < 1 && who !== 'you' ? 42 : 26) * k - (who === 'you' ? 76 * k : 0), Y - (throwing ? 50 : 62) * k]] }); if (day > 0.5 && !mine && !small) { c.globalAlpha = (day - 0.5) * 2; c.drawImage(maya, px - 124 * k, Y - 176 * k, 78 * k, 156 * k); c.globalAlpha = 1; box3(c, px - 56 * k, Y - 112 * k); }
    },
  };
  const box2 = (c, x, y) => { c.fillStyle = '#8a4f3c'; c.fillRect(x, y, 62 * k, 48 * k); poly(c, [[x - 8 * k, y], [x + 31 * k, y - 30 * k], [x + 70 * k, y]], '#5d3228'); c.fillStyle = '#ffd98a'; c.fillRect(x + 12 * k, y + 14 * k, 16 * k, 16 * k); };
  /** A cup of coffee. */
  const box3 = (c, x, y) => { c.fillStyle = '#fffaf0'; c.beginPath(); c.roundRect(x, y, 17 * k, 18 * k, [2, 2, 6, 6]); c.fill(); c.strokeStyle = '#fffaf0'; c.lineWidth = 3 * k; c.beginPath(); c.arc(x + 18 * k, y + 8 * k, 5 * k, -1.5, 1.5); c.stroke(); };
  return run(scene);
}
