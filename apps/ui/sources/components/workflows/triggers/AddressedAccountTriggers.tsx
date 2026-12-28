import * as React from 'react';

import { useGlobalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { readSessionRouteServerId } from '@/hooks/session/sessionRouteServerScope';

import type { AccountTriggersSection } from './AccountTriggersSection';

const LazyAccountTriggersSection = retryableLazy(() =>
    import('./AccountTriggersSection').then((m) => ({ default: m.AccountTriggersSection })),
);

/** A retained link to another Home's trigger keeps that Home's own list and, where an anchor is given, its editor. */
export function AddressedAccountTriggers(props: React.ComponentProps<typeof AccountTriggersSection>) {
    const params = useGlobalSearchParams<{ serverId?: string | string[] }>();
    return readSessionRouteServerId(params) ? (
        <React.Suspense fallback={null}>
            <LazyAccountTriggersSection {...props} />
        </React.Suspense>
    ) : null;
}
