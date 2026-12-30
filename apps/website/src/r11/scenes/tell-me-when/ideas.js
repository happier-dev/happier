// A corridor with ten bedroom doors, and on every one of them hangs "KEEP OUT". Each has its one exception. The agent walks up to a door and lifts its
// hand on the first bad day and on the second, and doesn't knock; it knocks when the exception on the door is true. Press a door, change its words.
import { icon } from '../../engines/aui.js';
import { STILL, clamp, ease, lerp, press, set, timeline } from '../scene.js';
import { robot } from '../always-on/parts.js';
import { PEOPLE, person } from '../teams/people.js';

export const THEN = ['Tell me', 'Look into it', 'Try to improve it', 'Run something of mine'];
/** One exception: what stands before and after its number, how far a press moves it, what is counted in a row (nothing, where once is enough), what
 *  happens then, where the number comes from, and what is heard at the door. */
export const IDEAS = [
  { door: 'Orders', who: 'maya', pre: 'fewer than', n: 20, step: 5, post: 'orders come in a day', unit: 'day', row: 3, then: 1, from: 'A saved query on your shop’s database', fact: (n) => `${Math.round(n * 0.7)} again.`, best: 'I know why.' },
  { door: 'Slow page', who: 'jules', pre: 'the shop takes longer than', n: 2, step: 0.5, post: 'seconds to open', unit: 'hour', row: 2, then: 2, from: 'Insights, from the people who opened it', fact: (n) => `${(n * 1.5).toFixed(1)} seconds.`, best: 'I made it lighter. Look?' },
  { door: 'Errors', who: 'ben', pre: 'errors go up by more than', n: 20, step: 5, post: '% in a week', unit: 'week', row: 1, then: 1, from: 'Telemetry from your app', fact: (n) => `Up by ${n * 2}%.`, best: 'It’s all one button.' },
  { door: 'Silence', who: 'priya', pre: 'there is no order for', n: 4, step: 1, post: 'hours', unit: '', row: 1, then: 0, from: 'The list of orders in your shop', fact: (n) => `Nothing for ${n} hours.` },
  { door: 'Waiting', who: 'ana', pre: 'a customer waits longer than', n: 24, step: 4, post: 'hours for an answer', unit: '', row: 1, then: 0, from: 'Your support inbox, or a connected chat', fact: () => 'Mrs Lind is still waiting.' },
  { door: 'Stock', who: 'jonas', pre: 'fewer than', n: 5, step: 1, post: 'rye loaves are left', unit: 'day', row: 1, then: 3, from: 'A saved query on your stock', fact: (n) => `${n - 1} left.`, best: 'Your order form is filled in.' },
  { door: 'Certificate', who: 'alex', pre: 'the certificate ends in fewer than', n: 14, step: 7, post: 'days', unit: '', row: 1, then: 0, from: 'Monitoring, from the address itself', fact: (n) => `${n - 1} days left.` },
  { door: 'Cloud bill', who: 'sam', pre: 'this month’s cloud bill goes above €', n: 80, step: 10, post: '', unit: '', row: 1, then: 1, from: 'A script of yours that asks for it', fact: (n) => `€${n + 1}.`, best: 'Somebody left a test server on.' },
  { door: 'Reviews', who: 'maya', pre: 'somebody gives us fewer than', n: 2, step: 1, post: 'stars', unit: '', row: 1, then: 1, from: 'A list on a page, or from a plugin', fact: () => 'One star.', best: 'The box was wet.' },
  { door: 'Tests', who: 'ben', pre: 'the tests take longer than', n: 10, step: 1, post: 'minutes', unit: 'run', row: 2, then: 2, from: 'A script that reads your last run', fact: (n) => `${n + 1} minutes.`, best: 'I know how to halve it.' },
];
/** What is heard at the door: the number, and what was done about it, if somebody was asked to do something. */
const REST = ['', 'I know why.', 'I tried two things.', 'Yours is running.'];
export const heard = (x, then = x.then) => [x.fact(x.n), then === IDEAS.find((y) => y.door === x.door).then ? x.best : REST[then]].filter(Boolean).join(' ');
const DOOR = ['#c8503f', '#e0a43a', '#3f8f86', '#7a63b8', '#d9738f', '#4b7fc4', '#5d9150', '#b56a35', '#48627f', '#9a4f7c'];
const STICK = ['<path d="M8 20l5-11 5 8 6-13 5 16z" fill="#fff"/>', '<circle cx="18" cy="14" r="10" fill="#fff"/><path d="M18 8v6l4 3" stroke="#333" stroke-width="2" fill="none"/>', '<path d="M18 3l4 8 9 1-7 6 2 9-8-5-8 5 2-9-7-6 9-1z" fill="#fff"/>'];
const inRow = (x) => (x.unit ? (x.row === 1 ? 'at once' : `${x.row} ${x.unit}s in a row`) : '');
const stepper = (name, label, less, more) => `<span class="kn__n"><button type="button" data-${name}="-1" aria-label="${less}">−</button><output>${label}</output><button type="button" data-${name}="1" aria-label="${more}">+</button></span>`;
const paper = (x) => `<p class="kn__u"><b>Unless</b> ${x.pre}${x.pre.endsWith('€') ? '' : ' '}${stepper('n', x.n, 'Less', 'More')} ${x.post}${x.unit ? `${x.post.endsWith('%') ? '' : ', '}${stepper('row', inRow(x), 'Fewer in a row', 'More in a row')}` : ''}.</p>
  <div class="kn__then" role="group" aria-label="And then"><b>Then</b>${THEN.map((t, i) => `<button type="button" aria-pressed="${i === x.then}">${icon(['bell', 'search', 'sparkle', 'workflow'][i], 15)}${t}</button>`).join('')}</div><p class="kn__from">${icon('eye', 14)}<span>${x.from}</span></p>`;
