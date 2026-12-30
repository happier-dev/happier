// Cinderella's slipper as a deploy key. A row of servers stands in the ballroom, from edge to edge, each with feet of its own, and the
// slipper goes from one to the next. It fits the one it was made for, and not its twin next door. Press a server to let it try.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { attr, tell } from './parts.js';

/** `foot` is how wide its feet are (the slipper is 42), `hue` its colour. The middle one is the one it was made for. */
const GUESTS = [
  { name: 'runner-1', foot: 62, hue: '#7fb8a4' }, { name: 'old-laptop', foot: 56, hue: '#c98f6a' }, { name: 'docs', foot: 12, hue: '#8fa8d8' }, { name: 'preview-7', foot: 14, hue: '#e7b65c' }, { name: 'staging', foot: 66, hue: '#d98092' },
  { name: 'web-prod', foot: 42, hue: '#f2ead9' }, { name: 'web-prod-2', foot: 62, hue: '#f2ead9' }, { name: 'build-box', foot: 10, hue: '#7ec3d6' }, { name: 'runner-2', foot: 62, hue: '#7fb8a4' }, { name: 'db-prod', foot: 58, hue: '#b79ae0' }, { name: 'mail', foot: 14, hue: '#e08f5f' },
];
const ONE = 5, WIDE = [4, 7, 6, ONE], NARROW = [4, 6, ONE];
const SAYS = { no: '<b>Not this one.</b> It can’t open a key that was made for web-prod.', yes: '<b>It fits web-prod.</b> The key was encrypted for that one server install.' };
const foot = (x, w, hue, cls) => `<g class="sl__f ${cls}" style="transform-origin:${x}px 116px"><path d="M${x} 108v72" stroke="${hue}" stroke-width="${w > 50 ? 16 : w < 20 ? 7 : 11}"/><path d="M${x - 8} 192v-10c0-${w > 50 ? 18 : 12} ${w > 50 ? 20 : 12}-${w > 50 ? 20 : 13} ${(w * 0.42).toFixed(0)}-9 ${(w * 0.3).toFixed(0)} 5 ${(w * 0.6).toFixed(0)} 4 ${(w * 0.6).toFixed(0)} 19z" fill="${hue}"/>${w > 50 ? `<circle cx="${x - 14 + w}" cy="180" r="12" fill="${hue}"/>` : ''}</g>`;
const server = ({ foot: w, hue }) => `<svg viewBox="0 0 120 200" aria-hidden="true"><g filter="none">${foot(38, Math.min(w, 30), '#c98f6e', '')}${foot(72, w, '#f3c9ab', 'sl__f--r')}</g><rect x="14" y="10" width="92" height="106" rx="16" fill="${hue}"/><g fill="#2a1f3f"><ellipse cx="46" cy="38" rx="5" ry="7"/><ellipse cx="74" cy="38" rx="5" ry="7"/></g><path class="sl__m" d="M52 54q8 7 16 0" fill="none" stroke="#2a1f3f" stroke-width="3.5" stroke-linecap="round"/>${[0, 1, 2].map((i) => `<rect x="25" y="${68 + i * 15}" width="70" height="10" rx="5" fill="#2a1f3f" opacity=".82"/><circle class="sl__l" cx="35" cy="${73 + i * 15}" r="3"/>`).join('')}</svg>`;
const SLIPPER = '<svg viewBox="-4 -4 82 60" aria-hidden="true"><path d="M3 6c7 12 15 16 29 19 16 3 33 6 39 18H42C30 43 22 38 15 33v14H8V26C3 20 0 12 3 6z" fill="#bfeaff" fill-opacity=".82" stroke="#fff" stroke-width="2.500" stroke-linejoin="round"/><path d="M36 28c12 2 22 5 28 10" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round"/><circle cx="35" cy="24" r="5" fill="#ffd66b"/></svg>'.replace('2.500', '2.5');
const lamp = '<svg class="sl__c" viewBox="0 0 220 150" aria-hidden="true"><path d="M110-60v84" stroke="#d9a94a" stroke-width="4"/><path d="M20 70q90 74 180 0M54 60q56 60 112 0M110 24v90" fill="none" stroke="#d9a94a" stroke-width="5" stroke-linecap="round"/>' + [20, 54, 110, 166, 200].map((x, i) => `<path d="M${x - 6} ${[66, 56, 46, 56, 66][i]}h12v-22h-12z" fill="#fff6e2"/><path d="M${x} ${[42, 32, 22, 32, 42][i]}q-8-8 0-20 8 12 0 20z" fill="#ffd66b"/>`).join('') + '</svg>';

