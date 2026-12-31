// A street artist by the harbour in the evening. Your agent paints, your client stands in front of the picture and says what should change. Nobody
// asks them for an account. You take what they say or you leave it: the picture changes only when you want it to.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, lerp, timeline } from '../../scenes/scene.js';
import { sign } from '../../scenes/teams/people.js';
import { AGENTS, arm, arms, at, figure, stage } from './crew/parts.js';

const H = 500, FLOOR = 446, EASEL = 34, TOP = 84, TALL = 226;
const CLIENTS = [{ hair: 'curls', tint: 4, skin: 0, cloth: '#f4b93e' }, { hair: 'bob', tint: 5, skin: 1, cloth: '#c05f8a', extra: 'glasses' }, { hair: 'short', tint: 2, skin: 3, cloth: '#3e8d8d' }];
/** [who says it, what, where on the picture they mean, what you do when nobody presses anything] */
const SAID = [[0, 'His ears are much bigger.', [-40, -8], true], [1, 'And he is longer.', [46, 12], true], [2, 'Could the logo be bigger?', [0, 78], false]];
const WHERE = [[-196, 0.74, 452], [-352, 1, 436], [-268, 1.06, 424]];

/** The dog, seen from the side, its chest at (0, 0). `long` is its body, `ear` its ear (1 is right), `u` an own scale. */
function dog(long, ear, id = '') {
  const x = long, leg = (at_) => `<path d="M${at_} 14v24h-8" fill="none" stroke="#8a4b2a" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>`;
  return `<g class="${id}"><path d="M${x} -8q26-6 28-34" fill="none" stroke="#a65c34" stroke-width="9" stroke-linecap="round" class="gst__tail" style="transform-origin:${x}px -8px"/>${leg(8)}${leg(24)}${leg(x - 16)}${leg(x)}<path d="M-6-24h${x + 6}q18 2 18 22t-18 22H-2q-18-4-18-24 0-14 14-20z" fill="#a65c34"/><path d="M-22-8q14 14 30-8l4-24-30-6z" fill="#a65c34"/><path d="M-24-14q14 14 32 2" fill="none" stroke="#d8483b" stroke-width="7"/>
    <path d="M-70-42q8-8 26-8 6-20 26-20 24 0 26 26 0 24-28 26-34 2-48-8-8-8-2-16z" fill="#b56a3e"/><ellipse cx="-70" cy="-40" rx="8" ry="7" fill="#2a1a14"/><circle cx="-32" cy="-52" r="4.500" fill="#2a1a14"/><path d="M-64-26q14 8 28 4" fill="none" stroke="#7a4023" stroke-width="3" stroke-linecap="round"/><g transform="translate(-10 -62) scale(${ear})"><path d="M-6-4c16-8 28 6 28 30 0 22-8 34-18 34-14 0-16-18-16-34 0-12 0-24 6-30z" fill="#7a4023"/></g></g>`;
}
const boats = [[-820, 270, 1], [-560, 262, 0.7], [560, 266, 0.8], [860, 272, 1.1]].map(([x, y, k]) => `<g transform="translate(${x} ${y}) scale(${k})"><path d="M-54 0h108q-6 24-24 24h-60q-18 0-24-24z" fill="#d8574b"/><path d="M0 0v-112" stroke="var(--pole)" stroke-width="5"/><path d="M6-106q44 40 46 92H6z" fill="var(--sail)"/><path d="M-6-90q-32 36-34 76h34z" fill="var(--sail)" opacity=".75"/></g>`).join('');
const lights = Array.from({ length: 21 }, (_, i) => { const x = -1000 + i * 100, u = ((x + 1000) % 500) / 500; return `<circle cx="${x}" cy="${(20 + Math.sin(u * Math.PI) * 44).toFixed(0)}" r="7" fill="#ffd884"/>`; }).join('');
const wires = Array.from({ length: 4 }, (_, i) => `<path d="M${-1000 + i * 500} 16q250 94 500 0" fill="none" stroke="var(--pole)" stroke-width="2.500"/>`).join('');
const rail = `<path d="M-1000 336H1000M-1000 372H1000" stroke="var(--rail)" stroke-width="5"/><path d="${Array.from({ length: 21 }, (_, i) => `M${-1000 + i * 100} 330v66`).join('')}" stroke="var(--rail)" stroke-width="8" stroke-linecap="round"/>`;
const strollers = [['jonas', -640, 420], ['priya', -540, 424], [{ hair: 'beanie', tint: 0, skin: 3, cloth: '#8d6bd1' }, 640, 420], ['ana', 760, 424], ['ben', -880, 420], ['alex', 930, 424]].map(([who, x, y]) => `<g transform="translate(${x} ${y})">${figure(who)}${[-1, 1].map((s) => { const a = arms(who); return `<path d="M${s * a.dx} ${a.dy}q${s * 10} 30 ${s * 6} 62" fill="none" stroke="${a.sleeve}" stroke-width="${a.w}" stroke-linecap="round"/><circle cx="${s * 34}" cy="-64" r="8" fill="${a.hand}"/>`; }).join('')}</g>`).join('');
const painter = arms('claude');

