// A fancy dress party, and everybody had the same idea. Nobody told anybody: that is how two people fix the same bug. Look first, and one of
// them comes as a lobster and the others as something else. What each of them is on stands under their feet.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, outExpo, set, timeline } from '../../scenes/scene.js';
import { PEOPLE, person, sign } from '../../scenes/teams/people.js';
import { AGENTS, at, isAgent, stage } from './crew/parts.js';

const H = 520, NAME = { maya: 'Maya', ben: 'Ben', priya: 'Priya', claude: 'Claude', codex: 'Codex' };
/** [who, x, y of the feet, size, what they come as when they looked first, what they are on then]; the first five have a sign at their feet. */
const GUESTS = [['maya', 0, 424, 1.24, 'lobster', 'Checkout bug'], ['claude', -250, 424, 1.24, 'flower', 'Release notes'], ['codex', 250, 424, 1.24, 'cone', 'Slow search'], ['ben', -500, 424, 1.24, 'cactus', 'New icons'], ['priya', 500, 424, 1.24, 'egg', 'Sign-in page'],
  ['gemini', -125, 356, 0.94, 'light'], ['jules', 125, 356, 0.94, 'pencil'], ['sam', -375, 356, 0.94, 'shark'], ['cursor', 375, 356, 0.94, 'cactus'], ['ana', -640, 356, 0.94, 'pencil'], ['copilot', 640, 356, 0.94, 'flower'], ['antigravity', -760, 424, 1.24, 'light'], ['alex', 760, 424, 1.24, 'shark'], ['kimi', -900, 356, 0.94, 'egg'], ['jonas', 900, 356, 0.94, 'cone']];

