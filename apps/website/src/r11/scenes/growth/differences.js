// Spot the difference, as in the back of a magazine: the same coffee corner before a release and after it. Five things are not the same, one
// for each thing the crawl found. A red pencil rings them for you, or you look for them yourself: press what has changed.
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { bust } from './parts.js';

/** What the crawl found after v1.4.2, and where it is in the picture (600 by 400). */
const FOUND = [
  { p: '/subscriptions', what: 'became hidden from search', a: 'index', b: 'noindex', x: 112, y: 202, r: 66 },
  { p: '/brew-guides/pour-over', what: 'stopped loading', a: '200', b: '404', more: ', linked from 14 pages', x: 308, y: 218, r: 46 },
  { p: '/journal/harvest-notes', what: 'points its canonical away', a: 'self', b: '/journal', x: 492, y: 100, r: 50 },
  { p: '/shop', what: 'has another title', soft: true, x: 176, y: 62, r: 54 },
  { p: '/wholesale', what: 'lost its description', soft: true, x: 520, y: 318, r: 46 },
];
const sack = (x, label) => `<path d="M${x - 44} 384c-10-44-6-84 8-104 8 8 64 8 72 0 14 20 18 60 8 104z" fill="#c9a26d"/><path d="M${x - 36} 280q36 14 72 0l-6-14q-30 10-60 0z" fill="#b28a56"/>${label ? `<path d="M${x - 24} 306h48v36h-48z" fill="#fff8e8"/><path d="M${x - 16} 318h32M${x - 16} 328h22" stroke="#7a563a" stroke-width="3.500" stroke-linecap="round"/>` : ''}`;
const arrow = (left) => `<g transform="translate(492 100)${left ? ' scale(-1 1)' : ''}"><path d="M-46-20h62l28 20-28 20h-62z" fill="#e5a43a"/><path d="M-28 0h46M6-11l12 11-12 11" fill="none" stroke="#3b2a20" stroke-width="5.500" stroke-linecap="round" stroke-linejoin="round"/></g>`;
const KETTLE = '<path d="M284 250h48l-6-34h-36z" fill="#dfe7ee"/><path d="M288 236h40l-2-10h-36z" fill="#7a4a2c"/><path d="M280 212h56l-15-26h-26z" fill="#fff"/><path d="M288 206h40" stroke="#c9d3dc" stroke-width="3"/><path d="M302 184c-3-8 5-10 2-18M314 184c-3-8 5-10 2-18" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".8"/>';
const PARCEL = '<path d="M66 312v-84h92v84z" fill="#d1874f"/><path d="M66 228l12-18h68l12 18z" fill="#e39d63"/><path d="M104 210h16v102h-16z" fill="#b8423a"/><path d="M112 210c-26-26-40-4 0 0 40-4 26-26 0 0z" fill="#b8423a"/>';
const CLOTH = '<path d="M56 312c2-60 6-92 24-104 20-10 44-10 64 0 18 12 22 44 24 104-8-8-14-8-20 0-8-8-14-8-20 0-8-8-16-8-24 0-8-8-14-8-22 0-8-8-18-8-26 0z" fill="#8f86c4"/><path d="M84 226c-6 24-8 50-8 74M112 218v84M140 226c6 24 8 50 8 74" fill="none" stroke="#756bb0" stroke-width="4" stroke-linecap="round"/>';
const room = (after) => `<svg viewBox="0 0 600 400" aria-hidden="true"><path d="M0 0h600v400H0z" fill="#f3dcc0"/><path d="M0 0h600v176H0z" fill="#86b7ae"/><path d="M0 172h600v9H0z" fill="#5e8f87"/>
  <g transform="translate(176 62)"><path d="M-50-28H50v52H-50z" fill="#2b3a3a" stroke="#7a563a" stroke-width="6"/><path d="M-30-28l10-24M30-28l-10-24" stroke="#7a563a" stroke-width="3"/><text x="0" y="6" text-anchor="middle">${after ? 'Page 2' : 'Shop'}</text></g>
  <path d="M262 24h140v96H262z" fill="#fff"/><path d="M270 32h58v80h-58zM336 32h58v80h-58z" fill="#cfe8f3"/><path d="M270 100q30-26 58 0v12h-58zM336 96q30-20 58 4v12h-58z" fill="#7fb58a"/>
  ${arrow(after)}<path d="M430 158h130v8H430z" fill="#7a563a"/>${[444, 474, 504, 534].map((x, i) => `<path d="M${x} 158v-18h18v18z" fill="${['#c94f3d', '#fff', '#e5a43a', '#fff'][i]}"/><path d="M${x + 18} 144q8 5 0 10" fill="none" stroke="#fff" stroke-width="3"/>`).join('')}
  ${bust('priya', 238, 256, 124)}<path d="M36 250h412v16H36z" fill="#8f5836"/><path d="M48 266h388v118H48z" fill="#b5744a"/><path d="M48 296h388" stroke="#9c6039" stroke-width="4"/><path d="M200 266v118M320 266v118" stroke="#9c6039" stroke-width="4"/>
  <g transform="translate(0 -62)">${after ? CLOTH : PARCEL}</g>${after ? '<ellipse cx="308" cy="248" rx="24" ry="3.500" fill="#6f4327"/>' : KETTLE}
  <path d="M368 250v-50h52v50z" fill="#46505e"/><path d="M376 208h36v16h-36z" fill="#9fb2c6"/><path d="M384 230h20v14h-20z" fill="#242a33"/>${sack(520, !after)}<path d="M0 384h600v16H0z" fill="#d0ae88"/>
  <g transform="translate(300 366)"><path d="M-26 18c-8-24 6-34 22-34s30 10 24 34z" fill="#3a3632"/><path d="M-14-10l-4-16 12 8h10l12-8-4 16c4 12-28 12-26 0z" fill="#3a3632"/><circle cx="-6" cy="-10" r="2" fill="#f5d36b"/><circle cx="6" cy="-10" r="2" fill="#f5d36b"/><path d="M20 14c18 0 20-16 12-22" fill="none" stroke="#3a3632" stroke-width="6" stroke-linecap="round"/></g></svg>`;
