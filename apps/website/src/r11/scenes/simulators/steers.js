// One game controller for four on the living room carpet. Whoever has it steers, the others see every move; whoever falls asleep loses it by itself. Jonas plays
// along with one that isn't plugged in.
import { STILL, clamp, ease, lerp, timeline } from '../scene.js';
import { arms, device, figure, keys, limbs, line, n, reach, says, stage, tell } from './parts.js';

const H = 484, F = 414, TX = -286, WHO = [['maya', -62, 'Maya'], ['priya', 76, 'Priya'], ['codex', 204, 'Codex']], JX = 326, foot = (id) => (id === 'codex' ? F + 14 : F + 80);
const PAD = (c) => `<path d="M-34-12q34-12 68 0 14 34 4 40-12 2-20-12h-36q-8 14-20 12-10-6 4-40z" fill="${c}"/><path d="M-22-2h12M-16-8v12" stroke="#2c2f45" stroke-width="4" stroke-linecap="round"/><circle cx="14" cy="-4" r="3.500" fill="#ffd34d"/><circle cx="22" cy="2" r="3.500" fill="#e5594d"/>`;
const legs = (x) => `<g transform="translate(${x} ${F})" fill="none" stroke="#2c3242" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"><path d="M-18-6L-54 16 8 26M18-6L54 16-8 26"/></g>`;
const small = (x) => `<path d="M${x - 14} ${F + 2}v22M${x + 14} ${F + 2}v22" stroke="#2c2f45" stroke-width="17" stroke-linecap="round"/>`;

const steer = (i) => `<b>${WHO[i][2]} has the controls.</b> Everybody else sees every tap as it happens, on their own screen.`, GRAB = '<b>Nobody can take them away.</b> They are free again once whoever has them lets go.', SLEEP = '<b>Fallen asleep? They come free by themselves.</b> The next one can go on, without waking anybody.';
export const html = `<div class="sg">${stage('sg__s', H, `<path d="M-1000 0h2000v${F - 60}h-2000z" fill="var(--wall)"/><path d="M-1000 ${F - 60}h2000v${H - F + 60}h-2000z" fill="var(--floor)"/><ellipse cx="80" cy="${F + 26}" rx="620" ry="58" fill="var(--rug)"/><ellipse cx="80" cy="${F + 26}" rx="560" ry="46" fill="none" stroke="var(--rug-2)" stroke-width="9"/>
    <g transform="translate(760 ${F - 40})"><path d="M-60 0h120v-300h-120z" fill="var(--shelf)"/><path d="M-60-100h120M-60-200h120" stroke="var(--wall)" stroke-width="9"/><path d="M-46-106v-70h20v70zM-20-106v-56h18v56zM4-106v-78h22v78z" fill="#e8a13a"/><path d="M-44-6v-66h24v66zM-14-6v-78h20v78z" fill="#5fb0b8"/><circle cx="26" cy="-228" r="22" fill="#d8574b"/></g><g transform="translate(-700 60)"><path d="M-110 0h220v150h-220z" fill="var(--glass)"/><circle cx="50" cy="44" r="22" fill="#fff3c4"/><path d="M-110 0h220v150h-220zM0 0v150" fill="none" stroke="var(--shelf)" stroke-width="11"/></g>
    <path d="M${TX - 90} ${F - 74}h180v84h-180z" fill="var(--shelf)"/><path d="M${TX - 24} ${F - 74}h48v-16h-48z" fill="#17161b"/><path d="M${TX - 96} 66h192v264h-192z" fill="#17161b"/><path d="M${TX - 86} 76h172v244h-172z" fill="var(--screen)"/><g transform="translate(${TX} 310)">${device(108, 222, { edge: 6 })}</g><circle class="sg-dot" r="13" fill="#4f7fd6" stroke="#fff" stroke-width="5"/>
    <path class="sg-cord" fill="none" stroke="#17161b" stroke-width="5" stroke-linecap="round"/>
    ${WHO.slice(0, 2).map(([id, x]) => `<g class="sg-p" transform="translate(${x} ${foot(id)})"><g>${figure(id, { legs: false })}</g></g>${legs(x)}`).join('')}<g class="sg-p" transform="translate(${WHO[2][1]} ${foot('codex')})"><g>${figure('codex', { legs: false })}</g></g>${small(WHO[2][1])}<g class="sg-p" transform="translate(${JX} ${foot('jonas')})"><g>${figure('jonas', { legs: false })}</g></g>${legs(JX)}
    <path d="M${JX} ${F - 22}q74 40 40 58t-86 6" fill="none" stroke="#b8423a" stroke-width="5" stroke-linecap="round"/><path d="M${JX - 60} ${F + 32}h20v18h-20zM${JX - 72} ${F + 36}h12M${JX - 72} ${F + 45}h12" fill="#b8423a" stroke="#b8423a" stroke-width="4"/>${WHO.map(([id, x], i) => limbs(id, x, foot(id), `sg-a${i}`)).join('')}${limbs('jonas', JX, foot('jonas'), 'sg-a3')}<g class="sg-toy">${PAD('#d8574b')}</g><g class="sg-pad">${PAD('#f6f3ec')}</g>`,
  `${WHO.map(([, x]) => says('My turn!', x - 26, 180, 'sg__my')).join('')}${says('Zzz', 0, 180, 'sg__z')}${says('I’m winning!', JX + 48, 156, 'si-r sg__j')}`)}
  ${keys('The controls', ['Let go', 'Grab them', 'Fall asleep'])}${line([steer(0), steer(1), steer(2), GRAB, SLEEP])}</div>`;

