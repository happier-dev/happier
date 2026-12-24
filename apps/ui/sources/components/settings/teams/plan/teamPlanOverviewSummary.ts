import type { AccountPlanQuotaV1, TeamUsageResponseV1 } from '@happier-dev/protocol/plans/accountPlanV1';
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
import { t, type SupportedLanguage } from '@/text';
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

/** The people who hold a seat now: what the next bill counts. Fewer than the paid seats after someone left. */
export function teamSeatedCount(seats: TeamSeatsV1): number {
  return seats.activeMemberCount - seats.activeGuestCount;
}

/** The next monthly bill for this many seated people, at least one seat; nothing when the plan ends instead. */
export function teamNextBill(seats: TeamSeatsV1, seated: number, locale: string): string | null {
  const price = shownTeamSeatPrice(seats);
  return price && !seats.billingActions?.cancellationScheduled
    ? formatMinorAmount(price.amountMinor * Math.max(1, seated), price.currency, locale) : null;
}

/** The Seats row's value: what the Team pays for, or on Team Free how full its free places are. */
export function teamSeatsOverviewSummary(seats: TeamSeatsV1, locale: string): string {
  if (seats.paidSeats === 0) {
    return t('teams.billing.overviewFree', {
      count: Math.min(seats.activeMemberCount, seats.freeSeats),
      max: seats.freeSeats,
    });
  }
  return t('teams.billing.overviewSeats', {
    count: seats.paidSeats,
    total: teamNextBill(seats, teamSeatedCount(seats), locale),
  });
}

/**
 * The Usage row's value: the pooled meter nearest its limit once it passes 80% (amber), and when the month's
 * allowances start again. A healthy pool says only the reset day.
 */
export function teamUsageOverviewSummary(
  quota: AccountPlanQuotaV1,
  locale: SupportedLanguage,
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

/** The pooled meters someone used this month, in the pool's order: what "By member" compares people on. */
export function teamUsageMemberMetrics(usage: TeamUsageResponseV1, _locale: string): PlanQuotaMetric[] {
  const used = new Set<string>();
  for (const member of usage.members) {
    for (const meter of member.meters) used.add(meter.metric);
  }
  return selectIncludedQuotaMonthMetrics(usage.quota).filter((metric) => used.has(metric));
}

/** One member's use of a pooled meter (held and settled), as the plan counts it: voice in whole minutes. */
export function teamMemberMeterUse(member: TeamUsageMember, metric: PlanQuotaMetric): number {
  const meter = member.meters.find((entry) => entry.metric === metric);
  return meter ? toDisplayUnits(metric, meter.reserved + meter.settled) : 0;
}

/** Member detail › This month: this member's figures from the by-member table, or that they used none of the pool. */
export function teamMemberUsageLine(usage: TeamUsageResponseV1, accountId: string, locale: string): string {
  const member = usage.members.find((entry) => entry.accountId === accountId);
  const parts = member
    ? teamUsageMemberMetrics(usage, locale).flatMap((metric) => {
        const value = teamMemberMeterUse(member, metric);
        return value > 0
          ? [t('teams.billing.memberMeter', { label: metricCopy(metric).label, value: formatWithCachedNumberFormatter(value, locale) })]
          : [];
      })
    : [];
  return parts.length > 0 ? parts.join(' · ') : t('teams.billing.memberUsageNone');
}
