// The morning's orders as paper bags on the bakery's shelf, from one edge of the screen to the other. Ask a question: Claude writes the
// SQL on the edge of the shelf, and the bags that answer it jump forward.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, hash, press, timeline } from '../scene.js';
import { loaf } from './bread.js';
import { ORDERS, money, nameOf, sql } from './shop.js';

const early = ORDERS.filter((o) => o.pickup < '08:00'), open = ORDERS.filter((o) => !o.paid).sort((a, b) => b.total - a.total), rye = ORDERS.filter((o) => o.rye), big = [...ORDERS].sort((a, b) => b.total - a.total)[0];
/** `tag` is what a bag that answers says under its name. */
const ASKS = [
  { ask: 'What has to be ready before eight?', sql: `SELECT * FROM orders_today WHERE pickup < '08:00' ORDER BY pickup;`, rows: early, tag: (o) => o.pickup, says: `${early.length} orders. The first is ${nameOf(early[0])}, at ${early[0].pickup}.` },
  { ask: 'Who still has to pay?', sql: 'SELECT * FROM orders_today WHERE NOT paid ORDER BY total DESC;', rows: open, tag: (o) => money(o.total), says: `${open.length} orders, ${money(open.reduce((n, o) => n + o.total, 0))} together. ${nameOf(open[0])} owes the most.` },
  { ask: 'How many rye loaves do I bake?', sql: 'SELECT sum(rye_loaves) FROM orders_today;', rows: rye, tag: (o) => `${o.rye} rye`, says: `${rye.reduce((n, o) => n + o.rye, 0)} rye loaves, for ${rye.length} orders.` },
  { ask: 'Which order is the biggest?', sql: 'SELECT * FROM orders_today ORDER BY total DESC LIMIT 1;', rows: [big], tag: (o) => money(o.total), says: `${nameOf(big)}, for ${money(big.total)}.` },
];
const EVERY = 5.5;
const tag = (o, ask) => (ask.rows.includes(o) ? ask.tag(o) : o.pickup);

/** The breads that look out of a bag: some of everything in it, tall ones at the back. */
function bag(o) {
  const show = o.items.flatMap(([id, n]) => Array.from({ length: Math.min(n, id === 3 ? 3 : 2) }, () => id)).slice(0, 4).sort((a, b) => (b === 3) - (a === 3));
  const breads = show.map((id, i) => { const x = 60 + (i - (show.length - 1) / 2) * (72 / Math.max(3, show.length)), lean = (hash(o.id, i) - 0.5) * 26; return id === 3 ? loaf(3, x, 66, 0.92, 90 + lean * 0.6) : loaf(id, x, 72 + hash(o.id, i + 9) * 8, 0.62, lean); });
  return `<svg viewBox="0 0 120 190" aria-hidden="true">${breads.join('')}<path d="M10 66l7 6 8-6 8 6 9-6 9 6 9-6 9 6 9-6 9 6 8-6 8 6 7-6v117q0 7-7 7H17q-7 0-7-7z" fill="var(--kraft)"/><path d="M92 71l8-5 10 0v117q0 7-7 7h-6z" fill="#000" opacity=".12"/><path d="M10 172h100v11q0 7-7 7H17q-7 0-7-7z" fill="#000" opacity=".08"/></svg>`;
}

export const html = `<div class="bg"><div class="bg__k" role="group" aria-label="Ask the database">${ASKS.map((a, i) => `<button type="button" aria-pressed="${!i}">${a.ask}</button>`).join('')}</div>
  <ul class="bg__b" aria-label="orders_today">${ORDERS.map((o, i) => `<li style="--i:${i}"${early.includes(o) ? ' data-hit' : ''}>${bag(o)}<p><b>${nameOf(o)}</b><span>${o.pickup}</span></p></li>`).join('')}</ul>
  <p class="bg__s">${mark('claude')}<span class="ed-reserve"><code>${sql(ASKS[0].sql)}</code>${reserveHTML(ASKS.map((a) => `<code>${sql(a.sql)}</code>`))}</span></p>
  <p class="bg__a ed-reserve"><span aria-live="polite">${ASKS[0].says}</span>${reserveHTML(ASKS.map((a) => a.says))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.bg'), keys = [...el.querySelectorAll('button')], line = el.querySelector('.bg__s code'), says = el.querySelector('.bg__a > span'), bags = [...el.querySelectorAll('li')], tags = bags.map((b) => b.querySelector('span')); let at = 0, since = 0.4 - EVERY, /* the next question comes soon after you arrive */ held = false, shown = -1, ready = true;
  // The words of the SQL stand in their places from the start and appear one after another, so the line never moves.
  const write = () => { line.innerHTML = sql(ASKS[at].sql).replace(/(<i[^>]*>.*?<\/i>|[^\s<]+)/g, '<b>$1</b>'); shown = -1; };
  const answer = () => { const a = ASKS[at]; ORDERS.forEach((o, i) => { bags[i].toggleAttribute('data-hit', a.rows.includes(o)); tags[i].textContent = tag(o, a); }); says.textContent = a.says; ready = true; el.removeAttribute('data-ask'); };
  const choose = (i) => { at = i; ready = false; press(keys, i); write(); el.toggleAttribute('data-ask', true); };
  const scene = timeline({ el, still: 0, frame(t) {
    if (STILL) return; const u = t - since; if (u > EVERY && !held) { since = t; choose((at + 1) % ASKS.length); return; }
    if (ready) return; const words = [...line.children], n = Math.round(words.length * clamp((u - 0.15) / 0.75)); if (n !== shown) { shown = n; words.forEach((w, i) => w.toggleAttribute('data-on', i < n)); }
    if (u > 1.05) answer();
  } });
  keys.forEach((b, i) => { b.onclick = () => { held = true; since = scene.t; choose(i); if (STILL) { [...line.children].forEach((w) => w.setAttribute('data-on', '')); answer(); } }; });
}
