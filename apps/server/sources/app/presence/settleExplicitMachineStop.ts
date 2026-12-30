import type { SocketRpcTransportAcknowledgementV1 } from '@happier-dev/protocol/socketRpc';

import { retireAnswersOfStoppedSession } from '@/app/session/pending/retainedPendingNativeAnswer';
import { publishSessionAfterCommit } from '@/app/session/publishSessionAfterCommit';
import { warn } from '@/utils/logging/log';
import { publishSessionPublisherClose } from './publishSessionPublisherClose';
import type { CaptureExplicitMachineStopResult, createSessionPublisherPresence } from './sessionPublisherPresence';

/** Settle a captured Stop on proof of exit or definite non-delivery to a temporary computer. */
export async function settleExplicitMachineStop(input: Readonly<{
    presence: Pick<ReturnType<typeof createSessionPublisherPresence>, 'finalizeExplicitMachineStop'>;
    captured: CaptureExplicitMachineStopResult;
    sessionId: string;
    acknowledgement: SocketRpcTransportAcknowledgementV1 | undefined;
    delivery?: 'not_delivered';
    /** The computer answered, also when it found no process to stop. */
    computerAnswered?: boolean;
}>): Promise<'unchanged' | 'could_not_finalize' | 'runner_access_revoked'> {
    const { captured, acknowledgement, delivery } = input;
    const processStopped = acknowledgement?.kind === 'session.stop' && acknowledgement.status === 'stopped';
    if (captured.status !== 'captured') {
        // Its runner was already gone, so there is no publisher to close, only the answers it left waiting.
        if (captured.status === 'already_inactive' && (processStopped || input.computerAnswered)) await retireAnswersOfStoppedSession(input.sessionId);
        return 'unchanged';
    }
    if (!processStopped && (delivery !== 'not_delivered' || captured.runnerAccessCurrent !== true)) return 'unchanged';
    const closed = await input.presence.finalizeExplicitMachineStop({
        target: captured.target, ...(delivery ? { delivery } : {}),
    }).catch(error => {
        if (delivery !== 'not_delivered') throw error;
        warn({ module: 'session-stop', sessionId: input.sessionId }, 'Could not withdraw temporary computer access after non-delivery');
        return null;
    });
    if (!closed) return 'unchanged';
    if (closed.status === 'closed') {
        const publish = () => publishSessionPublisherClose({ sessionId: input.sessionId,
            publisherAccountId: captured.target.binding.accountId, closed });
        const publication = publishSessionAfterCommit(input.sessionId, 'Runtime closed', publish);
        if (delivery !== 'not_delivered') await publication;
    }
    if (delivery === 'not_delivered') {
        return closed.status === 'closed' || closed.status === 'already_inactive' ? 'runner_access_revoked' : 'unchanged';
    }
    // Superseded: the person resumed the Session meanwhile. Their Stop is done and the new runner stays.
    return closed.status === 'closed' || closed.status === 'already_inactive' || closed.status === 'superseded'
        ? 'unchanged' : 'could_not_finalize';
}
