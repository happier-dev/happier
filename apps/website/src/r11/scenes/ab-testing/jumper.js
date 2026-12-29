// Laundry day. A jumper with tomato sauce on it goes through three programmes. One leaves the stain, one takes the stain and the size with it,
// and one does what you wanted without breaking anything. A better number doesn't count when something else got worse.
import { STILL, timeline } from '../scene.js';
import { person } from '../teams/people.js';

const WOOL = '#e5a63c', knit = (o = 0.16) => `<path d="M26 112h68M26 122h68M26 132h68M26 142h68" stroke="#7a4d0d" stroke-opacity="${o}" stroke-width="3"/>`;
const maya = (cloth) => person({ hair: 'long', tint: 0, skin: 1, cloth }, { full: true });
/** Who wears what after each programme. */
const woman = (state) => maya(state === 'small' || state === 'wait' ? '#f3f1ec' : WOOL).replace('</svg>', `${state === 'small' || state === 'wait' ? '' : knit()}${state === 'stain' ? '<g fill="#c8371f"><path d="M44 104c-3-10 14-14 20-8s16 0 14 10-6 16-14 12-18 2-20-14z"/><circle cx="82" cy="126" r="4"/><circle cx="44" cy="128" r="3"/></g>' : ''}${state === 'small' ? '<path d="M52 66h16v5H52z" fill="#cf9063"/><path d="M53 69q7-5 14 0" fill="none" stroke="#221d1b" stroke-width="2" stroke-linecap="round"/><path d="M44 45l10 3M76 45l-10 3" stroke="#3b2a20" stroke-width="2.500" stroke-linecap="round"/>' : ''}</svg>`);
const cat = (dressed) => `<svg viewBox="-44 -76 88 80" aria-hidden="true"><path class="ct-tail" d="M14-5c18 2 22-10 14-20" fill="none" stroke="#5c5a66" stroke-width="6" stroke-linecap="round"/><path d="M-18 0c-4-28 6-40 18-40s22 12 18 40z" fill="#5c5a66"/><path d="M-9 0c-3-18 2-26 9-26s12 8 9 26z" fill="#d9d6de"/>${dressed ? `<path d="M-20-6c-3-24 6-36 20-36s23 12 20 36c-12 5-28 5-40 0z" fill="${WOOL}"/><path d="M-19-14q19 6 38 0M-18-22q18 6 36 0M-15-30q15 5 30 0" fill="none" stroke="#7a4d0d" stroke-opacity=".3" stroke-width="2.500"/><path d="M-13-37q13 8 26 0" fill="none" stroke="#c98a24" stroke-width="5" stroke-linecap="round"/>` : ''}
  <circle cy="-52" r="15" fill="#5c5a66"/><path d="M-14-58l1-14 11 7zM14-58l-1-14-11 7z" fill="#5c5a66"/><path d="M-11.500-62l1-5 5 4zM11.500-62l-1-5-5 4z" fill="#e9a3a0"/><ellipse cy="-46" rx="8" ry="6" fill="#d9d6de"/><circle cx="-6" cy="-53" r="2.500" fill="#221d1b"/><circle cx="6" cy="-53" r="2.500" fill="#221d1b"/><path d="M-2-49h4l-2 2.500z" fill="#d9807c"/></svg>`;
