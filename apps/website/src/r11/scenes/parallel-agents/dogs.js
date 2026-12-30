// Who takes the dog this weekend? An agent rings along the street. One has three already, one is out, and the hotel at the end
// puts its light on only when nobody is at home. (The houses are one group of a pool. A command goes to a worker that can begin at once, among free ones to the one with most free memory; if all are busy it waits in the shortest line; a
// computer that is off is left out; a cloud computer starts for it when there is no other.) The dog on the lead is the command.
import { STILL, clamp, ease, lerp, press, timeline } from '../scene.js';
import { T, at, bot, keys, line, on, put, quote, say, stage } from './parts.js';

const GROUND = 456, DOOR = [-472, -168, 136, 486], NAME = ['studio', 'build-1', 'the old Mac', 'a cloud computer'];
/** Who is at home, who has three dogs, at which doors the agent rings and what they say. The last door is where the dog stays. */
const DAYS = [
  { label: 'One is busy', home: [1, 1, 1, 0], full: [1, 0, 0, 0], rings: [[0, 'I’ve got three!'], [1, 'Come in!']], dog: 0, says: '<b>studio is busy.</b> build-1 can begin at once, so it gets the job.' },
  { label: 'All of them are off', home: [0, 0, 0, 1], full: [0, 0, 0, 0], rings: [[0, ''], [1, ''], [2, ''], [3, 'Good evening!']], dog: 1, says: '<b>Nobody’s at home.</b> A cloud computer starts for it, if your pool has one.' },
  { label: 'All of them are busy', home: [1, 1, 1, 0], full: [1, 1, 1, 0], rings: [[0, 'I’ve got three!'], [1, 'You’re next.']], wait: 1.5, dog: 2, says: '<b>Everybody’s busy.</b> It waits where the line is shortest.' },
  { label: 'Everybody’s free', home: [1, 1, 1, 0], full: [0, 0, 0, 0], rings: [[0, 'Come in!']], dog: 0, says: '<b>Everybody’s free.</b> The one with the most free memory gets it.' },
];
const DOGS = [['pnpm test', '#fff6e6', '#c8803f'], ['tsc --noEmit', '#fdfdfd', '#2b2831'], ['pnpm build', '#8f8a9c', '#5f5a6e']];

const head3 = (x, y, c, d) => `<g transform="translate(${x} ${y})"><path d="M-15-4q-7 4-5 20 8 2 10-8zM15-4q7 4 5 20-8 2-10-8z" fill="${d}"/><path d="M-14 0q0-15 14-15t14 15v10q0 11-14 11t-14-11z" fill="${c}"/><circle cx="-5" cy="-1" r="2.300" fill="#1d1a22"/><circle cx="5" cy="-1" r="2.300" fill="#1d1a22"/><ellipse cx="0" cy="7" rx="4" ry="3" fill="#1d1a22"/></g>`;
const house = (i, wall, roof, door) => `<g class="dg-h" data-i="${i}" transform="translate(${DOOR[i]} ${GROUND - 10})"><path d="M-104-222h208v222h-208z" fill="${wall}"/>${[`<path d="M-122-216L0-316l122 100z" fill="${roof}"/>`, `<path d="M-116-216l24-70H92l24 70z" fill="${roof}"/><path d="M52-318h26v36H52z" fill="${wall}"/>`, `<path d="M-114-216v-40h38v-32h40v-30h72v30h40v32h38v40z" fill="${roof}"/>`][i]}
  <path class="dg-win" d="M-86-196h172v62h-172z"/><path d="M-86-196h172v62h-172zM-29-196v62M29-196v62" fill="none" stroke="#fff" stroke-width="6"/><g class="dg-dogs">${head3(-57, -156, '#c8803f', '#8a5329')}${head3(0, -154, '#fdfdfd', '#2b2831')}${head3(57, -156, '#8f8a9c', '#5f5a6e')}</g>
  <path d="M-30-112h60v112h-60z" fill="#ffd98a"/><g class="dg-door"><path d="M-30-112h60v112h-60z" fill="${door}"/><path d="M-20-100h40v34h-40z" fill="rgba(255,255,255,.3)"/><circle cx="19" cy="-52" r="4" fill="#ffd34d"/></g><path d="M-40 0h80v8h-80z" fill="#6b5a4c"/><path class="dg-win" d="M52-104h36v50H52z"/><path d="M52-104h36v50H52z" fill="none" stroke="#fff" stroke-width="5"/></g>`;
