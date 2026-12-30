import {
    normalizeSessionAddress,
    sessionAddressKey,
    type SessionAddress,
} from '@/sync/domains/session/sessionAddress';
import { ExecutionRunSessionUpdateStateSchema, type ExecutionRunPublicState, type ExecutionRunSessionUpdateState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1, ExecutionRunMachineActivityEphemeralV1Schema } from '@happier-dev/protocol/execution/runs/activityV1';
import { isExecutionRunTerminalStatus } from '@happier-dev/protocol/execution/runs/waitForTerminal';
import type { DaemonExecutionRunEntry } from '@happier-dev/protocol/daemon/executionRuns';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { keepKnownRunDetails } from './executionRunActivityState';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeAccountChange, subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';

/**
 * What the producer knows about the notification.
 *
 * `runId` is present when the producer observed one exact Run — the wire
 * `execution-run-updated` ephemeral carries the Run, and every Run mutation
 * names its target. One-Run consumers ignore sibling activity. `null` means the
 * notification requires address-level catch-up.
 */
export type ExecutionRunActivityNotification = Readonly<{
    runId: string | null;
    /** A detached journal changed; only the open exact Run needs its contents. */
    transcriptChanged?: true;
    /** Sanitized state from a validated Session socket update. */
    state?: ExecutionRunSessionUpdateState;
    /** Only a validated Session socket update can prove terminal settlement. */
    terminal?: true;
    /** A settled list found a known running occurrence had ended. The roster has already applied it. */
    source?: 'roster';
}>;

type Listener = (notification: ExecutionRunActivityNotification) => void;

const UNKNOWN_RUN_NOTIFICATION: ExecutionRunActivityNotification = Object.freeze({ runId: null });

export type ExecutionRunActivityAddress = SessionAddress | Readonly<{ serverId: string; machineId: string }>;
function activityAddressKey(address: ExecutionRunActivityAddress): string {
    return 'sessionId' in address ? sessionAddressKey(address) : JSON.stringify(['machine', address.serverId, address.machineId]);
}
function normalizeActivityAddress(address: ExecutionRunActivityAddress): ExecutionRunActivityAddress | null {
    if ('sessionId' in address) return normalizeSessionAddress(address.serverId, address.sessionId);
    const serverId = address.serverId.trim();
    const machineId = address.machineId.trim();
    return serverId && machineId ? { serverId, machineId } : null;
}
const listenersByAddress = new Map<string, { address: ExecutionRunActivityAddress; listeners: Map<Listener, string | undefined> }>();

const EMPTY_RUNNING_RUNS: readonly ExecutionRunPublicState[] = Object.freeze([]);
export type RunningExecutionRunRosterSnapshot = Readonly<{
    /** The Session's running Runs. */
    runs: readonly ExecutionRunPublicState[];
    /**
     * The Session's finished Runs, from the same list answer. The list outlives the Session's own process: it is
     * the one place that says how a Run ended when that process was gone before it could write it down.
     */
    finishedRuns: readonly ExecutionRunPublicState[];
    /** Whether the last settled list held any Run (any status): the Session's historical Run support. */
    hasRuns: boolean;
    loading: boolean;
    failed: boolean;
    /** Nobody could be asked (the Session or its computer is away): `runs` is empty, but nothing is known about past Runs. */
    unreachable?: true;
}>;
const UNREAD_ROSTER: RunningExecutionRunRosterSnapshot = Object.freeze({ runs: EMPTY_RUNNING_RUNS, finishedRuns: EMPTY_RUNNING_RUNS, hasRuns: false, loading: true, failed: false });
const EMPTY_ROSTER: RunningExecutionRunRosterSnapshot = Object.freeze({ runs: EMPTY_RUNNING_RUNS, finishedRuns: EMPTY_RUNNING_RUNS, hasRuns: false, loading: false, failed: false });
/** Reads the Session's listed Runs (every status); `unreachable` when nobody is there to ask, `null` when the read failed. */
type RosterRead = () => Promise<readonly ExecutionRunPublicState[] | 'unreachable' | null>;
type Roster = {
    snapshot: RunningExecutionRunRosterSnapshot;
    listeners: Set<() => void>;
    read: RosterRead;
    request: object | null;
    invalidated: boolean;
    dispose: () => void;
};

// Demanded projections only: the host list remains authoritative. Every mounted
// consumer of one address shares its read and immutable snapshot; the last
// subscriber releases it, and a later mount starts with a new baseline.
const rostersBySessionAddress = new Map<string, Roster>();

