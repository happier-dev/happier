// A lighthouse at night. Its beam goes round over everything you run, and each thing answers when the light is on it. When one of them
// is in trouble the beam stays there, one message lands at the foot of the tower, and by the time you read it the reason is in it.
// Press a thing and the light turns to it.
import { mark } from '../markup.js';
import { STILL, TAU, clamp, ease, hash, isDark, run, set } from '../scene.js';
import { box, dot, line, shape, turn } from './paint.js';

/** `x` in hundredths of the screen from the tower, `y` in pixels from its foot: behind it is above, in front of it is below. */
const THINGS = [
  { x: -40, y: -62, name: 'rye.example.com', says: 'Answers in 142 ms' },
  { x: -18, y: -128, name: 'Certificate', says: '58 days left' },
  { x: -25, y: -4, name: 'Staging', says: 'Answers in 0.2 s' },
  { x: -38, y: 78, name: 'Nightly backup', says: 'Called at 3:02' },
  { x: 17, y: -132, name: 'DNS record', says: 'Points to your server' },
  { x: 41, y: -84, name: 'Database port', says: 'Open, 3 ms' },
  { x: 27, y: -14, name: 'Checkout', says: 'Answers in 310 ms', bad: 'Takes 2.4 s' },
  { x: 39, y: 74, name: 'hetzner-fsn1', says: '61 GB free' },
];
const BAD = 6, T = { bad: 4.5, twice: 6.2, looks: 7.6, knows: 11, over: 19, lap: 23.5 }, TURN = 9, FLAT = 0.24, SETTLED = 12;
const CARD = {
  ok: ['Everything answers', 'Quiet', 'Eight checks in this example. Nobody is woken up for good news.'],
  bad: ['Checkout is slow', '3:12', 'It takes 2.4 seconds. Your limit is 800 ms. Happier looks again before it says anything.'],
  looks: ['Checkout is slow', '3:12', 'One message, on your phone. Claude Code is already reading the slow request and the last release.'],
  knows: ['Checkout is slow. Here’s why', '3:15', 'Since version 1.4.2, one database query takes 1.8 of the 2.4 seconds. A fix is ready for you to read.'],
};
const words = ([title, time, text]) => `<p class="bm__w"><b>${title}</b><span class="tnum">${time}</span></p><p class="bm__d">${text}</p>`;

export const html = `<div class="bm"><canvas aria-hidden="true"></canvas><div class="bm__k" role="group" aria-label="What Happier watches in this example. Press one to check it now">${THINGS.map((p, i) => `<button type="button" style="--x:${p.x};--y:${p.y}"${i === BAD ? ' data-s="bad"' : ''}><b><i></i>${p.name}</b><span>${p.bad || p.says}</span></button>`).join('')}</div>
  <div class="bm__c card" data-s="you" data-agent>${mark('claude')}<div aria-live="polite">${words(CARD.knows)}</div><a class="go" href="#vantage-trace">See what it found</a></div></div>`;