const HOTEL = `<g class="dg-h" data-i="3" transform="translate(${DOOR[3]} ${GROUND - 10})"><path d="M-150-300h300v300h-300z" fill="#5f8fb5"/><path d="M-162-312h324v18h-324z" fill="#46708f"/><g class="dg-neon"><rect x="-128" y="-388" width="256" height="58" rx="12" fill="#2b2440" stroke="#ff8fb0" stroke-width="5"/>${T(0, -350, 'DOG HOTEL', { size: 31, weight: 600, fill: '#ffd3df' })}</g><path d="M-90-330v30M90-330v30" stroke="#46708f" stroke-width="8"/>${[0, 1].map((r) => [-112, -36, 40].map((x) => `<path class="dg-win" d="M${x}-${276 - r * 78}h72v52h-72z"/><path d="M${x}-${276 - r * 78}h72v52h-72z" fill="none" stroke="#fff" stroke-width="5"/>`).join('')).join('')}<path d="M-58-112h116v20h-116z" fill="#ff8fb0"/><path d="M-30-92h60v92h-60z" fill="#ffd98a"/><g class="dg-door"><path d="M-30-92h60v92h-60z" fill="#7a3f5c"/><circle cx="19" cy="-44" r="4" fill="#ffd34d"/></g><path d="M-44 0h88v8h-88z" fill="#6b5a4c"/></g>`;
const lamp = (x) => `<g transform="translate(${x} ${GROUND + 6})"><circle cx="0" cy="-212" r="60" fill="#ffe09a" opacity=".22"/><path d="M0 0v-196" stroke="#3a3550" stroke-width="8"/><path d="M-13-200h26l-5-26h-16z" fill="#ffe9b8"/><path d="M-16-226h32l-16-12z" fill="#3a3550"/></g>`;
const far = Array.from({ length: 24 }, (_, i) => `<path d="M${-1300 + i * 110} ${GROUND}v-${150 + ((i * 53) % 90)}l44-${26 + (i % 3) * 10} 44 ${26 + (i % 3) * 10}v400z" fill="#8a6a92" opacity=".45"/>`).join('');
const BACK = `<path d="M-1300-60h2600v640h-2600z" fill="var(--sky)"/><path d="M-1300 200h2600v300h-2600z" fill="var(--sky-2)"/>${far}${lamp(-640)}${lamp(-16)}${lamp(292)}${lamp(-960)}${lamp(790)}
  ${house(0, '#e58a6a', '#7d3f45', '#3f7f86')}${house(1, '#e9cf8f', '#5f7f5a', '#a8483f')}${house(2, '#b9a3d6', '#5a4a86', '#d18a3a')}${HOTEL}<path d="M-1300 ${GROUND - 2}h2600v62h-2600z" fill="var(--walk)"/><path d="M-1300 ${GROUND + 58}h2600v10h-2600z" fill="var(--kerb)"/><path d="M-1300 ${GROUND + 68}h2600v80h-2600z" fill="var(--road)"/>`;
