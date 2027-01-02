import { isSessionDataKeyNamedByOwner } from '@/api/client/openSessionDataEncryptionKey';
import { isOwnServedSession, refreshOwnSessionDataKey } from '@/api/session/refreshOwnSessionDataKey';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createExternalActionHeaderRefusalError } from '@/api/externalActionHeaderRefusal';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { resolveServerHttpBaseUrl, resolveServerHttpHomeIdentityBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountE2eeCustody, type StoredCredentials } from '@/persistence';
import type { SessionSnapshotRefreshReason } from '@/api/session/sessionSnapshotRefreshReason';
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';
import { projectLegacySessionAccessCapabilitiesV1, readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ConnectedServiceCredentialHttpClient } from '@/api/client/connectedServiceCredentialApi';
import {
    AccountEncryptionCurrentnessUnavailableError,
    fetchAccountEncryptionCurrentness,
    isAccountEncryptionCurrentnessRouteAbsent,
    readPlainBearerToken,
} from '@/api/client/accountEncryptionCurrentness';
import { assertAccountContentKeysAvailable, type ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { readAccountEncryptionCurrentnessForRead } from '@/api/client/accountEncryptionCurrentnessObservation';
import { readCliAccountPredecessorHistory } from '@/api/client/accountKvJsonTransport';
import { createRecoverySelectedResealHistoryReader } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { readHomeTransportFailure } from '@/api/client/homeTransportFailureMessage';
import { SignedHomeAuthorizationHttpError } from '@/api/client/homeAuthorizationHttpFailure';
import { ConfiguredHomeGatewayRefusal } from '@/server/homeClientCertificateFiles';
import type {
    SessionEncryptionContext,
    SessionPresentationContent,
    SessionStoredContentEncryptionMode,
    SessionTransportEncryptionMaterial,
} from '@/session/transport/encryption/sessionEncryptionContext';
import {
    openSessionEncryptionContextFromCredentials,
    openSessionForRead,
    readEncryptedSessionSharedMetadata,
    readSessionOwnerMetadataViewFromOpenedContent,
    resolveSessionTransportContextFromMaterial,
    resolveSessionStoredContentEncryptionMode,
    tryOpenSealedSessionOwnerMetadata,
} from '@/session/transport/encryption/sessionEncryptionContext';
import { refreshOwnSessionOwnerMetadata } from '@/session/metadata/updateSessionMetadataWithRetry';
import { type ResolveSessionIdResult, resolveSessionIdOrPrefix } from '@/session/query/resolveSessionId';
import { fetchSessionById, type RawSessionRecord } from '@/session/transport/http/sessionsHttp';
import { logger } from '@/ui/logger';

export type ResolveSessionTransportContextResult<
    Currentness extends AccountEncryptionCurrentnessResponse | null = AccountEncryptionCurrentnessResponse,
> =
    | {
          ok: true;
          sessionId: string;
          rawSession: RawSessionRecord;
          accountEncryptionCurrentness: Currentness;
          presentation?: SessionPresentationContent;
          historyView?: Readonly<{ accountMode: 'plain' | 'e2ee'; ownerMetadata: Record<string, unknown> | null }>;
          ctx: null;
          mode: 'plain';
      }
    | {
          ok: true;
          sessionId: string;
          rawSession: RawSessionRecord;
          accountEncryptionCurrentness: Currentness;
          presentation?: SessionPresentationContent;
          historyView?: Readonly<{ accountMode: 'plain' | 'e2ee'; ownerMetadata: Record<string, unknown> | null }>;
          ctx: SessionEncryptionContext;
          mode: 'e2ee';
      }
    | {
          ok: false;
          code:
              | Extract<ResolveSessionIdResult, { ok: false }>['code']
              | 'encryption_material_unavailable';
          candidates?: string[];
          sessionId?: string;
      };

/** `accountEncryptionCurrentness` is null when the Session was opened through a signed start instead of the Account. */
export type ResolvedSessionTransportTarget =
    Extract<ResolveSessionTransportContextResult<AccountEncryptionCurrentnessResponse | null>, { ok: true }>;

export async function hasOwnBoundSessionResultKey(credentials: StoredCredentials, target: ResolvedSessionTransportTarget): Promise<boolean> {
    return target.mode === 'e2ee' && target.ctx.encryptionVariant === 'dataKey'
        && readSessionAccessProjectionRoleV1(target.rawSession) === 'owner' && target.rawSession.dataEncryptionKey != null
        && await isSessionDataKeyNamedByOwner({ credential: credentials, session: target.rawSession,
            sessionId: target.sessionId, dataKey: target.ctx.encryptionKey });
}

async function fetchSessionTransportRecord(params: Readonly<{
    reason: SessionSnapshotRefreshReason;
    credentials: StoredCredentials;
    sessionId: string;
    resolveAuthorizationHeaders?: (request: Readonly<{
        method: 'GET' | 'POST'; path: string; body?: unknown;
    }>) => Readonly<Record<string, string>> | null;
    signal?: AbortSignal;
    serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
}>): Promise<RawSessionRecord | null> {
    params.signal?.throwIfAborted();
    return await fetchSessionById({
        reason: params.reason,
        token: params.credentials.token,
        sessionId: params.sessionId,
        ...(params.resolveAuthorizationHeaders
            ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
            : {}),
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.serverFeaturesSnapshot ? { serverFeaturesSnapshot: params.serverFeaturesSnapshot } : {}),
    });
}

