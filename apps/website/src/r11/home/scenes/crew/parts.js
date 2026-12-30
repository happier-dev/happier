// What the team's scenes on Home share: people and agents who stand with their feet on (0, 0), their arms left out so that each scene can
// move them, and the stage they stand on. A stage is 2000 units wide with its middle at x = 0; `--u` in the scene's CSS says how large a unit is.
import { PEOPLE, person, sign } from '../../../scenes/teams/people.js';

/** An agent's colours: [the body, its logo on the dark face]. */
export const AGENTS = { claude: ['#e5794e', '#f09a72'], codex: ['#e9e4d8', '#f6f3ec'], antigravity: ['#6f92f5', '#9db6ff'], opencode: ['#cdbf9f', '#f6f3ec'], cursor: ['#7d8494', '#f6f3ec'], copilot: ['#a98be0', '#d9c8ff'], gemini: ['#58a9cf', '#a9defa'], qwen: ['#8f7ae6', '#c3b6ff'], kimi: ['#5aa889', '#c4f0dc'] };
const DARK = '#2c2f45';
export const isAgent = (id) => id in AGENTS;

/** Somebody without arms, feet on (0, 0): a person is 226 tall, an agent 175. `legs: false` for whoever stands behind something. */
export function figure(id, { legs = true } = {}) {
  if (isAgent(id)) {
    const [coat, ink] = AGENTS[id];
    return `<g transform="scale(1.4) translate(-50 -124)">${legs ? `<path d="M40 104v15M60 104v15" stroke="${DARK}" stroke-width="12" stroke-linecap="round"/>` : ''}<path d="M50 14V5" stroke="${DARK}" stroke-width="3"/><circle cx="50" cy="5" r="4.500" fill="${coat}"/><rect x="25" y="62" width="50" height="50" rx="14" fill="${coat}"/><rect x="43" y="56" width="14" height="9" fill="${DARK}"/><rect x="19" y="12" width="62" height="47" rx="15" fill="${coat}"/><rect x="25" y="17.500" width="50" height="36" rx="10" fill="#1a1c2e"/>${sign(id, 37, 22.5, 26, ink)}</g>`;
  }
  let art = person(id, { full: true }).replace(/^<svg[^>]*>|<\/svg>$/g, '').replace(/<path d="M31 106c-7[^>]*><circle cx="26"[^>]*>/, '').replace(/<path d="M90 106c7[^>]*><circle cx="95"[^>]*>/, '');
  art = art.replace('<rect x="52" y="68" width="16" height="22" rx="8"', '<rect x="51" y="68" width="18" height="26" rx="8"');
  if (!legs) art = art.replace(/<path d="M50 150v76M71[^>]*><path d="M41 236[^>]*>/, '');
  return `<g transform="translate(-60 -236)">${art}</g>`;
}
/** Somebody's arms: how far the shoulders are from the middle and how high, how thick and how long an arm is, and its colours. */
export const arms = (id) => (isAgent(id) ? { dx: 32, dy: -74, w: 12.6, long: 62, sleeve: AGENTS[id][0], hand: DARK } : { dx: 28, dy: -130, w: 15, long: 80, sleeve: (PEOPLE[id] ?? id).cloth, hand: person(id, { full: true }).match(/cx="26" cy="154" r="7.5" fill="(#\w+)"/)[1] });

/** An arm from a shoulder to a hand, with an elbow that gives way to `bend` (1 or -1). */
export function arm(sx, sy, hx, hy, long = 78, bend = 1) {
  const dx = hx - sx, dy = hy - sy, d = Math.hypot(dx, dy) || 1, give = Math.sqrt(Math.max(0, long * long - d * d)) * 0.72 * bend;
  return `M${sx.toFixed(1)} ${sy.toFixed(1)}Q${((sx + hx) / 2 - (dy / d) * give).toFixed(1)} ${((sy + hy) / 2 + (dx / d) * give).toFixed(1)} ${hx.toFixed(1)} ${hy.toFixed(1)}`;
}

/** The stage: one drawing, and the words that lie over it. A word's place is `at(x, y)` in the drawing's units. */
export const stage = (name, height, drawing, words = '') => `<div class="crw ${name}" style="--h:${height}"><svg class="crw__d" viewBox="-1000 0 2000 ${height}" aria-hidden="true">${drawing}</svg>${words}</div>`;
export const at = (x, y) => `--x:${x};--y:${y}`;
