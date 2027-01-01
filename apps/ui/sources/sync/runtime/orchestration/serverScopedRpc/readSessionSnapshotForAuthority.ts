import { isLaunchUsable, whenLaunchUsable } from '@/boot/launchCurtain';
import { fireAndForget } from '@/utils/system/fireAndForget';
import type { SessionQuestionCorrectionInputV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import type { ServedSessionKeyRow } from '@/sync/encryption/readTransferableSessionDataKey';
import type { Session } from '@/sync/domains/state/storageTypes';
import { createNotAuthenticatedError, isTerminalAuthError } from '@/sync/runtime/connectivity/authErrors';
import { t } from '@/text';
import { fetchSessionByIdWithServerScope, createOperationAccountCurrentnessSource, type SessionOwnerDisplayMaintenanceResult } from './fetchSessionByIdWithServerScope';
import { runWithServerRequestAuthorityForServerAccountScope, type ServerAccountRequestAuthority } from './createServerRequestWithServerScope';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { readCredentialAuthorityKind } from '@/auth/context/credentialAuthority';
import { createTaskLimiter } from '@/sync/runtime/orchestration/runTasksWithLimit';
import { loadSyncTuning } from '@/sync/runtime/syncTuning';
import { isSessionTeamAuthenticationRefusalCode, type SessionByIdPrefetchedRead } from '@/sync/engine/sessions/sessionById';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readSessionBatchForAuthority, SessionPartsHttpError } from './readSessionBatchForAuthority';
import { readSessionDetailAccessProjectionVersion } from '@/sync/api/session/sessionDetailAccessProjection';
import { isSessionAccessRecipient } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { isSessionListRowVisible } from '@/sync/domains/session/sessionSurfaceVisibility';
import { resolveSessionLiveConsumption } from '@/sync/runtime/sessionLiveConsumption';
import { OperationUpdateRequiredV1AnswerSchema } from '@happier-dev/protocol/compat/operationUpdateRequiredV1';

type SessionSnapshot = Omit<Session, 'presence'> & { presence?: 'online' | number };
type SnapshotHydrationContext = Pick<Parameters<typeof fetchSessionByIdWithServerScope>[0], 'getExistingSession'> & Readonly<{
    /** The containing hydration stages these until its currentness checks settle. */
    sessionDataKeys?: Map<string, Uint8Array>;
    sessionDataKeyEnvelopes?: Map<string, string>;
    awaitDisplayProjectionMaintenance?: true;
    /**
     * Whether this read may use the Account's key history for a Session from before a new recovery key.
     * A read that names one Session may; a sweep over many says for which of them.
     */
    isHistoricalSessionDemandCurrent?: (sessionId: string) => boolean;
    /** Read-only full snapshots can omit tuple writer inputs and maintenance. */
    includeMetadataTupleMutationSnapshot?: false;
    /** A passive reader never claims a locked Workflow Step Session. */
    claimUnopenedStepSession?: false;
}>;

/**
 * Typed, content-free failure from the canonical exact-Home Session reader.
 * UI consumers may distinguish authentication loss, unsupported projections,
 * and retryable transport failure without interpreting transport bodies.
 */
export class SessionSnapshotReadError extends Error {
    constructor(
        readonly errorCode: string,
        readonly httpStatus?: number,
        signInTeamId?: string,
    ) {
        // A Send that fails on this read shows its message to the person.
        const message = errorCode === 'unauthorized' ? createNotAuthenticatedError().message : t('externalSessions.browseContentPreviewFailed');
        super(message, isSessionTeamAuthenticationRefusalCode(errorCode) ? {
            cause: {
                ok: false,
                errorCode,
                error: errorCode,
                ...(signInTeamId ? { details: { signInTeamId } } : {}),
            } satisfies ActionExecuteFailure,
        } : undefined);
        this.name = 'SessionSnapshotReadError';
    }
}

