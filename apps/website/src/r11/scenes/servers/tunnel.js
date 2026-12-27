// The ground, cut open. The internet rains on it and nothing gets in; underneath, the servers are joined by paths only they use.
// Press who comes by, and see where they get.
import { STILL, TAU, clamp, ease, hash, isDark, press, run, set } from '../scene.js';

const icon = (name) => `<canvas data-dot-icon="${name}" data-size="34" aria-hidden="true"></canvas>`;
/** Where each room is, across and down, on a wide screen and on a phone. */
const ROOMS = [['dev-box', 'Your agents work here', 'agent', [0.13, 0.62], [0.26, 0.42]], ['shop-prod', 'Rye &amp; Co.', 'browser', [0.375, 0.5], [0.74, 0.38]], ['db-primary', 'PostgreSQL, port 5432', 'database', [0.625, 0.67], [0.73, 0.57]], ['home-server', 'Your Home and backups', 'homes', [0.87, 0.54], [0.26, 0.67]]];
const PATHS = [[0, 1], [1, 2], [2, 3], [0, 3]], SURFACE = 0.3, EVERY = 5.2;
const VISITS = [
  { name: 'A stranger', says: 'Nothing answers. No port is open, not even 22 for SSH.' },
  { name: 'Your shop', says: 'It reads its database over a private address, never over the internet.' },
  { name: 'You', says: 'You come in from your phone, over an encrypted path the server opened itself.' },
  { name: 'The nightly backup', says: 'It goes to your own computer at home, encrypted before it leaves.' },
];

export const html = `<div class="tn"><canvas aria-hidden="true"></canvas><p class="tn__p">${icon('phone')}<span>Your phone</span></p>
  <ul>${ROOMS.map(([name, what, art, [x, y], [px, py]]) => `<li style="--x:${x};--y:${y};--px:${px};--py:${py}">${icon(art)}<b>${name}</b><span>${what}</span></li>`).join('')}</ul>
  <div class="tn__f"><div class="tn__k" role="group" aria-label="Who comes by">${VISITS.map((v, i) => `<button type="button" aria-pressed="${i === 1}">${v.name}</button>`).join('')}</div><p aria-live="polite">${VISITS[1].says}</p></div></div>`;

