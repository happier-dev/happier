// The orders as a detective's board: photos and slips on cork, and red yarn wherever one row points at another. Pull a card, and
// everything it touches comes along, from the customer to the last bun.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, ease, press, run } from '../scene.js';
import { bread } from './bread.js';
import { CUSTOMERS, ORDERS, PRODUCTS, breads, list, money, nameOf, some } from './shop.js';

const orders = [4804, 4805, 4808, 4809, 4811].map((id) => ORDERS.find((o) => o.id === id)), people = [1, 2, 5].map((id) => CUSTOMERS[id - 1]), items = orders.flatMap((o) => o.items.map(([product, n]) => ({ order: o.id, product, n }))), things = PRODUCTS.filter((p) => items.some((i) => i.product === p.id));
/** Where each card hangs, in hundredths of the board: on a wide screen, then on a phone; and how crooked. */
const AT = { c1: [9, 24, 17, 9, -4], c2: [5.5, 66, 50, 7, 3], c5: [22, 80, 83, 10, -3], o4804: [29, 13, 14, 34, 3], o4805: [26, 46, 48, 31, -3], o4808: [47, 82, 84, 36, 2], o4809: [38, 66, 52, 49, 4], o4811: [45, 27, 17, 53, -3], p1: [62, 24, 18, 73, 4], p4: [83, 17, 80, 60, -4], p3: [61, 68, 50, 70, -3], p6: [79, 56, 80, 82, 3], p7: [93.5, 74, 48, 88, -4] };
const FACE = { c1: ['#e0a37c', '#3a2418', '#7a4a86'], c2: ['#f0cdb0', '#a06f3f', '#3f6a55'], c5: ['#c28a62', '#1f1b1d', '#b35c3c'] };
const face = ([skin, hair, shirt]) => `<svg viewBox="0 0 100 64" aria-hidden="true"><path d="M14 64c0-16 14-22 36-22s36 6 36 22z" fill="${shirt}"/><circle cx="50" cy="27" r="16" fill="${skin}"/><path d="M33 26c0-13 7-19 17-19s17 6 17 19c-7-1-11-5-13-9-4 5-12 8-21 9z" fill="${hair}"/><path d="M44 28h.1M56 28h.1" stroke="#241712" stroke-width="3" stroke-linecap="round"/><path d="M45 34c3 3 7 3 10 0" fill="none" stroke="#241712" stroke-width="2" stroke-linecap="round"/></svg>`;
const CARDS = [
  ...people.map((c) => ({ key: `c${c.id}`, table: 'customers', name: c.name, art: face(FACE[`c${c.id}`]) })),
  ...orders.map((o) => ({ key: `o${o.id}`, table: 'orders', name: `${o.id}`, note: money(o.total) })),
  ...things.map((p) => ({ key: `p${p.id}`, table: 'products', name: p.name, art: bread(p.id) })),
];
const LINES = [...orders.map((o) => [`c${o.customer}`, `o${o.id}`]), ...items.map((i) => [`o${i.order}`, `p${i.product}`])];

/** Everything one row belongs to, and the sentence it makes. */
function follow(key) {
  const id = +key.slice(1), kind = key[0], mine = items.filter((i) => (kind === 'c' ? orders.find((o) => o.id === i.order).customer === id : kind === 'o' ? i.order === id : i.product === id)), from = [...new Set(mine.map((i) => i.order))].map((o) => orders.find((x) => x.id === o)), on = new Set([key, ...mine.map((i) => `p${i.product}`), ...from.map((o) => `o${o.id}`), ...from.map((o) => `c${o.customer}`)]);
  if (kind === 'c') { const all = PRODUCTS.map((p) => [p, mine.filter((i) => i.product === p.id).reduce((n, i) => n + i.n, 0)]).filter(([, n]) => n); return { on, says: `<b>${CUSTOMERS[id - 1].name} ordered ${['', 'once', 'twice', 'three times'][from.length]}:</b> ${list(all.map(([p, n]) => some(p, n)))}.` }; }
  if (kind === 'o') return { on, says: `<b>Order ${id} is ${nameOf(from[0])}’s:</b> ${breads(from[0])}, for ${money(from[0].total)}.` };
  const thing = PRODUCTS[id - 1]; return { on, says: `<b>${thing.name}:</b> in ${mine.length} ${mine.length === 1 ? 'order' : 'orders'}, for ${list([...new Set(from.map(nameOf))])}.` };
}
const PATHS = Object.fromEntries(CARDS.map((c) => [c.key, follow(c.key)])), TOUR = ['c1', 'p6', 'o4809', 'c2', 'p1', 'c5'], EVERY = 4.6;

