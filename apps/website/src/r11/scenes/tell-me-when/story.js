// The line of one check, from one side of the screen to the other, as the app draws it: the number, the limit, and what happened on it. Press a mark
// and read it. Drawn from one list of weeks, so the words and the line can't disagree.
import { icon } from '../../engines/aui.js';
import { STILL, clamp, lerp, press, timeline } from '../scene.js';
import { BELL } from './count.js';

/** Sign-ups in each week. The limit is 25, two weeks in a row. */
export const WEEKS = [31, 34, 29, 33, 36, 30, 35, 32, 34, 28, 33, 31, 22, 19, 23, 27, 31, 34, 36, 35];
export const MARKS = [
  { at: 12, icon: 'upload', name: 'Went online', when: 'Week of 14 Sep', title: 'A new cookie notice went online', text: 'Your Project recorded it that week. It stands on the line as something that happened then, not as the reason.' },
  { at: 13, icon: 'bell', name: 'You were told', when: 'Mon 28 Sep, 08:00', title: '19 people signed up. You wanted to know below 25.', text: 'It was the second week in a row, so one message came to your phone. The weeks after it stayed quiet.' },
  { at: 14, icon: 'search', name: 'Looked into', when: 'Mon 28 Sep, 08:06', title: 'On small phones, the notice covers the button', text: 'Desktop stayed the same, and so did the number of visitors. The answer joined the same message in your Inbox.' },
  { at: 15, to: 16.6, icon: 'sparkle', name: 'Tried', when: '2 weeks', title: 'Two versions, beside the page as it was', text: 'Of 100 visitors, 2 signed up on the old page, 3 with the notice at the top and 4 with a smaller notice.' },
  { at: 17, icon: 'check', name: 'Stayed', when: 'Mon 19 Oct', title: 'The smaller notice stays', text: 'You said yes. The number is back above 25, and the check is ready for the next time.' },
];
const H = 260, TOP = 14, LOW = 226, y = (v) => LOW - ((v - 10) / 30) * (LOW - TOP), value = (a) => { const i = clamp(Math.floor(a), 0, WEEKS.length - 2); return lerp(WEEKS[i], WEEKS[i + 1], a - i); }, x = (a) => ((a + 0.4) / (WEEKS.length + 0.6)) * 100;
const pts = WEEKS.map((v, i) => `${x(i) * 10} ${y(v).toFixed(1)}`), card = (m) => `<p class="ln__m">${icon(m.icon, 15)}<span>${m.name}</span><small>${m.when}</small></p><h3>${m.title}</h3><p>${m.text}</p>`;

export const html = `<div class="ln"><div class="ln__c"><svg viewBox="0 0 1000 ${H}" preserveAspectRatio="none" aria-hidden="true"><path d="M0 ${y(25)}H1000V${H}H0z" class="ln__band"/><path d="M0 ${y(25)}H1000" class="ln__lim"/><path d="M${x(15) * 10} 0V${H}H${x(16.6) * 10}V0z" class="ln__span"/><path d="M-10 ${y(32)}L${pts.join('L')}" class="ln__line"/><path d="M${pts.at(-1)}L1000 ${y(35)}" class="ln__next"/></svg><span class="ln__b">Below 25</span>
    ${MARKS.map((m, i) => `<button type="button" class="ln__k" aria-pressed="${i === 1}" aria-label="${m.name}" style="left:${x(m.to ? (m.at + m.to) / 2 : m.at)}%;top:${m.to ? y(38) : y(value(m.at))}px"${m.icon === 'bell' ? ' data-told' : ''}>${m.icon === 'bell' ? BELL : icon(m.icon, 16)}</button>`).join('')}<b class="ln__v" style="left:${x(13)}%;top:${y(19) + 27}px">19</b><b class="ln__v" style="left:${x(9)}%;top:${y(28) + 12}px">28</b><b class="ln__v" style="left:${x(19)}%;top:${y(35) - 38}px">35</b><i class="ln__dot" style="left:${x(WEEKS.length - 1)}%;top:${y(35)}px"></i></div>
  <div class="aui ln__card ed-reserve" aria-live="polite"><div class="ln__on">${card(MARKS[1])}</div>${MARKS.map((m) => `<div class="ln__off" aria-hidden="true">${card(m).replaceAll('h3', 'b')}</div>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.ln'), marks = [...el.querySelectorAll('.ln__k')], on = el.querySelector('.ln__on'), box = el.querySelector('.ln__card'), stage = el.querySelector('.ln__c'); let now = 1, held = false;
  const place = () => { const m = MARKS[now], W = stage.offsetWidth, w = box.offsetWidth, c = (x(m.to ? (m.at + m.to) / 2 : m.at) / 100) * W; box.style.transform = `translateX(${(clamp(c, w / 2 + 20, W - w / 2 - 20) - W / 2).toFixed(1)}px)`; };
  const go = (i) => { if (i === now) return; now = i; press(marks, i); on.innerHTML = card(MARKS[i]); place(); };
  const line = timeline({ el, len: MARKS.length * 3.2, frame(t) { if (!held && !STILL) go(Math.min(MARKS.length - 1, Math.floor(((t + 2.8) % (MARKS.length * 3.2)) / 3.2))); place(); } });
  marks.forEach((b, i) => { b.onclick = () => { held = true; go(i); line.redraw(); }; });
}
