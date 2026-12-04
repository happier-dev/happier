import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { resolveUsagePageAggregation } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import type { WidgetLayoutItemV1 } from '@happier-dev/protocol/widgets';
import { describe, expect, it } from 'vitest';

import { omitUsagePlanDependentPlacements, readUsagePageNoPlansConnected } from './usagePlansPagePlacements';

const query = normalizeUsageQuery({});
const sliceWithQuota = (quota: Parameters<typeof resolveUsagePageAggregation>[0]['quota']) =>
  resolveUsagePageAggregation({ queries: [query], nowMs: Date.now(), quota }, bundledUsageModelPriceCatalog).results[0]!;
const widget = (id: string, definitionId: string): Extract<WidgetLayoutItemV1, { kind: 'widget' }> =>
  ({ kind: 'widget', instance: { id, definition: { kind: 'builtin', id: definitionId }, bindings: {} } } as unknown as Extract<WidgetLayoutItemV1, { kind: 'widget' }>);

describe('Plans placements on the Usage page (82 follow-up: one connect scene, no title-only dependents)', () => {
  it('reads the settled no-plans fact from the plans owner, never from an unread or loading quota', () => {
    expect(readUsagePageNoPlansConnected([sliceWithQuota({ status: 'available', value: [] })])).toBe('none');
    expect(readUsagePageNoPlansConnected([sliceWithQuota({ status: 'pending' })])).toBe('unknown');
    expect(readUsagePageNoPlansConnected([])).toBe('unknown');
  });

  it('leaves Projections, Plan fit and Resets out of the placements and keeps Limits and every other card', () => {
    const items: WidgetLayoutItemV1[] = [
      widget('limits', 'usage_capacity'),
      { kind: 'group', id: 'g', width: 'full', frameStyle: 'card', dividers: 'hairline',
        children: [widget('projections', 'usage_projections'), widget('fit', 'usage_plan_fit')] } as unknown as WidgetLayoutItemV1,
      { kind: 'group', id: 'h', width: 'full', frameStyle: 'card', dividers: 'hairline',
        children: [widget('resets', 'usage_resets'), widget('daily', 'usage_daily')] } as unknown as WidgetLayoutItemV1,
    ];
    const kept = omitUsagePlanDependentPlacements(items);
    expect(kept.map((item) => item.kind === 'widget' ? item.instance.id : `${item.id}:${item.children.map((child) => child.instance.id).join(',')}`))
      .toEqual(['limits', 'h:daily']);
  });
});
