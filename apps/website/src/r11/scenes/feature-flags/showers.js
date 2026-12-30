// Ten showers at the swimming pool, everybody in a striped bathing suit from great-grandfather's days. One shower has the new head, and its water
// suddenly goes cold: whoever stands there jumps and laughs. All ten together are still nice and warm,
// so whoever looks at the whole pool sees nothing. Happier looks at the new one alone, and turns it back at the limit you set before.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, press, set, timeline } from '../scene.js';

const COUNT = 10, NEW = 6, WARM = 38, COLD = 8, MEAN = Math.round((WARM * (COUNT - 1) + COLD) / COUNT);
const LOOKS = [['#5a3a26', '#f0c39c'], ['#1d1a1c', '#a96f49'], ['#c98b3c', '#f3cdab'], ['#3a2a24', '#d9a077'], ['#8d8a87', '#eebf9b'], ['#2a2422', '#8a5638'], ['#a5482c', '#f3cdab'], ['#46342a', '#e4b088'], ['#e0c06a', '#f3cdab'], ['#231d1d', '#c68b62']];
/** The stripes of each bathing suit, on white. */
const SUITS = ['#c8433a', '#2c4a7c', '#2f7f6b', '#c8433a', '#7a4a86', '#2c4a7c', '#c8433a', '#b8701c', '#2c4a7c', '#2f7f6b'];
const SAYS = {
  warm: `<b>One in ten gets the new one.</b> All ten showers together: ${WARM}°.`,
  cold: `<b>All ten together: ${MEAN}°. Looks fine.</b> The new one alone: ${COLD}°.`,
  back: '<b>The old one again, at your limit.</b> Nobody had to shout.',
  alone: `<b>No limit, so nobody turns it back.</b> You can: press the tap.`,
  turn: '<b>Your limit is reached.</b> Somebody turns the tap.',
  hand: '<b>You turned it back.</b> Next time, set a limit first.',
};

const drops = Array.from({ length: 7 }, (_, i) => `<path d="M${54 + i * 7} 50 ${45 + i * 10} 188" style="--d:${((i * 5) % 7) / 10}s"/>`).join('');
const shower = (i) => {
  const [hair, skin] = LOOKS[i], fresh = i === NEW, metal = fresh ? 'var(--head)' : 'var(--metal)', suit = SUITS[i], bands = (y, n) => Array.from({ length: n }, (_, j) => `M20 ${y + j * 13}h110`).join('');
  return `<li${fresh ? ' class="is-new"' : ''} style="--skin:${skin};--i:${i}"><p class="sw__t"><b>${fresh ? COLD : WARM}°</b>${fresh ? '<span>the new one</span>' : ''}</p><svg viewBox="0 0 150 330" aria-hidden="true"><path d="M75 0v34" style="stroke:${metal}" stroke-width="9"/><path d="M50 48c0-10 11-17 25-17s25 7 25 17z" style="fill:${metal}"/>${fresh ? '<path class="sh-ice" d="M52 47l4 17 4-17zM63 47l3 11 4-11zM78 47l5 20 4-20zM91 47l3 12 4-12z" fill="#d9f3ff"/>' : ''}${fresh ? '<path d="M56 41l3-3M90 37l5 4M75 33v-1" stroke="#fff" stroke-width="3" stroke-linecap="round"/>' : ''}
    <g class="sh-m">${[42, 78, 108].map((x, j) => `<path d="M${x} 104q-9-12 0-24t0-24" style="--d:${j * 0.7}s"/>`).join('')}</g>
    <g class="sh-p">${fresh ? '<g class="sh-up"><path d="M40 176C22 160 20 130 27 104M108 172c10-20 9-46 3-70" class="sh-l"/><path d="M42 180c-9-6-14-14-17-23M106 178c5-7 8-14 9-22" fill="none" stroke="#c8433a" stroke-width="17"/><path d="M37 163l-10 9M107 165l14 5" fill="none" stroke="#fff" stroke-width="5.5"/></g>' : ''}<path d="M61 262v52M89 262v52" class="sh-l"/><clipPath id="sh-c${i}"><path d="M31 214c0-48 18-60 44-60s44 12 44 60v68H81v-10H69v10H31z"/></clipPath><g clip-path="url(#sh-c${i})"><path d="M20 150h110v64H20zM52 214h18v70H52zM80 214h18v70H80z" fill="#fff"/><path d="${bands(166, 4)}M52 270h18M80 270h18M52 283h18M80 283h18" stroke="${suit}" stroke-width="6.5"/></g><path d="M59 153c2 15 30 15 32 0z" class="sh-s"/><path d="M54 317h12M84 317h12" class="sh-l" stroke-width="13"/><rect x="66" y="138" width="18" height="20" class="sh-s"/><circle cx="75" cy="118" r="26" class="sh-s"/><path d="M49 116c-3-24 9-34 26-34s29 10 26 34c-5-9-11-14-26-14s-21 5-26 14z" fill="${hair}"/>
      <g class="sh-foam" fill="#fff"><circle cx="58" cy="92" r="9"/><circle cx="70" cy="85" r="11"/><circle cx="84" cy="87" r="10"/><circle cx="94" cy="95" r="7"/></g>
      <g class="sh-ok"><path d="M60 119q5-5 10 0M80 119q5-5 10 0" stroke="#2a1a14" stroke-width="2.6" fill="none" stroke-linecap="round"/><path d="M66 130q9 8 18 0" stroke="#7a2f22" stroke-width="2.6" fill="none" stroke-linecap="round"/></g>
      ${fresh ? '<g class="sh-no"><path d="M59 115l9 5-9 5M91 115l-9 5 9 5" fill="none" stroke="#2a1a14" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M62 129h26c0 18-26 18-26 0z" fill="#5b1f2a"/><path d="M65 129h20v4H65z" fill="#fff"/></g>' : ''}</g>
    <g class="sh-w">${drops}</g><path d="M6 196h138v72H6z" class="sh-d"/><path d="M6 196h138v9H6z" fill="#fff" opacity=".28"/><circle cx="131" cy="234" r="4" fill="#fff" opacity=".7"/>
    <g class="sh-tap"><circle cx="126" cy="150" r="7" style="fill:${metal}"/><g class="sh-turn"><path d="M110 150h32M126 134v32" style="stroke:${metal}" stroke-width="7" stroke-linecap="round"/><circle cx="126" cy="134" r="4" fill="#e4553f"/><circle cx="126" cy="166" r="4" fill="#3f93d6"/></g></g>
    ${fresh ? '<g class="sh-arm"><path d="M168 -20 C 176 40 168 90 142 132" stroke="#2f7d5b" stroke-width="22" fill="none" stroke-linecap="round"/><path d="M147 122l-6 10" stroke="#fff" stroke-width="24" stroke-linecap="round"/><path d="M141 133c-10 2-17 8-19 15M141 134c-3 6-5 13-5 20M146 136c2 8 1 15-3 20" stroke="#f0c39c" stroke-width="9" fill="none" stroke-linecap="round"/><circle cx="141" cy="138" r="10" fill="#f0c39c"/></g>' : ''}</svg>${fresh ? '<button type="button" class="sw__tap" aria-label="Turn the tap back"></button>' : ''}</li>`;
};