export const html = `<div class="ko"><div class="ko__b">${CARDS.map((c) => { const [x, y, px, py, turn] = AT[c.key]; return `<button type="button" class="ko__c" data-k="${c.key}" data-t="${c.table}" aria-pressed="${c.key === 'c1'}"${PATHS.c1.on.has(c.key) ? ' data-on' : ''} style="--x:${x};--y:${y};--px:${px};--py:${py};--r:${turn}deg">${c.art || ''}<b>${c.name}</b><span>${c.note || c.table}</span></button>`; }).join('')}<canvas aria-hidden="true"></canvas></div>
  <p class="ko__s ed-reserve"><span aria-live="polite">${PATHS.c1.says}</span>${reserveHTML(CARDS.map((c) => PATHS[c.key].says))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ko'), canvas = el.querySelector('canvas'), cards = [...el.querySelectorAll('.ko__c')], says = el.querySelector('.ko__s > span'), pins = new Map(); let key = 'c1', since = -9, held = false, now = 0;
  const show = () => { const { on } = PATHS[key]; press(cards, cards.findIndex((r) => r.dataset.k === key)); cards.forEach((r) => r.toggleAttribute('data-on', on.has(r.dataset.k))); says.innerHTML = PATHS[key].says; };
  const scene = {
    el, canvas, still: 2,
    layout() { cards.forEach((r) => pins.set(r.dataset.k, [r.offsetLeft + r.offsetWidth / 2, r.offsetTop + 9])); },
    frame(c, t) {
      now = t; if (!STILL && !held && t - since > EVERY) { since = t; if (t > 1) key = TOUR[(TOUR.indexOf(key) + 1) % TOUR.length]; show(); }
      const { on } = PATHS[key], u = STILL ? 1 : ease((t - since) / 0.5), jerk = STILL ? 0 : Math.exp(-(t - since) * 2.6) * Math.sin((t - since) * 17); c.lineCap = 'round';
      // Loose yarn hangs; pulled yarn is tight and trembles for a moment.
      LINES.map((l) => [l, on.has(l[0]) && on.has(l[1])]).sort((a, b) => a[1] - b[1]).forEach(([[a, b], tight], i) => {
        const [x1, y1] = pins.get(a), [x2, y2] = pins.get(b), long = Math.hypot(x2 - x1, y2 - y1), sag = tight ? 30 * (1 - u) + 3 + jerk * 15 : 26 + long * 0.05 + (STILL ? 0 : Math.sin(t * 0.9 + i) * 2.4), draw = (dy, w, colour) => { c.strokeStyle = colour; c.lineWidth = w; c.beginPath(); c.moveTo(x1, y1 + dy); c.quadraticCurveTo((x1 + x2) / 2, (y1 + y2) / 2 + sag * 2 + dy, x2, y2 + dy); c.stroke(); };
        draw(tight ? 6 : 3, 2.5, 'rgba(50,24,8,.22)'); draw(0, tight ? 3.2 : 2, tight ? '#c8202c' : 'rgba(166,46,44,.42)');
      });
    },
  };
  cards.forEach((r) => { r.onclick = () => { key = r.dataset.k; held = true; since = now; show(); scene.redraw(); }; });
  return run(scene);
}
