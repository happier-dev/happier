// The App's Home with a sky behind it, from edge to edge, and your finger is the brush: where you wipe, the next picture comes through.
// The pictures, their looks and their evenings are the App's own (packages/brand/atmosphere.mjs), and each one names who made it.
import { composer, icon, mark, spin } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, hash, isDark, press, timeline } from '../scene.js';

const UNSPLASH = (id) => `https://unsplash.com/photos/${id}`, MET = (id) => `https://www.metmuseum.org/art/collection/search/${id}`;
/** Nine of the App's nineteen. The ship only sails in dark themes, as in the App. `hours`: when it was taken, what the App shows in a light theme, and in a dark one. `horizon` is where the sky ends in our crop. */
export const SKIES = [
  { id: 'balloons-at-dawn', name: 'Balloons at dawn', by: 'Daniela Cuevas', at: 'Unsplash', href: UNSPLASH('t7YycgAoVSw'), hours: [7, 7.2, 18.9], horizon: 0.52 },
  { id: 'white-rocks-open-sea', name: 'White rocks, open sea', by: 'davide ragusa', at: 'Unsplash', href: UNSPLASH('QbDkhVZ80To'), hours: [17, 17, 18.9], horizon: 0.457 },
  { id: 'calm-sea', name: 'Calm Sea', by: 'Gustave Courbet, 1869', at: 'The Met', href: MET('436005'), painting: true, hours: [11, 11, 22], horizon: 0.686, adjust: { temperature: -0.7, saturation: 1.25, contrast: 1.1 } },
  { id: 'peak-in-the-clouds', name: 'Peak in the clouds', by: 'Nicholas Swanson', at: 'Unsplash', href: UNSPLASH('d19by2PLaPc'), hours: [12, 12, 18.8], horizon: 0.934 },
  { id: 'gloucester-harbor', name: 'Gloucester Harbor', by: 'Fitz Henry Lane, 1862', at: 'The Met', href: MET('11396'), painting: true, hours: [17.6, 17.2, 22], horizon: 0.714 },
  { id: 'snowy-alps', name: 'Snowy alps', by: 'Wolfgang Lutz', at: 'Unsplash', href: UNSPLASH('yOujaSETXlo'), hours: [11, 11, 22], horizon: 0.483 },
  { id: 'pastel-daybreak', name: 'Pastel daybreak', by: 'Kelly Sikkema', at: 'Unsplash', href: UNSPLASH('X7dy114KWs4'), hours: [6.8, 7, 18.9], horizon: 0.477 },
  { id: 'ferris-wheel', name: 'Ferris wheel', by: 'Ilya', at: 'Unsplash', href: UNSPLASH('D62hQefhteg'), hours: [12, 12, 18.9], horizon: 0.99 },
  { id: 'ship-by-moonlight', name: 'Ship by Moonlight', by: 'Ivan Aivazovsky', at: 'The Met', href: MET('437979'), painting: true, hours: [22, 22, 22], horizon: 0.58, night: true },
];
const LOOKS = [['fine', 'Fine'], ['halftone', 'Halftone'], ['mosaic', 'Mosaic'], ['painted', 'Painted']];
const file = (s) => `/r11/media/little-things/sky/${s.id}.webp`;
const credit = (s) => `<b>${s.name}.</b> ${s.painting ? 'Painting' : 'Photo'} by <a href="${s.href}" rel="noopener">${s.by}, ${s.at}</a>.`;
const row = (m, title, end) => `<li>${mark(m, 15)}<span>${title}</span>${end}</li>`;

