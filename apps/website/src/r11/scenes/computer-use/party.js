// The old birthday game: pin it on with a blindfold. Mouse pointers stick in the wall everywhere but where they belong. Then the
// blindfold comes off, the ones that missed drop to the floor, and the next one goes straight onto the button it read.
import { reserveHTML } from '../../engines/reserve.js';
import { logo } from '../markup.js';
import { STILL, clamp, ease, hash, set, timeline } from '../scene.js';
import { arrow, spot, win } from './parts.js';

const MISSED = 46, BLIND = 4.6, SEES = 7.4;
const SAYS = { blind: 'Blindfolded: “Save order” must be somewhere around here.', reads: 'It looks at the window and reads: Name, Bread, Cancel, Save order.', hit: 'It clicks “Save order”, because that is what the button is called.' };
const FLAGS = ['#ffd166', '#5bb8a6', '#fff6e6', '#7c6fd0', '#ffd166', '#ff9bb0'];
const bunting = `<svg class="cup__flags" viewBox="0 0 2400 120" preserveAspectRatio="xMidYMin slice" aria-hidden="true"><path d="M0 6${Array.from({ length: 4 }, (_, i) => `Q${i * 600 + 300} 86 ${(i + 1) * 600} 6`).join('')}" fill="none" stroke="rgba(0,0,0,.35)" stroke-width="3"/>${Array.from({ length: 40 }, (_, i) => { const u = (i % 10 + 0.5) / 10, x = Math.floor(i / 10) * 600 + u * 600, y = 6 + 160 * u * (1 - u), a = Math.atan(160 * (1 - 2 * u) / 600) * 57; return `<path transform="translate(${x.toFixed(0)} ${y.toFixed(0)}) rotate(${a.toFixed(0)})" d="M-17 0h34L0 40z" fill="${FLAGS[i % 6]}"/>`; }).join('')}</svg>`;
const balloon = (hue, cls) => `<svg class="cup__bal ${cls}" viewBox="0 0 80 240" aria-hidden="true"><path d="M40 98q-12 40 4 70t-8 72" fill="none" stroke="rgba(0,0,0,.3)" stroke-width="2"/><path d="M40 2c22 0 36 17 36 40S56 92 40 92 4 65 4 42 18 2 40 2z" fill="${hue}"/><path d="M33 98l7-9 7 9z" fill="${hue}"/><path d="M20 26q5-11 15-13" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".55"/></svg>`;
/** The one who plays: an agent with a party hat. The arm turns at the shoulder, the blindfold slides up. */
const kid = `<svg class="cup__kid" viewBox="0 0 220 300" aria-hidden="true"><path d="M78 232v52M112 232v52" stroke="#2a2140" stroke-width="17" stroke-linecap="round"/><path d="M64 292h26M100 292h26" stroke="#fff6e6" stroke-width="13" stroke-linecap="round"/><path d="M54 168q41-24 82 0l8 76H46z" fill="#2f6f8f"/><path d="M60 178q-26 20-18 52" fill="none" stroke="#2f6f8f" stroke-width="17" stroke-linecap="round"/><circle cx="42" cy="234" r="10" fill="#e58a63"/><circle cx="95" cy="104" r="56" fill="#e58a63"/><path d="M66 58L88 2l34 50q-28-10-56 6z" fill="#ffd166"/><path d="M72 42l38-9M80 23l21-5" stroke="#d0483e" stroke-width="6"/><circle cx="88" cy="4" r="8" fill="#fff6e6"/><g class="cup__eyes" fill="#2a1712"><ellipse cx="94" cy="100" rx="6" ry="8"/><ellipse cx="128" cy="100" rx="6" ry="8"/></g><path class="cup__mouth" d="M98 126q12 10 24 0" fill="none" stroke="#2a1712" stroke-width="5" stroke-linecap="round"/><g class="cup__fold"><path d="M40 84q58-14 110 2v28q-54-14-110 0z" fill="#fff6e6"/><path d="M42 92l-34-12 8 22-14 12 38-4z" fill="#e6dac3"/></g><g class="cup__arm"><path d="M128 184L186 158" stroke="#2f6f8f" stroke-width="17" stroke-linecap="round"/><circle cx="194" cy="154" r="11" fill="#e58a63"/></g></svg>`;

