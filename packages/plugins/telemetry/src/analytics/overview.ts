import { TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';

import { pageview } from './attribution.js';
import type { AnalyticsStore, AnalyticsWindow, OverviewBreakdownKind } from './types.js';

type Overview = ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.overview.result.parse>;

const OVERVIEW_BREAKDOWN_KINDS: readonly OverviewBreakdownKind[] = ['device', 'service', 'path', 'referrer', 'event', 'browser'];

/** The Home and collector use the same projection after the caller has admitted the Environment. */
export async function readAnalyticsOverview(
    store: Pick<
        AnalyticsStore,
        'queryTrend' | 'queryBreakdown' | 'queryVisits' | 'queryOverviewTrends' | 'queryOverviewBreakdowns' | 'queryOverviewVisits'
    >,
    { bucketMs, limit, includeVisitMetrics, ...window }: AnalyticsWindow & {
        bucketMs: number; limit: number; includeVisitMetrics?: true;
    },
): Promise<Overview> {
    const { since, until } = window;
    const previousSince = since - (until - since);
    const previousWindow = { ...window, since: previousSince, until: since };
    const breakdown = (kind: OverviewBreakdownKind) =>
        store.queryBreakdown({ ...window, limit, dimension: { kind } });
    // The initial cards can fail independently of the primary overview.
    const card = (kind: 'path' | 'referrer' | 'event' | 'browser') => breakdown(kind).catch(() => null);

    const trendsPromise = store.queryOverviewTrends
        ? store.queryOverviewTrends({ ...window, previousSince, bucketMs })
        : Promise.all([
            store.queryTrend({ ...window, bucketMs }),
            store.queryTrend({ ...previousWindow, bucketMs }),
            store.queryTrend({ ...window, event: pageview, bucketMs }),
            store.queryTrend({ ...previousWindow, event: pageview, bucketMs }),
        ]).then(([trend, previous, pageviews, previousPageviews]) => ({ trend, previous, pageviews, previousPageviews }));

    const breakdownsPromise = store.queryOverviewBreakdowns
        ? store.queryOverviewBreakdowns({ ...window, limit, kinds: OVERVIEW_BREAKDOWN_KINDS })
            .then(batched => {
                if (batched.device && batched.service) {
                    return {
                        device: batched.device,
                        service: batched.service,
                        path: batched.path ?? null,
                        referrer: batched.referrer ?? null,
                        event: batched.event ?? null,
                        browser: batched.browser ?? null,
                    };
                }
                return null;
            })
            .catch(() => null)
            .then(async batched => {
                if (batched) return batched;
                const [device, service, path, referrer, event, browser] = await Promise.all([
                    breakdown('device'), breakdown('service'), card('path'), card('referrer'), card('event'), card('browser'),
                ]);
                return { device, service, path, referrer, event, browser };
            })
        : Promise.all([
            breakdown('device'), breakdown('service'), card('path'), card('referrer'), card('event'), card('browser'),
        ]).then(([device, service, path, referrer, event, browser]) => ({ device, service, path, referrer, event, browser }));

    const visitsPromise = includeVisitMetrics
        ? (store.queryOverviewVisits
            ? store.queryOverviewVisits({ ...window, previousSince, bucketMs })
            : Promise.all([store.queryVisits({ ...window, bucketMs }), store.queryVisits({ ...previousWindow, bucketMs })])
                .then(([current, previous]) => ({ current, previous })))
        : Promise.resolve(undefined);

    const [trends, breakdowns, visitMetrics] = await Promise.all([trendsPromise, breakdownsPromise, visitsPromise]);
    return {
        trend: trends.trend,
        previous: trends.previous,
        pageviews: trends.pageviews,
        previousPageviews: trends.previousPageviews,
        breakdowns,
        ...(visitMetrics ? { visitMetrics } : {}),
    };
}
