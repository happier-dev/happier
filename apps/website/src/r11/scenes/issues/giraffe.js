// A giraffe with a sore throat. Its neck lies across the whole screen, and it is the stack trace: every patch is a place in the code. An agent listens
// its way down until it finds the one that hurts, wraps the fix round it, and you say when the patient may go home.
import { reserveHTML } from '../../engines/reserve.js';
import { mark } from '../markup.js';
import { STILL, press, timeline } from '../scene.js';
import { CHECK, helper } from './parts.js';

/** From the head down, as you read a stack trace: [name, where on the drawing]. The third one is where it hurts. */
const FRAMES = [['formatTotal', 1096], ['CartSummary', 958], ['restoreCart', 812], ['openCart', 672], ['checkout', 540]], SORE = 2;
/** The five moments: when, what the card says, where it stands (`eye` is what a phone looks at), where the doctor is, how long it stays. */
const STOPS = [
  { at: '14:10', name: 'It escalates', x: 1190, doc: null, stay: 2.6, card: `<b>${mark('sentry')}TypeError in the cart</b><em data-bad>Escalating, 318 users</em>`, say: '<b>It coughs, once.</b> The Sentry error lands in Needs you as one item.' },
  { at: '14:12', name: 'Investigate', x: 800, eye: 960, doc: 1030, stay: 2.8, card: '<b>Antigravity is on it</b><em>With the stack trace, the spread and the release</em>', say: '<b>One press on Investigate,</b> and an agent listens its way down the stack trace.' },
  { at: '14:29', name: 'Root cause', x: 670, eye: 800, doc: 880, stay: 3, card: '<b>Here it is: restoreCart</b><em>Carts from the v1 cache have no currency</em>', say: '<b>Found the spot.</b> The cause is written down on the error itself.' },
  { at: '14:48', name: 'Fix PR', x: 670, eye: 800, doc: 880, stay: 3, card: `<b>${mark('github')}Fix #2491</b><em data-ok>${CHECK}All 6 checks passed</em>`, say: '<b>The fix goes right where it hurts.</b> The pull request stays linked to the error.' },
  { at: '15:02', name: 'Resolve', x: 1190, doc: null, stay: 6, card: '<b>Resolve this Sentry issue?</b><em>Changes this issue to Resolved in Sentry.</em><span><button type="button" data-no>Cancel</button><button type="button" data-yes>Resolve</button></span>', say: '<b>You say when it goes home.</b> Sentry changes only after your yes.' },
];
const HOME = '<b>Resolved in Sentry.</b> The patient feels fine.', STAYS = '<b>Nothing changed in Sentry.</b> The patient stays a little longer.', LAST = STOPS.length - 1;

