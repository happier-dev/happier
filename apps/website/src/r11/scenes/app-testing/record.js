// Where a test comes from, in the app's own recorder: you say it in a sentence, your agent writes the list, or you use the app yourself and every click
// becomes a step with its check. The small Ledger is real: whatever a visitor clicks in it is recorded, and "Keep these steps" runs it again with nobody at
// the mouse. The screens are qhome-empty, session-plan, qtest-record and qsave-all of the approved design (.happier/design-lab/qa-1216).
import { mark } from '../markup.js';
import { STILL, ease, timeline, typed } from '../scene.js';
import { keysHTML, sayHTML, speak } from '../providers/parts.js';

const FILTERS = { all: ['All transactions', '1,284'], checking: ['Checking', '902'], big: ['Big dining', '6'], food: ['Groceries over $50', '14'], rides: ['Rides this month', '9'] };
const T = [['Dec 10', 'Whole Foods Market', 'Groceries', '132.18'], ['Dec 10', 'Lyft', 'Transport', '18.40'], ['Dec 9', 'Nori Sushi Bar', 'Dining', '86.40'], ['Dec 8', 'Con Edison', 'Utilities', '96.12'], ['Dec 8', 'Lula’s Kitchen', 'Dining', '54.10'], ['Dec 7', 'Spotify', 'Music', '11.99'], ['Dec 6', 'Trader Joe’s', 'Groceries', '71.25'], ['Dec 5', 'Osteria Due', 'Dining', '118.00'], ['Dec 4', 'Uber', 'Transport', '23.75'], ['Dec 3', 'Casa Verde', 'Dining', '47.80'], ['Dec 2', 'Corner Market', 'Groceries', '58.02'], ['Nov 30', 'Blue Fig', 'Dining', '63.35'], ['Nov 28', 'The Oyster Shed', 'Dining', '92.60'], ['Nov 27', 'City Bikes', 'Transport', '4.50'], ['Nov 26', 'Green Basket', 'Groceries', '64.90'], ['Nov 25', 'Metro', 'Transport', '34.00'], ['Nov 24', 'Harbour Fish', 'Groceries', '52.15'], ['Nov 23', 'Lyft', 'Transport', '14.20'], ['Nov 22', 'Whole Foods Market', 'Groceries', '88.47'], ['Nov 21', 'Uber', 'Transport', '19.60'], ['Nov 20', 'Trader Joe’s', 'Groceries', '57.33'], ['Nov 19', 'Night Bus', 'Transport', '3.80']];
const KIND = { big: 'Dining', food: 'Groceries', rides: 'Transport' }, HUE = { Groceries: '#2f9e8f', Transport: '#4b7be0', Dining: '#e0893c', Utilities: '#8f6be0', Music: '#d65a7a' }, NEW = 'Dinners out';
const rows = (id) => T.filter((r, i) => (KIND[id] ? r[2] === KIND[id] : id === 'checking' ? i % 2 === 0 : true)).slice(0, 7);
const count = (id) => `${FILTERS[id][1]} transactions`;
/** What was done, as the test keeps it: [what it does, what it checks]. */
const say = ([kind, arg], name) => ({ open: () => [`Open “${name(arg)}”`, count(arg)], rename: () => ['Choose Rename', 'The name turns into a field'], type: () => [`Type “${arg}”`, `The field says “${arg}”`], enter: () => ['Confirm the new name', `Still ${FILTERS[arg]?.[1] ?? 6} transactions`], reload: () => ['Open Ledger again', `Still ${count(arg)}`] })[kind]();
const RENAME = [['open', 'big'], ['rename', 'big'], ['type', NEW], ['enter', 'big'], ['reload', 'big']], SHOWN = RENAME.map((s, i) => say(s, (id) => (i > 3 ? NEW : FILTERS[id][0])));
const PLAN = [['Saving a filter shows it in the sidebar', 'Add two filters, save them as “Big dining”, reload'], ['Renaming keeps the filter’s results', 'Open “Big dining”, rename it to “Dinners out”, reload'], ['Deleting asks for confirmation', 'Open its menu, Delete, Cancel, then delete and confirm'], ['Works at 375 px', 'Resize to 375 × 812, open Filters, save from the drawer']];
const SAY = ['<b>Say it in one sentence.</b> Your agent tries it once while you watch, and its steps are kept.', '<b>Or let your agent write the list.</b> It reads what changed and writes down what should be true. You edit it, then approve.', '<b>Or do it yourself.</b> Use the app: every click is a step. Go on, press something in it.'], AGAIN = '<b>The same steps again, with nobody at the mouse.</b> No agent and no tokens, and every check is made again.', KEPT = '<b>Kept.</b> From here on it runs whenever you like: every night, on every pull request, or from your CI.';

