// What the Secrets scenes are drawn from: the agents (a small robot in its maker's colour, with the logo on its chest) and little helpers.
// People come from ../teams/people.js, so Maya is the same Maya on both pages.
import { MARKS } from '../../engines/marks-r11.js';

/** A logo inside a drawing. */
export const sign = (id, x, y, size, ink = '#26221d') => { const m = MARKS[id]; return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="${m.viewBox}" fill="${ink}" color="${ink}">${m.markup}</svg>`; };
/** A logo in a line of text. */
export const flat = (id) => { const m = MARKS[id]; return `<svg class="sx-m" viewBox="${m.viewBox}" fill="currentColor" aria-hidden="true">${m.markup}</svg>`; };

export const HUE = { claude: '#e5895f', codex: '#efe9dc', antigravity: '#8aa6ff', opencode: '#c9b48f', cursor: '#b9c4cf', grok: '#9fb5a6', kimi: '#8fd0c4', copilot: '#c3a4ea', muse: '#ee9dc0' };
const EYES = {
  open: '<ellipse cx="49" cy="51" rx="4.6" ry="6.4"/><ellipse cx="71" cy="51" rx="4.6" ry="6.4"/>',
  shut: '<path d="M43 47l9 5-9 5M77 47l-9 5 9 5" fill="none" stroke="#fff6e2" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>',
  glad: '<path d="M43 54q6-9 12 0M65 54q6-9 12 0" fill="none" stroke="#fff6e2" stroke-width="3.6" stroke-linecap="round"/>',
};
/** Arms: both hands down, one hand up in front, both over the ears. Which one shows, and which eyes, is `data-arms` and `data-eyes` on the robot. */
const ARMS = {
  down: ['M36 104Q22 116 24 134', 'M84 104Q98 116 96 134'], hold: ['M36 104Q20 110 14 92', 'M84 104Q98 116 96 134'], ears: ['M36 104Q8 88 21 56', 'M84 104Q112 88 99 56'], wave: ['M36 104Q22 116 24 134', 'M84 104Q104 96 106 72'],
};
const HANDS = { down: [[24, 136], [96, 136]], hold: [[14, 90], [96, 136]], ears: [[21, 54], [99, 54]], wave: [[24, 136], [106, 70]] };
/** An agent, 120 wide and 184 high, on its feet. `arms` lists the poses it can take, the first is where it starts; `held` is drawn in its left hand. */
export function robot(id, { arms = ['down'], eyes = 'open', held = '', face = '' } = {}) {
  const hue = HUE[id];
  return `<svg class="rb" viewBox="0 0 120 184" data-arms="${arms[0]}" data-eyes="${eyes}" aria-hidden="true"><path d="M60 24V12" stroke="#8d8578" stroke-width="3"/><circle cx="60" cy="10" r="5" fill="${hue}"/>
    <path d="M49 140v28M71 140v28" stroke="#8d8578" stroke-width="10"/><path d="M38 178c0-11 18-11 18 0zM64 178c0-11 18-11 18 0z" fill="#4b453c"/>
    <path d="M36 100c0-9 8-13 15-13h18c7 0 15 4 15 13v36c0 7-5 11-11 11H47c-6 0-11-4-11-11z" fill="${hue}"/>${sign(id, 46, 101, 28)}
    <rect x="22" y="22" width="76" height="60" rx="21" fill="#d9d2c4"/><rect x="29" y="29" width="62" height="46" rx="15" fill="#26221d"/>
    <g fill="#fff6e2">${Object.entries(EYES).map(([k, d]) => `<g class="rb__e" data-k="${k}">${d}</g>`).join('')}</g>${face}
    ${arms.map((a) => `<g class="rb__a" data-k="${a}">${a === 'hold' ? held : ''}${ARMS[a].map((d, i) => `<path d="${d}" fill="none" stroke="${hue}" stroke-width="12" stroke-linecap="round"/><circle cx="${HANDS[a][i][0]}" cy="${HANDS[a][i][1]}" r="7.5" fill="#d9d2c4"/>`).join('')}</g>`).join('')}</svg>`;
}
/** Pose a robot; it writes only what changed. */
export const pose = (rb, arms, eyes) => { if (arms && rb.dataset.arms !== arms) rb.dataset.arms = arms; if (eyes && rb.dataset.eyes !== eyes) rb.dataset.eyes = eyes; };
export const attr = (el, name, value) => { if (el.getAttribute(name) !== String(value)) el.setAttribute(name, value); };
/** The one line under a scene. */
export const tell = (node, inner) => { if (node.said !== inner) { node.said = inner; node.innerHTML = inner; } };
