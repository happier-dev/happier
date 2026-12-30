// What the scenes of /why share: a drawing 2400 wide whose middle is the middle of the screen (--k scales it), figures that stand on a point of it,
// and the agents and people who play in it. The agents are the ones of the agents pages (../agent-class/kids.js).
import { NAMED_AGENTS } from '../../agentRoster';
import { kid } from '../agent-class/kids.js';
import { person, somebody } from '../teams/people.js';

export const each = (n, draw) => Array.from({ length: n }, (_, i) => draw(i)).join('');
export const AGENTS = NAMED_AGENTS;
const byId = Object.fromEntries(AGENTS.map((a) => [a.id, a]));

/** Something that stands on x, y: the middle of its lower edge. `w` is its width. */
export const el = (cls, x, y, html, w = 0) => `<div class="wy-e ${cls}" style="--x:${x}px;--y:${y}px${w ? `;--w:${w}px` : ''}">${html}</div>`;
export const agent = (id, opts) => kid(byId[id] || { id, mark: id }, opts);
export const guy = (who, opts) => person(who, { full: true, ...opts });
/** Something said. It stands on x, y as everything else does, and its point is there. */
export const says = (cls, x, y, html) => `<p class="wy-e wy-b ${cls}" style="--x:${x}px;--y:${y}px">${html}</p>`;
/** The scene: its height, the drawing behind it (x from -1200 to 1200) and who stands in it. */
export const stage = (h, back, inner) => `<div class="wy-s" style="--h:${h}"><div class="wy-w" aria-hidden="true"><svg class="wy-bg" viewBox="-1200 0 2400 ${h}" width="2400" height="${h}">${back}</svg>${inner}</div></div>`;

/** Half the width the screen shows, in the drawing's own units. */
export function reach(root) { const s = root.querySelector('.wy-s'); return s.clientWidth / 2 / (parseFloat(getComputedStyle(s).getPropertyValue('--k')) || 1); }
/** Moves something to x, y; `r` turns it on its foot, `s` and `sy` make it smaller. */
export const put = (node, x, y, { r = 0, s = 1, sy = s, o } = {}) => { node.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%) rotate(${r.toFixed(2)}deg) scale(${s.toFixed(3)}, ${sy.toFixed(3)})`; if (o != null) node.style.opacity = o; };
export const show = (node, v) => { const o = String(Math.round(v * 100) / 100); if (node.style.opacity !== o) { node.style.opacity = o; node.style.visibility = v > 0.01 ? 'visible' : 'hidden'; } };

const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' '), TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
/** A number below a hundred as a word: "thirty-five". */
export const inWords = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10) - 2]}${n % 10 ? `-${ONES[n % 10]}` : ''}`);
const FRIENDS = ['jules', 'priya', 'ben', 'ana', 'sam', 'jonas', 'alex'];

/** The number of a reason, held up over its title: by the agents who came in the car, then by the people who work with them, and the last one by you. */
export const number = (n, last) => {
  const a = n === last ? null : AGENTS[n - 1], k = n - AGENTS.length - 1, who2 = n === last ? 'maya' : FRIENDS[k] || somebody(k), card = `<g class="wy-n__c"><path d="M50-26V44" stroke="#8a5a34" stroke-width="5" stroke-linecap="round"/><rect x="18" y="-62" width="64" height="44" rx="9" fill="#fffaf0" stroke="#d9cdb8" stroke-width="1.500"/><text x="50" y="-31" text-anchor="middle">${n}</text></g>`;
  const who = a ? agent(a.id, { up: true, hat: '' }).replace('viewBox="0 0 100 146"', 'viewBox="-2 -64 120 210"').replace('</svg>', `<g transform="translate(42 34)">${card}</g></svg>`) : guy(who2, { arm: 'up', hold: '' }).replace('viewBox="0 0 120 240"', 'viewBox="-14 -64 170 304"').replace(/<\/svg>$/, `<g transform="translate(36 18) scale(1.4)">${card}</g></svg>`);
  return `<span class="wy-n" aria-hidden="true">${who}</span>`;
};
export const more = (links) => `<nav class="ed-more" aria-label="More about this">${links.map(([href, text]) => `<a href="${href}">${text} →</a>`).join('')}</nav>`;
