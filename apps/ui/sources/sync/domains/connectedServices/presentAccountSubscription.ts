import type { ProviderAccountSubscriptionV1 } from '@happier-dev/protocol/connect/accountSubscription';
import { isConnectedServiceQuotaObservationFresh } from '@happier-dev/protocol/connect/quotaObservationTime';

const DAY_MS = 24 * 60 * 60 * 1000;

export type AccountSubscriptionPresentation = Readonly<{
    /**
     * `renews` on the period end; `ends` then (not renewing); `none` (no paid plan); `period` (renewal unknown);
     * `active` (subscribed, but the provider exposes no period end, e.g. Claude OAuth).
     */
    state: 'renews' | 'ends' | 'period' | 'active' | 'none';
    /** Whole days until the period ends (0 = today), rounded up; null for `none` and `active`. */
    days: number | null;
    endsAtMs: number | null;
    /** When the producer last checked (the later of its read and its last failed refresh). */
    checkedAtMs: number;
    /** Older than the producer says the fact stays fresh ("may be out of date"). */
    stale: boolean;
}>;

/**
 * A provider subscription as people read it (lab `csvc` C1, D1, U1): "Renews in 17 days", "Not renewing ·
 * ends in 5 days", with the checked-at time and staleness from the producer's own freshness window. It
 * claims nothing the producer did not say: `unavailable` is `null` (never inferred as "none"), and a subscribed
 * plan without a period end is only `active` (no renewal or end date is inferred).
 */
export function presentAccountSubscription(
    subscription: ProviderAccountSubscriptionV1 | null | undefined,
    nowMs: number,
): AccountSubscriptionPresentation | null {
    if (!subscription || subscription.status === 'unavailable') return null;
    const checkedAtMs = Math.max(subscription.observedAtMs, subscription.lastRefreshError?.observedAtMs ?? 0);
    const stale = !isConnectedServiceQuotaObservationFresh({
        observedAtMs: subscription.observedAtMs, maxAgeMs: subscription.staleAfterMs, nowMs,
    });
    if (subscription.status === 'none') return { state: 'none', days: null, endsAtMs: null, checkedAtMs, stale };
    const endsAtMs = subscription.currentPeriodEndAtMs;
    if (typeof endsAtMs !== 'number') return { state: 'active', days: null, endsAtMs: null, checkedAtMs, stale };
    const days = Math.max(0, Math.ceil((endsAtMs - nowMs) / DAY_MS));
    const state = subscription.renewal === 'on' ? 'renews' : subscription.renewal === 'off' ? 'ends' : 'period';
    return { state, days, endsAtMs, checkedAtMs, stale };
}
