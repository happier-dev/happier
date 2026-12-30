// The cat with three dinners. In every house it has another name, and every house believes it is theirs. The tag on its collar says it is one cat: the
// same repository in three folders is one project. Switch the houses off, and the cat is still there.
import { reserveHTML } from '../../engines/reserve.js';
import { person } from '../teams/people.js';
import { STILL, clamp, ease, timeline } from '../scene.js';
import { says, stage, wide } from './parts.js';

const HOUSES = [
  { x: -420, name: 'Laptop', path: '~/shop-new', call: 'Minka!', who: 'maya', c: '#d98a6a', roof: '#8f4a3b' }, { x: 0, name: 'Devbox', path: '~/code/web', call: 'Tiger!', who: 'ben', c: '#6f9cb5', roof: '#3e5e74' }, { x: 420, name: 'Server', path: '/srv/rye', call: 'Mister Fluff!', who: 'priya', c: '#d9b45f', roof: '#8a6a2c' },
];
const house = (h, i) => `<g transform="translate(${h.x} 0)"><g class="kt__h" data-i="${i}"><path d="M56 70h34v70H56z" fill="${h.roof}"/><path d="M-160 176L0 62l160 114z" fill="${h.roof}"/><rect x="-136" y="172" width="272" height="212" fill="${h.c}"/><rect class="kt-win" x="-112" y="206" width="72" height="68" rx="3"/><path d="M-76 206v68M-112 240h72" stroke="#fffaf0" stroke-width="5"/><rect x="-116" y="202" width="80" height="76" rx="4" fill="none" stroke="#fffaf0" stroke-width="7"/><path d="M-120 282h88v12h-88z" fill="#7b5230"/><g fill="#d8574b"><circle cx="-106" cy="280" r="8"/><circle cx="-88" cy="276" r="9"/><circle cx="-68" cy="280" r="8"/><circle cx="-48" cy="277" r="9"/></g>
  <rect x="16" y="214" width="92" height="170" rx="4" fill="#fffaf0"/><rect class="kt-win" x="24" y="222" width="76" height="162"/><g class="kt-man"><svg x="18" y="250" width="88" height="134" viewBox="0 0 120 183">${person(h.who, { full: true, arm: 'up' }).replace(/^<svg[^>]*>|<\/svg>$/g, '')}</svg></g><path d="M4 384h116v12H4z" fill="#cfc4b2"/><path d="M-44 398h56l-8 18h-40z" fill="#d8574b"/><path d="M-38 398q22-14 44 0z" fill="#8a5a34"/></g></g>`;
const TREES = [-660, -212, 212, 660, -900, 900].map((x) => `<ellipse cx="${x}" cy="348" rx="${Math.abs(x) > 600 ? 86 : 50}" ry="${Math.abs(x) > 600 ? 92 : 52}" fill="var(--hedge)"/>`).join('');
/** The cat from the side, walking to the right; `fat` in the drawing is a transform on its belly. */
const CAT = `<svg viewBox="-90 -110 180 120" aria-hidden="true"><g class="kt-l" style="transform-origin:-44px -34px"><path d="M-44-34V0" stroke="#c9722c" stroke-width="13" stroke-linecap="round"/></g><g class="kt-l" style="transform-origin:32px -34px"><path d="M32-34V0" stroke="#c9722c" stroke-width="13" stroke-linecap="round"/></g><g class="kt-l" style="transform-origin:-26px -34px"><path d="M-26-34V0" stroke="#e0893d" stroke-width="13" stroke-linecap="round"/></g><g class="kt-l" style="transform-origin:48px -34px"><path d="M48-34V0" stroke="#e0893d" stroke-width="13" stroke-linecap="round"/></g>
  <path class="kt-tail" d="M-54-54q-34-4-30-46" fill="none" stroke="#e0893d" stroke-width="12" stroke-linecap="round"/><g class="kt-belly" style="transform-origin:0 -48px"><ellipse cx="0" cy="-48" rx="58" ry="27" fill="#e0893d"/><path d="M-26-72l5 18M-6-75l4 20M14-74l3 19" stroke="#b5662a" stroke-width="7" stroke-linecap="round"/><path d="M-34-26q34 12 68-2" stroke="#fbe3c4" stroke-width="7" fill="none" stroke-linecap="round"/></g>
  <circle cx="62" cy="-74" r="26" fill="#e0893d"/><path d="M42-88l-2-26 22 12zM64-102l20-10 2 26z" fill="#e0893d"/><path d="M52-79v6M72-79v6" stroke="#2b1a10" stroke-width="5" stroke-linecap="round"/><path d="M57-66q5 5 10 0" fill="none" stroke="#2b1a10" stroke-width="2.6" stroke-linecap="round"/><path d="M38-58q14 14 32 12" fill="none" stroke="#2f66a8" stroke-width="8" stroke-linecap="round"/><circle cx="56" cy="-40" r="8.5" fill="#ffd65a" stroke="#b98a1c" stroke-width="2.500"/></svg>`.replace('2.500', '2.5');

