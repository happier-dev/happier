import { strict as assert } from 'node:assert';
import { test } from 'vitest';
import { evaluateMetricAnomaly } from './workflowMetricAnomalyV1';

const day = 86_400_000;
const periods = (values) => values.map((value, index) => ({ period: { from: index * day, to: (index + 1) * day }, value }));
const policy = { robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10, seasonality: 'none' };

test('MAD anomaly requires six complete comparable baselines and both change floors', () => {
  assert.equal(evaluateMetricAnomaly(periods([10, 11, 9, 10, 11, 9, 40]), policy).kind, 'anomaly');
  assert.equal(evaluateMetricAnomaly(periods([10, 11, 9, 10, 11, 40]), policy).kind, 'insufficient_history');
  assert.equal(evaluateMetricAnomaly(periods([10, 11, 9, 10, 11, 9, 12]), policy).kind, 'normal');
});

test('MAD zero requires a nonzero deviation passing both change floors', () => {
  assert.equal(evaluateMetricAnomaly(periods([10, 10, 10, 10, 10, 10, 20]), policy).kind, 'anomaly');
  assert.equal(evaluateMetricAnomaly(periods([10, 10, 10, 10, 10, 10, 20]), policy).score, 'infinite');
  assert.equal(evaluateMetricAnomaly(periods([10, 10, 10, 10, 10, 10, 10]), policy).kind, 'normal');
});

test('incomplete current period is skipped and weekday history is compared separately', () => {
  const weekly = periods(Array.from({ length: 29 }, (_, index) => index % 7 === 0 ? 10 : 100));
  weekly.push({ period: { from: 29 * day, to: 30 * day }, value: 500 });
  assert.equal(evaluateMetricAnomaly(weekly, { ...policy, seasonality: 'weekday' }).kind, 'insufficient_history');
  assert.equal(evaluateMetricAnomaly([], policy,
    { from: 7 * day, to: 8 * day }).kind, 'incomplete');
});

test('a trailing partial period does not hide the latest complete observation', () => {
  assert.equal(evaluateMetricAnomaly(periods([10, 10, 10, 10, 10, 10, 40]), policy,
    { from: 7 * day, to: 8 * day }).kind, 'anomaly');
});

test('backtest previews each complete period against prior data only', async () => {
  const { backtestMetricAnomaly } = await import('./workflowMetricAnomalyV1');
  const preview = backtestMetricAnomaly(periods([10, 10, 10, 10, 10, 10, 40, 10]), policy, { from: 0, to: 8 * day });
  assert.equal(preview[5].evaluation.kind, 'insufficient_history');
  assert.equal(preview[6].evaluation.kind, 'anomaly');
  assert.equal(preview[7].evaluation.kind, 'normal');
});

test('user-supplied robust-score threshold controls the same observation', () => {
  const series = periods([10, 11, 9, 10, 11, 9, 30]);
  assert.equal(evaluateMetricAnomaly(series, { ...policy, robustScoreThreshold: 2 }).kind, 'anomaly');
  assert.equal(evaluateMetricAnomaly(series, { ...policy, robustScoreThreshold: 20 }).kind, 'normal');
});

test('30-day preview uses earlier supplied lookback without showing it as preview output', async () => {
  const { backtestMetricAnomaly } = await import('./workflowMetricAnomalyV1');
  const preview = backtestMetricAnomaly(periods(Array(40).fill(10)), policy, { from: 10 * day, to: 40 * day });
  assert.equal(preview.length, 30);
  assert.equal(preview[0].period.from, 10 * day);
  assert.equal(preview[0].evaluation.kind, 'normal');
});

test('series request covers six seasonal comparisons for the earliest preview period', async () => {
  const { deriveMetricSeriesRange } = await import('./workflowMetricAnomalyV1');
  const anchor = 80 * day;
  assert.deepEqual(deriveMetricSeriesRange(anchor, 'day', 'weekday'), {
    from: (80 - 30 - 42) * day, to: anchor,
  });
  assert.deepEqual(deriveMetricSeriesRange(anchor, 'week', 'none'), {
    from: (80 - 30 - 42) * day, to: anchor,
  });
  assert.deepEqual(deriveMetricSeriesRange(anchor, 'hour', 'hour'), {
    from: (80 - 30) * day - 6 * day, to: anchor,
  });
});
