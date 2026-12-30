// The setup review as the app draws it (ProjectSetupReview): what runs, as whom, from which file, and for how long your yes counts. Choose, press Run
// setup, and it runs; let Maya change a step, and the yes is used up.
import { icon } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, set, timeline } from '../scene.js';

const STEP2 = ['pnpm db:create', 'pnpm db:create --with-demo-shop'];
const LINES = [['Tools', 'mise', 'mise.toml'], ['Step 1', 'pnpm install', ''], ['Step 2', STEP2[0], ''], ['Step 3', 'pnpm db:seed', ''], ['Service', 'web', 'pnpm dev'], ['Values', 'DATABASE_URL · STRIPE_KEY', 'Names only; values are filled at run time.']];
const SCOPE = [['This time', 'Runs setup now. Next time, Happier asks again.'], ['Until it changes', 'Covers this project on any machine, including a teammate’s shared machine, until a command, the tools or the project file change. Teammates approve for themselves.'], ['Skip', 'Skips setup for this invocation. It will not be marked ready.']];
const STATE = { wait: 'Waiting for your approval', run: 'Running on MacBook Pro', ready: 'Ready for these inputs since 10:42', changed: 'Setup changed. Review it again' };
export const html = `<div class="rv" data-s="wait"><div class="aui rv__c">
    <div class="rv__h">${icon('wrench', 18)}<b>Setup</b><small>3 steps</small><span class="rv__st" role="status">${STATE.wait}</span></div>
    <p class="rv__l">These commands run as you on MacBook Pro, with your files and network. Only you can approve them; agents and teammates can’t do it for you.</p>
    <dl>${LINES.map(([k, v, n], i) => `<div data-i="${i}"><dt>${k}</dt><dd><code>${v}</code>${n ? `<small>${n}</small>` : ''}</dd><i>${icon('check', 14)}</i></div>`).join('')}</dl>
    <p class="rv__f">${icon('copy', 14)}<span>From <code>.happier/project.json</code> at a41c9e2 on main</span></p>
    <div class="rv__k" role="radiogroup" aria-label="Approve">${SCOPE.map(([s], i) => `<button type="button" role="radio" aria-checked="${i === 1}">${s}</button>`).join('')}</div>
    <p class="rv__w ed-reserve"><span>${SCOPE[1][1]}</span>${reserveHTML(SCOPE.map((s) => s[1]))}</p>
    <div class="rv__b"><button type="button" class="rv__no">Not now</button><button type="button" class="rv__go">Run setup</button></div></div>
  <button type="button" class="pj-go rv__maya">Let Maya change step 2</button></div>`;

export function mount(host) {
  const el = host.querySelector('.rv'), st = el.querySelector('.rv__st'), rows = [...el.querySelectorAll('dl > div')], code = rows[2].querySelector('code'), scopes = [...el.querySelectorAll('.rv__k button')], text = el.querySelector('.rv__w span'), run = el.querySelector('.rv__go'), no = el.querySelector('.rv__no'), maya = el.querySelector('.rv__maya');
  let state = 'wait', since = 0, held = false, scope = 1, other = 0;
  const pick = (i) => { scope = i; scopes.forEach((b, k) => b.setAttribute('aria-checked', String(k === i))); set(text, SCOPE[i][1]); set(run, i === 2 ? 'Skip' : 'Run setup'); };
  const be = (s) => { state = s; since = 0; el.dataset.s = s; set(st, STATE[s]); run.disabled = no.disabled = s === 'run' || s === 'ready'; rows.forEach((r) => r.toggleAttribute('data-ok', s === 'ready')); };
  const change = () => { other = 1 - other; set(code, STEP2[other]); be('changed'); };
  const start = () => { if (scope === 2) be('wait'); else if (STILL) be('ready'); else be('run'); };
  timeline({ el, len: 1e6, frame(t, dt) {
    if (STILL) return; since += dt;
    if (state === 'run') { const n = Math.floor(since / 0.42); rows.forEach((r, i) => r.toggleAttribute('data-ok', i < n)); if (n > 6) be('ready'); }
    if (held) return; if (state === 'wait' && since > 0.45) start(); else if (state === 'ready' && since > 3) change(); else if (state === 'changed' && since > 3.6) start();
  } });
  scopes.forEach((b, i) => { b.onclick = () => { held = true; pick(i); }; }); run.onclick = () => { held = true; start(); }; no.onclick = () => { held = true; be(state); }; maya.onclick = () => { held = true; change(); };
}
