// Hot tubs in the snow, one for each of your computers. Every agent that gets in makes the water rise. At the mark a tub is full: whoever is
// in it stays, and the next one walks on to another, or waits in a towel until somebody is finished and climbs out.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, clamp, ease, hash, lerp, run } from '../scene.js';
import { MIX, PAINT, logos } from './crowd.js';

/** `w` is how wide a tub is, `room` how many it carries. */
const TUBS = [{ name: 'Studio', w: 400, room: 9 }, { name: 'Mac mini', w: 262, room: 5 }, { name: 'MacBook', w: 186, room: 3 }];
const SAY = {
  room: '<b>As many as fit.</b> Every agent finds a place by itself.', full: (n, m) => `<b>${n} is full.</b> The next one goes to ${m}.`,
  wait: '<b>Waits for room.</b> All three are full, and nobody has to get out.', out: '<b>One has finished.</b> There’s room for the next.',
};

export const html = `<div class="sw-tu"><canvas aria-hidden="true"></canvas>${TUBS.map((t) => `<p class="sw-tu__n"><b>${t.name}</b><span>${t.room} agents, full</span></p>`).join('')}
  <div class="sw-tu__f"><div class="sw-k"><button type="button" class="sw-go">Send two more</button><button type="button">Somebody’s finished</button></div><p class="sw-say ed-reserve"><span role="status">${SAY.wait}</span>${reserveHTML([SAY.wait, SAY.room, SAY.full('Mac mini', 'MacBook'), SAY.out])}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw-tu'), canvas = el.querySelector('canvas'), names = [...el.querySelectorAll('.sw-tu__n')], [more, done] = el.querySelectorAll('button'), says = el.querySelector('.sw-say span');
  let W, H, k, ground, marks, phone, tubs = [], folk = [], now = 0, n = 0, held = false, snow = [], hills = []; const DEEP = 104;
  const tell = (text) => { if (says.innerHTML !== text) says.innerHTML = text; };
  const fill = (b) => folk.filter((a) => a.tub === b && a.is !== 'out').length, level = (b) => 0.5 + 0.44 * (b.load / b.room);
  const someone = (x, extra) => ({ e: MIX[n % MIX.length], n: n++, x, y: 0, to: 0, k: 0, is: 'walk', tub: null, ...extra });
  const seat = (b, i) => b.x + ((((i * 2) % b.room) + 0.5) / b.room - 0.5) * (b.wide - 44 * k);
  function enter(a, b) { const taken = folk.filter((o) => o.tub === b && o.is !== 'out').map((o) => o.i); a.i = [...Array(b.room).keys()].find((i) => !taken.includes(i)); a.tub = b; a.is = 'jump'; a.k = 0; a.x0 = a.x; const next = tubs[tubs.indexOf(b) + 1]; if (fill(b) === b.room) tell(next ? SAY.full(b.name, next.name) : SAY.wait); }
  /** Where somebody stands who found every tub full. */
  const queue = (i) => (phone ? W * 0.5 + (i - 1.5) * 58 * k : tubs[2].x + tubs[2].wide / 2 + (60 + i * 46) * k);
  function send(many) { if (folk.filter((a) => a.is === 'wait' || a.is === 'walk').length > 5) return; for (let i = 0; i < many; i++) folk.push(someone(-40 - i * 84 * k)); }
  function finish() { const inside = folk.filter((a) => a.is === 'in'); if (!inside.length) return; const waits = folk.some((a) => a.is === 'wait'), full = inside.filter((a) => !waits || fill(a.tub) === a.tub.room), a = full[Math.floor(hash(n + inside.length, 9) * full.length)] ?? inside[0]; a.is = 'out'; a.k = 0; a.x0 = a.x; tell(SAY.out); }
  more.onclick = () => { held = true; if (STILL) { folk.push(someone(queue(folk.filter((a) => a.is === 'wait').length), { is: 'wait' })); tell(SAY.wait); scene.redraw(); } else send(2); };
  done.onclick = () => { held = true; finish(); if (STILL) { const gone = folk.findIndex((a) => a.is === 'out'), b = folk[gone].tub; folk.splice(gone, 1); const next = folk.find((a) => a.is === 'wait'); if (next) { enter(next, b); next.is = 'in'; next.x = seat(b, next.i); tell(SAY.out); } folk.filter((a) => a.is === 'wait').forEach((a, i) => { a.x = queue(i); }); tubs.forEach((t) => { t.load = fill(t); }); scene.redraw(); } };
  const disc = (c, a, x, y, r) => { c.fillStyle = '#fff8ec'; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); c.drawImage(marks[a.e], x - r * 0.62, y - r * 0.62, r * 1.24, r * 1.24); };
  /** Somebody on dry land: a towel, two bare feet, and cold when there is nothing to do but wait. */
  function walker(c, a, x, y, step, cold) {
    const r = 17 * k, shake = cold ? Math.sin(now * 34 + a.n) * 0.9 : 0, hop = Math.abs(Math.sin(step)) * 4 * k; c.strokeStyle = '#f3b48f'; c.lineWidth = 5 * k; c.lineCap = 'round'; for (const s of [-1, 1]) { const f = cold ? (Math.floor(now * 2.4 + a.n) % 2 ? s > 0 : s < 0) * 6 * k : Math.max(0, Math.sin(step + (s > 0 ? Math.PI : 0))) * 8 * k; c.beginPath(); c.moveTo(x + s * 6 * k, y - 14 * k); c.lineTo(x + s * 6 * k, y - f); c.lineTo(x + s * 6 * k + 6 * k, y - f); c.stroke(); }
    c.fillStyle = PAINT[a.e] === '#2b2926' ? '#3f8f86' : PAINT[a.e]; c.beginPath(); c.roundRect(x - 15 * k + shake, y - 46 * k - hop, 30 * k, 34 * k, [12 * k, 12 * k, 5 * k, 5 * k]); c.fill(); c.fillStyle = 'rgba(255,255,255,.55)'; c.fillRect(x - 15 * k + shake, y - 21 * k - hop, 30 * k, 4 * k); disc(c, a, x + shake, y - 60 * k - hop, r);
  }
  function tub(c, b, front) {
    const l = b.x - b.wide / 2, top = ground - DEEP * k, water = ground - 8 * k - (DEEP - 14) * k * level(b) + Math.sin(now * 2 + b.x) * 1.2;
    if (!front) { c.fillStyle = 'rgba(70,60,120,.2)'; c.beginPath(); c.ellipse(b.x, ground + 3 * k, b.wide / 2 + 18 * k, 10 * k, 0, 0, TAU); c.fill(); c.fillStyle = '#6b4128'; c.beginPath(); c.roundRect(l, top - 6 * k, b.wide, DEEP * k + 6 * k, [4, 4, 14 * k, 14 * k]); c.fill(); return; }
    // The front is cut open, so that you see how far it is filled.
    c.save(); c.beginPath(); c.roundRect(l + 9 * k, top - 40 * k, b.wide - 18 * k, DEEP * k + 32 * k, [0, 0, 9 * k, 9 * k]); c.clip(); c.fillStyle = 'rgba(82,190,206,.72)'; c.beginPath(); c.moveTo(l, ground); for (let x = 0; x <= b.wide; x += 12) c.lineTo(l + x, water + Math.sin(x * 0.06 + now * 2.6) * 1.8 * k); c.lineTo(l + b.wide, ground); c.fill(); c.fillStyle = 'rgba(255,255,255,.5)'; for (let i = 0; i < b.room * 3; i++) { const q = (now * 0.5 + hash(i, b.x)) % 1; c.beginPath(); c.arc(l + 16 * k + hash(i, 3) * (b.wide - 32 * k), lerp(ground - 12 * k, water, q), 2.2 * k, 0, TAU); c.fill(); } c.restore();
    // Staves and hoops up to the window.
    const wall = 47 * k, planks = Math.round(b.wide / (24 * k)); c.save(); c.beginPath(); c.roundRect(l - 2 * k, ground - wall, b.wide + 4 * k, wall + 3 * k, [0, 0, 15 * k, 15 * k]); c.clip(); for (let i = 0; i < planks; i++) { c.fillStyle = ['#c07a45', '#b66f3c', '#c98450'][(i * 2 + b.room) % 3]; c.fillRect(l - 2 * k + (i * (b.wide + 4 * k)) / planks, ground - wall, (b.wide + 4 * k) / planks + 1, wall + 4); } c.fillStyle = '#5d5a72'; for (const y of [12, 36]) c.fillRect(l - 3 * k, ground - y * k, b.wide + 6 * k, 5 * k); c.restore(); c.fillStyle = '#b66f3c'; for (const x of [l - 3 * k, l + b.wide - 9 * k]) { c.beginPath(); c.roundRect(x, top - 10 * k, 12 * k, (DEEP + 10) * k, 4 * k); c.fill(); }
    // The mark.
    const y = ground - 8 * k - (DEEP - 14) * k * 0.94, on = fill(b) >= b.room; c.strokeStyle = on ? '#ff5b4a' : 'rgba(255,255,255,.75)'; c.lineWidth = (on ? 3.4 : 2) * k; c.setLineDash([7 * k, 6 * k]); c.beginPath(); c.moveTo(l + 12 * k, y); c.lineTo(l + b.wide - 12 * k, y); c.stroke(); c.setLineDash([]); if (on) { c.fillStyle = 'rgba(255,255,255,.9)'; const q = (now * 1.1 + b.x) % 1; c.fillRect(l + b.wide + 1 * k, lerp(top, ground - 6 * k, q), 3 * k, 8 * k); }
  }
  const scene = { el, canvas, still: 5, threshold: 0.3,
    async layout(w, h, small, dpr) {
      W = w; H = h; phone = small; k = small ? 0.72 : clamp(W / 1420, 0.8, 1.3); marks = await logos(MIX, 46 * dpr, (e) => PAINT[e]); ground = H - (small ? 104 : 88) * k; const old = tubs;
      let x = small ? 0 : W / 2 - 560 * k; tubs = TUBS.map((t, i) => { const b = old[i] ?? { ...t, load: 0 }; b.wide = (small ? [176, 108, 74][i] / 0.72 : t.w) * k; if (small) { b.x = [W * 0.27, W * 0.63, W * 0.88][i]; } else { b.x = x + b.wide / 2; x += b.wide + 92 * k; } return b; });
      if (!folk.length) { const start = STILL ? [9, 5, 3] : [8, 3, 2]; tubs.forEach((b, i) => { for (let j = 0; j < start[i]; j++) { const a = someone(0, { tub: b, i: j, is: 'in' }); a.x = seat(b, j); folk.push(a); } b.load = start[i]; }); if (STILL) for (let i = 0; i < 2; i++) folk.push(someone(queue(i), { is: 'wait' })); }
      folk.forEach((a) => { if (a.is === 'in') a.x = seat(a.tub, a.i); }); snow = Array.from({ length: Math.round(W / 16) }, (_, i) => [hash(i, 1), hash(i, 2), hash(i, 3)]);
      hills = [0, 1].map((r) => Array.from({ length: Math.ceil(W / 60) + 2 }, (_, i) => [i * 60, (r ? 0.5 : 0.24) * ground + (Math.sin(i * 0.52 + r * 2) * 34 + Math.sin(i * 1.13 + r) * 18 + (i % 2 ? -12 : 10) * (1 - r)) * k]));
      names.forEach((p, i) => { p.style.transform = `translate(${tubs[i].x.toFixed(1)}px, ${(ground + 24 * k).toFixed(1)}px) translateX(-50%)`; });
    },
    frame(c, t, dt) {
      now = t; if (!held && !STILL) { const u = t % 18, w = u - dt; for (const [s, what] of [[0.3, 2], [1.7, 2], [3.4, 2], [8.8, 0], [10.4, 0], [12, 0], [13.6, 0], [15, 0], [16.4, 0]]) if (w < s && u >= s) { if (what) send(what); else finish(); } }
      c.fillStyle = '#f0a98a'; c.fillRect(0, 0, W, H); c.fillStyle = '#ffd9a8'; c.beginPath(); c.arc(W * 0.8, ground * 0.36, 38 * k, 0, TAU); c.fill(); hills.forEach((row, r) => { c.fillStyle = r ? '#7d6aa6' : '#c98aa3'; c.beginPath(); c.moveTo(0, H); row.forEach((p) => c.lineTo(...p)); c.lineTo(W, H); c.fill(); });
      for (let i = 0; i < W / 74; i++) { const x = i * 74 + hash(i, 8) * 46, s = (0.7 + hash(i, 9) * 0.7) * k; c.fillStyle = '#4d4680'; for (const [y, w] of [[0, 30], [-24, 24], [-46, 17]]) { c.beginPath(); c.moveTo(x - w * s, ground - 34 * k + y * s); c.lineTo(x, ground - 34 * k + (y - 42) * s); c.lineTo(x + w * s, ground - 34 * k + y * s); c.fill(); } }
      c.fillStyle = '#f3eefb'; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 40; x += 40) c.lineTo(x, ground - (30 + Math.sin(x * 0.006 + 1) * 10) * k); c.lineTo(W, H); c.fill();
      // Everybody takes the next step.
      const waiting = folk.filter((a) => a.is === 'wait'); let line = 0;
      for (const a of folk) {
        if (a.is === 'walk') { const free = tubs.find((b) => fill(b) < b.room && b.x - b.wide / 2 - 26 * k >= a.x - 4), goal = free && !waiting.length ? free.x - free.wide / 2 - 26 * k : queue(waiting.length + line), speed = 250 * k; if (!free) line += 1; a.x += Math.min(speed * dt, Math.max(0, goal - a.x)); if (goal - a.x < 1) { if (free && !waiting.length) enter(a, free); else a.is = 'wait'; } }
        if (a.is === 'wait') { const i = waiting.indexOf(a), free = i === 0 && tubs.find((b) => fill(b) < b.room), goal = free ? free.x + (free.x > a.x ? -1 : 1) * (free.wide / 2 + 26 * k) : queue(Math.max(0, i)); const d = goal - a.x; a.x += clamp(d, -300 * k * dt, 300 * k * dt); a.go = Math.abs(d) > 2; if (free && !a.go) enter(a, free); }
        if (a.is === 'jump') { a.k += dt / 0.62; if (a.k >= 1) { a.is = 'in'; a.x = seat(a.tub, a.i); a.tub.splash = 1; } }
        if (a.is === 'out') { a.k += dt / 0.7; if (a.k > 1) a.x += 230 * k * dt; }
      }
      folk = folk.filter((a) => a.x < W + 60);
      for (const b of tubs) { b.load = STILL ? fill(b) : lerp(b.load, folk.filter((a) => a.tub === b && a.is === 'in').length, 1 - Math.exp(-dt * 5)); b.splash = Math.max(0, (b.splash || 0) - dt * 1.7); const full = fill(b), text = full >= b.room ? `${full} agents, full` : `${full} agents`, node = names[tubs.indexOf(b)]; if (node.lastElementChild.textContent !== text) node.lastElementChild.textContent = text; node.toggleAttribute('data-full', full >= b.room); }
      for (const b of tubs) tub(c, b, false);
      const land = (b) => (b ? ground - 8 * k - (DEEP - 14) * k * level(b) - 9 * k : ground);
      for (const a of folk) if (a.is === 'in') { const y = land(a.tub) + Math.sin(t * 1.8 + a.n) * 2 * k; c.fillStyle = '#f3b48f'; c.beginPath(); c.roundRect(a.x - 14 * k, y + 12 * k, 28 * k, 34 * k, 12 * k); c.fill(); disc(c, a, a.x, y - (a.i % 2) * 5 * k, 17.5 * k); }
      for (const b of tubs) tub(c, b, true);
      // Steam, and what a jump throws up.
      for (const b of tubs) { for (let i = 0; i < b.room; i++) { const q = (t * 0.22 + hash(i, b.room)) % 1; c.fillStyle = `rgba(255,255,255,${(0.34 * Math.sin(q * Math.PI)).toFixed(3)})`; c.beginPath(); c.arc(b.x + (hash(i, 4) - 0.5) * b.wide * 0.86 + Math.sin(t + i) * 7 * k, ground - (DEEP + 24 + q * 92) * k, (7 + q * 13) * k, 0, TAU); c.fill(); } if (b.splash > 0) for (let i = 0; i < 14; i++) { const q = 1 - b.splash, s = (hash(i, 6) - 0.5) * 2; c.fillStyle = '#d8f4f7'; c.beginPath(); c.arc(b.x + s * (b.wide * 0.3 + q * 40 * k), land(b) - (Math.sin(q * Math.PI) * (40 + hash(i, 7) * 50)) * k, 3.4 * k, 0, TAU); c.fill(); } }
      for (const a of folk) {
        if (a.is === 'jump') { const q = ease(a.k), x = lerp(a.x0, seat(a.tub, a.i), q), y = lerp(ground, land(a.tub) + 30 * k, q) - Math.sin(q * Math.PI) * 120 * k; c.fillStyle = '#f3b48f'; c.beginPath(); c.roundRect(x - 13 * k, y - 42 * k, 26 * k, 34 * k, 12 * k); c.fill(); disc(c, a, x, y - 56 * k, 17.5 * k); }
        else if (a.is === 'out') { if (a.k < 1) { const q = ease(a.k), end = a.tub.x + a.tub.wide / 2 + 30 * k; a.x = lerp(a.x0, end, q); walker(c, a, a.x, lerp(land(a.tub) + 50 * k, ground + 12 * k, q) - Math.sin(q * Math.PI) * 78 * k, 0, false); } else walker(c, a, a.x, ground + 26 * k, t * 11, false); }
        else if (a.is === 'walk') walker(c, a, a.x, ground + 18 * k, t * 11 + a.n, false); else if (a.is === 'wait') walker(c, a, a.x, ground + 18 * k, a.go ? t * 11 : 0, !a.go);
      }
      c.fillStyle = '#fff'; for (const [x, y, s] of snow) { c.globalAlpha = 0.5 + 0.4 * s; c.beginPath(); c.arc((x * W + Math.sin(t * 0.7 + s * 20) * 16 + t * 8) % W, (y * H + t * (16 + s * 20)) % H, 1.4 + s * 1.5, 0, TAU); c.fill(); } c.globalAlpha = 1;
    } };
  if (!STILL) tell(SAY.room);
  return run(scene);
}
