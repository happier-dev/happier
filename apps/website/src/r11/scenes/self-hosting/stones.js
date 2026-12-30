// Update day: your Home crosses a river, from the version it has to the new one. The new stone turns out to be a turtle, and it dives. One
// jump back, and the Home stands where it stood before; what it hung out since then floats away. The old stone stays until the new one has
// answered, and then it goes. If the turtle dives while there is only one foot on it, the foot comes back by itself.
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { home } from './parts.js';

const H = 520, WATER = 392, OLD = -230, NEW = 170;
const SAYS = {
  toe: 'It feels its way with one foot. The new version won’t start, so the foot comes back by itself.', leap: 'The next try. It starts…', sink: 'The new version started, but it doesn’t answer.',
  back: 'Back in the version from before, with everything from 14:02. What came after floats away.', over: 'Another try, when it suits you.', firm: 'The new version answers. Now the old stone can go.',
};
/** How long each part lasts, and what comes after it. */
const PLAN = { toe: [2.5, 'leap'], leap: [0.95, 'sink'], sink: [2.5, 'back'], back: [3.5, 'over'], over: [0.95, 'firm'], firm: [3.4, 'toe'] };
const TURTLE = `<g class="st__tn"><path d="M96-8q34-26 54-14 12 8 6 20-6 10-24 10-18 0-38-6z" fill="#6f9a4a"/><g class="st__te"><circle cx="138" cy="-10" r="6" fill="#fff"/><circle cx="140" cy="-10" r="3" fill="#1b1d2a"/></g><path class="st__tl" d="M131-11q7-6 14 0" fill="none" stroke="#3f5e2b" stroke-width="4" stroke-linecap="round"/><path d="M140 4q8 2 14-3" stroke="#3f5e2b" stroke-width="3" fill="none" stroke-linecap="round"/></g>`;
/** Both stones look alike, as stones do. Whether it is a turtle, you find out when you stand on it. */
const SHELL = `<path d="M-118 28c-8-44 28-62 78-62h76c48 0 84 18 78 62z" fill="#5d7f5a"/><path d="M-50-33h96c40 4 62 14 66 34-60-14-160-14-226 2 4-22 24-32 64-36z" fill="#7ea274"/><path d="M-70-10l22-14h24l10 18M-14-6L8-24h28l14 18M50-6l22-12" fill="none" stroke="#47644a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`;
const rock = (w, c, d) => `<path d="M${-w} 26c-8-30 18-48 ${w * 0.6}-50h${w * 0.75}c${w * 0.4} 2 ${w * 0.76} 18 ${w * 0.66} 50z" fill="${c}"/><path d="M${-w * 0.42}-23h${w * 0.82}c${w * 0.2} 1 ${w * 0.3} 8 ${w * 0.3} 13-${w * 0.5}-8-${w}-8-${w * 1.4} 2 4-8 8-14 ${w * 0.28}-15z" fill="${d}"/>`;
/** The washing it hangs out on the new stone: what was saved after the copy was made. */
const WASH = `<g class="st__w"><path d="M-46-96q46 18 92 0" fill="none" stroke="#fff" stroke-width="2.500"/><path d="M-34-91h24v28h-24zM-34-91l-7 10 7 5zM-10-91l7 10-7 5z" fill="#e8604c"/><path d="M2-88h26l-2 26h-8l-3-15-3 15H4z" fill="#4f87d8"/></g>`;
const reed = (x, y, k) => `<g transform="translate(${x} ${y}) scale(${k})" class="st__rd" style="--i:${x / 97}"><path d="M0 0q-4-60 4-112M12 0q6-50 0-88M-12 0q-10-40-6-76" stroke="var(--reed)" stroke-width="5" fill="none" stroke-linecap="round"/><path d="M4-134v30M12-108v26" stroke="#7a4a2b" stroke-width="10" stroke-linecap="round"/></g>`;
const ripple = (n, y, w) => Array.from({ length: n }, (_, i) => `<path d="M${-1000 + i * (2000 / n) + (y % 60)} ${y}q${w / 4}-7 ${w / 2} 0t${w / 2} 0" stroke="var(--rip)" stroke-width="3" fill="none" stroke-linecap="round"/>`).join('');