export function mount(host) {
  const el = host.querySelector('.bm'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('.bm__k button')], card = el.querySelector('.bm__c'), [title, time, text] = ['.bm__w b', '.bm__w span', '.bm__d'].map((q) => card.querySelector(q)), go = card.querySelector('a');
  let W, H, cx, foot, lamp, k, P, angle = [], range = [], reach = 0, phi = 0, chosen = -1, until = 0, fresh = [], shown = '', glints = [];
  const spot = (a, r) => [cx + r * Math.cos(a), foot + r * Math.sin(a) * FLAT];
  const say = (key, lines) => { if (key === shown) return; shown = key; set(title, lines[0]); set(time, lines[1]); set(text, lines[2]); };
  const scene = {
    el, canvas, still: SETTLED, threshold: 0.15,
    layout(w, h, phone) {
      W = w; H = h; cx = W / 2; k = phone ? 0.78 : clamp(W / 1500, 0.8, 1.1); const at = keys[0].parentElement.getBoundingClientRect(), top = canvas.getBoundingClientRect().top; foot = at.top - top + parseFloat(getComputedStyle(el).getPropertyValue('--foot')); lamp = foot - 150 * k;
      const labels = [...keys, card].map((n) => n.getBoundingClientRect()); glints = Array.from({ length: phone ? 110 : 250 }, (_, i) => { const a = hash(i, 1) * TAU, [x, y] = spot(a, (0.1 + hash(i, 2) * 0.62) * Math.max(W, 900)); return { i, a, x, y, wide: 6 + hash(i, 3) * 16 + (y - foot) * 0.03 }; }).filter(({ x, y }) => x > -20 && x < W + 20 && y < H && !labels.some((r) => x > r.left - 22 && x < r.right + 22 && y > r.top - top - 2 && y < r.bottom - top + 2));
      const places = keys.map((b) => { const r = b.getBoundingClientRect(); return r.width ? [r.left + r.width / 2 - cx, (r.top + r.height / 2 - top - foot) / FLAT] : [0, -1]; }); angle = places.map(([x, y]) => Math.atan2(y, x)); range = places.map(([x, y]) => (y === -1 ? 0 : Math.hypot(x, y))); if (!fresh.length) { fresh = THINGS.map(() => -9); phi = angle[BAD] - Math.PI; }
      P = isDark() ? { beam: '255,206,128', lit: '#ffd58c', wall: '#d9cfc0', shade: '#a89d8d', band: '#a8472a', dark: '#2a2521', rock: '#1d1a17', rock2: '#29251f', sea: '255,214,150', faint: '180,180,200' } : { beam: '240,150,20', lit: '#f7b544', wall: '#eceef3', shade: '#cdd2dd', band: '#c4532f', dark: '#3b3f49', rock: '#c9ccd4', rock2: '#d9dbe1', sea: '190,110,10', faint: '60,70,100' };
    },
    frame(c, now, dt) {
      if (!STILL && now > T.lap) { scene.restart(); now = 0; }
      const t = now, trouble = t >= T.bad && t < T.over, fast = performance.now(); if (chosen >= 0 && fast > until) chosen = -1;
      const goal = chosen >= 0 ? angle[chosen] : trouble ? angle[BAD] : angle[BAD] + (TAU * (t < T.bad ? t - T.bad : t - T.over)) / TURN;
      phi = STILL ? goal : phi + turn(phi, goal) * Math.min(1, dt * (chosen >= 0 ? 5 : 9));
      let sum = 0.004 * W * 0.4, all = 0.004; range.forEach((r, i) => { if (!r) return; const near = Math.exp(-((turn(angle[i], phi) / 0.15) ** 2)); sum += near * r; all += near; }); reach = sum / all;

      // The water: short glints that wake where the light passes.
      for (const { i, a, x, y, wide } of glints) { const lit = Math.exp(-((turn(a, phi) / 0.2) ** 2) - (((y - foot) / Math.sin(a) / FLAT - reach) / 260) ** 2); c.fillStyle = lit > 0.03 ? `rgba(${P.sea},${(0.07 + lit * 0.6).toFixed(3)})` : `rgba(${P.faint},.11)`; c.fillRect(x - wide / 2 + (STILL ? 0 : Math.sin(t * 0.9 + i) * 4), y, wide, 1.6); }
      // The beam: a soft cone that ends in a pool of light on the thing it is turned to, drawn behind the tower or in front of it.
      const front = Math.sin(phi) > 0, beam = () => {
        const [x, y] = spot(phi, reach), dx = x - cx, dy = y - lamp, far = Math.hypot(dx, dy) || 1, nx = -dy / far, ny = dx / far, g = c.createRadialGradient(cx, lamp, 4, cx, lamp, far * 1.12); g.addColorStop(0, `rgba(${P.beam},.42)`); g.addColorStop(0.4, `rgba(${P.beam},.13)`); g.addColorStop(1, `rgba(${P.beam},.085)`); c.fillStyle = g;
        for (const m of [1.3, 1.02, 0.76, 0.5]) { const rx = 104 * m * k, ry = 36 * m * k, e = Math.hypot(rx * nx, ry * ny), qx = (rx * rx * nx) / e, qy = (ry * ry * ny) / e; c.beginPath(); c.moveTo(cx, lamp); c.lineTo(x - qx, y - qy); c.lineTo(x + qx, y + qy); c.closePath(); c.moveTo(x + rx, y); c.ellipse(x, y, rx, ry, 0, 0, TAU); c.fill(); }
      };
      if (!front) beam();
      const w = 25 * k, up = foot - lamp - 20 * k, top = lamp + 14 * k, wide = (v) => w * (0.56 + 0.44 * v);
      shape(c, [[cx - 170 * k, foot + 26 * k], [cx - 120 * k, foot + 4 * k], [cx - 74 * k, foot - 4 * k], [cx - 30 * k, foot - 15 * k], [cx + 44 * k, foot - 12 * k], [cx + 96 * k, foot + 2 * k], [cx + 150 * k, foot + 12 * k], [cx + 186 * k, foot + 26 * k]], P.rock); shape(c, [[cx - 96 * k, foot + 26 * k], [cx - 52 * k, foot + 4 * k], [cx + 8 * k, foot - 2 * k], [cx + 72 * k, foot + 12 * k], [cx + 100 * k, foot + 26 * k]], P.rock2);
      for (let i = 0; i < 5; i++) { const a = i / 5, b = (i + 1) / 5, y0 = top + up * a, y1 = top + up * b; shape(c, [[cx - wide(a), y0], [cx + wide(a), y0], [cx + wide(b), y1], [cx - wide(b), y1]], i % 2 ? P.band : P.wall); shape(c, [[cx + wide(a) * 0.35, y0], [cx + wide(a), y0], [cx + wide(b), y1], [cx + wide(b) * 0.35, y1]], i % 2 ? 'rgba(0,0,0,.16)' : P.shade); }
      box(c, cx - 5 * k, foot - 26 * k, 10 * k, 17 * k, P.dark, 5 * k); box(c, cx - 3 * k, top + up * 0.46, 6 * k, 9 * k, P.dark, 3 * k); box(c, cx - 21 * k, top - 3 * k, 42 * k, 5 * k, P.dark, 2);
      box(c, cx - 11 * k, lamp - 12 * k, 22 * k, 24 * k, P.lit, 3 * k); line(c, [[cx, lamp - 12 * k], [cx, lamp + 11 * k]], P.dark, 1.6 * k); shape(c, [[cx - 15 * k, lamp - 11 * k], [cx, lamp - 27 * k], [cx + 15 * k, lamp - 11 * k]], P.band); dot(c, cx, lamp - 28 * k, 2.6 * k, P.dark);
      if (front) beam();
      const flash = Math.max(0, Math.sin(phi)) ** 14; if (flash > 0.02) { const g = c.createRadialGradient(cx, lamp, 2, cx, lamp, 130 * k); g.addColorStop(0, `rgba(${P.beam},${0.7 * flash})`); g.addColorStop(1, `rgba(${P.beam},0)`); dot(c, cx, lamp, 130 * k, g); }

      keys.forEach((b, i) => {
        const near = Math.exp(-((turn(angle[i], phi) / 0.22) ** 2)); if (near > 0.5) fresh[i] = t; if (fresh[i] > t) fresh[i] = -9;
        const lit = STILL ? 1 : Math.max(near, 0.9 * Math.exp(-(t - fresh[i]) * 0.55)), bad = i === BAD && trouble, v = (bad ? 1 : 0.68 + 0.32 * lit).toFixed(2); if (b.litAt !== v) { b.litAt = v; b.style.opacity = v; }
        const s = bad ? 'bad' : ''; if ((b.dataset.s || '') !== s) b.dataset.s = s; if (i === BAD) set(b.lastElementChild, bad ? THINGS[i].bad : THINGS[i].says);
      });
      const step = !trouble ? 'ok' : t < T.twice + 1.4 ? 'bad' : t < T.knows ? 'looks' : 'knows', other = chosen >= 0 && !(chosen === BAD && trouble); if (other) say(`${chosen}`, [THINGS[chosen].name, 'Checked just now', `${THINGS[chosen].says}. The light turned there because you asked.`]); else say(step, CARD[step]);
      const mood = other || step === 'ok' ? 'ok' : step === 'knows' ? 'you' : 'bad'; if (card.dataset.s !== mood) card.dataset.s = mood; const busy = !other && (step === 'looks' || step === 'knows'); if (card.hasAttribute('data-agent') !== busy) card.toggleAttribute('data-agent', busy); const ready = mood === 'you'; if (go.inert === ready) go.inert = !ready;
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { chosen = i; until = performance.now() + 4200; scene.redraw(); }; });
  return run(scene);
}