const MACHINE = `<svg viewBox="0 0 200 232" aria-hidden="true"><rect x="6" y="4" width="188" height="222" rx="14" fill="var(--mach)"/><rect x="6" y="4" width="188" height="44" rx="14" fill="var(--mach-2)"/><rect x="22" y="16" width="52" height="20" rx="5" fill="var(--mach)"/><g class="jw-dial"><circle cx="164" cy="26" r="13" fill="#3d4654"/><path d="M164 26v-10" stroke="#fff" stroke-width="3.500" stroke-linecap="round"/></g><circle cx="100" cy="134" r="68" fill="var(--mach-2)"/><circle cx="100" cy="134" r="54" fill="#22405c"/><g class="jw-drum"><path d="M58 146c10-40 42-10 54-34s34 6 30 34-38 34-52 32-38-8-32-32z" fill="${WOOL}"/><path d="M70 150c14-16 40 0 58-18" fill="none" stroke="#b97c1c" stroke-width="5" stroke-linecap="round"/><circle cx="104" cy="158" r="9" fill="#c8371f"/></g><path d="M50 142q12-9 25 0t25 0 25 0 25 0a54 54 0 0 1-100 0z" fill="#9fd4ee" opacity=".6"/><g fill="#fff" class="jw-foam"><circle cx="74" cy="142" r="7"/><circle cx="92" cy="139" r="9"/><circle cx="114" cy="142" r="7"/><circle cx="130" cy="140" r="8"/></g><path d="M66 104q14-20 36-20" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="7" stroke-linecap="round"/></svg>`;
/** Three programmes, three versions: what it was for, and what mustn't get worse. */
const RUNS = [
  { id: 'a', name: 'Cold, short', wears: 'stain', out: false, fits: true, say: '<b>It still fits.</b> And everybody still knows what there was for lunch.' },
  { id: 'b', name: 'Very hot', wears: 'small', out: true, fits: false, say: '<b>The stain is out.</b> The jumper belongs to the cat now.' },
  { id: 'c', name: 'Warm, with soap', wears: 'clean', out: true, fits: true, say: '<b>The stain is out, and it fits.</b> That one you keep.' },
];
const tick = (ok) => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ok ? '<path d="M5 12.500l4.500 4.500L19 7.500"/>' : '<path d="M6 6l12 12M18 6L6 18"/>'}</svg>`;
const board = (r) => `<li data-ok="${r.out}">${tick(r.out)}<span><b>What you wanted</b>The stain is ${r.out ? 'out' : 'still there'}</span></li><li data-ok="${r.fits}">${tick(r.fits)}<span><b>What mustn’t get worse</b>${r.fits ? 'It still fits' : 'It has shrunk'}</span></li>`;

export const html = `<div class="jw" data-run="b"><div class="jw__s"><i class="jw__w" aria-hidden="true"></i><div class="jw__c"><div class="jw__m">${MACHINE}</div><div class="jw__p">${['wait', 'stain', 'small', 'clean'].map((s) => `<i data-w="${s}">${woman(s)}</i>`).join('')}</div><div class="jw__t"><i data-c="0">${cat(false)}</i><i data-c="1">${cat(true)}</i></div><ul class="jw__b">${board(RUNS[1])}</ul></div></div>
  <p class="ab-t" aria-live="off">${RUNS[1].say}</p><div class="ab-k">${RUNS.map((r) => `<button type="button" aria-pressed="${r.id === 'b'}" data-r="${r.id}">${r.name}</button>`).join('')}</div></div>`;

export function mount(host) {
  const el = host.querySelector('.jw'), keys = [...el.querySelectorAll('button')], says = el.querySelector('.ab-t'), list = el.querySelector('.jw__b'); let at = 1, since = 0, hold = 0, washing = false;
  const settle = () => { washing = false; el.removeAttribute('data-wash'); el.dataset.run = RUNS[at].id; list.innerHTML = board(RUNS[at]); says.innerHTML = RUNS[at].say; };
  function wash(i, mine) { at = i; since = 0; hold = mine ? 8 : 0; keys.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); if (STILL) { settle(); return; } says.innerHTML = `<b>${RUNS[i].name}.</b> Let’s see.`; washing = true; el.toggleAttribute('data-wash', true); }
  keys.forEach((b, i) => { b.onclick = () => wash(i, true); }); if (!STILL) wash(0, false);
  timeline({ el, frame(t, dt) { since += dt; if (washing && since > 1) { settle(); since = 0; } else if (!STILL && !washing && since > 3.4 + hold) wash((at + 1) % 3, false); } });
}
