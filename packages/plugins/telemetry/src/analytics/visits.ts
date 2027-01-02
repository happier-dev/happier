import type { AnalyticsWindow } from './types.js';

const inactivityMs = 30 * 60_000;

export type AnalyticsVisitMetrics = Readonly<{
    visits: number;
    bounces: number;
    retainedSince?: number;
    buckets: { at: number; visits: number; bounces: number }[];
}>;

export function visitPageviewWindow(input: AnalyticsWindow): AnalyticsWindow {
    return { ...input, since: Math.max(0, input.since - inactivityMs) };
}

/** Dialects supply the ordered pageviews and bucket expression. The visit rules are common. */
export function visitMetricsSql(pageviews: string, since: string, bucket: string) {
    return `
        SELECT ${bucket} AS at, COUNT(*) AS visits,
            SUM(CASE WHEN nextAt IS NULL OR nextAt - sampledAt >= ${inactivityMs} THEN 1 ELSE 0 END) AS bounces
        FROM (${pageviews})
        WHERE sampledAt >= ${since} AND (previousAt IS NULL OR sampledAt - previousAt >= ${inactivityMs})
        GROUP BY at ORDER BY at`;
}

export function projectVisits(buckets: AnalyticsVisitMetrics['buckets']): AnalyticsVisitMetrics {
    const totals = { visits: 0, bounces: 0 };
    for (const bucket of buckets) {
        totals.visits += bucket.visits;
        totals.bounces += bucket.bounces;
    }
    return { ...totals, buckets };
}
