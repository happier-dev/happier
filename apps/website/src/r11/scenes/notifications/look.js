// "Look! Look!" A small agent climbs a tree and wants to show you every branch. How much of it do you want to hear: all of it, only when it's stuck, or nothing
// until tonight? (The levels of a session: Everything, Important and Quiet, followPolicyV1; what interrupts you and what waits in your Inbox.)
import { STILL, ease, lerp } from '../scene.js';
import { along, figure, keys, limbs, line, moments, move, n, on, reach, says, shadow, stage } from './parts.js';

const H = 640, F = 574, YOU = -330, WAY = [[150, F], [214, 430], [176, 330], [300, 258], [360, 190]];
const LINES = ['<b>Everything.</b> Four interruptions, and one of them mattered. For a session you want to watch closely.', '<b>Important.</b> It’s heard when it needs you, fails or gets stuck. This is where every session starts.', '<b>Quiet.</b> Nothing interrupts you. What happened is in your Inbox when you look.'];
const leaf = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}"/>`, TREE = `<path d="M236 ${F}Q262 470 244 330M250 420Q320 372 372 268M246 380Q190 340 150 250" fill="none" stroke="#7a5236" stroke-width="34" stroke-linecap="round"/><g fill="var(--leaf)">${leaf(110, 210, 84)}${leaf(222, 140, 104)}${leaf(352, 150, 96)}${leaf(440, 226, 74)}${leaf(300, 90, 82)}</g><g transform="translate(446 178)"><path d="M-30 0q30 30 60 0l-6 16q-24 16-48 0z" fill="#8f6038"/><circle cx="-8" cy="-6" r="10" fill="#f6efe0"/><circle cx="10" cy="-6" r="10" fill="#f6efe0"/></g>`;
const RUG = `<ellipse cx="${YOU + 10}" cy="${F + 26}" rx="236" ry="34" fill="#d8574b"/><path d="M${YOU - 206} ${F + 18}h432M${YOU - 214} ${F + 34}h446" stroke="#fff3dd" stroke-width="6" opacity=".8"/><g transform="translate(${YOU + 154} ${F + 18})"><path d="M-46-52h92l-10 52h-72z" fill="#c98b45"/><path d="M-46-34h92M-42-16h84" stroke="#a96f32" stroke-width="5"/><path d="M-36-52q36-58 72 0" fill="none" stroke="#a96f32" stroke-width="8"/><g class="lo-note"><path d="M-26-94h52v44h-52z" fill="#fffaf0"/><path d="M-17-82h34M-17-70h26" stroke="#b9ac97" stroke-width="4"/></g></g>`;
const cry = (t, x, y, from, cls = '') => says(t, x, y, `0 ${from} ${from + 1.35}`, `lo-loud ${cls}`);
export const html = `<div class="lo nf" data-at="1">${stage('lo__s', H, `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--sky)"/><path d="M-1000 470Q-600 400-200 450t700-10 500 20v${H - 440}h-2000z" fill="var(--hill)"/><path d="M-1000 ${F - 40}h2000v${H - F + 40}h-2000z" fill="var(--grass)"/>${RUG}${shadow(250, F + 6, 150)}${TREE}
    <g class="lo-you"><g>${figure('jonas')}</g>${limbs('jonas', 0, 0, 'lo-h')}<g class="lo-book"><path d="M-46-26Q-22-38 0-26 22-38 46-26v52Q22 14 0 26-22 14-46 26z" fill="#2f7a78"/><path d="M-40-26Q-20-36 0-24 20-36 40-26v44Q20 8 0 20-20 8-40 18z" fill="#fffaf0"/></g></g><g class="lo-a"><g>${figure('codex')}</g>${limbs('codex', 0, 0, 'lo-c')}</g>`,
  `${cry('Look! No hands!', 200, 326, 0.3)}${cry('Look! A nest!', 190, 200, 1.9)}${cry('Look how high I am!', 330, 96, 3.4, 'nf-r')}${says('I’m stuck!', 330, 96, '0 5;1 2.4')}${says('I’ve got you.', 66, F - 236, '1 4.3;0 6.7')}${says('Mm-hm.', YOU + 6, F - 250, '0 .9 1.7;0 2.4 3.2;0 3.9 4.7', 'nf-soft')}`)}
  ${keys('How much you hear', ['Everything', 'Important', 'Quiet'], 1)}${line(LINES, 1)}</div>`;

export function mount(host) {
  const el = host.querySelector('.lo'), $ = (q) => el.querySelector(q), you = $('.lo-you'), hy = $('.lo-h').children, book = $('.lo-book'), a = $('.lo-a'), hc = $('.lo-c').children, note = $('.lo-note');
  moments(el, { long: [7, 5.2, 5.2], lines: LINES, start: 0, still: 1, frame(t, dt, at, s) {
    const all = at === 0 ? 4.8 : 2.2, u = STILL ? 1 : ease(s / all), stuck = u === 1, p = along(WAY, u), busy = at === 0 ? [0.5, 2.1, 3.6, 5.2].some((x) => s > x && s < x + 1) || s > 5.2 : at === 1 && s > 2.7;
    move(a, `translate(${n(p[0])} ${n(p[1] + (stuck ? Math.sin(t * 3) * 3 : Math.sin(s * 9) * 5))}) rotate(${n(stuck ? 172 + Math.sin(t * 2) * 7 : Math.sin(s * 5) * 7)} 0 ${stuck ? -30 : 0}) scale(.72)`);
    const wave = Math.sin(t * 12) * 14; reach(hc[0], 'codex', 0, 0, -1, -48, stuck ? -128 + wave : -104 + wave); reach(hc[1], 'codex', 0, 0, 1, 50, stuck ? -124 - wave : at === 0 && s < 1.6 ? -120 - wave : -96 - wave);
    const come = at === 1 && s > 3.2 ? ease((s - 3.2) / 1.2) : at === 0 && s > 5.7 ? ease((s - 5.7) / 1.1) : 0, x = lerp(YOU, 60, come), low = busy ? -122 : -96; move(you, `translate(${n(x)} ${n(F + 26 - (come > 0 && come < 1 ? Math.abs(Math.sin(s * 9)) * 10 : 0))})`);
    move(book, `translate(${busy ? 6 : 0} ${n(busy ? -84 : -112 + Math.sin(t) * 2)}) scale(${busy ? 0.92 : 1})`); reach(hy[0], 'jonas', 0, 0, -1, -44, low + 14); reach(hy[1], 'jonas', 0, 0, 1, come ? 74 : 44, come ? -170 : low + 14); book.style.opacity = come ? 0 : 1;
    on(note, 'data-on', at === 2 && s > 2.6 || (at === 1 && s > 1.2 && !STILL));
  } });
}
