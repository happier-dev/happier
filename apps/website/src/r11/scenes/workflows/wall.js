// Every run, sized by how much it needs you: questions in the largest type, work in progress in the middle, and what finished in small
// print to the edge of the screen. Answer a question and it takes its place among the runs that are moving again.
import { mark } from '../markup.js';
import { STILL, clamp, set, timeline } from '../scene.js';

/** A question: the run that asks, the agent, what it asks, and its two answers. */
const ASKS = [
  ['Prepare a release', 'claude', 'Are these release notes right?', ['Use this result', 'Edit']],
  ['Fix the export', 'codex', 'Should the export keep emoji?', ['Keep them', 'Leave them out']],
  ['Rotate the shop key', 'antigravity', 'May I sign in to your team’s account?', ['Allow once', 'Deny']],
];
/** A run at work: its name, agent, the step it is on, how far it was at the start, and how many seconds it needs. */
const WORK = [
  ['Move the shop to the new checkout', 'codex', 'Step 2 of 3 on build-1', 0.35, 30], ['Review pull request 142', 'antigravity', 'Step 1 of 2 on your laptop', 0.1, 21], ['Weekly dependency bump', 'claude', 'Step 3 of 4 on build-2', 0.62, 26], ['Trace the new Sentry issue', 'claude', 'Step 1 of 3 in a cloud sandbox', 0.2, 38],
];
const DONE = ['Nightly backup', 'Morning report', 'Review pull request 141', 'Test after every turn', 'Release tests', 'Restore drill', 'Order emails', 'Find why a check failed', 'Repository review', 'Tidy the old branches', 'Daily health digest', 'Deploy on push', 'Triage four issues', 'Memory upkeep', 'Answer in Discord', 'Look for drift', 'Update the changelog', 'Plan with a panel', 'Fix a flaky test', 'Work the labelled queue', 'Smoke tests', 'Prices on the cart page', 'Three plans for search', 'Install on a fresh copy', 'Repair until it passes', 'Weekly numbers', 'Clean up previews', 'Debate the data model', 'Check the certificates', 'Summarise a file'];
const NOTHING = [15, 28], FLAWED = [12]; // finished without waking an agent; finished without the result it owed
const FIRST = 0.4, PASS = 6, REST = 12, KEPT = 214; // seconds until the first question is answered for you, between two answers, seconds the last answer stays, how many had finished before
const work = ([name, id, step], i, extra = '') => `<li${extra} data-w="${i}">${mark(id)}<b>${name}</b><span>${step}</span><i style="--k:${WORK[i]?.[3] ?? 0.5}"></i></li>`;
const band = (kind, n, label, body) => `<section class="rw__b rw__b--${kind}"><p><b class="tnum">${n}</b><span>${label}</span></p>${body}</section>`;

export const html = `<div class="rw">${band('needs', ASKS.length, 'need you', `<ul>${ASKS.map(([name, id, ask, answers]) => `<li>${mark(id)}<div><b>${ask}</b><span>${name}</span></div><p>${answers.map((a, i) => `<button type="button"${i ? '' : ' class="go"'} aria-label="${a}: ${name}">${a}</button>`).join('')}</p></li>`).join('')}</ul><p class="rw__z">Nothing needs you.</p>`)}
  ${band('work', WORK.length, 'running', `<ul>${ASKS.map(([name, id], i) => work([name, id, 'Moving again'], WORK.length + i, ' data-off')).join('')}${WORK.map((w, i) => work(w, i)).join('')}</ul>`)}
  ${band('done', KEPT, 'finished this week', `<ul>${[...ASKS, ...WORK].map(([name], i) => `<li data-off data-f="${i}">${name}</li>`).join('')}${DONE.map((name, i) => `<li${FLAWED.includes(i) ? ' data-bad' : NOTHING.includes(i) ? ' data-quiet' : ''}>${name}${FLAWED.includes(i) ? '<span>flawed</span>' : NOTHING.includes(i) ? '<span>nothing to do</span>' : ''}</li>`).join('')}</ul>`)}</div>`;

export function mount(host) {
  const el = host.querySelector('.rw'), asks = [...el.querySelectorAll('.rw__b--needs li')], counts = [...el.querySelectorAll('.rw__b > p > b')], bars = [...el.querySelectorAll('.rw__b--work li')].map((node) => [node, node.lastElementChild, +node.dataset.w]), finished = [...el.querySelectorAll('[data-f]')], answered = [0, 0, 0]; let held = false;
  const show = (node, on) => { if (node.hasAttribute('data-off') === on) node.toggleAttribute('data-off', !on); };
  const scene = timeline({ el, still: 4, frame(t) {
    if (!STILL) {
      const next = answered.indexOf(0); if (!held && next >= 0 && t > FIRST + PASS * next) answered[next] = t;
      if (next < 0 && t > Math.max(...answered) + REST) { answered.fill(0); held = false; scene.t = 0; t = 0; }
    }
    const over = [];
    asks.forEach((node, i) => { show(node, !answered[i]); node.inert = !!answered[i]; });
    bars.forEach(([node, bar, i]) => {
      const mine = i - WORK.length, since = mine < 0 ? t : answered[mine] ? t - answered[mine] : -1, [from, takes] = mine < 0 ? WORK[i].slice(3) : [0.45, 15], k = since < 0 ? 0 : clamp(from + (since / takes) * (1 - from)), ended = k >= 1;
      if (ended) over.push(mine < 0 ? i + ASKS.length : mine); show(node, since >= 0 && !ended); bar.style.setProperty('--k', k.toFixed(4));
    });
    finished.forEach((node, i) => show(node, over.includes(i)));
    const need = answered.filter((a) => !a).length; set(counts[0], String(need)); set(counts[1], String(bars.filter(([n]) => !n.hasAttribute('data-off')).length)); set(counts[2], String(KEPT + over.length)); el.toggleAttribute('data-calm', !need);
  } });
  asks.forEach((node, i) => node.querySelectorAll('button').forEach((b) => { b.onclick = () => { held = true; answered[i] = Math.max(scene.t, 0.01); scene.redraw(); }; }));
}
