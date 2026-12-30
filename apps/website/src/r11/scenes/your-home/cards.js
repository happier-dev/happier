// The cards of this page: the App's own widgets for Home (Limits, PRs & Issues, Checks, Local services, Today, Daily use, one session and a number of
// your own), with their glyph, their one number and their rows. Every scene that shows a card takes it from here.
import { icon, mark } from '../../engines/aui.js';
import { hash } from '../scene.js';
import { range } from '../store/parts.js';

const meter = (p, warn) => `<u${warn ? ' data-warn' : ''}><i style="width:${p}%"></i></u>`;
const limit = (m, name, p, end, warn) => `<li${warn ? ' data-warn' : ''}>${mark(m, 15)}<span>${name}</span>${meter(p, warn)}<b>${p}%</b><em>${end}</em></li>`;
const line = (g, name, end, warn) => `<li${warn ? ' data-warn' : ''}>${icon(g, 15)}<span>${name}</span><em>${end}</em></li>`;
const top = (n, unit, sub = '') => `<p class="hc__n"><b>${n}</b> ${unit}</p>${sub ? `<p class="hc__s">${sub}</p>` : ''}`;
const bars = (n, f) => `<div class="hc__b" aria-hidden="true">${range(n, (i) => `<i style="height:${f(i)}%"></i>`).join('')}</div>`, ups = `<div class="hc__u" aria-hidden="true">${range(30, (i) => `<i${i === 11 ? ' data-slow' : ''}></i>`).join('')}</div>`;
const TODAY = `<svg class="hc__d" viewBox="0 0 640 74" preserveAspectRatio="none" aria-hidden="true">${[[10, 90, 'b'], [70, 60, 'a'], [150, 150, 'a'], [250, 90, 'b'], [330, 190, 'a'], [420, 100, 'b']].map(([x, w, c], i) => `<path class="hc-${c}" d="M${x} ${62 - i * 11}h${w}" stroke-width="6" stroke-linecap="round"/>`).join('')}<path d="M522 0v74" stroke="currentColor" stroke-dasharray="2 4" opacity=".5"/></svg>`;
/** name, glyph, what it offers in one line, its body. `rows` are shown where the card is high enough. */
export const CARDS = {
  limits: { name: 'Limits', g: 'activity', say: 'Which plan runs out before it starts over.', top: top(1, 'of 3 runs out before it starts over', 'Claude at 15:40. The other two last.'), rows: `<ul>${limit('claude', 'Claude Max', 38, 'out 15:40', true)}${limit('codex', 'ChatGPT Pro', 64, 'Mon 9:00')}${limit('cursor', 'Cursor', 55, '1 Jan')}</ul>` },
  prs: { name: 'PRs &amp; Issues', g: 'branch', say: 'What waits for your review.', top: top(3, 'need you'), rows: `<ul>${line('branch', 'New oven times on the website', 'Review', true)}${line('branch', 'Order form for the summer party', 'Review', true)}${line('circleCheck', 'Receipt shows the wrong day', 'Assigned')}</ul>` },
  checks: { name: 'Checks', g: 'circleCheck', say: 'Whether your sites are up.', top: top(4, 'of 4 are up', 'Slow once, last Tuesday'), rows: ups },
  services: { name: 'Local services', g: 'globe', say: 'What runs on your machines.', top: top(3, 'running'), rows: `<ul>${line('globe', 'Bakery site', ':5173')}${line('server', 'Orders', ':8080')}</ul>` },
  number: { name: 'Croissants', g: 'sparkle', say: 'A number of your own.', top: top(38, 'left', 'Usually gone by 10:20'), rows: bars(9, (i) => 100 - i * 8 - hash(i, 2) * 9) },
  today: { name: 'Today', g: 'clock', say: 'What your agents did today.', top: top('7 h 40', 'of agent work today', '2 working now, 3 at once around 13:48'), rows: TODAY },
  session: { name: 'Summer party', g: 'chat', say: 'One session, always in view.', top: top('3', 'of 5 steps done', 'Claude is writing the invitation'), rows: '' },
  daily: { name: 'Daily use', g: 'chart', say: 'The last thirty days.', top: top(21, 'days in a row'), rows: bars(30, (i) => 24 + hash(i, 5) * 76) },
};
export const card = (id, more = '') => `<div class="hc" data-c="${id}"><p class="hc__h">${icon(CARDS[id].g, 15)}<span>${CARDS[id].name}</span>${more}</p>${CARDS[id].top}${CARDS[id].rows}</div>`;
