// Your own screen, as wide as the page: the menu bar on top, your editor in the middle, and the notch over both. Code goes on being
// written while the notch asks; answer it there and nothing you were doing stops.
import { STILL, clamp, timeline, typed } from '../scene.js';
import { HAPPIER_TOP } from './faces.js';
import { countWaits, mountNotch, reset, screenHTML, share } from './notch.js';

const WRITES = ['// One restore at a time', '// for each browser.', 'export function waitForRestore(req) {', '  const id = req.browserId;', '  const running = pending.get(id);', '  if (running) return running;', '', '  const next = restore(req);', '  pending.set(id, next);', '  next.finally(() => pending.delete(id));', '  return next;', '}'];
const LETTERS = WRITES.join('').length, SPEED = 17, HOLD = 6;
const n = (i) => `<span class="c-n">${i}</span>`;

const bar = `<div class="dk-mb" aria-hidden="true">
  <div class="dk-mb__l"><b>Code</b><span>File</span><span>Edit</span><span class="dk-mb__x">Selection</span><span class="dk-mb__x">View</span></div>
  <div class="dk-mb__r"><span class="dk-mb__tray">${HAPPIER_TOP}</span><span class="dk-mb__x">Wi‑Fi</span><span class="tnum">Tue 14:28</span></div>
</div>`;
/** Three panes: what you had, the tests under the notch, and what is being written. */
const editor = `<div class="dk-ed" aria-hidden="true">
  <div class="dk-ed__bar"><span class="dk-tls"><i></i><i></i><i></i></span><span>sessionGuard.ts · web-app</span></div>
  <div class="scn__panes">
    <div class="dk-ed__tree"><b>WEB-APP</b><span>src</span><span class="is-in">auth</span><span class="is-in is-on">sessionGuard.ts</span><span class="is-in">tokens.ts</span><span>tests</span><span>package.json</span></div>
    <pre class="dk-ed__code scn__had">${n(12)} <span class="c-k">export async function</span> <span class="c-f">guard</span>(req) {
${n(13)}   <span class="c-k">const</span> session = <span class="c-k">await</span> restore(req);
${n(14)} <span class="c-del">-  if (!session.token) return redirect('/login');</span>
${n(15)} <span class="c-add">+  if (!session.restored) return waitForRestore(req);</span>
${n(16)} <span class="c-add">+  if (!verify(session.token)) return redirect('/login');</span>
${n(17)}   <span class="c-k">return</span> next(req);
${n(18)} }</pre>
    <pre class="dk-ed__code scn__ran">${['restores before it checks', 'waits for a running restore', 'sends a stale token to login', 'keeps the page you were on', 'survives a refresh', 'signs out in every tab'].map((t) => `<span class="c-ok">✓</span> ${t}`).join('\n')}</pre>
    <pre class="dk-ed__code scn__now">${WRITES.map((line, i) => `${n(i < 9 ? ` ${i + 1}` : i + 1)} <span class="c-w">${line}</span>`).join('\n')}</pre>
  </div>
</div>`;

/** Dunes at dusk, in flat colours. Styled in desktop.css, so the light theme has its own hour. */
const dunes = `<svg class="scn__wall" viewBox="0 0 1600 700" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><circle cx="1290" cy="190" r="64"/><path d="M0 430C220 330 420 330 640 420S1120 520 1600 360V700H0Z"/><path d="M0 540C260 430 520 470 760 540S1290 610 1600 500V700H0Z"/><path d="M0 640C300 560 620 590 900 630S1370 670 1600 610V700H0Z"/></svg>`;

export const html = `<div class="scn">${screenHTML('top', dunes + editor, bar)}<button type="button" class="scn__again" hidden>Ask me again</button><div class="scn__foot" aria-hidden="true"></div></div>`;

export function mount(host) {
  const el = host.querySelector('.scn'), again = el.querySelector('.scn__again'), lines = [...el.querySelectorAll('.c-w')], shared = share(); let used = false, opened = false;
  const notch = mountNotch(el, { shared, cap: 332, onUse: () => { used = true; }, onAnswer: () => { again.hidden = false; } });
  again.onclick = (e) => { e.stopPropagation(); again.hidden = true; reset(shared); notch.open(true); };
  countWaits(shared, [el]);
  if (STILL) return notch.open(true);
  timeline({ el: el.querySelector('.dk-scr'), len: LETTERS / SPEED + HOLD, frame(t) {
    if (!opened && t > 1.6) { opened = true; if (!used) notch.open(true); }
    let left = t * SPEED; lines.forEach((line, i) => { typed(line, WRITES[i], clamp(left / (WRITES[i].length || 1))); left -= WRITES[i].length; });
  } });
}
