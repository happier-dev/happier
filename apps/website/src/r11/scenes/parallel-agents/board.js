// The app's own Work page while two hundred and four agents are on one job: 240 pieces, one block for each, the computers with a dot for every agent, and the
// number that may work at once. Change it, and it counts for whoever starts next. (SessionWorkOverview and SessionWorkComputersLine, at their size.)
import { icon, mark } from '../../engines/aui.js';
import { STILL, hash, press, set, timeline } from '../scene.js';
import { keys, line, say } from './parts.js';

const PARTS = ['German', 'French', 'Spanish', 'Italian', 'Polish', 'Japanese', 'Arabic', 'Dutch'], EACH = 30, ALL = PARTS.length * EACH;
/** How many each computer carries: together 204. */
const COMPUTERS = [['Maya’s laptop', 4], ['Studio', 24], ['build-1', 64], ['Cloud 1', 28], ['Cloud 2', 28], ['Cloud 3', 28], ['Cloud 4', 28]], CARRY = COMPUTERS.reduce((n, c) => n + c[1], 0);
const LIMITS = [12, 60, CARRY];
const SAYS = ['<b>At most 12 at once.</b> The other pieces wait their turn.', '<b>At most 60 at once.</b> It counts for whatever starts next.', '<b>As many as they carry.</b> Two hundred and four, on seven computers.'];
/** Where they stand when the page opens: some done, two that wait for you. */
const begin = () => Array.from({ length: ALL }, (_, i) => ({ at: (i % EACH) < 5 + ((i / EACH) | 0) % 3 ? 1 : 0, on: -1, long: 2.6 + hash(i, 3) * 3.4 }));
const block = (p) => (p.at >= 1 ? 'done' : p.on < 0 ? 'wait' : ['a', 'b', 'c'][Math.min(2, (p.at * 3) | 0)]);
/** Give out places: a computer takes the next one while it has room. */
export function startMore(pieces, limit) {
  const load = COMPUTERS.map((_, c) => pieces.filter((p) => p.on === c && p.at < 1).length); let working = load.reduce((a, b) => a + b, 0);
  const waiting = pieces.map((p, i) => [hash(i, 9), p]).filter(([, p]) => p.at < 1 && p.on < 0).sort((a, b) => a[0] - b[0]);
  for (const [, p] of waiting) { if (working >= limit) break; const c = load.reduce((best, n, k) => (n < COMPUTERS[k][1] && (best < 0 || n / COMPUTERS[k][1] < load[best] / COMPUTERS[best][1]) ? k : best), -1); if (c < 0) break; p.on = c; load[c]++; working++; }
  return { load, working };
}
const dots = (n) => '<i></i>'.repeat(n);
const first = begin(), start = startMore(first, CARRY); first.forEach((p, i) => { if (p.on >= 0) p.at = hash(i, 5) * 0.9; });
const DONE = first.filter((p) => p.at >= 1).length;

export const html = `<div class="bo"><div class="aui bo__w" role="group" aria-label="The Work page of a job with 240 pieces">
    <div class="bo__h"><p><b>The shop in eight languages</b><small>212 agents, led by Claude</small></p><p class="bo__v" aria-hidden="true"><span>List</span><span data-on>Board</span><span>Map</span><span>Flow</span></p></div>
    <div class="bo__m"><div class="bo__n"><b>${DONE}</b><span>of ${ALL} pieces<br>are done</span><small><i class="bo__a">${start.working}</i> agents working</small></div>
      <div class="bo__g" aria-hidden="true">${PARTS.map((name, k) => `<div><p>${Array.from({ length: EACH }, (_, i) => `<i data-s="${block(first[k * EACH + i])}"></i>`).join('')}</p><b>${name}</b><small>${first.slice(k * EACH, (k + 1) * EACH).filter((p) => p.at >= 1).length} of ${EACH}</small></div>`).join('')}</div></div>
    <div class="bo__c"><div class="bo__cs">${COMPUTERS.map(([name], c) => `<p>${name}<span class="bo__d" aria-hidden="true">${dots(start.load[c])}</span></p>`).join('')}</div>
      <div class="bo__l"><span class="bo__t">As many as they carry</span><button type="button" aria-label="Fewer at once">${'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.800" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>'}</button><b class="bo__i" aria-live="polite">${CARRY}</b><button type="button" aria-label="More at once">${icon('plus', 16)}</button></div></div>
    <div class="bo__f" aria-hidden="true"><span>${mark('claude', 18)}Write to Claude, who leads this…</span><i>${icon('arrowUp', 16)}</i></div></div>
  ${keys('How many at once', ['12 at once', '60 at once', 'As many as they carry'], 2)}${line(SAYS[2], [...SAYS, '<b>At most 100 at once.</b> Fewer stops nobody who has begun.'])}</div>`;

export function mount(host) {
  const el = host.querySelector('.bo'), $ = (s) => el.querySelector(s), blocks = [...el.querySelectorAll('.bo__g i')], names = [...el.querySelectorAll('.bo__g small')], rows = [...el.querySelectorAll('.bo__d')], buttons = [...el.querySelectorAll('.pa-k button')], [less, more] = el.querySelectorAll('.bo__l button'), text = $('.pa-say > span'), number = $('.bo__i'), word = $('.bo__t');
  let pieces = STILL ? first : begin(), limit = STILL ? CARRY : LIMITS[0], mine = false, since = 0, over = 0, wait = 0; const was = rows.map(() => -1);
  const show = () => { set(number, String(limit)); set(word, limit >= CARRY ? 'As many as they carry' : 'At most'); const k = LIMITS.indexOf(limit); press(buttons, k); less.disabled = limit <= 1; more.disabled = limit >= CARRY; say(text, k < 0 ? `<b>At most ${limit} at once.</b> Fewer stops nobody who has begun.` : SAYS[k]); };
  const draw = () => {
    const { load, working } = startMore(pieces, limit); blocks.forEach((b, i) => { const s = block(pieces[i]); if (b.dataset.s !== s) b.dataset.s = s; });
    PARTS.forEach((_, k) => set(names[k], `${pieces.slice(k * EACH, (k + 1) * EACH).filter((p) => p.at >= 1).length} of ${EACH}`)); set($('.bo__n b'), String(pieces.filter((p) => p.at >= 1).length)); set($('.bo__a'), String(working));
    rows.forEach((r, c) => { if (was[c] !== load[c]) { was[c] = load[c]; r.innerHTML = dots(load[c]); } });
  };
  const go = (n, by) => { limit = Math.max(1, Math.min(CARRY, n)); mine ||= by; since = 0; show(); draw(); };
  buttons.forEach((b, i) => { b.onclick = () => go(LIMITS[i], true); }); less.onclick = () => go(limit - 1, true); more.onclick = () => go(limit + 1, true);
  show(); draw();
  timeline({ el, frame(t, dt) {
    if (STILL || !dt) return; since += dt; for (const p of pieces) if (p.on >= 0 && p.at < 1) p.at += dt / p.long;
    if (pieces.every((p) => p.at >= 1)) { over += dt; if (over > 2.2) { over = 0; pieces = begin(); if (!mine) go(LIMITS[0]); } }
    else if (!mine && since > (limit === LIMITS[0] ? 1.6 : 2.4) && limit < CARRY) go(LIMITS[LIMITS.indexOf(limit) + 1]);
    wait += dt; if (wait > 0.2) { wait = 0; draw(); }
  } });
}
