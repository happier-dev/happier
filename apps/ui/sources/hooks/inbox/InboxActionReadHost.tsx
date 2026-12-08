import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { registerMountedInboxReadOwner, type InboxActionReadSnapshot } from '@/sync/ops/actions/mountedWorkReadAction';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';

import { InboxModelProvider } from './useInboxModel';

type InboxReadActivation = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    publish: (snapshot: InboxActionReadSnapshot) => void;
}>;

/** Advertise the exact Action address while the client can borrow the canonical Inbox model. */
export function InboxActionReadHost(): React.ReactElement | null {
    const lifetime = useActiveServerAccountScopeLifetime();
    const [reading, setReading] = React.useState<InboxReadActivation | null>(null);

    React.useLayoutEffect(() => {
        if (!lifetime?.isCurrent()) return;
        const readers = new Set<(snapshot: InboxActionReadSnapshot | null) => void>();
        let disposed = false;
        let current: InboxReadActivation | null = null;
        const settle = (snapshot: InboxActionReadSnapshot | null) => {
            for (const resolve of readers) resolve(snapshot);
        };
        const unregister = registerMountedInboxReadOwner({
            scope: lifetime.scope,
            isCurrent: () => !disposed && lifetime.isCurrent(),
            readOnDemand: signal => new Promise(resolve => {
                if (disposed || !lifetime.isCurrent() || signal?.aborted) {
                    resolve(null);
                    return;
                }
                const abort = () => finish(null);
                const finish = (snapshot: InboxActionReadSnapshot | null) => {
                    signal?.removeEventListener('abort', abort);
                    readers.delete(finish);
                    if (readers.size === 0) {
                        const completed = current;
                        current = null;
                        if (!disposed) setReading(active => active === completed ? null : active);
                    }
                    resolve(snapshot);
                };
                readers.add(finish);
                signal?.addEventListener('abort', abort, { once: true });
                if (!current) {
                    // A follow-up Action can arrive before React commits the previous release.
                    const started: InboxReadActivation = {
                        lifetime,
                        publish: snapshot => { if (current === started && lifetime.isCurrent()) settle(snapshot); },
                    };
                    current = started;
                    setReading(started);
                }
            }),
        });
        const dispose = () => {
            if (disposed) return;
            disposed = true;
            unregister();
            settle(null);
        };
        const retirement = lifetime.onRetire(dispose);
        return () => { retirement.dispose(); dispose(); };
    }, [lifetime]);

    if (!reading || reading.lifetime !== lifetime) return null;
    return <InboxModelProvider onActionReadSnapshot={reading.publish}>{null}</InboxModelProvider>;
}
