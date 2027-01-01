import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { refuseActionOnSessionWithoutRequesterSignInV1, SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';

import { enqueueSessionOpenRequest } from '@/sync/api/session/sessionOpenRequestApi';
import { sync } from '@/sync/sync';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { observeServerScopedMachine } from '@/sync/domains/machines/observeServerScopedMachine';
import { resolveMachineReachability, subscribeMachineRequestReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { isPendingOutboxProjectionForIdentity } from '@/sync/engine/pending/pendingOutboxProjectionIdentity';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { buildSessionListRowLeafSubscriptionPaths, storage } from '@/sync/domains/state/storage';
import { subscribeStoragePaths } from '@/sync/domains/state/storageSubscriptions';
import { readAccountSessionControlTarget } from '@/sync/ops/sessionMachineTarget';
import { t } from '@/text';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';

type OpenedAtHome = Readonly<{ ok: true }> | ActionExecuteFailure;

type SessionAtHome = Readonly<{ account: LazyActionAccountContext; sessionId: string; machineId: string; signal?: AbortSignal }>;

/** Observe first, then let each caller read its own outcome after a Session or Machine change. */
export async function observeSessionAtHome<T>({ account, sessionId, machineId, signal }: SessionAtHome,
    read: (machine: 'unknown' | 'away' | 'present' | 'removed', signal?: AbortSignal) => T | null | Promise<T | null>,
    observeChange?: () => void,
): Promise<T> {
    const { accountLifetime, serverId } = account;
    return await withActionAccountRequestSignal(account, signal, async ended => {
        let wake = () => {};
        const changed = () => {
            observeChange?.();
            wake();
        };
        const machine = observeServerScopedMachine(serverId, machineId, changed);
        const stops = [machine.stop,
            subscribeStoragePaths([
                ['state', 'sessions', sessionId],
                ['state', 'sessionPending', sessionId],
                ...buildSessionListRowLeafSubscriptionPaths([{ serverId, sessionId }], undefined, false),
            ], changed),
            subscribeMachineRequestReachability(changed, { scope: accountLifetime.scope, machineId })];
        ended?.addEventListener('abort', changed, { once: true });
        let listed = false;
        try {
            for (;;) {
                ended?.throwIfAborted();
                const next = new Promise<void>(resolve => { wake = resolve; });
                const computer = machine.read();
                listed ||= computer !== null;
                const whereabouts = computer ? resolveMachineReachability(accountLifetime.scope, computer) === 'unreachable' ? 'away' : 'present'
                    : listed ? 'removed' : 'unknown';
                const outcome = await read(whereabouts, ended);
                ended?.throwIfAborted();
                if (outcome !== null) return outcome;
                await next;
            }
        } finally {
            ended?.removeEventListener('abort', changed);
            for (const stop of stops) stop();
        }
    });
}

/**
 * Resume through a request that waits at the Home. While the computer is there, it is done once the Session runs, its start
 * failed, its own request is held for sign-in, or nothing waits for it any more. If the computer is away or absent from the local list, the Home
 * keeps the accepted request waiting. Callers that need a running Session ask for that outcome before continuing.
 */
export async function openSessionAtHome({ account, sessionId, machineId, onAccepted, requireRunning, signal }: Readonly<{
    account: LazyActionAccountContext;
    sessionId: string;
    machineId: string;
    /** The Home took the request; the Session may start much later. */
    onAccepted: () => void;
    requireRunning?: true;
    signal?: AbortSignal;
}>): Promise<OpenedAtHome> {
    const { accountLifetime, serverId } = account;
    const readSession = () => {
        const state = storage.getState();
        return selectHomeQualifiedSession(state, sessionId, serverId, getActiveServerSnapshot().serverId)
            ?? readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId);
    };
    const readActive = async (observationSignal = signal) =>
        (await readAccountSessionControlTarget(account, sessionId, observationSignal)).session.active;
    const unavailable = { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable:session.open' } as const;
    const away = { ...unavailable,
        details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } } as const;
    if (requireRunning) {
        const machine = resolveServerScopedMachine(storage.getState(), serverId, machineId);
        if (machine && resolveMachineReachability(accountLifetime.scope, machine) === 'unreachable') {
            return { ...away, effectAttempted: false };
        }
    }
    const earlier = readSession()?.pendingActivationAuthorization;
    const waiting = await enqueueSessionOpenRequest({ accountLifetime, sessionId });
    if (!waiting.ok) return waiting;
    const identity = { sessionId, outboxScope: accountLifetime.scope, localId: waiting.localId };
    onAccepted();
    const acceptedSession = readSession();
    if (!acceptedSession) return !requireRunning || await readActive() ? { ok: true } : unavailable;

    let waited = acceptedSession.pendingActivationAuthorization?.status === 'waiting';
    return await observeSessionAtHome<OpenedAtHome>({ account, sessionId, machineId, signal }, async (machine, observationSignal) => {
        const session = readSession();
        if (!session) return unavailable;
        if (session.active) return { ok: true };
        const admitted = storage.getState().sessionPending[sessionId]?.messages.find(row => isPendingOutboxProjectionForIdentity(row, identity));
        if (admitted?.pendingActivationHoldReason === SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1) {
            return { ...refuseActionOnSessionWithoutRequesterSignInV1(), effectAttempted: true };
        }
        const start = session.pendingActivationAuthorization;
        if (start?.status === 'failed' && !(earlier?.status === 'failed'
            && earlier.requestId === start.requestId && earlier.requestedAt === start.requestedAt)) {
            const details = session.pendingActivationFailureDetails;
            const errorCode = details?.runtimeReason === 'held_by_person'
                ? details.runtimeReason : details?.spawnErrorCode ?? start.failureCode ?? 'action_failed';
            const result = { ok: false as const, errorCode, error: t('session.resumeFailed'), ...(details ? { details } : {}) };
            await sync.discardPendingMessage(sessionId, waiting.localId, { serverId, accountLifetime, reason: 'resume_failed' })
                .catch(() => undefined);
            return result;
        }
        if (machine === 'removed') return unavailable;
        // The request also ends when the Session took it, and that can show here before the Session does.
        if (session.archivedAt != null || waited && !start) return await readActive(observationSignal) ? { ok: true } : unavailable;
        if (machine === 'away') return requireRunning ? { ...away, effectAttempted: true } : { ok: true };
        if (machine === 'unknown') return !requireRunning || await readActive(observationSignal) ? { ok: true } : unavailable;
        return null;
    }, () => {
        waited ||= readSession()?.pendingActivationAuthorization?.status === 'waiting';
    });
}
