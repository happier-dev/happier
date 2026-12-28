// The day's orders, from one edge of the screen to the other. Ask a question: Claude writes the SQL, and the rows that answer it come
// to the top by themselves.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, press, timeline } from '../scene.js';
import { ORDERS, breads, money, nameOf, sql } from './shop.js';

const early = ORDERS.filter((o) => o.pickup < '08:00'), open = ORDERS.filter((o) => !o.paid).sort((a, b) => b.total - a.total), rye = ORDERS.filter((o) => o.rye), big = [...ORDERS].sort((a, b) => b.total - a.total)[0];
/** `rows` come to the top in this order; `cell` is the column the answer is in. */
const ASKS = [
  { ask: 'What has to be ready before eight?', sql: `SELECT * FROM orders_today WHERE pickup < '08:00' ORDER BY pickup;`, rows: early, cell: 'pickup', says: `${early.length} orders. The first is ${nameOf(early[0])}, at ${early[0].pickup}.` },
  { ask: 'Who still has to pay?', sql: 'SELECT * FROM orders_today WHERE NOT paid ORDER BY total DESC;', rows: open, cell: 'paid', says: `${open.length} orders, ${money(open.reduce((n, o) => n + o.total, 0))} together. ${nameOf(open[0])} owes the most.` },
  { ask: 'How many rye loaves do I bake?', sql: 'SELECT sum(rye_loaves) FROM orders_today;', rows: rye, cell: 'rye', says: `${rye.reduce((n, o) => n + o.rye, 0)} rye loaves, for ${rye.length} orders.` },
  { ask: 'Which order is the biggest?', sql: 'SELECT * FROM orders_today ORDER BY total DESC LIMIT 1;', rows: [big], cell: 'total', says: `${nameOf(big)}, for ${money(big.total)}.` },
];
const COLUMNS = [['id', 'id', 'integer'], ['pickup', 'pickup', 'time'], ['customer', 'customer', 'text'], ['breads', 'breads', 'text'], ['rye', 'rye_loaves', 'integer'], ['total', 'total', 'numeric'], ['paid', 'paid', 'boolean'], ['note', 'note', 'text']];
const cells = (o) => ({ id: o.id, pickup: o.pickup, customer: nameOf(o), breads: breads(o), rye: o.rye, total: o.total.toFixed(2), paid: o.paid, note: o.note || '<em>NULL</em>' });
/** Where every row goes for a question: answers first, the others behind them in their own order. */
const places = (ask) => { const ids = ask.rows.map((o) => o.id); let after = ids.length; return ORDERS.map((o) => (ids.includes(o.id) ? [ids.indexOf(o.id), 1] : [after++, 0])); };
const FIRST = places(ASKS[0]), EVERY = 8.5;

export const html = `<div class="as" data-cell="${ASKS[0].cell}">
  <div class="as__k" role="group" aria-label="Ask the database">${ASKS.map((a, i) => `<button type="button" aria-pressed="${!i}">${a.ask}</button>`).join('')}</div>
  <p class="as__q">${mark('claude')}<b class="as__w">Claude writes</b><span class="ed-reserve"><code>${sql(ASKS[0].sql)}</code>${reserveHTML(ASKS.map((a) => `<code>${sql(a.sql)}</code>`))}</span></p>
  <p class="as__a ed-reserve"><span aria-live="polite">${ASKS[0].says}</span>${reserveHTML(ASKS.map((a) => a.says))}</p>
  <div class="as__t" role="table" aria-label="orders_today"><div class="as__r as__r--h" role="row">${COLUMNS.map(([key, name, type]) => `<span role="columnheader" data-c="${key}">${name}<small>${type}</small></span>`).join('')}</div>
    <div class="as__b" role="rowgroup" style="--n:${ORDERS.length}">${ORDERS.map((o, i) => { const c = cells(o); return `<div class="as__r" role="row"${FIRST[i][1] ? ' data-hit' : ''} style="--y:${FIRST[i][0]}">${COLUMNS.map(([key]) => `<span role="cell" data-c="${key}">${c[key]}</span>`).join('')}</div>`; }).join('')}</div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.as'), keys = [...el.querySelectorAll('button')], line = el.querySelector('.as__q code'), says = el.querySelector('.as__a > span'), rows = [...el.querySelectorAll('.as__b .as__r')]; let at = 0, since = 0, held = false, shown = -1, ready = true;
  // The words of the SQL stand in their places from the start and appear one after another, so the line never moves.
  const write = () => { line.innerHTML = sql(ASKS[at].sql).replace(/(<i[^>]*>.*?<\/i>|[^\s<]+)/g, '<b>$1</b>'); shown = -1; };
  const place = () => { places(ASKS[at]).forEach(([y, hit], i) => { rows[i].style.setProperty('--y', y); rows[i].toggleAttribute('data-hit', !!hit); }); el.dataset.cell = ASKS[at].cell; says.textContent = ASKS[at].says; };
  const choose = (i) => { at = i; ready = false; press(keys, i); write(); el.toggleAttribute('data-ask', true); };
  const scene = timeline({ el, still: 0, frame(t) {
    if (STILL) return; const u = t - since; if (u > EVERY && !held) { since = t; choose((at + 1) % ASKS.length); return; }
    if (ready) return; const words = [...line.children], n = Math.round(words.length * clamp((u - 0.15) / 0.75)); if (n !== shown) { shown = n; words.forEach((w, i) => w.toggleAttribute('data-on', i < n)); }
    if (u > 1.05) { ready = true; el.removeAttribute('data-ask'); place(); }
  } });
  keys.forEach((b, i) => { b.onclick = () => { held = true; since = scene.t; choose(i); if (STILL) { [...line.children].forEach((w) => w.setAttribute('data-on', '')); el.removeAttribute('data-ask'); place(); } }; });
}