export const html = `<div class="sk"><div class="sk__p" data-paint>
  <img src="${file(SKIES[0])}" alt="" width="1920" height="960" loading="lazy" decoding="async"><canvas aria-hidden="true"></canvas>
  <div class="aui sk__side" aria-hidden="true"><b>My work</b><small>Needs you <i>1</i></small><ul>${row('codex', 'Approve the production deploy', '<em></em>')}</ul><small>Working <i>3</i></small><ul>${row('claude', 'Make webhook retries idempotent', spin)}${row('antigravity', 'Migrate invoices to the v2 API', spin)}${row('codex', 'QA sweep: checkout flows', spin)}</ul></div>
  <div class="sk__home" aria-hidden="true"><b>Good morning, Sam</b><p>3 sessions working</p><div class="aui sk__comp">${composer({ placeholder: 'What would you like to work on?', chips: [{ g: 'm:claude', label: 'Claude' }, { g: 'shield', label: 'Default' }] })}</div></div>
  <p class="sk__chip" aria-hidden="true">${icon('image', 14)}<span>${SKIES[0].name}</span></p></div>
  <div class="sk__k"><button type="button" data-shuffle>Shuffle</button><span role="group" aria-label="Time of day"><button type="button" aria-pressed="true" data-hour="">Day</button><button type="button" aria-pressed="false" data-hour="dark">Evening</button></span><span role="group" aria-label="Look">${LOOKS.map(([id, name], i) => `<button type="button" aria-pressed="${!i}" data-look="${id}">${name}</button>`).join('')}</span></div>
  <p class="sk__s ed-reserve"><span aria-live="polite">${credit(SKIES[0])}</span>${reserveHTML(SKIES.map((s) => credit(s).replace(/<a [^>]*>|<\/a>/g, '')))}</p></div>`;

