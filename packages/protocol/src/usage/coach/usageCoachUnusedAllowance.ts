import { deriveQuotaUtilizationPct, isConnectedServiceQuotaMeterPercentRankable,
    pickConnectedServiceQuotaHeadlineWindow } from '../../connect/connectedServiceComparableQuota.js';
import { deriveProviderAccountUsagePace } from '../../connect/deriveProviderAccountUsagePace.js';
import type { ConnectedServiceQuotaGetResultV1 } from '../../connect/providerAccountUsageHistorySchemasV1.js';
import type { UsageCoachFinding } from './coachFinding.js';

/** What the plan with the most room would leave at its next reset, read from the pace the quota owner already derived. */
export type UsageCoachUnusedAllowance = Readonly<{
    observedAtMs: number;
    /** 0 when every plan with a known pace is on course to be used up. */
    unusedFraction: number;
}> & NonNullable<UsageCoachFinding['allowance']>;

/**
 * Ranks readings observed since the period began that have both a known reset and a pace. Until the next reading
 * arrives, its own pace still speaks for the same window, and the finding names the reading's time.
 */
export function projectUsageCoachUnusedAllowance(quota: readonly ConnectedServiceQuotaGetResultV1[] | undefined,
    asOfMs: number | null, periodStartMs: number): UsageCoachUnusedAllowance | undefined {
    let most: UsageCoachUnusedAllowance | undefined;
    for (const { source: { ref }, current, pace, history } of quota ?? []) {
        if (!current || current.observedAtMs < periodStartMs) continue;
        const headline = pickConnectedServiceQuotaHeadlineWindow(current.meters.map(meter => {
            const usedPct = deriveQuotaUtilizationPct(meter);
            return { meterId: meter.meterId, comparable: isConnectedServiceQuotaMeterPercentRankable(meter),
                remainingFraction: usedPct === null ? null : 1 - usedPct / 100, windowDurationMs: meter.windowDurationMs ?? null };
        }));
        if (!headline) continue;
        const shown = pace.find(row => row.meterId === headline.meterId)?.value;
        const value = shown?.status === 'unavailable' && shown.reason === 'stale'
            ? deriveProviderAccountUsagePace({ snapshot: current, meterId: headline.meterId, nowMs: current.observedAtMs,
                history: history?.entries.map(entry => entry.snapshot) }) : shown;
        if (value?.status !== 'available' || asOfMs !== null && value.window.resetAtMs <= asOfMs) continue;
        const unusedFraction = Math.max(0, 1 - value.projectedResetUtilizationFraction);
        if (most && (unusedFraction < most.unusedFraction
            || unusedFraction === most.unusedFraction && value.window.resetAtMs >= most.resetAtMs)) continue;
        most = { account: ref, meterId: value.window.meterId, resetAtMs: value.window.resetAtMs,
            qualification: value.qualification, observedAtMs: current.observedAtMs, unusedFraction };
    }
    return most;
}
