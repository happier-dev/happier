// The two moments of the app on this page, for one example: how the bakery's checkout explains delivery. First the session where somebody asks
// for two ways, with the page they come from beside them. Then a finished test, which says in a sentence what the numbers can carry.
import { composer, head, icon, mark, say, state, tools, you } from '../../engines/aui.js';
import { STILL, set, timeline, typed } from '../scene.js';
import { range } from './coin.js';

/* ── Ask for two ways ── */
const VAN = '<svg width="30" height="20" viewBox="0 0 30 20" aria-hidden="true"><path d="M1 3h17v12H1zM18 7h6l5 5v3H18z" fill="currentColor"/><circle cx="8" cy="16" r="3" fill="currentColor" stroke="var(--sheet)" stroke-width="1.500"/><circle cx="23" cy="16" r="3" fill="currentColor" stroke="var(--sheet)" stroke-width="1.500"/></svg>';
const ROW = (l, r, cls = '') => `<p class="ck-r ${cls}"><span>${l}</span><span>${r}</span></p>`;
/** What is asked, and what the two agents made of it: the delivery part, and the button. */
const ASKS = [
  { chip: 'The delivery line', ask: 'Try two ways to explain delivery on our checkout.', b: ['<b>Order by 2 pm.</b><span>On your table tomorrow.</span>', 'Pay'], c: [`${VAN}<b>Free from €40</b><span class="ck-bar"><i></i></span><span>€7 to go</span>`, 'Pay'], names: ['Says when', 'Says how much'] },
  { chip: 'The button', ask: 'Try two other buttons on our checkout.', b: ['<span>Delivery</span><b>€4.50</b>', 'Bake it for me'], c: ['<span>Delivery</span><b>€4.50</b>', 'Pay €37.50'], names: ['Warmer', 'Says the sum'] },
  { chip: 'The whole page', ask: 'Try two very different checkouts.', b: ['<b>One page, one button.</b><span>Delivery included.</span>', 'Order with one tap'], c: ['<b>First, your address.</b><span>Step 1 of 3</span>', 'Next: choose a day'], names: ['All in one', 'Step by step'] },
];
const phone = (id, name, by, box, btn) => `<figure class="ck" data-v="${id}"><div class="ck__f"><p class="ck__t">Rye &amp; Co.</p><p class="ck__h">Your basket</p>${ROW('Rye loaf', '€8.00')}${ROW('Cinnamon buns', '€15.00')}${ROW('Butter', '€10.00')}<div class="ck__d" data-box>${box}</div><span class="ck__b" data-btn>${btn}</span></div><figcaption><b data-name>${name}</b><span>${by}</span></figcaption></figure>`;
export const askHTML = `<div class="ask" data-b data-c><div class="ask__g"><div class="aui ask__w">${head({ mark: 'm:claude', title: 'Checkout, two ways', sub: 'rye-web' })}<div class="aui-body">${you(`<span data-ask>${ASKS[0].ask}</span>`)}<div class="ask__a" data-ans>${tools([{ g: 'm:claude', name: 'Version B', detail: 'by Claude Code' }, { g: 'm:codex', name: 'Version C', detail: 'by Codex' }], { status: icon('circleCheck', 15) })}${say('Both are ready beside the original. Your visitors still see the original.')}</div></div>${composer({ placeholder: 'Make C a bit calmer', chips: [{ g: 'm:claude', label: 'Claude Code' }] })}</div>
    <div class="ask__p">${phone('a', 'The original', 'What everybody sees', '<span>Delivery</span><b>Added at the end</b>', 'Pay')}${phone('b', ASKS[0].names[0], `${mark('claude', 13)} Claude Code`, ...ASKS[0].b)}${phone('c', ASKS[0].names[1], `${mark('codex', 13)} Codex`, ...ASKS[0].c)}</div></div>
  <div class="ab-k">${ASKS.map((a, i) => `<button type="button" aria-pressed="${!i}">${a.chip}</button>`).join('')}</div></div>`;
export function mountAsk(host) {
  const el = host.querySelector('.ask'), keys = [...el.querySelectorAll('.ab-k button')], ask = el.querySelector('[data-ask]'), at = (v, q) => el.querySelector(`[data-v="${v}"] [data-${q}]`); let i = 0, since = STILL ? 9 : 0, hold = 0, drawn = 0;
  const pages = () => { drawn = i; const a = ASKS[i]; ['b', 'c'].forEach((v, k) => { at(v, 'box').innerHTML = a[v][0]; at(v, 'btn').textContent = a[v][1]; at(v, 'name').textContent = a.names[k]; }); };
  const go = (n, mine) => { i = n; since = STILL ? 9 : 0; hold = mine ? 8 : 0; keys.forEach((b, k) => b.setAttribute('aria-pressed', String(k === n))); if (STILL) { pages(); set(ask, ASKS[n].ask); } };
  keys.forEach((b, n) => { b.onclick = () => { go(n, true); scene.redraw(); }; });
  const scene = timeline({ el, frame(t, dt) { since += dt; if (!STILL) typed(ask, ASKS[i].ask, since / 0.9); const b = since > 1.5, c = since > 2.1; el.toggleAttribute('data-work', !b && !STILL); el.toggleAttribute('data-b', b); el.toggleAttribute('data-c', c); if (b && drawn !== i) pages(); if (!STILL && since > 6.4 + hold) go((i + 1) % 3, false); } });
}

