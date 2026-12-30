// What the agent sees: it runs a script by its name and reads what comes out, line by line, as always. It says beside it where that was. The laptop on
// the left sleeps meanwhile, the computer on the right turns its fans. (The app's own session and tool rows, at their size.)
import { icon, say as answer, spin, toolRow, you } from '../../engines/aui.js';
import { STILL, press, timeline } from '../scene.js';
import { LAPTOP, TOWER } from './jet.js';
import { keys, line, on } from './parts.js';

const JOBS = [
  { name: 'Tests', ask: 'Rename total to sum, everywhere.', cmd: 'happier project script run test', at: 'build-1', out: ['copying current files to build-1…', 'cart.test.ts      <i>38 passed</i>', 'checkout.test.ts  <i>61 passed</i>', 'invoice.test.ts   <i>43 passed</i>', '<b>142 passed</b> · exit 0'], end: 'Renamed in 12 files. All 142 tests pass.' },
  { name: 'Typecheck', ask: 'Is that right everywhere?', cmd: 'happier project script run typecheck', at: 'studio', out: ['copying current files to studio…', 'tsc --noEmit', 'src/mail/receipt.ts(41,18)', '  <em>Property ‘total’ does not exist on type ‘Cart’.</em>', '<b>1 error</b> · exit 2'], end: 'One place left, in the receipt mail. I’ll fix it and check again.' },
  { name: 'Search', ask: 'Who else uses the old name?', cmd: 'happier project compute exec -- rg -w total', at: 'build-1', out: ['copying current files to build-1…', 'docs/api.md:88', 'docs/changelog.md:14', 'scripts/export.py:7', '<b>3 lines</b> · exit 0'], end: 'Three: two in the docs, one in the export script.' },
  { name: 'Build', ask: 'Does it still build?', cmd: 'happier project script run build', at: 'studio', out: ['copying current files to studio…', 'client  <i>built</i>', 'server  <i>built</i>', 'size    <i>as before</i>', '<b>Done</b> · exit 0'], end: 'It builds. The files it made are on studio, not here.' },
];
const body = (j, n = j.out.length, ends = true) => `${you(j.ask)}<div class="aui-tools rn__t"><ol>${toolRow({ g: 'terminal', name: 'Bash', detail: `<code>${j.cmd}</code>`, tail: `<span class="rn__at">${icon('server', 14)}${j.at}</span><span class="rn__st">${ends ? icon('circleCheck', 15) : spin}</span>`, body: `<pre class="rn__o">${j.out.map((l, i) => `<span${i < n ? '' : ' data-later'}>${l}</span>`).join('')}</pre>` })}</ol></div><div class="rn__say"${ends ? '' : ' data-later'}>${answer(j.end)}</div>`;
const SAYS = '<b>It runs a script and reads the output.</b> Whether that was here or there, it says beside it.';

export const html = `<div class="rn"><div class="rn__s"><i class="rn__lap jt" data-away>${LAPTOP}<b>z</b><b>z</b></i><div class="aui rn__w"><div class="aui-body" aria-live="off">${body(JOBS[0])}</div></div><i class="rn__tow">${TOWER('build-1')}</i></div>
  ${keys('What the agent runs', JOBS.map((j) => j.name))}${line(SAYS)}</div>`;

const LINE = 0.3, END = 4.4;
export function mount(host) {
  const el = host.querySelector('.rn'), room = el.querySelector('.aui-body'), buttons = [...el.querySelectorAll('.pa-k button')], fans = [...el.querySelectorAll('.jt-fan')], name = el.querySelector('.rn__tow text');
  let job = 0, since = 0, hold = 0, turn = 0, was = -1;
  const show = (n, ends) => { const key = job * 100 + n * 2 + ends; if (key === was) return; if (Math.floor(was / 100) !== job) room.innerHTML = body(JOBS[job], n, ends); was = key; room.querySelectorAll('.rn__o span').forEach((s, i) => on(s, 'data-later', i >= n)); on(room.querySelector('.rn__say'), 'data-later', !ends); room.querySelector('.rn__st').innerHTML = ends ? icon('circleCheck', 15) : spin; };
  const go = (n, mine) => { job = n; since = 0; hold = mine ? 4 : 0; press(buttons, n); name.textContent = JOBS[n].at; if (STILL) show(9, true); };
  buttons.forEach((b, i) => { b.onclick = () => go(i, true); });
  timeline({ el, frame(t, dt) {
    if (STILL) return; since += dt; if (since > END + hold) go((job + 1) % JOBS.length); const n = Math.min(5, 1 + Math.floor((since + 0.1) / LINE)), ends = since > 5 * LINE;
    show(n, ends); turn += (since < 2 ? 700 : 60) * dt; fans.forEach((f, i) => { f.style.transform = `rotate(${((i % 2 ? 1 : -1) * turn).toFixed(1)}deg)`; });
  } });
}
