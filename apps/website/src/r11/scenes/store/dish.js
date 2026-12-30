// "What is THAT?" An agent carries something enormous over the terrace, every head turns after it, and it goes to the table next to yours. You want
// one, too. Hers stays where it is; yours comes from the kitchen, the way you like it. The dishes are things people put in the Store.
import { STILL, clamp, ease, timeline } from '../scene.js';
import { keys, move, person, put, quote, range, robot, say, somebody, stage, tell } from './parts.js';

const H = 440, FLOOR = 404, TABLE = 318;
const spark = (x, y) => `<g class="ds-spark" transform="translate(${x} ${y})"><path d="M0 0v34" stroke="#b9bec8" stroke-width="3"/><g>${range(10, (i) => `<path d="M0-7V-${i % 2 ? 22 : 30}" transform="rotate(${i * 36})" stroke="${i % 2 ? '#fff3b0' : '#ffd23f'}" stroke-width="3.5" stroke-linecap="round"/>`).join('')}</g><circle r="6" fill="#fff"/></g>`;
const scoop = (x, y, hue, drip) => `<circle cx="${x}" cy="${y}" r="27" fill="${hue}"/><path d="M${x - 27} ${y + 4}q7 16 14 4 7 16 13 4 7 14 13 2 7 12 14-6z" fill="${drip}"/>`;
const face = (x, y) => `<g fill="#2b1d10"><circle cx="${x - 9}" cy="${y}" r="3.4"/><circle cx="${x + 9}" cy="${y}" r="3.4"/></g><path d="M${x - 6} ${y + 7}q6 6 12 0" fill="none" stroke="#2b1d10" stroke-width="2.6" stroke-linecap="round"/>`;
const flag = (x, y, hue) => `<g class="ds-mine"><path d="M${x} ${y}v-46" stroke="#8a5f41" stroke-width="4" stroke-linecap="round"/><path d="M${x + 2} ${y - 46}l34 11-34 12z" fill="${hue}"/></g>`;
const pancake = (i, y, x) => `<rect x="${x - 58}" y="${y}" width="116" height="17" rx="8.5" fill="${i % 2 ? '#e6a95c' : '#dc9747'}"/><path d="M${x - 52} ${y + 13}h104" stroke="#b8722c" stroke-width="3" stroke-linecap="round"/>`;
/** Each stands on y 0, in the middle of x 0. What belongs only to yours has the class ds-mine, what is only on hers ds-hers. */
const DISHES = {
  sundae: `<ellipse cy="-3" rx="38" ry="7" fill="#dcebf2"/><path d="M-6-8h12v-20H-6z" fill="#cfe2ec"/><path d="M-42-108h84L22-28h-44z" fill="#e3f1f7" opacity=".9"/><path d="M-37-92h74l-5 21h-64z" fill="#e8577e"/><path d="M-32-71h64l-6 20h-52z" fill="#fff"/><path d="M-26-51h52l-5 18h-42z" fill="#f4b942"/>${spark(-34, -196)}${spark(38, -204)}${scoop(-24, -122, '#fbe6c4', '#7a3f22')}${scoop(24, -122, '#f49ab0', '#e8577e')}${scoop(0, -156, '#a8d8b0', '#6ab57a')}${face(0, -158)}<path d="M20-168l40-44 12 10-40 46z" fill="#d99b4e"/><path d="M-22-178q22-26 44 0-22 10-44 0z" fill="#fff"/><circle cy="-194" r="10" fill="#d3213f"/><path d="M2-203q4-16 16-18" fill="none" stroke="#5a7a3a" stroke-width="3"/>${flag(-6, -196, '#5b82f2')}`,
  tower: `<ellipse cy="-4" rx="84" ry="9" fill="#fff"/><ellipse cy="-6" rx="60" ry="5" fill="#e4dccd"/>${range(10, (i) => pancake(i, -24 - i * 17, Math.sin(i * 0.9) * 7)).join('')}<g class="ds-syrup"><path d="M-54-184q-2-10 12-10h84q14 0 12 10-1 9-8 8-3 40-11 40t-9-34q-6 12-13 0-2 66-11 66t-9-68q-8 8-14-2-2 30-9 30t-9-34q-12 4-15-6z"/></g><rect x="-17" y="-206" width="34" height="15" rx="4" fill="#ffe68a"/>${face(0, -158)}${flag(30, -192, '#e8577e')}`,
  burger: `<ellipse cy="-4" rx="80" ry="9" fill="#fff"/><path d="M-56-8q-6-22 6-22H50q12 0 6 22z" fill="#d9913f"/>${range(5, (i) => `<g class="${i === 4 ? 'ds-mine' : ''}" transform="translate(0 ${-30 - i * 30})"><path d="M-60 0q8-11 18-3 10-9 20 0 10-9 20 0 10-9 20 0 10-9 20 0 12-8 22 3-4 8-14 5H-50q-10 2-10-5z" fill="#7dbb52"/><rect x="-55" y="-18" width="110" height="17" rx="8" fill="#6b3b22"/><path d="M-52-19h104l-18 13-14-13-20 9-18-9z" fill="#ffc53d"/></g>`).join('')}<g class="ds-bun"><path d="M-58-150q0-52 58-52t58 52q0 6-8 6H-50q-8 0-8-6z" fill="#e2a04e"/><g fill="#fff0cf"><ellipse cx="-24" cy="-180" rx="5" ry="3"/><ellipse cx="4" cy="-190" rx="5" ry="3"/><ellipse cx="30" cy="-176" rx="5" ry="3"/></g>${face(0, -166)}<path d="M0-200v-26" stroke="#8a5f41" stroke-width="4"/><circle cy="-228" r="8" fill="#6d8f3a"/></g>`,
};
const MENU = [
  { id: 'sundae', name: 'Friday numbers', kind: 'Workflow', by: 'Ana', mine: 'with your numbers' },
  { id: 'tower', name: 'Rainy window', kind: 'Theme', by: 'Ana', mine: 'in your blue' },
  { id: 'burger', name: 'Launch crew', kind: 'Crew', by: 'Ana', mine: 'with one tester more' },
];
const lines = MENU.map((m) => `<b>${m.name}</b>, a ${m.kind} by ${m.by}. Hers stays on her table. Yours comes ${m.mine}.`);
/** Somebody at a table with a cloth, and what was there before. */
const table = (x, hue, plate = '') => `<g transform="translate(${x} 0)"><path d="M-6 ${TABLE + 30}h12v${FLOOR - TABLE - 34}h-12z" fill="#5a4a42"/><path d="M-40 ${FLOOR}q0-14 40-14t40 14z" fill="#5a4a42"/><path d="M-104 ${TABLE + 6}h208l8 44${range(8, () => 'q-13.5 11-27 0').join('')}z" fill="${hue}"/><ellipse cy="${TABLE + 6}" rx="104" ry="15" fill="#fffaf0"/>${plate}</g>`;
const SOUP = `<g transform="translate(-4 ${TABLE + 2})"><ellipse rx="34" ry="8" fill="#fff" stroke="#e0d6c4" stroke-width="2"/><ellipse cy="-1" rx="22" ry="4" fill="#d98b4a"/></g>`, SALAD = `<g transform="translate(0 ${TABLE + 2})"><ellipse rx="34" ry="8" fill="#fff" stroke="#e0d6c4" stroke-width="2"/><path d="M-22-2q4-14 12-6 6-12 14-2 10-8 16 6z" fill="#7dbb52"/></g>`;
const GUESTS = [[-1200, somebody(5)], [-1080, 'codex'], [-880, somebody(11)], [-760, somebody(8)], [-540, 'claude'], [-440, somebody(14)], [-250, somebody(2)], [-44, 'maya'], [262, 'ana'], [600, somebody(3)], [700, 'antigravity'], [900, somebody(9)], [1020, somebody(16)], [1200, 'opencode']];
const guest = ([x, who], i) => { const bot = typeof who === 'string' && who.length > 4; return `<g class="ds-g" data-x="${x}"><g>${bot ? put(robot(who), x - 48, TABLE + 34, 96, 125) : put(person(who), x - 62, TABLE + 14, 124, 136)}</g></g>`; };
const WALL = `<path d="M-2600 0h5200v${FLOOR - 40}h-5200z" fill="var(--wall)"/><path d="M-2600 ${FLOOR - 40}h5200v90h-5200z" fill="var(--ground)"/>
  ${range(9, (i) => `<g transform="translate(${-1240 + i * 310} 92)"><rect x="-52" y="0" width="104" height="138" rx="52" fill="var(--pane)"/><path d="M0 4v132M-50 66H50" stroke="var(--wall)" stroke-width="6"/><path d="M-66 138h132" stroke="var(--sill)" stroke-width="12" stroke-linecap="round"/>${range(5, (k) => `<circle cx="${-44 + k * 22}" cy="${130 - (k % 2) * 6}" r="12" fill="${['#e8577e', '#f4b942', '#e8577e', '#fff', '#c9446a'][k]}"/>`).join('')}</g>`).join('')}
  <path d="M-1300 34${range(8, () => 'q162 62 325 0').join('')}" fill="none" stroke="var(--wire)" stroke-width="3"/>${range(33, (i) => { const k = (i % 4) / 4 + 0.125; return `<circle class="ds-bulb" style="--i:${i % 3}" cx="${-1300 + (Math.floor(i / 4) + k) * 325}" cy="${40 + 4 * 31 * k * (1 - k)}" r="8" fill="#ffd97a"/>`; }).join('')}`;
