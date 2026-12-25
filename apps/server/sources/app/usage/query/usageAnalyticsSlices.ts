import type { UsageQueryTiming } from './usageQueryTiming';

// Reload 112's measured 22ms p95 at 20ms timer resolution sets the
// serving slice for committed projection work outside the transaction.
export const usageQuerySliceMs = 20;

/** Steps that ask when to hand back. Each turn has a slice of its own, so the work of other requests is never its budget. */
export function* inUsageAnalyticsSlices<T>(prepare: (shouldYield: () => boolean) => Generator<void, T, void>,
    timing?: UsageQueryTiming, phase: Parameters<UsageQueryTiming['measure']>[0] = 'fold'): Generator<void, T, void> {
    let startedAt = 0;
    const steps = prepare(() => performance.now() - startedAt >= usageQuerySliceMs);
    const advance = () => {
        startedAt = performance.now();
        return timing ? timing.measure(phase, () => steps.next()) : steps.next();
    };
    let next = advance();
    while (!next.done) {
        yield;
        next = advance();
    }
    return next.value;
}