/* ── What a finished test says ── */
const LIMITS = { ok: [['Errors', 'Stayed within', 'At most 1 more in 100'], ['Page opens in time', 'Stayed within', 'At most 0.2 s slower']], bad: [['Errors', 'Got worse', '2 more in 100, and 1 was allowed'], ['Page opens in time', 'Stayed within', 'At most 0.2 s slower']], open: [['Errors', 'Can’t rule it out', 'Too few visitors to be sure'], ['Page opens in time', 'Can’t rule it out', 'Too few visitors to be sure']] };
export const CASES = [
  { tab: 'A winner', n: 3700, hits: [111, 185], limits: LIMITS.ok, title: 'B is better', text: 'About 5 of 100 visitors ordered instead of 3, from 3,700 visitors each.', act: 'Keep B' },
  { tab: 'Too few', n: 100, hits: [3, 5], limits: LIMITS.open, title: 'Too few visitors took part to say', text: 'The same 5 and 3 in 100, and it means nothing yet. 1,200 for each version were planned.', act: 'Another round' },
  { tab: 'Too close', n: 1200, hits: [36, 44], limits: LIMITS.ok, title: 'Too close to call', text: 'If there is a difference, it is too small to show here. The original stays. Try something bolder.', act: 'Another round' },
  { tab: 'Better, but', n: 3700, hits: [111, 185], limits: LIMITS.bad, title: 'More orders, and more errors', text: 'More of B’s visitors ordered, but errors went above the limit. The original stays, and you decide.', act: 'Look into it' },
];
const MAX = 12, pct = (v) => `${((v * 100) / MAX * 100).toFixed(1)}%`;
const ver = (id, name) => `<div class="rs__v" data-v="${id}"><p><b>${name}</b><span data-of></span></p><div class="rs__r" aria-hidden="true"><i></i><u></u></div><p class="rs__n"><b data-pct></b><span data-range></span></p></div>`;
const facts = (c, k) => { const r = c.hits[k] / c.n, [a, b] = range(c.hits[k], c.n); return { r, a, b, of: `${c.hits[k].toLocaleString('en-US')} of ${c.n.toLocaleString('en-US')} ordered`, pct: `${(r * 100).toFixed(1).replace('.0', '')} in 100`, range: `between ${(a * 100).toFixed(1)} and ${(b * 100).toFixed(1)}` }; };
const limits = (c) => c.limits.map(([n, s, d]) => `<li data-s="${s === 'Stayed within' ? 'ok' : s === 'Got worse' ? 'bad' : 'open'}"><i></i><span><b>${n}</b><small>${d}</small></span><em>${s}</em></li>`).join('');
const fill = (html, c) => ['a', 'b'].reduce((h, id, k) => { const f = facts(c, k); return h.replace(`data-v="${id}">`, `data-v="${id}" style="--a:${pct(f.a)};--b:${pct(f.b)};--p:${pct(f.r)}">`).replace('<span data-of></span>', `<span data-of="1">${f.of}</span>`).replace('<b data-pct></b>', `<b data-pct="1">${f.pct}</b>`).replace('<span data-range></span>', `<span data-range="1">${f.range}</span>`); }, html);
export const resultHTML = `<div class="rs"><div class="ab-k">${CASES.map((c, i) => `<button type="button" aria-pressed="${!i}">${c.tab}</button>`).join('')}</div>
  <div class="aui rs__w">${head({ mark: 'chart', title: 'How we explain delivery', sub: 'A/B test · Checkout · Orders within 7 days', extra: state({ fixed: 'done', done: 'Finished' }) })}<div class="rs__b" aria-live="off"><p class="rs__t"><b data-title>${CASES[0].title}</b><span data-text>${CASES[0].text}</span></p><div class="rs__vs">${fill(ver('a', 'The original') + ver('b', 'B, says when'), CASES[0])}</div><p class="rs__x" aria-hidden="true"><span>0</span><span>of 100 visitors</span><span>${MAX}</span></p><ul class="rs__l">${limits(CASES[0])}</ul><p class="rs__f"><span class="aui-btn aui-btn--quiet">Open the visitors in Insights</span><span class="aui-btn aui-btn--primary" data-act>${CASES[0].act}</span></p></div></div></div>`;
export function mountResult(host) {
  const el = host.querySelector('.rs'), keys = [...el.querySelectorAll('.ab-k button')], q = (s) => el.querySelector(s); let i = 0, since = 0, hold = 0;
  function go(n, mine) { i = n; since = 0; hold = mine ? 12 : 0; const c = CASES[n]; keys.forEach((b, k) => b.setAttribute('aria-pressed', String(k === n))); q('[data-title]').textContent = c.title; q('[data-text]').textContent = c.text; q('[data-act]').textContent = c.act; q('.rs__l').innerHTML = limits(c); ['a', 'b'].forEach((id, k) => { const f = facts(c, k), v = q(`[data-v="${id}"]`); v.style.setProperty('--a', pct(f.a)); v.style.setProperty('--b', pct(f.b)); v.style.setProperty('--p', pct(f.r)); v.querySelector('[data-of]').textContent = f.of; v.querySelector('[data-pct]').textContent = f.pct; v.querySelector('[data-range]').textContent = f.range; }); }
  keys.forEach((b, n) => { b.onclick = () => go(n, true); });
  // The ranges draw themselves when you arrive.
  let drawn = STILL; if (!STILL) el.querySelectorAll('[data-v]').forEach((v) => ['--a', '--b', '--p'].forEach((k) => v.style.setProperty(k, '0%')));
  timeline({ el, frame(t, dt) { since += dt; if (!drawn && dt) { drawn = true; go(i, false); } if (!STILL && since > 4.6 + hold) go((i + 1) % CASES.length, false); } });
}