const doorOf = (x, i) => `<button type="button" class="kn__d" style="--d:${DOOR[i]}" data-i="${i}" aria-pressed="${i === 0}"><span class="kn__in" aria-hidden="true">${person(PEOPLE[x.who])}</span><span class="kn__leaf" aria-hidden="true"><i class="kn__sign">KEEP<br>OUT</i><svg viewBox="0 0 36 28">${STICK[i % 3]}</svg><i class="kn__knob"></i></span><b>${x.door}</b></button>`;

export const html = `<div class="kn" data-at="open"><div class="kn__hall">${IDEAS.map(doorOf).join('')}<div class="kn__who" aria-hidden="true"><p>${heard(IDEAS[0])}</p>${robot('claude')}<span class="kn__pips"></span></div></div>
  <div class="kn__paper"><i class="kn__tape" aria-hidden="true"></i><div class="kn__txt">${paper(IDEAS[0])}</div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.kn'), hall = el.querySelector('.kn__hall'), doors = [...el.querySelectorAll('.kn__d')], who = el.querySelector('.kn__who'), talk = who.querySelector('p'), pips = who.querySelector('.kn__pips'), text = el.querySelector('.kn__txt');
  const ideas = IDEAS.map((x) => ({ ...x })); let now = 0, from = -1.7, held = false, x0 = null, y0 = 0;
  /** Where somebody stands to knock at a door: on its right, or on its left where the hall ends. */
  const spot = (i) => { const d = doors[i], w = who.offsetWidth, right = d.offsetLeft + d.offsetWidth * 0.8; return [right + w / 2 + (innerWidth < 820 ? 176 : 236) > hall.offsetWidth ? d.offsetLeft - w * 0.8 : right, d.offsetTop + d.querySelector('.kn__leaf').offsetHeight - who.offsetHeight + 8]; };
  const write = () => { text.innerHTML = paper(ideas[now]); wire(); };
  const go = (i) => { [x0, y0] = STILL || x0 === null ? spot(i) : [here[0], here[1]]; now = i; from = scene?.t ?? -1.7; press(doors, i); write(); };
  let here = [0, 0];
  function wire() {
    text.querySelectorAll('[data-n], [data-row]').forEach((b) => { b.onclick = () => {
      const x = ideas[now], n = b.dataset.n; if (n) x.n = clamp(x.n + n * x.step, x.step, 990); else x.row = clamp(x.row + +b.dataset.row, 1, 9);
      take(); set(b.parentElement.querySelector('output'), n ? String(x.n) : inRow(x)); scene.redraw();
    }; });
    const four = [...text.querySelectorAll('.kn__then button')]; four.forEach((b, i) => { b.onclick = () => { take(); ideas[now].then = i; press(four, i); scene.redraw(); }; });
  }
  const take = () => { held = true; from = scene.t - 0.9; };
  let scene; scene = timeline({ el, still: 9, frame(t) {
    const x = ideas[now], times = Math.min(x.unit ? x.row : 1, 5), s = STILL ? 99 : t - from, walk = ease(s / 0.75), beat = 0.62, tries = clamp(Math.floor((s - 0.8) / beat) + 1, 0, times), knocks = 0.8 + (times - 1) * beat, open = s > knocks + 0.45, leave = s > knocks + 3.1;
    if (leave && !STILL && (!held || s > 60)) { go((now + 1) % ideas.length); return; }
    const [x1, y1] = spot(now); here = [lerp(x0 ?? x1, x1, walk), lerp(y0 || y1, y1, walk)]; const going = walk > 0.02 && walk < 0.98;
    who.style.transform = `translate(${here[0].toFixed(1)}px, ${(here[1] - (going ? Math.abs(Math.sin(t * 15)) * 7 : 0)).toFixed(1)}px)`; who.toggleAttribute('data-flip', x1 < doors[now].offsetLeft);
    // On the first bad day the hand goes up and comes down again. Only on the last one it knocks.
    const u = s - 0.8 - (tries - 1) * beat, last = tries === times; who.dataset.hand = tries < 1 || going ? '' : last ? (u < 0.45 ? 'knock' : 'up') : u < 0.36 ? 'up' : '';
    if (tries) set(pips, times > 1 ? `Bad ${x.unit} ${tries}` : ''); pips.toggleAttribute('data-on', times > 1 && tries > 0); if (open) set(talk, heard(x)); who.toggleAttribute('data-says', open);
    doors.forEach((d, i) => { d.toggleAttribute('data-open', i === now && open); d.toggleAttribute('data-shakes', i === now && last && !open && !going); });
  } });
  doors.forEach((d, i) => { d.onclick = () => { held = true; go(i); scene.redraw(); }; });
  addEventListener('resize', () => { x0 = null; }); wire(); scene.redraw();
}
