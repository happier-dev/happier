import { isContinuationLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { stopsClaimedForegroundInput } from '@/agent/runtime/session/input/foregroundInputStop';
import { isSessionOpenRequestV1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';
import { logger } from '@/ui/logger';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { projectUsageSessionMessageTimingV1 } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { DEFAULT_MANAGED_CONNECTION_POLICY } from '@happier-dev/connection-supervisor';
import { Socket } from 'socket.io-client';
import { INITIAL_SHARED_ACCOUNT_VIEW_CONNECT, type AccountUpdatesSocket } from './sessionClientTransport';
import { configuration } from '@/configuration';
import { resolvePermissionIntentFromSessionMetadata } from '@happier-dev/agents';
import { readModeLiftedByOwnMessage } from '@/agent/runtime/permissions/modeFromUserMessage';
import type { AgentPermissionIntentV1 } from '@happier-dev/protocol/runtime/permissionIntentV1';

import type {
    ClientToServerEvents,
    Metadata,
    ServerToClientEvents,
    Update,
    UserMessage,
} from '../../../types';
import { projectNativePendingPresentWriter } from '@happier-dev/agent-session-host/runtimeTurnOperations';
import type { PendingDeliveryBlockedReason } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import type { PendingClaimCustody } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { claimedPendingInputOriginal, quietClaimedFollowReport, type ClaimedPendingInputOriginal, UserMessageSchema } from '../../../types';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, SessionHumanPresenceSnapshotV1Schema, SessionHumanPresenceVisibleReplaceResultV1Schema } from '@happier-dev/protocol/sessions/presence/sessionHumanPresenceV1';
import { buildSessionRunnerUnavailableRefusal } from '@happier-dev/protocol/rpcErrors';
import { isAuthenticationError } from '@/api/client/httpStatusError';
import {
    blockPendingExecutionRunDelivery,
    blockPendingQueueV2Delivery,
    listPendingQueueV2LocalIdsFromServer,
    materializeNextPendingQueueV2Message,
    materializeNextPendingExecutionRunMessage,
    readPendingQueueMaterializationTransportDiagnostic,
    settlePendingQueueV2Admission,
    type PendingMaterializationDeliveryTiming,
    type PendingClaimForegroundState,
    type PendingQueueMaterializedMessage,
    type PendingQueueMaterializeNextResult,
    type PendingCustodyDeliveryStatus,
} from '../../pendingQueueV2Transport';
import { runPendingQueueV2ReleasedServerAdapter } from '../../pendingQueueV2ReleasedServerAdapter';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { SessionSyncPendingInputServerContractResult } from '@/api/clientCompatibility/sessionSyncPendingInputServerContract';
import { runSupervisedRequest } from '@/api/connection/requestSupervision/runSupervisedRequest';
import type { KnownPendingQueueState, PendingQueueState } from '../../pendingQueueState';
import type {
    MaterializeNextPendingOptions,
    MaterializeNextPendingResult,
    PendingMaterializationDiagnosticPhase,
    SessionProviderInputConsumer,
} from '../../sessionClientPort';
import { serializeAxiosErrorForLog } from '../../../client/serializeAxiosErrorForLog';
import { serializeEphemeralSendError } from '../transcript/ephemeralSendOutcome';
import type { SessionSnapshotRefreshReason } from '../../sessionSnapshotRefreshReason';
import {
    openSessionMessageContent,
    deriveSessionInputEqualityTagV1,
    encryptSessionPayload,
    type SessionStoredContentCryptoContext,
} from '@/session/transport/encryption/sessionEncryptionContext';
import type { SessionCatchUpRequest } from '../../sessionChangesSyncOnConnect';
import { coerceSessionUserPromptV1 } from '@happier-dev/protocol/sessions/messages/coerceSessionUserPromptV1';
import { SessionInputAdmissionReceiptV1Schema, assertSessionInputAdmissionReceiptForRequest, assertSessionInputStartedWorkReturnV1, SESSION_INPUT_REQUEST_META_KEY, SESSION_INPUT_AUTHORITY_META_KEY, readProtectedPendingInputAdmission, readSessionInputAuthority, readSessionInputSenderSessionIdV1, projectSettledSessionInputMeta, settleSessionInputRequest } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { answerReader, createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { PENDING_INPUT_PROTOCOL_VERSION_V3, PENDING_INPUT_PROTOCOL_VERSION_V5, PENDING_INPUT_PROTOCOL_VERSION_V7, PENDING_INPUT_PROTOCOL_VERSION_V8 } from '@happier-dev/protocol/clientCompatibility/primitives';
import { SessionBroadcastContainerSchema } from '@happier-dev/protocol/updates';
import type { SessionInputRequest, SessionInputAuthority, SessionInputSettlementValidationV1, SessionInputAdmissionRejectionCodeV1 } from '@happier-dev/protocol';
import { buildImmutableSessionInputEqualityEnvelopeV1 } from '@/session/services/sessionInputEqualityEnvelope';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { isFollowDeliveryMutedV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { readSessionDeliveryMutedScopes } from '@/api/sessionDeliveryMuteTransport';
import { findTranscriptEncryptedMessageByLocalIdV2 } from '../../transcriptMessageLookup';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { SessionInputDispatchAdmissionError } from '../../sessionInputDispatchAdmissionError';
import type { DiscussionAddressingV1, DiscussionAddressV1 } from '@happier-dev/protocol/discussions/references';

const sessionHumanPresenceSnapshotAnswer = answerReader(SessionHumanPresenceSnapshotV1Schema);
const sessionHumanPresenceVisibleReplaceAnswer = answerReader(SessionHumanPresenceVisibleReplaceResultV1Schema);

export type SessionInputProviderDispatchReconciliation = Readonly<{
    localId: string;
    claimedOriginal?: ClaimedPendingInputOriginal;
    discussionAddressing?: DiscussionAddressingV1;
    signal: AbortSignal;
}>;

export type SessionInputProviderDispatchAdmission = 'admitted' | 'withdrawn' | 'rejected' | 'held' | 'outcomeUnknown';

/**
 * The exact admission/custody facts this owner hands to one target-bound runtime
 * consumer. Runtime code composes this type; it must not publish a second
 * admitted-input schema or re-derive these facts from the pending row.
 */
export type ExecutionRunAdmittedPendingInputV1 = {
    [Key in keyof UserMessage as Key extends 'inputAdmissionReceipt' ? never : Key]: UserMessage[Key];
} & Readonly<{
    authorAccountId: string | null;
    inputAdmissionReceipt: PendingQueueMaterializedMessage['inputAdmissionReceipt'] | null;
    pendingProviderAction: PendingQueueMaterializedMessage['providerAction'] | null;
    pendingRequestedAction?: PendingQueueMaterializedMessage['requestedAction'];
    pendingClaimUpdatedAt?: number;
    isTogetherRunTurnCurrent?: () => boolean;
}>;

export type ExecutionRunPendingInputBinding = Readonly<{
    recipient: Readonly<{ kind: 'execution_run'; runId: string }>;
    sidechainId: string;
    isCurrent: () => boolean;
    foregroundState: () => PendingClaimForegroundState;
    readWaitingSendNowLocalIds?: () => readonly string[];
    readTogetherWithLocalId?: () => string | undefined;
    getMetadataSnapshot: () => Metadata | null;
    /** `refused`: this message is not for that Run. A failed read throws and leaves the message waiting. */
    readPermissionCeiling?: (
        request: SessionInputRequest,
        receipt: ReturnType<typeof assertSessionInputAdmissionReceiptForRequest>,
        localId: string,
    ) => Promise<AgentPermissionIntentV1 | 'refused' | undefined>;
    consume: (message: ExecutionRunAdmittedPendingInputV1, waitingSendNowLocalIds?: readonly string[]) => boolean;
    /** Home refused this claim before it reached the consumer, and the row was given back. */
    onClaimRefused?: (localId: string, code: SessionInputAdmissionRejectionCodeV1) => void;
    /** Existing Session pending-version wake, projected to this exact target. */
    wake?: () => void;
}>;

type ExecutionRunPendingMaterialization = ExecutionRunPendingInputBinding & Readonly<{
    wasAcceptedDuringMaterialization: (localId: string) => boolean;
    hasCustody: (localId: string) => boolean;
    markCustody: (localId: string) => void;
}>;

function arePendingQueueStatesEqual(left: PendingQueueState, right: PendingQueueState): boolean {
    if (left.known !== right.known) return false;
    if (!left.known || !right.known) return true;
    return left.pendingCount === right.pendingCount
        && left.pendingBlockedCount === right.pendingBlockedCount
        && left.pendingVersion === right.pendingVersion;
}

function createMaterializedPendingQueueUpdate(params: {
    sessionId: string;
    message: PendingQueueMaterializedMessage | null | undefined;
}): Update | null {
    const { message, sessionId } = params;
    if (!message?.content) return null;
    const createdAt = message.createdAt ?? Date.now();
    const updatedAt = message.updatedAt ?? createdAt;
    const syntheticMessageId = message.id
        ?? (message.localId ? `pending-claim:${message.localId}:${updatedAt}` : null);
    if (!syntheticMessageId) return null;
    return {
        id: `pending-materialized-${syntheticMessageId}`,
        seq: 0,
        createdAt,
        body: {
            t: 'new-message', delivery: 'full' as const,
            sid: sessionId,
            message: {
                id: syntheticMessageId,
                seq: message.seq,
                content: message.content,
                ...(message.inputAdmissionReceipt === null ? {} : { inputAdmissionReceipt: message.inputAdmissionReceipt }),
                localId: message.localId,
                createdAt,
                updatedAt,
                ...(typeof message.messageRole === 'string' ? { messageRole: message.messageRole } : {}),
            },
        },
    } as Update;
}

function readMaterializedPendingUserMessage(params: Readonly<{
    message: PendingQueueMaterializedMessage | null | undefined;
    sessionId: string;
    serverId: string | null;
}> & SessionStoredContentCryptoContext): UserMessage | null {
    const message = params.message;
    if (!message?.content) return null;
    const inputAdmissionReceipt = SessionInputAdmissionReceiptV1Schema.safeParse(message.inputAdmissionReceipt);
    if (message.inputAdmissionReceipt != null && !inputAdmissionReceipt.success) return null;
    let body: unknown;
    try {
        body = openSessionMessageContent({ ...params, content: message.content });
    } catch {
        return null;
    }
    const bodyWithTransportFields = {
        ...(body && typeof body === 'object' && !Array.isArray(body) ? body : {}),
        inputAdmissionReceipt: inputAdmissionReceipt.success ? inputAdmissionReceipt.data : undefined,
        callerInputConstraints: inputAdmissionReceipt.success ? inputAdmissionReceipt.data.callerInputConstraints : undefined,
        actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({
            requestRef: message.localId ?? null,
            persona: params.serverId ? { serverId: params.serverId, sessionId: params.sessionId } : null,
            messageRole: message.messageRole,
            inputAdmissionReceipt: message.inputAdmissionReceipt,
            inputAuthority: readSessionInputAuthority(body && typeof body === 'object' && 'meta' in body ? body.meta : undefined, 'stored'),
            origin: params.serverId && message.id && message.seq !== null
                ? { kind: 'session', session: { serverId: params.serverId, sessionId: params.sessionId }, messageId: message.id }
                : null,
        }),
        ...(message.localId ? { localId: message.localId } : {}),
        ...(typeof message.createdAt === 'number' ? { createdAt: message.createdAt } : {}),
        ...(typeof message.updatedAt === 'number' ? { pendingClaimUpdatedAt: message.updatedAt } : {}),
    };
    let parsed = UserMessageSchema.safeParse(bodyWithTransportFields);
    if (!parsed.success) {
        const coerced = coerceSessionUserPromptV1(bodyWithTransportFields);
        if (!coerced) return null;
        parsed = UserMessageSchema.safeParse({
            role: 'user',
            inputAdmissionReceipt: bodyWithTransportFields.inputAdmissionReceipt,
            callerInputConstraints: bodyWithTransportFields.callerInputConstraints,
            actionRequestAttributionV1: bodyWithTransportFields.actionRequestAttributionV1,
            content: { type: 'text', text: coerced.text },
            ...(message.localId ? { localId: message.localId } : {}),
            ...(typeof message.createdAt === 'number' ? { createdAt: message.createdAt } : {}),
            ...(typeof message.updatedAt === 'number' ? { pendingClaimUpdatedAt: message.updatedAt } : {}),
            meta: (bodyWithTransportFields as Record<string, unknown>).meta,
        });
    }
    if (!parsed.success) return null;
    const receipt = inputAdmissionReceipt.success ? inputAdmissionReceipt.data : undefined;
    return {
        ...parsed.data,
        ...projectNativePendingPresentWriter({
            receipt,
            attribution: parsed.data.actionRequestAttributionV1,
        }),
    };
}

type ReconciledPendingInput =
    | Readonly<{ status: 'legacy'; message: PendingQueueMaterializedMessage }>
    | Readonly<{ status: 'admitted'; message: PendingQueueMaterializedMessage; quietFollowReport?: true }>
    | Readonly<{ status: 'rejected'; code?: SessionInputAdmissionRejectionCodeV1 }>
    | Readonly<{ status: 'held' }>
    | Readonly<{ status: typeof REQUESTER_ADMITTED_FACTS_UNAVAILABLE; error: SessionInputDispatchAdmissionError }>
    | Readonly<{ status: 'outcomeUnknown' }>
    // Stored content this Session key cannot open. Opening is deterministic, so
    // only a different key can change the outcome.
    | Readonly<{ status: 'undecryptable' }>;

/** Same Session key by value: only a different key can open a row this one could not. */
function isSameStoredContentKey(a: SessionStoredContentCryptoContext, b: SessionStoredContentCryptoContext): boolean {
    if (a.mode !== b.mode) return false;
    if (a.mode === 'plain' || b.mode === 'plain') return true;
    return a.ctx.encryptionVariant === b.ctx.encryptionVariant
        && Buffer.compare(Buffer.from(a.ctx.encryptionKey), Buffer.from(b.ctx.encryptionKey)) === 0;
}

function readPendingStoredPayload(
    message: PendingQueueMaterializedMessage,
    crypto: SessionStoredContentCryptoContext,
): Record<string, unknown> | null {
    if (!message.content) return null;
    let payload: unknown;
    try {
        payload = openSessionMessageContent({ ...crypto, content: message.content });
    } catch {
        return null;
    }
    return payload && typeof payload === 'object' && !Array.isArray(payload)
        ? payload as Record<string, unknown>
        : null;
}

function buildInputSettlementValidation(
    request: SessionInputRequest,
    autonomousCheckIn?: Readonly<{ afterTurns: number | null }>,
): SessionInputSettlementValidationV1 | undefined {
    const validation = {
        ...(request.sourceSession
            ? { sourceSession: request.sourceSession }
            : {}),
        ...(request.v === 1 && request.automation ? { automation: request.automation } : {}),
        ...(request.replyIntent ? { reply: { mode: request.replyIntent.mode,
            ...(request.replyIntent.humanOrigin ? { humanOrigin: request.replyIntent.humanOrigin } : {}),
            ...(request.discussionAddressing ? { discussion: request.discussionAddressing } : {}),
            ...(request.v === 2 ? { workflow: request.workflow } : {}),
            ...(request.actionRequestAttributionV1 ? { actionRequestAttributionV1: request.actionRequestAttributionV1 } : {}),
            ...(request.sourceSession ? { sourceSession: request.sourceSession } : {}) } } : {}),
        ...(request.v === 1 && request.returnedAnswer ? { returnedAnswer: request.returnedAnswer } : {}),
        ...(request.v === 1 && autonomousCheckIn ? { autonomousCheckIn } : {}),
    };
    return Object.keys(validation).length > 0 ? validation : undefined;
}

async function reconcileProtectedPendingInput(params: Readonly<{
    socket: Socket<ServerToClientEvents, ClientToServerEvents>;
    serverId: string;
    sessionId: string;
    token: string;
    message: PendingQueueMaterializedMessage;
    metadata: Metadata | null;
    /** The Session's person keeps its mode in a record this computer can't read. */
    modeIsSealed?: boolean;
    followOwnMode?: (mode: AgentPermissionIntentV1) => Promise<void>;
    crypto: SessionStoredContentCryptoContext;
    executionRun?: boolean;
    readRunPermissionCeiling?: ExecutionRunPendingInputBinding['readPermissionCeiling'];
    readEffectiveClaimedFollow?: (localId: string, signal?: AbortSignal) => Promise<'wake' | 'next_turn' | null>;
    signal?: AbortSignal;
    expectedDiscussionAddressing?: DiscussionAddressingV1;
    readCurrentAutonomousCheckIn?: (origin?: DiscussionAddressV1) => Promise<Readonly<{ afterTurns: number | null }> | null>;
}>): Promise<ReconciledPendingInput> {
    const localId = params.message.localId;
    const expectedAddress = params.expectedDiscussionAddressing;
    const payload = readPendingStoredPayload(params.message, params.crypto);
    if (!localId || !params.message.content || !payload) return { status: expectedAddress ? 'rejected' : 'undecryptable' };
    const meta = payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)
        ? payload.meta as Record<string, unknown>
        : {};
    const admission = readProtectedPendingInputAdmission(meta, params.message.inputAdmissionReceipt);
    const request = admission?.request;
    const originalAddress = request?.discussionAddressing;
    if (expectedAddress && (!originalAddress || originalAddress.discussionId !== expectedAddress.discussionId
        || originalAddress.messageId !== expectedAddress.messageId || originalAddress.throughSeq !== expectedAddress.throughSeq
        || originalAddress.participantSessionId !== expectedAddress.participantSessionId
        || expectedAddress.participantSessionId !== params.sessionId)) return { status: 'rejected' };
    // The person's Resume without a message has done its work once this runner is up. It isn't part of the conversation,
    // so it ends here, before anything is written to the transcript.
    if (isSessionOpenRequestV1(payload)) {
        const result = await settlePendingQueueV2Admission({ signal: params.signal, socket: params.socket,
            sessionId: params.sessionId, localId, decision: { kind: 'reject', code: 'session_input_cancelled' } });
        return result.status === 'rejected' ? { status: 'rejected', code: result.code } : { status: 'outcomeUnknown' };
    }
    const settledAuthority = admission?.settledAuthority;
    const requestEqualityEvidenceV1 = params.executionRun && params.crypto.mode === 'e2ee'
        ? {
            kind: 'e2eeTag' as const,
            tag: deriveSessionInputEqualityTagV1({
                ctx: params.crypto.ctx,
                sessionId: params.sessionId,
                requestEnvelope: buildImmutableSessionInputEqualityEnvelopeV1({ localId, record: payload }),
                requestedAction: params.message.requestedAction ?? { v: 1, kind: 'enqueue' },
            }),
        }
        : undefined;
    if (!Object.hasOwn(meta, SESSION_INPUT_REQUEST_META_KEY) && !Object.hasOwn(meta, SESSION_INPUT_AUTHORITY_META_KEY)) {
        const retainedReceipt = createStoredReadSchema(SessionInputAdmissionReceiptV1Schema).safeParse(params.message.inputAdmissionReceipt);
        if (retainedReceipt.success && retainedReceipt.data.issuer === 'authenticatedMachine'
            && retainedReceipt.data.discussionAddressing?.participantSessionId === params.sessionId) {
            // Unresolved Discussion custody has no permission authority. Even
            // after an ordinary restore it must re-enter the Pending owner,
            // which alone can retain its hold, before any provider delivery.
            const result = await settlePendingQueueV2Admission({ signal: params.signal, socket: params.socket,
                sessionId: params.sessionId, localId, decision: { kind: 'reject', code: 'session_input_untrusted_assertion' } });
            return result.status === 'held' ? { status: 'held' }
                : result.status === 'rejected' ? { status: 'rejected', code: result.code } : { status: 'outcomeUnknown' };
        }
        const retainedFollowInput = retainedReceipt.success && retainedReceipt.data.followDeliveryV1 !== undefined;
        if ((!params.executionRun && params.message.seq === null) || requestEqualityEvidenceV1 || retainedFollowInput) {
            const result = await settlePendingQueueV2Admission({
                signal: params.signal,
                socket: params.socket, sessionId: params.sessionId, localId,
                decision: { kind: 'admit', finalContent: params.message.content,
                    usageTimingV1: projectUsageSessionMessageTimingV1({ sessionId: params.sessionId,
                        message: { id: params.message.id ?? localId, localId, content: payload,
                            ...(params.message.createdAt === null ? {} : { createdAt: params.message.createdAt }) } }),
                    ...(requestEqualityEvidenceV1 ? { requestEqualityEvidenceV1 } : {}) },
            });
            if (result.status === 'rejected') return { status: 'rejected', code: result.code };
            if (result.status === 'held') return { status: 'held' };
            if (result.status === 'outcomeUnknown' || result.localId !== localId) return { status: 'outcomeUnknown' };
            if (retainedFollowInput) return { status: 'admitted', message: params.message };
        }
        return { status: 'legacy', message: params.message };
    }
    if (!request) {
        const result = await settlePendingQueueV2Admission({
            signal: params.signal,
            socket: params.socket,
            sessionId: params.sessionId,
            localId,
            decision: { kind: 'reject', code: 'session_input_invalid' },
        });
        return result.status === 'outcomeUnknown'
            ? { status: 'outcomeUnknown' }
            : { status: 'rejected', ...(result.status === 'rejected' ? { code: result.code } : {}) };
    }

    let inputAdmissionReceipt: ReturnType<typeof assertSessionInputAdmissionReceiptForRequest>;
    try {
        inputAdmissionReceipt = assertSessionInputAdmissionReceiptForRequest({
            request,
            inputAdmissionReceipt: createStoredReadSchema(SessionInputAdmissionReceiptV1Schema).parse(params.message.inputAdmissionReceipt),
        });
        assertSessionInputStartedWorkReturnV1(request.v === 1 ? request.returnedAnswer : undefined, inputAdmissionReceipt);
    } catch {
        const validation = buildInputSettlementValidation(request);
        const result = await settlePendingQueueV2Admission({
            signal: params.signal,
            socket: params.socket,
            sessionId: params.sessionId,
            localId,
            decision: {
                kind: 'reject',
                code: 'session_input_untrusted_assertion',
                ...(validation ? { validation } : {}),
            },
        });
        return result.status === 'outcomeUnknown'
            ? { status: 'outcomeUnknown' }
            : { status: 'rejected', ...(result.status === 'rejected' ? { code: result.code } : {}) };
    }

    const senderSessionId = readSessionInputSenderSessionIdV1(request);
    const discussionAddressing = request.discussionAddressing;
    const follow = request.v === 1 ? request.followDeliveryV1 : undefined;
    const sessionFollow = follow && 'sourceSessionId' in follow.original ? follow : undefined;
    let quietFollowReport = false;
    if ((!settledAuthority || sessionFollow) && (senderSessionId || discussionAddressing)) {
        const scopes = await readSessionDeliveryMutedScopes({
            receiver: { kind: 'session', sessionId: params.sessionId }, token: params.token,
            ...(params.signal ? { signal: params.signal } : {}),
        });
        // Only a mute that was read stops a message; a list that can't be read holds nothing back.
        if (scopes && isFollowDeliveryMutedV1(scopes, { ...(senderSessionId ? { senderSessionId } : {}),
            source: discussionAddressing ? { kind: 'discussion', discussionId: discussionAddressing.discussionId }
                : { kind: 'session', sessionId: senderSessionId! } })) {
            const effectiveDelivery = sessionFollow && !discussionAddressing && params.readEffectiveClaimedFollow
                ? await params.readEffectiveClaimedFollow(localId, params.signal).catch(() => undefined)
                : null;
            if (effectiveDelivery === null && !settledAuthority) {
                const validation = buildInputSettlementValidation(request);
                const result = await settlePendingQueueV2Admission({
                    signal: params.signal, socket: params.socket, sessionId: params.sessionId, localId,
                    decision: { kind: 'reject', code: 'session_input_muted', ...(validation ? { validation } : {}) },
                });
                return result.status === 'outcomeUnknown' ? { status: 'outcomeUnknown' }
                    : { status: 'rejected', ...(result.status === 'rejected' ? { code: result.code } : {}) };
            }
            quietFollowReport = effectiveDelivery === 'next_turn' && sessionFollow?.delivery === 'wake';
        }
    }

    let runPermissionCeiling: AgentPermissionIntentV1 | 'refused' | undefined;
    if (!settledAuthority && payload.role === 'user' && params.readRunPermissionCeiling) {
        try {
            runPermissionCeiling = await params.readRunPermissionCeiling(request, inputAdmissionReceipt, localId);
        } catch {
            return { status: 'outcomeUnknown' };
        }
    }
    let authority: SessionInputAuthority;
    let ownMode: AgentPermissionIntentV1 | undefined;
    try {
        if (settledAuthority) {
            authority = settledAuthority;
        } else {
            if (runPermissionCeiling === 'refused') throw new Error('Returned work is not for this Run');
            const sessionMode = resolvePermissionIntentFromSessionMetadata(params.metadata)?.intent ?? 'default';
            const startedAgain = params.metadata?.permissionModeUpdatedAt === 0;
            const lifted = runPermissionCeiling === undefined && params.modeIsSealed
                ? readModeLiftedByOwnMessage(request, inputAdmissionReceipt, meta.permissionMode, sessionMode, startedAgain) : undefined;
            if (startedAgain && inputAdmissionReceipt.verifiedPresentUser) ownMode = lifted;
            const currentSessionPermissionCeiling = runPermissionCeiling ?? lifted ?? sessionMode;
            authority = settleSessionInputRequest({ request, currentSessionPermissionCeiling, inputAdmissionReceipt });
        }
    } catch {
        const result = await settlePendingQueueV2Admission({
            signal: params.signal,
            socket: params.socket,
            sessionId: params.sessionId,
            localId,
            decision: {
                kind: 'reject',
                code: 'session_input_permission_ceiling_rejected',
                ...(buildInputSettlementValidation(request)
                    ? { validation: buildInputSettlementValidation(request) }
                    : {}),
            },
        });
        return result.status === 'outcomeUnknown'
            ? { status: 'outcomeUnknown' }
            : { status: 'rejected', ...(result.status === 'rejected' ? { code: result.code } : {}) };
    }
    // Protected attribution retains the originating Discussion across later
    // addressed inputs; the current addressed Discussion is otherwise the root.
    const causeOrigin = request.actionRequestAttributionV1?.origin;
    const originatingDiscussion = causeOrigin?.kind === 'discussion' ? causeOrigin.discussion
        : request.discussionAddressing ? { serverId: params.serverId, discussionId: request.discussionAddressing.discussionId }
        : undefined;
    const mustReadAutonomousCheckIn = !settledAuthority && request.sourceSession && !(request.v === 1 && request.returnedAnswer);
    const autonomousCheckIn = settledAuthority ? undefined : await params.readCurrentAutonomousCheckIn?.(originatingDiscussion)
        .catch((error: unknown) => {
            if (error instanceof SessionInputDispatchAdmissionError && error.code === REQUESTER_ADMITTED_FACTS_UNAVAILABLE) return error;
            throw error;
        });
    // A preference that can't be read holds no message: Home then counts the
    // exchange by the check-in it already keeps, or by the default.
    if (mustReadAutonomousCheckIn && autonomousCheckIn instanceof SessionInputDispatchAdmissionError) {
        return { status: REQUESTER_ADMITTED_FACTS_UNAVAILABLE, error: autonomousCheckIn };
    }
    const finalPayload = settledAuthority ? payload : {
        ...payload,
        meta: projectSettledSessionInputMeta({ meta, request, authority, inputAdmissionReceipt, encryptionMode: params.crypto.mode }),
    };
    const finalContent = settledAuthority ? params.message.content : params.message.content.t === 'plain'
        ? { t: 'plain' as const, v: finalPayload }
        : params.crypto.mode === 'e2ee'
            ? {
                t: 'encrypted' as const,
                c: encryptSessionPayload({ ctx: params.crypto.ctx, payload: finalPayload }),
            }
            : null;
    if (!finalContent) return { status: 'undecryptable' };
    const validation = buildInputSettlementValidation(request,
        autonomousCheckIn instanceof SessionInputDispatchAdmissionError ? undefined : autonomousCheckIn ?? undefined);
    const result = await settlePendingQueueV2Admission({
        signal: params.signal,
        socket: params.socket,
        sessionId: params.sessionId,
        localId,
        decision: {
            kind: 'admit',
            finalContent,
            usageTimingV1: projectUsageSessionMessageTimingV1({ sessionId: params.sessionId,
                message: { id: params.message.id ?? localId, localId, content: finalPayload,
                    ...(params.message.createdAt === null ? {} : { createdAt: params.message.createdAt }) } }),
            ...(requestEqualityEvidenceV1 ? { requestEqualityEvidenceV1 } : {}),
            ...(validation ? { validation } : {}),
        },
    });
    if (result.status === 'rejected') return { status: 'rejected', code: result.code };
    if (result.status === 'held') return { status: 'held' };
    if (result.status === 'outcomeUnknown') return { status: 'outcomeUnknown' };
    if (result.localId !== localId) return { status: 'outcomeUnknown' };
    if (ownMode) await params.followOwnMode?.(ownMode);
    return {
        status: 'admitted',
        message: { ...params.message, content: finalContent },
        ...(quietFollowReport ? { quietFollowReport: true as const } : {}),
    };
}

function readPlannedServerRestartRetryAfterMs(payload: unknown): number | undefined {
    if (!payload || typeof payload !== 'object') return undefined;
    const raw = (payload as { retryAfterMs?: unknown }).retryAfterMs;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) return undefined;
    return Math.trunc(raw);
}

function reportPendingMaterializationDiagnosticPhase(
    observer: ((phase: PendingMaterializationDiagnosticPhase) => void) | undefined,
    phase: PendingMaterializationDiagnosticPhase,
): void {
    try {
        observer?.(phase);
    } catch {
        // Diagnostics must never alter materialization or provider-custody behavior.
    }
}

type MetadataUpdateWaitScope = 'with-account-recovery' | 'session-only';

export type SessionClientInteractionApi = Readonly<{
    getPendingMessageEditHoldIds: () => readonly string[] | null;
    readonly unstagedPendingClaimLocalIds: ReadonlySet<string>;
    hasAccountMetadataWaiters: () => boolean;
    reconcileSessionInputForProviderDispatch: (input: SessionInputProviderDispatchReconciliation) => Promise<SessionInputProviderDispatchAdmission>;
    onUserMessage: (callback: SessionProviderInputConsumer) => void;
    waitForMetadataUpdate: (abortSignal?: AbortSignal, scope?: MetadataUpdateWaitScope) => Promise<boolean>;
    ensureMetadataSnapshot: (opts?: { timeoutMs?: number; abortSignal?: AbortSignal }) => Promise<Metadata | null>;
    refreshSessionSnapshotFromServerBestEffort: (opts?: { reason?: SessionSnapshotRefreshReason }) => Promise<void>;
    refreshSessionSnapshotFromServerRequired: (opts?: { reason?: SessionSnapshotRefreshReason; waitForRateLimit?: AbortSignal }) => Promise<void>;
    close: () => Promise<void>;
    installSessionSocketEventHandlers: (socket: Socket<ServerToClientEvents, ClientToServerEvents>) => void;
    listPendingMessageQueueV2LocalIds: () => Promise<string[]>;
    peekPendingMessageQueueV2Count: () => Promise<number>;
    reconcilePendingQueueState: (opts?: { force?: boolean }) => Promise<boolean>;
    materializeNextPendingMessageSafely: (opts?: MaterializeNextPendingOptions, scope?: 'foreground_turn') => Promise<MaterializeNextPendingResult>;
    materializeNextExecutionRunPendingMessageSafely: (target: ExecutionRunPendingMaterialization, opts?: MaterializeNextPendingOptions) => Promise<MaterializeNextPendingResult>;
    popPendingMessage: () => Promise<boolean>;
}>;

export function createSessionClientInteractionApi(
    deps: Readonly<{
        serverId: string;
        getServerIdentityId: () => string | null | undefined;
        sessionId: string;
        token: string;
        readCurrentAutonomousCheckIn?: (origin?: DiscussionAddressV1) => Promise<Readonly<{ afterTurns: number | null }> | null>;
        serverUrl?: string;
        signal?: AbortSignal;
        getClosed: () => boolean;
        setClosed: (value: boolean) => void;
        getSocket: () => Socket<ServerToClientEvents, ClientToServerEvents>;
        getSessionConnectionEpoch: () => number;
        getSessionSyncPendingInputServerContractResult: () => SessionSyncPendingInputServerContractResult | null;
        getUserSocket: () => AccountUpdatesSocket | null;
        getSessionConnectionSupervisor: () => import('@happier-dev/connection-supervisor').ManagedConnectionSupervisor | null;
        getRpcHandlerManager: () => Pick<RpcHandlerManager, 'handleRequest'>;
        getMetadata: () => Metadata | null;
        isModeSealed?: () => boolean;
        /** The person's own message started the Session again: the mode it names is the Session's from now on. */
        followOwnMode?: (mode: AgentPermissionIntentV1) => Promise<void>;
        setMetadata: (metadata: Metadata | null) => void;
        getMetadataVersion: () => number;
        setMetadataVersion: (version: number) => void;
        onMetadataUpdated: (handler: () => void) => void;
        offMetadataUpdated: (handler: () => void) => void;
        onPendingMessageEditHoldIdsChanged?: () => void;
        getAgentStateVersion: () => number;
        getRuntimeActivityRevision?: () => number | null;
        getPendingWakeSeq: () => number;
        getProviderInputBacklog: () => UserMessage[];
        setProviderInputConsumer: (callback: SessionProviderInputConsumer | null) => void;
        readRetainedContextLocalIds?: () => readonly string[];
        readQuietReportLocalIds?: () => readonly string[];
        /** The host's held Pending localIds and their witnessed provider acceptances. */
        readPendingClaimCustody?: () => PendingClaimCustody;
        applyPendingCustodyDeliveryStatuses?: (
            localIds: readonly string[],
            statuses: readonly PendingCustodyDeliveryStatus[],
        ) => Promise<void>;
        /** The claim reply proves every held custody status through its Pending version. */
        observePendingCustodyStatusesCurrentAt?: (pendingVersion: number, localIds: readonly string[]) => void;
        observeRetainedPendingContext?: (state: KnownPendingQueueState, localIds: readonly string[]) => void;
        getProviderInputConsumerAttachedAtMs: () => number | null;
        setProviderInputConsumerAttachedAtMs: (value: number | null) => void;
        wakePendingMaterialization: () => void;
        kickUserSocketConnect: () => void;
        catchUpSessionMessages: (request: SessionCatchUpRequest) => Promise<void>;
        getLastObservedMessageSeq: () => number;
        getStartupMessageCatchUpExplicitAfterSeq: () => number | null;
        getStartedByDaemonProcess: () => boolean;
        getMetadataStartedBy: () => string | null;
        getMetadataStartedFromDaemon: () => boolean | null;
        getStartupMessageCatchUpStarted: () => boolean;
        setStartupMessageCatchUpStarted: (value: boolean) => void;
        enqueueSessionUserMessage: (params: Readonly<{ text: string; localId?: string; meta?: Record<string, unknown> }>) => Promise<void> | void;
        syncSessionSnapshotFromServer: (opts: { reason: SessionSnapshotRefreshReason; waitForRateLimit?: AbortSignal }) => Promise<boolean>;
        reconcileTurnStatusBeforePendingMaterialization: () => Promise<boolean>;
        logPendingMaterializationSkip?: (stage: string) => void;
        maybeScheduleUserSocketDisconnect: () => void;
        handleSessionScopedUpdate: (data: Update) => void;
        onSessionFollowInvalidated?: () => void;
        onSessionFinished?: (turnId: string) => void;
        onSessionFinishedReconnect?: () => void;
        deliverMaterializedUserMessageToAgentQueue?: (
            message: UserMessage,
            providerAction: PendingQueueMaterializedMessage['providerAction'],
            requestedAction?: PendingQueueMaterializedMessage['requestedAction'],
        ) => boolean;
        readEffectiveClaimedFollow?: (localId: string, signal?: AbortSignal) => Promise<'wake' | 'next_turn' | null>;
        /** Whether this publisher holds that input now, from its hand-over until its outcome is settled. */
        hasPendingProviderInput: (localId: string) => boolean;
        /** Held inputs Home has blocked. It only hands such an input over again once a person sent it again. */
        readBlockedPendingProviderInputLocalIds?: () => readonly string[];
        clearPendingMaterializedState: () => void;
        getPendingQueueMaterializedLocalIdsSize: () => number;
        markPendingQueueMaterializedLocalId: (localId: string, providerAction?: PendingQueueMaterializedMessage['providerAction'] | null) => void;
        settleUndispatchedPendingClaim?: (localId: string, signal?: AbortSignal) => Promise<boolean> | undefined;
        shouldAttemptPendingMaterialization: () => boolean;
        getPendingClaimForegroundState: () => PendingClaimForegroundState;
        allowTogetherPendingDrain?: () => boolean;
        resolvePendingClaimDeliveryTiming?: (
            requested: PendingMaterializationDeliveryTiming | undefined,
        ) => PendingMaterializationDeliveryTiming | undefined;
        /** @deprecated The server Pending claim is the only Activity timing owner. */
        shouldDeferPendingQueueDrainForRuntimeActivity?: (opts: Readonly<{
            deliveryTiming?: PendingMaterializationDeliveryTiming;
        }>) => boolean;
        getPendingQueueState: () => PendingQueueState;
        applyPendingQueueState: (state: KnownPendingQueueState) => boolean;
        onPendingQueueStateChanged: () => void;
        getStoredContentCryptoContext: () => SessionStoredContentCryptoContext;
    }>,
): SessionClientInteractionApi {
    let pendingMessageEditHoldIds: readonly string[] | null = null;
    const replacePendingMessageEditHoldIds = (ids: readonly string[] | null): void => {
        if (pendingMessageEditHoldIds === ids || (pendingMessageEditHoldIds !== null && ids !== null
            && pendingMessageEditHoldIds.length === ids.length
            && pendingMessageEditHoldIds.every((id, index) => id === ids[index]))) return;
        pendingMessageEditHoldIds = ids;
        deps.onPendingMessageEditHoldIdsChanged?.();
    };
    const serverUrl = deps.serverUrl ?? resolveServerHttpBaseUrl();
    const metadataWaitAbortController = new AbortController();
    let activeAccountMetadataWaiters = 0;
    // Rows this client's Session key cannot open. Retrying cannot succeed under
    // the same key, so a row is classified once per key and not re-polled.
    let undecryptablePending: { crypto: SessionStoredContentCryptoContext; localIds: Set<string> } | null = null;
    const pendingRpcResponses = new Set<Promise<void>>();
    // The claim reply gives this runner custody before admission can stage it for delivery.
    const unstagedPendingClaimLocalIds = new Set<string>();
    let pendingQueueStateReconcileInFlight: Promise<boolean> | null = null;
    let lastPendingQueueStateReconcileAt = 0;

    /** Give a claimed input that this computer can't deliver back to the person, with its reason. */
    const blockClaimedInput = async (
        localId: string,
        reason: PendingDeliveryBlockedReason,
        runClaim?: Pick<Parameters<typeof blockPendingExecutionRunDelivery>[0], 'socket' | 'recipient'>,
    ): Promise<boolean> => {
        const input = { sessionId: deps.sessionId, localId, reason, signal: deps.signal ?? metadataWaitAbortController.signal };
        try {
            const blocked = runClaim
                ? await blockPendingExecutionRunDelivery({ ...input, ...runClaim })
                : await runWithServerHttpBaseUrl(serverUrl, () => blockPendingQueueV2Delivery({ ...input, token: deps.token }));
            if (!runClaim) {
                unstagedPendingClaimLocalIds.delete(localId);
                if (blocked.pendingQueueState && deps.applyPendingQueueState(blocked.pendingQueueState)) {
                    deps.onPendingQueueStateChanged();
                }
            }
            return true;
        } catch (error) {
            if (isAuthenticationError(error)) throw error;
            logger.infoFile('[pendingQueue] claimed input block failed', { sessionId: deps.sessionId,
                localId, reason, error: serializeEphemeralSendError(error) });
            return false;
        }
    };

    const runMaterializeNextPendingMessageInner = async (
        opts: MaterializeNextPendingOptions = {}, target?: ExecutionRunPendingMaterialization, scope?: 'foreground_turn',
    ): Promise<{
        didMaterialize: boolean;
        result: MaterializeNextPendingResult;
    }> => {
        const contractResult = deps.getSessionSyncPendingInputServerContractResult();
        const socket = deps.getSocket();
        const hasCurrentContractAuthority = (): boolean => (
            deps.getSessionSyncPendingInputServerContractResult() === contractResult
            && contractResult !== null
            && contractResult.sessionConnectionEpoch === deps.getSessionConnectionEpoch()
            && contractResult.socket === socket
            && deps.getSocket() === socket
            && socket.connected === true
            && !deps.getClosed()
            && (!target || target.isCurrent())
        );
        if (!contractResult || !hasCurrentContractAuthority()) {
            return { didMaterialize: false, result: { type: 'retryable_transport' } };
        }
        if (contractResult.mode === 'auth_failed') {
            return { didMaterialize: false, result: { type: 'auth_failure' } };
        }
        if (contractResult.pendingInput === 'indeterminate') {
            return { didMaterialize: false, result: { type: 'retryable_transport' } };
        }
        const serverIdentityId = deps.getServerIdentityId();
        if (serverIdentityId === undefined) {
            return { didMaterialize: false, result: { type: 'retryable_transport' } };
        }
        const collectedLocalIds = target ? undefined : opts.collectedSessionMessageLocalIds;
        const retainedContextLocalIds = target ? [] : [...new Set([
            ...deps.readRetainedContextLocalIds?.() ?? [],
            ...opts.retainedFollowWakeLocalIds ?? [],
            ...collectedLocalIds ?? [],
        ])];
        const quietReportLocalIds = deps.readQuietReportLocalIds?.().filter(localId => retainedContextLocalIds.includes(localId)) ?? [];
        if (retainedContextLocalIds.length > 0
            && (contractResult.pendingInputProtocolVersion ?? 0) < PENDING_INPUT_PROTOCOL_VERSION_V5) {
            return { didMaterialize: false, result: { type: 'unsupported', code: 'session_input_target_update_required' } };
        }
        if (target && (contractResult.pendingInputProtocolVersion ?? 0) < PENDING_INPUT_PROTOCOL_VERSION_V3) {
            return {
                didMaterialize: false,
                result: { type: 'unsupported', code: 'session_input_target_update_required' },
            };
        }
        const supervisor = deps.getSessionConnectionSupervisor();
        if (!supervisor) {
            return { didMaterialize: false, result: { type: 'retryable_transport' } };
        }
        const reportDiagnosticPhase = (phase: PendingMaterializationDiagnosticPhase): void => {
            reportPendingMaterializationDiagnosticPhase(opts.onDiagnosticPhase, phase);
        };
        if (contractResult.pendingInput === 'released_server_v0_2_1') {
            // This Home cannot distinguish a steer from the next ordinary turn.
            if (scope === 'foreground_turn') return { didMaterialize: false, result: { type: 'no_pending' } };
            try {
                const result = await runSupervisedRequest({
                    supervisor,
                    requireAuth: true,
                    requireOnline: false,
                    request: () => runPendingQueueV2ReleasedServerAdapter({
                        signal: deps.signal ?? metadataWaitAbortController.signal,
                        token: deps.token,
                        serverUrl,
                        sessionId: deps.sessionId,
                        contractResult,
                        getContractResult: deps.getSessionSyncPendingInputServerContractResult,
                        getSessionConnectionEpoch: deps.getSessionConnectionEpoch,
                        getSocket: deps.getSocket,
                        isRuntimeAuthorityCurrent: () => (
                            deps.getSessionConnectionSupervisor() === supervisor
                            && !deps.getClosed()
                            && supervisor.getState().phase !== 'auth_failed'
                        ),
                        ...deps.getStoredContentCryptoContext(),
                        deliverMaterializedUserMessageToAgentQueue: (message, providerAction) =>
                            deps.deliverMaterializedUserMessageToAgentQueue?.(message, providerAction) ?? false,
                        reportDiagnosticPhase,
                    }),
                });
                return { didMaterialize: result.type === 'materialized', result };
            } catch (error) {
                if (isAuthenticationError(error)) throw error;
                return { didMaterialize: false, result: { type: 'retryable_transport' } };
            }
        }
        const deliveryTiming = target ? opts.deliveryTiming
            : deps.resolvePendingClaimDeliveryTiming?.(opts.deliveryTiming) ?? opts.deliveryTiming;
        const togetherTurn = (contractResult.pendingInputProtocolVersion ?? 0) >= PENDING_INPUT_PROTOCOL_VERSION_V8
            && !target && !retainedContextLocalIds.length && opts.togetherTurn?.signal.aborted === false
            && scope !== 'foreground_turn' ? opts.togetherTurn : undefined;
        let togetherRunOpeningLocalId: string | undefined;
        let materializeResult: PendingQueueMaterializeNextResult | null;
        let targetAuthorAccountId: string | null = null;
        let claimCustodyLocalIds: readonly string[] = [];
        const blockedBeforeClaimLocalIds = deps.readBlockedPendingProviderInputLocalIds?.() ?? [];
        try {
            reportDiagnosticPhase('materialize.server_claim');
            materializeResult = await runSupervisedRequest({
                supervisor,
                requireAuth: true,
                requireOnline: false,
                request: async () => {
                    if (target) {
                        const foregroundState = target.foregroundState();
                        const supportsWaitingSendNow = (contractResult.pendingInputProtocolVersion ?? 0) >= PENDING_INPUT_PROTOCOL_VERSION_V7;
                        togetherRunOpeningLocalId = foregroundState === 'active_steerable'
                            && (contractResult.pendingInputProtocolVersion ?? 0) >= PENDING_INPUT_PROTOCOL_VERSION_V8
                            ? target.readTogetherWithLocalId?.() : undefined;
                        const result = await materializeNextPendingExecutionRunMessage({
                            signal: deps.signal ?? metadataWaitAbortController.signal,
                            socket, sessionId: deps.sessionId, recipient: target.recipient,
                            sidechainId: target.sidechainId,
                            deliveryTiming: deliveryTiming ?? 'after_foreground_ready',
                            foregroundState,
                            ...(togetherRunOpeningLocalId ? { togetherWithLocalId: togetherRunOpeningLocalId } : {}),
                            ...(supportsWaitingSendNow && target.readWaitingSendNowLocalIds ? {
                                waitingSendNowLocalIds: foregroundState === 'ready' ? [] : [...target.readWaitingSendNowLocalIds()],
                            } : {}),
                        });
                        targetAuthorAccountId = result.authorAccountId;
                        return result;
                    }
                    if (stopsClaimedForegroundInput(opts.admissionSignal)) return null;
                    const foregroundState = deps.getPendingClaimForegroundState();
                    // The terminal projection can become ready before the restart boundary receives
                    // its receipt. A pass admitted for the current turn cannot open another one.
                    if (scope === 'foreground_turn' && foregroundState === 'ready') return null;
                    const pendingQueueState = deps.getPendingQueueState();
                    const custody = retainedContextLocalIds.length ? undefined : deps.readPendingClaimCustody?.();
                    claimCustodyLocalIds = custody?.custodyLocalIds ?? [];
                    return await runWithServerHttpBaseUrl(serverUrl, async () => materializeNextPendingQueueV2Message({
                        signal: deps.signal ?? metadataWaitAbortController.signal,
                        token: deps.token,
                        sessionId: deps.sessionId,
                        socket,
                        knownPendingVersion: pendingQueueState.known ? pendingQueueState.pendingVersion : undefined,
                        deliveryStateOptIn: true,
                        deliveryTiming: deliveryTiming ?? 'after_foreground_ready',
                        foregroundState,
                        ...(!target && opts.collectAfterMinutes !== undefined
                            ? { collectAfterMinutes: opts.collectAfterMinutes } : {}),
                        ...(togetherTurn ? {
                            togetherWithLocalId: togetherTurn.localId,
                            ...(deps.allowTogetherPendingDrain?.() ? {} : { togetherSessionPeersOnly: true }),
                        } : {}),
                        ...(retainedContextLocalIds.length ? { retainedContext: {
                            localIds: retainedContextLocalIds,
                            ...(quietReportLocalIds.length ? { quietReportLocalIds } : {}),
                            ...(collectedLocalIds?.length ? {
                                collectedSessionMessageLocalIds: [...collectedLocalIds],
                                collectionExpectedLocalId: opts.collectionExpectedLocalId,
                            } : {}),
                        } } : {}),
                        ...custody,
                        ...(deliveryTiming === 'after_runtime_idle' && opts.expectedRuntimeActivityRevision !== undefined
                            ? { expectedRuntimeActivityRevision: opts.expectedRuntimeActivityRevision }
                            : {}),
                    }));
                },
            });
        } catch (error) {
            if (isAuthenticationError(error)) {
                throw error;
            }
            const diagnostic = readPendingQueueMaterializationTransportDiagnostic(error);
            logger.infoFile('[pendingQueue] materialize request failed', {
                sessionId: deps.sessionId,
                error: {
                    ...serializeEphemeralSendError(error),
                    ...(diagnostic ?? {}),
                },
            });
            // The bound socket request may have committed its exact frozen claim even when
            // its acknowledgement was lost. Rejoin that claim after the requested delay;
            // failures before a current socket request remain connection-event driven.
            return {
                didMaterialize: false,
                result: { type: 'retryable_transport', retryAfterMs: diagnostic?.retryAfterMs
                    ?? DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs },
            };
        }
        const materializedLocalId = materializeResult?.didMaterialize
            ? materializeResult.message?.localId ?? materializeResult.localId ?? null
            : null;
        if (!target && materializedLocalId && !deps.getClosed() && !deps.hasPendingProviderInput(materializedLocalId)) {
            unstagedPendingClaimLocalIds.add(materializedLocalId);
        }
        if (!hasCurrentContractAuthority()) {
            return { didMaterialize: false, result: { type: 'retryable_transport' } };
        }
        if (!materializeResult) return { didMaterialize: false, result: { type: 'no_pending' } };
        if (claimCustodyLocalIds.length && materializeResult.custodyDeliveryStatuses) {
            await deps.applyPendingCustodyDeliveryStatuses?.(claimCustodyLocalIds, materializeResult.custodyDeliveryStatuses);
        }
        // Held statuses rode on this reply (or nothing was held), and a newly claimed input is this
        // host's own claim: all custody is current through the claim's Pending version.
        const claimPendingVersion = materializeResult.pendingQueueState?.pendingVersion;
        if (!target && retainedContextLocalIds.length === 0 && typeof claimPendingVersion === 'number'
            && (claimCustodyLocalIds.length === 0 || materializeResult.custodyDeliveryStatuses)) {
            deps.observePendingCustodyStatusesCurrentAt?.(claimPendingVersion, [...claimCustodyLocalIds,
                ...(materializeResult.didMaterialize && materializeResult.localId ? [materializeResult.localId] : [])]);
        }
        const claimPendingState = materializeResult.pendingQueueState;
        // A successful claim validates each retained ID against this publisher's custody.
        if (!target && retainedContextLocalIds.length > 0 && !materializeResult.didMaterialize
            && !materializeResult.deferredReason && claimPendingState) {
            deps.observeRetainedPendingContext?.(claimPendingState, retainedContextLocalIds);
        }
        const pendingStateChanged = !target && claimPendingState
            ? deps.applyPendingQueueState(claimPendingState)
            : false;
        if (pendingStateChanged) {
            deps.onPendingQueueStateChanged();
        }
        if (!materializeResult.didMaterialize) {
            const state = deps.getPendingQueueState();
            logger.debug('[pendingQueue] materialize result', {
                sessionId: deps.sessionId,
                didMaterialize: false,
                deliveryStateMode: materializeResult.deliveryState?.mode ?? null,
                pendingCount: state.known ? state.pendingCount : undefined,
                pendingVersion: state.known ? state.pendingVersion : undefined,
            });
            if (materializeResult.deferredReason === 'collecting_session_messages') {
                return { didMaterialize: false, result: {
                    type: 'deferred', reason: materializeResult.deferredReason, collectUntilMs: materializeResult.collectUntilMs,
                    collectionWaitMs: materializeResult.collectionWaitMs,
                } };
            }
            if (materializeResult.deferredReason === 'runtime_activity_unknown') {
                return { didMaterialize: false, result: { type: 'deferred', reason: 'runtime_activity_unknown' } };
            }
            if (materializeResult.deferredReason === 'waiting_for_runtime_activity') {
                return { didMaterialize: false, result: { type: 'deferred', reason: 'runtime_activity_active' } };
            }
            if (materializeResult.deferredReason === 'waiting_for_quota_reset') {
                return { didMaterialize: false, result: { type: 'deferred', reason: 'waiting_for_quota_reset' } };
            }
            return { didMaterialize: false, result: { type: 'no_pending' } };
        }
        if (materializeResult.message?.inputAdmissionReceiptUnreadable) {
            if (!materializedLocalId || !await blockClaimedInput(materializedLocalId, 'invalid_prompt_text',
                target ? { socket, recipient: target.recipient } : undefined)) {
                return { didMaterialize: false, result: { type: 'retryable_transport', retryAfterMs: DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs } };
            }
            return { didMaterialize: false, result: { type: 'no_pending' } };
        }
        const sentAgain = !target && materializedLocalId !== null && blockedBeforeClaimLocalIds.includes(materializedLocalId);
        // The claim proves the blocked input was queued again, which ends its earlier custody.
        if (sentAgain) await deps.applyPendingCustodyDeliveryStatuses?.([materializedLocalId],
            [{ localId: materializedLocalId, deliveryStatus: { status: 'queued' } }]);
        // A claim this publisher already holds can be rejoined; the Agent must not get it twice. Only custody
        // decides that: a refused message has left it, so sending that one again is new work.
        if (materializedLocalId && (!sentAgain && claimCustodyLocalIds.includes(materializedLocalId)
            || !target && deps.hasPendingProviderInput(materializedLocalId))) {
            return { didMaterialize: false, result: { type: 'no_pending' } };
        }
        const settleUndispatchedClaim = !target && materializedLocalId
            ? deps.settleUndispatchedPendingClaim?.(materializedLocalId, opts.admissionSignal) : undefined;
        if (settleUndispatchedClaim) {
            if (materializedLocalId) unstagedPendingClaimLocalIds.delete(materializedLocalId);
            await settleUndispatchedClaim;
            return { didMaterialize: false, result: { type: 'no_pending' } };
        }
        if (!target && materializedLocalId && isContinuationLocalId(materializedLocalId) && deps.getStartedByDaemonProcess()) {
            const { notifyDaemonConnectedServiceTurnLifecycle } = await import('@/daemon/controlClient');
            const admission = await notifyDaemonConnectedServiceTurnLifecycle({
                sessionId: deps.sessionId,
                event: 'admit_recovery_continuation',
            }).catch(() => null);
            if (!admission || !('status' in admission) || admission.status !== 'recovery_continuation') {
                return { didMaterialize: false, result: { type: 'retryable_transport' } };
            }
            if (admission.stopped) {
                const settled = await settlePendingQueueV2Admission({
                    signal: deps.signal ?? metadataWaitAbortController.signal,
                    socket, sessionId: deps.sessionId, localId: materializedLocalId,
                    decision: { kind: 'reject', code: 'session_input_cancelled' },
                });
                if (settled.status === 'rejected' && settled.code === 'session_input_cancelled' && hasCurrentContractAuthority()) {
                    // This claim is gone. Keep draining inputs already waiting behind it.
                    unstagedPendingClaimLocalIds.delete(materializedLocalId);
                    return runMaterializeNextPendingMessageInner(opts, target, scope);
                }
                return { didMaterialize: false, result: { type: 'retryable_transport' } };
            }
        }
        const materializedMessageWithLocalId =
            materializeResult.message && !materializeResult.message.localId && materializedLocalId
                ? { ...materializeResult.message, localId: materializedLocalId }
                : materializeResult.message;
        let materializedMessage: PendingQueueMaterializedMessage | null | undefined = materializedMessageWithLocalId;
        let claimedOriginal: ClaimedPendingInputOriginal | undefined;
        let quietFollowReport = false;
        if (materializedMessage) {
            // Home rearms a refused input after saving the mode. Its metadata push may arrive after the claim.
            if (!target && materializedMessage.sentAgainAfterRefusal && materializedMessage.inputAdmissionReceipt
                && deps.isModeSealed?.() !== true) {
                const refreshed = await deps.syncSessionSnapshotFromServer({ reason: 'pending-retry' });
                if (!refreshed || !hasCurrentContractAuthority()) {
                    return {
                        didMaterialize: false,
                        result: { type: 'retryable_transport', retryAfterMs: DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs },
                    };
                }
            }
            reportDiagnosticPhase('materialize.input_admission');
            const messageToReconcile = materializedMessage;
            const reconciled = await runWithServerHttpBaseUrl(serverUrl, () => reconcileProtectedPendingInput({
                signal: deps.signal ?? metadataWaitAbortController.signal,
                socket,
                serverId: deps.serverId,
                sessionId: deps.sessionId,
                token: deps.token,
                message: messageToReconcile,
                metadata: target ? target.getMetadataSnapshot() : deps.getMetadata(),
                modeIsSealed: !target && deps.isModeSealed?.() === true,
                followOwnMode: deps.followOwnMode,
                crypto: deps.getStoredContentCryptoContext(),
                ...(deps.readCurrentAutonomousCheckIn
                    ? { readCurrentAutonomousCheckIn: deps.readCurrentAutonomousCheckIn } : {}),
                ...(target ? { executionRun: true, readRunPermissionCeiling: target.readPermissionCeiling }
                    : { readEffectiveClaimedFollow: deps.readEffectiveClaimedFollow }),
            }));
            if (reconciled.status === 'undecryptable') {
                const crypto = deps.getStoredContentCryptoContext();
                if (!undecryptablePending || !isSameStoredContentKey(undecryptablePending.crypto, crypto)) undecryptablePending = { crypto, localIds: new Set() };
                const localId = messageToReconcile.localId ?? '';
                if (!undecryptablePending.localIds.has(localId)) {
                    logger.warn('[pendingQueue] pending input is undecryptable with the Session key', {
                        sessionId: deps.sessionId, localId, mode: crypto.mode });
                    if (!target && localId) {
                        // The existing blocked-delivery presentation tells the person this message
                        // cannot be delivered and offers its row actions; the queue moves past it.
                        if (!await blockClaimedInput(localId, 'invalid_prompt_text')) {
                            return { didMaterialize: false, result: { type: 'retryable_transport' } };
                        }
                    }
                    undecryptablePending.localIds.add(localId);
                }
                return { didMaterialize: false, result: { type: 'no_pending' } };
            }
            if (reconciled.status === REQUESTER_ADMITTED_FACTS_UNAVAILABLE) {
                return { didMaterialize: false, result: { type: 'deferred', reason: reconciled.status } };
            }
            if (reconciled.status === 'outcomeUnknown') {
                return {
                    didMaterialize: false,
                    result: { type: 'retryable_transport', retryAfterMs: DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs },
                };
            }
            if (reconciled.status === 'rejected' && reconciled.code === 'session_input_source_authority_mismatch'
                && materializedLocalId) {
                // Home left the message claimed. Give it back so the person can send it again or remove it.
                logger.warn('[pendingQueue] Home could not confirm a claimed input', { sessionId: deps.sessionId, localId: materializedLocalId });
                if (!await blockClaimedInput(materializedLocalId, 'provider_rejected_before_acceptance',
                    target ? { socket, recipient: target.recipient } : undefined)) {
                    return { didMaterialize: false, result: { type: 'retryable_transport', retryAfterMs: DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs } };
                }
                if (target?.isCurrent()) target.onClaimRefused?.(materializedLocalId, reconciled.code);
            }
            if (reconciled.status === 'rejected' || reconciled.status === 'held') {
                if (!target && materializedLocalId && hasCurrentContractAuthority()) {
                    unstagedPendingClaimLocalIds.delete(materializedLocalId);
                }
                return { didMaterialize: false, result: { type: 'no_pending' } };
            }
            materializedMessage = reconciled.message;
            quietFollowReport = reconciled.status === 'admitted' && reconciled.quietFollowReport === true;
            const localId = materializedMessage.localId;
            if (!target && reconciled.status === 'admitted' && localId && localId === materializedLocalId) {
                const original = materializedMessage;
                claimedOriginal = {
                    localId,
                    admissionSignal: opts.admissionSignal,
                    readOriginal: (currentSocket) => currentSocket === socket && hasCurrentContractAuthority() ? original : undefined,
                };
            }
        }
        if (!hasCurrentContractAuthority()) {
            return { didMaterialize: false, result: { type: 'retryable_transport' } };
        }
        // Stop or retirement can arrive during admission, while this claim still has no native work.
        const settleAfterAdmission = !target && materializedLocalId
            ? deps.settleUndispatchedPendingClaim?.(materializedLocalId, opts.admissionSignal) : undefined;
        if (settleAfterAdmission) {
            if (materializedLocalId) unstagedPendingClaimLocalIds.delete(materializedLocalId);
            await settleAfterAdmission;
            return { didMaterialize: false, result: { type: 'no_pending' } };
        }
        if (target && materializedLocalId && target.wasAcceptedDuringMaterialization(materializedLocalId)) {
            return { didMaterialize: false, result: { type: 'no_pending' } };
        }
        const materializedUpdate = createMaterializedPendingQueueUpdate({
            sessionId: deps.sessionId,
            message: materializedMessage,
        });
        const alreadyInTargetCustody = target && materializedLocalId ? target.hasCustody(materializedLocalId) : false;
        if (materializedLocalId && target) {
            target.markCustody(materializedLocalId);
        } else if (materializedLocalId) {
            unstagedPendingClaimLocalIds.delete(materializedLocalId);
            deps.markPendingQueueMaterializedLocalId(materializedLocalId, materializedMessage?.providerAction ?? null);
        }
        if (materializedUpdate && !target) {
            deps.handleSessionScopedUpdate(materializedUpdate);
        }
        const materializedUserMessage = readMaterializedPendingUserMessage({
            message: materializedMessage,
            sessionId: deps.sessionId,
            serverId: serverIdentityId,
            ...deps.getStoredContentCryptoContext(),
        });
        const deliveredMaterializedMessage = target
            ? Boolean(materializedUserMessage && !alreadyInTargetCustody && target.consume({
                ...materializedUserMessage,
                authorAccountId: targetAuthorAccountId,
                inputAdmissionReceipt: materializedMessage?.inputAdmissionReceipt ?? null,
                pendingProviderAction: materializedMessage?.providerAction ?? null,
                pendingRequestedAction: materializedMessage?.requestedAction,
                pendingClaimUpdatedAt: materializedMessage?.updatedAt ?? undefined,
                ...(togetherRunOpeningLocalId && materializedMessage?.providerAction === 'steer'
                    && materializedMessage.requestedAction.kind === 'enqueue' ? {
                        isTogetherRunTurnCurrent: () => target.isCurrent()
                            && target.readTogetherWithLocalId?.() === togetherRunOpeningLocalId,
                    } : {}),
            }, materializeResult.waitingSendNowLocalIds))
            : materializedUserMessage
            ? (deps.deliverMaterializedUserMessageToAgentQueue?.(
                {
                    ...materializedUserMessage, sentAgainAfterRefusal: materializedMessage?.sentAgainAfterRefusal,
                    ...(claimedOriginal ? { [claimedPendingInputOriginal]: claimedOriginal } : {}),
                    ...(quietFollowReport ? { [quietClaimedFollowReport]: true as const } : {}),
                    ...(materializeResult.collectionSuccessorLocalId || opts.collectionExpectedLocalId
                        ? { pendingSessionMessageCollection: true as const } : {}),
                    ...(togetherTurn && materializedMessage?.providerAction === 'steer'
                        && materializedMessage.requestedAction.kind === 'enqueue'
                        ? { pendingTogetherTurnSignal: togetherTurn.signal } : {}),
                },
                materializedMessage?.providerAction ?? null,
                materializedMessage?.requestedAction,
            ) ?? false)
            : false;
        const state = deps.getPendingQueueState();
        logger.debug('[pendingQueue] materialize result', {
            sessionId: deps.sessionId,
            didMaterialize: true,
            localId: materializedLocalId,
            didWrite: materializeResult.didWrite,
            messageSeq: materializedMessage?.seq ?? null,
            messageSeqKind: materializedMessage
                ? materializedMessage.seq === null
                    ? 'null'
                    : typeof materializedMessage.seq
                : 'missing',
            messageRole: materializedMessage?.messageRole ?? null,
            deliveredMaterializedMessage,
            pendingCount: state.known ? state.pendingCount : undefined,
            pendingVersion: state.known ? state.pendingVersion : undefined,
        });
        const message = materializedMessage;
        if (
            message
            && typeof message.localId === 'string'
            && message.localId.length > 0
            && (
                message.seq === null
                || (
                    typeof message.seq === 'number'
                    && Number.isSafeInteger(message.seq)
                    && message.seq >= 0
                )
            )
        ) {
            return {
                didMaterialize: true,
                result: {
                    type: 'materialized',
                    localId: message.localId,
                    seq: message.seq,
                    content: message.content ?? null,
                    ...(materializeResult.collectionSuccessorLocalId
                        ? { collectionSuccessorLocalId: materializeResult.collectionSuccessorLocalId } : {}),
                    ...(materializeResult.collectionReleased ? { collectionReleased: true } : {}),
                    ...(typeof message.createdAt === 'number' ? { createdAt: message.createdAt } : {}),
                    ...(typeof message.updatedAt === 'number' ? { updatedAt: message.updatedAt } : {}),
                },
            };
        }

        return { didMaterialize: true, result: { type: 'no_pending' } };
    };

    return {
        getPendingMessageEditHoldIds: () => pendingMessageEditHoldIds,
        unstagedPendingClaimLocalIds,
        hasAccountMetadataWaiters: () => activeAccountMetadataWaiters > 0,
        async materializeNextExecutionRunPendingMessageSafely(target, opts = {}) {
            if (!target.isCurrent() || deps.getClosed()) return { type: 'no_pending' };
            return (await runMaterializeNextPendingMessageInner(opts, target)).result;
        },
        onUserMessage(callback) {
            logger.debug('[API] onUserMessage callback attached', {
                sessionId: deps.sessionId,
                startedByDaemonProcess: deps.getStartedByDaemonProcess(),
                metadataStartedBy: deps.getMetadataStartedBy(),
                metadataStartedFromDaemon: deps.getMetadataStartedFromDaemon(),
            });
            deps.setProviderInputConsumer(callback);
            if (deps.getProviderInputConsumerAttachedAtMs() === null) {
                deps.setProviderInputConsumerAttachedAtMs(Date.now());
            }
            if (deps.shouldAttemptPendingMaterialization()) {
                deps.wakePendingMaterialization();
            }
            deps.kickUserSocketConnect();
            const explicitStartupAfterSeq = deps.getStartupMessageCatchUpExplicitAfterSeq();
            const startupCatchUpInitialAfterSeq =
                explicitStartupAfterSeq !== null
                    ? explicitStartupAfterSeq
                    : deps.getLastObservedMessageSeq();
            const providerInputBacklog = deps.getProviderInputBacklog();
            while (providerInputBacklog.length > 0) {
                callback(providerInputBacklog.shift()!);
            }
            const shouldStartStartupCatchUp = !deps.getStartupMessageCatchUpStarted();
            if (shouldStartStartupCatchUp) {
                deps.setStartupMessageCatchUpStarted(true);
            }
            if (shouldStartStartupCatchUp) {
                void deps.catchUpSessionMessages({
                    afterSeq: startupCatchUpInitialAfterSeq,
                })
                    .catch((error) => {
                        if (isAuthenticationError(error)) {
                            logger.debug('[API] Initial transcript catch-up failed with terminal auth', {
                                error: serializeAxiosErrorForLog(error),
                            });
                            return;
                        }
                        logger.debug('[API] Initial transcript catch-up failed (non-fatal)', {
                            error: serializeAxiosErrorForLog(error),
                        });
                    });
            }
        },

        waitForMetadataUpdate(abortSignal, scope = 'with-account-recovery') {
            if (deps.getClosed() || abortSignal?.aborted) {
                return Promise.resolve(false);
            }

            const startMetadataVersion = deps.getMetadataVersion();
            const startAgentStateVersion = deps.getAgentStateVersion();
            const startPendingWakeSeq = deps.getPendingWakeSeq();
            const recoverFromAccount = scope === 'with-account-recovery';
            if (recoverFromAccount) activeAccountMetadataWaiters += 1;
            return new Promise((resolve) => {
                let cleanedUp = false;
                const onUpdate = () => {
                    cleanup();
                    resolve(true);
                };
                const onAbort = () => {
                    cleanup();
                    resolve(false);
                };
                const onConnect = (source?: typeof INITIAL_SHARED_ACCOUNT_VIEW_CONNECT) => {
                    const reason = source === INITIAL_SHARED_ACCOUNT_VIEW_CONNECT
                        ? 'initial-account-view-recovery' : 'waitForMetadataUpdate';
                    void deps.syncSessionSnapshotFromServer({ reason })
                        .catch((error) => {
                            logger.debug('[API] Session snapshot sync on user-socket connect failed (non-fatal)', {
                                error: serializeAxiosErrorForLog(error),
                            });
                        })
                        .finally(() => {
                            onUpdate();
                        });
                };
                const cleanup = () => {
                    if (cleanedUp) return;
                    cleanedUp = true;
                    deps.offMetadataUpdated(onUpdate);
                    abortSignal?.removeEventListener('abort', onAbort);
                    metadataWaitAbortController.signal.removeEventListener('abort', onAbort);
                    if (recoverFromAccount) {
                        activeAccountMetadataWaiters -= 1;
                        deps.getUserSocket()?.off('connect', onConnect);
                        deps.maybeScheduleUserSocketDisconnect();
                    }
                };

                deps.onMetadataUpdated(onUpdate);
                if (recoverFromAccount) deps.getUserSocket()?.on('connect', onConnect);
                abortSignal?.addEventListener('abort', onAbort, { once: true });
                metadataWaitAbortController.signal.addEventListener('abort', onAbort, { once: true });
                if (recoverFromAccount) deps.kickUserSocketConnect();

                if (deps.getClosed() || abortSignal?.aborted) {
                    onAbort();
                    return;
                }
                if (
                    deps.getMetadataVersion() !== startMetadataVersion
                    || deps.getAgentStateVersion() !== startAgentStateVersion
                    || deps.getPendingWakeSeq() !== startPendingWakeSeq
                ) {
                    onUpdate();
                    return;
                }
            });
        },

        async ensureMetadataSnapshot(opts) {
            const abortSignal = opts?.abortSignal;
            if (abortSignal?.aborted) return null;
            const currentMetadata = deps.getMetadata();
            if (deps.getMetadataVersion() >= 0 && currentMetadata) {
                return currentMetadata;
            }

            const timeoutMs = typeof opts?.timeoutMs === 'number' ? opts.timeoutMs : 15_000;
            activeAccountMetadataWaiters += 1;
            return await new Promise((resolve, reject) => {
                let cleanedUp = false;
                const timer = setTimeout(() => {
                    cleanup();
                    resolve(deps.getMetadataVersion() >= 0 ? deps.getMetadata() : null);
                }, timeoutMs);
                timer.unref?.();
                const onAbort = () => {
                    cleanup();
                    resolve(null);
                };
                const onDisconnect = () => {
                    cleanup();
                    resolve(null);
                };
                const onUpdate = () => {
                    const metadata = deps.getMetadata();
                    if (deps.getMetadataVersion() >= 0 && metadata) {
                        cleanup();
                        resolve(metadata);
                    }
                };
                const cleanup = () => {
                    if (cleanedUp) return;
                    cleanedUp = true;
                    activeAccountMetadataWaiters -= 1;
                    clearTimeout(timer);
                    deps.offMetadataUpdated(onUpdate);
                    abortSignal?.removeEventListener('abort', onAbort);
                    deps.getUserSocket()?.off('disconnect', onDisconnect);
                    deps.maybeScheduleUserSocketDisconnect();
                };

                deps.onMetadataUpdated(onUpdate);
                deps.getUserSocket()?.on('disconnect', onDisconnect);
                abortSignal?.addEventListener('abort', onAbort, { once: true });
                onUpdate();
                if (deps.getMetadataVersion() < 0) {
                    void deps.syncSessionSnapshotFromServer({ reason: 'waitForMetadataUpdate' }).catch((error) => {
                        if (cleanedUp) return;
                        cleanup();
                        reject(error);
                    });
                }
            });
        },

        async refreshSessionSnapshotFromServerBestEffort(opts) {
            const reason = opts?.reason ?? 'waitForMetadataUpdate';
            if (
                reason === 'waitForMetadataUpdate'
                && deps.getMetadataVersion() >= 0
            ) {
                return;
            }
            await deps.syncSessionSnapshotFromServer({ reason });
        },

        async refreshSessionSnapshotFromServerRequired(opts) {
            const reason = opts?.reason ?? 'startup-drain';
            const refreshed = await deps.syncSessionSnapshotFromServer({ reason, waitForRateLimit: opts?.waitForRateLimit });
            if (refreshed !== true) {
                throw new Error(
                    `Required authoritative session snapshot refresh failed for ${deps.sessionId}`,
                );
            }
        },

        async close() {
            logger.debug('[API] socket.close() called');
            deps.setClosed(true);
            metadataWaitAbortController.abort();
            unstagedPendingClaimLocalIds.clear();
            deps.clearPendingMaterializedState();
            // Drain actual socket acknowledgements, including their callback
            // continuations, before destroying their connection.
            try {
                await Promise.all(pendingRpcResponses);
            } finally {
                try {
                    deps.getUserSocket()?.close();
                } catch {
                    // ignore
                }
                await deps.getSessionConnectionSupervisor()?.stop();
            }
        },

        installSessionSocketEventHandlers(socket) {
            replacePendingMessageEditHoldIds(null);
            const isCurrentSocket = () => !deps.getClosed() && deps.getSocket() === socket;
            socket.on('connect', () => {
                if (!isCurrentSocket()) return;
                deps.onSessionFinishedReconnect?.();
                socket.emit(SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, {
                    v: 1, sessionIds: [deps.sessionId], pendingMessageEdits: [],
                }, (raw) => {
                    if (!isCurrentSocket() || !socket.connected || pendingMessageEditHoldIds !== null) return;
                    const result = sessionHumanPresenceVisibleReplaceAnswer.safeParse(raw);
                    // Older strict presence servers refuse the additive opt-in.
                    // No edit can have been admitted there; ordinary Pending stays usable.
                    if (result.success && !result.data.ok
                        && (result.data.errorCode === 'INVALID_REQUEST' || result.data.errorCode === 'UNSUPPORTED_VERSION')) {
                        replacePendingMessageEditHoldIds([]);
                    }
                });
            });
            socket.on('disconnect', () => {
                if (isCurrentSocket()) replacePendingMessageEditHoldIds(null);
            });
            socket.on(SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, (raw) => {
                if (!isCurrentSocket() || !socket.connected) return;
                const parsed = sessionHumanPresenceSnapshotAnswer.safeParse(raw);
                if (!parsed.success || parsed.data.sessionId !== deps.sessionId
                    || parsed.data.pendingMessageEditHoldIds === undefined) return;
                replacePendingMessageEditHoldIds(parsed.data.pendingMessageEditHoldIds);
            });
            socket.on('server:restarting', (payload: unknown) => {
                if (!isCurrentSocket()) return;
                const supervisor = deps.getSessionConnectionSupervisor();
                supervisor?.reportProbeResult?.({
                    status: 'retry_later',
                    retryAfterMs: readPlannedServerRestartRetryAfterMs(payload),
                    reason: 'server_restarting',
                    errorMessage: 'Server restart in progress',
                }, supervisor.captureProbeReportScope?.());
            });

            socket.on(SOCKET_RPC_EVENTS.REQUEST, async (data: { method: string; params: unknown }, callback: (response: unknown) => void) => {
                if (deps.getClosed()) {
                    // A typed pre-dispatch refusal is valid for both plain and
                    // bound E2EE RPCs; it conveys no Session content.
                    callback(buildSessionRunnerUnavailableRefusal());
                    return;
                }
                const response = runWithServerHttpBaseUrl(serverUrl, async () => {
                    await deps.getRpcHandlerManager().handleRequest(data, callback, 'authenticated_home_socket');
                });
                pendingRpcResponses.add(response);
                try {
                    await response;
                } finally {
                    pendingRpcResponses.delete(response);
                }
            });
            socket.on('connect_error', (error) => {
                logger.debug('[API] Socket connection error:', {
                    error: serializeAxiosErrorForLog(error),
                });
            });
            socket.on('update', (data: Update) => deps.handleSessionScopedUpdate(data));
            socket.on('session', (raw: unknown) => {
                if (!isCurrentSocket()) return;
                const parsed = SessionBroadcastContainerSchema.safeParse(raw);
                if (!parsed.success || parsed.data.body.sessionId !== deps.sessionId) return;
                const body = parsed.data.body;
                if (body.t === 'session-finished') deps.onSessionFinished?.(body.turnId);
                else deps.onSessionFollowInvalidated?.();
            });
            socket.on('error', (error) => {
                logger.debug('[API] Socket error:', {
                    error: serializeAxiosErrorForLog(error),
                });
            });
        },

        async listPendingMessageQueueV2LocalIds() {
            const request = () => runWithServerHttpBaseUrl(serverUrl, async () => listPendingQueueV2LocalIdsFromServer({
                token: deps.token,
                sessionId: deps.sessionId,
            }));
            const supervisor = deps.getSessionConnectionSupervisor();
            if (!supervisor) {
                return request();
            }
            try {
                return await runSupervisedRequest({
                    supervisor,
                    requireAuth: true,
                    requireOnline: false,
                    request,
                });
            } catch (error) {
                if (isAuthenticationError(error)) {
                    throw error;
                }
                throw error;
            }
        },

        async peekPendingMessageQueueV2Count() {
            const materializedCount = deps.getPendingQueueMaterializedLocalIdsSize();
            if (!deps.shouldAttemptPendingMaterialization()) {
                if (!deps.getPendingQueueState().known) {
                    await this.reconcilePendingQueueState({ force: true });
                }
                const pendingQueueState = deps.getPendingQueueState();
                if (pendingQueueState.known) {
                    return pendingQueueState.pendingCount + materializedCount;
                }
                if (!deps.shouldAttemptPendingMaterialization()) {
                    return materializedCount;
                }
            }
            const localIds = await this.listPendingMessageQueueV2LocalIds();
            return localIds.length + materializedCount;
        },

        async reconcilePendingQueueState(opts) {
            if (deps.getClosed()) return false;
            if (!opts?.force && deps.shouldAttemptPendingMaterialization()) {
                return false;
            }

            const now = Date.now();
            if (
                !opts?.force
                && lastPendingQueueStateReconcileAt > 0
                && now - lastPendingQueueStateReconcileAt < configuration.pendingQueueStateReconcileThrottleMs
            ) {
                return false;
            }

            if (pendingQueueStateReconcileInFlight) {
                return await pendingQueueStateReconcileInFlight;
            }

            const run = async (): Promise<boolean> => {
                lastPendingQueueStateReconcileAt = Date.now();
                const before = deps.getPendingQueueState();
                await deps.syncSessionSnapshotFromServer({
                    reason: opts?.force ? 'startup-drain' : 'waitForMetadataUpdate',
                });
                return !arePendingQueueStatesEqual(before, deps.getPendingQueueState());
            };

            const reconcile = run().finally(() => {
                if (pendingQueueStateReconcileInFlight === reconcile) {
                    pendingQueueStateReconcileInFlight = null;
                }
            });
            pendingQueueStateReconcileInFlight = reconcile;
            return await reconcile;
        },

        async materializeNextPendingMessageSafely(opts: MaterializeNextPendingOptions = {}, scope?: 'foreground_turn') {
            const supervisorState = deps.getSessionConnectionSupervisor()?.getState();
            if (supervisorState?.phase === 'auth_failed') {
                return { type: 'deferred', reason: 'supervisor_auth_failed' };
            }
            if (supervisorState && supervisorState.phase !== 'online') {
                logger.debug('[pendingQueue] materializing with degraded session supervisor', {
                    sessionId: deps.sessionId,
                    phase: supervisorState.phase,
                });
            }

            const policy = opts.reconcileWhenEmpty ?? 'force';
            const pendingQueueState = deps.getPendingQueueState();
            if (!pendingQueueState.known) {
                reportPendingMaterializationDiagnosticPhase(opts.onDiagnosticPhase, 'materialize.pending_snapshot');
                await this.reconcilePendingQueueState({ force: true });
            } else if (pendingQueueState.pendingCount <= 0) {
                if (policy === 'force') {
                    reportPendingMaterializationDiagnosticPhase(opts.onDiagnosticPhase, 'materialize.pending_snapshot');
                    await this.reconcilePendingQueueState({ force: true });
                } else if (policy === 'throttled') {
                    reportPendingMaterializationDiagnosticPhase(opts.onDiagnosticPhase, 'materialize.pending_snapshot');
                    await this.reconcilePendingQueueState({ force: false });
                }
            }
            const materializeOpts = {
                admissionSignal: opts.admissionSignal,
                deliveryTiming: opts.deliveryTiming,
                expectedRuntimeActivityRevision: opts.expectedRuntimeActivityRevision,
                collectAfterMinutes: opts.collectAfterMinutes,
                collectedSessionMessageLocalIds: opts.collectedSessionMessageLocalIds,
                collectionExpectedLocalId: opts.collectionExpectedLocalId,
                retainedFollowWakeLocalIds: opts.retainedFollowWakeLocalIds,
                togetherTurn: opts.togetherTurn,
                onDiagnosticPhase: opts.onDiagnosticPhase,
            };
            // An unread turn status says nothing about the queue. Nothing else re-wakes this claim, so
            // ask again after the connection backoff instead of reporting that nothing is pending, unless
            // the client has closed: its claims end with it, as the contract-authority check above settles.
            const turnStatusUnread = (stage: string): MaterializeNextPendingResult => {
                deps.logPendingMaterializationSkip?.(stage);
                return deps.getClosed() ? { type: 'retryable_transport' }
                    : { type: 'retryable_transport', retryAfterMs: DEFAULT_MANAGED_CONNECTION_POLICY.backoffMinMs };
            };
            if (!deps.shouldAttemptPendingMaterialization()) {
                // The gate may be blocked by a stale turn-status snapshot: reconcile (which can
                // self-heal a stale busy gate) before concluding there is nothing to drain.
                reportPendingMaterializationDiagnosticPhase(opts.onDiagnosticPhase, 'materialize.turn_status');
                const healedTurnStatus = await deps.reconcileTurnStatusBeforePendingMaterialization();
                if (!healedTurnStatus) return turnStatusUnread('materialize_safely_gate');
                if (!deps.shouldAttemptPendingMaterialization()) {
                    deps.logPendingMaterializationSkip?.('materialize_safely_gate');
                    return { type: 'no_pending' };
                }
            } else {
                reportPendingMaterializationDiagnosticPhase(opts.onDiagnosticPhase, 'materialize.turn_status');
                const refreshedTurnStatus = await deps.reconcileTurnStatusBeforePendingMaterialization();
                if (!refreshedTurnStatus) return turnStatusUnread('materialize_safely_turn_status_refresh');
                if (!deps.shouldAttemptPendingMaterialization()) {
                    deps.logPendingMaterializationSkip?.('materialize_safely_post_refresh_gate');
                    return { type: 'no_pending' };
                }
            }

            const inner = await runMaterializeNextPendingMessageInner(materializeOpts, undefined, scope);
            return inner.result;
        },

        async reconcileSessionInputForProviderDispatch(input) {
            if (deps.getClosed() || input.signal.aborted) return 'outcomeUnknown';
            const socket = deps.getSocket();
            const epoch = deps.getSessionConnectionEpoch();
            const connectionLost = () => deps.getSocket() !== socket || !socket.connected
                || deps.getSessionConnectionEpoch() !== epoch;
            if (!socket.connected) throw SessionInputDispatchAdmissionError.homeUnreachable();
            let message = input.claimedOriginal?.localId === input.localId
                ? input.claimedOriginal.readOriginal(socket) : undefined;
            if (!message) {
                const original = await findTranscriptEncryptedMessageByLocalIdV2({ token: deps.token,
                    serverUrl, sessionId: deps.sessionId, localId: input.localId, includeClaimedInput: true, signal: input.signal });
                if (original.type !== 'found') {
                    input.signal.throwIfAborted();
                    // A Home that can't be reached refused nothing: the input waits for it.
                    if (original.type === 'unhealthy') throw SessionInputDispatchAdmissionError.homeUnreachable(original.error);
                    if ('error' in original) throw new SessionInputDispatchAdmissionError('outcomeUnknown', { cause: original.error });
                    return 'outcomeUnknown';
                }
                message = { ...original.message,
                    messageRole: original.message.messageRole ?? null,
                    inputAdmissionReceipt: original.message.inputAdmissionReceipt ?? null,
                    providerAction: null, requestedAction: { v: 1, kind: 'enqueue' } };
            }
            const original = message;
            const crypto = deps.getStoredContentCryptoContext();
            const result = await runWithServerHttpBaseUrl(serverUrl, () => reconcileProtectedPendingInput({
                socket, serverId: deps.serverId, sessionId: deps.sessionId, token: deps.token, message: original, metadata: deps.getMetadata(), crypto,
                signal: input.signal, expectedDiscussionAddressing: input.discussionAddressing,
                ...(deps.readCurrentAutonomousCheckIn
                    ? { readCurrentAutonomousCheckIn: deps.readCurrentAutonomousCheckIn } : {}),
            })).catch((error: unknown) => {
                if (deps.getClosed() || input.signal.aborted || !connectionLost()) throw error;
                throw SessionInputDispatchAdmissionError.homeUnreachable(error);
            });
            if (deps.getClosed() || input.signal.aborted) return 'outcomeUnknown';
            // The next check asks the Home again, which keeps its earlier decision for this input.
            if (connectionLost()) throw SessionInputDispatchAdmissionError.homeUnreachable();
            // Pending has already retired this exact original. A definite
            // withdrawal is neither a provider failure nor a new settlement.
            if (result.status === 'rejected' && result.code === 'session_input_cancelled') return 'withdrawn';
            if (result.status === REQUESTER_ADMITTED_FACTS_UNAVAILABLE) throw result.error;
            // Text alone has no request to settle: it is in the transcript already, or the Home just admitted it.
            if (result.status === 'legacy') return 'admitted';
            // Content this Session can't open is a plain refusal: nothing was sent.
            return result.status === 'undecryptable' ? 'rejected' : result.status;
        },

        async popPendingMessage() {
            if (!deps.shouldAttemptPendingMaterialization()) {
                await this.reconcilePendingQueueState({ force: !deps.getPendingQueueState().known });
            }
            const refreshedTurnStatus = await deps.reconcileTurnStatusBeforePendingMaterialization();
            if (!refreshedTurnStatus) {
                deps.logPendingMaterializationSkip?.('pop_pending_turn_status_refresh');
                return false;
            }
            if (!deps.shouldAttemptPendingMaterialization()) {
                deps.logPendingMaterializationSkip?.('pop_pending_gate');
                return false;
            }
            const inner = await runMaterializeNextPendingMessageInner();
            return inner.didMaterialize;
        },
    };
}