export const html = `<div class="sw" data-s="cold"><ul>${Array.from({ length: COUNT }, (_, i) => shower(i)).join('')}</ul>
  <div class="sw__f"><p class="ed-reserve"><span aria-live="polite">${SAYS.cold}</span>${reserveHTML(Object.values(SAYS))}</p><div class="sw__k" role="group" aria-label="What happens when it goes wrong"><button type="button" aria-pressed="true">With a limit</button><button type="button" aria-pressed="false">Without one</button></div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.sw'), fresh = el.querySelector('.is-new'), degrees = fresh.querySelector('.sw__t b'), label = fresh.querySelector('.sw__t span'), says = el.querySelector('.sw__f p span'), keys = [...el.querySelectorAll('.sw__k button')], tap = el.querySelector('.sw__tap');
  let limit = true, state = 'cold', at = 0, now = 0, heat = COLD, held = false;
  const go = (next) => { state = next; at = now; el.dataset.s = next; says.innerHTML = SAYS[next]; set(label, next === 'back' || next === 'hand' ? 'the old one' : 'the new one'); tap.disabled = next !== 'alone'; };
  const start = (withLimit) => { limit = withLimit; press(keys, limit ? 0 : 1); go(STILL ? (limit ? 'back' : 'alone') : 'warm'); };
  keys.forEach((b, i) => { b.onclick = () => { held = true; start(!i); if (STILL) set(degrees, `${limit ? WARM : COLD}°`); }; }); tap.onclick = () => { held = true; go('hand'); if (STILL) set(degrees, `${WARM}°`); };
  if (STILL) { set(degrees, `${COLD}°`); tap.disabled = true; } else { heat = WARM; go('warm'); }
  timeline({ el, frame(t, dt) {
    if (STILL) return; now = t; const u = t - at, bad = state === 'cold' || state === 'alone' || state === 'turn';
    if (state === 'warm' && u > 1.1) go(limit ? 'cold' : 'alone'); else if (state === 'cold' && u > 3.6) go('turn'); else if (state === 'turn' && u > 0.75) go('back'); else if (state === 'back' && u > (held ? 9 : 5)) start(true); else if (state === 'hand' && u > 9) start(true);
    const aim = bad ? COLD : WARM; heat += Math.sign(aim - heat) * Math.min(Math.abs(aim - heat), (aim < heat ? 44 : 40) * dt); set(degrees, `${Math.round(heat)}°`);
  } });
}