type SessionSnapshotTurnsDemand =
    | Readonly<{
        /** Interval consumers need an admitted projection, including a successful empty one. */
        requireTurns: true;
        includeTurns?: boolean;
    }>
    | Readonly<{
        requireTurns?: false;
        /** Explicit choice: pass `true` only when reading turn-dependent fields, `false` otherwise. */
        includeTurns: boolean;
    }>;

/** Reads a fresh Session without publishing it into the active Home's store. */
export async function readSessionSnapshotForAuthority(params: Readonly<{
    authority: ServerAccountRequestAuthority;
    sessionId: string;
    prefetched?: SessionByIdPrefetchedRead;
    includeServedKeyRow?: boolean;
    includeHelpersOut?: true;
    admittedE2ee?: true;
    signal?: AbortSignal;
    isCurrent?: () => boolean;
    accountCurrentnessSource?: ReturnType<typeof createOperationAccountCurrentnessSource>;
}> & SessionSnapshotTurnsDemand & SnapshotHydrationContext): Promise<Readonly<{ session: SessionSnapshot; callerDataKeyEnvelope: string | null;
    servedKeyRow?: ServedSessionKeyRow;
    displayProjectionMaintenance?: SessionOwnerDisplayMaintenanceResult }>> {
    const credentials = params.authority.context.credentials;
    if (!credentials) throw new Error('Session request requires credentials');
    const projection: { session: SessionSnapshot | null } = { session: null };
    const envelopes = params.sessionDataKeyEnvelopes ?? new Map<string, string>();
    let servedKeyRow: ServedSessionKeyRow | undefined;
    let result: Awaited<ReturnType<typeof fetchSessionByIdWithServerScope>>;
    try {
        result = await fetchSessionByIdWithServerScope({
            authority: params.authority,
            serverId: params.authority.scope.serverId,
            sessionId: params.sessionId,
            prefetched: params.prefetched,
            awaitDisplayProjectionMaintenance: params.awaitDisplayProjectionMaintenance,
            includeMetadataTupleMutationSnapshot: params.includeMetadataTupleMutationSnapshot,
            claimUnopenedStepSession: params.claimUnopenedStepSession,
            includeTurnsProjection: params.requireTurns ? 'required' : params.includeTurns === true,
            includeHelpersOut: params.includeHelpersOut,
            activeCredentials: credentials,
            activeRequest: params.authority.request,
            sessionDataKeys: params.sessionDataKeys ?? new Map(),
            sessionDataKeyEnvelopes: envelopes,
            applySessions: (sessions) => { projection.session = sessions.find((session) => session.id === params.sessionId) ?? null; },
            log: { log: () => {} },
            isCurrent: params.isCurrent,
            isHistoricalSessionDemandCurrent: params.isHistoricalSessionDemandCurrent?.bind(undefined, params.sessionId),
            signal: params.signal,
            accountCurrentnessSource: params.accountCurrentnessSource,
            getExistingSession: params.getExistingSession,
            admittedE2ee: params.admittedE2ee,
            onSessionObservation: params.includeServedKeyRow ? ({ session }) => {
                const { dataEncryptionKey, metadata, metadataLayoutVersion, ownerMetadata, effectiveAccess, share } = session;
                servedKeyRow = { dataEncryptionKey, metadata, metadataLayoutVersion, ownerMetadata, effectiveAccess, share };
            } : undefined,
        });
    } catch (error) {
        if (isTerminalAuthError(error)) {
            throw new SessionSnapshotReadError('unauthorized');
        }
        throw error;
    }
    if (!result.ok || !projection.session) {
        throw new SessionSnapshotReadError(
            result.errorCode ?? 'unavailable',
            result.httpStatus,
            result.signInTeamId,
        );
    }
    // Hydration may omit failed optional turns. Required evidence must not turn
    // that absence into a reusable successful snapshot on either transport.
    if (params.requireTurns && !projection.session.sessionTurns) {
        throw new SessionSnapshotReadError('turns_unavailable');
    }
    return { session: projection.session, callerDataKeyEnvelope: envelopes.get(params.sessionId) ?? null,
        ...(servedKeyRow ? { servedKeyRow } : {}),
        ...(result.displayProjectionMaintenance ? { displayProjectionMaintenance: result.displayProjectionMaintenance } : {}) };
}

