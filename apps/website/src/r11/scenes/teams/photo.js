// The Team as one group photo that is always right. Somebody joins the company and stands in it; somebody leaves and the others close
// the gap. When the directory cannot be reached the picture simply stays as it is.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, timeline } from '../scene.js';
import { PEOPLE, person, somebody } from './people.js';

const FACES = [...Object.keys(PEOPLE), 1, 3, 4, 6, 8, 10, 11, 13, 16, 17, 19, 22, 23, 26, 27].map((id) => (typeof id === 'string' ? id : somebody(id)));
const symbols = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">${FACES.map((f, i) => person(f).replace('<svg class="pp"', `<symbol id="ph${i}"`).replace(/<\/svg>$/, '</symbol>')).join('')}</svg>`;
const BACK = [9, 12, 18, 16, 8, 0, 14, 6, 21, 3, 4, 10, 15], FRONT = [13, 7, 19, 2, 17, 1, 20, 5, 11, 22, 8, 14];
const one = (n) => `<li><svg viewBox="0 0 120 132" aria-hidden="true"><use href="#ph${n}"/></svg></li>`;
const ALL = BACK.length + FRONT.length;
const NEWS = [
  { name: 'Somebody joins', say: '<b>The directory has one name more.</b> They join the Team by themselves, in the right Groups.' },
  { name: 'Somebody leaves', say: '<b>One name is gone from the directory.</b> Their access ends, and what they made stays.' },
  { name: 'The directory is down', say: '<b>Nobody can reach the directory.</b> The picture stays as it is. An outage removes nobody.' },
];

export const html = `<div class="ph">${symbols}<div class="ph__p"><ul class="ph__b">${BACK.map(one).join('')}</ul><i class="ph__w"></i><ul class="ph__a">${FRONT.map(one).join('')}</ul><i class="ph__f"></i></div>
  <p class="ph__c">Northstar Studio, <b>${ALL}</b> people</p>
  <div class="ph__k" role="group" aria-label="What happens in the directory">${NEWS.map((n, i) => `<button type="button" aria-pressed="${!i}">${n.name}</button>`).join('')}</div><p class="ph__s ed-reserve"><span aria-live="polite">${NEWS[0].say}</span>${reserveHTML(NEWS.map((n) => n.say))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.ph'), rows = [...el.querySelectorAll('ul')], keys = [...el.querySelectorAll('button')], say = el.querySelector('.ph__s span'), sum = el.querySelector('.ph__c b'), flash = el.querySelector('.ph__f'); let next = 0.3, now = 0, step = 0, n = 0, count = ALL, side = 0;
  const go = (i) => {
    press(keys, i); say.innerHTML = NEWS[i].say; el.toggleAttribute('data-down', i === 2); if (!STILL && i < 2) flash.animate([{ opacity: 0.9 }, { opacity: 0 }], { duration: 520, easing: 'ease-out' });
    const row = rows[side % 2], live = [...row.children].filter((li) => !li.hasAttribute('data-gone')), mid = Math.floor(live.length / 2);
    if (i === 0 && count < ALL + 4) { const spot = document.createElement('ul'); spot.innerHTML = one([6, 7, 5, 3, 1][n % 5]); const li = spot.firstElementChild; li.className = 'is-new'; row.insertBefore(li, live[mid + (n % 2 ? 1 : -1)]); n += 1; side += 1; count += 1; }
    if (i === 1 && count > ALL - 4) { const li = live[mid + (n % 2 ? 2 : -2)]; li.setAttribute('data-gone', ''); setTimeout(() => li.remove(), STILL ? 0 : 900); side += 1; count -= 1; }
    // The front row stands in the gaps of the back row.
    const n0 = rows.map((r) => [...r.children].filter((li) => !li.hasAttribute('data-gone')).length); el.toggleAttribute('data-even', (n0[0] - n0[1]) % 2 === 0); sum.textContent = String(count);
  };
  keys.forEach((k, i) => { k.onclick = () => { next = now + 9; go(i); }; });
  timeline({ el, frame(t) { now = t; if (STILL || t < next) return; next = t + 5; go([1, 0, 2, 0, 1][step % 5]); step += 1; } });
}
