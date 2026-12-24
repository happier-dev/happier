import * as React from 'react';
import type { FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

import { useServerFeaturesSnapshotForServerId } from '@/sync/domains/features/featureDecisionRuntime';

/**
 * What the Home last answered about the sign-ins it can run, for the list of services and the sign-in itself. The
 * answer stays while a refresh runs, so a sentence or a form in use keeps its place; null while it has not answered.
 */
export function useConnectedAccountHomeFeatures(serverId: string | null | undefined, enabled: boolean): Readonly<{
    features: FeaturesResponse | null;
    loading: boolean;
}> {
    const snapshot = useServerFeaturesSnapshotForServerId(serverId, { enabled });
    const lastRef = React.useRef<Readonly<{ serverId: string | null | undefined; features: FeaturesResponse }> | null>(null);
    if (snapshot.status === 'ready' && lastRef.current?.features !== snapshot.features) {
        lastRef.current = { serverId, features: snapshot.features };
    }
    return { features: lastRef.current?.serverId === serverId ? lastRef.current?.features ?? null : null, loading: snapshot.status === 'loading' };
}
