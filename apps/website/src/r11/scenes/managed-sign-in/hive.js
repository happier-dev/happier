// The company as a beehive, as wide as the screen. Its bees fly in with the account they already have, stop at the entrance for a moment,
// and find the comb of their Team. On somebody's last day the bee flies off with a suitcase and the cell is empty. A wasp in a painted
// jumper is turned round at the entrance.
import { STILL, TAU, clamp, ease, hash, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { somebody } from '../teams/people.js';
import { headOf } from './parts.js';

const R = 36, STEP = 62.4, ROW = 54, TOP = 214, ROWS = 4, GATE = { x: 0, y: 150 };
/** Each Team's comb: its colour and the columns it has, counted from the middle. */
const TEAMS = [{ name: 'Design', c: '#f58f7c', from: -9, to: -6 }, { name: 'Platform', c: '#7fb8ef', from: -5, to: -2 }, { name: 'Support', c: '#8fd19e', from: 2, to: 5 }, { name: 'Data', c: '#c3a2ee', from: 6, to: 9 }];
const at = (col, row) => ({ x: col * STEP + (row % 2 ? STEP / 2 : 0), y: TOP + row * ROW });
const teamOf = (col) => TEAMS.find((t) => col >= t.from && col <= t.to);
const hex = (x, y, r) => Array.from({ length: 6 }, (_, i) => `${i ? 'L' : 'M'}${(x + Math.sin((i * TAU) / 6) * r).toFixed(1)} ${(y - Math.cos((i * TAU) / 6) * r).toFixed(1)}`).join('') + 'z';
const CELLS = Array.from({ length: ROWS }, (_, row) => Array.from({ length: 41 }, (_, i) => ({ col: i - 20, row, ...at(i - 20, row) }))).flat();
const COMB = CELLS.map((c, i) => { const t = teamOf(c.col); return `<path d="${hex(c.x, c.y, R)}" fill="var(--wax)"/><path d="${hex(c.x, c.y, R - 5)}" fill="${t ? t.c : hash(i) < 0.4 ? 'var(--honey)' : 'var(--cell)'}"${t ? ' opacity=".9"' : ''}/>`; }).join('');

const bee = (who, { wasp = false, bag = false } = {}) => `<svg class="mi-bee${wasp ? ' mi-bee--wasp' : ''}" viewBox="-40 -50 80 100" aria-hidden="true"><g class="mi-wing" style="transform-origin:-10px 2px"><ellipse cx="-27" cy="-4" rx="19" ry="11" transform="rotate(24 -27 -4)" fill="#fff" opacity=".78"/></g><g class="mi-wing" style="transform-origin:10px 2px"><ellipse cx="27" cy="-4" rx="19" ry="11" transform="rotate(-24 27 -4)" fill="#fff" opacity=".78"/></g>
  <path d="M0 44l-5-9h10z" fill="#2b1a10"/><ellipse cx="0" cy="17" rx="16" ry="21" fill="${wasp ? '#e8542f' : '#ffc93c'}"/><path d="M-15 10q15 6 30 0M-16 19q16 6 32 0M-13 28q13 5 26 0" stroke="#2b1a10" stroke-width="5.5" fill="none"/><path d="M-7-36c-2-9-7-11-11-10M7-36c2-9 7-11 11-10" stroke="#2b1a10" stroke-width="2.4" fill="none" stroke-linecap="round"/><circle cx="-18" cy="-46" r="3" fill="#2b1a10"/><circle cx="18" cy="-46" r="3" fill="#2b1a10"/>${headOf(who, -24, -41, 48)}
  ${wasp ? '<path d="M-13-14l9 3M13-14l-9 3" stroke="#2b1a10" stroke-width="3" stroke-linecap="round"/><path d="M-9 2c4-5 7-4 9-1 2-3 5-4 9 1-4 2-7 1-9-1-2 2-5 3-9 1z" fill="#2b1a10"/>' : ''}${bag ? '<g transform="translate(20 22)"><path d="M4-3v-5h8v5" fill="none" stroke="#5a2f1c" stroke-width="2.6"/><rect x="-1" y="-3" width="19" height="15" rx="3" fill="#a55a34"/></g>' : ''}</svg>`;

/** Who is in from the start, one or two to a row; then the ones who come, in this order. */
const HOME = [[-9, 1], [-8, 3], [-7, 0], [-6, 2], [-8, 1], [-5, 1], [-4, 3], [-3, 0], [-3, 2], [-2, 3], [-4, 1], [2, 0], [3, 2], [4, 1], [5, 3], [4, 3], [6, 0], [7, 2], [8, 1], [9, 3], [8, 3]].map(([col, row], i) => ({ ...at(col, row), who: somebody(i * 3 + 2) }));
const COMERS = [{ who: 'maya', cell: at(-6, 0), team: 'Design' }, { who: 'jonas', cell: at(3, 0), team: 'Support' }, { who: 'priya', cell: at(-2, 1), team: 'Platform' }, { who: 'ana', cell: at(7, 0), team: 'Data' }], NAMES = { maya: 'Maya', jonas: 'Jonas', priya: 'Priya', ana: 'Ana' };
const LEAVER = { who: 'ben', cell: at(5, 0) }, WASP = { hair: 'swoop', tint: 1, skin: 0, cloth: '#e8542f', extra: '' };
const inSay = (c) => `${NAMES[c.who]} came with the company account and went straight to ${c.team}.`;
const SAYS = { out: 'Ben’s last day. The company account is off, and so is the way in.', wasp: 'Nice stripes. But no company account, so no way in.' };

export const html = `<div class="mi mi-hive"><div class="mi-hive__s"><div class="mi-hive__w"><svg class="mi-hive__c" viewBox="-1320 0 2640 460" aria-hidden="true"><path d="M-1320 ${TOP - 42}C-900 ${TOP - 74}-500 ${TOP - 40}-190 ${TOP - 58}C-120 ${TOP - 64}-96 ${GATE.y - 72} 0 ${GATE.y - 72}S120 ${TOP - 64} 190 ${TOP - 58}C500 ${TOP - 40} 900 ${TOP - 74} 1320 ${TOP - 42}V460H-1320z" fill="var(--wax)"/>${COMB}<path d="M-52 ${GATE.y + 30}v-34a52 52 0 0 1 104 0v34z" fill="#3a1f10"/><path d="M-70 ${GATE.y + 28}H70v13H-70z" fill="#8a5128"/></svg>
    ${TEAMS.map((t) => `<b class="mi-hive__t" style="--c:${t.c};left:${(((t.from + t.to) / 2) * STEP + 15).toFixed(0)}px">${t.name}</b>`).join('')}<i class="mi-hive__l" aria-hidden="true"></i>
    ${HOME.map((h, i) => `<i class="mi-hive__b" data-home="${i}" style="transform:translate(${h.x.toFixed(1)}px, ${h.y}px)">${bee(h.who)}</i>`).join('')}<i class="mi-hive__b" data-b="out" style="transform:translate(${LEAVER.cell.x}px, ${LEAVER.cell.y}px)">${bee(LEAVER.who, { bag: true })}</i>
    ${COMERS.map((c) => `<i class="mi-hive__b" data-b="${c.who}" style="transform:translate(${c.cell.x.toFixed(1)}px, ${c.cell.y}px)">${bee(c.who)}</i>`).join('')}<i class="mi-hive__b" data-b="wasp">${bee(WASP, { wasp: true })}</i></div></div>
  <div class="mi-keys" role="group" aria-label="What happens at the hive"><button type="button">Somebody starts</button><button type="button">Somebody leaves</button><button type="button">A wasp tries</button></div>
  <p class="mi-say ed-reserve"><span aria-live="polite">${inSay(COMERS[0])}</span>${reserveHTML([...COMERS.map(inSay), SAYS.out, SAYS.wasp])}</p></div>`;

/** A flight: from the side of the sky to the entrance, a stop, over the comb to the cell. */
const FLY = 1.15, STOP = 0.45, WALK = 0.8;
export function mount(host) {
  const el = host.querySelector('.mi-hive'), home = [...el.querySelectorAll('[data-home]')], comers = COMERS.map((c) => el.querySelector(`[data-b="${c.who}"]`)), out = el.querySelector('[data-b="out"]'), wasp = el.querySelector('[data-b="wasp"]'), lamp = el.querySelector('.mi-hive__l'), buttons = [...el.querySelectorAll('button')], told = el.querySelector('.mi-say span');
  const came = COMERS.map(() => (STILL ? -99 : null)); let left = null, tried = null, now = 0, turn = 0, next = 0.15, held = false, step = 0;
  const start = () => { if (turn === COMERS.length) { came.fill(null); turn = 0; } came[turn] = STILL ? -99 : now; set(told, inSay(COMERS[turn])); turn += 1; };
  const leave = () => { left = STILL ? -99 : now; set(told, SAYS.out); }, sting = () => { tried = STILL ? -99 : now; set(told, SAYS.wasp); };
  const put = (node, x, y, r, s = 1) => { node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${r.toFixed(1)}deg) scale(${s})`; };
  const scene = timeline({ el, frame(t) {
    now = t; if (!STILL && !held && t > next) { const plan = ['start', 'start', 'wasp', 'start', 'leave', 'start'][step % 6]; step += 1; if (plan === 'start') start(); else if (plan === 'wasp') sting(); else leave(); next = t + 2.9; }
    const far = innerWidth / 2 + 80; let light = '';
    home.forEach((n, i) => put(n, HOME[i].x + (STILL ? 0 : Math.sin(t * 1.3 + i * 2) * 2), HOME[i].y - 3 + (STILL ? 0 : Math.sin(t * 2.1 + i) * 2.4), STILL ? 0 : Math.sin(t * 1.7 + i * 1.3) * 5, 0.78));
    COMERS.forEach((c, i) => {
      const u = came[i] === null ? -1 : t - came[i], side = i % 2 ? 1 : -1, node = comers[i]; node.style.visibility = u < 0 && !STILL ? 'hidden' : 'visible'; if (u < 0 && !STILL) return;
      if (u < FLY) { const k = ease(u / FLY), x = side * far * (1 - k), y = 40 + (GATE.y - 40) * k + Math.sin(k * 9) * 26 * (1 - k); put(node, x, y, -side * 12 * (1 - k)); } else if (u < FLY + STOP) { put(node, 0, GATE.y + Math.sin(t * 9) * 2, 0); light = u > FLY + 0.12 ? 'ok' : ''; }
      else { const k = ease((u - FLY - STOP) / WALK); if (u < FLY + STOP + 0.5) light = 'ok'; put(node, c.cell.x * k, GATE.y + (c.cell.y - 3 - GATE.y) * k + (STILL ? 0 : Math.sin(t * 2.1 + i) * 2.4 * k), (STILL ? 0 : Math.sin(t * 1.7 + i) * 5), 1 - 0.22 * k); }
    });
    { const u = left === null ? -1 : t - left, back = u > 5.2 && !STILL; if (back) left = null; if (u < 0 || back) put(out, LEAVER.cell.x, LEAVER.cell.y - 3 + (STILL ? 0 : Math.sin(t * 2.1) * 2.4), 0, 0.78); else { const k = STILL ? 1 : clamp(u / 2.2); put(out, LEAVER.cell.x + k * k * far, LEAVER.cell.y - ease(k * 1.4) * 230 + Math.sin(k * 14) * 10, 8 + Math.sin(t * 8) * 3, 0.78 + 0.22 * k); } out.toggleAttribute('data-bag', u >= 0 && !back); }
    { const u = tried === null ? -1 : t - tried, on = u >= 0 && u < 3.1; wasp.style.visibility = on || (STILL && u >= 0) ? 'visible' : 'hidden'; if (STILL && u >= 0) { put(wasp, -150, 90, -10); light = 'no'; } else if (on) { if (u < 1) { const k = ease(u); put(wasp, far * (1 - k), 60 + (GATE.y - 60) * k + Math.sin(k * 11) * 20 * (1 - k), 10 * (1 - k)); } else if (u < 1.7) { put(wasp, Math.sin(t * 40) * 3, GATE.y, 0); light = 'no'; } else { const k = clamp((u - 1.7) / 1.2); if (u < 2.1) light = 'no'; put(wasp, far * k * k * 1.1, GATE.y - 120 * k, -200 * k); } } }
    if (lamp.dataset.s !== light) lamp.dataset.s = light;
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = true; [start, leave, sting][i](); scene.redraw(); }; });
}
