// The app itself: QA's Overview with Tests and Your app, over Ledger. Its features as pictures of its own screens, what needs somebody first in its group, and
// behind each picture its page. It answers like the app: press a word of the sentence, open a feature, go through the way in, make a test. What the sentence,
// a picture, a feature's page and the list of tests say comes from one set of facts (map-data.js and product-map.js of the approved design).
import { icon } from '../../engines/aui.js';
import { STILL, timeline } from '../scene.js';
import { mark } from '../markup.js';
import { pic } from './pics.js';

const OWNER = 'Only the owner sees it, and Claude was signed in as ledger-dev.';
/** name; "You know it works when …"; the way in as [picture, words]; what else to try; its test: a name and how it went, or nothing. */
export const FEATURES = {
  invite: { name: 'Invite somebody', ok: 'Mika stands in the list as “Invited just now”, and has an email.', way: [['home', 'Open Settings in the side column'], ['people', 'Choose Household'], ['invite', 'Press Invite somebody'], ['invited', 'Type an address and send it']], see: 2, also: 'The same address twice. Ledger should say that it’s already invited.' },
  signin: { name: 'Sign in', ok: 'your payments are on the screen.', way: [['signin', 'Open Ledger, type your email and password'], ['home', 'Press Sign in']], see: 0, test: ['Signing in shows your payments', 'pass'] },
  import: { name: 'Bring in payments from a file', ok: 'the payments of the file are in the list, each once.', way: [['import0', 'Open Checking, press Bring in payments'], ['import', 'Drop a file from your bank'], ['home', 'Say which column is which']], see: 1, test: ['Importing a CSV adds each payment once', 'pass'] },
  filter: { name: 'Keep a filter', ok: 'only the payments you asked for are left, also after a reload.', way: [['home', 'Narrow the list, for example to Dining'], ['filterdlg', 'Press Save filter and give it a name'], ['filter', 'Choose it in the side column']], see: 2, also: 'Rename it. The payments should stay the same.', test: ['Renaming a filter keeps its results', 'fail'] },
  find: { name: 'Find a payment', ok: 'every payment on the screen has the word in it.', way: [['home', 'Open All transactions'], ['find', 'Type “sushi” into the search field']], see: 1, test: ['Searching stays inside the filter', 'pass'] },
  split: { name: 'Split a payment', ok: 'the other person sees their half and can say yes.', way: [['splits', 'Open Splits'], ['split', 'Press New split and choose a payment']], see: 1, test: ['A split needs a yes from both', 'pass'] },
  budget: { name: 'Set a budget', ok: 'the category says how much is left of the new amount.', way: [['home', 'Choose Budgets in the side column'], ['buds', 'Press the amount of a category'], ['budget', 'Choose how much, press Set budget']], see: 2, also: 'An amount of nothing. It should take the budget away, not set it to $0.' },
  export: { name: 'Take a month as a file', ok: 'the file has the same payments as the screen.', way: [['filter', 'Open a saved filter'], ['export', 'Press Export and then Download']], see: 1, test: ['The file has what the filter shows', 'pass'] },
  plan: { name: 'Change your plan', miss: OWNER, way: [['home', 'Open Settings in the side column'], ['wall', 'Choose Plan']], see: 1 },
};
const GROUPS = [['Getting started', ['invite', 'signin', 'import']], ['Every day', ['filter', 'find', 'split']], ['When the month ends', ['budget', 'export']]], WORDS = ['No', 'One', 'Two', 'Three'];
const state = (id, made) => { const f = FEATURES[id], t = f.test ?? made[id]; return f.miss ? 'miss' : !t ? 'none' : t[1]; };
const under = { none: '<small data-is="none">No test linked yet</small>', fail: `<small data-is="fail">${icon('stop', 13)}Test failed yesterday</small>`, fresh: '<small>Test saved, not run yet</small>', miss: '<small>Not reached</small>', pass: '' };
/** How often a page may be asked for: once for each picture. */
const tile = (id, made) => `<li><button type="button" class="yv-t" data-open="${id}"><span class="yv-p">${pic(FEATURES[id].way[FEATURES[id].see][0])}</span><b>${FEATURES[id].name}</b>${under[state(id, made)]}</button></li>`;
const mapHTML = (made, only) => {
  const all = [...GROUPS.flatMap((g) => g[1]), 'plan'], none = all.filter((id) => ['none', 'miss'].includes(state(id, made))), fail = all.filter((id) => state(id, made) === 'fail'), show = (id) => !only || (only === 'none' ? none : fail).includes(id);
  const said = (kind, n) => `<button type="button" data-only="${kind}" aria-pressed="${only === kind}">${kind === 'none' ? `${WORDS[n]} feature${n === 1 ? '' : 's'}` : WORDS[n].toLowerCase()}</button>`;
  return `<p class="yv-say">${said('none', none.length)} ${none.length === 1 ? 'has' : 'have'} no test linked yet, and ${said('fail', fail.length)} had a test that failed yesterday.</p>
  ${GROUPS.map(([t, ids]) => { const list = ids.filter(show); return list.length ? `<h4>${t}</h4><ul class="yv-g">${list.map((id) => tile(id, made)).join('')}</ul>` : ''; }).join('')}
  ${show('plan') ? `<h4>Not reached</h4><p class="yv-miss"><button type="button" data-open="plan"><b>Change your plan</b><span>${OWNER}</span></button></p>` : ''}`;
};
const featureHTML = (id, made, at, sheet) => {
  const f = FEATURES[id], t = f.test ?? made[id], how = t && { pass: 'Passed yesterday', fail: 'Failed yesterday', fresh: 'Not run yet, not committed' }[t[1]];
  return `<div class="yv-h"><button type="button" class="yv-back" data-back>${icon('chevR', 13)}Your app</button><h4>${f.name}</h4><span class="yv-acts"><span class="yv-b">Edit</span><span class="yv-b yv-b--line">Try it now</span>${t || f.miss ? '' : `<button type="button" class="yv-b yv-b--go" data-make${sheet ? ' disabled' : ''}>Make a test</button>`}</span></div>
  <div class="yv-f"><div><div class="yv-big">${pic(f.way[at][0])}</div><p class="yv-when">${f.miss ? 'As far as Claude got, 28 December' : 'Picture from 28 December'}</p><h5>The way in</h5><ol class="yv-way">${f.way.map(([p, w], i) => `<li><button type="button" data-step="${i}" aria-pressed="${i === at}"><span>${pic(p)}</span><i>${w}</i></button></li>`).join('')}</ol></div>
  <div class="yv-side">${f.miss ? `<div class="yv-card"><p><b>Not reached.</b> ${f.miss}</p></div>` : `<p class="yv-ok">You know it works when <b>${f.ok}</b></p>${f.also ? `<h5>Also try</h5><p>${f.also}</p>` : ''}`}
    ${sheet ? `<div class="yv-card yv-sheet"><p><b>Save as test</b></p><ul>${f.way.map(([, w], i) => `<li data-ok="${i < sheet.ran}">${icon('circleCheck', 15)}<span>${w}</span></li>`).join('')}</ul><p class="yv-ran">${sheet.ran < f.way.length ? 'Trying it once, without AI' : 'Ran once without AI: all passed'}</p><button type="button" class="yv-b yv-b--go" data-save${sheet.ran < f.way.length ? ' disabled' : ''}>Save test</button></div>` : `<h5>Its test</h5>${t ? `<p class="yv-test" data-is="${t[1]}">${icon(t[1] === 'fail' ? 'stop' : t[1] === 'fresh' ? 'clock' : 'circleCheck', 16)}<span><b>${t[0]}</b><small>${how}</small></span></p>` : '<p class="yv-dim">No test linked yet.</p>'}`}</div></div>`;
};
const testsHTML = (made) => { const all = [...Object.values(FEATURES).filter((f) => f.test).map((f) => f.test), ...Object.values(made)].sort((a, b) => (b[1] === 'fail') - (a[1] === 'fail') || a[0].localeCompare(b[0])); return `<p class="yv-say">What needs you first, then by name.</p><ul class="yv-l">${all.map(([n, is]) => `<li data-is="${is}">${icon(is === 'fail' ? 'stop' : is === 'fresh' ? 'clock' : 'circleCheck', 16)}<b>${n}</b><small>${{ pass: 'Passed yesterday', fail: 'Failed yesterday', fresh: 'Not run yet' }[is]}</small></li>`).join('')}<li>${icon('layers', 16)}<b>Nightly</b><small>Suite, every day at 02:00</small></li><li>${icon('layers', 16)}<b>Every pull request</b><small>Suite, on every pull request</small></li></ul><p class="yv-dim">Which feature has no test at all, a list of tests can’t tell you.</p>`; };
const bodyHTML = (s) => (s.tab === 'tests' ? testsHTML(s.made) : s.open ? featureHTML(s.open, s.made, s.at, s.sheet) : mapHTML(s.made, s.only));
const NAV = [['Home', 'monitor'], ['Search', 'search'], ['Inbox', 'bell'], ['Projects', 'folder'], ['Workflows', 'workflow'], ['Overview', 'circleCheck']], WORK = [['claude', 'Add saved filters', '2m'], ['codex', 'CSV import for statements', '41m'], ['claude', 'Budget alerts copy', '2h']];
export const html = `<div class="yv"><div class="yv__w"><div class="yv__side" aria-hidden="true">${NAV.map(([t, g]) => `<p${t === 'Overview' ? ' data-on' : ''}>${icon(g, 15)}${t}</p>`).join('')}<small>ledger</small>${WORK.map(([m, t, a]) => `<p>${mark(m)}<span>${t}</span><i>${a}</i></p>`).join('')}</div>
  <div class="yv__m"><div class="yv__top"><b>Overview</b><span class="yv-acts"><span class="yv-b yv-b--line">New suite</span><span class="yv-b yv-b--go">New test</span></span></div><div class="yv__tabs"><span role="group" aria-label="Overview"><button type="button" data-tab="tests" aria-pressed="false">Tests</button><button type="button" data-tab="app" aria-pressed="true">Your app</button></span><i>${icon('folder', 14)}ledger</i></div>
    <div class="yv__b" tabindex="0" role="region" aria-label="Your app">${bodyHTML({ tab: 'app', made: {} })}</div></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.yv'), body = el.querySelector('.yv__b'), tabs = [...el.querySelectorAll('[data-tab]')], s = { tab: 'app', open: '', at: 0, only: '', made: {}, sheet: null }; let mine = false, wait = 0, top = 0;
  const draw = (keep) => { const y = body.scrollTop, f = document.activeElement?.closest?.('.yv__b') && ['data-open', 'data-step', 'data-only'].map((k) => (document.activeElement.hasAttribute(k) ? `[${k}="${document.activeElement.getAttribute(k)}"]` : '')).find(Boolean); body.innerHTML = bodyHTML(s); body.setAttribute('aria-label', s.tab === 'app' ? 'Your app' : 'Tests'); tabs.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === s.tab))); body.scrollTop = keep ? y : 0; if (f) body.querySelector(f)?.focus({ preventScroll: true }); };
  const open = (id) => { top = body.scrollTop; s.open = id; s.at = FEATURES[id].see; s.sheet = null; draw(); };
  const back = () => { const id = s.open; s.open = ''; s.sheet = null; draw(); body.scrollTop = top; if (mine) body.querySelector(`[data-open="${id}"]`)?.focus({ preventScroll: true }); };
  const make = () => { s.sheet = { ran: STILL ? FEATURES[s.open].way.length : 0 }; wait = 0.5; draw(true); };
  const save = () => { s.made[s.open] = [{ budget: 'A budget says how much is left', invite: 'Somebody can be invited' }[s.open] ?? FEATURES[s.open].name, 'fresh']; s.sheet = null; draw(true); };
  tabs.forEach((b) => { b.onclick = () => { mine = true; s.tab = b.dataset.tab; s.open = ''; s.only = ''; s.sheet = null; draw(); }; });
  body.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b || b.disabled) return; mine = true; const d = b.dataset; if (d.open) open(d.open); else if (d.only) { s.only = s.only === d.only ? '' : d.only; draw(); } else if ('back' in d) back(); else if (d.step) { s.at = +d.step; draw(true); } else if ('make' in d) make(); else if ('save' in d) save(); });
  body.addEventListener('keydown', (e) => { const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!step || !s.open || !e.target.closest('[data-step]')) return; e.preventDefault(); const all = FEATURES[s.open].way.length; s.at = (s.at + step + all) % all; draw(true); body.querySelector(`[data-step="${s.at}"]`)?.focus({ preventScroll: true }); });
  // By itself it shows the way once: a feature without a test, its way in, a test for it, and back to the map.
  const film = STILL ? [] : [[1.1, () => { body.querySelector('[data-open="budget"]')?.classList.add('is-next'); body.scrollTo({ top: 330, behavior: 'smooth' }); }], [0.9, () => open('budget')], [1, () => { s.at = 0; draw(true); }], [0.7, () => { s.at = 1; draw(true); }], [0.7, () => { s.at = 2; draw(true); }], [0.9, make], [2.6, save], [1.6, () => { top = 0; back(); }]];
  let next = 0.8; el.toggleAttribute('data-in', !STILL);
  return timeline({ el, frame(_, dt) {
    if (s.sheet && s.sheet.ran < FEATURES[s.open].way.length) { wait -= dt; if (wait <= 0) { s.sheet.ran += 1; wait = 0.42; draw(true); } }
    if (mine || !film.length) return; next -= dt; if (next <= 0) { const [, act] = film.shift(); act(); next = film[0]?.[0] ?? 0; }
  } });
}
