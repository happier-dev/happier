import * as React from 'react';
import { isExecutionRunActive, type ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';

import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
import { normalizeSessionAddress, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { getActiveServerSnapshot, subscribeActiveServer } from '@/sync/domains/server/serverRuntime';
import { sessionExecutionRunList, type SessionExecutionRunListResult } from '@/sync/ops/sessionExecutionRuns';
import { storage } from '@/sync/domains/state/storage';
import { findSessionListLookupSession } from '@/sync/domains/session/listing/sessionListLookupState';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { isExecutionRunTargetUnavailable } from '@/sync/runtime/executionRuns/executionRunHeaderReads';
import {
    readRunningExecutionRunRosterSnapshot,
    refreshRunningExecutionRunRoster,
    subscribeRunningExecutionRunRoster,
    type RunningExecutionRunRosterSnapshot,
} from '@/sync/runtime/executionRuns/executionRunActivityBus';

export function resolveRunningExecutionRunsFromListResult(
    result: SessionExecutionRunListResult,
): readonly ExecutionRunPublicState[] {
    if (!('runs' in result)) return [];
    return result.runs.filter((run) => run.status === 'running');
}

/** Every demanded roster uses the same admitted list reader, including Inbox Follow sources and Run support. */
async function readSessionExecutionRunList(address: SessionAddress): Promise<readonly ExecutionRunPublicState[] | 'unreachable' | null> {
    const result = await sessionExecutionRunList(address.sessionId, {}, { serverId: address.serverId });
    // The list response is a loose object, so `ok === false` does not narrow `errorCode`.
    if (result.ok === false) {
        return isExecutionRunTargetUnavailable(typeof result.errorCode === 'string' ? result.errorCode : null) ? 'unreachable' : null;
    }
    return 'runs' in result ? result.runs : [];
}

export async function readSessionRunningExecutionRuns(address: SessionAddress): Promise<readonly ExecutionRunPublicState[] | null> {
    const listed = await readSessionExecutionRunList(address);
    return listed === 'unreachable' ? [] : listed === null ? null : listed.filter((run) => run.status === 'running');
}

/**
 * The Home sends live `execution-run-updated` hints to the Session's owner; a
 * collaborator (finite publication recipient) gets none until the Run's output
 * is published. Only a locally known owner row proves the push path.
 */
export function receivesSessionLiveRunActivity(address: SessionAddress): boolean {
    const state = storage.getState();
    const direct = state.sessions[address.sessionId];
    const session = findSessionListLookupSession(state, address)?.session
        ?? (direct && areServerProfileIdentifiersEquivalent(direct.serverId ?? getActiveServerSnapshot().serverId, address.serverId)
            ? direct : undefined);
    return session !== undefined && isSessionAccessOwner(session.access, session.accessLevel);
}

/** Every demanded roster subscribes through this one source: the list reader and its live-delivery fact. */
export function subscribeSessionRunningExecutionRunRoster(address: SessionAddress, listener: () => void): () => void {
    return subscribeRunningExecutionRunRoster(address, listener, () => readSessionExecutionRunList(address),
        () => receivesSessionLiveRunActivity(address));
}

type SessionRunRosterParams = Readonly<{
    sessionId: string;
    serverId?: string | null;
    enabled: boolean;
    refreshKey?: unknown;
}>;

/** The Session's running Runs and nothing else: finished ones never re-render this reader. */
export function useSessionRunningExecutionRuns(params: SessionRunRosterParams): readonly ExecutionRunPublicState[] {
    return useSessionRunRoster(params, readRunningRuns);
}

/** The Session's finished Runs, from the same shared list read. */
export function useSessionFinishedExecutionRuns(params: Omit<SessionRunRosterParams, 'refreshKey'>): readonly ExecutionRunPublicState[] {
    return useSessionRunRoster(params, readFinishedRuns);
}

/** Whether the Session's Run list has answered: until then, a Run nobody listed is unknown, not absent. */
export function useSessionRunListAnswered(params: Omit<SessionRunRosterParams, 'refreshKey'>): boolean {
    const answered = useSessionRunRoster(params, readListAnswered);
    return params.enabled && answered;
}

/** Whether nobody could list the Session's Runs (its computer is away, or the read failed): only what the Home stored of them is left. */
export function useSessionRunListUnanswered(params: Omit<SessionRunRosterParams, 'refreshKey'>): boolean {
    return useSessionRunRoster(params, readListUnanswered);
}

/** Which of these Runs only wait for the next message, as one text that changes when the answer does. */
export function useSessionWaitingRunIds(params: Omit<SessionRunRosterParams, 'refreshKey'> & Readonly<{ runIds: readonly string[] }>): string {
    const wanted = params.runIds.join(' ');
    const select = React.useCallback((snapshot: RunningExecutionRunRosterSnapshot) => {
        const ids = wanted.split(' ');
        return snapshot.runs.filter((run) => ids.includes(run.runId) && !isExecutionRunActive(run)).map((run) => run.runId).join(' ');
    }, [wanted]);
    return useSessionRunRoster(params, select);
}

const readRunningRuns = (snapshot: RunningExecutionRunRosterSnapshot) => snapshot.runs;
const readFinishedRuns = (snapshot: RunningExecutionRunRosterSnapshot) => snapshot.finishedRuns;
const readListUnanswered = (snapshot: RunningExecutionRunRosterSnapshot) => !snapshot.loading && (snapshot.failed || snapshot.unreachable === true);
const readListAnswered = (snapshot: RunningExecutionRunRosterSnapshot) => !snapshot.loading && !snapshot.failed && !snapshot.unreachable;

/** One value of the Session's shared Run roster. `select` returns a value the roster itself keeps stable. */
function useSessionRunRoster<T>(params: SessionRunRosterParams, select: (snapshot: RunningExecutionRunRosterSnapshot) => T): T {
    // Legacy unqualified callers follow the existing active-Home owner. Never
    // share a roster by raw Session id, including while the Home is unavailable.
    const explicitServerId = params.serverId?.trim() || null;
    const subscribeServer = React.useCallback((listener: () => void) => (
        explicitServerId ? () => {} : subscribeActiveServer(listener)
    ), [explicitServerId]);
    const readServer = React.useCallback(() => explicitServerId ?? getActiveServerSnapshot().serverId, [explicitServerId]);
    const serverId = React.useSyncExternalStore(subscribeServer, readServer, readServer);
    const sessionId = normalizeSessionId(params.sessionId);
    const address = React.useMemo(
        () => params.enabled ? normalizeSessionAddress(serverId, sessionId) : null,
        [params.enabled, serverId, sessionId],
    );
    const subscribe = React.useCallback((listener: () => void) => {
        if (!address) return () => {};
        return subscribeSessionRunningExecutionRunRoster(address, listener);
    }, [address]);
    const read = React.useCallback(() => select(readRunningExecutionRunRosterSnapshot(address)), [address, select]);
    const selected = React.useSyncExternalStore(subscribe, read, read);

    const previousRefresh = React.useRef({ address, key: params.refreshKey });
    React.useEffect(() => {
        const previous = previousRefresh.current;
        previousRefresh.current = { address, key: params.refreshKey };
        // A new address has already acquired its baseline in subscribe.
        if (!address || previous.address !== address || Object.is(previous.key, params.refreshKey)) return;
        refreshRunningExecutionRunRoster(address);
    }, [address, params.refreshKey]);

    return selected;
}
