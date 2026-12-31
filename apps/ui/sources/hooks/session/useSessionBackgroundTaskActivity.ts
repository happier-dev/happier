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

/**
 * The durable background-task records for one session, refreshed on the session's own live pointer.
 *
 * **Why a fetch and not a subscription.** Background tasks have no headline: the CLI's ledger owns
 * liveness in memory and only the outcome is durable (PLAN §4.9), so the records themselves are the
 * roster. What the session DOES carry live is the runtime-activity projection — `state`, `count`
 * and a monotonic `revision` — which advances exactly when a task starts or ends. That revision is
 * the invalidation pointer, so this costs one request per transition rather than a poll, and a
 * session with no background work never fetches at all.
 *
 * **Last-known-good is preserved.** A refresh keeps the previous records on screen until the newer
 * page resolves, so a roster never flashes empty while a task transitions. A surface that opens
 * later starts from what a mounted one already read: the composer chip counts these tasks, so the
 * popover it opens must not claim there are none until its own read of the same pages resolves.
 */

export type SessionBackgroundTaskActivity = Readonly<{
    records: readonly SessionBackgroundTaskRecordV1[];
    recordByTaskId: ReadonlyMap<string, SessionBackgroundTaskRecordV1>;
    /** The first read has not settled, so an empty `records` is not yet an answer. */
    isLoading: boolean;
}>;

type BackgroundTaskSnapshot = Readonly<{
    sessionId: string;
    records: readonly SessionBackgroundTaskRecordV1[];
    settled: boolean;
}>;

const NO_RECORDS: readonly SessionBackgroundTaskRecordV1[] = Object.freeze([]);
const NO_RECORDS_BY_TASK_ID: ReadonlyMap<string, SessionBackgroundTaskRecordV1> = new Map();

export const EMPTY_SESSION_BACKGROUND_TASK_ACTIVITY: SessionBackgroundTaskActivity = Object.freeze({
    records: NO_RECORDS,
    recordByTaskId: NO_RECORDS_BY_TASK_ID,
    isLoading: false,
});

const LOADING_SESSION_BACKGROUND_TASK_ACTIVITY: SessionBackgroundTaskActivity = Object.freeze({
    ...EMPTY_SESSION_BACKGROUND_TASK_ACTIVITY,
    isLoading: true,
});

type MountedInventory = {
    readers: number;
    records: readonly SessionBackgroundTaskRecordV1[] | null;
    pendingRead: Readonly<{ key: string; records: Promise<readonly SessionBackgroundTaskRecordV1[]> }> | null;
};

/**
 * The newest records any mounted reader holds, per session.
 *
 * Kept only while a reader is mounted: that reader refreshes them on every transition, and without
 * one they would go stale unnoticed.
 */
const mountedInventoryBySessionId = new Map<string, MountedInventory>();

function readMountedInventory(sessionId: string): MountedInventory {
    return mountedInventoryBySessionId.get(sessionId) ?? { readers: 0, records: null, pendingRead: null };
}

function retainMountedInventory(sessionId: string): () => void {
    const inventory = readMountedInventory(sessionId);
    inventory.readers += 1;
    mountedInventoryBySessionId.set(sessionId, inventory);
    return () => {
        inventory.readers -= 1;
        if (inventory.readers === 0) mountedInventoryBySessionId.delete(sessionId);
    };
}

/**
 * Read the session's records, joining a read that is already pending for the same `key`.
 *
 * The key names the transition and the connection the read answers for, so a newer one supersedes a
 * pending read: the older page can then no longer replace the newer records.
 */
function refreshMountedInventory(
    sessionId: string,
    key: string,
): Promise<readonly SessionBackgroundTaskRecordV1[]> {
    const inventory = readMountedInventory(sessionId);
    if (inventory.pendingRead?.key === key) return inventory.pendingRead.records;
    const records = listSessionBackgroundTaskRecords({ sessionId }).then((next) => {
        if (inventory.pendingRead === pendingRead) inventory.records = next;
        return next;
    }).finally(() => {
        if (inventory.pendingRead === pendingRead) inventory.pendingRead = null;
    });
    const pendingRead: MountedInventory['pendingRead'] = { key, records };
    inventory.pendingRead = pendingRead;
    return records;
}

