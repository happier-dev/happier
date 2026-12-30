// The moment an answer becomes memory, as the app shows it: your answer above the facts the Bot already has, and one of them says the
// opposite. Replace it, update it or keep both, and watch the list settle. Forget a line, and Undo brings it back.
import { facts } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press } from '../scene.js';

const OLD = { text: 'Builds go to all 38 testers on Fridays', by: 'approved by Ana · Mar 3' }, MORE = { text: 'Retry cap: 5 attempts, backoff from 800 ms, jitter', by: 'approved by you · Oct 18' }, FRESH = { text: 'Only the internal team gets a build until the smoke test passes', by: 'approved by you · Just now' };
const WAYS = [
  ['Replace it', 'The Friday rule moved to history, so agents only see the new one.'],
  ['Update it', 'Corrected in place. The fact keeps Ana’s source and approval.'],
  ['Keep both', 'Saved next to the Friday rule. Both load, so keep both only when both are true.'],
];
const ASK = 'This memory already has something similar.', GONE = 'Forgot 1 fact. It went to the archive, and Undo puts it back where it was.', BACK = 'Back in place, with its reason, source and approver unchanged.';
const row = (f, name) => `<li data-f="${name}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.2l2.2 1.6 2.7-.1.8 2.6 2.2 1.6-.9 2.6.9 2.6-2.2 1.6-.8 2.6-2.7-.1L12 20.8l-2.2-1.6-2.7.1-.8-2.6-2.2-1.6.9-2.6-.9-2.6 2.2-1.6.8-2.6 2.7.1z"/><path d="m8.8 12.2 2.2 2.2 4.2-4.4"/></svg><p><b>${f.text}</b><small>${f.by}</small></p><button type="button" aria-label="Forget: ${f.text}">Forget</button></li>`;

export const html = `<div class="kp" data-way=""><div class="kp__w"><p class="kp__q"><small>Who gets rc.2 on TestFlight?</small><b>Internal team only. External testers wait for rc.3.</b><span>You answered. Applies from now on.</span><span>Remembered</span></p>
  <ul class="kp__l" aria-label="What Release captain remembers">${row(FRESH, 'new')}${row(OLD, 'old')}${row(MORE, 'more')}</ul></div>
  <div class="kp__k" role="group" aria-label="With the saved fact">${WAYS.map(([name]) => `<button type="button" aria-pressed="false">${name}</button>`).join('')}<button type="button" class="kp__u" hidden>Undo</button></div>
  <p class="kp__s ed-reserve"><span aria-live="polite">${ASK}</span>${reserveHTML([ASK, GONE, BACK, ...WAYS.map((w) => w[1])])}</p>
  ${facts([['The reason comes along', 'Check 7 clears the app’s data, so testers wait for a passing build. The source is your answer.'], ['Expires when you say', 'Never, or on a date.'], ['Forgotten is not deleted', 'Replaced and forgotten facts go to the archive: searchable, never loaded.'], ['Its own edits wait for you', 'A Bot’s own memory edits need your approval, like any Ask first action.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.kp'), says = el.querySelector('.kp__s > span'), ways = [...el.querySelectorAll('.kp__k button:not(.kp__u)')], undo = el.querySelector('.kp__u'), rows = Object.fromEntries([...el.querySelectorAll('.kp__l li')].map((li) => [li.dataset.f, li])), old = rows.old.querySelector('b'); let timer = 0, held = false, gone = null, seen = false, next = 0;
  const say = (text) => { says.textContent = text; }, later = (fn, ms) => { clearTimeout(timer); if (!held && !STILL && seen) timer = setTimeout(fn, ms); };
  const bring = () => { if (gone) { gone.toggleAttribute('data-gone', false); gone = null; } undo.hidden = true; ways.forEach((w) => { w.hidden = false; }); };
  const reset = (first) => { bring(); el.dataset.way = ''; press(ways, -1); old.textContent = OLD.text; say(ASK); later(() => choose(next), first === true ? 600 : 2600); };
  const choose = (i) => { bring(); next = (i + 1) % WAYS.length; el.dataset.way = i; press(ways, i); old.textContent = i === 1 ? FRESH.text : OLD.text; say(WAYS[i][1]); later(reset, 4600); };
  ways.forEach((w, i) => { w.onclick = () => { held = true; clearTimeout(timer); choose(i); }; });
  Object.values(rows).forEach((li) => { li.querySelector('button').onclick = () => { held = true; clearTimeout(timer); bring(); gone = li; li.toggleAttribute('data-gone', true); ways.forEach((w) => { w.hidden = true; }); undo.hidden = false; undo.focus({ preventScroll: true }); say(GONE); }; });
  undo.onclick = () => { bring(); say(BACK); ways[0].focus({ preventScroll: true }); };
  new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen && !held) reset(true); else if (!seen) clearTimeout(timer); }, { threshold: 0.5 }).observe(el.firstElementChild);
}