/** A dog from the side, 170 by 120, looking to the right. */
const dog = (i) => { const [, c, d] = DOGS[i], leg = (x, n, k) => `<path class="dg-l" data-n="${n}" d="M${x} 74v38h9" fill="none" stroke="${k}" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>`; return `<svg viewBox="0 0 170 120" aria-hidden="true"><path class="dg-t" d="M30 62Q6 54 8 28" fill="none" stroke="${c}" stroke-width="12" stroke-linecap="round"/>${leg(42, 1, d)}${leg(104, 0, d)}<path d="M22 66q0-24 28-24h56q26 0 26 26 0 24-28 24H48q-26 0-26-26z" fill="${c}"/>${i === 1 ? '<g fill="#2b2831"><circle cx="48" cy="60" r="7"/><circle cx="72" cy="76" r="6"/><circle cx="84" cy="54" r="8"/><circle cx="108" cy="72" r="6"/></g>' : `<path d="M40 44q26-6 44 0-2 26-22 26t-22-26z" fill="${d}"/>`}${leg(52, 0, c)}${leg(116, 1, c)}<path d="M104 60q-4-44 26-46 24 0 26 18l10 6q2 14-12 14h-14q-6 16-22 18z" fill="${c}"/><path d="M112 20q-14 4-12 34 12 6 18-6 4-18-6-28z" fill="${d}"/><circle cx="135" cy="30" r="3.400" fill="#1d1a22"/><ellipse cx="163" cy="37" rx="6" ry="5" fill="#1d1a22"/><path d="M144 51q3 14 10 1" fill="#ef8096"/><path d="M107 58l27 6" stroke="#d8483b" stroke-width="7" stroke-linecap="round"/></svg>`; };

export const html = `<div class="dg">${stage(580, BACK, `${NAME.map((n, i) => `<p class="dg__n" style="left:${DOOR[i] - 100}px">${n}</p>`).join('')}
    ${put('dg__a', 0, GROUND + 40, 104, bot('claude'))}<svg class="pa-v dg__x" viewBox="-1300 0 2600 580" aria-hidden="true"><path fill="none" stroke="#d8483b" stroke-width="4"/></svg>${DOGS.map((_, i) => put('dg__d', 0, GROUND + 44, 150, dog(i))).join('')}<b class="dg__c">${DOGS[0][0]}</b>
    ${DOOR.map((x, i) => quote('dg__q', x - 26, i === 3 ? 318 : 240, 'Come in!')).join('')}${quote('dg__q dg__home', DOOR[1] + 60, 396, '142 passed!')}`)}
  ${keys('What the street looks like', DAYS.map((d) => d.label))}${line(DAYS[0].says, DAYS.map((d) => d.says))}</div>`;

