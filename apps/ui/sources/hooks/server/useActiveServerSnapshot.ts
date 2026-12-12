import * as React from 'react';

import {
    getActiveServerSnapshot,
    subscribeActiveServer,
    type ActiveServerSnapshot,
} from '@/sync/domains/server/serverRuntime';

const emptyActiveServerSnapshot: ActiveServerSnapshot = Object.freeze({
    serverId: '',
    serverUrl: '',
    generation: 0,
});
const noopSubscribe = () => () => {};
const getEmptyActiveServerSnapshot = () => emptyActiveServerSnapshot;

const listeners = new Set<() => void>();
let currentSnapshot: ActiveServerSnapshot | null = null;
let stopUpstream: (() => void) | null = null;

function readActiveServerSnapshotSafe(): ActiveServerSnapshot {
    try {
        return getActiveServerSnapshot();
    } catch {
        return emptyActiveServerSnapshot;
    }
}

function getActiveServerSnapshotForStore(): ActiveServerSnapshot {
    if (stopUpstream !== null && currentSnapshot !== null) {
        return currentSnapshot;
    }
    return readActiveServerSnapshotSafe();
}

function subscribeSharedActiveServer(listener: () => void): () => void {
    if (stopUpstream === null) {
        stopUpstream = subscribeActiveServer((published?: ActiveServerSnapshot) => {
            const next = published ?? readActiveServerSnapshotSafe();
            if (Object.is(currentSnapshot, next)) return;
            currentSnapshot = next;
            for (const notify of [...listeners]) notify();
        });
        currentSnapshot = readActiveServerSnapshotSafe();
    }
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && stopUpstream !== null) {
            const stop = stopUpstream;
            stopUpstream = null;
            currentSnapshot = null;
            stop();
        }
    };
}

export function useActiveServerSnapshot(enabled = true): ActiveServerSnapshot {
    return React.useSyncExternalStore(
        enabled ? subscribeSharedActiveServer : noopSubscribe,
        enabled ? getActiveServerSnapshotForStore : getEmptyActiveServerSnapshot,
        enabled ? getActiveServerSnapshotForStore : getEmptyActiveServerSnapshot,
    );
}
