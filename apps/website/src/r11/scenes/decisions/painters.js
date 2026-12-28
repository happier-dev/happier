// A street, and an agent that didn't wait. It asked which colour, took the one it suggested, and painted on: six houses by the time you come.
// Keep it, and the ladder goes to the next street. Choose the other one, and these six are painted again, no more.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, press, set, timeline } from '../scene.js';
import { keys, robot } from './parts.js';

const SAY = { ahead: 'QA 3 went ahead at 08:20 with the cart’s currency. Six checks rest on it.', keep: 'Kept. Nothing runs again.', change: 'Changed. The six affected checks run again, and nothing else.' };
const N = 6, OTHER = ['#c9b79a', '#a9b8a0', '#d4a9a0', '#b7aecb'];
const roofs = [(w) => `<path d="M-8 70L${w / 2} 14 ${w + 8} 70z" fill="var(--roof)"/>`, (w) => `<path d="M-6 70V52h22V38h${w - 32}v14h22v18z" fill="var(--roof)"/>`, (w) => `<path d="M-6 70q${w / 2 + 6}-76 ${w + 12} 0z" fill="var(--roof)"/>`];
/** A facade, 150 wide and 300 tall; what is painted comes down from the roof. */
const house = (i, fill = '') => `<svg viewBox="-12 0 174 312" aria-hidden="true">${roofs[i % 3](150)}<rect y="68" width="150" height="240" fill="var(--bare)"/>${fill ? `<rect y="68" width="150" height="240" fill="${fill}"/>` : '<rect class="pt-1" y="68" width="150" height="240"/><rect class="pt-2" y="68" width="150" height="240"/>'}
  <rect y="68" width="150" height="7" fill="#000" opacity=".12"/>${[0, 1].map((r) => [0, 1].map((c) => `<g transform="translate(${20 + c * 66} ${94 + r * 74})"><rect x="-5" y="-5" width="54" height="60" fill="#fff"/><rect width="44" height="50" fill="var(--glass)"/><path d="M22 0v50M0 25h44" stroke="#fff" stroke-width="4"/>${(i + r + c) % 3 === 0 ? '<path d="M-8 50h60v10H-8z" fill="#8a5a3f"/><path d="M-4 50q8-16 16 0 8-18 16 0 8-14 16 0 6-12 8 0z" fill="#4a9d6b"/>' : ''}</g>`).join('')).join('')}<path d="M${i % 2 ? 26 : 84} 308v-62q0-6 6-6h28q6 0 6 6v62z" fill="var(--door)"/><circle cx="${i % 2 ? 58 : 116}" cy="278" r="3" fill="#f0c04c"/></svg>`;
const ROLLER = '<g><path d="M83 95L104 40" stroke="#8b94a6" stroke-width="4"/><path d="M88 34h34v13H88z" fill="var(--wet)"/></g>';
const LADDER = `<svg class="pt-lad" viewBox="0 0 60 300" aria-hidden="true"><path d="M8 300L18 0M52 300L42 0${Array.from({ length: 13 }, (_, i) => `M${9.5 + (12 - i) * 0.7} ${284 - i * 22}H${50.5 - (12 - i) * 0.7}`).join('')}" stroke="#c99a5b" stroke-width="5"/></svg>`;

export const html = `<div class="pt" data-s="keep"><div class="pt__s"><div class="pt__sky" aria-hidden="true">${[[-760, 40, 1], [-330, 14, 0.7], [240, 30, 0.9], [700, 10, 0.75]].map(([x, y, s]) => `<svg style="left:calc(50% + ${x}px);top:${y}px;width:${170 * s}px" viewBox="0 0 170 60"><path d="M10 58c-16-20 10-34 26-28 8-34 60-34 68-6 26-10 56 6 48 34z" fill="var(--cloud)"/></svg>`).join('')}</div>
    <ol class="pt__o pt__o--l" aria-hidden="true">${OTHER.map((c, i) => `<li>${house(i + 1, c)}</li>`).join('')}</ol><ol class="pt__h">${Array.from({ length: N }, (_, i) => `<li data-n="${i}">${house(i)}<b>${i + 1}</b></li>`).join('')}</ol><ol class="pt__o pt__o--r" aria-hidden="true">${OTHER.map((c, i) => `<li>${house(i + 2, OTHER[(i + 2) % 4])}</li>`).join('')}</ol>
    <i class="pt__g"></i><div class="pt__a" aria-hidden="true">${LADDER}<i>${robot('codex', { arm: ROLLER })}</i></div><div class="pt__b" aria-hidden="true"><i data-c="0"></i><i data-c="1"></i></div></div></div>
  <div class="pt-k"><p class="pt-q">Which currency should gift card balances show in?</p>${keys('Your answer', ['Keep it: the cart’s', 'Change it: the card’s own'], -1)}<p class="dc-t ed-reserve"><span aria-live="polite">${SAY.ahead}</span>${reserveHTML(Object.values(SAY))}</p></div>`;

/** Houses a second while it works ahead, and while it paints again. */
const PACE = 1.35, AGAIN = 2.3;
export function mount(host) {
  const el = host.querySelector('.pt'), $ = (s) => el.querySelector(s), houses = [...el.querySelectorAll('.pt__h li')].map((n) => ({ n, a: n.querySelector('.pt-1'), b: n.querySelector('.pt-2') })), man = $('.pt__a'), street = $('.pt__h'), bot = man.querySelector('i'), buttons = [...host.querySelectorAll('.pt-k button')], told = host.querySelector('.pt-k .dc-t span');
  let first = STILL ? N : 2.4, second = 0, state = 'ahead', since = 0, held = false, x = 0;
  const go = (s) => { state = s; since = 0; el.dataset.s = s; set(told, SAY[s]); press(buttons, s === 'ahead' ? -1 : s === 'keep' ? 0 : 1); if (s === 'keep') second = 0; if (STILL) second = s === 'change' ? N : 0; };
  const fill = (r, v) => { r.style.transform = `scaleY(${clamp(v).toFixed(3)})`; };
  const scene = timeline({ el, frame(t, dt) {
    since += dt; if (!STILL) {
      if (state === 'ahead' || state === 'keep') first = Math.min(N, first + dt * PACE); if (state === 'change') { first = N; second = Math.min(N, second + dt * AGAIN); }
      if (!held && state === 'ahead' && first >= N && since > 3.4) go('change'); else if (!held && state === 'change' && second >= N && since > 5.4) { first = 0; second = 0; go('ahead'); }
    }
    houses.forEach((h, i) => { fill(h.a, first - i); fill(h.b, second - i); });
    const now = state === 'change' ? second : first, i = Math.min(N - 1, Math.floor(now)), v = clamp(now - i), works = now < N && !STILL, slot = houses[i].n, goal = slot.offsetLeft + slot.offsetWidth * 0.5 + street.offsetLeft; x = x && !STILL ? x + (goal - x) * clamp(dt * 11) : goal;
    man.style.transform = `translateX(${x.toFixed(1)}px)`; bot.style.transform = `translate(${(works ? Math.sin(t * 13) * 13 : 0).toFixed(1)}px, ${(works ? 40 + v * 150 : 190).toFixed(1)}px)`; el.toggleAttribute('data-works', works);
  } });
  el.dataset.s = 'ahead'; buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i ? 'change' : 'keep'); scene.redraw(); }; });
}
