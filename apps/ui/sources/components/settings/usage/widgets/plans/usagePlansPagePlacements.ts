import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { WidgetLayoutItemV1 } from '@happier-dev/protocol/widgets';

import { projectUsagePlans } from './usagePlansModel';

/** Plans cards that only speak about connected plans; with none connected they have nothing of their own to say. */
const USAGE_PLAN_DEPENDENT_WIDGETS: ReadonlySet<string> = new Set(['usage_projections', 'usage_plan_fit', 'usage_resets']);
/** With plans connected but no window paced, Projections only repeats the Limits bars (82B B3). */
const USAGE_PROJECTION_WIDGETS: ReadonlySet<string> = new Set(['usage_projections']);

export type UsagePagePlansFold = 'noPlans' | 'noProjection' | 'keep' | 'unknown';

/**
 * What the plans owner's settled facts leave for the plan cards, over every displayed read that asked for quota:
 * `noPlans` when each says no plan is connected (`projectUsagePlans().noPlansConnected`), `noProjection` when plans are
 * connected but no settled read paces any window (`projectionReading.status === 'unavailable'`), `keep` otherwise, and
 * `unknown` while no quota read is displayed or one is still pending. Unknown never skips a card.
 */
export function readUsagePagePlansFold(slices: readonly UsageQueryResultSlice[]): UsagePagePlansFold {
  const quotaReads = slices.filter((slice) => slice.sources?.some((state) => state.source === 'quota'));
  if (quotaReads.length === 0) return 'unknown';
  const projections = quotaReads.map((slice) => projectUsagePlans(slice.quota, Date.now(), slice.pools, slice.sources));
  if (projections.every((projection) => projection.noPlansConnected)) return 'noPlans';
  if (quotaReads.some((slice) => slice.sources?.some((state) => state.source === 'quota' && state.status === 'pending'))) return 'unknown';
  if (projections.some((projection) => projection.projectionReading.status === 'reading')) return 'unknown';
  return projections.every((projection) => projection.projectionReading.status === 'unavailable') ? 'noProjection' : 'keep';
}

/**
 * The placements a Usage view shows beside its Limits once the plans owner settles: with no plan connected Limits says
 * it once with its connect scene and the cards that depend on a plan leave (82 follow-up); with no window paced,
 * Projections folds into Limits (82B B3). A group whose children all leave goes with them.
 */
export function omitUsagePlanDependentPlacements(items: readonly WidgetLayoutItemV1[], fold: 'noPlans' | 'noProjection' = 'noPlans'): readonly WidgetLayoutItemV1[] {
  const ids = fold === 'noPlans' ? USAGE_PLAN_DEPENDENT_WIDGETS : USAGE_PROJECTION_WIDGETS;
  const dependent = (item: Extract<WidgetLayoutItemV1, { kind: 'widget' }>) =>
    item.instance.definition.kind === 'builtin' && ids.has(item.instance.definition.id);
  return items.flatMap((item): WidgetLayoutItemV1[] => {
    if (item.kind === 'widget') return dependent(item) ? [] : [item];
    const children = item.children.filter((child) => !dependent(child));
    if (children.length === item.children.length) return [item];
    return children.length > 0 ? [{ ...item, children }] : [];
  });
}
