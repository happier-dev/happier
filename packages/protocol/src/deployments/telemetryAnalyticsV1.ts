import { z } from '../zodRuntimePolicy.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '../plugins/data/daemonDatabaseLimitsV1.js';
import { DeploymentTelemetryFunnelStepsV1Schema, DeploymentTelemetryFunnelV1Schema, DeploymentTelemetryNamedFunnelV1Schema } from './deploymentTelemetryV1.js';

export { hasUniqueDeploymentTelemetryFunnelIdsV1, resolveDeploymentTelemetryFunnelsV1 } from './deploymentTelemetryV1.js';

const text = z.string().check(z.minLength(1));
const integer = z.number().check(z.int(), z.nonnegative());
const positive = z.number().check(z.int(), z.positive());
const nullableCount = z.nullable(integer);
const scalar = z.union([z.string(), z.number(), z.boolean()]);
const properties = z.record(z.string(), scalar);
const dimensions = ['event', 'path', 'referrer', 'utm_source', 'utm_medium', 'utm_campaign', 'device', 'browser', 'os', 'release', 'service'] as const;
const operator = z.enum(['is', 'is_not']);

const AnalyticsFilterV1Schema = z.union([
    z.strictObject({ kind: z.enum(dimensions), operator, value: z.string() }),
    z.strictObject({ kind: z.literal('property'), key: text, operator, value: scalar }),
]);
const AnalyticsBreakdownDimensionV1Schema = z.union([
    z.strictObject({ kind: z.enum(dimensions) }),
    z.strictObject({ kind: z.enum(['entry', 'exit']) }),
    z.strictObject({ kind: z.literal('property'), key: text, scalarValues: z.optional(z.literal(true)) }),
]);

export const ANALYTICS_INGEST_LIMITS_V1 = Object.freeze({
    batchEvents: 100, eventBytes: 15 * 1024, bodyBytes: 256 * 1024, propertyBytes: 4 * 1024,
    propertyCount: 32, propertyKeyLength: 64, propertyStringLength: 512,
});

const boundedText = (max: number) => z.string().check(z.minLength(1), z.maxLength(max));
const boundedPath = z.string().check(z.maxLength(1024));
const ingestProperties = z.record(z.string().check(z.maxLength(ANALYTICS_INGEST_LIMITS_V1.propertyKeyLength)), z.union([
    z.string().check(z.maxLength(ANALYTICS_INGEST_LIMITS_V1.propertyStringLength)), z.number(), z.boolean(),
])).check(z.refine(value => Object.keys(value).length <= ANALYTICS_INGEST_LIMITS_V1.propertyCount));

const AnalyticsIngestEventV1Schema = z.strictObject({
    id: z.optional(text), at: z.optional(integer), name: boundedText(128),
    path: z.nullish(boundedPath), referrer: z.nullish(boundedPath), actorId: z.nullish(boundedText(128)),
    utm_source: z.nullish(z.string()), utm_medium: z.nullish(z.string()), utm_campaign: z.nullish(z.string()),
    serviceName: z.nullish(boundedText(128)), serviceVersion: z.nullish(boundedText(128)), properties: z.optional(ingestProperties),
});
export const AnalyticsIngestBatchV1Schema = projectZodProtocolSchema(z.strictObject({ events: z.array(AnalyticsIngestEventV1Schema).check(z.maxLength(ANALYTICS_INGEST_LIMITS_V1.batchEvents)) }));
export type AnalyticsEventV1 = ReturnType<typeof AnalyticsIngestBatchV1Schema.parse>['events'][number] & {
    id: string; at: number; device?: string; browser?: string; os?: string;
};

