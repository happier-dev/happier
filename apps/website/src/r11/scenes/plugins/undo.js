// Face painting at the fair. Whatever goes on, one wipe with the sponge and the face is the one from before: a plugin switched off, rolled back or taken
// out leaves the app under it as it was.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { arm, figure } from '../../home/scenes/crew/parts.js';
import { person } from '../teams/people.js';
import { line, speak } from './parts.js';

/** What is painted, on a face whose middle is at 60, 54 (people.js). */
const PAINT = {
  tiger: '<path d="M38 48c0-34 44-34 44 0v8c0 30-44 30-44 0z" fill="#f59a2f" opacity=".94"/><path d="M50 66q10-9 20 0 0 13-10 13t-10-13z" fill="#fff6e6"/><path d="M38 47l9 3-9 3zM82 47l-9 3 9 3zM38 58l10 1-9 5zM82 58l-10 1 9 5zM60 28l-4 10 4 5 4-5zM49 31l3 9 3-2zM71 31l-3 9-3-2z" fill="#231a16"/><path d="M55 60h10l-5 5z" fill="#231a16"/><path d="M60 65q-4 6-8 3M60 65q4 6 8 3" fill="none" stroke="#231a16" stroke-width="1.700" stroke-linecap="round"/><circle cx="51.500" cy="53" r="3" fill="#231a16"/><circle cx="68.500" cy="53" r="3" fill="#231a16"/>',
  butterfly: '<path d="M60 52C54 34 38 32 37 44c0 9 8 11 14 11-9 1-13 7-10 13 6 6 16-2 19-13zM60 52c6-18 22-20 23-8 0 9-8 11-14 11 9 1 13 7 10 13-6 6-16-2-19-13z" fill="#4c8df0" stroke="#1d2f7a" stroke-width="1.600"/><g fill="#ffd34d"><circle cx="43" cy="42" r="2.500"/><circle cx="77" cy="42" r="2.500"/><circle cx="46" cy="64" r="2"/><circle cx="74" cy="64" r="2"/></g><path d="M60 42v24M60 42q-3-7-7-8M60 42q3-7 7-8" stroke="#1d2f7a" stroke-width="2.200" fill="none" stroke-linecap="round"/><circle cx="51.500" cy="53" r="2.700" fill="#101a44"/><circle cx="68.500" cy="53" r="2.700" fill="#101a44"/>',
  pirate: '<path d="M39 60c0 24 42 24 42 0-6 5-10 3-12-1q-9-4-18 0c-2 4-6 6-12 1z" fill="#2a2320"/><path d="M53 66q7 5 14 0" stroke="#e58a8a" stroke-width="2.600" fill="none" stroke-linecap="round"/><path d="M37 43l46 6" stroke="#1b1716" stroke-width="2.600"/><path d="M61 45q9-3 16 3-1 12-8 12t-8-15z" fill="#1b1716"/><path d="M44 34l8 9M46 41l5-6" stroke="#b8433a" stroke-width="1.800" stroke-linecap="round"/>',
};
const NAMES = Object.keys(PAINT), LABEL = { tiger: 'Tiger', butterfly: 'Butterfly', pirate: 'Pirate' };
const ON = { tiger: '<b>A tiger.</b> Three plugins and another look, all at once.', butterfly: '<b>A butterfly.</b> Try something else. Nothing underneath gets worn out.', pirate: '<b>A pirate.</b> Go as far as you like.' }, OFF = '<b>The same face as before.</b> Your sessions, settings and files were never touched.';
const flags = Array.from({ length: 26 }, (_, i) => `<path d="M${-1000 + i * 80} ${(28 + Math.sin(((i % 6) / 6) * Math.PI) * 30).toFixed(0)}h44l-22 38z" fill="${['#e5594d', '#ffd34d', '#4c8df0', '#3fa37a'][i % 4]}"/>`).join('');
const tent = Array.from({ length: 13 }, (_, i) => `<path d="M${-520 + i * 80} 0h80v430h-80z" fill="${i % 2 ? 'var(--tent)' : 'var(--tent-2)'}"/>`).join('');
const face = person({ hair: 'curls', tint: 4, skin: 0, cloth: '#5b6fd0' }).replace(/^<svg[^>]*>|<\/svg>$/g, '');

