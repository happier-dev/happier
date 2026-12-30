// Teams are chosen in the school yard. The shining towers go first, as always. Then the captain points at the wall, and the old laptop
// looks behind itself to see who is meant. Everybody plays: each one gets an agent and a job that suits it.
import { head, mark } from '../../scenes/markup.js';
import { STILL, timeline } from '../../scenes/scene.js';
import { stand } from '../../scenes/discussions/cast.js';
import { sign } from '../../scenes/teams/people.js';

const INK = '#1d1b1c';
const r = (x, y, w, h, fill, rx = 4, more = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}"${more}/>`;
const line = (d, stroke, w, more = '') => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"${more}/>`;
const legs = (from, a, b, sock, shoe) => [a, b].map((x) => `<g class="yleg">${line(`M${x} ${from}V203`, sock, 9)}<path d="M${x - 11} 212v-3c0-13 24-13 26 1v2z" fill="${shoe}" stroke="${INK}" stroke-width="2"/></g>`).join('');
/** The mouth at the wall, and the one after being picked. */
const mouths = (glum, happy, c, w, more = '') => line(glum, c, w, `${more} class="yglum"`) + line(happy, c, w, `${more} class="yhappy"`);
const eyes = (x1, x2, y, size, fill = INK) => `<g class="ye"><circle cx="${x1}" cy="${y}" r="${size}" fill="${fill}"/><circle cx="${x2}" cy="${y}" r="${size}" fill="${fill}"/></g>`;
const body = (inner) => `<svg viewBox="0 0 156 214" aria-hidden="true">${inner}</svg>`;

const beige = body(`${legs(168, 58, 98, '#fff', '#3f7fc4')}${line('M26 150c-14 10-14 24-6 34M130 150c14 10 14 24 6 34', '#c4b793', 9)}${r(20, 132, 116, 42, '#d9cda9', 6)}${r(20, 164, 116, 10, '#c4b793', 5)}${r(84, 142, 42, 5, '#8f8467', 2)}${r(84, 151, 42, 3, '#8f8467', 1)}${r(30, 144, 12, 12, '#c4b793', 3)}<circle cx="50" cy="150" r="3" fill="#59b36b"/>
  ${r(62, 120, 32, 14, '#c4b793', 2)}${r(18, 24, 120, 100, '#e3d8b6', 12)}${r(18, 108, 120, 16, '#d2c59f', 8)}${r(32, 36, 92, 66, '#1d3429', 12)}<g class="ye">${r(54, 56, 9, 14, '#9dffba', 1)}${r(92, 56, 9, 14, '#9dffba', 1)}</g>${mouths('M70 86h16', 'M66 82h6v5h12v-5h6', '#9dffba', 4)}`);
const keys = ['G', 'H', 'J', '', 'L'].map((k, i) => (k ? `${r(35 + i * 18, 151, 15, 13, '#2b2e33', 3)}<text x="${42.5 + i * 18}" y="161" font-size="9" font-weight="600" fill="#f2efe9" text-anchor="middle">${k}</text>` : r(35 + i * 18, 151, 15, 13, '#878d95', 3))).join('');
const deck = '<path d="M20 132h116l12 40q0 5-6 5H14q-6 0-6-5z" fill="#c5cad0"/>', cord = line('M138 160c22 4 8 26 14 38s10 10 4 14', '#33363b', 4);
const laptop = body(`${legs(172, 60, 96, '#fff', '#d8574b')}${cord}${deck}${r(28, 138, 100, 8, '#2b2e33', 2)}${keys}${r(62, 167, 32, 7, '#b2b8bf', 2)}${line('M14 150c-12 8-14 20-8 30', '#c5cad0', 8)}
  ${r(16, 44, 124, 90, '#c5cad0', 9)}${r(23, 51, 110, 74, '#1f2a44', 4)}<path d="M112 51l-10 22 8 8-12 26" fill="none" stroke="#5a6a92" stroke-width="1.6"/>${eyes(58, 94, 82, 7.5, '#f2efe9')}<g class="ye"><circle cx="60" cy="83" r="3.4" fill="${INK}"/><circle cx="96" cy="83" r="3.4" fill="${INK}"/></g>${mouths('M69 108q7-5 14 0', 'M64 103q12 11 24 0', '#f2efe9', 3.4)}`);
