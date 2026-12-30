// One real workflow, in words: every step of the night that keeps a small shop up to date, what it hands on, and what it looks like inside.
// program.js runs it as a ride. The choices: `busy` is a night with old packages, `code` lets code look before an agent wakes, `answer` is yours.
import { mark } from '../markup.js';
import { sign } from './signs.js';

/** The packages: who updates each one, from and to which version, and how many rounds its tests need. */
export const OLD = [['stripe', 'claude', '17.2', '17.4', 1], ['react', 'codex', '18.3', '19.2', 2], ['zod', 'opencode', '3.22', '3.25', 1]];
const MOST = 3;
export const names = (list) => list.map((i) => OLD[i][0]).join(' and ').replace(' and ', list.length > 2 ? ', ' : ' and ');
export const CHOICES = { all: 'Ship all three', small: 'Only the small ones', none: 'Not tonight' };
export const ships = (s) => (!s.busy || !s.answer || s.answer === 'none' ? [] : s.answer === 'all' ? [0, 1, 2] : [0, 2]);
export const stays = (s) => (s.busy && s.answer ? [0, 1, 2].filter((i) => !ships(s).includes(i)) : []);
const q = (t) => `<i>'${t}'</i>`, value = (t) => `<mark>${t}</mark>`, lines = (list) => list.map((l) => `<span>${l || ' '}</span>`).join('');
export const CODE = ['<u>const</u> old = JSON.parse(steps.list.stdout);', '<u>const</u> packages = Object.keys(old);', '<u>if</u> (packages.length === 0)', `  <u>return</u> { outcome: ${q('no_work')} };`, `<u>return</u> { outcome: ${q('continue')}, packages };`];

