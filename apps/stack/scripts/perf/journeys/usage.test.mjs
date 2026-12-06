import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { buildUsageJourney } from './usage.mjs';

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

test('period drilldown rejects the previous value as its post-interaction witness', () => {
  const overview = witness('usage-area.widget.fixture.total', '120 tokens');
  assert.throws(() => buildUsageJourney('usagePeriodDrilldown', { overview, period: overview }), /different/);
  const { prepare, steps } = buildUsageJourney('usagePeriodDrilldown', {
    overview, period: witness(overview.testId, '20 tokens'),
  });
  assert.match(prepare.at(-1).args[2], /120 tokens/);
  assert.match(steps.at(-1).args[2], /20 tokens/);
});
