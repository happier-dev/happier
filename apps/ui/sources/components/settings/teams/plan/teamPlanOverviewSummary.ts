import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR, type AccountPlanQuotaV1, type TeamUsageResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { TeamSeatsV1 } from '@happier-dev/protocol/teams';

import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { showsHostedPrices } from '@/sync/domains/purchases/purchaseFlow';
import {
  formatQuotaResetDay,
  metricCopy,
  selectIncludedQuotaMonthMetrics,
  toDisplayUnits,
  type PlanQuotaMetric,
} from '@/components/plans/planQuotaRows';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

/** Past this share of its limit, a pooled meter is named on the Team page (lab `ts2Overview-A`). */
const NEAR_LIMIT = 0.8;

/**
 * The seat price this app may show: only where the Team is bought (hosted checkout, the web), as the one price rule
 * (`showsHostedPrices`) decides. Native apps show read-only seat information without prices.
 */
export function shownTeamSeatPrice(seats: TeamSeatsV1 | null): TeamSeatsV1['monthlyPrice'] {
  return seats && showsHostedPrices() ? seats.monthlyPrice : null;
}

/** The people who hold a seat now. Fewer than the paid seats after someone left. */
export function teamSeatedCount(seats: TeamSeatsV1): number {
  return seats.activeMemberCount - seats.activeGuestCount;
}

/** Format the next bill, or a proposed change to it, when the billing owner supplies a renewal count. */
export function teamNextBill(seats: TeamSeatsV1, locale: string, forecastSeats?: number): string | null {
  const { nextBillSeatCount } = seats;
  if (nextBillSeatCount === undefined) return null;
  const price = shownTeamSeatPrice(seats);
  const count = forecastSeats ?? nextBillSeatCount;
  return price && !seats.billingActions?.cancellationScheduled
    ? formatMinorAmount(price.amountMinor * Math.max(1, count), price.currency, locale) : null;
}

/** The Seats row's value: what the Team pays for, or on Team Free how full its free places are. */
export function teamSeatsOverviewSummary(seats: TeamSeatsV1, locale: string): string {
  if (seats.paidSeats === 0) {
    return t('teams.billing.overviewFree', {
      count: seats.activeMemberCount,
      max: seats.freeSeats,
    });
  }
  return t('teams.billing.overviewSeats', {
    count: seats.paidSeats,
    total: teamNextBill(seats, locale),
  });
}

/**
 * The Usage row's value: the pooled meter nearest its limit once it passes 80% (amber), and when the month's
 * allowances start again. A healthy pool says only the reset day.
 */
export function teamUsageOverviewSummary(
  quota: AccountPlanQuotaV1,
  locale: string,
): Readonly<{ warn: string | null; resets: string }> {
  let hottest: Readonly<{ metric: AccountPlanQuotaV1['meters'][number]['metric']; share: number }> | null = null;
  for (const meter of quota.meters) {
    if (meter.limit === null || meter.limit <= 0) continue;
    const share = meter.used / meter.limit;
    if (share >= NEAR_LIMIT && (hottest === null || share > hottest.share)) hottest = { metric: meter.metric, share };
  }
  return {
    warn: hottest
      ? t('teams.usage.overviewNear', {
          meter: metricCopy(hottest.metric).label,
          percent: `${Math.min(100, Math.round(hottest.share * 100))}%`,
        })
      : null,
    resets: t('teams.usage.overviewResets', { date: formatQuotaResetDay(quota.expiresAt, locale) }),
  };
}

type TeamUsageMember = TeamUsageResponseV1['members'][number];

/** Hours on the Team's own providers this month, most first. They are billed to the Team and use none of its plan. */
export function teamProviderHoursByMember(usage: TeamUsageResponseV1): readonly Readonly<{ accountId: string; hours: number; estimatedCostUsd?: number }>[] {
  return usage.members
    .flatMap(({ accountId, teamProviderStandardHoursThisMonth: hours = 0, teamProviderEstimatedCostUsdThisMonth: estimatedCostUsd }) =>
      hours > 0 ? [{ accountId, hours, ...(estimatedCostUsd === undefined ? {} : { estimatedCostUsd }) }] : [])
    .sort((a, b) => b.hours - a.hours);
}

/** The members the plan counts: somebody who only used the Team's own providers has no row of zeros there. */
export function teamPlanMembers(usage: TeamUsageResponseV1): readonly TeamUsageMember[] {
  return usage.members.filter((member) => member.meters.length > 0 || !member.teamProviderStandardHoursThisMonth);
}

export function teamProviderHoursText(hours: number, locale: string): string {
  return t('cloudComputers.hours', { hours: formatWithCachedNumberFormatter(hours, locale, { maximumFractionDigits: 1 }) });
}

/** What "By member" compares people on: the pooled meters, and the cloud computer hours each member has of their own. */
export type TeamMemberMetric = PlanQuotaMetric | 'sandbox_credits';

export function teamMemberMetricLabel(metric: TeamMemberMetric): string {
  return metric === 'sandbox_credits' ? t('cloudComputers.titlePlural') : metricCopy(metric).label;
}

/** The meters someone used this month: the pooled ones in the pool's order, then cloud computers. */
export function teamUsageMemberMetrics(usage: TeamUsageResponseV1, _locale: string): TeamMemberMetric[] {
  const used = new Set<string>();
  for (const member of usage.members) {
    for (const meter of member.meters) used.add(meter.metric);
  }
  const metrics: TeamMemberMetric[] = [...selectIncludedQuotaMonthMetrics(usage.quota), 'sandbox_credits'];
  return metrics.filter((metric) => used.has(metric));
}

/** One member's use of a meter (held and settled), as the plan counts it: voice in whole minutes, cloud computers in hours. */
function memberUse(member: TeamUsageMember, metric: TeamMemberMetric): number {
  const meter = member.meters.find((entry) => entry.metric === metric);
  const used = meter ? meter.reserved + meter.settled : 0;
  return metric === 'sandbox_credits' ? Math.round(used / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR * 10) / 10 : toDisplayUnits(metric, used);
}

/** That use as it reads: "3,900", "12.5 h". */
export function teamMemberMeterUse(member: TeamUsageMember, metric: TeamMemberMetric, locale: string): string {
  const use = formatWithCachedNumberFormatter(memberUse(member, metric), locale);
  return metric === 'sandbox_credits' ? t('cloudComputers.hours', { hours: use }) : use;
}

/** Member detail › This month: this member's figures from the by-member table, or that they used none of the pool. */
export function teamMemberUsageLine(usage: TeamUsageResponseV1, accountId: string, locale: string): string {
  const member = usage.members.find((entry) => entry.accountId === accountId);
  const parts = member
    ? teamUsageMemberMetrics(usage, locale).flatMap((metric) => {
        return memberUse(member, metric) > 0
          ? [t('teams.billing.memberMeter', { label: teamMemberMetricLabel(metric), value: teamMemberMeterUse(member, metric, locale) })]
          : [];
      })
    : [];
  const ownHours = member?.teamProviderStandardHoursThisMonth ?? 0;
  if (ownHours > 0) parts.push(t('teams.billing.memberMeter', { label: t('teams.usage.providerTitle'), value: teamProviderHoursText(ownHours, locale) }));
  return parts.length > 0 ? parts.join(' · ') : t('teams.billing.memberUsageNone');
}