const TRAY = '<path d="M-74 0h148l-10 9H-64z" fill="#c4c9d2"/>';
const waiter = (n) => `<g class="ds-w" data-w="${n}" opacity="0"><g>${put(robot(n ? 'claude' : 'codex'), -56, 0, 112, 146)}<path d="M-22-60h44v44q-22 12-44 0z" fill="#fff"/><path d="M-9-64l9 7 9-7v14l-9-7-9 7z" fill="#22191b"/><path d="M36-60q22-22 10-72" fill="none" stroke="${n ? '#e5794e' : '#e9e4d8'}" stroke-width="12" stroke-linecap="round"/><g transform="translate(44 -136)">${TRAY}<g class="ds-on" transform="scale(.92)"></g></g></g></g>`;
const plates = (x, mine) => MENU.map((m, i) => `<g opacity="${i ? 0 : 1}" class="ds-d" data-d="${m.id}"${mine ? ' data-mine' : ''} transform="translate(${x} ${TABLE + 5}) scale(.92)">${DISHES[m.id]}</g>`).join('');

export const html = `${stage('ds', H, `${WALL}${GUESTS.map(guest).join('')}${waiter(0)}${waiter(1)}${table(-1140, '#e8577e', SOUP)}${table(-820, '#4aa79a', SALAD)}${table(-490, '#f4b942', SOUP)}${table(-250, '#a77bd0', SALAD)}${table(0, '#5b82f2')}${table(300, '#e8577e')}${table(650, '#4aa79a', SALAD)}${table(960, '#f4b942', SOUP)}${table(1230, '#5b82f2', SALAD)}${plates(348)}${plates(48, true)}`, `${quote('What is <em>that?</em>', -60, 124, 'ds-q1')}${quote('I’ll have one, too!', -60, 124, 'ds-q2')}`)}
  ${keys('What you order', MENU.map((m) => m.name))}${say(lines)}`;

