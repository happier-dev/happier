// The same shopping, twice. Without Code Mode the agent walks to the shop for every single thing and carries the whole crate home. With
// Code Mode it writes one list, goes once, and comes back with the answer. Every number on the page about it is here.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { icon } from '../../engines/aui.js';
import { sign } from './parts.js';

const SHOPS = [{ id: 'sentry', name: 'Sentry', x: 60, c: '#7a5bd0', n: 2 }, { id: 'github', name: 'GitHub', x: 74, c: '#3d6fd6', n: 16 }, { id: 'homes', name: 'Happier', x: 88, c: '#e08a2e', n: 1 }];
export const CALLS = SHOPS.reduce((n, s) => n + s.n, 0);
/** What each trip is for, and how much raw output it brings home. */
export const TRIPS = [
  { shop: 0, what: 'Search new issues', note: '212 issues', kb: 38 }, { shop: 0, what: 'Read the top issue', note: 'with its stack trace', kb: 9 }, { shop: 1, what: 'List open pull requests', note: '14 PRs', kb: 21 },
  { shop: 1, what: 'Read every PR’s changed files', note: '14 PRs', kb: 25 }, { shop: 1, what: 'Check CI on the suspect PR', note: '#482', kb: 6 }, { shop: 2, what: 'List your machines', note: 'and who is free', kb: 4 },
].map((t) => ({ ...t, of: SHOPS[t.shop].name }));
export const TOTAL = TRIPS.reduce((n, t) => n + t.kb, 0), ANSWER = 0.1;
const WALK = 2.35, LAP = TRIPS.length * WALK + 5;

const crate = (kb, on = true) => `<i class="tr__x"${on ? ' data-on' : ''} style="width:${Math.round(34 + kb * 1.9)}px;height:${Math.round(24 + kb * 1.05)}px">${kb} KB</i>`;
const home = `<svg class="tr__home" viewBox="0 0 118 122" width="118" aria-hidden="true"><path class="wall" d="M12 50h94v72H12z"/><path class="roof" d="M0 54 59 6l59 48z"/><path class="door" d="M66 78h26v44H66z"/><path class="pane" d="M26 70h24v24H26z"/></svg>`;
const shop = (s) => `<div class="tr__shop" style="--x:${s.x}%;--c:${s.c}">${s.id === 'homes' ? `<i class="pl-m">${icon('server', 24)}</i>` : sign(s.id, 26)}<svg viewBox="0 0 112 96" width="112" aria-hidden="true"><path class="wall" d="M8 22h96v74H8z"/><path class="door" d="M68 48h24v48H68z"/><path class="pane" d="M18 50h40v26H18z"/>${Array.from({ length: 7 }, (_, i) => `<path class="${i % 2 ? 'b' : 'a'}" d="M${i * 16} 8h16v22a8 8 0 0 1-16 0z"/>`).join('')}</svg><b>${s.name}</b></div>`;
const walker = (id, what) => `<div class="tr__go" data-who="${what}" aria-hidden="true"><u></u><u></u><i>${sign(id, 26)}</i><div class="tr__p"></div></div>`;
const list = '<span class="tr__list"><i></i><i></i><i style="width:18px"></i></span>', note = `<span class="tr__note">${ANSWER} KB</span>`;

export const html = `<div class="tr"><div class="tr__w"><p class="tr__h"><b>Without Code Mode</b> · <em data-n>${TRIPS.length} model turns, ${TOTAL} KB</em></p>${home}<div class="tr__pile">${TRIPS.map((t) => crate(t.kb)).join('')}</div>${SHOPS.map(shop).join('')}${walker('claude', 'six')}</div>
  <div class="tr__w"><p class="tr__h"><b>With Code Mode</b> · <em data-n>1 model turn, ${ANSWER} KB</em></p>${home}<div class="tr__pile"><span class="tr__note tr__x" data-on style="background:#fffaf0;box-shadow:0 0 0 1px rgba(0,0,0,.16);border-radius:5px">${ANSWER} KB</span></div>${SHOPS.map(shop).join('')}${walker('claude', 'one')}</div>
  <div class="tr__f"><button type="button" class="pl-b">Send them again</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.tr'), [slow, fast] = [...el.querySelectorAll('.tr__w')].map((w) => ({ w, go: w.querySelector('.tr__go'), hands: w.querySelector('.tr__p'), legs: [...w.querySelectorAll('u')], pile: [...w.querySelectorAll('.tr__pile .tr__x')], n: w.querySelector('[data-n]'), holds: null }));
  const carry = (one, html) => { if (one.holds !== html) { one.holds = html; one.hands.innerHTML = html; } };
  const door = (w) => { const h = w.querySelector('.tr__home'), box = h.getBoundingClientRect(); return box.left - w.getBoundingClientRect().left + box.width * 0.78; }, front = (w, i) => { const s = w.querySelectorAll('.tr__shop')[i]; return s.offsetLeft + s.offsetWidth * 0.72; };
  const stand = (one, x, step) => { one.go.style.translate = `${(x - 23).toFixed(1)}px`; one.legs.forEach((leg, i) => { leg.style.transform = `rotate(${(Math.sin(step + i * Math.PI) * 30).toFixed(1)}deg)`; }); };
  const text = (node, s) => { if (node.textContent !== s) node.textContent = s; };
  const api = timeline({ el, len: LAP, still: LAP - 1, frame(t) {
    // Upstairs: out and back for every thing.
    const n = Math.min(TRIPS.length, Math.floor(t / WALK)), trip = TRIPS[n], k = (t % WALK) / WALK, from = door(slow.w);
    slow.pile.forEach((c, i) => c.toggleAttribute('data-on', i < n));
    text(slow.n, n ? `${n} model turn${n > 1 ? 's' : ''}, ${TRIPS.slice(0, n).reduce((a, x) => a + x.kb, 0)} KB` : 'the first trip');
    if (trip) { const far = front(slow.w, trip.shop) - from, there = k < 0.5 ? ease(k / 0.46) : 1 - ease((k - 0.54) / 0.46); stand(slow, from + far * there, t * 21); carry(slow, k > 0.5 ? crate(trip.kb) : ''); } else { stand(slow, from, 0); carry(slow, ''); }
    // Downstairs: one round with the list in hand, past all three shops.
    const go = clamp((t - 0.2) / 7.4), start = door(fast.w), stops = [start, front(fast.w, 0), front(fast.w, 1), front(fast.w, 2), start], leg = Math.min(3, Math.floor(go * 4)), part = go >= 1 ? 1 : ease(go * 4 - leg) , x = stops[leg] + (stops[leg + 1] - stops[leg]) * part;
    stand(fast, x, go < 1 ? t * 19 : 0); carry(fast, go >= 1 ? '' : leg === 3 ? note : list); fast.pile[0].toggleAttribute('data-on', go >= 1);
    text(fast.n, go >= 1 ? `1 model turn, ${ANSWER} KB` : 'one list for everything');
  } });
  el.querySelector('.pl-b').onclick = () => { if (!STILL) { api.t = 0; api.redraw(); } };
}
