import { strict as assert } from 'node:assert';
import { test } from 'vitest';

import { readWorkflowMetricAlertSeries } from './workflowMetricAnomalyV1.js';
import { WorkflowMetricSeriesV1Schema } from './workflowMetricSeriesV1.js';

test('overlapping windows count once by closing day, and unknown or small populations stay unknown', () => {
  const condition = { kind: 'threshold', seasonality: 'none', direction: 'below', threshold: 0.1,
    consecutiveReadings: 2, minimumSampleCount: 100, cooldownMs: 1 } as const;
  const points = [
    { period: { from: 0, to: 7 }, value: 4 / 200, sampleCount: 200 },
    { period: { from: 1, to: 8 }, value: 1, sampleCount: 1 },
    { period: { from: 2, to: 9 }, value: 1 },
    { period: { from: 3, to: 10 }, value: 4 / 400, sampleCount: 400 },
  ];
  const payload = { periods: points, provenance: { queryRef: {}, completeness: { complete: true } } };
  const series = WorkflowMetricSeriesV1Schema.parse(payload);
  const preview = readWorkflowMetricAlertSeries({ series, condition, now: 10, prior: null, previewRange: { from: 0, to: 10 } });
  assert.deepEqual(preview.map(({ evaluation }) => evaluation.kind),
    ['anomaly', 'insufficient_samples', 'insufficient_samples', 'anomaly']);
  assert.deepEqual(preview.filter(({ decision }) => decision.kind === 'deliver').map(({ period }) => period.to), [10]);
  assert.equal(WorkflowMetricSeriesV1Schema.safeParse({ ...payload,
    periods: [points[0], { ...points[1], period: { from: 1, to: 7 } }],
  }).success, false);
});
