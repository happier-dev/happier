// The company's cars in front of the office. There is a first-aid kit in every one, and it goes back when you take it out. Fluffy dice are
// everybody's own business. The horn that plays La Cucaracha doesn't get in. The same three words as in the policy file: required, optional, blocked.
import * as A from '../../engines/aui.js';
import { STILL, clamp, hash, lerp, press, timeline } from '../scene.js';
import { person } from '../teams/people.js';
import { keys, say, tell } from './parts.js';

/** [colour, whose it is, its plate, dice in the window] */
const CARS = [['#e07a4f', 'jules', 'NS 104', 1], ['#5d8fc9', 'priya', 'NS 87', 0], ['#e9c46a', 'maya', 'NS 12', 1], ['#7fae74', 'ben', 'NS 230', 0], ['#b77bb0', 'ana', 'NS 41', 1]];
const KIT = '<svg viewBox="0 0 54 44" aria-hidden="true"><path d="M18 10V6q0-4 4-4h10q4 0 4 4v4" fill="none" stroke="#1d5c43" stroke-width="4"/><rect y="9" width="54" height="35" rx="6" fill="#2f8f68"/><path d="M27 17v19M17.500 26.500h19" stroke="#fff" stroke-width="7"/></svg>';
const DICE = '<svg viewBox="0 0 44 48" aria-hidden="true"><path d="M22 0L12 18M22 0l12 20" stroke="#5c4a3a" stroke-width="1.800"/><g fill="#ff8fb6"><rect x="1" y="17" width="20" height="20" rx="5" transform="rotate(-9 11 27)"/><rect x="23" y="20" width="20" height="20" rx="5" transform="rotate(11 33 30)"/></g><g fill="#fff"><circle cx="8" cy="23" r="2.200"/><circle cx="14" cy="31" r="2.200"/><circle cx="33" cy="30" r="2.200"/><circle cx="28" cy="26" r="2.200"/><circle cx="38" cy="34" r="2.200"/></g></svg>';
const HORN = '<svg viewBox="0 0 96 52" aria-hidden="true"><g fill="#f2b53a" stroke="#a96c12" stroke-width="2"><path d="M22 10h34l22-9v26l-22-9H22z"/><path d="M22 32h28l20-8v26l-20-9H22z"/></g><rect y="7" width="24" height="38" rx="6" fill="#c8343f"/></svg>';
const car = ([paint, who, plate], i) => `<li style="left:${(i - 2) * 268}px"><svg class="en-cc__b" viewBox="0 0 236 132" aria-hidden="true"><path d="M8 92q0-26 26-30l26-4 26-36q6-8 16-8h54q12 0 18 9l22 34 22 5q12 3 12 16v18q0 8-8 8H16q-8 0-8-8z" fill="${paint}"/><path d="M74 56l20-27q3-4 8-4h22v31zM132 25h22q7 0 10 5l16 26h-48z" fill="#d9eef7"/><path d="M128 60v38" stroke="#000" stroke-opacity=".16" stroke-width="2.500"/><path d="M136 70h16" stroke="#000" stroke-opacity=".3" stroke-width="4" stroke-linecap="round"/><circle cx="16" cy="78" r="7" fill="#fff3c4"/><path d="M226 72v14" stroke="#c8343f" stroke-width="8" stroke-linecap="round"/><g fill="#23232b"><circle cx="58" cy="104" r="23"/><circle cx="182" cy="104" r="23"/></g><g fill="#c9ced8"><circle cx="58" cy="104" r="11"/><circle cx="182" cy="104" r="11"/></g></svg><i class="en-cc__w">${person(who)}</i><i class="en-cc__d">${DICE}</i><b class="en-cc__k">${KIT}</b><em>${plate}</em></li>`;
const PRESS = ['Take the kit out', 'Hang up some dice', 'Fit the musical horn'];
const SAYS = [
  '<b>Required.</b> It comes from your list and stays on. In the app stands who wants it so, instead of the switch.',
  '<b>Optional.</b> Everything else on your list is an offer. People take what they need.',
  '<b>Blocked.</b> It can’t be installed on these computers, not by a person and not by an agent. Also not if it ships with Happier.',
];
const STORE = A.sheet('Northstar plugins', 'In the Store, beside the others', A.group({ rows: [
  A.row({ g: 'box', title: 'Ticket desk', sub: 'Our own · needed for every change', right: A.locked('Required', 'Northstar'), attrs: 'data-n="0"' }),
  A.row({ g: 'pencil', title: 'Tone of voice', sub: 'Our own · for texts to customers', right: A.btn('Install'), attrs: 'data-n="1"' }),
  A.row({ g: 'globe', title: 'Somebody’s cloud notes', sub: 'Sends files to another server', right: A.locked('Blocked', 'Northstar'), attrs: 'data-n="2"' }),
] }));

