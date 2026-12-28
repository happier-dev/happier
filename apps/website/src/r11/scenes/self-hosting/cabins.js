// The changing cabins on a beach. Somebody is busy behind every door; you see their feet. The attendant owns the beach: he rakes it, opens
// and closes it, and walks past all day. He can't look in. The same beach with each person choosing, or without doors, is up to you.
import { STILL, press, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { PEOPLE, person, somebody } from '../teams/people.js';
import { keys } from './parts.js';

const STRIPES = ['#e0604f', '#3f7fc4', '#f0b13d', '#3c9c84', '#8b6cc7', '#e58a63'], COUNT = 17, MID = 8, SCRAMBLE = ['x9Qv', '7fKe', 'Zp0a', 'm3Rt', 'Lw8c', 'e5Hy', 'Tq2n', 'uB6s'];
const duck = '<g transform="translate(60 132)"><ellipse cx="0" cy="10" rx="46" ry="15" fill="#ffd23f"/><ellipse cx="0" cy="6" rx="30" ry="8" fill="#e0a81c"/><path d="M34-2c-4-24 26-28 26-8 0 10-8 16-18 16z" fill="#ffd23f"/><circle cx="48" cy="-14" r="2.6" fill="#222"/><path d="M59-12l11 3-10 5z" fill="#e8743a"/></g>';
const ball = '<g transform="translate(116 104)"><circle r="17" fill="#fff"/><path d="M0-17a17 17 0 0 1 15 9L0 0zM15 8A17 17 0 0 1 0 17V0zM-15 8a17 17 0 0 1 0-16L0 0z" fill="#e0604f"/></g>', mask = '<g><rect x="40" y="42" width="40" height="20" rx="9" fill="#8fd3e8" stroke="#1f3b57" stroke-width="4"/><path d="M84 60V20" stroke="#e8743a" stroke-width="6" stroke-linecap="round"/></g>';
const THINGS = [duck, ball, mask];
const wearer = (i) => { const who = { 7: 'ana', 8: 'sam', 9: 'ben' }[i], p = who ? PEOPLE[who] : somebody(i * 3 + 1); return person(p, { full: true, arm: i % 3 === 1 ? 'hold' : 'down', hold: i % 3 === 1 ? ball : '' }).replace('</svg>', `${i % 3 === 1 ? '' : THINGS[i % 3]}</svg>`); };
const cabin = (_, i) => { const c = STRIPES[i % STRIPES.length]; return `<li data-i="${i}" style="--c:${c}"><svg class="sh-cab__r" viewBox="0 0 130 56" aria-hidden="true"><path d="M65 4l62 46H3z" fill="${c}"/><path d="M65 4l62 46h-12L65 13 15 50H3z" fill="#fff" opacity=".85"/><path d="M65 4v-16" stroke="#5a4636" stroke-width="3"/><path d="M66-12l20 6-20 6z" fill="${STRIPES[(i + 2) % 6]}"/></svg><div class="sh-cab__in">${wearer(i)}</div><div class="sh-cab__d"><b>${SCRAMBLE[i % 8]}</b></div></li>`; };
/** What the door of cabin `i` does under each of the three rules. */
const OPEN = [() => false, (i) => [1, 4, 6, 9, 11, 14].includes(i), () => true];
const RULES = [
  { name: 'Doors shut', say: '<b>End-to-end encrypted.</b> He runs the beach, and all he ever sees is a row of doors.' },
  { name: 'Each one chooses', say: '<b>Each account chooses.</b> Leave yours shut, or prop it open.' },
  { name: 'No doors', say: '<b>Plain and searchable.</b> “Who has the red ball?” is one look along the row.' },
];

export const html = `<div class="sh sh-cab" data-rule="0"><div class="sh-cab__s"><div class="sh-cab__sea" aria-hidden="true"></div><ol class="sh-cab__l" aria-hidden="true">${Array.from({ length: COUNT }, cabin).join('')}</ol><div class="sh-cab__m" aria-hidden="true">${person({ hair: 'short', tint: 5, skin: 4, cloth: '#e0604f', extra: '' }, { full: true, arm: 'hold', hold: '<path d="M122-10L100 236" stroke="#7a5a3c" stroke-width="7" stroke-linecap="round"/><path d="M84 232h36M86 232v10M96 232v10M106 232v10M118 232v10" stroke="#7a5a3c" stroke-width="5" stroke-linecap="round"/>' }).replace('</svg>', '<path d="M32 36c0-26 56-26 56 0l14 6H32z" fill="#fff"/><path d="M34 32h52v6H34z" fill="#e0604f"/><path d="M50 84l12 22 10-22" fill="none" stroke="#fff" stroke-width="2.5"/><circle cx="62" cy="108" r="5" fill="#ffd23f"/></svg>')}</div></div>
  ${keys('How your Home stores data', RULES.map((r) => r.name))}<p class="sh-say ed-reserve"><span aria-live="polite">${RULES[0].say}</span>${reserveHTML(RULES.map((r) => r.say))}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.sh-cab'), list = [...el.querySelectorAll('li')], man = el.querySelector('.sh-cab__m'), buttons = [...el.querySelectorAll('.sh-keys button')], told = el.querySelector('.sh-say span'); let rule = 0, next = 3.6, held = false;
  const pick = (i) => { rule = i; el.dataset.rule = i; press(buttons, i); told.innerHTML = RULES[i].say; list.forEach((li, k) => { li.style.setProperty('--w', `${Math.abs(k - MID) * 45}ms`); li.toggleAttribute('data-open', OPEN[i](k)); li.toggleAttribute('data-hit', i === 2 && k === 7); }); };
  timeline({ el, still: 0, frame(t) {
    if (!STILL && !held && t > next) { pick((rule + 1) % 3); next = t + 3.6; }
    // He rakes his way along the beach, stops, and looks at a door that says nothing.
    const span = Math.min(innerWidth, 1500) * 0.36, q = (t / 13) % 1, x = STILL ? -span * 0.42 : (q < 0.5 ? -1 + q * 4 : 3 - q * 4) * span, step = STILL ? 0 : Math.sin(t * 7);
    man.style.transform = `translate(${x.toFixed(1)}px, ${(-Math.abs(step) * 4).toFixed(1)}px) scaleX(${q < 0.5 ? 1 : -1}) rotate(${(step * 2).toFixed(1)}deg)`;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; pick(i); }; });
}
