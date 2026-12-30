import { logger } from '@/ui/logger';
import {
    SessionTranscriptObservationProvenanceV1Schema,
    type SessionRuntimeActivityProjection,
    type SessionRuntimeActivitySnapshot,
} from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { serializeAxiosErrorForLog } from '@/api/client/serializeAxiosErrorForLog';
import { isAuthenticationError } from '@/api/client/httpStatusError';
import { Future } from '@/utils/future';

import {
    resolveSessionMutationMaxAttempts,
    resolveSessionMutationRetryDelayMs,
    resolveSessionMutationTranscriptFlushBatchLimit,
} from './sessionMutationBackoff';
import {
    appendSessionMutationDeadLetters,
    createSessionMutationDeadLetterEntry,
    loadSessionMutationOutbox,
    parseQueuedSessionMutation,
    recoverAuthoritativeSessionMutationDeadLetters,
    SESSION_MUTATION_DEAD_LETTER_RECOVERY_BATCH_LIMIT,
    resolveSessionMutationJournalPaths,
    saveSessionMutationOutbox,
    type SessionMutationJournalAdmission,
    type SessionMutationJournalCustody,
    type SessionMutationJournalPaths,
    type SessionMutationPersistenceContext,
} from './sessionMutationPersistence';
import { deliverSessionTurnMutation, type UnsupportedSessionTurnMutationDiagnostic } from './deliverSessionTurnMutation';
import {
    deliverTranscriptMessageMutation,
    deliverTranscriptMessageMutationToReleasedServerV021,
} from './deliverTranscriptMessageMutation';
import { deliverRuntimeActivitySnapshot } from './deliverRuntimeActivitySnapshot';
import {
    createDeliveryDiagnostic,
    deadLetterDependentMutations,
    shouldDeadLetterFailedMutation,
    type SessionMutationDeliveryOutcome,
} from './sessionMutationOutboxFailureHandling';
import { withSessionMutationDeliverySlot } from './sessionMutationDeliveryLimiter';
import type {
    AgentStateRequestSettlementMutationV1,
    QueuedSessionMutation,
    RuntimeActivitySnapshotMutationV1,
    SessionTurnMutationV1,
    TranscriptMessageAppendMutationV1,
} from './sessionMutationTypes';
import {
    hasSameTranscriptMessageAppendMutationProvenance,
    isRecoveredHistorySessionMutation,
    resolveTranscriptMessageAppendMutationId,
    validateTranscriptMessageAppendMutationProvenance,
} from './sessionMutationTypes';
import type { SessionMutationDeadLetterEntry } from './sessionMutationPersistence';
import {
    isAuthoritativeSessionMutation,
    isAuthoritativeSessionMutationKind,
} from './sessionMutationDurabilityPolicy';
import {
    supportsRuntimeActivityV2,
    type SessionSyncPendingInputServerContractResult,
} from '@/api/clientCompatibility/sessionSyncPendingInputServerContract';

export type SessionMutationSocket = {
    connected?: boolean;
    emit: (event: string, ...args: unknown[]) => unknown;
    emitWithAck: (event: string, ...args: unknown[]) => Promise<unknown>;
    timeout?: (ms: number) => SessionMutationSocket;
};

export type SessionMutationEnqueueResult = Readonly<{
    persisted: boolean;
    delivered: boolean;
}>;

export class SessionMutationJournalAdmissionBlockedError extends Error {
    override readonly cause: unknown;

    constructor(cause: unknown) {
        super(cause instanceof Error ? cause.message : String(cause));
        this.name = 'SessionMutationJournalAdmissionBlockedError';
        this.cause = cause;
    }
}

export type RuntimeActivitySnapshotTail = Readonly<{
    sequence: number;
    custody: Readonly<{
        identity: Readonly<{
            mutationKey: string;
            admissionOrder: number;
        }>;
        value: SessionRuntimeActivitySnapshot;
    }> | null;
    settlement: Readonly<{
        identity: Readonly<{
            mutationKey: string;
            admissionOrder: number;
        }>;
        desiredValue: SessionRuntimeActivitySnapshot;
        result: 'applied' | 'unchanged';
        committedProjection: SessionRuntimeActivityProjection;
        committedRevision: number;
    }> | null;
}>;

type QueuedTranscriptMessage = Extract<QueuedSessionMutation, { kind: 'transcript_message_append' }>;
type TranscriptCommit = Readonly<{ committedSequence: number }>;
type TranscriptCommitObserver = Readonly<{
    intentOrder: number;
    settle: (commit: TranscriptCommit | null) => void;
}>;
type LiveTranscriptAdmission = Readonly<{
    mutation: TranscriptMessageAppendMutationV1;
    observeCommitSignal?: AbortSignal;
}>;

export type AcceptedPendingSettlementDeliveryOutcome =
    | Readonly<{ status: 'finished' }>
    | Extract<SessionMutationDeliveryOutcome, { status: 'retryable' }>;

type AcceptedPendingSettlementDelivery = Readonly<{
    localId: string;
    signal: AbortSignal;
    readPrerequisite: () => 'connection' | Readonly<{ turnId: string | null }> | null;
    deliver: () => Promise<AcceptedPendingSettlementDeliveryOutcome>;
    finish: () => void;
}>;

type QueuedAcceptedPendingSettlement = Readonly<{
    kind: 'accepted_pending_settlement';
    mutationId: string;
    payload: AcceptedPendingSettlementDelivery & Readonly<{ sessionId: string }>;
    createdAt: number;
    attempts: number;
    nextAttemptAt: number;
}>;

export type OutboxMutation = QueuedSessionMutation | QueuedAcceptedPendingSettlement;

function isDurableMutation(mutation: OutboxMutation): mutation is QueuedSessionMutation {
    return mutation.kind !== 'accepted_pending_settlement';
}

function isRequiredTurnBegin(mutation: OutboxMutation, turnId: string | null): boolean {
    return turnId !== null && mutation.kind === 'session_turn'
        && mutation.payload.action === 'begin' && mutation.payload.turnId === turnId;
}

function readBlockingTurn(mutation: QueuedAcceptedPendingSettlement): string | null | undefined {
    const prerequisite = mutation.payload.readPrerequisite();
    return prerequisite === null ? undefined : prerequisite === 'connection' ? null : prerequisite.turnId;
}

export type SessionMutationOutbox = Readonly<{
    enqueueAcceptedPendingSettlement(operation: AcceptedPendingSettlementDelivery): Promise<void>;
    enqueueAgentStateRequestSettlement(mutation: AgentStateRequestSettlementMutationV1): Promise<SessionMutationEnqueueResult>;
    enqueueSessionTurn(mutation: SessionTurnMutationV1): Promise<void>;
    enqueueTranscriptMessage(
        mutation: TranscriptMessageAppendMutationV1,
        options?: Readonly<{ awaitDelivery?: boolean; observeCommitSignal?: AbortSignal }>,
    ): Promise<SessionMutationEnqueueResult & Readonly<{ whenCommitted?: Promise<TranscriptCommit | null> }>>;
    /** onRetained receives commit receipts for the queued observations before their durable save. */
    enqueueLiveTranscriptMessages(
        batch: readonly LiveTranscriptAdmission[],
        onRetained: (commits: readonly (Promise<TranscriptCommit | null> | undefined)[]) => void,
    ): Promise<boolean>;
    enqueueRecoveredTranscriptMessages(mutations: readonly TranscriptMessageAppendMutationV1[]): Promise<boolean>;
    enqueueRuntimeActivitySnapshot(mutation: RuntimeActivitySnapshotMutationV1): Promise<Readonly<{
        persisted: boolean;
        delivered: boolean;
    }>>;
    setSessionSyncPendingInputServerContract(
        result: SessionSyncPendingInputServerContractResult,
    ): Promise<void>;
    readRuntimeActivitySnapshotTail(): RuntimeActivitySnapshotTail;
    waitForRuntimeActivitySnapshotTailChange(sequence: number, signal?: AbortSignal): Promise<boolean>;
    awaitReady(): Promise<void>;
    flush(reason: 'connect' | 'timer' | 'flush' | 'startup' | 'enqueue'): Promise<void>;
    close(): Promise<void>;
}>;

export type SessionMutationJournal = SessionMutationOutbox & Readonly<{
    enqueueSessionTurnDurably(mutation: SessionTurnMutationV1): Promise<SessionMutationEnqueueResult>;
}>;

type SessionMutationOutboxInstance = Omit<SessionMutationOutbox, 'enqueueSessionTurn'> & Readonly<{
    enqueueSessionTurn(mutation: SessionTurnMutationV1): Promise<SessionMutationEnqueueResult>;
}>;

type SessionMutationDeliveryFailure = Readonly<{
    mutationId: string;
    mutationKind: OutboxMutation['kind'];
    reason: string;
}>;

/** One persistent blocker or the authoritative mutations quarantined in one committed flush. */
export type SessionMutationDeliveryIssue = Readonly<{
    disposition: 'blocking' | 'dropped';
    mutations: readonly [SessionMutationDeliveryFailure, ...SessionMutationDeliveryFailure[]];
}>;

export type CreateSessionMutationOutboxParams = Readonly<{
    token: string;
    sessionId: string;
    getSocket: () => SessionMutationSocket;
    requestReconnect: (reason: string) => void;
    onSessionTurnDelivered?: (mutation: SessionTurnMutationV1) => void;
    deliverAgentStateRequestSettlement?: (mutation: AgentStateRequestSettlementMutationV1) => Promise<SessionMutationDeliveryOutcome>;
    onAuthoritativeMutationDeliveryIssue?: (issue: SessionMutationDeliveryIssue) => void;
}>;

