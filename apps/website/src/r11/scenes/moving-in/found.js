// The app itself: External sessions, where it lists what your agents ran before you had Happier, by title and folder. Open one, and it asks how to go on.
// The choices are the app's own words (takeoverSheetTitle and what follows it), and they are only the ones that agent allows.
import { icon, mark } from '../../engines/aui.js';
import { STILL, timeline } from '../scene.js';
import { keys, line, on, speak } from './parts.js';

const TAKE = [['Take over', 'Happier drives the agent on studio-mac, and the agent keeps its own history.', ['History stays with the agent', 'Needs studio-mac online']], ['Import and take over', 'Happier copies the history, and from then on you continue the conversation here.', ['Full copy in Happier', 'Original left untouched']], ['Import only', 'Copy the history into Happier to read or share it. The agent carries on where it is.', ['Read and share here', 'No agent starts here']]];
/** [name, logo, folders with their chats: title, state or time], what it offers, which chat is opened */
const AGENTS = [
  ['Claude Code', 'claude', [['~/shop', ['Why is checkout slow on Safari?', '2h'], ['Birthday cakes: order form', '1d'], ['Move the photos to the new bucket', '3d']], ['~/blog', ['Post about rye flour', '6d'], ['Fix the broken feed', '2w']]], TAKE, 0],
  ['Codex', 'codex', [['~/shop', ['Rounding bug in the basket', 'Working'], ['Tests for gift cards', '5h'], ['Rename total to sum', '2d']], ['~/tools', ['Script that prints the labels', '9d'], ['Backup to the old disk', '4w']]], TAKE, 1],
  ['Cursor', 'cursor', [['~/shop', ['Dark mode for the menu', '1h'], ['Opening hours on the front page', '2d']], ['~/site-2024', ['Carousel that nobody wanted', '8w'], ['Christmas banner', '1y'], ['Contact form sends twice', '1y']]], [TAKE[2], ['Import into Codex', 'A new linked session goes on in Codex on the same computer.', ['Original left untouched', 'Continues in Codex']]], 0],
  ['OpenCode', 'opencode', [['~/shop', ['Translate the menu', '4h'], ['Clean up old images', '3d'], ['What does this regex do?', '5d']], ['~/dotfiles', ['Zsh prompt with a croissant', '3w'], ['Undo the zsh prompt', '3w']]], TAKE, 0],
];
const rows = (a) => { let i = 0; return a[2].map(([folder, ...list]) => `<p class="fd__f"><code>${folder}</code> ${list.length}</p>${list.map(([title, end]) => `<button type="button" class="fd__r" data-i="${i++}">${mark(a[1], 17)}<b>${title}</b>${end === 'Working' ? '<em>Working</em>' : `<small>${end}</small>`}</button>`).join('')}`).join(''); };
const title = (a, i) => a[2].flatMap(([, ...l]) => l)[i];
const sheet = (a, i) => `<p class="fd__q"><b>${title(a, i)[1] === 'Working' ? 'Still at work' : 'How should Happier continue?'}</b><small>${title(a, i)[0]} · On studio-mac</small></p>${title(a, i)[1] === 'Working' ? `<div class="fd__o" data-one><b>Read along</b><span>${a[0]} is using this conversation. You see every message as it comes.</span></div>` : a[3].map(([name, text, facts]) => `<div class="fd__o"><b>${name}</b><span>${text}</span><ul>${facts.map((f) => `<li>${icon('check', 13)}${f}</li>`).join('')}</ul></div>`).join('')}`;
const LINES = ['<b>Claude Code’s chats, from before.</b> Press one to see how it goes on.', '<b>Codex, too.</b> One of them is at work, so you read along.', '<b>Cursor’s own history.</b> Read it here, or let Codex go on with it.', '<b>And OpenCode’s.</b> No list to keep, no folder to search.'];

export const html = `<div class="fd"><div class="fd__w aui"><div class="fd__h"><b>External sessions</b><i aria-hidden="true">${icon('more', 18)}</i></div>
    <div class="fd__t" aria-hidden="true"><span>${icon('search', 16)}Search sessions</span><i>${icon('monitor', 16)}studio-mac<u></u>${icon('chevD', 14)}</i><i class="fd__a">${mark('claude', 16)}Claude Code${icon('chevD', 14)}</i></div>
    <div class="fd__l">${rows(AGENTS[0])}</div><div class="fd__s">${sheet(AGENTS[0], 0)}</div></div>
  ${keys('Whose chats', AGENTS.map(([name, id]) => `${mark(id, 17)}<span>${name}</span>`))}${line(LINES)}</div>`;

/** Seconds: a row appears every ROW, the pointer picks one at PICK, the sheet stays until END. */
const ROW = 0.09, PICK = 0.85, END = 5.4;
export function mount(host) {
  const el = host.querySelector('.fd'), list = el.querySelector('.fd__l'), pop = el.querySelector('.fd__s'), chip = el.querySelector('.fd__a'), says = el.querySelector('.mi-say > span'), buttons = [...el.querySelectorAll('.mi-k button')];
  let at = 0, t = STILL ? 9 : 0.1, held = false, open = STILL ? AGENTS[0][4] : -1;
  const pick = (i) => { open = i; pop.innerHTML = sheet(AGENTS[at], i); on(el, 'data-open', true); [...list.querySelectorAll('.fd__r')].forEach((r, k) => on(r, 'data-on', k === i)); };
  const bind = () => list.querySelectorAll('.fd__r').forEach((r) => { r.onclick = () => { held = true; t = 9; paint(); pick(+r.dataset.i); }; });
  const go = (i) => { at = i; const a = AGENTS[i]; list.innerHTML = rows(a); bind(); chip.innerHTML = `${mark(a[1], 16)}${a[0]}${icon('chevD', 14)}`; buttons.forEach((b, k) => b.setAttribute('aria-pressed', String(k === i))); speak(says, LINES[i], held); open = -1; on(el, 'data-open', false); };
  const paint = () => { list.querySelectorAll('.fd__f, .fd__r').forEach((r, k) => on(r, 'data-later', t < 0.05 + k * ROW)); };
  buttons.forEach((b, i) => { b.onclick = () => { held = true; go(i); t = STILL ? 9 : 0; paint(); if (STILL) pick(AGENTS[i][4]); }; });
  bind(); if (STILL) { pick(open); return; }
  paint();
  timeline({ el, frame(_, dt) {
    t += dt; paint(); if (open < 0 && t > PICK) pick(at === 1 && !held ? 0 : AGENTS[at][4]);
    if (!held && t > END) { go((at + 1) % AGENTS.length); t = 0; paint(); }
  } });
}