export function mount(host) {
  const el = host.querySelector('.sg'), qs = [...el.querySelectorAll('.si-q')], text = el.querySelector('.si-l > span'), ks = [...el.querySelectorAll('.si-k button')], pad = el.querySelector('.sg-pad'), toy = el.querySelector('.sg-toy'), cord = el.querySelector('.sg-cord'), dot = el.querySelector('.sg-dot'), bodies = [...el.querySelectorAll('.sg-p > g')], all = [0, 1, 2, 3].map((i) => [...el.querySelector(`.sg-a${i}`).children]), hold = (i) => [WHO[i][1], F - (i === 2 ? 34 : 40)];
  let who = 0, from = 0, k = 1, at = 'steer', since = 0, held = false, turn = 0, scene; const next = () => (who + 1) % 3;
  const pass = () => { from = who; who = next(); k = STILL ? 1 : 0; };
  const put = (a) => { at = a; since = 0; if (a === 'steer' || (a === 'sleep' && STILL)) pass(); tell(text, a === 'grab' ? GRAB : a === 'sleep' ? SLEEP : steer(who), held); if (STILL) scene?.redraw(); };
  ks[0].onclick = () => { held = true; put('steer'); }; ks[1].onclick = () => { held = true; put('grab'); }; ks[2].onclick = () => { held = true; put('sleep'); };
  scene = timeline({ el, still: 1, frame(t, dt) {
    since += dt; if (!STILL) k = clamp(k + dt / 0.45);
    if (!held && !STILL && since > (at === 'sleep' ? 4.4 : 3.2)) put(['grab', 'steer', 'sleep', 'steer'][turn++ % 4]);
    // Asleep: a moment later the controls lie there, and the next one has them.
    if (at === 'sleep' && !STILL && !el.gone && since > 1.9) { el.gone = true; pass(); } if (at !== 'sleep') el.gone = false;
    const asleep = at === 'sleep' ? (el.gone || STILL ? from : who) : -1, thief = at === 'grab' && since < 1.7 ? next() : -1, e = ease(k), [ax, ay] = hold(from), [bx, by] = hold(who), shake = STILL ? 0 : Math.sin(t * 13) * 2.4, px = lerp(ax, bx, e), py = lerp(ay, by, e) - Math.sin(e * Math.PI) * 34;
    pad.setAttribute('transform', `translate(${n(px)} ${n(py)}) rotate(${n(k < 1 ? 0 : shake * 2)}) scale(1.2)`); cord.setAttribute('d', `M${n(px)} ${n(py + 10)}Q${n((px + TX) / 2 + 20)} ${F + 76} ${TX + 40} ${F - 20}`); toy.setAttribute('transform', `translate(${JX} ${F - 36}) rotate(${n(STILL ? 6 : Math.sin(t * 9) * 12)}) scale(1.2)`);
    const run = STILL ? 0.3 : t * 0.9; dot.setAttribute('transform', `translate(${n(TX + Math.sin(run * 2.3) * 32)} ${n(206 + Math.sin(run * 1.7) * 64)})`); dot.style.opacity = asleep >= 0 && !el.gone && !STILL ? 0.25 : 1;
    WHO.forEach(([id, x], i) => { const y = foot(id), nod = i === asleep ? 9 : STILL ? 0 : Math.sin(t * 2 + i * 2) * 1.6 + (i === who ? shake * 0.5 : 0); bodies[i].setAttribute('transform', `rotate(${n(nod)})`); const has = i === who && k > 0.5 && i !== asleep, a = arms(id), reachy = i === thief ? ease(Math.min(since, 1.7 - since) / 0.35) : 0;
      [-1, 1].forEach((s) => { const lx = x + s * (a.dx + 6), ly = y + a.dy + a.long * 0.72; if (has) reach(all[i][s < 0 ? 0 : 1], id, x, y, s, px + s * 42, py + 12 + shake * s * 0.6, -s); else if (s < 0 && reachy) reach(all[i][0], id, x, y, s, lerp(lx, px + 44, reachy), lerp(ly, py - 2, reachy)); else reach(all[i][s < 0 ? 0 : 1], id, x, y, s, lx, ly, -s); }); });
    bodies[3].setAttribute('transform', `rotate(${n(STILL ? 0 : Math.sin(t * 3) * 3)})`); [-1, 1].forEach((s) => reach(all[3][s < 0 ? 0 : 1], 'jonas', JX, foot('jonas'), s, JX + s * 42, F - 26 + (STILL ? 0 : Math.sin(t * 9) * 5 * s), -s));
    WHO.forEach((_, i) => qs[i].toggleAttribute('data-on', (i === who && at !== 'grab' && k > 0.6 && (STILL || (since > 0.4 && (at === 'steer' ? since < 2 : el.gone && since < 3.9)))) || i === thief)); qs[3].style.setProperty('--x', WHO[Math.max(0, asleep)][1] - 8); qs[3].toggleAttribute('data-on', asleep >= 0); qs[4].toggleAttribute('data-on', STILL || (t % 7 > 3.6 && t % 7 < 6));
  } });
}