const patch = ([name, x], i) => `<g class="gf__p"${i === SORE ? ' data-sore' : ''}><path d="M${x - 50} ${214 + (i % 2) * 5}c12-14 34-10 52-14 22-2 44 6 46 22 4 18 2 36-14 44-24 8-60 10-76-4-14-14-18-34-8-48z"/><text x="${x}" y="241" text-anchor="middle">${name}</text></g>`;
const spots = [[180, 176, 34], [262, 214, 40], [170, 262, 30], [336, 182, 30], [350, 256, 34], [428, 214, 32], [90, 214, 36], [30, 176, 26], [10, 250, 30], [436, 268, 18]].map(([x, y, r]) => `<path d="M${x - r} ${y}q${r * 0.2} ${-r * 0.9} ${r} ${-r * 0.8}t${r * 0.9} ${r * 0.7}q${-r * 0.1} ${r} ${-r} ${r * 0.9}t${-r * 0.9} ${-r * 0.8}z"/>`).join('');
const GIRAFFE = `<svg class="gf__g" viewBox="-400 0 2400 430" aria-hidden="true">
  <path d="M-400 306H2000v24H-400z" fill="var(--bed)"/><path d="M-400 330H2000v52H-400z" fill="var(--sheet)"/>${Array.from({ length: 24 }, (_, i) => `<path d="M${-380 + i * 100} 330v52" stroke="#000" stroke-opacity=".05" stroke-width="3"/>`).join('')}<path d="M-400 382H2000v8H-400z" fill="#000" opacity=".12"/>
  <g fill="#e7a83e"><path d="M-110 200c-40 20-60 60-56 96l-10 10h34c0-40 14-66 46-80z"/><path d="M120 280h30v104c0 14-26 14-28 0zM290 280h28v96c0 14-26 14-28 0z"/></g><path d="M120 376h30v20h-36c0-10 2-16 6-20zM290 370h28v20h-34c0-10 2-16 6-20z" fill="#6b3b1c"/>
  <path d="M-60 306c-60-10-76-150 60-172 120-20 260-20 380 10 50 14 90 40 130 50H1190v112H-60z" fill="var(--coat)"/><path d="M-60 306c-60-10-70-60-60-90 40 60 200 70 420 60 70-4 120-16 170-18H1190v48H-60z" fill="#000" opacity=".07"/><g fill="var(--patch)">${spots}</g>
  <path d="M470 196c80-14 160-6 240-10s180 8 260 0 160 6 226 2v14H470z" fill="var(--mane)"/>${FRAMES.map(patch).join('')}
  <g class="gf__band"><path d="M744 188l130-6 10 108-134 6z" fill="#fffaf0"/><path d="M746 214l132-8M748 240l134-8M749 266l134-8" stroke="#dccfb6" stroke-width="4"/><rect x="786" y="222" width="54" height="26" rx="8" fill="#3fa564"/><path d="M804 235l6 6 12-12" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></g>
  <path d="M1150 292c-12-30 16-34 60-32 80-6 170-6 220 4 28 6 26 40 8 44-80 10-220 10-276 2-8-2-10-10-12-18z" fill="#fff"/><path d="M1150 292c60 12 220 12 296-2 0 12-4 18-10 20-80 10-220 10-276 2-6-4-8-10-10-20z" fill="#000" opacity=".08"/>
  <g class="gf__head"><path d="M1196 176c-26-34-56-30-60-18 6 20 34 34 60 34z" fill="#e7a83e"/><path d="M1212 160l-8-52M1240 156l2-54" stroke="#e7a83e" stroke-width="12" stroke-linecap="round"/><circle cx="1203" cy="102" r="11" fill="var(--mane)"/><circle cx="1242" cy="96" r="11" fill="var(--mane)"/>
    <path d="M1170 196c4-40 60-56 100-40 30 10 56 34 92 40 40 6 58 24 54 44-4 26-36 34-74 32-60 0-120 22-160-2-20-12-16-50-12-74z" fill="var(--coat)"/><path d="M1330 192c50 0 90 18 86 48-4 26-36 34-74 32-22 0-40-10-42-36-2-24 10-44 30-44z" fill="#f8e3ba"/><circle cx="1390" cy="222" r="4.5" fill="#6b3b1c"/><circle cx="1374" cy="216" r="4.5" fill="#6b3b1c"/>
    <g class="gf__ill"><path d="M1262 194q12 10 26 0" fill="none" stroke="#3a2412" stroke-width="5" stroke-linecap="round"/><path d="M1256 178l30 6" stroke="#3a2412" stroke-width="4" stroke-linecap="round"/><path d="M1340 254q22-12 50 0" fill="none" stroke="#6b3b1c" stroke-width="5" stroke-linecap="round"/><g transform="rotate(-18 1400 250)"><rect x="1392" y="244" width="92" height="12" rx="6" fill="#fff" stroke="#c9ced6" stroke-width="2"/><rect x="1404" y="247.5" width="62" height="5" rx="2.5" fill="#e0482f"/></g><path d="M1196 150c10-40 84-44 96 2 2 10-8 16-20 14-22-6-40-6-60 0-10 2-18-6-16-16z" fill="#7db4e6"/><path d="M1232 122h22v-12h-22z" fill="#4f86c0"/></g>
    <g class="gf__well"><circle cx="1275" cy="192" r="7.5" fill="#3a2412"/><circle cx="1278" cy="189" r="2.5" fill="#fff"/><path d="M1326 246q30 24 66 2" fill="none" stroke="#6b3b1c" stroke-width="5" stroke-linecap="round"/><path d="M1366 256c0 20 22 20 22 2z" fill="#ef7a86"/></g></g></svg>`;
