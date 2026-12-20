import * as React from 'react';
import type { HomeReachabilityV1 } from '@happier-dev/protocol/home/governance';

/**
 * The Home's reachability answer where Your gateway shows Direct connections: the page that owns the settings read
 * also owns this companion read (`useHomeSettingsWithCompanion`, one call at the screen boundary) and demands it only
 * while Your gateway is open. `null` while it has not answered.
 */
export type HomeCertificateReach = Readonly<{
    reach: HomeReachabilityV1 | null;
    adoptReach: (next: HomeReachabilityV1) => void;
    reload: () => void;
}>;

export const HomeCertificateReachContext = React.createContext<HomeCertificateReach | null>(null);

export function useHomeCertificateReach(): HomeCertificateReach | null {
    return React.useContext(HomeCertificateReachContext);
}
