import { strict as assert } from 'node:assert';
import { test } from 'vitest';

import { WorkflowAnomalyBacktestInputV1Schema } from './workflowAnomalyBacktestV1.js';
import { readWorkflowMetricAlertSeries } from './workflowMetricAnomalyV1.js';

test('a stricter limit bypasses the streak once, and only valid normal data rearms it', () => {
  const condition = { kind: 'threshold', seasonality: 'none', direction: 'below', threshold: 50,
    severeThreshold: 42, consecutiveReadings: 2, cooldownMs: 100 } as const;
  const periods = [41, 42, 43, 41, null, 50, 49, 48, 41, 39].flatMap((value, from) =>
    value === null ? [] : [{ period: { from, to: from + 1 }, value }]);
  const series = { periods, provenance: { queryRef: {}, completeness: { complete: true } } };
  const observations = readWorkflowMetricAlertSeries({ series, condition, prior: null, now: 10,
    previewRange: { from: 0, to: 10 } });
  assert.deepEqual(observations.filter(({ decision }) => decision.kind === 'deliver').map(({ period }) => period.to), [1, 8, 9]);
  assert.deepEqual(observations.filter(({ decision }) => decision.kind === 'deliverRecovery').map(({ period }) => period.to), [6]);
  const preview = { ...condition, viewRef: {}, previewTo: 10, granularity: 'day' };
  const { cooldownMs: _cooldown, ...policy } = preview;
  assert.equal(WorkflowAnomalyBacktestInputV1Schema.safeParse(policy).success, true);
  assert.equal(WorkflowAnomalyBacktestInputV1Schema.safeParse({ ...policy, severeThreshold: 60 }).success, false);
});
