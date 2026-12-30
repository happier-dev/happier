// "Why is this red?" on four pages of the app. The question never says where you are; a line runs from the word "this" to the thing it means,
// and the answer is another one every time. Then "Fix this." and it is fixed. In Side Chat you type the same.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, clamp, ease, press, set, timeline, typed } from '../scene.js';
import { paintVoice } from './parts.js';
import { app, bar, icon } from './shell.js';

const step = (g, name, by, note, attrs = '') => `<li ${attrs}>${icon(g, 17)}<span><b>${name}</b><small>${by}</small></span><em>${note}</em></li>`;
const PAGES = [
  { name: 'A run', tab: ['workflow', 'Prepare the 0.3 release'], list: 'Workflows', items: [['workflow', 'Prepare the release', ''], ['workflow', 'Nightly updates', '6h'], ['workflow', 'Triage issues', '1d'], ['workflow', 'Christmas menu', '2d']], rail: 3,
    page: `<p class="vx-h"><span><b>Prepare the 0.3 release</b><small>MacBook Pro, started 14:02</small></span></p><ul class="vth-run">${step('circleCheck', 'Gather changes', 'Claude Code', '2 min')}${step('circleCheck', 'Write changelog', 'Codex', '6 min')}${step('activity', 'Run test suite', 'Codex', '<q data-red="Failed" data-green="Passed">Failed</q>', 'data-row')}${step('clock', 'Publish summary', 'Claude Code', 'Waiting')}</ul>`,
    why: 'Two checkout tests ran out of time. Step 2 had shortened their wait.', did: 'I put the wait back and ran it again. All 142 tests pass.' },
  { name: 'A table', tab: ['table', 'ingredients'], list: 'shop database', items: [['table', 'orders', '312'], ['table', 'ingredients', '48'], ['table', 'customers', '1,204'], ['table', 'recipes', '36']], on: 1, rail: 5,
    page: `<p class="vx-h"><span><b>ingredients</b><small>shop, 48 rows</small></span></p><table class="vth-tab"><thead><tr><th>Name</th><th>Supplier</th><th>Minimum</th><th>In stock</th></tr></thead><tbody>${[['Butter', 'Alder Dairy', '8 kg', '21 kg'], ['Rye flour', 'Hill Mill', '10 kg', '<q data-red="4 kg" data-green="4 + 25 kg">4 kg</q>'], ['Sea salt', 'Hill Mill', '2 kg', '6 kg'], ['Yeast', 'Alder Dairy', '1 kg', '3 kg']].map((r) => `<tr>${r.map((c, i) => `<td>${i ? c : `<b>${c}</b>`}</td>`).join('')}</tr>`).join('')}</tbody></table>`,
    why: 'Rye flour is under its minimum. At this pace it lasts until Thursday.', did: 'I added 25 kg to Wednesday’s delivery. You can still change it.' },
  { name: 'A design', tab: ['pencil', 'Christmas poster'], list: 'Layers', items: [['hash', 'Poster', ''], ['image', 'Bread', ''], ['tag', 'Title', ''], ['clock', 'Opening hours', '']], on: 3, rail: 2,
    page: '<div class="vth-art"><div><b>Christmas market</b><svg viewBox="0 0 120 74" aria-hidden="true"><path d="M10 44q0-32 50-32t50 32q0 18-14 18H24q-14 0-14-18z" fill="#b9722f"/><path d="M34 26l10 14M56 20l10 16M78 24l9 14" stroke="#f4dcae" stroke-width="5" stroke-linecap="round"/></svg><span data-grow>Saturday from 8 to 14</span></div><q data-red="Priya: too small" data-green="Resolved">Priya: too small</q></div>',
    why: 'That’s Priya’s comment: nobody can read the opening hours on a phone.', did: 'They’re twice the size, and I answered Priya’s comment.' },
  { name: 'A bill', tab: ['chart', 'December'], list: 'Usage', items: [['chart', 'Overview', ''], ['server', 'Hosting', ''], ['sparkle', 'Models', ''], ['clock', 'Limits', '']], on: 1, rail: 4,
    page: `<p class="vx-h"><span><b>December</b><small>Hosting, of the limits you set</small></span></p><ul class="vth-bill">${[['Shop', 41], ['Orders database', 64], ['Previews', 118], ['Backups', 22]].map(([n, v]) => `<li><b>${n}</b><i><s style="--v:${Math.min(100, v)}%"${v > 100 ? ' data-over' : ''}></s></i>${v > 100 ? `<q data-red="${v}%" data-green="3 off">${v}%</q>` : `<em>${v}%</em>`}</li>`).join('')}</ul>`,
    why: 'Previews went over your limit. Three belong to changes you merged last week.', did: 'I switched those three off. The other two stay on.' },
];
const ASKS = ['Why is this red?', 'Fix this.'], split = (s) => s.replace('this', '<mark>this</mark>');
/** Seconds on a page: it slides in, the line finds it, the answer, the second sentence, the change. */
const T = { slide: 0.55, line: 0.6, say: 1.05, said: 2.1, fix: 4.5, did: 5.3, end: 8.4 };
const ALL = PAGES.flatMap((p) => [p.why, p.did]);
const chat = (p) => `<aside class="vth-side"><p>${icon('chat', 15)}<b>Side Chat</b><small>Sees ${p.tab[1]}</small></p><div><p class="vth-me">Why is this red?</p><p>${p.why}</p><p class="vth-me" data-late>Fix this.</p><p data-late>${p.did}</p></div><span>Ask about this page</span></aside>`;

