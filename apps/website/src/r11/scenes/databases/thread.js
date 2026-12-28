// Four tables across the screen, joined by their keys. Press a row in any of them and everything it belongs to lights up, from the
// customer to the last bun.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, TAU, ease, ink, press, rgb, run } from '../scene.js';
import { CUSTOMERS, ORDERS, PRODUCTS, breads, list, money, nameOf, some } from './shop.js';

const orders = ORDERS.filter((o) => ![4801, 4802, 4803, 4810, 4812, 4813, 4814].includes(o.id)), people = CUSTOMERS.filter((c) => orders.some((o) => o.customer === c.id));
const items = orders.flatMap((o) => o.items.map(([product, n], i) => ({ id: `${o.id}-${i}`, order: o.id, product, n })));
const TABLES = [
  { name: 'customers', key: 'id', rows: people.map((c) => ({ key: `c${c.id}`, a: c.id, b: c.name })) },
  { name: 'orders', key: 'customer_id → customers', rows: orders.map((o) => ({ key: `o${o.id}`, a: o.id, b: o.pickup, c: money(o.total) })) },
  { name: 'order_items', key: 'order_id, product_id', rows: items.map((i) => ({ key: `i${i.id}`, a: `${i.n} ×`, b: PRODUCTS[i.product - 1].name })) },
  { name: 'products', key: 'id', rows: PRODUCTS.map((p) => ({ key: `p${p.id}`, a: p.id, b: p.name, c: money(p.price) })) },
];
const KEYS = TABLES.flatMap((t) => t.rows.map((r) => r.key));
/** Every foreign key as a line; on a phone the lines between an order and its products skip the table in the middle. */
const LINES = [...orders.map((o) => [`c${o.customer}`, `o${o.id}`]), ...items.flatMap((i) => [[`o${i.order}`, `i${i.id}`], [`i${i.id}`, `p${i.product}`]])], SHORT = [...orders.map((o) => [`c${o.customer}`, `o${o.id}`]), ...items.map((i) => [`o${i.order}`, `p${i.product}`, `i${i.id}`])];

/** Everything one row belongs to, and the sentence it makes. */
function follow(key) {
  const id = +key.slice(1).split('-')[0], kind = key[0], mine = items.filter((i) => (kind === 'c' ? orders.find((o) => o.id === i.order).customer === id : kind === 'o' ? i.order === id : kind === 'i' ? `i${i.id}` === key : i.product === id)), from = [...new Set(mine.map((i) => i.order))].map((o) => orders.find((x) => x.id === o));
  const on = new Set([key, ...mine.map((i) => `i${i.id}`), ...mine.map((i) => `p${i.product}`), ...from.map((o) => `o${o.id}`), ...from.map((o) => `c${o.customer}`)]), who = [...new Set(from.map(nameOf))], line = mine[0], thing = PRODUCTS[(kind === 'p' ? id : line.product) - 1];
  if (kind === 'c') { const all = PRODUCTS.map((p) => [p, mine.filter((i) => i.product === p.id).reduce((n, i) => n + i.n, 0)]).filter(([, n]) => n); return { on, says: `<b>${CUSTOMERS[id - 1].name} ordered ${['', 'once', 'twice', 'three times'][from.length]}:</b> ${list(all.map(([p, n]) => some(p, n)))}.` }; }
  if (kind === 'o') return { on, says: `<b>Order ${id} is ${nameOf(from[0])}’s:</b> ${breads(from[0])}, for ${money(from[0].total)}.` };
  if (kind === 'i') return { on, says: `<b>${some(thing, line.n)}</b> for ${nameOf(from[0])}, in order ${line.order}. ${money(thing.price * line.n)}.` };
  return { on, says: `<b>${thing.name}:</b> in ${mine.length} ${mine.length === 1 ? 'order' : 'orders'}, for ${list(who)}.` };
}
const PATHS = Object.fromEntries(KEYS.map((k) => [k, follow(k)])), TOUR = ['c1', 'p6', 'o4807', 'c2', 'p1'], EVERY = 5;

