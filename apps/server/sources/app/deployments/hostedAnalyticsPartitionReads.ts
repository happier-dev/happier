import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { readAnalyticsFunnel, type createClickHouseAnalyticsStore } from '@happier-dev/plugins-telemetry/analytics';

export function hostedAnalyticsPartitionAccountId(owner: ProjectSourceOwnerV1, sourceCreatorAccountId: string) {
    // Team Sources retain their creator Account as the storage namespace. Team membership never changes it.
    return owner.kind === 'account' ? owner.accountId : sourceCreatorAccountId;
}

export function hostedAnalyticsPartitionForAccount(accountId: string, environmentId: string) {
    return `hosted:${accountId}:${environmentId}`;
}

export function hostedAnalyticsPartition(owner: ProjectSourceOwnerV1, sourceCreatorAccountId: string, environmentId: string) {
    return hostedAnalyticsPartitionForAccount(hostedAnalyticsPartitionAccountId(owner, sourceCreatorAccountId), environmentId);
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
