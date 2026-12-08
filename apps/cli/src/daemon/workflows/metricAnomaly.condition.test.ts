import { expect, it } from 'vitest';
import type { WorkflowCondition } from '@happier-dev/protocol/workflows';
import { evaluateWorkflowCondition } from './input';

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