/** A visitor may type anything as a name. */
const esc = (t) => t.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const OK = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.6"/><path d="m5.2 8.2 2 2 3.6-4.2"/></svg>';
const step = ([t, c], is = '') => `<li${is ? ` data-is="${is}"` : ''}><i>${OK}</i><b>${esc(t)}</b><span>${esc(c)}</span></li>`;
const plan = ([t, c], i, is = '') => `<li${is ? ` data-is="${is}"` : ''}><i><em>${i + 1}</em>${OK}</i><b>${t}</b><span>${c}</span></li>`;
const side = (s) => { const row = (id) => `<li><button type="button" data-f="${id}"${s.sel === id ? ' aria-current="true"' : ''}><span>${esc(s.names[id] ?? FILTERS[id][0])}</span><small>${FILTERS[id][1]}</small></button></li>`; return `<p>Accounts</p><ul>${row('all')}${row('checking')}</ul><p>Saved filters</p><ul>${row('food')}${row('rides')}${row('big')}</ul>`; };
const main = (s) => { const own = KIND[s.sel], name = esc(s.names[s.sel] ?? FILTERS[s.sel][0]); return `<div class="at-r__top">${s.edit ? `<input value="${s.draft == null ? name : esc(s.draft)}" maxlength="28" aria-label="Name of the filter">` : `<b>${name}</b>`}<small>${count(s.sel)}</small>${own ? `<button type="button" class="at-r__dots" data-m aria-label="More for “${name}”" aria-expanded="${s.menu}">•••</button>` : ''}${s.menu ? '<span class="at-r__menu"><button type="button" data-n>Rename</button></span>' : ''}</div><table><tbody>${rows(s.sel).map(([d, who, kind, sum]) => `<tr><td>${d}</td><td>${who}</td><td><i style="background:${HUE[kind]}"></i>${kind}</td><td>−$${sum}</td></tr>`).join('')}</tbody></table>`; };
const ASK = 'Renaming a saved filter keeps its results', DONE = { sel: 'big', names: { big: NEW }, edit: false, menu: false };

export const html = `<div class="at-r"><div class="at-r__win">
    <div class="at-r__bar"><div><b>Renaming keeps the filter’s results</b><p class="at-r__is">Ran without AI: all 5 passed</p></div><button type="button" class="at-r__go">Keep these steps</button></div>
    <div class="at-r__body"><div class="at-r__stage"><div class="at-r__page"><div class="at-r__url"><i></i><i></i><i></i><span>localhost:5173/transactions</span><button type="button" data-r aria-label="Reload the page"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.600v2.800h-2.800"/></svg></button></div>
        <div class="at-r__app"><div class="at-r__side">${side(DONE)}</div><div class="at-r__main">${main(DONE)}</div></div></div><p class="at-r__rec"><i></i><span>Recording your steps</span></p></div>
      <div class="at-r__list"><p class="at-r__say"><small>What should always work?</small><span>${ASK}</span></p><ol>${SHOWN.map((s) => step(s, 'ok')).join('')}</ol><p class="at-r__hint">Use the app. Each click is a step.</p></div></div>
    <p class="at-r__who" aria-hidden="true"><svg width="22" height="24" viewBox="0 0 18 20"><path d="M2 1.6 15.6 9.3 9.4 10.9 6.3 16.6z" fill="currentColor" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/></svg><span>${mark('claude')}<b>Claude</b></span></p></div>
  ${keysHTML('Where a test comes from', ['Say it', 'Let your agent write it', 'Do it yourself'], 0, 'at-keys')}${sayHTML([...SAY, AGAIN, KEPT], 0, 'at-say')}</div>`;