const address = { serverId: text, environmentId: text };
const time = { since: integer, until: integer };
const selection = { ...time, filters: z.optional(z.array(AnalyticsFilterV1Schema)) };
const maximumPageSize = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows - 1;
const page = { limit: positive.check(z.maximum(maximumPageSize)), offset: z.optional(integer) };
const range = <T extends { since: number; until: number }>() => z.refine<T>(value => value.since < value.until);
const webVitalMetrics = ['LCP', 'INP', 'CLS', 'TTFB', 'FCP'] as const;
const webVitalMetric = z.enum(webVitalMetrics);
const webVitalDevices = ['desktop', 'mobile', 'tablet'] as const;
const webVitalDevice = z.enum(webVitalDevices);
const referralChannels = ['organic_search', 'ai_referrals', 'social_referrals'] as const;
const conversionGoalEvent = boundedText(128).check(z.refine(name => name !== '$pageview'));
const maximumAttributionPosts = (goalEvents: readonly string[]) => Math.floor(
    (PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows - referralChannels.length - 1) / (1 + new Set(goalEvents).size),
);
const webVitalsInput = {
    ...address, ...time, bucketMs: positive, metric: z.optional(webVitalMetric),
    device: z.optional(webVitalDevice),
    /** Window percentiles pool individual samples across paths, deployments and time buckets. */
    groupBy: z.optional(z.enum(['page', 'window'])),
    limit: z.optional(page.limit), offset: page.offset, path: z.optional(boundedPath),
};
const referralAttribution = z.strictObject({
    postKeys: z.optional(z.array(boundedText(128)).check(z.minLength(1))),
    /** A post without a start uses the enclosing query window. */
    postWindows: z.optional(z.array(z.strictObject({ postKey: boundedText(128), since: z.optional(integer) })).check(z.minLength(1))),
    /** Empty reads each post's visits alone. */
    goalEvents: z.array(conversionGoalEvent),
}).check(z.refine(({ postKeys, postWindows, goalEvents }) => {
    const maximum = maximumAttributionPosts(goalEvents);
    if (!postWindows) return maximum >= (postKeys ? new Set(postKeys).size : 1);
    return postKeys === undefined && postWindows.length <= maximum
        && new Set(postWindows.map(window => window.postKey)).size === postWindows.length;
}));
const referralChannelsInput = z.strictObject({ ...address, ...time, attribution: z.optional(referralAttribution) });
export const HostedAnalyticsOverviewInputV1Schema = projectZodProtocolSchema(
    z.strictObject({ ...address, ...selection, bucketMs: positive, limit: page.limit, includeVisitMetrics: z.optional(z.literal(true)) })
        .check(range(), z.refine(({ since, until }) => since - (until - since) >= 0)),
);
const namesInput = z.strictObject({ limit: page.limit, offset: page.offset, ...address, ...time }).check(range());
const propertiesInput = z.strictObject({ ...address, ...time, ...page, event: z.optional(text) }).check(range());
const trendSelection = { filters: selection.filters, bucketMs: positive, event: z.optional(text) };
const trendInput = z.strictObject({ ...address, ...time, ...trendSelection }).check(range());
const trendResourceInput = z.strictObject({
    view: z.literal('analytics-trend'), input: z.strictObject({ ...address, ...trendSelection }), windowMs: positive,
});
const breakdownInput = z.strictObject({ ...address, ...selection, ...page, dimension: AnalyticsBreakdownDimensionV1Schema }).check(range());
const retentionInput = z.strictObject({ ...address, ...selection, dayOffsets: z.optional(z.array(integer)) }).check(range());
const liveInput = z.strictObject(address);
const funnelComparison = { comparisonBucketMs: z.optional(positive) };
const validFunnelComparison = ({ comparisonBucketMs, since, until }: {
    comparisonBucketMs?: number; since: number; until: number;
}) => comparisonBucketMs === undefined || since - (until - since) >= 0;
const funnelReadInput = z.strictObject({ ...address, ...selection, ...funnelComparison, funnelId: z.optional(text) })
    .check(range(), z.refine(validFunnelComparison));
const hostedFunnelReadInput = z.strictObject({
    ...address,
    ...selection,
    ...funnelComparison,
    funnelId: z.optional(text),
    steps: z.optional(DeploymentTelemetryFunnelStepsV1Schema),
    bucketMs: z.optional(positive),
}).check(range(), z.refine(validFunnelComparison), z.refine(value => !(value.steps && value.funnelId)
    && (value.bucketMs === undefined || (value.steps !== undefined && value.comparisonBucketMs === undefined))));
export const HostedAnalyticsFunnelReadInputV1Schema = projectZodProtocolSchema(hostedFunnelReadInput);
const funnelSetInput = z.strictObject({
    ...address,
    expectedRevision: integer,
    funnelId: z.optional(text),
    name: z.optional(text),
    steps: z.optional(DeploymentTelemetryFunnelStepsV1Schema),
    delete: z.optional(z.literal(true)),
    funnels: z.optional(z.array(DeploymentTelemetryNamedFunnelV1Schema).check(z.minLength(1))),
}).check(z.refine(({ funnelId, name, steps, delete: remove, funnels }) => {
    if (funnels) return !funnelId && !name && !steps && !remove;
    if (remove) return !!funnelId && !name && !steps;
    return funnelId ? !!(steps || name) : !!steps && !name;
}, { message: 'Provide steps, a named edit, a funnel to delete, or a full list' }));