type ScopedSessionTransportSeed = {
    readonly sessionId: string;
    readonly token: string;
    readonly serverHttpBaseUrl: string;
    readonly rawSession: RawSessionRecord;
    readonly accountEncryptionCurrentness?: AccountEncryptionCurrentnessResponse;
    consumed: boolean;
};

export type AdmittedSessionTransportTarget = Readonly<{
    token: string;
    homeIdentityBaseUrl: string;
    target: Extract<ResolveSessionTransportContextResult, { ok: true }>;
}>;

const scopedSessionTransportSeedStorage = new AsyncLocalStorage<ScopedSessionTransportSeed | AdmittedSessionTransportTarget>();

/** One admitted Send uses this already-opened target for Action routing and native authoring. */
export function runWithAdmittedSessionTransportTarget<T>(seed: AdmittedSessionTransportTarget, run: () => T): T {
    return scopedSessionTransportSeedStorage.run(seed, run);
}

/**
 * Supplies a just-fetched exact Session record (and optional host-admitted
 * Account encryption currentness) to the single immediate downstream
 * `resolveSessionTransportContext` call on the same Home and token.
 * Strictly one-shot and ignored for signed Action requests.
 */
export function runWithScopedSessionTransportSeed<T>(
    seed: Readonly<{
        sessionId: string;
        token: string;
        rawSession: RawSessionRecord;
        accountEncryptionCurrentness?: AccountEncryptionCurrentnessResponse;
    }>,
    run: () => T,
): T {
    return scopedSessionTransportSeedStorage.run({
        sessionId: seed.sessionId,
        token: seed.token,
        serverHttpBaseUrl: resolveServerHttpBaseUrl(),
        rawSession: seed.rawSession,
        ...(seed.accountEncryptionCurrentness
            ? { accountEncryptionCurrentness: seed.accountEncryptionCurrentness }
            : {}),
        consumed: false,
    }, run);
}

