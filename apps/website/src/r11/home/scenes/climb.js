// You fell asleep on the sofa and woke up in your bed; everybody has been carried like that. Here agents carry the bed up a mountain through the
// night. Each try is timed. A ledge that is faster is kept, anything else slides back to the last good one, and the tea on the blanket has to
// stay in its cup: a try that is fast and breaks something goes back, too. How far up you wake is what you asked for.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, hash, lerp, press, set, timeline } from '../../scenes/scene.js';
import { arm, figure } from './crew/parts.js';

/** The ledges, from the sofa's height to the top: seconds the page takes there. The first four tries that help lead from one to the next. */
const LEDGES = [3.4, 2.9, 2.5, 2.1, 1.8], X = (k) => -520 + k * 236, Y = [562, 468, 372, 272, 174], HALF = 66;
/** Every try of the night: what was measured, and what stopped it. A try is kept if it is the fastest so far and nothing broke. */
const TRIES = [[2.9], [3.1], [2.5], [2.7], [2.6], [2.1], [1.9, 'payments failed'], [2.2], [1.8], [1.9], [2.0], [1.8]];
const GOALS = [3, 2, 1], NIGHT = 0.95, REST = 4.2, DOWN = 0.9;
/** The night for one goal: each try with the best before it, until one is under the goal or there are no more. */
export function night(goal) {
  const out = []; let best = LEDGES[0];
  for (const [took, broke] of TRIES) { if (best < goal) break; const kept = took < best && !broke; out.push({ took, broke, kept, from: LEDGES.indexOf(best) }); if (kept) best = took; }
  return { tries: out, best };
}
const sec = (v) => v.toFixed(1), WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const morning = ({ tries, best }, goal) => (best < goal ? `The page loads in ${sec(best)} instead of 3.4 seconds. ${WORDS[tries.length]} ${tries.length > 1 ? 'tries' : 'try'}, ${WORDS[tries.filter((x) => x.kept).length].toLowerCase()} helped, and payments still work.` : `Not there yet. ${sec(best)} is the best so far and stays. Tonight it begins somewhere else.`);

