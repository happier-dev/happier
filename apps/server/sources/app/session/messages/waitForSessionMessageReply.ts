import { isDeepStrictEqual } from 'node:util';
import { isSessionMessageReplyReadSettledV1, type SessionMessageReplyReadResultV1,
    type SessionMessageReplyKnownPendingRequestsV1, type SessionMessageReplyWaitResultV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { readStoredSessionMessageDeliveryResolutionV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import { isPendingDeliveryAwaitingSuccessorV1, normalizePendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { eventRouter } from '@/app/events/eventRouter';
import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import type { Tx } from '@/storage/inTx';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { admitSessionMessageReplyReadInTx } from './sessionMessageReply';
import { readStoredSessionInputAdmissionReceipt } from './storedSessionInputAdmissionReceipt';

const primaryOriginalSelect = { messageRole: true, targetExecutionRunId: true, inputAdmissionReceipt: true,
    turnStartWitnessId: true } as const;

async function isAwaitingOriginalTurnInTx(
    tx: Tx,
    key: { sessionId: string; localId: string },
    pending: { status: string; discardedReason: string | null; messageRole: string | null; targetExecutionRunId: string | null;
        inputAdmissionReceipt: unknown; turnStartWitnessId: string | null } | null,
): Promise<boolean> {
    if (pending?.status === 'discarded' && pending.discardedReason !== 'provider_accepted') return false;
    const message = await tx.sessionMessage.findUnique({
        where: { sessionId_localId: key },
        select: { ...primaryOriginalSelect, acceptedTurnId: true, sidechainId: true, deliveryResolution: true },
    });
    const original = message ?? pending;
    if (original?.messageRole !== 'user' || original.targetExecutionRunId !== null || message?.sidechainId
        || !readStoredSessionInputAdmissionReceipt(original.inputAdmissionReceipt)) return false;
    if (message?.deliveryResolution?.notDelivered
        || readStoredSessionMessageDeliveryResolutionV1(message?.deliveryResolution)?.kind === 'manual_handled') return false;

    const turnId = message?.acceptedTurnId ?? original.turnStartWitnessId;
    if (!turnId) return !pending || pending.status === 'queued';
    const turn = await tx.sessionTurn.findUnique({
        where: { sessionId_turnId: { sessionId: key.sessionId, turnId } },
        select: { status: true, terminalAt: true },
    });
    return turn?.terminalAt == null || turn.status === 'waiting';
}

/**
 * Holds an original input's reply read until its custody or exact primary turn settles, Pending blocks the queued input,
 * its Session is archived or removed, Home shuts down, or the caller leaves (`null`). An observer
 * can also leave when the publisher of its accepted running turn disappears. Access is
 * admitted once; each wake re-reads custody with that admission. Opted-in callers also wake
 * when the Session's projected Agent request counts change.
 */
export async function waitForSessionMessageReplySettlement(params: Readonly<{
    accountId: string; sessionId: string; localId: string; authentication: SessionAccessAuthentication;
    signal: AbortSignal; shutdown: AbortSignal;
    knownPendingRequests?: SessionMessageReplyKnownPendingRequestsV1;
    observePublisherLoss?: boolean;
    stopAtPendingBlock?: boolean;
}>): Promise<SessionMessageReplyWaitResultV1 | null> {
    let changed = false;
    let wake: (() => void) | null = null;
    const notify = () => { changed = true; wake?.(); };
    // Subscribe before the first read, so a settlement committed in between still wakes this wait.
    const unsubscribe = eventRouter.onSessionInputReplyChange(change => {
        if (change === null || change.sessionId === params.sessionId
            && (change.localId === undefined || change.localId === params.localId)
            && (!change.pendingRequestsChanged || params.knownPendingRequests !== undefined)) notify();
    });
    params.signal.addEventListener('abort', notify);
    params.shutdown.addEventListener('abort', notify);
    try {
        let reread: ((tx: Tx) => Promise<SessionMessageReplyReadResultV1>) | null = null;
        for (;;) {
            changed = false;
            const { reply, settled, archived, blocked, pendingRequests } = await captureReadSnapshot(async tx => {
                const reply = reread ? await reread(tx) : await admitSessionMessageReplyReadInTx(tx, params).then(admitted => {
                    reread = admitted.reread;
                    return admitted.reply;
                });
                const key = { sessionId: params.sessionId, localId: params.localId };
                const needsOriginal = reply.status === 'none';
                const settledReply = !needsOriginal && isSessionMessageReplyReadSettledV1(reply);
                const unsuccessfulInput = reply.status === 'available' && !reply.progress.acceptedTurnId
                    && reply.progress.outcome?.kind === 'failed' ? reply.progress.outcome.runtimeIssueV1 : undefined;
                if (settledReply && !unsuccessfulInput) return { reply, settled: true };
                const pending = await tx.sessionPendingMessage.findUnique({
                    where: { sessionId_localId: key },
                    select: { status: true, deliveryState: true, deliveryBlockedReason: true, deliveryFailure: true,
                        discardedReason: needsOriginal, messageRole: needsOriginal, targetExecutionRunId: true,
                        inputAdmissionReceipt: needsOriginal, turnStartWitnessId: needsOriginal },
                });
                const delivery = normalizePendingDeliveryStatusV1(pending ?? {});
                const heldForSuccessor = !params.stopAtPendingBlock && pending?.targetExecutionRunId === null && delivery.status === 'blocked'
                    && isPendingDeliveryAwaitingSuccessorV1(delivery);
                if (settledReply && !(heldForSuccessor && isDeepStrictEqual(unsuccessfulInput, delivery.runtimeIssueV1))) {
                    return { reply, settled: true };
                }
                if (needsOriginal && !await isAwaitingOriginalTurnInTx(tx, key, pending)) return { reply, settled: true };
                const includePendingRequests = params.knownPendingRequests !== undefined;
                const session = await tx.session.findUnique({
                    where: { id: params.sessionId },
                    select: { archivedAt: true, pendingPermissionRequestCount: includePendingRequests,
                        pendingUserActionRequestCount: includePendingRequests },
                });
                return { reply, settled: false, archived: session?.archivedAt != null,
                    blocked: delivery.status === 'blocked' && !heldForSuccessor,
                    pendingRequests: session && includePendingRequests ? {
                        pendingPermissionRequestCount: session.pendingPermissionRequestCount,
                        pendingUserActionRequestCount: session.pendingUserActionRequestCount,
                    } : undefined };
            });
            if (params.signal.aborted) return null;
            if (settled) return { v: 1, settled: 'reply', reply };
            if (archived) return { v: 1, settled: 'session_archived', reply };
            if (blocked) return { v: 1, settled: 'delivery_blocked', reply };
            if (params.shutdown.aborted) return { v: 1, settled: 'server_shutdown', reply };
            const known = params.knownPendingRequests;
            if (pendingRequests && (known === 'unknown' || (known &&
                (pendingRequests.pendingPermissionRequestCount !== known.pendingPermissionRequestCount
                    || pendingRequests.pendingUserActionRequestCount !== known.pendingUserActionRequestCount)))) {
                return { v: 1, settled: 'pending_requests_changed', pendingRequests };
            }
            if (!changed) await new Promise<void>(resolve => { wake = resolve; });
            wake = null;
        }
    } finally {
        unsubscribe();
        params.signal.removeEventListener('abort', notify);
        params.shutdown.removeEventListener('abort', notify);
    }
}
