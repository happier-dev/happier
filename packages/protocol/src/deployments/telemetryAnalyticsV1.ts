import { z } from '../zodRuntimePolicy.js';
import { projectZodProtocolSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '../plugins/data/daemonDatabaseLimitsV1.js';
import { DeploymentTelemetryFunnelStepV1Schema, DeploymentTelemetryFunnelStepsV1Schema, DeploymentTelemetryFunnelV1Schema, DeploymentTelemetryNamedFunnelV1Schema } from './deploymentTelemetryV1.js';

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
    z.strictObject({ kind: z.literal('test'), operator, value: text }),
    z.strictObject({ kind: z.literal('version'), operator, value: text }),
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
const visitorDevice = z.enum(['phones', 'computers']);
const attributionLabel = boundedText(128);
export const DeploymentVersionVisitorSelectionV1Schema = z.union([
    z.strictObject({ device: visitorDevice }),
    z.strictObject({ source: attributionLabel }),
    z.strictObject({ campaign: attributionLabel }),
]);
export type DeploymentVersionVisitorSelectionV1 = z.infer<typeof DeploymentVersionVisitorSelectionV1Schema>;
export const DeploymentVersionVisitorFactsV1Schema = z.strictObject({
    device: z.optional(visitorDevice),
    source: z.optional(attributionLabel),
    campaign: z.optional(attributionLabel),
});

export function deploymentVersionVisitorSelectionEntryV1(selection: DeploymentVersionVisitorSelectionV1) {
    if ('device' in selection) return ['device', selection.device] as const;
    if ('source' in selection) return ['source', selection.source] as const;
    return ['campaign', selection.campaign] as const;
}

export const DEPLOYMENT_VERSION_VISITOR_DEVICE_VALUES_V1 = { phones: 'mobile', computers: 'desktop' } as const;

export const DEPLOYMENT_VERSION_VISITOR_ANALYTICS_DIMENSIONS_V1 = {
    device: 'device', source: 'referrer', campaign: 'utm_campaign',
} as const;

export function deploymentVersionVisitorDeviceV1(device: string | undefined) {
    return DEPLOYMENT_VERSION_VISITOR_DEVICE_VALUES_V1.phones === device ? 'phones'
        : DEPLOYMENT_VERSION_VISITOR_DEVICE_VALUES_V1.computers === device ? 'computers' : undefined;
}

export function deploymentVersionVisitorAnalyticsFilterV1(selection: DeploymentVersionVisitorSelectionV1) {
    const [dimension, value] = deploymentVersionVisitorSelectionEntryV1(selection);
    return [DEPLOYMENT_VERSION_VISITOR_ANALYTICS_DIMENSIONS_V1[dimension],
        dimension === 'device' ? DEPLOYMENT_VERSION_VISITOR_DEVICE_VALUES_V1[value] : value] as const;
}

const boundedPath = z.string().check(z.maxLength(1024));
const ingestProperties = z.record(z.string().check(z.maxLength(ANALYTICS_INGEST_LIMITS_V1.propertyKeyLength)), z.union([
    z.string().check(z.maxLength(ANALYTICS_INGEST_LIMITS_V1.propertyStringLength)), z.number(), z.boolean(),
])).check(z.refine(value => Object.keys(value).length <= ANALYTICS_INGEST_LIMITS_V1.propertyCount));

export const PAGE_EVENT_MISSING_ANALYTICS_NAME_V1 = '$version_event_missing';
const pageEventObservation = {
    key: text, revision: positive, versionId: text, ruleId: text, pathIndex: integer,
};
export type PageEventMissingObservationV1 = z.infer<typeof pageEventMissingObservationSchema>;
const pageEventMissingObservationSchema = z.union([
    z.strictObject({ ruleId: text, sinceMs: integer }),
    z.strictObject({ ...pageEventObservation, sinceMs: integer }),
]);

const analyticsVersionOutcome = z.enum(['assigned', 'shown', 'couldnt_show']);
const analyticsVersionContext = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('test'), testId: text, round: integer, allocationRevision: integer,
        version: text, visitorId: text, outcome: z.optional(analyticsVersionOutcome) }),
    z.strictObject({ kind: z.literal('flag'), key: text, version: text, revision: integer,
        visitorId: z.optional(text), outcome: z.optional(analyticsVersionOutcome) })
        .check(z.refine(entry => (entry.visitorId === undefined) === (entry.outcome === undefined))),
]);
const versionContext = z.optional(z.array(analyticsVersionContext).check(z.refine(entries => {
    const keys = entries.map(entry => entry.kind === 'test' ? `test:${entry.testId}` : `flag:${entry.key}`);
    return new Set(keys).size === keys.length;
})));