/** Unchanged Runs keep their object, and an unchanged list keeps its array. */
function reconcileRuns(previous: readonly ExecutionRunPublicState[], runs: readonly ExecutionRunPublicState[]): readonly ExecutionRunPublicState[] {
    if (runs === previous) return previous;
    const previousById = new Map(previous.map((run) => [run.runId, run]));
    const next = runs.map((run) => {
        const known = previousById.get(run.runId);
        return known && (known === run || sameStrictJsonValue(known, run, { omitUndefinedObjectMembers: true })) ? known : run;
    });
    if (next.length === previous.length && next.every((run, index) => run === previous[index])) return previous;
    return next.length > 0 ? next : EMPTY_RUNNING_RUNS;
}

function publishRoster(roster: Roster, status: Readonly<{ loading: boolean; failed: boolean; unreachable?: true }>, runs = roster.snapshot.runs,
    hasRuns = roster.snapshot.hasRuns, finishedRuns = roster.snapshot.finishedRuns): void {
    const previous = roster.snapshot;
    const nextRuns = reconcileRuns(previous.runs, runs);
    const nextFinished = reconcileRuns(previous.finishedRuns, finishedRuns);
    if (nextRuns === previous.runs && nextFinished === previous.finishedRuns && hasRuns === previous.hasRuns
        && status.loading === previous.loading && status.failed === previous.failed && status.unreachable === previous.unreachable) return;
    roster.snapshot = { ...status, hasRuns, runs: nextRuns, finishedRuns: nextFinished };
    for (const listener of [...roster.listeners]) listener();
}

function findKnownRun(roster: Roster, runId: string): ExecutionRunPublicState | undefined {
    return roster.snapshot.runs.find(run => run.runId === runId) ?? roster.snapshot.finishedRuns.find(run => run.runId === runId);
}

function applyRunState(roster: Roster, update: ExecutionRunPublicState): void {
    const state = keepKnownRunDetails(update, findKnownRun(roster, update.runId));
    const previous = roster.snapshot.runs;
    const index = previous.findIndex(run => run.runId === state.runId);
    const runs = previous.slice();
    if (state.status !== 'running') {
        if (index >= 0) runs.splice(index, 1);
    } else if (index >= 0 && previous[index]?.startedAtMs === state.startedAtMs) {
        runs[index] = state;
    } else {
        if (index >= 0) runs.splice(index, 1);
        runs.push(state);
        runs.sort((left, right) => right.startedAtMs - left.startedAtMs || left.runId.localeCompare(right.runId));
    }
    const otherFinished = roster.snapshot.finishedRuns.filter(run => run.runId !== state.runId);
    publishRoster(roster, { loading: false, failed: false }, runs, true,
        state.status !== 'running' ? [state, ...otherFinished] : otherFinished);
}

function refreshRoster(address: SessionAddress, roster: Roster): void {
    const key = sessionAddressKey(address);
    if (rostersBySessionAddress.get(key) !== roster) return;
    if (roster.request) {
        roster.invalidated = true;
        return;
    }
    const request = {};
    roster.request = request;
    roster.invalidated = false;
    const snapshotBeforeRead = roster.snapshot;
    const wasSuperseded = () => roster.invalidated && roster.snapshot !== snapshotBeforeRead;
    void (async () => {
        try {
            const listed = await roster.read();
            if (rostersBySessionAddress.get(key) !== roster || roster.request !== request) return;
            if (wasSuperseded()) return;
            if (listed === 'unreachable') {
                publishRoster(roster, { loading: false, failed: false, unreachable: true }, EMPTY_RUNNING_RUNS, false);
                return;
            }
            // A failed/unavailable read cannot prove that the last-known runs
            // finished. Reconnect, activity or explicit refresh will catch up.
            if (listed === null) {
                publishRoster(roster, { loading: false, failed: true });
                return;
            }
            const previouslyRunning = roster.snapshot.runs;
            const finished = listed.filter(run => run.status !== 'running');
            publishRoster(roster, { loading: false, failed: false }, listed.filter(run => run.status === 'running'),
                listed.length > 0, finished);
            // A detached host can end without a terminal socket update. Wake only
            // exact readers of a Run the list just moved from running to terminal.
            if (previouslyRunning.length > 0 && finished.length > 0) {
                const previousById = new Map(previouslyRunning.map(run => [run.runId, run]));
                for (const run of finished) {
                    const previous = previousById.get(run.runId);
                    if (previous?.startedAtMs === run.startedAtMs && previous.callId === run.callId) {
                        notifyExecutionRunActivity(address, { runId: run.runId, source: 'roster' });
                    }
                }
            }
        } catch {
            if (rostersBySessionAddress.get(key) === roster && roster.request === request && !wasSuperseded()) {
                publishRoster(roster, { loading: false, failed: true });
            }
        } finally {
            if (rostersBySessionAddress.get(key) === roster && roster.request === request) {
                roster.request = null;
                if (roster.invalidated) refreshRoster(address, roster);
            }
        }
    })();
}

