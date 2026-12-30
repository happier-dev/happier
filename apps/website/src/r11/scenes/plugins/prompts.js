// The moment in the app: Ctrl+R over the composer opens what you saved and what you sent before, Enter puts it in, and the gap in the
// middle waits for its word. The two keys are real buttons; so is every line of the list.
import { STILL, timeline } from '../scene.js';
import { icon, mark } from '../../engines/aui.js';

const GROUPS = [
  ['Favourites', [['Review this diff like a staff engineer', 'Library · Reviews', 'Review this diff like a staff engineer'], ['Write release notes for {version}', 'Library · Shipping', 'Write release notes for {2.4.0}']]],
  ['Sent before', [['Run the smoke tests on staging and summarise failures', 'Checkout fix · 2 h', 'Run the smoke tests on staging and summarise failures'], ['Open a PR with what you have and ask Codex to review', 'Pairing retry · 1 d', 'Open a PR with what you have and ask Codex to review']]],
];
const ALL = GROUPS.flatMap((g) => g[1]), PICK = 1, EMPTY = 'Message this session…';
const item = ([name, from], i) => `<button type="button" class="pr__o" role="option" aria-selected="${i === PICK}"><b>${name}</b><small>${from}</small></button>`;
let n = 0;
const rows = GROUPS.map(([name, list]) => `<div role="group" aria-label="${name}"><p>${name}</p>${list.map((x) => item(x, n++)).join('')}</div>`).join('');

export const html = `<div class="pr" data-open><div class="pr__w"><div class="pr__l" role="listbox" aria-label="Prompts"><span class="pr__q">${icon('search', 16)}Search prompts and what you sent</span>${rows}</div>
    <div class="pr__c"><p data-empty>${EMPTY}</p><span>${mark('claude', 16)}Claude Code<i>${icon('arrowUp', 17)}</i></span></div></div>
  <div class="pr__k"><button type="button" aria-label="Press Ctrl and R"><kbd>Ctrl</kbd><kbd>R</kbd></button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.pr'), list = el.querySelector('.pr__l'), options = [...el.querySelectorAll('.pr__o')], field = el.querySelector('.pr__c p'), keys = el.querySelector('.pr__k button');
  let held = false, step = -1;
  const open = (on) => { el.toggleAttribute('data-open', on); list.inert = !on; };
  const choose = (i) => { options.forEach((o, k) => o.setAttribute('aria-selected', String(k === i))); };
  const write = (text, gap) => { field.toggleAttribute('data-empty', !text); if (!text) { field.textContent = EMPTY; return; } const [a, b = '', c = ''] = text.split(/[{}]/); field.replaceChildren(a); if (b) { const m = document.createElement('mark'); m.textContent = gap ?? b; field.append(m, c); } };
  const take = (i) => { choose(i); open(false); write(ALL[i][2]); };
  const strike = () => { keys.toggleAttribute('data-down', true); setTimeout(() => keys.toggleAttribute('data-down', false), 170); };
  keys.onclick = () => { held = true; strike(); if ('open' in el.dataset) open(false); else { write(''); open(true); } };
  options.forEach((o, i) => { o.onclick = () => { held = true; take(i); keys.focus({ preventScroll: true }); }; });
  if (STILL) { choose(PICK); return; }
  const script = [() => { open(false); write(''); }, () => { strike(); choose(0); open(true); }, () => choose(1), () => { open(false); write(ALL[PICK][2], 'version'); }, () => write(ALL[PICK][2], '2'), () => write(ALL[PICK][2], '2.4'), () => write(ALL[PICK][2], '2.4.0')], when = [0, 0.35, 1.6, 2.8, 4, 4.3, 4.7];
  timeline({ el, len: 8, frame(t) { if (held) return; const next = when.findLastIndex((x) => t >= x); if (next !== step) { step = next; script[step](); } } });
}