/** id, sign, name, kind, what it hands on, and the inside of it. */
export const STEPS = [
  { id: 'start', sign: 'clock', name: 'Every night at 2:00', kind: () => 'Trigger', out: () => '', look: () => '<p class="cs__big">Every night at 2:00</p><p>The trigger says when. Everything after it is what the workflow does: the same steps, in the same order, every time.</p>' },
  { id: 'list', sign: 'command', name: 'List what is old', kind: () => 'Command', out: (s) => (s.busy ? '3 packages' : 'an empty list'), look: (s) => `<pre>${lines(['<b>$</b> pnpm outdated --json || true', ...(s.busy ? ['{', ...OLD.map(([n, , from, to], i) => `  "${n}": { "current": "${from}", "latest": "${to}" }${i < 2 ? ',' : ''}`), '}'] : ['{}'])])}</pre><p>A plain command on your machine. Its output is the next step’s input.</p>` },
  { id: 'check', sign: 'code', name: 'Anything to do?', kind: (s) => (s.code ? 'Code' : 'Agent'), out: (s) => (s.busy ? 'packages: 3' : 'no_work'), look: (s) => (s.code
    ? `<pre>${lines(CODE)}</pre><pre class="cs__ret">${lines(['<b>returned</b>', s.busy ? `{ outcome: ${q('continue')}, packages: [${OLD.map(([n]) => q(n)).join(', ')}] }` : `{ outcome: ${q('no_work')} }`])}</pre><p>JavaScript you can read, on your machine. No agent is awake.</p>`
    : `<p class="cs__ask">${mark('claude')}<span>Read this list. Is anything worth updating? Answer with the names only.</span></p><pre class="cs__ret">${lines([s.busy ? OLD.map(([n]) => n).join(', ') : 'Nothing is old. Nothing to do.'])}</pre><p>That works too. It costs one agent turn every night, also on the nights when nothing is old.</p>`) },
  { id: 'quiet', sign: 'fork', name: 'Nothing? Finish here.', kind: () => 'If', out: (s) => (s.busy ? 'go on' : 'finish'), look: (s) => `<p class="cs__big">Is ${value('Anything to do?')} ${s.code ? 'no_work' : 'empty'}?</p><ul class="cs__two"><li${s.busy ? '' : ' data-on'}><b>Yes</b>Finish quietly. Nobody is woken and nothing is sent.</li><li${s.busy ? ' data-on' : ''}><b>No</b>Go on, and take the three names along.</li></ul>` },
  { id: 'each', sign: 'again', name: 'For every package', kind: () => 'Repeat', out: () => '3 of 3 passed', look: () => `<ul class="cs__pk">${OLD.map(([n, by, from, to, need]) => `<li>${mark(by)}<b>${n}</b><span>${from} → ${to}</span><em>${need > 1 ? 'one test fails, again: ' : ''}passed in round ${need}</em></li>`).join('')}</ul><p>One agent for each name on the list, each in its own copy of the code. Repeat until the tests pass, ${['', 'one', 'two', 'three'][MOST]} rounds at most.</p>` },
  { id: 'try', sign: 'flow', name: 'Try the shop', kind: () => 'Workflow', out: () => 'passed: true', look: () => `<ol class="cs__in">${['Start a copy of Rye & Co.', 'Buy a loaf as a visitor', 'Compare the totals'].map((n) => `<li>${n}</li>`).join('')}</ol><p>Another workflow as one step. It has its own steps, and gives back one answer.</p>` },
  { id: 'ask', sign: 'you', name: 'Which may go live?', kind: () => 'Wait for you', out: (s) => ({ all: 'all three', small: 'the small ones', none: 'not tonight' }[s.answer] || ''), look: () => `<p class="cs__big">All three pass. Which may go live?</p><p>${value('stripe')} and ${value('zod')} are small. ${value('react')} is a new major version and needed two rounds.</p><p>Your own choices, on your desk and on your phone. Nothing runs while it waits.</p>` },
  { id: 'task', sign: 'task', name: 'Anything left? Make a Task.', kind: () => 'If + Action', out: (s) => `Task: ${stays(s).length === 3 ? 'all three' : names(stays(s))}`, look: (s) => (s.busy && s.answer && !stays(s).length ? '<p class="cs__big">Nothing was left out</p><p>The condition is false, so this step is skipped.</p>' : `<p class="cs__big">Update ${stays(s).length === 3 ? 'all three' : names(stays(s).length ? stays(s) : [1])} by hand</p><p>Happier creates the Task, with what the agent found out about ${value(names(stays(s).length ? stays(s) : [1]))} attached. When nothing is left out, the condition is false and this step is skipped.</p>`) },
  { id: 'live', sign: 'live', name: 'Put it live', kind: () => 'Deploy', out: (s) => `${ships(s).length} live`, look: (s) => `<ul class="cs__try"><li data-no><b>Try 1</b>The server didn’t answer</li><li data-ok><b>Try 2</b>rye.example.com is live and healthy</li><li><b>Try 3</b>Not needed</li></ul><p>${value(names(ships(s).length ? ships(s) : [0, 2]))} to Production. If it fails, try again, three times at most.</p>` },
  { id: 'tell', sign: 'say', name: 'Tell the team', kind: () => 'Message', out: () => 'sent', look: (s) => `<p class="cs__msg"><b>#shop</b>${told({ ...s, answer: s.answer || 'small' })}</p><p>The marked words come from the steps above. They are filled in when the message is sent.</p>` },
  { id: 'always', sign: 'sweep', name: 'Stop the test shop', kind: () => 'Always', out: () => 'cleaned up', look: () => `<pre>${lines(['<b>$</b> docker compose down', 'Container rye-test  Removed'])}</pre><p>The cleanup runs however the workflow ends: finished, failed or stopped by you.</p>` },
];
/** The message to the team, filled in with what happened. */
export function told(s) {
  const live = ships(s), left = stays(s);
  return `${live.length ? `${value(names(live))} ${live.length > 1 ? 'are' : 'is'} updated and live.` : 'Nothing went live tonight.'}${left.length ? ` ${value(names(left))} ${left.length > 1 ? 'wait' : 'waits'} in a Task.` : ''}`;
}
export const inside = (step, s) => `<header><span>${sign(step.id === 'check' && !s.code ? 'agent' : step.sign)}</span><b>${step.name}</b><small>${step.kind(s)}</small></header>${step.look(s)}`;
/** The night in one line. */
export const ending = (s) => (!s.busy ? (s.code ? 'Nothing to do. Nobody was woken.' : 'Nothing to do. An agent was woken to say so.') : ['Nothing went live. All three wait in a Task.', '', 'Two updates are live, one waits in a Task.', 'All three updates are live.'][ships(s).length]);