export type CreateSessionMutationJournalParams = Readonly<{
    custody: SessionMutationJournalCustody;
    sessionId: string;
    paths: SessionMutationJournalPaths;
    admission: SessionMutationJournalAdmission;
    token: string;
    getSocket: () => SessionMutationSocket;
    requestReconnect: (reason: string) => void;
    onSessionTurnDelivered?: (mutation: SessionTurnMutationV1) => void;
    deliverAgentStateRequestSettlement?: (mutation: AgentStateRequestSettlementMutationV1) => Promise<SessionMutationDeliveryOutcome>;
    deliverRuntimeActivitySnapshot?: (
        mutation: RuntimeActivitySnapshotMutationV1,
    ) => Promise<SessionMutationDeliveryOutcome>;
    onAuthoritativeMutationDeliveryIssue?: (issue: SessionMutationDeliveryIssue) => void;
}>;

type SessionMutationOutboxSharedEntry = Readonly<{
    outbox: SessionMutationOutboxInstance;
    handles: Map<symbol, CreateSessionMutationJournalParams>;
    sessionId: string;
    custody: SessionMutationJournalCustody;
    deadLetterPath: string;
}>;

const sharedSessionMutationOutboxes = new Map<string, SessionMutationOutboxSharedEntry>();

const loggedUnsupportedSessionTurnMutationDiagnostics = new Set<string>();

function readDeliveryErrorCode(error: unknown): string | null {
    const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined;
    return typeof code === 'string' && code.length > 0 ? code : null;
}

function readDeliveryIssueReason(diagnostic?: Readonly<Record<string, unknown>>, fallback = 'unknown'): string {
    for (const key of ['errorCode', 'reason'] as const) {
        const value = diagnostic?.[key];
        if (typeof value === 'string' && value.length > 0) return value;
    }
    return fallback;
}

function resolveReleasedServerParkedMutation(
    mutation: OutboxMutation,
    serverContract: SessionSyncPendingInputServerContractResult | null,
): 'turn' | 'recovered_history' | null {
    if (serverContract?.pendingInput === 'released_server_v0_2_1'
        && mutation.kind === 'transcript_message_append' && isRecoveredHistorySessionMutation(mutation)) {
        return 'recovered_history';
    }
    return mutation.kind === 'session_turn' && serverContract?.mode === 'released_server_v0_2_1'
        ? 'turn'
        : null;
}

function createQueuedSessionTurn(mutation: SessionTurnMutationV1): Extract<QueuedSessionMutation, { kind: 'session_turn' }> {
    const now = Date.now();
    return {
        kind: 'session_turn',
        mutationId: mutation.mutationId,
        payload: mutation,
        createdAt: now,
        attempts: 0,
        nextAttemptAt: 0,
    };
}

function selectActiveOutboxHandle(
    handles: Map<symbol, CreateSessionMutationJournalParams>,
): CreateSessionMutationJournalParams {
    const allHandles = [...handles.values()];
    const connectedHandle = allHandles.find((handle) => {
        try {
            return handle.getSocket().connected === true;
        } catch {
            return false;
        }
    });
    return connectedHandle ?? allHandles[allHandles.length - 1];
}

export function createSessionMutationOutbox(params: CreateSessionMutationOutboxParams): SessionMutationOutbox {
    return createSessionMutationJournal({
        ...params,
        custody: 'runtime',
        paths: resolveSessionMutationJournalPaths({
            activeServerDir: configuration.activeServerDir,
            sessionId: params.sessionId,
            custody: 'runtime',
        }),
        admission: parseQueuedSessionMutation,
        deliverRuntimeActivitySnapshot: async (mutation) => await deliverRuntimeActivitySnapshot({
            socket: params.getSocket(),
            mutation,
        }),
    });
}

