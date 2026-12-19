import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';

import { pageview } from './attribution.js';
import type { AnalyticsStore, AnalyticsWindow } from './types.js';

type Overview = ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.result.parse>;

/** The Home and collector use the same projection after the caller has admitted the Environment. */
export async function readAnalyticsOverview(
    store: Pick<AnalyticsStore, 'queryTrend' | 'queryBreakdown' | 'queryVisits'>,
    { bucketMs, limit, includeVisitMetrics, ...window }: AnalyticsWindow & {
        bucketMs: number; limit: number; includeVisitMetrics?: true;
    },
): Promise<Overview> {
    const { since, until } = window;
    const previousWindow = { ...window, since: since - (until - since), until: since };
    const breakdown = (kind: 'device' | 'service' | 'path' | 'referrer' | 'event' | 'browser') =>
        store.queryBreakdown({ ...window, limit, dimension: { kind } });
    // The initial cards can fail independently of the primary overview.
    const card = (kind: 'path' | 'referrer' | 'event' | 'browser') => breakdown(kind).catch(() => null);
    const [trend, previous, pageviews, previousPageviews, device, service, path, referrer, event, browser, visitMetrics] = await Promise.all([
        store.queryTrend({ ...window, bucketMs }),
        store.queryTrend({ ...previousWindow, bucketMs }),
        store.queryTrend({ ...window, event: pageview, bucketMs }),
        store.queryTrend({ ...previousWindow, event: pageview, bucketMs }),
        breakdown('device'), breakdown('service'), card('path'), card('referrer'), card('event'), card('browser'),
        includeVisitMetrics
            ? Promise.all([store.queryVisits({ ...window, bucketMs }), store.queryVisits({ ...previousWindow, bucketMs })])
            : undefined,
    ]);
    return {
        trend, previous, pageviews, previousPageviews, breakdowns: { device, service, path, referrer, event, browser },
        ...(visitMetrics ? { visitMetrics: { current: visitMetrics[0], previous: visitMetrics[1] } } : {}),
    };
}
