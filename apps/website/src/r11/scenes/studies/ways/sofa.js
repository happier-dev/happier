// A sofa for the fifth floor. Asked at the door, "Which house?" costs nothing. Asked at the top, it costs five floors down and five up.
import { STILL, body, clamp, move, n, on, pose, says, ways } from './ways.js';

const H = 680, G = 618, FL = 108, SOFA = '<path d="M-64-40v-30q0-14 14-14h100q14 0 14 14v30z" fill="#e0a02c"/><path d="M-76-52q0-12 12-12t12 12v40h-24zM52-52q0-12 12-12t12 12v40h-24zM-56-44h112v30h-112z" fill="#f0b73e"/><path d="M-58-12v10M58-12v10" stroke="#8a5a34" stroke-width="7"/>';
const house = (x, c, d) => `<g transform="translate(${x} 0)"><path d="M-170 ${G - FL * 5}h340v${FL * 5}h-340z" fill="${c}"/><path d="M-188 ${G - FL * 5}h376l-40-44h-296z" fill="${d}"/>${Array.from({ length: 5 }, (_, f) => { const y = G - FL * f, s = f % 2 ? -1 : 1; return `<path d="M-156 ${y - FL + 10}h312v${FL - 16}h-312z" fill="var(--room)"/>${f < 4 ? `<path d="M${-136 * s} ${y - 6}L${120 * s} ${y - FL + 8}" stroke="var(--stair)" stroke-width="11" stroke-dasharray="17 5"/>` : ''}`; }).join('')}<path d="M-24 ${G - 74}h48v74h-48z" fill="${d}"/></g>`;
/** Where the sofa is after k of the way up a house whose middle is x. */
const climb = (x, k) => { const f = Math.min(3.999, k * 4), i = Math.floor(f), u = f - i, s = i % 2 ? -1 : 1; return [x + (-38 + u * 76) * s, G - 12 - (i + u) * FL]; };

export const scene = ways({
  name: 'ask', h: H, label: 'When it asks', names: ['At the door', 'At the top'], when: [3, 2.9], len: 6,
  verdicts: [['yes', 'Right house, first time'], ['no', 'All the way down again']],
  lines: ['<b>One question at the start.</b> Told after a tenth of the work what it’s for, agents solved 78 of 100.', '<b>The same question, too late.</b> After 70% of the work, the answer was worth no more than none at all.'],
  art: `<path d="M-1000 0h2000v${H}h-2000z" fill="var(--sky)"/><g fill="var(--cloud)"><ellipse cx="-20" cy="150" rx="70" ry="20"/><ellipse cx="26" cy="136" rx="44" ry="22"/></g>${[-880, 880].map((x) => `<path d="M${x - 150} 250h300v${G - 250}h-300z" fill="var(--far)"/>`).join('')}<path d="M-1000 ${G}h2000v${H}h-2000z" fill="var(--street)"/>${house(-340, 'var(--red)', 'var(--red-2)')}${house(340, 'var(--blue)', 'var(--blue-2)')}
    <g class="so-g"><g class="so-s">${SOFA}</g>${body('claude', -86, 0, 'so-w', 0.5)}${body('gemini', 86, 0, 'so-w', 0.5)}</g>`,
  words: `${says('Which house?', -60, 470, 'wy-q so-q0')}${says('The blue one.', 52, 540, 'wy-q so-q1')}${says('Which house was it again?', -150, 250, 'wy-q so-q2')}${says('The blue one …', 30, 560, 'wy-q so-q3')}`,
  refs: (g) => ({ group: g('.so-g')[0], who: g('.so-w'), q: [0, 1, 2, 3].map((i) => g(`.so-q${i}`)[0]) }),
  frame({ t, at, since, group, who, q }) {
    const k = clamp((since - (at ? 0.2 : 1.3)) / 1.5), start = at ? [-340, G] : [0, G], go = climb(at ? -340 : 340, k), enter = at ? 1 : clamp((since - 0.95) / 0.35), x = k > 0 ? go[0] : start[0] + ((at ? -378 : 302) - start[0]) * enter, y = k > 0 ? go[1] : G, moving = (k > 0 && k < 1) || (enter > 0 && enter < 1 && !at);
    move(group, `translate(${n(x)} ${n(y - (moving && !STILL ? Math.abs(Math.sin(t * 16)) * 7 : 0))})`); who.forEach((w, i) => pose(w, i ? [-62, -60] : [-40, -40], i ? [40, -40] : [62, -60]));
    on(q[0], 'data-on', at === 0 && since > 0.1 && since < 1 && !STILL); on(q[1], 'data-on', at === 0 && since > 0.5 && since < 1.9 && !STILL); on(q[2], 'data-on', at === 1 && since > 1.9); on(q[3], 'data-on', at === 1 && since > 2.5);
  },
});
