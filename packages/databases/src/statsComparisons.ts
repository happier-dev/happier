import type { HealthCheckResultV1 } from '@happier-dev/plugin-sdk';
import type { DatabaseStatsCounterSampleV1, DatabaseStatsCounterComparisonV1, DatabaseStatsObservationV1, DatabaseStatsReasonV1 } from '@happier-dev/plugin-sdk/database';

/** Retain only the counters and reset evidence of the statements the person selected. */
export function projectDatabaseStatsCounterSampleV1(
    observation: Extract<DatabaseStatsObservationV1, { status: 'available'; group: 'statements' }>,
    statementKeys: readonly string[],
): DatabaseStatsCounterSampleV1 {
    const selected = new Set(statementKeys);
    const { rowResetMarkers } = observation.intervalBasis;
    return {
        engineId: observation.engineId,
        observedAtMs: observation.observedAtMs,
        coverage: observation.coverage,
        intervalBasis: {
            ...observation.intervalBasis,
            ...(rowResetMarkers ? {
                rowResetMarkers: Object.fromEntries(Object.entries(rowResetMarkers).filter(([key]) => selected.has(key))),
            } : {}),
        },
        rows: observation.data.filter(row => selected.has(row.key))
            .map(({ key, calls, totalTimeMs, rows }) => ({ key, calls, totalTimeMs, rows })),
    };
}

/** A reset still shows as counters going down, so an engine without a per-statement reset time stays comparable. */
export function isDatabaseStatsCoverageComparableV1(coverage: DatabaseStatsCounterSampleV1['coverage']): boolean {
    return coverage.status === 'complete' || coverage.reasons.every(reason => reason === 'reset_marker_unavailable');
}

function counterBasisRefusal(previous: DatabaseStatsCounterSampleV1, current: DatabaseStatsCounterSampleV1) {
    const before = previous.intervalBasis;
    const after = current.intervalBasis;
    if (previous.engineId !== current.engineId || before.bindingKey !== after.bindingKey
        || before.databaseIdentity !== after.databaseIdentity || before.selectionKey !== after.selectionKey
        || before.extensionVersion !== after.extensionVersion) return 'comparison_unavailable';
    if (before.statsResetAt !== after.statsResetAt) return 'counter_reset';
    if (before.engineStartedAt !== after.engineStartedAt || before.deallocated !== after.deallocated) return 'comparison_unavailable';
    return undefined;
}

function hasSameRowResetMarker(previous: DatabaseStatsCounterSampleV1, current: DatabaseStatsCounterSampleV1, key: string): boolean {
    return previous.intervalBasis.rowResetMarkers?.[key] === current.intervalBasis.rowResetMarkers?.[key];
}

/** A rejected look can preserve the last reliable sample only on the same counter basis. */
export function canRetainDatabaseStatsCounterSampleV1(previous: DatabaseStatsCounterSampleV1, current: DatabaseStatsCounterSampleV1): boolean {
    return isDatabaseStatsCoverageComparableV1(previous.coverage) && counterBasisRefusal(previous, current) === undefined
        && previous.rows.every(row => hasSameRowResetMarker(previous, current, row.key));
}

/** Compares only displayed keys. Page disappearance is never negative workload. */
export function compareDatabaseStatsCountersV1(previous: DatabaseStatsCounterSampleV1 | undefined, current: DatabaseStatsCounterSampleV1): DatabaseStatsCounterComparisonV1 {
    if (!isDatabaseStatsCoverageComparableV1(current.coverage) || (previous && !isDatabaseStatsCoverageComparableV1(previous.coverage))) {
        const visibilityRestricted = (current.coverage.status === 'partial' && current.coverage.reasons.includes('visibility_restricted'))
            || (previous?.coverage.status === 'partial' && previous.coverage.reasons.includes('visibility_restricted'));
        return { status: 'unavailable', reason: visibilityRestricted ? 'visibility_restricted' : 'partial_observation' };
    }
    if (!previous) return { status: 'unavailable', reason: 'previous_sample_required' };
    if (previous.observedAtMs >= current.observedAtMs) return { status: 'unavailable', reason: 'comparison_unavailable' };
    const basisRefusal = counterBasisRefusal(previous, current);
    if (basisRefusal) return { status: 'unavailable', reason: basisRefusal };
    const prior = new Map(previous.rows.map(row => [row.key, row]));
    const rows: Extract<DatabaseStatsCounterComparisonV1, { status: 'available' }>['rows'][number][] = [];
    for (const row of current.rows) {
        const old = prior.get(row.key);
        if (!old) continue;
        if (!hasSameRowResetMarker(previous, current, row.key)) return { status: 'unavailable', reason: 'comparison_unavailable' };
        prior.delete(row.key);
        const calls = BigInt(row.calls) - BigInt(old.calls);
        const count = BigInt(row.rows) - BigInt(old.rows);
        const totalTimeMs = row.totalTimeMs - old.totalTimeMs;
        if (calls < 0n || count < 0n || totalTimeMs < 0) return { status: 'unavailable', reason: 'counter_reset' };
        rows.push({ key: row.key, calls: calls.toString(), totalTimeMs, rows: count.toString(), meanTimeMs: calls === 0n ? null : totalTimeMs / Number(calls) });
    }
    if (rows.length === 0) return { status: 'unavailable', reason: 'comparison_unavailable' };
    return { status: 'available', fromMs: previous.observedAtMs, toMs: current.observedAtMs, rows, missingKeys: [...prior.keys()] };
}