const THREE = '<b>Three folders, three names.</b> And it is the same one.', ONE = '<b>The address on the tag says so.</b> The same repository is one project, wherever it lies.', NONE = '<b>All three are asleep, and it’s still there.</b> Conversations, results and memory open. Only the files wait.', SOME = '<b>One is asleep.</b> Its files wait until it’s back. The others go on.';
export const html = `<div class="kt" data-tag>${stage('kt__s', `${wide('', 500, `<rect x="-1300" width="2600" height="400" fill="var(--sky)"/><path d="M-1300 250q300-110 620-40t680-50 700 40 600-20v240h-2600z" fill="var(--hill)"/><rect x="-1300" y="372" width="2600" height="130" fill="var(--grass)"/><rect x="-1300" y="396" width="2600" height="110" fill="var(--path)"/>${TREES}${HOUSES.map(house).join('')}`)}
  ${HOUSES.map((h) => `<p class="kt__n" style="--x:${h.x}px">${h.name}<small>${h.path}</small></p>`).join('')}<div class="kt__cat">${CAT}</div><p class="kt__tag" data-on>rye/shop</p>
  ${HOUSES.map((h, i) => says(h.call, h.x + 78, 236, { side: i === 2 ? 'l' : 'r', cls: 'kt__c' })).join('')}`)}
  <div class="pj-f"><div class="pj-k" role="group" aria-label="Computers that are on">${HOUSES.map((h) => `<button type="button" aria-pressed="true">${h.name}</button>`).join('')}</div><p class="ed-reserve"><span aria-live="polite">${ONE}</span>${reserveHTML([THREE, ONE, NONE, SOME])}</p></div></div>`;

const LEG = 1.35, STAY = 0.55, STEP = LEG + STAY;
export function mount(host) {
  const el = host.querySelector('.kt'), pan = el.querySelector('.pj-w'), cat = el.querySelector('.kt__cat'), art = cat.firstElementChild, legs = [...art.querySelectorAll('.kt-l')], tail = art.querySelector('.kt-tail'), belly = art.querySelector('.kt-belly'), tag = el.querySelector('.kt__tag'), houses = [...el.querySelectorAll('.kt__h')], calls = [...el.querySelectorAll('.kt__c')], buttons = [...el.querySelectorAll('.pj-k button')], line = el.querySelector('.pj-f p span');
  const awake = [true, true, true]; let x = 0, last = '', view = 0; tail.style.transformOrigin = '-54px -54px';
  const tell = (s) => { if (s !== last) { last = s; line.innerHTML = s; } };
  const scene = timeline({ el, len: STEP * 6, frame(t, dt) {
    // Left, middle, right, and back again: a dinner at every door.
    const n = STILL ? 1 : Math.floor(t / STEP) + 1, a = t % STEP, stops = [-1, 0, 1, 1, 0, -1], from = stops[(n + 5) % 6], to = stops[n % 6], k = STILL ? 1 : ease(a / LEG), here = STILL ? 0 : (from + (to - from) * k) * 420 - 74, moving = !STILL && a < LEG && from !== to; x = here;
    const off = awake.filter((v) => !v).length, fat = STILL ? 1.15 : 1 + 0.12 * (n % 3) + (!STILL && a > LEG ? Math.sin(((a - LEG) / STAY) * Math.PI) * 0.1 : 0), back = to < from ? -1 : 1, s = Math.sin(t * 11);
    cat.style.transform = `translate(${x.toFixed(1)}px, ${(moving ? -Math.abs(s) * 5 : 0).toFixed(1)}px)`; art.style.transform = `scaleX(${back})`; legs.forEach((l, i) => { l.style.transform = moving ? `rotate(${(s * (i % 2 ? 24 : -24) * (i > 1 ? -1 : 1)).toFixed(1)}deg)` : ''; }); tail.style.transform = STILL ? '' : `rotate(${(Math.sin(t * 3) * 12).toFixed(1)}deg)`; belly.style.transform = `scale(${(0.94 + fat * 0.06).toFixed(3)}, ${fat.toFixed(3)})`;
    // At first all three call at once, each by another name; then only the house it walks to.
    const seen = STILL || off || t > 3.1; calls.forEach((c, i) => c.toggleAttribute('data-on', awake[i] && (STILL || (seen ? to === i - 1 && a > 0.18 : t > 0.12 + i * 0.42))));
    tag.toggleAttribute('data-on', Boolean(seen)); tag.style.transform = `translateX(${(x - 6).toFixed(1)}px)`; tell(off === 3 ? NONE : off ? SOME : seen ? ONE : THREE);
    const phone = innerWidth < 820, half = innerWidth / 2 / (phone ? 0.7 : 1), far = clamp(610 - half, 0, 610), want = clamp(-x - 74, -far, far); view = STILL ? want : view + (want - view) * Math.min(1, dt * 6); pan.style.marginLeft = `${(view * (phone ? 0.7 : 1)).toFixed(1)}px`;
  } });
  const flip = (i) => { awake[i] = !awake[i]; houses[i].toggleAttribute('data-off', !awake[i]); buttons[i].setAttribute('aria-pressed', String(awake[i])); if (STILL) scene.redraw(); };
  buttons.forEach((b, i) => { b.onclick = () => flip(i); }); houses.forEach((h, i) => { h.onclick = () => flip(i); });
}
