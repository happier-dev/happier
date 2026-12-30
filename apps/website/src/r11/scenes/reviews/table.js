// One long table, seen from above, with the change in the middle. Press somebody and they take their chair; press again and they leave it.
// Agents, bots, specialists and people sit at the same table. Under it is the command that asks the same readers.
import { reserveHTML } from '../../engines/reserve.js';
import { STILL, hash, set, timeline } from '../scene.js';
import { who } from './read.js';

const icon = (d) => `<i class="mk"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" d="${d}"/></svg></i>`;
const BOT = icon('M5 9.500a7 7 0 0 1 14 0v6.500a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4zM9.200 12.600h.01M14.800 12.600h.01M9.800 16.200c1.300.9 3.100.9 4.400 0'), TALK = icon('M5 5h14v11h-8l-5 4v-4H5z');
/** `flag` is the reader's name on the command line. Bots, people and this session are asked in the app. */
const READERS = [
  { id: 'claude', mark: who('claude'), name: 'Claude Code', sub: 'New, read-only', flag: 'claude', on: true }, { id: 'maya', face: 'MR', name: 'Maya Reyes', sub: 'Required', person: true, on: true }, { id: 'coderabbit', mark: who('coderabbit'), name: 'CodeRabbit', sub: 'Change review', flag: 'coderabbit' },
  { id: 'codex', mark: who('codex'), name: 'Codex', sub: 'New, read-only', flag: 'codex', on: true }, { id: 'bot', mark: BOT, name: 'PR Reviewer', sub: 'Bot' },
  { id: 'roborev', mark: who('roborev'), name: 'RoboRev', sub: 'Panel: security-pair', flag: 'roborev' }, { id: 'session', mark: TALK, name: 'This session', sub: 'Keeps its context' }, { id: 'deepsec', mark: who('deepsec'), name: 'DeepSec', sub: 'Security review', flag: 'deepsec' },
  { id: 'ari', face: 'AN', name: 'Ari Novak', sub: 'Optional', person: true }, { id: 'antigravity', mark: who('antigravity'), name: 'Antigravity', sub: 'New, read-only', flag: 'antigravity' },
];
const NUMBER = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];
const START = new Set(READERS.filter((r) => r.on).map((r) => r.id));
/** Who comes and goes while nobody presses anything. */
const PLAY = [[1.4, 'coderabbit'], [2.8, 'deepsec'], [4.2, 'ari'], [5.8, 'deepsec'], [7, 'bot'], [8.4, 'antigravity']], LEN = 13;
const say = (on) => {
  const here = READERS.filter((r) => on.has(r.id)), people = here.filter((r) => r.person).length, agents = here.length - people;
  if (!here.length) return ['An empty table.', 'Ask at least one reader.'];
  const a = agents ? `${NUMBER[agents]} agent${agents === 1 ? '' : 's'}` : '', p = people ? `${agents ? NUMBER[people].toLowerCase() : NUMBER[people]} ${people === 1 ? 'person' : 'people'}` : '';
  return [`${[a, p].filter(Boolean).join(' and ')}.`, 'What they find lands in one Review.'];
};
const said = ([a, b]) => `<b>${a}</b> ${b}`;
const command = (on) => { const flags = READERS.filter((r) => r.flag && on.has(r.id)).map((r) => r.flag); return `happier session review start fix-settings-modal${flags.length ? ` --engines ${flags.join(',')}` : ''} --json`; };

const chair = '<i class="tb__c" aria-hidden="true"></i>';
/** The change on the table, too small to read from here: lines that stay, lines added, lines removed. */
const printed = Array.from({ length: 5 }, (_, c) => `<p>${Array.from({ length: 6 }, (_, i) => { const h = hash(c * 6 + i, 2); return `<i style="--w: ${Math.round(38 + hash(c * 6 + i, 9) * 58)}%"${h > 0.6 ? ' data-d="+"' : h < 0.16 ? ' data-d="-"' : ''}></i>`; }).join('')}</p>`).join('');
const empty = (side) => `<p class="tb__x tb__x--${side}" aria-hidden="true">${`<i>${chair}</i>`.repeat(8)}</p>`;
export const html = `<div class="tb"><div class="tb__s"><div class="tb__t" aria-hidden="true"><div class="tb__p"><div><b>fix-settings-modal</b><span>9 files, +118 −21</span></div>${printed}</div></div>${empty('l')}${empty('r')}
    <ul role="group" aria-label="Who reads the change">${READERS.map((r) => `<li><button type="button" aria-pressed="${START.has(r.id)}" style="--c: var(--${r.mark && r.flag ? r.id : r.person ? 'person' : 'other'}, currentColor)">${chair}<i class="tb__h"${r.person ? ' data-person' : ''}>${r.mark || r.face}</i><span class="tb__n"><b>${r.name}</b><span>${r.sub}</span></span><i class="tb__r" aria-hidden="true"></i></button></li>`).join('')}</ul></div>
  <p class="tb__a ed-reserve"><span>${said(say(START))}</span>${reserveHTML([new Set(), START, new Set(READERS.map((r) => r.id))].map(say).map(said))}</p></div>`;
export const commandHTML = `<div class="ed-code tb__cmd"><div class="ed-code__bar"><span>The same readers, from a terminal</span><button type="button" data-copy="${command(START)}" aria-label="Copy the command"><span class="label">Copy</span></button></div><pre><code><span class="c-sun">$</span> <span data-command>${command(START)}</span></code></pre></div>`;

export function mount(host) {
  const el = host.querySelector('.tb'), seats = [...el.querySelectorAll('li button')], says = el.querySelector('.tb__a span'), line = host.querySelector('[data-command]'), copy = host.querySelector('.tb__cmd button');
  let on = new Set(START), held = false, shown = '';
  const show = () => {
    const key = [...on].sort().join(); if (key === shown) return; shown = key;
    seats.forEach((s, i) => s.setAttribute('aria-pressed', String(on.has(READERS[i].id)))); says.innerHTML = said(say(on)); set(line, command(on)); copy.dataset.copy = command(on);
  };
  timeline({ el, len: LEN, frame(t) { if (STILL || held) return; on = new Set(START); PLAY.forEach(([at, id]) => { if (t > at && !on.delete(id)) on.add(id); }); show(); } });
  seats.forEach((s, i) => { s.onclick = () => { held = true; says.setAttribute('aria-live', 'polite'); on = new Set(on); if (!on.delete(READERS[i].id)) on.add(READERS[i].id); show(); }; });
}
