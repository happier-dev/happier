import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { getServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

export async function supportsReviewOriginRun(serverId: string, signal?: AbortSignal): Promise<boolean> {
    const snapshot = await getServerFeaturesSnapshot({ serverId, signal });
    signal?.throwIfAborted();
    return snapshot.status === 'ready' && readServerEnabledBit(snapshot.features, 'workflows.reviewOriginRun') === true;
}
