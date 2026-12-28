// Everything on one server as a heartbeat across the screen. Choose an update and see whose heart stops for a moment, before you install it.
import { STILL, isDark, press, run, set } from '../scene.js';

const BEATS = [['Rye &amp; Co.', 'The shop'], ['Worker', 'Emails and invoices'], ['PostgreSQL', 'The database'], ['Caddy', 'HTTPS'], ['Happier', 'Its own service']];
const UPDATES = [
  { name: 'Happier', stops: [4], says: 'Happier restarts. Your shop, the worker and the database keep going.', done: 'Updated. Nobody at the counter noticed.' },
  { name: 'Caddy', stops: [3], says: 'Caddy restarts. The rest keeps going.', done: 'Updated. HTTPS is back.' },
  { name: 'Docker', stops: [0, 1, 2], says: 'Docker takes its containers along: the shop, the worker and the database.', done: 'Updated. All three are back.' },
  { name: 'Linux kernel', stops: [], says: 'Nothing restarts. It counts from the next reboot, and that one asks you.', done: 'Installed. The reboot waits for your yes.' },
];
const EVERY = 7, GO = 3, STOP = 1.9, SPEED = 0.115;

export const html = `<div class="bt"><canvas class="bt__c" aria-hidden="true"></canvas><ul>${BEATS.map(([name, what], i) => `<li style="--i:${i}"><b>${name}</b><span>${what}</span></li>`).join('')}</ul>
  <div class="bt__f"><div class="bt__k" role="group" aria-label="Updates waiting">${UPDATES.map((u, i) => `<button type="button" aria-pressed="${!i}">${u.name}</button>`).join('')}</div><p aria-live="polite">${UPDATES[0].says}</p><button type="button" class="bt__go go">Install</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.bt'), rows = [...el.querySelectorAll('li')], states = rows.map((r) => r.lastElementChild), keys = [...el.querySelectorAll('.bt__k button')], says = el.querySelector('.bt__f > p'), go = el.querySelector('.bt__go'); let W, H, pitch, small, at = 0, since = 0, began = 0, held = false, now = 0;
  const gaps = BEATS.map(() => []);
  /** One heartbeat, from 0 to 1. */
  const pulse = (u) => (u < 0.1 ? -Math.sin(u / 0.1 * Math.PI) * 0.16 : u < 0.16 ? (u - 0.1) / 0.06 : u < 0.24 ? 1 - (u - 0.16) / 0.08 * 1.42 : u < 0.3 ? -0.42 + (u - 0.24) / 0.06 * 0.42 : u > 0.4 && u < 0.56 ? Math.sin((u - 0.4) / 0.16 * Math.PI) * 0.2 : 0);
  const scene = {
    el, canvas: el.querySelector('.bt__c'), still: 0, threshold: 0.25,
    layout(w, h, phone) { W = w; H = h; small = phone; pitch = h / BEATS.length; },
    frame(c, t) {
      now = t; if (!STILL) { if (!began && t - since > (held ? Infinity : GO)) began = t; if (began && !held && t - since > EVERY) { at = (at + 1) % UPDATES.length; since = t; began = 0; } }
      const u = UPDATES[at], busy = began && t - began < STOP, dark = isDark(), live = dark ? '90,211,140' : '23,115,63', warm = dark ? '255,190,92' : '197,106,0', nowX = small ? W - 28 : W * 0.7, tempo = (i) => 1.15 + i * 0.13;
      if (busy) u.stops.forEach((i) => { const g = gaps[i].at(-1); if (!g || g[1] < began) gaps[i].push([began, t]); else g[1] = t; });
      c.lineWidth = 2; c.lineJoin = 'round';
      BEATS.forEach((_, i) => {
        const y = pitch * (i + (small ? 0.72 : 0.5)), tall = pitch * (small ? 0.3 : 0.36), next = u.stops.includes(i) && !began, px = SPEED * 1000, quiet = (time) => gaps[i].some(([a, b]) => time > a && time < b);
        gaps[i] = gaps[i].filter(([, b]) => (t - b) * px < W + 60);
        // What has been: it runs out of the picture on the left. The lamp is now.
        let on = null; const flush = () => { if (on !== null) c.stroke(); };
        for (let x = 0; x <= nowX; x += 2) { const time = t - (nowX - x) / px, q = quiet(time), kind = q ? 1 : 0; if (kind !== on) { flush(); on = kind; c.beginPath(); c.strokeStyle = q ? `rgba(${warm},.9)` : `rgba(${live},.85)`; } const beat = q ? 0 : pulse((((time * tempo(i) + i * 0.37) % 1) + 1) % 1); c.lineTo(x, y - beat * tall); }
        flush(); const stopped = quiet(t - 0.001) || (busy && u.stops.includes(i)), size = 4.5 + (stopped ? 0 : 2.5 * Math.max(0, pulse((((t * tempo(i) + i * 0.37) % 1) + 1) % 1)));
        c.fillStyle = `rgb(${stopped ? warm : live})`; c.beginPath(); c.arc(nowX, y - (stopped ? 0 : pulse((((t * tempo(i) + i * 0.37) % 1) + 1) % 1) * tall), size, 0, 7); c.fill();
        const s = stopped ? 'stop' : next ? 'next' : ''; if (rows[i].dataset.s !== s) { rows[i].dataset.s = s; set(states[i], s === 'stop' ? 'Restarting' : s ? 'Will restart' : BEATS[i][1]); }
      });
      press(keys, at); set(says, began && !busy ? u.done : u.says); set(go, began ? (busy ? 'Installing…' : 'Installed') : 'Install'); go.inert = !!began;
    },
  };
  keys.forEach((key, i) => { key.onclick = () => { held = true; at = i; since = now; began = 0; scene.redraw(); }; });
  go.onclick = () => { held = true; began = STILL ? -99 : Math.max(now, 0.01); scene.redraw(); };
  return run(scene);
}
