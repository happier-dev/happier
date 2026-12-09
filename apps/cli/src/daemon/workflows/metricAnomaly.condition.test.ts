import { expect, it } from 'vitest';
import { WorkflowConditionSchema, type WorkflowCondition } from '@happier-dev/protocol/workflows';
import { evaluateWorkflowAnomalyCondition, evaluateWorkflowCondition } from './input';

it('evaluates a preceding Data View series Action through the canonical Workflow condition path', async () => {
  const condition: WorkflowCondition = { kind: 'anomaly', series: { kind: 'result',
    producer: { blockId: 'read-series', scope: { kind: 'current' } }, path: [] },
    robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10, seasonality: 'none', cooldownMs: 0 };
  const periods = [10, 11, 9, 10, 11, 9, 40].map((value, index) => ({ period: {
    from: index * 86_400_000, to: (index + 1) * 86_400_000 }, value }));
  const runtime = { inputs: {}, resolveResult: async () => ({ periods, provenance: {
    queryRef: { rowId: 'query-1' }, completeness: { complete: true } } }),
    resolveWorkspace: async () => ({ directory: '/', checkoutRootPath: '/' }) };
  expect(await evaluateWorkflowCondition(condition, runtime)).toBe(true);
  expect(await evaluateWorkflowCondition(condition, { ...runtime, resolveResult: async () => ({
    periods, provenance: { queryRef: { rowId: 'query-1' }, completeness: { complete: true } },
    truncatedTail: { from: 7 * 86_400_000, to: 8 * 86_400_000 },
  }) })).toBe(false);
  expect(await evaluateWorkflowCondition(condition, { ...runtime, resolveResult: async () => ({
    periods, provenance: { queryRef: { rowId: 'query-1' }, completeness: { complete: true } },
    missingPeriods: [{ from: 7 * 86_400_000, to: 8 * 86_400_000 }],
  }) })).toBe(false);
  expect(await evaluateWorkflowCondition(condition, { ...runtime, resolveResult: async () => ({
    periods, provenance: { queryRef: { rowId: 'query-1' }, completeness: { complete: false, reason: 'response_truncated' } },
  }) })).toBe(false);
});

it('preserves the source refusal when a preceding Data View cannot supply a series', async () => {
  const condition: WorkflowCondition = { kind: 'anomaly', series: { kind: 'result',
    producer: { blockId: 'read-series', scope: { kind: 'current' } }, path: [] },
    robustScoreThreshold: 3, minAbsoluteChange: 5, minPercentChange: 10, seasonality: 'none', cooldownMs: 0 };
  const runtime = {
    inputs: {},
    resolveResult: async () => ({ unavailable: 'range_parameters_not_declared', provenance: { queryRef: { rowId: 'query-1' } } }),
    resolveWorkspace: async () => ({ directory: '/', checkoutRootPath: '/' }),
  };

  await expect(evaluateWorkflowCondition(condition, runtime)).rejects.toMatchObject({ code: 'range_parameters_not_declared' });
});

it.each([
  { name: 'rise', direction: 'increase', baseline: 100, current: 125, expected: 'anomaly' },
  { name: 'fall from a negative baseline', direction: 'decrease', baseline: -100, current: -125, expected: 'anomaly' },
  { name: 'absolute fall', direction: 'absolute', baseline: 100, current: 75, expected: 'anomaly' },
  { name: 'opposite direction', direction: 'decrease', baseline: 100, current: 125, expected: 'normal' },
  { name: 'below threshold', direction: 'increase', baseline: 100, current: 119, expected: 'normal' },
  { name: 'below absolute guard', direction: 'increase', baseline: 4, current: 6, expected: 'normal' },
  { name: 'below percentage guard', direction: 'increase', baseline: 100, current: 125, minPercentChange: 30, expected: 'normal' },
  { name: 'zero baseline', direction: 'absolute', baseline: 0, current: 125, expected: 'no_comparable_baseline' },
  { name: 'no complete period', direction: 'absolute', baseline: 100, current: undefined, expected: 'incomplete' },
])('evaluates percentage change with $name against the last complete matching weekday and hour', async ({
  direction, baseline, current, minPercentChange = 10, expected,
}) => {
  const hour = 3_600_000;
  const week = 7 * 24 * hour;
  const condition = WorkflowConditionSchema.parse({
    kind: 'percent_change', series: { kind: 'result',
      producer: { blockId: 'read-series', scope: { kind: 'current' } }, path: [] },
    direction, percentThreshold: 20, minAbsoluteChange: 5, minPercentChange,
    seasonality: 'weekday_hour', cooldownMs: 0,
  });
  const point = (from: number, value: number) => ({ period: { from, to: from + hour }, value });
  const source = {
    periods: current === undefined ? [] : [
      point(0, current), point(week, baseline), point(2 * week - hour, current), point(2 * week, current),
    ],
    incompleteCurrentPeriod: point(current === undefined ? 2 * week : 2 * week + hour, 0).period,
    provenance: { queryRef: { rowId: 'query-1' }, completeness: { complete: true } },
  };
  if (condition.kind !== 'percent_change') throw new Error('Expected percentage condition');
  const runtime = { inputs: {}, resolveResult: async () => source,
    resolveWorkspace: async () => ({ directory: '/', checkoutRootPath: '/' }) };
  expect(await evaluateWorkflowAnomalyCondition(condition, runtime)).toMatchObject({ evaluation: { kind: expected } });
  expect(await evaluateWorkflowCondition(condition, runtime)).toBe(expected === 'anomaly');
});
