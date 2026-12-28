// Your own computer: a MacBook with your editor open and code being written in it. The notch, as small as it is on a real one, opens over
// the code and asks; the pointer answers, it closes, and the code has gone on all the while. Take over and it is yours.
import { cursor, logo } from '../markup.js';
import { STILL, clamp, ease, timeline, typed } from '../scene.js';
import { HAPPIER_TOP } from './faces.js';
import { countWaits, mountNotch, reset, screenHTML, share } from './notch.js';

const WRITES = ['// One restore at a time', '// for each browser.', 'export function waitForRestore(req) {', '  const id = req.browserId;', '  const running = pending.get(id);', '  if (running) return running;', '', '  const next = restore(req);', '  pending.set(id, next);', '  next.finally(() => pending.delete(id));', '  return next;', '}'];
const SPEED = 17, LEN = 20;
/** What plays by itself, in seconds: the notch opens, the pointer sets off for an answer and presses it, the notch closes. */
const PLAY = [{ open: 1.2, go: 3, answer: '[data-ask="deploy"] [data-label="Allow once"]', shut: 5.8 }, { open: 9.6, go: 11.6, answer: '[data-ask="scout"] .dk-chip', shut: 14.4 }], WAY = 0.8;
const n = (i) => `<span class="c-n">${i}</span>`;

const bar = `<div class="dk-mb" aria-hidden="true">
  <div class="dk-mb__l"><i>${logo('apple')}</i><b>Code</b><span>File</span><span>Edit</span><span>Selection</span><span>View</span></div>
  <div class="dk-mb__r"><span class="dk-mb__tray">${HAPPIER_TOP}</span><span class="dk-mb__x">Wi‑Fi</span><span class="tnum">Tue 14:28</span></div>
</div>`;
/** The editor: what you had, what is being written under it, and the tests at its foot. */
const TESTS = ['restores before it checks', 'waits for a running restore', 'sends a stale token to login', 'keeps the page you were on', 'survives a refresh', 'signs out in every tab'];
const editor = `<div class="dk-ed" aria-hidden="true">
  <div class="dk-ed__bar"><span class="dk-tls"><i></i><i></i><i></i></span><span>sessionGuard.ts · web-app</span></div>
  <div class="scn__panes">
    <div class="dk-ed__tree"><b>WEB-APP</b><span>src</span><span class="is-in">auth</span><span class="is-in is-on">sessionGuard.ts</span><span class="is-in">tokens.ts</span><span>tests</span><span>package.json</span></div>
    <div class="scn__file"><pre class="dk-ed__code">${n(12)} <span class="c-k">export async function</span> <span class="c-f">guard</span>(req) {
${n(13)}   <span class="c-k">const</span> session = <span class="c-k">await</span> restore(req);
${n(14)} <span class="c-del">-  if (!session.token) return redirect('/login');</span>
${n(15)} <span class="c-add">+  if (!session.restored) return waitForRestore(req);</span>
${n(16)} <span class="c-add">+  if (!verify(session.token)) return redirect('/login');</span>
${n(17)}   <span class="c-k">return</span> next(req);
${n(18)} }
${n(19)}
${WRITES.map((line, i) => `${n(i + 20)} <span class="c-w${line.startsWith('//') ? ' c-c' : ''}">${line}</span>`).join('\n')}</pre>
      <div class="scn__ran"><b>Terminal</b><ul>${TESTS.map((t) => `<li><span class="c-ok">✓</span> ${t}</li>`).join('')}</ul></div></div>
  </div>
</div>`;
const dock = `<div class="scn__dock" aria-hidden="true">${['#4aa3f0', '#f3f0ea', '#f2b84b', '#5cc27a', '#e2674f', '#20222a'].map((c) => `<i style="background: ${c}"></i>`).join('')}</div>`;

/** Dunes at dusk, in flat colours. Styled in desktop.css, so the light theme has its own hour. */
const dunes = `<svg class="scn__wall" viewBox="0 0 1600 700" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><circle cx="1290" cy="190" r="64"/><path d="M0 430C220 330 420 330 640 420S1120 520 1600 360V700H0Z"/><path d="M0 540C260 430 520 470 760 540S1290 610 1600 500V700H0Z"/><path d="M0 640C300 560 620 590 900 630S1370 670 1600 610V700H0Z"/></svg>`;

export const html = `<div class="scn"><div class="scn__mac"><div class="scn__lid">${screenHTML('top', dunes + editor + dock, bar)}</div><div class="scn__base" aria-hidden="true"></div><i class="scn__cur" aria-hidden="true">${cursor()}</i></div>
  <button type="button" class="scn__again">Ask me again</button></div>`;

export function mount(host) {
  const el = host.querySelector('.scn'), mac = el.querySelector('.scn__mac'), scr = el.querySelector('.dk-scr'), cur = el.querySelector('.scn__cur'), lines = [...el.querySelectorAll('.c-w')], shared = share(); let used = STILL, done = '', from = null;
  const notch = mountNotch(el, { shared, cap: 'first', width: innerWidth < 820 ? 384 : 464, onUse: () => { used = true; cur.style.opacity = 0; } });
  el.querySelector('.scn__again').onclick = (e) => { e.stopPropagation(); used = true; cur.style.opacity = 0; reset(shared); notch.open(true); };
  countWaits(shared, [el]);
  if (STILL) return notch.open(true);
  /** The pointer goes to the answer, presses it, and leaves again. */
  const point = (k, t) => {
    const p = PLAY[k], button = el.querySelector(p.answer), at = clamp((t - p.go) / WAY);
    if (button && at < 1) { const b = button.getBoundingClientRect(), m = mac.getBoundingClientRect(); from = [b.left + b.width * 0.6 - m.left, b.top + b.height * 0.55 - m.top]; }
    if (!from) return;
    const e = ease(at), out = clamp((t - p.go - WAY - 0.7) / 0.6);
    cur.style.opacity = clamp((t - p.go) * 5) * (1 - out); cur.style.transform = `translate(${from[0] + (1 - e) * 130}px, ${from[1] + (1 - e) * 150 + out * 30}px)`;
    if (at === 1 && button) button.click();
  };
  const once = (key, act) => { if (done.includes(key)) return; done += key; act(); };
  let clock = 0;
  timeline({ el: scr, frame(_, dt) {
    clock += dt; let left = (clock % LEN) * SPEED; lines.forEach((line, i) => { typed(line, WRITES[i], clamp(left / (WRITES[i].length || 1))); left -= WRITES[i].length; });
    if (used) return;
    const t = clock % LEN, round = Math.floor(clock / LEN);
    if (round && t < 1) once(`r${round};`, () => reset(shared));
    PLAY.forEach((p, k) => {
      if (t >= p.open && t < p.shut) once(`o${round}.${k};`, () => notch.open(true));
      if (t >= p.go && t < p.shut + 0.4) point(k, t);
      if (t >= p.shut) once(`s${round}.${k};`, () => notch.open(false));
    });
  } });
}