export const html = ({ id, more }) => `${head({ id, more, h2: 'Ask your client<br>what they think.', p: 'Send a link to a design or a document. They comment right where they mean it, without an account, and you decide what changes.' })}
  ${stage('gst', H, `<path d="M-1000 262H1000v140H-1000z" fill="var(--sea)"/><path d="M-720 300h90M-300 316h60M420 298h80M700 322h110M120 308h40" stroke="var(--glint)" stroke-width="4" stroke-linecap="round"/>${boats}<path d="M-1000 392H1000V${H}H-1000z" fill="var(--quay)"/>${rail}${wires}${lights}${strollers}
    ${[1, 2].map((i) => `<g class="gst__c" transform="translate(${WHERE[i][0]} ${WHERE[i][2]}) scale(${WHERE[i][1]})"><g>${figure(CLIENTS[i])}</g></g>`).join('')}
    <g class="gst__easel"><path d="M${EASEL} 60v360M${EASEL - 40} 300L${EASEL - 86} ${FLOOR}M${EASEL + 40} 300l46 ${FLOOR - 300}" stroke="#8a5a3a" stroke-width="11" stroke-linecap="round"/><rect class="gst__f" y="${TOP - 9}" height="${TALL + 18}" rx="4" fill="#8a5a3a"/><rect class="gst__p" y="${TOP}" height="${TALL}" fill="#fff6e2"/><rect class="gst__g" y="${TOP + TALL - 62}" height="62" fill="#a9d6c8"/><rect class="gst__s" y="${TOP + TALL + 6}" height="13" rx="4" fill="#6d4328"/><g class="gst__dog"></g><g class="gst__logo">${sign('claude', -10, -10, 20, '#d9683f')}</g></g>
    <g transform="translate(${WHERE[0][0]} ${WHERE[0][2]}) scale(${WHERE[0][1]})" class="gst__c"><g>${figure(CLIENTS[0])}</g></g>
    <g transform="translate(-272 ${FLOOR + 14}) scale(1.06)"><g class="gst__bot">${figure('claude')}<path d="M-27-60h54l6 52h-66z" fill="#fffaf0"/><path d="M-6-34q-14-2-10 12M12-26l10 6" stroke="#d8483b" stroke-width="7" stroke-linecap="round" fill="none"/><path d="M-8-14h16" stroke="#3c7fd0" stroke-width="7" stroke-linecap="round"/></g></g><g class="gst__arm"><path fill="none" stroke="${AGENTS.claude[0]}" stroke-width="13.500" stroke-linecap="round"/><g class="gst__brush"><path d="M-14 6L92-34" stroke="#c98f3d" stroke-width="6" stroke-linecap="round"/><path d="M88-38l20-10q4 8-14 16z" fill="#7a4023"/><circle r="8" fill="${painter.hand}"/></g></g>
    <g transform="translate(342 ${FLOOR - 82})"><path d="M-62 40h236" stroke="#7a4a2c" stroke-width="14" stroke-linecap="round"/><path d="M-44 46v48M156 46v48" stroke="#7a4a2c" stroke-width="12" stroke-linecap="round"/>${dog(142, 1, 'gst__sits')}</g><g class="gst__pin"><circle r="17" fill="#fff" opacity=".9"/><circle r="11" fill="#e0523f"/></g>`,
    SAID.map(([who, text], i) => `<p class="gst__say${i ? '' : ' is-on'}" style="${at(WHERE[who][0], 0)};--w:${i}"><b>Guest</b>${text}</p>`).join(''))}
  <div class="gst__q"><div class="gst__t" role="group" aria-label="What a guest said"><button type="button">Take it</button><button type="button">Leave it</button></div><p>The link ends when you say so. A session you share this way can only be&nbsp;read.</p></div>`;

