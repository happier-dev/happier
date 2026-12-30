// Typing your PIN at a flea market. The agent wants the lamp, you pay, and the whole queue looks up into the air until you are done: everybody knows
// that they may be there and mustn't look. A secret works the same way: the agent uses it, and nobody in the chat gets to see it.
import { STILL, clamp, ease, lerp, set, timeline } from '../scene.js';
import { agent, each, el, guy, put, reach, says, show, stage } from './parts.js';

const LAMP = '<svg viewBox="0 0 80 120" width="66" height="99"><path d="M22 8h36l16 46H6z" fill="#ffd66b"/><path d="M22 8h36l4 12H18z" fill="#fff1c0"/><path d="M40 54v46" stroke="#8a5a34" stroke-width="7"/><path d="M18 112q0-16 22-16t22 16z" fill="#8a5a34"/><path class="wy-pin__on" d="M4 60l-10 14M76 60l10 14M40 62v0" stroke="#ffd66b" stroke-width="5" stroke-linecap="round"/></svg>';
const READER = `<svg viewBox="0 0 90 130" width="90" height="130"><rect x="2" y="2" width="86" height="126" rx="12" fill="#2b2a33"/><rect class="wy-pin__d" x="12" y="12" width="66" height="30" rx="5"/>${each(4, (i) => `<circle class="wy-pin__s" cx="${24 + i * 14}" cy="27" r="4.500"/>`)}<path class="wy-pin__ok" d="M36 27l7 7 13-14" fill="none" stroke="#1f6b45" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>${each(12, (i) => `<rect x="${14 + (i % 3) * 22}" y="${52 + Math.floor(i / 3) * 18}" width="18" height="13" rx="3.500" fill="${i === 9 ? '#d8574b' : i === 11 ? '#4fa56b' : '#e9e4d8'}"/>`)}</svg>`;
const THINGS = `<g fill="#d9ccb4"><path d="M-190 256v-42q0-10 10-10h26q10 0 10 10v42z"/><circle cx="-116" cy="238" r="18" class="wy-t1"/><path d="M196 256q-6-40 18-52 24 12 18 52zM254 256v-30h56v30z" class="wy-t2"/><path d="M330 256v-56h12v56zM350 256v-44h12v44z"/></g>`;
const MARKET = `<path d="M-1200 330h2400v200h-2400z" class="wy-g"/>${each(24, (i) => `<path d="M${-1200 + i * 100} 0h100v44q0 22-50 22t-50-22z" class="wy-aw${i % 2}"/>`)}<path d="M-1200 0h2400v10h-2400z" fill="#000" opacity=".12"/>${[-1000, -560, 470, 900].map((x) => `<path d="M${x} 20v316" class="wy-pole"/>`).join('')}`;
/** Who stands around: [who, x, y, width]. Agents and people take turns. */
const CROWD = [['claude', -236, 366, 84], ['ben', -336, 356, 84], ['codex', -438, 366, 80], ['ana', -536, 356, 82], ['kimi', -632, 366, 78], ['jules', -728, 356, 84], ['antigravity', -824, 366, 80], ['sam', -918, 356, 82], ['opencode', 436, 366, 80], ['alex', 532, 356, 82], ['cursor', 630, 366, 78], ['priya', 728, 356, 84], ['copilot', 824, 366, 80], ['maya', 920, 356, 82]];
const isGuy = (id) => ['ben', 'ana', 'jules', 'sam', 'alex', 'priya', 'maya'].includes(id);

export const html = `<div class="wy wy-pin">${stage(430, MARKET, `${CROWD.map(([id, x, y, w]) => el(`wy-look${isGuy(id) ? ' wy-look--p' : ''}`, x, y, isGuy(id) ? guy(id) : agent(id), w)).join('')}
  ${el('wy-look wy-look--p wy-pin__v', 150, 342, guy({ hair: 'bun', tint: 5, skin: 4, cloth: '#c9764f', extra: 'glasses' }, { arm: 'hold' }), 90)}<svg class="wy-bg wy-pin__t" viewBox="-1200 0 2400 430" width="2400" height="430">${THINGS}<path d="M-212 256h590v16h-590z" fill="#b27c4d"/><path d="M-200 272h566v76q-28 14-56 0t-56 0-56 0-56 0-56 0-56 0-56 0-56 0-56 0-62 0z" class="wy-cl"/></svg>
  ${el('wy-pin__y', -64, 382, guy({ hair: 'bob', tint: 1, skin: 3, cloth: '#3f7f9b' }, { arm: 'hold' }), 96)}${el('wy-pin__r', 40, 262, READER, 90)}${el('wy-pin__l', 270, 258, LAMP, 66)}
  ${says('wy-pin__b1', -236, 226, 'Lovely weather.')}${says('wy-pin__b2', 150, 128, 'Is that a pigeon?')}${says('wy-pin__b3', -236, 226, 'Didn’t see a thing.')}`)}
  <button type="button" class="wy-go">Type it again</button></div>`;

const DIGIT = [1.3, 1.65, 2, 2.35], LOOK = 0.9, PAID = 2.9, BACK = 3.2, END = 9;
export function mount(host) {
  const root = host.querySelector('.wy-pin'), q = (s) => root.querySelector(s), dots = [...root.querySelectorAll('.wy-pin__s')], reader = q('.wy-pin__r'), lamp = q('.wy-pin__l'), b = [1, 2, 3].map((n) => q(`.wy-pin__b${n}`)); let t0 = 0, now = 0, small = null;
  const draw = (t) => {
    now = t; let u = t - t0; if (u > END) { t0 = t; u = 0; } if (STILL) u = 2.6; const near = reach(root) < 420; if (near !== small) { small = near; root.querySelector('.wy-look').style.setProperty('--x', near ? '-172px' : '-236px'); [b[0], b[2]].forEach((n) => n.style.setProperty('--x', near ? '-150px' : '-236px')); }
    root.toggleAttribute('data-look', u > LOOK && u < BACK); root.toggleAttribute('data-paid', u > PAID);
    dots.forEach((d, i) => d.classList.toggle('on', u > DIGIT[i] && u < PAID)); const tap = DIGIT.some((d) => u > d && u < d + 0.12) ? 1 : 0; put(reader, 40, 262 + tap * 3, { s: 1 - tap * 0.03 });
    show(b[0], u > 1 && u < PAID ? 1 : 0); show(b[1], u > 1.9 && u < BACK + 0.3 && !near ? 1 : 0); show(b[2], u > 4.3 && u < 8.2 ? 1 : 0);
    const g = ease((u - 3.3) / 0.8); put(lamp, lerp(270, near ? -132 : -196, g), lerp(258, 292, g) - Math.sin(g * Math.PI) * 90);
  };
  timeline({ el: root, still: 2.6, frame: draw }); set(q('.wy-go'), 'Type it again');
  q('.wy-go').onclick = () => { t0 = now - LOOK; };
}