type SessionSnapshotResult =
    | Readonly<{ ok: true; snapshot: Awaited<ReturnType<typeof readSessionSnapshotForAuthority>> & Readonly<{
        questionCorrections?: readonly SessionQuestionCorrectionInputV1[];
    }> }>
    | Readonly<{ ok: false; error: unknown }>;

/** Batch only the transport; each result passes through the same currentness, access and crypto owner. */
export async function readSessionSnapshotsForAuthority(params: Readonly<{
    authority: ServerAccountRequestAuthority;
    sessionIds: readonly string[];
    /** Full transport parts already captured by the same operation/authority. */
    prefetched?: ReadonlyMap<string, SessionByIdPrefetchedRead>;
    /** The containing maintenance operation's existing work budget, when declared. */
    processingConcurrencyLimit?: number;
    /** Caller consumes the opened owner metadata without publishing the partial Session. */
    ownerMetadataOnly?: true;
    decisionHistory?: true;
    isCurrent?: () => boolean;
    signal?: AbortSignal;
    accountCurrentnessSource?: ReturnType<typeof createOperationAccountCurrentnessSource>;
    /** Each admitted snapshot can be consumed before the remaining batches settle. */
    onResult?: (sessionId: string, result: SessionSnapshotResult) => void;
}> & SessionSnapshotTurnsDemand & SnapshotHydrationContext): Promise<ReadonlyMap<string, SessionSnapshotResult>> {
    const credentials = params.authority.context.credentials;
    if (!credentials) throw new Error('Session request requires credentials');
    const currentness = params.accountCurrentnessSource ?? createOperationAccountCurrentnessSource({ credentials,
        request: params.authority.request,
        ...(params.authority.readTransport ? { readTransport: params.authority.readTransport } : {}),
        serverId: params.authority.scope.serverId });
    const assertCurrent = () => {
        currentness.assertCurrent();
        if (params.signal?.aborted) throw params.signal.reason ?? new SessionSnapshotReadError('cancelled');
        if (params.isCurrent?.() === false) throw new SessionSnapshotReadError('stale_response');
    };
    const opening = new Map<string, Promise<readonly [string, SessionSnapshotResult]>>();
    const schedule = params.processingConcurrencyLimit === undefined
        ? <T>(task: () => Promise<T>) => task()
        : createTaskLimiter(params.processingConcurrencyLimit);
    const accessProjectionVersion = readSessionDetailAccessProjectionVersion(params.authority.scope.serverId);
    const open = async (sessionId: string, detail: SessionByIdPrefetchedRead['detail'] | undefined,
        turns: SessionByIdPrefetchedRead['turns'], projectionVersion: 1 | undefined,
        questionCorrections?: readonly SessionQuestionCorrectionInputV1[]): Promise<readonly [string, SessionSnapshotResult]> => {
        let result: SessionSnapshotResult;
        try {
            assertCurrent();
            if (!detail) throw new SessionSnapshotReadError('invalid_response');
            for (const part of [detail, ...(params.requireTurns && turns ? [turns] : [])]) {
                if (part.status !== 200) {
                    const requirement = OperationUpdateRequiredV1AnswerSchema.safeParse(part.body);
                    if (requirement.success || params.requireTurns) throw new SessionPartsHttpError(part.status, part.body,
                        requirement.success ? requirement.data : undefined);
                }
            }
            const snapshot = await readSessionSnapshotForAuthority({ ...params, sessionId,
                ...(params.requireTurns ? { requireTurns: true as const } : { requireTurns: false as const, includeTurns: params.includeTurns === true }),
                accountCurrentnessSource: currentness, prefetched: { accessProjectionVersion: projectionVersion,
                    ownerMetadataOnly: params.ownerMetadataOnly, detail, turns } });
            await currentness.ensureCurrent();
            assertCurrent();
            result = { ok: true, snapshot: questionCorrections ? { ...snapshot, questionCorrections } : snapshot };
        } catch (error) { result = { ok: false, error }; }
        // Never disclose even a failure from a retired or cancelled borrower.
        if (!params.signal?.aborted && params.isCurrent?.() !== false && currentness.isCurrent()) {
            params.onResult?.(sessionId, result);
        }
        return [sessionId, result];
    };
    try {
        const sessionIds = [...new Set(params.sessionIds)];
        for (const sessionId of sessionIds) {
            const seed = params.prefetched?.get(sessionId);
            if (seed && !params.decisionHistory) {
                const pending = schedule(() => open(sessionId, seed.detail, seed.turns, seed.accessProjectionVersion));
                opening.set(sessionId, pending);
                void pending.catch(() => {});
            }
        }
        await readSessionBatchForAuthority({ ...params, sessionIds: sessionIds.filter(id => !opening.has(id)),
            accessProjectionVersion, includeSnapshot: true,
            includeTurns: params.requireTurns ? true : params.includeTurns === true, includeMessages: false, assertCurrent,
            onResult: (sessionId, row) => {
                const pending = schedule(() => open(sessionId, row.detail, row.turns, accessProjectionVersion, params.decisionHistory ? row.questionCorrections : undefined));
                opening.set(sessionId, pending);
                // Keep rejection custody until the physical reader settles.
                void pending.catch(() => {});
            } });
        const results = await Promise.all(sessionIds.map(id => opening.get(id)!));
        await currentness.ensureCurrent();
        assertCurrent();
        return new Map(results);
    } finally {
        // Opening may already be in flight when a later physical batch fails.
        // Keep currentness alive through those admissions and progress callbacks.
        await Promise.allSettled(opening.values());
        if (!params.accountCurrentnessSource) currentness.dispose();
    }
}

