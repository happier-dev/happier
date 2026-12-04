import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { WidgetLayoutItemV1 } from '@happier-dev/protocol/widgets';

import { projectUsagePlans } from './usagePlansModel';

/** Plans cards that only speak about connected plans; with none connected they have nothing of their own to say. */
const USAGE_PLAN_DEPENDENT_WIDGETS: ReadonlySet<string> = new Set(['usage_projections', 'usage_plan_fit', 'usage_resets']);

/**
 * The plans owner's settled no-plans fact (`projectUsagePlans().noPlansConnected`) over every displayed read that asked
 * for quota: `none` when each says no plan is connected, `connected` when a settled read says otherwise, and `unknown`
 * while no quota read is displayed or one is still pending. Unknown never skips a card.
 */
export function readUsagePageNoPlansConnected(slices: readonly UsageQueryResultSlice[]): 'none' | 'connected' | 'unknown' {
  const quotaReads = slices.filter((slice) => slice.sources?.some((state) => state.source === 'quota'));
  if (quotaReads.length === 0) return 'unknown';
  if (quotaReads.every((slice) => projectUsagePlans(slice.quota, Date.now(), slice.pools, slice.sources).noPlansConnected)) return 'none';
  return quotaReads.some((slice) => slice.sources?.some((state) => state.source === 'quota' && state.status === 'pending'))
    ? 'unknown' : 'connected';
}

/**
 * The placements a Usage view shows once no plan is connected: Limits says it once with its connect scene, and the
 * cards that depend on a plan are left out rather than standing as title-only cards (82 follow-up). A group whose
 * children all leave goes with them.
 */
export function omitUsagePlanDependentPlacements(items: readonly WidgetLayoutItemV1[]): readonly WidgetLayoutItemV1[] {
  const dependent = (item: Extract<WidgetLayoutItemV1, { kind: 'widget' }>) =>
    item.instance.definition.kind === 'builtin' && USAGE_PLAN_DEPENDENT_WIDGETS.has(item.instance.definition.id);
  return items.flatMap((item): WidgetLayoutItemV1[] => {
    if (item.kind === 'widget') return dependent(item) ? [] : [item];
    const children = item.children.filter((child) => !dependent(child));
    if (children.length === item.children.length) return [item];
    return children.length > 0 ? [{ ...item, children }] : [];
  });
}
