// The checks of one pull request, and the workflow behind them. Press a check to break it or mend it: a red one opens an investigation,
// and when all are green the run ends before an agent wakes.
import { set } from '../scene.js';

const CHECKS = ['lint', 'types', 'test (ubuntu)', 'test (windows)', 'build', 'links', 'smoke tests'], FIRST = 2;
const facts = (list) => `<dl>${list.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
const words = (h, p, points) => `<h3>${h}</h3><p>${p}</p><ul class="ed-spot__pts">${points.map((x) => `<li>${x}</li>`).join('')}</ul>`;

export const html = `<div class="ck" data-red><div class="ck__r"><p><b>#2481</b> Press a check to break it, or to mend it.</p><div role="group" aria-label="Checks on pull request 2481">${CHECKS.map((c, i) => `<button type="button" aria-pressed="${i === FIRST}">${c}</button>`).join('')}</div></div>
  <div class="ck__two"><div class="ck__a ck__a--red"><div class="ck__c"><p><b>Investigate a failing PR check</b><em>Investigating</em></p>${facts([['Trigger', 'Check failed'], ['Failed', '<span data-ck>test (ubuntu)</span> on 9f3b2c1'], ['Runs on', 'build-1'], ['Evidence', 'Failing job log']])}</div>
      ${words('Open an investigation when a check fails.', 'Bind the <b>Investigate a failing PR check</b> starter to GitHub check outcomes. Approve the check’s exact PR head before Happier prepares its checkout at that commit.', ['Reacts to check outcomes on the pull requests you watch', 'The Run starts with the failing job’s log and annotations, and can hand over to a session', 'Run triggers on your own online machine at no platform cost, or let Happier Cloud receive webhooks and <a href="/features/always-on">wake a configured target when your laptop is closed</a>'])}</div>
    <div class="ck__a ck__a--green"><div class="ck__c"><p><b>Check-first CI failure</b><em>Skipped</em></p>${facts([['Code step', 'Every check passed'], ['Agent step', 'Not started'], ['Used', '0 agent turns'], ['History', 'Keeps this note']])}</div>
      ${words('Run a deterministic check before starting an agent turn.', 'Filter the event before starting a machine, or run a read-only check on that machine when the data is private. When nothing matches, Happier skips quietly and leaves the reason in History.', ['Start from a schedule or an event such as a repo or server trigger', 'Pass the evidence to the agent when the check finds work', 'Skip when unchanged: the same result as last time starts nothing'])}</div></div></div>`;

export function mount(host) {
  const el = host.querySelector('.ck'), buttons = [...el.querySelectorAll('.ck__r button')], failed = el.querySelector('[data-ck]');
  buttons.forEach((b) => { b.onclick = () => {
    b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
    const red = buttons.filter((x) => x.getAttribute('aria-pressed') === 'true').map((x) => x.textContent); el.toggleAttribute('data-red', red.length > 0); if (red.length) set(failed, red.length > 1 ? `${red.length} checks` : red[0]);
  }; });
}
