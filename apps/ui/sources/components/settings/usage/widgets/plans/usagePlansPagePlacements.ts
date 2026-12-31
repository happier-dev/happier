import { readUsageSessionToMerge, type UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { WidgetInstanceV1, WidgetLayoutItemV1 } from '@happier-dev/protocol/widgets';
import { t } from '@/text';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { readUsageWorkOutcomesPresentation, readUsageWorkUnreachableCause, usageWorkCauseLabel, usageWorkPageEmptyLine } from '../usageWorkPresentation';
import { readUsageSourceNeedsNewerServer } from '../usageBodyKit';
import { projectUsageShippedModel } from '../usageChartModels';

import { isUsagePlanAccountFirstReading, projectUsagePlans, usagePlanFitHasOnlyPriceDisclosure } from './usagePlansModel';
import { isUsagePlanAccountDrawn } from './UsagePlanParts';

/** Plans cards that only speak about connected plans; with none connected they have nothing of their own to say. */
const USAGE_PLAN_DEPENDENT_WIDGETS: ReadonlySet<string> = new Set(['usage_projections', 'usage_plan_fit', 'usage_resets']);
/** With plans connected but no window paced, Projections only repeats the Limits bars (82B B3). */
const USAGE_PROJECTION_WIDGETS: ReadonlySet<string> = new Set(['usage_projections']);

export type UsagePagePlansFold = 'noPlans' | 'noProjection' | 'keep' | 'unknown';

export type UsagePageCardRef = Pick<WidgetInstanceV1, 'id' | 'definition' | 'displayName' | 'bindings'>;

export type UsagePagePlacementAbsence = Readonly<{
  card: UsagePageCardRef;
  reason: 'workAwaitingEvidence' | 'ledgerRowsOnPhone' | 'workUnavailable' | 'planPricesMissing' | NonNullable<ReturnType<typeof readUsageWorkUnreachableCause>>;
}>;

export function usagePagePlacementAbsenceReason(reason: UsagePagePlacementAbsence['reason']): string | null {
  if (reason === 'workAwaitingEvidence' || reason === 'ledgerRowsOnPhone') return null;
  if (typeof reason !== 'string') return usageWorkCauseLabel(reason);
  return reason === 'planPricesMissing' ? t('usage.board.plans.planNoPriceShort') : usageWorkPageEmptyLine(false);
}

const placementProjections = new WeakMap<UsageQueryResultSlice['requestedQuery'], Readonly<{
  nowMs: number;
  inputs: Pick<UsageQueryResultSlice, 'quota' | 'pools' | 'sharedQuota'>;
  quotaSources: UsageQueryResultSlice['sources'];
  projection: ReturnType<typeof projectUsagePlans>;
}>>();

/** Unrelated source progress can replace the result without changing any Plans input. */
function readUsagePlacementPlans(slice: UsageQueryResultSlice, nowMs: number) {
  const prior = placementProjections.get(slice.requestedQuery);
  const quotaSources = retainDeep(prior?.quotaSources, slice.sources.filter(
    source => source.source === 'quota' || source.source.startsWith('quota:'),
  ));
  const { quota, pools, sharedQuota } = slice;
  const samePlans = prior && prior.nowMs === nowMs && prior.inputs.quota === quota
    && prior.inputs.pools === pools && prior.inputs.sharedQuota === sharedQuota && prior.quotaSources === quotaSources;
  if (samePlans) return prior.projection;
  const projection = projectUsagePlans(quota, nowMs, pools, quotaSources, sharedQuota);
  placementProjections.set(slice.requestedQuery, { nowMs, inputs: { quota, pools, sharedQuota }, quotaSources, projection });
  return projection;
}

export function readUsagePlanFitPlacementAbsence(slice: UsageQueryResultSlice, nowMs: number): UsagePagePlacementAbsence['reason'] | null {
  if (slice.planInsights?.recordedWeek.status === 'available' || slice.sources.some(source => source.source === 'quota'
    && (source.status === 'pending' || source.status === 'not_loaded'))) return null;
  const { accounts } = readUsagePlacementPlans(slice, nowMs);
  return !accounts.some(isUsagePlanAccountFirstReading)
    && usagePlanFitHasOnlyPriceDisclosure(accounts.filter(isUsagePlanAccountDrawn), slice.planInsights)
    ? 'planPricesMissing' : null;
}

export function readUsageOutcomesPlacementAbsence(slice: UsageQueryResultSlice | undefined, style: string | undefined): UsagePagePlacementAbsence['reason'] | null {
  if (!slice) return 'workAwaitingEvidence';
  // The binding keeps its read while folded. Only evidence the body can draw earns a slot.
  if (style === 'shipped') {
    const model = projectUsageShippedModel(slice);
    if (model && model.total !== 0) return null;
  } else if (style === 'sessionToMerge') {
    // Without a merged pull request whose first Session is known there is no way to draw, and nothing went wrong.
    if (readUsageWorkOutcomesPresentation(slice).kind === 'ready') return readUsageSessionToMerge(slice) ? null : 'workAwaitingEvidence';
  } else if (readUsageWorkOutcomesPresentation(slice).kind === 'ready') {
    return null;
  }
  const source = slice.sources.find(entry => entry.source === 'work');
  if ((!source?.errorCode && !source?.unreadSessions) || readUsageSourceNeedsNewerServer(slice, 'work')) return 'workAwaitingEvidence';
  return readUsageWorkUnreachableCause(source) ?? 'workUnavailable';
}

/** The Work flow draws the Project ledger's sums. A phone has no room for three columns: the ledger's own rows say them there. */
export function readUsageWorkFlowPlacementAbsence(slice: UsageQueryResultSlice | undefined, phone: boolean): UsagePagePlacementAbsence['reason'] | null {
  if (phone) return 'ledgerRowsOnPhone';
  return slice?.work && slice.accounting?.contributions?.length ? null : 'workAwaitingEvidence';
}

/**
 * What the plans owner's settled facts leave for the plan cards, over every displayed read that asked for quota:
 * `noPlans` when each says no plan is connected (`projectUsagePlans().noPlansConnected`), `noProjection` when plans are
 * connected but no settled read paces any window (`projectionReading.status === 'unavailable'`), `keep` otherwise, and
 * `unknown` while no quota read is displayed or one is still pending. Unknown never skips a card.
 */
export function readUsagePagePlansFold(slices: readonly UsageQueryResultSlice[], nowMs: number): UsagePagePlansFold {
  const quotaReads = slices.filter((slice) => slice.sources?.some((state) => state.source === 'quota'));
  if (quotaReads.length === 0) return 'unknown';
  const projections = quotaReads.map((slice) => readUsagePlacementPlans(slice, nowMs));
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
export function omitUsagePlanDependentPlacements(items: readonly WidgetLayoutItemV1[], fold: Exclude<UsagePagePlansFold, 'unknown'> = 'noPlans',
  absent: readonly UsagePagePlacementAbsence[] = []): WidgetLayoutItemV1[] {
  const ids = fold === 'noPlans' ? USAGE_PLAN_DEPENDENT_WIDGETS : fold === 'noProjection' ? USAGE_PROJECTION_WIDGETS : undefined;
  const absentIds = new Set(absent.map(entry => entry.card.id));
  const dependent = (item: Extract<WidgetLayoutItemV1, { kind: 'widget' }>) =>
    absentIds.has(item.instance.id) || (item.instance.definition.kind === 'builtin' && ids?.has(item.instance.definition.id) === true);
  return items.flatMap((item): WidgetLayoutItemV1[] => {
    if (item.kind === 'widget') return dependent(item) ? [] : [item];
    const children = item.children.filter((child) => !dependent(child));
    if (children.length === item.children.length) return [item];
    return children.length > 0 ? [{ ...item, children }] : [];
  });
}
