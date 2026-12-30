// The app's own page "Workers" for one folder, and beside it why a run went where it went. Change something on the left, and the reason on the right
// moves. The order is the app's: only for this run, then this script, then your default for the folder. (projectWorkerPreferencesV1.ts)
import { icon, toggle } from '../../engines/aui.js';
import { STILL, press, timeline } from '../scene.js';
import { keys, on } from './parts.js';

const POOL = 'Build pool', HERE = 'This machine';
/** The one that decides, and what it says. */
export function decide({ once, script, workers }) {
  if (once) return { by: 0, where: once === 'here' ? HERE : POOL };
  if (script) return { by: 1, where: script === 1 ? HERE : POOL };
  return { by: 2, where: workers ? POOL : HERE };
}
const WHY = ['You chose it for this run. The next one doesn’t know about it.', 'You set it for this script, in this folder.', 'It’s your default for this folder.'];
const row = (t, sub, right) => `<li class="aui-row"><span class="aui-row__t"><b>${t}</b><small>${sub}</small></span>${right}</li>`;
const step = (n, t) => `<li data-n="${n}"><span>${t}</span><b></b>${icon('check', 15)}</li>`;

export const html = `<div class="st"><div class="st__g"><div class="aui aui--sheet"><div class="aui-body"><div class="aui-sheet__h"><b>Workers</b><small>Where scripts marked “Any worker” run from this checkout. Saved for you; teammates choose their own.</small></div>
    <div class="aui-group"><p class="aui-group__t">Default for this checkout</p><ul class="aui-group__sheet">
      ${row('Run portable scripts on workers', 'Off keeps every script on this machine.', `<button type="button" class="st__sw" role="switch" aria-checked="true" aria-label="Run portable scripts on workers">${toggle(true)}</button>`)}
      ${row('Run on', 'A pool or one machine you may run project work on.', `<span class="aui-field"><span><b>${POOL}</b></span>${icon('chevD', 13)}</span>`)}
      ${row('If no worker can accept', 'Only when no worker accepts at all. A busy one queues the run instead.', `<span class="aui-field"><span><b>Ask me</b></span>${icon('chevD', 13)}</span>`)}</ul></div>
    <div class="aui-group"><p class="aui-group__t">Per script</p><ul class="aui-group__sheet">${row('test', '<span class="st__d"></span>', keys('Where test runs', ['Default', HERE, 'Workers']))}${row('deploy', 'This script runs on the primary checkout.', '')}</ul></div></div></div>
  <div class="aui aui--sheet st__why"><div class="aui-body"><div class="aui-sheet__h"><b>test runs on <span class="st__w">${POOL}</span></b><small class="st__r">${WHY[2]}</small></div><ol>${step(0, 'Only this run')}${step(1, 'This script')}${step(2, 'Your default here')}</ol>
    <div class="st__o">${keys('Only this run', ['As set', 'Here', 'On a worker'])}</div></div></div></div></div>`;

/** What it does by itself until somebody touches it. */
const DEMO = [{ workers: true, script: 0, once: null }, { workers: true, script: 1, once: null }, { workers: true, script: 1, once: 'pool' }, { workers: true, script: 0, once: 'here' }];
export function mount(host) {
  const el = host.querySelector('.st'), sw = el.querySelector('.st__sw'), [script, once] = [...el.querySelectorAll('.pa-k')].map((k) => [...k.querySelectorAll('button')]), rows = [...el.querySelectorAll('.st__why li')], where = el.querySelector('.st__w'), why = el.querySelector('.st__r'), sub = el.querySelector('.st__d');
  let s = { ...DEMO[0] }, mine = STILL, n = 0;
  function show() {
    const d = decide(s); sw.setAttribute('aria-checked', String(s.workers)); on(sw.firstElementChild, 'data-on', s.workers); press(script, s.script); press(once, s.once ? (s.once === 'here' ? 1 : 2) : 0); where.textContent = d.where; why.textContent = WHY[d.by]; sub.textContent = s.script === 1 ? 'Always on this machine' : s.script === 2 ? 'Always on a worker' : `Default: ${s.workers ? POOL : HERE}`;
    const said = [s.once ? (s.once === 'here' ? HERE : POOL) : 'nothing', s.script ? (s.script === 1 ? HERE : POOL) : 'nothing', s.workers ? POOL : HERE]; rows.forEach((r, i) => { r.children[1].textContent = said[i]; on(r, 'data-by', i === d.by); on(r, 'data-idle', i !== d.by); });
  }
  const set = (part) => { mine = true; why.setAttribute('aria-live', 'polite'); s = { ...s, ...part }; show(); };
  sw.onclick = () => set({ workers: !s.workers }); script.forEach((b, i) => { b.onclick = () => set({ script: i }); }); once.forEach((b, i) => { b.onclick = () => set({ once: [null, 'here', 'pool'][i] }); });
  show(); let was = 0; timeline({ el, frame(t) { const k = Math.floor((t + 1.95) / 2.1) % DEMO.length; if (!mine && k !== was) { was = k; n = k; s = { ...DEMO[n] }; show(); } } });
}
