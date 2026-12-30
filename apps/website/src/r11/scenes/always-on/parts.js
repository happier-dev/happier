// What the Always-On scenes share: the things that arrive at night, drawn as logos with a colour of their own, and one row of things to press.
import { sign } from '../teams/people.js';

/** Where something comes from: its colour, and its logo or a small drawing in a 24 by 24 box. */
export const FROM = {
  github: { name: 'GitHub', tint: '#24292f' }, telegram: { name: 'Telegram', tint: '#2aabee' }, slack: { name: 'Slack', tint: '#611f69' }, linear: { name: 'Linear', tint: '#5e6ad2' },
  monitor: { name: 'Monitor', tint: '#d8483b', d: '<path d="M2 12h4.5l2.5-6.5 5.5 13 2.6-6.5H22"/>' }, schedule: { name: 'Schedule', tint: '#e8a42c', d: '<circle cx="12" cy="12" r="9.4"/><path d="M12 6.6V12l3.6 2.4"/>' },
  webhook: { name: 'Webhook', tint: '#2f9e64', d: '<path d="M13.2 2.6 5 13.4h6L9.8 21.4 19 10h-6.4z"/>' }, forged: { name: 'Unsigned', tint: '#8c8f98', d: '<path d="M8.4 8.6c0-5 7.4-5 7.4-.2 0 3.2-3.8 3.2-3.8 6.6M12 19v.4"/>' },
};
/** The logo of where it comes from, `s` wide, with its top left corner at x, y of the drawing around it. */
export const glyph = (id, x, y, s, ink = '#fff') => (FROM[id].d ? `<svg x="${x}" y="${y}" width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${ink}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${FROM[id].d}</svg>` : sign(id, x, y, s, ink));
/** The same on a round badge, for words. */
export const badge = (id) => `<i class="ao-b" style="--c:${FROM[id].tint}"><svg viewBox="0 0 24 24" aria-hidden="true">${glyph(id, 0, 0, 24)}</svg></i>`;

export const keys = (label, list, on = 0) => `<div class="ao-keys" role="group" aria-label="${label}">${list.map((x, i) => `<button type="button" aria-pressed="${i === on}">${x}</button>`).join('')}</div>`;

/** A laptop that sleeps: its lid is its face, with a nightcap on. 150 by 120, standing on y 120. */
export const LAPTOP = `<g class="ao-lap"><path d="M14 104h122l14 12q0 5-5 5H5q-5 0-5-5z" fill="#b9bec8"/><path d="M58 105h34l-3 6H61z" fill="#8f95a1"/><rect x="16" y="18" width="118" height="86" rx="8" fill="#2b2f3a"/><rect x="22" y="24" width="106" height="74" rx="4" fill="#3b4256"/>
  <path d="M44 62q8 8 16 0M90 62q8 8 16 0" fill="none" stroke="#cdd6ea" stroke-width="4" stroke-linecap="round"/><ellipse cx="75" cy="78" rx="5" ry="4" fill="#cdd6ea" class="ao-lap__m"/>
  <path d="M12 26C16-14 84-20 112 0c14 10 34 18 36 38-14-8-26-10-34-8L20 30z" fill="#e9e3f7"/><path d="M12 26C16-14 84-20 112 0 80-2 44 6 20 30z" fill="#fff" opacity=".5"/><path d="M8 26q66-14 114 2v10Q74 24 8 37z" fill="#c4b4ea"/><circle cx="148" cy="42" r="9" fill="#c4b4ea"/></g>`;
export const ZZZ = '<p class="ao-z" aria-hidden="true"><i>z</i><i>z</i><i>z</i></p>';

/** A worker: an agent's logo on a small robot, 100 by 130, its feet on the bottom edge. */
export const COAT = { claude: '#e5794e', codex: '#e9e4d8', antigravity: '#6f92f5', opencode: '#cdbf9f' };
export const robot = (id, { arm = '' } = {}) => `<svg class="ao-r" viewBox="0 0 100 130" aria-hidden="true"><g class="ao-r__l"><path d="M40 104v18" stroke="#2c2f45" stroke-width="12" stroke-linecap="round"/></g><g class="ao-r__l ao-r__l--2"><path d="M60 104v18" stroke="#2c2f45" stroke-width="12" stroke-linecap="round"/></g>
  <path d="M50 14V5" stroke="#2c2f45" stroke-width="3"/><circle cx="50" cy="5" r="4.5" fill="${COAT[id]}"/><rect x="25" y="62" width="50" height="50" rx="14" fill="${COAT[id]}"/><rect x="43" y="56" width="14" height="9" fill="#2c2f45"/><rect x="19" y="12" width="62" height="47" rx="15" fill="${COAT[id]}"/><rect x="25" y="17.500" width="50" height="36" rx="10" fill="#1a1c2e"/>${sign(id, 37, 22.5, 26, id === 'codex' || id === 'opencode' ? '#f6f3ec' : id === 'claude' ? '#f09a72' : '#9db6ff')}
  <g class="ao-r__a"><path d="M27 72q-12 8-10 22" fill="none" stroke="${COAT[id]}" stroke-width="9" stroke-linecap="round"/><circle cx="17" cy="95" r="6" fill="#2c2f45"/></g><g class="ao-r__a ao-r__a--2"><path d="M73 72q12 8 10 22" fill="none" stroke="${COAT[id]}" stroke-width="9" stroke-linecap="round"/><circle cx="83" cy="95" r="6" fill="#2c2f45"/>${arm}</g></svg>`;