const behind = body(`${legs(172, 60, 96, '#fff', '#d8574b')}<path d="M20 132h116l12 40q0 5-6 5H14q-6 0-6-5z" fill="#aab0b8"/>${r(16, 44, 124, 90, '#d3d7dc', 9)}<g transform="rotate(-9 50 74)">${r(28, 60, 46, 26, '#ffd34d', 5)}<text x="51" y="78" font-size="14" font-weight="700" fill="${INK}" text-anchor="middle">2016</text></g><circle cx="108" cy="72" r="16" fill="#fff"/>${sign('linux', 98, 62, 20, INK)}<g transform="rotate(12 74 112)">${r(48, 102, 52, 18, '#e8734f', 9)}<text x="74" y="115" font-size="11" font-weight="700" fill="#fff" text-anchor="middle">it works</text></g>`);
const mini = body(`${legs(176, 62, 94, '#fff', '#4b9a78')}${r(30, 116, 96, 66, '#4a4f57', 15)}${r(30, 116, 96, 14, '#5f656e', 10)}${eyes(60, 96, 146, 9, '#fff')}<g class="ye"><circle cx="60" cy="148" r="4.4" fill="${INK}"/><circle cx="96" cy="148" r="4.4" fill="${INK}"/></g>${mouths('M73 162h10', 'M70 159q8 8 16 0', '#fff', 3)}<circle cx="116" cy="124" r="2.6" fill="#7ee2b0"/>
  ${line('M54 172c-6-14 48-16 50-2s-46 16-44 3 34-10 36-1', '#e9e4d8', 5)}${line('M104 172c8 2 8 12 2 18', '#e9e4d8', 5)}${r(96, 188, 18, 12, '#e9e4d8', 3)}${line('M101 200v7M109 200v7', '#c9b26a', 3)}${line('M30 152c-10 14 6 24 26 18M126 152c10 14-6 24-26 18', '#5f656e', 9)}`);
const fan = (y, c) => `<circle cx="78" cy="${y}" r="20" fill="none" stroke="${c}" stroke-width="5"/>${line(`M78 ${y - 13}v26M65 ${y}h26`, c, 3, ' opacity=".55"')}`;
const gaming = body(`${legs(178, 58, 98, '#17181d', '#f4f4f4')}${line('M34 104c-26 8-24 34-4 34M122 104c26 8 24 34 4 34', '#23252d', 11)}${r(30, 14, 96, 168, '#23252d', 11)}${r(38, 72, 80, 102, '#111218', 7)}${fan(98, '#ff4fa3')}${fan(147, '#38d6ff')}${line('M44 23h68', '#9b6bff', 4)}<path d="M44 38h30l-4 14H52zM82 38h30l-8 14H86z" fill="#fff"/><g class="ye"><circle cx="62" cy="45" r="3.6" fill="${INK}"/><circle cx="94" cy="45" r="3.6" fill="${INK}"/></g>${line('M70 62q12 6 20-3', '#fff', 3)}`);
const station = body(`${legs(178, 60, 96, '#9aa1a9', '#1d1b1c')}${line('M40 100c-22 14-16 40 2 46M116 100c18 14 24 34 20 54', '#d9dde2', 11)}${r(36, 18, 84, 164, '#eef0f3', 13)}${[0, 1, 2, 3, 4].map((y) => [0, 1, 2, 3, 4].map((x) => `<circle cx="${54 + x * 12}" cy="${106 + y * 13}" r="4" fill="#bcc2ca"/>`).join('')).join('')}${eyes(64, 92, 52, 4.6)}${line('M56 42l12-3M88 39l12 3', INK, 2.6)}${line('M70 70q10 5 18-2', INK, 3)}`);

// [name, its job, the agent it gets, the place in the row, the place on a phone, how it is drawn]
const ALL = [
  ['Old office PC', 'runs the tests', 'codex', -2.5, [-1, 1], beige, 34], ['Old laptop', 'fixes small bugs', 'claude', -1.5, [0, 1], laptop + behind, 46], ['Mini computer', 'works all night', 'antigravity', -0.5, [1, 1], mini, 60],
  ['Gaming PC', 'runs its own models', 'opencode', 1.5, [0, 0], gaming, 30], ['Workstation', 'builds the app', 'claude', 2.5, [1, 0], station, 30],
];
const LAPTOP = 1, OLD = [0, 1, 2];
const at = (x, [mx, my]) => `--x:${x};--mx:${mx};--my:${my}`;