const breakdownRow = z.strictObject({ key: z.string(), events: integer, uniqueActors: nullableCount, propertyValue: z.optional(scalar) });
const bucket = z.strictObject({ at: integer, events: integer, uniqueActors: nullableCount });
const trendResult = z.strictObject({ totalEvents: integer, uniqueActors: nullableCount, buckets: z.array(bucket) });
const breakdownResult = z.strictObject({ rows: z.array(breakdownRow), hasMore: z.boolean() });
const visitCounts = { visits: integer, bounces: integer };
export function readTelemetryVisitBounceRateV1(counts?: Readonly<{ visits: number; bounces: number }>): number | null {
    return counts?.visits ? counts.bounces / counts.visits : null;
}

const visitMetrics = z.strictObject({
    ...visitCounts, buckets: z.array(z.strictObject({ at: integer, ...visitCounts })),
});
export const TELEMETRY_ANALYTICS_VISIT_MEASURES_V1 = ['visits', 'bounceRate'] as const;
export const TelemetryAnalyticsVisitMetricsV1Schema = projectZodProtocolSchema(visitMetrics);
export const HostedAnalyticsOverviewResultV1Schema = projectZodProtocolSchema(z.strictObject({
    trend: trendResult,
    previous: trendResult,
    pageviews: trendResult,
    previousPageviews: z.optional(trendResult),
    visitMetrics: z.optional(z.strictObject({ current: visitMetrics, previous: visitMetrics })),
    breakdowns: z.strictObject({
        device: breakdownResult,
        service: breakdownResult,
        path: z.nullable(breakdownResult),
        referrer: z.nullable(breakdownResult),
        event: z.nullable(breakdownResult),
        browser: z.nullable(breakdownResult),
    }),
}));
const retentionPoint = z.strictObject({ dayOffset: integer, actors: nullableCount, rate: z.nullable(z.number()) });
const retentionResult = z.strictObject({
    cohorts: z.array(z.strictObject({ at: integer, actors: integer, retention: z.array(retentionPoint) })),
    stickiness: z.strictObject({
        dau: integer, wau: integer, mau: integer,
        dauOverWau: z.nullable(z.number()), dauOverMau: z.nullable(z.number()), wauOverMau: z.nullable(z.number()),
    }),
});
const liveResult = z.strictObject({
    since: integer, until: integer, buckets: z.array(bucket), activePages: z.array(breakdownRow),
    recentEvents: z.array(z.strictObject({ id: text, at: integer, name: text, path: z.nullable(z.string()) })),
});
const funnelStep = z.strictObject({ index: integer, event: text, actors: integer,
    conversionFromStart: z.number(), dropoffFromPrevious: z.number(), medianSecondsFromPrevious: z.nullable(z.number()) });
const funnelConversionBuckets = z.array(z.strictObject({ at: integer, conversionFromStart: z.number() }));
const funnelReadResultFields = {
    definition: z.nullable(DeploymentTelemetryFunnelV1Schema),
    steps: z.array(funnelStep),
    medianSecondsToConvert: z.optional(z.nullable(z.number())),
    activeFunnelId: z.optional(text),
    funnels: z.optional(z.array(DeploymentTelemetryNamedFunnelV1Schema)),
    previousConversionFromStart: z.optional(z.nullable(z.number())),
    conversionBuckets: z.optional(funnelConversionBuckets),
    previousConversionBuckets: z.optional(funnelConversionBuckets),
    previousStepConversions: z.optional(z.array(z.nullable(z.number()))),
};
const funnelReadResult = z.strictObject(funnelReadResultFields);

const exportEvent = z.strictObject({
    id: text, at: integer, name: text,
    path: z.nullish(z.string()), referrer: z.nullish(z.string()), actorId: z.nullish(z.string()),
    utm_source: z.nullish(z.string()), utm_medium: z.nullish(z.string()), utm_campaign: z.nullish(z.string()),
    serviceName: z.nullish(z.string()), serviceVersion: z.nullish(z.string()), properties: z.optional(properties),
    device: z.nullish(z.string()), browser: z.nullish(z.string()), os: z.nullish(z.string()),
});
const exportFormat = z.enum(['json', 'ndjson']);
const exportPagination = { hasMore: z.boolean(), nextOffset: z.nullable(integer) };

