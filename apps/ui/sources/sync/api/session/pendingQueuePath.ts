import { ParticipantExecutionRunRecipientRoutingIdentityV1Schema, type ParticipantExecutionRunRecipientRoutingIdentityV1 } from '@happier-dev/protocol/messages/structured/participantMessageV1';

export function pendingQueuePath(sessionId: string, recipient?: ParticipantExecutionRunRecipientRoutingIdentityV1): string {
    const base = `/v2/sessions/${encodeURIComponent(sessionId)}`;
    if (!recipient) return `${base}/pending`;
    const { runId } = ParticipantExecutionRunRecipientRoutingIdentityV1Schema.parse(recipient);
    return `${base}/execution-runs/${encodeURIComponent(runId)}/pending`;
}
