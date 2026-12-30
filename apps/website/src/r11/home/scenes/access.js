// A wall, seen from inside, where your agent works. Everybody you let in has an opening of their own, and it is exactly as large as what you
// allowed: two eyes to look, a hand to write, a thumb to approve, or their whole outline with the bun and the coffee. The rest is wall.
import { head } from '../../scenes/markup.js';
import { STILL, press, set, timeline } from '../../scenes/scene.js';
import { person } from '../../scenes/teams/people.js';
import { arm, arms, at, figure, stage } from './crew/parts.js';

const LEVELS = ['Not shared', 'Can view', 'Can steer', 'Can steer and approve', 'Admin'];
/** [name, what they are for, what each opening means here, who has which: Jonas, Ben, Priya, Jules, Ana, Sam, Alex] */
const THINGS = [
  ['Session', LEVELS, [1, 1, 2, 3, 4, 0, 1]],
  ['Project', { 0: 'Not shared', 2: 'Can use' }, [2, 0, 2, 2, 2, 2, 0]],
  ['Computer', { 0: 'Not shared', 2: 'Can use', 4: 'Can manage' }, [0, 2, 0, 4, 2, 2, 0]],
  ['Account', { 0: 'Not shared', 2: 'Can use' }, [0, 2, 2, 2, 0, 2, 2]],
];
const WHO = [['jonas', -735], ['ben', -490], ['priya', -245], ['jules', 0], ['ana', 245], ['sam', 490], ['alex', 735]], NAME = ['Jonas', 'Ben', 'Priya', 'Jules', 'Ana', 'Sam', 'Alex'];
const FLOOR = 392, K = 1.38, H = 526;
const mug = '<g transform="translate(108 92)"><path d="M0 0h22v20q0 6-6 6H6q-6 0-6-6z" fill="#fff"/><path d="M22 5q10 0 8 8-2 6-9 6" fill="none" stroke="#fff" stroke-width="4"/><path d="M6-6q4-5 0-10M15-6q4-5 0-10" fill="none" stroke="#fff" stroke-width="2.500" stroke-linecap="round" opacity=".7"/></g>';
const HOLD = { ana: mug, jules: '<g transform="translate(104 86) rotate(8)"><rect width="30" height="38" rx="3" fill="#fff7e2"/><path d="M6 10h18M6 18h18M6 26h11" stroke="#b9ab91" stroke-width="3"/></g>' };
const whole = (who) => person(who, { full: true, arm: 'hold', hold: HOLD[who] ?? mug }).replace(/^<svg[^>]*>|<\/svg>$/g, '');
/** What the hand holds: a note, a folder, a mouse, a ticket with today's share. */
const HELD = ['<g transform="rotate(-9)"><rect x="-21" y="-44" width="44" height="36" rx="3" fill="#fffaf0"/><path d="M-14-34h30M-14-26h30M-14-18h18" stroke="#a99c86" stroke-width="3.500" stroke-linecap="round"/></g>', '<path d="M-24-40h16l5 6h27v28h-48z" fill="#5b8fd6"/><path d="M-24-28h48v22h-48z" fill="#7dabea"/>', '<rect x="-13" y="-42" width="26" height="36" rx="13" fill="#f2f1ec"/><path d="M0-42v13M0-42q0-16 14-18" fill="none" stroke="#8d929c" stroke-width="3"/>', '<g transform="rotate(8)"><path d="M-25-38h50v9a5 5 0 0 0 0 10v11h-50v-11a5 5 0 0 0 0-10z" fill="#f2744f"/><path d="M-12-23h24" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-dasharray="1 7"/></g>'];
/** An opening shows the wall's thickness at its upper left, and behind it the bright outside. */
const hole = (shape) => `<g class="acc__cut">${shape}</g><g class="acc__sky" transform="translate(4 5)">${shape}</g><g class="acc__saw">${shape}</g>`;
const eye = '<rect x="-31" y="-198" width="62" height="28" rx="14"/>', ring = (x, y) => `<circle cx="${x}" cy="${y}" r="21"/>`;
const crop = (who) => `<svg x="-28" y="-194" width="56" height="21" viewBox="32 42 56 21">${person(who).replace(/^<svg[^>]*>|<\/svg>$/g, '')}</svg>`;

function somebody([who, x], i) {
  const { hand, sleeve } = arms(who), fist = (px, py) => `<circle cx="${px}" cy="${py}" r="9.500" fill="${hand}"/>`;
  return `<g class="acc__p" data-i="${i}" transform="translate(${x} ${FLOOR}) scale(${K})">
    <g class="acc__o" data-o="4"><g class="acc__lie">${`<g class="acc__sil acc__piece" transform="translate(-60 -236)">${whole(who)}</g>`}</g><g class="acc__sil acc__cut" transform="translate(-63 -240)">${whole(who)}</g><g class="acc__sil acc__sky" transform="translate(-60 -236)">${whole(who)}</g><g transform="translate(-60 -236)">${whole(who)}</g></g>
    <g class="acc__o" data-o="1">${hole(eye)}${crop(who)}<g class="acc__chip">${eye}</g></g>
    <g class="acc__o" data-o="2">${hole(ring(34, -112))}<g class="acc__arm"><path d="M34-108q4 22 20 22" fill="none" stroke="${sleeve}" stroke-width="15" stroke-linecap="round"/><g transform="translate(58 -88)">${HELD.map((h, k) => `<g class="acc__h acc__h--${k}">${h}</g>`).join('')}${`<circle cx="0" cy="-4" r="9.500" fill="${hand}"/>`}</g></g><g class="acc__chip">${ring(34, -112)}</g></g>
    <g class="acc__o" data-o="3">${hole(ring(-36, -112))}<g class="acc__arm"><path d="M-36-108q-2 20-16 20" fill="none" stroke="${sleeve}" stroke-width="15" stroke-linecap="round"/><path d="M-56-92v-20" stroke="${hand}" stroke-width="8.500" stroke-linecap="round"/>${fist(-56, -88)}<rect x="-66" y="-92" width="20" height="17" rx="7" fill="${hand}"/></g><g class="acc__chip">${ring(-36, -112)}</g></g></g>`;
}
/** Your agent at its desk, in front of the wall. */
const DESK = `<g transform="translate(-122 ${FLOOR + 88})"><g class="acc__bot"><g transform="translate(0 -14) scale(.94)">${figure('claude', { legs: false })}<g class="acc__type"><path d="${arm(-32, -74, -14, -44, 50, 1)}M${arm(32, -74, 14, -44, 50, -1).slice(1)}" fill="none" stroke="#e5794e" stroke-width="12.600" stroke-linecap="round"/></g></g></g><path d="M-34-66h68l7 40h-82z" fill="#c4c9d4"/><circle cy="-46" r="6" fill="#8d95a6"/><rect x="-92" y="-26" width="184" height="15" rx="5" fill="var(--wood)"/><path d="M-74-12v46M74-12v46" stroke="var(--wood)" stroke-width="12" stroke-linecap="round"/></g>`;