/** Every costume has a hole for the face, 27 wide around (0, -176). Its wearer stands on (0, 0). */
const face = (who) => (isAgent(who) ? `<rect x="-29" y="-205" width="58" height="58" fill="#1a1c2e"/>${sign(who, -18, -194, 36, AGENTS[who][1])}` : `<svg x="-29" y="-203" width="58" height="58" viewBox="31 27 58 58"><path d="M31 27h58v58H31z" fill="${PEOPLE[who].cloth}"/>${person(who).replace(/^<svg[^>]*>|<\/svg>$/g, '')}</svg>`);
const HOLE = 'M27-176a27 27 0 1 0-54 0 27 27 0 1 0 54 0z';
const legs = (c, shoe = '#241a2e') => `<path d="M-16-34v26M16-34v26" stroke="${c}" stroke-width="15" stroke-linecap="round"/><path d="M-29 0c0-12 22-12 22 0zM7 0c0-12 22-12 22 0z" fill="${shoe}"/>`;
const limb = (c, hand = c) => [-1, 1].map((s) => `<g class="ovw__a" style="--s:${s};transform-origin:${s * 36}px -132px"><path d="M${s * 36}-132q${s * 26} 10 ${s * 32} 40" fill="none" stroke="${c}" stroke-width="13" stroke-linecap="round"/><circle cx="${s * 68}" cy="-90" r="8.500" fill="${hand}"/></g>`).join('');
const claw = (s) => `<g class="ovw__a" style="--s:${s};transform-origin:${s * 34}px -134px"><path d="M${s * 34}-134q${s * 30} 4 ${s * 42}-26" fill="none" stroke="#c43c30" stroke-width="14" stroke-linecap="round"/><g transform="translate(${s * 78} -170) scale(${s} 1) rotate(14)"><path d="M-10 14C-34-8-28-46 4-60c-6 16-4 24 4 34 12 14 8 34-8 42z" fill="#e2503f"/><path class="ovw__claw" d="M-2 14C24 12 38-14 26-48c-8 12-16 16-22 28-6 12-10 24-6 34z" fill="#f0705c"/></g></g>`;
const band = (y, w, c) => `<rect x="${-w}" y="${y}" width="${2 * w}" height="27" rx="12" fill="${c}"/>`;
const petals = Array.from({ length: 13 }, (_, i) => `<ellipse cy="-46" rx="13" ry="24" transform="translate(0 -176) rotate(${(i * 360) / 13})" fill="${i % 2 ? '#ffc93c' : '#ffb01f'}"/>`).join('');
const DRESS = {
  lobster: (f) => `<path d="M0-52c-50 0-66 30-58 52 18-2 24-12 30-26 2 16 10 26 28 26s26-10 28-26c6 14 12 24 30 26 8-22-8-52-58-52z" fill="#b8352b"/>${legs('#b8352b')}<path d="M-38-112l-24 12M-38-92l-24 14M-36-72l-22 16M38-112l24 12M38-92l24 14M36-72l22 16" stroke="#c43c30" stroke-width="6" stroke-linecap="round"/><g class="ovw__feel"><path d="M-13-214Q-24-262-66-268M13-214Q24-262 66-268" fill="none" stroke="#c43c30" stroke-width="5" stroke-linecap="round"/></g>${claw(-1)}${claw(1)}${band(-58, 32, '#d8483b')}${band(-78, 36, '#e2503f')}${band(-98, 39, '#d8483b')}${band(-118, 41, '#e2503f')}<path d="M-42-116c0-24 8-34 14-40h56c6 6 14 16 14 40-20 10-64 10-84 0z" fill="#e9604d"/>${f}<path d="M0-226c-30 0-43 22-43 50s14 44 43 44 43-16 43-44-13-50-43-50z${HOLE}" fill="#e9604d" fill-rule="evenodd"/><path d="M-20-219v-12M20-219v-12" stroke="#c43c30" stroke-width="6"/><circle cx="-20" cy="-236" r="9.500" fill="#fff"/><circle cx="20" cy="-236" r="9.500" fill="#fff"/><circle cx="-19" cy="-235" r="4.500" fill="#241a2e"/><circle cx="19" cy="-235" r="4.500" fill="#241a2e"/>`,
  flower: (f) => `${legs('#3f7d45')}<path d="M-14-150h28l8 122h-44z" fill="#4f9a57"/><path d="M-8-70C-50-66-66-92-70-112c30-4 56 8 62 42zM8-52c42 4 58-22 62-42-30-4-56 8-62 42z" fill="#6bb86f"/>${limb('#4f9a57')}${petals}${f}<path d="M0-216a40 40 0 1 0 0 80 40 40 0 0 0 0-80z${HOLE}" fill="#8a5230" fill-rule="evenodd"/>`,
  cone: (f) => `${legs('#2c3242')}${limb('#f07a2b')}<rect x="-62" y="-46" width="124" height="20" rx="7" fill="#d9601a"/>${f}<path d="M-9-262h18q5 0 7 5l38 213h-108l38-213q2-5 7-5z${HOLE}" fill="#f7843a" fill-rule="evenodd"/><path d="M-20-216h40l3 15h-46zM-43-118h86l5 26h-96z" fill="#fff"/>`,
  cactus: (f) => `${legs('#2c3242')}<path d="M44-120h22q14 0 14-14v-34M-44-104h-22q-14 0-14-14v-26" fill="none" stroke="#4f9a62" stroke-width="22" stroke-linecap="round"/>${f}<path d="M0-256c-30 0-45 20-45 48v148h90v-148c0-28-15-48-45-48z${HOLE}" fill="#5cae70" fill-rule="evenodd"/><path d="M-26-132v66M0-136v70M26-132v66M-32-214v20M32-214v20" stroke="#a7d8a4" stroke-width="3" stroke-linecap="round" stroke-dasharray="2 10"/><path d="M-50-68h100l-9 46h-82z" fill="#c9764f"/><rect x="-55" y="-76" width="110" height="18" rx="5" fill="#dd8a62"/><g fill="#f08fae"><circle cx="-9" cy="-258" r="8"/><circle cx="9" cy="-258" r="8"/><circle cy="-266" r="8"/></g><circle cy="-258" r="5" fill="#ffd75e"/>`,
  egg: (f) => `${legs('#2c3242')}${limb('#fff')}<path d="M-20-240c40-22 78 4 70 44 18 26 22 60 6 84 4 44-28 66-58 60-34 14-64-10-60-48-22-26-16-58 2-76-10-34 8-58 40-64z" fill="#fffaf0"/>${f}<path d="M0-222a46 46 0 1 0 0 92 46 46 0 0 0 0-92z${HOLE}" fill="#ffb92e" fill-rule="evenodd"/><path d="M-32-196q6-14 18-18" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" opacity=".8"/>`,
  light: (f) => `<g class="ovw__beam"><path d="M0-250L190-300v96zM0-250L-190-300v96z" fill="#ffe28a" opacity=".5"/></g>${legs('#2c3242')}${limb('#fff', '#d8483b')}${f}<path d="M-34-222h68l12 194h-92z${HOLE}" fill="#fffaf0" fill-rule="evenodd"/><path d="M-39-140h78l3 36h-84zM-44-70h88l3 36h-94z" fill="#d8483b"/><rect x="-44" y="-230" width="88" height="11" rx="4" fill="#3a3550"/><rect x="-20" y="-262" width="40" height="32" rx="4" fill="#ffe28a"/><path d="M-26-262l26-22 26 22z" fill="#d8483b"/>`,
  pencil: (f) => `${legs('#2c3242')}${limb('#f4b93e')}${f}<path d="M-34-226L0-286l34 60v186h-68z${HOLE}" fill="#f7c548" fill-rule="evenodd"/><path d="M-34-226L0-286l34 60-17 9-17-9-17 9z" fill="#f2d9b0"/><path d="M-11-267L0-286l11 19z" fill="#2c3242"/><path d="M-12-136v80M12-136v80" stroke="#d99a22" stroke-width="4"/><rect x="-36" y="-56" width="72" height="13" fill="#c4c9d4"/><rect x="-34" y="-43" width="68" height="20" rx="6" fill="#ee8fb0"/>`,
  shark: (f) => `${legs('#5d7f9c')}<path d="M34-96l52 34-46 10z" fill="#5d7f9c"/>${limb('#6f94b3')}<path d="M0-272c-36 16-48 50-48 96v116q0 24 48 24t48-24v-116c0-46-12-80-48-96z" fill="#6f94b3"/><path d="M-30-124h60v64q0 16-30 16t-30-16z" fill="#e8eef2"/>${f}<path d="M0-216a40 40 0 1 0 0 80 40 40 0 0 0 0-80z${HOLE}" fill="#a83a42" fill-rule="evenodd"/>${Array.from({ length: 12 }, (_, i) => `<path d="M-7-39h14l-7 13z" fill="#fff" transform="translate(0 -176) rotate(${i * 30})"/>`).join('')}<circle cx="-27" cy="-230" r="5" fill="#1a1c2e"/><circle cx="27" cy="-230" r="5" fill="#1a1c2e"/>`,
};
const guest = ([who, x, y, k, own], i) => `<g class="ovw__g" transform="translate(${x} ${y}) scale(${k})"><g class="ovw__d"><g class="ovw__c ovw__c--same">${DRESS.lobster(face(who))}</g>${own === 'lobster' ? '' : `<g class="ovw__c ovw__c--own">${DRESS[own](face(who))}</g>`}</g><g class="ovw__puff">${[[-44, -60], [40, -90], [-30, -170], [36, -200], [0, -120]].map(([a, b], n) => `<circle cx="${a}" cy="${b}" r="${22 + ((i + n) % 3) * 6}"/>`).join('')}</g></g>`;
const bulbs = Array.from({ length: 26 }, (_, i) => { const x = -1000 + i * 80, u = ((x + 1000) % 400) / 400; return `<circle cx="${x + 20}" cy="${(38 + Math.sin(u * Math.PI) * 44).toFixed(0)}" r="8" fill="${['#ffd75e', '#ff8f70', '#8fe0c8'][i % 3]}"/>`; }).join('');
const strings = Array.from({ length: 5 }, (_, i) => `<path d="M${-1000 + i * 400} 30q200 92 400 0" fill="none" stroke="var(--string)" stroke-width="3"/>`).join('');

