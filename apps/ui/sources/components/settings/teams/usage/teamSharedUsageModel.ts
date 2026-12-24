import type { TeamSharedUsageMemberV1, TeamSharedUsageV1, TeamUsageSharingV1 } from '@happier-dev/protocol/teams/teamUsageSharingV1';
import { addUsageMeasurements, mergeUsageSelectedCosts } from '@happier-dev/protocol/usage/usageAggregation';
import { readUsageCoverageTotalBound } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { resolveUsageBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import { projectUsageCostBucket, projectUsageSelectedCostBucket, selectUsageCostBucket } from '@happier-dev/protocol/usage/usageCostFacts';
import type { HappierSeries } from '@happier-dev/plugin-ui/presentation';

import { fillUsageTrendCalendar, type UsageCalendarTrendPoint } from '@/components/settings/usage/usageSeriesPresentation';
import { rankUsageTimelineSeries, USAGE_MODEL_MIX_OTHER_KEY } from '@/sync/api/account/usageAnalytics';
import { resolveUsageMeasuredTokens } from '@/sync/api/account/usageMeasuredTokens';
import { formatUsageCalendarDate, formatUsageWeeklyBucketLabel, type UsageCalendarRange } from '@/sync/domains/usage/usageCalendarPresentation';
import { t } from '@/text';
import { formatTokenCount, formatUsageCost } from '@/utils/format/usageNumbers';

export type TeamSharedUsageMetric = 'tokens' | 'cost';

/** One amount over one or more members' answers; `null` is unknown, never 0. */
export type TeamSharedUsageFigure = Readonly<{
  value: number | null;
  /** `at_least`: something is missing, so the real amount is higher. `partial`: it may be off either way. */
  bound: 'exact' | 'at_least' | 'partial';
  /** Which kind of money a cost is. */
  costKind: string | null;
  currency: string;
}>;

export const UNKNOWN_VALUE = '—';

/** Nothing recorded and nothing witnessed: the period is unknown, not empty. */
const isUnwitnessed = (usage: TeamSharedUsageV1) => usage.totals.eventCount === 0 && usage.coverage.status === 'unknown';

/** Adds up what these members share. The cost kinds, currencies and "at least" follow each member's own usage page. */
export function readTeamSharedUsageFigure(usages: readonly TeamSharedUsageV1[], metric: TeamSharedUsageMetric): TeamSharedUsageFigure {
  const witnessed = usages.filter((usage) => !isUnwitnessed(usage));
  const recorded = witnessed.filter((usage) => usage.totals.eventCount > 0);
  const bounds = witnessed.map((usage) => readUsageCoverageTotalBound(usage.coverage, metric));
  let missing = witnessed.length < usages.length || bounds.includes('at_least');
  let value: number | null = witnessed.length === 0 ? null : 0;
  let costKind: string | null = null;
  let currency = 'USD';
  if (recorded.length > 0 && metric === 'tokens') {
    const amounts = recorded.map((usage) => resolveUsageMeasuredTokens(usage.totals.tokens));
    const known = amounts.flatMap((amount) => amount.total === null ? [] : [amount.total]);
    value = known.length === 0 ? null : known.reduce((sum, amount) => sum + amount, 0);
    missing ||= known.length < amounts.length || amounts.some((amount) => amount.fromParts);
  } else if (recorded.length > 0) {
    const selected = recorded.map((usage) => selectUsageCostBucket(usage.totals.cost, 'auto'))
      .reduce((left, right) => mergeUsageSelectedCosts(left, right, 'auto'));
    const cost = projectUsageSelectedCostBucket(selected);
    value = cost.amountUsd;
    costKind = cost.basis?.kind ?? null;
    currency = cost.basis?.currency ?? currency;
    missing ||= cost.partial || cost.unavailableReason !== null;
  }
  return { value, costKind, currency,
    bound: bounds.includes('partial') ? 'partial' : missing ? 'at_least' : 'exact' };
}

export function formatTeamSharedUsageAmount(value: number | null, metric: TeamSharedUsageMetric, currency: string): string {
  return value === null ? UNKNOWN_VALUE : metric === 'cost' ? formatUsageCost(value, currency) : formatTokenCount(value);
}

/** What a member shares, in words. */
export function teamUsageSharingLabel(sharing: TeamUsageSharingV1): string {
  if (sharing.level === 'none') return t('teams.usage.shared.notShared');
  return sharing.includeOutside ? t('teams.usage.shared.totalsWithOutside') : t('teams.usage.shared.totals');
}

type SharingMember = TeamSharedUsageMemberV1 & Readonly<{ usage: TeamSharedUsageV1 }>;
export const isSharingMember = (member: TeamSharedUsageMemberV1): member is SharingMember => member.usage !== null;

/** Who shares comes first, the largest amount leading; then the people who don't, in the Home's order. */
export function orderTeamSharedUsageMembers(members: readonly TeamSharedUsageMemberV1[], metric: TeamSharedUsageMetric): readonly TeamSharedUsageMemberV1[] {
  const amounts = new Map(members.filter(isSharingMember).map((member) => [member.accountId, readTeamSharedUsageFigure([member.usage], metric).value ?? -1]));
  return [...members].sort((left, right) => (amounts.get(right.accountId) ?? -2) - (amounts.get(left.accountId) ?? -2));
}

/** One stacked series per sharing member over the period's days or weeks; the smallest fold into "Other", as in every Usage chart. */
export function teamSharedUsageSeries(input: Readonly<{
  members: readonly TeamSharedUsageMemberV1[];
  range: UsageCalendarRange;
  metric: TeamSharedUsageMetric;
  name: (accountId: string) => string;
  color: (index: number) => string;
  otherColor: string;
}>): readonly HappierSeries[] {
  const { range, metric } = input;
  const rows = input.members.filter(isSharingMember).map(({ accountId, usage }) => {
    // The Home answers days; a long period draws them as weeks, as every Usage chart does.
    const buckets = new Map<number, UsageCalendarTrendPoint>();
    for (const day of usage.days) {
      const { bucketStartMs } = resolveUsageBucketBounds(range.granularity, day.bucketStartMs, range.timeZoneOffsetMinutes);
      const earlier = buckets.get(bucketStartMs);
      buckets.set(bucketStartMs, {
        timestamp: bucketStartMs / 1000,
        tokens: addUsageMeasurements(earlier?.tokens ?? null, day.eventCount === 0 ? 0 : resolveUsageMeasuredTokens(day.tokens).total),
        cost: addUsageMeasurements(earlier?.cost ?? null, day.eventCount === 0 ? 0 : projectUsageCostBucket(day.cost, 'auto').amountUsd),
        reportCount: (earlier?.reportCount ?? 0) + day.eventCount,
      });
    }
    const points = fillUsageTrendCalendar([...buckets.values()], range, usage.coverage).map((point) => ({ startMs: point.timestamp * 1000, value: point[metric] }));
    return { key: accountId, points, total: readTeamSharedUsageFigure([usage], metric).value };
  });
  const ranked = rankUsageTimelineSeries(rows);
  // One person alone is named, not "Other".
  const leaders = ranked.other.length === 1 ? [...ranked.leaders, ...ranked.other] : ranked.leaders;
  const folded = ranked.other.length === 1 ? [] : ranked.other;
  const label = (startMs: number) => range.granularity === 'week' ? formatUsageWeeklyBucketLabel(startMs, range)
    : formatUsageCalendarDate(startMs, range.timeZoneOffsetMinutes, { month: 'short', day: 'numeric' });
  const draw = (points: (typeof rows)[number]['points']) => points.map((point) => ({
    id: String(point.startMs), x: label(point.startMs), label: label(point.startMs), y: point.value,
  }));
  return [
    ...leaders.map((row, index): HappierSeries => ({ id: row.key, label: input.name(row.key), color: input.color(index), points: draw(row.points) })),
    ...(folded.length === 0 ? [] : [{
      id: USAGE_MODEL_MIX_OTHER_KEY, label: t('usage.modelMix.other'), color: input.otherColor,
      foldedMembers: folded.map((row) => ({ id: row.key, label: input.name(row.key),
        valueByBucket: new Map(row.points.map((point): [string, number | null] => [String(point.startMs), point.value])) })),
      points: draw(folded[0]!.points.map((point, index) => ({ startMs: point.startMs,
        value: folded.reduce<number | null>((sum, row) => addUsageMeasurements(sum, row.points[index]?.value ?? null), null) }))),
    } satisfies HappierSeries]),
  ];
}

export type TeamSharedUsageAgentPart = Readonly<{ agentId: string; label?: string; value: number }>;

/** Each Agent's part of what a member shares, largest first, and the Agents that were used for an amount nobody knows. */
export function teamSharedUsageAgentMix(usage: TeamSharedUsageV1, metric: TeamSharedUsageMetric): Readonly<{
  parts: readonly TeamSharedUsageAgentPart[];
  unknown: readonly Omit<TeamSharedUsageAgentPart, 'value'>[];
}> {
  const agents = usage.agents.map((agent) => ({ agentId: agent.key, ...(agent.label ? { label: agent.label } : {}),
    value: metric === 'tokens' ? resolveUsageMeasuredTokens(agent.tokens).total : projectUsageCostBucket(agent.cost, 'auto').amountUsd }));
  return {
    parts: agents.flatMap((agent) => agent.value !== null && agent.value > 0 ? [{ ...agent, value: agent.value }] : [])
      .sort((left, right) => right.value - left.value),
    unknown: agents.filter((agent) => agent.value === null),
  };
}