type SessionTransportContextRequest = Readonly<{
    reason: SessionSnapshotRefreshReason;
    credentials: StoredCredentials;
    idOrPrefix: string;
    actionRequestId?: string;
    /** The daemon already owns this exact effect target; never search for a substitute. */
    exact?: true;
    /** A hosting Session can lend its own content material without lending Account custody. */
    exactSessionMaterial?: Readonly<{ sessionId: string; material: SessionTransportEncryptionMaterial; proof?: 'stored_metadata' }>;
    /** The admitted requester is the installed terminal Account. */
    prepareOwnerCopyWithAccountSignIn?: true;
    /** Host-only exact routing fact retained from Action admission, never authored input. */
    expectedSessionAddress?: ActionSessionAddressV1;
    resolveAuthorizationHeaders?: (request: Readonly<{
        method: 'GET' | 'POST'; path: string; body?: unknown;
    }>) => Readonly<Record<string, string>> | null;
    signal?: AbortSignal;
    /** Snapshot already bound to this exact Home; this owner never probes for one. */
    serverFeaturesSnapshot?: CliServerFeaturesSnapshot;
    /**
     * `read`: the caller only opens this Session's content to read it, so it borrows the held,
     * push-updated Account observation (fresh only when none is held). Callers that seal or
     * write with the result omit it and keep a fresh witness. Signed Action requests always
     * keep their own fresh authenticated read.
     * `fresh-read` opens content without key maintenance and uses a fresh Account witness.
     * `owner-read` also returns presentation and the owner view allowed by the served row.
     */
    usage?: 'read' | 'transcript-read' | 'owner-read' | 'fresh-read';
    /**
     * This exact Session's record, read fresh by the same caller operation moments ago (for example a
     * watch wake's summary read), or opened while observing an exact input whose admitted wait is now ending.
     * It replaces the selector's own record read; signed requests ignore it.
     */
    session?: RawSessionRecord;
}>;

export type TranscriptTransportResult = ResolveSessionTransportContextResult<AccountEncryptionCurrentnessResponse | null>;

/** Lend one recovery history reader to the whole transcript, including inherited rows. */
export function resolveSessionTransportContext<T>(
    params: SessionTransportContextRequest & Readonly<{ usage: 'transcript-read' }>,
    use: (target: TranscriptTransportResult, history: ResourceDataKeyHistory | undefined) => Promise<T>,
): Promise<T>;
/** Ordinary transcript reads also work on predecessor Homes that publish only the persisted Account mode. */
export function resolveSessionTransportContext(
    params: SessionTransportContextRequest & Readonly<{ usage: 'transcript-read' }>,
): Promise<TranscriptTransportResult>;
export function resolveSessionTransportContext(
    params: SessionTransportContextRequest & Readonly<{ usage?: 'read' | 'owner-read' | 'fresh-read' }>,
): Promise<ResolveSessionTransportContextResult>;
export async function resolveSessionTransportContext<T>(
    params: SessionTransportContextRequest,
    use?: (target: TranscriptTransportResult, history: ResourceDataKeyHistory | undefined) => Promise<T>,
): Promise<TranscriptTransportResult | T> {
    if (!use) return resolveSessionTransport(params);
    let history: ReturnType<typeof createRecoverySelectedResealHistoryReader> | undefined;
    try {
        const target = await resolveSessionTransport(params, reader => { history = reader; });
        return await use(target, history);
    } finally {
        history?.dispose();
    }
}