const AnalyticsIngestEventV1Schema = z.strictObject({
    id: z.optional(text), at: z.optional(integer), name: boundedText(128),
    path: z.nullish(boundedPath), referrer: z.nullish(boundedPath), actorId: z.nullish(boundedText(128)), versionContext,
    utm_source: z.nullish(z.string()), utm_medium: z.nullish(z.string()), utm_campaign: z.nullish(z.string()),
    serviceName: z.nullish(boundedText(128)), serviceVersion: z.nullish(boundedText(128)), properties: z.optional(ingestProperties),
});
export const AnalyticsIngestBatchV1Schema = projectZodProtocolSchema(z.strictObject({ events: z.array(AnalyticsIngestEventV1Schema).check(z.maxLength(ANALYTICS_INGEST_LIMITS_V1.batchEvents)) }));
export type AnalyticsEventV1 = ReturnType<typeof AnalyticsIngestBatchV1Schema.parse>['events'][number] & {
    id: string; at: number; device?: string; browser?: string; os?: string;
};

const address = { serverId: text, environmentId: text };
const time = { since: integer, until: integer };
const analyticsFilters = z.array(AnalyticsFilterV1Schema).check(z.refine(filters =>
    !filters.some(filter => filter.kind === 'version') ||
    filters.filter(filter => filter.kind === 'test').length === 1 &&
    filters.some(filter => filter.kind === 'test' && filter.operator === 'is')));
const selection = { ...time, filters: z.optional(analyticsFilters) };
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
const namesInput = z.strictObject({ limit: page.limit, offset: page.offset, ...address, ...time,
    arrivalHistory: z.optional(z.literal(true)),
    pageEventObservations: z.optional(z.literal(true)),
}).check(range());
const propertiesInput = z.strictObject({ ...address, ...time, ...page, event: z.optional(text) }).check(range());
const trendSelection = { filters: selection.filters, bucketMs: positive, event: z.optional(text) };
const trendInput = z.strictObject({ ...address, ...time, ...trendSelection }).check(range());
const trendResourceInput = z.strictObject({
    view: z.literal('analytics-trend'), input: z.strictObject({ ...address, ...trendSelection }), windowMs: positive,
});
const breakdownInput = z.strictObject({ ...address, ...selection, ...page, dimension: AnalyticsBreakdownDimensionV1Schema }).check(range());
const retentionInput = z.strictObject({ ...address, ...selection, dayOffsets: z.optional(z.array(integer)) }).check(range());
const liveInput = z.strictObject(address);
const funnelComparison = {
    comparisonBucketMs: z.optional(positive),
    rollingWindowDays: z.optional(z.literal(7)),
};
const utcDayMs = 86_400_000;
const validRollingFunnel = ({ rollingWindowDays, bucketMs, comparisonBucketMs }: {
    rollingWindowDays?: number; bucketMs?: number; comparisonBucketMs?: number;
}) => rollingWindowDays === undefined || (bucketMs ?? comparisonBucketMs) === utcDayMs;
const validFunnelComparison = ({ comparisonBucketMs, rollingWindowDays, since, until }: {
    comparisonBucketMs?: number; rollingWindowDays?: number; since: number; until: number;
}) => rollingWindowDays !== undefined || comparisonBucketMs === undefined || since - (until - since) >= 0;
const funnelReadInput = z.strictObject({ ...address, ...selection, ...funnelComparison, funnelId: z.optional(text) })
    .check(range(), z.refine(validFunnelComparison), z.refine(validRollingFunnel));
