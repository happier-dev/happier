import { projectSessionRuntimeIssueForRecipientV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import { decodeStoredSessionMessage, decodeStoredSessionMessages } from "@/storage/sessionMessageContent";
import type { Tx } from '@/storage/inTx';
import { canReadSessionConnectedAccountReferences, type SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { readSessionAccessProjectionRowInTx, resolveSessionAccessForOperation } from '@/app/session/access/sessionAccess';
import { buildSessionMessagesPublicationWhere, buildSessionMessagePublicationWhere, isExternalShareableSessionTurnVisible } from '@/app/session/sessionTranscriptPublicationPolicy';
import { readExternalLinkedInputAuthority } from "@/app/session/externalLinkedTakeoverInputAuthority";
import { isSessionTranscriptKeptOutsideHome } from '@/app/session/sessionTranscriptMessageInsert';
import { parseStoredSessionTurn } from '@/app/session/turns/parseSessionTurnState';
import { projectSessionMessageAccountActors } from './projectSessionMessageAccountActors';
import { isUnclaimedUnavailableExecutionRunInput } from '@/app/session/pending/selectPendingProviderInvocation';
import { normalizePendingRequestedActionV1 } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { normalizePendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { SessionMessageReplyProgressV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { Prisma } from '@prisma/client';
import { QUESTION_CORRECTION_LOCAL_ID_PREFIX_V1 } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { readStoredSessionMessageDeliveryResolutionV1, SessionMessageNotDeliveredV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import type { SessionQuestionCorrectionInputV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import type { SessionTranscriptHeader } from '@/app/session/access/readSessionTranscriptRows';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

function readInputTurnWitness(row: {
    turnStartWitnessId: string | null; acceptedTurnKind?: string | null; acceptedTurnId?: string | null;
    targetExecutionRunId?: string | null; sidechainId?: string | null;
} | null) {
    // A native steer joins an existing primary Turn, so the incumbent is the witness.
    const acceptedSteer = row?.acceptedTurnKind === 'steer' && row.targetExecutionRunId === null && !row.sidechainId
        ? row.acceptedTurnId : null;
    return row?.turnStartWitnessId ?? acceptedSteer ?? null;
}

const retainedInputDeliverySelect = {
    targetExecutionRunId: true, status: true, deliveryState: true, deliveryBlockedReason: true,
    providerAction: true, updatedAt: true, replyProgress: true,
} as const satisfies Prisma.SessionPendingMessageSelect;
type RetainedInputDelivery = Prisma.SessionPendingMessageGetPayload<{ select: typeof retainedInputDeliverySelect }>;

function readRetainedInputDeliveryIssue(pending: RetainedInputDelivery | null): SessionRuntimeIssueV1 | null {
    if (pending?.targetExecutionRunId !== null) return null;
    const delivery = normalizePendingDeliveryStatusV1(pending);
    if (delivery?.status !== 'blocked') return null;
    const progress = SessionMessageReplyProgressV1Schema.safeParse(pending.replyProgress);
    const outcome = progress.success ? progress.data.outcome : undefined;
    if (outcome?.kind === 'failed' && outcome.runtimeIssueV1) return outcome.runtimeIssueV1;
    return delivery.reason === 'team_access_removed'
        ? { v: 1, scope: 'primary_session', status: 'failed', code: delivery.reason,
            source: 'team_credential', occurredAt: pending.updatedAt.getTime(),
            failureCause: { phase: 'turn_start', failureReason: 'permission_denied', providerErrorCode: delivery.reason } }
        : null;
}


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
    const witnessedTurnId = readInputTurnWitness(row);
    // Before the Home turn witness, the exact Pending original owns delivery.
    // Recovery can also be refused before creating a transcript row.
    const pending = 'localId' in input && (!row || row.messageRole === 'user' && !row.sidechainId && !witnessedTurnId)
      ? await tx.sessionPendingMessage.findUnique({
        where: { sessionId_localId: { sessionId: input.sessionId, localId: input.localId } },
        select: { ...retainedInputDeliverySelect, localId: true, requestedAction: true,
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
    const inputDeliveryIssue = message ? readRetainedInputDeliveryIssue(pending) : null;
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
    // Direct delivery can erase the input body while keeping its exact Turn witness.
    const retainedBodyErased = input.includeRetainedInput && pendingEntry && turn
        && pendingEntry.content && typeof pendingEntry.content === 'object'
        && 't' in pendingEntry.content && pendingEntry.content.t === 'encrypted'
        && 'c' in pendingEntry.content && pendingEntry.content.c === '';
    return {
        row: message ? { ...message, turn, ...(retainedBodyErased ? { content: undefined } : {}) } : null,
        accessDecision,
        inputDisposition,
        inputDeliveryIssue: projectSessionRuntimeIssueForRecipientV1(inputDeliveryIssue, isOwner),
        accountActor: message ? (await projectSessionMessageAccountActors(tx, [message]))[0] ?? null : null,
    };
}

/** A private History snapshot reads correction candidates only from its already admitted Session transcripts. */
export async function readCommittedQuestionCorrectionInputsInTx(tx: Tx, ownedSessions: readonly SessionTranscriptHeader[]) {
    const bySession = new Map<string, SessionQuestionCorrectionInputV1[]>();
    const localId = { startsWith: QUESTION_CORRECTION_LOCAL_ID_PREFIX_V1 };
    for (const sessions of portableQueryChunks({ values: ownedSessions, bindingsPerValue: 3 })) {
        const ids = sessions.map(session => session.id);
        const committed = await tx.sessionMessage.findMany({
            where: { ...buildSessionMessagesPublicationWhere(sessions), localId, messageRole: 'user' },
            select: { sessionId: true, id: true, seq: true, localId: true, createdAt: true, content: true, contentBytes: true,
                sidechainId: true, targetExecutionRunId: true, turnStartWitnessId: true, acceptedTurnKind: true,
                acceptedTurnId: true, deliveryResolution: true },
        });
        const retained = await tx.sessionPendingMessage.findMany({
            where: { sessionId: { in: ids }, localId, messageRole: 'user' },
            select: { ...retainedInputDeliverySelect, sessionId: true, id: true, localId: true, createdAt: true,
                content: true, turnStartWitnessId: true },
        });
        const inputs = new Map(ids.map(id => [id, [] as SessionQuestionCorrectionInputV1[]]));
        const pending = new Map(ids.map(id => [id, new Map<string, (typeof retained)[number]>()]));
        for (const row of retained) pending.get(row.sessionId)?.set(row.localId, row);
        for (const row of decodeStoredSessionMessages(committed)) {
            if (!row.localId) continue;
            const retained = pending.get(row.sessionId);
            const original = retained?.get(row.localId) ?? null;
            retained?.delete(row.localId);
            const witness = readInputTurnWitness(row);
            const resolution = readStoredSessionMessageDeliveryResolutionV1(row.deliveryResolution);
            if (!witness && resolution?.kind !== 'provider_accepted') continue;
            const content = SessionStoredMessageContentSchema.safeParse(row.content);
            if (!content.success) continue;
            const notDelivered = SessionMessageNotDeliveredV1Schema.safeParse(row.deliveryResolution?.notDelivered).data;
            const issue = !witness && !row.sidechainId ? readRetainedInputDeliveryIssue(original) : null;
            inputs.get(row.sessionId)?.push({
                id: row.id, seq: row.seq, localId: row.localId, createdAt: row.createdAt.getTime(), content: content.data, messageRole: 'user',
                ...(witness ? { turnStartWitnessId: witness } : {}),
                ...(resolution ? { deliveryResolution: resolution } : {}),
                ...(notDelivered ? { notDelivered } : {}),
                ...(issue ? { inputDeliveryIssue: issue } : {}),
            });
        }
        // External transcript Sessions can still have an owner-visible Pending original with a Home witness.
        for (const [sessionId, rows] of pending) {
            for (const row of rows.values()) {
                const witness = readInputTurnWitness(row);
                if (!witness) continue;
                const content = SessionStoredMessageContentSchema.safeParse(row.content);
                if (!content.success) continue;
                const issue = readRetainedInputDeliveryIssue(row);
                inputs.get(sessionId)?.push({
                    id: row.id, seq: 0, localId: row.localId, createdAt: row.createdAt.getTime(), content: content.data, messageRole: 'user',
                    turnStartWitnessId: witness, ...(issue ? { inputDeliveryIssue: issue } : {}),
                });
            }
        }
        for (const [sessionId, rows] of inputs) bySession.set(sessionId, rows);
    }
    return bySession;
}
