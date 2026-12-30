import type { GoalRateQuery } from './types.js';

/** The half-open range covers first pageviews with fully observable follow-up. */
export function goalRateCohort(input: GoalRateQuery, retainedSince: number | undefined) {
    const since = Math.max(input.since, retainedSince ?? 0);
    const observedUntil = Math.min(input.until, input.readAt);
    const until = observedUntil - input.withinMs;
    return since < until ? { range: { since, until }, observedUntil } : null;
}
