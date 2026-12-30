// A wall of lights is your server, as wide as the screen. Press something and it moves in, with its own address, and more lights come on.
import { logo } from '../markup.js';
import { STILL, TAU, clamp, hash, ink, isDark, set, timeline } from '../scene.js';
import { LOCK } from './bakery.js';

const icon = (name) => `<canvas data-dot-icon="${name}" data-size="34" aria-hidden="true"></canvas>`;
/** `load` is the share of the server it takes, in hundredths; without an address it stays private. */
const APPS = [
  { id: 'rye', name: 'Rye &amp; Co.', art: icon('browser'), address: 'rye.example.com', load: 10 }, { id: 'postgres', name: 'PostgreSQL', art: logo('postgres'), load: 16 },
  { id: 'redis', name: 'Redis', art: logo('redis'), load: 6 }, { id: 'coder', name: 'Coder', art: logo('coder'), address: 'code.example.com', load: 20 },
  { id: 'mongodb', name: 'MongoDB', art: logo('mongodb'), load: 14 }, { id: 'adminer', name: 'Adminer', art: icon('database'), address: 'db.example.com', load: 4 },
  { id: 'telemetry', name: 'Telemetry', art: icon('pulse'), load: 7 }, { id: 'docker', name: 'Any Docker image', art: logo('docker'), address: 'app.example.com', load: 12 },
];
const SETTLED = 5, EVERY = 1.35;

export const html = `<div class="cl"><canvas class="cl__c" aria-hidden="true"></canvas><div class="cl__s"><div class="cl__h"><canvas data-dot-icon="server" data-size="40" aria-hidden="true"></canvas><p><b>A server you rent, or a computer at home</b><span>Linux · 4 cores · 8 GB of memory</span></p><p class="cl__g" data-ok><button type="button" inert>Fix 2 things</button><span>Security</span><b>A</b></p></div>
  <ul>${APPS.map((a, i) => `<li class="card"${i < SETTLED ? ' data-on' : ''}><span class="cl__m">${a.art}</span><b>${a.name}</b><small>${a.address ? LOCK + a.address : 'Private, for your apps only'}</small></li>`).join('')}</ul>
  <div class="cl__k" role="group" aria-label="What runs on the server">${APPS.map((a, i) => `<button type="button" aria-pressed="${i < SETTLED}">${a.name}</button>`).join('')}</div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.cl'), tiles = [...el.querySelectorAll('li')], keys = [...el.querySelectorAll('.cl__k button')], grade = el.querySelector('.cl__g'), fix = grade.querySelector('button'), canvas = el.querySelector('.cl__c'), c = canvas.getContext('2d'), on = new Set(STILL ? APPS.slice(0, SETTLED) : []);
  let held = false, safe = STILL, load = 0, step = -1;
  const show = () => { APPS.forEach((a, i) => { tiles[i].toggleAttribute('data-on', on.has(a)); keys[i].setAttribute('aria-pressed', String(on.has(a))); }); set(grade.querySelector('b'), safe ? 'A' : 'C'); grade.toggleAttribute('data-ok', safe); fix.inert = safe; };
  // The wall fills with the load, from the left. Lights blink on their own; between the rows a unit's edge stays dark.
  const draw = (dt) => {
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(1.5, devicePixelRatio || 1), now = STILL ? 0 : performance.now() / 1000, want = [...on].reduce((sum, a) => sum + a.load, 0) / 100, W = Math.round(w * dpr), H = Math.round(h * dpr);
    if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h); load += (want - load) * (STILL ? 1 : clamp(dt * 3));
    const pitch = w < 820 ? 11 : 13, columns = Math.ceil(w / pitch), rows = Math.floor(h / pitch), live = isDark() ? '90,211,140' : '23,115,63', off = ink(isDark() ? 0.09 : 0.1);
    for (let y = 0; y < rows; y++) {
      if (y % 6 === 5) continue; const edge = load * (0.82 + 0.36 * hash(y, 7));
      for (let x = 0; x < columns; x++) { const lit = x / columns < edge && hash(x, y) < 0.72; c.fillStyle = lit ? `rgba(${live},${(0.34 + 0.3 * Math.sin(now * (0.8 + hash(x, y) * 3) + hash(y, x) * TAU)).toFixed(2)})` : off; c.fillRect(x * pitch + pitch / 2 - 1.5, y * pitch + pitch / 2 - 1.5, 3, 3); }
    }
  };
  show();
  const scene = timeline({ el, len: 18.5, still: 0, frame(t, dt) {
    const next = Math.floor((t - 0.5) / EVERY);
    if (!held && !STILL && next !== step) { step = next; if (next < 0) { on.clear(); safe = false; } else if (next < APPS.length) on.add(APPS[next]); else safe = true; show(); }
    draw(dt);
  } });
  keys.forEach((key, i) => { key.onclick = () => { held = true; if (!on.delete(APPS[i])) on.add(APPS[i]); show(); scene.redraw(); }; });
  fix.onclick = () => { held = true; safe = true; show(); };
}
