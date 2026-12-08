import * as React from 'react';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

type Snapshot = Readonly<{ data: unknown | null; status: string; error: unknown }>;

/** A mounted hidden surface keeps its answer; the shared store retains decrypted data only while listened to. */
export function useReviewSnapshotContinuity<TSnapshot extends Snapshot>(
    key: string, enabled: boolean, lifetime: ServerAccountScopeLifetime | null,
    owner: Readonly<{
        get: (key: string) => TSnapshot;
        subscribe: (key: string, listener: () => void) => () => void;
        restore: (key: string, snapshot: TSnapshot) => void;
    }>,
): TSnapshot {
    const held = React.useRef<Readonly<{ key: string; snapshot: TSnapshot }> | null>(null);
    const read = React.useCallback(() => {
        const snapshot = owner.get(key);
        if (!key || !lifetime?.isCurrent()) {
            held.current = null;
            return snapshot;
        }
        if (snapshot.status === 'idle' && held.current?.key === key && held.current.snapshot.data !== null) {
            return held.current.snapshot;
        }
        held.current = { key, snapshot };
        return snapshot;
    }, [key, lifetime, owner]);
    const subscribe = React.useCallback((listener: () => void) => {
        if (!enabled || !key || !lifetime?.isCurrent()) return () => {};
        const previous = held.current;
        if (owner.get(key).status === 'idle' && previous?.key === key && previous.snapshot.data !== null) {
            owner.restore(key, previous.snapshot);
        }
        return owner.subscribe(key, listener);
    }, [enabled, key, lifetime, owner]);
    return React.useSyncExternalStore(subscribe, read, read);
}