/** Seconds: hers is on the table, you have ordered, yours leaves the kitchen, yours is there, the next one. */
const T = { hers: 1.75, order: 2.1, out: 2.3, mine: 3.7, end: 8.2 };
export function mount(host) {
  const el = host.querySelector('.ds'), root = el.parentElement, $ = (s) => el.querySelector(s), guests = [...el.querySelectorAll('.ds-g')].map((g) => ({ g: g.firstElementChild, x: +g.dataset.x, eyes: g.querySelector('.pp__e') || g.querySelector('.ao-r > svg'), at: 0 })), waiters = [...el.querySelectorAll('.ds-w')], on = [...el.querySelectorAll('.ds-on')], dishes = [...el.querySelectorAll('.ds-d')], q1 = $('.ds-q1'), q2 = $('.ds-q2'), buttons = [...root.querySelectorAll('.sg-k button')], text = root.querySelector('.sg-say span');
  let n = 0, since = 0.35, hold = 0;
  const serve = (i) => { n = i; on.forEach((x, w) => { x.innerHTML = DISHES[MENU[i].id]; x.toggleAttribute('data-mine', w === 1); }); buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); tell(text, lines[i]); };
  buttons.forEach((b, i) => { b.onclick = () => { serve(i); since = STILL ? 9 : 0.2; hold = 4; if (STILL) draw(9, 1); }; });
  function draw(t, dt) {
    const s = since, hx = -780 + 1060 * clamp(s / T.hers), back = clamp((s - T.hers - 0.15) / 1.5), mx = 1000 - 948 * ease((s - T.out) / (T.mine - T.out)), away = clamp((s - T.mine - 0.15) / 1.5);
    const w0 = s < T.hers + 0.15 ? hx : 280 + back * 1300, w1 = s < T.mine + 0.15 ? mx : 52 - away * 1500, step = (k) => (STILL ? 0 : Math.abs(Math.sin(t * 9 + k)) * -7);
    waiters[0].style.opacity = STILL ? 0 : 1; waiters[1].style.opacity = STILL || s < T.out ? 0 : 1;
    move(waiters[0].firstElementChild, w0, FLOOR - 30 + step(0), Math.sin(t * 9) * 2.4); move(waiters[1].firstElementChild, w1, FLOOR - 30 + step(1), Math.sin(t * 9 + 1) * -2.4);
    const got = s > T.hers, has = s > T.mine; on[0].style.display = got ? 'none' : ''; on[1].style.display = has ? 'none' : '';
    dishes.forEach((d) => { d.style.opacity = d.dataset.d === MENU[n].id && ('mine' in d.dataset ? has : got) ? 1 : 0; });
    // Everybody looks after whatever is on its way.
    const look = s < T.hers ? w0 : s < T.out ? 300 : s < T.mine ? w1 : 48;
    guests.forEach((p, i) => { const to = clamp((look - p.x) / 260, -1, 1); p.at += (to - p.at) * clamp(dt * 9); p.g.setAttribute('transform', `rotate(${(p.at * 9).toFixed(2)} ${p.x} ${TABLE + 10}) translate(${(p.at * 5).toFixed(1)} ${(Math.sin(t * 2 + i) * 1.2 - Math.abs(p.at) * 5).toFixed(1)})`); p.eyes?.setAttribute('transform', `translate(${(p.at * 6).toFixed(1)} ${(-Math.abs(p.at) * 1.5).toFixed(1)})`); });
    q1.toggleAttribute('data-on', s > 0.75 && s < T.hers + 0.2); q2.toggleAttribute('data-on', s > T.order && s < T.mine);
  }
  serve(0); timeline({ el, frame(t, dt) { if (STILL) { since = 9; draw(9, 1); return; } since += dt; if (since > T.end + hold) { since = 0; hold = 0; serve((n + 1) % MENU.length); } draw(t, dt); } });
}