export const html = `<div class="en en-cc" data-n="0"><div class="en-stage" style="--h:352"><div class="en-world"><i class="en-cc__o" aria-hidden="true"></i><i class="en-cc__g" aria-hidden="true"></i><ol aria-hidden="true">${CARS.map(car).join('')}</ol>
    <i class="en-cc__h" aria-hidden="true">${HORN}</i><p class="en-bub en-cc__q" aria-hidden="true">But it plays La&nbsp;Cucaracha!</p></div></div>
  ${keys('Try it on the company’s cars', PRESS, 0)}${say(SAYS[0], SAYS)}<div class="en-cc__s">${STORE}</div></div>`;

const BEAT = 4.4;
export function mount(host) {
  const el = host.querySelector('.en-cc'), cars = [...el.querySelectorAll('ol > li')], kits = cars.map((c) => c.querySelector('.en-cc__k')), dice = cars.map((c) => c.querySelector('.en-cc__d')), horn = el.querySelector('.en-cc__h'), protest = el.querySelector('.en-cc__q'), buttons = [...el.querySelectorAll('.en-keys button')], rows = [...el.querySelectorAll('.en-cc__s [data-n]')], told = el.querySelector('.en-say span');
  let n = 0, since = 0.35, held = false, extra = false;
  const pick = (i, t) => { n = i; since = t; el.dataset.n = i; press(buttons, i); rows.forEach((r, k) => r.toggleAttribute('data-on', k === i)); tell(told, SAYS[i]); if (i === 1) extra = !extra; };
  const scene = timeline({ el, still: 2, frame(t) {
    if (!STILL && !held && t - since > BEAT) pick((n + 1) % 3, t); const u = STILL ? 1.1 : t - since;
    // Out of the boot, a moment in the air, and back again: one after the other.
    kits.forEach((k, i) => { const v = n === 0 ? clamp((u - 0.1 - i * 0.16) / 1.5) : 0, up = v < 1 ? Math.sin(v * Math.PI) : 0; k.style.transform = `translate(${(up * 34).toFixed(1)}px, ${(-up * 92).toFixed(1)}px) rotate(${(up * 24).toFixed(1)}deg)`; });
    dice.forEach((x, i) => { const has = CARS[i][3] || extra; x.toggleAttribute('data-on', Boolean(has)); x.style.transform = `rotate(${(STILL ? 0 : Math.sin(t * 2.6 + i * 1.7) * (n === 1 && u < 2 ? 26 * (1 - u / 2) + 5 : 5)).toFixed(1)}deg)`; });
    // The horn flies to one bonnet after the other, and off again.
    const hop = Math.min(4, Math.floor(u / 0.62)), f = clamp(u / 0.62 - hop), from = hop ? (hop - 3) * 268 + 60 : -900, to = (hop - 2) * 268 + 60, done = u > 5 * 0.62;
    const x = done ? lerp(596, 1100, clamp((u - 3.1) / 0.8)) : lerp(from, to, f), y = (done ? 96 - (u - 3.1) * 60 : 150 - Math.sin(f * Math.PI) * 96) + (STILL ? 0 : hash(hop) * 6);
    horn.style.opacity = n === 2 ? 1 : 0; horn.style.transform = STILL ? 'translate(60px, 40px) rotate(-18deg)' : `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${(f * 70 - 30).toFixed(1)}deg)`; protest.toggleAttribute('data-on', n === 2 && u > 0.5 && u < 3.6);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i, STILL ? 0 : scene.t); scene.redraw(); }; }); rows[0].toggleAttribute('data-on', true);
}
