// A small app an agent made, and it works: say how many people come, and it says how many pizzas. The guests stand on both sides of its
// window, from one edge of the screen to the other, each with a slice. What the app says is worked out here: three slices for everybody.
import { STILL, clamp, ease, hash, lerp, set, timeline } from '../scene.js';
import { person, somebody } from '../teams/people.js';
import { pizza } from './things.js';
import { viewer } from './viewer.js';

const MOST = 64, FIRST = 24, SLICES = 3, STOPS = [24, 8, 52, 16, 64, 36], STAY = 1.7, MOVE = 0.9;
const pizzas = (guests) => Math.ceil((guests * SLICES) / 8), most = pizzas(MOST);
const SLICE = '<path d="M92 26q17-9 34 0l-17 38z" fill="#f7cf62"/><path d="M92 26q17-9 34 0l-2 5q-15-7-30 0z" fill="#d9923f"/><circle cx="106" cy="36" r="4" fill="#c8402f"/><circle cx="113" cy="45" r="3.4" fill="#c8402f"/>';
/** Guest number i stands left and right in turn, three deep; the higher the number, the further out. */
const guest = (i) => { const k = Math.floor(i / 2), deep = k % 3; return `<li${i < FIRST ? ' data-in' : ''}${i % 2 ? ' data-r' : ''} style="--c:${Math.floor(k / 3)};--d:${deep};--i:${i % 5}">${person(somebody(Math.floor(hash(i, 5) * 840)), { full: true, arm: 'up', hold: SLICE })}</li>`; };
const says = (n) => `${n} guests, three slices each`;

export const html = `<div class="pz"><ul aria-hidden="true">${Array.from({ length: MOST }, (_, i) => guest(i)).join('')}</ul>
  ${viewer({ g: 'globe', title: 'Pizza for everyone', facts: 'App · Saved by agent session · Version 2', body: `<div class="pz__a"><p class="pz__n"><b>${pizzas(FIRST)}</b><span>pizzas</span></p><div class="pz__p" aria-hidden="true" data-size="m">${Array.from({ length: most }, (_, i) => `<svg viewBox="0 0 100 100"${i < pizzas(FIRST) ? ' data-in' : ''}>${pizza(i % 3 === 1)}</svg>`).join('')}</div>
    <label><span>${says(FIRST)}</span><input type="range" min="2" max="${MOST}" value="${FIRST}" aria-label="How many guests"></label></div>` })}</div>`;

export function mount(host) {
  const el = host.querySelector('.pz'), guests = [...el.querySelectorAll('li')], range = el.querySelector('input'), label = el.querySelector('label span'), count = el.querySelector('.pz__n b'), box = el.querySelector('.pz__p'), pies = [...box.children];
  let shown = 0, held = false;
  const show = (n) => {
    if (n === shown) return; shown = n; const many = pizzas(n);
    guests.forEach((g, i) => g.toggleAttribute('data-in', i < n)); pies.forEach((p, i) => p.toggleAttribute('data-in', i < many));
    box.dataset.size = many <= 4 ? 'l' : many <= 12 ? 'm' : 's'; set(count, String(many)); set(label, says(n)); range.style.setProperty('--at', `${((n - 2) / (MOST - 2)) * 100}%`);
  };
  range.oninput = () => { held = true; show(+range.value); };
  show(FIRST);
  timeline({ el, frame(t) {
    if (STILL || held) return;
    const at = (t + MOVE - 0.9) / (STAY + MOVE), i = Math.floor(at), k = ease(clamp(((at - i) * (STAY + MOVE)) / MOVE)), n = Math.round(lerp(STOPS[(i + STOPS.length - 1) % STOPS.length], STOPS[i % STOPS.length], k));
    if (+range.value !== n) range.value = n; show(n);
  } });
}