export const html = `<div class="st" data-s="back"><div class="st__v"><svg class="st__d" viewBox="-1000 0 2000 ${H}" aria-hidden="true">
    <circle cx="560" cy="86" r="42" fill="var(--sun)"/><path d="M-1000 270q180-90 380-40t360-20q190-70 400-6t380-24q240-46 480 40v200h-2000z" fill="var(--hill)"/><path d="M-1000 330q300-56 620-20t640-6q360-34 740 16v120h-2000z" fill="var(--bank)"/>
    ${[[-760, 1.1], [-690, 0.8], [-120, 0.7], [470, 0.8], [690, 1.15], [760, 0.85]].map(([x, k]) => `<g transform="translate(${x} 318) scale(${k})"><path d="M-7 0h14v-50H-7z" fill="#6b4630"/><circle cy="-84" r="46" fill="var(--tree)"/><circle cx="-28" cy="-60" r="28" fill="var(--tree)"/><circle cx="30" cy="-58" r="26" fill="var(--tree)"/></g>`).join('')}
    <path d="M-1000 346q500 14 1000 0t1000 0v200h-2000z" fill="var(--water)"/>${reed(-900, 372, 1)}${reed(-858, 380, 0.75)}${reed(-540, 366, 0.6)}${reed(880, 372, 1)}${reed(560, 364, 0.6)}<g class="st__r1">${ripple(12, 366, 60)}</g>
    <g transform="translate(840 ${WATER + 14})">${rock(70, 'var(--stone)', 'var(--moss)')}</g><g transform="translate(-850 ${WATER + 16})">${rock(66, 'var(--stone)', 'var(--moss)')}</g>
    <g class="st__old">${SHELL}</g><g class="st__new">${TURTLE}${SHELL}</g>
    <g class="st__h"><g class="st__leg"><path class="st__toe" fill="none" stroke="#e8a02f" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></g><g class="st__hs"><svg x="-110" y="-273" width="220" height="277" overflow="visible">${home({}).replace(/^<svg class="sh-home" viewBox="0 0 140 176"/, '<svg class="sh-home" width="220" height="277" viewBox="0 0 140 176"')}</svg><g class="st__face"><path class="st__puff" d="M-7-90h14" fill="none" stroke="#4b2a22" stroke-width="4" stroke-linecap="round"/><circle class="st__ch" cx="-30" cy="-92" r="13" fill="#e9806f"/><circle class="st__ch" cx="30" cy="-92" r="13" fill="#e9806f"/></g></g>${WASH}</g>
    <g class="st__fl">${WASH.replace('st__w', 'st__w2')}</g><g class="st__sp" fill="var(--foam)">${Array.from({ length: 9 }, (_, i) => `<circle r="${5 + (i % 3) * 3}"/>`).join('')}</g><g class="st__bub" fill="none" stroke="var(--foam)" stroke-width="3">${[0, 1, 2, 3].map((i) => `<circle style="--i:${i}" cx="${NEW - 50 + i * 34}" cy="${WATER + 24}" r="${5 + (i % 2) * 4}"/>`).join('')}</g>
    <path d="M-1000 ${WATER + 14}q250 16 500 0t500 0 500 0 500 0v200h-2000z" fill="var(--water-2)"/><g class="st__r2">${ripple(10, 436, 84)}${ripple(8, 478, 110)}</g></svg>
    <b class="st__t" style="--x:${OLD};--y:${WATER + 62}">The version you had</b><b class="st__t" style="--x:${NEW};--y:${WATER + 62}">The new one</b></div>
  <button type="button">Go back</button><p class="st__a ed-reserve"><span aria-live="polite">${SAYS.back}</span>${reserveHTML(Object.values(SAYS))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.st'), house = el.querySelector('.st__h'), body = el.querySelector('.st__hs'), toe = el.querySelector('.st__toe'), old = el.querySelector('.st__old'), young = el.querySelector('.st__new'), afloat = el.querySelector('.st__fl'), drops = [...el.querySelectorAll('.st__sp circle')], [tagOld, tagNew] = el.querySelectorAll('.st__t'), button = el.querySelector('button'), line = el.querySelector('.st__a > span');
  let state = STILL ? 'back' : 'toe', since = STILL ? -99 : -0.1, now = 0;
  const go = (s, t = now) => { state = s; since = t; el.dataset.s = s; if (SAYS[s]) set(line, SAYS[s]); set(button, s === 'sink' || s === 'leap' ? 'Go back' : 'Update again'); };
  go(state, since);
  const flag = (n, k, on) => { if (n.hasAttribute(k) !== on) n.toggleAttribute(k, on); };
  const scene = timeline({ el, frame(t) {
    now = t; let u = t - since; if (!STILL && u > PLAN[state][0]) { go(PLAN[state][1], t); u = 0; } if (STILL) u = 9;
    let x = OLD, y = 0, tilt = 0, sink = 0, float = 0, reach = 0, wash = 0, away = -1, burst = -1, at = NEW, hold = 0, oldDown = 0, hop = 0, drift = 0;
    const jump = (from, to, k, high) => { hop = clamp(k); const s = ease(hop); x = lerp(from, to, s); y = -Math.sin(hop * Math.PI) * high; tilt = Math.sin(hop * Math.PI) * 13 * Math.sign(to - from); };
    if (state === 'toe') { reach = ease((u - 0.1) / 0.6) - ease((u - 1.25) / 0.35); sink = ease((u - 0.8) / 0.4) * 34 - ease((u - 1.9) / 0.5) * 34; tilt = reach * 9; x = OLD + reach * 26; hold = reach; }
    if (state === 'leap') { jump(OLD, NEW, (u - 0.12) / 0.62, 130); if (u > 0.74) { burst = u - 0.74; } }
    if (state === 'sink') { x = NEW; wash = clamp((u - 0.1) / 0.3); sink = ease((u - 0.65) / 1.3) * 112; tilt = Math.sin(t * 3) * 3 * clamp(u); hold = 1; }
    if (state === 'back') { jump(NEW, OLD, STILL ? 1 : u / 0.6, 170); burst = u < 0.6 ? u : -1; const shake = u - 0.75; tilt += shake > 0 && shake < 0.8 ? Math.sin(shake * 46) * 9 * (1 - shake / 0.8) : 0; if (shake > 0 && shake < 0.8) { burst = shake; at = OLD; } away = STILL ? 1.6 : u; sink = STILL ? 0 : u < 0.6 ? 112 : 112 * (1 - ease((u - 0.8) / 1)); }
    if (state === 'over') { jump(OLD, NEW, (u - 0.12) / 0.62, 130); if (u > 0.74) burst = u - 0.74; }
    if (state === 'firm') { x = NEW; const settle = clamp(u / 0.4); y = 0; sink = Math.sin(settle * Math.PI) * 12; wash = 1; oldDown = u < 2.4 ? ease((u - 0.9) / 0.9) * 104 : 0; drift = STILL ? 0 : ease((u - 2.5) / 0.85) * (NEW - OLD); wash = 1 - clamp((u - 2.5) / 0.4); x = NEW - drift; }
    const ground = (x > (OLD + NEW) / 2 || state === 'firm') && !hop ? sink : hop && hop < 1 ? (state === 'back' ? 90 * (1 - hop) : 0) : state === 'back' || state === 'toe' ? 0 : sink, yy = WATER - 22 + y + ground;
    house.style.transform = `translate(${x.toFixed(1)}px, ${yy.toFixed(1)}px)`; body.style.transform = `rotate(${tilt.toFixed(2)}deg)`; const sw = hop > 0 && hop < 1 ? Math.sin(hop * Math.PI) * 34 : 0; el.style.setProperty('--a', `${sw.toFixed(1)}deg`); el.style.setProperty('--b', `${(-sw).toFixed(1)}deg`);
    // One long leg, to try the stone before it carries the house.
    const lx = 40 + reach * (NEW - OLD - 150), ly = -6 - Math.sin(reach * Math.PI) * 40 + (reach > 0.9 ? sink : 0); toe.style.opacity = reach > 0.02 ? 1 : 0; toe.setAttribute('d', `M26-52Q${(26 + lx) / 2 + 10} ${-90 - reach * 40} ${lx.toFixed(1)} ${ly.toFixed(1)}m-14 5l14-5 20 4`);
    old.style.transform = `translate(${(state === 'firm' && u > 2.4 && !STILL ? 2 * NEW - OLD - drift : OLD).toFixed(1)}px, ${(WATER + 2 + oldDown).toFixed(1)}px)`; young.style.transform = `translate(${(NEW - drift).toFixed(1)}px, ${(WATER + 6 + sink + Math.sin(t * 2) * 2 * (1 - hold)).toFixed(1)}px)`;
    flag(el, 'data-puff', hold > 0.4 || state === 'leap' || state === 'over'); flag(el, 'data-lit', state === 'firm' || (state === 'back' && u > 1.1) || state === 'toe'); flag(el, 'data-awake', state === 'firm' ? STILL || u < 2.3 : sink > 8); flag(el, 'data-under', state === 'sink' && u > 1);
    el.style.setProperty('--w', wash.toFixed(2)); afloat.style.opacity = away > 0.25 ? clamp((away - 0.25) * 4) * (STILL ? 1 : 1 - clamp((away - 3) / 0.5)) : 0; afloat.style.transform = `translate(${(NEW + 40 + Math.max(0, away) * 92).toFixed(1)}px, ${(WATER + 98 + Math.sin(t * 2.6) * 4).toFixed(1)}px) rotate(${(4 + Math.sin(t * 2) * 5).toFixed(1)}deg)`;
    drops.forEach((c, i) => { const k = burst < 0 ? 1 : clamp(burst / 0.6), a = (i / 8) * Math.PI; c.style.opacity = k < 1 ? 1 - k : 0; c.style.transform = `translate(${(at - Math.cos(a) * (40 + k * 120)).toFixed(1)}px, ${(WATER + 4 - (at === OLD ? 120 : 0) - Math.sin(k * Math.PI) * (40 + Math.sin(a) * 70)).toFixed(1)}px)`; });
    flag(tagNew, 'data-on', state === 'firm' && u > 0.3 && u < 2.3); flag(tagOld, 'data-on', state === 'toe' || state === 'back'); flag(tagNew, 'data-try', state === 'toe' || state === 'leap' || state === 'sink' || state === 'over');
  } });
  button.onclick = () => { go(state === 'sink' || state === 'leap' ? 'back' : state === 'toe' ? 'leap' : STILL && state === 'back' ? 'sink' : STILL ? 'back' : 'toe'); scene.redraw(); };
}
