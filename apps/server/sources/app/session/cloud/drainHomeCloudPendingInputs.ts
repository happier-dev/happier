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
} from '@/app/session/pending/publishPendingSettlement';

import { dispatchAdmittedHomeCloudPendingTurn } from './dispatchAdmittedHomeCloudPendingTurn';
import type { openAdmittedHomeCloudPublisher } from './openAdmittedHomeCloudPublisher';
import { prepareProtectedHomeCloudPendingTurn } from './prepareProtectedHomeCloudPendingTurn';

type OpenedPublisher = Awaited<ReturnType<typeof openAdmittedHomeCloudPublisher>>;

/** The active publisher alone drains its normal Pending queue, one vendor Turn at a time. */
export async function drainHomeCloudPendingInputs(params: Readonly<{
    publisher: HomeSessionPublisherAuthority;
    opened: OpenedPublisher;
    readPermissionCeiling(): AgentPermissionIntentV1;
    signal: AbortSignal;
    wakePendingMaterialization(): void;
    reportPublicationFailure(error: unknown): void;
}>): Promise<void> {
    const { publisher, signal, reportPublicationFailure } = params;
    const { sessionId, accountId: actorUserId } = publisher;
    const target = { actorUserId, sessionId, publisherAuthority: publisher };
    while (!signal.aborted) {
        const claim = await materializeNextPendingMessage({
            ...target, deliveryState: 'provider', deliveryTiming: 'after_foreground_ready', foregroundState: 'ready',
        });
        if (!claim.ok) throw new PluginError({ code: claim.error, effectAttempted: false });
        if (!claim.didMaterialize || signal.aborted) return;

        const { localId } = claim.message;
        if (!claim[freshHomeCloudPendingClaim]) {
            // A rejoin only proves custody. The previous dispatch may have reached the vendor.
            const result = await blockPendingDelivery({ ...target, localId, reason: 'delivery_outcome_uncertain' });
            await publishBlockedPendingDelivery({ actorUserId, sessionId, result }).catch(reportPublicationFailure);
            if (!result.ok) throw new PluginError({ code: result.error, effectAttempted: false });
            continue;
        }
        const turn = prepareProtectedHomeCloudPendingTurn(claim, params.readPermissionCeiling());
        const result = await settlePendingInputAdmission({
            ...target, localId, decision: turn.kind === 'admit'
                ? { kind: 'admit', finalContent: turn.finalContent }
                : turn,
        });
        await publishPendingInputAdmissionSettlement({ actorUserId, sessionId, result }).catch(reportPublicationFailure);
        if (!result.ok) throw new PluginError({ code: result.error, effectAttempted: false });
        if (result.result.status === 'held' || result.result.status === 'rejected') continue;
        const userMessageSeq = result.message?.seq;
        if (turn.kind !== 'admit' || typeof userMessageSeq !== 'number') {
            throw new PluginError({ code: 'session_input_unauthorized', effectAttempted: false });
        }
        if (signal.aborted) return;
        await dispatchAdmittedHomeCloudPendingTurn({ ...params, turn, localId, userMessageSeq });
    }
}