const ground = (x) => { const k = clamp((x + 520) / 236, 0, 4), i = Math.min(3, Math.floor(k)), a = X(i) + HALF, b = X(i + 1) - HALF; return x > X(4) + HALF ? Y[4] + (x - X(4) - HALF) * 0.62 : lerp(Y[i], Y[i + 1], clamp((x - a) / (b - a))); };
const edge = LEDGES.map((_, k) => `L${X(k) - HALF} ${Y[k]}L${X(k) + HALF} ${Y[k]}`).join('');
const pine = (x, y, k) => `<path transform="translate(${x} ${y}) scale(${k})" d="M0-96L22-58H11L32-26H16L40 6H-40L-16-26H-32L-11-58H-22z"/>`;
const ROCK = `<path d="M-1000 600L-790 556L-660 572${edge}L640 262L720 244L850 372L1000 420V800H-1000z" fill="var(--rock)"/><path d="${LEDGES.map((_, k) => `M${X(k) - HALF} ${Y[k] + 6}l-${k ? 62 : 90} ${k ? 62 : 40} 74 ${70 + k * 14} -6 ${50 + k * 30} 60-${76 + k * 26} -30-${54 + k * 12} 44-46z`).join('')}M720 244l-60 90 50 60-20 90 80-110-24-60z" fill="var(--rock-2)"/><path d="M${LEDGES.map((_, k) => `${X(k) - HALF} ${Y[k]}h${HALF * 2}v9l-30 9-28-6-34 11-40-8z`).join('M')}" fill="var(--grass)"/>`;
const FRONT = `<path d="M-1000 590Q-700 566-420 628T160 640Q480 610 1000 566V800H-1000z" fill="var(--front)"/><g fill="var(--front)">${[[-940, 590, 1.1], [-880, 594, 0.8], [-760, 592, 1.2], [-690, 596, 0.7], [560, 612, 0.8], [620, 606, 1.2], [690, 600, 0.9], [800, 594, 1.3], [880, 588, 0.9], [960, 584, 1.2]].map(([x, y, k]) => pine(x, y, k)).join('')}</g>`;
const FAR = '<path d="M-1000 520L-820 330L-700 420L-520 240L-380 380L-250 300L-60 470L160 330L330 440L520 260L700 400L860 280L1000 380V800H-1000z" fill="var(--far)"/><path d="M-520 240l-52 60 34-8 20 22 26-24 22 8zM-820 330l-44 48 28-6 18 16 22-20 18 4zM860 280l-44 46 30-6 16 18 22-22 22 6z" fill="var(--snow)"/>';
const STARS = Array.from({ length: 110 }, (_, i) => { const x = hash(i, 1) * 2000 - 1000, y = hash(i, 2) * 560 - 260; return Math.abs(x) < 610 && y < 110 ? '' : `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${(1 + hash(i, 3) * 1.7).toFixed(1)}"/>`; }).join('');
const cloud = (x, y, k, i) => `<g class="ncl__cloud" transform="translate(${x} ${y}) scale(${k})"><path d="M-90 22a26 26 0 0 1 4-50 40 40 0 0 1 74-16 34 34 0 0 1 58 12 28 28 0 0 1 34 54z" fill="var(--cloud)"/></g>`;
/** A flag on every ledge that was kept; the top one stands beside the bed, where you see it when you wake. */
const flag = (k) => { const last = k === LEDGES.length - 1, x = last ? X(k) + HALF + 46 : X(k) - HALF + 14; return `<g class="ncl__flag" transform="translate(${x} ${ground(x).toFixed(0)}) scale(${last ? 1.25 : 1})"><g><path d="M0 4v${last ? -104 : -70}" stroke="#f0dcb4" stroke-width="5" stroke-linecap="round"/><g${last ? ' transform="translate(0 -36)"' : ''}><path d="M0-68h62l-10 15 10 15H0z" fill="${last ? '#ffd257' : '#f4efe4'}"/><text x="26" y="-46.500">${sec(LEDGES[k])} s</text></g></g></g>`; };
const SLIPPERS = [0, 34].map((x) => `<path transform="translate(${X(0) + 14 + x} ${Y[0]})" d="M-13 0h26q5-1 3-6-2-5-8-5-5-6-11-3l-12 9z" fill="#f08aa0"/><circle cx="${X(0) + 23 + x}" cy="${Y[0] - 10}" r="4.500" fill="#fff4dc"/>`).join('');

/** The bed, on the heads of its carriers: 0,0 is the middle under its frame. */
const PATCH = ['#ee6c4d', '#f5b83d', '#4fa3a5', '#f7e9d2', '#7a6fd0', '#ee6c4d', '#4fa3a5', '#f5b83d'].map((c, i) => `<path d="M${-44 + (i % 4) * 32} ${i > 3 ? -30 : -52}h32v22h-32z" fill="${c}"/>`).join('');
const FACE = '<circle r="19" fill="#e0a87e"/><path d="M-19-3C-20-26 20-27 19-3 8-10-8-10-19-3z" fill="#3b2a20"/>', CAP = '<path d="M-20-7C-18-30 16-34 21-8z" fill="#7a6fd0"/><path d="M-6-28C-24-44-44-30-46-6-34-20-20-20-8-18z" fill="#7a6fd0"/><circle cx="-46" cy="-3" r="7" fill="#fff4dc"/><path d="M-21-6q21-9 43-1" fill="none" stroke="#fff4dc" stroke-width="8" stroke-linecap="round"/>';
const BED = `<path d="M-98 0v-74q0-14 14-14t14 14V0M100 0v-40q0-11-11-11t-11 11V0" fill="#a8653a"/><rect x="-98" y="-14" width="198" height="15" rx="6" fill="#8b4f2b"/><rect x="-80" y="-32" width="166" height="20" rx="9" fill="#fffaf0"/>
  <g class="ncl__asleep"><path d="M-80-36q2-20 24-20t22 22z" fill="#fff"/><g transform="translate(-52 -48) rotate(-62)">${FACE}<path d="M-10 4q4 4 8 0M4 4q4 4 8 0" fill="none" stroke="#2a1d18" stroke-width="2.600" stroke-linecap="round"/><circle class="ncl__snore" cx="1" cy="12" r="3" fill="#7a2f2a"/>${CAP}</g></g>
  <g class="ncl__awake"><path d="M-70-34q0-42 22-42t22 42z" fill="#fff4dc"/><path d="M-62-62l-22-44M-34-62l22-44" stroke="#fff4dc" stroke-width="13" stroke-linecap="round"/><circle cx="-85" cy="-108" r="7" fill="#e0a87e"/><circle cx="-11" cy="-108" r="7" fill="#e0a87e"/><g transform="translate(-48 -92)">${FACE}<circle cx="-7" cy="1" r="2.600" fill="#2a1d18"/><circle cx="7" cy="1" r="2.600" fill="#2a1d18"/><path d="M-8 7q8 11 16 0z" fill="#7a2f2a"/>${CAP}</g></g>
  <g class="ncl__quilt"><path d="M-46-14v-26q4-22 40-18 46 6 60-2 32-6 34 18v28z" fill="#ee6c4d"/><g clip-path="url(#ncl-q)">${PATCH}</g></g>
  <g class="ncl__cup"><path d="M-15 0h30l-4 4h-22z" fill="#fff"/><path d="M-11-17h22q1 17-7 17h-8q-8 0-7-17zM11-14q10 0 7 7-3 5-10 3" fill="#fff" stroke="#d8cdb8" stroke-width="1.500"/><path class="ncl__tea" d="M-9-15h18v3H-9z" fill="#a4592a"/><path class="ncl__steam" d="M-4-22q-4-6 0-11M4-22q-4-6 0-11" fill="none" stroke="#fff" stroke-width="2.400" stroke-linecap="round" opacity=".7"/></g><path class="ncl__spill" d="M0 0q14-10 26 4M2 4q18-2 22 18M-2-4q10-22 30-16" fill="none" stroke="#c4763c" stroke-width="6" stroke-linecap="round"/>`;
