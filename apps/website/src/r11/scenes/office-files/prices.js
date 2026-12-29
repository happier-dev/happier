// The app itself, for once without a story: "Put all of these up by 4%". Forty prices change in the open file. You go from one to the next, or
// keep them all at once, and one Undo takes back all forty.
import { icon, mark } from '../../engines/aui.js';
import { STILL, clamp, set, timeline } from '../scene.js';
import { tile } from './parts.js';

const LIST = [['Croissant', 2.2], ['Rye loaf', 6.4], ['Cinnamon knot', 3.1], ['Apple cake', 4.8], ['Baguette', 2.9], ['Seed roll', 1.2], ['Cheese straw', 2.6], ['Plum tart', 5.2]], ALL = 40;
const eur = (v) => `€${v.toFixed(2)}`, up = (v) => Math.round(v * 104) / 100, bar = (i) => `${LIST[i][0]} <s>${eur(LIST[i][1])}</s> ${eur(up(LIST[i][1]))}`;
export const html = `<div class="mc" data-s="open"><div class="mc__w"><p class="mc__b"><i></i><i></i><i></i></p><div class="mc__c"><p class="mc__h">${mark('claude', 19)}<span><b>Prices for spring</b><small>Bakery laptop</small></span></p><div class="mc__m"><div class="mc__you"><p>${tile('x')}Prices, C2 to C41</p><span>Put all of these up by 4%.</span></div><p class="mc__say">Done. 40 prices changed. The recipe costs in column D stay as they were.</p></div><p class="mc__in">Reply to Claude…<i>${icon('arrowUp', 16)}</i></p></div>
  <div class="mc__f"><p class="mc__h">${tile('x')}<span><b>Spring prices.xlsx</b><small>bakery › shop</small></span>${icon('search', 17)}${icon('more', 17)}</p><table><tbody><tr><th></th><th class="mc-wide">B</th><th>C</th></tr>${LIST.map(([n, v], i) => `<tr${i === 0 ? ' data-on' : ''} style="--i:${i}"><th>${i + 2}</th><td>${n}</td><td><s>${eur(v)}</s><b>${eur(up(v))}</b></td></tr>`).join('')}</tbody></table>
  <div class="mc__k"><button type="button" data-a="-1" aria-label="Previous change">${icon('chevR', 18)}</button><p aria-live="polite"><b>${bar(0)}</b><small>1 of ${ALL} changed prices</small></p><button type="button" data-a="1" aria-label="Next change">${icon('chevR', 18)}</button><button type="button" data-a="undo">Undo all</button><button type="button" data-a="keep">Keep all</button></div><button type="button" class="mc__again" data-a="again">Put them up again</button></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.mc'), rows = [...el.querySelectorAll('tr')].slice(1), name = el.querySelector('.mc__k b'), count = el.querySelector('.mc__k small'), say = el.querySelector('.mc__say');
  let at = 0, since = 0, step = 0, hold = 0;
  const show = (i) => { at = (i + LIST.length) % LIST.length; rows.forEach((r, k) => r.toggleAttribute('data-on', k === at)); name.innerHTML = bar(at); set(count, `${at + 1} of ${ALL} changed prices`); };
  const state = (s) => { el.dataset.s = s; set(say, s === 'undone' ? 'All 40 prices are as they were.' : s === 'before' ? 'Changing 40 prices…' : 'Done. 40 prices changed. The recipe costs in column D stay as they were.'); };
  const begin = () => { since = 0; step = 0; show(0); state(STILL ? 'open' : 'before'); };
  el.onclick = (e) => { const a = e.target.closest('[data-a]')?.dataset.a; if (!a) return; hold = 8; if (a === 'undo') state('undone'); else if (a === 'keep') state('kept'); else if (a === 'again') begin(); else show(at + +a); since = Math.max(since, 2); step = clamp(since, 0, 99); };
  if (!STILL) begin();
  timeline({ el, frame(t, dt) {
    if (STILL) return; since += dt; if (hold > 0) { hold -= dt; if (hold <= 0) begin(); return; }
    if (el.dataset.s === 'before' && since > 0.8) state('open'); if (since > 2.6 + step * 1.15 && step < 6) { step += 1; show(at + 1); } if (since > 11.5) begin();
  } });
}
