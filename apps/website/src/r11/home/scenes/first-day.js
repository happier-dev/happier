// A pit stop. The new colleague rolls in on an office chair, five agents put on everything at once, the board says GO, and off they are. Each
// agent brings one thing the team has prepared for that role; the board below ticks it.
import { head } from '../../scenes/markup.js';
import { STILL, clamp, ease, lerp, outExpo, press, set, timeline } from '../../scenes/scene.js';
import { AGENTS, arm, arms, at, figure, stage } from './crew/parts.js';

const H = 480, FLOOR = 428, SEAT = 354;
/** [role, who, what they say when they leave] */
const ROLES = [['Engineer', 'sam', 'On it: the typo in the footer.'], ['Designer', { hair: 'curls', tint: 4, skin: 5, cloth: '#2f9aa8' }, 'On it: a smaller sun.'], ['Support', { hair: 'short', tint: 5, skin: 1, cloth: '#8d6bd1', extra: 'glasses' }, 'On it: Mr. Lind’s question.']];
const SCREEN = ['<path d="M-14-22l7 6-7 6M-2-9h14" fill="none" stroke="#7ee2b0" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>', '<circle cx="8" cy="-24" r="6" fill="#ffc93c"/><path d="M-20-6l13-16 12 16z" fill="#7dabea"/>', '<path d="M-14-26h28v14H-2l-6 6v-6h-6z" fill="#ff9d7a"/>'];
/** What each agent brings: [its name, the drawing, where it ends up on the one who sits there, who brings it, from where they stand, their feet]. */
const GEAR = [
  ['Tools', `<path d="M-40 4h80l7 9h-94z" fill="#c4c9d4"/><rect x="-34" y="-38" width="68" height="44" rx="5" fill="#c4c9d4"/><rect x="-29" y="-33" width="58" height="34" rx="2" fill="#12131c"/>${SCREEN.map((d, i) => `<g class="day__s day__s--${i}">${d}</g>`).join('')}`, [0, SEAT - 10], 'claude', -168, FLOOR + 10],
  ['Repositories', '<path d="M-32-22h22l7 8h35v36h-64z" fill="#5b8fd6"/><path d="M-32-8h64v30h-64z" fill="#7dabea"/>', [-50, SEAT - 66], 'codex', -296, FLOOR - 6],
  ['Access', '<g transform="scale(.78)"><path d="M-19-46L0-16l19-30" fill="none" stroke="#e0523f" stroke-width="5"/><rect x="-17" y="-18" width="34" height="42" rx="5" fill="#fffaf0"/><circle cy="-4" r="7" fill="#e8a13a"/><path d="M-9 10h18M-9 16h11" stroke="#a99c86" stroke-width="3" stroke-linecap="round"/></g>', [0, SEAT - 52], 'antigravity', 168, FLOOR + 10],
  ['Your team’s defaults', '<path d="M-31 6c-4-50 66-50 62 0" fill="none" stroke="#23252e" stroke-width="8"/><rect x="-39" y="-2" width="16" height="28" rx="8" fill="#e0523f"/><rect x="23" y="-2" width="16" height="28" rx="8" fill="#e0523f"/>', [0, SEAT - 138], 'gemini', 88, FLOOR - 76],
  ['A first task', '<g transform="rotate(8)"><rect x="-22" y="-28" width="44" height="54" rx="4" fill="#ffd75e"/><path d="M-13-16h26M-13-6h26M-13 4h15" stroke="#7a5a12" stroke-width="4" stroke-linecap="round"/></g>', [58, SEAT - 84], 'cursor', 296, FLOOR - 6],
];
const CHAIR = `<path d="M-38 ${SEAT - 112}q0-16 16-16h44q16 0 16 16v84h-76z" fill="#3a4152"/>`, CHAIR_2 = `<rect x="-48" y="${SEAT - 8}" width="96" height="22" rx="11" fill="#4a5368"/><path d="M0 ${SEAT + 12}v34M-44 ${FLOOR - 14}L0 ${SEAT + 40}l44 ${FLOOR - 54 - SEAT}" fill="none" stroke="#8d95a6" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/><g class="day__wheel"><circle cx="-44" cy="${FLOOR - 7}" r="8" fill="#23252e"/><circle cx="44" cy="${FLOOR - 7}" r="8" fill="#23252e"/><circle cy="${FLOOR - 7}" r="8" fill="#23252e"/></g>`;
const SHINS = `<path d="M-16 ${SEAT + 2}l-9 50M16 ${SEAT + 2}l9 50" stroke="#2c3242" stroke-width="19" stroke-linecap="round"/><path d="M-42 ${FLOOR - 12}c0-13 26-13 26 0zM16 ${FLOOR - 12}c0-13 26-13 26 0z" fill="#e8e6e0"/>`;
const sits = ([, who], i) => { const look = arms(who), sy = SEAT + 58 + look.dy; return `<g class="day__who" data-role="${i}"><g transform="translate(0 ${SEAT + 58})">${figure(who, { legs: false })}</g>${[-1, 1].map((s) => `<path d="${arm(s * look.dx, sy, s * 56, SEAT - 30, look.long, s)}" fill="none" stroke="${look.sleeve}" stroke-width="${look.w}" stroke-linecap="round"/><circle cx="${s * 56}" cy="${SEAT - 28}" r="8" fill="${look.hand}"/>`).join('')}</g>`; };
const box = [[-1, -1], [1, -1]].map(([s]) => `<path d="M${s * 330} ${FLOOR + 34}h${-s * 120}M${s * 330} ${FLOOR + 34}l${-s * 44}-62h${-s * 90}" fill="none" stroke="#ffd75e" stroke-width="7"/>`).join('');
const bays = Array.from({ length: 7 }, (_, i) => { const x = -1000 + i * 290; return `<path d="M${x + 14} 330V150q0-14 14-14h234q14 0 14 14v180z" fill="var(--bay)"/><path d="M${x + 26} 212h238M${x + 26} 172h238" stroke="var(--wall)" stroke-width="4" opacity=".5"/>`; }).join('');
const flags = Array.from({ length: 40 }, (_, i) => `<path d="M${-1000 + i * 50} 98h25v13h-25zM${-975 + i * 50} 111h25v13h-25z" fill="var(--check)"/>`).join('');
const crew = (id) => `<g class="day__c"><g class="day__b">${figure(id)}</g>${[0, 1].map(() => `<path fill="none" stroke="${AGENTS[id][0]}" stroke-width="12.600" stroke-linecap="round"/><circle r="7" fill="#2c2f45"/>`).join('')}</g>`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'First day?<br>Sit down, and&nbsp;go.', p: 'A new colleague gets the tools, the access and the defaults you chose for their role, all at once. And a first task to start&nbsp;with.' })}
  ${stage('day', H, `<path d="M-1000 98H1000v26H-1000z" fill="var(--board)"/>${flags}${bays}<path d="M-1000 330H1000V${H}H-1000z" fill="var(--road)"/><path d="M-1000 330H1000" stroke="var(--kerb)" stroke-width="12" stroke-dasharray="44 44"/>${box}
    ${crew('gemini')}<g class="day__new">${CHAIR}${ROLES.map(sits).join('')}${CHAIR_2}${SHINS}<g class="day__wind"><path d="M-90 ${SEAT - 90}h-130M-80 ${SEAT - 50}h-190M-90 ${SEAT - 10}h-120M-84 ${SEAT + 34}h-170" stroke="var(--wind)" stroke-width="6" stroke-linecap="round"/></g></g>${['codex', 'cursor', 'claude', 'antigravity'].map(crew).join('')}
    ${GEAR.map(([, d]) => `<g class="day__i">${d}</g>`).join('')}<g transform="translate(452 ${FLOOR + 2})"><g class="day__chief">${crew('copilot')}<g class="day__sign"><path d="M0 0V-196" stroke="#c4c9d4" stroke-width="7" stroke-linecap="round"/><circle cy="-226" r="40" fill="#fffaf0"/><circle class="day__lamp" cy="-226" r="33"/><text class="day__go" y="-218">Stop</text></g></g></g>`,
    `<p class="day__say" style="${at(0, 172)}">${ROLES[0][2]}</p>`)}
  <div class="day__q"><ul>${GEAR.map(([name]) => `<li>${name}</li>`).join('')}</ul><div class="day__t" role="group" aria-label="Who starts today">${ROLES.map(([role], i) => `<button type="button" aria-pressed="${!i}">${role}</button>`).join('')}</div>
  <p>It stops only for what is theirs to type, like a password. They can change every default, unless the team fixed&nbsp;it.</p></div>`;

/** One stop, in seconds: rolls in, the crew runs up, the things fly over one after the other, GO, and away. */
const COME = 0.75, RUN = [0.1, 0.6], FLY = 0.8, EACH = 0.3, LAND = 0.42, READY = FLY + 4 * EACH + LAND, LEAVE = READY + 0.75, LEN = LEAVE + 0.95;
export function mount(el) {
  const pick = (s) => el.querySelector(s), box_ = pick('.day'), newcomer = pick('.day__new'), wind = pick('.day__wind'), items = [...el.querySelectorAll('.day__i')], ticks = [...el.querySelectorAll('.day__q li')], buttons = [...el.querySelectorAll('.day__t button')], go = pick('.day__go'), sign_ = pick('.day__sign'), say = pick('.day__say'), who = [...el.querySelectorAll('.day__who')];
  const nodes = [...el.querySelectorAll('.day__c')], people = [3, 1, 4, 0, 2].map((g, n) => ({ g, node: nodes[n] })), chief = nodes[5];
  const pose = (node, x, y, bob, tilt, l, r) => { const [body, a, ha, b, hb] = node.children; body.setAttribute('transform', `translate(${x.toFixed(1)} ${(y - bob).toFixed(1)}) rotate(${tilt.toFixed(1)})`); for (const [p, h, s, [hx, hy]] of [[a, ha, -1, l], [b, hb, 1, r]]) { p.setAttribute('d', arm(x + s * 32, y - bob - 74, hx, hy, 62, s)); h.setAttribute('cx', hx.toFixed(1)); h.setAttribute('cy', hy.toFixed(1)); } };
  let from = 0, role = 0, hold = false;
  const dress = (i) => { role = i; box_.dataset.role = i; press(buttons, i); who.forEach((g, k) => { g.style.display = k === i ? '' : 'none'; }); set(say, ROLES[i][2]); };
  dress(0);
  const scene = timeline({ el: box_, still: LEAVE - 0.3, frame(t) {
    let v = t - from; if (v > LEN) { from = t; v = 0; if (hold) hold = false; dress((role + 1) % 3); }
    const come = outExpo((v + 0.12) / COME), leaves = clamp((v - LEAVE) / 0.8), x = lerp(-900, 0, come) + leaves * leaves * 1500, shake = v > FLY && v < READY ? Math.sin(v * 50) * 2 : 0, ready = v > READY + 0.12;
    newcomer.setAttribute('transform', `translate(${(x + shake).toFixed(1)} 0) rotate(${(v < COME ? (1 - come) * -9 : -leaves * 7).toFixed(1)} 0 ${FLOOR})`); wind.style.opacity = v < 0.4 ? (1 - come).toFixed(2) : leaves > 0 ? 1 : 0;
    const run = ease((v - RUN[0]) / (RUN[1] - RUN[0])), away = ease((v - LEAVE + 0.15) / 0.5);
    for (const { g, node } of people) {
      const [, , [sx, sy], , hx, hy] = GEAR[g], side = Math.sign(hx), back = g === 3, px = back ? hx : hx + side * ((1 - run) * 420 + away * 26), py = back ? hy + (1 - run) * 60 : hy, u = clamp((v - FLY - g * EACH) / LAND), cheer = ready && v < LEAVE + 0.6, bob = run < 1 ? Math.abs(Math.sin(v * 26)) * 10 : cheer ? Math.abs(Math.sin(v * 11 + g)) * 22 : 0;
      const up = u > 0 ? 134 : 118, wide = u > 0 && u < 1 ? 26 : cheer ? 48 + Math.sin(v * 22 + g) * 8 : u >= 1 ? 42 : 30, top = u >= 1 && !cheer ? 40 : up; pose(node, px, py, bob, run < 1 ? side * -7 : 0, [px - wide, py - bob - top], [px + wide, py - bob - top]);
      const fx = px, fy = py - bob - 150, k = u * u * (3 - 2 * u), ix = lerp(fx, x + shake + sx, k), iy = lerp(fy, sy, k) - Math.sin(k * Math.PI) * 60; items[g].setAttribute('transform', `translate(${ix.toFixed(1)} ${iy.toFixed(1)}) rotate(${(u < 1 ? k * 360 : -leaves * 7).toFixed(0)})`); items[g].style.opacity = run > 0.05 || back ? 1 : 0; ticks[g].toggleAttribute('data-on', u >= 1);
    }
    const wave = ready ? Math.sin(clamp((v - READY - 0.12) / 0.3) * Math.PI) * 14 : 0; pose(chief, 0, 0, ready ? Math.abs(Math.sin(v * 11)) * 8 : 0, 0, [-34, -44], [14, -92]); sign_.setAttribute('transform', `translate(14 -20) rotate(${wave.toFixed(1)})`);
    box_.toggleAttribute('data-go', ready); set(go, ready ? 'Go' : 'Stop'); say.toggleAttribute('data-on', ready && v < LEAVE + 0.12);
  } });
  buttons.forEach((b, i) => b.addEventListener('click', () => { dress(i); hold = true; if (!STILL) from = scene.t; scene.redraw(); }));
  return scene;
}
