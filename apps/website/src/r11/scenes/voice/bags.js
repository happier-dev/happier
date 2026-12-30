// All the shopping in one trip, because nobody walks twice. Both arms are full and get longer and longer: every bag is a question an agent has
// for you. You answer while you walk, and with every answer an agent takes its bag. One you skip stays on your arm; one for later waits with its agent.
// Truth: apps/docs voice/index.mdx "Go through my questions": the Inbox's order, one at a time, repeated, sent on your yes; skip, later, no approvals.
import { arm, arms, figure } from '../../home/scenes/crew/parts.js';
import { STILL, clamp, ease, lerp, outExpo, set, timeline } from '../scene.js';
import { sign } from '../teams/people.js';
import { paintVoice, voice } from './parts.js';

/** Who asks, in which session, what, your two answers, and what you say when nobody presses. */
const ASKED = [
  ['codex', 'Price list', 'with cents, or without?', ['With cents', 'Without'], 1],
  ['claude', 'Newsletter', 'out on Friday, or on Monday?', ['On Friday', 'On Monday'], 0],
  ['opencode', 'Old orders', 'keep them one year, or two?', ['One year', 'Two years'], 2],
  ['antigravity', 'Photo page', 'round pictures, or square?', ['Round', 'Square'], 0],
  ['copilot', 'Opening hours', 'closed on Monday, or on Tuesday?', ['On Monday', 'On Tuesday'], 3],
];
const SKIP = 2, LATER = 3, REST = ['Skip', 'Later, at six'], LOGO = { codex: '#3a3732', claude: '#b4512a', opencode: '#3a3732', antigravity: '#2f5bd8', copilot: '#5b3fa0' };
const answer = (q, i) => (i < SKIP ? ASKED[q][3][i] : REST[i - SKIP]);
/** Seconds for: the question, your answer, the answer once more, your yes. */
const BEAT = [1.5, 0.8, 1.15, 0.6], HOME = 3.2, GROUND = 392, ME = -150, BIG = 1.22, PACE = 118, STREET = 1180;

