// The two parts of this page, side by side: what can start work, and what the work is made of. One example at a time lights up on both
// sides, so the pair reads as one sentence.
import { logo } from '../markup.js';
import { set, timeline } from '../scene.js';
import { sign } from './signs.js';

const STARTS = [['i:clock', 'Schedules'], ['github', 'GitHub', 'PRs · checks · issues'], ['sentry', 'Sentry'], ['posthog', 'PostHog'], ['i:sessions', 'After a turn'], ['i:lock', 'Before & after Actions'], ['i:pulse', 'Health checks & deploys'], ['postgres', 'Databases'], ['i:terminal', 'CI & CLI']];
const STEPS = [['agent', 'Agents'], ['code', 'Code'], ['command', 'Commands'], ['action', 'Actions'], ['fork', 'Conditions'], ['lanes', 'Side by side'], ['again', 'Repeats'], ['you', 'You']];
const AGENTS = [['claude', 'Claude Code'], ['codex', 'Codex'], ['antigravity', 'Antigravity'], ['opencode', 'OpenCode'], ['custom-acp', 'Any agent', 'per step']], REPORTS = [['discord', 'Discord'], ['telegram', 'Telegram'], ['slack', 'Slack', 'with integration'], ['email', 'Email']];
/** An example: what starts it, then the steps it goes through, the agent it uses and where the answer arrives. */
const TOLD = [[1, 'A check fails', [1, 0, 6, 7], 1, 2, 'code reads the log, Codex repairs it until it passes, and Slack asks you.'], [0, 'Every night', [2, 1, 4], 0, 3, 'a command looks, code decides, and Email hears only when something is wrong.'], [6, 'A deploy finishes', [5, 3, 0], 2, 0, 'three tests run side by side, and Discord gets the result.'], [4, 'A turn ends', [2, 0], 0, 1, 'a command runs the tests, Claude Code reads what failed, and Telegram tells you.']];
const EVERY = 4.6;
const item = ([id, name, note]) => `<li>${id.startsWith('i:') ? `<canvas data-dot-icon="${id.slice(2)}" data-size="30" aria-hidden="true"></canvas>` : logo(id)}<span>${name}${note ? `<small>${note}</small>` : ''}</span></li>`;

export const html = `<div class="pt"><div class="pt__h pt__h--when"><p class="pt__q">When?</p><h3>Automations</h3><p>A time, an interval or something that happens. Put one on anything you run, also inside a session.</p><p class="pt__m"><a href="#anywhere">See where they go<span aria-hidden="true"> ↓</span></a></p>
    <p class="pt__l">Starts from your triggers</p><ul>${STARTS.map(item).join('')}</ul></div>
  <div class="pt__h pt__h--what"><p class="pt__q">What happens?</p><h3>Workflows</h3><p>A fixed sequence of steps, and a step can be anything: an agent, code, a command, a question for you.</p><p class="pt__m"><a href="#program">Watch one run<span aria-hidden="true"> ↓</span></a></p>
    <ol>${STEPS.map(([s, n]) => `<li>${sign(s)}<span>${n}</span></li>`).join('')}</ol>
    <div><div><p class="pt__l">Runs with any agent</p><ul>${AGENTS.map(item).join('')}</ul></div><div><p class="pt__l">Reports where your team works</p><ul>${REPORTS.map(item).join('')}</ul></div></div></div>
  <p class="pt__e"><b>${TOLD[0][1]}:</b> <span>${TOLD[0][5]}</span></p></div>`;

export function mount(host, paintIcons) {
  const el = host.querySelector('.pt'), [starts, agents, reports] = [...el.querySelectorAll('ul')].map((u) => [...u.children]), steps = [...el.querySelectorAll('ol li')], [who, what] = el.querySelector('.pt__e').children;
  paintIcons(el);
  timeline({ el, len: EVERY * TOLD.length, still: 3, frame(t) {
    const i = Math.floor(t / EVERY), into = t % EVERY, [start, name, path, agent, report, says] = TOLD[i], light = (list, on) => list.forEach((n, k) => n.toggleAttribute('data-on', on(k)));
    light(starts, (k) => k === start); light(steps, (k) => path.includes(k) && into > 0.7 + path.indexOf(k) * 0.4); light(agents, (k) => k === agent && into > 0.9); light(reports, (k) => k === report && into > 2.4); set(who, `${name}:`); set(what, says);
  } });
}