export const html = `<div class="cup" data-sees data-hit><div class="cup__wall" aria-hidden="true">${bunting}${balloon('#5bb8a6', 'is-a')}${balloon('#ffd166', 'is-b')}${balloon('#7c6fd0', 'is-c')}
    <div class="cup__w cu-scr" data-os="mac"><i class="cup__tape"></i><i class="cup__tape"></i>${win()}<ul class="cup__reads"><li data-for="name">Name</li><li data-for="bread">Bread</li><li data-for="cancel">Cancel</li><li data-for="save">Save order</li></ul></div>
    <div class="cup__pins">${Array.from({ length: MISSED }, (_, i) => { let x = 2 + hash(i, 1) * 96; const y = 15 + hash(i, 2) * 62; if (i % 5 && Math.abs(x - 50) < 19) x = x < 50 ? x - 21 : x + 21; return `<i style="--x:${x.toFixed(1)}%;--y:${y.toFixed(1)}%;--r:${(hash(i, 3) * 150 - 75).toFixed(0)}deg;--d:${(hash(i, 4) * 0.45).toFixed(2)}s;--f:${(hash(i, 5) * 9).toFixed(1)}%">${arrow}</i>`; }).join('')}</div>
    <div class="cup__me">${kid}<i class="cup__logo">${logo('claude')}</i></div><i class="cup__shot">${arrow}</i><i class="cup__floor"></i></div>
  <p class="cup__say ed-reserve"><span aria-live="polite">${SAYS.hit}</span>${reserveHTML(Object.values(SAYS))}</p>
  <div class="cu-keys"><button type="button">Put the blindfold on</button></div></div>`;

export function mount(host) {
  const el = host.querySelector('.cup'), wall = el.querySelector('.cup__wall'), scr = el.querySelector('.cup__w'), pins = [...el.querySelectorAll('.cup__pins i')], shot = el.querySelector('.cup__shot'), arm = el.querySelector('.cup__arm'), say = el.querySelector('.cup__say span'), button = el.querySelector('.cu-keys button'), kidEl = el.querySelector('.cup__kid');
  let ends = null;
  /** The rings with the names it read lie exactly on the parts of the window. */
  const measure = () => {
    for (const li of el.querySelectorAll('.cup__reads li')) { const n = scr.querySelector(`[data-t="${li.dataset.for}"]`) ?? scr.querySelector('.cu-form em'), [x, y] = spot(n, scr, 0, 0); li.style.cssText = `left:${x - 4}px;top:${y - 4}px;width:${n.offsetWidth + 8}px;height:${n.offsetHeight + 8}px`; }
    const save = spot(scr.querySelector('[data-t="save"]'), wall, 0.6, 0.6), box = wall.getBoundingClientRect(), k = kidEl.getBoundingClientRect(); ends = [[k.left - box.left + k.width * 0.9, k.top - box.top + k.height * 0.5], save];
  };
  const api = timeline({
    el, len: 13.4, still: 12,
    frame(t) {
      if (!ends) measure();
      const sees = t >= BLIND, hit = t > SEES + 0.45;
      el.toggleAttribute('data-sees', sees); el.toggleAttribute('data-hit', hit);
      set(say, !sees ? SAYS.blind : t < SEES ? SAYS.reads : SAYS.hit); set(button, sees ? 'Put the blindfold on' : 'Take the blindfold off');
      // Two thirds stick already; the others arrive one after the other, and the arm goes along.
      const thrown = 26 + Math.max(0, t - 0.3) * 5.2; pins.forEach((p, i) => p.toggleAttribute('data-in', i < thrown));
      arm.style.transform = `rotate(${(sees ? (t < SEES ? 0 : -14 * Math.sin(clamp((t - SEES) / 0.4) * Math.PI)) : -30 + 52 * Math.abs(Math.sin(t * 5.2 * 1.57))).toFixed(1)}deg)`;
      const k = ease((t - SEES) / 0.45); shot.style.opacity = t > BLIND + 0.9 ? 1 : 0;
      shot.style.transform = `translate(${(ends[0][0] + (ends[1][0] - ends[0][0]) * k).toFixed(1)}px,${(ends[0][1] + (ends[1][1] - ends[0][1]) * k - Math.sin(k * Math.PI) * 60).toFixed(1)}px)`;
    },
  });
  button.onclick = () => { api.t = api.t >= BLIND ? 0 : BLIND; if (STILL) api.t = el.hasAttribute('data-sees') ? 4 : 12; api.redraw(); };
  const again = () => { ends = null; api.redraw(); };
  addEventListener('resize', again); document.fonts?.ready.then(again);
  return api;
}