export function createSessionMutationJournal(params: CreateSessionMutationJournalParams): SessionMutationJournal {
    const outboxPath = params.paths.queuePath;
    let shared = sharedSessionMutationOutboxes.get(outboxPath);
    if (shared && (
        shared.sessionId !== params.sessionId
        || shared.custody !== params.custody
        || shared.deadLetterPath !== params.paths.deadLetterPath
    )) {
        throw new Error('Session mutation journal path is already owned by different custody facts');
    }
    if (!shared) {
        const handles = new Map<symbol, CreateSessionMutationJournalParams>();
        const adapterParams: CreateSessionMutationJournalParams = {
            get token() {
                return selectActiveOutboxHandle(handles).token;
            },
            sessionId: params.sessionId,
            custody: params.custody,
            paths: params.paths,
            admission: params.admission,
            deliverAgentStateRequestSettlement: async (mutation) => {
                const capable = new Map([...handles].filter(([, handle]) => handle.deliverAgentStateRequestSettlement));
                if (capable.size === 0) throw new Error('Request settlement delivery unavailable');
                const handle = selectActiveOutboxHandle(capable);
                if (!handle.deliverAgentStateRequestSettlement) throw new Error('Request settlement delivery unavailable');
                return await handle.deliverAgentStateRequestSettlement(mutation);
            },
            deliverRuntimeActivitySnapshot: async (mutation) => {
                const candidateHandles = [...handles.values()].filter((handle) => (
                    handle.deliverRuntimeActivitySnapshot !== undefined
                ));
                const selected = candidateHandles.find((handle) => {
                    try {
                        return handle.getSocket().connected === true;
                    } catch {
                        return false;
                    }
                }) ?? candidateHandles[candidateHandles.length - 1];
                if (!selected?.deliverRuntimeActivitySnapshot) {
                    return { status: 'retryable', reason: 'runtime_activity_snapshot_delivery_unavailable' };
                }
                return await selected.deliverRuntimeActivitySnapshot(mutation);
            },
            getSocket: () => selectActiveOutboxHandle(handles).getSocket(),
            onAuthoritativeMutationDeliveryIssue: (issue) => {
                const reporting = new Map([...handles].filter(([, handle]) => handle.onAuthoritativeMutationDeliveryIssue));
                if (reporting.size === 0) return;
                try {
                    selectActiveOutboxHandle(reporting).onAuthoritativeMutationDeliveryIssue?.(issue);
                } catch (error) {
                    logger.infoFile('[API] Session mutation delivery issue observer failed', {
                        sessionId: params.sessionId,
                        mutationId: issue.mutations[0].mutationId,
                        error: serializeAxiosErrorForLog(error),
                    });
                }
            },
            onSessionTurnDelivered: (mutation) => {
                for (const handle of handles.values()) {
                    try {
                        handle.onSessionTurnDelivered?.(mutation);
                    } catch (error) {
                        logger.infoFile('[API] Session turn delivery observer failed after publication', {
                            sessionId: params.sessionId,
                            turnId: mutation.turnId,
                            mutationId: mutation.mutationId,
                            error: serializeAxiosErrorForLog(error),
                        });
                    }
                }
            },
            requestReconnect: (reason) => {
                for (const handle of handles.values()) {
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
        };
        shared = {
            handles,
            outbox: createSessionMutationOutboxInstance(adapterParams),
            sessionId: params.sessionId,
            custody: params.custody,
            deadLetterPath: params.paths.deadLetterPath,
        };
        sharedSessionMutationOutboxes.set(outboxPath, shared);
    }

    const handleId = Symbol(params.sessionId);
    let handleClosed = false;
    const sharedEntry = shared;
    sharedEntry.handles.set(handleId, params);
    const closeHandle = async () => {
        if (handleClosed) return;
        handleClosed = true;
        const current = sharedSessionMutationOutboxes.get(outboxPath);
        if (!current) return;
        if (current.handles.size === 1 && current.handles.has(handleId)) {
            sharedSessionMutationOutboxes.delete(outboxPath);
            try {
                await current.outbox.close();
            } finally {
                current.handles.delete(handleId);
            }
            return;
        }
        current.handles.delete(handleId);
        if (current.handles.size > 0) return;
        sharedSessionMutationOutboxes.delete(outboxPath);
        await current.outbox.close();
    };
    const enqueueIfOpen = async <T>(enqueue: () => Promise<T>, fallback: T): Promise<T> => {
        if (handleClosed) return fallback;
        return await enqueue();
    };

    return {
        enqueueAcceptedPendingSettlement: async (operation) => {
            if (handleClosed) operation.finish();
            else await sharedEntry.outbox.enqueueAcceptedPendingSettlement(operation);
        },
        enqueueAgentStateRequestSettlement: async (mutation) => await enqueueIfOpen(
            () => sharedEntry.outbox.enqueueAgentStateRequestSettlement(mutation),
            { persisted: false, delivered: false },
        ),
        enqueueSessionTurn: async (mutation) => {
            await enqueueIfOpen(
                () => sharedEntry.outbox.enqueueSessionTurn(mutation),
                { persisted: false, delivered: false },
            );
        },
        enqueueSessionTurnDurably: async (mutation) => await enqueueIfOpen(
            () => sharedEntry.outbox.enqueueSessionTurn(mutation),
            { persisted: false, delivered: false },
        ),
        enqueueTranscriptMessage: async (mutation, options) => await enqueueIfOpen(
            () => sharedEntry.outbox.enqueueTranscriptMessage(mutation, options),
            { persisted: false, delivered: false },
        ),
        enqueueLiveTranscriptMessages: async (batch, onRetained) => await enqueueIfOpen(
            () => sharedEntry.outbox.enqueueLiveTranscriptMessages(batch, onRetained), false,
        ),
        enqueueRecoveredTranscriptMessages: async (mutations) => await enqueueIfOpen(
            () => sharedEntry.outbox.enqueueRecoveredTranscriptMessages(mutations),
            false,
        ),
        enqueueRuntimeActivitySnapshot: async (mutation) => await enqueueIfOpen(
            () => sharedEntry.outbox.enqueueRuntimeActivitySnapshot(mutation),
            { persisted: false, delivered: false },
        ),
        setSessionSyncPendingInputServerContract: async (result) => {
            if (handleClosed) return;
            await sharedEntry.outbox.setSessionSyncPendingInputServerContract(result);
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
        flush: async (reason) => {
            if (handleClosed) return;
            await sharedEntry.outbox.flush(reason);
        },
        close: closeHandle,
    };
}

function createQueuedTranscriptMessage(
    mutation: TranscriptMessageAppendMutationV1,
    intentOrder: number,
): QueuedTranscriptMessage {
    validateTranscriptMessageAppendMutationProvenance({
        sessionId: mutation.sessionId,
        provenance: mutation.provenance,
    });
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
        intentOrder,
        createdAt: now,
        attempts: 0,
        nextAttemptAt: 0,
    };
}

function createQueuedRuntimeActivitySnapshot(
    mutation: RuntimeActivitySnapshotMutationV1,
    admissionOrder: number,
): Extract<QueuedSessionMutation, { kind: 'runtime_activity_snapshot' }> {
    return {
        kind: 'runtime_activity_snapshot',
        mutationId: mutation.mutationId,
        payload: mutation,
        admissionOrder,
        createdAt: Date.now(),
        attempts: 0,
        nextAttemptAt: 0,
    };
}

function readTranscriptSidechain(mutation: OutboxMutation): string | null | undefined {
    if (mutation.kind !== 'transcript_message_append') return undefined;
    return mutation.payload.sidechainId ?? null;
}

function readTranscriptCoalesceKey(mutation: OutboxMutation): string | null {
    if (mutation.kind !== 'transcript_message_append') return null;
    return resolveTranscriptMessageAppendMutationId({
        sessionId: mutation.payload.sessionId,
        localId: mutation.payload.localId,
    });
}

function readQueuedMutationCoalesceKey(mutation: OutboxMutation): string | null {
    const transcriptKey = readTranscriptCoalesceKey(mutation);
    if (transcriptKey) return transcriptKey;
    if (mutation.kind === 'runtime_activity_snapshot') {
        return mutation.mutationId;
    }
    return null;
}

function readTranscriptUpdatedAt(mutation: OutboxMutation): number {
    if (mutation.kind !== 'transcript_message_append') return Number.NEGATIVE_INFINITY;
    return Number.isFinite(mutation.payload.updatedAt) ? mutation.payload.updatedAt : mutation.createdAt;
}

function readTranscriptIntentOrder(mutation: OutboxMutation): number | null {
    if (mutation.kind !== 'transcript_message_append') return null;
    return typeof mutation.intentOrder === 'number'
        && Number.isSafeInteger(mutation.intentOrder)
        && mutation.intentOrder > 0
        ? mutation.intentOrder
        : null;
}

function shouldReplaceCoalescedMutation(existing: OutboxMutation, next: OutboxMutation): boolean {
    if (existing.kind === 'session_turn' && next.kind === 'session_turn') {
        // A turn mutation id identifies one immutable observation. Marker replay may
        // reconstruct the same deterministic id after the row was persisted; retain
        // the first accepted payload instead of silently changing its receipt identity.
        return false;
    }
    if (existing.kind === 'transcript_message_append' && next.kind === 'transcript_message_append') {
        const existingIntentOrder = readTranscriptIntentOrder(existing);
        const nextIntentOrder = readTranscriptIntentOrder(next);
        if (nextIntentOrder !== null) {
            return existingIntentOrder === null || nextIntentOrder >= existingIntentOrder;
        }
        if (existingIntentOrder !== null) return false;
        return readTranscriptUpdatedAt(next) >= readTranscriptUpdatedAt(existing);
    }
    if (existing.kind === 'runtime_activity_snapshot' && next.kind === 'runtime_activity_snapshot') {
        return next.admissionOrder > existing.admissionOrder;
    }
    return true;
}

function assertTranscriptCoalescingCompatibleWithCandidate(
    mutation: OutboxMutation,
    existing: OutboxMutation | undefined,
): void {
    if (mutation.kind !== 'transcript_message_append') return;
    if (!existing || existing.kind !== 'transcript_message_append') return;
    if (existing.payload.localId !== mutation.payload.localId) {
        throw new Error('Cannot coalesce distinct transcript localIds under the same journal key');
    }
    const nextSidechainId = readTranscriptSidechain(mutation);
    if (readTranscriptSidechain(existing) !== nextSidechainId) {
        throw new Error('Cannot coalesce transcript snapshot with reused localId across different sidechains');
    }
    if (!hasSameTranscriptMessageAppendMutationProvenance(existing.payload, mutation.payload)) {
        throw new Error('Cannot coalesce transcript snapshot across different causal provenance');
    }
}

function assertTranscriptCoalescingCompatible(
    mutation: OutboxMutation,
    queued: readonly OutboxMutation[],
): void {
    if (mutation.kind !== 'transcript_message_append') return;
    const nextCoalesceKey = readTranscriptCoalesceKey(mutation);
    const existing = queued.find((candidate) => (
        readTranscriptCoalesceKey(candidate) === nextCoalesceKey
        && candidate.kind === 'transcript_message_append'
    ));
    assertTranscriptCoalescingCompatibleWithCandidate(mutation, existing);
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

function mergeOutboxMutations(
    earlier: readonly OutboxMutation[],
    later: readonly OutboxMutation[],
    validateTranscriptProvenance = false,
    superseded?: (mutation: QueuedTranscriptMessage) => void,
): OutboxMutation[] {
    const merged = [...earlier];
    const indexByCoalesceKey = new Map<string, number>();
    const indexByMutationId = new Map<string, number>();

    for (let index = 0; index < merged.length; index += 1) {
        const queued = merged[index];
        const coalesceKey = readQueuedMutationCoalesceKey(queued);
        if (coalesceKey && !indexByCoalesceKey.has(coalesceKey)) {
            indexByCoalesceKey.set(coalesceKey, index);
        }
        if (!indexByMutationId.has(queued.mutationId)) {
            indexByMutationId.set(queued.mutationId, index);
        }
    }

    for (const mutation of later) {
        const mutationCoalesceKey = readQueuedMutationCoalesceKey(mutation);
        const existingIndex = mutationCoalesceKey
            ? indexByCoalesceKey.get(mutationCoalesceKey)
            : indexByMutationId.get(mutation.mutationId);
        if (existingIndex !== undefined) {
            const existing = merged[existingIndex];
            if (validateTranscriptProvenance) assertTranscriptCoalescingCompatibleWithCandidate(mutation, existing);
            const shouldReplace = shouldReplaceCoalescedMutation(existing, mutation);
            if (superseded && existing.kind === 'transcript_message_append' && mutation.kind === 'transcript_message_append'
                && readTranscriptIntentOrder(existing) !== readTranscriptIntentOrder(mutation)) {
                superseded(shouldReplace ? existing : mutation);
            }
            if (shouldReplace) {
                if (
                    existing.mutationId !== mutation.mutationId
                    && indexByMutationId.get(existing.mutationId) === existingIndex
                ) {
                    indexByMutationId.delete(existing.mutationId);
                }
                merged[existingIndex] = mutation;
                if (mutationCoalesceKey) {
                    indexByCoalesceKey.set(mutationCoalesceKey, existingIndex);
                }
                indexByMutationId.set(mutation.mutationId, existingIndex);
            }
        } else {
            const nextIndex = merged.length;
            merged.push(mutation);
            if (mutationCoalesceKey) {
                indexByCoalesceKey.set(mutationCoalesceKey, nextIndex);
            }
            indexByMutationId.set(mutation.mutationId, nextIndex);
        }
    }
    return merged;
}

function runtimeActivitySnapshotsEqual(
    left: SessionRuntimeActivitySnapshot,
    right: SessionRuntimeActivitySnapshot,
): boolean {
    return left.state === right.state
        && left.activeCount === right.activeCount;
}

function createSessionMutationOutboxInstance(params: CreateSessionMutationJournalParams): SessionMutationOutboxInstance {
    const persistenceContext: SessionMutationPersistenceContext = {
        custody: params.custody,
        sessionId: params.sessionId,
        paths: params.paths,
        parseQueuedMutation: params.admission,
    };
    let closed = false;
    let mutations: OutboxMutation[] = [];
    const queuedIndexByCoalesceKey = new Map<string, number>();
    const queuedIndexByMutationId = new Map<string, number>();

    function rebuildMutationIndexes(): void {
        queuedIndexByCoalesceKey.clear();
        queuedIndexByMutationId.clear();
        for (let index = 0; index < mutations.length; index += 1) {
            const queued = mutations[index];
            const coalesceKey = readQueuedMutationCoalesceKey(queued);
            if (coalesceKey && !queuedIndexByCoalesceKey.has(coalesceKey)) {
                queuedIndexByCoalesceKey.set(coalesceKey, index);
            }
            if (!queuedIndexByMutationId.has(queued.mutationId)) {
                queuedIndexByMutationId.set(queued.mutationId, index);
            }
        }
    }

    function setMutations(next: OutboxMutation[]): void {
        mutations = next;
        rebuildMutationIndexes();
    }

    function appendMutation(mutation: OutboxMutation, coalesceKey: string | null): void {
        const index = mutations.length;
        mutations.push(mutation);
        if (coalesceKey) queuedIndexByCoalesceKey.set(coalesceKey, index);
        queuedIndexByMutationId.set(mutation.mutationId, index);
    }

    function findQueuedMutationIndex(
        mutation: OutboxMutation,
        mutationCoalesceKey: string | null,
    ): number {
        const index = mutationCoalesceKey
            ? queuedIndexByCoalesceKey.get(mutationCoalesceKey)
            : queuedIndexByMutationId.get(mutation.mutationId);
        return index ?? -1;
    }
    let inFlightBatch: {
        batch: readonly OutboxMutation[];
        remaining: readonly OutboxMutation[];
        nextIndex: number;
    } | null = null;
    let flushInFlight: Promise<void> | null = null;
    let persistTail: Promise<void> = Promise.resolve();
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let loggedParkedRecoveredHistory = false;
    let loadedMutationsNeedPersist = false;
    // Set only when already-observed transcript output remains resident after its admission save failed.
    let mutationsNeedPersistBeforeDelivery = false;
    // This custody owner writes the dead-letter file while the outbox is live.
    let deadLetterRecoveryPending = true;
    let pendingEnqueuePersistenceCount = 0;
    const pendingEnqueuePersistenceWaiters = new Set<() => void>();
    let nextTranscriptIntentOrder = 1;
    const transcriptCommitObservers = new Map<string, Set<TranscriptCommitObserver>>();
    let nextRuntimeActivityAdmissionOrder: number | null = 1;
    let runtimeActivityAdmissionTail: Promise<void> = Promise.resolve();
    let runtimeActivitySnapshotInitialized = false;
    let sessionSyncPendingInputServerContract: SessionSyncPendingInputServerContractResult | null = null;
    let runtimeActivityTail: RuntimeActivitySnapshotTail = {
        sequence: 0,
        custody: null,
        settlement: null,
    };
    const runtimeActivityTailWaiters = new Set<() => void>();
    const reportedPersistentlyBlockingMutationIds = new Set<string>();

    function observeTranscriptCommit(mutation: QueuedTranscriptMessage, signal: AbortSignal) {
        const result = new Future<TranscriptCommit | null>();
        const cancel = () => observer.settle(null);
        const observer: TranscriptCommitObserver = {
            intentOrder: readTranscriptIntentOrder(mutation) ?? 0,
            settle: (commit) => {
                signal.removeEventListener('abort', cancel);
                const observers = transcriptCommitObservers.get(mutation.mutationId);
                if (observers?.delete(observer) && observers.size === 0) {
                    transcriptCommitObservers.delete(mutation.mutationId);
                }
                result.resolve(commit);
            },
        };
        if (signal.aborted) {
            cancel();
        } else {
            const observers = transcriptCommitObservers.get(mutation.mutationId) ?? new Set<TranscriptCommitObserver>();
            observers.add(observer);
            transcriptCommitObservers.set(mutation.mutationId, observers);
            signal.addEventListener('abort', cancel, { once: true });
        }
        return { promise: result.promise, cancel };
    }

    function settleTranscriptCommit(mutation: QueuedTranscriptMessage, commit: TranscriptCommit | null): void {
        const observers = transcriptCommitObservers.get(mutation.mutationId);
        if (!observers) return;
        const intentOrder = readTranscriptIntentOrder(mutation) ?? 0;
        for (const observer of observers) {
            if (observer.intentOrder < intentOrder) observer.settle(null);
            else if (observer.intentOrder === intentOrder) observer.settle(commit);
        }
    }

    function retireTranscriptCommit(mutation: QueuedTranscriptMessage): void {
        const observers = transcriptCommitObservers.get(mutation.mutationId);
        if (!observers) return;
        const order = readTranscriptIntentOrder(mutation);
        for (const observer of observers) {
            if (observer.intentOrder === order) observer.settle(null);
        }
    }

    function reportPersistentlyBlockingMutation(report: Readonly<{
        mutation: OutboxMutation;
        blockedMutations: readonly OutboxMutation[];
        diagnostic: Readonly<Record<string, unknown>>;
    }>): void {
        if (isDurableMutation(report.mutation) && !isAuthoritativeSessionMutation(report.mutation)) return;
        if (report.blockedMutations.length === 0) return;
        if (report.mutation.attempts < resolveSessionMutationMaxAttempts()) return;
        if (reportedPersistentlyBlockingMutationIds.has(report.mutation.mutationId)) return;

        let blockedMutationCount = 0;
        const blockedMutationKinds: Record<string, number> = {};
        for (const blocked of report.blockedMutations) {
            if (blocked.kind === 'runtime_activity_snapshot' || resolveReleasedServerParkedMutation(blocked, sessionSyncPendingInputServerContract)) {
                continue;
            }
            blockedMutationCount += 1;
            blockedMutationKinds[blocked.kind] = (blockedMutationKinds[blocked.kind] ?? 0) + 1;
        }
        if (blockedMutationCount === 0) return;
        reportedPersistentlyBlockingMutationIds.add(report.mutation.mutationId);

        const turn = report.mutation.kind === 'session_turn' ? report.mutation.payload : null;
        logger.infoFile(
            '[API] Authoritative session mutation remains queued and is blocking later mutations',
            {
                sessionId: report.mutation.payload.sessionId,
                mutationId: report.mutation.mutationId,
                mutationKind: report.mutation.kind,
                attempts: report.mutation.attempts,
                ageMs: Math.max(0, Date.now() - report.mutation.createdAt),
                ...(turn ? {
                    action: turn.action,
                    ...(turn.turnId ? { turnId: turn.turnId } : {}),
                    ...(turn.provider ? { provider: turn.provider } : {}),
                } : {}),
                ...report.diagnostic,
                blockedMutationCount,
                blockedMutationKinds,
                serverContractMode: sessionSyncPendingInputServerContract?.mode ?? 'unknown',
                runtimeActivityServerContract: sessionSyncPendingInputServerContract?.runtimeActivity ?? 'unknown',
                pendingInputServerContract: sessionSyncPendingInputServerContract?.pendingInput ?? 'unknown',
            },
        );
        params.onAuthoritativeMutationDeliveryIssue?.({
            disposition: 'blocking',
            mutations: [{
                mutationId: report.mutation.mutationId,
                mutationKind: report.mutation.kind,
                reason: readDeliveryIssueReason(report.diagnostic),
            }],
        });
    }

    function publishRuntimeActivityTail(next: Omit<RuntimeActivitySnapshotTail, 'sequence'>): void {
        runtimeActivityTail = {
            sequence: Math.min(Number.MAX_SAFE_INTEGER, runtimeActivityTail.sequence + 1),
            ...next,
        };
        for (const resolve of runtimeActivityTailWaiters) resolve();
        runtimeActivityTailWaiters.clear();
    }

    function readInFlightMutations(): OutboxMutation[] {
        if (!inFlightBatch) return [];
        return mergeOutboxMutations(
            inFlightBatch.remaining,
            inFlightBatch.batch.slice(inFlightBatch.nextIndex),
        );
    }

    function advanceInFlightBatch(nextIndex: number): void {
        if (!inFlightBatch) return;
        inFlightBatch.nextIndex = nextIndex;
    }
    async function recoverDeadLetteredAuthoritativeMutations(): Promise<void> {
        if (!deadLetterRecoveryPending) return;
        const recovered = await recoverAuthoritativeSessionMutationDeadLetters(
            persistenceContext,
            persist,
        );
        deadLetterRecoveryPending = recovered.length >= SESSION_MUTATION_DEAD_LETTER_RECOVERY_BATCH_LIMIT;
        if (recovered.length === 0) return;
        logger.debug('[API] Re-queued authoritative session mutations from dead letters', {
            sessionId: params.sessionId,
            recoveredCount: recovered.length,
        });
    }

    let quarantinedLoadedMutationCount = 0;
    let historyMigrationRequired = false;
    const loaded = loadSessionMutationOutbox(
        persistenceContext,
        (count) => { quarantinedLoadedMutationCount += count; },
        () => { historyMigrationRequired = true; },
    )
        .then(async (loaded) => {
            setMutations(mergeOutboxMutations([], loaded));
            const highestPersistedIntentOrder = mutations.reduce((highest, mutation) => (
                Math.max(highest, readTranscriptIntentOrder(mutation) ?? 0)
            ), 0);
            nextTranscriptIntentOrder = Math.min(Number.MAX_SAFE_INTEGER, highestPersistedIntentOrder + 1);
            const queuedRuntimeActivity = mutations.find((mutation) => mutation.kind === 'runtime_activity_snapshot');
            const highestRuntimeActivityAdmissionOrder = mutations.reduce((highest, mutation) => (
                mutation.kind === 'runtime_activity_snapshot'
                    ? Math.max(highest, mutation.admissionOrder)
                    : highest
            ), 0);
            nextRuntimeActivityAdmissionOrder = highestRuntimeActivityAdmissionOrder >= Number.MAX_SAFE_INTEGER
                ? null
                : highestRuntimeActivityAdmissionOrder + 1;
            if (queuedRuntimeActivity?.kind === 'runtime_activity_snapshot') {
                runtimeActivityTail = {
                    sequence: 1,
                    custody: {
                        identity: {
                            mutationKey: queuedRuntimeActivity.mutationId,
                            admissionOrder: queuedRuntimeActivity.admissionOrder,
                        },
                        value: queuedRuntimeActivity.payload.snapshot,
                    },
                    settlement: null,
                };
            }
            loadedMutationsNeedPersist = historyMigrationRequired || quarantinedLoadedMutationCount > 0
                || mutations.length !== loaded.length;
            if (loadedMutationsNeedPersist) {
                await persist();
                loadedMutationsNeedPersist = false;
            }
            await recoverDeadLetteredAuthoritativeMutations();
        })
        .catch((error) => {
            logger.infoFile('[API] Failed to load durable session mutation outbox', {
                sessionId: params.sessionId,
                error: serializeAxiosErrorForLog(error),
            });
            throw error;
        });

    async function persist(recovered?: readonly QueuedSessionMutation[]): Promise<void> {
        const runPersist = async () => {
            const queued = recovered ? mergeOutboxMutations(mutations, recovered) : mutations;
            const inFlight = readInFlightMutations();
            const persistedMutations = inFlight.length === 0
                ? queued
                : mergeOutboxMutations(inFlight, queued);
            await saveSessionMutationOutbox(persistenceContext, persistedMutations.filter(isDurableMutation));
            if (recovered) {
                // Admission can add live entries while the disk write is in flight.
                setMutations(mergeOutboxMutations(mutations, recovered));
            }
        };
        const persistPromise = persistTail.then(runPersist, runPersist);
        persistTail = persistPromise.catch(() => {});
        await persistPromise;
    }

    const ready = loaded;

    async function waitForPendingEnqueuePersistence(): Promise<void> {
        while (pendingEnqueuePersistenceCount > 0) {
            await new Promise<void>((resolve) => pendingEnqueuePersistenceWaiters.add(resolve));
        }
    }

    function finishPendingEnqueuePersistence(): void {
        pendingEnqueuePersistenceCount -= 1;
        if (pendingEnqueuePersistenceCount !== 0) return;
        for (const resolve of pendingEnqueuePersistenceWaiters) resolve();
        pendingEnqueuePersistenceWaiters.clear();
    }

    function clearRetryTimer(): void {
        if (!retryTimer) return;
        clearTimeout(retryTimer);
        retryTimer = null;
    }

    // When the next flush can act on a queued mutation, or null when none is deliverable.
    // Follows flush(): parked mutations and unsupported Activity snapshots wait for the server
    // contract, and every non-Activity mutation waits behind the first one still queued, so
    // only that head's retry time counts, not the never-attempted mutations behind it.
    function resolveNextActionableAttemptAt(now: number): number | null {
        let nextAttemptAt: number | null = null;
        let orderedHeadSeen = false;
        let requiredTurnBegin: string | null | undefined;
        for (const mutation of mutations) {
            if (resolveReleasedServerParkedMutation(mutation, sessionSyncPendingInputServerContract)) {
                continue;
            }
            if (mutation.kind === 'runtime_activity_snapshot') {
                if (
                    !runtimeActivitySnapshotInitialized
                    || !supportsRuntimeActivityV2(sessionSyncPendingInputServerContract)
                ) {
                    continue;
                }
            } else {
                if (!isDurableMutation(mutation) && mutation.payload.signal.aborted) continue;
                if (orderedHeadSeen) {
                    if (requiredTurnBegin === undefined || !isRequiredTurnBegin(mutation, requiredTurnBegin)) continue;
                    requiredTurnBegin = undefined;
                } else if (!isDurableMutation(mutation)) {
                    requiredTurnBegin = readBlockingTurn(mutation);
                    if (requiredTurnBegin !== undefined) {
                        orderedHeadSeen = true;
                        continue;
                    }
                }
                orderedHeadSeen = true;
            }
            const attemptAt = mutation.nextAttemptAt || now;
            nextAttemptAt = nextAttemptAt === null ? attemptAt : Math.min(nextAttemptAt, attemptAt);
        }
        return nextAttemptAt;
    }

    function scheduleRetry(minimumDelayMs = 0): void {
        if (closed || retryTimer || mutations.length === 0) return;
        const now = Date.now();
        const nextAttemptAt = resolveNextActionableAttemptAt(now) ?? now;
        const delayMs = Math.max(minimumDelayMs, 0, nextAttemptAt - now);
        retryTimer = setTimeout(() => {
            retryTimer = null;
            void flush('timer').catch((error) => {
                logger.debug('[API] Durable session mutation retry flush failed', {
                    sessionId: params.sessionId,
                    error: serializeAxiosErrorForLog(error),
                });
            });
        }, delayMs);
        retryTimer.unref?.();
    }

    async function deliver(mutation: QueuedSessionMutation): Promise<SessionMutationDeliveryOutcome> {
        if (mutation.kind === 'agent_state_request_settlement') {
            if (!params.deliverAgentStateRequestSettlement) {
                return { status: 'retryable', reason: 'request_settlement_delivery_unavailable' };
            }
            return await params.deliverAgentStateRequestSettlement(mutation.payload);
        }
        if (mutation.kind === 'session_turn') {
            const result = await deliverSessionTurnMutation({
                token: params.token,
                socket: params.getSocket(),
                mutation: mutation.payload,
            });
            if (result.status === 'unsupported_capability') {
                logUnsupportedSessionTurnMutationDiagnostic(result.diagnostic);
            }
            return result;
        }
        if (mutation.kind === 'transcript_message_append') {
            if (sessionSyncPendingInputServerContract?.pendingInput === 'released_server_v0_2_1') {
                return await deliverTranscriptMessageMutationToReleasedServerV021({
                    socket: params.getSocket(),
                    mutation: mutation.payload,
                });
            }
            return await deliverTranscriptMessageMutation({
                token: params.token,
                socket: params.getSocket(),
                mutation: mutation.payload,
            });
        }
        if (mutation.kind === 'runtime_activity_snapshot') {
            if (!params.deliverRuntimeActivitySnapshot) {
                return { status: 'retryable', reason: 'runtime_activity_snapshot_delivery_unavailable' };
            }
            return await params.deliverRuntimeActivitySnapshot(mutation.payload);
        }
        return { status: 'permanent_invalid_payload', reason: 'unsupported_session_mutation_kind' };
    }

    async function flush(reason: 'connect' | 'timer' | 'flush' | 'startup' | 'enqueue'): Promise<void> {
        await ready;
        if (closed && reason !== 'flush') return;
        if (flushInFlight) {
            await flushInFlight;
            if (reason !== 'timer') {
                await flush(reason);
            }
            return;
        }
        flushInFlight = (async () => {
            // The same flush owns recovery, preparation, delivery and dequeue. Each
            // asynchronous custody step can overlap a new admission, so check both sides.
            await waitForPendingEnqueuePersistence();
            if (reason === 'connect' || reason === 'flush') deadLetterRecoveryPending = true;
            await recoverDeadLetteredAuthoritativeMutations().catch((error) => {
                logger.debug('[API] Failed to recover dead-lettered authoritative session mutations', {
                    sessionId: params.sessionId,
                    error: serializeAxiosErrorForLog(error),
                });
            });
            await waitForPendingEnqueuePersistence();
            if (closed && reason !== 'flush') return;
            clearRetryTimer();
            if (mutationsNeedPersistBeforeDelivery) {
                await persist();
                mutationsNeedPersistBeforeDelivery = false;
            }
            const now = Date.now();
            let didChange = loadedMutationsNeedPersist;
            loadedMutationsNeedPersist = false;
            let shouldRequestReconnect = false;
            let runtimeActivitySettlementAfterPersist: RuntimeActivitySnapshotTail['settlement'] = null;
            let runtimeActivityRetirementAfterPersist: number | null = null;
            const remaining: OutboxMutation[] = [];
            const batch = mutations;
            setMutations([]);
            inFlightBatch = { batch, remaining, nextIndex: 0 };
            const deadLetters: SessionMutationDeadLetterEntry[] = [];
            const transcriptFlushBatchLimit = reason === 'flush'
                ? Number.POSITIVE_INFINITY
                : resolveSessionMutationTranscriptFlushBatchLimit();
            let transcriptDeliveriesThisFlush = 0;
            // Runtime activity is an independent projection. Preserve ordering for blocked
            // session-turn/transcript mutations, but still allow a later activity snapshot to
            // clear stale background activity.
            let earlierAuthoritativeMutationBlocked = false;
            let requiredTurnBegin: string | null | undefined;
            const refreshInFlightMutations = (nextIndex: number) => {
                advanceInFlightBatch(nextIndex);
            };
            for (let index = 0; index < batch.length; index += 1) {
                let mutation = batch[index];
                if (!isDurableMutation(mutation) && mutation.payload.signal.aborted) {
                    mutation.payload.finish();
                    refreshInFlightMutations(index + 1);
                    continue;
                }
                const parked = resolveReleasedServerParkedMutation(mutation, sessionSyncPendingInputServerContract);
                if (parked) {
                    if (parked === 'recovered_history' && !loggedParkedRecoveredHistory) {
                        loggedParkedRecoveredHistory = true;
                        logger.warnFile('[API] Recovered transcript history is queued until the relay supports transcript observations', {
                            sessionId: params.sessionId,
                        });
                    }
                    remaining.push(mutation);
                    refreshInFlightMutations(index + 1);
                    continue;
                }
                if (mutation.kind === 'runtime_activity_snapshot') {
                    if (!supportsRuntimeActivityV2(sessionSyncPendingInputServerContract)) {
                        if (sessionSyncPendingInputServerContract?.runtimeActivity === 'legacy') {
                            didChange = true;
                            runtimeActivityRetirementAfterPersist = mutation.admissionOrder;
                            refreshInFlightMutations(index + 1);
                            continue;
                        }
                        remaining.push(mutation);
                        refreshInFlightMutations(index + 1);
                        continue;
                    }
                }
                if (mutation.kind === 'runtime_activity_snapshot' && !runtimeActivitySnapshotInitialized) {
                    remaining.push(mutation);
                    refreshInFlightMutations(index + 1);
                    continue;
                }
                if (earlierAuthoritativeMutationBlocked && mutation.kind !== 'runtime_activity_snapshot') {
                    if (requiredTurnBegin === undefined || !isRequiredTurnBegin(mutation, requiredTurnBegin)) {
                        remaining.push(mutation);
                        refreshInFlightMutations(index + 1);
                        continue;
                    }
                    requiredTurnBegin = undefined;
                }
                if (!isDurableMutation(mutation)) {
                    const unpublishedTurn = readBlockingTurn(mutation);
                    if (unpublishedTurn !== undefined) {
                        requiredTurnBegin = unpublishedTurn;
                        earlierAuthoritativeMutationBlocked = true;
                        remaining.push(mutation);
                        refreshInFlightMutations(index + 1);
                        continue;
                    }
                }
                const shouldRedriveAuthoritative = (reason === 'connect' || reason === 'startup')
                    && (!isDurableMutation(mutation) || isAuthoritativeSessionMutationKind(mutation.kind));
                // Multiple final drains can run during shutdown. The live settlement keeps
                // its existing relay backoff across those drains.
                const respectsBackoff = reason !== 'flush' || !isDurableMutation(mutation);
                if (!shouldRedriveAuthoritative && respectsBackoff && mutation.nextAttemptAt > now) {
                    if (mutation.kind === 'runtime_activity_snapshot') {
                        remaining.push(mutation);
                        refreshInFlightMutations(index + 1);
                        continue;
                    }
                    remaining.push(mutation);
                    earlierAuthoritativeMutationBlocked = true;
                    refreshInFlightMutations(index + 1);
                    continue;
                }
                if (isDurableMutation(mutation)) {
                    const parsedMutation = params.admission(mutation, params.sessionId);
                    if (!parsedMutation.ok) {
                        if (mutation.kind === 'transcript_message_append') settleTranscriptCommit(mutation, null);
                        deadLetters.push(parsedMutation.deadLetter);
                        const nextIndex = deadLetterDependentMutations({
                            batch,
                            startIndex: index + 1,
                            failedMutation: mutation,
                            deadLetters,
                        });
                        refreshInFlightMutations(nextIndex);
                        index = nextIndex - 1;
                        didChange = true;
                        continue;
                    }
                    mutation = parsedMutation.mutation;
                    batch[index] = mutation;
                }
                if (
                    reason !== 'flush'
                    && mutation.kind === 'transcript_message_append'
                    && transcriptDeliveriesThisFlush >= transcriptFlushBatchLimit
                ) {
                    remaining.push({
                        ...mutation,
                        nextAttemptAt: Math.max(
                            mutation.nextAttemptAt,
                            Date.now() + resolveSessionMutationRetryDelayMs(0),
                        ),
                    } as QueuedSessionMutation);
                    earlierAuthoritativeMutationBlocked = true;
                    refreshInFlightMutations(index + 1);
                    didChange = true;
                    continue;
                }
                if (mutation.kind === 'transcript_message_append') {
                    transcriptDeliveriesThisFlush += 1;
                }
                let deliveryErrorCode: string | null = null;
                try {
                    const outcome = await withSessionMutationDeliverySlot(async () => {
                        const parkedAfterSlot = resolveReleasedServerParkedMutation(
                            mutation,
                            sessionSyncPendingInputServerContract,
                        );
                        if (parkedAfterSlot) {
                            return { status: 'parked' as const, parked: parkedAfterSlot };
                        }
                        const admittedActivityOrder = runtimeActivityTail.custody?.identity.admissionOrder;
                        if (
                            mutation.kind === 'runtime_activity_snapshot'
                            && admittedActivityOrder !== undefined
                            && admittedActivityOrder > mutation.admissionOrder
                        ) {
                            return { status: 'superseded_runtime_activity' as const };
                        }
                        if (!isDurableMutation(mutation)) {
                            return mutation.payload.signal.aborted
                                ? { status: 'finished' as const }
                                : await mutation.payload.deliver();
                        }
                        return await deliver(mutation);
                    });
                    if (outcome.status === 'parked') {
                        if (mutation.kind === 'transcript_message_append') {
                            transcriptDeliveriesThisFlush = Math.max(0, transcriptDeliveriesThisFlush - 1);
                        }
                        if (outcome.parked === 'recovered_history' && !loggedParkedRecoveredHistory) {
                            loggedParkedRecoveredHistory = true;
                            logger.warnFile('[API] Recovered transcript history is queued until the relay supports transcript observations', {
                                sessionId: params.sessionId,
                            });
                        }
                        remaining.push(mutation);
                        refreshInFlightMutations(index + 1);
                        continue;
                    }
                    if (outcome.status === 'superseded_runtime_activity') {
                        // The current admission already replaced this snapshot on disk.
                        refreshInFlightMutations(index + 1);
                        continue;
                    }
                    if (outcome.status === 'finished') {
                        if (!isDurableMutation(mutation)) mutation.payload.finish();
                        refreshInFlightMutations(index + 1);
                        continue;
                    }
                    if (outcome.status === 'delivered' || outcome.status === 'ignored_lossy') {
                        if (mutation.kind === 'session_turn' && outcome.status === 'delivered') {
                            params.onSessionTurnDelivered?.(mutation.payload);
                        }
                        if (mutation.kind === 'transcript_message_append' && outcome.status === 'delivered') {
                            settleTranscriptCommit(mutation, outcome.committedTranscriptSequence === undefined
                                ? null : { committedSequence: outcome.committedTranscriptSequence });
                        }
                        const exactSettlement = mutation.kind === 'runtime_activity_snapshot'
                            && outcome.status === 'delivered'
                            && outcome.runtimeActivityEvidence
                            ? {
                                identity: {
                                    mutationKey: mutation.mutationId,
                                    admissionOrder: mutation.admissionOrder,
                                },
                                desiredValue: mutation.payload.snapshot,
                                result: outcome.runtimeActivityEvidence.disposition,
                                committedProjection: outcome.runtimeActivityEvidence.projection,
                                committedRevision: outcome.runtimeActivityEvidence.projection.revision,
                            }
                            : null;
                        didChange = true;
                        refreshInFlightMutations(index + 1);
                        if (exactSettlement) {
                            // The durable dequeue save below is the commit point for exact evidence.
                            runtimeActivitySettlementAfterPersist = exactSettlement;
                        }
                        continue;
                    }
                    const attempts = mutation.attempts + 1;
                    const failedMutation = {
                        ...mutation,
                        attempts,
                        nextAttemptAt: Date.now() + ((outcome.status === 'retryable' ? outcome.retryAfterMs : undefined)
                            ?? resolveSessionMutationRetryDelayMs(attempts)),
                    };
                    if (mutation.kind === 'runtime_activity_snapshot') {
                        remaining.push(failedMutation);
                        refreshInFlightMutations(index + 1);
                        didChange = true;
                        continue;
                    }
                    if (isDurableMutation(failedMutation) && shouldDeadLetterFailedMutation(failedMutation, Date.now(), outcome)) {
                        if (failedMutation.kind === 'transcript_message_append') settleTranscriptCommit(failedMutation, null);
                        deadLetters.push(createSessionMutationDeadLetterEntry({
                            sessionId: params.sessionId,
                            mutation: failedMutation,
                            reason: outcome.status === 'permanent_invalid_payload'
                                ? 'permanent_invalid_payload'
                                : 'retry_exhausted',
                            diagnostic: createDeliveryDiagnostic(outcome),
                        }));
                        const nextIndex = deadLetterDependentMutations({
                            batch,
                            startIndex: index + 1,
                            failedMutation,
                            deadLetters,
                        });
                        refreshInFlightMutations(nextIndex);
                        index = nextIndex - 1;
                        didChange = true;
                        continue;
                    }
                    reportPersistentlyBlockingMutation({
                        mutation: failedMutation,
                        blockedMutations: batch.slice(index + 1),
                        diagnostic: createDeliveryDiagnostic(outcome),
                    });
                    remaining.push(failedMutation);
                    earlierAuthoritativeMutationBlocked = true;
                    refreshInFlightMutations(index + 1);
                    didChange ||= isDurableMutation(mutation);
                    shouldRequestReconnect ||= isDurableMutation(mutation);
                    continue;
                } catch (error) {
                    if (isAuthenticationError(error)) {
                        remaining.push({
                            ...mutation,
                            nextAttemptAt: Date.now() + resolveSessionMutationRetryDelayMs(mutation.attempts + 1),
                        } as OutboxMutation);
                        remaining.push(...batch.slice(index + 1));
                        inFlightBatch = null;
                        didChange = true;
                        break;
                    }
                    deliveryErrorCode = readDeliveryErrorCode(error);
                    const reportDeliveryFailure = mutation.kind === 'agent_state_request_settlement'
                        ? logger.infoFile.bind(logger) : logger.debug.bind(logger);
                    reportDeliveryFailure('[API] Durable session mutation delivery failed', {
                        sessionId: params.sessionId,
                        mutationKind: mutation.kind,
                        mutationId: mutation.mutationId,
                        error: serializeAxiosErrorForLog(error),
                    });
                }

                const attempts = mutation.attempts + 1;
                const failedMutation = {
                    ...mutation,
                    attempts,
                    nextAttemptAt: Date.now() + resolveSessionMutationRetryDelayMs(attempts),
                } as OutboxMutation;
                if (isDurableMutation(failedMutation) && shouldDeadLetterFailedMutation(failedMutation, Date.now())) {
                    deadLetters.push(createSessionMutationDeadLetterEntry({
                        sessionId: params.sessionId,
                        mutation: failedMutation,
                        reason: 'retry_exhausted',
                        diagnostic: {
                            deliveryStatus: 'retryable',
                            reason: 'delivery_exception',
                        },
                    }));
                    const nextIndex = deadLetterDependentMutations({
                        batch,
                        startIndex: index + 1,
                        failedMutation,
                        deadLetters,
                    });
                    refreshInFlightMutations(nextIndex);
                    index = nextIndex - 1;
                    didChange = true;
                    continue;
                }
                reportPersistentlyBlockingMutation({
                    mutation: failedMutation,
                    blockedMutations: batch.slice(index + 1),
                    diagnostic: {
                        deliveryStatus: 'retryable',
                        reason: 'delivery_exception',
                        ...(deliveryErrorCode ? { errorCode: deliveryErrorCode } : {}),
                    },
                });
                remaining.push(failedMutation);
                earlierAuthoritativeMutationBlocked = true;
                refreshInFlightMutations(index + 1);
                didChange = true;
                shouldRequestReconnect = true;
                continue;
            }
            setMutations(mergeOutboxMutations(remaining, mutations, false, retireTranscriptCommit));
            inFlightBatch = null;
            if (didChange) {
                try {
                    await appendSessionMutationDeadLetters(persistenceContext, deadLetters);
                    if (deadLetters.length > 0) deadLetterRecoveryPending = true;
                    await persist();
                } catch (error) {
                    // Delivery success is not a dequeue until the resulting queue has
                    // durably committed. Restore the attempted batch in process so a
                    // retry can rejoin the server result (normally as unchanged).
                    const stillPending = new Set(remaining.map((mutation) => mutation.mutationId));
                    setMutations(mergeOutboxMutations(batch.filter((mutation) =>
                        isDurableMutation(mutation) || stillPending.has(mutation.mutationId)), mutations));
                    scheduleRetry(resolveSessionMutationRetryDelayMs(1));
                    throw error;
                }
                const [first, ...rest] = deadLetters.flatMap(({ queuedMutation, diagnostic, reason }) => (
                    queuedMutation ? [{
                        mutationId: queuedMutation.mutationId,
                        mutationKind: queuedMutation.kind,
                        reason: readDeliveryIssueReason(diagnostic, reason),
                    }] : []
                ));
                if (first) {
                    params.onAuthoritativeMutationDeliveryIssue?.({ disposition: 'dropped', mutations: [first, ...rest] });
                }
            }
            if (
                runtimeActivitySettlementAfterPersist
                && runtimeActivityTail.custody?.identity.admissionOrder
                    === runtimeActivitySettlementAfterPersist.identity.admissionOrder
            ) {
                publishRuntimeActivityTail({
                    custody: null,
                    settlement: runtimeActivitySettlementAfterPersist,
                });
            } else if (
                runtimeActivityRetirementAfterPersist !== null
                && runtimeActivityTail.custody?.identity.admissionOrder === runtimeActivityRetirementAfterPersist
            ) {
                publishRuntimeActivityTail({ custody: null, settlement: null });
            }
            if (!closed && resolveNextActionableAttemptAt(Date.now()) !== null) {
                if (shouldRequestReconnect) {
                    params.requestReconnect(reason);
                }
                scheduleRetry();
            }
        })().finally(() => {
            flushInFlight = null;
        });
        await flushInFlight;
    }

    function hasQueuedMutation(mutationId: string): boolean {
        return (
            queuedIndexByMutationId.has(mutationId)
            || readInFlightMutations().some((queued) => queued.mutationId === mutationId)
        );
    }

    async function enqueue(
        mutation: Exclude<QueuedSessionMutation, QueuedTranscriptMessage>,
        opts: Readonly<{
            awaitFlush?: boolean;
            initializesRuntimeActivitySnapshot?: boolean;
            onPersisted?: () => void;
        }> = {},
    ): Promise<Readonly<{ persisted: boolean; delivered: boolean }>> {
        await ready;
        if (closed) return { persisted: false, delivered: false };
        const mutationCoalesceKey = readQueuedMutationCoalesceKey(mutation);
        const existingIndex = findQueuedMutationIndex(mutation, mutationCoalesceKey);
        pendingEnqueuePersistenceCount += 1;
        const isInitialRuntimeActivitySnapshot = opts.initializesRuntimeActivitySnapshot === true
            && !runtimeActivitySnapshotInitialized;
        const previousMutation = existingIndex >= 0 ? mutations[existingIndex] : null;
        let didChangeQueue = false;
        if (existingIndex >= 0) {
            if (shouldReplaceCoalescedMutation(mutations[existingIndex], mutation)) {
                if (isInitialRuntimeActivitySnapshot) {
                    mutations.splice(existingIndex, 1);
                    mutations.unshift(mutation);
                    rebuildMutationIndexes();
                } else {
                    const replaced = mutations[existingIndex];
                    if (
                        replaced.mutationId !== mutation.mutationId
                        && queuedIndexByMutationId.get(replaced.mutationId) === existingIndex
                    ) {
                        queuedIndexByMutationId.delete(replaced.mutationId);
                    }
                    mutations[existingIndex] = mutation;
                    if (mutationCoalesceKey) {
                        queuedIndexByCoalesceKey.set(mutationCoalesceKey, existingIndex);
                    }
                    queuedIndexByMutationId.set(mutation.mutationId, existingIndex);
                }
                didChangeQueue = true;
            }
        } else {
            if (isInitialRuntimeActivitySnapshot) {
                mutations.unshift(mutation);
                rebuildMutationIndexes();
            } else {
                appendMutation(mutation, mutationCoalesceKey);
            }
            didChangeQueue = true;
        }
        await persistAdmission(() => {
            if (didChangeQueue) {
                const candidateIndex = findQueuedMutationIndex(mutation, mutationCoalesceKey);
                if (candidateIndex >= 0 && mutations[candidateIndex] === mutation) {
                    if (previousMutation && isInitialRuntimeActivitySnapshot) {
                        mutations.splice(candidateIndex, 1);
                        mutations.splice(Math.min(existingIndex, mutations.length), 0, previousMutation);
                    } else if (previousMutation) {
                        mutations[candidateIndex] = previousMutation;
                    } else {
                        mutations.splice(candidateIndex, 1);
                    }
                    rebuildMutationIndexes();
                }
            }
        }, opts.onPersisted);
        return await flushAdmission(mutation, opts.awaitFlush === true);
    }

    async function persistAdmission(onFailure: () => void, onPersisted?: () => void): Promise<void> {
        try {
            await persist().catch((error) => {
                onFailure();
                throw new SessionMutationJournalAdmissionBlockedError(error);
            });
            mutationsNeedPersistBeforeDelivery = false;
            onPersisted?.();
        } finally {
            finishPendingEnqueuePersistence();
        }
    }

    async function flushAdmission(
        mutation: OutboxMutation,
        awaitFlush: boolean,
    ): Promise<SessionMutationEnqueueResult> {
        const parkedKind = resolveReleasedServerParkedMutation(mutation, sessionSyncPendingInputServerContract);
        if (
            parkedKind === 'recovered_history'
            && !flushInFlight
            && !loadedMutationsNeedPersist
            && resolveNextActionableAttemptAt(Date.now()) === null
        ) {
            if (!loggedParkedRecoveredHistory) {
                loggedParkedRecoveredHistory = true;
                logger.warnFile('[API] Recovered transcript history is queued until the relay supports transcript observations', {
                    sessionId: params.sessionId,
                });
            }
            return { persisted: true, delivered: false };
        }
        const flushPromise = flush('enqueue').catch((error) => {
            logger.debug('[API] Durable session mutation enqueue flush failed', {
                sessionId: params.sessionId,
                mutationKind: mutation.kind,
                mutationId: mutation.mutationId,
                error: serializeAxiosErrorForLog(error),
            });
        });
        if (awaitFlush) {
            await flushPromise;
        } else {
            void flushPromise;
        }
        return { persisted: true, delivered: !hasQueuedMutation(mutation.mutationId) };
    }

    function createTranscriptAdmission(mutation: TranscriptMessageAppendMutationV1) {
        if (mutation.sessionId !== params.sessionId) {
            throw new Error('Transcript append mutation sessionId must match outbox sessionId');
        }
        const order = nextTranscriptIntentOrder;
        nextTranscriptIntentOrder = Math.min(Number.MAX_SAFE_INTEGER, order + 1);
        return createQueuedTranscriptMessage(mutation, order);
    }

    async function admitTranscriptBatch(
        queued: readonly QueuedTranscriptMessage[],
        awaitFlush = false,
        onRetained?: () => void,
    ): Promise<SessionMutationEnqueueResult> {
        if (closed) return { persisted: false, delivered: false };
        if (queued.length === 0) {
            // A filtered fallback can be the next opportunity to save a retained live batch.
            if (mutationsNeedPersistBeforeDelivery) {
                const retained = mutations.find(entry => entry.kind === 'transcript_message_append');
                if (retained) {
                    pendingEnqueuePersistenceCount += 1;
                    await persistAdmission(() => {});
                    return flushAdmission(retained, awaitFlush);
                }
            }
            return { persisted: true, delivered: false };
        }
        const inFlight = readInFlightMutations();
        const head = queued[0];
        if (queued.length === 1) {
            const key = readQueuedMutationCoalesceKey(head);
            const index = findQueuedMutationIndex(head, key);
            const previous = index >= 0 ? mutations[index] : undefined;
            assertTranscriptCoalescingCompatibleWithCandidate(head, previous);
            if (inFlight.length > 0) assertTranscriptCoalescingCompatible(head, inFlight);
            if (!previous) {
                appendMutation(head, key);
            } else if (shouldReplaceCoalescedMutation(previous, head)) {
                mutations[index] = head;
                if (previous.kind === 'transcript_message_append') retireTranscriptCommit(previous);
            } else {
                retireTranscriptCommit(head);
            }
        } else {
            if (inFlight.length > 0) mergeOutboxMutations(inFlight, queued, true);
            const superseded: QueuedTranscriptMessage[] = [];
            setMutations(mergeOutboxMutations(mutations, queued, true, entry => superseded.push(entry)));
            for (const entry of superseded) retireTranscriptCommit(entry);
        }
        // These observations have already happened at the provider. Retain them in the
        // outbox if storage temporarily fails so the current process can persist them later.
        onRetained?.();
        pendingEnqueuePersistenceCount += 1;
        await persistAdmission(() => { mutationsNeedPersistBeforeDelivery = true; });
        return await flushAdmission(head, awaitFlush);
    }

    void ready.then(() => flush('startup')).catch((error) => {
        logger.debug('[API] Durable session mutation startup flush failed', {
            sessionId: params.sessionId,
            error: serializeAxiosErrorForLog(error),
        });
    });

    return {
        async enqueueAcceptedPendingSettlement(operation) {
            await ready;
            if (closed || operation.signal.aborted) {
                operation.finish();
                return;
            }
            const onAbort = () => {
                void flush('enqueue').catch((error) => {
                    logger.infoFile('[API] Failed to retire canceled Pending settlement from the outbox', {
                        sessionId: params.sessionId,
                        localId: operation.localId,
                        error: serializeAxiosErrorForLog(error),
                    });
                });
            };
            const mutation: QueuedAcceptedPendingSettlement = {
                kind: 'accepted_pending_settlement',
                mutationId: `accepted-pending-settlement:${operation.localId}`,
                payload: {
                    ...operation,
                    sessionId: params.sessionId,
                    finish: () => {
                        operation.signal.removeEventListener('abort', onAbort);
                        operation.finish();
                    },
                },
                createdAt: Date.now(),
                attempts: 0,
                nextAttemptAt: 0,
            };
            // Exact native acceptance belongs to the live producer. Only durable mutations
            // are serialized; a released reader only ever sees its known journal records.
            appendMutation(mutation, null);
            operation.signal.addEventListener('abort', onAbort, { once: true });
            await flushAdmission(mutation, false);
        },
        async enqueueAgentStateRequestSettlement(mutation) {
            if (mutation.sessionId !== params.sessionId) throw new Error('Request settlement sessionId must match journal');
            return await enqueue({
                kind: 'agent_state_request_settlement', mutationId: mutation.mutationId,
                payload: mutation, createdAt: Date.now(), attempts: 0, nextAttemptAt: 0,
            });
        },
        async enqueueSessionTurn(mutation) {
            return await enqueue(createQueuedSessionTurn(mutation), {
                awaitFlush: mutation.action === 'fail' || mutation.action === 'cancel',
            });
        },
        async enqueueTranscriptMessage(mutation, options) {
            await ready;
            const queued = createTranscriptAdmission(mutation);
            const observer = options?.observeCommitSignal && observeTranscriptCommit(queued, options.observeCommitSignal);
            try {
                const result = await admitTranscriptBatch([queued], options?.awaitDelivery !== false);
                if (!result.persisted) observer?.cancel();
                return { ...result, ...(observer ? { whenCommitted: observer.promise } : {}) };
            } catch (error) {
                observer?.cancel();
                throw error;
            }
        },
        async enqueueLiveTranscriptMessages(batch, onRetained) {
            await ready;
            await waitForPendingEnqueuePersistence();
            if (closed) return false;
            const queued = batch.map(({ mutation }) => createTranscriptAdmission(mutation));
            const observers = queued.map((entry, index) => {
                const signal = batch[index]?.observeCommitSignal;
                return signal ? observeTranscriptCommit(entry, signal) : undefined;
            });
            let retained = false;
            try {
                const result = await admitTranscriptBatch(queued, false, () => {
                    retained = true;
                    onRetained(observers.map(observer => observer?.promise));
                });
                return result.persisted;
            } finally {
                if (!retained) for (const observer of observers) observer?.cancel();
            }
        },
        async enqueueRecoveredTranscriptMessages(batch) {
            await ready;
            if (batch.length === 0) return !closed;
            await waitForPendingEnqueuePersistence();
            if (closed) return false;
            const inFlight = readInFlightMutations();
            const liveRows = new Map<string, QueuedTranscriptMessage>();
            for (const candidate of [...inFlight, ...mutations]) {
                if (candidate.kind !== 'transcript_message_append') continue;
                const provenance = SessionTranscriptObservationProvenanceV1Schema.safeParse(candidate.payload.provenance);
                if (provenance.success && (provenance.data.source === 'external' || provenance.data.source === 'sidechain')) {
                    liveRows.set(candidate.payload.localId, candidate);
                }
            }
            const queued = batch.map((mutation) => {
                const entry = createTranscriptAdmission(mutation);
                if (!isRecoveredHistorySessionMutation(entry)) {
                    throw new Error('Recovered transcript admission requires history provenance');
                }
                return entry;
            }).filter((entry) => {
                const live = liveRows.get(entry.payload.localId);
                // Native history can catch up while its live counterpart is still queued.
                // Keep the original admission and its provenance when the identity agrees.
                return !live
                    || entry.payload.messageRole === undefined
                    || entry.payload.messageRole !== live.payload.messageRole
                    || readTranscriptSidechain(entry) !== readTranscriptSidechain(live);
            });
            await admitTranscriptBatch(queued);
            return true;
        },
        async enqueueRuntimeActivitySnapshot(mutation) {
            const previousAdmission = runtimeActivityAdmissionTail;
            let releaseAdmission!: () => void;
            const currentAdmission = new Promise<void>((resolve) => {
                releaseAdmission = resolve;
            });
            runtimeActivityAdmissionTail = previousAdmission.then(
                () => currentAdmission,
                () => currentAdmission,
            );
            await previousAdmission;
            try {
                // Stored custody and its admission order must be known before a new one is assigned.
                await ready;
                const currentCustody = runtimeActivityTail.custody;
                if (
                    currentCustody?.identity.mutationKey === mutation.mutationId
                    && runtimeActivitySnapshotsEqual(currentCustody.value, mutation.snapshot)
                ) {
                    if (!runtimeActivitySnapshotInitialized) {
                        runtimeActivitySnapshotInitialized = true;
                        releaseAdmission();
                        await flush('flush').catch((error) => {
                            logger.debug('[API] Hydrated Runtime Activity custody activation flush failed', {
                                sessionId: params.sessionId,
                                mutationId: mutation.mutationId,
                                error: serializeAxiosErrorForLog(error),
                            });
                        });
                    }
                    return {
                        persisted: true,
                        delivered: !hasQueuedMutation(mutation.mutationId),
                    };
                }
                const admissionOrder = nextRuntimeActivityAdmissionOrder;
                if (admissionOrder === null) {
                    throw new RangeError('Runtime Activity admission order exhausted');
                }
                const queued = createQueuedRuntimeActivitySnapshot(mutation, admissionOrder);
                const result = await enqueue(queued, {
                    awaitFlush: true,
                    initializesRuntimeActivitySnapshot: true,
                    onPersisted: () => {
                        runtimeActivitySnapshotInitialized = true;
                        nextRuntimeActivityAdmissionOrder = admissionOrder >= Number.MAX_SAFE_INTEGER
                            ? null
                            : admissionOrder + 1;
                        publishRuntimeActivityTail({
                            custody: {
                                identity: {
                                    mutationKey: queued.mutationId,
                                    admissionOrder,
                                },
                                value: mutation.snapshot,
                            },
                            settlement: null,
                        });
                        releaseAdmission();
                    },
                });
                return result;
            } finally {
                releaseAdmission();
            }
        },
        async setSessionSyncPendingInputServerContract(result) {
            await ready;
            if (closed || sessionSyncPendingInputServerContract === result) return;
            const previousRuntimeActivity = sessionSyncPendingInputServerContract?.runtimeActivity;
            sessionSyncPendingInputServerContract = result;
            if (result.runtimeActivity === 'legacy' && previousRuntimeActivity !== 'legacy') await flush('flush');
        },
        readRuntimeActivitySnapshotTail() {
            return runtimeActivityTail;
        },
        async waitForRuntimeActivitySnapshotTailChange(sequence, signal) {
            if (!Number.isSafeInteger(sequence) || sequence < 0) return true;
            if (runtimeActivityTail.sequence !== sequence) return true;
            if (signal?.aborted) return false;
            return await new Promise<boolean>((resolve) => {
                let settled = false;
                const finish = (changed: boolean) => {
                    if (settled) return;
                    settled = true;
                    runtimeActivityTailWaiters.delete(onChanged);
                    signal?.removeEventListener('abort', onAbort);
                    resolve(changed);
                };
                const onChanged = () => finish(true);
                const onAbort = () => finish(false);
                runtimeActivityTailWaiters.add(onChanged);
                signal?.addEventListener('abort', onAbort, { once: true });
                if (runtimeActivityTail.sequence !== sequence) finish(true);
            });
        },
        async awaitReady() {
            await ready;
        },
        flush,
        async close() {
            closed = true;
            clearRetryTimer();
            try {
                await ready;
                await flush('flush');
                clearRetryTimer();
                await persist();
            } finally {
                for (const mutation of mutations) {
                    if (!isDurableMutation(mutation)) mutation.payload.finish();
                }
                for (const observers of transcriptCommitObservers.values()) {
                    for (const observer of observers) observer.settle(null);
                }
            }
        },
    };
}
