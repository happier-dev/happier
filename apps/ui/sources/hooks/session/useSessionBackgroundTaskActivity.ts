import * as React from 'react';

import type { SessionBackgroundTaskRecordV1 } from '@happier-dev/protocol';

import {
    readBackgroundTaskEntryTaskId,
    readBackgroundTaskLaunches,
    type BackgroundTaskLaunch,
} from '@/sync/domains/session/agentActivity';
import type { Message } from '@/sync/domains/messages/messageTypes';
import { listSessionBackgroundTaskRecords } from '@/sync/domains/sessionActivity/sessionBackgroundTaskRecords';
import { useSocketStatus } from '@/sync/domains/state/storage';

import { reconcileStableRows } from './reconcileStableRows';

export type SessionBackgroundTaskActivity = Readonly<{
    records: readonly SessionBackgroundTaskRecordV1[];
    recordByTaskId: ReadonlyMap<string, SessionBackgroundTaskRecordV1>;
    /** The first read has not settled, so an empty `records` is not yet an answer. */
    isLoading: boolean;
}>;

const NO_RECORDS: readonly SessionBackgroundTaskRecordV1[] = Object.freeze([]);

export const EMPTY_SESSION_BACKGROUND_TASK_ACTIVITY: SessionBackgroundTaskActivity = Object.freeze({
    records: NO_RECORDS,
    recordByTaskId: new Map(),
    isLoading: false,
});

const LOADING_SESSION_BACKGROUND_TASK_ACTIVITY: SessionBackgroundTaskActivity = Object.freeze({
    ...EMPTY_SESSION_BACKGROUND_TASK_ACTIVITY,
    isLoading: true,
});

type MountedInventory = {
    snapshot: SessionBackgroundTaskActivity;
    listeners: Set<() => void>;
    pendingRead: Readonly<{ key: string }> | null;
};

const mountedInventoryBySessionId = new Map<string, MountedInventory>();

function subscribeToMountedInventory(sessionId: string, listener: () => void): () => void {
    let inventory = mountedInventoryBySessionId.get(sessionId);
    if (!inventory) {
        inventory = {
            snapshot: LOADING_SESSION_BACKGROUND_TASK_ACTIVITY,
            listeners: new Set(),
            pendingRead: null,
        };
        mountedInventoryBySessionId.set(sessionId, inventory);
    }

    const { listeners } = inventory;
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) mountedInventoryBySessionId.delete(sessionId);
    };
}

function readTaskId(record: SessionBackgroundTaskRecordV1): string {
    return record.taskId;
}

function refreshMountedInventory(sessionId: string, key: string): void {
    const inventory = mountedInventoryBySessionId.get(sessionId);
    if (!inventory || inventory.pendingRead?.key === key) return;

    const pendingRead = { key };
    inventory.pendingRead = pendingRead;
    const settle = (next: readonly SessionBackgroundTaskRecordV1[] | null) => {
        if (inventory.pendingRead !== pendingRead || inventory.listeners.size === 0) return;
        inventory.pendingRead = null;

        const previous = inventory.snapshot;
        const records = next === null ? previous.records : reconcileStableRows(previous.records, next, readTaskId);
        if (next === null) console.warn('[SYNC] Background task inventory refresh failed; retaining last-known records');
        if (!previous.isLoading && records === previous.records) return;

        if (records.length === 0) {
            inventory.snapshot = EMPTY_SESSION_BACKGROUND_TASK_ACTIVITY;
        } else {
            const recordByTaskId = new Map<string, SessionBackgroundTaskRecordV1>();
            for (const record of records) recordByTaskId.set(record.taskId, record);
            inventory.snapshot = { records, recordByTaskId, isLoading: false };
        }
        for (const listener of inventory.listeners) listener();
    };

    void listSessionBackgroundTaskRecords({ sessionId }).then(settle, () => settle(null));
}

/**
 * The durable background-task inventory, shared by every mounted reader of a session.
 * The session's runtime-activity revision and reconnect trigger refreshes without polling.
 * A newly mounted reader can also refresh after a record write that lagged the live revision,
 * publishing the result to all readers. Keep the last settled snapshot visible during a refresh.
 */
export function useSessionBackgroundTaskActivity(params: Readonly<{
    sessionId: string;
    activityRevision?: number | null;
    hasEverBeenActive?: boolean;
    enabled?: boolean;
}>): SessionBackgroundTaskActivity {
    const { activityRevision, sessionId } = params;
    const connectionGeneration = useSocketStatus().lastConnectedAt;
    const enabled = params.enabled !== false
        && sessionId.trim().length > 0
        && params.hasEverBeenActive !== false;

    const subscribe = React.useCallback((listener: () => void) => (
        enabled ? subscribeToMountedInventory(sessionId, listener) : () => {}
    ), [enabled, sessionId]);
    const getSnapshot = React.useCallback(() => (
        enabled
            ? mountedInventoryBySessionId.get(sessionId)?.snapshot ?? LOADING_SESSION_BACKGROUND_TASK_ACTIVITY
            : EMPTY_SESSION_BACKGROUND_TASK_ACTIVITY
    ), [enabled, sessionId]);
    const activity = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

    React.useEffect(() => {
        if (enabled) refreshMountedInventory(sessionId, `${activityRevision ?? ''}:${connectionGeneration ?? ''}`);
    }, [activityRevision, connectionGeneration, enabled, sessionId]);

    return activity;
}

/** Everything a background-task detail may state: the attested record, plus where its output is. */
export type SessionBackgroundTaskRow = Readonly<{
    record: SessionBackgroundTaskRecordV1;
    /** The transcript card that launched it, when this client holds the message. */
    launch: BackgroundTaskLaunch | null;
}>;

const EMPTY_BACKGROUND_TASK_LAUNCHES: ReadonlyMap<string, BackgroundTaskLaunch> = new Map();

/**
 * Resolve a roster entry id to the background task behind it, joined to its launching `Bash` card.
 *
 * One stable identity for the life of the host, read through a ref: a resolver that changed with
 * the records would re-render every memoized roster row whenever any one task moved.
 */
export function useSessionBackgroundTaskRowResolver(params: Readonly<{
    activity: SessionBackgroundTaskActivity;
    messages: readonly Message[];
}>): (entryId: string) => SessionBackgroundTaskRow | null {
    const { activity, messages } = params;
    // Only scanned when there is a background task to link; a session without one pays nothing.
    const launchByTaskId = React.useMemo(
        () => (activity.records.length > 0
            ? readBackgroundTaskLaunches(messages)
            : EMPTY_BACKGROUND_TASK_LAUNCHES),
        [activity.records.length, messages],
    );

    const lookupRef = React.useRef({ recordByTaskId: activity.recordByTaskId, launchByTaskId });
    lookupRef.current = { recordByTaskId: activity.recordByTaskId, launchByTaskId };

    return React.useCallback((entryId: string): SessionBackgroundTaskRow | null => {
        const taskId = readBackgroundTaskEntryTaskId(entryId);
        if (taskId === null) return null;
        const lookup = lookupRef.current;
        const record = lookup.recordByTaskId.get(taskId);
        if (!record) return null;
        return { record, launch: lookup.launchByTaskId.get(taskId) ?? null };
    }, []);
}
