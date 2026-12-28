// What the scenes of Connect your assistant share: the assistants and their colours, a row of things to press, and a session's state.
import { ANY_ASSISTANT, ASSISTANTS } from '../../engines/works-with.js';
import { mark as flat } from '../../engines/aui.js';
import { logo as sprite } from '../markup.js';

/** Every assistant the page names, and last the one you built yourself. `hue` is its body in a drawing, `ink` the logo on it. */
const HUE = { chatgpt: ['#23a47f', '#fff'], claude: ['#dd7b56', '#fff'], 'grok-bot': ['#cfc8ba', '#1c1b19'], cursor: ['#6377ea', '#fff'], 'codex-cli': ['#8290a8', '#14161b'], 'claude-code': ['#b9522f', '#fff'], 'any-mcp': ['#c69a63', '#33220f'] };
export const WHO = [...ASSISTANTS, ANY_ASSISTANT].map((a) => ({ ...a, hue: HUE[a.id][0], ink: HUE[a.id][1] }));
export const whoIs = (id) => WHO.find((a) => a.id === id);
/** A logo in one colour. The sprite has no MCP mark, so that one is drawn in place. */
export const logo = (id) => (id === 'mcp' ? flat(id, 18) : sprite(id));

/** One quiet row of things to press; the pressed one is what the scene shows. Each is a text, or [mark, text]. */
export const keys = (label, list, on = 0) => `<div class="ca-k" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button" aria-pressed="${i === on}"${Array.isArray(x) ? ` aria-label="${x[1]}"` : ''}>${Array.isArray(x) ? `${logo(x[0])}<span>${x[1]}</span>` : x}</button>`).join('')}</div>`;

/** A session's state as the app says it. */
export const WORDS = { needs: 'Needs you', work: 'Working', done: 'Done' };
export const state = (s) => `<em data-s="${s}">${WORDS[s]}</em>`;
export function setState(node, s) { if (node.dataset.s !== s) { node.dataset.s = s; node.textContent = WORDS[s]; } }

/** An assistant as somebody who can walk: its logo is its face, `--c` its colour. */
export const buddy = (id) => `<span class="ca-b"><svg viewBox="0 0 60 84" aria-hidden="true"><path d="M20 8L14 0M40 8l6-8" stroke="var(--c)" stroke-width="3" stroke-linecap="round"/><path class="legs" d="M23 66v14M37 66v14" stroke="var(--c)" stroke-width="7" stroke-linecap="round"/><path d="M14 52c-8 6-9 12-7 16M46 52c8 6 9 12 7 16" fill="none" stroke="var(--c)" stroke-width="6" stroke-linecap="round"/><rect x="15" y="40" width="30" height="34" rx="14" fill="var(--c)"/><rect x="4" y="4" width="52" height="44" rx="20" fill="var(--c)"/><rect x="10" y="10" width="40" height="32" rx="14" fill="#14161b"/></svg><i>${id === 'happier' ? '<img src="/r11/assets/logo-light.png" alt="" width="22" height="22" decoding="async">' : logo(id)}</i></span>`;
