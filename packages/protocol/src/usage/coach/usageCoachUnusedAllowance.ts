import { deriveQuotaUtilizationPct, isConnectedServiceQuotaMeterPercentRankable,
    pickConnectedServiceQuotaHeadlineWindow } from '../../connect/connectedServiceComparableQuota.js';
import type { ConnectedServiceQuotaGetResultV1 } from '../../connect/providerAccountUsageHistorySchemasV1.js';
import type { UsageCoachFinding } from './coachFinding.js';

/** What the plan with the most room would leave at its next reset, read from the pace the quota owner already derived. */
export type UsageCoachUnusedAllowance = Readonly<{
    observedAtMs: number;
    /** 0 when every plan with a known pace is on course to be used up. */
    unusedFraction: number;
}> & NonNullable<UsageCoachFinding['allowance']>;

/** Undefined when no plan has both a known reset and a pace. */
export function projectUsageCoachUnusedAllowance(quota: readonly ConnectedServiceQuotaGetResultV1[] | undefined): UsageCoachUnusedAllowance | undefined {
    let most: UsageCoachUnusedAllowance | undefined;
    for (const { source: { ref }, current, pace } of quota ?? []) {
        const headline = pickConnectedServiceQuotaHeadlineWindow((current?.meters ?? []).map(meter => {
            const usedPct = deriveQuotaUtilizationPct(meter);
            return { meterId: meter.meterId, comparable: isConnectedServiceQuotaMeterPercentRankable(meter),
                remainingFraction: usedPct === null ? null : 1 - usedPct / 100, windowDurationMs: meter.windowDurationMs ?? null };
        }));
        const value = pace.find(row => row.meterId === headline?.meterId)?.value;
        if (!current || value?.status !== 'available') continue;
        const unusedFraction = Math.max(0, 1 - value.projectedResetUtilizationFraction);
        if (most && (unusedFraction < most.unusedFraction
            || unusedFraction === most.unusedFraction && value.window.resetAtMs >= most.resetAtMs)) continue;
        most = { account: ref, meterId: value.window.meterId, resetAtMs: value.window.resetAtMs,
            qualification: value.qualification, observedAtMs: current.observedAtMs, unusedFraction };
    }
    return most;
}
