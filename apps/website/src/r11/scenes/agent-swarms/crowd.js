// What the crowds of this page are made of: which agents, in which paint, and their logos ready for a canvas.
import { bitmap } from '../scene.js';

export const MIX = ['claude', 'codex', 'antigravity', 'codex', 'claude', 'opencode', 'antigravity', 'claude', 'cursor', 'codex', 'grok', 'claude'];
export const NAME = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', opencode: 'OpenCode', cursor: 'Cursor', grok: 'Grok' };
/** The same paint in both themes: coats, cloths and canopies. */
export const PAINT = { claude: '#dd7b52', codex: '#2b2926', antigravity: '#4a72ee', opencode: '#8d877d', cursor: '#6f695f', grok: '#4a4641' };
export const logos = async (ids, px, fill) => Object.fromEntries(await Promise.all([...new Set(ids)].map(async (id) => [id, await bitmap(id, Math.round(px), fill(id))])));
/** The page's colour of an agent in this theme (scenes.css); the ones without a colour of their own take the text's. */
export const hues = (el) => { const css = getComputedStyle(el), rest = css.getPropertyValue('--fg-2').trim(); return (id) => css.getPropertyValue(`--${id}`).trim() || rest; };
export const token = (el, name) => getComputedStyle(el).getPropertyValue(name).trim();
