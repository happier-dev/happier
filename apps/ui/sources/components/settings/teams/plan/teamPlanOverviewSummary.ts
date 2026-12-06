import type { AccountPlanQuotaV1 } from '@happier-dev/protocol/plans/accountPlanV1';
import type { TeamSeatsV1 } from '@happier-dev/protocol/teams';

import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';
import { supportsHostedCheckout } from '@/sync/domains/purchases/purchaseFlow';
import { formatQuotaResetDay, metricCopy } from '@/components/plans/planQuotaRows';
import { t, type SupportedLanguage } from '@/text';

/** Past this share of its limit, a pooled meter is named on the Team page (lab `ts2Overview-A`). */
const NEAR_LIMIT = 0.8;

/**
 * The seat price this app may show: only where the Team is bought (hosted checkout, the web). Native apps show seats
 * and decisions without prices, like the rest of the plan surfaces.
 */
export function shownTeamSeatPrice(seats: TeamSeatsV1 | null): TeamSeatsV1['monthlyPrice'] {
  return seats && supportsHostedCheckout() ? seats.monthlyPrice : null;
}

/** The Seats row's value: what the Team pays for, or on Team Free how full its free places are. */
export function teamSeatsOverviewSummary(seats: TeamSeatsV1, locale: string): string {
  if (seats.paidSeats === 0) {
    return t('teams.billing.overviewFree', {
      count: Math.min(seats.members.length, seats.freeSeats),
      max: seats.freeSeats,
    });
  }
  const price = shownTeamSeatPrice(seats);
  return t('teams.billing.overviewSeats', {
    count: seats.paidSeats,
    total: price ? formatMinorAmount(price.amountMinor * seats.paidSeats, price.currency, locale) : null,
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
