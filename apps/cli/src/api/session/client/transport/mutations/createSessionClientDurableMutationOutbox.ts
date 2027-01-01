import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { logger } from '@/ui/logger';
import { timeWebLatencyPhase } from '@/daemon/externalActions/webLatencyTrace';
import { isTerminalSessionTurnMutationAction } from '@/api/session/sessionTurnStatusSnapshot';
import {
    assertCommittedTranscriptAdmission,
    CommittedTranscriptAdmissionExpiredError,
    type CommittedTranscriptAdmission,
    type CommittedTranscriptDeliveryOptions,
    type CommittedTranscriptOriginal,
} from '@/api/session/transcriptPort';
import { isDeepStrictEqual } from 'node:util';
import type { SessionFollowTerminalAckFactsV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import { configuration } from '@/configuration';
import { isAuthenticationError, readAuthenticationStatus } from '@/api/client/httpStatusError';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import {
    supportsSessionSyncPendingInputV1,
    supportsRuntimeActivityV2,
    type SessionSyncPendingInputServerContractResult,
} from '@/api/clientCompatibility/sessionSyncPendingInputServerContract';
import type { SessionClientConnectionContractResult } from '../sessionClientConnectionContract';
import { sessionRuntimeScheduledWakesEqual, SessionRuntimeActivityProjectionSchema, SessionRuntimeActivitySnapshotSchema } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import type { RuntimeSessionTurnMutationV1 } from '@happier-dev/agent-session-host/sessionTurnPublication';
import type { ExactSessionTurnEndMutationV1, SessionRuntimeActivityProjection, SessionRuntimeActivitySnapshot, SessionTurnMutationV1 } from '@happier-dev/protocol';

import {
    resolveSessionClientDurableMutationMaxAttempts,
    resolveSessionClientDurableMutationRetryDelayMs,
} from './sessionClientDurableMutationBackoff';
import {
    appendSessionClientDurableMutationDeadLetters,
    createSessionClientDurableMutationPersistenceContext,
    createSessionClientDurableMutationDeadLetterEntry,
    isRecoverableSessionClientDurableMutationDeadLetter,
    loadSessionClientDurableMutationDeadLetters,
    loadSessionClientDurableMutationOutbox,
    markAuthoritativeSessionClientDurableMutationDeadLettersRecovered,
    parseDaemonSessionClientDurableMutation,
    parseRuntimeSessionClientDurableMutation,
    readUnconfirmedRuntimeTurnBegin,
    recoverAuthoritativeSessionClientDurableMutationDeadLetters,
    resolveSessionClientDurableMutationDeadLetterIdentity,
    resolveSessionClientDurableMutationReferencedPrerequisiteMaxEntries,
    resolveSessionClientDurableMutationOutboxPath,
    saveSessionClientDurableMutationOutbox,
    type SessionClientDurableMutationDeadLetterEntry,
    type SessionClientDurableMutationPersistenceContext,
} from './sessionClientDurableMutationPersistence';
import { deliverSessionEndMutation, resetSessionEndDeliverySlotsForTests } from './deliverSessionEndMutation';
import { deliverSessionTurnMutation, SessionTurnPublicationRejectedError, type UnsupportedSessionTurnMutationDiagnostic } from './deliverSessionTurnMutation';
import {
    deliverTranscriptMessageMutation,
    deliverTranscriptMessageMutationBatch,
    readTranscriptMessageMutationParkingReason,
    type TranscriptMessageMutationDeliveryResult,
    type TranscriptMessageMutationParkingReason,
} from './deliverTranscriptMessageMutation';
import {
    findSessionClientDurableMutationDependencyCycles,
    readSessionClientDurableMutationDependencies,
} from './sessionClientDurableMutationDependencies';
import {
    resetSessionClientDurableMutationDeliverySlotsForTests,
    withSessionClientDurableMutationDeliverySlot,
} from './sessionClientDurableMutationDeliveryLimiter';
import {
    shouldDeadLetterSessionClientDurableMutation,
} from './sessionClientDurableMutationDurabilityPolicy';
import { createSerializedWorkQueueDiagnostics } from '@/utils/serializedWorkQueueDiagnostics';
import type {
    AgentStateRequestSettlementMutationV1,
    DaemonSessionStopHoldMutation,
    DaemonUsageLimitRecoveryFieldMutation,
    DaemonWorkStateFieldMutation,
    PersistedTranscriptMessageAppendMutationV1,
    QueuedSessionClientDurableMutation,
    RegisteredSessionStateFieldMutationV1,
    SessionEndMutationV1,
    SessionClientDurableMutationDependency,
    SessionClientDurableMutationAttemptReason,
    SessionClientDurableMutationPause,
    SessionClientDurableMutationSocket,
    TranscriptMessageAppendMutationV1,
    VoiceAgentTranscriptTurnMutationV1,
} from './sessionClientDurableMutationTypes';
import {
    resolveRuntimeActivitySnapshotMutationId,
    resolveTranscriptMessageAppendMutationId,
    resolveVoiceAgentTranscriptTurnMutationId,
    requireTranscriptMessageAppendProvenance,
} from './sessionClientDurableMutationTypes';

export type TranscriptMessageAdmissionOptions = CommittedTranscriptDeliveryOptions;

type TranscriptMessageCommittedObserver = (
    mutation: Readonly<Pick<TranscriptMessageAppendMutationV1, 'localId' | 'content' | 'messageRole' | 'sidechainId'>>
        & Readonly<{ provenance?: TranscriptMessageAppendMutationV1['provenance'] }>,
    committedSequence: number,
) => void | Promise<void>;

type TranscriptMessageBatchCommittedObserver = (rows: readonly Readonly<{
    mutation: PersistedTranscriptMessageAppendMutationV1;
    seq: number;
    createdAt: number;
}>[]) => void | Promise<void>;

/** What a journaled message is recognised by. */
type PendingTranscriptMessageFields = Readonly<Pick<PersistedTranscriptMessageAppendMutationV1, 'content' | 'sidechainId' | 'messageRole'>>;

export type AcceptedPendingSettlementAttempt =
    | Readonly<{ status: 'finished' }>
    | Readonly<{ status: 'retry'; afterMs: number }>
    | Readonly<{ status: 'await_turn' }>;

type AcceptedPendingSettlement = Readonly<{
    localId: string;
    signal: AbortSignal;
    readPrerequisite: (reconnecting?: boolean) => 'connection' | Readonly<{ turnId: string }> | null;
    deliver: (attempt: number) => Promise<AcceptedPendingSettlementAttempt>;
}>;

type LiveAcceptedPendingSettlement = Readonly<{
    kind: 'accepted_pending_settlement';
    mutationId: string;
    payload: AcceptedPendingSettlement;
    attempts: number;
    nextAttemptAt: number;
    finish: (error?: unknown) => void;
}>;

type OutboxMutation = QueuedSessionClientDurableMutation | LiveAcceptedPendingSettlement;

function isDurableMutation(mutation: OutboxMutation): mutation is QueuedSessionClientDurableMutation {
    return mutation.kind !== 'accepted_pending_settlement';
}

function isRequiredTurnBegin(mutation: OutboxMutation, turnId: string | undefined): boolean {
    return turnId !== undefined && mutation.kind === 'session_turn_mutation'
        && mutation.payload.action === 'begin' && mutation.payload.turnId === turnId;
}

type GenericSessionClientDurableMutationOutbox = Readonly<{
    enqueueStopHold(mutation: DaemonSessionStopHoldMutation): Promise<void>;
    hasPendingStopHold(): boolean;
    hasPendingTranscriptMessage(matches: (message: PendingTranscriptMessageFields) => boolean): Promise<boolean>;
    enqueueAcceptedPendingSettlement(operation: AcceptedPendingSettlement): Promise<void>;
    enqueueAgentStateRequestSettlement(mutation: AgentStateRequestSettlementMutationV1, onPersisted?: () => void): Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
    enqueueSessionTurnMutation(mutation: SessionTurnMutationV1, options?: Readonly<{
        awaitDelivery?: boolean;
        onPersisted?: () => void;
        beginDeliverySignal?: AbortSignal;
    }>): Promise<void>;
    enqueueSessionEnd(mutation: SessionEndMutationV1): Promise<void>;
    enqueueTranscriptMessage(
        mutation: TranscriptMessageAppendMutationV1,
        opts?: TranscriptMessageAdmissionOptions,
    ): Promise<Readonly<{
        persisted: boolean;
        delivered: boolean;
        localId?: string;
        committedSequence?: number;
        whenCommitted?: Promise<CommittedTranscriptOriginal | null>;
    }>>;
    enqueueVoiceAgentTranscriptTurn(mutation: VoiceAgentTranscriptTurnMutationV1): Promise<Readonly<{
        persisted: boolean;
        delivered: boolean;
    }>>;
    enqueueRegisteredSessionStateFieldMutation(mutation: RegisteredSessionStateFieldMutationV1): Promise<void>;
    enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery(
        mutation: RegisteredSessionStateFieldMutationV1,
        opts?: Readonly<{ signal?: AbortSignal }>,
    ): Promise<RegisteredSessionStateFieldWaitResult>;
    setSessionSyncPendingInputServerContract(
        result: SessionClientConnectionContractResult,
        opts?: Readonly<{ flush?: boolean }>,
    ): Promise<void>;
    readRuntimeActivitySnapshotTail(): RuntimeActivitySnapshotTail;
    waitForRuntimeActivitySnapshotTailChange(sequence: number, signal?: AbortSignal): Promise<boolean>;
    awaitReady(): Promise<void>;
    flush(
        reason: 'connect' | 'timer' | 'flush' | 'startup' | 'enqueue',
        opts?: Readonly<{ rearmDeadLetterRecovery?: boolean }>,
    ): Promise<void>;
    isDrained(): boolean;
    close(): Promise<void>;
}>;

type GenericSessionClientDurableMutationOutboxInstance = GenericSessionClientDurableMutationOutbox;

export class SessionMutationJournalAdmissionBlockedError extends Error {
    override readonly cause: unknown;

    constructor(cause: unknown) {
        super(cause instanceof Error ? cause.message : String(cause));
        this.name = 'SessionMutationJournalAdmissionBlockedError';
        this.cause = cause;
    }
}

export type RegisteredSessionStateFieldAppliedSettlement = Readonly<{
    status: 'applied' | 'unchanged';
    committedProjection: unknown;
    committedRevision: number;
}>;

export type RuntimeActivitySnapshotTail = Readonly<{
    sequence: number;
    custody: Readonly<{
        identity: Readonly<{
            mutationKey: string;
            admissionOrder: number;
        }>;
        value: SessionRuntimeActivitySnapshot;
    }> | null;
    /** The last settled value. Beside custody only while custody repeats exactly that value. */
    settlement: Readonly<{
        identity: Readonly<{
            mutationKey: string;
            admissionOrder: number;
        }>;
        desiredValue: SessionRuntimeActivitySnapshot;
        result: 'applied' | 'unchanged';
        committedProjection: SessionRuntimeActivityProjection;
        committedRevision: number;
        /** When the value settled, if it was only repeated since: the Home dates each repetition anew. */
        settledSince?: number;
    }> | null;
}>;

export type RegisteredSessionStateFieldWaitResult =
    | Readonly<{ status: 'applied' | 'unchanged'; committedProjection: unknown; committedRevision: number }>
    | Readonly<{ status: 'applied' | 'superseded' | 'failed' | 'cancelled' }>;

type RegisteredSessionStateFieldDeliveryResult =
    | boolean
    | Readonly<{
        delivered: boolean;
        settlement: 'applied' | 'superseded' | RegisteredSessionStateFieldAppliedSettlement;
    }>
    | Readonly<{
        delivered: false;
        unsupportedCapability: true;
    }>;

type CreateGenericSessionClientDurableMutationOutboxParams = Readonly<{
    signal?: AbortSignal;
    /** Aborts when nobody waits for Home any more (this process hands over): stored transcript rows are enough, the next process sends them. */
    localCustodySuffices?: AbortSignal;
    token: string;
    /** Whose sign-in a delivery uses, asked at each one, when that isn't settled for the outbox's whole life. */
    resolveToken?: () => Promise<string>;
    /** The daemon-signed proof another person's Session process reads its own Session with. */
    sessionDetailProof?: Readonly<Record<string, string>>;
    serverUrl?: string;
    sessionId: string;
    persistenceContext?: SessionClientDurableMutationPersistenceContext;
    initialRegisteredSessionStateFieldMutations?: readonly RegisteredSessionStateFieldMutationV1[];
    stopHoldAccountId?: string;
    deliverStopHold?: (mutation: DaemonSessionStopHoldMutation) => Promise<boolean>;
    flushOnReady?: boolean;
    supportsSocketDelivery?: boolean;
    isDeliveryActive?: () => boolean;
    isShuttingDown?: () => boolean;
    runtimeActivitySupportControlled?: boolean;
    getSessionTurnServerContractMode?: () => SessionSyncPendingInputServerContractResult['mode'] | null;
    getSocket: () => SessionClientDurableMutationSocket | null;
    requestReconnect: (reason: string) => void;
    /** The Home has just saved at least one of the queued changes. */
    onDelivered?: () => void;
    onDrained?: () => void;
    onTranscriptMessageDeliveryAttempt?: (mutation: Readonly<{
        localId: string;
        messageRole?: 'user' | 'agent' | 'event' | 'unknown';
    }>) => void;
    onTranscriptMessageCommitted?: TranscriptMessageCommittedObserver;
    onTranscriptMessageBatchCommitted?: TranscriptMessageBatchCommittedObserver;
    deliverTranscriptMessageMutation?: (
        mutation: TranscriptMessageAppendMutationV1,
    ) => Promise<boolean | undefined>;
    /** Whether `deliverTranscriptMessageMutation` currently answers instead of the socket. */
    hasTranscriptMessageMutationDelivery?: () => boolean;
    deliverAgentStateRequestSettlement?: (mutation: AgentStateRequestSettlementMutationV1) => Promise<DurableMutationDeliveryOutcome>;
    deliverRegisteredSessionStateFieldMutation?: (
        mutation: RegisteredSessionStateFieldMutationV1,
    ) => Promise<RegisteredSessionStateFieldDeliveryResult>;
}>;

const loggedUnsupportedSessionTurnMutationDiagnostics = new Set<string>();

type SharedGenericSessionClientDurableMutationOutbox = Readonly<{
    outbox: GenericSessionClientDurableMutationOutboxInstance;
    handles: Map<symbol, CreateGenericSessionClientDurableMutationOutboxParams>;
}>;

const sharedGenericSessionClientDurableMutationOutboxes = new Map<string, SharedGenericSessionClientDurableMutationOutbox>();
const closingGenericSessionClientDurableMutationOutboxes = new Map<string, Promise<void>>();

export async function resetSessionClientDurableMutationOutboxStateForTests(): Promise<void> {
    const sharedOutboxes = [...sharedGenericSessionClientDurableMutationOutboxes.values()];
    const closingOutboxes = [...closingGenericSessionClientDurableMutationOutboxes.values()];
    sharedGenericSessionClientDurableMutationOutboxes.clear();
    closingGenericSessionClientDurableMutationOutboxes.clear();
    loggedUnsupportedSessionTurnMutationDiagnostics.clear();
    await Promise.all(sharedOutboxes.map(async ({ outbox }) => {
        await outbox.close().catch(() => undefined);
    }));
    await Promise.all(closingOutboxes.map(async (closing) => {
        await closing.catch(() => undefined);
    }));
    // The two delivery limiters are process-wide counters with no other owner.
    // Reset them here so this stays the single place a suite drains durable
    // mutation state, instead of each suite discovering them separately.
    resetSessionClientDurableMutationDeliverySlotsForTests();
    resetSessionEndDeliverySlotsForTests();
}

function findSocketDeliveryHandle(
    handles: Map<symbol, CreateGenericSessionClientDurableMutationOutboxParams>,
): CreateGenericSessionClientDurableMutationOutboxParams | undefined {
    return [...handles.values()].reverse().find((handle) => (
        handle.supportsSocketDelivery !== false
        && handle.isDeliveryActive?.() !== false
    ));
}

function selectActiveGenericSessionClientDurableMutationOutboxHandle(
    handles: Map<symbol, CreateGenericSessionClientDurableMutationOutboxParams>,
): CreateGenericSessionClientDurableMutationOutboxParams {
    const selected = findSocketDeliveryHandle(handles);
    if (!selected) throw new Error('Durable session mutation outbox has no active handle');
    return selected;
}

function createQueuedSessionTurnMutation(
    mutation: SessionTurnMutationV1,
): Extract<QueuedSessionClientDurableMutation, Readonly<{ kind: 'session_turn_mutation' }>> {
    const now = Date.now();
    return {
        kind: 'session_turn_mutation',
        mutationId: mutation.mutationId,
        payload: mutation,
        createdAt: now,
        attempts: 0,
        nextAttemptAt: 0,
    };
}

function createQueuedSessionEndMutation(
    mutation: SessionEndMutationV1,
): Extract<QueuedSessionClientDurableMutation, Readonly<{ kind: 'session_end' }>> {
    return {
        kind: 'session_end',
        mutationId: mutation.mutationId,
        payload: mutation,
        createdAt: Date.now(),
        attempts: 0,
        nextAttemptAt: 0,
    };
}

function createQueuedTranscriptMessage(mutation: TranscriptMessageAppendMutationV1): QueuedSessionClientDurableMutation {
    requireTranscriptMessageAppendProvenance(mutation.provenance);
    const now = Date.now();
    const canonicalMutationId = resolveTranscriptMessageAppendMutationId({
        sessionId: mutation.sessionId,
        localId: mutation.localId,
    });
    if (mutation.mutationId !== canonicalMutationId) {
        throw new Error('Transcript append mutation id must match the canonical session/localId key');
    }
    return {
        kind: 'transcript_message_append',
        mutationId: canonicalMutationId,
        payload: mutation,
        createdAt: now,
        attempts: 0,
        nextAttemptAt: 0,
    };
}

function createQueuedVoiceAgentTranscriptTurn(
    mutation: VoiceAgentTranscriptTurnMutationV1,
): QueuedSessionClientDurableMutation {
    const canonicalMutationId = resolveVoiceAgentTranscriptTurnMutationId({
        sessionId: mutation.sessionId,
        turnId: mutation.turnId,
    });
    if (mutation.mutationId !== canonicalMutationId) {
        throw new Error('Voice-agent transcript turn mutation id must match the canonical session/turn key');
    }
    if (
        mutation.user.sessionId !== mutation.sessionId
        || mutation.assistant.sessionId !== mutation.sessionId
        || mutation.user.messageRole !== 'user'
        || mutation.assistant.messageRole !== 'agent'
        || mutation.user.localId === mutation.assistant.localId
    ) {
        throw new Error('Voice-agent transcript turn requires distinct user and agent role mutations in one session');
    }
    requireTranscriptMessageAppendProvenance(mutation.user.provenance);
    requireTranscriptMessageAppendProvenance(mutation.assistant.provenance);
    return {
        kind: 'voice_agent_transcript_turn',
        mutationId: canonicalMutationId,
        payload: mutation,
        createdAt: Date.now(),
        attempts: 0,
        nextAttemptAt: 0,
    };
}

function isTranscriptDeliveryMutation(mutation: QueuedSessionClientDurableMutation): boolean {
    return mutation.kind === 'transcript_message_append' || mutation.kind === 'voice_agent_transcript_turn';
}

function isRuntimeActivityMutation(
    mutation: OutboxMutation,
): mutation is Extract<QueuedSessionClientDurableMutation, { kind: 'registered_session_state_field' }> {
    return mutation.kind === 'registered_session_state_field' && mutation.payload.fieldId === 'runtime.activity';
}

function assertVoiceAgentTranscriptTurnCompatible(
    mutation: QueuedSessionClientDurableMutation,
    queued: readonly OutboxMutation[],
): void {
    if (mutation.kind !== 'voice_agent_transcript_turn') return;
    const existing = queued.find((candidate) => (
        candidate.kind === 'voice_agent_transcript_turn'
        && candidate.mutationId === mutation.mutationId
    ));
    if (!existing) return;
    if (JSON.stringify(existing.payload) !== JSON.stringify(mutation.payload)) {
        throw new Error('Voice-agent transcript turn identity cannot be reused with different role payloads');
    }
}

function createQueuedRegisteredSessionStateFieldMutation(
    mutation: RegisteredSessionStateFieldMutationV1,
): QueuedSessionClientDurableMutation {
    const now = Date.now();
    const mutationId = mutation.fieldId === 'runtime.activity'
        ? resolveRuntimeActivitySnapshotMutationId(mutation.sessionId)
        : mutation.mutationId;
    const payload = mutationId === mutation.mutationId
        ? mutation
        : { ...mutation, mutationId };
    return {
        kind: 'registered_session_state_field',
        mutationId,
        payload,
        createdAt: now,
        attempts: 0,
        nextAttemptAt: 0,
        ...(payload.dependsOn && payload.dependsOn.length > 0 ? { dependsOn: payload.dependsOn } : {}),
    };
}

function normalizeQueuedRuntimeActivityIdentity(
    mutation: QueuedSessionClientDurableMutation,
): QueuedSessionClientDurableMutation {
    if (
        mutation.kind !== 'registered_session_state_field'
        || mutation.payload.fieldId !== 'runtime.activity'
    ) {
        return mutation;
    }
    const mutationId = resolveRuntimeActivitySnapshotMutationId(mutation.payload.sessionId);
    if (mutation.mutationId === mutationId && mutation.payload.mutationId === mutationId) {
        return mutation;
    }
    return {
        ...mutation,
        mutationId,
        payload: {
            ...mutation.payload,
            mutationId,
        },
    };
}

function readTranscriptSidechain(mutation: QueuedSessionClientDurableMutation): string | null | undefined {
    if (mutation.kind !== 'transcript_message_append') return undefined;
    return mutation.payload.sidechainId ?? null;
}

function readTranscriptCoalesceKey(mutation: QueuedSessionClientDurableMutation): string | null {
    if (mutation.kind !== 'transcript_message_append') return null;
    return resolveTranscriptMessageAppendMutationId({
        sessionId: mutation.payload.sessionId,
        localId: mutation.payload.localId,
    });
}

function readTranscriptUpdatedAt(mutation: QueuedSessionClientDurableMutation): number {
    if (mutation.kind !== 'transcript_message_append') return Number.NEGATIVE_INFINITY;
    return Number.isFinite(mutation.payload.updatedAt) ? mutation.payload.updatedAt : mutation.createdAt;
}

function assertTranscriptCoalescingCompatible(
    mutation: QueuedSessionClientDurableMutation,
    queued: readonly OutboxMutation[],
): void {
    if (mutation.kind !== 'transcript_message_append') return;
    const nextCoalesceKey = readTranscriptCoalesceKey(mutation);
    const nextSidechainId = readTranscriptSidechain(mutation);
    const provenanceConflict = queued.find((candidate) => (
        candidate.kind === 'transcript_message_append'
        && readTranscriptCoalesceKey(candidate) === nextCoalesceKey
        && !isDeepStrictEqual(candidate.payload.provenance, mutation.payload.provenance)
    ));
    if (provenanceConflict) {
        throw new Error('Cannot coalesce transcript snapshot across different causal provenance');
    }
    const conflicting = queued.find((candidate) => (
        candidate.kind === 'transcript_message_append'
        && readTranscriptCoalesceKey(candidate) === nextCoalesceKey
        && readTranscriptSidechain(candidate) !== nextSidechainId
    ));
    if (!conflicting) return;
    throw new Error('Cannot coalesce transcript snapshot with reused localId across different sidechains');
}

function resolveUnsupportedDiagnosticKey(diagnostic: UnsupportedSessionTurnMutationDiagnostic): string {
    return [
        diagnostic.serverOrigin,
        diagnostic.sessionId,
        diagnostic.socket.transport,
        diagnostic.socket.evidence,
        diagnostic.http.transport,
        diagnostic.http.evidence,
        diagnostic.http.status,
    ].join(':');
}

function logUnsupportedSessionTurnMutationDiagnostic(diagnostic: UnsupportedSessionTurnMutationDiagnostic): void {
    const key = resolveUnsupportedDiagnosticKey(diagnostic);
    if (loggedUnsupportedSessionTurnMutationDiagnostics.has(key)) return;
    loggedUnsupportedSessionTurnMutationDiagnostics.add(key);
    logger.debug('[API] Session turn mutation unsupported by server; keeping durable outbox mutation queued', diagnostic);
}

type DurableMutationDeliveryOutcome = Readonly<{
    delivered: boolean;
    beginApplied?: boolean;
    committedSequence?: number;
    followRoutes?: SessionFollowTerminalAckFactsV1;
    ignoredLossy?: boolean;
    unsupportedCapability?: boolean;
    transcriptParkingReason?: TranscriptMessageMutationParkingReason;
    terminalFailureDiagnostic?: Record<string, unknown>;
    terminalFailureReason?:
        | 'session_turn_mutation_rejected'
        | 'metadata_tuple_conflict'
        | 'metadata_field_refused'
        | 'turn_progress_policy_refused'
        | 'transcript_message_provenance_missing_or_invalid'
        | 'transcript_message_invalid_observation'
        | 'invalid_agent_state_request_settlement';
    paused?: SessionClientDurableMutationPause;
    registeredFieldSettlement?: PendingRegisteredFieldSettlement;
    runtimeActivitySettlement?: NonNullable<RuntimeActivitySnapshotTail['settlement']>;
}>;

function recordFailedSessionClientDurableMutationAttempt(
    mutation: QueuedSessionClientDurableMutation,
    reason: SessionClientDurableMutationAttemptReason,
    attemptedAt: number,
    env: NodeJS.ProcessEnv,
): QueuedSessionClientDurableMutation {
    const attempts = mutation.attempts + 1;
    return {
        ...mutation,
        attempts,
        firstFailedAt: mutation.firstFailedAt ?? attemptedAt,
        lastAttempt: { v: 1, reason, attemptedAt },
        nextAttemptAt: Date.now() + resolveSessionClientDurableMutationRetryDelayMs(attempts, env),
    } as QueuedSessionClientDurableMutation;
}

type DurableMutationDependencyState =
    | Readonly<{ status: 'ready' }>
    | Readonly<{ status: 'pending'; dependency: SessionClientDurableMutationDependency }>
    | Readonly<{
        status: 'failed';
        dependency: SessionClientDurableMutationDependency;
        prerequisiteReason: string;
    }>;

type DurableFailedMutationReasonPruneResult = Readonly<{
    reasons: Map<string, string>;
    retainedFailedReasonCount: number;
    prunedFailedReasonCount: number;
    failedReasonOverflowCount: number;
}>;

type RegisteredFieldSettlementStatus = 'applied' | 'superseded' | 'failed' | RegisteredSessionStateFieldAppliedSettlement;

type RegisteredFieldWaiter = Readonly<{
    resolve: (status: RegisteredFieldSettlementStatus | 'cancelled') => void;
    reject: (error: unknown) => void;
}>;

type RegisteredFieldSettlementGroup = {
    activeMutationId: string;
    activeAdmissionOrder: number | null;
    completed: boolean;
    error: unknown;
    settled: RegisteredFieldSettlementStatus | null;
    waiters: Set<RegisteredFieldWaiter>;
};

type PendingRegisteredFieldSettlement = Readonly<{
    mutationId: string;
    admissionOrder: number;
    group: RegisteredFieldSettlementGroup;
    status: RegisteredFieldSettlementStatus;
    error?: unknown;
}>;

function readQueuedMutationObservedAt(mutation: QueuedSessionClientDurableMutation): number {
    if (mutation.kind === 'transcript_message_append') {
        return Number.isFinite(mutation.payload.updatedAt) ? mutation.payload.updatedAt : mutation.createdAt;
    }
    if (mutation.kind === 'agent_state_request_settlement' || mutation.kind === 'daemon_session_stop_hold') return mutation.createdAt;
    const observedAt = mutation.payload.observedAt;
    return Number.isFinite(observedAt) ? observedAt : mutation.createdAt;
}

function readRegisteredFieldAdmissionOrder(mutation: QueuedSessionClientDurableMutation): number | null {
    return mutation.kind === 'registered_session_state_field'
        && typeof mutation.admissionOrder === 'number'
        && Number.isSafeInteger(mutation.admissionOrder)
        && mutation.admissionOrder > 0
        ? mutation.admissionOrder
        : null;
}

function readRuntimeActivityDesiredValue(
    mutation: QueuedSessionClientDurableMutation,
): SessionRuntimeActivitySnapshot | null {
    if (
        mutation.kind !== 'registered_session_state_field'
        || mutation.payload.fieldId !== 'runtime.activity'
    ) return null;
    if (mutation.payload.op.kind === 'clear') {
        return { state: 'unknown', activeCount: 0 };
    }
    const parsed = SessionRuntimeActivitySnapshotSchema.safeParse(mutation.payload.op.value);
    return parsed.success ? parsed.data : null;
}

function readRuntimeActivityCustody(
    mutation: QueuedSessionClientDurableMutation,
): RuntimeActivitySnapshotTail['custody'] {
    const value = readRuntimeActivityDesiredValue(mutation);
    const admissionOrder = readRegisteredFieldAdmissionOrder(mutation);
    if (value === null || admissionOrder === null) return null;
    return {
        identity: {
            mutationKey: mutation.mutationId,
            admissionOrder,
        },
        value,
    };
}

function readRuntimeActivitySettlement(
    mutation: QueuedSessionClientDurableMutation,
    settlement: RegisteredFieldSettlementStatus,
): RuntimeActivitySnapshotTail['settlement'] {
    if (typeof settlement === 'string') return null;
    const desiredValue = readRuntimeActivityDesiredValue(mutation);
    const admissionOrder = readRegisteredFieldAdmissionOrder(mutation);
    const committedProjection = SessionRuntimeActivityProjectionSchema.safeParse(
        settlement.committedProjection,
    );
    if (
        desiredValue === null
        || admissionOrder === null
        || !committedProjection.success
        || committedProjection.data.revision !== settlement.committedRevision
    ) return null;
    return {
        identity: {
            mutationKey: mutation.mutationId,
            admissionOrder,
        },
        desiredValue,
        result: settlement.status,
        committedProjection: committedProjection.data,
        committedRevision: settlement.committedRevision,
    };
}

function registeredFieldValuesEqual(
    left: OutboxMutation,
    right: QueuedSessionClientDurableMutation,
): boolean {
    return left.kind === 'registered_session_state_field'
        && right.kind === 'registered_session_state_field'
        && left.payload.mutationId === right.payload.mutationId
        && JSON.stringify(left.payload.op) === JSON.stringify(right.payload.op);
}

function pruneDurableFailedMutationReasons(params: Readonly<{
    reasons: ReadonlyMap<string, string>;
    queued: readonly QueuedSessionClientDurableMutation[];
    maxRetainedPrerequisites: number;
}>): DurableFailedMutationReasonPruneResult {
    const retained = new Map<string, string>();
    let failedReasonOverflowCount = 0;
    for (const mutation of params.queued) {
        for (const dependency of readSessionClientDurableMutationDependencies(mutation)) {
            if (retained.has(dependency.mutationId)) continue;
            const reason = params.reasons.get(dependency.mutationId);
            if (!reason) continue;
            if (retained.size >= params.maxRetainedPrerequisites) {
                failedReasonOverflowCount += 1;
                continue;
            }
            retained.set(dependency.mutationId, reason);
        }
    }
    return {
        reasons: retained,
        retainedFailedReasonCount: retained.size,
        prunedFailedReasonCount: Math.max(0, params.reasons.size - retained.size),
        failedReasonOverflowCount,
    };
}

function resolvePausedMutation(
    mutation: QueuedSessionClientDurableMutation,
    paused: SessionClientDurableMutationPause,
): QueuedSessionClientDurableMutation {
    return {
        ...mutation,
        paused,
        nextAttemptAt: paused.resumeAtMs ?? mutation.nextAttemptAt,
    } as QueuedSessionClientDurableMutation;
}

function clearPausedMutation(
    mutation: QueuedSessionClientDurableMutation,
): QueuedSessionClientDurableMutation {
    const { paused: _paused, ...rest } = mutation;
    return rest as QueuedSessionClientDurableMutation;
}

function createSessionAuthPause(error: unknown, earlierRefusals: number, env: NodeJS.ProcessEnv): SessionClientDurableMutationPause {
    const now = Date.now();
    const status = readAuthenticationStatus(error);
    return {
        reason: 'session_auth_recovery',
        pausedAt: now,
        resumeAtMs: now + resolveSessionClientDurableMutationRetryDelayMs(earlierRefusals, env),
        ...(status ? { diagnostic: { status } } : {}),
    };
}

function readQueuedMutationCoalesceKey(mutation: OutboxMutation): string | null {
    if (!isDurableMutation(mutation)) return null;
    const transcriptKey = readTranscriptCoalesceKey(mutation);
    if (transcriptKey) return transcriptKey;
    if (mutation.kind === 'voice_agent_transcript_turn') return mutation.mutationId;
    if (mutation.kind === 'registered_session_state_field') {
        // Complete Role configurations must not move ahead of interleaved individual edits.
        if (mutation.payload.fieldId === 'intent.context' || mutation.payload.fieldId === 'intent.sessionRoles') return mutation.mutationId;
        return `registered_session_state_field:${mutation.payload.sessionId}:${mutation.payload.fieldId}`;
    }
    return null;
}

function readCapabilityBlockKey(mutation: QueuedSessionClientDurableMutation): string {
    return mutation.kind === 'registered_session_state_field'
        ? `${mutation.kind}:${mutation.payload.fieldId}`
        : mutation.kind;
}

function isSessionTurnMutationParkedForReleasedServer(
    mutation: OutboxMutation,
    serverContractMode: SessionSyncPendingInputServerContractResult['mode'] | null,
): boolean {
    return mutation.kind === 'session_turn_mutation'
        && serverContractMode === 'released_server_v0_2_1';
}

function resolveCoalescedMutation(
    existing: QueuedSessionClientDurableMutation,
    incoming: QueuedSessionClientDurableMutation,
): QueuedSessionClientDurableMutation {
    if (existing.kind === 'transcript_message_append' && incoming.kind === 'transcript_message_append') {
        if (!isDeepStrictEqual(existing.payload.provenance, incoming.payload.provenance)) {
            throw new Error('Cannot coalesce transcript snapshot across different causal provenance');
        }
        if (existing.payload.createdAt !== incoming.payload.createdAt) {
            return existing;
        }
        return readTranscriptUpdatedAt(incoming) >= readTranscriptUpdatedAt(existing)
            ? incoming
            : existing;
    }
    if (existing.kind === 'voice_agent_transcript_turn' && incoming.kind === 'voice_agent_transcript_turn') {
        return existing;
    }
    if (
        existing.kind === 'registered_session_state_field'
        && incoming.kind === 'registered_session_state_field'
    ) {
        const existingAdmissionOrder = readRegisteredFieldAdmissionOrder(existing);
        const incomingAdmissionOrder = readRegisteredFieldAdmissionOrder(incoming);
        if (incomingAdmissionOrder !== null) {
            return existingAdmissionOrder === null || incomingAdmissionOrder > existingAdmissionOrder
                ? incoming
                : existing;
        }
        if (existingAdmissionOrder !== null) return existing;
        return readQueuedMutationObservedAt(incoming) >= readQueuedMutationObservedAt(existing)
            ? incoming
            : existing;
    }
    return incoming;
}

type QueuedMutationOwnershipReplacement = Readonly<{
    supersededMutationId: string;
    survivingMutationId: string;
}>;

type QueuedMutationMergeResult<Mutation extends OutboxMutation> = Readonly<{
    mutations: Mutation[];
    replacements: QueuedMutationOwnershipReplacement[];
}>;

function mergeQueuedSessionClientDurableMutationsWithOwnership<Mutation extends OutboxMutation>(
    earlier: readonly Mutation[],
    later: readonly Mutation[],
): QueuedMutationMergeResult<Mutation> {
    const merged = [...earlier];
    const replacements: QueuedMutationOwnershipReplacement[] = [];
    for (const mutation of later) {
        const mutationCoalesceKey = readQueuedMutationCoalesceKey(mutation);
        const existingIndex = merged.findIndex((queued) => (
            mutationCoalesceKey
                ? readQueuedMutationCoalesceKey(queued) === mutationCoalesceKey
                : queued.mutationId === mutation.mutationId
        ));
        if (existingIndex < 0) {
            merged.push(mutation);
            continue;
        }
        const existing = merged[existingIndex]!;
        const surviving = isDurableMutation(existing) && isDurableMutation(mutation)
            ? (resolveCoalescedMutation(existing, mutation) === existing ? existing : mutation)
            : mutation;
        merged[existingIndex] = surviving;
        const superseded = surviving === existing ? mutation : existing;
        if (superseded.mutationId !== surviving.mutationId) {
            replacements.push({
                supersededMutationId: superseded.mutationId,
                survivingMutationId: surviving.mutationId,
            });
        }
    }
    return { mutations: merged, replacements };
}

function mergeQueuedSessionClientDurableMutations(
    earlier: readonly QueuedSessionClientDurableMutation[],
    later: readonly QueuedSessionClientDurableMutation[],
): QueuedSessionClientDurableMutation[] {
    return mergeQueuedSessionClientDurableMutationsWithOwnership(earlier, later).mutations;
}

function createGenericSessionClientDurableMutationOutbox(
    params: CreateGenericSessionClientDurableMutationOutboxParams,
): GenericSessionClientDurableMutationOutbox {
    const outboxPath = params.persistenceContext?.paths.queuePath
        ?? resolveSessionClientDurableMutationOutboxPath(params.sessionId);
    const closing = closingGenericSessionClientDurableMutationOutboxes.get(outboxPath);
    if (closing) {
        let handleClosed = false;
        let reopened: Promise<GenericSessionClientDurableMutationOutbox> | null = null;
        let reopenedHandle: GenericSessionClientDurableMutationOutbox | null = null;
        const resolveReopened = async (): Promise<GenericSessionClientDurableMutationOutbox | null> => {
            if (handleClosed) return null;
            reopened ??= closing.then(() => {
                reopenedHandle = createGenericSessionClientDurableMutationOutbox(params);
                return reopenedHandle;
            });
            return await reopened;
        };
        return {
            enqueueAcceptedPendingSettlement: async (operation) => {
                await (await resolveReopened())?.enqueueAcceptedPendingSettlement(operation);
            },
            enqueueAgentStateRequestSettlement: async (mutation, onPersisted) => (
                await (await resolveReopened())?.enqueueAgentStateRequestSettlement(mutation, onPersisted)
                ?? { persisted: false, delivered: false }
            ),
            enqueueSessionTurnMutation: async (mutation, options) => {
                const reopenedOutbox = await resolveReopened();
                if (!reopenedOutbox && options?.awaitDelivery) throw new Error('Accepted Turn publication is unavailable');
                await reopenedOutbox?.enqueueSessionTurnMutation(mutation, options);
            },
            enqueueStopHold: async (mutation) => {
                const handle = await resolveReopened();
                if (!handle) throw new Error('Stop hold journal is closed');
                await handle.enqueueStopHold(mutation);
            },
            hasPendingStopHold: () => reopenedHandle?.hasPendingStopHold() ?? false,
            hasPendingTranscriptMessage: async (matches) => (
                await (await resolveReopened())?.hasPendingTranscriptMessage(matches) ?? false
            ),
            enqueueSessionEnd: async (mutation) => { await (await resolveReopened())?.enqueueSessionEnd(mutation); },
            enqueueTranscriptMessage: async (mutation, opts) => (
                await (await resolveReopened())?.enqueueTranscriptMessage(mutation, opts)
                ?? { persisted: false, delivered: false }
            ),
            enqueueVoiceAgentTranscriptTurn: async (mutation) => (
                await (await resolveReopened())?.enqueueVoiceAgentTranscriptTurn(mutation)
                ?? { persisted: false, delivered: false }
            ),
            enqueueRegisteredSessionStateFieldMutation: async (mutation) => {
                await (await resolveReopened())?.enqueueRegisteredSessionStateFieldMutation(mutation);
            },
            enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery: async (mutation, opts) => (
                await (await resolveReopened())?.enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery(mutation, opts)
                ?? { status: 'failed' }
            ),
            setSessionSyncPendingInputServerContract: async (result, opts) => {
                await (await resolveReopened())?.setSessionSyncPendingInputServerContract(result, opts);
            },
            readRuntimeActivitySnapshotTail: () => reopenedHandle?.readRuntimeActivitySnapshotTail() ?? ({
                sequence: 0,
                custody: null,
                settlement: null,
            }),
            waitForRuntimeActivitySnapshotTailChange: async (sequence, signal) => (
                await (await resolveReopened())?.waitForRuntimeActivitySnapshotTailChange(sequence, signal)
                ?? false
            ),
            awaitReady: async () => { await (await resolveReopened())?.awaitReady(); },
            flush: async (reason, opts) => { await (await resolveReopened())?.flush(reason, opts); },
            isDrained: () => reopenedHandle?.isDrained() ?? false,
            close: async () => {
                handleClosed = true;
                const created = reopened ? await reopened : null;
                await created?.close();
                await closing;
            },
        };
    }
    let shared = sharedGenericSessionClientDurableMutationOutboxes.get(outboxPath);
    if (!shared) {
        const handles = new Map<symbol, CreateGenericSessionClientDurableMutationOutboxParams>();
        let lastSessionTurnServerContractMode: SessionSyncPendingInputServerContractResult['mode'] | null = null;
        shared = {
            handles,
            outbox: createGenericSessionClientDurableMutationOutboxInstance({
                get signal() {
                    return selectActiveGenericSessionClientDurableMutationOutboxHandle(
                        handles,
                    ).signal;
                },
                get localCustodySuffices() {
                    return [...handles.values()].find(handle => handle.localCustodySuffices)?.localCustodySuffices;
                },
                get token() {
                    return selectActiveGenericSessionClientDurableMutationOutboxHandle(
                        handles,
                    ).token;
                },
                resolveToken: async () => {
                    const handle = selectActiveGenericSessionClientDurableMutationOutboxHandle(handles);
                    return await handle.resolveToken?.() ?? handle.token;
                },
                get sessionDetailProof() {
                    return selectActiveGenericSessionClientDurableMutationOutboxHandle(
                        handles,
                    ).sessionDetailProof;
                },
                sessionId: params.sessionId,
                serverUrl: params.serverUrl,
                persistenceContext: params.persistenceContext,
                initialRegisteredSessionStateFieldMutations: params.initialRegisteredSessionStateFieldMutations,
                flushOnReady: params.flushOnReady,
                runtimeActivitySupportControlled: params.runtimeActivitySupportControlled,
                isDeliveryActive: () => [...handles.values()]
                    .some((handle) => handle.isDeliveryActive?.() !== false),
                getSessionTurnServerContractMode: () => {
                    const mode = [...handles.values()]
                        .reverse()
                        .find((handle) => handle.isDeliveryActive?.() !== false)
                        ?.getSessionTurnServerContractMode?.() ?? null;
                    if (mode !== null) lastSessionTurnServerContractMode = mode;
                    return lastSessionTurnServerContractMode;
                },
                getSocket: () => selectActiveGenericSessionClientDurableMutationOutboxHandle(
                    handles,
                ).getSocket(),
                requestReconnect: (reason) => {
                    for (const handle of handles.values()) {
                        if (handle.isDeliveryActive?.() === false) continue;
                        try {
                            handle.requestReconnect(reason);
                        } catch (error) {
                            logger.debug('[API] Durable session mutation reconnect request failed', {
                                sessionId: params.sessionId,
                                error: serializeAxiosErrorForLog(error),
                            });
                        }
                    }
                },
                onDelivered: () => {
                    for (const handle of handles.values()) handle.onDelivered?.();
                },
                onDrained: () => {
                    for (const handle of handles.values()) handle.onDrained?.();
                },
                onTranscriptMessageDeliveryAttempt: (mutation) => {
                    // A daemon's admitted non-socket writer has no runtime echo
                    // observer. That optional notification cannot block delivery.
                    findSocketDeliveryHandle(handles)?.onTranscriptMessageDeliveryAttempt?.(mutation);
                },
                onTranscriptMessageCommitted: (mutation, sequence) =>
                    findSocketDeliveryHandle(handles)?.onTranscriptMessageCommitted?.(mutation, sequence),
                onTranscriptMessageBatchCommitted: rows =>
                    findSocketDeliveryHandle(handles)?.onTranscriptMessageBatchCommitted?.(rows),
                deliverTranscriptMessageMutation: async (mutation) => {
                    const deliver = [...handles.values()]
                        .reverse()
                        .find((handle) => handle.isDeliveryActive?.() !== false
                            && handle.deliverTranscriptMessageMutation !== undefined)
                        ?.deliverTranscriptMessageMutation;
                    return deliver ? await deliver(mutation) : undefined;
                },
                hasTranscriptMessageMutationDelivery: () => [...handles.values()].some((handle) =>
                    handle.isDeliveryActive?.() !== false && handle.deliverTranscriptMessageMutation !== undefined),
                isShuttingDown: () => [...handles.values()]
                    .some((handle) => handle.isShuttingDown?.() === true),
                deliverStopHold: async (mutation) => {
                    const handle = [...handles.values()].find(candidate =>
                        candidate.stopHoldAccountId === mutation.accountId
                        && candidate.isDeliveryActive?.() !== false && candidate.deliverStopHold !== undefined);
                    return await handle?.deliverStopHold?.(mutation) ?? false;
                },
                deliverAgentStateRequestSettlement: async (mutation) => {
                    const deliver = [...handles.values()].reverse().find(handle =>
                        handle.isDeliveryActive?.() !== false && handle.deliverAgentStateRequestSettlement !== undefined
                    )?.deliverAgentStateRequestSettlement;
                    if (!deliver) throw new Error('Request settlement delivery owner is unavailable');
                    return await deliver(mutation);
                },
                deliverRegisteredSessionStateFieldMutation: async (mutation) => {
                    const deliver = [...handles.values()]
                        .reverse()
                        .find((handle) => handle.isDeliveryActive?.() !== false
                            && handle.deliverRegisteredSessionStateFieldMutation !== undefined)
                        ?.deliverRegisteredSessionStateFieldMutation;
                    return deliver
                        ? await deliver(mutation)
                        : { delivered: false, unsupportedCapability: true };
                },
            }),
        };
        sharedGenericSessionClientDurableMutationOutboxes.set(outboxPath, shared);
    }

    const sharedEntry = shared;
    const handleId = Symbol(params.sessionId);
    let handleClosed = false;
    const deliveryWaitAbort = new AbortController();
    const deliverySignal = params.signal
        ? AbortSignal.any([params.signal, deliveryWaitAbort.signal])
        : deliveryWaitAbort.signal;
    sharedEntry.handles.set(handleId, {
        ...params,
        signal: deliverySignal,
    });

    const closeHandle = async (): Promise<void> => {
        if (handleClosed) return;
        handleClosed = true;
        deliveryWaitAbort.abort();
        const current = sharedGenericSessionClientDurableMutationOutboxes.get(outboxPath);
        if (!current) return;
        current.handles.delete(handleId);
        if (current.handles.size > 0) return;
        sharedGenericSessionClientDurableMutationOutboxes.delete(outboxPath);
        const closingCurrent = current.outbox.close().finally(() => {
            if (closingGenericSessionClientDurableMutationOutboxes.get(outboxPath) === closingCurrent) {
                closingGenericSessionClientDurableMutationOutboxes.delete(outboxPath);
            }
        });
        closingGenericSessionClientDurableMutationOutboxes.set(outboxPath, closingCurrent);
        await closingCurrent;
    };

    return {
        enqueueAcceptedPendingSettlement: async (operation) => {
            if (handleClosed) return;
            await sharedEntry.outbox.enqueueAcceptedPendingSettlement({
                ...operation, signal: AbortSignal.any([operation.signal, deliveryWaitAbort.signal]),
            });
        },
        enqueueStopHold: async (mutation) => {
            if (handleClosed) throw new Error('Stop hold journal is closed');
            await sharedEntry.outbox.enqueueStopHold(mutation);
        },
        hasPendingStopHold: () => sharedEntry.outbox.hasPendingStopHold(),
        hasPendingTranscriptMessage: async (matches) => !handleClosed && await sharedEntry.outbox.hasPendingTranscriptMessage(matches),
        enqueueAgentStateRequestSettlement: async (mutation, onPersisted) => {
            if (handleClosed) return { persisted: false, delivered: false };
            return await sharedEntry.outbox.enqueueAgentStateRequestSettlement(mutation, onPersisted);
        },
        enqueueSessionTurnMutation: async (mutation, options) => {
            if (handleClosed) {
                if (options?.awaitDelivery) throw new Error('Accepted Turn publication is unavailable');
                return;
            }
            await sharedEntry.outbox.enqueueSessionTurnMutation(mutation, mutation.action === 'begin' && options?.awaitDelivery
                ? { ...options, beginDeliverySignal: deliverySignal }
                : options);
        },
        enqueueSessionEnd: async (mutation) => {
            if (handleClosed) return;
            await sharedEntry.outbox.enqueueSessionEnd(mutation);
        },
        enqueueTranscriptMessage: async (mutation, opts) => {
            if (handleClosed) return { persisted: false, delivered: false };
            return await sharedEntry.outbox.enqueueTranscriptMessage(mutation, opts ? {
                ...opts,
                ...(opts.admission?.requireDelivery ? { admission: {
                    ...opts.admission,
                    signal: AbortSignal.any([opts.admission.signal, deliveryWaitAbort.signal]),
                } } : {}),
                ...(opts.observeCommitSignal ? { observeCommitSignal: AbortSignal.any([
                    opts.observeCommitSignal, deliveryWaitAbort.signal,
                ]) } : {}),
            } : opts);
        },
        enqueueVoiceAgentTranscriptTurn: async (mutation) => {
            if (handleClosed) return { persisted: false, delivered: false };
            return await sharedEntry.outbox.enqueueVoiceAgentTranscriptTurn(mutation);
        },
        enqueueRegisteredSessionStateFieldMutation: async (mutation) => {
            if (handleClosed) return;
            await sharedEntry.outbox.enqueueRegisteredSessionStateFieldMutation(mutation);
        },
        enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery: async (mutation, opts) => {
            if (handleClosed) return { status: 'failed' };
            return await sharedEntry.outbox.enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery(mutation, opts);
        },
        setSessionSyncPendingInputServerContract: async (result, opts) => {
            if (handleClosed) return;
            await sharedEntry.outbox.setSessionSyncPendingInputServerContract(result, opts);
        },
        readRuntimeActivitySnapshotTail: () => sharedEntry.outbox.readRuntimeActivitySnapshotTail(),
        waitForRuntimeActivitySnapshotTailChange: async (sequence, signal) => {
            if (handleClosed) return false;
            return await sharedEntry.outbox.waitForRuntimeActivitySnapshotTailChange(sequence, signal);
        },
        awaitReady: async () => {
            if (handleClosed) return;
            await sharedEntry.outbox.awaitReady();
        },
        flush: async (reason, opts) => {
            if (handleClosed) return;
            await sharedEntry.outbox.flush(reason, opts);
        },
        isDrained: () => !handleClosed && sharedEntry.outbox.isDrained(),
        close: closeHandle,
    };
}

export type { RuntimeSessionTurnMutationV1 } from '@happier-dev/agent-session-host/sessionTurnPublication';

export type RuntimeSessionClientDurableMutationOutbox = Readonly<{
    hasPendingTranscriptMessage(matches: (message: PendingTranscriptMessageFields) => boolean): Promise<boolean>;
    enqueueAcceptedPendingSettlement(operation: AcceptedPendingSettlement): Promise<void>;
    enqueueAgentStateRequestSettlement(mutation: AgentStateRequestSettlementMutationV1, onPersisted?: () => void): Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
    enqueueSessionTurnMutation(mutation: RuntimeSessionTurnMutationV1, options?: Readonly<{ awaitDelivery?: boolean; onPersisted?: () => void }>): Promise<void>;
    enqueueSessionEnd(mutation: SessionEndMutationV1): Promise<void>;
    enqueueTranscriptMessage(
        mutation: TranscriptMessageAppendMutationV1,
        opts?: TranscriptMessageAdmissionOptions,
    ): Promise<Readonly<{
        persisted: boolean;
        delivered: boolean;
        localId?: string;
        committedSequence?: number;
        whenCommitted?: Promise<CommittedTranscriptOriginal | null>;
    }>>;
    enqueueVoiceAgentTranscriptTurn(mutation: VoiceAgentTranscriptTurnMutationV1): Promise<Readonly<{
        persisted: boolean;
        delivered: boolean;
    }>>;
    enqueueRegisteredSessionStateFieldMutation(mutation: RegisteredSessionStateFieldMutationV1): Promise<void>;
    enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery(
        mutation: RegisteredSessionStateFieldMutationV1,
        opts?: Readonly<{ signal?: AbortSignal }>,
    ): Promise<RegisteredSessionStateFieldWaitResult>;
    activateDelivery(): Promise<void>;
    deactivateDelivery(): void;
    setSessionSyncPendingInputServerContract(result: SessionClientConnectionContractResult): Promise<void>;
    readRuntimeActivitySnapshotTail(): RuntimeActivitySnapshotTail;
    waitForRuntimeActivitySnapshotTailChange(sequence: number, signal?: AbortSignal): Promise<boolean>;
    awaitReady(): Promise<void>;
    flush(reason: 'connect' | 'timer' | 'flush' | 'startup' | 'enqueue'): Promise<void>;
    close(): Promise<void>;
}>;

export function createRuntimeSessionClientDurableMutationOutbox(params: Readonly<{
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    /** Aborts when nobody waits for Home any more (this process hands over): stored transcript rows are enough, the next process sends them. */
    localCustodySuffices?: AbortSignal;
    token: string;
    sessionDetailProof?: Readonly<Record<string, string>>;
    serverUrl?: string;
    sessionId: string;
    initialRegisteredSessionStateFieldMutations?: readonly RegisteredSessionStateFieldMutationV1[];
    flushOnReady?: boolean;
    initiallyActive?: boolean;
    getSocket: () => SessionClientDurableMutationSocket | null;
    requestReconnect: (reason: string) => void;
    /** The Home has just saved at least one of the queued changes. */
    onDelivered?: () => void;
    onTranscriptMessageDeliveryAttempt?: (mutation: Readonly<{
        localId: string;
        messageRole?: 'user' | 'agent' | 'event' | 'unknown';
    }>) => void;
    onTranscriptMessageCommitted?: TranscriptMessageCommittedObserver;
    onTranscriptMessageBatchCommitted?: TranscriptMessageBatchCommittedObserver;
    deliverAgentStateRequestSettlement?: (mutation: AgentStateRequestSettlementMutationV1) => Promise<DurableMutationDeliveryOutcome>;
    deliverRegisteredSessionStateFieldMutation?: (
        mutation: RegisteredSessionStateFieldMutationV1,
    ) => Promise<boolean | Readonly<{
        delivered: boolean;
        settlement: 'applied' | 'superseded' | RegisteredSessionStateFieldAppliedSettlement;
    }> | Readonly<{ delivered: false; unsupportedCapability: true }>>;
}>): RuntimeSessionClientDurableMutationOutbox {
    let deliveryActive = params.initiallyActive !== false;
    let retainedSessionSyncPendingInputServerContract:
        SessionClientConnectionContractResult | null = null;
    const assertRuntimeCustodyMutation = (queued: QueuedSessionClientDurableMutation): void => {
        if (parseRuntimeSessionClientDurableMutation(queued, params.sessionId).mutations.length !== 1) {
            throw new Error('Mutation is not admitted by runtime custody for the expected session');
        }
    };
    for (const mutation of params.initialRegisteredSessionStateFieldMutations ?? []) {
        assertRuntimeCustodyMutation(createQueuedRegisteredSessionStateFieldMutation(mutation));
    }
    const persistenceContext = createSessionClientDurableMutationPersistenceContext({
        activeServerDir: configuration.activeServerDir,
        custody: 'runtime',
        env: params.env,
        sessionId: params.sessionId,
        parseQueuedMutation: parseRuntimeSessionClientDurableMutation,
    });
    const journal = createGenericSessionClientDurableMutationOutbox({
        ...params,
        persistenceContext,
        isDeliveryActive: () => deliveryActive,
        runtimeActivitySupportControlled: true,
    });
    return {
        enqueueAcceptedPendingSettlement: (operation) => journal.enqueueAcceptedPendingSettlement(operation),
        async enqueueAgentStateRequestSettlement(mutation, onPersisted) {
            const queued = { kind: 'agent_state_request_settlement' as const, mutationId: mutation.mutationId,
                payload: mutation, createdAt: Date.now(), attempts: 0, nextAttemptAt: 0 };
            assertRuntimeCustodyMutation(queued);
            return await journal.enqueueAgentStateRequestSettlement(mutation, onPersisted);
        },
        async enqueueSessionTurnMutation(mutation, options) {
            const queued = createQueuedSessionTurnMutation(mutation as SessionTurnMutationV1);
            assertRuntimeCustodyMutation(queued);
            const terminal = isTerminalSessionTurnMutationAction(mutation.action);
            let persisted = false;
            await journal.enqueueSessionTurnMutation(mutation as SessionTurnMutationV1, terminal ? {
                ...options,
                onPersisted() {
                    persisted = true;
                    options?.onPersisted?.();
                },
            } : options);
            if (terminal && !persisted) {
                throw new SessionMutationJournalAdmissionBlockedError('Session mutation journal closed before terminal turn admission');
            }
        },
        async enqueueSessionEnd(mutation) {
            const queued = createQueuedSessionEndMutation(mutation);
            assertRuntimeCustodyMutation(queued);
            await journal.enqueueSessionEnd(mutation);
        },
        async enqueueTranscriptMessage(mutation, opts) {
            assertRuntimeCustodyMutation(createQueuedTranscriptMessage(mutation));
            return await journal.enqueueTranscriptMessage(mutation, opts);
        },
        async enqueueVoiceAgentTranscriptTurn(mutation) {
            assertRuntimeCustodyMutation(createQueuedVoiceAgentTranscriptTurn(mutation));
            return await journal.enqueueVoiceAgentTranscriptTurn(mutation);
        },
        async enqueueRegisteredSessionStateFieldMutation(mutation) {
            assertRuntimeCustodyMutation(createQueuedRegisteredSessionStateFieldMutation(mutation));
            await journal.enqueueRegisteredSessionStateFieldMutation(mutation);
        },
        async enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery(mutation, opts) {
            assertRuntimeCustodyMutation(createQueuedRegisteredSessionStateFieldMutation(mutation));
            return await journal.enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery(mutation, opts);
        },
        activateDelivery: async () => {
            const startedAt = performance.now();
            deliveryActive = true;
            if (retainedSessionSyncPendingInputServerContract) {
                await journal.setSessionSyncPendingInputServerContract(
                    retainedSessionSyncPendingInputServerContract,
                    { flush: false },
                );
            }
            const contractCompletedAt = performance.now();
            await journal.flush('flush', { rearmDeadLetterRecovery: true });
            try {
                logger.infoFile('[API] Startup durable delivery phase', {
                    contractMs: Math.round(contractCompletedAt - startedAt),
                    flushMs: Math.round(performance.now() - contractCompletedAt),
                });
            } catch { /* Diagnostics cannot change durable custody. */ }
        },
        deactivateDelivery: () => {
            deliveryActive = false;
        },
        async setSessionSyncPendingInputServerContract(result) {
            retainedSessionSyncPendingInputServerContract = result;
            if (!deliveryActive) return;
            await journal.setSessionSyncPendingInputServerContract(result);
        },
        readRuntimeActivitySnapshotTail: () => journal.readRuntimeActivitySnapshotTail(),
        waitForRuntimeActivitySnapshotTailChange: (sequence, signal) => (
            journal.waitForRuntimeActivitySnapshotTailChange(sequence, signal)
        ),
        hasPendingTranscriptMessage: (matches) => journal.hasPendingTranscriptMessage(matches),
        awaitReady: () => journal.awaitReady(),
        flush: (reason) => journal.flush(reason),
        close: () => journal.close(),
    };
}

export type ExactDaemonSessionTurnEndMutationV1 = ExactSessionTurnEndMutationV1;

export type DaemonSessionClientDurableMutationOutbox = Readonly<{
    enqueueStopHold(mutation: DaemonSessionStopHoldMutation): Promise<void>;
    hasPendingStopHold(): boolean;
    enqueueExactTurnEnd(
        mutation: ExactDaemonSessionTurnEndMutationV1,
        options?: Readonly<{ awaitDelivery?: true }>,
    ): Promise<void>;
    enqueueUsageLimitRecovery(
        mutation: DaemonUsageLimitRecoveryFieldMutation,
        awaitDeliverySignal?: AbortSignal,
    ): Promise<void>;
    enqueueWorkState(mutation: DaemonWorkStateFieldMutation, opts?: Readonly<{ signal?: AbortSignal }>): Promise<unknown>;
    enqueueTranscriptMessage(
        mutation: TranscriptMessageAppendMutationV1,
        opts?: TranscriptMessageAdmissionOptions,
    ): Promise<Readonly<{
        persisted: boolean;
        delivered: boolean;
        localId?: string;
        committedSequence?: number;
    }>>;
    awaitReady(): Promise<void>;
    flush(
        reason: 'connect' | 'timer' | 'flush' | 'startup' | 'enqueue',
        opts?: Readonly<{ rearmDeadLetterRecovery?: boolean }>,
    ): Promise<void>;
    isDrained(): boolean;
    close(): Promise<void>;
}>;

export function createDaemonSessionClientDurableMutationOutbox(params: Readonly<{
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
    token: string;
    /** Whose sign-in each delivery uses. Without it every delivery uses `token`. */
    resolveToken?: () => Promise<string>;
    serverUrl?: string;
    sessionId: string;
    getSocket: () => SessionClientDurableMutationSocket | null;
    requestReconnect: (reason: string) => void;
    onDrained?: () => void;
    deliverUsageLimitRecovery?: (
        mutation: DaemonUsageLimitRecoveryFieldMutation,
    ) => Promise<boolean | Readonly<{ delivered: boolean; settlement: 'applied' | 'superseded' }>>;
    deliverWorkState?: (mutation: DaemonWorkStateFieldMutation) => Promise<RegisteredSessionStateFieldDeliveryResult>;
    stopHoldAccountId?: string;
    deliverStopHold?: (mutation: DaemonSessionStopHoldMutation) => Promise<boolean>;
    deliverTranscriptMessage?: (
        mutation: TranscriptMessageAppendMutationV1,
    ) => Promise<boolean>;
    enableExactTurnDelivery?: boolean;
    getSessionTurnServerContractMode?: () => SessionSyncPendingInputServerContractResult['mode'] | null;
    isShuttingDown?: () => boolean;
}>): DaemonSessionClientDurableMutationOutbox {
    const deliverUsageLimitRecovery = params.deliverUsageLimitRecovery;
    const persistenceContext = createSessionClientDurableMutationPersistenceContext({
        activeServerDir: configuration.activeServerDir,
        custody: 'daemon',
        env: params.env,
        sessionId: params.sessionId,
        parseQueuedMutation: parseDaemonSessionClientDurableMutation,
    });
    const journal = createGenericSessionClientDurableMutationOutbox({
        ...params,
        persistenceContext,
        flushOnReady: false,
        supportsSocketDelivery: params.enableExactTurnDelivery
            ?? (params.deliverUsageLimitRecovery === undefined && params.deliverWorkState === undefined),
        ...(deliverUsageLimitRecovery || params.deliverWorkState
            ? {
                deliverRegisteredSessionStateFieldMutation: async (mutation: RegisteredSessionStateFieldMutationV1) => {
                    if (mutation.fieldId === 'runtime.workState'
                        && mutation.source === 'daemon'
                        && mutation.deliveryClass === 'durable_required') {
                        const result = await params.deliverWorkState?.(mutation as DaemonWorkStateFieldMutation) ?? false;
                        return typeof result === 'boolean' ? { delivered: result, settlement: 'applied' as const } : result;
                    }
                    if (
                        mutation.fieldId !== 'runtime.usageLimitRecovery'
                        || mutation.source !== 'daemon'
                        || mutation.deliveryClass !== 'durable_required'
                    ) {
                        return false;
                    }
                    return await deliverUsageLimitRecovery?.(
                        mutation as DaemonUsageLimitRecoveryFieldMutation,
                    ) ?? false;
                },
            }
            : {}),
        ...(params.deliverTranscriptMessage
            ? { deliverTranscriptMessageMutation: params.deliverTranscriptMessage }
            : {}),
    });
    return {
        enqueueStopHold: (mutation) => journal.enqueueStopHold(mutation),
        hasPendingStopHold: () => journal.hasPendingStopHold(),
        async enqueueExactTurnEnd(mutation, options) {
            const queued = createQueuedSessionTurnMutation(mutation as SessionTurnMutationV1);
            if (parseDaemonSessionClientDurableMutation(queued, params.sessionId).mutations.length !== 1) {
                throw new Error('Daemon mutation custody accepts only an exact end for the expected session turn');
            }
            // Home refuses the end of a turn it has not seen start. A host that died before its start was
            // confirmed left it in its journal, and the next host would send it later: a turn without an end.
            const begin = await readUnconfirmedRuntimeTurnBegin({
                activeServerDir: configuration.activeServerDir, sessionId: params.sessionId, turnId: mutation.turnId,
            });
            if (begin) await journal.enqueueSessionTurnMutation(begin);
            await journal.enqueueSessionTurnMutation(mutation as SessionTurnMutationV1, options);
        },
        async enqueueUsageLimitRecovery(mutation, awaitDeliverySignal) {
            const queued = createQueuedRegisteredSessionStateFieldMutation(mutation);
            if (parseDaemonSessionClientDurableMutation(queued, params.sessionId).mutations.length !== 1) {
                throw new Error('Daemon mutation custody accepts only daemon-authored usage-limit recovery fields');
            }
            if (awaitDeliverySignal) {
                const result = await journal.enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery(
                    mutation, { signal: awaitDeliverySignal },
                );
                awaitDeliverySignal.throwIfAborted();
                if (result.status !== 'applied' && result.status !== 'unchanged' && result.status !== 'superseded') {
                    throw new Error(`daemon_usage_limit_recovery_delivery_${result.status}`);
                }
            } else {
                await journal.enqueueRegisteredSessionStateFieldMutation(mutation);
            }
        },
        async enqueueWorkState(mutation, opts) {
            const queued = createQueuedRegisteredSessionStateFieldMutation(mutation);
            if (parseDaemonSessionClientDurableMutation(queued, params.sessionId).mutations.length !== 1) {
                throw new Error('Daemon mutation custody accepts only daemon-authored work-state fields');
            }
            // Goal reads use committed Session metadata. Journal admission alone
            // cannot acknowledge a mutation that those readers cannot see yet.
            const result = await journal.enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery(mutation, opts);
            opts?.signal?.throwIfAborted();
            if (result.status !== 'applied' && result.status !== 'unchanged' && result.status !== 'superseded') {
                throw new Error(`daemon_work_state_delivery_${result.status}`);
            }
            return 'committedProjection' in result ? result.committedProjection : undefined;
        },
        async enqueueTranscriptMessage(mutation, opts) {
            const queued = createQueuedTranscriptMessage(mutation);
            if (parseDaemonSessionClientDurableMutation(queued, params.sessionId).mutations.length !== 1) {
                throw new Error('Daemon mutation custody accepts only canonical transcript messages for the expected session');
            }
            return await journal.enqueueTranscriptMessage(mutation, opts);
        },
        awaitReady: () => journal.awaitReady(),
        flush: (reason) => journal.flush(reason),
        isDrained: () => journal.isDrained(),
        close: () => journal.close(),
    };
}

function createGenericSessionClientDurableMutationOutboxInstance(
    params: CreateGenericSessionClientDurableMutationOutboxParams,
): GenericSessionClientDurableMutationOutboxInstance {
    const env = params.persistenceContext?.env ?? sessionProcessEnvironment();
    const serverUrl = params.serverUrl ?? resolveServerHttpBaseUrl();
    let closed = false;
    /**
     * A closed outbox never writes again. `close()` performs its own final
     * drain and save and only then seals, so anything still chained behind it —
     * a delivery that was waiting for the process-wide delivery slot, a retry
     * that lost the race with close — belongs to a Session this process no
     * longer owns and must not resurrect its durable state.
     */
    let durableWritesSealed = false;
    let mutations: OutboxMutation[] = [];
    let inFlightMutations: OutboxMutation[] = [];
    let flushInFlight: Promise<void> | null = null;
    let completedFlush = false;
    let persistInFlight: Promise<void> = Promise.resolve();
    const persistDiagnostics = createSerializedWorkQueueDiagnostics({
        queueName: 'session-durable-mutation-persist',
        slowAfterMs: 30_000,
        report: (report) => {
            logger.infoFile('[API] Serialized durable mutation persistence diagnostic', {
                sessionId: params.sessionId,
                ...report,
            });
        },
    });
    const flushDiagnostics = createSerializedWorkQueueDiagnostics({
        queueName: 'session-durable-mutation-flush',
        slowAfterMs: 30_000,
        report: (report) => {
            logger.infoFile('[API] Serialized durable mutation flush diagnostic', {
                sessionId: params.sessionId,
                ...report,
            });
        },
    });
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    /** Sign-in or access refusals since the last delivery, so a lasting refusal backs off like any other failure. */
    let refusalsInARow = 0;
    /**
     * Passes in a row that found no way to send a kind of row, since the last connection. They set the pace only and
     * are never counted on the row: an outage must not use up its attempts.
     */
    const unavailableInARow = new Map<string, number>();
    let loadedMutationsNeedPersist = false;
    // Set only when already-observed transcript output remains resident after its admission save failed.
    let mutationsNeedPersistBeforeDelivery = false;
    let durableFailedMutationReasons = new Map<string, string>();
    let nextRegisteredFieldAdmissionOrder: number | null = 1;
    const registeredFieldSettlements = new Map<string, RegisteredFieldSettlementGroup>();
    const awaitedDeliveryMutationCounts = new Map<string, number>();
    const acknowledgedAwaitedDeliveryMutations = new Map<string, Readonly<{ committedSequence?: number; beginApplied?: boolean;
        followRoutes?: SessionFollowTerminalAckFactsV1 }>>();
    /** Rows with an in-process commit observer: their delivery asks Home for the terminal follow facts. */
    const followFactsMutationIds = new Set<string>();
    const awaitedDeliveryListeners = new Map<string, Set<(error?: Error) => void>>();

    function releaseAwaitedDelivery(mutationId: string): void {
        const waiterCount = awaitedDeliveryMutationCounts.get(mutationId) ?? 0;
        if (waiterCount <= 1) {
            awaitedDeliveryMutationCounts.delete(mutationId);
            acknowledgedAwaitedDeliveryMutations.delete(mutationId);
        } else {
            awaitedDeliveryMutationCounts.set(mutationId, waiterCount - 1);
        }
    }

    function notifyAwaitedDelivery(mutationId: string, error?: Error): void {
        for (const listener of [...(awaitedDeliveryListeners.get(mutationId) ?? [])]) listener(error);
    }

    function waitForAcknowledgedDelivery(mutationId: string, admission: CommittedTranscriptAdmission): Promise<void> {
        const promise = new Promise<void>((resolve, reject) => {
            let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
            const listeners = awaitedDeliveryListeners.get(mutationId) ?? new Set<(error?: Error) => void>();
            const detach = (): void => {
                if (deadlineTimer) clearTimeout(deadlineTimer);
                admission.signal.removeEventListener('abort', onAbort);
                listeners.delete(check);
                if (listeners.size === 0) awaitedDeliveryListeners.delete(mutationId);
            };
            const check = (error?: Error): void => {
                try {
                    assertCommittedTranscriptAdmission(admission);
                    if (closed) throw new CommittedTranscriptAdmissionExpiredError();
                    if (error) throw error;
                    if (!acknowledgedAwaitedDeliveryMutations.has(mutationId)) return;
                    detach();
                    resolve();
                } catch (failure) {
                    detach();
                    reject(failure);
                }
            };
            const onAbort = (): void => check();
            listeners.add(check);
            awaitedDeliveryListeners.set(mutationId, listeners);
            admission.signal.addEventListener('abort', onAbort, { once: true });
            if (admission.deadlineAtMs !== undefined) {
                deadlineTimer = setTimeout(check, Math.max(0, admission.deadlineAtMs - Date.now()));
                deadlineTimer.unref?.();
            }
            check();
        });
        void promise.catch(() => undefined);
        return promise;
    }

    const DEAD_LETTER_RECOVERY_BATCH_LIMIT = 100;
    let deadLetterRecoveryTail: Promise<void> = Promise.resolve();
    // Single-writer custody: each (activeServerDir, custody, sessionId) dead-letter journal is
    // owned by one live outbox instance in one process. Recovery runs once in `ready`, and only
    // re-scans disk when paginated (>=100), after a transient recovery failure, when a recoverable
    // entry is appended, or on reconnect / delivery activation.
    let deadLetterRecoveryPending = true;
    let sessionSyncPendingInputServerContractResult: SessionClientConnectionContractResult | null = null;
    const reportedPersistentlyBlockingMutationIds = new Set<string>();
    let runtimeActivityTail: RuntimeActivitySnapshotTail = {
        sequence: 0,
        custody: null,
        settlement: null,
    };
    const runtimeActivityTailWaiters = new Set<() => void>();

    function reportPersistentlyBlockingMutation(
        mutation: QueuedSessionClientDurableMutation,
        blockedMutations: readonly OutboxMutation[],
    ): void {
        // A mutation that can be dead-lettered eventually clears the queue head on its own.
        // Every durable_required mutation is retried forever with head-of-line custody, so it is
        // the persistent blocker this diagnostic exists to surface - including daemon-authored
        // registered session-state fields such as `runtime.usageLimitRecovery`.
        if (shouldDeadLetterSessionClientDurableMutation(mutation)) return;
        if (blockedMutations.length === 0) return;
        if (mutation.attempts < resolveSessionClientDurableMutationMaxAttempts(env)) return;
        if (reportedPersistentlyBlockingMutationIds.has(mutation.mutationId)) return;
        reportedPersistentlyBlockingMutationIds.add(mutation.mutationId);

        const blockedMutationKinds: Record<string, number> = {};
        for (const blocked of blockedMutations) {
            blockedMutationKinds[blocked.kind] = (blockedMutationKinds[blocked.kind] ?? 0) + 1;
        }
        const turn = mutation.kind === 'session_turn_mutation' ? mutation.payload : null;
        logger.infoFile(
            '[API] Authoritative session mutation remains queued and is blocking later mutations',
            {
                sessionId: mutation.payload.sessionId,
                mutationId: mutation.mutationId,
                mutationKind: mutation.kind,
                attempts: mutation.attempts,
                ageMs: Math.max(0, Date.now() - mutation.createdAt),
                ...(mutation.firstFailedAt === undefined
                    ? {}
                    : { firstFailedAt: mutation.firstFailedAt }),
                ...(mutation.lastAttempt === undefined
                    ? {}
                    : {
                        lastAttemptReason: mutation.lastAttempt.reason,
                        lastAttemptedAt: mutation.lastAttempt.attemptedAt,
                    }),
                ...(turn ? {
                    action: turn.action,
                    ...('turnId' in turn && turn.turnId ? { turnId: turn.turnId } : {}),
                    observedAt: turn.observedAt,
                } : {}),
                blockedMutationCount: blockedMutations.length,
                blockedMutationKinds,
                serverContractMode: sessionSyncPendingInputServerContractResult?.mode ?? 'unknown',
                runtimeActivityServerContract:
                    sessionSyncPendingInputServerContractResult?.runtimeActivity ?? 'unknown',
                pendingInputServerContract:
                    sessionSyncPendingInputServerContractResult?.pendingInput ?? 'unknown',
            },
        );
    }

    function publishRuntimeActivityTail(next: Omit<RuntimeActivitySnapshotTail, 'sequence'>): void {
        runtimeActivityTail = {
            sequence: Math.min(Number.MAX_SAFE_INTEGER, runtimeActivityTail.sequence + 1),
            ...next,
        };
        for (const resolve of runtimeActivityTailWaiters) resolve();
        runtimeActivityTailWaiters.clear();
    }

    function readQueuedRuntimeActivityCustody(): RuntimeActivitySnapshotTail['custody'] {
        const activity = mutations.find(isRuntimeActivityMutation);
        return activity ? readRuntimeActivityCustody(activity) : null;
    }

    function publishQueuedRuntimeActivityCustodyIfChanged(): void {
        const custody = readQueuedRuntimeActivityCustody();
        if (custody === null) return;
        const current = runtimeActivityTail.custody;
        if (
            current?.identity.mutationKey === custody.identity.mutationKey
            && current.identity.admissionOrder === custody.identity.admissionOrder
            && current.value.state === custody.value.state
            && current.value.activeCount === custody.value.activeCount
            && sessionRuntimeScheduledWakesEqual(current.value.scheduledWake, custody.value.scheduledWake)
        ) return;
        // Saying the settled value again (after every reconnect) leaves it settled meanwhile.
        const settled = runtimeActivityTail.settlement;
        const repeatsSettled = settled !== null
            && settled.desiredValue.state === custody.value.state
            && settled.desiredValue.activeCount === custody.value.activeCount
            && sessionRuntimeScheduledWakesEqual(settled.desiredValue.scheduledWake, custody.value.scheduledWake);
        publishRuntimeActivityTail({ custody, settlement: repeatsSettled ? settled : null });
    }

    function allocateRegisteredFieldAdmissionOrder(): number {
        const admissionOrder = nextRegisteredFieldAdmissionOrder;
        if (admissionOrder === null) {
            throw new RangeError('Registered session-state field admission order exhausted');
        }
        nextRegisteredFieldAdmissionOrder = admissionOrder >= Number.MAX_SAFE_INTEGER
            ? null
            : admissionOrder + 1;
        return admissionOrder;
    }

    function assignRegisteredFieldAdmissionOrder(
        mutation: QueuedSessionClientDurableMutation,
    ): QueuedSessionClientDurableMutation {
        if (mutation.kind !== 'registered_session_state_field') return mutation;
        const existing = readRegisteredFieldAdmissionOrder(mutation);
        if (existing !== null) return mutation;
        return {
            ...mutation,
            admissionOrder: allocateRegisteredFieldAdmissionOrder(),
        };
    }

    function isRegisteredFieldMutationForField(
        mutation: OutboxMutation,
        fieldId: string,
    ): boolean {
        return mutation.kind === 'registered_session_state_field'
            && mutation.payload.fieldId === fieldId;
    }


    async function recoverDeadLetteredAuthoritativeMutations(): Promise<void> {
        if (!deadLetterRecoveryPending) return;
        const recover = async (): Promise<void> => {
            if (!deadLetterRecoveryPending) return;
            const recoveredRows = await recoverAuthoritativeSessionClientDurableMutationDeadLetters(
                params.sessionId,
                DEAD_LETTER_RECOVERY_BATCH_LIMIT,
                params.persistenceContext,
            );
            if (recoveredRows.length === 0) {
                deadLetterRecoveryPending = false;
                return;
            }
            const admittedRecovered = recoveredRows
                .map(normalizeQueuedRuntimeActivityIdentity)
                .map(assignRegisteredFieldAdmissionOrder);
            const previousPersist = persistInFlight;
            const nextPersist = previousPersist
                .catch(() => undefined)
                .then(async () => {
                    const queuedMerge = mergeQueuedSessionClientDurableMutationsWithOwnership(mutations, admittedRecovered);
                    const committedMerge = mergeQueuedSessionClientDurableMutationsWithOwnership(
                        inFlightMutations,
                        queuedMerge.mutations,
                    );
                    const committed = committedMerge.mutations;
                    await saveDurableOutboxState(committed);
                    applyRegisteredFieldOwnershipReplacements(queuedMerge.replacements);
                    applyRegisteredFieldOwnershipReplacements(committedMerge.replacements);
                    const committedQueued = queuedMerge.mutations.filter((candidate) => committed.includes(candidate));
                    mutations = mergeLiveQueuedMutations(mutations, committedQueued);
                    publishQueuedRuntimeActivityCustodyIfChanged();
                    loadedMutationsNeedPersist = false;
                });
            persistInFlight = nextPersist;
            await nextPersist;
            await markAuthoritativeSessionClientDurableMutationDeadLettersRecovered(
                params.sessionId,
                recoveredRows.map((mutation) => mutation.mutationId),
                params.persistenceContext,
            );
            deadLetterRecoveryPending = recoveredRows.length >= DEAD_LETTER_RECOVERY_BATCH_LIMIT;
            logger.debug('[API] Re-queued authoritative durable session mutations from dead letters', {
                sessionId: params.sessionId,
                recoveredCount: recoveredRows.length,
            });
        };
        const recovery = deadLetterRecoveryTail.then(recover, recover);
        deadLetterRecoveryTail = recovery.catch(() => undefined);
        await recovery;
    }

    const ready = (async () => {
        let historyMigrationRequired = false;
        const loadedRaw = await loadSessionClientDurableMutationOutbox(
            params.sessionId,
            params.persistenceContext,
            () => { historyMigrationRequired = true; },
        );
        const deadLetters = await loadSessionClientDurableMutationDeadLetters(params.sessionId, params.persistenceContext);
        const recoveredRaw = await recoverAuthoritativeSessionClientDurableMutationDeadLetters(
            params.sessionId,
            DEAD_LETTER_RECOVERY_BATCH_LIMIT,
            params.persistenceContext,
        );
        const terminalDeadLetterIdentities = new Set(
            deadLetters
                .filter((entry) => !isRecoverableSessionClientDurableMutationDeadLetter(entry))
                .map(resolveSessionClientDurableMutationDeadLetterIdentity)
                .filter((identity): identity is string => identity !== null),
        );
        const loaded = loadedRaw
            .map(normalizeQueuedRuntimeActivityIdentity)
            .filter((mutation) => !terminalDeadLetterIdentities.has(
                resolveSessionClientDurableMutationDeadLetterIdentity({
                    sessionId: params.sessionId,
                    kind: mutation.kind,
                    mutationId: mutation.mutationId,
                }) ?? '',
            ));
        const recovered = recoveredRaw.map(normalizeQueuedRuntimeActivityIdentity);
        const restored = historyMigrationRequired ? mergeQueuedSessionClientDurableMutations([], loaded) : loaded;
        const hydrated = mergeQueuedSessionClientDurableMutations(restored, recovered);
        const highestPersistedAdmissionOrder = hydrated.reduce((highest, mutation) => (
            Math.max(highest, readRegisteredFieldAdmissionOrder(mutation) ?? 0)
        ), 0);
        nextRegisteredFieldAdmissionOrder = highestPersistedAdmissionOrder >= Number.MAX_SAFE_INTEGER
            ? null
            : highestPersistedAdmissionOrder + 1;
        mutations = hydrated.map(assignRegisteredFieldAdmissionOrder);
        const assignedHydratedAdmissionOrder = mutations.some((mutation, index) => mutation !== hydrated[index]);
        let initialSnapshotChangedQueue = false;
        for (const initialMutation of params.initialRegisteredSessionStateFieldMutations ?? []) {
            if (initialMutation.sessionId !== params.sessionId) {
                throw new Error('Initial registered session-state field mutation belongs to a different session');
            }
            const withoutPersistedField = mutations.filter((queued) => (
                !isRegisteredFieldMutationForField(queued, initialMutation.fieldId)
            ));
            mutations = mergeQueuedSessionClientDurableMutations(
                withoutPersistedField.filter(isDurableMutation),
                [assignRegisteredFieldAdmissionOrder(createQueuedRegisteredSessionStateFieldMutation(initialMutation))],
            );
            initialSnapshotChangedQueue = true;
        }
        loadedMutationsNeedPersist = historyMigrationRequired || recovered.length > 0
            || mutations.length !== loadedRaw.length
            || loaded.some((mutation, index) => mutation !== loadedRaw[index])
            || assignedHydratedAdmissionOrder
            || initialSnapshotChangedQueue;
        if (loadedMutationsNeedPersist) {
            await persist();
            loadedMutationsNeedPersist = false;
        }
        if (recovered.length > 0) {
            await markAuthoritativeSessionClientDurableMutationDeadLettersRecovered(
                params.sessionId,
                recovered.map((mutation) => mutation.mutationId),
                params.persistenceContext,
            );
            logger.debug('[API] Re-queued authoritative durable session mutations from dead letters', {
                sessionId: params.sessionId,
                recoveredCount: recovered.length,
            });
        }
        deadLetterRecoveryPending = recoveredRaw.length >= DEAD_LETTER_RECOVERY_BATCH_LIMIT;
        durableFailedMutationReasons = createDurableFailedMutationReasons(
            deadLetters,
            new Set(recovered.map((mutation) => mutation.mutationId)),
        );
        const hydratedRuntimeActivityCustody = readQueuedRuntimeActivityCustody();
        if (hydratedRuntimeActivityCustody !== null) {
            runtimeActivityTail = {
                sequence: 1,
                custody: hydratedRuntimeActivityCustody,
                settlement: null,
            };
        }
        return undefined;
    })()
        .then(() => {
            pruneDurableFailedMutationReasonsForQueuedDependents('startup');
        })
        .catch((error) => {
            logger.infoFile('[API] Failed to load durable session mutation outbox', {
                sessionId: params.sessionId,
                error: serializeAxiosErrorForLog(error),
            });
            throw error;
        });

    function createDurableFailedMutationReasons(
        deadLetters: readonly SessionClientDurableMutationDeadLetterEntry[],
        recoveredMutationIds: ReadonlySet<string> = new Set(),
    ): Map<string, string> {
        const reasons = new Map<string, string>();
        for (const deadLetter of deadLetters) {
            if (!deadLetter.mutationId) continue;
            if (typeof deadLetter.recoveryAttemptedAt === 'number') continue;
            if (recoveredMutationIds.has(deadLetter.mutationId)) continue;
            reasons.set(deadLetter.mutationId, deadLetter.reason);
        }
        return reasons;
    }

    function pruneDurableFailedMutationReasonsForQueuedDependents(reason: string): void {
        const result = pruneDurableFailedMutationReasons({
            reasons: durableFailedMutationReasons,
            queued: mergeQueuedSessionClientDurableMutationsWithOwnership(inFlightMutations, mutations)
                .mutations.filter(isDurableMutation),
            maxRetainedPrerequisites: resolveSessionClientDurableMutationReferencedPrerequisiteMaxEntries(env),
        });
        durableFailedMutationReasons = result.reasons;
        if (result.prunedFailedReasonCount === 0 && result.failedReasonOverflowCount === 0) return;
        logger.debug('[API] Durable session mutation failed-prerequisite reason retention pruned', {
            sessionId: params.sessionId,
            reason,
            retainedFailedReasonCount: result.retainedFailedReasonCount,
            prunedFailedReasonCount: result.prunedFailedReasonCount,
            failedReasonOverflowCount: result.failedReasonOverflowCount,
        });
    }

    /** The sole durable-state writer for this outbox; sealed by `close()`. */
    async function saveDurableOutboxState(
        committed: readonly OutboxMutation[],
    ): Promise<void> {
        if (durableWritesSealed) return;
        await saveSessionClientDurableMutationOutbox(
            params.sessionId,
            committed.filter(isDurableMutation),
            params.persistenceContext,
        );
    }

    async function persist(): Promise<void> {
        const previousPersist = persistInFlight;
        const nextPersist = previousPersist
            .catch(() => undefined)
            .then(async () => {
                await saveDurableOutboxState(
                    mergeQueuedSessionClientDurableMutationsWithOwnership(
                        inFlightMutations,
                        mutations,
                    ).mutations,
                );
            });
        persistInFlight = nextPersist;
        await nextPersist;
    }

    function settleRegisteredFieldGroup(
        group: RegisteredFieldSettlementGroup,
        status: RegisteredFieldSettlementStatus,
    ): void {
        if (group.completed) return;
        group.completed = true;
        group.settled = status;
        for (const waiter of group.waiters) waiter.resolve(status);
        group.waiters.clear();
        for (const [mutationId, candidate] of registeredFieldSettlements) {
            if (candidate === group) registeredFieldSettlements.delete(mutationId);
        }
    }

    function rejectRegisteredFieldGroup(
        group: RegisteredFieldSettlementGroup,
        error: unknown,
    ): void {
        if (group.completed) return;
        group.completed = true;
        group.error = error;
        for (const waiter of group.waiters) waiter.reject(error);
        group.waiters.clear();
        for (const [mutationId, candidate] of registeredFieldSettlements) {
            if (candidate === group) registeredFieldSettlements.delete(mutationId);
        }
    }

    function transferRegisteredFieldSettlementGroup(params: Readonly<{
        supersededMutationId: string;
        survivingMutationId: string;
    }>): void {
        if (params.supersededMutationId === params.survivingMutationId) return;
        const superseded = registeredFieldSettlements.get(params.supersededMutationId);
        const surviving = registeredFieldSettlements.get(params.survivingMutationId);
        if (!superseded && !surviving) return;
        const target = surviving ?? superseded;
        if (!target) return;
        if (superseded && surviving && superseded !== surviving) {
            for (const waiter of superseded.waiters) surviving.waiters.add(waiter);
            if (superseded.settled) settleRegisteredFieldGroup(surviving, superseded.settled);
        }
        target.activeMutationId = params.survivingMutationId;
        for (const [mutationId, candidate] of registeredFieldSettlements) {
            if (candidate === superseded || candidate === surviving) {
                registeredFieldSettlements.set(mutationId, target);
            }
        }
        registeredFieldSettlements.set(params.supersededMutationId, target);
        registeredFieldSettlements.set(params.survivingMutationId, target);
    }

    function applyRegisteredFieldOwnershipReplacements(
        replacements: readonly QueuedMutationOwnershipReplacement[],
    ): void {
        for (const replacement of replacements) {
            transferRegisteredFieldSettlementGroup(replacement);
        }
    }

    function mergeLiveQueuedMutations(
        earlier: readonly OutboxMutation[],
        later: readonly OutboxMutation[],
    ): OutboxMutation[] {
        const result = mergeQueuedSessionClientDurableMutationsWithOwnership(earlier, later);
        applyRegisteredFieldOwnershipReplacements(result.replacements);
        return result.mutations;
    }

    function registerRegisteredFieldWaiter(
        mutationId: string,
        signal?: AbortSignal,
    ): Readonly<{
        group: RegisteredFieldSettlementGroup;
        promise: Promise<RegisteredFieldSettlementStatus | 'cancelled'>;
        rejectAdmission(error: unknown): void;
    }> {
        const group = registeredFieldSettlements.get(mutationId) ?? {
            activeMutationId: mutationId,
            activeAdmissionOrder: null,
            completed: false,
            error: null,
            settled: null,
            waiters: new Set<RegisteredFieldWaiter>(),
        };
        registeredFieldSettlements.set(mutationId, group);
        let admissionWaiter: RegisteredFieldWaiter | null = null;
        const promise = new Promise<RegisteredFieldSettlementStatus | 'cancelled'>((resolve, reject) => {
            if (group.completed) {
                if (group.settled) resolve(group.settled);
                else reject(group.error);
                return;
            }
            if (signal?.aborted) {
                resolve('cancelled');
                return;
            }
            let waiter: RegisteredFieldWaiter;
            const detach = (): void => {
                group.waiters.delete(waiter);
                signal?.removeEventListener('abort', onAbort);
            };
            const onAbort = (): void => {
                detach();
                resolve('cancelled');
            };
            waiter = {
                resolve: (status) => {
                    detach();
                    resolve(status);
                },
                reject: (error) => {
                    detach();
                    reject(error);
                },
            };
            group.waiters.add(waiter);
            admissionWaiter = waiter;
            signal?.addEventListener('abort', onAbort, { once: true });
        });
        void promise.catch(() => undefined);
        return {
            group,
            promise,
            rejectAdmission(error) {
                admissionWaiter?.reject(error);
                if (
                    group.activeAdmissionOrder === null
                    && group.waiters.size === 0
                    && registeredFieldSettlements.get(mutationId) === group
                ) {
                    registeredFieldSettlements.delete(mutationId);
                }
            },
        };
    }

    function clearRetryTimer(): void {
        if (!retryTimer) return;
        clearTimeout(retryTimer);
        retryTimer = null;
    }

    function isRecoveredHistory(mutation: OutboxMutation): boolean {
        return mutation.kind === 'transcript_message_append'
            && mutation.payload.provenance?.source === 'history';
    }

    function readTranscriptParkingReason(mutation: OutboxMutation): TranscriptMessageMutationParkingReason | null {
        return mutation.kind === 'transcript_message_append'
            ? readTranscriptMessageMutationParkingReason(mutation.payload, sessionSyncPendingInputServerContractResult)
            : null;
    }

    const loggedTranscriptParkingReasons = new Set<TranscriptMessageMutationParkingReason>();
    function reportParkedTranscript(reason: TranscriptMessageMutationParkingReason): void {
        if (loggedTranscriptParkingReasons.has(reason)) return;
        loggedTranscriptParkingReasons.add(reason);
        logger.infoFile('[API] Transcript mutation is queued until the relay supports its observation format', {
            sessionId: params.sessionId,
            reason,
        });
    }

    type IndependentHistoryCheck = (mutation: QueuedSessionClientDurableMutation) => boolean;

    function createIndependentHistoryCheck(batch: readonly OutboxMutation[]): IndependentHistoryCheck {
        let prerequisiteIds: Set<string> | undefined;
        return mutation => {
            if (!isRecoveredHistory(mutation) || readSessionClientDurableMutationDependencies(mutation).length > 0) return false;
            if (!prerequisiteIds) {
                prerequisiteIds = new Set();
                for (const candidate of batch) {
                    if (!isDurableMutation(candidate)) continue;
                    for (const dependency of readSessionClientDurableMutationDependencies(candidate)) {
                        prerequisiteIds.add(dependency.mutationId);
                    }
                }
            }
            return !prerequisiteIds.has(mutation.mutationId);
        };
    }

    function holdsOrderedLane(mutation: QueuedSessionClientDurableMutation, isIndependentHistory: IndependentHistoryCheck): boolean {
        return !isRuntimeActivityMutation(mutation)
            && !isIndependentHistory(mutation)
            && (!mutation.paused || isTranscriptDeliveryMutation(mutation));
    }

    function resolveNextRetryAt(now: number): number | null {
        const isIndependentHistory = createIndependentHistoryCheck(mutations);
        let nextRetryAt = Number.POSITIVE_INFINITY;
        let hasOrderedHead = false;
        let requiredTurnBegin: string | undefined;
        for (const mutation of mutations) {
            if (readTranscriptParkingReason(mutation) || (historicalAttempt && isRecoveredHistory(mutation))) continue;
            if (isSessionTurnMutationParkedForReleasedServer(
                mutation,
                sessionSyncPendingInputServerContractResult?.mode
                    ?? params.getSessionTurnServerContractMode?.()
                    ?? null,
            )) continue;
            const nextAttemptAt = mutation.nextAttemptAt || now;
            if (isRuntimeActivityMutation(mutation)) {
                if (params.runtimeActivitySupportControlled
                    && !supportsRuntimeActivityV2(sessionSyncPendingInputServerContractResult)) continue;
            } else {
                if (hasOrderedHead && !isRequiredTurnBegin(mutation, requiredTurnBegin)) continue;
                requiredTurnBegin = undefined;
                if (!isDurableMutation(mutation)) {
                    if (mutation.payload.signal.aborted) continue;
                    hasOrderedHead = true;
                    const prerequisite = mutation.payload.readPrerequisite();
                    if (prerequisite !== null) {
                        if (prerequisite !== 'connection') requiredTurnBegin = prerequisite.turnId;
                        continue;
                    }
                } else {
                    hasOrderedHead = holdsOrderedLane(mutation, isIndependentHistory);
                }
            }
            nextRetryAt = Math.min(nextRetryAt, nextAttemptAt);
        }
        return Number.isFinite(nextRetryAt) ? nextRetryAt : null;
    }

    function scheduleRetry(): void {
        if (closed || retryTimer || mutations.length === 0) return;
        const now = Date.now();
        const nextAttemptAt = resolveNextRetryAt(now) ?? now;
        const delayMs = Math.max(0, nextAttemptAt - now);
        retryTimer = setTimeout(() => {
            retryTimer = null;
            if (params.isShuttingDown?.() === true) return;
            void flush('timer').catch((error) => {
                logger.infoFile('[API] Durable session mutation retry flush failed', {
                    sessionId: params.sessionId,
                    error: serializeAxiosErrorForLog(error),
                });
            });
        }, delayMs);
        retryTimer.unref?.();
    }

    type TranscriptAppendMutation = Extract<QueuedSessionClientDurableMutation, { kind: 'transcript_message_append' }>;
    type TranscriptAttemptOutcome = Readonly<{
        attemptedAt: number;
        outcome: DurableMutationDeliveryOutcome;
    }>;
    type DeliveryAttempt = TranscriptAttemptOutcome & Readonly<{
        later?: ReadonlyMap<string, DurableMutationDeliveryOutcome>;
    }>;
    type HistoricalDeliveryResult = Readonly<{ kind: 'outcome'; attempt: DeliveryAttempt }>
        | Readonly<{ kind: 'error'; error: unknown }>;
    // One retained send from this journal can wait for an ACK separately from the live flush.
    // The append rows remain in the journal until its normal settlement pass handles the result.
    type HistoricalDeliveryAttempt = {
        rows: readonly TranscriptAppendMutation[];
        result?: HistoricalDeliveryResult;
    };
    let historicalAttempt: HistoricalDeliveryAttempt | undefined;

    // The append is a live-delivery hint that roughly doubles the frame: send it on the first
    // attempt only, so a retry (a socket refusal of an oversized frame included) is the
    // plain full-body write that worked before appends existed.
    function readTranscriptAttemptPayload(mutation: TranscriptAppendMutation) {
        const { append: _append, ...withoutAppend } = mutation.payload as TranscriptMessageAppendMutationV1;
        const payload = mutation.attempts === 0 ? mutation.payload : withoutAppend;
        return followFactsMutationIds.has(mutation.mutationId) ? { ...payload, followFacts: true as const } : payload;
    }

    async function publishCommittedTranscriptBatch(
        mutations: readonly PersistedTranscriptMessageAppendMutationV1[],
        results: readonly TranscriptMessageMutationDeliveryResult[],
    ): Promise<void> {
        const observer = params.onTranscriptMessageBatchCommitted;
        if (!observer) return;
        const rows = results.flatMap((result, index) => {
            const ack = result.delivered ? result.ack : undefined;
            return ack?.didWrite === true && !ack.didUpdate && ack.createdAt !== undefined
                ? [{ mutation: mutations[index]!, seq: ack.seq, createdAt: ack.createdAt }] : [];
        });
        if (!rows.length) return;
        try {
            await observer(rows);
        } catch {
            // Local Memory is optional derived work. Never log the payload or delay Home custody.
            logger.debug('[API] Local Memory committed transcript handoff unavailable', { sessionId: params.sessionId });
        }
    }

    function interpretTranscriptMessageDelivery(
        mutation: TranscriptAppendMutation,
        result: TranscriptMessageMutationDeliveryResult,
    ): DurableMutationDeliveryOutcome {
        if (!result.delivered && result.reason === 'transcript_message_parked') {
            return { delivered: false, transcriptParkingReason: result.parkingReason };
        }
        if (!result.delivered && result.reason === 'transcript_message_transport_unavailable') {
            return { delivered: false, unsupportedCapability: true };
        }
        if (!result.delivered && (
            result.reason === 'transcript_message_provenance_missing_or_invalid'
            || result.reason === 'transcript_message_invalid_observation'
        )) {
            return { delivered: false, terminalFailureReason: result.reason };
        }
        if (result.delivered && result.ack && params.onTranscriptMessageCommitted) {
            // The acknowledged original, not an enqueue attempt, owns this
            // notification. Observer failure cannot undo transcript custody
            // or cause a successfully delivered append to be retried.
            try {
                void Promise.resolve(params.onTranscriptMessageCommitted(mutation.payload, result.ack.seq))
                    .catch(error => logger.debug('[API] Committed transcript observer unavailable', {
                        sessionId: params.sessionId, localId: mutation.payload.localId,
                        error: serializeAxiosErrorForLog(error),
                    }));
            } catch (error) {
                logger.debug('[API] Committed transcript observer unavailable', {
                    sessionId: params.sessionId, localId: mutation.payload.localId,
                    error: serializeAxiosErrorForLog(error),
                });
            }
        }
        return {
            delivered: result.delivered,
            ...(result.delivered && result.ack ? { committedSequence: result.ack.seq } : {}),
            ...(result.delivered && result.ack?.followRoutes ? { followRoutes: result.ack.followRoutes } : {}),
        };
    }

    /**
     * Sends a contiguous run of ready transcript rows in one ordered frame. Home observes them in
     * order and stops at its first refusal; outcomes for the observed members after the first are
     * returned for the flush loop to settle in order, and unobserved members stay unattempted.
     */
    async function deliverTranscriptMessageRun(
        members: readonly TranscriptAppendMutation[],
    ): Promise<Readonly<{ first: DurableMutationDeliveryOutcome; later: ReadonlyMap<string, DurableMutationDeliveryOutcome> }> | null> {
        if (members.length < 2) return null;
        if (params.hasTranscriptMessageMutationDelivery
            ? params.hasTranscriptMessageMutationDelivery()
            : params.deliverTranscriptMessageMutation !== undefined) return null;
        const delivered = await runWithServerHttpBaseUrl(serverUrl, async () => deliverTranscriptMessageMutationBatch({
            signal: params.signal,
            socket: params.getSocket(),
            connectionContract: sessionSyncPendingInputServerContractResult,
            mutations: members.map(readTranscriptAttemptPayload),
            onSend: (count) => {
                for (const member of members.slice(0, count)) params.onTranscriptMessageDeliveryAttempt?.(member.payload);
            },
        }));
        if (!delivered) return null;
        void publishCommittedTranscriptBatch(members.map(member => member.payload), delivered.results);
        const later = new Map<string, DurableMutationDeliveryOutcome>();
        delivered.results.forEach((result, index) => {
            if (index > 0) later.set(members[index]!.mutationId, interpretTranscriptMessageDelivery(members[index]!, result));
        });
        return { first: interpretTranscriptMessageDelivery(members[0]!, delivered.results[0]!), later };
    }

    async function deliver(mutation: QueuedSessionClientDurableMutation): Promise<DurableMutationDeliveryOutcome> {
        if (mutation.kind === 'daemon_session_stop_hold') {
            return { delivered: await runWithServerHttpBaseUrl(serverUrl, async () =>
                await params.deliverStopHold?.(mutation.payload) ?? false) };
        }

        if (mutation.kind === 'agent_state_request_settlement') {
            if (!params.deliverAgentStateRequestSettlement) throw new Error('Request settlement delivery owner is unavailable');
            return await params.deliverAgentStateRequestSettlement(mutation.payload);
        }

        if (mutation.kind === 'session_turn_mutation') {
            const result = await runWithServerHttpBaseUrl(serverUrl, async () => deliverSessionTurnMutation({
                signal: params.signal,
                token: await params.resolveToken?.() ?? params.token,
                socket: params.getSocket(),
                mutation: mutation.payload,
            }));
            if (!result.delivered && result.reason === 'unsupported_capability' && 'diagnostic' in result) {
                logUnsupportedSessionTurnMutationDiagnostic(result.diagnostic);
                return { delivered: false, unsupportedCapability: true };
            }
            if (!result.delivered && result.reason === 'ignored_lossy') {
                return { delivered: false, ignoredLossy: true };
            }
            if (!result.delivered && result.reason === 'session_turn_mutation_rejected') {
                return { delivered: false, terminalFailureReason: 'session_turn_mutation_rejected',
                    ...('diagnostic' in result && result.diagnostic ? { terminalFailureDiagnostic: result.diagnostic } : {}) };
            }
            if (!result.delivered && result.reason === 'exact_session_turn_mutation_not_delivered'
                && 'diagnostic' in result && 'classification' in result.diagnostic
                && result.diagnostic.classification === 'semantic_non_positive') {
                // Home has committed this exact mutation's final decision and
                // replays it by mutation id. Retrying cannot change that refusal;
                // retain its evidence as a rejection, never a positive delivery.
                return {
                    delivered: false,
                    terminalFailureReason: 'session_turn_mutation_rejected',
                    terminalFailureDiagnostic: result.diagnostic,
                };
            }
            return { delivered: result.delivered, ...(result.delivered && result.beginApplied !== undefined ? { beginApplied: result.beginApplied } : {}) };
        }
        if (mutation.kind === 'transcript_message_append') {
            params.onTranscriptMessageDeliveryAttempt?.(mutation.payload);
            const overriddenDelivery = await params.deliverTranscriptMessageMutation?.(
                mutation.payload as TranscriptMessageAppendMutationV1,
            );
            if (overriddenDelivery !== undefined) {
                return { delivered: overriddenDelivery };
            }
            const result = await runWithServerHttpBaseUrl(serverUrl, async () => deliverTranscriptMessageMutation({
                signal: params.signal,
                token: await params.resolveToken?.() ?? params.token,
                socket: params.getSocket(),
                connectionContract: sessionSyncPendingInputServerContractResult,
                mutation: readTranscriptAttemptPayload(mutation),
            }));
            void publishCommittedTranscriptBatch([mutation.payload], [result]);
            return interpretTranscriptMessageDelivery(mutation, result);
        }
        if (mutation.kind === 'voice_agent_transcript_turn') {
            params.onTranscriptMessageDeliveryAttempt?.(mutation.payload.user);
            const user = await runWithServerHttpBaseUrl(serverUrl, async () => deliverTranscriptMessageMutation({
                signal: params.signal,
                token: params.token,
                socket: params.getSocket(),
                connectionContract: sessionSyncPendingInputServerContractResult,
                mutation: mutation.payload.user,
            }));
            void publishCommittedTranscriptBatch([mutation.payload.user], [user]);
            if (!user.delivered) {
                return user.reason === 'transcript_message_transport_unavailable'
                    ? { delivered: false, unsupportedCapability: true }
                    : user.reason === 'transcript_message_provenance_missing_or_invalid'
                        || user.reason === 'transcript_message_invalid_observation'
                        ? { delivered: false, terminalFailureReason: user.reason }
                        : { delivered: false };
            }
            params.onTranscriptMessageDeliveryAttempt?.(mutation.payload.assistant);
            const assistant = await runWithServerHttpBaseUrl(serverUrl, async () => deliverTranscriptMessageMutation({
                signal: params.signal,
                token: params.token,
                socket: params.getSocket(),
                connectionContract: sessionSyncPendingInputServerContractResult,
                mutation: mutation.payload.assistant,
            }));
            void publishCommittedTranscriptBatch([mutation.payload.assistant], [assistant]);
            if (!assistant.delivered && assistant.reason === 'transcript_message_transport_unavailable') {
                return { delivered: false, unsupportedCapability: true };
            }
            if (!assistant.delivered && (
                assistant.reason === 'transcript_message_provenance_missing_or_invalid'
                || assistant.reason === 'transcript_message_invalid_observation'
            )) {
                return { delivered: false, terminalFailureReason: assistant.reason };
            }
            return { delivered: assistant.delivered };
        }
        if (mutation.kind === 'registered_session_state_field') {
            if (!params.deliverRegisteredSessionStateFieldMutation) {
                return { delivered: false, unsupportedCapability: true };
            }
            const result = await params.deliverRegisteredSessionStateFieldMutation(mutation.payload);
            if (typeof result === 'boolean') {
                return mutation.payload.fieldId === 'runtime.activity'
                    ? { delivered: false }
                    : { delivered: result };
            }
            if ('unsupportedCapability' in result && result.unsupportedCapability) {
                return { delivered: false, unsupportedCapability: true };
            }
            if (result.delivered) {
                const runtimeActivitySettlement = mutation.payload.fieldId === 'runtime.activity'
                    ? readRuntimeActivitySettlement(mutation, result.settlement)
                    : undefined;
                if (mutation.payload.fieldId === 'runtime.activity' && !runtimeActivitySettlement) {
                    return { delivered: false };
                }
                const settlementGroup = registeredFieldSettlements.get(mutation.mutationId);
                const admissionOrder = readRegisteredFieldAdmissionOrder(mutation);
                if (
                    admissionOrder !== null
                    && settlementGroup?.activeMutationId === mutation.mutationId
                    && settlementGroup.activeAdmissionOrder === admissionOrder
                ) {
                    return {
                        delivered: true,
                        ...(runtimeActivitySettlement ? { runtimeActivitySettlement } : {}),
                        registeredFieldSettlement: {
                            mutationId: mutation.mutationId,
                            admissionOrder,
                            group: settlementGroup,
                            status: result.settlement,
                        },
                    };
                }
                return {
                    delivered: true,
                    ...(runtimeActivitySettlement ? { runtimeActivitySettlement } : {}),
                };
            }
            return { delivered: result.delivered };
        }
        return {
            delivered: await runWithServerHttpBaseUrl(serverUrl, async () => deliverSessionEndMutation({
                token: params.token,
                socket: params.getSocket(),
                mutation: mutation.payload,
                ...(params.sessionDetailProof ? { sessionDetailProof: params.sessionDetailProof } : {}),
            })),
        };
    }

    function isDrained(): boolean {
        return !closed && completedFlush && flushInFlight === null
            && mutations.length === 0 && inFlightMutations.length === 0
            && !loadedMutationsNeedPersist && !mutationsNeedPersistBeforeDelivery;
    }

    async function flush(
        reason: 'connect' | 'timer' | 'flush' | 'startup' | 'enqueue' | 'connection_contract',
        opts?: Readonly<{ rearmDeadLetterRecovery?: boolean }>,
    ): Promise<void> {
        await ready;
        if (closed && reason !== 'flush') return;
        const shouldRearmDeadLetterRecovery = reason === 'connect' || opts?.rearmDeadLetterRecovery === true;
        if (shouldRearmDeadLetterRecovery) {
            deadLetterRecoveryPending = true;
        }
        if (flushInFlight) {
            await flushInFlight;
            if (reason !== 'timer' && (mutations.length > 0 || (shouldRearmDeadLetterRecovery && deadLetterRecoveryPending))) {
                await flush(reason);
            }
            return;
        }
        completedFlush = false;
        let continueAfterTurnProgressRefusal = false;
        const trackedFlush = flushDiagnostics.track({
            operation: 'flush',
            details: {
                reason,
                pendingMutationCount: mutations.length,
            },
        });
        flushInFlight = trackedFlush.run(async () => {
            // The shared flush owns recovery and the persistence barrier too.
            // Concurrent enqueue callers join this preparation before waiting
            // for their own ACK; they do not queue redundant disk scans.
            await recoverDeadLetteredAuthoritativeMutations().catch((error) => {
                logger.debug('[API] Failed to recover dead-lettered authoritative durable session mutations', {
                    sessionId: params.sessionId,
                    error: serializeAxiosErrorForLog(error),
                });
            });
            await persistInFlight.catch(() => undefined);
            if (closed && reason !== 'flush') return;
            clearRetryTimer();
            if (mutationsNeedPersistBeforeDelivery) {
                await persist();
                mutationsNeedPersistBeforeDelivery = false;
            }
            if (params.isDeliveryActive?.() === false) return;
            const now = Date.now();
            let didChange = loadedMutationsNeedPersist;
            loadedMutationsNeedPersist = false;
            let shouldRequestReconnect = false;
            const remaining: OutboxMutation[] = [];
            const batch = mutations;
            mutations = [];
            inFlightMutations = batch;
            const deadLetters: SessionClientDurableMutationDeadLetterEntry[] = [];
            const deadLetteredMutationsPendingDurableCut: QueuedSessionClientDurableMutation[] = [];
            const durableFailedMutationReasonsBeforeFlush = new Map(durableFailedMutationReasons);
            const failedMutationReasons = new Map(durableFailedMutationReasons);
            const resolvedMutationIds = new Set<string>();
            const batchByMutationId = new Map(
                batch.map(mutation => [mutation.mutationId, mutation] as const),
            );
            const dependencyCyclesByMutationId = findSessionClientDurableMutationDependencyCycles(batch.filter(isDurableMutation));
            /** Kinds this pass could not send, with the time of their next try: rows behind follow that pace. */
            const capabilityBlockedKeys = new Map<string, number>();
            if (reason === 'connect' || reason === 'startup' || reason === 'connection_contract') unavailableInARow.clear();
            const mutationsPendingDurableRemoval: QueuedSessionClientDurableMutation[] = [];
            const registeredFieldSettlementsPendingDurableCut: PendingRegisteredFieldSettlement[] = [];
            let runtimeActivitySettlementPendingDurableCut: RuntimeActivitySnapshotTail['settlement'] = null;
            let runtimeActivityRetirementPendingDurableCut: number | null = null;
            let earlierOrderedMutationBlocked = false;
            let requiredTurnBegin: string | undefined;
            // Outcomes Home already returned for later members of a transcript run sent with an
            // earlier row; each is settled when the loop reaches that row, in order.
            // Per-flush delivery timing: each awaited socket/HTTP delivery is one round trip.
            const deliveryTiming = { roundTrips: 0, delivered: 0, runFrames: 0, runRows: 0, ackMsTotal: 0, ackMsMax: 0,
                oldestRowAgeMs: 0 };
            const observedTranscriptRunOutcomes = new Map<string, TranscriptAttemptOutcome>();
            const historicalReceipt = historicalAttempt?.result ? historicalAttempt : undefined;
            let historicalError: Readonly<{ mutationId: string; error: unknown }> | undefined;
            if (historicalReceipt?.result) {
                const head = historicalReceipt.rows[0]!;
                if (historicalReceipt.result.kind === 'error') {
                    if (batchByMutationId.get(head.mutationId) === head) historicalError = { mutationId: head.mutationId, error: historicalReceipt.result.error };
                } else {
                    const { attemptedAt, outcome, later } = historicalReceipt.result.attempt;
                    for (const row of historicalReceipt.rows) {
                        if (batchByMutationId.get(row.mutationId) !== row) continue;
                        const receipt = row === head ? outcome : later?.get(row.mutationId);
                        if (receipt) observedTranscriptRunOutcomes.set(row.mutationId, { outcome: receipt, attemptedAt });
                    }
                }
            }
            const isIndependentHistory = createIndependentHistoryCheck(batch);
            const hasHistoricalReceipt = (mutation: OutboxMutation): boolean =>
                observedTranscriptRunOutcomes.has(mutation.mutationId) || historicalError?.mutationId === mutation.mutationId;
            const isReadyTranscriptRunMember = (candidate: OutboxMutation): candidate is TranscriptAppendMutation => (
                candidate.kind === 'transcript_message_append'
                && !readTranscriptParkingReason(candidate)
                && readSessionClientDurableMutationDependencies(candidate).length === 0
                && !candidate.paused
                && !dependencyCyclesByMutationId.has(candidate.mutationId)
                && (
                    reason === 'flush' || reason === 'connection_contract' || candidate.nextAttemptAt <= now
                    || ((reason === 'connect' || reason === 'startup') && !shouldDeadLetterSessionClientDurableMutation(candidate))
                )
            );
            const readTranscriptRun = (startIndex: number, history: boolean): TranscriptAppendMutation[] => {
                const run: TranscriptAppendMutation[] = [];
                for (let next = startIndex; next < batch.length; next += 1) {
                    const candidate = batch[next]!;
                    if (!isReadyTranscriptRunMember(candidate) || isRecoveredHistory(candidate) !== history
                        || hasHistoricalReceipt(candidate) || (history && !isIndependentHistory(candidate))) break;
                    run.push(candidate);
                }
                return run;
            };
            const send = async (mutation: QueuedSessionClientDurableMutation, run: readonly TranscriptAppendMutation[]): Promise<DeliveryAttempt> => {
                const transcriptParkingReason = readTranscriptParkingReason(mutation);
                if (transcriptParkingReason) return { attemptedAt: 0, outcome: { delivered: false, transcriptParkingReason } };
                const attemptedAt = Date.now();
                return timeWebLatencyPhase('session.outbox.deliver', async () => {
                    deliveryTiming.roundTrips += 1;
                    for (const row of run.length > 0 ? run : mutation.kind === 'transcript_message_append' ? [mutation] : []) {
                        deliveryTiming.oldestRowAgeMs = Math.max(deliveryTiming.oldestRowAgeMs, attemptedAt - row.payload.createdAt);
                    }
                    try {
                        const delivered = run[0] === mutation ? await deliverTranscriptMessageRun(run) : null;
                        if (!delivered) return { attemptedAt, outcome: await deliver(mutation) };
                        deliveryTiming.runFrames += 1;
                        deliveryTiming.runRows += 1 + delivered.later.size;
                        return { attemptedAt, outcome: delivered.first, later: delivered.later };
                    } finally {
                        const ackMs = Date.now() - attemptedAt;
                        deliveryTiming.ackMsTotal += ackMs;
                        deliveryTiming.ackMsMax = Math.max(deliveryTiming.ackMsMax, ackMs);
                    }
                });
            };
            const refreshInFlightMutations = (nextIndex: number): void => {
                inFlightMutations = mergeLiveQueuedMutations(
                    remaining,
                    batch.slice(nextIndex),
                );
            };
            const resolveDependencyState = (
                mutation: QueuedSessionClientDurableMutation,
            ): DurableMutationDependencyState => {
                for (const dependency of readSessionClientDurableMutationDependencies(mutation)) {
                    const prerequisiteReason = failedMutationReasons.get(dependency.mutationId);
                    if (prerequisiteReason) {
                        return { status: 'failed', dependency, prerequisiteReason };
                    }
                    if (resolvedMutationIds.has(dependency.mutationId)) continue;
                    if (batchByMutationId.has(dependency.mutationId)) {
                        return { status: 'pending', dependency };
                    }
                    return {
                        status: 'failed',
                        dependency,
                        prerequisiteReason: 'missing_prerequisite_evidence',
                    };
                }
                return { status: 'ready' };
            };
            for (let index = 0; index < batch.length; index += 1) {
                let mutation = batch[index];
                if (!isDurableMutation(mutation) && mutation.payload.signal.aborted) {
                    mutation.finish();
                    refreshInFlightMutations(index + 1);
                    continue;
                }
                // Activity is independent; every other successor retains the blocked head's ordering.
                if (earlierOrderedMutationBlocked && !isRuntimeActivityMutation(mutation) && !hasHistoricalReceipt(mutation)) {
                    if (!isRequiredTurnBegin(mutation, requiredTurnBegin)) {
                        remaining.push(mutation);
                        continue;
                    }
                    requiredTurnBegin = undefined;
                }
                if (!isDurableMutation(mutation)) {
                    const reconnecting = reason === 'connect';
                    const prerequisite = mutation.payload.readPrerequisite(reconnecting);
                    if (prerequisite !== null) {
                        if (prerequisite !== 'connection') requiredTurnBegin = prerequisite.turnId;
                        remaining.push(mutation);
                        earlierOrderedMutationBlocked = true;
                    } else if (reason !== 'connect' && mutation.nextAttemptAt > now) {
                        remaining.push(mutation);
                        earlierOrderedMutationBlocked = true;
                    } else {
                        try {
                            const operation = mutation.payload;
                            const result = await withSessionClientDurableMutationDeliverySlot(async () =>
                                operation.signal.aborted
                                    ? { status: 'finished' as const }
                                    : await operation.deliver(mutation.attempts + 1));
                            if (result.status === 'finished' || operation.signal.aborted) {
                                mutation.finish();
                            } else {
                                if (result.status === 'await_turn') {
                                    const next = operation.readPrerequisite();
                                    if (next !== null && next !== 'connection') requiredTurnBegin = next.turnId;
                                }
                                remaining.push({ ...mutation, attempts: mutation.attempts + 1,
                                    nextAttemptAt: result.status === 'retry' ? Date.now() + result.afterMs : 0 });
                                earlierOrderedMutationBlocked = true;
                            }
                        } catch (error) {
                            mutation.finish(error);
                        }
                    }
                    refreshInFlightMutations(index + 1);
                    continue;
                }
                const dependencyCycleMutationIds = dependencyCyclesByMutationId.get(mutation.mutationId);
                if (dependencyCycleMutationIds) {
                    deadLetteredMutationsPendingDurableCut.push(mutation);
                    deadLetters.push(createSessionClientDurableMutationDeadLetterEntry({
                        sessionId: params.sessionId,
                        mutation,
                        reason: 'dependency_cycle',
                        diagnostic: { cycleMutationIds: dependencyCycleMutationIds },
                    }));
                    failedMutationReasons.set(mutation.mutationId, 'dependency_cycle');
                    durableFailedMutationReasons.set(mutation.mutationId, 'dependency_cycle');
                    refreshInFlightMutations(index + 1);
                    didChange = true;
                    continue;
                }
                const transcriptParkingReason = readTranscriptParkingReason(mutation);
                if (transcriptParkingReason && !hasHistoricalReceipt(mutation)) {
                    reportParkedTranscript(transcriptParkingReason);
                    remaining.push(mutation);
                    continue;
                }
                if (isSessionTurnMutationParkedForReleasedServer(
                    mutation,
                    sessionSyncPendingInputServerContractResult?.mode
                        ?? params.getSessionTurnServerContractMode?.()
                        ?? null,
                )) {
                    remaining.push(mutation);
                    refreshInFlightMutations(index + 1);
                    continue;
                }
                if (isRuntimeActivityMutation(mutation)) {
                    const contract = sessionSyncPendingInputServerContractResult;
                    if (
                        params.runtimeActivitySupportControlled
                        && !supportsRuntimeActivityV2(contract)
                        && contract?.runtimeActivity !== 'legacy'
                    ) {
                        remaining.push(mutation);
                        refreshInFlightMutations(index + 1);
                        continue;
                    }
                    if (
                        params.runtimeActivitySupportControlled
                        && contract?.runtimeActivity === 'legacy'
                    ) {
                        const settlementGroup = registeredFieldSettlements.get(mutation.mutationId);
                        mutationsPendingDurableRemoval.push(mutation);
                        const admissionOrder = readRegisteredFieldAdmissionOrder(mutation);
                        runtimeActivityRetirementPendingDurableCut = admissionOrder;
                        if (
                            admissionOrder !== null
                            && settlementGroup?.activeMutationId === mutation.mutationId
                            && settlementGroup.activeAdmissionOrder === admissionOrder
                        ) {
                            registeredFieldSettlementsPendingDurableCut.push({
                                mutationId: mutation.mutationId,
                                admissionOrder,
                                group: settlementGroup,
                                status: 'failed',
                            });
                        }
                        didChange = true;
                        refreshInFlightMutations(index + 1);
                        continue;
                    }
                }
                const dependencyState = resolveDependencyState(mutation);
                if (dependencyState.status === 'failed') {
                    deadLetteredMutationsPendingDurableCut.push(mutation);
                    deadLetters.push(createSessionClientDurableMutationDeadLetterEntry({
                        sessionId: params.sessionId,
                        mutation,
                        reason: 'failed_prerequisite',
                        diagnostic: {
                            prerequisiteMutationId: dependencyState.dependency.mutationId,
                            relationship: dependencyState.dependency.relationship,
                            prerequisiteReason: dependencyState.prerequisiteReason,
                        },
                    }));
                    failedMutationReasons.set(mutation.mutationId, 'failed_prerequisite');
                    durableFailedMutationReasons.set(mutation.mutationId, 'failed_prerequisite');
                    refreshInFlightMutations(index + 1);
                    didChange = true;
                    continue;
                }
                if (dependencyState.status === 'pending') {
                    const { mutationId: prerequisiteId } = dependencyState.dependency;
                    const blockedMutation = {
                        ...mutation,
                        nextAttemptAt: Math.max(
                            mutation.nextAttemptAt,
                            remaining.find(row => row.mutationId === prerequisiteId)?.nextAttemptAt ?? 0,
                            Date.now() + resolveSessionClientDurableMutationRetryDelayMs(0, env),
                        ),
                    } as QueuedSessionClientDurableMutation;
                    remaining.push(blockedMutation);
                    refreshInFlightMutations(index + 1);
                    didChange = didChange || blockedMutation.nextAttemptAt !== mutation.nextAttemptAt;
                    continue;
                }
                const blockedUntil = capabilityBlockedKeys.get(readCapabilityBlockKey(mutation));
                if (blockedUntil !== undefined) {
                    const blockedMutation = {
                        ...mutation,
                        nextAttemptAt: Math.max(mutation.nextAttemptAt, blockedUntil),
                    } as QueuedSessionClientDurableMutation;
                    remaining.push(blockedMutation);
                    refreshInFlightMutations(index + 1);
                    didChange = didChange || blockedMutation.nextAttemptAt !== mutation.nextAttemptAt;
                    continue;
                }
                if (mutation.paused && !hasHistoricalReceipt(mutation)) {
                    const resumeAtMs = mutation.paused.resumeAtMs ?? Number.POSITIVE_INFINITY;
                    if (reason === 'flush' || resumeAtMs > now) {
                        if (holdsOrderedLane(mutation, isIndependentHistory)) earlierOrderedMutationBlocked = true;
                        remaining.push(mutation);
                        refreshInFlightMutations(index + 1);
                        continue;
                    }
                    mutation = clearPausedMutation(mutation);
                    batch[index] = mutation;
                }
                const shouldRedriveAuthoritative = (
                    (reason === 'connect' || reason === 'startup')
                    && !shouldDeadLetterSessionClientDurableMutation(mutation)
                );
                if (
                    !shouldRedriveAuthoritative
                    && !hasHistoricalReceipt(mutation)
                    && reason !== 'flush'
                    && reason !== 'connection_contract'
                    && mutation.nextAttemptAt > now
                ) {
                    if (holdsOrderedLane(mutation, isIndependentHistory)) {
                        earlierOrderedMutationBlocked = true;
                    }
                    remaining.push(mutation);
                    refreshInFlightMutations(index + 1);
                    continue;
                }
                let outcome: DurableMutationDeliveryOutcome = { delivered: false };
                let attemptFailureReason: SessionClientDurableMutationAttemptReason = 'delivery_not_confirmed';
                let attemptedAt = 0;
                try {
                    if (historicalError?.mutationId === mutation.mutationId) {
                        const { error } = historicalError;
                        historicalError = undefined;
                        throw error;
                    }
                    const observedInRun = observedTranscriptRunOutcomes.get(mutation.mutationId);
                    if (observedInRun) {
                        observedTranscriptRunOutcomes.delete(mutation.mutationId);
                        attemptedAt = observedInRun.attemptedAt;
                        outcome = observedInRun.outcome;
                    } else {
                        const current = mutation;
                        const history = current.kind === 'transcript_message_append' && isRecoveredHistory(current);
                        if (history && (historicalAttempt || closed)) {
                            // This row is unchanged and already belongs to inFlightMutations.
                            remaining.push(mutation);
                            continue;
                        }
                        const run = current.kind === 'transcript_message_append' ? readTranscriptRun(index, history) : [];
                        if (history && isIndependentHistory(current)) {
                            const attempt: HistoricalDeliveryAttempt = { rows: run.length > 0 ? run : [current] };
                            historicalAttempt = attempt;
                            const settle = (result: HistoricalDeliveryResult): void => {
                                attempt.result = result;
                                void flush('enqueue').catch(error => {
                                    logger.infoFile('[API] Recovered transcript delivery settlement failed', {
                                        sessionId: params.sessionId,
                                        error: serializeAxiosErrorForLog(error),
                                    });
                                });
                            };
                            // History does not hold this Session's ordered dispatcher while
                            // its transport attempt shares the process-wide delivery budget.
                            void withSessionClientDurableMutationDeliverySlot(() => send(current, run)).then(
                                result => settle({ kind: 'outcome', attempt: result }),
                                error => settle({ kind: 'error', error }),
                            );
                            remaining.push(mutation);
                            continue;
                        }
                        const receipt = await timeWebLatencyPhase('session.outbox.delivery', () =>
                            withSessionClientDurableMutationDeliverySlot(async () => {
                                const admissionOrder = isRuntimeActivityMutation(current)
                                    ? readRegisteredFieldAdmissionOrder(current)
                                    : null;
                                const admittedActivityOrder = runtimeActivityTail.custody?.identity.admissionOrder;
                                if (admissionOrder !== null && admittedActivityOrder !== undefined && admittedActivityOrder > admissionOrder) {
                                    return null;
                                }
                                return send(current, run);
                            }));
                        if (receipt === null) {
                            // The current admission already replaced this snapshot on disk.
                            refreshInFlightMutations(index + 1);
                            continue;
                        }
                        attemptedAt = receipt.attemptedAt;
                        outcome = receipt.outcome;
                        if (receipt.later) {
                            for (const [mutationId, laterOutcome] of receipt.later) {
                                observedTranscriptRunOutcomes.set(mutationId, { outcome: laterOutcome, attemptedAt });
                            }
                        }
                    }
                    if (outcome.delivered) {
                        deliveryTiming.delivered += 1;
                        refusalsInARow = 0;
                        unavailableInARow.delete(readCapabilityBlockKey(mutation));
                        if (awaitedDeliveryMutationCounts.has(mutation.mutationId)) {
                            acknowledgedAwaitedDeliveryMutations.set(mutation.mutationId, {
                                ...(outcome.committedSequence === undefined ? {} : { committedSequence: outcome.committedSequence }),
                                ...(outcome.beginApplied === undefined ? {} : { beginApplied: outcome.beginApplied }),
                                ...(outcome.followRoutes ? { followRoutes: outcome.followRoutes } : {}),
                            });
                            notifyAwaitedDelivery(mutation.mutationId);
                        }
                        mutationsPendingDurableRemoval.push(mutation);
                        if (outcome.registeredFieldSettlement) {
                            registeredFieldSettlementsPendingDurableCut.push(outcome.registeredFieldSettlement);
                        }
                        if (outcome.runtimeActivitySettlement) {
                            runtimeActivitySettlementPendingDurableCut = outcome.runtimeActivitySettlement;
                        }
                        resolvedMutationIds.add(mutation.mutationId);
                        didChange = true;
                        refreshInFlightMutations(index + 1);
                        continue;
                    }
                } catch (error) {
                    const code = error !== null && typeof error === 'object' && 'code' in error ? error.code : null;
                    const turnProgressPolicyRefused = mutation.kind === 'registered_session_state_field'
                        && mutation.payload.fieldId === 'runtime.turnProgress'
                        && mutation.payload.deliveryClass === 'durable_best_effort'
                        && code === 'team_seat_required'
                        && readAuthenticationStatus(error) === 403;
                    // The writer names the fields this Session may not write; trying again never changes that.
                    const refusedFields = code === 'metadata_privacy_upgrade_required' && error !== null && typeof error === 'object'
                        && 'unsupportedFields' in error && Array.isArray(error.unsupportedFields) ? error.unsupportedFields : null;
                    if (!turnProgressPolicyRefused && isAuthenticationError(error)) {
                        outcome = {
                            delivered: false,
                            paused: createSessionAuthPause(error, refusalsInARow++, env),
                        };
                    } else if (mutation.kind === 'registered_session_state_field'
                        && (turnProgressPolicyRefused || refusedFields || code === 'metadata_tuple_conflict')) {
                        outcome = turnProgressPolicyRefused
                            ? { delivered: false, terminalFailureReason: 'turn_progress_policy_refused',
                                terminalFailureDiagnostic: { code } }
                            : refusedFields ? { delivered: false, terminalFailureReason: 'metadata_field_refused',
                                terminalFailureDiagnostic: { code, fields: refusedFields } }
                            : { delivered: false, terminalFailureReason: 'metadata_tuple_conflict' };
                        const group = registeredFieldSettlements.get(mutation.mutationId);
                        const admissionOrder = readRegisteredFieldAdmissionOrder(mutation);
                        if (group && admissionOrder !== null) {
                            registeredFieldSettlementsPendingDurableCut.push({
                                mutationId: mutation.mutationId, admissionOrder, group, status: 'failed', error,
                            });
                        }
                    } else {
                        attemptFailureReason = 'delivery_error';
                    }
                    // Session runners log at info: a debug-only failure is invisible where it happens.
                    logger.infoFile('[API] Durable session mutation delivery failed', {
                        sessionId: params.sessionId,
                        mutationKind: mutation.kind,
                        mutationId: mutation.mutationId,
                        error: serializeAxiosErrorForLog(error),
                    });
                }

                if (outcome.paused) {
                    remaining.push(resolvePausedMutation(mutation, outcome.paused));
                    remaining.push(...batch.slice(index + 1));
                    inFlightMutations = [];
                    didChange = true;
                    shouldRequestReconnect = true;
                    break;
                }

                if (outcome.ignoredLossy) {
                    resolvedMutationIds.add(mutation.mutationId);
                    didChange = true;
                    refreshInFlightMutations(index + 1);
                    continue;
                }

                if (outcome.transcriptParkingReason) {
                    reportParkedTranscript(outcome.transcriptParkingReason);
                    remaining.push(mutation);
                    refreshInFlightMutations(index + 1);
                    continue;
                }

                if (outcome.unsupportedCapability) {
                    const key = readCapabilityBlockKey(mutation);
                    const earlier = unavailableInARow.get(key) ?? 0;
                    const nextAttemptAt = Date.now() + resolveSessionClientDurableMutationRetryDelayMs(earlier, env);
                    unavailableInARow.set(key, earlier + 1);
                    capabilityBlockedKeys.set(key, nextAttemptAt);
                    remaining.push({
                        ...mutation,
                        nextAttemptAt,
                    } as QueuedSessionClientDurableMutation);
                    refreshInFlightMutations(index + 1);
                    didChange = true;
                    continue;
                }

                if (outcome.terminalFailureReason) {
                    const failedMutation = recordFailedSessionClientDurableMutationAttempt(
                        mutation,
                        outcome.terminalFailureReason,
                        attemptedAt || Date.now(),
                        env,
                    );
                    deadLetteredMutationsPendingDurableCut.push(failedMutation);
                    deadLetters.push(createSessionClientDurableMutationDeadLetterEntry({
                        sessionId: params.sessionId,
                        mutation: failedMutation,
                        reason: outcome.terminalFailureReason,
                        ...(outcome.terminalFailureDiagnostic ? { diagnostic: outcome.terminalFailureDiagnostic } : {}),
                    }));
                    failedMutationReasons.set(mutation.mutationId, outcome.terminalFailureReason);
                    durableFailedMutationReasons.set(mutation.mutationId, outcome.terminalFailureReason);
                    didChange = true;
                    if (outcome.terminalFailureReason === 'turn_progress_policy_refused') {
                        // Commit the failed settlement before releasing the ordered tail.
                        continueAfterTurnProgressRefusal = true;
                        remaining.push(...batch.slice(index + 1));
                        refreshInFlightMutations(batch.length);
                        break;
                    }
                    refreshInFlightMutations(index + 1);
                    continue;
                }

                if (isRuntimeActivityMutation(mutation)) {
                    remaining.push(recordFailedSessionClientDurableMutationAttempt(
                        mutation,
                        attemptFailureReason,
                        attemptedAt || Date.now(),
                        env,
                    ));
                    refreshInFlightMutations(index + 1);
                    didChange = true;
                    continue;
                }

                const failedMutation = recordFailedSessionClientDurableMutationAttempt(
                    mutation,
                    attemptFailureReason,
                    attemptedAt || Date.now(),
                    env,
                );
                if (
                    failedMutation.attempts >= resolveSessionClientDurableMutationMaxAttempts(env)
                    && shouldDeadLetterSessionClientDurableMutation(failedMutation)
                ) {
                    deadLetteredMutationsPendingDurableCut.push(failedMutation);
                    deadLetters.push(createSessionClientDurableMutationDeadLetterEntry({
                        sessionId: params.sessionId,
                        mutation: failedMutation,
                        reason: 'retry_exhausted',
                    }));
                    failedMutationReasons.set(mutation.mutationId, 'retry_exhausted');
                    durableFailedMutationReasons.set(mutation.mutationId, 'retry_exhausted');
                    refreshInFlightMutations(index + 1);
                    didChange = true;
                    continue;
                }
                remaining.push(failedMutation);
                refreshInFlightMutations(index + 1);
                didChange = true;
                shouldRequestReconnect = true;
                if (holdsOrderedLane(mutation, isIndependentHistory)) {
                    reportPersistentlyBlockingMutation(failedMutation, batch.slice(index + 1));
                    earlierOrderedMutationBlocked = true;
                }
                continue;
            }
            // An authentication pause can end this pass before a recovered receipt reaches its row.
            if (historicalReceipt && !historicalReceipt.rows.some(row => hasHistoricalReceipt(row) && remaining.includes(row))) {
                historicalAttempt = undefined;
            }
            if (deliveryTiming.roundTrips > 0) {
                logger.infoFile('[API] Durable session mutation flush delivered', {
                    sessionId: params.sessionId,
                    reason,
                    queued: batch.length,
                    ...deliveryTiming,
                    flushMs: Date.now() - now,
                });
            }
            if (deliveryTiming.delivered > 0) params.onDelivered?.();
            for (const failed of deadLetteredMutationsPendingDurableCut) {
                notifyAwaitedDelivery(failed.mutationId,
                    failed.kind === 'session_turn_mutation' && failed.payload.action === 'begin'
                        ? new SessionTurnPublicationRejectedError(deadLetters.find(entry => entry.mutationId === failed.mutationId)?.diagnostic)
                        : new Error(
                            'Committed transcript delivery rejected: ' + failedMutationReasons.get(failed.mutationId),
                        ));
            }
            mutations = mergeLiveQueuedMutations(
                remaining,
                mutations,
            );
            inFlightMutations = [];
            pruneDurableFailedMutationReasonsForQueuedDependents(reason);
            if (didChange) {
                let retention = {
                    cappedDeadLetterCount: 0,
                    referencedRetainedEntryCount: 0,
                    prunedEntryCount: 0,
                    referencedPrerequisiteOverflowCount: 0,
                };
                if (deadLetters.length > 0 && !durableWritesSealed) {
                    try {
                        retention = await appendSessionClientDurableMutationDeadLetters(
                            params.sessionId,
                            deadLetters,
                            params.persistenceContext,
                        );
                        if (deadLetters.some(isRecoverableSessionClientDurableMutationDeadLetter)) {
                            deadLetterRecoveryPending = true;
                        }
                    } catch (error) {
                        mutations = mergeLiveQueuedMutations(
                            deadLetteredMutationsPendingDurableCut,
                            mutations,
                        );
                        durableFailedMutationReasons = durableFailedMutationReasonsBeforeFlush;
                        scheduleRetry();
                        throw error;
                    }
                }
                try {
                    await persist();
                } catch (error) {
                    const now = Date.now();
                    mutations = mergeLiveQueuedMutations(
                        mutationsPendingDurableRemoval.map((mutation) => {
                            return {
                                ...mutation,
                                nextAttemptAt: now + resolveSessionClientDurableMutationRetryDelayMs(
                                    Math.max(1, mutation.attempts),
                                    env,
                                ),
                            } as QueuedSessionClientDurableMutation;
                        }),
                        mutations,
                    );
                    if (deadLetters.length > 0) loadedMutationsNeedPersist = true;
                    scheduleRetry();
                    throw error;
                }
                for (const pendingSettlement of registeredFieldSettlementsPendingDurableCut) {
                    if (
                        pendingSettlement.group.activeMutationId === pendingSettlement.mutationId
                        && pendingSettlement.group.activeAdmissionOrder === pendingSettlement.admissionOrder
                    ) {
                        if (pendingSettlement.error !== undefined) {
                            rejectRegisteredFieldGroup(pendingSettlement.group, pendingSettlement.error);
                        } else {
                            settleRegisteredFieldGroup(pendingSettlement.group, pendingSettlement.status);
                        }
                    }
                }
                if (
                    runtimeActivitySettlementPendingDurableCut
                    && runtimeActivityTail.custody?.identity.admissionOrder
                        === runtimeActivitySettlementPendingDurableCut.identity.admissionOrder
                ) {
                    const repeated = runtimeActivityTail.settlement;
                    const settledSince = repeated?.settledSince ?? repeated?.committedProjection.observedAt;
                    publishRuntimeActivityTail({
                        custody: null,
                        settlement: typeof settledSince === 'number'
                            ? { ...runtimeActivitySettlementPendingDurableCut, settledSince }
                            : runtimeActivitySettlementPendingDurableCut,
                    });
                } else if (
                    runtimeActivityRetirementPendingDurableCut !== null
                    && runtimeActivityTail.custody?.identity.admissionOrder
                        === runtimeActivityRetirementPendingDurableCut
                ) {
                    publishRuntimeActivityTail({ custody: null, settlement: null });
                }
                if (
                    deadLetters.length > 0
                    || retention.cappedDeadLetterCount > 0
                    || retention.referencedRetainedEntryCount > 0
                    || retention.referencedPrerequisiteOverflowCount > 0
                ) {
                    logger.debug('[API] Durable session mutation dead-letter retention updated', {
                        sessionId: params.sessionId,
                        deadLetteredCount: deadLetters.length,
                        cappedDeadLetterCount: retention.cappedDeadLetterCount,
                        referencedRetainedEntryCount: retention.referencedRetainedEntryCount,
                        prunedEntryCount: retention.prunedEntryCount,
                        referencedPrerequisiteOverflowCount: retention.referencedPrerequisiteOverflowCount,
                    });
                }
            }
            const hasDeliverableMutation = resolveNextRetryAt(Date.now()) !== null;
            if (!closed && hasDeliverableMutation) {
                if (shouldRequestReconnect) {
                    params.requestReconnect(reason);
                }
                scheduleRetry();
            }
        });
        try {
            await flushInFlight;
            completedFlush = true;
        } finally {
            flushInFlight = null;
        }
        if (continueAfterTurnProgressRefusal && mutations.length > 0) {
            // An exact Turn waiter must observe the next delivery attempt on this flush.
            await flush(reason);
            return;
        }
        if (isDrained()) params.onDrained?.();
    }

    async function enqueue(
        mutation: QueuedSessionClientDurableMutation,
        opts: Readonly<{
            awaitFlush?: boolean;
            onPersisted?: () => void;
            admission?: CommittedTranscriptAdmission;
            beginDeliverySignal?: AbortSignal;
            observeCommitSignal?: AbortSignal;
            retainOnPersistenceFailure?: false;
            registeredFieldSettlementGroup?: RegisteredFieldSettlementGroup;
            rejectRegisteredFieldAdmission?: (error: unknown) => void;
        }> = {},
    ): Promise<Readonly<{ delivered: boolean; persisted: boolean; committedSequence?: number; beginApplied?: boolean;
        whenCommitted?: Promise<Readonly<{ committedSequence: number; followRoutes?: SessionFollowTerminalAckFactsV1 }> | null> }>> {
        await ready;
        assertCommittedTranscriptAdmission(opts.admission);
        if (closed) return { delivered: false, persisted: false };
        let admittedMutation = mutation;
        let reusedDurableCustody = false;
        const previousPersist = persistInFlight;
        const trackedPersist = persistDiagnostics.track({
            operation: 'persist-mutation',
            details: {
                mutationKind: mutation.kind,
                mutationId: mutation.mutationId,
            },
        });
        const nextPersist = previousPersist
            .catch(() => undefined)
            .then(() => trackedPersist.run(async () => {
                if (closed) return;
                if (
                    opts.admission?.reconcileNativeReplay === true
                    && mutation.kind === 'transcript_message_append'
                    && isRecoveredHistory(mutation)
                    && mutation.payload.messageRole !== undefined
                ) {
                    const sidechain = readTranscriptSidechain(mutation);
                    const matchesLiveCustody = (candidate: OutboxMutation): candidate is TranscriptAppendMutation => (
                        candidate.kind === 'transcript_message_append'
                        && candidate.mutationId === mutation.mutationId
                        && (candidate.payload.provenance?.source === 'external' || candidate.payload.provenance?.source === 'sidechain')
                        && candidate.payload.messageRole === mutation.payload.messageRole
                        && readTranscriptSidechain(candidate) === sidechain
                    );
                    const incumbent = mutations.find(matchesLiveCustody) ?? inFlightMutations.find(matchesLiveCustody);
                    if (incumbent) {
                        // This native row already has live custody. Preserve its original admission
                        // and let the existing delivery attempt own its Home receipt.
                        admittedMutation = incumbent;
                        if (!mutationsNeedPersistBeforeDelivery) {
                            assertCommittedTranscriptAdmission(opts.admission);
                            return;
                        }
                    }
                }
                assertTranscriptCoalescingCompatible(admittedMutation, mutations);
                assertTranscriptCoalescingCompatible(admittedMutation, inFlightMutations);
                assertVoiceAgentTranscriptTurnCompatible(mutation, mutations);
                assertVoiceAgentTranscriptTurnCompatible(mutation, inFlightMutations);
                if (mutation.kind === 'registered_session_state_field') {
                    const existing = mergeQueuedSessionClientDurableMutationsWithOwnership(
                        inFlightMutations,
                        mutations,
                    ).mutations.find((candidate) => (
                        readQueuedMutationCoalesceKey(candidate) === readQueuedMutationCoalesceKey(mutation)
                        && registeredFieldValuesEqual(candidate, mutation)
                    ));
                    if (existing?.kind === 'registered_session_state_field') {
                        admittedMutation = existing;
                        reusedDurableCustody = true;
                        const settlementGroup = registeredFieldSettlements.get(mutation.mutationId);
                        if (settlementGroup) {
                            settlementGroup.activeAdmissionOrder = readRegisteredFieldAdmissionOrder(existing);
                        }
                        return;
                    }
                    const admissionOrder = nextRegisteredFieldAdmissionOrder;
                    if (admissionOrder === null) {
                        throw new RangeError('Registered session-state field admission order exhausted');
                    }
                    admittedMutation = {
                        ...mutation,
                        admissionOrder,
                    };
                }
                const queuedMerge = mergeQueuedSessionClientDurableMutationsWithOwnership(
                    mutations,
                    [admittedMutation],
                );
                const candidate = queuedMerge.mutations;
                const committedMerge = mergeQueuedSessionClientDurableMutationsWithOwnership(
                    inFlightMutations,
                    candidate,
                );
                const committed = committedMerge.mutations;
                assertCommittedTranscriptAdmission(opts.admission);
                await saveDurableOutboxState(committed);
                mutationsNeedPersistBeforeDelivery = false;
                const admittedOrder = readRegisteredFieldAdmissionOrder(admittedMutation);
                if (admittedOrder !== null) {
                    nextRegisteredFieldAdmissionOrder = admittedOrder >= Number.MAX_SAFE_INTEGER
                        ? null
                        : admittedOrder + 1;
                    const settlementGroup = registeredFieldSettlements.get(admittedMutation.mutationId);
                    if (settlementGroup) {
                        settlementGroup.activeMutationId = admittedMutation.mutationId;
                        settlementGroup.activeAdmissionOrder = admittedOrder;
                    }
                }
                applyRegisteredFieldOwnershipReplacements(queuedMerge.replacements);
                applyRegisteredFieldOwnershipReplacements(committedMerge.replacements);
                const admittedSettlementGroup = registeredFieldSettlements.get(admittedMutation.mutationId);
                if (admittedOrder !== null && admittedSettlementGroup) {
                    admittedSettlementGroup.activeMutationId = admittedMutation.mutationId;
                    admittedSettlementGroup.activeAdmissionOrder = admittedOrder;
                }
                const committedQueued = candidate.filter((candidateMutation) => (
                    committed.includes(candidateMutation)
                ));
                const publicationMerge = mergeQueuedSessionClientDurableMutationsWithOwnership(
                    mutations,
                    committedQueued,
                );
                applyRegisteredFieldOwnershipReplacements(publicationMerge.replacements);
                mutations = publicationMerge.mutations;
                publishQueuedRuntimeActivityCustodyIfChanged();
            }));
        persistInFlight = nextPersist;
        try {
            await timeWebLatencyPhase('session.outbox.persist', () => nextPersist);
        } catch (error) {
            if (error instanceof CommittedTranscriptAdmissionExpiredError) {
                throw error;
            }
            if (opts.retainOnPersistenceFailure !== false && isTranscriptDeliveryMutation(admittedMutation)) {
                // Observations remain true after local storage rejects the write.
                // Let the same journal persist them when storage recovers.
                mutations = mergeLiveQueuedMutations(mutations, [admittedMutation]);
                mutationsNeedPersistBeforeDelivery = true;
            }
            const admissionError = new SessionMutationJournalAdmissionBlockedError(error);
            opts.rejectRegisteredFieldAdmission?.(admissionError);
            throw admissionError;
        }
        if (closed) return { delivered: false, persisted: false };
        assertCommittedTranscriptAdmission(opts.admission);
        opts.onPersisted?.();
        const deliveryMutationId = opts.registeredFieldSettlementGroup?.activeMutationId ?? admittedMutation.mutationId;
        if (opts.awaitFlush === true || opts.observeCommitSignal) {
            awaitedDeliveryMutationCounts.set(
                deliveryMutationId,
                (awaitedDeliveryMutationCounts.get(deliveryMutationId) ?? 0)
                    + (opts.awaitFlush === true ? 1 : 0) + (opts.observeCommitSignal ? 1 : 0),
            );
        }
        // Reuse the exact ACK waiter; observation does not hold local publication
        // or change the canonical retained mutation's retry/cancellation custody.
        if (opts.observeCommitSignal && admittedMutation.kind === 'transcript_message_append') followFactsMutationIds.add(deliveryMutationId);
        const whenCommitted = opts.observeCommitSignal
            ? waitForAcknowledgedDelivery(deliveryMutationId, { signal: opts.observeCommitSignal })
                .then(() => {
                    const ack = acknowledgedAwaitedDeliveryMutations.get(deliveryMutationId);
                    return typeof ack?.committedSequence === 'number' ? { committedSequence: ack.committedSequence,
                        ...(ack.followRoutes ? { followRoutes: ack.followRoutes } : {}) } : null;
                })
                .catch(() => null)
                .finally(() => {
                    followFactsMutationIds.delete(deliveryMutationId);
                    releaseAwaitedDelivery(deliveryMutationId);
                })
            : undefined;
        const beginDeliverySignal = opts.beginDeliverySignal;
        const localCustodySuffices = opts.admission?.localCustodySuffices;
        const requiredDelivery = beginDeliverySignal
            // A retained Begin may need another flush. Only its Home receipt,
            // final refusal or the originating handle's cancellation ends this wait.
            ? waitForAcknowledgedDelivery(deliveryMutationId, { signal: beginDeliverySignal }).catch(error => {
                beginDeliverySignal.throwIfAborted();
                throw error;
            })
            : opts.admission?.requireDelivery === true
                ? waitForAcknowledgedDelivery(deliveryMutationId, localCustodySuffices ? {
                    ...opts.admission, signal: AbortSignal.any([opts.admission.signal, localCustodySuffices]),
                } : opts.admission).catch(error => {
                    // The row is stored above, and this outbox keeps sending it after its owner stops waiting.
                    if (!localCustodySuffices?.aborted) throw error;
                })
                : null;
        const flushObservation = opts.awaitFlush === true && !requiredDelivery && isTranscriptDeliveryMutation(admittedMutation)
            ? new AbortController() : null;
        const acknowledgedDelivery = flushObservation
            ? waitForAcknowledgedDelivery(deliveryMutationId, { signal: flushObservation.signal })
            : null;
        const handover = params.localCustodySuffices;
        const storedSuffices = flushObservation && handover ? new Promise<void>(resolve => {
            if (handover.aborted) resolve();
            else handover.addEventListener('abort', () => resolve(), { once: true, signal: flushObservation.signal });
        }) : null;
        const transcriptParkingReason = readTranscriptParkingReason(admittedMutation);
        if (transcriptParkingReason) reportParkedTranscript(transcriptParkingReason);
        // Observation negotiation wakes the journal when the relay can accept this format.
        const flushPromise = (transcriptParkingReason ? Promise.resolve() : flush(reusedDurableCustody ? 'flush' : 'enqueue')).catch((error) => {
            logger.infoFile('[API] Durable session mutation enqueue flush failed', {
                sessionId: params.sessionId,
                mutationKind: mutation.kind,
                mutationId: admittedMutation.mutationId,
                error: serializeAxiosErrorForLog(error),
            });
        });
        try {
            if (requiredDelivery) {
                // The canonical outbox retains/retries this exact mutation; the importer waits
                // for its ACK while its own lifecycle can still cancel a blocked transport.
                await requiredDelivery;
            } else if (opts.awaitFlush === true) {
                await (acknowledgedDelivery
                    ? Promise.race([flushPromise, acknowledgedDelivery.catch(() => flushPromise),
                        ...(storedSuffices ? [storedSuffices] : [])])
                    : flushPromise);
            }
            const delivered = acknowledgedAwaitedDeliveryMutations.has(deliveryMutationId);
            const committedSequence = acknowledgedAwaitedDeliveryMutations.get(deliveryMutationId)?.committedSequence;
            const beginApplied = acknowledgedAwaitedDeliveryMutations.get(deliveryMutationId)?.beginApplied;
            return {
                delivered,
                persisted: true,
                ...(beginApplied === undefined ? {} : { beginApplied }),
                ...(committedSequence === undefined ? {} : { committedSequence }),
                ...(whenCommitted ? { whenCommitted } : {}),
            };
        } finally {
            flushObservation?.abort();
            if (opts.awaitFlush === true) {
                releaseAwaitedDelivery(deliveryMutationId);
            }
        }
    }

    if (params.flushOnReady !== false) {
        void ready.then(() => {
            if (mutations.length > 0) {
                return flush('startup');
            }
            return undefined;
        }).catch((error) => {
            logger.infoFile('[API] Durable session mutation startup flush failed', {
                sessionId: params.sessionId,
                error: serializeAxiosErrorForLog(error),
            });
        });
    }

    return {
        async enqueueAcceptedPendingSettlement(operation) {
            await ready;
            if (closed || operation.signal.aborted) return;
            const settled = new Promise<void>((resolve, reject) => {
                const finish = (error?: unknown) => {
                    operation.signal.removeEventListener('abort', onAbort);
                    if (error === undefined) resolve();
                    else reject(error);
                };
                const onAbort = () => {
                    finish();
                    void flush('enqueue').catch(error => logger.infoFile('[API] Failed to retire canceled Pending settlement', {
                        sessionId: params.sessionId, localId: operation.localId, error: serializeAxiosErrorForLog(error),
                    }));
                };
                const admission = persistInFlight.catch(() => undefined).then(() => {
                    if (closed || operation.signal.aborted) { finish(); return; }
                    mutations.push({
                        kind: 'accepted_pending_settlement', mutationId: `accepted-pending-settlement:${operation.localId}`,
                        payload: operation, attempts: 0, nextAttemptAt: 0, finish,
                    });
                    operation.signal.addEventListener('abort', onAbort, { once: true });
                    void flush('enqueue').catch(error => logger.infoFile('[API] Accepted Pending settlement outbox flush failed', {
                        sessionId: params.sessionId,
                        localId: operation.localId,
                        error: serializeAxiosErrorForLog(error),
                    }));
                });
                persistInFlight = admission;
                void admission.catch(finish);
            });
            await settled;
        },
        async enqueueStopHold(mutation) {
            if (mutation.sessionId !== params.sessionId) throw new Error('Stop hold belongs to another Session');
            const result = await enqueue({ kind: 'daemon_session_stop_hold', mutationId: mutation.hold.requestId,
                payload: mutation, createdAt: mutation.hold.requestedAtMs, attempts: 0, nextAttemptAt: 0 },
            { awaitFlush: false, retainOnPersistenceFailure: false });
            if (!result.persisted) throw new Error('Stop hold journal admission failed');
        },
        hasPendingStopHold: () => mutations.some(mutation => mutation.kind === 'daemon_session_stop_hold')
            || inFlightMutations.some(mutation => mutation.kind === 'daemon_session_stop_hold'),
        async hasPendingTranscriptMessage(matches) {
            await ready;
            const matchesAppend = (mutation: OutboxMutation) =>
                mutation.kind === 'transcript_message_append' && matches(mutation.payload);
            return mutations.some(matchesAppend) || inFlightMutations.some(matchesAppend);
        },
        async enqueueAgentStateRequestSettlement(mutation, onPersisted) {
            if (mutation.sessionId !== params.sessionId) throw new Error('Request settlement belongs to another Session');
            return await enqueue({ kind: 'agent_state_request_settlement', mutationId: mutation.mutationId,
                payload: mutation, createdAt: Date.now(), attempts: 0, nextAttemptAt: 0 }, { awaitFlush: true, onPersisted });
        },
        async enqueueSessionTurnMutation(mutation, options) {
            const result = await enqueue(createQueuedSessionTurnMutation(mutation), {
                awaitFlush: options?.awaitDelivery,
                onPersisted: options?.onPersisted,
                beginDeliverySignal: options?.beginDeliverySignal,
            });
            if (!options?.awaitDelivery) return;
            if (!result.delivered) {
                options.beginDeliverySignal?.throwIfAborted();
                throw new Error('Accepted Turn has not been acknowledged by Home');
            }
            if (mutation.action === 'begin' && result.beginApplied !== true) throw new SessionTurnPublicationRejectedError();
        },
        async enqueueSessionEnd(mutation) {
            await enqueue(createQueuedSessionEndMutation(mutation));
        },
        async enqueueTranscriptMessage(mutation, opts) {
            const { whenCommitted, ...result } = await enqueue(createQueuedTranscriptMessage(mutation), {
                // Recovered history and independent child output need local custody.
                // The journal still owns delivery after local admission.
                awaitFlush: (opts?.awaitDelivery !== false && mutation.provenance?.source !== 'sidechain'
                    && mutation.provenance.source !== 'history')
                    || opts?.admission?.requireDelivery === true,
                ...(opts?.admission === undefined ? {} : { admission: opts.admission }),
                ...(opts?.observeCommitSignal === undefined ? {} : { observeCommitSignal: opts.observeCommitSignal }),
                ...(opts?.retainOnPersistenceFailure === undefined ? {} : { retainOnPersistenceFailure: opts.retainOnPersistenceFailure }),
            });
            return {
                ...result,
                ...(result.persisted ? { localId: mutation.localId } : {}),
                ...(whenCommitted ? { whenCommitted: whenCommitted.then(commit => commit
                    ? { ...commit, localId: mutation.localId } : null) } : {}),
            };
        },
        async enqueueVoiceAgentTranscriptTurn(mutation) {
            const result = await enqueue(createQueuedVoiceAgentTranscriptTurn(mutation));
            return { persisted: result.persisted, delivered: result.delivered };
        },
        async enqueueRegisteredSessionStateFieldMutation(mutation) {
            await enqueue(createQueuedRegisteredSessionStateFieldMutation(mutation));
        },
        async enqueueRegisteredSessionStateFieldMutationAndWaitForDelivery(mutation, opts) {
            const queued = createQueuedRegisteredSessionStateFieldMutation(mutation);
            const waiter = registerRegisteredFieldWaiter(queued.mutationId, opts?.signal);
            await enqueue(queued, {
                registeredFieldSettlementGroup: waiter.group,
                rejectRegisteredFieldAdmission: waiter.rejectAdmission,
            });
            // Admission retains durable custody and starts delivery. The exact waiter
            // owns the caller's acknowledgement lifetime independently of that flush.
            const settlement = await waiter.promise;
            return typeof settlement === 'string' ? { status: settlement } : settlement;
        },
        async setSessionSyncPendingInputServerContract(result, opts) {
            await ready;
            if (closed) return;
            const previous = sessionSyncPendingInputServerContractResult;
            sessionSyncPendingInputServerContractResult = result;
            const runtimeActivityChanged = previous?.mode !== result.mode
                && (supportsRuntimeActivityV2(result) || result.runtimeActivity === 'legacy');
            const transcriptMode = result.transcriptTransport.mode;
            const transcriptObservationsActivated = previous?.transcriptTransport.mode !== transcriptMode
                && (transcriptMode === 'session_transcript_observation_v1' || transcriptMode === 'session_transcript_observation_v2');
            if (opts?.flush !== false && (runtimeActivityChanged || transcriptObservationsActivated)) {
                await flush('connection_contract');
            }
        },
        readRuntimeActivitySnapshotTail() {
            return runtimeActivityTail;
        },
        async waitForRuntimeActivitySnapshotTailChange(sequence, signal) {
            await ready;
            if (runtimeActivityTail.sequence !== sequence) return true;
            if (signal?.aborted) return false;
            return await new Promise<boolean>((resolve) => {
                let settled = false;
                const onChanged = (): void => finish(true);
                const onAbort = (): void => finish(false);
                const finish = (changed: boolean): void => {
                    if (settled) return;
                    settled = true;
                    runtimeActivityTailWaiters.delete(onChanged);
                    signal?.removeEventListener('abort', onAbort);
                    resolve(changed);
                };
                runtimeActivityTailWaiters.add(onChanged);
                signal?.addEventListener('abort', onAbort, { once: true });
                if (runtimeActivityTail.sequence !== sequence) finish(true);
            });
        },
        async awaitReady() {
            await ready;
        },
        flush,
        isDrained,
        async close() {
            closed = true;
            for (const mutation of mutations) {
                if (!isDurableMutation(mutation)) mutation.finish();
            }
            for (const mutationId of [...awaitedDeliveryListeners.keys()]) notifyAwaitedDelivery(mutationId);
            clearRetryTimer();
            await ready;
            await flush('flush');
            clearRetryTimer();
            if (mutations.length > 0 || inFlightMutations.length > 0) {
                await persist();
            }
            // Everything this outbox owed the disk is now on it. Seal so a
            // late delivery or retry cannot write the Session back.
            durableWritesSealed = true;
            await persistInFlight.catch(() => undefined);
        },
    };
}
