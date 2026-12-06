import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { buildUsageJourney } from './usage.mjs';
import { runBrowserJourneyStep } from './browser-steps.mjs';

const witness = (testId, text) => ({ testId, text });
const ready = (steps, elements) => runInNewContext(steps.at(-1).args[2], {
  document: { querySelectorAll: selector => elements.filter(node => selector === `[data-testid="${node.testId}"]`), querySelector: () => null },
  location: new URL('http://127.0.0.1/settings/usage?layoutId=plans'),
  URLSearchParams,
});
const element = ({ testId, text }) => ({
  testId,
  textContent: text,
  getAttribute: name => name === 'data-testid' ? testId : null,
  getClientRects: () => [{}],
});

test('borrowed pool finishes only after both seeded member values and their aggregate are visible', () => {
  const memberA = witness('usage-area.widget.fixture.cell.first.datum', '25%');
  const memberB = witness('usage-area.widget.fixture.cell.second.datum', '75%');
  const aggregate = witness('usage-area.widget.fixture.pooledHeadline.figure', '50%');
  const { steps } = buildUsageJourney('borrowedPoolQuota', { pool: { memberA, memberB, aggregate } });
  assert.equal(ready(steps, [memberA, aggregate].map(element)), false);
  assert.equal(ready(steps, [memberA, memberB, { ...aggregate, text: '25%' }].map(element)), false);
  assert.equal(ready(steps, [memberA, memberB, aggregate].map(element)), true);
  assert.throws(() => buildUsageJourney('borrowedPoolQuota', { pool: { memberA, memberB: memberA, aggregate } }), /distinct/);
});

test('borrowed accounts without comparable totals use the member count within the same Limits widget', () => {
  const memberA = witness('usage-area.widget.fixture.cell.first.datum', '100% left');
  const memberB = witness('usage-area.widget.fixture.cell.second.datum', '0% left');
  const aggregate = witness('usage-area.widget.fixture.capacity', '2 accounts');
  const { steps } = buildUsageJourney('borrowedPoolQuota', { pool: { memberA, memberB, aggregate } });
  const capacity = (text) => ({ ...element({ ...aggregate, text: text + ' other displayed facts' }),
    querySelectorAll: () => [element({ text })] });
  assert.equal(ready(steps, [...[memberA, memberB].map(element), capacity('1 account')]), false);
  assert.equal(ready(steps, [...[memberA, memberB].map(element), capacity('2 accounts')]), true);
  assert.throws(() => buildUsageJourney('borrowedPoolQuota', { pool: { memberA, memberB,
    aggregate: witness('usage-area.widget.other.capacity', '2 accounts') } }), /same Limits widget/);
});

test('period drilldown rejects the previous value as its post-interaction witness', () => {
  const overview = witness('usage-area.widget.fixture.total', '120 tokens');
  assert.throws(() => buildUsageJourney('usagePeriodDrilldown', { overview, period: overview }), /different/);
  const { prepare, steps } = buildUsageJourney('usagePeriodDrilldown', {
    overview, period: witness(overview.testId, '20 tokens'),
  });
  assert.match(prepare.at(-1).args[2], /120 tokens/);
  assert.match(steps.at(-1).args[2], /20 tokens/);
});

test('opening a Usage popover waits for its deferred choice before interacting', async () => {
  const overview = witness('usage-area.widget.fixture.total', '120 tokens');
  const agentOption = 'usage-filters.agents:claude';
  const recapJson = 'usage-area.widget.fixture.body.json';
  const fixtures = [
    [buildUsageJourney('usageAgentDrilldown', { overview, agent: witness(overview.testId, '20 tokens'), agentOption }), agentOption, 'click'],
    [buildUsageJourney('usageExport', { recap: overview, recapMenu: 'usage-area.widget.fixture.menuTrigger', recapJson,
      downloadPath: '/disposable/usage.json' }), recapJson, 'download'],
  ];
  for (const [journey, choice, operation] of fixtures) {
    const selector = `[data-testid="${choice}"]`;
    let visible = false;
    let completed = false;
    for (const step of journey.steps) {
      await runBrowserJourneyStep(step, { url: 'http://127.0.0.1', browser: async ([command, target]) => {
        if (target !== selector) return;
        if (command === 'wait') visible = true;
        if (command === operation) {
          assert.ok(visible, 'The browser cannot interact with an unmounted popover choice');
          completed = true;
        }
      } });
    }
    assert.ok(completed);
  }
});
