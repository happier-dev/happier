import type { AnalyticsBreakdownDimensionV1, AnalyticsEventV1, AnalyticsFilterV1, AnalyticsFunnelStepV1,
    TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';
import type { AnalyticsVisitMetrics } from './visits.js';
import type { BotTrafficQuery, BotTrafficRow } from './botTraffic.js';
import type { ScopedVersionComparisonQuery, ScopedVersionComparisonResult, VersionComparisonResultV1 } from './versionComparison.js';
import type { VersionBreakdownQuery, VersionWayQuery } from './versionComparisonQuery.js';
import type { WebVitalsQuery, WebVitalsRow } from './webVitals.js';

export type { AnalyticsEventV1, AnalyticsFilterV1, AnalyticsFunnelStepV1 };

export const liveActivePageLimit = 5;

type Result<K extends keyof typeof TELEMETRY_ANALYTICS_SCHEMAS_V1> =
    ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1[K]['result']['parse']>;

export type AnalyticsWindow = Readonly<{
    partition: string;
    since: number;
    until: number;
    filters?: readonly AnalyticsFilterV1[];
    serviceName?: string;
    signal?: AbortSignal;
}>;

/** The cohort consists of visitors whose first observed pageview has a complete goal window. */
export type GoalRateQuery = Pick<AnalyticsWindow, 'partition' | 'since' | 'until' | 'signal'> & Readonly<{
    goal: AnalyticsFunnelStepV1;
    visitors?: ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.goalRate.input.parse>['visitors'];
    withinMs: number;
    readAt: number;
}>;

/** A referral read, optionally attributing tagged publications to the goal events their visitors reached. */
export type ReferralQuery = AnalyticsWindow & Readonly<{
    attribution?: ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1['referralChannels']['input']['parse']>['attribution'];
}>;
export type Page = Readonly<{ limit: number; offset?: number }>;
export type AnalyticsCatalogNamesInput = AnalyticsWindow & Page & { kind: 'names' } & Pick<
    ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1.names.input.parse>, 'arrivalHistory' | 'pageEventObservations'
>;
export type AnalyticsPageEventObservation = NonNullable<AnalyticsCatalogNames['pageEventObservations']>[number];
export type AnalyticsCatalogNames = Result<'names'>;

export type AnalyticsExportInput = AnalyticsWindow & Page & { format?: 'json' | 'ndjson' };
export type AnalyticsExportEvent = Extract<Result<'export'>, { format: 'json' }>['events'][number];

export function projectAnalyticsExport(input: AnalyticsExportInput, events: AnalyticsExportEvent[], hasMore: boolean): Result<'export'> {
    const nextOffset = hasMore ? (input.offset ?? 0) + events.length : null;
    return input.format === 'ndjson'
        ? { format: 'ndjson', ndjson: events.map(event => JSON.stringify(event) + '\n').join(''), hasMore, nextOffset }
        : { format: 'json', events, hasMore, nextOffset };
}

export type OverviewBreakdownKind = 'device' | 'service' | 'path' | 'referrer' | 'event' | 'browser';

type VersionDetailResult = Exclude<Result<'versionComparison'>, VersionComparisonResultV1>;
export interface AnalyticsStore {
    exportEvents(input: AnalyticsExportInput): Promise<Result<'export'>>;
    deleteActor(partition: string, actorId: string): Promise<Result<'deleteActor'>>;
    ingest(partition: string, events: readonly AnalyticsEventV1[]): Promise<{ accepted: number }>;
    queryTrend(input: AnalyticsWindow & { bucketMs: number; event?: string }): Promise<Result<'trend'>>;
    queryOverviewTrends?(input: AnalyticsWindow & { previousSince: number; bucketMs: number }): Promise<{
        trend: Result<'trend'>;
        previous: Result<'trend'>;
        pageviews: Result<'trend'>;
        previousPageviews: Result<'trend'>;
    }>;
    queryVisits(input: AnalyticsWindow & { bucketMs: number }): Promise<AnalyticsVisitMetrics>;
    queryOverviewVisits?(input: AnalyticsWindow & { previousSince: number; bucketMs: number }): Promise<{
        current: AnalyticsVisitMetrics;
        previous: AnalyticsVisitMetrics;
    }>;
    queryBotTraffic(input: BotTrafficQuery): Promise<{ rows: BotTrafficRow[]; hasMore: boolean }>;
    queryWebVitals(input: WebVitalsQuery): Promise<{ rows: WebVitalsRow[]; hasMore: boolean }>;
    queryReferralChannels(input: ReferralQuery): Promise<Result<'referralChannels'>>;
    queryBreakdown(input: AnalyticsWindow & Page & { dimension: AnalyticsBreakdownDimensionV1 }): Promise<Result<'breakdown'>>;
    queryOverviewBreakdowns?(input: AnalyticsWindow & { limit: number; kinds: readonly OverviewBreakdownKind[] }): Promise<
        Partial<Record<OverviewBreakdownKind, Result<'breakdown'>>>
    >;
    queryRetention(input: AnalyticsWindow & { dayOffsets?: readonly number[] }): Promise<Result<'retention'>>;
    queryVersionComparison<T extends ScopedVersionComparisonQuery>(input: T): Promise<ScopedVersionComparisonResult<T>>;
    queryVersionBreakdown(input: VersionBreakdownQuery): Promise<VersionDetailResult>;
    queryVersionWay(input: VersionWayQuery): Promise<VersionDetailResult>;
    queryGoalRate(input: GoalRateQuery): Promise<Result<'goalRate'>>;
    queryFunnel(input: AnalyticsWindow & { steps: readonly AnalyticsFunnelStepV1[]; bucketMs?: number; rollingWindowDays?: 7 }): Promise<
        Pick<Result<'funnelRead'>, 'steps'> & {
            medianSecondsToConvert: number | null;
            conversionBuckets?: { at: number; conversionFromStart: number; sampleCount?: number }[];
        }
    >;
    queryLive(input: { partition: string; until: number; signal?: AbortSignal }): Promise<Result<'live'>>;
    listCatalog(input: AnalyticsCatalogNamesInput): Promise<AnalyticsCatalogNames>;
    listCatalog(input: AnalyticsWindow & Page & { kind: 'properties'; event?: string }): Promise<Result<'properties'>>;
    lastSampleAt(partition: string): Promise<number | null>;
    listPartitions(prefix: string): Promise<readonly string[]>;
    clear(partition: string): Promise<void>;
    close(): Promise<void>;
}
