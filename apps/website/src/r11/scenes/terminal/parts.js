// What the Terminal page draws its app with: the terminal panel as it stands in a session on a computer, the same on a phone with its
// key row and arrow pad, and Claude Code in its own terminal. Measured on the app's captures (public/r11/assets/lab/terminal). Colours
// in a line of output are written as <i g> (green), y, r, b (blue), p (purple), o (Claude) and d (quiet).
import { icon, mark } from '../../engines/aui.js';
import { deviceHTML, screenOf } from '../../engines/phone.js';

const svg = (d, size = 17) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const SMILE = '<svg width="20" height="20" viewBox="0 0 90 90" aria-hidden="true"><path fill="currentColor" d="M0 15C0 6.7 6.7 0 15 0h13.4c2.3 0 3.7 1.4 3.7 3.8v19c0 7 .5 7.7 5.6 7.7h14.6c5.6 0 5.6-1.4 5.6-8.5V3.8C57.9 1.4 59.3 0 61.6 0H75c8.3 0 15 6.7 15 15v60c0 8.3-6.7 15-15 15H15C6.7 90 0 83.3 0 75Z"/><path fill="none" stroke="var(--tw-win)" stroke-width="7.5" stroke-linecap="round" d="M22 58q23 22 46 0"/></svg>';
export const SPLIT = svg('<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><path d="M12 4.5v15"/>');
const RAIL = [svg('<path d="M5 4.5h14A1.5 1.5 0 0 1 20.5 6v9a1.5 1.5 0 0 1-1.5 1.5h-8L6 20.5v-4H5A1.5 1.5 0 0 1 3.5 15V6A1.5 1.5 0 0 1 5 4.5z"/>', 19), svg('<path d="M4 14.5 6.5 6h11l2.5 8.5V19H4z"/><path d="M4 14.5h4.5c.4 1.7 1.6 2.5 3.5 2.5s3.1-.8 3.5-2.5H20"/>', 19), icon('folder', 19), icon('workflow', 19)];

/** One tab: an agent's mark or a prompt, its name, and the dot that says what goes on (`live` or `asks`). */
export const tab = ({ name, by = '', dot = '' }, on = false) => `<span class="tw-tab"${on ? ' data-on' : ''}${dot ? ` data-dot="${dot}"` : ''}>${by ? mark(by, 15) : icon('terminal', 15)}<b>${name}</b>${dot ? '<i></i>' : ''}</span>`;
export const strip = (tabs, on, right = '') => `<div class="tw-strip" data-tabs>${tabs.map((t, i) => tab(t, i === on)).join('')}<em>${right}</em>${icon('plus', 17)}${icon('chevD', 14)}${SPLIT}${icon('more', 17)}</div>`;
/** A session's window with its terminals open wide. */
export const windowHTML = ({ title, sub, by = 'claude', tabs, on = 0, right = '', body, cls = '' }) => `<div class="tw ${cls}"><div class="tw-rail">${SMILE}<b data-on>${RAIL[0]}</b>${RAIL.slice(1).map((g) => `<b>${g}</b>`).join('')}</div>
  <div class="tw-main"><div class="tw-head"><i>${mark(by, 16)}</i><b data-title>${title}</b><span data-sub>${sub}</span>${icon('more', 18)}</div>${strip(tabs, on, right)}<div class="tw-body">${body}</div></div></div>`;

const KEYS = ['Esc', 'Tab', 'Ctrl', '⌥', '⌃C', '⌃D', '|', '~', '/'];
const pad = [['up', 'M6 14.5l6-6 6 6', 'Up'], ['left', 'M14.5 6l-6 6 6 6', 'Left'], ['right', 'M9.5 6l6 6-6 6', 'Right'], ['down', 'M6 9.5l6 6 6-6', 'Down']];
/** The same terminal on a phone. With `live`, its chips, keys and arrows are real buttons. */
export const phoneHTML = ({ title, sub, by = 'claude', tabs, on = 0, body, live = false }) => {
  const key = live ? (k, inner, more = '') => `<button type="button" data-key="${k}"${more}>${inner}</button>` : (k, inner) => `<span data-key="${k}">${inner}</span>`;
  return deviceHTML(screenOf('session-view-phone'), `<div class="tp"><div class="tp-head">${svg('<path d="M15 5l-7 7 7 7"/>', 20)}<i>${mark(by, 17)}</i><span><b>${title}</b><small data-sub>${sub}</small></span>${icon('more', 20)}</div>
    <div class="tp-chips" data-tabs>${live ? tabs.map((t, i) => `<button type="button" aria-pressed="${i === on}">${tab(t, i === on)}</button>`).join('') : tabs.map((t, i) => tab(t, i === on)).join('')}</div>
    <div class="tp-body">${body}<div class="tp-pad">${pad.map(([id, d, name]) => key(id, svg(`<path d="${d}"/>`, 18), ` aria-label="${name}"`)).join('')}</div></div><div class="tp-keys">${KEYS.map((k) => key(k, k, k === 'Ctrl' ? ' aria-pressed="false"' : '')).join('')}</div></div>`);
};
/** What a terminal shows, and the block at its end. */
export const pre = (lines, cls = '') => `<pre class="tx ${cls}">${lines.join('\n')}</pre>`;
export const CURSOR = '<u></u>';
