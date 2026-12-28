// What the scenes of Actions share: one row of things to press, and somebody whose logo is a face (the same figures as on Connect your assistant).
import { mark } from '../markup.js';

export { buddy } from '../connect-your-assistant/parts.js';
export const fmt = (n) => n.toLocaleString('en-US');
/** A coding agent's colour, and the colour its logo has on it. */
export const HUE = { claude: '#dd7b56', codex: '#8290a8', antigravity: '#6377ea', cursor: '#3f9b8c', opencode: '#c9a24a', openai: '#23a47f' };
/** The pressed one is what the scene shows. Each is a text, or [logo, text]. */
export const keys = (label, list, on = 0) => `<div class="a-k" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button" aria-pressed="${i === on}">${Array.isArray(x) ? `${mark(x[0])}<span>${x[1]}</span>` : x}</button>`).join('')}</div>`;