const CELL = 12;
export function mount(host) {
  const el = host.querySelector('.sk'), pane = el.querySelector('.sk__p'), canvas = pane.querySelector('canvas'), c = canvas.getContext('2d'), name = pane.querySelector('.sk__chip span'), hello = pane.querySelector('.sk__home b'), says = el.querySelector('.sk__s > span');
  const hours = [...el.querySelectorAll('[data-hour]')], looks = [...el.querySelectorAll('[data-look]')];
  let i = 0, dark = isDark(), look = 'fine', W = 0, H = 0, cols = 0, rows = 0, done = null, count = 0, coming = null, settle = 0, held = -99, now = 0, last = null, splash = null, worker = null, job = 0;
  const waits = new Map(); if (!c || typeof OffscreenCanvas === 'undefined') return;
  const ask = (n) => new Promise((yes) => { worker ??= Object.assign(new Worker(new URL('./sky-worker.js', import.meta.url), { type: 'module' }), { onmessage: ({ data }) => { waits.get(data.id)?.(data.bitmap); waits.delete(data.id); } });
    const s = SKIES[n]; job += 1; waits.set(job, yes); worker.postMessage({ id: job, src: new URL(file(s), location.href).href, W, H, look, dark, hours: s.hours, horizon: s.horizon, adjust: s.adjust ?? null }); });
  const greet = () => { hello.textContent = dark ? 'Good evening, Sam' : 'Good morning, Sam'; el.toggleAttribute('data-evening', dark); }, after = (n) => { const next = (n + 1) % SKIES.length; return SKIES[next].night && !dark ? (next + 1) % SKIES.length : next; }, show = (n) => { name.textContent = SKIES[n].name; says.innerHTML = credit(SKIES[n]); };
  /** Get a picture ready to come through. With `once` it settles over the whole window by itself, as the App does. */
  const bring = async (n, once = false) => { const mine = coming = { n, bitmap: null, once }; done = new Uint8Array(cols * rows); count = 0; settle = 0; const bitmap = await ask(n); if (coming !== mine) return; mine.bitmap = bitmap; if (once) { settle = 0.001; show(n); if (STILL) finish(); } };
  const cell = (k) => { if (done[k]) return; done[k] = 1; count += 1; const x = (k % cols) * CELL, y = Math.floor(k / cols) * CELL; c.drawImage(coming.bitmap, x, y, CELL, CELL, x, y, CELL, CELL); };
  const finish = () => { c.drawImage(coming.bitmap, 0, 0); i = coming.n; el.toggleAttribute('data-ready', true); settle = 0; bring(after(i)); };
  /** One touch of the brush. Its edge is loose, like the App's own grains when a picture settles. */
  const dab = (x, y, r) => {
    if (!coming?.bitmap || settle || !el.hasAttribute('data-ready')) return;
    for (let v = Math.max(0, Math.floor((y - r) / CELL)); v < Math.min(rows, (y + r) / CELL); v++) for (let u = Math.max(0, Math.floor((x - r) / CELL)); u < Math.min(cols, (x + r) / CELL); u++) { const d = Math.hypot((u + 0.5) * CELL - x, (v + 0.5) * CELL - y) / r; if (d < 1 && hash(u, v) > d * d * 1.05 - 0.12) cell(v * cols + u); }
    if (count > cols * rows * 0.56) { settle = 0.001; show(coming.n); }
  };
  const stroke = (x, y, r) => { const from = last ?? [x, y], n = Math.max(1, Math.ceil(Math.hypot(x - from[0], y - from[1]) / (r * 0.4))); for (let k = 1; k <= n; k++) dab(from[0] + (x - from[0]) * k / n, from[1] + (y - from[1]) * k / n, r); last = [x, y]; };
  const place = (e) => { const r = pane.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }, size = () => clamp(W * 0.075, 58, 128);
  pane.addEventListener('pointermove', (e) => { if (now - held > 1) last = null; held = now; stroke(...place(e), size()); });
  pane.addEventListener('pointerleave', () => { last = null; });
  pane.addEventListener('pointerdown', (e) => { held = now; splash = { at: place(e), r: 40 }; if (STILL) finish(); });
  el.querySelector('[data-shuffle]').onclick = () => { held = now; if (coming?.bitmap && !settle) { if (STILL) { show(coming.n); finish(); } else { settle = 0.001; show(coming.n); } } };
  const again = () => bring(SKIES[i].night && !dark ? after(i) : i, true);
  hours.forEach((b, k) => { b.onclick = () => { held = now; dark = !!b.dataset.hour; press(hours, k); greet(); again(); }; });
  looks.forEach((b, k) => { b.onclick = () => { held = now; look = b.dataset.look; press(looks, k); again(); }; });
  press(hours, dark ? 1 : 0); greet();
  let started = false;
  const fit = () => { const w = pane.clientWidth, h = pane.clientHeight; if (!w || (w === W && h === H)) return; W = canvas.width = w; H = canvas.height = h; cols = Math.ceil(W / CELL); rows = Math.ceil(H / CELL); el.toggleAttribute('data-ready', false); if (started) ask(i).then((b) => { c.drawImage(b, 0, 0); el.toggleAttribute('data-ready', true); bring(after(i)); }); };
  fit(); new ResizeObserver(fit).observe(pane);
  const begin = () => { if (started) return; started = true; if (dark) show(i); ask(i).then((b) => { c.drawImage(b, 0, 0); el.toggleAttribute('data-ready', true); bring(after(i)); }); };
  new IntersectionObserver((es, me) => { if (es.at(-1).isIntersecting) { begin(); me.disconnect(); } }, { rootMargin: '900px 0px' }).observe(el);
  timeline({ el, frame(t, dt) {
    now = t; if (STILL || !coming?.bitmap || !el.hasAttribute('data-ready')) return;
    if (settle) { settle = Math.min(1, settle + dt / 0.7); for (let k = 0; k < done.length; k++) if (!done[k] && hash(k, 7) < settle) cell(k); if (settle === 1) finish(); return; }
    if (splash) { splash.r += dt * 700; dab(...splash.at, splash.r); if (splash.r > W * 0.17) splash = null; }
    // Nobody at the brush: it paints a slow wave from side to side.
    if (now - held > 5) { const x = W * (0.5 + 0.52 * Math.sin(t * 1.25)), y = H * (0.46 + 0.4 * Math.sin(t * 2.9 + 0.6)); stroke(x, y, size() * 1.15); }
  } });
}
