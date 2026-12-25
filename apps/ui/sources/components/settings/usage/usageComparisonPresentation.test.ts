import { expect, it } from 'vitest';
import type { UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { usageComparison } from './usageComparisonPresentation';

const read = (...reasons: NonNullable<UsageAnalyticsQueryResponse['coverage']>['reasons']) => ({ coverage: {
  status: reasons.length > 0 ? 'partial' as const : 'complete' as const, reasons, sources: [], missingDimensions: [], ranked: [], range: { complete: true } } });
const change = (current: number | null, previous: number | null) => usageComparison(current, previous, 'tokens', { current: read(), previous: read() });

it('keeps valid small bases, shows scale as a multiple, and omits unknown or empty bases', () => {
  expect(change(0.0092, 0.01)).toMatchObject({ value: '▼ 8%' });
  expect(change(2, 1)).toMatchObject({ value: '▲ 2×' });
  expect(change(22_804, 100)).toMatchObject({ value: '▲ 228×' });
  expect(change(0, 1)).toMatchObject({ value: '▼ 100%' });
  for (const [current, previous] of [[1, 0], [1, null], [null, 1], [Infinity, 1], [1, NaN]] as const)
    expect(change(current, previous)).toBeNull();
});

it('keeps the changes a model without a price leaves true', () => {
  const unpriced = read('unpriced_tokens');
  const both = { current: unpriced, previous: unpriced };
  expect(usageComparison(1, 2, 'tokens', both)).toMatchObject({ value: '▼ 50%' });
  expect(usageComparison(1, 2, 'costPerToken', both)).toMatchObject({ value: '▼ 50%' });
  expect(usageComparison(3, 1, 'cost', both)).toBeNull();
  expect(usageComparison(3, 1, 'cost', { current: unpriced, previous: read() })).toMatchObject({ value: '▲ 3×' });
  expect(usageComparison(1, 2, 'cost', { current: unpriced, previous: read() })).toBeNull();
  // Off either way, or without any word on what was read, nothing is claimed.
  expect(usageComparison(3, 1, 'tokens', { current: read('ambiguous_overlap'), previous: read() })).toBeNull();
  expect(usageComparison(3, 1, 'tokens', { current: read(), previous: undefined })).toBeNull();
});
