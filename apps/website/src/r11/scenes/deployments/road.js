// Your app in the middle, and its whole life running round it. When something goes wrong, the same road brings the fix.
import { mark } from '../markup.js';
import { STILL, TAU, clamp, ease, ink, isDark, run, set } from '../scene.js';
import { browser, page } from './bakery.js';

const LAP = 15;
/** `at` is the place on the ring, in turns from the top; `says` is what happens there on a lap that finds a fault, and on the next one. */
const STOPS = [
  { at: 0.61, icon: 'file', name: 'Build', says: [`${mark('claude')}Claude writes it`, `${mark('claude')}Claude writes the fix`] },
  { at: 0.75, icon: 'browser', name: 'Preview', says: [`${mark('codex')}Codex tries it out`, `${mark('codex')}Codex checks the fix`] },
  { at: 0.89, icon: 'rocket', name: 'Live', says: ['You said yes', 'You said yes'] },
  { at: 0.11, icon: 'database', name: 'Data', says: ['Backed up at 3:00', 'Backed up at 3:00'] },
  { at: 0.25, icon: 'pulse', name: 'Watch', says: ['Checkout got slow', 'All healthy'] },
  { at: 0.39, icon: 'agent', name: 'Look into it', says: [`${mark('antigravity')}Antigravity finds out why`, 'Nothing to do'] },
];
const HEADLINES = ['Order tonight, eat at seven.', 'Fresh at seven.'];
/** How far the light is past a place, in turns. */
const past = (light, at) => (light - at + 1) % 1;

export const html = `<div class="rd"><canvas class="rd__c" aria-hidden="true"></canvas><div class="rd__app">${browser('rye.example.com', page('is-big', HEADLINES[0]))}<p class="rd__s" data-s="ok"><i></i><b>Version 42</b><span>Live and healthy</span></p></div>
  <ol class="rd__l" aria-label="The life of an app">${STOPS.map((s) => `<li style="--x:${Math.cos((s.at - 0.25) * TAU).toFixed(4)};--y:${Math.sin((s.at - 0.25) * TAU).toFixed(4)}"><canvas data-dot-icon="${s.icon}" data-size="40" aria-hidden="true"></canvas><b>${s.name}</b><span>${s.says[0]}</span></li>`).join('')}</ol></div>`;

export function mount(host) {
  const el = host.querySelector('.rd'), items = [...el.querySelectorAll('.rd__l li')], app = el.querySelector('.rd__app'), site = app.querySelector('.mp'), headline = app.querySelector('.mp__h span'), state = app.querySelector('.rd__s'), version = state.querySelector('b'), health = state.querySelector('span'), said = STOPS.map((s) => s.says[0]);
  let phone, cx, cy, rx, ry, dots = [];
  const point = (turn) => [cx + Math.cos((turn - 0.25) * TAU) * rx, cy + Math.sin((turn - 0.25) * TAU) * ry];
  /** The room a stop takes on the canvas: its icon, its name and the longer of its two sentences, with some air. */
  const roomOf = (item, i) => {
    const span = item.querySelector('span'), from = el.getBoundingClientRect(), box = [Infinity, Infinity, -Infinity, -Infinity], shown = span.innerHTML;
    for (const says of STOPS[i].says) { span.innerHTML = says; for (const part of item.children) { const r = part.getBoundingClientRect(); box[0] = Math.min(box[0], r.left); box[1] = Math.min(box[1], r.top); box[2] = Math.max(box[2], r.right); box[3] = Math.max(box[3], r.bottom); } }
    span.innerHTML = shown; return [box[0] - from.left - 14, box[1] - from.top - 12, box[2] - from.left + 14, box[3] - from.top + 12];
  };
  return run({
    el, canvas: el.querySelector('canvas'), threshold: 0.15, still: LAP * 0.5,
    layout(w, h, small) {
      phone = small; cx = w / 2; cy = h / 2 - 6; rx = Math.min(780, w / 2 - 110); ry = h / 2 - 84; // the ring the stops stand on (deployments.css .rd__l)
      const rooms = phone ? [] : items.map(roomOf); dots = Array.from({ length: phone ? 0 : 300 }, (_, i) => [i / 300, ...point(i / 300)]).filter(([, x, y]) => !rooms.some(([l, t, r, b]) => x > l && x < r && y > t && y < b)); // the path stops before a stop's words and goes on after them
    },
    frame(c, t) {
      const lap = Math.floor(t / LAP), k = (t % LAP) / LAP, light = (0.55 + k) % 1, fault = lap % 2 === 0, shipped = k > 0.34;
      if (!phone) {
        const colour = fault && k > 0.66 && k < 0.96 ? (isDark() ? '239,127,127' : '179,38,30') : isDark() ? '255,190,92' : '197,106,0';
        for (const [turn, x, y] of dots) {
          const tail = clamp(1 - past(light, turn) / 0.2);
          c.fillStyle = tail > 0 ? `rgba(${colour},${(0.16 + tail * 0.84).toFixed(3)})` : ink(0.2); c.beginPath(); c.arc(x, y, 1.3 + tail * 1.9, 0, TAU); c.fill();
        }
      }
      const now = STOPS.reduce((best, s, i) => (past(light, s.at) < past(light, STOPS[best].at) ? i : best), 0);
      items.forEach((item, i) => { item.toggleAttribute('data-on', i === now); const says = STOPS[i].says[lap % 2]; if (said[i] !== says) { said[i] = says; item.querySelector('span').innerHTML = says; } });
      const number = 41 + lap + (shipped ? 1 : 0), slow = fault ? k > 0.7 : !shipped;
      set(headline, HEADLINES[number % 2]); site.classList.toggle('is-big', number % 2 === 0); state.dataset.s = slow ? 'bad' : 'ok'; set(version, `Version ${number}`); set(health, slow ? 'Slow since 14:02' : 'Live and healthy');
      app.style.setProperty('--pop', !STILL && shipped && k < 0.42 ? (1 + 0.018 * Math.sin(ease((k - 0.34) / 0.08) * Math.PI)).toFixed(4) : 1);
    },
  });
}
