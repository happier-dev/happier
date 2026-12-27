// Fourteen nights, each one kept. Orders vanish in the afternoon; press a night and they are back.
import { logo } from '../markup.js';
import { STILL, TAU, clamp, ease, ink, isDark, set, timeline } from '../scene.js';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], ORDERS = Array.from({ length: 14 }, (_, i) => Math.round(820 + i * 31 + Math.sin(i * 1.7) * 14)), LAST = ORDERS.length - 1, NOW = ORDERS[LAST] + 18, LOST = 312;
const ENGINES = [['postgres', 'PostgreSQL'], ['mysql', 'MySQL'], ['mariadb', 'MariaDB'], ['mongodb', 'MongoDB'], ['redis', 'Redis'], ['supabase', 'Supabase'], ['railway', 'Railway']];
const number = (n) => Math.round(n).toLocaleString('en-US'), backTo = (night) => `Back to ${DAYS[night % 7]}, 3:00. A copy of what you had is kept too.`;

export const html = `<div class="db"><div class="db__n"><p class="db__k">Orders in your database</p><p class="db__v tnum">${number(ORDERS[LAST])}</p><p class="db__s" data-s="ok">${backTo(LAST)}</p></div>
  <div class="db__g"><canvas aria-hidden="true"></canvas><div class="db__b" role="group" aria-label="Go back to a night">${ORDERS.map((_, i) => `<button type="button" aria-label="${DAYS[i % 7]}, ${i < 7 ? 'last week' : 'this week'}"${i === LAST ? ' data-on' : ''}><span>${DAYS[i % 7]}</span></button>`).join('')}</div></div></div>
  <ul class="db__l">${ENGINES.map(([id, name]) => `<li>${logo(id)}${name}</li>`).join('')}<li>Neon</li></ul>`;

export function mount(host) {
  const el = host.querySelector('.db'), value = el.querySelector('.db__v'), says = el.querySelector('.db__s'), canvas = el.querySelector('canvas'), c = canvas.getContext('2d'), nights = [...el.querySelectorAll('button')];
  let night = STILL ? LAST : -1, since = 0, shown = STILL ? ORDERS[LAST] : NOW, seen = 0;
  // Each night as a column of dots, as tall as what was in the database.
  const draw = () => {
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(2, devicePixelRatio || 1), cell = w / ORDERS.length, dot = w < 820 ? 9 : 11, across = Math.max(2, Math.floor((cell - (w < 820 ? 8 : 26)) / dot)), live = isDark() ? '#5ad38c' : '#17733f';
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    ORDERS.forEach((orders, i) => {
      const rows = Math.round(((orders - 640) / 640) * (h - 12) / dot * (STILL ? 1 : ease((seen - i * 0.06) / 0.7))), left = i * cell + (cell - across * dot) / 2, picked = i === night;
      for (let y = 0; y < rows; y++) for (let x = 0; x < across; x++) { c.fillStyle = picked ? live : ink(night >= 0 && i > night ? 0.16 : 0.42 + 0.2 * (y / rows)); c.beginPath(); c.arc(left + (x + 0.5) * dot, h - 6 - y * dot, dot * (picked ? 0.3 : 0.24), 0, TAU); c.fill(); }
    });
  };
  const scene = timeline({ el, still: 0, frame(t, dt) {
    if (!STILL) { seen += dt; if (night < 0 && t > 6.4) { night = LAST; since = t; } else if (night >= 0 && t > since + 7) { night = -1; scene.t = 0; t = 0; } }
    const lost = night < 0 && t > 2.6, target = night >= 0 ? ORDERS[night] : lost ? NOW - LOST : NOW; shown += (target - shown) * (STILL ? 1 : clamp(dt * 5));
    set(value, number(shown)); says.dataset.s = lost ? 'bad' : night >= 0 ? 'ok' : ''; set(says, night >= 0 ? backTo(night) : lost ? `${LOST} orders deleted by mistake at 14:20` : 'Backed up, encrypted and checked every night');
    nights.forEach((b, i) => b.toggleAttribute('data-on', i === night)); draw();
  } });
  nights.forEach((b, i) => { b.onclick = () => { night = i; since = scene.t; scene.redraw(); }; });
}
