// One job, done in two or three ways, in a picture everybody knows; a board comes down and says whether it worked. Each question on /studies has one. A scene gives its
// drawing (groups .s0, .s1, .s2 belong to one way each), its words, and frame(), which moves it; what was measured stands below it, in the experiments.
import { STILL, clamp, press, timeline } from '../../scene.js';
import { STORY } from './story.js';
import { arm, arms, figure, keys, limbs, line, move, n, on, reach, says, shadow, stage, tell } from '../../agent-communication/parts.js';

export { STILL, arm, arms, clamp, figure, limbs, move, n, on, reach, says, shadow };
export { ease, hash, lerp, outExpo } from '../../scene.js';
const MARK = { yes: 'M6 15l6.500 7L25 8', no: 'M8 8l15 15M23 8L8 23', same: 'M7 11h17M7 20h17', ask: 'M10 11q0-6 6-6t6 6q0 4-6 7v3M16 26v.1' };
/** What came of it: 'yes' it worked, 'no' it didn't, 'same' it made no difference, 'ask' nobody knows. */
export const board = ([how, text], i) => `<p class="wy-v wy-v${i}" data-v="${how}"><svg viewBox="0 0 31 31" aria-hidden="true"><path d="${MARK[how]}"/></svg><span>${text}</span></p>`;
/** Somebody with a shadow, feet on (x, y): pose() moves both hands, given from the feet. */
export const body = (who, x, y, cls = '', k = 1, extra = '') => `<g class="bd ${cls}" data-w="${who}" transform="translate(${x} ${y}) scale(${k})">${shadow(0, 4, 50)}<g>${figure(who)}${extra}</g>${limbs(who, 0, 0, 'lm')}</g>`;
export const pose = (node, left, right) => { const who = node.dataset.w, l = node.lastElementChild.children; reach(l[0], who, 0, 0, -1, ...left); reach(l[1], who, 0, 0, 1, ...right); };
/** What a thing in the picture stands for, in one of its ways. */
const sign = ([way, text, x, y, edge]) => `<p class="wy-g s${way}${edge ? ` is-${edge}` : ''}" style="--x:${x};--y:${y}" aria-hidden="true">${text}</p>`;
/** An agent in a crowd, small and without arms, feet on (x, y), 40 high. */
export const mini = (x, y, coat, k = 1) => `<g transform="translate(${n(x)} ${n(y)}) scale(${n(k * 100) / 100})"><path d="M0-34v-6" stroke="${coat}" stroke-width="2.400"/><circle cy="-41" r="2.600" fill="${coat}"/><rect x="-8" y="-12" width="16" height="12" rx="4" fill="${coat}"/><rect x="-13" y="-35" width="26" height="22" rx="7" fill="${coat}"/><rect x="-9.500" y="-31.500" width="19" height="15" rx="4.500" fill="#1a1c2e"/><path d="M-4-26v4M4-26v4" stroke="#fff" stroke-width="2.400" stroke-linecap="round"/></g>`;
export const COATS = ['#e5794e', '#6f92f5', '#58a9cf', '#a98be0', '#5aa889', '#cdbf9f', '#7d8494'];

/** `verdicts` and `lines` have one entry for each way, `len` how many seconds it plays. */
export function ways({ name, h, art, words = '', label, names, lines, verdicts, len = 5.4, when = 1.7, refs = () => ({}), frame }) {
  const [heads, signs] = STORY[name];
  return {
    html: `<div class="wy wy--${name}" data-at="0"><div class="wy-h">${heads.map((text, i) => `<p class="s${i}">${text}</p>`).join('')}</div>${stage('wy-s', h, art, signs.map(sign).join('') + words + verdicts.map(board).join(''))}${keys(label, names, 0)}${line(lines, 0)}</div>`,
    mount(host) {
      const el = host.querySelector(`.wy--${name}`), g = (q) => [...el.querySelectorAll(q)], ks = g('.ac-k button'), text = el.querySelector('.ac-l > span'), boards = g('.wy-v'), parts = refs(g, el);
      let at = 0, since = STILL ? 99 : 0, held = false, scene;
      const put = (i, by) => { at = i; since = STILL ? 99 : 0; if (by) held = true; el.dataset.at = i; press(ks, i); tell(text, lines[i], held); if (STILL) scene?.redraw(); };
      ks.forEach((k, i) => { k.onclick = () => put(i, true); }); put(0);
      scene = timeline({ el, still: 2, frame(t, dt) { since += dt; if (!held && !STILL && since > len) put((at + 1) % names.length); boards.forEach((b, i) => on(b, 'data-on', i === at && since > (Array.isArray(when) ? when[i] : when))); frame({ ...parts, t, dt, at, since: STILL ? 99 : since }); } });
    },
  };
}
