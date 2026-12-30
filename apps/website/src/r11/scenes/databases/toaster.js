// Seven orders as seven slices in one long toaster. Lose some and they go down; restore them and the six lights on the front come on one by
// one, until they jump back up. The small toaster beside it is for drills: it pops up a copy, and the big one never notices.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, timeline } from '../scene.js';
import { ORDERS, money, nameOf } from './shop.js';

const ROWS = ORDERS.slice(0, 7), LOST = [1, 3, 4], STEP = 0.8;
const STEPS = ['A safety copy of what is there', 'Writers stop', 'Restored beside it', 'Integrity checked', 'Swapped in', 'Healthy again'];
const SAYS = {
  calm: '<b>Every row has its double.</b> Copied last night, encrypted, and read back to be sure.',
  lost: `<b>${['', 'One', 'Two', 'Three'][LOST.length]} orders are gone.</b> They are still in last night’s copy.`,
  back: '<b>Coming back.</b> From the copy you picked, never from a guessed “latest”.',
  done: '<b>All here again.</b> What was there a moment ago is kept too, in the safety copy.',
  drill: '<b>A drill.</b> The copy opens in a place of its own, every row is read back, and the place is cleared.',
  passed: '<b>The drill passed.</b> Your shop never noticed. The next one runs on your schedule.',
};
const SLICE = '<svg viewBox="0 0 120 124" aria-hidden="true"><path d="M13 45C-2 36 3 9 29 7c17-2 45-2 62 0 26 2 31 29 16 38v71q0 8-8 8H21q-8 0-8-8z" fill="#a8642c"/><path d="M20 41C8 34 12 16 31 14c16-1 42-1 58 0 19 2 23 20 11 27v77H20z" fill="#f3d9a9"/><path d="M34 27h.1M86 33h.1M41 104h.1M80 99h.1M59 21h.1" stroke="#dfb878" stroke-width="6" stroke-linecap="round"/></svg>';
const BODY = '<i class="ts__h"></i><i class="ts__l"></i>';

export const html = `<div class="ts" data-s="calm"><div class="ts__t"><div class="ts__m"><ul>${ROWS.map((o, i) => `<li${LOST.includes(i) ? ' data-l' : ''} style="--i:${LOST.indexOf(i)}">${SLICE}<b>${nameOf(o)}</b><span>${money(o.total)}</span></li>`).join('')}</ul>
      <div class="ts__b">${BODY}<ol aria-label="How a restore runs">${STEPS.map((s) => `<li data-on>${s}</li>`).join('')}</ol></div></div>
    <div class="ts__d"><ul><li>${SLICE}<b>Copy</b><span>03:00</span></li></ul><div class="ts__b">${BODY}<p>Drills</p></div></div></div>
  <div class="ts__k"><button type="button" class="ts__go">Delete three by mistake</button><button type="button">Run a drill</button></div>
  <p class="ts__s ed-reserve"><span aria-live="polite">${SAYS.calm}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ts'), says = el.querySelector('.ts__s > span'), [main, drill] = el.querySelectorAll('button'), lights = [...el.querySelectorAll('ol li')]; let state = 'calm', since = -2.5, /* three are lost soon after you arrive */ held = false, scene;
  const show = (next) => {
    state = el.dataset.s = next; since = scene ? scene.t : 0; says.innerHTML = SAYS[next]; main.textContent = next === 'lost' ? 'Bring them back' : 'Delete three by mistake'; main.disabled = next === 'back' || next === 'drill'; drill.disabled = main.disabled || next === 'lost';
    if (next !== 'back') lights.forEach((l) => l.toggleAttribute('data-on', next !== 'lost'));
    if (STILL && next === 'back') show('done'); if (STILL && next === 'drill') show('passed');
  };
  scene = timeline({ el, still: 0, frame(t) {
    if (STILL) return; const u = t - since;
    if (state === 'calm' && u > 3 && !held) show('lost'); else if (state === 'lost' && u > 2.2 && !held) show('back'); else if (state === 'done' && u > 5.5 && !held) show('drill'); else if (state === 'passed' && u > 5 && !held) show('calm');
    else if (state === 'back') { lights.forEach((l, i) => l.toggleAttribute('data-on', u > (i + 1) * STEP)); if (u > STEP * 6 + 0.25) show('done'); } else if (state === 'drill' && u > 3.6) show('passed');
  } });
  main.onclick = () => { held = true; show(state === 'lost' ? 'back' : 'lost'); }; drill.onclick = () => { held = true; show('drill'); };
}
