// The Git panel of the app beside a session, played from the first changed file to the merge: what changed, the commit, the push, the pull request, its checks.
// Below stands the line on which you see where everything is: not committed, committed here, and up to where origin has it. One button always says what comes
// next. The words are the app's own (sessionGitPaneTranslations, sessionGitPullRequestTranslations, plugins.triage.prWatch.offer), and so is the order in
// which that button changes (sessionGitPaneHeader.ts).
import { composer, head, icon, mark } from '../../engines/aui.js';
import { STILL, press, timeline, typed } from '../scene.js';
import { keys, line, pass, tell } from './parts.js';

const FILES = [['M', 'CartBadge.tsx', 'src/cart', '+12', '−4'], ['M', 'prices.ts', 'src/shop', '+6', '−2'], ['A', 'winter.css', 'src/styles', '+31', '']];
const MESSAGE = 'Winter sale in the cart';
const BODY = 'Changes\nThe cart shows the old price, too.\nTesting\nCart tests: passed. On a phone: not run.';
const PAST = [['Round prices to five cents', '12m'], ['Load cake photos later', '40m'], ['Open the shop at seven', 'Yesterday']];
const commit = (text, when, cls = '') => `<li class="${cls}"><i class="gt__dot"></i><b>${text}</b><small>${when}</small></li>`;

/** Each step: its name on the key, the facts beside the branch, the button for what comes next, and what it means. */
const STEPS = {
  changed: ['Changed', '3 changed', `${icon('arrowUp', 14)}Push 2`, '<b>Three files changed.</b> They stand above the line, because they are in no commit. The next step is the commit.'],
  committed: ['Committed', 'no changes', `${icon('arrowUp', 14)}Push 3`, '<b>Committed, on this computer.</b> Origin is three commits further back. The next step is the push.'],
  pushed: ['Pushed', 'no changes', 'Create PR', '<b>Origin has moved up.</b> Everything is there. The next step is the pull request.'],
  writing: ['Pull request', 'no changes', 'Create PR', '<b>Title and text are written here.</b> Let an agent draft them, change what you like, and press Create.'],
  checks: ['Checks', 'no changes', '#412', '<b>The checks are running.</b> The next step is to open it, or to let the session keep an eye on it.'],
  merged: ['Merged', 'no changes', 'Up to date', '<b>Merged.</b> The branch is done, and its whole way is still on the line.'],
};
const ORDER = Object.keys(STEPS);
const facts = `${icon('branch', 14)}<b>winter-sale</b><span data-facts>${STEPS.merged[1]}</span>`;
export const html = `<div class="gt" data-at="merged"><div class="gt__w aui">
    <div class="gt__chat">${head({ mark: 'm:claude', title: 'Winter sale in the cart', sub: 'shop · studio-mac' })}<div class="gt__feed"><p class="gt__you">Show the winter sale in the cart, with the old price crossed out.</p><p class="gt__say">Done. The badge shows the discount, and the old price stands beside the new one. Three files changed.</p>
      <div class="gt__watch" aria-hidden="true"><div><p><b>Watch this PR?</b><small>Claude can follow up on CI failures and review comments here, in this session.</small></p><p class="gt__wb"><span>Not now</span><span>Watch · Notify</span></p></div></div></div>${composer({ chips: [{ g: 'm:claude', label: 'Claude' }, { g: 'shield', label: 'Ask first' }] })}</div>
    <div class="gt__git"><header><p><b>Git</b><span class="gt__f">${facts}</span></p><button type="button" class="gt__sync" disabled>Up to date</button></header>
      <div class="gt__body"><div class="gt__open" data-in="changed" aria-hidden="true"><p class="gt__g">${mark('claude', 14)}<b>Changed in this session</b><small>3</small></p><ul>${FILES.map(([s, name, dir, plus, minus]) => `<li><i class="gt__ck">${icon('check', 12)}</i><em data-s="${s}">${s}</em><span><b>${name}</b><small>${dir}</small></span><span class="gt__n"><i>${plus}</i>${minus ? ` <s>${minus}</s>` : ''}</span></li>`).join('')}</ul>
        <div class="gt__msg"><p>${MESSAGE}</p></div><button type="button" class="gt__commit" disabled>Commit to winter-sale · 3 files</button></div>
        <div class="gt__clean" data-in="committed" aria-hidden="true">${icon('check', 20)}<b>Everything is committed</b><small>New changes from this session appear here as they are made.</small></div>
        <div class="gt__clean" data-in="pushed" aria-hidden="true">${icon('check', 20)}<b>Everything is committed and pushed</b><small>winter-sale matches origin/winter-sale. New changes from this session appear here as they are made.</small></div>
        <div class="gt__form" data-in="writing" aria-hidden="true"><p class="gt__g"><b>New pull request</b><small>Merges into main</small></p><p class="gt__in">${MESSAGE}</p><p class="gt__in gt__txt">${BODY}</p><button type="button" class="gt__commit" data-create disabled>Create pull request</button></div>
        <div class="gt__card" data-in="checks merged"><div class="gt__pr"><p>${mark('github', 16)}<b>#412</b><small data-state>Merged · into main</small></p><p><b>${MESSAGE}</b></p><p class="gt__chk" data-c="passed"><i></i><small data-check>Checks passed</small></p><p class="gt__acts"><span>Open</span><span>${icon('link', 14)}Copy link</span></p></div></div></div>
      <div class="gt__tl"><p>Timeline</p><ol><li class="gt__now"><i class="gt__dot"></i><b>Now</b><small data-now>Nothing selected</small></li>${commit(MESSAGE, 'just now', 'gt__new')}${PAST.map(([a, b], i) => commit(a, b, i === 2 ? 'gt__old' : '')).join('')}<i class="gt__o">origin<span>/winter-sale</span></i></ol></div></div></div>
  ${keys('Where the work stands', ORDER.map((k) => STEPS[k][0]), 5)}${line(ORDER.map((k) => STEPS[k][3]), 5)}</div>`;

