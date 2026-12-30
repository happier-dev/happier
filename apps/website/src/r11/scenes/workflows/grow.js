// One workflow as a row of blocks that click together. It begins as a trigger and one step; make it longer and the same row takes a third
// step, a branch, lanes and a question, until fifty blocks reach both sides of the screen. Each time it runs, the blocks hop in turn.
import { facts, logo, mark } from '../markup.js';
import { STILL, clamp, hash, press, set, timeline } from '../scene.js';
import { sign } from './signs.js';

/** How long the row is: the word on the button and what it says about it. */
const LONG = [['One step', 'One step is enough. Many people call this an automation.'], ['Three steps', 'Three steps. Still the same workflow.'], ['A branch, lanes, a question', 'It decides, works side by side and asks you. Still the same workflow.'], ['Fifty steps', 'Fifty steps. One workflow, and nine o’clock still starts it.']];
/** A block: what it is, its sign or logo, its words, and from which length on it is there. */
const BLOCKS = [['when', 'i:clock', 'Every morning at 9', 0], ['agent', 'm:claude', 'Sum up yesterday', 0], ['code', 'code', 'Find what broke', 1], ['fork', 'fork', 'Anything broken?', 2, '<small>No? Then stop here.</small>'], ['lanes', '', '', 2], ['you', 'you', 'Merge the fixes?', 2], ['tell', 'm:slack', 'Tell the team', 1]];
const MORE = ['agent', 'code', 'command', 'fork', 'agent', 'command', 'action', 'again', 'agent', 'you', 'flow', 'say'];
const icon = (of) => (of.startsWith('m:') ? logo(of.slice(2)) : of.startsWith('i:') ? sign(of.slice(2)) : sign(of));
const block = ([kind, of, words, from, more = ''], i) => `<li style="--i:${i}" data-k="${kind}" data-n="${from}"><span class="gw__b">${kind === 'lanes' ? ['claude', 'codex', 'opencode'].map((id) => `<span>${mark(id)}<b>Fix one</b></span>`).join('') : `${icon(of)}<b>${words}</b>`}</span>${more}</li>`;
const extra = Array.from({ length: 50 - BLOCKS.length - 1 }, (_, i) => { const kind = MORE[Math.floor(hash(i, 8) * MORE.length)]; return `<li style="--i:${i + BLOCKS.length}" data-k="${kind}" data-n="3" aria-hidden="true"><span class="gw__b">${sign(kind)}</span></li>`; }).join('');

const STARTS = [['i:clock', 'Schedules'], ['github', 'GitHub', 'PRs · checks · issues'], ['sentry', 'Sentry'], ['posthog', 'PostHog'], ['i:sessions', 'After a turn'], ['i:lock', 'Before & after Actions'], ['i:pulse', 'Health checks & deploys'], ['postgres', 'Databases'], ['i:terminal', 'CI & CLI']];
const AGENTS = [['claude', 'Claude Code'], ['codex', 'Codex'], ['antigravity', 'Antigravity'], ['opencode', 'OpenCode'], ['custom-acp', 'Any agent', 'per step']], REPORTS = [['discord', 'Discord'], ['telegram', 'Telegram'], ['slack', 'Slack', 'with integration'], ['email', 'Email']];
const names = (list) => `<span class="gw__l">${list.map(([id, name, note]) => `<span>${id.startsWith('i:') ? `<canvas data-dot-icon="${id.slice(2)}" data-size="20" aria-hidden="true"></canvas>` : logo(id)}${name}${note ? ` <small>${note}</small>` : ''}</span>`).join('')}</span>`;

export const html = `<div class="gw" data-n="2"><ol>${BLOCKS.map(block).join('')}${extra}</ol>
  <div class="gw__k" role="group" aria-label="How long is it">${LONG.map(([n], i) => `<button type="button" aria-pressed="${i === 2}">${n}</button>`).join('')}</div><p class="gw__e" aria-live="polite">${LONG[2][1]}</p>
  ${facts([['Your triggers start it', `${names(STARTS)} <a href="#anywhere">See where they go</a>`], ['Any agent does the work', `${names(AGENTS)} <a href="#program">Watch one run</a>`], ['The result arrives where you talk', names(REPORTS)]])}</div>`;

const STAY = [5, 5.6, 7.4, 6.6], HOP = [0.42, 0.42, 0.42, 0.05]; // seconds a length is shown, seconds from one block to the next
export function mount(host, paintIcons) {
  const el = host.querySelector('.gw'), buttons = [...el.querySelectorAll('.gw__k button')], says = el.querySelector('.gw__e'), blocks = [...el.querySelectorAll('ol > li')].map((node) => ({ node, from: +node.dataset.n, up: 0 }));
  let n = STILL ? 2 : 0, since = 0, held = 0;
  const show = (i) => { n = i; since = 0; el.dataset.n = String(i); press(buttons, i); set(says, LONG[i][1]); };
  const scene = timeline({ el, still: 1, frame(t, dt) {
    if (STILL) return; since += dt; if (since > STAY[n] && t > held) show((n + 1) % LONG.length);
    // One hop after the other, from the trigger to the last block, and again a little later.
    let turn = 0; const at = held > t ? since % STAY[n] : since; for (const b of blocks) { if (b.from > n) continue; const k = clamp((at - 1.3 - turn * HOP[n]) / 0.55), up = k > 0 && k < 1 ? Math.sin(k * Math.PI) : 0; turn += 1; if (up === b.up) continue; b.up = up; b.node.style.setProperty('--up', up.toFixed(3)); }
  } });
  buttons.forEach((b, i) => { b.onclick = () => { held = scene.t + 24; show(i); }; });
  show(n); paintIcons(el);
}