export function readRunningExecutionRunRoster(address: SessionAddress | null): readonly ExecutionRunPublicState[] {
    return readRunningExecutionRunRosterSnapshot(address).runs;
}

export function readRunningExecutionRunRosterSnapshot(address: SessionAddress | null): RunningExecutionRunRosterSnapshot {
    return address ? rostersBySessionAddress.get(sessionAddressKey(address))?.snapshot ?? UNREAD_ROSTER : EMPTY_ROSTER;
}

export function refreshRunningExecutionRunRoster(address: SessionAddress): void {
    const key = sessionAddressKey(address);
    const roster = rostersBySessionAddress.get(key);
    if (roster) refreshRoster(address, roster);
}

/** An exact read can find a Run finished whose last Session socket update never arrived. */
export function settleObservedFinishedRun(address: SessionAddress, state: ExecutionRunPublicState): void {
    const roster = rostersBySessionAddress.get(sessionAddressKey(address));
    if (!roster || !roster.snapshot.runs.some(run => run.runId === state.runId && run.startedAtMs === state.startedAtMs
        && run.callId === state.callId)) return;
    if (roster.request) roster.invalidated = true;
    applyRunState(roster, state);
}

export function subscribeRunningExecutionRunRoster(
    address: SessionAddress,
    listener: () => void,
    read: RosterRead,
    /**
     * True only when this reader is proven to receive the Session's live Run
     * hints (`execution-run-updated`). The server withholds them from finite
     * publication recipients, whose only wake is a published content page.
     * Absent or false keeps those pages as a re-read.
     */
    receivesLiveRunActivity?: () => boolean,
): () => void {
    const key = sessionAddressKey(address);
    let roster = rostersBySessionAddress.get(key);
    if (!roster) {
        const created: Roster = {
            snapshot: UNREAD_ROSTER, listeners: new Set(), read,
            request: null, invalidated: false, dispose: () => {},
        };
        roster = created;
        rostersBySessionAddress.set(key, created);
        const unsubscribeActivity = subscribeExecutionRunActivity(address, ({ state, source }) => {
            if (source === 'roster') return;
            // An unsequenced frame cannot establish the ordering of an
            // outstanding List response. Catch up across that boundary.
            if (!state || created.request || created.snapshot.failed || created.snapshot.unreachable || receivesLiveRunActivity?.() !== true) {
                refreshRoster(address, created);
                return;
            }
            const known = findKnownRun(created, state.runId);
            applyRunState(created, state);
            // Only the list names a Run this roster has not seen yet.
            if (!known) refreshRoster(address, created);
        });
        const unsubscribeCatchUp = subscribeHomeAccountChange((event) => {
            // Exact unrelated pages cannot change this Session's admission.
            // Own-Session and coarse wakes may change access/publication, even
            // when live Run ephemerals are correctly suppressed for the reader.
            if (event.entityIds !== undefined && !event.entityIds.includes(address.sessionId)) return;
            // Own-Session content pages (messages, metadata, agent state) arrive
            // throughout a turn. A reader that receives live Run hints is already
            // told about Run changes (and catches up on reconnect), so its content
            // pages read nothing. Collaborators keep them: a published page is
            // their only signal that a Run became visible or changed.
            if (event.changeKinds?.length && event.changeKinds.every(kind => kind === 'session')
                && receivesLiveRunActivity?.() === true) return;
            if (areServerProfileIdentifiersEquivalent(event.serverId, address.serverId)) refreshRoster(address, created);
        }, { reconnect: 'refresh' });
        const unsubscribeCredentials = subscribeHomeCredentialChange((event) => {
            if (!areServerProfileIdentifiersEquivalent(event.serverId, address.serverId)) return;
            // The existing credential owner retires Account data synchronously.
            // An old request may finish, but can no longer publish its rows.
            created.request = null;
            created.invalidated = false;
            publishRoster(created, { loading: false, failed: true }, EMPTY_RUNNING_RUNS, false, EMPTY_RUNNING_RUNS);
            if (event.kind === 'credentials_set') refreshRoster(address, created);
        });
        created.dispose = () => {
            unsubscribeActivity();
            unsubscribeCatchUp();
            unsubscribeCredentials();
        };
    }
    const current = roster;
    current.listeners.add(listener);
    if (current.listeners.size === 1) refreshRoster(address, current);
    return () => {
        current.listeners.delete(listener);
        if (current.listeners.size > 0 || rostersBySessionAddress.get(key) !== current) return;
        rostersBySessionAddress.delete(key);
        current.dispose();
    };
}

