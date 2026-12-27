import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { refuseActionOnSessionWithoutRequesterSignInV1, SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';

import { enqueueSessionOpenRequest } from '@/sync/api/session/sessionOpenRequestApi';
import { observeServerScopedMachine } from '@/sync/domains/machines/observeServerScopedMachine';
import { resolveMachineReachability, subscribeMachineRequestReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { isPendingOutboxProjectionForIdentity } from '@/sync/engine/pending/pendingOutboxProjectionIdentity';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { withActionAccountRequestSignal, type LazyActionAccountContext } from './actionAccountContext';

type OpenedAtHome = Readonly<{ ok: true }> | ActionExecuteFailure;

/**
 * Resume through a request that waits at the Home. While the computer is there, it is done once the Session runs, its start
 * failed, its own request is held for sign-in, or nothing waits for it any more. While the computer is away it is done too: the request stays waiting, which the
 * Session shows, and starts it when the computer is back. So `ok` alone doesn't say that the Session runs.
 */
export async function openSessionAtHome({ account, sessionId, machineId, onAccepted, readActive, signal }: Readonly<{
    account: LazyActionAccountContext;
    sessionId: string;
    machineId: string;
    /** The Home took the request; the Session may start much later. */
    onAccepted: () => void;
    /** The Home's own answer whether the Session runs now. */
    readActive: () => Promise<boolean>;
    signal?: AbortSignal;
}>): Promise<OpenedAtHome> {
    const { accountLifetime, serverId } = account;
    const readSession = () => storage.getState().sessions[sessionId];
    const earlier = readSession()?.pendingActivationAuthorization;
    const waiting = await enqueueSessionOpenRequest({ accountLifetime, sessionId });
    if (!waiting.ok) return waiting;
    const identity = { sessionId, outboxScope: accountLifetime.scope, localId: waiting.localId };
    onAccepted();
    if (!readSession()) return { ok: true };

    return await withActionAccountRequestSignal(account, signal, async ended => {
        let check = () => {};
        const machine = observeServerScopedMachine(serverId, machineId, () => check());
        const stops = [
            machine.stop,
            storage.subscribe(() => check(), { sessions: [sessionId], sessionPending: [sessionId] }),
            subscribeMachineRequestReachability(() => check(), { scope: accountLifetime.scope, machineId }),
        ];
        const unavailable = { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable:session.open' } as const;
        let listed = false;
        let waited = false;
        const readOutcome = (): OpenedAtHome | 'nothing_waits' | null => {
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
                return { ok: false, errorCode: session.pendingActivationFailureDetails?.spawnErrorCode ?? start.failureCode ?? 'action_failed',
                    error: t('session.resumeFailed') };
            }
            const computer = machine.read();
            // It left the person's list: their access ended.
            if (!computer && listed) return unavailable;
            listed ||= computer !== null;
            if (session.archivedAt != null || waited && !start) return 'nothing_waits';
            waited ||= start?.status === 'waiting';
            return computer && resolveMachineReachability(accountLifetime.scope, computer) === 'unreachable' ? { ok: true } : null;
        };
        try {
            return await new Promise<OpenedAtHome>((resolve, reject) => {
                check = () => {
                    if (ended?.aborted) return reject(ended.reason);
                    const outcome = readOutcome();
                    // The request also ends when the Session took it, and that can show here before the Session does.
                    if (outcome === 'nothing_waits') {
                        check = () => {};
                        void readActive().then(active => resolve(active ? { ok: true } : unavailable), reject);
                    } else if (outcome) resolve(outcome);
                };
                ended?.addEventListener('abort', check, { once: true });
                stops.push(() => ended?.removeEventListener('abort', check));
                check();
            });
        } finally {
            for (const stop of stops) stop();
        }
    });
}
