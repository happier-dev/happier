import type { SocketRpcTransportAcknowledgementV1 } from '@happier-dev/protocol/socketRpc';

import { publishSessionPublisherClose } from './publishSessionPublisherClose';
import type { CaptureExplicitMachineStopResult, createSessionPublisherPresence } from './sessionPublisherPresence';

/** The computer proved the Session's process ended: record the Session as inactive. False when that could not be recorded. */
export async function settleExplicitMachineStop(input: Readonly<{
    presence: Pick<ReturnType<typeof createSessionPublisherPresence>, 'finalizeExplicitMachineStop'>;
    captured: CaptureExplicitMachineStopResult;
    sessionId: string;
    acknowledgement: SocketRpcTransportAcknowledgementV1 | undefined;
}>): Promise<boolean> {
    const { captured, acknowledgement } = input;
    if (captured.status !== 'captured' || acknowledgement?.kind !== 'session.stop' || acknowledgement.status !== 'stopped') return true;
    const closed = await input.presence.finalizeExplicitMachineStop({ target: captured.target });
    if (closed.status === 'closed') await publishSessionPublisherClose({ sessionId: input.sessionId,
        publisherAccountId: captured.target.binding.accountId, closed });
    // Superseded: the person resumed the Session meanwhile. Their Stop is done and the new runner stays.
    return closed.status === 'closed' || closed.status === 'already_inactive' || closed.status === 'superseded';
}
