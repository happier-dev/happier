import { PLUGIN_ACCOUNT_STORAGE_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import type { HealthResultProjection } from './healthResultProjection.js';

const UTF8_ENCODER = new TextEncoder();

/** Recent samples share the existing checkpoint's actual byte capacity. Latest
 * results, uptime, transition custody and failure state are never truncated. */
export function fitHealthResultCheckpoint<T extends { current?: HealthResultProjection }>(checkpoint: T): T {
    const limit = PLUGIN_ACCOUNT_STORAGE_LIMITS_V1.maximumValueEncodedBytes;
    const bytes = (value: T) => UTF8_ENCODER.encode(JSON.stringify(value)).byteLength;
    if (!checkpoint.current) return checkpoint;
    const initialBytes = bytes(checkpoint);
    if (initialBytes <= limit) return checkpoint;
    const current = checkpoint.current;
    const ordered: Array<{ checkIndex: number; result: NonNullable<HealthResultProjection['checks'][number]['recentResults']>[number] }> = [];
    let isSorted = true;
    let prevObservedAt = -Infinity;
    for (let checkIndex = 0; checkIndex < current.checks.length; checkIndex++) {
        const recent = current.checks[checkIndex]!.recentResults;
        if (!recent) continue;
        for (const result of recent) {
            if (result.observedAt < prevObservedAt) isSorted = false;
            prevObservedAt = result.observedAt;
            ordered.push({ checkIndex, result });
        }
    }
    if (!isSorted) ordered.sort((left, right) => left.result.observedAt - right.result.observedAt);
    const trim = (removed: number): T => {
        const omitted = new Map<number, number>();
        const samples = new Map<number, NonNullable<HealthResultProjection['checks'][number]['recentResults']>[number][]>();
        for (let index = 0; index < ordered.length; index++) {
            const { checkIndex, result } = ordered[index]!;
            if (index < removed) omitted.set(checkIndex, result.observedAt);
            else {
                const values = samples.get(checkIndex) ?? [];
                values.push(result); samples.set(checkIndex, values);
            }
        }
        return { ...checkpoint, current: { ...current, checks: current.checks.map((check, index) => {
            const through = omitted.get(index);
            return through === undefined ? check : { ...check, recentResults: samples.get(index) ?? [],
                recentResultsCoverage: 'partial' as const,
                recentResultsOmittedThrough: Math.max(check.recentResultsOmittedThrough ?? 0, through) };
        }) } };
    };
    if (ordered.length === 0) return trim(0);
    // Front-deficit byte estimation: steady-state 1-sample overflow resolves in 2
    // JSON.stringify passes (initial + trim(1)); larger overflows probe the estimated
    // front cut before falling back to binary search for bit-for-bit identical output.
    let low = 1;
    let high = ordered.length;
    let fitted: T | undefined;
    let fittedRemoved = -1;
    const deficit = initialBytes - limit;
    const estimated = Math.max(1, Math.min(ordered.length, Math.ceil((deficit * ordered.length) / initialBytes)));
    const estimatedTrimmed = trim(estimated);
    if (bytes(estimatedTrimmed) <= limit) {
        if (estimated === 1) return estimatedTrimmed;
        const previousTrimmed = trim(estimated - 1);
        if (bytes(previousTrimmed) > limit) return estimatedTrimmed;
        high = estimated - 1;
        fitted = previousTrimmed;
        fittedRemoved = estimated - 1;
    } else {
        if (estimated === ordered.length) return estimatedTrimmed;
        low = estimated + 1;
    }
    while (low < high) {
        const middle = Math.floor((low + high) / 2);
        const candidate = trim(middle);
        if (bytes(candidate) <= limit) {
            high = middle;
            fitted = candidate;
            fittedRemoved = middle;
        } else {
            low = middle + 1;
        }
    }
    // If metadata alone exceeds storage's existing bound, its owner reports the
    // original refusal. This projection does not discard authoritative custody.
    return fittedRemoved === low && fitted !== undefined ? fitted : trim(low);
}
