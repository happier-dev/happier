import * as React from 'react';
import type { HomeReachabilityV1 } from '@happier-dev/protocol/home/governance';

import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';

/**
 * The Home's reachability answer where Your gateway shows Direct connections. The gateway's
 * visible settings section requests it. It is `null` until the Home answers.
 */
export type HomeCertificateReach = Readonly<{
    reach: HomeReachabilityV1 | null;
    /** Why the latest reachability read failed; the last answer, if any, is kept. */
    failure: HomeActionFailure | null;
    adoptReach: (next: HomeReachabilityV1) => void;
    reload: () => void;
}>;

export const HomeCertificateReachContext = React.createContext<HomeCertificateReach | null>(null);

export function useHomeCertificateReach(): HomeCertificateReach | null {
    return React.useContext(HomeCertificateReachContext);
}
