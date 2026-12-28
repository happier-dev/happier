// What the Self-hosting scenes share: your Home as a small house on two bird legs, devices that walk the same way, and a row of things to press.
import { clamp } from '../scene.js';

const leg = (x, y, h, k) => `<g class="sh-leg sh-leg--${k}" style="transform-origin:${x}px ${y}px"><path d="M${x} ${y}v${h}" stroke="#e8a02f" stroke-width="6" stroke-linecap="round"/><path d="M${x - 9} ${y + h + 3}l9-4 14 4M${x} ${y + h - 1}l8 7" fill="none" stroke="#e8a02f" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></g>`;
const pane = (x) => `<rect x="${x}" y="84" width="25" height="27" rx="3" fill="#4b2a22"/><rect class="sh-lit" x="${x + 3}" y="87" width="19" height="21" rx="1.5" fill="#ffd36e"/><path d="M${x + 12.5} 87v21M${x + 3} 97h19" stroke="#4b2a22" stroke-width="2.4"/>`;

/** A Home, 140 wide and 176 tall with its feet at the bottom. It has no front door: that is the point of the wardrobes. `sign` is what hangs on it. */
export const home = ({ roof = '#d9503f', wall = '#fff1dc', sign = '' } = {}) => `<svg class="sh-home" viewBox="0 0 140 176" aria-hidden="true">${leg(52, 122, 44, 'a')}${leg(88, 122, 44, 'b')}
  <g class="sh-body"><path d="M98 20h16v34H98z" fill="${wall}"/><path d="M95 16h22v8H95z" fill="${roof}"/><path d="M20 66h100v58a6 6 0 0 1-6 6H26a6 6 0 0 1-6-6z" fill="${wall}"/><path d="M20 66h100v9H20z" fill="#000" opacity=".1"/>
  <path d="M70 14 132 66c3 3 1 7-3 7H11c-4 0-6-4-3-7z" fill="${roof}"/><path d="M70 14 8 66c-3 3-1 7 3 7h59z" fill="#fff" opacity=".12"/><circle cx="70" cy="50" r="8" fill="#4b2a22"/><circle class="sh-lit" cx="70" cy="50" r="5.5" fill="#ffd36e"/>
  ${pane(33)}${pane(82)}${sign ? `<g><rect x="56" y="112" width="28" height="22" rx="4" fill="${roof}"/><text x="70" y="128" text-anchor="middle" font-size="15" font-weight="600" fill="#fff">${sign}</text></g>` : '<path d="M61 113q9 7 18 0" fill="none" stroke="#4b2a22" stroke-width="3" stroke-linecap="round"/>'}</g></svg>`;

/** Lines of a conversation on a small screen. */
const talk = (x, y, w) => `<rect x="${x + w * 0.34}" y="${y}" width="${w * 0.62}" height="6" rx="3" fill="#6d7bf2"/><path d="M${x} ${y + 14}h${w * 0.8}M${x} ${y + 21}h${w * 0.56}M${x} ${y + 28}h${w * 0.7}" stroke="#8f8b84" stroke-width="3" stroke-linecap="round"/>`;
/** Your devices, on the same legs: 'phone', 'tablet' or 'laptop'. 110 wide, 130 tall. */
export const device = (id) => `<svg class="sh-dev sh-dev--${id}" viewBox="0 0 110 130" aria-hidden="true">${leg(44, 92, 28, 'a')}${leg(66, 92, 28, 'b')}<g class="sh-body">${{
  phone: `<rect x="31" y="12" width="48" height="86" rx="10" fill="#0f0f12"/><rect x="34.5" y="15.5" width="41" height="79" rx="7" fill="#1d1c20"/><rect x="48" y="19" width="14" height="4" rx="2" fill="#0f0f12"/>${talk(40, 32, 30)}<rect x="39" y="78" width="32" height="10" rx="5" fill="#35323a"/>`,
  tablet: `<rect x="16" y="26" width="78" height="72" rx="8" fill="#0f0f12"/><rect x="20" y="30" width="70" height="64" rx="5" fill="#1d1c20"/><path d="M42 30v64" stroke="#322f36" stroke-width="2"/><path d="M25 39h12M25 47h10M25 55h12" stroke="#6b6770" stroke-width="3" stroke-linecap="round"/>${talk(48, 40, 36)}<rect x="47" y="78" width="38" height="10" rx="5" fill="#35323a"/>`,
  laptop: `<rect x="17" y="30" width="76" height="54" rx="6" fill="#0f0f12"/><rect x="20.5" y="33.5" width="69" height="47" rx="3" fill="#1d1c20"/><path d="M40 34v46" stroke="#322f36" stroke-width="2"/><path d="M25 42h10M25 50h8" stroke="#6b6770" stroke-width="3" stroke-linecap="round"/>${talk(46, 41, 36)}<path d="M8 86h94l-5 9H13z" fill="#c9c6c0"/>`,
}[id]}</g></svg>`;

/** Legs. `go` runs from 0 to 1 while it walks, `sit` from 0 (standing) to 1 (sitting on its feet), `drop` is how far the body goes down then. */
export function pose(node, t, go, sit = 0, drop = 40) {
  const swing = Math.sin(t * 15) * 30 * go, s = node.style;
  s.setProperty('--a', `${swing.toFixed(1)}deg`); s.setProperty('--b', `${(-swing).toFixed(1)}deg`);
  s.setProperty('--y', `${(drop * clamp(sit) - Math.abs(Math.sin(t * 15)) * 5 * go).toFixed(1)}px`); s.setProperty('--r', `${(Math.sin(t * 15) * 3 * go).toFixed(1)}deg`);
}

/** One quiet row of things to press; the pressed one is what the scene shows. */
export const keys = (label, list, on = 0) => `<div class="sh-keys" role="group" aria-label="${label}">${list.map((text, i) => `<button type="button" aria-pressed="${i === on}">${text}</button>`).join('')}</div>`;
