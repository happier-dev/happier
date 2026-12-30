// You don't know how to measure it, so you just say what bothers you. The agent looks, reads the number once in front of you, says where it comes
// from and what must stay as it is. You change it, or you say yes. Built like the app's own proposal in a session. Example shop: Rye & Co.
import { composer, head, icon, say, you } from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, set, timeline } from '../scene.js';
import { keys } from './parts.js';

const ASKS = [
  { key: 'A slow page', ask: 'The order page feels slow. Can you do something about it?', tell: 'I can. I opened it five times, the way a customer on a phone does.', n: '3.4', unit: 'seconds', what: 'until the whole page is there', reads: ['3.3', '3.4', '3.5', '3.4', '3.6'], note: 'Five times. The middle one counts', by: 'It opens the page itself, 5 times each', enough: 'Under 2 seconds', stay: ['All 214 tests pass', 'Paying with a card works', 'The page looks the same'] },
  { key: 'Tests that take forever', ask: 'I’m tired of waiting for our tests.', tell: 'Me too. This is from the report of the last five runs.', n: '14', unit: 'minutes', what: 'for the whole test run', reads: ['14', '13', '15', '14', '14'], note: 'Five runs on the same computer', by: 'The test report', enough: 'Under 5 minutes', stay: ['All 1,284 tests still run', 'None is made easier'] },
  { key: 'Too few sign up', ask: 'Not many people finish signing up. Why?', tell: 'Most of them stop at the form. Your own analytics counts it, so I read it there.', n: '31', unit: 'of 100', what: 'who open the form finish it', reads: ['29', '32', '31', '30', '33'], note: 'The last five weeks', by: 'Your visitors, in an A/B test', enough: 'At least 40 of 100', stay: ['Every address still works', 'The page isn’t slower'] },
];
const card = (a) => `<div class="gx-now__top"><p class="gx-now__n"><b>${a.n}</b><span>${a.unit}<small>${a.what}</small></span></p><p class="gx-now__r"><span>${a.reads.map((r) => `<i>${r}</i>`).join('')}</span><small>${a.note}</small></p></div>
  <dl><div><dt>Good enough</dt><dd class="gx-now__e">${a.enough}</dd></div><div><dt>Measured by</dt><dd>${a.by}</dd></div><div><dt>Must stay</dt><dd class="gx-now__m">${a.stay.map((s) => `<button type="button" aria-pressed="true">${icon('check', 13)}<span>${s}</span></button>`).join('')}</dd></div></dl>`;
const answer = (a) => `<p class="gx-now__yes">${icon('circleCheck', 16)}<span>${a.enough}. Nothing on your site changes while it tries.</span></p>`;
export const html = `<div class="gx gx-asks">${keys('What bothers you', ASKS.map((a) => a.key))}<div class="aui gx-chat">${head({ mark: 'm:claude', title: 'Rye & Co.', sub: 'Claude · studio-mac' })}<div class="gx-chat__b"><div class="gx-chat__you ed-reserve">${you(ASKS[0].ask)}${reserveHTML(ASKS.map((a) => you(a.ask)), 'div')}</div><div class="gx-chat__tell ed-reserve">${say(ASKS[0].tell)}${reserveHTML(ASKS.map((a) => say(a.tell)), 'div')}</div>
  <div class="gx-now">${card(ASKS[0])}</div><div class="gx-now__f"><button type="button" class="gx-now__go">Yes, try to improve it</button><div class="gx-now__s" aria-live="polite">${answer(ASKS[0])}</div></div></div>${composer({ placeholder: 'Reply to Claude…', chips: [{ g: 'm:claude', label: 'Claude' }, { g: 'shield', label: '' }] })}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.gx-asks'), box = el.querySelector('.gx-now'), tabs = [...el.querySelectorAll('.gx-keys button')], ask = el.querySelector('.gx-chat__you .aui-you p'), tell = el.querySelector('.gx-chat__tell .aui-say'), go = el.querySelector('.gx-now__go'), said = el.querySelector('.gx-now__s');
  let n = 0, from = 0, read = -1, held = false;
  // What must stay is yours: press one and it's no longer asked for.
  const arm = () => box.querySelectorAll('.gx-now__m button').forEach((b) => { b.onclick = () => { held = true; b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')); }; });
  const yes = (on) => { el.toggleAttribute('data-yes', on); said.innerHTML = on ? answer(ASKS[n]) : ''; };
  const open = (i) => { n = i; from = clock?.t ?? 0; read = -1; press(tabs, i); set(ask, ASKS[i].ask); set(tell, ASKS[i].tell); box.innerHTML = card(ASKS[i]); arm(); yes(false); };
  let clock = null; open(0);
  clock = timeline({ el, still: 9, frame(t) { const u = STILL ? 9 : t - from, a = ASKS[n], c = Math.min(5, Math.floor((u - 0.15) / 0.24) + 1); if (c !== read) { read = c; box.querySelectorAll('.gx-now__r i').forEach((x, i) => { x.toggleAttribute('data-in', i < c); }); box.toggleAttribute('data-read', c > 4); box.toggleAttribute('data-wait', c < 4); set(box.querySelector('.gx-now__n b'), c > 4 ? a.n : c > 0 ? a.reads[c - 1] : '…'); } if (!STILL && !held && u > 7) open((n + 1) % 3); } });
  tabs.forEach((b, i) => { b.onclick = () => { held = true; open(i); if (STILL) { read = -1; clock.redraw(); } }; }); go.onclick = () => { held = true; yes(true); };
}
