import { deriveQuotaUtilizationPct, isConnectedServiceQuotaMeterPercentRankable,
    pickConnectedServiceQuotaHeadlineWindow } from '../../connect/connectedServiceComparableQuota.js';
import { deriveProviderAccountUsagePace, type ProviderAccountUsagePaceReading } from '../../connect/deriveProviderAccountUsagePace.js';
import type { ConnectedServiceQuotaGetResultV1 } from '../../connect/providerAccountUsageHistorySchemasV1.js';
import type { UsageCoachFinding } from './coachFinding.js';

/** What the plan with the most room would leave at its next reset, read from the pace the quota owner already derived. */
export type UsageCoachUnusedAllowance = Readonly<{
    observedAtMs: number;
    /** 0 when every plan with a known pace is on course to be used up. */
    unusedFraction: number;
}> & NonNullable<UsageCoachFinding['allowance']>;

/** Use the allowance meter, and keep the last proven pace only until its own reset. */
export function projectUsageAccountUnusedAllowance(
    current: ProviderAccountUsagePaceReading, asOfMs: number | null,
    quota?: Pick<ConnectedServiceQuotaGetResultV1, 'pace' | 'history'>,
): Omit<UsageCoachUnusedAllowance, 'account'> | undefined {
    const headline = pickConnectedServiceQuotaHeadlineWindow(current.meters.map(meter => {
        const usedPct = deriveQuotaUtilizationPct(meter);
        return { meterId: meter.meterId, comparable: isConnectedServiceQuotaMeterPercentRankable(meter),
            remainingFraction: usedPct === null ? null : 1 - usedPct / 100, windowDurationMs: meter.windowDurationMs ?? null };
    }));
    if (!headline) return undefined;
    const shown = quota?.pace.find(row => row.meterId === headline.meterId)?.value;
    const value = !quota || shown?.status === 'unavailable' && shown.reason === 'stale'
        ? deriveProviderAccountUsagePace({ snapshot: current, meterId: headline.meterId, nowMs: current.observedAtMs,
            history: quota?.history?.entries.map(entry => entry.snapshot) }) : shown;
    if (value?.status !== 'available' || asOfMs !== null && value.window.resetAtMs <= asOfMs) return undefined;
    return { meterId: value.window.meterId, resetAtMs: value.window.resetAtMs,
        qualification: value.qualification, observedAtMs: current.observedAtMs,
        unusedFraction: Math.max(0, 1 - value.projectedResetUtilizationFraction) };
}

/**
 * Ranks readings observed since the period began that have both a known reset and a pace. Until the next reading
 * arrives, its own pace still speaks for the same window, and the finding names the reading's time.
 */
export function projectUsageCoachUnusedAllowance(quota: readonly ConnectedServiceQuotaGetResultV1[] | undefined,
    asOfMs: number | null, periodStartMs: number): UsageCoachUnusedAllowance | undefined {
    let most: UsageCoachUnusedAllowance | undefined;
    for (const read of quota ?? []) {
        const { source: { ref }, current } = read;
        if (!current || current.observedAtMs < periodStartMs) continue;
        const value = projectUsageAccountUnusedAllowance(current, asOfMs, read);
        if (!value || most && (value.unusedFraction < most.unusedFraction
            || value.unusedFraction === most.unusedFraction && value.resetAtMs >= most.resetAtMs)) continue;
        most = { account: ref, ...value };
    }
    return most;
}
