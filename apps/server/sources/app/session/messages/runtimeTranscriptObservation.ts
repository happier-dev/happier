import type { z } from 'zod/mini';
import { isRecoveredHistoryTranscriptObservationProvenance, type SessionTranscriptObservationInputSchema } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { SESSION_MESSAGE_NO_USER_ATTENTION_IMPACT } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';

import { buildMessageUpdatedUpdate, buildNewMessageUpdate, eventRouter } from '@/app/events/eventRouter';
import { normalizeIncomingSessionMessageContent } from '@/app/session/messageContent/normalizeIncomingSessionMessageContent';
import { normalizeSessionMessageContentForStorage } from '@/app/session/normalizeSessionMessageContentForStorage';
import { createSessionMessage, type CreateSessionMessageResult } from '@/app/session/sessionWriteService';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';

import { resolveSessionMessageAccountActor } from './projectSessionMessageAccountActors';

type RuntimeTranscriptObservation = z.infer<typeof SessionTranscriptObservationInputSchema>;
type RuntimeTranscriptPublication = Pick<RuntimeTranscriptObservation, 'sessionId' | 'content' | 'append'>;
type SessionMessageWrite = Parameters<typeof createSessionMessage>[0];
type CommittedRuntimeObservation = Extract<CreateSessionMessageResult, { didWrite: true } | { didUpdate: true }>;

export async function writeRuntimeTranscriptObservation(params: Readonly<{
    observation: RuntimeTranscriptObservation;
    actorUserId: string;
    publisherAuthority: NonNullable<SessionMessageWrite['publisherAuthority']>;
    runtimeComposition?: SessionMessageWrite['runtimeComposition'];
}>): Promise<CreateSessionMessageResult> {
    const { observation, actorUserId, publisherAuthority, runtimeComposition } = params;
    const isRecoveredHistory = isRecoveredHistoryTranscriptObservationProvenance(observation.provenance);
    return await createSessionMessage({
        inputAdmission: "transcriptOnly",
        actorUserId,
        sessionId: observation.sessionId,
        localId: observation.localId,
        sidechainId: observation.sidechainId,
        messageRole: observation.messageRole,
        ...(typeof observation.content === "string"
            ? { ciphertext: observation.content }
            : { content: observation.content }),
        publisherAuthority,
        runtimeComposition,
        trustedSourceTimestamps: { createdAt: observation.createdAt, updatedAt: observation.updatedAt },
        usageTimingV1: observation.usageTimingV1,
        trustedTranscriptObservationProvenance: observation.provenance,
        ...(observation.v === 2 && observation.toolOutputPart !== undefined
            ? { trustedToolOutputPart: observation.toolOutputPart } : {}),
        ...(observation.v === 2 && observation.surfaceItemReference !== undefined
            ? { trustedSurfaceItemReference: observation.surfaceItemReference } : {}),
        ...(isRecoveredHistory
            ? { trustedAttentionImpact: SESSION_MESSAGE_NO_USER_ATTENTION_IMPACT }
            : {}),
        ...(observation.sessionEventType && !isRecoveredHistory
            ? { trustedSessionEventType: observation.sessionEventType }
            : {}),
    });
}

export async function publishRuntimeTranscriptObservation(
    observation: RuntimeTranscriptPublication,
    result: CommittedRuntimeObservation,
): Promise<void> {
    // Runtime observation never infers a human actor from `actorUserId`
    // or `messageRole`; the receipt-derived projector answers, and it
    // answers explicit null for machine-observed rows.
    const observedMessage = {
        ...result.message,
        accountActor: await resolveSessionMessageAccountActor(result.message),
    };
    // Relay the producer's append only when the row it replaced is exactly the base it names.
    const previousRevision = result.didUpdate ? result.previousRevision : undefined;
    const appendEnvelope = observation.append ? normalizeIncomingSessionMessageContent(observation.append.content) : null;
    // The same storage normalization as the stored row, so base + append equals it.
    const appendContent = appendEnvelope ? normalizeSessionMessageContentForStorage(appendEnvelope) : null;
    // Storage mode is enforced at this write boundary too: an append is relayed only in the
    // stored row's envelope mode (`encrypted` vs `plain`).
    const storedContentMode = normalizeIncomingSessionMessageContent(observation.content)?.t;
    const append = observation.append && appendContent && previousRevision
        && appendContent.t === storedContentMode
        && previousRevision.sourceUpdatedAt?.getTime() === observation.append.baseUpdatedAt
        ? { content: appendContent, base: { updatedAt: previousRevision.updatedAt.getTime(), length: observation.append.baseLength } }
        : undefined;
    await Promise.all(result.recipientCursors.map(async ({ accountId, cursor }) => {
        const options = result.attentionImpact ? { attentionImpact: result.attentionImpact } : undefined;
        const payload = result.didWrite
            ? buildNewMessageUpdate(observedMessage, observation.sessionId, cursor, randomKeyNaked(12), options)
            : buildMessageUpdatedUpdate(observedMessage, observation.sessionId, cursor, randomKeyNaked(12),
                append ? { ...options, append } : options);
        // Awaited, so this Session's queued fan-out stays in commit order.
        await eventRouter.emitUpdate({
            userId: accountId,
            payload,
            recipientFilter: { type: "all-interested-in-session", sessionId: observation.sessionId },
            deliveryAccess: result.deliveryAccess,
        });
    }));
}