async function resolveSessionTransport(
    params: SessionTransportContextRequest,
    lendHistory?: (history: ReturnType<typeof createRecoverySelectedResealHistoryReader>) => void,
): Promise<TranscriptTransportResult> {
    const resolutionStartedAt = performance.now();
    let phaseStartedAt = resolutionStartedAt;
    const phase = (name: 'account_currentness' | 'session_lookup' | 'session_record' | 'encryption_material', startedAt = phaseStartedAt) => {
        const now = performance.now();
        logger.debug('[SessionTransport] Resolution phase', { phase: name,
            durationMs: Math.round(now - startedAt), elapsedMs: Math.round(now - resolutionStartedAt) });
        phaseStartedAt = now;
    };
    params.signal?.throwIfAborted();
    const exactMaterial = params.exactSessionMaterial;
    if (exactMaterial && params.idOrPrefix !== exactMaterial.sessionId) {
        return { ok: false, code: 'encryption_material_unavailable' };
    }
    const currentnessAuthorizationHeaders = params.resolveAuthorizationHeaders?.({
        method: 'GET', path: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1,
    });
    if (params.resolveAuthorizationHeaders && !currentnessAuthorizationHeaders) {
        throw createExternalActionHeaderRefusalError();
    }
    const scopedCandidate = scopedSessionTransportSeedStorage.getStore();
    if (scopedCandidate && 'target' in scopedCandidate && params.usage === undefined
        && scopedCandidate.target.sessionId === params.idOrPrefix) {
        if (scopedCandidate.token !== params.credentials.token
            || currentnessAuthorizationHeaders && readPlainBearerToken(currentnessAuthorizationHeaders) !== scopedCandidate.token
            || scopedCandidate.homeIdentityBaseUrl !== resolveServerHttpHomeIdentityBaseUrl()
            || params.expectedSessionAddress && params.expectedSessionAddress.sessionId !== scopedCandidate.target.sessionId) {
            return { ok: false, code: 'session_not_found' };
        }
        return scopedCandidate.target;
    }
    const scopedSeedCandidate = !params.resolveAuthorizationHeaders && scopedCandidate && !('target' in scopedCandidate)
        ? scopedCandidate
        : undefined;
    const scopedSeed = scopedSeedCandidate
        && !scopedSeedCandidate.consumed
        && scopedSeedCandidate.sessionId === params.idOrPrefix
        && scopedSeedCandidate.token === params.credentials.token
        && scopedSeedCandidate.serverHttpBaseUrl === resolveServerHttpBaseUrl()
        ? scopedSeedCandidate
        : null;
    if (scopedSeed) {
        scopedSeed.consumed = true;
    }
    // The reader retains the transport cause. Translate it once at this shared adapter so CLI, signed
    // Actions and direct Session operations expose the established control codes before generic
    // normalization. Both Home reads this resolver makes (currentness, recovery history) go through it.
    const refuseHomeRead = (error: unknown, stage: string, subject: string): never => {
        if (params.signal?.aborted) throw error;
        // Home's typed refusal of this signed request is its own result; only
        // the admitted request id is added so the caller can correlate it.
        if (error instanceof SignedHomeAuthorizationHttpError) {
            throw params.actionRequestId ? Object.assign(error, { requestId: params.actionRequestId }) : error;
        }
        if (error instanceof ConfiguredHomeGatewayRefusal) throw error;
        const transportFailure = readHomeTransportFailure(
            error instanceof AccountEncryptionCurrentnessUnavailableError ? error.cause : error,
            resolveServerHttpBaseUrl(),
        );
        const { kind, statusCode } = classifyServerEndpointError(transportFailure?.kind === 'saved' ? transportFailure.error : error);
        const authenticationFailed = kind === 'auth_failed';
        if (authenticationFailed || kind === 'network' || kind === 'timeout' || kind === 'server_error'
            || kind === 'dependency_unavailable' || kind === 'rate_limited' || transportFailure) {
            const code = authenticationFailed ? 'not_authenticated' : 'server_unreachable';
            const message = authenticationFailed
                ? `${subject} authentication failed`
                : transportFailure?.message ?? `${subject} Home is unavailable`;
            const refusal = Object.assign(new Error(message, { cause: error }), { code });
            const failure = {
                ok: false,
                errorCode: code,
                error: message,
                ...(params.actionRequestId ? { requestId: params.actionRequestId } : {}),
                failureCause: projectActionFailureCauseV1(error, stage),
            } satisfies ActionExecuteFailure;
            if (params.actionRequestId) logger.warnLocalFile('[SessionTransport] Action refused', JSON.stringify({
                requestId: params.actionRequestId, code, stage, kind, httpStatus: statusCode,
            }));
            throw Object.assign(refusal, failure);
        }
        // Invalid successful responses and domain refusals retain their own
        // evidence; they do not establish Home unreachability or missing keys.
        throw error;
    };
    const readOnly = params.usage !== undefined;
    const accountEncryptionRead = scopedSeed?.accountEncryptionCurrentness
        ? Promise.resolve(scopedSeed.accountEncryptionCurrentness).then(currentness => {
            phase('account_currentness', resolutionStartedAt);
            return currentness;
        })
        : (readOnly && params.usage !== 'fresh-read' && !currentnessAuthorizationHeaders
        ? readAccountEncryptionCurrentnessForRead({
            credentials: params.credentials, token: params.credentials.token,
            ...(params.signal ? { signal: params.signal } : {}),
        })
        : fetchAccountEncryptionCurrentness({
            credentials: params.credentials, token: params.credentials.token,
            ...(currentnessAuthorizationHeaders
                ? { authorizationHeaders: currentnessAuthorizationHeaders }
                : {}),
            ...(params.signal ? { signal: params.signal } : {}),
        })).catch(async (error: unknown) => {
            if (params.usage !== 'transcript-read' || params.signal?.aborted
                || !isAccountEncryptionCurrentnessRouteAbsent(error)
                || (currentnessAuthorizationHeaders
                    && readPlainBearerToken(currentnessAuthorizationHeaders) !== params.credentials.token)) {
                throw error;
            }
            // The predecessor answers for this Account bearer. Mode alone cannot
            // authorize recovery history or stand in for a currentness witness.
            const mode = await new ConnectedServiceCredentialHttpClient(params.credentials).getAccountEncryptionMode({
                usage: 'fresh-authority',
                throwOnTransportError: true,
                signal: params.signal,
            });
            if (mode === 'unknown') throw error;
            return mode;
        }).catch(error => refuseHomeRead(error, 'session_transport.account_currentness', 'Account encryption currentness'))
        .then(accountEncryption => { phase('account_currentness', resolutionStartedAt); return accountEncryption; });
    const lookupStartedAt = performance.now();
    const knownSession = !params.resolveAuthorizationHeaders
        ? (params.session && params.session.id === params.idOrPrefix
            ? params.session
            : scopedSeed?.rawSession ?? null)
        : null;
    const sessionLookup = knownSession
        ? Promise.resolve<ResolveSessionIdResult>({ ok: true, sessionId: knownSession.id, rawSession: knownSession })
        : resolveSessionIdOrPrefix({
        reason: params.reason,
        credentials: params.credentials,
        idOrPrefix: params.idOrPrefix,
        ...(params.exact || params.expectedSessionAddress || exactMaterial ? { exact: true as const } : {}),
        ...(params.resolveAuthorizationHeaders
            ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
            : {}),
        ...(params.signal ? { signal: params.signal } : {}),
        ...(params.serverFeaturesSnapshot ? { serverFeaturesSnapshot: params.serverFeaturesSnapshot } : {}),
    }).then(resolved => { phase('session_lookup', lookupStartedAt); return resolved; });
    // The Session read stays fresh. No transport or encryption material is published
    // until the Account witness and the canonical selector have both settled.
    const [accountEncryption, resolved] = await Promise.all([accountEncryptionRead, sessionLookup]);
    params.signal?.throwIfAborted();
    if (!resolved.ok) {
        return {
            ok: false,
            code: resolved.code,
            ...(resolved.candidates ? { candidates: resolved.candidates } : {}),
        };
    }
    // A fresh lookup may fall back from a disappeared exact id to another
    // Session's tag. That reference behavior is retained only when no exact
    // routing address was admitted. Never publish a different effect target.
    if (params.expectedSessionAddress && resolved.sessionId !== params.expectedSessionAddress.sessionId) {
        return { ok: false, code: 'session_not_found', sessionId: params.expectedSessionAddress.sessionId };
    }

    const rawSessionPromise = resolved.rawSession
        ? Promise.resolve(resolved.rawSession)
        : fetchSessionTransportRecord({
            reason: params.reason,
            credentials: params.credentials,
            sessionId: resolved.sessionId,
            ...(params.resolveAuthorizationHeaders
                ? { resolveAuthorizationHeaders: params.resolveAuthorizationHeaders }
                : {}),
            ...(params.signal ? { signal: params.signal } : {}),
            ...(params.serverFeaturesSnapshot ? { serverFeaturesSnapshot: params.serverFeaturesSnapshot } : {}),
        });
    const rawSession = await rawSessionPromise;
    phase('session_record');
    params.signal?.throwIfAborted();
    if (!rawSession) {
        return {
            ok: false,
            code: 'session_not_found',
            sessionId: resolved.sessionId,
        };
    }

    const accountEncryptionCurrentness = typeof accountEncryption === 'string' ? null : accountEncryption;
    if (accountEncryption === 'e2ee' && !params.credentials.encryption) {
        assertAccountContentKeysAvailable(params.credentials);
        return { ok: false, code: 'encryption_material_unavailable', sessionId: resolved.sessionId };
    }

    if (exactMaterial) {
        if (rawSession.id !== exactMaterial.sessionId) {
            return { ok: false, code: 'encryption_material_unavailable', sessionId: resolved.sessionId };
        }
        const material = resolveSessionTransportContextFromMaterial({ rawSession, material: exactMaterial.material });
        phase('encryption_material');
        if (exactMaterial.proof === 'stored_metadata') {
            const metadata = material.ok && material.mode === 'e2ee' ? readEncryptedSessionSharedMetadata({
                rawSession, ctx: material.ctx,
            }).metadata : null;
            if (!(metadata && material.ok && material.mode === 'e2ee')) {
                if (material.ok && material.mode === 'e2ee') material.ctx.encryptionKey.fill(0);
                assertAccountContentKeysAvailable(params.credentials);
                return { ok: false, code: 'encryption_material_unavailable', sessionId: resolved.sessionId };
            }
        }
        return material.ok
            ? { ...material, sessionId: resolved.sessionId, rawSession, accountEncryptionCurrentness }
            : { ...material, sessionId: resolved.sessionId };
    }
    const accountMode = typeof accountEncryption === 'string' ? accountEncryption : accountEncryption.mode;
    const readHistoryView = params.usage === 'transcript-read';
    // The Account's signed history is fetched only if current custody cannot open the key.
    const usesAccountSignIn = !currentnessAuthorizationHeaders
        || readPlainBearerToken(currentnessAuthorizationHeaders) === params.credentials.token;
    // The owner-copy write spends its own sign-in; the Action proof remains on the requested effect.
    const useOwnerSignIn = usesAccountSignIn || params.prepareOwnerCopyWithAccountSignIn === true;
    const history = (readOnly || useOwnerSignIn) && accountEncryptionCurrentness ? createRecoverySelectedResealHistoryReader(async () => readCliAccountPredecessorHistory({
        credentials: params.credentials, admittedCurrentness: accountEncryptionCurrentness,
        ...(readOnly && currentnessAuthorizationHeaders ? { authorizationHeaders: currentnessAuthorizationHeaders } : {}),
        ...(params.signal ? { signal: params.signal } : {}),
    }).catch(error => refuseHomeRead(error, 'session_transport.recovery_history', 'Account recovery history'))) : undefined;
    if (history) lendHistory?.(history);
    if (params.usage === 'owner-read') {
        const ownerHistory = (currentnessAuthorizationHeaders || accountMode === 'plain')
            && readSessionAccessProjectionRoleV1(rawSession) === 'owner' ? history : undefined;
        try {
            const { crypto, presentation, ownerMetadata } = await openSessionForRead({
                credentials: params.credentials, rawSession, accountEncryptionMode: accountMode,
                recipientEnvelopeReadiness: accountEncryptionCurrentness?.recipientEnvelopeReadiness,
                history: ownerHistory,
            });
            phase('encryption_material');
            return crypto
                ? { ok: true, ...crypto, sessionId: resolved.sessionId, rawSession, accountEncryptionCurrentness, presentation, historyView: { accountMode, ownerMetadata } }
                : { ok: false, code: 'encryption_material_unavailable', sessionId: resolved.sessionId };
        } finally {
            if (!lendHistory) history?.dispose();
        }
    }
    // Recovery history is still lazy here. Reuse an owner opening if this read also needs the owner view.
    const openedSealedOwnerMetadata = rawSession.encryptionMode === 'plain' && readHistoryView
        ? tryOpenSealedSessionOwnerMetadata({ rawSession, credentials: params.credentials }) : undefined;
    const mode = resolveSessionStoredContentEncryptionMode(rawSession, Boolean(params.credentials.heldWorkflowRun), {
        credentials: params.credentials, openedSealedOwnerMetadata,
    });
    if (mode === 'plain') {
        let ownerMetadata: Record<string, unknown> | null = null;
        try {
            if (readHistoryView) ({ ownerMetadata } = await openSessionForRead({
                rawSession, credentials: params.credentials, accountEncryptionMode: accountMode, openedSealedOwnerMetadata,
                ...(history ? { history } : {}),
            }));
        } finally {
            if (!lendHistory) history?.dispose();
        }
        return {
            ok: true,
            sessionId: resolved.sessionId,
            rawSession,
            accountEncryptionCurrentness,
            ...(readHistoryView ? { historyView: { accountMode, ownerMetadata } } : {}),
            ctx: null,
            mode,
        };
    }
    let ctx: Awaited<ReturnType<typeof openSessionEncryptionContextFromCredentials>>;
    let servedSession = rawSession;
    let ownerMetadata: Record<string, unknown> | null = null;
    try {
        if (readOnly) {
            ctx = await openSessionEncryptionContextFromCredentials(params.credentials, rawSession, undefined, history);
        } else {
            ({ ctx, rawSession: servedSession } = await openEncryptedSessionForWrite({
                credentials: params.credentials, rawSession, accountEncryptionCurrentness, history, signal: params.signal,
                useAccountRecipientHistory: usesAccountSignIn,
            }));
        }
        if (ctx && readHistoryView) {
            ownerMetadata = await readSessionOwnerMetadataViewFromOpenedContent({
                rawSession: servedSession, credentials: params.credentials, accountEncryptionMode: accountMode,
                ctx, ...(history ? { history } : {}),
            });
        }
    } finally {
        if (!lendHistory) history?.dispose();
    }
    phase('encryption_material');
    if (!ctx) {
        return {
            ok: false,
            code: 'encryption_material_unavailable',
            sessionId: resolved.sessionId,
        };
    }

    return {
        ok: true,
        sessionId: resolved.sessionId,
        rawSession: servedSession,
        accountEncryptionCurrentness,
        ...(readHistoryView ? { historyView: { accountMode, ownerMetadata } } : {}),
        ctx,
        mode,
    };
}