const CREW = ['codex', 'claude', 'antigravity'], AT = [-64, 0, 64], SIZE = 0.5;
const carrier = (who) => `<g class="ncl__c"><g transform="scale(${SIZE})"><path class="ncl__legs" fill="none" stroke="#2c2f45" stroke-width="17" stroke-linecap="round" d="M-14-26V-6M14-26V-6"/>${figure(who, { legs: false })}<path d="${arm(-32, -74, -46, -176, 104, -1)}${arm(32, -74, 46, -176, 104)}" fill="none" stroke="${{ codex: '#e9e4d8', claude: '#e5794e', antigravity: '#6f92f5' }[who]}" stroke-width="12.600" stroke-linecap="round"/></g></g>`;
const DEFAULT = 1;

export const html = ({ id, more }) => `${head({ id, more, h2: 'Go to bed with a slow page. Wake&nbsp;up with a fast&nbsp;one.', p: 'Start a hill climb before you go to sleep. Your agents try something, measure how long the page takes to load, keep what makes it faster and take back what doesn’t. All&nbsp;your&nbsp;checks have to&nbsp;pass.' })}
  <div class="ncl"><i class="ncl__dawn" aria-hidden="true"></i><svg viewBox="-1000 0 2000 700" aria-hidden="true"><defs><clipPath id="ncl-q"><path d="M-46-14v-26q4-22 40-18 46 6 60-2 32-6 34 18v28z"/></clipPath></defs>
    <g class="ncl__stars" fill="#fff">${STARS}</g><g class="ncl__moon"><circle r="34" fill="#fff3cf"/><circle cx="13" cy="-8" r="29" fill="var(--sky)"/></g><g class="ncl__sun"><circle r="92" fill="#ffd257" opacity=".3"/><circle r="58" fill="#ffd257"/></g>${FAR}${cloud(-300, 300, 1.2)}${cloud(620, 330, 1.5)}${cloud(100, 200, 0.8)}
    <g class="ncl__w">${ROCK}${SLIPPERS}${LEDGES.map((_, k) => flag(k)).join('')}<g class="ncl__dust" fill="var(--rock-2)">${'<circle r="8"/>'.repeat(5)}</g>${CREW.map(carrier).join('')}<g class="ncl__bed">${BED}</g><g class="ncl__tag"><rect x="-43" y="-23" width="86" height="40" rx="12"/><path d="M-7 16h14l-7 9z"/><text y="5"></text></g></g><g class="ncl__front">${FRONT}</g></svg>
    <div class="ncl__say"><p>${morning(night(GOALS[DEFAULT]), GOALS[DEFAULT])}</p><div role="group" aria-label="Wake me when it loads in"><span aria-hidden="true">Wake me when it loads in</span>${GOALS.map((g, i) => `<button type="button" aria-pressed="${i === DEFAULT}">under ${g} s</button>`).join('')}</div></div></div>`;

