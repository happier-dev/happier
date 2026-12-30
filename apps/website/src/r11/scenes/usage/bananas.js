// A week of allowance as bananas in a kitchen, as wide as the screen. One banana is two percent. The days pass, they get spots, and on
// Thursday they are gone, eaten or not. The Coach says so on Wednesday; agents bake with them, and work that was left lying is done.
import { mark } from '../markup.js';
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, hash, timeline } from '../scene.js';

const LEFT = 19, KEEP = 2; // bananas on Tuesday, and after the baking
const LOAVES = ['Tests for invoices', 'Help pages in French', 'Old issues sorted', 'Three small bugs'];
const SAYS = {
  tue: `<b>Tuesday. ${LEFT * 2}% of the week is left.</b> It ends on Thursday at 09:00.`,
  wed: `<b>The Coach sees it: ${LEFT * 2}% would go unused by Thursday.</b> What shall we do with it?`,
  bake: `<b>Four things that were left lying are done.</b> ${KEEP * 2}% of the week is left.`,
  gone: `<b>Thursday, 09:00. ${LEFT * 2}% is gone.</b> A new week starts, with fresh ones.`,
};
const banana = (i) => `<li style="--i:${i};--x:${((i + 0.5) / LEFT) * 100}%;--d:${(hash(i, 3) * 26 - 13).toFixed(1)}px;--r:${(hash(i, 5) * 22 - 11).toFixed(1)}deg"><svg viewBox="0 0 60 104" aria-hidden="true"><path class="us-b__s" d="M27 0h7l-1 15h-6z"/><path class="us-b__p" d="M25 13c10-3 12 1 13 8 4 22 6 42-8 66-5 9-15 14-21 12-3-1-2-5 1-7C26 78 24 40 25 13z"/><path d="M33 16c4 24 3 48-9 66" fill="none" stroke="#000" stroke-opacity=".13" stroke-width="3"/><g class="us-b__d"><ellipse cx="35" cy="34" rx="2.4" ry="4"/><ellipse cx="29" cy="50" rx="3" ry="5"/><ellipse cx="37" cy="56" rx="2" ry="3.4"/><ellipse cx="27" cy="72" rx="3" ry="4.4"/><ellipse cx="33" cy="23" rx="1.8" ry="2.6"/><ellipse cx="17" cy="88" rx="3.4" ry="2.4"/></g><path d="M9 92c-2 3-2 7 1 7l5-1-3-7z" fill="#4a3620"/></svg></li>`;
const cook = (id, i) => `<div class="us-b__c" style="--i:${i}"><svg viewBox="0 0 90 96" aria-hidden="true"><rect x="16" y="6" width="58" height="50" rx="16" fill="#3a3a44"/><rect x="21" y="11" width="48" height="40" rx="12" fill="#17171c"/><path d="M18 96V74c0-10 10-14 27-14s27 4 27 14v22z" fill="#3a3a44"/><path d="M28 96V72h34v24z" fill="#fff"/><path d="M28 72l-3-12M62 72l3-12" stroke="#fff" stroke-width="4"/></svg>${mark(id)}</div>`;
const loaf = (name, i) => `<div class="us-b__l" style="--i:${i}"><span>${name}</span><svg viewBox="0 0 130 66" aria-hidden="true"><path d="M8 62V34C-2 14 22 4 38 10 52 2 78 2 92 10c18-6 38 6 30 24v28c0 3-114 3-114 0z" fill="#b9783c"/><path d="M8 60V36c14 6 100 6 114 0v24c0 5-114 5-114 0z" fill="#e2ab63"/><path d="M32 14l8 12M58 9l8 14M86 11l8 13" stroke="#8a5424" stroke-width="4" stroke-linecap="round"/><ellipse cx="46" cy="48" rx="6" ry="3.6" fill="#f6d98b"/><ellipse cx="82" cy="52" rx="7" ry="4" fill="#f6d98b"/></svg></div>`;

export const html = `<div class="us-b" data-s="tue"><div class="us-b__k"><i class="us-b__r"></i><ul>${Array.from({ length: LEFT }, (_, i) => banana(i)).join('')}</ul>
    <p class="us-b__day" aria-hidden="true"><b>Tue</b><span>${LEFT * 2}% left</span></p><div class="us-b__t">${['claude', 'codex', 'antigravity'].map(cook).join('')}${LOAVES.map(loaf).join('')}</div></div>
  <p class="mp-say ed-reserve"><span aria-live="polite">${SAYS.tue}</span>${reserveHTML(Object.values(SAYS))}</p>
  <div class="us-b__b"><button type="button" class="us-go">Put agents on it</button><button type="button" class="us-no">Leave it</button></div></div>`;

const DAY = { tue: ['Tue', `${LEFT * 2}% left`], wed: ['Wed', `${LEFT * 2}% left`], bake: ['Wed', `${KEEP * 2}% left`], gone: ['Thu', '100% left'] }, LAST = { tue: 1.3, wed: 2.6, bake: 5.2, gone: 4.2 };
export function mount(host) {
  const el = host.querySelector('.us-b'), say = el.querySelector('.mp-say span'), day = el.querySelector('.us-b__day'), [go, leave] = el.querySelectorAll('button'); let at = '', since = 0, times = 0;
  const show = (s) => { if (s === at) return; at = s; since = 0; el.dataset.s = s; say.innerHTML = SAYS[s]; day.children[0].textContent = DAY[s][0]; day.children[1].textContent = DAY[s][1]; };
  go.onclick = () => show('bake'); leave.onclick = () => show('gone');
  show(STILL ? 'bake' : 'tue'); since = 0.9; // Wednesday comes soon after you arrive
  timeline({ el, frame(t, dt) { if (STILL) return; since += dt; if (since < LAST[at]) return; if (at === 'tue') show('wed'); else if (at === 'wed') { times += 1; show(times % 3 ? 'bake' : 'gone'); } else show('tue'); } });
}