export const html = `<div class="sl"><div class="sl__h">${lamp.repeat(3)}</div><ul>${GUESTS.map((g, i) => `<li${i === ONE ? ' data-fits' : ''}><button type="button" aria-label="Try the key on ${g.name}">${server(g)}<b>${g.name}</b></button></li>`).join('')}</ul><i class="sl__s">${SLIPPER}<u></u><u></u><u></u><u></u><u></u><u></u></i></div>
  <div class="sx-f"><p class="ed-reserve"><span aria-live="polite">${SAYS.yes}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.sl'), guests = [...el.querySelectorAll('li')], feet = guests.map((li) => li.querySelector('.sl__f--r')), shoe = el.querySelector('.sl__s'), says = host.querySelector('.sx-f p span');
  let to = ONE, last = ONE, start = -9, round = 0, now = 0;
  /** Where the slipper stands at somebody's foot, in the scene. */
  const place = (i) => { const o = el.getBoundingClientRect(), r = guests[i].querySelector('svg').getBoundingClientRect(), z = r.width / 120; return [r.left - o.left + 60 * z, r.top - o.top + 140 * z, z]; };
  const settle = () => { const fits = to === ONE; guests.forEach((li, i) => li.toggleAttribute('data-ok', fits && i === ONE)); tell(says, fits ? SAYS.yes : SAYS.no); };
  const go = (i) => { last = to; to = i; start = now; guests[ONE].removeAttribute('data-ok'); };
  const put = (x, y, z, turn) => { shoe.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${turn.toFixed(1)}deg) scale(${z.toFixed(3)})`; };
  guests.forEach((li, i) => { li.firstElementChild.onclick = () => { go(i); round = -1; if (STILL) { scene.redraw(); settle(); } }; });
  const scene = timeline({ el, frame(t) {
    const [x, y, z] = place(to); if (STILL) { put(x, y, z, 0); settle(); return; }
    now = t; const tries = innerWidth < 820 ? NARROW : WIDE, u = t - start, fits = to === ONE;
    if (u > (fits ? 4.2 : round < 0 ? 2.6 : 1.35)) { round = round < 0 || fits ? 0 : (round + 1) % tries.length; go(tries[round]); return; }
    const k = clamp(u / 0.5), [x0, y0] = place(last), hop = Math.sin(k * Math.PI), tryOn = clamp((u - 0.5) / 0.5), off = fits ? 0 : clamp((u - 0.95) / 0.3);
    put(lerp(x0, x, ease(k)) + off * 16 * z, lerp(y0, y, ease(k)) - hop * 96 * z - Math.sin(off * Math.PI) * 26 * z, z, hop * -16 + (fits ? 0 : Math.sin(tryOn * 26) * 9 * (tryOn < 1 ? 1 : 0)) + off * 24);
    feet.forEach((f, i) => { f.style.transform = i !== to || k < 1 ? '' : fits ? `rotate(${(-ease((u - 0.5) / 0.3) * 4).toFixed(1)}deg)` : `rotate(${(-16 * Math.sin(clamp((u - 0.45) / 0.8) * Math.PI) + Math.sin(u * 30) * 3 * (u < 1 ? 1 : 0)).toFixed(1)}deg)`; });
    guests.forEach((li, i) => { li.firstElementChild.firstElementChild.style.transform = i === ONE && fits && u > 0.9 ? `translateY(${(-Math.abs(Math.sin((u - 0.9) * 6)) * 16 * clamp(1.6 - (u - 0.9))).toFixed(1)}px)` : ''; attr(li, 'data-look', i < to ? 'r' : i > to ? 'l' : 'at'); });
    if (fits && u > 0.9 && u < 2.5) { const j = -Math.abs(Math.sin((u - 0.9) * 6)) * 16 * clamp(1.6 - (u - 0.9)); put(x, y + j, z, -3); }
    if (u > 0.9) settle();
    shoe.toggleAttribute('data-shine', fits && u > 0.9);
  } });
}