/** When each step begins, and when it starts again. */
const AT = [0, 1.9, 3.5, 5, 8.4, 11.2], GREEN = 10.3, END = 14.6;
export function mount(host) {
  const $ = (q) => host.querySelector(q), el = $('.gt'), sync = $('.gt__sync'), [go, create] = el.querySelectorAll('.gt__commit'), fact = $('[data-facts]'), now = $('[data-now]'), msg = $('.gt__msg p'), body = $('.gt__txt'), state = $('[data-state]'), chk = $('.gt__chk'), check = $('[data-check]'), text = $('.gi-l > span'), steps = [...el.querySelectorAll('.gi-k button')], panes = [...el.querySelectorAll('[data-in]')], watch = $('.gt__watch');
  let t = 0, held = false;
  const passed = (yes) => { chk.dataset.c = yes ? 'passed' : 'running'; check.textContent = yes ? 'Checks passed' : 'Checks running'; };
  function put(at) {
    el.dataset.at = at; const [, said, next, words] = STEPS[at]; tell(text, words, held); press(steps, ORDER.indexOf(at)); fact.textContent = said; sync.innerHTML = next;
    panes.forEach((p) => p.setAttribute('aria-hidden', String(!p.dataset.in.split(' ').includes(at)))); watch.setAttribute('aria-hidden', String(at !== 'checks'));
    go.disabled = at !== 'changed'; create.disabled = at !== 'writing'; sync.disabled = ['changed', 'writing', 'merged'].includes(at);
    now.textContent = at === 'changed' ? '3 selected for the next commit' : 'Nothing selected'; state.textContent = `${at === 'merged' ? 'Merged' : 'Open'} · into main`; passed(at === 'merged');
  }
  const by = (at, from, to) => { held = true; typed(msg, MESSAGE, 1); typed(body, BODY, 1); put(at); if (from) pass(from, to); };
  go.onclick = () => by('committed', go, sync); create.onclick = () => by('checks', create, sync); steps.forEach((b, i) => { b.onclick = () => by(ORDER[i]); });
  sync.onclick = () => { const at = el.dataset.at; if (at === 'committed') by('pushed'); else if (at === 'pushed') by('writing', sync, create); else if (at === 'checks') by('merged', sync, steps[5]); };
  if (STILL) return;
  put('changed');
  timeline({ el, frame(_, dt) {
    if (held) return; t += dt; if (t > END) t = 0;
    const i = AT.findLastIndex((s) => t >= s), at = ORDER[i]; if (el.dataset.at !== at) put(at);
    typed(msg, MESSAGE, (t - 0.15) / 0.9); typed(body, BODY, (t - AT[3] - 0.4) / 1.9); if (at === 'checks' && t > GREEN && chk.dataset.c !== 'passed') passed(true);
    el.toggleAttribute('data-press', i < 4 && t > AT[i + 1] - 0.22);
  } });
}