/** Pixels a second, how long somebody talks at a door, how long it takes to go in. */
const SPEED = 560, TALK = 0.72, INSIDE = 0.45, REST = 1.5;
export function mount(host) {
  const el = host.querySelector('.dg'), all = (s) => [...el.querySelectorAll(s)], world = el.querySelector('.pa-w'), agent = el.querySelector('.dg__a'), dogs = all('.dg__d'), tag = el.querySelector('.dg__c'), lead = el.querySelector('.dg__x path'), houses = all('.dg-h'), quotes = all('.dg__q:not(.dg__home)'), home = el.querySelector('.dg__home'), buttons = all('.pa-k button'), text = el.querySelector('.pa-say > span'), legs = dogs.map((d) => [...d.querySelectorAll('.dg-l')]);
  let day = 0, since = 0, hold = 0, plan = [], end = 0, phone = false, cam = 0;
  const measure = () => { phone = innerWidth < 820; }; measure(); addEventListener('resize', measure);
  /** When the agent is where: it walks to each door, listens, and goes on. */
  function go(n, mine) {
    day = n; since = 0; hold = mine ? 2.5 : 0; plan = []; let x = DOOR[0] - 190, t = 0;
    DAYS[n].rings.forEach(([d, words], i) => { const goal = DOOR[d] - 66, take = Math.abs(goal - x) / SPEED; plan.push({ from: t, x, to: goal, take, d, words }); t += take + (words ? TALK : 0.34); if (i === DAYS[n].rings.length - 1) t += DAYS[n].wait || 0; x = goal; }); end = t;
    press(buttons, n); say(text, DAYS[n].says); dogs.forEach((d, i) => { d.hidden = i !== DAYS[n].dog; }); tag.textContent = DOGS[DAYS[n].dog][0]; houses.forEach((h, i) => { on(h, 'data-in', DAYS[n].home[i] && i !== 3); on(h, 'data-full', DAYS[n].full[i]); });
    quotes.forEach((q) => on(q, 'data-on', false)); if (STILL) { since = end - (DAYS[n].wait || 0) - 0.1; } frame(0, 0);
  }
  buttons.forEach((b, i) => { b.onclick = () => go(i, true); });
  function frame(t, dt) {
    if (!STILL) since += dt; const D = DAYS[day], v = since, leg = plan.findLast((p) => v >= p.from) || plan[0], last = plan.at(-1), k = clamp((v - leg.from) / (leg.take || 0.01)), x = lerp(leg.x, leg.to, k), moving = k < 1 && !STILL, waits = D.wait && leg === last && k >= 1 && v < end, w = clamp((v - end) / INSIDE), gone = ease(w), kind = D.dog;
    if (!STILL && v > end + INSIDE + REST + hold) { go((day + 1) % DAYS.length); return; }
    const step = moving ? t * 17 : 0, away = v > end + 0.5 ? (v - end - 0.5) * 360 : 0, ax = x - 74 - away, dx = lerp(x + 16, DOOR[last.d], gone), dy = -gone * 26 - (moving ? Math.abs(Math.sin(step)) * 7 : 0) + (waits && v < end - 0.35 ? 0 : 0);
    at(agent, `translate(${ax.toFixed(1)}px, ${(moving || away ? -Math.abs(Math.sin(t * 15)) * 6 : 0).toFixed(1)}px) rotate(${(moving ? 5 : away ? -5 : Math.sin(t * 2) * 2).toFixed(1)}deg)`);
    at(dogs[kind], `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${lerp(1, 0.55, gone).toFixed(3)}) rotate(${(waits ? 0 : moving ? -3 : 0).toFixed(1)}deg)`); dogs[kind].style.opacity = w < 1 ? 1 : 0; legs[kind].forEach((l) => { l.style.transform = `rotate(${(moving ? Math.sin(step + (l.dataset.n === '1' ? Math.PI : 0)) * 26 : 0).toFixed(1)}deg)`; });
    tag.style.opacity = 1 - gone; at(tag, `translate(${(dx - 40).toFixed(1)}px, ${(-(580 - GROUND - 44) - 136 + dy).toFixed(1)}px)`);
    lead.setAttribute('d', w > 0.1 ? '' : `M${(ax + 36).toFixed(0)} ${GROUND + 14}Q${((ax + dx) / 2 + 24).toFixed(0)} ${GROUND + 22} ${(dx + 28).toFixed(0)} ${(GROUND - 4 + dy).toFixed(0)}`);
    quotes.forEach((q, i) => { const p = plan.find((s) => s.d === i), yes = !!p && !!p.words && v > p.from + p.take + 0.04 && v < (p === last ? end + 1 : p.from + p.take + TALK + 0.2); if (yes) say(q, p.words); on(q, 'data-on', yes); });
    // Somebody is fetched, so there is room for the next.
    if (D.wait) { on(houses[1], 'data-full', v < end - 0.5); } on(home, 'data-on', !!D.wait && !STILL && v > end - 0.6 && v < end + 1.2);
    if (last.d === 3) on(houses[3], 'data-in', v > last.from + 0.12 || STILL); houses.forEach((h, i) => on(h, 'data-open', i === last.d && v > end - 0.3 && v < end + INSIDE + 0.25));
    // A phone sees one house at a time and goes along.
    const want = phone ? -clamp(x + 30, -640, 520) : 0; cam += (want - cam) * (dt ? 1 - Math.exp(-dt * 5) : 1); world.style.setProperty('--cam', cam.toFixed(1));
  }
  go(0); timeline({ el, frame });
}
