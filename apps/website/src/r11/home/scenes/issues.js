// Twelve people have seen something in the lake, and each of them has seen it: humps, arms, a boot. Look under the water, and it is three.
// Each has a small trouble of its own; one agent goes down to each, and when the trouble is over, everything above it goes under, too.
import { head } from '../../scenes/markup.js';
import { STILL, TAU, ease, set, timeline } from '../../scenes/scene.js';
import { sign } from '../../scenes/teams/people.js';
import { at, figure, stage } from './crew/parts.js';

const H = 556, TOP = 190; // the drawing's height, and where the water begins
/** Seconds: somebody looks under the water, the agents go down, each trouble is over, once more. */
const AT = { look: 2.5, dive: 3.9, fixed: [5.3, 5.8, 6.3], end: 10.4 };
/** Every report: where it stands on the water, where it came from, and whose it is (the snake, the octopus, the long neck). */
const REPORTS = [[-584, 'sentry', 0], [-496, 'github', 0], [-408, 'linear', 0], [-320, 'github', 0], [-232, 'sentry', 0], [-56, 'jira', 1], [18, 'github', 1], [130, 'posthog', 1], [204, 'linear', 1], [282, 'github', 2], [430, 'sentry', 2], [586, 'gitlab', 2]];
const TINT = { sentry: '#4b3a78', github: '#24292f', linear: '#5e6ad2', jira: '#1f6fe0', posthog: '#c94a1e', gitlab: '#d8542a' };
const SAYS = [['maya', -470, 158, ['Five snakes!', 'Oh. One snake.']], ['jonas', 470, 150, ['And a dragon!', 'With a boot.']]];
const COUNT = ['12 reports', '12 reports, 3 problems', '3 fixed, 12 reports closed'], DO = ['Look under the water', 'Send an agent to each', 'Look again'];

const line = (cls, w, stroke, d = '') => `<path class="${cls}" d="${d}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const eye = (x, y, r = 11) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#fff"/><circle class="lak__pu" cx="${x}" cy="${y}" r="${r * 0.5}" fill="#1b1a22"/>`;
const mouth = (x, y, w, ink = '#1b1a22') => `<path class="lak__sad" d="M${x - w} ${y + 5}q${w} ${-w * 0.9} ${w * 2} 0" fill="none" stroke="${ink}" stroke-width="4" stroke-linecap="round"/><path class="lak__glad" d="M${x - w} ${y}q${w} ${w * 1.1} ${w * 2} 0" fill="none" stroke="${ink}" stroke-width="4" stroke-linecap="round"/>`;

/** The snake's back: a wave with five humps out of the water. `calm` 0 to 1 lays it flat, further down. */
const HUMP = 88, FIRST = -628;
const back = (t, calm) => { let d = ''; for (let i = 0; i <= 66; i++) { const x = FIRST - 22 + i * 7.6, y = TOP + 42 + calm * 74 - Math.cos(((x - FIRST) / HUMP) * TAU) * 62 * (1 - calm * 0.62) + Math.sin(t * 2.4 + x * 0.02) * 5; d += `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`; } return d; };
/** An arm of the octopus: from its body up to a tip that curls, or gone down again. */
const ARMS = [[-60, -96, -1], [-22, -22, -1], [40, 82, 1], [70, 150, 1]];
const limb = ([from, to, turn], i, t, calm) => { const x = to + 14 * Math.sin(t * 1.9 + i * 1.7), y = TOP + 10 + calm * 176 + Math.sin(t * 2.6 + i * 2) * 7; return `M${28 + from * 0.7} 410C${from + 10} ${334 + calm * 50} ${x + turn * -14} ${y + 86} ${x} ${y + 14}q${turn * 6} -30 ${turn * 26} -20q${turn * 14} 12 ${turn * -2} 22`; };