/** A ring drawn by hand: once round and a little further. */
const ring = (f, i) => `<path data-ring="${i}" pathLength="1" d="M${f.x - f.r * 0.7} ${f.y - f.r * 0.72}C${f.x + f.r * 0.5} ${f.y - f.r * 1.45} ${f.x + f.r * 1.4} ${f.y - f.r * 0.2} ${f.x + f.r * 0.96} ${f.y + f.r * 0.5}C${f.x + f.r * 0.4} ${f.y + f.r * 1.36} ${f.x - f.r * 1.3} ${f.y + f.r * 1.05} ${f.x - f.r * 1.04} ${f.y - f.r * 0.1}C${f.x - f.r * 0.9} ${f.y - f.r * 0.8} ${f.x - f.r * 0.3} ${f.y - f.r * 1.08} ${f.x + f.r * 0.2} ${f.y - f.r * 0.98}"${f.soft ? ' class="soft"' : ''}/>`;
const PENCIL = '<svg class="gsd__p" viewBox="0 0 120 120" aria-hidden="true"><path d="M4 116l8-28 20 20z" fill="#f0d2a4"/><path d="M4 116l3.500-12 8.500 8.500z" fill="#c22f2a"/><path d="M12 88l64-64 20 20-64 64z" fill="#d8453b"/><path d="M19 95l64-64" stroke="#f07a6c" stroke-width="5"/><path d="M76 24l8-8 20 20-8 8z" fill="#c9ced6"/><path d="M84 16l6-6c6-5 24 13 20 20l-6 6z" fill="#e79a92"/></svg>';

