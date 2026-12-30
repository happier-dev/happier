// A conversation in the middle, and the agents it sends out on both sides. You ask once; six of them take their part, each on its own
// engine, and every result comes back into the same thread. Saved, the same six start by themselves with every pull request.
import { facts, logo, mark } from '../markup.js';
import { STILL, press, set, timeline } from '../scene.js';
import { reserveHTML } from '../../engines/reserve.js';
import { sign } from './signs.js';

/** The six: what it does, who does it, from which beat to which beat it works, what it waits for, and what it hands back. */
const CREW = [
  ['Research', 'claude', 'Claude Code', 2, 3, 'Waits for your yes', 'cart.reset() races the retry'],
  ['Fix the race', 'claude', 'Claude Code', 3, 5, 'Waits for Research', 'checkout.ts, +22 −9'],
  ['Add a test', 'claude', 'Claude Code', 3, 5, 'Beside Fix the race', 'retry.test.ts, 4 cases'],
  ['Review', 'codex', 'Codex', 5, 6, 'Waits for both lanes', 'No issues in the diff and 3 callers'],
  ['Edge cases', 'antigravity', 'Antigravity', 5, 6, 'Beside Codex', 'An empty cart on retry is not covered', 'warn'],
  ['Verify', 'claude', 'Claude Code', 6, 7, 'Waits for both reviews', 'Fixed, with a new test. 19 passed'],
];
/** The thread: who speaks, from which beat on, in which of the two ways, and what is said. */
const THREAD = [
  ['you', 0, 'once', 'Why does the checkout test keep failing on CI?'], ['agent', 0, 'once', 'I ran it 20 times and read retry.ts. It fails about one run in seven: the cart resets while a payment retry is still in flight.'],
  ['you', 0, 'once', 'Fix the flaky checkout test. Research it, implement in parallel, and have Codex and Antigravity review before you finish.'],
  ['agent', 1, 'once', 'Four stages, each on its own engine: research, implement in 2 lanes, review, verify. It starts once you approve.', 'Started by you'],
  ['you', 4, 'once', '<small>To Add a test</small>Also cover a 409 response.'], ['agent', 7, 'once', 'Done. Both reviews are in; the edge case is fixed and covered by a new test.', '19 passed'],
  ['you', 0, 'save', 'Save that as a Workflow for every PR to main.'], ['agent', 0, 'save', 'Saved as Fix &amp; cross-review, shared with your Team. It also runs weekdays at 9:00.'],
  ['event', 1, 'save', `${logo('github')}Pull request #2519 opened. Run 58 started`], ['agent', 7, 'save', 'Run 58 on PR #2519: reviewed by Codex and Antigravity, edge case fixed.', '19 passed'],
];
const SAYS = {
  once: ['You ask in a normal Claude Code session. No builder, no setup.', 'Claude drafts a four-stage plan and picks an engine for each step. You approve the start.', 'Research runs first and hands back a typed result, not pasted prose.', 'Two Implement lanes start in parallel, each reading Research’s result.', 'You steer Add a test from its own conversation. It takes the note and keeps going.', 'Codex and Antigravity review side by side, each on its own engine.', 'Antigravity found an edge case. Verify fixes it and runs the tests again.', 'One clean result lands in your thread. Nothing was saved, unless you want to keep it.'],
  save: ['Saved as a Workflow. It starts on every pull request to main, and weekdays at 9:00.', 'A pull request opens, and the saved Workflow starts on your Machine.', 'Research runs first and hands back a typed result, not pasted prose.', 'Two Implement lanes run in parallel, each reading Research’s result.', 'Every stage stays visible from the session. Open any step’s conversation to steer it.', 'Codex and Antigravity review side by side, each on its own engine.', 'Antigravity found an edge case. Verify fixes it and runs the tests again.', 'Results post to the pull request and the session, on every pull request.'],
};
const LAST = 7, STAY = [0.6, 1.8, 2.1, 2.1, 2.3, 2.3, 2.3, 5];
const side = (from) => `<ol start="${from + 1}">${CREW.slice(from, from + 3).map(([name, id, engine, , , , back]) => `<li data-s="done">${mark(id)}<p><b>${name}</b><small>${engine}</small></p><span>${back}</span></li>`).join('')}</ol>`;

export const html = `<div class="ss" data-mode="once"><div class="ss__m">${side(0)}
  <div class="ss__c"><p class="ss__h">${mark('claude')}<b>Fix checkout</b><span>acme-web on mac-studio</span></p><div class="ss__f"><ul>${THREAD.map(([who, at, mode, text, ok]) => `<li data-k="${who}" data-at="${at}" data-for="${mode}"><p>${text}${ok ? ` <em>${ok}</em>` : ''}</p></li>`).join('')}</ul></div></div>
  ${side(3)}</div>
  <div class="ss__k" role="group" aria-label="Keep it or not"><button type="button" aria-pressed="true">${sign('say')}One-off in your session</button><button type="button" aria-pressed="false">${sign('flow')}Saved as a Workflow</button></div>
  <p class="ss__e ed-reserve"><span aria-live="polite">${SAYS.once[LAST]}</span>${reserveHTML([...SAYS.once, ...SAYS.save])}</p>
  ${facts([['Any agent on any step', 'Claude Code, Codex, Antigravity, OpenCode and more. Commands, webhooks, deploys and any Happier Action are steps too.'], ['Cross-engine reviews', 'Subagents on a second engine check before you merge. Parallel lanes fan out, then join on typed results.'], ['Steer or pause any step', 'Open a step’s conversation to steer it, or press Pause run: nothing new starts until you press Resume.'], ['Save it to run again', 'One result comes back and nothing is kept, until you press Save as Workflow. Then it runs on every PR, on a schedule, or in one click.']])}</div>`;

export function mount(host) {
  const el = host.querySelector('.ss'), thread = [...el.querySelectorAll('.ss__f li')], crew = [...el.querySelectorAll('.ss__m > ol > li')], says = el.querySelector('.ss__e > span'), buttons = [...el.querySelectorAll('.ss__k button')], modes = ['once', 'save'];
  let mode = 0, beat = STILL ? LAST : 0, since = 0;
  function render() {
    el.dataset.mode = modes[mode]; thread.forEach((li) => li.toggleAttribute('data-off', li.dataset.for !== modes[mode] || +li.dataset.at > beat));
    crew.forEach((li, i) => { const [, , , from, to, waits, back, warn] = CREW[i], state = beat >= to ? 'done' : beat >= from ? 'run' : 'wait'; if (li.dataset.s !== state) li.dataset.s = state; li.toggleAttribute('data-warn', !!warn && state === 'done'); set(li.lastElementChild, state === 'done' ? back : state === 'run' ? (i === 2 && beat === 4 && !mode ? 'Steered by you' : 'Working') : i === 0 && mode ? 'Waits for a pull request' : waits); });
    set(says, SAYS[modes[mode]][beat]);
  }
  const scene = timeline({ el, still: 1, frame(_, dt) { if (STILL) return; since += dt; if (since < STAY[beat]) return; since = 0; if (beat === LAST) { beat = 0; mode = 1 - mode; press(buttons, mode); } else beat += 1; render(); } });
  buttons.forEach((b, i) => { b.onclick = () => { mode = i; press(buttons, i); beat = STILL ? LAST : 0; since = 0; render(); }; });
  render(); return scene;
}
