// A line dance, and somebody on his first evening. The others know the steps, he is one behind and goes the wrong way. Then the steps are painted
// on the floor, one to four, and he is in time: a project file names the setup once, for everybody who opens the project after you.
import { reserveHTML } from '../../engines/reserve.js';
import { somebody } from '../teams/people.js';
import { STILL, ease, lerp, set, timeline } from '../scene.js';
import { figure, says, stage, wide } from './parts.js';

const BEAT = 0.52, STEPS = ['Tools', 'Packages', 'Database', 'Servers'];
const HAT = (c, b) => `<path d="M14 34c10 12 82 12 92 0-8-3-16-4-22-5-2-26-14-31-24-24-10-7-22-2-24 24-6 1-14 2-22 5z" fill="${c}"/><path d="M36 25q24 9 48 0l1 7q-25 9-50 0z" fill="${b}"/>`;
const HATS = [['#c98f4b', '#7a4a20'], ['#e9dcc0', '#a8433a'], ['#5a4030', '#d9a94a'], ['#a8433a', '#f0d9a8']];
const VEST = '<path d="M27 100c0-14 10-19 20-20l6 74c-14 0-26-2-26-6zM93 100c0-14-10-19-20-20l-6 74c14 0 26-2 26-6z" fill="#3a2a22" opacity=".55"/>';
const dancer = (x, i, far = false) => `<div class="ld__d" style="left:${x}px"${far ? ' data-far' : ''} data-p="0">${figure(somebody(i + (far ? 40 : 2)), { hat: HAT(...HATS[i % 4]), on: VEST, legs: '#34507a' })}</div>`;
const NEAR = [-6, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6].map((i) => i * 148), FAR = Array.from({ length: 14 }, (_, i) => (i - 6.5) * 142);
const sole = (x, y, r) => `<g transform="translate(${x} ${y}) rotate(${r})"><ellipse cy="-6" rx="7" ry="10"/><ellipse cy="12" rx="5.5" ry="6"/></g>`;
/** Where the feet are after each step: to the right, together, to the left, kick. */
const PRINT = [sole(24, 18, -4) + sole(54, 18, 16), sole(28, 18, -4) + sole(46, 18, 4), sole(20, 18, -16) + sole(50, 18, 4), sole(46, 19, 4) + sole(22, 14, -34)];
const BULBS = Array.from({ length: 41 }, (_, i) => `<circle class="ld-bulb" cx="${-1300 + i * 65}" cy="${36 + Math.abs(Math.sin((i * Math.PI) / 6)) * 34}" r="7" fill="${['#ffd98a', '#ff9f7a', '#9fdcf0'][i % 3]}"/>`).join('');
const WIRE = `<path d="M${Array.from({ length: 131 }, (_, i) => `${-1300 + i * 20} ${(30 + Math.abs(Math.sin((i * 20 * Math.PI) / 390)) * 34).toFixed(1)}`).join('L')}" fill="none" stroke="#2b1712" stroke-width="3"/>`;
const HALL = `<rect x="-1300" width="2600" height="340" fill="var(--wall)"/>${Array.from({ length: 27 }, (_, i) => `<path d="M${-1300 + i * 100} 0v340" stroke="var(--board)" stroke-width="4"/>`).join('')}<rect x="-1300" y="340" width="2600" height="180" fill="var(--floor)"/>${Array.from({ length: 5 }, (_, i) => `<path d="M-1300 ${352 + i * 10 + i * i * 7}h2600" stroke="var(--floor-2)" stroke-width="${2 + i}"/>`).join('')}${WIRE}${BULBS}`;

