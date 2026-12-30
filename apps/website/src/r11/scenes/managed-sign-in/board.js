// A board game about ordinary days at work. Maya is the pawn; between the start and her desk stand four gates. Draw a card, and she walks:
// a gate opens, asks her for one press, or stays shut. On the day a phone is lost, the phone stops at the first gate and she walks on.
import { STILL, clamp, press, timeline } from '../scene.js';
import * as A from '../../engines/aui.js';
import { reserveHTML } from '../../engines/reserve.js';
import { headOf } from './parts.js';

const DOORS = [
  { title: 'Reach the server', by: 'The device’s certificate' }, { title: 'Sign in', by: 'The company account' },
  { title: 'Join the Team', by: 'An invitation or the directory' }, { title: 'Open encrypted work', by: 'A key only Maya holds' },
];
/** Each day: its card, where Maya is, one [tone, words] for each gate (open, yours: one press, shut), and what it adds up to. */
const DAYS = [
  { label: 'First day', at: 'New work laptop', doors: [['open', 'Let in, set up by IT'], ['open', 'Signed in as Maya'], ['yours', 'She presses Join'], ['yours', 'She saves her recovery key']], end: 'Two presses and Maya is working. IT never saw her key.' },
  { label: 'New laptop', at: 'Replacement laptop', doors: [['open', 'Let in'], ['open', 'The same account'], ['open', 'Still a member'], ['yours', 'She approves it on her phone']], end: 'Everything she had is there after one tap on her phone.' },
  { label: 'Renewed', at: 'Certificate renewed overnight', doors: [['open', 'Let in'], ['open', 'The same account'], ['open', 'Still a member'], ['open', 'Already open']], end: 'Nothing to do. Maya doesn’t even notice.' },
  { label: 'Lost phone', at: 'Phone left in a taxi', phone: true, doors: [['shut', 'Certificate withdrawn'], ['shut', 'That phone is signed out'], ['open', 'Maya is still a member'], ['open', 'Her laptop still opens it']], end: 'The phone is out. Maya carries on from her laptop.' },
  { label: 'Leaving', at: 'Last day at the company', stop: true, doors: [['shut', 'Certificate withdrawn'], ['shut', 'Account turned off'], ['shut', 'Out of the Team'], ['shut', 'Admins can’t open it either']], end: 'The Team keeps its setup. Maya’s private work stays private.' },
];
/** The way over the board: 21 squares in a long wave, the gates on every fourth one. */
const COUNT = 21, STEP = 66, square = (i) => ({ x: (i - 10) * STEP, y: 196 + Math.sin(i * 0.62) * 40 }), GATES = [4, 8, 12, 16], TINT = ['#f2b84b', '#e87f6a', '#6fb3a2', '#7a94d6'];
const angle = (i) => (Math.atan2(square(i + 0.5).y - square(i - 0.5).y, STEP) * 180) / Math.PI;
const PATH = Array.from({ length: COUNT }, (_, i) => { const { x, y } = square(i), g = GATES.indexOf(i); return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${angle(i).toFixed(1)})"><rect x="-31" y="-27" width="62" height="58" rx="9" fill="rgba(0,0,0,.18)"/><rect x="-31" y="-31" width="62" height="58" rx="9" fill="${g < 0 ? TINT[i % 4] : '#fff8e8'}"${g < 0 ? '' : ' stroke="#5a3a26" stroke-width="3"'}/>${i === 0 ? '<path d="M-14-2h22M0-11L9-2 0 7" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>' : ''}</g>`; }).join('');
const pawn = `<svg class="mi-pawn" viewBox="-40 -92 80 100" aria-hidden="true"><ellipse cx="0" cy="2" rx="27" ry="8" fill="rgba(0,0,0,.25)"/><path d="M-25 0c0-8 6-9 10-13 5-6 7-16 8-26H7c1 10 3 20 8 26 4 4 10 5 10 13 0 7-50 7-50 0z" fill="#e8a13a"/>${headOf('maya', -31, -86, 62)}</svg>`;
const phone = '<svg class="mi-pawn" viewBox="-40 -92 80 100" aria-hidden="true"><ellipse cx="0" cy="2" rx="22" ry="6" fill="rgba(0,0,0,.25)"/><path d="M-18 1h36l-6-9h-24z" fill="#5a3a26"/><rect x="-18" y="-78" width="36" height="70" rx="8" fill="#17161a"/><rect x="-14.5" y="-74" width="29" height="62" rx="5" fill="#33313a"/><circle cx="-6" cy="-46" r="2.6" fill="#fff"/><circle cx="6" cy="-46" r="2.6" fill="#fff"/><path d="M-6-33q6-6 12 0" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>';
const TONE = { open: 'check', yours: 'user', shut: 'lock' };
const gate = (d, i) => { const { x, y } = square(GATES[i]); return `<div class="mi-gate" data-tone="open" style="left:${x.toFixed(0)}px;top:${y.toFixed(0)}px"><svg viewBox="0 0 84 120" aria-hidden="true"><path d="M8 116V40a34 34 0 0 1 68 0v76" fill="none" stroke="#5a3a26" stroke-width="9" stroke-linecap="round"/><path class="mi-gate__b" d="M14 82h56" stroke="#d8483c" stroke-width="9" stroke-linecap="round"/></svg><p><b>${d.title}</b><small>${d.by}</small><span class="mi-gate__r">${DAYS.map((day, k) => `<em data-tone="${day.doors[i][0]}" data-k="${k}">${A.icon(TONE[day.doors[i][0]], 13)}${day.doors[i][1]}</em>`).join('')}</span></p></div>`; };

export const html = `<div class="mi mi-game" data-day="0"><div class="mi-game__s"><div class="mi-game__w"><svg class="mi-game__p" viewBox="-760 0 1520 420" aria-hidden="true">${PATH}<g transform="translate(${(square(20).x + 78).toFixed(0)} ${(square(20).y - 30).toFixed(0)})"><path d="M-24 40h108v9H-24z" fill="#5a3a26"/><path d="M-14 49v28M74 49v28" stroke="#5a3a26" stroke-width="7"/><rect x="2" y="-8" width="60" height="42" rx="5" fill="#17161a"/><rect x="6" y="-4" width="52" height="34" rx="3" fill="#6d7bf2"/><path d="M-6 40h76l-6-6H0z" fill="#d9d5cc"/></g></svg>${DOORS.map(gate).join('')}<i class="mi-game__m" data-p="phone">${phone}</i><i class="mi-game__m" data-p="maya">${pawn}</i></div></div>
  <div class="mi-game__d" role="group" aria-label="Pick a day">${DAYS.map((d, i) => `<button type="button" aria-pressed="${!i}" style="--r:${(i - 2) * 3}deg;--u:${Math.abs(i - 2) * 5}px"><b>${d.label}</b><small>${d.at}</small></button>`).join('')}</div>
  <p class="mi-say ed-reserve"><span aria-live="polite">${DAYS[0].end}</span>${reserveHTML(DAYS.map((d) => d.end))}</p></div>`;

const LEG = 0.34, REST = { open: 0.1, yours: 0.75, shut: 0 };
export function mount(host) {
  const el = host.querySelector('.mi-game'), world = el.querySelector('.mi-game__w'), gates = [...el.querySelectorAll('.mi-gate')], cards = [...el.querySelectorAll('.mi-game__d button')], maya = el.querySelector('[data-p="maya"]'), lost = el.querySelector('[data-p="phone"]'), told = el.querySelector('.mi-say span'); let day = 0, since = STILL ? -99 : 0, now = 0, held = false, view = 0;
  const pick = (i) => { day = i; since = STILL ? -99 : now; el.dataset.day = i; press(cards, i); gates.forEach((g, k) => { g.dataset.tone = DAYS[i].doors[k][0]; g.querySelectorAll('em').forEach((e, n) => { e.toggleAttribute('data-on', n === i); }); }); told.innerHTML = DAYS[i].end; };
  /** The square somebody has reached after `u` seconds, and when each gate was passed. */
  const walk = (u, doors, waits) => { let left = u; for (let g = 0; g < 4; g += 1) { const from = g ? GATES[g - 1] + 1 : 0, len = LEG * (g ? 0.9 : 1.1) * 2, to = GATES[g] - 1; if (left < len) return [from + (to - from) * (left / len), 1, g]; left -= len; if (doors[g] === 'shut') return [to, 0, g]; const rest = waits ? REST[doors[g]] : 0.1; if (left < rest) return [to, 0, g]; left -= rest; if (left < 0.25) return [to + 2 * (left / 0.25), 1, g + 1]; left -= 0.25; } return [Math.min(20, 17 + left * 5), left < 0.6 ? 1 : 0, 4]; };
  pick(0);
  const scene = timeline({ el, frame(t, dt) {
    now = t; const d = DAYS[day], u = STILL ? 60 : t - since; if (!held && !STILL && u > (d.stop ? 4.6 : 6.6)) pick((day + 1) % DAYS.length);
    const tones = d.doors.map(([tone]) => tone), [i, go, passed] = walk(u, d.phone ? ['open', 'open', 'open', 'open'] : tones, true), p = square(i), hop = go && !STILL ? Math.abs(Math.sin(i * Math.PI)) * 14 : 0;
    maya.style.transform = `translate(${p.x.toFixed(1)}px, ${(p.y - hop).toFixed(1)}px) rotate(${(go && !STILL ? Math.sin(i * Math.PI) * 5 : 0).toFixed(1)}deg)`;
    if (d.phone) { const [j] = walk(Math.max(0, u - 0.35), tones, false), q = square(j); lost.style.transform = `translate(${(q.x - 22).toFixed(1)}px, ${(q.y + 24).toFixed(1)}px) rotate(${!STILL && j >= 3 && u < 2.4 ? (Math.sin(t * 26) * 6).toFixed(1) : 0}deg)`; } lost.style.opacity = d.phone ? 1 : 0;
    // A gate tells its part when somebody stands in front of it; at one that is shut, the ones behind it tell theirs too.
    gates.forEach((g, k) => { const near = STILL || (d.stop ? u > 1.05 + k * 0.4 : k < passed || (k === passed && i >= GATES[k] - 1.05)); g.toggleAttribute('data-told', near); g.toggleAttribute('data-up', near && tones[k] !== 'shut' && (k < passed || STILL)); });
    const want = innerWidth < 820 ? -clamp(p.x, -square(20).x + 120, square(20).x - 60) : 0; view = STILL || !dt ? want : view + (want - view) * Math.min(1, dt * 5); world.style.setProperty('--view', `${view.toFixed(1)}px`);
  } });
  cards.forEach((b, i) => { b.onclick = () => { held = true; pick(i); scene.redraw(); }; });
}
