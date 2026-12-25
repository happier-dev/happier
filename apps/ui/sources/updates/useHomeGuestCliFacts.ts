import * as React from 'react';

import { getCachedServerFeaturesSnapshot, subscribeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

import type { HomeGuestCliFacts } from './remoteCliUpdateItems';

const subscribe = (listener: () => void) => subscribeServerFeaturesSnapshot(() => listener());

/**
 * The Happier this Home puts on its computers, from the feature answer already on this device; `null` until that is there.
 * Like the other facts of the always-mounted summary it is only observed, and nothing else in that answer renders its reader.
 */
export function useHomeGuestCliFacts(serverId: string): HomeGuestCliFacts | null {
    const read = () => {
        const snapshot = getCachedServerFeaturesSnapshot({ serverId });
        return snapshot?.status === 'ready' ? snapshot.features.capabilities : undefined;
    };
    const guestCli = React.useSyncExternalStore(subscribe, () => read()?.guestCli, () => undefined);
    const version = React.useSyncExternalStore(subscribe, () => read()?.serverRelease?.version, () => undefined);
    return React.useMemo(() => guestCli ? { guestCli, version } : null, [guestCli, version]);
}