const SNAKE = `<g class="lak__m" data-m="0">${line('lak__back', 46, '#6fb04c', back(0, 0))}${line('lak__spots', 10, '#a8d67a')}<g class="lak__knot"><path d="M-446 272c-58 8-62 80-6 84s66-70 16-92-84 20-60 62" fill="none" stroke="#457d2b" stroke-width="50" stroke-linecap="round"/><path d="M-446 272c-58 8-62 80-6 84s66-70 16-92-84 20-60 62" fill="none" stroke="#6fb04c" stroke-width="40" stroke-linecap="round"/><path d="M-446 272c-58 8-62 80-6 84s66-70 16-92" fill="none" stroke="#a8d67a" stroke-width="7" stroke-linecap="round" stroke-dasharray="1 20"/></g><g class="lak__face"><path d="M-168 268c0-34 28-46 56-46 34 0 56 18 56 44 0 28-26 42-58 42-30 0-54-10-54-40z" fill="#6fb04c"/>${eye(-116, 248)}${eye(-88, 248)}${mouth(-94, 276, 15)}</g></g>`;
const OCTOPUS = `<g transform="translate(40 -44)"><g class="lak__m" data-m="1">${line('lak__low', 26, '#c95f92', 'M-20 470c-60 6-84 40-120 18M10 480c-30 40-70 40-84 74M50 482c20 40 54 46 74 76M80 466c50 4 76 44 116 22')}${ARMS.map((a, i) => line('lak__arm', 26, '#dd74a6', limb(a, i, 0, 0))).join('')}<path d="M-54 420c0-66 36-96 84-96s86 30 86 96c0 58-36 74-86 74s-84-16-84-74z" fill="#dd74a6"/><path d="M-28 400c4-34 22-50 46-54" fill="none" stroke="#f3b3cf" stroke-width="10" stroke-linecap="round"/>${eye(8, 418, 14)}${eye(56, 418, 14)}${mouth(32, 452, 17)}<g class="lak__bucket"><path d="M-46 322h152l-14 112q-62 18-124 0z" fill="#d8483b"/><path d="M-48 312h156v18H-48z" fill="#b5362b"/><path d="M-28 346l8 76" stroke="#f08a7e" stroke-width="9" stroke-linecap="round"/></g></g></g>`;
const BOOT = '<g class="lak__boot"><path d="M548 128h44v44c22 2 40 10 42 30h-86z" fill="#5b4230"/><path d="M544 200h94v12h-94z" fill="#33251b"/><path d="M546 124h48v14h-48z" fill="#7b5b44"/><path d="M572 152h18M572 164h18" stroke="#e8d9b8" stroke-width="3" stroke-linecap="round"/></g>';
const NECK = `<g transform="translate(-26 0)"><g class="lak__m" data-m="2"><path d="M556 336c40-16 26-80 20-150" fill="none" stroke="#4d86c6" stroke-width="28" stroke-linecap="round"/><path d="M392 400l-32 62q30 10 54-34zM516 402l24 66q-36 4-54-42z" fill="#3b6fa8"/><path d="M352 336c0-60 36-166 100-166s120 90 122 160c0 56-54 86-114 86s-108-24-108-80z" fill="#4d86c6"/><path d="M390 364c20 34 110 40 146 4" fill="none" stroke="#a9cdf0" stroke-width="12" stroke-linecap="round"/><path d="M384 340c-34-60-54-120-62-216" fill="none" stroke="#4d86c6" stroke-width="42" stroke-linecap="round"/><path d="M352 100c0-26-24-36-48-34-34 2-62 16-62 38s26 28 58 28 52-8 52-32z" fill="#4d86c6"/><path d="M330 68l6-20M312 66l0-20" stroke="#4d86c6" stroke-width="9" stroke-linecap="round"/>${eye(306, 88)}${mouth(274, 108, 12)}${BOOT}</g></g>`;

