import { readAnalyticsFunnel, type createClickHouseAnalyticsStore } from '@happier-dev/plugins-telemetry/analytics';

const hostedPrefix = 'hosted:';

export function hostedAnalyticsPartition(projectSourceId: string, environmentId: string): string {
    return `${hostedPrefix}source:${projectSourceId}:${environmentId}`;
}

export function hostedAnalyticsInFlightPrefix(partition: string): string {
    return `hosted-analytics.inflight.v1:${partition.slice(hostedPrefix.length)}:`;
}

export function hostedAnalyticsQuiescencePrefix(partition: string): string {
    return `hosted-analytics.quiescence.v1:${partition.slice(hostedPrefix.length)}:`;
}

export function hostedAnalyticsIngestEpochKey(partition: string): string {
    return `hosted-analytics.ingest-epoch.v1:${partition.slice(hostedPrefix.length)}`;
}

type Store = ReturnType<typeof createClickHouseAnalyticsStore>;

/** Execute concrete reads against the partition supplied by the owning admission boundary. */
export function createHostedAnalyticsPartitionReads(store: Store, signal?: AbortSignal) {
    return {
        trend: (input: Parameters<Store['queryTrend']>[0]) => store.queryTrend({ ...input, signal }),
        breakdown: (input: Parameters<Store['queryBreakdown']>[0]) => store.queryBreakdown({ ...input, signal }),
        retention: (input: Parameters<Store['queryRetention']>[0]) => store.queryRetention({ ...input, signal }),
        funnel: (input: Omit<Parameters<typeof readAnalyticsFunnel>[1], 'signal'>) =>
            readAnalyticsFunnel(store, { ...input, signal }),
    };
}
