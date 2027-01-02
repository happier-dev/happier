import { PluginError } from '@happier-dev/plugin-sdk';
import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';

import type { HomeSessionPublisherAuthority } from '@/app/session/pending/hasExactCurrentPublisherAuthorityInTx';
import {
    freshHomeCloudPendingClaim,
    materializeNextPendingMessage,
} from '@/app/session/pending/materializeNextPendingMessage';
import { blockPendingDelivery, settlePendingInputAdmission } from '@/app/session/pending/pendingMessageService';
import {
    publishBlockedPendingDelivery,
    publishPendingInputAdmissionSettlement,
    publishPendingMaterializationState,
} from '@/app/session/pending/publishPendingSettlement';

import { publishSessionAfterCommit } from '@/app/session/publishSessionAfterCommit';

import { settleStoppedHomeCloudPendingInput, type dispatchAdmittedHomeCloudPendingTurn } from './dispatchAdmittedHomeCloudPendingTurn';
import type { openAdmittedHomeCloudPublisher } from './openAdmittedHomeCloudPublisher';
import { homeCloudPendingRequester } from '@/app/session/pending/homeCloudPendingRequester';
import { prepareProtectedHomeCloudPendingTurn } from './prepareProtectedHomeCloudPendingTurn';

export type HomeCloudPendingInput = Readonly<{
    signal: AbortSignal;
    release(): void;
}>;

type DispatchTurn = (params: Pick<Parameters<typeof dispatchAdmittedHomeCloudPendingTurn>[0],
    'turn' | 'localId' | 'userMessageSeq' | 'sessionSelection' | 'pendingInput'>) => Promise<void>;

/** The active publisher alone drains its normal Pending queue, one vendor Turn at a time. */
export async function drainHomeCloudPendingInputs(params: Readonly<{
    publisher: HomeSessionPublisherAuthority;
    dispatchTurn: DispatchTurn;
    canClaimNext?(): boolean;
    beginPendingInput?(): HomeCloudPendingInput;
    readPermissionCeiling(): AgentPermissionIntentV1;
    readDispatchSelection: Awaited<ReturnType<typeof openAdmittedHomeCloudPublisher>>['readDispatchSelection'];
    signal: AbortSignal;
    reportPublicationFailure(error: unknown): void;
}>): Promise<void> {
    const { publisher, signal, reportPublicationFailure } = params;
    const { sessionId, accountId: actorUserId } = publisher;
    const target = { actorUserId, sessionId, publisherAuthority: publisher };
    while (!signal.aborted && (params.canClaimNext?.() ?? true)) {
        const pendingInput = params.beginPendingInput?.();
        try {
            if (await drainNext(pendingInput) === 'idle') return;
        } finally {
            pendingInput?.release();
        }
    }

    async function drainNext(pendingInput: HomeCloudPendingInput | undefined): Promise<'idle' | void> {
        const claim = await materializeNextPendingMessage({
            ...target, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
        });
        if (!claim.ok) throw new PluginError({ code: claim.error, effectAttempted: false });
        if (!claim.didMaterialize) {
            if (!claim.pendingStateChanged) return 'idle';
            await publishSessionAfterCommit(sessionId, 'Pending materialization', () =>
                publishPendingMaterializationState({ actorUserId, sessionId, result: claim }));
            return;
        }
        if (signal.aborted) return 'idle';

        const { localId } = claim.message;
        if (!claim[freshHomeCloudPendingClaim]) {
            // A rejoin only proves custody. The previous dispatch may have reached the vendor.
            const result = await blockPendingDelivery({ ...target, localId, reason: 'delivery_outcome_uncertain' });
            await publishBlockedPendingDelivery({ actorUserId, sessionId, result }).catch(reportPublicationFailure);
            if (!result.ok) throw new PluginError({ code: result.error, effectAttempted: false });
            return;
        }
        try {
            pendingInput?.signal.throwIfAborted();
            const requester = claim[homeCloudPendingRequester];
            const { content, inputAdmissionReceipt, sentAgainAfterRefusal } = claim.message;
            const selection = await params.readDispatchSelection(
                requester?.brokerSendAdmission, content, inputAdmissionReceipt, sentAgainAfterRefusal, requester,
            );
            pendingInput?.signal.throwIfAborted();
            if (!selection.ok) {
                const result = await blockPendingDelivery({
                    ...target, localId, reason: 'runtime_config_blocked',
                    runtimeIssueV1: {
                        v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error',
                        occurredAt: Date.now(), code: selection.code, sanitizedPreview: selection.preview, inputRejected: true,
                    },
                });
                await publishBlockedPendingDelivery({ actorUserId, sessionId, result }).catch(reportPublicationFailure);
                if (!result.ok) throw new PluginError({ code: result.error, effectAttempted: false });
                return;
            }
            const { modelRef, sessionSelection } = selection;
            const turn = prepareProtectedHomeCloudPendingTurn(claim, params.readPermissionCeiling(), modelRef);
            const result = await settlePendingInputAdmission({
                ...target, localId, decision: turn.kind === 'admit'
                    ? { kind: 'admit', finalContent: turn.finalContent }
                    : turn,
            });
            if (!result.ok) {
                pendingInput?.signal.throwIfAborted();
                if (result.error === 'internal') {
                    // The admission transaction failed before dispatch. Return only this exact claim to its queue position.
                    const returned = await blockPendingDelivery({
                        ...target, localId, reason: 'preparation_pending', claimUpdatedAt: claim.message.updatedAt.getTime(),
                    });
                    if (!returned.ok) reportPublicationFailure(new PluginError({ code: returned.error, effectAttempted: false }));
                    // Publish the queue change without waking this failed dispatch again.
                    await publishBlockedPendingDelivery({
                        actorUserId, sessionId, result: returned, wakeQueuedPending: false,
                    }).catch(reportPublicationFailure);
                }
                throw new PluginError({ code: result.error, effectAttempted: false });
            }
            await publishPendingInputAdmissionSettlement({ actorUserId, sessionId, result }).catch(reportPublicationFailure);
            if (result.result.status === 'held' || result.result.status === 'rejected') return;
            // An explicit retry reuses the already settled original and its transcript position.
            const userMessageSeq = result.message?.seq ?? (result.result.status === 'alreadyAccepted' ? claim.message.seq : null);
            if (turn.kind !== 'admit' || typeof userMessageSeq !== 'number') {
                throw new PluginError({ code: 'session_input_unauthorized', effectAttempted: false });
            }
            if (signal.aborted) return 'idle';
            pendingInput?.signal.throwIfAborted();
            await params.dispatchTurn({ turn, localId, userMessageSeq, sessionSelection, pendingInput });
        } catch (error) {
            if (!pendingInput?.signal.aborted || error !== pendingInput.signal.reason || signal.aborted) throw error;
            await settleStoppedHomeCloudPendingInput({ publisher, localId, reportPublicationFailure });
        }
    }
}
