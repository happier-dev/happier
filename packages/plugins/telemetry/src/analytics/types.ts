import type { AnalyticsBreakdownDimensionV1, AnalyticsEventV1, AnalyticsFilterV1, AnalyticsFunnelStepV1,
    TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/database-protocol';

export type { AnalyticsEventV1, AnalyticsFilterV1, AnalyticsFunnelStepV1 };

type Result<K extends keyof typeof TELEMETRY_ANALYTICS_SCHEMAS_V1> =
    ReturnType<typeof TELEMETRY_ANALYTICS_SCHEMAS_V1[K]['result']['parse']>;

export type AnalyticsWindow = Readonly<{
    partition: string;
    since: number;
    until: number;
    filters?: readonly AnalyticsFilterV1[];
    serviceName?: string;
}>;
type Page = Readonly<{ limit: number; offset?: number }>;

export interface AnalyticsStore {
    ingest(partition: string, events: readonly AnalyticsEventV1[]): Promise<{ accepted: number }>;
    queryTrend(input: AnalyticsWindow & { bucketMs: number; event?: string }): Promise<Result<'trend'>>;
    queryBreakdown(input: AnalyticsWindow & Page & { dimension: AnalyticsBreakdownDimensionV1 }): Promise<Result<'breakdown'>>;
    queryRetention(input: AnalyticsWindow & { dayOffsets?: readonly number[] }): Promise<Result<'retention'>>;
    queryFunnel(input: AnalyticsWindow & { steps: readonly AnalyticsFunnelStepV1[] }): Promise<Pick<Result<'funnelRead'>, 'steps'>>;
    queryLive(input: { partition: string; until: number }): Promise<Result<'live'>>;
    listCatalog(input: AnalyticsWindow & Page & { kind: 'names' }): Promise<Result<'names'>>;
    listCatalog(input: AnalyticsWindow & Page & { kind: 'properties'; event?: string }): Promise<Result<'properties'>>;
    listPartitions(): Promise<readonly string[]>;
    lastSampleAt(partition: string): Promise<number | null>;
    clear(partition: string): Promise<void>;
    close(): Promise<void>;
}