/** Deployment projections retain their pairwise lifecycle and may report shrink. */
export function compareDatabaseStatsSizeV1(previous: Readonly<{ bytes: string; observedAtMs: number; bindingKey: string }> | undefined,
    current: Readonly<{ bytes: string; observedAtMs: number; bindingKey: string }>):
    Readonly<{ status: 'available'; bytes: string; fromMs: number; toMs: number }> | Readonly<{ status: 'unavailable'; reason: DatabaseStatsReasonV1 }> {
    if (!previous) return { status: 'unavailable', reason: 'previous_sample_required' };
    if (previous.bindingKey !== current.bindingKey || previous.observedAtMs >= current.observedAtMs) return { status: 'unavailable', reason: 'comparison_unavailable' };
    return { status: 'available', bytes: (BigInt(current.bytes) - BigInt(previous.bytes)).toString(), fromMs: previous.observedAtMs, toMs: current.observedAtMs };
}

export type DatabaseMeasuredWindowV1 = NonNullable<HealthCheckResultV1['measurements']>;
export type DatabaseEvidenceWindowComparisonV1 = Readonly<{
    status: 'comparable'; before: number; after: number; change: number; changePercent: number | null;
    changePercentUnavailableReason?: 'zero_baseline';
}> | Readonly<{ status: 'inconclusive'; reasons: readonly string[] }>;

/** P4 owns comparison arithmetic; telemetry supplies its retained, already measured windows. */
export function compareDatabaseEvidenceWindowsV1(previous: DatabaseMeasuredWindowV1,
    current: DatabaseMeasuredWindowV1,
    retainedExposure?: Readonly<{ previousMs: number | undefined; currentMs: number | undefined }>): DatabaseEvidenceWindowComparisonV1 {
    // The metric owner retains complete export intervals inside a person’s
    // window. Boundary-only coverage stays visibly partial; it does not mean
    // that those measured intervals are missing, reset or sampled.
    const usable = (window: DatabaseMeasuredWindowV1) => window.completeness === 'complete'
        || window.completeness === 'partial' && window.reasons.length > 0 && window.reasons.every(reason => reason === 'boundary_gap');
    if (!usable(previous) || !usable(current)
        || previous.value === undefined || current.value === undefined) {
        const reasons = [...new Set([...previous.reasons, ...current.reasons])];
        return { status: 'inconclusive', reasons: reasons.length ? reasons : ['incomplete_measurements'] };
    }
    if (previous.measure !== current.measure || previous.unit !== current.unit || previous.basis !== current.basis) {
        return { status: 'inconclusive', reasons: ['incompatible_measurements'] };
    }
    if ([previous, current].some(window => new Set(window.producers?.flatMap(producer =>
        producer.serviceVersion === undefined ? [] : [producer.serviceVersion])).size > 1)) {
        return { status: 'inconclusive', reasons: ['mixed_versions'] };
    }
    const duration = previous.window.until - previous.window.since;
    if (duration <= 0 || current.window.until - current.window.since !== duration
        || previous.window.until > current.window.since) return { status: 'inconclusive', reasons: ['incompatible_windows'] };
    if (retainedExposure && (retainedExposure.previousMs === undefined || retainedExposure.previousMs <= 0
        || retainedExposure.previousMs !== retainedExposure.currentMs)) {
        return { status: 'inconclusive', reasons: ['incompatible_windows'] };
    }
    const change = current.value - previous.value;
    const comparable = { status: 'comparable' as const, before: previous.value, after: current.value, change };
    return previous.value === 0
        ? { ...comparable, changePercent: null, changePercentUnavailableReason: 'zero_baseline' }
        : { ...comparable, changePercent: change / previous.value * 100 };
}

export const rateComparisonAlpha = 0.05;

// Rational approximation of the standard normal lower-tail quantile (Abramowitz & Stegun 26.2.23).
export function normalUpperQuantile(tail: number): number {
    const t = Math.sqrt(-2 * Math.log(tail));
    return t - (2.515517 + t * (0.802853 + t * 0.010328))
        / (1 + t * (1.432788 + t * (0.189269 + t * 0.001308)));
}

export function planRateComparison(input: {
    baselineRate: number; challengerRate: number; shares: readonly number[]; eligiblePerWeek: number; participation: number;
}) {
    const { baselineRate: p, challengerRate: q, shares, eligiblePerWeek, participation } = input;
    const baselineShare = shares[0]!;
    const critical = normalUpperQuantile(rateComparisonAlpha / (shares.length - 1));
    const power = normalUpperQuantile(0.20);
    const requiredTotal = Math.ceil(Math.max(...shares.slice(1).map(share => {
        const pooled = (p * baselineShare + q * share) / (baselineShare + share);
        const nullDeviation = Math.sqrt(pooled * (1 - pooled) * (1 / baselineShare + 1 / share));
        const alternateDeviation = Math.sqrt(p * (1 - p) / baselineShare + q * (1 - q) / share);
        return ((critical * nullDeviation + power * alternateDeviation) / Math.abs(p - q)) ** 2;
    })));
    return { needed: shares.map(share => Math.ceil(share * requiredTotal)), enrollmentWeeks: requiredTotal / (eligiblePerWeek * participation) };
}

/** Conservative one-sided Newcombe margin when the observed rates are equal.
 * Each Wilson bound is at most z/(2√n) from the observed rate, since p(1-p) ≤ 1/4.
 */
export function rateComparisonHarmMargin(needed: readonly number[]): number {
    const [original, ...challengers] = needed;
    const smallestChallenger = Math.min(...challengers);
    const critical = normalUpperQuantile(rateComparisonAlpha / challengers.length);
    return (critical / 2) * Math.sqrt(1 / original! + 1 / smallestChallenger);
}