export const html = ({ id, more }) => `${head({ id, more, h2: 'That old laptop? You’re&nbsp;hired.', p: 'Every Mac, Windows PC and Linux box can work for you.' })}
  <div class="yd"><div class="yd__trees" aria-hidden="true"></div><div class="yd__wall" aria-hidden="true"><svg class="yd__chalk" viewBox="0 0 1500 250">${line('M150 250V96h270v154M1130 210v-76M1168 210v-76M1100 160h98M1100 188h98', '#fff', 5)}${line('M1112 146l8 8m0-8l-8 8M1144 196l10 8m0-8l-10 8', '#fff', 3)}<circle cx="1149" cy="174" r="6" fill="none" stroke="#fff" stroke-width="3"/></svg></div><div class="yd__floor" aria-hidden="true"></div>
    <span class="yd__k" aria-hidden="true">K</span>
    ${ALL.map(([name, job, agent, x, m, drawing, top], i) => `<button type="button" class="yd__c" data-in style="${at(x, m)};--mt:${top}%"><span class="yd__b">${drawing}</span><span class="yd__m" aria-hidden="true">${mark(agent)}</span>${i === LAPTOP ? '<span class="yd__me" aria-hidden="true">Me?</span>' : ''}<span class="yd__l"><b>${name}</b>${job}</span></button>`).join('')}
    <div class="yd__c yd__cap" data-in style="${at(0.5, [-1, 0])}"><svg viewBox="0 0 156 214" aria-hidden="true">${[48, 108].map((x) => `<g class="yd__arm">${line(`M${x} 98V146`, '#a9502d', 14)}<circle cx="${x}" cy="150" r="8" fill="#dd7d57"/>${line(`M${x} 154v10`, '#dd7d57', 6)}</g>`).join('')}</svg>${stand('claude')}<p class="yd__say" aria-live="polite">All of you!</p></div>
    <p class="yd__do"><button type="button">Choose again</button></p>
  </div>`;

/** What the captain says, and from which second. The laptop looks to the side, turns round, and turns back. */
const SAYS = [[0.5, 'You.', 62], [1.5, 'And you.', 62], [2.7, 'And… you.', -62], [5.1, 'All of you!', -78]];
const PICKED = { 3: 0.6, 4: 1.6 }, ALLIN = 5.15, END = 9, LOOK = [[2.9, 'other'], [3.3, 'back'], [4.25, ''], [4.95, 'down']];
export function mount(el) {
  const all = [...el.querySelectorAll('button.yd__c')], captain = el.querySelector('.yd__cap'), say = el.querySelector('.yd__say'), button = el.querySelector('.yd__do button');
  let clock = STILL ? END : 0.35, early = new Set();
  const flag = (node, name, on) => { if (node.hasAttribute(name) !== on) node.toggleAttribute(name, on); };
  const attr = (node, name, v) => { if (node.getAttribute(name) !== v) node.setAttribute(name, v); };
  function paint() {
    const now = SAYS.findLast(([t]) => clock >= t), words = now?.[1] ?? '', whole = clock >= ALLIN;
    if (say.textContent !== words) say.textContent = words;
    const side = now ? now[2] : 0; captain.style.setProperty('--left', `${side < 0 ? -side : 14}deg`); captain.style.setProperty('--right', `${side > 0 ? -side : -14}deg`); captain.style.setProperty('--gaze', `${side ? Math.sign(side) * 6 : 0}px`);
    flag(captain, 'data-talk', !!now && clock < now[0] + 0.45);
    all.forEach((c, i) => {
      const since = whole && OLD.includes(i) ? ALLIN + i * 0.09 : PICKED[i] ?? Infinity, on = clock >= since || early.has(i);
      if (on && !c.hasAttribute('data-in')) { c.toggleAttribute('data-run', true); setTimeout(() => c.removeAttribute('data-run'), 700); }
      flag(c, 'data-in', on);
      attr(c, 'data-look', on ? '' : i === LAPTOP ? LOOK.findLast(([t]) => clock >= t)?.[1] ?? 'down' : clock > 1.5 && clock < 2.7 ? 'side' : clock > 3 && clock < 4.6 ? 'side' : 'down');
    });
    flag(all[LAPTOP], 'data-asks', clock > 4.3 && !whole && !early.has(LAPTOP));
    const word = whole ? 'Choose again' : 'All of you!'; if (button.textContent !== word) button.textContent = word;
  }
  button.addEventListener('click', () => { if (clock < ALLIN) clock = STILL ? END : ALLIN; else { clock = 0; early = new Set(); } paint(); });
  all.forEach((c, i) => c.addEventListener('click', () => {
    if (c.hasAttribute('data-in')) { c.toggleAttribute('data-hop', true); setTimeout(() => c.removeAttribute('data-hop'), 450); return; }
    early.add(i); paint();
  }));
  return timeline({ el, frame(t, dt) { if (clock < END) clock += dt; paint(); } });
}
