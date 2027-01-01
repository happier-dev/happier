// "You're standing next to me. Why are you phoning?" Whoever sits in a session needs no ring from it. In the next room it shows up on the computer you're at,
// and only when you've really gone does the phone ring. (The session on your screen stays silent; Mute phone while a computer is focused; push.)
import { STILL, clamp, ease } from '../scene.js';
import { figure, keys, limbs, line, moments, move, n, on, reach, says, shadow, stage } from './parts.js';

const H = 620, F = 566, IDS = ['Beside it', 'In the next room', 'Out in the garden'];
const LINES = ['<b>“Yes. I’m right here.”</b> While you have a session on your screen, it never rings for you.', '<b>You’re in it, so it’s quiet.</b> What you’re looking at doesn’t need a bell.', '<b>You’re at a computer, in something else.</b> It shows up there. Your phone can stay quiet as long as you’re at a computer.', '<b>You’ve gone.</b> Now your phone rings, and one press brings you to the right place.'];
const PHONE = '<g class="bs-tel"><path d="M-9-20h18q4 0 4 4v32q0 4-4 4h-18q-4 0-4-4v-32q0-4 4-4z" fill="#1d1e2a"/><path d="M-9-15h18v26h-18z" fill="#8fdcd6"/></g>', WAVES = '<g class="bs-ring" fill="none" stroke="#ffb02e" stroke-width="6" stroke-linecap="round"><path d="M-26-22q-14 22 0 44M-40-32q-22 32 0 64M26-22q14 22 0 44M40-32q22 32 0 64"/></g>';
const desk = (x, w, on) => `<g transform="translate(${x} ${F + 6})"><path d="M${-w / 2}-104h${w}v14h-${w}z" fill="#b97a45"/><path d="M${-w / 2 + 18}-90v90M${w / 2 - 18}-90v90" stroke="#935c30" stroke-width="13"/><path d="M-58-186h116v76h-116z" fill="#262838"/><path d="M-51-179h102v60h-102z" fill="${on}"/><path d="M-20-110h40v8h-40z" fill="#262838"/></g>`;
const SCREEN = '<g class="bs-scr"><path d="M-40-166h46M-40-154h70M-40-142h56" stroke="#5a6b8a" stroke-width="5"/></g>';
export const html = `<div class="bs nf" data-at="1">${stage('bs__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--sky)"/><circle cx="620" cy="120" r="56" fill="var(--sun)"/><path d="M-1000 ${F - 60}Q-600 ${F - 120} 0 ${F - 70}t1000-20v${H - F + 90}h-2000z" fill="var(--hill)"/><path d="M-1000 ${F - 10}h2000v${H - F + 10}h-2000z" fill="var(--grass)"/>
    <path d="M-820 ${F - 10}V150H320V${F - 10}z" fill="var(--wall)"/><path d="M-880 154L-250 26 380 154z" fill="var(--roof)"/><path d="M-820 ${F - 10}V150M320 ${F - 10}V150" stroke="var(--edge)" stroke-width="16"/><path d="M-200 150V${F - 236}M-200 ${F - 10}v-14" stroke="var(--edge)" stroke-width="16"/><path d="M-820 ${F - 10}h1140v24h-1140z" fill="var(--floor)"/>
    <path d="M-760 210h110v96h-110z" fill="var(--pane)"/><path d="M-705 210v96M-760 258h110" stroke="#fff" stroke-width="7"/><path d="M196 206h84v72h-84z" fill="#c94f3f"/><path d="M206 216h64v52h-64z" fill="#ffd98a"/><g transform="translate(480 ${F + 6})"><path d="M0 0v-120" stroke="#7a5236" stroke-width="18"/><circle cy="-170" r="84" fill="var(--leaf)"/><g fill="#e5413a"><circle cx="-34" cy="-160" r="10"/><circle cx="26" cy="-196" r="10"/><circle cx="30" cy="-132" r="10"/></g></g>
    ${desk(-560, 250, '#dff1f4')}<g transform="translate(-560 ${F + 6})">${SCREEN}</g>${desk(80, 230, '#f4e6cf')}<g transform="translate(80 ${F + 6})"><g class="bs-note"><path d="M-6-206h112q9 0 9 9v30q0 9-9 9h-112q-9 0-9-9v-30q0-9 9-9z" fill="#fff" stroke="#d8cdbb" stroke-width="2"/><circle cx="10" cy="-182" r="9" fill="#e5794e"/><path d="M28-189h66M28-177h44" stroke="#8a7f70" stroke-width="5"/></g></g>
    <g class="bs-you"><g>${figure('priya')}</g>${limbs('priya', 0, 0, 'bs-h')}<g class="bs-mine">${WAVES}${PHONE}</g><path class="bs-can" d="M-18-14h34v30h-34zM16-6l30-14M-18-6q-18 2-14 20" fill="#6fa3b8" stroke="#6fa3b8" stroke-width="6"/></g><g class="bs-a"><g>${figure('claude')}</g>${limbs('claude', 0, 0, 'bs-c')}<g class="bs-his">${PHONE}</g></g>`,
  `${says('Hello? It’s me!', -420, 344, '0 .25')}${says('You’re standing next to me.', -640, 290, '0 1.3')}${says('It’s done.', -420, 344, '1 .4')}${says('The page is ready', 90, 344, '2 .9', 'bs-sign')}${says('Coming!', 672, 306, '3 1.7')}`)}
  ${keys('Where you are', IDS)}${line(LINES, 1)}</div>`;

const AT = [-656, -656, -20, 672];
export function mount(host) {
  const el = host.querySelector('.bs'), $ = (q) => el.querySelector(q), you = $('.bs-you'), hy = $('.bs-h').children, a = $('.bs-a'), hc = $('.bs-c').children, mine = $('.bs-mine'), ring = $('.bs-ring'), his = $('.bs-his'), note = $('.bs-note'), can = $('.bs-can'); let x = AT[1];
  moments(el, { long: [3.3, 3, 3.8, 4.4], lines: LINES, start: 0, still: 1, keyOf: (i) => Math.max(0, i - 1), momentOf: (i) => i + 1, frame(t, dt, at, s) {
    const goal = AT[at], gap = goal - x; x = STILL ? goal : Math.abs(gap) < 4 ? goal : x + Math.sign(gap) * Math.min(Math.abs(gap), 900 * dt); const walk = x !== goal;
    move(you, `translate(${n(x)} ${n(F + 22 - (walk ? Math.abs(Math.sin(s * 11)) * 9 : 0))})`); move(a, `translate(-420 ${n(F + 22 - (at === 1 && s < 1.4 && !STILL ? Math.abs(Math.sin(s * 8)) * 8 : 0))})`);
    const calls = at === 0 || (at === 3 && !walk && (STILL || s < 9)), rings = calls && (STILL || Math.sin(t * 34) > -0.2), out = at === 3 && !walk;
    reach(hc[0], 'claude', 0, 0, -1, at === 1 ? -58 : -42, at === 1 ? -96 : -28); reach(hc[1], 'claude', 0, 0, 1, calls ? 44 : 42, calls ? -108 : -28); move(his, `translate(44 -116) rotate(8)`); his.style.opacity = calls ? 1 : 0;
    const up = out || (at === 0 && s > 1); reach(hy[0], 'priya', 0, 0, -1, at === 0 && s > 1.2 ? -60 : -40, at === 0 && s > 1.2 ? -120 : -66); reach(hy[1], 'priya', 0, 0, 1, up ? 60 : at < 3 && !walk ? 52 : 40, up ? -128 : at < 3 && !walk ? -104 : -66);
    mine.style.opacity = up || (at === 0) ? 1 : 0; move(mine, `translate(${up ? 62 : 58} ${n((up ? -140 : -96) + (calls ? Math.sin(t * 60) * 2.5 : 0))})`); on(ring, 'data-on', rings && !STILL || (STILL && calls)); can.style.opacity = out ? 1 : 0; move(can, 'translate(-52 -56)');
    const pop = at === 2 && !walk ? ease(clamp((s - 0.8) / 0.3)) : 0; note.style.opacity = pop; move(note, `translate(0 ${n((1 - pop) * 14)})`);
  } });
}
