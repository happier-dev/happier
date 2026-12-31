// The Git panel of the app beside a session: what changed in it, the commit, and one line on which you see where everything is: not committed, committed
// here, and up to where origin has it. Commit, and it joins the line; push, and origin moves up to it. The words are the app's own
// (sessionGitPaneTranslations: header, groups, commit, timeline, clean).
import { composer, head, icon, mark } from '../../engines/aui.js';
import { STILL, timeline, typed } from '../scene.js';
import { line, pass, tell } from './parts.js';

const FILES = [['M', 'CartBadge.tsx', 'src/cart', '+12', '−4'], ['M', 'prices.ts', 'src/shop', '+6', '−2'], ['A', 'winter.css', 'src/styles', '+31', '']];
const MESSAGE = 'Show the winter sale in the cart';
const PAST = [['Round prices to five cents', '12m'], ['Cake photos load when you see them', '40m'], ['Open the shop at seven', 'Yesterday']];
const branch = icon('branch', 14);
const origin = '<i class="gt__o">origin/main</i>';
const commit = (text, when, cls = '') => `<li class="${cls}"><i class="gt__dot"></i><b>${text}</b><small>${when}</small></li>`;

const LINES = { changed: '<b>Three files changed.</b> None of them is in a commit, so they stand above the line.', committed: '<b>Committed, on this computer.</b> Origin is three commits further back.', pushed: '<b>Everything is where it belongs.</b> Origin has moved up, and the pull request is one press away.' };
export const html = `<div class="gt" data-at="pushed"><div class="gt__w aui">
    <div class="gt__chat">${head({ mark: 'm:claude', title: 'Winter sale in the cart', sub: 'shop · studio-mac' })}<div class="gt__feed"><p class="gt__you">Show the winter sale in the cart, with the old price crossed out.</p><p class="gt__say">Done. The badge shows the discount, and the old price stands beside the new one. Three files changed.</p></div>${composer({ chips: [{ g: 'm:claude', label: 'Claude' }, { g: 'shield', label: 'Ask first' }] })}</div>
    <div class="gt__git"><header><p><b>Git</b><span class="gt__f">${branch}<b>main</b><span data-facts>no changes</span></span></p><button type="button" class="gt__sync" disabled>Up to date</button></header>
      <div class="gt__body"><div class="gt__open"><p class="gt__g">${mark('claude', 14)}<b>Changed in this session</b><small>3</small></p><ul>${FILES.map(([s, name, dir, plus, minus]) => `<li><i class="gt__ck">${icon('check', 12)}</i><em data-s="${s}">${s}</em><span><b>${name}</b><small>${dir}</small></span><span class="gt__n"><i>${plus}</i>${minus ? ` <s>${minus}</s>` : ''}</span></li>`).join('')}</ul>
        <div class="gt__msg"><p>${MESSAGE}</p></div><button type="button" class="gt__commit" disabled>Commit to main · 3 files</button></div>
        <div class="gt__clean" aria-hidden="true">${icon('check', 20)}<b>Everything is committed and pushed</b><small>main matches origin/main. New changes from this session appear here as they are made.</small></div></div>
      <div class="gt__tl"><p>Timeline</p><ol><li class="gt__now"><i class="gt__dot"></i><b>Now</b><small data-now>Nothing selected</small></li>${commit(MESSAGE, 'just now', 'gt__new')}${PAST.map(([a, b], i) => commit(a, b, i === 2 ? 'gt__old' : '')).join('')}${origin}</ol></div></div></div>
  <div class="gi-k" role="group" aria-label="The example"><button type="button" data-again>Start again</button></div>${line([LINES.pushed, LINES.changed, LINES.committed])}</div>`;

const TYPED = 0.5, COMMIT = 2, PUSH = 4.4, END = 9.5;
export function mount(host) {
  const el = host.querySelector('.gt'), sync = el.querySelector('.gt__sync'), go = el.querySelector('.gt__commit'), facts = el.querySelector('[data-facts]'), now = el.querySelector('[data-now]'), msg = el.querySelector('.gt__msg p'), clean = el.querySelector('.gt__clean'), text = el.querySelector('.gi-l > span'), again = el.querySelector('[data-again]');
  let t = 0, held = false;
  function put(at) {
    el.dataset.at = at; tell(text, LINES[at], held); go.disabled = at !== 'changed'; sync.disabled = at === 'pushed'; clean.setAttribute('aria-hidden', String(at !== 'pushed'));
    sync.innerHTML = at === 'pushed' ? 'Up to date' : `${icon('arrowUp', 14)}Push ${at === 'changed' ? 2 : 3}`; facts.textContent = at === 'changed' ? '3 changed · 2 to push' : at === 'committed' ? '3 to push' : 'no changes'; now.textContent = at === 'changed' ? '3 selected for the next commit' : 'Nothing selected';
  }
  go.onclick = () => { held = true; put('committed'); pass(go, sync); }; sync.onclick = () => { held = true; put('pushed'); pass(sync, again); }; again.onclick = () => { held = true; typed(msg, MESSAGE, 1); put('changed'); };
  if (STILL) return;
  put('changed');
  timeline({ el, frame(_, dt) {
    if (held) return; t += dt; if (t > END) { t = 0; put('changed'); }
    typed(msg, MESSAGE, (t - TYPED) / 1); const at = t < COMMIT ? 'changed' : t < PUSH ? 'committed' : 'pushed'; if (el.dataset.at !== at) put(at); el.toggleAttribute('data-press', (t > COMMIT - 0.22 && t < COMMIT) || (t > PUSH - 0.22 && t < PUSH));
  } });
}