export function mount(el) {
  const q = (s) => el.querySelector(s), stage = q('.ncl'), world = q('.ncl__w'), bed = q('.ncl__bed'), crew = [...el.querySelectorAll('.ncl__c')], legs = [...el.querySelectorAll('.ncl__legs')], flags = [...el.querySelectorAll('.ncl__flag > g')], cup = q('.ncl__cup'), spill = q('.ncl__spill'), tag = q('.ncl__tag'), number = tag.querySelector('text'), dust = [...q('.ncl__dust').children], asleep = q('.ncl__asleep'), awake = q('.ncl__awake'), quilt = q('.ncl__quilt'), snore = q('.ncl__snore'), stars = q('.ncl__stars'), moon = q('.ncl__moon'), sun = q('.ncl__sun'), clouds = [...el.querySelectorAll('.ncl__cloud')], where = clouds.map((c) => c.getAttribute('transform')), say = q('.ncl__say p'), keys = [...el.querySelectorAll('.ncl__say button')], n = (v) => v.toFixed(1);
  let goal = DEFAULT, plan = night(GOALS[goal]), t0 = 0, cam = 0, wide = innerWidth, scene; addEventListener('resize', () => { wide = innerWidth; });
  const len = () => plan.tries.length * NIGHT + REST;
  function frame(now, dt) {
    // It begins in the middle of a step: the bed is on its way before you are here.
    let t = STILL ? len() - 0.5 : now - t0 + 0.3; if (!STILL && t > len()) { t0 = now + 0.3; t = 0; }
    const { tries, best } = plan, i = Math.min(tries.length - 1, Math.floor(t / NIGHT)), at = tries[i], k = clamp(t / NIGHT - i), over = t - tries.length * NIGHT, home = STILL ? 0 : clamp((over - REST + DOWN) / DOWN), slept = clamp(t / (tries.length * NIGHT)) * (1 - ease(home)), up = (over > 0.15 && !home) || STILL;
    // Kept: one ledge further. Not kept: most of the way, a look at the watch, and down again.
    const far = at.broke ? 0.86 : 0.52, go = at.kept ? ease(k / 0.86) : k < 0.5 ? far * ease(k / 0.46) : far * (1 - clamp((k - 0.62) / 0.3) ** 2), there = over > 0 && !at.kept ? X(at.from) : X(at.from) + 236 * go, x = lerp(there, X(0), home ** 1.7), back = home > 0 || (!at.kept && k > 0.62 && k < 0.95 && over <= 0);
    // In the morning it is one long slide down to the next page.
    const run = over > 0 || (k > 0.86 && at.kept) || (k > 0.5 && k < 0.62) ? 0 : 1, feet = AT.map((a) => { const fx = x + a; return [fx, ground(fx)]; });
    // The bed lies on the outer two; whoever the ground is too low for hangs on and kicks.
    const lift = 175 * SIZE - 2, slope = (feet[2][1] - feet[0][1]) / 128, line = (fx) => feet[1][1] + (fx - x) * slope, high = Math.max(...feet.map(([fx, fy]) => line(fx) - fy)), tilt = Math.atan(slope), my = feet[1][1] - high, jog = run * Math.abs(Math.sin(now * 17)) * 3;
    feet.forEach(([fx, fy], c) => { const stand = line(fx) - high, hang = fy - stand > 6, hop = run && !back && !hang ? Math.abs(Math.sin(now * 17 + c * 1.3)) * 5 : 0, s = (hang ? 1.2 : run) * Math.sin(now * 17 + c * 1.3) * 15; crew[c].setAttribute('transform', `translate(${n(fx)} ${n(stand - hop)}) rotate(${back ? -14 : 0})`); legs[c].setAttribute('d', `M-14-26L${n(-14 + s)}-6M14-26L${n(14 - s)}-6`); });
    bed.setAttribute('transform', `translate(${n(x)} ${n(my - lift - jog)}) rotate(${n(tilt * 57.3)})`);
    // The tea keeps level in its cup, whatever the bed does; only the try that breaks something tips it over.
    const tips = at.broke && over <= 0 ? ease((k - 0.4) / 0.1) * (1 - ease((k - 0.86) / 0.1)) : 0; cup.setAttribute('transform', `translate(22 -60) rotate(${n(tips * 104 - tilt * 57.3 * (1 - tips) + (back ? Math.sin(now * 30) * 5 : 0))})`); spill.setAttribute('transform', 'translate(34 -62)'); spill.style.opacity = n(tips);
    const measured = over <= 0 && k > (at.kept ? 0.8 : 0.42); tag.style.opacity = measured || (over <= 0 && i && k < 0.12) ? 1 : 0; const shown = measured ? at : tries[Math.max(0, i - 1)]; set(number, `${sec(shown.took)} s`); tag.dataset.is = shown.kept ? 'kept' : 'back'; tag.setAttribute('transform', `translate(${n(x + 6)} ${n(my - lift - (up ? 150 : 118))})`);
    const reached = (l) => LEDGES[l] >= best && (l === 0 || tries.findIndex((y) => y.kept && y.took === LEDGES[l]) * NIGHT + NIGHT * 0.84 < t && x > X(l) - 90); flags.forEach((f, l) => { f.style.transform = `scale(${reached(l) ? 1 : 0})`; });
    dust.forEach((d, j) => { const p = (now * 3 + j / 5) % 1; d.style.opacity = back ? n(0.8 * (1 - p)) : 0; if (back) d.setAttribute('transform', `translate(${n(x + 90 + p * 46)} ${n(ground(x + 90) - 8 - p * 26 * hash(j, 4))})`); });
    asleep.style.opacity = up ? 0 : 1; awake.style.opacity = up ? 1 : 0; quilt.style.transform = `scaleY(${n(1 + Math.sin(now * 2.2) * 0.03)})`; snore.setAttribute('r', n(2.4 + Math.sin(now * 2.2) * 1.4)); if (up && !STILL) awake.setAttribute('transform', `rotate(${n(Math.sin(now * 3.4) * 4)} -48 -30)`);
    // The night goes by behind it: the moon crosses the sky, and the sun is up when you are.
    const dawn = ease((slept - 0.72) / 0.28); stage.style.setProperty('--dawn', dawn.toFixed(3)); stars.style.opacity = n(1 - dawn); stars.setAttribute('transform', `rotate(${n(slept * 10 - 5)} 0 900)`);
    moon.setAttribute('transform', `translate(${n(lerp(-580, -330, slept))} ${n(200 - Math.sin(slept * 3.1) * 110)})`); moon.style.opacity = n(1 - ease((slept - 0.66) / 0.2)); sun.setAttribute('transform', `translate(236 ${n(470 - 300 * ease((slept - 0.7) / 0.3) - clamp(over / REST) * 20)})`);
    clouds.forEach((c, j) => c.setAttribute('transform', `translate(${n(Math.sin(now * 0.12 + j * 2) * 60)} 0) ${where[j]}`));
    const small = wide < 820, aim = small ? -x * 0.98 : 0; cam = dt ? lerp(cam, aim, 1 - Math.exp(-dt * 6)) : aim; world.setAttribute('transform', `translate(${n(cam)} ${small ? n((ground(x) - 330) * -0.5) : 0})`);
    set(say, home ? 'And now the next page.' : over > 0 ? morning(plan, GOALS[goal]) : k < (at.kept ? 0.8 : 0.42) && i ? told(tries[i - 1], i) : k < 0.42 ? 'Good night.' : told(at, i + 1));
  }
  const told = (x, nr) => `Try ${nr}: ${sec(x.took)} s${x.broke ? `, but ${x.broke}. Back.` : x.kept ? '. Kept.' : '. Not better. Back.'}`;
  scene = timeline({ el: stage, frame });
  keys.forEach((b, i) => { b.onclick = () => { goal = i; plan = night(GOALS[i]); press(keys, i); say.setAttribute('aria-live', 'off'); t0 = scene.t; scene.redraw(); }; });
}