export function notifyExecutionRunActivity(
    address: ExecutionRunActivityAddress,
    notification: ExecutionRunActivityNotification = UNKNOWN_RUN_NOTIFICATION,
): void {
    const normalizedAddress = normalizeActivityAddress(address);
    if (!normalizedAddress) return;

    const listeners = listenersByAddress.get(activityAddressKey(normalizedAddress))?.listeners;
    if (!listeners || listeners.size === 0) return;

    // Defensive copy: listeners may add/remove subscriptions while handling the notification.
    for (const [listener, transcriptRunId] of Array.from(listeners)) {
        if (notification.transcriptChanged && transcriptRunId !== notification.runId) continue;
        try {
            listener(notification);
        } catch {
            // ignore listener errors
        }
    }
}

/**
 * Both Home sockets normalize Run activity here. Machine activity carries
 * identity only. Session updates can carry sanitized Run state.
 */
export function notifyExecutionRunActivityFromUpdate(
    serverId: string | null | undefined,
    update: unknown,
): void {
    if (update && typeof update === 'object' && 'machineId' in update) {
        const parsed = ExecutionRunMachineActivityEphemeralV1Schema.safeParse(update);
        if (parsed.success && typeof serverId === 'string') {
            const { type, machineId, runId } = parsed.data;
            notifyExecutionRunActivity({ serverId, machineId }, type === EXECUTION_RUN_MACHINE_TRANSCRIPT_UPDATED_TYPE_V1
                ? { runId, transcriptChanged: true }
                : { runId });
        }
        return;
    }
    if (!update || typeof update !== 'object'
        || !('type' in update) || update.type !== 'execution-run-updated'
        || !('sessionId' in update) || typeof update.sessionId !== 'string') return;
    const address = normalizeSessionAddress(serverId, update.sessionId);
    if (!address) return;
    const run = 'run' in update ? update.run : null;
    const runId = run && typeof run === 'object' && 'runId' in run && typeof run.runId === 'string'
        ? run.runId.trim() || null : null;
    if (!listenersByAddress.has(activityAddressKey(address))) return;
    const parsed = ExecutionRunSessionUpdateStateSchema.safeParse(run);
    const state = parsed.success && parsed.data.runId === runId ? parsed.data : undefined;
    notifyExecutionRunActivity(address, { runId, ...(state ? { state } : {}),
        ...(state && isExecutionRunTerminalStatus(state.status) ? { terminal: true } : {}) });
}

/** Ephemerals have no replay cursor: every connection catches up demanded addresses. */
export function notifyExecutionRunActivityReconnect(serverId: string): void {
    for (const { address } of [...listenersByAddress.values()]) {
        if (areServerProfileIdentifiersEquivalent(address.serverId, serverId)) notifyExecutionRunActivity(address);
    }
}

export function subscribeExecutionRunActivity(address: ExecutionRunActivityAddress, listener: Listener, transcriptRunId?: string): () => void {
    const normalizedAddress = normalizeActivityAddress(address);
    if (!normalizedAddress) return () => {};

    const key = activityAddressKey(normalizedAddress);
    const entry = listenersByAddress.get(key) ?? { address: normalizedAddress, listeners: new Map<Listener, string | undefined>() };
    entry.listeners.set(listener, transcriptRunId);
    listenersByAddress.set(key, entry);

    return () => {
        const current = listenersByAddress.get(key);
        if (!current) return;
        current.listeners.delete(listener);
        if (current.listeners.size === 0) {
            listenersByAddress.delete(key);
        }
    };
}

/** Machine inventory supplies the attached Run identities. Their Sessions publish completion. */
export function subscribeAttachedMachineRunCompletion(
    serverId: string,
    runningRuns: readonly Pick<DaemonExecutionRunEntry, 'happySessionId' | 'runId'>[],
    onCompletion: () => void,
): () => void {
    const runIdsBySession = new Map<string, Set<string>>();
    for (const { happySessionId, runId } of runningRuns) {
        if (!happySessionId) continue;
        const runIds = runIdsBySession.get(happySessionId);
        if (runIds) runIds.add(runId);
        else runIdsBySession.set(happySessionId, new Set([runId]));
    }

    const unsubscribe = Array.from(runIdsBySession, ([sessionId, runIds]) =>
        subscribeExecutionRunActivity({ serverId, sessionId }, ({ runId, terminal }) => {
            if (terminal && runId !== null && runIds.has(runId)) onCompletion();
        }));
    return () => { for (const stop of unsubscribe) stop(); };
}
