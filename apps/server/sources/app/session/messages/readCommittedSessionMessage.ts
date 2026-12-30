import { projectSessionRuntimeIssueForRecipientV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { decodeStoredSessionMessage } from "@/storage/sessionMessageContent";
import type { Tx } from '@/storage/inTx';
import { canReadSessionConnectedAccountReferences, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { readSessionAccessProjectionRowInTx, resolveSessionAccessForOperation } from '@/app/session/access/sessionAccess';
import { buildSessionMessagePublicationWhere, isExternalShareableSessionTurnVisible } from '@/app/session/sessionTranscriptPublicationPolicy';
import { readExternalLinkedInputAuthority } from "@/app/session/externalLinkedTakeoverInputAuthority";
import { isSessionTranscriptKeptOutsideHome } from '@/app/session/sessionTranscriptMessageInsert';
import { parseStoredSessionTurn } from '@/app/session/turns/parseSessionTurnState';
import { projectSessionMessageAccountActors } from './projectSessionMessageAccountActors';
import { isUnclaimedUnavailableExecutionRunInput } from '@/app/session/pending/selectPendingProviderInvocation';
import { normalizePendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { normalizePendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { SessionMessageReplyProgressV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

/** Exact committed reads share transcript publication and current credential admission. */
export async function readCommittedSessionMessageInTx(tx: Tx, input: Readonly<{
    accountId: string;
    sessionId: string;
    authentication: SessionAccessAuthentication;
    /** Current publisher locality from the existing server owner, never client input. */
    targetMachineId?: string | null;
    /** Also find an input a runner has claimed where the Home keeps no message row. It has no transcript position. */
    includeClaimedInput?: boolean;
    /** Reply recovery may read a retained original that the Account owns or authored. */
    includeRetainedInput?: boolean;
}> & (Readonly<{ messageId: string }> | Readonly<{ localId: string }>)) {
    // Load the canonical access + publication projection row once so admission
    // and message-publication clamping never read the Session row twice.
    const sessionRow = await readSessionAccessProjectionRowInTx(tx, input.sessionId, input.accountId);
    const accessDecision = await resolveSessionAccessForOperation(tx, { accountId: input.accountId,
        sessionId: input.sessionId, authentication: input.authentication, capability: 'readTranscript',
        apiTokenAction: { actionId: 'session.transcript.get', targetMachineId: input.targetMachineId },
        row: sessionRow });
    if (accessDecision.status !== 'allowed' || !sessionRow) return { row: null, accessDecision, accountActor: null, inputDisposition: null, inputDeliveryIssue: null };
    const publication = sessionRow;
    const row = await tx.sessionMessage.findFirst({
        where: buildSessionMessagePublicationWhere({
            where: {
                sessionId: input.sessionId,
                ...('messageId' in input ? { id: input.messageId } : { localId: input.localId }),
            },
            publication,
        }),
        select: { contentBytes: true,
            id: true, seq: true, localId: true, sidechainId: true, messageRole: true, content: true,
            deliveryResolution: true, acceptedTurnKind: true, acceptedTurnId: true, turnStartWitnessId: true,
            targetExecutionRunId: true,
            createdAt: true, updatedAt: true, sourceCreatedAt: true, sourceUpdatedAt: true,
            transcriptObservationProvenance: true, inputAdmissionReceipt: true, authorAccountId: true,
        },
    }).then(row => decodeStoredSessionMessage(row));
    // A native steer joins an existing primary Turn. Its exact provider
    // acceptance has no separate begin, so use the already-published
    // incumbent as the witness without stamping a new start on the input.
    const acceptedSteerTurnId = row?.acceptedTurnKind === 'steer' && row.targetExecutionRunId === null && !row.sidechainId
        ? row.acceptedTurnId : null;
    const witnessedTurnId = row?.turnStartWitnessId ?? acceptedSteerTurnId;
    // Before the Home turn witness, the exact Pending original owns delivery.
    // Recovery can also be refused before creating a transcript row.
    const pending = 'localId' in input && (!row || row.messageRole === 'user' && !row.sidechainId && !witnessedTurnId)
      ? await tx.sessionPendingMessage.findUnique({
        where: { sessionId_localId: { sessionId: input.sessionId, localId: input.localId } },
        select: { localId: true, targetExecutionRunId: true, requestedAction: true, status: true,
            deliveryState: true, deliveryBlockedReason: true, providerAction: true, updatedAt: true, replyProgress: true,
            id: true, content: true, messageRole: true,
            inputAdmissionReceipt: true, authorAccountId: true, turnStartWitnessId: true, createdAt: true },
    }) : null;
    const isOwner = accessDecision.access.level === 'owner';
    const pendingEntry = !row && pending
        && ((input.includeRetainedInput && (isOwner || pending.authorAccountId === input.accountId))
            || (isOwner && input.includeClaimedInput && pending.status === 'queued' && pending.providerAction !== null
            && isSessionTranscriptKeptOutsideHome(sessionRow.currentStorageState,
                (await readExternalLinkedInputAuthority([{ id: input.sessionId, currentStorageState: sessionRow.currentStorageState }],
                    undefined, tx)).has(input.sessionId)))) ? {
            id: pending.id, seq: 0, localId: pending.localId, sidechainId: null, messageRole: pending.messageRole,
            content: pending.content, deliveryResolution: null, acceptedTurnKind: null, acceptedTurnId: null,
            turnStartWitnessId: pending.turnStartWitnessId, targetExecutionRunId: pending.targetExecutionRunId,
            createdAt: pending.createdAt, updatedAt: pending.updatedAt, sourceCreatedAt: null, sourceUpdatedAt: null,
            transcriptObservationProvenance: null, inputAdmissionReceipt: pending.inputAdmissionReceipt,
            authorAccountId: pending.authorAccountId,
        } : null;
    const message = row ?? pendingEntry;
    const inputDisposition = !message && pending?.status === 'queued'
        && normalizePendingRequestedActionV1(pending.requestedAction, 'stored').kind === 'recover_execution_run'
        && isUnclaimedUnavailableExecutionRunInput(pending.targetExecutionRunId, pending)
        ? { localId: pending.localId, result: { status: 'rejected' as const, code: 'session_input_target_unavailable' as const } }
        : null;
    const delivery = pending && normalizePendingDeliveryStatusV1(pending);
    const progress = SessionMessageReplyProgressV1Schema.safeParse(pending?.replyProgress);
    const outcome = progress.success ? progress.data.outcome : undefined;
    const retainedIssue = outcome?.kind === 'failed' ? outcome.runtimeIssueV1 : undefined;
    const inputDeliveryIssue: SessionRuntimeIssueV1 | null = message && pending?.targetExecutionRunId === null && delivery?.status === 'blocked'
        ? retainedIssue ?? (delivery.reason === 'team_access_removed'
            ? { v: 1, scope: 'primary_session', status: 'failed', code: delivery.reason,
                source: 'team_credential', occurredAt: pending.updatedAt.getTime(),
                failureCause: { phase: 'turn_start', failureReason: 'permission_denied', providerErrorCode: delivery.reason } }
            : null)
        : null;
    const turnId = witnessedTurnId ?? pendingEntry?.turnStartWitnessId;
    const turnRow = 'localId' in input && turnId ? await tx.sessionTurn.findUnique({
        where: { sessionId_turnId: { sessionId: input.sessionId, turnId } },
        select: {
            turnId: true,
            agentId: true,
            agentTurnId: true,
            status: true,
            initiator: true,
            workDepth: true,
            workflowInvocationJson: true,
            automationLifecycleFactsJson: true,
            startedAt: true,
            updatedAt: true,
            terminalAt: true,
            lastRuntimeIssueJson: true,
            transcriptAnchorsJson: true,
            rollbackState: true,
            rollbackReason: true,
            agentRollbackOrdinal: true,
            rollbackUpdatedAt: true,
            lastMutationId: true,
        },
    }) : null;
    const turn = turnRow && isExternalShareableSessionTurnVisible({ row: turnRow, publication })
        ? parseStoredSessionTurn(turnRow, isOwner && canReadSessionConnectedAccountReferences(input.authentication)) : null;
    return {
        row: message ? { ...message, turn } : null,
        accessDecision,
        inputDisposition,
        inputDeliveryIssue: projectSessionRuntimeIssueForRecipientV1(inputDeliveryIssue, isOwner),
        accountActor: message ? (await projectSessionMessageAccountActors(tx, [message]))[0] ?? null : null,
    };
}