type SessionDisplayProjectionMaintenanceResult = SessionOwnerDisplayMaintenanceResult
    | Readonly<{ status: 'unavailable'; cause?: unknown }>;

/**
 * Repair the display for consumed Sessions and explicit maintenance inventory.
 * Borrow fetched parts for those Sessions without publishing full snapshots.
 */
export async function ensureSessionDisplayProjectionsForRead(params: Readonly<{
    serverId?: string | null;
    credentials: AuthCredentials;
    request: (path: string, init: RequestInit) => Promise<Response>;
    prefetched?: ReadonlyMap<string, SessionByIdPrefetchedRead>;
    sessionIds?: readonly string[];
    processingConcurrencyLimit?: number;
    isCurrent: () => boolean;
    signal?: AbortSignal;
}>): Promise<SessionDisplayProjectionMaintenanceResult> {
    if (!params.prefetched?.size && !params.sessionIds?.length) return { status: 'satisfied' };
    if (!params.serverId || !params.isCurrent() || params.signal?.aborted
        || readCredentialAuthorityKind(params.credentials.token) !== 'account') return { status: 'unavailable' };
    // A list may open all documents needed for its summaries. A borrowed
    // snapshot supplies data for maintenance, and display demand admits the write.
    const explicit = new Set(params.sessionIds);
    const prefetched = new Map([...params.prefetched ?? []].filter(([id]) => explicit.has(id)
        || isSessionListRowVisible(id, params.serverId)
        || resolveSessionLiveConsumption(id, params.serverId).isFullContentConsumer));
    const sessionIds = [...new Set([...prefetched.keys(), ...explicit])];
    if (!sessionIds.length) return { status: 'satisfied' };
    if (!isLaunchUsable()) {
        // List/query rows can already render. The captured full parts retain
        // their original Account and cancellation checks after launch.
        fireAndForget(whenLaunchUsable().then(() => ensureSessionDisplayProjectionsForRead({ ...params, prefetched })),
            { tag: 'SessionDisplay.afterLaunch' });
        return { status: 'deferred' };
    }
    const scopeKey = resolveAuthCredentialsScopeKey(params.credentials);
    try {
        return await runWithServerRequestAuthorityForServerAccountScope({ serverId: params.serverId,
            activeRequest: (path, init) => params.request(path, init ?? {}) }, async authority => {
            if (!params.isCurrent() || !authority.context.credentials
                || resolveAuthCredentialsScopeKey(authority.context.credentials) !== scopeKey) return { status: 'unavailable' };
            const results = await readSessionSnapshotsForAuthority({ authority, sessionIds,
                awaitDisplayProjectionMaintenance: true,
                prefetched, includeTurns: false, signal: params.signal,
                processingConcurrencyLimit: params.processingConcurrencyLimit ?? loadSyncTuning().resumeConcurrencyLimit,
                isCurrent: params.isCurrent });
            if (!params.isCurrent()) return { status: 'unavailable' };
            let deferred = false;
            let cause: unknown;
            for (const result of results.values()) {
                if (!result.ok) return { status: 'unavailable', cause: result.error };
                const { session, displayProjectionMaintenance } = result.snapshot;
                if (displayProjectionMaintenance?.status === 'satisfied'
                    || isSessionAccessRecipient(session.access, session.accessLevel)) continue;
                deferred = true;
                cause ??= displayProjectionMaintenance?.cause;
            }
            return deferred ? { status: 'deferred', cause } : { status: 'satisfied' };
        });
    } catch (cause) {
        return { status: 'unavailable', cause };
    }
}