export const html = ({ id, more }) => `${head({ id, more, h2: 'See who’s on what.<br>Before you both&nbsp;are.', p: 'What your team and its agents work on is in one list, with a name beside it. Look first, then start.' })}
  ${stage('ovw', H, `${strings}${bulbs}<path d="M-1000 330H1000V${H}H-1000z" fill="var(--floor)"/>${[...GUESTS].map((g, i) => [g, i]).sort((a, b) => a[0][2] - b[0][2]).map(([g, i]) => guest(g, i)).join('')}`,
    `${GUESTS.slice(0, 5).map(([who, x, y, , , job], i) => `<p class="ovw__n" style="${at(x, y + 12)}"><b>${NAME[who]}</b><span>${job}</span></p>`).join('')}<p class="ovw__say" aria-hidden="true"></p>`)}
  <p class="ovw__do"><button type="button">Look first</button></p>`;

/** The late one comes in, everybody sees it, somebody says it; then they look first. Seconds. */
const ENTER = 0.1, FREEZE = 1.15, LOOK = 3.1, END = 8.6;
export function mount(el) {
  const box = el.querySelector('.ovw'), order = GUESTS.map((g, i) => [g, i]).sort((a, b) => a[0][2] - b[0][2]).map(([, i]) => i), nodes = [...el.querySelectorAll('.ovw__g')], guests = []; order.forEach((i, n) => { guests[i] = nodes[n]; });
  const dance = guests.map((g) => g.querySelector('.ovw__d')), jobs = [...el.querySelectorAll('.ovw__n span')], say = el.querySelector('.ovw__say'), button = el.querySelector('.ovw__do button');
  let from = 0, looked = null, said = '', now = 0, freed = 0;
  const wear = (i, own) => { const g = guests[i]; if (g.hasAttribute('data-own') === own) return; g.toggleAttribute('data-own', own); if (jobs[i]) set(jobs[i], own ? GUESTS[i][5] : 'Checkout bug'); if (!STILL && i) { const p = g.querySelector('.ovw__puff'); p.style.animation = 'none'; void p.getBoundingClientRect(); p.style.animation = ''; g.setAttribute('data-puff', ''); } };
  const speak = (who, text) => { const key = who + text; if (key === said) return; said = key; say.toggleAttribute('data-on', !!text); if (text) { set(say, text); say.style.setProperty('--x', GUESTS[who][1]); } };
  function look(on) { looked = on; freed = now; set(button, on ? 'Don’t look' : 'Look first'); }
  look(STILL); if (STILL) GUESTS.forEach((_, i) => wear(i, true)); else jobs.forEach((n) => set(n, 'Checkout bug'));
  button.addEventListener('click', () => { const on = !looked; look(on); if (STILL) { GUESTS.forEach((_, i) => wear(i, on)); return; } from = on ? now - LOOK : now - FREEZE + 0.5; });
  return timeline({ el: box, still: 5, frame(t) {
    now = t; let v = t - from; if (STILL) return; if (v > END) { from = t; v = 0; }
    if (v >= LOOK && !looked) look(true); if (v < LOOK && looked) look(false);
    const frozen = v > FREEZE && v < LOOK, beat = t * 5.2;
    GUESTS.forEach((g, i) => {
      const after = t - freed - 0.04 * ((i * 7) % 15); if (after > 0) wear(i, looked);
      const come = i ? 1 : outExpo((v - ENTER) / 0.9), hop = Math.abs(Math.sin(beat + i * 1.3)), still = frozen && i;
      dance[i].setAttribute('transform', `translate(${i ? 0 : ((1 - come) * -560).toFixed(1)} ${(still ? 0 : -hop * (i ? 9 : 5) - (i ? 0 : 60 * Math.sin(clamp((v - ENTER) / 0.6) * Math.PI))).toFixed(1)}) rotate(${(still ? 0 : Math.sin(beat / 2 + i * 1.3) * 4.5).toFixed(1)})`);
    });
    box.toggleAttribute('data-frozen', frozen);
    if (v > 0.35 && v < 1.3) speak(0, 'Ta-daa!'); else if (v > 1.45 && v < 2.2) speak(1, 'Oh.'); else if (v > 2.25 && v < 3) speak(2, '… Oh.'); else if (v > 4.2 && v < 6) speak(0, 'Ta-daa!'); else speak(0, '');
  } });
}