export const html = `<div class="vth"><p class="vth__q" aria-live="polite"><span>“${split(ASKS[0])}”</span></p>
  <div class="vth__v"><div class="vth__t">${PAGES.map((p, i) => `<div class="vth__w"${i ? ' data-far' : ''}>${app({ ...p, side: chat(p) })}</div>`).join('')}</div>
    ${bar(ASKS[0], `<p class="vx-bar__a ed-reserve"><span>${PAGES[0].why}</span>${reserveHTML(ALL)}</p>`)}</div>
  <svg class="vth__l" aria-hidden="true"><path pathLength="1"/><ellipse pathLength="1"/></svg></div>
  <div class="v-keys vth__k" role="group" aria-label="The page you are on">${PAGES.map((p, i) => `<button type="button" aria-pressed="${!i}">${p.name}</button>`).join('')}<button type="button" data-chat aria-pressed="false">${icon('chat', 17)}Type it in Side Chat</button></div>`;

export function mount(host) {
  const el = host.querySelector('.vth'), ask = el.querySelector('.vth__q span'), track = el.querySelector('.vth__t'), wins = [...el.querySelectorAll('.vth__w')], reds = wins.map((w) => w.querySelector('q')), says = el.querySelector('.vx-bar__a span'), you = el.querySelector('.vx-bar__you span'), art = el.querySelector('.vth__l'), [path, ring] = art.children;
  const keys = [...host.querySelectorAll('.vth__k button:not([data-chat])')], typing = host.querySelector('[data-chat]');
  let at = 0, start = 0, asked = false, from = 0, x = 0, held = false; paintVoice(el);
  const go = (i, t) => { asked = STILL && i === at && !asked; from = x; at = i; start = t; press(keys, i); wins.forEach((w, k) => w.toggleAttribute('data-far', k !== i)); };
  /** From the word to the thing: down out of the sentence, and round what it means. */
  function aim() {
    const o = el.getBoundingClientRect(), a = ask.querySelector('mark').getBoundingClientRect(), r = reds[at].getBoundingClientRect(), x0 = a.left + a.width / 2 - o.left, y0 = a.bottom - o.top + 3, cx = r.left + r.width / 2 - o.left, cy = r.top + r.height / 2 - o.top, rx = r.width / 2 + 11, ry = r.height / 2 + 9, side = cx > x0 ? -1 : 1;
    path.setAttribute('d', `M${x0} ${y0}C${x0} ${y0 + (cy - y0) * 0.62} ${cx + side * 20} ${y0 + (cy - y0) * 0.3} ${cx} ${cy - ry}`); for (const [k, v] of Object.entries({ cx, cy, rx, ry })) ring.setAttribute(k, v);
  }
  const scene = timeline({ el, still: 0, frame(t) {
    let u = STILL ? (asked ? T.end - 0.1 : T.fix - 0.1) : t - start; if (!STILL && u > (held ? T.end * 1.6 : T.end)) { held = false; go((at + 1) % PAGES.length, t); u = 0; }
    const page = PAGES[at], late = u > T.fix, fixed = u > T.did, k = STILL ? 1 : ease(u / T.slide), wide = wins[1].offsetLeft - wins[0].offsetLeft; x = from + (at - from) * k; track.style.transform = `translateX(${(-x * wide).toFixed(1)}px)`;
    const words = split(ASKS[late ? 1 : 0]); if (ask.dataset.w !== words) { ask.dataset.w = words; ask.innerHTML = `“${words}”`; set(you, ASKS[late ? 1 : 0]); }
    const p = page.why, d = page.did; typed(says, fixed ? d : p, STILL ? 1 : fixed ? (u - T.did) / 0.9 : (u - T.say) / (T.said - T.say));
    reds.forEach((q, i) => { const ok = i === at && fixed, word = ok ? q.dataset.green : q.dataset.red; set(q, word); wins[i].toggleAttribute('data-ok', ok); wins[i].toggleAttribute('data-late', i === at && late); });
    if (k === 1) aim(); const pull = late ? clamp((u - T.fix - 0.1) / 0.45) : clamp((u - T.line) / 0.45); path.style.strokeDashoffset = 1 - pull; ring.style.strokeDashoffset = 1 - clamp((pull - 0.75) * 4); art.style.opacity = k === 1 ? 1 : 0; art.toggleAttribute('data-ok', fixed);
  } });
  keys.forEach((b, i) => { b.onclick = () => { held = true; go(i, scene.t); scene.redraw(); }; });
  wins.forEach((w, i) => w.addEventListener('click', () => { if (i !== at) keys[i].click(); }));
  typing.onclick = () => { const on = typing.getAttribute('aria-pressed') !== 'true'; typing.setAttribute('aria-pressed', String(on)); el.toggleAttribute('data-chat', on); held = true; go(at, scene.t); from = at; scene.redraw(); };
}