const LOST = '<b>Everybody knows the steps.</b> Nobody has ever written them down.', FOUND = '<b>Four steps, written down next to the code.</b> Whoever comes in can join.', PRESS = ['Paint the steps on the floor', 'Wipe them off again'];
export const html = `<div class="ld" data-steps>${stage('ld__s', `${wide('', 520, HALL)}${FAR.map((x, i) => dancer(x, i, true)).join('')}${NEAR.map((x, i) => dancer(x, i)).join('')}
  <div class="ld__d" data-new style="left:0px">${figure('alex')}</div>
  <ol class="ld__steps">${STEPS.map((s, i) => `<li style="--i:${i}"${i === 1 ? ' data-now' : ''}><svg viewBox="0 0 74 38" aria-hidden="true">${PRINT[i]}</svg>${i + 1}. ${s}</li>`).join('')}</ol>
  ${says('Sorry! Sorry.', 22, 214, { cls: 'ld__a' })}${says('Oh. Like that!', 22, 214, { cls: 'ld__b' })}`)}
  <div class="pj-f"><button type="button" class="pj-go">${PRESS[1]}</button><p class="ed-reserve"><span aria-live="polite">${FOUND}</span>${reserveHTML([LOST, FOUND])}</p></div></div>`;

/** The dance: to the right, together, to the left, kick. Every pose is [sideways, up, leg, leg, arm, arm]. */
const POSE = [[26, 0, 4, -20, 34, -34], [0, 3, 0, 0, -28, 28], [-26, 0, 20, -4, 34, -34], [0, 10, 46, 0, 118, -118]];
const pose = (p) => { const n = ((p % 4) + 4) % 4, i = Math.floor(n), k = ease((n - i) / 0.62), a = POSE[(i + 3) % 4], b = POSE[i]; return b.map((v, j) => lerp(a[j], v, k)); };
export function mount(host) {
  const el = host.querySelector('.ld'), all = [...el.querySelectorAll('.ld__d')].map((n) => ({ n, l: [...n.querySelectorAll('.pj-l')], a: [...n.querySelectorAll('.pj-a')], isNew: n.hasAttribute('data-new') })), steps = [...el.querySelectorAll('.ld__steps li')], go = el.querySelector('.pj-go'), line = el.querySelector('.pj-f p span'), [A, B] = [el.querySelector('.ld__a'), el.querySelector('.ld__b')];
  let on = true, held = false, since = STILL ? 9 : 0, now = -1, lag = 0;
  const be = (v) => { if (v === on) return; on = v; since = 0; el.toggleAttribute('data-steps', v); set(go, PRESS[+v]); line.innerHTML = v ? FOUND : LOST; };
  const scene = timeline({ el, len: 1e6, still: 3.6 * BEAT, frame(t, dt) {
    since += dt; if (!held && !STILL) be(t % 18 > 6.2); lag += ((on ? 0 : 1) - lag) * Math.min(1, STILL ? 1 : dt * 2.2);
    const p = t / BEAT, right = pose(p), late = pose(p - 1.5);
    all.forEach(({ n, l, a, isNew }) => { const q = isNew ? right.map((v, j) => lerp(v, j === 0 ? -late[0] * 1.7 : late[j] * (j > 3 ? 0.7 : 1), lag)) : right, tilt = isNew ? lag * Math.sin(t * 5) * 5 : 0; n.style.transform = `translate(${q[0].toFixed(1)}px, ${(-q[1]).toFixed(1)}px) rotate(${tilt.toFixed(1)}deg)`; l[0].style.transform = `rotate(${q[2].toFixed(1)}deg)`; l[1].style.transform = `rotate(${q[3].toFixed(1)}deg)`; a[0].style.transform = `rotate(${q[4].toFixed(1)}deg)`; a[1].style.transform = `rotate(${q[5].toFixed(1)}deg)`; });
    const i = Math.floor(p) % 4; if (i !== now) { now = i; steps.forEach((s, k) => s.toggleAttribute('data-now', k === i)); }
    A.toggleAttribute('data-on', !on && since > 1 && since < 4.6); B.toggleAttribute('data-on', on && since > 1.4 && since < 5);
  } });
  go.onclick = () => { held = true; be(!on); if (STILL) { since = 2; scene.redraw(); } };
}
