// The board game with the faces: forty customers of a bakery on forty flaps. Ask, and whoever it isn't about drops, clack, clack, clack. The ones
// left put their hand up. Every answer is worked out from the rows below, so the question, the SQL and the faces always agree.
import { head, mark } from '../../scenes/markup.js';
import { STILL, hash, set, timeline } from '../../scenes/scene.js';
import { person } from '../../scenes/teams/people.js';

const NAMES = 'Maya Jonas Priya Ben Ana Sam Jules Alex Lena Omar Ida Tom Noor Emil Rosa Finn Mina Leo Greta Hugo Zoe Paul Yuki Carl Elsa Nils Lucia Theo Aisha Max Olga Ravi Clara Jan Pia Milo Eva Luis Tilda Kofi'.split(' ');
const CUTS = ['long', 'bob', 'bun', 'short', 'curls', 'swoop', 'beanie', 'bald'], SKIN = ['#f3cfb3', '#e0a87e', '#b97a50', '#8a5636', '#f0c19c', '#cf946a'], HAIR = ['#3b2a20', '#1d1a1c', '#7a4a26', '#c98b3f', '#a63f2a', '#8d8a88'], CLOTH = ['#c9764f', '#5d8f5a', '#4f7fae', '#b58a35', '#9a5f86', '#3e8d8d', '#7a6fb5', '#d0605a'];
/** The table: how often somebody ordered this week, whether it is paid, whether it was rye. */
const CUSTOMERS = NAMES.map((name, i) => ({ name, orders: 1 + Math.floor(hash(i, 5) * 1.9) + (hash(i, 6) > 0.9 ? 1 : 0), paid: hash(i, 7) > 0.34, rye: hash(i, 8) > 0.56 }));
const ASK = [
  { q: 'Who ordered twice?', sql: 'orders >= 2', is: (c) => c.orders >= 2 },
  { q: 'Who still has to pay?', sql: 'NOT paid', is: (c) => !c.paid },
  { q: 'Who likes rye?', sql: "bread = 'rye'", is: (c) => c.rye },
];
const answer = (on) => CUSTOMERS.map((c) => ASK.every((a, i) => !on[i] || a.is(c)));
const where = (on) => { const parts = ASK.filter((_, i) => on[i]).map((a) => a.sql); return `SELECT name FROM customers${parts.length ? ` WHERE ${parts.join(' AND ')}` : ''};`; };
const count = (rows) => { const n = rows.filter(Boolean).length; return n === rows.length ? `${n} customers` : `${n} of ${rows.length}`; };

/** Eight heads, drawn once with the colours left open; every face on the board is one of them in its own colours. */
const HEADS = `<svg class="flap__defs" aria-hidden="true">${CUTS.map((hair) => person({ hair, tint: 0, skin: 0, cloth: 'var(--c)' }).replace(/^<svg[^>]*>/, `<symbol id="flap-${hair}" viewBox="10 0 100 124">`).replace(/<\/svg>$/, '</symbol>').replaceAll('#3b2a20', 'var(--k)').replaceAll('#f3cfb3', 'var(--s)')).join('')}</svg>`;
const flap = ({ name }, i) => `<li style="--s:${SKIN[(i * 7 + 2) % 6]};--k:${HAIR[(i * 5 + (i >> 3)) % 6]};--c:${CLOTH[(i * 3 + (i >> 2)) % 8]}"><i></i><span><svg viewBox="0 0 100 124" aria-hidden="true"><use href="#flap-${CUTS[(i * 3 + (i >> 3)) % 8]}"/></svg><b>${name}</b></span></li>`;
const START = [true, true, true];

export const html = ({ id, more }) => { const rows = answer(START); return `<div class="flap">${head({ id, more, h2: 'Ask your data. It&nbsp;puts&nbsp;its&nbsp;hand&nbsp;up.', p: 'Ask in your own words. An agent writes the SQL, you see it, and the rows it is about come&nbsp;forward.' })}
  <div class="flap__k" role="group" aria-label="Ask the customers table">${ASK.map((a, i) => `<button type="button" aria-pressed="${START[i]}">${a.q}</button>`).join('')}</div>
  <div class="flap__t"><ul>${CUSTOMERS.map((c, i) => flap(c, i).replace('<li', rows[i] ? '<li class="is-up"' : '<li class="is-off"')).join('')}</ul></div>
  <p class="flap__q">${mark('claude')}<code>${where(START)}</code><b aria-live="polite">${count(rows)}</b></p>${HEADS}</div>`; };

/** What plays by itself: everybody up, then one question after the other, and a look at who is left. */
const N = false, Y = true, PLAY = [[0, [N, N, N]], [0.6, [Y, N, N]], [2.7, [Y, Y, N]], [4.7, [Y, Y, Y]], [9.6, [N, N, N]], [10.8, [N, N, Y]], [13, [N, Y, Y]], [17.4, null]];
export function mount(el) {
  const list = el.querySelector('ul'), flaps = [...list.children], keys = [...el.querySelectorAll('.flap__k button')], sql = el.querySelector('code'), total = el.querySelector('.flap__q b');
  let on = START, at = -1, held = false;
  /** Each flap falls a moment after its neighbour on the left, so the answer runs across the board. */
  function show(next) {
    on = next; const rows = answer(on), some = rows.some((r) => !r), columns = Math.round(list.clientWidth / flaps[0].clientWidth) || 1;
    flaps.forEach((f, i) => { f.style.setProperty('--w', `${STILL ? 0 : (i % columns) * 55 + Math.floor(i / columns) * 35 + Math.round(hash(i, 3) * 60)}ms`); f.classList.toggle('is-off', !rows[i]); f.classList.toggle('is-up', rows[i] && some); });
    keys.forEach((b, i) => b.setAttribute('aria-pressed', String(on[i]))); set(sql, where(on)); set(total, count(rows));
  }
  // Your first question starts from everybody; each one after it is asked of those who are still up.
  keys.forEach((b, i) => { b.onclick = () => { if (!held) on = [N, N, N]; held = true; show(on.map((v, k) => (k === i ? !v : v))); }; });
  if (STILL) { show(START); return; }
  timeline({ el: list, frame(t) {
    if (held) return; const u = t % PLAY.at(-1)[0], k = PLAY.findLastIndex(([a]) => u >= a); if (k !== at) { at = k; show(PLAY[k][1]); }
  } });
}
