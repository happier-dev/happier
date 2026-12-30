// What several scenes of PRs & Issues share: one row of buttons, a logo inside a drawing, and the agent as a small helper with its logo for a face.
import { TREE_MARKS_URL } from '../../engines/tree-mark.js';

export const keys = (label, list, on = 0, cls = '') => `<div class="is-keys${cls && ` ${cls}`}" role="group" aria-label="${label}">${list.map((text, i) => `<button type="button" aria-pressed="${i === on}">${text}</button>`).join('')}</div>`;
export const sign = (id, x, y, size, ink = 'currentColor') => `<svg x="${x}" y="${y}" width="${size}" height="${size}" fill="${ink}" color="${ink}"><use href="${TREE_MARKS_URL}#${id}"/></svg>`;
export const CHECK = '<svg class="is-ok" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.2 4.2L19 7"/></svg>';
export const NAME = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
const COAT = { claude: '#d97b52', codex: '#4b4e57', antigravity: '#5878e0' };
/** An agent on two legs, 90 by 130. `coat` puts something else on it, `hold` is drawn in its right hand (at 78, 78). */
export const helper = (id, { coat = COAT[id], hold = '', top = '' } = {}) => `<svg class="is-h" viewBox="0 0 90 130" aria-hidden="true"><g class="is-h__l"><path d="M36 92v30" stroke="#23252c" stroke-width="10" stroke-linecap="round"/><path d="M31 126h15" stroke="#15161a" stroke-width="7" stroke-linecap="round"/></g><g class="is-h__r"><path d="M54 92v30" stroke="#2f323b" stroke-width="10" stroke-linecap="round"/><path d="M49 126h15" stroke="#15161a" stroke-width="7" stroke-linecap="round"/></g>
  <path d="M24 70c-7 8-9 16-9 25" fill="none" stroke="${coat}" stroke-width="10" stroke-linecap="round"/><path d="M24 74c0-14 42-14 42 0l3 24c0 8-48 8-48 0z" fill="${coat}"/><circle cx="45" cy="36" r="29" fill="#fffaf0"/><circle cx="45" cy="36" r="29" fill="none" stroke="${coat}" stroke-width="4"/>${sign(id, 28, 19, 34, '#1d1a17')}${top}
  <g class="is-h__a">${hold}<path d="M65 72c8 2 11 6 12 9" fill="none" stroke="${coat}" stroke-width="10" stroke-linecap="round"/><circle cx="78" cy="82" r="6" fill="#fffaf0"/></g></svg>`;
