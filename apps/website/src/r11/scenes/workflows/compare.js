// Two runs of the same workflow and what each one used. Open either, or lay them side by side: what changed between them stands out.
import { STILL, press, timeline } from '../scene.js';

const RUNS = ['Run 218', 'Run 217'];
/** What a run used and what it owed you, for both runs. `bad` marks a required result that is missing. */
const FACTS = [['Used', [['Agent', 'Codex, high reasoning', 'Codex, high reasoning'], ['Machine', 'build-01, fresh worktree', 'build-01, fresh worktree'], ['Input: repo', 'storefront', 'storefront'], ['Input: scope', 'minor', 'all'], ['Workflow', 'Revision 14', 'Revision 13'], ['Started by', 'Schedule, Monday 06:00', 'Schedule, Monday 06:00']]],
  ['Required result', [['Pull request', '#2290, checks passed', '#2274, checks passed'], ['Packages updated', '7', 'missing', 'bad']]]];
const POINTS = ['<b>Required fields, checked.</b> A Run that misses one is marked Flawed instead of Finished.', '<b>Compare two Runs.</b> See which input, revision or Machine changed between them.'];

export const html = `<div class="cp" data-v="0"><div class="cp__w"><h3 id="run-used-h">See what a run actually used.</h3><p>Each Run keeps the Agent, Machine, inputs and Workflow revision it started with, and the result fields the Workflow requires. Edits you make later apply to the next Run, never to this record.</p><ul class="ed-spot__pts">${POINTS.map((x) => `<li>${x}</li>`).join('')}</ul></div>
  <div class="cp__c"><div class="cp__k" role="group" aria-label="Which run to show">${[...RUNS, 'Side by side'].map((n, i) => `<button type="button" aria-pressed="${!i}">${n}</button>`).join('')}</div>
    <table><caption>Weekly dependency bump</caption><thead><tr><th scope="col"><span>What</span></th>${RUNS.map((n, i) => `<th scope="col">${n}<em${i ? ' data-bad' : ''}>${i ? 'Flawed' : 'Finished in 12 min'}</em></th>`).join('')}</tr></thead>
      ${FACTS.map(([title, rows]) => `<tbody><tr><th scope="rowgroup" colspan="3">${title}</th></tr>${rows.map(([k, a, b, bad]) => `<tr${a === b ? '' : ' data-diff'}><th scope="row">${k}</th><td>${a}</td><td${bad ? ' data-bad' : ''}>${b}</td></tr>`).join('')}</tbody>`).join('')}</table></div></div>`;

export function mount(host) {
  const el = host.querySelector('.cp'), buttons = [...el.querySelectorAll('.cp__k button')];
  const show = (i) => { press(buttons, i); el.dataset.v = String(i); };
  // One run, the other, then both beside each other, until somebody chooses.
  let used = STILL || innerWidth < 820, /* on a phone the views differ in height, so there it waits for a press */ at = 0, due = 0.4;
  buttons.forEach((b, i) => { b.onclick = () => { used = true; show(i); }; });
  timeline({ el, frame(t) { if (used || t < due) return; show(at = (at + 1) % buttons.length); due = t + 3.4; } });
}