const hostedFunnelReadInput = z.strictObject({
    ...address,
    ...selection,
    ...funnelComparison,
    funnelId: z.optional(text),
    steps: z.optional(DeploymentTelemetryFunnelStepsV1Schema),
    bucketMs: z.optional(positive),
}).check(range(), z.refine(validFunnelComparison), z.refine(validRollingFunnel), z.refine(value => !(value.steps && value.funnelId)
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
const trendResult = z.strictObject({
    totalEvents: integer, uniqueActors: nullableCount, buckets: z.array(bucket), retainedSince: z.optional(integer),
});
const breakdownResult = z.strictObject({ rows: z.array(breakdownRow), hasMore: z.boolean() });
const visitCounts = { visits: integer, bounces: integer };
export function readTelemetryVisitBounceRateV1(counts?: Readonly<{ visits: number; bounces: number }>): number | null {
    return counts?.visits ? counts.bounces / counts.visits : null;
}

const visitMetrics = z.strictObject({
    ...visitCounts, buckets: z.array(z.strictObject({ at: integer, ...visitCounts })), retainedSince: z.optional(integer),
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
const funnelConversionBuckets = z.array(z.strictObject({ at: integer, conversionFromStart: z.number(), sampleCount: z.optional(integer) }));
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

const measure = {
    id: text, unit: text, direction: z.enum(['higher', 'lower']), windowMs: positive, step: DeploymentTelemetryFunnelStepV1Schema,
};
const versionMeasureKinds = {
    rate: 'rate',
    frequency: 'frequency',
    amount: 'amount',
    latency: 'latency',
} as const;
const versionMeasure = z.discriminatedUnion('kind', [
    z.strictObject({ ...measure, kind: z.literal(versionMeasureKinds.rate), minimumEvents: z.optional(positive) }),
    z.strictObject({ ...measure, kind: z.literal(versionMeasureKinds.frequency) }),
    z.strictObject({ ...measure, kind: z.literal(versionMeasureKinds.amount), valueProperty: text }),
    z.strictObject({ ...measure, kind: z.literal(versionMeasureKinds.latency), direction: z.literal('lower'),
        step: z.nullable(measure.step), valueProperty: z.nullable(text),
        summary: z.enum(['mean', 'minimum', 'maximum']) }),
]);
export const AnalyticsVersionComparisonMeasureV1Schema = projectZodProtocolSchema(versionMeasure);
export const AnalyticsVersionComparisonMeasureKindV1Schema = projectZodProtocolSchema(
    z.enum(versionMeasureKinds),
);
export const AnalyticsVersionComparisonGapV1Schema = z.strictObject({
    reason: z.enum(['retention', 'monthly-allowance', 'collector-away', 'rollback', 'move', 'answer-refused']),
    since: integer, until: z.optional(integer),
    // The overlap uses the occurrence time, while the result can explain when allowance was refused.
    refusedAt: z.optional(integer),
});
export const AnalyticsVersionComparisonLimitV1Schema = z.strictObject({
    measure: versionMeasure, permittedWorsening: z.number().check(z.nonnegative()),
});
export const AnalyticsVersionComparisonLimitJudgmentV1Schema = z.enum(['within', 'worse', 'uncertain']);
const flagComparisonScope = { key: text, firstRevision: positive, lastRevision: positive };
export const DeploymentVersionFlagStepComparisonV1Schema = z.strictObject({
    ...flagComparisonScope, publishedAtMs: integer, baselineVersionId: text, challengerVersionId: text,
    gaps: z.array(AnalyticsVersionComparisonGapV1Schema),
}).check(z.refine(step => step.firstRevision <= step.lastRevision && step.baselineVersionId !== step.challengerVersionId));
export type DeploymentVersionFlagStepComparisonV1 = z.infer<typeof DeploymentVersionFlagStepComparisonV1Schema>;
const flagStepJudgment = z.enum(['worse', 'notEnough', 'good']);
const flagComparisonInput = z.strictObject({
    ...address, step: DeploymentVersionFlagStepComparisonV1Schema,
    limits: z.array(AnalyticsVersionComparisonLimitV1Schema).check(z.minLength(1),
        z.refine(limits => new Set(limits.map(limit => limit.measure.id)).size === limits.length)),
});
const flagMeasure = {
    id: text, versions: z.array(z.strictObject({ version: text, n: integer, value: z.nullable(z.number()) })),
};
const flagComparisonResult = z.strictObject({
    flag: z.strictObject(flagComparisonScope), readAt: integer, gaps: z.array(AnalyticsVersionComparisonGapV1Schema),
    versions: z.array(z.strictObject({ version: text, displayed: integer, couldntShow: integer })),
    goals: z.array(z.strictObject(flagMeasure)),
    limits: z.array(z.strictObject({ ...flagMeasure, judgment: AnalyticsVersionComparisonLimitJudgmentV1Schema })),
    judgment: flagStepJudgment,
});

export function judgeDeploymentVersionFlagStepV1(
    versions: readonly string[], measureIds: readonly string[],
    evidence: Omit<z.infer<typeof flagComparisonResult>, 'judgment'> | undefined,
): { judgment: z.infer<typeof flagStepJudgment>; worseLimitId: string | undefined;
    hold: 'evidence_unavailable' | 'evidence_gap' | 'no_reading' | 'uncertain' | null } {
    const judgments = measureIds.map(id => evidence?.limits.find(limit => limit.id === id)?.judgment);
    const worseLimitId = measureIds[judgments.indexOf('worse')];
    const hold = !evidence ? 'evidence_unavailable'
        : evidence.gaps.length ? 'evidence_gap'
        : versions.some(id => !evidence.versions.find(version => version.version === id)?.displayed) ? 'no_reading'
        : judgments.some(judgment => judgment === undefined || judgment === 'uncertain') ? 'uncertain' : null;
    return { judgment: worseLimitId !== undefined ? 'worse' : hold ? 'notEnough' : 'good', worseLimitId, hold };
}

const comparisonOperands = {
    versions: z.array(z.strictObject({ version: text, share: positive, needed: z.nullable(positive) })).check(z.minLength(2)),
    goal: versionMeasure, furtherGoals: z.array(versionMeasure),
    limits: z.array(AnalyticsVersionComparisonLimitV1Schema),
};
export const AnalyticsVersionComparisonOperandsV1Schema = projectZodProtocolSchema(z.strictObject(comparisonOperands));
export type VersionComparisonOperandsV1 = ReturnType<typeof AnalyticsVersionComparisonOperandsV1Schema.parse>;
const versionComparisonFields = {
    testId: text, round: integer, allocationRevision: integer,
    enrollmentStartsAt: integer, enrollmentEndsAt: integer, evidenceEndsAt: integer,
    state: z.enum(['running', 'stopped']), mode: z.enum(['concurrent', 'sequential']),
    ...comparisonOperands,
    gaps: z.array(AnalyticsVersionComparisonGapV1Schema),
};
const boundVersionComparison = z.strictObject(versionComparisonFields);
const validComparison = z.refine<z.infer<typeof boundVersionComparison>>((input) => {
    const ids = [input.goal.id, ...input.furtherGoals.map(goal => goal.id), ...input.limits.map(limit => limit.measure.id)];
    return input.enrollmentStartsAt < input.enrollmentEndsAt && input.enrollmentEndsAt <= input.evidenceEndsAt
        && new Set(input.versions.map(version => version.version)).size === input.versions.length
        && input.versions.reduce((sum, version) => sum + version.share, 0) === 10_000
        && new Set(ids).size === ids.length;
});
const versionBreakdownDimension = z.enum(['device', 'browser', 'os', 'referrer', 'utm_campaign', 'entry', 'next']);
const versionBreakdownDetail = z.strictObject({ kind: z.literal('breakdown'), dimension: versionBreakdownDimension, ...page });
const versionWayDetail = z.strictObject({ kind: z.literal('way') });
const versionDetailRequest = z.discriminatedUnion('kind', [versionBreakdownDetail, versionWayDetail]);
const versionComparisonInput = z.strictObject({
    ...address, ...versionComparisonFields, visitorGroup: z.optional(z.enum(['phones', 'computers'])),
    detail: z.optional(versionDetailRequest),
    savedEvidence: z.optional(z.strictObject({ readAt: integer, assigned: integer })),
});
const validComparisonDetail = z.refine<z.infer<typeof versionComparisonInput>>(input => !(input.visitorGroup && input.detail)
    && (!input.savedEvidence || !!(input.visitorGroup || input.detail)));
const hostedVersionComparisonInput = z.strictObject({
    ...versionComparisonInput.shape,
    detail: z.optional(z.discriminatedUnion('kind', [
        versionBreakdownDetail,
        z.extend(versionWayDetail, { steps: z.optional(z.nullable(DeploymentTelemetryFunnelStepsV1Schema)) }),
    ])),
}).check(validComparison, validComparisonDetail);
export const AnalyticsBoundVersionComparisonV1Schema = projectZodProtocolSchema(boundVersionComparison.check(validComparison));
export const AnalyticsVersionComparisonInputV1Schema = projectZodProtocolSchema(versionComparisonInput.check(validComparison, validComparisonDetail));
const versionCounts = { version: text, assigned: integer, displayed: integer, couldntShow: integer, unreported: integer };
const rangeEstimate = z.nullable(z.strictObject({ lower: z.number(), upper: z.number() }));
const estimate = { version: text, n: integer, value: z.nullable(z.number()), range: rangeEstimate };
const contrast = { version: text, difference: z.nullable(z.number()), range: rangeEstimate };
const measureResult = {
    id: text, unit: text, direction: measure.direction, versions: z.array(z.strictObject(estimate)),
    unversionedEvents: z.optional(positive),
};
const cohortEvidence = z.enum(['known', 'unavailable']);
const versionComparisonCase = z.enum(['collecting', 'last-visitors', 'one-winner', 'several-winners', 'too-close', 'too-few',
        'limit-uncertain', 'limit-exceeded', 'stopped', 'uneven', 'display-gap', 'missing-evidence', 'in-order', 'exploratory']);
export const AnalyticsVersionComparisonCaseV1Schema = projectZodProtocolSchema(versionComparisonCase);
const comparisonResult = z.strictObject({
    testId: text, round: integer, allocationRevision: integer, readAt: integer,
    case: versionComparisonCase,
    keepVersion: z.nullable(text), qualifyingVersions: z.array(text), gaps: z.array(AnalyticsVersionComparisonGapV1Schema),
    versions: z.array(z.strictObject(versionCounts)),
    arrival: z.array(z.strictObject({ version: text, pValue: z.number(), threshold: z.number() })),
    display: z.array(z.strictObject(contrast)),
    goals: z.array(z.strictObject({
        ...measureResult, purpose: z.enum(['main', 'exploratory']), contrasts: z.array(z.strictObject(contrast)),
        series: z.optional(z.array(z.strictObject({ at: integer, evidence: cohortEvidence, versions: measureResult.versions }))),
    })),
    limits: z.array(z.strictObject({ ...measureResult, permittedWorsening: z.number(),
        contrasts: z.array(z.strictObject({ ...contrast, judgment: AnalyticsVersionComparisonLimitJudgmentV1Schema })) })),
    cohorts: z.array(z.strictObject({ at: integer, evidence: cohortEvidence,
        versions: z.array(z.strictObject({ ...versionCounts, waiting: integer, goal: z.nullable(z.number()) })) })),
});
export const AnalyticsVersionComparisonResultV1Schema = projectZodProtocolSchema(comparisonResult.check(
    z.refine(result => result.case !== 'exploratory'),
));
export type VersionComparisonInputV1 = Omit<z.infer<typeof versionComparisonInput>, keyof typeof address>;
export type VersionComparisonResultV1 = z.infer<typeof comparisonResult>;
const versionDetailResult = z.union([
    z.strictObject({ kind: z.literal('breakdown'), status: z.literal('no-longer-kept') }),
    z.strictObject({ kind: z.literal('way'), status: z.literal('no-longer-kept') }),
    z.strictObject({ kind: z.literal('way'), status: z.literal('no-funnel') }),
    z.strictObject({ kind: z.literal('breakdown'), status: z.literal('ready'), hasMore: z.boolean(),
        rows: z.array(z.strictObject({ key: z.nullable(z.string()), versions: z.array(z.strictObject({
            version: text, assigned: integer, value: z.nullable(z.number()),
        })) })) }),
    z.strictObject({ kind: z.literal('way'), status: z.literal('ready'), steps: z.array(z.strictObject({
        step: DeploymentTelemetryFunnelStepV1Schema,
        versions: z.array(z.strictObject({ version: text, reached: integer })),
    })) }),
]);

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
    names: { pageEventMissingName: PAGE_EVENT_MISSING_ANALYTICS_NAME_V1,
        input: projectZodProtocolSchema(namesInput), result: projectZodProtocolSchema(z.strictObject({
        events: z.array(z.strictObject({
            name: text, count: integer,
            days: z.optional(z.array(integer).check(z.length(7))), lastArrivedAtMs: z.optional(integer),
        })), hasMore: z.boolean(),
        pageEventObservations: z.optional(z.array(pageEventMissingObservationSchema)),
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
    goalRate: {
        input: projectZodProtocolSchema(z.strictObject({
            ...address, ...time, goal: DeploymentTelemetryFunnelStepV1Schema, withinMs: positive,
            visitors: z.optional(DeploymentVersionVisitorSelectionV1Schema),
        }).check(range())),
        result: projectZodProtocolSchema(z.strictObject({
            visitors: integer, reached: integer, keepsDays: z.nullable(positive),
            range: z.nullable(z.strictObject(time).check(range())),
        })),
    },
    versionComparison: {
        input: AnalyticsVersionComparisonInputV1Schema,
        hostedInput: projectZodProtocolSchema(hostedVersionComparisonInput),
        result: projectZodProtocolSchema(z.union([comparisonResult, versionDetailResult])),
        collectorInput: projectZodProtocolSchema(z.union([versionComparisonInput, flagComparisonInput])),
        collectorResult: projectZodProtocolSchema(z.union([comparisonResult, versionDetailResult, flagComparisonResult])),
    },
    funnelSet: { input: projectZodProtocolSchema(funnelSetInput), result: projectZodProtocolSchema(z.strictObject({ ok: z.literal(true) })) },
};

export type AnalyticsFilterV1 = NonNullable<ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.trend.input.parse>['filters']>[number];
export type AnalyticsBreakdownDimensionV1 = ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.breakdown.input.parse>['dimension'];
export type AnalyticsFunnelDefinitionV1 = NonNullable<ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.funnelRead.result.parse>['definition']>;
export type AnalyticsFunnelStepV1 = AnalyticsFunnelDefinitionV1['steps'][number];