export function mount(host) {
  const el = host.querySelector('.at-r'), q = (s) => el.querySelector(s), win = q('.at-r__win'), sideEl = q('.at-r__side'), mainEl = q('.at-r__main'), page = q('.at-r__page'), list = q('ol'), asked = q('.at-r__say'), sentence = q('.at-r__say span'), hint = q('.at-r__hint'), state = q('.at-r__is'), go = q('.at-r__go'), rec = q('.at-r__rec'), who = q('.at-r__who'), whoSays = q('.at-r__who span'), keys = [...el.querySelectorAll('.at-keys button')], text = q('.at-say span');
  let s, kept, mode = 0, phase = 'still', wait = 0, i = 0, mine = false, from = [0, 0], here = [0, 0], to = null, move = 1, scene;
  const name = (id) => s.names[id] ?? FILTERS[id][0], fresh = () => { s = { sel: 'all', names: {}, edit: false, menu: false, draft: null }; };
  const draw = () => { sideEl.innerHTML = side(s); mainEl.innerHTML = main(s); };
  const words = (node, t) => { if (node.textContent !== t) node.textContent = t; };
  function apply([kind, arg]) {
    if (kind === 'open') { s.sel = arg; s.menu = s.edit = false; } if (kind === 'rename') { s.sel = arg; s.edit = true; s.menu = false; s.draft = name(arg); } if (kind === 'type') s.draft = arg; if (kind === 'enter') { s.names[s.sel] = s.draft || name(s.sel); s.edit = false; } if (kind === 'reload') { s.menu = s.edit = false; page.classList.remove('is-new'); void page.offsetWidth; page.classList.add('is-new'); }
    draw();
  }
  const add = (st, is = '') => { const line = say(st, name); kept.push([st, line]); list.insertAdjacentHTML('beforeend', step(line, is)); list.scrollTop = 9999; };
  const doStep = (st) => { apply(st); add(st); };
  const cursor = (is) => { who.dataset.is = is; whoSays.innerHTML = is === 'agent' ? `${mark('claude')}<b>Claude</b>` : `<b>${is === 'you' ? 'You' : 'Nobody'}</b>`; };
  /** The cursor goes to something in the window; `then` is what the press does. */
  const aim = (sel, then) => { const t = typeof sel === 'string' ? q(sel) : sel, a = win.getBoundingClientRect(), b = (t ?? page).getBoundingClientRect(); from = here; to = [b.left - a.left + Math.min(b.width * 0.5, 74), b.top - a.top + b.height * 0.62]; move = 0; aim.then = then; };
  const target = ([kind, arg]) => ({ open: `[data-f="${arg}"]`, rename: s.menu ? '[data-n]' : '[data-m]', type: '.at-r__top input', enter: '.at-r__top input', reload: '[data-r]' })[kind];
  const buttons = (label, off = false) => { words(go, label); go.disabled = off; };
  function start(m, byHand = false) {
    mode = m; mine = byHand; fresh(); draw(); kept = []; i = 0; to = null; move = 1; keys.forEach((b, k) => b.setAttribute('aria-pressed', String(k === m))); el.dataset.mode = m; speak(text, SAY[m]); list.innerHTML = ''; asked.hidden = m !== 0; hint.hidden = m !== 2; rec.hidden = m === 1; state.className = 'at-r__is'; if (!here[0]) here = [win.clientWidth * 0.62, win.clientHeight * 0.8];
    words(el.querySelector('.at-r__bar b'), m === 1 ? 'Add saved filters' : m === 2 ? 'A new test' : 'Renaming keeps the filter’s results');
    if (m === 0) { words(state, 'Trying it once'); buttons('Keep these steps', true); cursor('agent'); phase = 'ask'; wait = 1.5; } if (m === 1) { words(state, '4 expectations from 6 changed files'); buttons('Approve and run', true); cursor('agent'); phase = 'plan'; wait = 0.3; } if (m === 2) { words(state, 'Not saved'); buttons('Keep these steps', true); cursor('you'); phase = 'click'; wait = 0.9; }
  }
  /** Everything that was kept, again from a clean start, without anybody. */
  function replay() { phase = 'replay'; i = 0; wait = 0.5; fresh(); draw(); mine = false; hint.hidden = true; rec.hidden = true; asked.hidden = true; cursor('nobody'); buttons('Keep these steps', true); words(state, `Running without AI: 0 of ${kept.length}`); speak(text, AGAIN); [...list.children].forEach((l) => { l.dataset.is = 'wait'; }); list.scrollTop = 0; }
  function finish() { phase = 'done'; wait = 5; to = null; words(state, mode === 1 ? 'Saved as 4 tests, not committed' : `Ran without AI: all ${kept.length} passed`); state.classList.add('is-ok'); buttons(mode === 1 ? 'Saved' : 'Do it again', mode === 1); speak(text, KEPT); }
  /** Runs one step with the cursor: the menu needs two presses. */
  const run = (st, after) => { if (st[0] === 'rename' && !s.menu) aim(target(st), () => { s.menu = true; draw(); aim(target(st), () => after(st)); }); else aim(target(st), () => after(st)); };
  function next() {
    if (phase === 'ask') { typed(sentence, ASK, 1); phase = 'click'; wait = 0; return; }
    if (phase === 'click') { if (i < RENAME.length) { const st = RENAME[i]; i += 1; run(st, (x) => { doStep(x); wait = 0.32; }); } else if (!mine) { phase = 'idle'; wait = 0.7; buttons('Keep these steps'); } return; }
    if (phase === 'idle') { aim(go, replay); cursor('you'); return; }
    if (phase === 'replay') { if (i < kept.length) { const k = i, [st] = kept[k]; i += 1; list.children[k].dataset.is = 'on'; run(st, (x) => { apply(x); list.children[k].dataset.is = 'ok'; words(state, `Running without AI: ${k + 1} of ${kept.length}`); wait = 0.08; const l = list.children[k]; list.scrollTop = l.offsetTop - list.clientHeight + 110; }); } else finish(); return; }
    if (phase === 'plan') { if (i < PLAN.length) { list.insertAdjacentHTML('beforeend', plan(PLAN[i], i)); i += 1; wait = i < PLAN.length ? 0.42 : 1.4; if (i === PLAN.length) buttons('Approve and run'); } else { cursor('you'); aim(go, approve); } return; }
    if (phase === 'try') { if (i < PLAN.length) { const k = i; i += 1; list.children[k].dataset.is = 'on'; const seen = [['open', 'big'], ['enter', 'big'], ['open', 'all'], ['open', 'food']][k]; run(k === 1 ? ['open', 'big'] : seen, () => { if (k === 1) { s.names.big = NEW; s.sel = 'big'; draw(); } else apply(seen); list.children[k].dataset.is = 'ok'; words(state, `Trying them: ${k + 1} of 4`); wait = 0.35; }); } else { phase = 'all'; wait = 0.9; words(state, 'All 4 passed'); buttons('Save all as tests'); } return; }
    if (phase === 'all') { cursor('you'); aim(go, finish); return; }
    if (phase === 'done' && !mine) start((mode + 1) % 3);
  }
  function approve() { phase = 'try'; i = 0; wait = 0.2; cursor('agent'); buttons('Save all as tests', true); words(state, 'Trying them: 0 of 4'); }
  go.onclick = () => { to = null; move = 1; if (mode === 1) { if (phase === 'plan') approve(); else if (phase === 'all') finish(); } else if (phase === 'done') replay(); else if (kept.length) { replay(); if (STILL) { kept.forEach(([st], k) => { apply(st); list.children[k].dataset.is = 'ok'; }); finish(); } } text.setAttribute('aria-live', 'polite'); };
  keys.forEach((b, k) => { b.onclick = () => { start(k); if (STILL) settle(k); text.setAttribute('aria-live', 'polite'); }; });
  /** Somebody uses the app: from now on it is their test. */
  function hand(st) { if (!mine || phase === 'replay' || phase === 'done') start(2, true); mine = true; phase = 'hand'; to = null; move = 1; hint.hidden = false; if (st) { if (st[0] === 'enter') { const v = (q('.at-r__top input')?.value || name(s.sel)).trim(); s.draft = v; add(['type', v]); } doStep(st); } buttons('Keep these steps', !kept.length); }
  page.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return; const own = mine && phase === 'hand', { sel } = s;
    if (b.dataset.f) hand(['open', b.dataset.f]); else if ('r' in b.dataset) hand(['reload', own ? s.sel : 'all']); else if ('m' in b.dataset) { if (!own) hand(['open', sel]); s.menu = !s.menu; draw(); q('[data-n]')?.focus({ preventScroll: true }); } else if ('n' in b.dataset) { if (!own) hand(['open', sel]); hand(['rename', sel]); const f = q('.at-r__top input'); f?.focus({ preventScroll: true }); f?.select(); }
  });
  page.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); hand(['enter', s.sel]); } if (e.key === 'Escape' && s.menu) { s.menu = false; draw(); } });
  function settle(m) { if (m === 1) { list.innerHTML = PLAN.map((p, k) => plan(p, k, 'ok')).join(''); phase = 'all'; words(state, 'All 4 passed'); buttons('Save all as tests'); } else if (m === 0) { RENAME.forEach(doStep); [...list.children].forEach((l) => { l.dataset.is = 'ok'; }); phase = 'idle'; finish(); } else hand(); who.style.opacity = 0; }
  function frame(now, dt) {
    if (STILL) return;
    if (move < 1 && to) { move = Math.min(1, move + dt / (phase === 'replay' ? 0.2 : 0.46)); const k = ease(move); here = [from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k - Math.sin(k * Math.PI) * 16]; if (move === 1) { const f = aim.then; to = null; who.classList.remove('is-press'); void who.offsetWidth; who.classList.add('is-press'); f?.(); } }
    else if (!to && phase !== 'hand') { wait -= dt; if (wait <= 0) next(); }
    if (phase === 'ask') typed(sentence, ASK, (1.4 - wait) / 1.1);
    who.style.opacity = phase === 'hand' || phase === 'plan' && i < PLAN.length || phase === 'done' ? 0 : 1; who.style.transform = `translate(${here[0].toFixed(1)}px,${here[1].toFixed(1)}px)`;
  }
  start(0); if (STILL) settle(0);
  scene = timeline({ el, frame }); return scene;
}
