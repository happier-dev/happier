// One long table, from edge to edge. Your people and your agents sit at it, what you share is handed round, and everybody's own key
// stays beside their own plate. Pull up a chair and there is one more.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, ease, hash, lerp, timeline } from '../scene.js';
import { agent, person, somebody } from './people.js';

const SEATS = [9, 'a:codex', 2, 'sam', 'a:antigravity', 'priya', 'jules', 'a:claude', 'maya', 'ben', 'a:codex', 'ana', 4, 'a:claude', 12, 'a:antigravity', 7];
const LATER = ['jonas', 'a:claude', 'alex', 15, 'a:codex', 18, 21];
const draw = (who) => (typeof who === 'string' && who.startsWith('a:') ? agent(who.slice(2)) : person(typeof who === 'number' ? somebody(who) : who));
const key = (hue) => `<svg class="tb__key" viewBox="0 0 40 18" aria-hidden="true"><circle cx="9" cy="9" r="6" fill="none" stroke="${hue}" stroke-width="4"/><path d="M15 9h21M29 9v6M35 9v5" stroke="${hue}" stroke-width="4" fill="none" stroke-linecap="round"/></svg>`;
const seat = (who, i) => `<li${typeof who === 'string' && who.startsWith('a:') ? ' data-agent' : ''} style="--n:${i}">${draw(who)}</li>`;
/** The keys lie in a row of their own, on the table: one for each person, none for an agent. */
const spare = (who, i) => `<li>${typeof who === 'string' && who.startsWith('a:') ? '' : key(['#c98a1b', '#7d8894', '#b9643a'][i % 3])}</li>`;

/** What goes round: its picture, its name, and who may do what with it. `from` and `to` are seats counted from the middle. */
const FOOD = {
  session: '<rect x="22" y="8" width="56" height="38" rx="5" fill="#23262e"/><rect x="26" y="12" width="48" height="30" rx="2" fill="#11131a"/><path d="M31 20h22M31 27h32M31 34h16" stroke="#e58a63" stroke-width="3.4" stroke-linecap="round"/><path d="M14 48h72l-5 7H19z" fill="#3a3f4b"/>',
  machine: '<rect x="32" y="2" width="36" height="53" rx="6" fill="#5d6675"/><rect x="38" y="9" width="24" height="5" rx="2" fill="#2b303a"/><rect x="38" y="18" width="24" height="5" rx="2" fill="#2b303a"/><circle cx="42" cy="44" r="3.4" fill="#58d68d"/><circle cx="53" cy="44" r="3.4" fill="#f0b64a"/>',
  recipe: '<path d="M20 10c12-6 24-3 30 3 6-6 18-9 30-3v40c-12-5-24-3-30 3-6-6-18-8-30-3z" fill="#fbf4e4"/><path d="M50 13v39" stroke="#d8c9a6" stroke-width="2"/><path d="M27 20h15M27 28h15M27 36h11M58 20h15M58 28h15M58 36h11" stroke="#b9905a" stroke-width="3" stroke-linecap="round"/>',
  board: '<rect x="20" y="4" width="60" height="44" rx="5" fill="#fbf7ee"/><path d="M31 39V27M43 39V15M55 39V22M67 39V11" stroke="#4a7fd6" stroke-width="7" stroke-linecap="round"/><path d="M36 48l-6 8M64 48l6 8" stroke="#a8683c" stroke-width="4" stroke-linecap="round"/>',
};
const DISHES = [
  { art: 'session', name: 'Fix checkout retries', may: 'Can steer', stops: [0.55, -1.45, 1.55, -0.45] }, { art: 'machine', name: 'build-box-01', may: 'Can use', stops: [4.55, 3.55, 5.55, 4.55] }, { art: 'recipe', name: 'Prepare a release', may: 'Can use', stops: [-3.45, -4.45, -3.45, -5.45] },
  { art: 'board', name: 'Release health', may: 'Can read', stops: [7.55, 8.55, 7.55, 9.55] }, { art: 'session', name: 'Ship rc.2', may: 'Can view', stops: [-7.45, -8.45, -7.45, -9.45] },
];
const dish = (d) => `<div class="tb__d"><svg viewBox="0 0 100 68" aria-hidden="true"><ellipse cx="50" cy="59" rx="48" ry="8" fill="#000" opacity=".16"/><ellipse cx="50" cy="55" rx="48" ry="8.5" fill="#fff"/><ellipse cx="50" cy="54" rx="36" ry="5.5" fill="#e4e0d8"/>${FOOD[d.art]}</svg><p><b>${d.name}</b><span>${d.may}</span></p></div>`.replaceAll('.500', '.5');
const ASK = 'Pull up a chair', FULL = 'Everybody has a seat';

export const html = `<div class="tb"><ol aria-hidden="true">${SEATS.map(seat).join('')}</ol><div class="tb__t"><div class="tb__c"></div><ol class="tb__keys" aria-hidden="true">${SEATS.map(spare).join('')}</ol>${DISHES.map(dish).join('')}</div><button type="button" class="tb__b"><span class="ed-reserve"><span>${ASK}</span>${reserveHTML([ASK, FULL])}</span></button></div>`;

export function mount(host) {
  const el = host.querySelector('.tb'), row = el.querySelector('ol'), keys = el.querySelector('.tb__keys'), dishes = [...el.querySelectorAll('.tb__d')], add = el.querySelector('button'), label = add.querySelector('.ed-reserve > span'); let more = 0, seatW = 0, look = -1;
  const measure = () => { seatW = row.firstElementChild.offsetWidth; };
  add.onclick = () => {
    if (more >= LATER.length) return;
    const who = LATER[more], i = SEATS.length + more; more += 1;
    // Beside the middle, on the left and on the right in turn, where everybody sees it.
    const at = Math.floor(row.children.length / 2) + (more % 2 ? 1 : 0);
    for (const [list, inner] of [[row, seat(who, i)], [keys, spare(who, i)]]) { const spot = document.createElement('div'); spot.innerHTML = inner; spot.firstElementChild.className = 'is-new'; list.insertBefore(spot.firstElementChild, list.children[at]); }
    if (more >= LATER.length) { label.textContent = FULL; add.disabled = true; }
  };
  timeline({ el, len: 400, still: 1, frame(t) {
    if (!seatW || STILL) measure();
    const xs = dishes.map((node, i) => {
      const { stops } = DISHES[i], at = t / 4.6 + i * 0.37, n = Math.floor(at), k = ease((at - n - 0.62) / 0.38), x = lerp(stops[n % stops.length], stops[(n + 1) % stops.length], k) * seatW;
      node.style.transform = `translateX(${x.toFixed(1)}px)`; return x;
    });
    // Everybody looks at the nearest dish.
    const beat = Math.floor(t * 4); if (beat === look) return; look = beat;
    const mid = (row.children.length - 1) / 2;
    [...row.children].forEach((li, i) => { const x = (i - mid) * seatW, near = xs.reduce((a, b) => (Math.abs(b - x) < Math.abs(a - x) ? b : a)); li.style.setProperty('--look', `${Math.max(-2.6, Math.min(2.6, (near - x) / 60)).toFixed(1)}px`); li.style.setProperty('--bob', `${(Math.sin(t * 0.9 + hash(i) * 9) * 1.5).toFixed(1)}px`); });
  } });
  addEventListener('resize', () => setTimeout(measure, 160));
}