export const html = `<div class="gsd"><div class="gsd__s"><figure><figcaption><b>Before</b>v1.4.1</figcaption><div>${room(false)}</div></figure>
    <figure><figcaption><b>After the deploy</b>v1.4.2 · 138 pages crawled</figcaption><div>${room(true)}<svg class="gsd__r" viewBox="0 0 600 400" aria-hidden="true">${FOUND.map(ring).join('')}</svg>${FOUND.map((f, i) => `<button type="button" data-hit="${i}" aria-label="Something is different: spot ${i + 1}" style="left:${(f.x / 6).toFixed(1)}%;top:${(f.y / 4).toFixed(1)}%;width:${(f.r / 2.7).toFixed(1)}%"></button>`).join('')}${PENCIL}</div></figure></div>
  <ol class="gsd__l" aria-live="polite">${FOUND.map((f) => `<li${f.soft ? ' class="soft"' : ''} data-on><code>${f.p}</code><span>${f.what}</span>${f.a ? `<small><s>${f.a}</s> → <b>${f.b}</b>${f.more || ''}</small>` : '<small>A warning</small>'}</li>`).join('')}</ol>
  <p class="gsd__k"><button type="button" class="gsd__b" data-play><span class="ed-reserve"><span data-say>Let me look myself</span><span class="ed-ghost" aria-hidden="true">Let me look myself</span></span></button><span><b data-n>5</b> of 5 found</span></p></div>`;

const STEP = 0.95, DRAW = 0.55;
export function mount(host) {
  const el = host.querySelector('.gsd'), rings = [...el.querySelectorAll('[data-ring]')], hits = [...el.querySelectorAll('[data-hit]')], items = [...el.querySelectorAll('.gsd__l li')], pencil = el.querySelector('.gsd__p'), paper = pencil.parentElement, button = el.querySelector('[data-play]'), say = el.querySelector('[data-say]'), count = el.querySelector('[data-n]');
  /** When each was ringed, in scene seconds; the pencil draws the ones that lie ahead. */
  let at = FOUND.map((_, i) => (STILL ? 0 : 0.7 + i * STEP)), mine = false;
  const scene = timeline({ el, still: 60, frame(t) {
    let n = 0, tip = null;
    rings.forEach((r, i) => { const k = at[i] === null ? 0 : clamp((t - at[i]) / DRAW); r.style.strokeDashoffset = (1 - ease(k)).toFixed(3); r.style.opacity = k > 0 ? 1 : 0; const on = k >= 0.5; items[i].toggleAttribute('data-on', on); if (k >= 1) n += 1; if (k > 0 && k < 1) { const q = r.getPointAtLength(r.getTotalLength() * ease(k)); tip = [q.x, q.y, 1]; } else if (!tip && !mine && at[i] > t) tip = [FOUND[i].x - FOUND[i].r * 0.7, FOUND[i].y - FOUND[i].r * 0.72, clamp(1 - (at[i] - t - 0.5) * 3)]; });
    set(count, String(n)); const done = n === 5; set(say, mine && !done ? 'Show me' : 'Let me look myself');
    const s = paper.clientWidth / 600; pencil.style.opacity = tip && !STILL ? tip[2] : 0; if (tip) pencil.style.transform = `translate(${(tip[0] * s).toFixed(1)}px, ${(tip[1] * s).toFixed(1)}px) translateY(-100%)`;
  } });
  hits.forEach((b, i) => { b.onclick = () => { if (at[i] === null || at[i] > scene.t) at[i] = STILL ? 0 : scene.t; scene.redraw(); }; });
  button.onclick = () => {
    const left = at.map((a, i) => i).filter((i) => at[i] === null);
    if (mine && left.length) { mine = false; left.forEach((i, n) => { at[i] = STILL ? 0 : scene.t + 0.2 + n * 0.7; }); } else { mine = true; at = FOUND.map(() => null); }
    scene.redraw();
  };
}