/** What looks out of each bag. */
const FOOD = ['<path d="M-14-6l-9-52q-2-12 9-13 9 0 10 12l5 53z" fill="#d9954a"/><path d="M-20-52l11-4M-18-38l12-4M-16-24l12-4" stroke="#f3c98a" stroke-width="4" stroke-linecap="round"/>', '<path d="M4-2C-2-30 0-44 8-60M8-2C10-28 16-42 28-54M0-2C-8-26-14-36-24-46" fill="none" stroke="#5f9f55" stroke-width="9" stroke-linecap="round"/>', '<circle cx="-12" cy="-6" r="12" fill="#e2503f"/><circle cx="10" cy="-9" r="13" fill="#e98b2d"/>', '<path d="M-10 0v-34l6-8v-10h12v10l6 8V0z" fill="#e9eef2"/><rect x="-4" y="-56" width="12" height="7" fill="#4a7fd6"/><path d="M-10-22h24v14h-24z" fill="#4a7fd6"/>', '<path d="M-20-2q-4-28 14-38M-12-2q0-24 18-30M-2-2q6-18 20-20" fill="none" stroke="#f2c53d" stroke-width="10" stroke-linecap="round"/>'];
const PAPER = ['#efe2c8', '#f6d9cc', '#e6dcc6', '#d5def5', '#e4d8f3'];
const bag = ([id], i) => `<g class="vbg__b" data-b="${i}">${`<g transform="translate(0 34)">${FOOD[i]}</g>`}<path d="M-13 32Q-15 2 0 0 15 2 13 32" fill="none" stroke="#8a6a44" stroke-width="4"/><path d="M-31 30h62l4 70q0 6-6 6h-58q-6 0-6-6z" fill="${PAPER[i]}"/><path d="M20 30h11l4 70q0 6-6 6h-13z" fill="#000" opacity=".09"/><path d="M-31 30l6 7 6-7 6 7 6-7 7 7 6-7 6 7 6-7 6 7 7-7v9h-62z" fill="#000" opacity=".08"/>${sign(id, -15, 50, 30, LOGO[id])}</g>`;
const WALK = '<path class="vbg__l" fill="none" stroke="#2c3242" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/><path class="vbg__l" fill="none" stroke="#2c3242" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>';
const agent = ([id]) => `<g class="vbg__g"><g>${figure(id)}<path fill="none" stroke="${arms(id).sleeve}" stroke-width="12.600" stroke-linecap="round"/></g><g class="vbg__o"><circle r="21"/><text y="8">?</text></g></g>`;
// One stretch of the street, drawn three times: a hedge with a gate, a tree, a letterbox, and houses behind.
const house = (x, w, h, c) => `<g transform="translate(${x} ${GROUND - 60})"><path d="M0 0v-${h}h${w}V0z" fill="var(--wall-${c})"/><path d="M-14-${h}L${w / 2}-${h + 74} ${w + 14}-${h}z" fill="var(--roof)"/>${[0, 1].map((k) => `<rect x="${24 + k * (w - 90)}" y="-${h - 30}" width="42" height="46" rx="4" fill="var(--pane)"/>`).join('')}</g>`;
const HOUSES = house(40, 200, 150, 'a') + house(330, 170, 190, 'b') + house(610, 220, 140, 'c') + house(930, 170, 176, 'a');
const HEDGE = `<path d="M-8 ${GROUND - 4}v-64q24-22 60-8 26-22 56-4 28-20 58-2 30-18 58 2 28-18 60 0 30-18 58 2 28-18 60-2 22-12 38 8v68zM560 ${GROUND - 4}v-66q22-20 50-6 30-20 58 0 28-20 60-2 28-20 58 0 30-18 60 0 28-20 58 0 30-18 58 0 28-18 60 0 30-18 58 0 26-14 60 4 40-14 40 0v70z" fill="var(--hedge)"/><g stroke="var(--fence)" stroke-width="9" stroke-linecap="round"><path d="M456 ${GROUND - 6}v-88M546 ${GROUND - 6}v-88"/><path d="M476 ${GROUND - 12}v-60M494 ${GROUND - 12}v-66M512 ${GROUND - 12}v-66M528 ${GROUND - 12}v-60M468 ${GROUND - 34}h68" stroke-width="7"/></g><g transform="translate(860 ${GROUND - 40})"><path d="M-6 0v-100h12V0z" fill="var(--bark)"/><circle cy="-138" r="58" fill="var(--leaf)"/><circle cx="-42" cy="-108" r="34" fill="var(--leaf)"/><circle cx="42" cy="-108" r="36" fill="var(--leaf)"/></g>`;
const DOOR = `<g class="vbg__d"><path d="M-150 ${GROUND - 6}V${GROUND - 276}h420v270z" fill="var(--wall-c)"/><path d="M-190 ${GROUND - 272}L60 ${GROUND - 330} 310 ${GROUND - 272}z" fill="var(--roof)"/><path d="M0 ${GROUND - 6}v-208q0-10 10-10h110q10 0 10 10v208z" fill="#ffd98f"/><g transform="translate(66 ${GROUND - 6}) scale(.8)"><path d="M-26 0q-6-46 20-54 34 4 28 54z" fill="#5c534b"/><circle cx="-6" cy="-62" r="19" fill="#5c534b"/><path d="M-22-72l2-18 12 10M10-72l-2-18-12 10z" fill="#5c534b"/><path d="M22-6q26-4 22-30" fill="none" stroke="#5c534b" stroke-width="8" stroke-linecap="round"/><circle cx="-13" cy="-63" r="3" fill="#ffe9a8"/><circle cx="1" cy="-63" r="3" fill="#ffe9a8"/></g><g class="vbg__p"><path d="M0 ${GROUND - 6}v-208q0-10 10-10h110q10 0 10 10v208z" fill="#c9503c"/><circle cx="112" cy="${GROUND - 128}" r="6" fill="#ffd98f"/><rect x="26" y="${GROUND - 198}" width="78" height="54" rx="5" fill="#ffd98f"/></g><path d="M-14 ${GROUND - 6}h158v10h-158z" fill="var(--fence)"/></g>`;

const first = `${ASKED[0][1]} asks: ${ASKED[0][2]}`;
export const html = `<div class="vbg"><div class="vbg__s"><svg class="vbg__v" viewBox="-1000 0 2000 460" aria-hidden="true"><g class="vbg__h">${[0, 1, 2].map((k) => `<g transform="translate(${k * STREET} 0)">${HOUSES}</g>`).join('')}</g><path d="M-3000 ${GROUND - 6}h6000v74h-6000z" fill="var(--path)"/><g class="vbg__f">${[0, 1, 2].map((k) => `<g transform="translate(${k * STREET} 0)">${HEDGE}</g>`).join('')}</g>${DOOR}
    ${ASKED.map(agent).join('')}<g class="vbg__m">${WALK}<g class="vbg__t"><path class="vbg__a" fill="none" stroke="${arms('maya').sleeve}" stroke-width="15" stroke-linecap="round"/>${figure('maya', { legs: false })}<circle cx="-23" cy="-180" r="5" fill="#fff"/></g></g>${ASKED.map(bag).join('')}</svg>
    <p class="vbg__q">${voice(34)}<span>${first}</span></p><p class="vbg__y">${ASKED[0][3][1]}.</p></div>
  <div class="v-keys vbg__k" role="group" aria-label="Your answer">${[...ASKED[0][3], ...REST].map((x) => `<button type="button">${x}</button>`).join('')}</div><p class="vbg__n" aria-live="polite">Five questions on your arms.</p></div>`;