function readInitialSnapshot(sessionId: string): BackgroundTaskSnapshot {
    const { records } = readMountedInventory(sessionId);
    return { sessionId, records: records ?? NO_RECORDS, settled: records !== null };
}

export function useSessionBackgroundTaskActivity(params: Readonly<{
    sessionId: string;
    /**
     * The session's runtime-activity projection revision. A transition or socket reconnect
     * invalidates the inventory without polling.
     */
    activityRevision?: number | null;
    /**
     * Whether any runtime activity has EVER been projected for this session.
     *
     * A session whose projection has never left the zero baseline has no background work and no
     * record to read, so it must not spend a request discovering that.
     */
    hasEverBeenActive?: boolean;
    enabled?: boolean;
}>): SessionBackgroundTaskActivity {
    const { activityRevision, sessionId } = params;
    const connectionGeneration = useSocketStatus().lastConnectedAt;
    const enabled = params.enabled !== false
        && sessionId.trim().length > 0
        && params.hasEverBeenActive !== false;

    const [snapshot, setSnapshot] = React.useState<BackgroundTaskSnapshot>(() => readInitialSnapshot(sessionId));
    // Last-known records belong to the session that supplied them. A route change cannot
    // borrow the previous session's inventory while its own read is pending or failed.
    const current = snapshot.sessionId === sessionId ? snapshot : readInitialSnapshot(sessionId);
    const records = enabled ? current.records : NO_RECORDS;
    const isLoading = enabled && !current.settled;

    React.useEffect(() => (enabled ? retainMountedInventory(sessionId) : undefined), [enabled, sessionId]);

    React.useEffect(() => {
        if (!enabled) {
            setSnapshot((previous) => (
                previous.sessionId === sessionId && previous.records.length === 0 && !previous.settled
                    ? previous
                    : { sessionId, records: NO_RECORDS, settled: false }
            ));
            return undefined;
        }
        const settle = (next: readonly SessionBackgroundTaskRecordV1[] | null) => {
            setSnapshot((previous) => {
                const base = previous.sessionId === sessionId ? previous : readInitialSnapshot(sessionId);
                // Referential stability: an unchanged page must hand back the previous array so the
                // merge below it, and every memoized row under that, sees no change at all.
                const settledRecords = next === null || areBackgroundTaskRecordsEquivalent(base.records, next)
                    ? base.records
                    : next;
                return previous === base && base.settled && settledRecords === base.records
                    ? previous
                    : { sessionId, records: settledRecords, settled: true };
            });
        };
        let cancelled = false;
        void refreshMountedInventory(sessionId, `${activityRevision ?? ''}:${connectionGeneration ?? ''}`)
            .then((next) => {
                if (cancelled) return;
                settle(next);
            })
            .catch(() => {
                if (cancelled) return;
                settle(null);
                // No private payloads or credentials in the default-visible failure signal.
                console.warn('[SYNC] Background task inventory refresh failed; retaining last-known records');
            });
        return () => {
            cancelled = true;
        };
    }, [activityRevision, connectionGeneration, enabled, sessionId]);

    return React.useMemo(() => {
        if (records.length === 0) {
            return isLoading ? LOADING_SESSION_BACKGROUND_TASK_ACTIVITY : EMPTY_SESSION_BACKGROUND_TASK_ACTIVITY;
        }
        const recordByTaskId = new Map<string, SessionBackgroundTaskRecordV1>();
        for (const record of records) recordByTaskId.set(record.taskId, record);
        return { records, recordByTaskId, isLoading };
    }, [isLoading, records]);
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

/**
 * Whether two fetched pages describe the same tasks in the same state.
 *
 * Compares the fields a surface can actually see. A deep structural compare would also be correct,
 * but it would treat a re-serialised identical record as a change, and every roster row is memoized
 * on identity.
 */
function areBackgroundTaskRecordsEquivalent(
    left: readonly SessionBackgroundTaskRecordV1[],
    right: readonly SessionBackgroundTaskRecordV1[],
): boolean {
    if (left === right) return true;
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
        const a = left[index]!;
        const b = right[index]!;
        if (
            a.taskId !== b.taskId
            || a.status !== b.status
            || a.kind !== b.kind
            || a.label !== b.label
            || a.summary !== b.summary
            || a.startedAt !== b.startedAt
            || a.endedAt !== b.endedAt
            || a.updatedAt !== b.updatedAt
        ) return false;
    }
    return true;
}