const buoy = ([x, from], i) => `<g transform="translate(${x} ${TOP + 8})"><g class="lak__r" style="--i:${i}"><path d="M-17 4h34l-6 16h-22z" fill="#e8543f"/><path d="M0 4v-12" stroke="#4a4038" stroke-width="4"/><circle cy="-24" r="18" fill="#fffaf0"/>${sign(from, -11, -35, 22, TINT[from])}<circle class="lak__c" cy="-24" r="18" fill="#2f9a63"/><path class="lak__ok" d="M-8-24l6 6 11-12" fill="none" stroke="#fff" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></g></g>`;
const pine = (x, y, k) => `<path transform="translate(${x} ${y}) scale(${k})" d="M0-92l24 38H12l20 34H-32l20-34h-12zM-5-20H5V0H-5z" fill="var(--pine)"/>`;
const SHORE = `<path d="M-1000 ${TOP - 34}Q-820 60-640 104T-300 92 40 116 380 80 700 108t300-30v160h-2000z" fill="var(--far)"/><path d="M-1000 ${TOP - 26}Q-700 ${TOP - 62}-420 ${TOP - 30}T220 ${TOP - 34} 1000 ${TOP - 40}v90h-2000z" fill="var(--near)"/>${[[-930, 1.1], [-880, 0.8], [-770, 1], [-300, 0.55], [-262, 0.75], [214, 0.7], [246, 0.5], [712, 0.8], [780, 1.15], [850, 0.8], [940, 1.2]].map(([x, k]) => pine(x, TOP - 26, k)).join('')}${SAYS.map(([who, x, y]) => `<g transform="translate(${x} ${y}) scale(.42)">${figure(who)}</g>`).join('')}`;
/** An agent with a diving glass over its head and a line up to the surface. */
const DIVERS = [['claude', -540, 370], ['codex', 226, 350], ['antigravity', 598, 344]];
const diver = ([id, x, y], i) => `<g class="lak__d" data-d="${i}" style="--i:${i}"><path d="M${x} ${y - 100}V${TOP}" stroke="#fff" stroke-width="3" opacity=".8"/><path d="M${x - 15} ${TOP - 4}a15 13 0 0 1 30 0z" fill="#e8543f"/><path d="M${x - 15} ${TOP - 3}h30l-4 9h-22z" fill="#fffaf0"/><g transform="translate(${x} ${y}) scale(.62)">${figure(id)}<rect x="-56" y="-170" width="112" height="92" rx="44" fill="#d9f3f7" opacity=".28"/><path d="M-32-146q8-12 24-14" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round" opacity=".8"/><path class="lak__hand" d="M${i === 1 ? -34 : i ? -34 : 34}-74q${i ? -34 : 34} 0 ${i ? -44 : 44}-24" fill="none" stroke="${['#e5794e', '#e9e4d8', '#6f92f5'][i]}" stroke-width="13" stroke-linecap="round"/></g></g>`;
const WATER = `<path class="lak__w" d="M-1000 ${TOP + 12}q31-14 62 0t62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0 62 0V${H + 900}h-2100z" fill="var(--deep)"/>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'Twelve reports. It’s only three problems.', p: 'Hand over the whole pile. What is about the same thing goes to one agent, and each problem is taken care&nbsp;of.' })}
  ${stage('lak', H, `${SHORE}<path d="M-1000 ${TOP}h2000v${H + 700}h-2000z" fill="var(--clear)"/>${SNAKE}${OCTOPUS}${NECK}${DIVERS.map(diver).join('')}${WATER}${REPORTS.map(buoy).join('')}`,
    SAYS.map(([, x, y, words]) => `<p class="lak__s" style="${at(x, y - 104)}">${words[0]}</p>`).join(''))}
  <div class="lak__do"><p><b>${COUNT[0]}</b></p><button type="button" class="act">${DO[0]}</button></div>`;

export function mount(el) {
  const box = el.querySelector('.lak'), beasts = [...box.querySelectorAll('.lak__m')], reports = [...box.querySelectorAll('.lak__r')], divers = [...box.querySelectorAll('.lak__d')], says = [...box.querySelectorAll('.lak__s')], total = el.querySelector('.lak__do b'), button = el.querySelector('button');
  const snake = box.querySelector('.lak__back'), spots = box.querySelector('.lak__spots'), limbs = [...box.querySelectorAll('.lak__arm')], flag = (node, name, on) => { if (node.hasAttribute(name) !== on) node.toggleAttribute(name, on); };
  /** `now` runs like the timeline's own clock, but waits for you before each step once you have pressed. */
  let now = STILL ? AT.look : 0, held = false;
  const scene = timeline({ el: box, frame(t, dt) {
    const stop = now < AT.look ? AT.look : now < AT.dive ? AT.dive : AT.end; now += dt; if (held && now > stop) now = stop - 0.001; else if (now >= AT.end) now = 0;
    const under = now >= AT.look, done = AT.fixed.map((s) => now >= s), calm = AT.fixed.map((s) => ease((now - s) / 0.9)), step = done.every(Boolean) ? 2 : Number(under);
    flag(box, 'data-under', under); flag(box, 'data-dive', now >= AT.dive);
    beasts.forEach((b, i) => flag(b, 'data-fixed', done[i])); divers.forEach((d, i) => flag(d, 'data-fixed', done[i])); reports.forEach((r, i) => flag(r, 'data-fixed', done[REPORTS[i][2]]));
    snake.setAttribute('d', back(t, calm[0])); spots.setAttribute('d', back(t, calm[0])); limbs.forEach((l, i) => l.setAttribute('d', limb(ARMS[i], i, t, calm[1])));
    says.forEach((p, i) => { flag(p, 'data-on', STILL || (now > 0.2 + i * 0.7 && now < AT.dive)); set(p, SAYS[i][3][Number(under)]); });
    set(total, COUNT[step]); set(button, DO[step]);
  } });
  button.onclick = () => {
    held = true; total.parentElement.setAttribute('aria-live', 'polite');
    now = now < AT.look ? AT.look : now < AT.dive ? (STILL ? AT.end - 0.1 : AT.dive) : STILL ? AT.look : 0; scene.redraw();
  };
}