export const html = `<div class="fp"><svg class="fp__d" viewBox="-1000 0 2000 520" aria-hidden="true"><g>${tent}</g><path d="M-1000 430h2000v90h-2000z" fill="var(--grass)"/>${flags}
    <g transform="translate(-330 474) scale(1.15)">${figure('codex')}<path class="fp__o" d="${arm(-32, -74, -58, -34, 62, -1)}" fill="none" stroke="#e9e4d8" stroke-width="12.600" stroke-linecap="round"/><g transform="translate(-66 -28)"><ellipse rx="26" ry="17" fill="#fff6e6"/><circle cx="-10" cy="-3" r="5" fill="#f59a2f"/><circle cx="2" cy="-7" r="5" fill="#4c8df0"/><circle cx="12" cy="2" r="5" fill="#231a16"/></g></g>
    <g transform="translate(-162 138) scale(2.700)" class="fp__who"><g class="fp__face">${face}</g>${NAMES.map((n) => `<g class="fp__p${n === 'tiger' ? ' fp__on' : ''}" data-p="${n}">${PAINT[n]}</g>`).join('')}</g><path d="M-190 474h380v46h-380z" fill="#8f5733"/><path d="M-206 462h412v16h-412z" fill="#b57a48"/>
    <path class="fp__arm" fill="none" stroke="#e9e4d8" stroke-width="15" stroke-linecap="round"/><g class="fp__h"><g class="fp__br"><path d="M0 0L64-34" stroke="#c98f3d" stroke-width="8" stroke-linecap="round"/><path d="M58-38l26-8q2 14-20 20z" fill="#e5594d"/></g><g class="fp__sp"><path d="M4-34h58q12 0 12 12v28q0 12-12 12H4Q-8 18-8 6v-28q0-12 12-12z" fill="#ffd34d"/><g fill="#d9a520"><circle cx="12" cy="-18" r="5"/><circle cx="34" cy="-6" r="6"/><circle cx="54" cy="-20" r="4"/><circle cx="20" cy="6" r="4"/></g></g><circle r="11" fill="#2c2f45"/></g></svg>
  <div class="pl-k" role="group" aria-label="What to paint">${NAMES.map((n, i) => `<button type="button" aria-pressed="${!i}">${LABEL[n]}</button>`).join('')}<button type="button" aria-pressed="false">Wash it off</button></div>${line([ON.tiger, ON.butterfly, ON.pirate, OFF], 0)}</div>`;

const PAINTS = 0.6, STAYS = 2.5, WASH = 0.6, CLEAN = 1.7;
export function mount(host) {
  const el = host.querySelector('.fp'), parts = [...el.querySelectorAll('.fp__p')], buttons = [...el.querySelectorAll('.pl-k button')], says = el.querySelector('.pl-s > span'), hand = el.querySelector('.fp__h'), limb = el.querySelector('.fp__arm'), who = el.querySelector('.fp__who'), brush = el.querySelector('.fp__br'), sponge = el.querySelector('.fp__sp');
  let at = 0, next = 0, since = STILL ? 9 : 0.2, held = false;
  const go = (i) => {
    at = i; since = STILL ? 9 : 0; const wash = i === NAMES.length; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
    parts.forEach((p, k) => p.classList.toggle('fp__on', k === i)); if (!wash) next = i; el.dataset.at = wash ? 'wash' : 'paint'; speak(says, wash ? OFF : ON[NAMES[i]], held);
  };
  const scene = timeline({ el, frame(t, dt) {
    since += dt; const wash = at === NAMES.length;
    if (!held && !STILL && since > (wash ? CLEAN : STAYS)) { go(wash ? (next + 1) % NAMES.length : NAMES.length); }
    const busy = clamp(1 - Math.max(0, since - (wash ? WASH : PAINTS)) / 0.3), k = clamp(since / (wash ? WASH : PAINTS));
    // Painted from the forehead down; wiped the same way.
    parts.forEach((p, i) => { const mine = i === (wash ? next : at); p.style.opacity = mine ? 1 : 0; if (mine) p.style.clipPath = wash ? `inset(${(k * 100).toFixed(0)}% -20% -20% -20%)` : `inset(-20% -20% ${((1 - k) * 100).toFixed(0)}% -20%)`; });
    const sweep = Math.sin(since * 26) * 52 * busy, hx = -200 + busy * (140 + sweep), hy = 330 - busy * 100 + busy * k * 90 + Math.sin(t * 2) * 4; limb.setAttribute('d', arm(-294, 390, hx, hy, 190, 1)); hand.setAttribute('transform', `translate(${hx.toFixed(1)} ${hy.toFixed(1)})`); brush.style.opacity = wash ? 0 : 1; sponge.style.opacity = wash ? 1 : 0;
    who.setAttribute('transform', `translate(-162 138) scale(2.700) rotate(${(Math.sin(t * 1.6) * 0.8 + busy * Math.sin(since * 26) * 1.2).toFixed(2)} 60 120)`);
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); scene.redraw(); }; });
}
