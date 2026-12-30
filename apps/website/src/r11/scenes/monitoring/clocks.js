// Fourteen alarm clocks on one shelf, in the middle of the night. Every minute the check fails again and the next one goes off, but
// only the third is allowed to ring: the others wear a nightcap. Choose who it wakes. When it's over, the same message says so.
import { reserveHTML } from '../../engines/reserve.js';
import { MARKS } from '../../engines/marks-r11.js';
import { STILL, hash, set, timeline } from '../scene.js';

const logo = (id) => `<svg viewBox="${MARKS[id].viewBox}" aria-hidden="true">${MARKS[id].markup}</svg>`;
const N = 14, LOUD = 2, FIRST = 12, EVERY = 0.62, START = 0.35, END = START + N * EVERY, LAP = END + 6.5;
const bell = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a6 6 0 0 0-6 6c0 6-2.5 7-2.5 7h17S18 15 18 9a6 6 0 0 0-6-6zm-2 16a2 2 0 0 0 4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const phone = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="2.5" width="10" height="19" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M11 18.6h2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
const hook = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 8 5 12l4 4m6-8 4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const PLACES = [['Your phone', phone], ['Slack', 'slack'], ['Discord', 'discord'], ['Telegram', 'telegram'], ['Email', 'email'], ['ntfy', 'ntfy'], ['Teams', 'msteams'], ['Mattermost', 'mattermost'], ['Gotify', bell], ['Pushover', bell], ['Webhooks', hook]], TOLD = [0, 1, 4];
const time = (i) => `3:${FIRST + i}`, words = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const verdict = (to) => { const names = to.map((i) => PLACES[i][0]); return !names.length ? `<b>${N} times since ${time(0)}, and nobody was woken.</b> It waits in Happier until you look.` : `<b>${N} times since ${time(0)}. ${names.length > 4 ? `All ${names.length} places` : words(names)} heard it once.</b> The same message says when it’s over.`; };
/** What the one message says while the night goes on. */
const NOTE = [['Checkout is slow', 'Three times in a row'], ['Checkout is slow', `Since ${time(0)}, still going on`], ['Checkout is fine again', `It took ${N} minutes`]];

const clock = (i) => {
  const a = ((FIRST + i) / 60) * 360, h = 90 + (FIRST + i) / 2;
  return `<svg viewBox="0 0 100 124" aria-hidden="true"><path d="M26 104l-7 14M74 104l7 14" stroke="#2a2350" stroke-width="8" stroke-linecap="round"/><g class="ac__h"><path d="M50 26V12" stroke="#efe7d6" stroke-width="5" stroke-linecap="round"/><circle cx="50" cy="11" r="6" fill="#efe7d6"/></g><path d="M12 34a19 19 0 0 1 31-16zM88 34a19 19 0 0 0-31-16z" fill="var(--bell)"/><circle cx="50" cy="68" r="43" fill="var(--case)"/><circle cx="50" cy="68" r="33" fill="var(--face)"/><path d="M50 40v5M50 91v5M22 68h5M73 68h5" stroke="#8d86a8" stroke-width="3" stroke-linecap="round"/><path d="M50 68V52" stroke="#2a2350" stroke-width="5" stroke-linecap="round" transform="rotate(${h} 50 68)"/><path d="M50 68V44" stroke="#2a2350" stroke-width="3.5" stroke-linecap="round" transform="rotate(${a} 50 68)"/><circle cx="50" cy="68" r="4" fill="#2a2350"/><g class="ac__c"><path d="M8 34C16 6 44-8 70 4c14 7 24 20 28 34-6 2-10-1-14-5-4 6-1 5-1 5z" fill="#7a8ff0"/><path d="M6 32q44-18 88 0v10q-44-18-88 0z" fill="#f7f4ec"/><circle cx="97" cy="42" r="8" fill="#f7f4ec"/></g></svg>`;
};

export const html = `<div class="ac" data-s="done"><ol>${Array.from({ length: N }, (_, i) => `<li data-s="${i === LOUD ? 'loud' : 'hush'}" style="--d:${(hash(i, 3) * 0.2).toFixed(2)}s">${i === LOUD ? `<div class="ac__n card"><b>${NOTE[2][0]}</b><span>${NOTE[2][1]}</span><p>${PLACES.map(([, icon], k) => `<i class="mk"${TOLD.includes(k) ? '' : ' hidden'}>${icon.startsWith('<') ? icon : logo(icon)}</i>`).join('')}</p></div>` : ''}${clock(i)}<span>${time(i)}</span></li>`).join('')}</ol>
  <ul role="group" aria-label="Who the third one wakes">${PLACES.map(([name, icon], i) => `<li><button type="button" aria-pressed="${TOLD.includes(i)}"><i class="mk">${icon.startsWith('<') ? icon : logo(icon)}</i>${name}</button></li>`).join('')}</ul>
  <p class="ac__s ed-reserve"><span aria-live="polite">${verdict(TOLD)}</span>${reserveHTML([verdict([0, 1, 7, 9]), verdict([])])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ac'), clocks = [...el.querySelectorAll('ol li')], keys = [...el.querySelectorAll('button')], note = el.querySelector('.ac__n'), [title, text] = note.children, marks = [...note.querySelectorAll('.mk')], says = el.querySelector('.ac__s > span'), to = new Set(TOLD); let shown = -1, scene;
  const tell = () => { keys.forEach((b, i) => b.setAttribute('aria-pressed', String(to.has(i)))); marks.forEach((m, i) => { m.hidden = !to.has(i); }); says.innerHTML = verdict([...to].sort((a, b) => a - b)); el.toggleAttribute('data-nobody', !to.size); };
  const at = (t) => {
    const n = Math.floor((t - START) / EVERY); // how many have gone off, less one
    clocks.forEach((li, i) => { const loud = i === LOUD && to.size, next = i > n ? 'wait' : t > END + 0.4 ? 'over' : loud ? 'loud' : i < LOUD ? 'soft' : 'hush'; if (li.dataset.s !== next) li.dataset.s = next; });
    const k = n < LOUD ? -1 : t > END + 0.4 ? 2 : n > LOUD + 1 ? 1 : 0; if (k !== shown) { shown = k; note.toggleAttribute('data-on', k >= 0); note.toggleAttribute('data-ok', k === 2); if (k >= 0) { set(title, NOTE[k][0]); set(text, NOTE[k][1]); } }
  };
  scene = timeline({ el, len: LAP, still: END - 1, frame: at });
  // A choice plays the night again from just before the first clock goes off.
  keys.forEach((b, i) => { b.onclick = () => { if (to.has(i)) to.delete(i); else to.add(i); tell(); if (STILL) at(END - 1); else if (scene.t > END) scene.t = START - 0.3; }; });
  tell();
}