const SCOPE = '<path d="M34 72c-2 18 12 22 24 18 10-2 14-4 20-6" fill="none" stroke="#3a3f4a" stroke-width="4"/><circle cx="82" cy="90" r="8" fill="#aeb6c2" stroke="#3a3f4a" stroke-width="3"/>';
const MIRROR = '<path d="M16 26c14-10 44-10 58 0" fill="none" stroke="#3a3f4a" stroke-width="4"/><circle cx="45" cy="15" r="9" fill="#dfe6ee" stroke="#3a3f4a" stroke-width="3"/>';

export const html = `<div class="gf" data-stop="2"><div class="gf__pan" style="--x:${STOPS[2].eye}">
    <i class="gf__doc" style="--doc:${STOPS[2].doc}">${helper('antigravity', { coat: '#cfe3ee', hold: SCOPE, top: MIRROR })}</i>${GIRAFFE}<div class="gf__card" style="--at:${STOPS[2].x}">${STOPS[2].card}</div></div>
  <div class="gf__k" role="group" aria-label="From the alert to the all-clear">${STOPS.map((s, i) => `<button type="button" aria-pressed="${i === 2}"><small>${s.at}</small>${s.name}</button>`).join('')}</div><p class="is-say ed-reserve"><span aria-live="polite">${STOPS[2].say}</span>${reserveHTML([...STOPS.map((s) => s.say), HOME, STAYS])}</p></div>`;

export function mount(host) {
  const el = host.querySelector('.gf'), pan = el.querySelector('.gf__pan'), doc = el.querySelector('.gf__doc'), card = el.querySelector('.gf__card'), buttons = [...el.querySelectorAll('.gf__k button')], say = el.querySelector('.is-say span'), walk = doc.querySelector('.is-h');
  let cur = 2, since = 0, now = 0, held = false, well = false;
  const go = (i, t = now) => {
    const s = STOPS[i]; cur = i; since = t; well = false; el.dataset.stop = i; el.removeAttribute('data-well'); press(buttons, i); say.innerHTML = s.say; card.innerHTML = s.card; card.style.setProperty('--at', s.x); pan.style.setProperty('--x', s.eye || s.x);
    if (s.doc) doc.style.setProperty('--doc', s.doc); if (!STILL) card.animate([{ opacity: 0, transform: 'translateX(-50%) translateY(14px)' }, { opacity: 1, transform: 'translateX(-50%)' }], { duration: 420, delay: i === 2 ? 500 : 120, fill: 'backwards', easing: 'cubic-bezier(.2,.8,.2,1)' });
  };
  const answer = (yes) => { well = yes; el.toggleAttribute('data-well', yes); say.innerHTML = yes ? HOME : STAYS; if (yes) card.innerHTML = `<b>${CHECK}Resolved in Sentry</b><em data-ok>By you, 15:02</em>`; since = now + 1; };
  card.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; held = true; answer('yes' in b.dataset); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); }; });
  if (!STILL) go(0, -2.2); // the agent soon listens further along the neck
  return timeline({ el, frame(t) {
    now = t; if (STILL) return; const u = t - since, s = STOPS[cur]; walk.toggleAttribute('data-walk', (cur === 1 && u < 1.7) || (cur === 2 && u < 0.8));
    if (held) return; if (cur === LAST && !well && u > 3.2) { answer(true); since = t - 3.2; } if (u > s.stay) go((cur + 1) % STOPS.length, t);
  } });
}