/** Open current write custody, applying the owner's recovery copies when the command has a history lease. */
export async function openEncryptedSessionForWrite(params: Readonly<{
    credentials: StoredCredentials;
    rawSession: RawSessionRecord;
    accountEncryptionCurrentness: AccountEncryptionCurrentnessResponse | null;
    history?: ResourceDataKeyHistory;
    signal?: AbortSignal;
    useAccountRecipientHistory?: boolean;
}>): Promise<Readonly<{ rawSession: RawSessionRecord; ctx: SessionEncryptionContext | null }>> {
    const { credentials, accountEncryptionCurrentness, history, signal } = params;
    let { rawSession } = params;
    const mayUseRecipientHistory = history && params.useAccountRecipientHistory
        && accountEncryptionCurrentness?.mode === 'e2ee' && readAccountE2eeCustody(credentials) === 'active'
        && typeof rawSession.dataEncryptionKey === 'string' && readSessionAccessProjectionRoleV1(rawSession) === 'recipient'
        && (rawSession.effectiveAccess?.capabilities.submitAgentInput
            ?? (rawSession.share && projectLegacySessionAccessCapabilitiesV1({
                level: rawSession.share.accessLevel, canApprovePermissions: rawSession.share.canApprovePermissions,
            }).submitAgentInput));
    let ctx = await openSessionEncryptionContextFromCredentials(credentials, rawSession, undefined,
        mayUseRecipientHistory ? history : undefined);
    if (!history || !isOwnServedSession(rawSession)) return { rawSession, ctx };

    if (!ctx && typeof rawSession.dataEncryptionKey === 'string') {
        const dataEncryptionKey = await refreshOwnSessionDataKey({ credentials, sessionId: rawSession.id, session: rawSession, history, signal });
        if (dataEncryptionKey) {
            rawSession = { ...rawSession, dataEncryptionKey };
            ctx = await openSessionEncryptionContextFromCredentials(credentials, rawSession);
        }
    }
    if (ctx && accountEncryptionCurrentness) {
        try {
            const ownerFields = await refreshOwnSessionOwnerMetadata({
                credentials, sessionId: rawSession.id, accountEncryptionCurrentness, rawSession,
                cryptoContext: { mode: 'e2ee', ctx }, history, signal,
            });
            if (ownerFields) rawSession = { ...rawSession, ...ownerFields };
        } catch (error) {
            signal?.throwIfAborted();
            // Many writes need only the Session key; one that needs the owner's metadata still refuses.
            logger.infoFile('[SessionTransport] owner_metadata_refresh_failed', { sessionId: rawSession.id,
                code: error instanceof Error && 'code' in error ? error.code : undefined });
        }
    }
    return { rawSession, ctx };
}