export function mount(host) {
  const el = host.querySelector('.vbg'), all = (s) => [...el.querySelectorAll(s)], q$ = (s) => el.querySelector(s), bags = all('.vbg__b'), guys = all('.vbg__g'), legs = all('.vbg__l'), torso = q$('.vbg__t'), me = q$('.vbg__m'), sleeve = q$('.vbg__a'), front = q$('.vbg__f'), back = q$('.vbg__h'), door = q$('.vbg__d'), leaf = q$('.vbg__p'), ask = q$('.vbg__q span'), box = q$('.vbg__q'), say = q$('.vbg__y'), note = q$('.vbg__n'), buttons = all('.v-keys button'), n = (v) => v.toFixed(1);
  paintVoice(el);
  /** Which question, how far it is said, since when; what you said to each and when; how far you have walked, and what your arms carry. */
  let q = 0, beat = 0, since = 0, said = [], gone = [], way = 0, load = 5, waits = false, clock = 0, small = innerWidth < 820; addEventListener('resize', () => { small = innerWidth < 820; });
  const over = () => q === ASKED.length, count = (i) => said.slice(0, q).filter((x) => x === i).length;
  function next() {
    since = 0; beat += 1; if (beat === 1) said[q] ??= ASKED[q][4]; if (beat === 2 && said[q] >= SKIP) beat = BEAT.length; if (beat < BEAT.length) return;
    gone[q] = { at: clock, way }; beat = 0; q += 1;
  }
  function again() { q = 0; beat = 0; since = 0; said = []; gone = []; waits = false; }
  /** Where agent i is: it comes towards you, walks beside you, and leaves with its bag. */
  function place(i) {
    if (i === q && !over()) return lerp(640, 226, STILL ? 1 : outExpo((beat ? 9 : since) / 0.9)); if (i > q) return 2000; if (STILL) return said[i] < SKIP ? 226 + (q - i) * 180 : -80 - (q - i) * 180;
    const v = clock - gone[i].at; return said[i] < SKIP ? 226 + v * 60 + v * v * 420 : 226 - (way - gone[i].way);
  }
  function paint() {
    const done = over(), open = ASKED.map((_, i) => i).filter((i) => i >= q || said[i] === SKIP), still = STILL || (done && since > 1.1), step = still ? 0 : clock * 7.4, bob = Math.abs(Math.sin(step)) * 5, x = ME * (small ? 0.5 : 1);
    // The more you carry, the longer your arms.
    const low = -124 + load * 6.4 - bob, tilt = Math.sin(step) * 2.2, hand = [[-66, low], [66, low]];
    me.setAttribute('transform', `translate(${x} ${GROUND + 14}) scale(${BIG})`); torso.setAttribute('transform', `translate(0 ${n(-bob + load * 1.4)}) rotate(${n(tilt)})`); sleeve.setAttribute('d', `M-28-130Q-56-116 ${hand[0].map(n).join(' ')}M28-130Q56-116 ${hand[1].map(n).join(' ')}`);
    legs.forEach((l, k) => { const s = Math.sin(step + k * Math.PI), up = Math.max(0, Math.cos(step + k * Math.PI)) * (still ? 0 : 12), hip = k ? 10 : -11; l.setAttribute('d', `M${hip} ${n(-84 - bob)}L${n(hip + s * 13)} ${n(-44 - up * 0.6)} ${n(hip + s * 26)} ${n(-9 - up)}h7`); });
    guys.forEach((g, i) => { const at = place(i), there = at > -900 && at < 1000 && i <= q; g.style.display = there ? '' : 'none'; if (!there) return; const v = i < q ? clock - gone[i].at : 0, took = i < q && said[i] < SKIP, hop = STILL ? 0 : Math.abs(Math.sin(clock * 9 + i)) * (took ? 16 : i < q ? 0 : 5); g.setAttribute('transform', `translate(${n(x + at)} ${n(GROUND - hop)})`); g.at = [x + at, GROUND - hop]; const mine = i < q && said[i] !== SKIP; g.firstElementChild.lastElementChild.setAttribute('d', `${arm(-32, -74, mine ? -30 : -48, mine ? -62 : -40, 62, -1)}${arm(32, -74, mine ? 30 : 48, mine ? -62 : -40, 62, 1)}`); const mark = i < q ? { [SKIP]: '…', [LATER]: '18:00' }[said[i]] ?? '✓' : '?', o = g.lastElementChild; set(o.lastElementChild, mark); o.dataset.k = i < q ? (took ? 'yes' : 'open') : 'ask'; o.firstElementChild.setAttribute('r', mark.length > 3 ? 34 : 21); o.setAttribute('transform', `translate(0 ${n(-208 - Math.sin(clamp(v * 4) * Math.PI) * 14)})`); });
    // Bags hang on your hands, and fly to whoever's they are.
    const slot = { 0: [0, -40], 1: [1, -10], 2: [0, 30], 3: [1, 42], 4: [0, -7] };
    bags.forEach((b, i) => { const [side, dx] = slot[i], alone = open.filter((k) => slot[k][0] === side).length === 1, sway = still ? 0 : Math.sin(step * 0.5 + i) * 5, home = [x + hand[side][0] * BIG + (alone ? 0 : dx), GROUND + 12 + hand[side][1] * BIG]; let to = home, k = 0, turn = sway; if (i < q && said[i] !== SKIP) { const a = guys[i]; if (a.style.display === 'none') { b.style.display = 'none'; return; } k = STILL ? 1 : ease((clock - gone[i].at) / 0.34); to = [lerp(home[0], a.at[0], k), lerp(home[1], a.at[1] - 96, k) - Math.sin(k * Math.PI) * 60]; turn = lerp(sway, 0, k); } b.style.display = ''; b.setAttribute('transform', `translate(${n(to[0])} ${n(to[1])}) rotate(${n(turn)}) scale(${lerp(1.02, 0.84, k).toFixed(3)})`); });
    front.setAttribute('transform', `translate(${n(-1100 - (way % STREET))} 0)`); back.setAttribute('transform', `translate(${n(-1100 - ((way * 0.45) % STREET))} 0)`);
    const near = done ? ease(since / 1.1) : 0; door.style.display = done ? '' : 'none'; door.setAttribute('transform', `translate(${n(lerp(1300, small ? 60 : 130, near))} 0)`); leaf.setAttribute('transform', `translate(0 0) scale(${lerp(1, 0.16, STILL ? 1 : ease((since - 1.2) / 0.4)).toFixed(3)} 1)`);
    const [, who, what] = ASKED[Math.min(q, 4)], mine = said[q], sent = q - count(SKIP) - count(LATER), end = `That’s all. ${['Nothing', 'One', 'Two', 'Three', 'Four', 'Five'][sent]} sent${count(SKIP) ? `, ${count(SKIP) > 1 ? count(SKIP) : 'one'} still open` : ''}${count(LATER) ? `, ${count(LATER) > 1 ? count(LATER) : 'one'} at six` : ''}.`;
    set(ask, done ? end : beat < 2 ? `${who} asks: ${what}` : `${answer(q, mine)}. Shall I send it?`); if (!done) set(say, beat === 3 ? 'Yes.' : `${answer(q, mine ?? 0)}.`); say.toggleAttribute('data-on', !done && (beat === 1 || beat === 3)); box.toggleAttribute('data-on', true);
    set(note, done ? 'Home. In one trip.' : [`Five questions on your arms.`, 'Four to go.', 'Three to go.', 'Two to go.', 'The last one.'][q]);
    buttons.forEach((b, i) => { set(b, done ? answer(0, i) : answer(q, i)); b.setAttribute('aria-pressed', String(!done && mine === i)); });
  }
  if (STILL) while (q < 3) next();
  const scene = timeline({ el, frame(_, dt) {
    clock += dt; since += dt; const stop = over() && since > 1.1; if (!STILL && !stop) way += dt * PACE * (over() ? 3.4 : 1);
    if (over()) { if (since > HOME) again(); } else if (!STILL && since > (waits && !beat ? 9 : BEAT[beat])) next();
    const want = ASKED.filter((_, i) => i >= q || said[i] === SKIP).length; load = STILL ? want : lerp(load, want, 1 - Math.exp(-dt * 7)); paint();
  } });
  buttons.forEach((b, i) => { b.onclick = () => { if (over()) again(); waits = true; said[q] = i; beat = 0; next(); if (STILL) { const now = q; while (q === now) next(); } scene.redraw(); }; });
}
