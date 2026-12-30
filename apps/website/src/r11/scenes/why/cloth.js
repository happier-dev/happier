// The tablecloth trick, on a table laid from edge to edge: the cloth is gone, and every glass stands where it stood. Change one thing in an Office file,
// and the rest of it stays the same way.
import { STILL, clamp, ease, set, timeline } from '../scene.js';
import { PEOPLE, person } from '../teams/people.js';
import { agent, each, el, says, show, stage } from './parts.js';

const TOP = 252, CLOTHS = [['#d8574b', '#b8423a'], ['#4a7fd6', '#3a65ad'], ['#3f9b74', '#2f7a5a']];
const line = (d, c, w) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
/** What stands on the table; each stands on 0, 0 and is about 60 wide. */
const LAID = [
  `<path d="M-17-86h34l-4 28q-3 12-13 12t-13-12z" fill="#e6f2f5" opacity=".9"/><path d="M-14-72h28l-2 14q-3 12-12 12t-12-12z" fill="#b0527f"/><path d="M-2-46h4v40h-4z" fill="#e6f2f5"/><path d="M-16 0q0-7 16-7t16 7z" fill="#e6f2f5"/>`,
  `<ellipse cy="-6" rx="42" ry="7" fill="#fffaf0"/><path d="M-26-10h52q-3-22-26-22t-26 22z" fill="#e8a13a"/><path d="M-18-22q6-4 12 0M4-26q6-3 10 2" fill="none" stroke="#fff" stroke-width="3" opacity=".6"/>`,
  `<path d="M-7-92h14v80H-7z" fill="#fffaf0"/><path class="wy-fl2" d="M0-120q11 14 0 26-11-12 0-26z" fill="#f0c24b"/><path d="M-22-12h44v6h-44zM-14-6h28v6h-28z" fill="#c9a24b"/>`,
  `<path d="M-30-46h50v34q0 12-12 12h-26q-12 0-12-12z" fill="#4a7fd6"/><path d="M20-40q18-2 16 12-2 12-18 12" fill="none" stroke="#4a7fd6" stroke-width="7"/><path d="M-30-46h50v8h-50z" fill="#3a65ad"/>`,
  `<path d="M-24-34h48l-8 34h-32z" fill="#c9764f"/>${line('M0-34q-4-30-20-40M0-34q4-34 22-44M0-34v-52', '#5d8f5a', 5)}<circle cx="-21" cy="-76" r="10" fill="#e2513f"/><circle cx="23" cy="-80" r="10" fill="#f0c24b"/><circle cy="-92" r="11" fill="#fffaf0"/>`,
  `<path d="M-38 0l6-14h64l6 14z" fill="#cfd6dd"/><path d="M-26-14q0-44 26-44t26 44z" fill="#dfe5ea"/><circle cy="-62" r="6" fill="#cfd6dd"/>`,
  `<path d="M-13-100h12v24q10 8 10 22V0h-32v-54q0-14 10-22z" fill="#3f6b4f"/><path d="M-23-42H9v24h-32z" fill="#fffaf0"/>`,
];
const things = each(23, (i) => { const x = -1144 + i * 104; return `<g class="wy-laid" data-x="${x}" transform="translate(${x} ${TOP})">${LAID[(i * 4 + (i > 11 ? 1 : 0)) % LAID.length]}</g>`; });
/** They sit behind the table: people show their upper half, agents are cut off at the belt. */
const GUESTS = [['jules', -520], ['opencode', -312], ['priya', -104], ['codex', 104], ['ben', 312], ['antigravity', 520], ['ana', -780], ['kimi', 780], ['sam', 1010], ['cursor', -1010]];
const LINES = ['Something is off with this cloth. Only the cloth.', 'The cloth is a new one. The soup hasn’t noticed.'];
const cloth = (n) => `<g class="wy-cloth" data-c="${n}"><path d="M-1200 ${TOP - 4}h2400v64${each(40, (i) => `q-15 ${i % 2 ? 12 : 26}-30 0t-30 0`)}z" fill="${CLOTHS[n][0]}"/><path d="M-1200 ${TOP - 4}h2400v9h-2400z" fill="${CLOTHS[n][1]}"/></g>`;

export const html = `<div class="wy wy-table">${stage(372, `<path d="M-1200 ${TOP}h2400v24h-2400z" fill="#8a5a34"/><path d="M-1200 ${TOP + 24}h2400v114h-2400z" class="wy-g"/>${each(9, (i) => `<path d="M${-1100 + i * 275} ${TOP + 24}v110" stroke="#6b4331" stroke-width="20"/>`)}${cloth(2)}${cloth(1)}${cloth(0)}${things}`, `${GUESTS.map(([id, x]) => el('wy-seat', x + 52, TOP - 4, PEOPLE[id] ? person(id) : agent(id, { hat: '' }).replace('0 0 100 146', '0 0 100 104'), PEOPLE[id] ? 124 : 112)).join('')}${says('wy-table__b', -52, 118, 'Nobody breathe.')}`)}
  <button type="button" class="wy-go">Pull</button><p class="wy-say" aria-live="polite">${LINES[1]}</p></div>`;
export function mount(host) {
  const root = host.querySelector('.wy-table'), cloths = [...root.querySelectorAll('.wy-cloth')].sort((a, b) => a.dataset.c - b.dataset.c), laid = [...root.querySelectorAll('.wy-laid')], says1 = root.querySelector('.wy-table__b'), line1 = root.querySelector('.wy-say'), go = root.querySelector('.wy-go');
  let on = 0, t0 = 0, now = 0; const AT = 0.4, order = () => cloths.forEach((c, i) => { const next = (on + 1) % cloths.length; c.style.visibility = i === on || i === next ? 'visible' : 'hidden'; c.style.transform = ''; if (i === on) c.parentNode.insertBefore(c, laid[0]); });
  const frame = (t) => {
    now = t; let u = STILL ? 3 : t - t0; if (u > 6.4) { on = (on + 1) % cloths.length; t0 = t; u = 0; order(); }
    const p = clamp((u - AT) / 0.42), gone = p * p * 2600, after = u - AT; cloths[on].style.transform = `translateX(${gone.toFixed(0)}px)`;
    laid.forEach((g) => { const x = +g.dataset.x, hit = after - (x + 1200) / 5600, w = hit > 0 ? Math.exp(-hit * 1.9) * Math.sin(hit * 17 + x) * 8 : 0; g.setAttribute('transform', `translate(${x} ${TOP}) rotate(${w.toFixed(2)})`); });
    show(says1, u < 0.9 ? 1 : after > 1.6 && after < 4.4 ? 1 : 0); set(says1, u < 0.9 ? 'Nobody breathe.' : 'Ta-da.'); set(line1, LINES[p < 1 ? 0 : 1]);
  };
  go.onclick = () => { if (now - t0 > AT) { on = (on + 1) % cloths.length; } t0 = now - AT + 0.12; order(); frame(now); }; order(); timeline({ el: root, frame });
}