/**
 * Session RPC content material, read from the Session record only if `callSessionRpc` takes the
 * server path. The same-machine local channel needs no record read. One read serves the caller's
 * scope (a failed read is retried by the next call, never cached).
 */
/** The Session record could not supply RPC content material (nothing was sent to the Session). */
export class SessionRpcTransportUnavailableError extends Error {
    constructor(readonly code: Extract<ResolveSessionTransportContextResult, { ok: false }>['code'] | 'session_mismatch') {
        super('Session RPC transport is unavailable');
    }
}

export function deferSessionRpcEncryption(params: Parameters<typeof resolveSessionTransportContext>[0] & Readonly<{
    unavailable?: (result: Extract<ResolveSessionTransportContextResult, { ok: false }> | null) => Error;
}>): import('@/session/transport/rpc/sessionRpc').DeferredSessionRpcEncryption {
    const { unavailable = result => new SessionRpcTransportUnavailableError(result?.code ?? 'session_mismatch'), ...request } = params;
    // The local channel answers in the clear without this Session's key, so the refusal comes first.
    assertAccountContentKeysAvailable(request.credentials);
    let pending: Promise<Readonly<{ mode: 'plain' } | { mode: 'e2ee'; ctx: SessionEncryptionContext }>> | null = null;
    return {
        mode: 'deferred',
        resolveEncryption: () => pending ??= (async () => {
            const transport = await resolveSessionTransportContext(request);
            if (!transport.ok) throw unavailable(transport);
            if (transport.sessionId !== request.idOrPrefix) throw unavailable(null);
            return transport.mode === 'plain' ? { mode: 'plain' as const } : { mode: 'e2ee' as const, ctx: transport.ctx };
        })().catch((error: unknown) => { pending = null; throw error; }),
    };
}