export const html = `<div class="th"><p class="th__s ed-reserve"><span aria-live="polite">${PATHS.c1.says}</span>${reserveHTML(KEYS.map((k) => PATHS[k].says))}</p><canvas aria-hidden="true"></canvas><div class="th__g">${TABLES.map((t) => `<section class="th__t" data-t="${t.name}" aria-label="${t.name}"><p class="th__h"><b>${t.name}</b><small>${t.key}</small></p><div>${t.rows.map((r) => `<button type="button" data-k="${r.key}" aria-pressed="${r.key === 'c1'}"${PATHS.c1.on.has(r.key) ? ' data-on' : ''}><span>${r.a}</span><b>${r.b}</b>${r.c ? `<small>${r.c}</small>` : ''}</button>`).join('')}</div></section>`).join('')}</div>
</div>`;

export function mount(host) {
  const el = host.querySelector('.th'), canvas = el.querySelector('canvas'), rows = [...el.querySelectorAll('button')], says = el.querySelector('.th__s > span'), at = new Map(); let key = 'c1', since = 0, held = false, now = 0, lines = [], hue;
  const show = () => { const { on } = PATHS[key]; press(rows, rows.findIndex((r) => r.dataset.k === key)); rows.forEach((r) => r.toggleAttribute('data-on', on.has(r.dataset.k))); says.innerHTML = PATHS[key].says; };
  const scene = {
    el, canvas, still: 2,
    layout(w, h, phone) {
      hue = rgb(getComputedStyle(el).getPropertyValue('--azure').trim()); const box = canvas.getBoundingClientRect();
      rows.forEach((r) => { const b = r.getBoundingClientRect(); at.set(r.dataset.k, [b.left - box.left, b.right - box.left, b.top + b.height / 2 - box.top]); });
      lines = (phone ? SHORT : LINES).map(([a, b, via]) => { const [, x1, y1] = at.get(a), [x2, , y2] = at.get(b); return { a, b, via, x1: x1 + 4, y1, x2: x2 - 4, y2, mid: (x1 + x2) / 2 }; });
    },
    frame(c, t) {
      now = t; if (!STILL && !held && t - since > EVERY) { since = t; key = TOUR[(TOUR.indexOf(key) + 1) % TOUR.length]; show(); }
      const { on } = PATHS[key], u = STILL ? 1 : ease((t - since) / 0.9);
      for (const lit of [false, true]) for (const l of lines) {
        if ((on.has(l.a) && on.has(l.b) && (!l.via || on.has(l.via))) !== lit) continue;
        c.strokeStyle = lit ? `rgba(${hue.join()},${0.25 + 0.65 * u})` : ink(0.11); c.lineWidth = lit ? 2 : 1; c.beginPath(); c.moveTo(l.x1, l.y1); c.bezierCurveTo(l.mid, l.y1, l.mid, l.y2, l.x2, l.y2); c.stroke();
        if (!lit || STILL) continue;
        for (let i = 0; i < 2; i++) { const v = (t * 0.42 + i / 2) % 1, q = 1 - v, x = q ** 3 * l.x1 + 3 * q * q * v * l.mid + 3 * q * v * v * l.mid + v ** 3 * l.x2, y = q ** 3 * l.y1 + 3 * q * q * v * l.y1 + 3 * q * v * v * l.y2 + v ** 3 * l.y2; c.fillStyle = `rgba(${hue.join()},${Math.sin(v * Math.PI) * u})`; c.beginPath(); c.arc(x, y, 3.6, 0, TAU); c.fill(); }
      }
    },
  };
  rows.forEach((r) => { r.onclick = () => { key = r.dataset.k; held = true; since = now; show(); scene.redraw(); }; });
  return run(scene);
}