export function mount(host) {
  const el = host.querySelector('.tn'), canvas = el.querySelector('canvas'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.tn__f > p'), rooms = [...el.querySelectorAll('li')]; let W, H, small, top, at, roads, phone, visit = STILL ? 1 : 0, since = 0, held = false, now = 0;
  const line = (a, b, sag) => Array.from({ length: 41 }, (_, i) => { const u = i / 40; return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * ease(u) + Math.sin(u * Math.PI) * sag]; });
  const walk = (points, u) => { const f = clamp(u) * (points.length - 1), i = Math.min(points.length - 2, Math.floor(f)), k = f - i; return [points[i][0] + (points[i + 1][0] - points[i][0]) * k, points[i][1] + (points[i + 1][1] - points[i][1]) * k]; };
  const trace = (c, points, width, stroke) => { c.strokeStyle = stroke; c.lineWidth = width; c.beginPath(); points.forEach(([x, y]) => c.lineTo(x, y)); c.stroke(); };
  const scene = {
    el, canvas, still: 0,
    layout(w, h, isPhone) {
      W = w; H = h; small = isPhone; top = H * SURFACE; at = ROOMS.map((r) => { const [x, y] = r[isPhone ? 4 : 3]; return [x * W, y * H]; }); phone = [W * (small ? 0.18 : 0.25), H * (small ? 0.1 : 0.13)];
      roads = PATHS.map(([a, b], i) => line(at[a], at[b], (i === 3 ? 0.13 : 0.05) * H * (small ? 0.3 : 1)));
    },
    frame(c, time) {
      now = time; const dark = isDark(), t = STILL ? EVERY * 0.4 : time - since; if (!STILL && t > EVERY) { since = time; if (!held) visit = (visit + 1) % VISITS.length; }
      const sky = dark ? '255,255,255' : '40,60,90', soil = '#241a13', room = '#3b2b1f', warm = '#ffbe5c', red = dark ? '#ef7f7f' : '#c8362b', surface = (x) => top + Math.sin(x * 0.006) * 7 + Math.sin(x * 0.017 + 1) * 3;
      // Rain, and where it ends.
      const drops = small ? 60 : 170; c.lineWidth = 1.2; for (let i = 0; i < drops; i++) { const speed = 0.55 + hash(i, 1) * 0.5, v = STILL ? hash(i, 2) : (time * speed + hash(i, 2)) % 1, x = hash(i, 3) * W, y1 = surface(x), y = v * 1.18 * y1; if (y < y1) { c.strokeStyle = `rgba(${sky},${(0.34 * Math.min(1, v * 3)).toFixed(3)})`; c.beginPath(); c.moveTo(x, Math.max(0, y - 15)); c.lineTo(x, y); c.stroke(); } else { const s = (v - 1 / 1.18) / (1 - 1 / 1.18); c.strokeStyle = `rgba(${sky},${(0.4 * (1 - s)).toFixed(3)})`; c.beginPath(); c.ellipse(x, y1, s * 11, s * 4, 0, Math.PI, TAU); c.stroke(); } }
      c.fillStyle = soil; c.beginPath(); c.moveTo(0, H); for (let x = 0; x <= W + 12; x += 12) c.lineTo(x, surface(x)); c.lineTo(W, H); c.fill();
      c.fillStyle = 'rgba(255,220,180,.04)'; for (let i = 0; i < (small ? 40 : 120); i++) { const x = hash(i, 11) * W, y = top + 26 + hash(i, 12) * (H - top); c.beginPath(); c.ellipse(x, y, 3 + hash(i, 13) * 8, 2 + hash(i, 14) * 4, hash(i, 15) * 3, 0, TAU); c.fill(); }
      c.lineCap = 'round'; c.lineJoin = 'round'; const shaft = line(phone, at[1], 0), below = shaft.filter(([x, y]) => y > surface(x) - 4);
      roads.forEach((r) => trace(c, r, small ? 16 : 30, room)); c.setLineDash([2, 9]); roads.forEach((r) => trace(c, r, 2, 'rgba(255,190,92,.42)')); c.setLineDash([]);
      if (visit === 2) { trace(c, below, small ? 9 : 14, room); c.setLineDash([2, 9]); trace(c, shaft, 2, dark ? 'rgba(255,190,92,.75)' : 'rgba(197,106,0,.8)'); c.setLineDash([]); }
      const u = t / EVERY, light = (points, from, to) => { const v = (u - from) / (to - from); if (v <= 0 || v >= 1) return; for (let i = 0; i < 12; i++) { const [x, y] = walk(points, ease(v) - i * 0.012); c.globalAlpha = (1 - i / 12) * Math.min(1, v * 8, (1 - v) * 5); c.fillStyle = warm; c.beginPath(); c.arc(x, y, (small ? 5 : 7.5) * (1 - i / 16), 0, TAU); c.fill(); } c.globalAlpha = 1; };
      if (visit === 0) {
        const x = at[2][0], y1 = surface(x), v = u / 0.3; c.fillStyle = red; for (const [n, dx] of [[0, 0], [0.26, -46], [0.5, 40]]) { const f = clamp(v - n), back = clamp(v - n - 1), y = back > 0 ? y1 - 9 - Math.sin(Math.min(1, back) * Math.PI) * 44 : ease(f) * (y1 - 9); if (v < n || back >= 1) continue; c.beginPath(); c.arc(x + dx + back * dx * 0.8, y, 8, 0, TAU); c.fill(); if (back > 0) { c.globalAlpha = 1 - back; c.strokeStyle = red; c.lineWidth = 2.5; c.beginPath(); c.ellipse(x + dx, y1, back * 60, back * 15, 0, Math.PI, TAU); c.stroke(); c.globalAlpha = 1; } }
      }
      if (visit === 1) { light(roads[1], 0.06, 0.38); light([...roads[1]].reverse(), 0.44, 0.78); }
      if (visit === 2) { light(shaft, 0.06, 0.4); light([...shaft].reverse(), 0.46, 0.8); }
      if (visit === 3) for (let i = 0; i < 5; i++) light(roads[2], 0.05 + i * 0.1, 0.42 + i * 0.1);
      at.forEach(([x, y], i) => { const [w, h] = small ? [142, 92] : [clamp(W * 0.19, 172, 218), 138], on = [[], [1, 2], [1], [2, 3]][visit].includes(i); c.fillStyle = on ? '#59402a' : room; c.beginPath(); c.roundRect(x - w / 2, y - h / 2, w, h, h * 0.42); c.fill(); if (rooms[i].hasAttribute('data-on') !== on) rooms[i].toggleAttribute('data-on', on); });
      press(keys, visit); set(says, VISITS[visit].says); el.dataset.v = visit;
    },
  };
  keys.forEach((b, i) => { b.onclick = () => { visit = i; held = true; since = now; scene.redraw(); }; });
  return run(scene);
}