const ASK = 0.12, DECIDE = 1.45, NEXT = 2.7, REST = 1.6;
export function mount(el) {
  const box = el.querySelector('.gst'), says = [...el.querySelectorAll('.gst__say')], [take, leave] = el.querySelectorAll('.gst__t button'), dogs = el.querySelector('.gst__dog'), logo = el.querySelector('.gst__logo'), pin = el.querySelector('.gst__pin'), limb = el.querySelector('.gst__arm > path'), brush = el.querySelector('.gst__brush'), clients = [...el.querySelectorAll('.gst__c > g')], order = [1, 2, 0], bot = el.querySelector('.gst__bot'), part = (c) => el.querySelector(`.gst__${c}`), frame = part('f'), paper = part('p'), grass = part('g'), shelf = part('s');
  const now = { ear: 0.34, long: 58, logo: 1, wide: 270 }, goal = { ...now }, right = [() => { goal.ear = 1; }, () => { goal.long = 176; goal.wide = 402; }, () => { goal.logo = 9.5; }];
  let at0 = 0, round = 0, answer = null, answered = 0, drawn = '', busy = 0, clock = 0;
  const x0 = () => EASEL - now.long / 2 + 14, y0 = TOP + TALL - 76;
  function paint() {
    const key = [now.ear, now.long, now.wide, now.logo].map((v) => v.toFixed(2)).join(); if (key === drawn) return; drawn = key;
    dogs.setAttribute('transform', `translate(${x0().toFixed(1)} ${y0})`); dogs.innerHTML = dog(+now.long.toFixed(1), +now.ear.toFixed(3)); const big = (now.logo - 1) / 8.5; logo.setAttribute('transform', `translate(${lerp(EASEL + now.wide / 2 - 22, EASEL, big).toFixed(1)} ${lerp(TOP + TALL - 20, TOP + TALL / 2, big).toFixed(1)}) scale(${now.logo.toFixed(2)})`);
    for (const [r, more] of [[frame, 9], [paper, 0], [grass, 0], [shelf, 22]]) { r.setAttribute('x', (EASEL - now.wide / 2 - more).toFixed(1)); r.setAttribute('width', (now.wide + 2 * more).toFixed(1)); }
  }
  function decide(yes) { answer = yes; answered = clock; if (yes) { right[round](); busy = clock; } }
  function begin(k, t) { if (k === 0) { Object.assign(goal, { ear: 0.34, long: 58, logo: 1, wide: 270 }); } round = k; at0 = t; answer = null; }
  const spot = () => { const [a, b] = SAID[round][2]; return round === 0 ? [x0() - 2, y0 - 46] : round === 1 ? [EASEL + now.long / 2 - 6, y0 - 4] : [EASEL + now.wide / 2 - 22 + a, TOP + b + TALL - 98]; };

  if (STILL) { right[0](); Object.assign(now, goal); round = 1; }
  const scene = timeline({ el: box, still: 1, frame(t, dt) {
    clock = t; const v = t - at0, asks = v > ASK && (answer === null || t - answered < 0.35);
    if (!STILL && answer === null && v > DECIDE) decide(SAID[round][3]);
    if (!STILL && answer !== null && t - answered > (round === 2 ? REST + (answer ? 0.8 : 0) : NEXT - DECIDE)) begin((round + 1) % 3, t);
    const k = STILL ? 1 : 1 - Math.exp(-dt * 9); for (const n of Object.keys(now)) now[n] += (goal[n] - now[n]) * k; paint();
    says.forEach((s, i) => s.classList.toggle('is-on', i === round && (asks || STILL))); order.forEach((who, n) => clients[n].setAttribute('transform', who === SAID[round][0] && asks ? `translate(0 ${(-Math.abs(Math.sin(v * 8)) * 7).toFixed(1)}) rotate(4)` : `rotate(${(Math.sin(t * 1.4 + n * 2) * 1.6).toFixed(1)})`));
    const [px, py] = spot(), pop = STILL ? 1 : ease((v - 0.35) / 0.2) * (answer === null ? 1 : 1 - ease((t - answered) / 0.3)); pin.setAttribute('transform', `translate(${px.toFixed(1)} ${py.toFixed(1)}) scale(${(pop * (1 + 0.1 * Math.sin(t * 7))).toFixed(3)})`);
    // The brush is never quite still, and goes to where it is needed.
    const work = STILL ? 0 : clamp(1 - (t - busy) / 0.9) * (busy ? 1 : 0), hx = -196 + work * 12 + Math.sin(t * (work ? 26 : 5)) * (work ? 16 : 7), hy = 344 - work * 34 + Math.cos(t * (work ? 21 : 4)) * (work ? 18 : 8); limb.setAttribute('d', arm(-272 + 33, FLOOR + 14 - 78, hx, hy, 82, 1)); brush.setAttribute('transform', `translate(${hx.toFixed(1)} ${hy.toFixed(1)}) rotate(${(-8 - work * 14).toFixed(1)})`);
    bot.setAttribute('transform', `rotate(${(Math.sin(t * 2.5) * 1.5 + work * 3).toFixed(1)})`);
  } });
  const press_ = (yes) => { if (answer !== null) { if (STILL) begin((round + 1) % 3, clock - 1); else return; } decide(yes); if (STILL) scene.redraw(); };
  take.addEventListener('click', () => press_(true)); leave.addEventListener('click', () => press_(false));
  return scene;
}
