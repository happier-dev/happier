import * as React from 'react';

import { getServerProfilesGeneration, subscribeServerProfiles } from '@/sync/domains/server/serverProfiles';

const noopSubscribe = () => () => {};
const getInactiveGeneration = () => 0;

export function useServerProfilesGeneration(enabled = true): number {
    const getSnapshot = enabled ? getServerProfilesGeneration : getInactiveGeneration;
    return React.useSyncExternalStore(
        enabled ? subscribeServerProfiles : noopSubscribe,
        getSnapshot,
        getSnapshot,
    );
}