const word = (thing, i) => THINGS[thing][1][THINGS[thing][2][i]];
export const html = ({ id, more }) => `${head({ id, more, h2: 'Let everybody in.<br>Exactly this&nbsp;far.', p: 'Somebody may watch, somebody may write, somebody may approve. You say it for each person, and for each session, project, computer and account.' })}
  ${stage('acc', H, `<path d="M-1000 ${FLOOR}H1000V${H}H-1000z" fill="var(--floor)"/><path d="M-1000 ${FLOOR - 13}H1000v13H-1000z" fill="var(--skirt)"/>${WHO.map(somebody).join('')}${DESK}`,
    `${WHO.map(([, x], i) => `<button type="button" class="acc__w" style="${at(x, FLOOR)}"><b>${NAME[i]}</b><span>${word(0, i)}</span></button>`).join('')}<p class="acc__say" aria-hidden="true"></p>`)}
  <div class="acc__f"><div class="acc__t" role="group" aria-label="What you share">${THINGS.map(([name], i) => `<button type="button" aria-pressed="${!i}">${name}</button>`).join('')}</div>
  <p class="acc__l">Writing isn’t approving: that is a switch of its own. Take something back, and it counts from their next request.</p></div>`;

/** What happens in each round, while nobody has pressed anything: [when, who, which opening, what is said]. Seconds. */
const PLOT = [[0.05, 4, 4, 'Morning!'], [1.7, 3, 3, 'Approved.'], [3.5, 5, 0, 'Hello? … Anybody?']], TURN = 6, NEXT = 4.4;
export function mount(el) {
  const box = el.querySelector('.acc'), people = [...el.querySelectorAll('.acc__p')], names = [...el.querySelectorAll('.acc__w')], tabs = [...el.querySelectorAll('.acc__t button')], say = el.querySelector('.acc__say');
  let thing = 0, from = 0, plot = 0, auto = true, now = 0, quiet = 0; const level = THINGS.map((x) => [...x[2]]), waiting = [];
  const show = (i) => { const v = level[thing][i], g = people[i]; g.querySelectorAll('.acc__o').forEach((o) => { const n = +o.dataset.o; o.toggleAttribute('data-on', v === 4 ? n === 4 : n <= v && n < 4 && (n !== 1 || v > 0)); }); set(names[i].lastElementChild, THINGS[thing][1][v]); names[i].setAttribute('aria-label', `${NAME[i]}: ${THINGS[thing][1][v]}. Change it`); names[i].toggleAttribute('data-out', !v); };
  const speak = (i, text) => { quiet = now + 2.2; say.textContent = text; say.style.setProperty('--x', WHO[i][1]); say.toggleAttribute('data-through', !level[thing][i]); say.setAttribute('data-on', ''); };
  const later = (i, after) => waiting.push([now + after, i]);
  function go(k) { thing = k; from = now; plot = 99; press(tabs, k); box.dataset.thing = k; say.removeAttribute('data-on'); if (STILL) people.forEach((_, i) => show(i)); else [3, 2, 4, 1, 5, 0, 6].forEach((i, n) => later(i, 0.05 + n * 0.11)); }

  box.dataset.thing = 0; if (!STILL) { level[0][3] = 2; level[0][4] = 0; } people.forEach((_, i) => show(i));
  tabs.forEach((b, k) => b.addEventListener('click', () => { auto = false; go(k); }));
  names.forEach((b, i) => b.addEventListener('click', () => {
    const steps = Object.keys(THINGS[thing][1]).map(Number), v = steps[(steps.indexOf(level[thing][i]) + 1) % steps.length]; auto = false; plot = 99; level[thing][i] = v; show(i);
    speak(i, ['Hello?', 'I’m only looking.', 'May I suggest something?', 'Go ahead.', 'Thank you!'][v]);
  }));
  return timeline({ el: box, frame(t) {
    now = t; if (STILL) return;
    while (thing === 0 && PLOT[plot] && t - from > PLOT[plot][0]) { const [, i, v, text] = PLOT[plot++]; level[0][i] = v; show(i); speak(i, text); }
    for (let k = waiting.length - 1; k >= 0; k--) if (t >= waiting[k][0]) show(waiting.splice(k, 1)[0][1]);
    if (t > quiet) say.removeAttribute('data-on');
    if (auto && t - from > (thing ? NEXT : TURN)) go((thing + 1) % THINGS.length);
  } });
}