/** The same closed operands and results are used by every transport of the analytics Actions. */
export const TELEMETRY_ANALYTICS_SCHEMAS_V1 = {
    names: { input: projectZodProtocolSchema(namesInput), result: projectZodProtocolSchema(z.strictObject({
        events: z.array(z.strictObject({ name: text, count: integer })), hasMore: z.boolean(),
    })) },
    properties: { input: projectZodProtocolSchema(propertiesInput), result: projectZodProtocolSchema(z.strictObject({
        propertyKeys: z.array(text), hasMore: z.boolean(),
    })) },
    overview: { input: HostedAnalyticsOverviewInputV1Schema, result: HostedAnalyticsOverviewResultV1Schema },
    trend: {
        input: projectZodProtocolSchema(trendInput),
        result: projectZodProtocolSchema(trendResult),
        resourceInput: projectZodProtocolSchema(trendResourceInput),
        resourceSnapshot: projectZodProtocolSchema(z.strictObject({ view: trendResourceInput.shape.view, result: trendResult })),
    },
    webVitals: {
        metrics: webVitalMetrics,
        metric: projectZodProtocolSchema(webVitalMetric),
        devices: webVitalDevices,
        maximumPageSize,
        input: projectZodProtocolSchema(z.strictObject(webVitalsInput)),
        hostedInput: projectZodProtocolSchema(z.strictObject(webVitalsInput).check(range())),
        result: projectZodProtocolSchema(z.strictObject({
            rows: z.array(z.strictObject({
                at: integer, metric: webVitalMetric, path: z.nullable(z.string()), deploymentId: z.nullable(z.string()),
                p75: z.number().check(z.nonnegative()), samples: positive,
            })),
            hasMore: z.boolean(),
        })),
    },
    botTraffic: {
        maximumPageSize,
        hostedInput: projectZodProtocolSchema(z.strictObject({
            ...address, ...time, limit: z.optional(page.limit), offset: page.offset,
        }).check(range())),
        result: projectZodProtocolSchema(z.strictObject({
            source: z.enum(['traces', 'script']),
            requestTracesEnabled: z.optional(z.boolean()),
            rows: z.array(z.strictObject({ at: integer, family: text, purpose: text, count: positive })),
            hasMore: z.boolean(),
        })),
    },
    referralChannels: {
        channels: referralChannels,
        conversionGoalEvent: projectZodProtocolSchema(conversionGoalEvent),
        maximumAttributionPosts,
        input: projectZodProtocolSchema(referralChannelsInput),
        hostedInput: projectZodProtocolSchema(referralChannelsInput.check(range())),
        result: projectZodProtocolSchema(z.strictObject({
            rows: z.array(z.strictObject({ channel: z.enum(referralChannels), entries: positive })),
            attribution: z.optional(z.strictObject({ ...time, observedEntries: integer, lastEntryAt: z.optional(integer),
                hasMorePosts: z.optional(z.literal(true)), posts: z.array(z.strictObject({
                postKey: text, siteClicks: integer, cohortLandings: integer,
                goals: z.array(z.strictObject({ event: text, count: integer })),
            })) })),
        })),
    },
    breakdown: {
        input: projectZodProtocolSchema(breakdownInput),
        result: projectZodProtocolSchema(breakdownResult),
        propertyValue: projectZodProtocolSchema(scalar),
    },
    retention: { input: projectZodProtocolSchema(retentionInput), result: projectZodProtocolSchema(retentionResult) },
    live: { input: projectZodProtocolSchema(liveInput), result: projectZodProtocolSchema(liveResult) },
    export: {
        input: projectZodProtocolSchema(z.strictObject({ ...address, ...time, ...page, format: z.optional(exportFormat) }).check(range())),
        result: projectZodProtocolSchema(z.union([
            z.strictObject({ ...exportPagination, format: z.literal('json'), events: z.array(exportEvent) }),
            z.strictObject({ ...exportPagination, format: z.literal('ndjson'), ndjson: z.string() }),
        ])),
    },
    deleteActor: {
        input: projectZodProtocolSchema(z.strictObject({ ...address, actorId: text })),
        result: projectZodProtocolSchema(z.strictObject({ deleted: integer })),
    },
    funnelRead: { input: projectZodProtocolSchema(funnelReadInput), hostedInput: HostedAnalyticsFunnelReadInputV1Schema, result: projectZodProtocolSchema(funnelReadResult), hostedResult: projectZodProtocolSchema(funnelReadResult) },
    funnelSet: { input: projectZodProtocolSchema(funnelSetInput), result: projectZodProtocolSchema(z.strictObject({ ok: z.literal(true) })) },
};

export type AnalyticsFilterV1 = NonNullable<ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.input.parse>['filters']>[number];
export type AnalyticsBreakdownDimensionV1 = ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse>['dimension'];
export type AnalyticsFunnelDefinitionV1 = NonNullable<ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelRead.result.parse>['definition']>;
export type AnalyticsFunnelStepV1 = AnalyticsFunnelDefinitionV1['steps'][number];