/** Draft pages consume the ordinary admitted mode/key path without opening Session content. */
export async function readSessionEncryptionContextsForAuthority(params: Readonly<{
    authority: ServerAccountRequestAuthority;
    sessionIds: readonly string[];
    sessionDataKeys: Map<string, Uint8Array>;
    sessionDataKeyEnvelopes: Map<string, string>;
    accountCurrentnessSource: ReturnType<typeof createOperationAccountCurrentnessSource>;
    isCurrent: () => boolean;
}>): Promise<ReadonlyMap<string, Awaited<ReturnType<typeof fetchSessionByIdWithServerScope>>>> {
    const credentials = params.authority.context.credentials;
    if (!credentials) throw new Error('Session request requires credentials');
    const assertCurrent = () => {
        params.accountCurrentnessSource.assertCurrent();
        if (!params.isCurrent()) throw new SessionSnapshotReadError('stale_response');
    };
    const accessProjectionVersion = readSessionDetailAccessProjectionVersion(params.authority.scope.serverId);
    const rows = await readSessionBatchForAuthority({ ...params, accessProjectionVersion,
        includeSnapshot: true, includeTurns: false, includeMessages: false, assertCurrent });
    const results = await Promise.all([...rows].map(async ([sessionId, row]) => {
        assertCurrent();
        if (!row.detail) throw new SessionSnapshotReadError('invalid_response');
        const result = await fetchSessionByIdWithServerScope({
            authority: params.authority, serverId: params.authority.scope.serverId, sessionId,
            prefetched: { accessProjectionVersion, detail: row.detail }, contentDemand: 'encryption-context',
            activeCredentials: credentials, activeEncryption: params.authority.context.encryption, activeRequest: params.authority.request,
            sessionDataKeys: params.sessionDataKeys, sessionDataKeyEnvelopes: params.sessionDataKeyEnvelopes,
            accountCurrentnessSource: params.accountCurrentnessSource, isCurrent: params.isCurrent,
            applySessions: () => {}, log: { log: () => {} },
        });
        assertCurrent();
        return [sessionId, result] as const;
    }));
    await params.accountCurrentnessSource.ensureCurrent();
    assertCurrent();
    return new Map(results);
}
