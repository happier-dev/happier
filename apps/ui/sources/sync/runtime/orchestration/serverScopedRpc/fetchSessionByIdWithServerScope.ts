import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { t } from '@/text';
import { whenLaunchUsable } from '@/boot/launchCurtain';
import { yieldToEventLoop } from '@/sync/encryption/cryptoBatchYield';
import { createPlainSessionOwnerMetadataEnvelopeV1, readSessionMetadataMutationFailureCodeV1, resolveSessionOwnerMetadataModeV1, type SessionOwnerMetadataEnvelopeV1, type SessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { AccountScopedContentRootRequiredError, admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import type { ComposerOptionsInputV1 } from '@happier-dev/protocol/embed';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type {
    SessionMetadataOwnerMigrationCurrentnessV1,
} from '@happier-dev/cli-common/sessionMetadata';
import type { DecryptOptions } from '@/sync/encryption/encryptor';
import type { SessionEncryption } from '@/sync/encryption/sessionEncryption';
import type { EncryptionScopeInput } from '@/sync/encryption/encryption';
import { createSessionDisplayCrypto } from '@/sync/encryption/sessionDisplayCrypto';
import { resolveSessionContentReader } from '@/sync/encryption/scopedAccountEncryption';
import { validateSessionDisplayProjectionV1 } from '@happier-dev/protocol/sessions';
import { updateSessionMetadataWithRetry } from '@/sync/domains/session/metadata/updateSessionMetadataWithRetry';
import { emitSessionMetadataTuplePatch } from './emitSessionMetadataUpdateWithServerScope';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { createNotAuthenticatedError, isAuthenticationResponseStatus } from '@/sync/runtime/connectivity/authErrors';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { parseToken } from '@/utils/auth/parseToken';
import { readCredentialAuthorityKind } from '@/auth/context/credentialAuthority';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { resolveCurrentAccountScopedCryptoMaterialSnapshot } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { fetchAndApplySessionById, type SessionByIdContentDemand, type SessionByIdEncryption, type SessionByIdPrefetchedRead } from '@/sync/engine/sessions/sessionById';
import { fetchOperationAccountEncryptionIdentity, fetchAccountEncryptionIdentity, captureAccountEncryptionCurrentness } from '@/sync/api/account/apiAccountEncryptionMode';
import { readSessionDetailAccessProjectionVersion, resolveSessionDetailAccessProjectionVersion } from '@/sync/api/session/sessionDetailAccessProjection';
import { bindCurrentAccountEncryptionObservation, readAccountEncryptionObservationBinding } from '@/sync/http/accountEncryptionObservationBinding';

import {
    createServerRequestForResolvedServerScope,
    runWithServerRequestAuthorityForServerAccountScope,
    type ServerAccountRequestAuthority,
    type ServerAccountRequestOptions,
} from './createServerRequestWithServerScope';
import { resolveServerAccountRequestContext, type ResolvedServerAccountRequestContext } from './resolveServerAccountRequestContext';
import { storage } from '@/sync/domains/state/storage';
import {
    resolveUiClientEncryptionRequirement,
    resolveUiClientEncryptionRequirementForScope,
} from '@/sync/domains/settings/clientEncryptionRequirement';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { CapturedServerReadTransport } from './capturedServerReadTransport';
import { sameAccountEncryptionIdentity, type AccountEncryptionIdentity } from '@happier-dev/sync-client';

type AppliedSession = Omit<Session, 'presence'> & { presence?: 'online' | number };

export type SessionMetadataTupleWriterContext = Readonly<{
    encodeSharedDisplay: ReturnType<typeof createSessionDisplayCrypto>['encodeSharedDisplay'];
    encodeOwnerDisplay: ReturnType<typeof createSessionDisplayCrypto>['encodeOwnerDisplay'];
    encryptPayload: (payload: unknown) => Promise<string>;
    encodeOwnerMetadata: (
        ownerMetadata: SessionOwnerMetadataV1,
        retainedOwnerMetadata?: SessionOwnerMetadataV1,
    ) => SessionOwnerMetadataEnvelopeV1;
    ownerMigrationCurrentness?:
        SessionMetadataOwnerMigrationCurrentnessV1;
}>;

/**
 * Exact HTTP witness retained only for this finite operation's metadata/key
 * correspondence. Its Account/Settings cursors must never come from a socket
 * encryption-identity observation, even when that socket remains connected.
 */
export function createOperationAccountCurrentnessSource(params: Readonly<{
    credentials: AuthCredentials;
    request: (path: string, init: RequestInit) => Promise<Response>;
    readTransport?: CapturedServerReadTransport;
    initial?: AccountEncryptionIdentity;
    serverId?: string | null;
}>) {
    let currentness = params.initial;
    let expected = params.initial;
    let inFlight: Promise<AccountEncryptionIdentity> | null = null;
    let proof: Readonly<{ accountCurrentness: AccountEncryptionIdentity; snapshot: ReturnType<typeof resolveCurrentAccountOwnerMetadataMaterialSnapshot> }> | undefined;
    let readWithdrawn = false;
    const observation = captureAccountEncryptionCurrentness(params.serverId, () => {
        currentness = undefined;
        // Finish a pending read before starting its replacement; concurrent
        // borrowers still share one HTTP read through this finite owner.
        if (inFlight) readWithdrawn = true;
    });
    const isCurrent = observation.isCurrent;
    const assertCurrent = () => {
        if (!isCurrent()) throw Object.assign(new Error('Account encryption currentness changed'),
            { code: 'account_encryption_currentness_changed' });
    };
    // One proof for this finite operation, however many of its steps need the Account's material.
    const readAccountMaterialProof = (accountCurrentness: AccountEncryptionIdentity) => {
        assertCurrent();
        if (!proof || proof.accountCurrentness !== accountCurrentness) {
            proof = { accountCurrentness, snapshot: resolveCurrentAccountOwnerMetadataMaterialSnapshot({
                credentials: params.credentials, accountCurrentness }) };
        }
        return proof.snapshot;
    };
    const read = async (): Promise<AccountEncryptionIdentity> => {
        assertCurrent();
        if (currentness) return currentness;
        if (!inFlight) {
            readWithdrawn = false;
            inFlight = fetchOperationAccountEncryptionIdentity(params.credentials, {
                request: params.request,
                ...(params.readTransport ? { readTransport: params.readTransport } : {}),
            });
        }
        const pending = inFlight;
        const observed = await pending;
        assertCurrent();
        if (pending !== inFlight) return await read();
        inFlight = null;
        if (readWithdrawn) return await read();
        if (expected && !sameAccountEncryptionIdentity(expected, observed)) {
            observation.dispose();
            assertCurrent();
        }
        expected ??= observed;
        currentness = observed;
        return observed;
    };
    return {
        isCurrent,
        assertCurrent,
        dispose: observation.dispose,
        peek: () => { assertCurrent(); return currentness; },
        readAccountMaterial: () => {
            assertCurrent();
            if (!currentness) return null;
            try { return readAccountMaterialProof(currentness).material; }
            catch { return null; }
        },
        readAccountMaterialProof,
        ensureCurrent: async () => {
            assertCurrent();
            if (expected && !currentness) await read();
            assertCurrent();
        },
        read,
    };
}

function resolveOwnerMigrationCurrentness(params: Readonly<{
    readProof: (accountCurrentness: AccountEncryptionIdentity) => ReturnType<typeof resolveCurrentAccountOwnerMetadataMaterialSnapshot>;
    accountCurrentness: AccountEncryptionIdentity;
}>): SessionMetadataTupleWriterContext['ownerMigrationCurrentness'] {
    if (params.accountCurrentness.mode === 'plain') {
        return {
            expectedAccountEncryptionMode: 'plain',
            expectedAccountContentPublicKeyFingerprint: null,
        };
    }
    const snapshot = params.readProof(params.accountCurrentness);
    return {
        expectedAccountEncryptionMode: 'e2ee',
        expectedAccountContentPublicKeyFingerprint:
            snapshot.contentPublicKeyFingerprint,
    };
}

function resolveCurrentAccountOwnerMetadataMaterialSnapshot(params: Readonly<{
    credentials: AuthCredentials;
    accountCurrentness: AccountEncryptionIdentity;
}>) {
    if (params.accountCurrentness.mode === 'plain') {
        throw new Error(
            'Plain Account metadata does not use Account encryption material',
        );
    }
    const snapshot = resolveCurrentAccountScopedCryptoMaterialSnapshot({ ...params,
        includeContentRoot: params.accountCurrentness.accountScopedWriteV2At != null });
    if (!snapshot) {
        throw new Error(
            'Account encryption material does not match current Account state',
        );
    }
    return snapshot;
}

export function getScopedSessionByIdEncryption(context: Readonly<{
    decryptEncryptionKey: SessionByIdEncryption['decryptEncryptionKey'];
    copyCurrentAccountContentRoot?: SessionByIdEncryption['copyCurrentAccountContentRoot'];
    createAccountContentHistoryReader?: SessionByIdEncryption['createAccountContentHistoryReader'];
    borrowAdmittedRotatedContentRoot?: SessionByIdEncryption['borrowAdmittedRotatedContentRoot'];
    beginSessionRecoveryHistoryRead?: SessionByIdEncryption['beginSessionRecoveryHistoryRead'];
    readAdmittedAccountResealHistory?: SessionByIdEncryption['readAdmittedAccountResealHistory'];
    initializeSessions: SessionByIdEncryption['initializeSessions'];
    getSessionEncryption: (sessionId: string) => unknown;
    removeSessionEncryption?: (sessionId: string) => void;
    getCurrentEncryptionGenerationScope?: SessionByIdEncryption['getCurrentEncryptionGenerationScope'];
    isCurrentEncryptionGenerationScope?: SessionByIdEncryption['isCurrentEncryptionGenerationScope'];
}> | null): SessionByIdEncryption {
    if (!context) {
        return {
            decryptEncryptionKey: async () => null,
            initializeSessions: async () => {},
            getSessionEncryption: () => null,
        };
    }
    return {
        decryptEncryptionKey: (value, options) => context.decryptEncryptionKey(value, options),
        ...(context.copyCurrentAccountContentRoot ? {
            copyCurrentAccountContentRoot: () => context.copyCurrentAccountContentRoot!(),
        } : {}),
        ...(context.createAccountContentHistoryReader ? {
            createAccountContentHistoryReader: signal => context.createAccountContentHistoryReader!(signal),
        } : {}),
        ...(context.borrowAdmittedRotatedContentRoot ? {
            borrowAdmittedRotatedContentRoot: fingerprint => context.borrowAdmittedRotatedContentRoot!(fingerprint),
        } : {}),
        ...(context.beginSessionRecoveryHistoryRead ? {
            beginSessionRecoveryHistoryRead: () => context.beginSessionRecoveryHistoryRead!(),
        } : {}),
        ...(context.readAdmittedAccountResealHistory ? {
            readAdmittedAccountResealHistory: (fingerprint, signal, read) => context.readAdmittedAccountResealHistory!(fingerprint, signal, read),
        } : {}),
        initializeSessions: (keys, options) => context.initializeSessions(keys, options),
        removeSessionEncryption: (sessionId) => context.removeSessionEncryption?.(sessionId),
        ...(context.getCurrentEncryptionGenerationScope ? {
            getCurrentEncryptionGenerationScope: (scope?: EncryptionScopeInput) =>
                context.getCurrentEncryptionGenerationScope!(scope),
        } : {}),
        ...(context.isCurrentEncryptionGenerationScope ? {
            isCurrentEncryptionGenerationScope: (scope) =>
                context.isCurrentEncryptionGenerationScope!(scope),
        } : {}),
        getSessionEncryption: (sessionId) => {
            const candidate = context.getSessionEncryption(sessionId);
            if (!candidate || typeof candidate !== 'object') {
                return null;
            }

            const maybeEncryption = candidate as Partial<{
                historicalReadOnly: SessionEncryption['historicalReadOnly'];
                isOwnKeyRefreshOwed: SessionEncryption['isOwnKeyRefreshOwed'];
                encryptRaw: (payload: unknown) => Promise<string>;
                decryptRaw: (ciphertext: string) => Promise<unknown>;
                decryptSessionSnapshotStateResult: SessionEncryption['decryptSessionSnapshotStateResult'];
                decryptAgentState: (version: number, value: string | null) => Promise<unknown>;
                decryptAgentStateResult: (version: number, value: string | null | undefined) => Promise<import('@/sync/encryption/sessionEncryption').AgentStateOpenResult>;
                decryptMetadata: (version: number, value: string, options?: DecryptOptions) => Promise<unknown>;
                decryptMetadataPayload: (version: number, value: string, options?: DecryptOptions) => Promise<unknown | null>;
            }>;
            if (typeof maybeEncryption.decryptAgentState !== 'function' || typeof maybeEncryption.decryptMetadata !== 'function') {
                return null;
            }

            return {
                ...(maybeEncryption.historicalReadOnly === true ? { historicalReadOnly: true } : {}),
                ...(maybeEncryption.isOwnKeyRefreshOwed === true ? { isOwnKeyRefreshOwed: true } : {}),
                ...(typeof maybeEncryption.decryptSessionSnapshotStateResult === 'function' ? {
                    decryptSessionSnapshotStateResult: maybeEncryption.decryptSessionSnapshotStateResult.bind(maybeEncryption),
                } : {}),
                ...(typeof maybeEncryption.decryptRaw === 'function'
                    ? { decryptRaw: (ciphertext: string) => maybeEncryption.decryptRaw!(ciphertext) }
                    : {}),
                ...(typeof maybeEncryption.encryptRaw === 'function'
                    ? {
                        encryptRaw: (payload: unknown) =>
                            maybeEncryption.encryptRaw!(payload),
                    }
                    : {}),
                decryptAgentState: (version, value) =>
                    maybeEncryption.decryptAgentState!(version, value),
                ...(typeof maybeEncryption.decryptAgentStateResult === 'function' ? {
                    decryptAgentStateResult: (version: number, value: string | null | undefined) => maybeEncryption.decryptAgentStateResult!(version, value),
                } : {}),
                decryptMetadata: (version, value, options) =>
                    maybeEncryption.decryptMetadata!(version, value, options),
                ...(typeof maybeEncryption.decryptMetadataPayload === 'function'
                    ? {
                        decryptMetadataPayload: (version: number, value: string, options?: DecryptOptions) =>
                            maybeEncryption.decryptMetadataPayload!(version, value, options),
                    }
                    : {}),
            };
        },
    };
}

async function withMetadataTupleWriterContext<T extends Awaited<
    ReturnType<typeof fetchAndApplySessionById>
>>(params: Readonly<{
    result: T;
    requestedTuple: boolean;
    credentials: AuthCredentials;
    accountCurrentnessSource: ReturnType<typeof createOperationAccountCurrentnessSource>;
    encryption: SessionByIdEncryption;
    sessionId: string;
}>): Promise<T & Readonly<{
    metadataTupleWriterContext?: SessionMetadataTupleWriterContext;
}>> {
    if (!params.result.ok) return params.result;
    let mutationSnapshot = params.result.metadataTupleMutationSnapshot;
    // The full read admitted this mode before opening the tuple. The retained
    // Session projection may have changed since that read.
    const sessionMode = params.result.encryptionMode;
    if (!mutationSnapshot && !(params.requestedTuple && sessionMode === 'e2ee'
        && (params.result.session as Session | null)?.access?.role === 'owner')) return params.result;

    const sharedEditor = mutationSnapshot?.mode === 'shared_editor';
    const accountCurrentness = sharedEditor ? params.accountCurrentnessSource.peek() : await params.accountCurrentnessSource.read();
    if (!sharedEditor && sessionMode === 'e2ee' && accountCurrentness?.mode === 'plain') {
        if (!params.requestedTuple) return params.result;
        throw createActionExecuteFailureError({
            ok: false,
            errorCode: 'encrypted_session_read_only',
            error: t('session.access.encryptedSessionReadOnly'),
            effectAttempted: false,
        });
    }
    if (!mutationSnapshot) return params.result;
    if (!sessionMode) throw new Error(`Session mode is required to mutate metadata for ${params.sessionId}`);
    const sessionEncryption =
        sessionMode === 'plain'
            ? null
            : params.encryption.getSessionEncryption(params.sessionId);
    if (
        sessionMode !== 'plain'
        && typeof sessionEncryption?.encryptRaw !== 'function'
    ) {
        throw new Error(
            `Session encryption is required to mutate metadata for ${params.sessionId}`,
        );
    }
    const encryptPayload = async (payload: unknown) => {
        await params.accountCurrentnessSource.ensureCurrent();
        const encrypted = sessionMode === 'plain'
            ? JSON.stringify(payload)
            : await sessionEncryption!.encryptRaw!(payload);
        await params.accountCurrentnessSource.ensureCurrent();
        return encrypted;
    };
    const rotatedFingerprint = accountCurrentness?.rotatedContentKeyFingerprint;
    const rotatedRoot = accountCurrentness?.mode === 'e2ee' && rotatedFingerprint
        ? await params.encryption.borrowAdmittedRotatedContentRoot?.(rotatedFingerprint) : undefined;
    params.accountCurrentnessSource.assertCurrent();
    const readOwnerMaterial = () => {
        params.accountCurrentnessSource.assertCurrent();
        if (!accountCurrentness || accountCurrentness.mode !== 'e2ee') return null;
        return rotatedFingerprint
            ? rotatedRoot ? { type: 'contentRoot' as const, contentRoot: rotatedRoot } : null
            : params.accountCurrentnessSource.readAccountMaterialProof(accountCurrentness).material;
    };
    const writePolicy = accountCurrentness && mutationSnapshot.mode !== 'shared_editor'
        ? admitAccountWritePolicy({ mode: accountCurrentness.mode, accountScopedWriteV2At: accountCurrentness.accountScopedWriteV2At ?? null })
        : null;
    const ownerWriteMaterial = writePolicy ? readOwnerMaterial() : null;
    if (writePolicy?.writeRule === 'current' && !ownerWriteMaterial?.contentRoot) throw new AccountScopedContentRootRequiredError();
    if (rotatedFingerprint && writePolicy?.writeRule === 'predecessor') throw new AccountScopedContentRootRequiredError();
    const displayCrypto = createSessionDisplayCrypto({
        sessionMode,
        accountMode: accountCurrentness?.mode, credentials: params.credentials,
        sessionEncryption,
        ...(writePolicy ? { accountOwnerContent: { material: ownerWriteMaterial, writePolicy } } : {}),
    });
    let result = params.result;
    if (mutationSnapshot.mode === 'owner') {
        const linked = validateSessionDisplayProjectionV1({
            projection: mutationSnapshot.displayProjectionV1,
            sessionMode,
            accountMode: accountCurrentness?.mode,
            metadataVersion: mutationSnapshot.metadataVersion,
            metadataLayoutVersion: mutationSnapshot.metadataLayoutVersion,
        });
        const shared = linked.ok && (await displayCrypto.openSharedDisplay(linked.projection.shared)).ok;
        const owner = linked.ok && accountCurrentness !== undefined
            && displayCrypto.openOwnerDisplay(linked.projection.owner, accountCurrentness, accountCurrentness.mode === 'e2ee'
                ? () => {
                    try { return readOwnerMaterial(); }
                    catch { return null; }
                }
                : undefined).ok;
        await params.accountCurrentnessSource.ensureCurrent();
        mutationSnapshot = { ...mutationSnapshot, displayProjectionV1Availability: { shared, owner } };
        result = { ...params.result, metadataTupleMutationSnapshot: mutationSnapshot };
    }
    const encodeSharedDisplay: SessionMetadataTupleWriterContext['encodeSharedDisplay'] = async display => {
        await params.accountCurrentnessSource.ensureCurrent();
        const envelope = await displayCrypto.encodeSharedDisplay(display);
        await params.accountCurrentnessSource.ensureCurrent();
        return envelope;
    };
    if (mutationSnapshot.mode === 'shared_editor') {
        return {
            ...result,
            metadataTupleWriterContext: {
                encryptPayload,
                encodeSharedDisplay,
                encodeOwnerDisplay: () => {
                    params.accountCurrentnessSource.assertCurrent();
                    throw new Error(`Shared Session metadata cannot encode owner display for ${params.sessionId}`);
                },
                encodeOwnerMetadata: () => {
                    params.accountCurrentnessSource.assertCurrent();
                    throw new Error(
                        `Shared Session metadata cannot encode owner metadata for ${params.sessionId}`,
                    );
                },
            },
        };
    }
    // Only a tuple writer needs the witness; a retired caller has no result to publish.
    if (!accountCurrentness || !writePolicy) {
        throw new Error(
            `Account currentness is required to mutate metadata for ${params.sessionId}`,
        );
    }
    // Rotated history is read-only. An existing layout-1 owner update does not require the predecessor migration witness.
    const ownerMigrationCurrentness = rotatedFingerprint ? undefined : resolveOwnerMigrationCurrentness({
        readProof: params.accountCurrentnessSource.readAccountMaterialProof, accountCurrentness,
    });
    const ownerMetadataMode = resolveSessionOwnerMetadataModeV1({ accountMode: accountCurrentness.mode,
        sessionMode, runtimePlacement: params.result.session?.runtimePlacement });
    return {
        ...result,
        metadataTupleWriterContext: {
            encodeSharedDisplay,
            encodeOwnerDisplay: display => {
                params.accountCurrentnessSource.assertCurrent();
                const envelope = displayCrypto.encodeOwnerDisplay(display);
                params.accountCurrentnessSource.assertCurrent();
                return envelope;
            },
            get ownerMigrationCurrentness() {
                params.accountCurrentnessSource.assertCurrent();
                return ownerMigrationCurrentness;
            },
            encryptPayload,
            encodeOwnerMetadata: (ownerMetadata, retainedOwnerMetadata) => {
                params.accountCurrentnessSource.assertCurrent();
                return ownerMetadataMode === 'plain'
                    ? createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata, retainedOwnerMetadata)
                    : sealSessionOwnerMetadataEnvelopeV1({
                        material: ownerWriteMaterial ?? params.accountCurrentnessSource.readAccountMaterialProof(accountCurrentness).material,
                        writePolicy,
                        ownerMetadata,
                        retainedOwnerMetadata,
                        randomBytes: getRandomBytes,
                    });
            },
        },
    };
}

export type SessionOwnerDisplayMaintenanceResult =
    | Readonly<{ status: 'satisfied' }>
    | Readonly<{ status: 'deferred'; cause?: unknown }>;

type FullSessionReadResult = Awaited<ReturnType<typeof fetchAndApplySessionById>>;
type CapturedTupleRead = FullSessionReadResult & Readonly<{
    metadataTupleWriterContext?: SessionMetadataTupleWriterContext;
    displayProjectionMaintenance?: SessionOwnerDisplayMaintenanceResult;
}>;

/** Maintenance consumes this very full read; neither a display row nor a mount is a writer. */
async function maintainAuthorizedFullRead(params: Readonly<{
    result: FullSessionReadResult;
    requestedTuple: boolean;
    credentials: AuthCredentials;
    accountCurrentnessSource: ReturnType<typeof createOperationAccountCurrentnessSource>;
    encryption: SessionByIdEncryption;
    sessionId: string;
    request: (path: string, init?: RequestInit) => Promise<Response>;
    isCurrent?: () => boolean;
    signal?: AbortSignal;
    readParams: Parameters<typeof fetchAndApplySessionById>[0];
}>): Promise<CapturedTupleRead> {
    const snapshot = params.result.ok ? params.result.metadataTupleMutationSnapshot : null;
    if (!params.requestedTuple && (!snapshot || snapshot.mode === 'shared_editor'
        || readCredentialAuthorityKind(params.credentials.token) !== 'account')) return params.result;
    // A waiting 0.2 message has no sender proof. Its computer admits it by the old layout, so that stays until the message is taken.
    if (!params.requestedTuple && snapshot?.mode === 'legacy_owner' && params.result.ok
        && typeof params.result.session?.pendingCount === 'number' && params.result.session.pendingCount > 0) {
        return { ...params.result, displayProjectionMaintenance: { status: 'deferred' } };
    }
    try {
        if (!params.requestedTuple) {
            await yieldToEventLoop();
            if (params.signal?.aborted || params.isCurrent?.() === false || !params.accountCurrentnessSource.isCurrent()) {
                return { ...params.result, displayProjectionMaintenance: { status: 'deferred' } };
            }
        }
        const captured = await withMetadataTupleWriterContext(params);
        if (params.requestedTuple) return captured;
        let current = captured;
        const initialSnapshot = captured.ok ? captured.metadataTupleMutationSnapshot : null;
        if (!initialSnapshot || initialSnapshot.mode === 'shared_editor' || !captured.metadataTupleWriterContext) return params.result;
        const writer = () => {
            params.accountCurrentnessSource.assertCurrent();
            if (params.signal?.aborted) throw params.signal.reason ?? new Error('Session maintenance cancelled');
            if (params.isCurrent?.() === false) throw new Error('Session maintenance authority retired');
            if (!current.metadataTupleWriterContext) throw new Error('Session tuple writer unavailable');
            return current.metadataTupleWriterContext;
        };
        await updateSessionMetadataWithRetry({
            sessionId: params.sessionId,
            initialSnapshot,
            getSession: () => ({ metadata: initialSnapshot.value.metadata, metadataVersion: initialSnapshot.metadataVersion,
                metadataLayoutVersion: initialSnapshot.metadataLayoutVersion }),
            refreshSessions: async () => { throw new Error('Session maintenance requires its captured full tuple'); },
            acquireTupleSnapshot: async () => {
                current = await withMetadataTupleWriterContext({
                    result: await fetchAndApplySessionById({ ...params.readParams, prefetched: undefined,
                        includeMetadataTupleMutationSnapshot: true, fresh: true }),
                    requestedTuple: false, credentials: params.credentials,
                    accountCurrentnessSource: params.accountCurrentnessSource, encryption: params.encryption, sessionId: params.sessionId,
                });
                if (!current.ok || !current.metadataTupleMutationSnapshot) throw new Error('Session tuple refresh unavailable');
                writer();
                return current.metadataTupleMutationSnapshot;
            },
            tupleCrypto: {
                encryptPayload: payload => writer().encryptPayload(payload),
                encodeOwnerMetadata: (metadata, retained) => writer().encodeOwnerMetadata(metadata, retained),
                encodeSharedDisplay: display => writer().encodeSharedDisplay(display),
                encodeOwnerDisplay: display => writer().encodeOwnerDisplay(display),
            },
            getOwnerMigrationCurrentness: () => writer().ownerMigrationCurrentness,
            emitUpdateMetadata: payload => {
                writer();
                if (!('mode' in payload)) throw new Error('Session display maintenance requires a tuple patch');
                return emitSessionMetadataTuplePatch({ sessionId: params.sessionId, patch: payload,
                    request: (path, init) => params.request(path, { ...init, signal: params.signal }),
                    assertCurrent: () => { writer(); } });
            },
            // A CAS receipt is not a freshly opened full Session. Ordinary server
            // publication/read currentness owns any subsequent local version advance.
            applyTupleSnapshot: () => {},
            updater: 'ensureDisplayProjection',
        });
        return { ...params.result, displayProjectionMaintenance: { status: 'satisfied' } };
    } catch (error) {
        if (params.requestedTuple) throw error;
        return { ...params.result, displayProjectionMaintenance: { status: 'deferred', cause: error } };
    }
}

/**
 * A step Session another person's computer started for this Account's Run arrives with owner facts only the Run's key opens.
 * Opening it here once makes it an ordinary own Session; one that isn't genuine stays locked.
 */
async function claimLockedStepSession(params: Parameters<typeof maintainAuthorizedFullRead>[0]): Promise<void> {
    const { serverId } = params.readParams;
    if (!serverId || readCredentialAuthorityKind(params.credentials.token) !== 'account') return;
    try {
        const { claimWorkflowStepSession } = await import('@/sync/api/session/claimWorkflowStepSession');
        const { runWithSessionEnvelopeAuthority } = await import('@/sync/api/session/sessionDataKeyEnvelopeTransport');
        await runWithSessionEnvelopeAuthority({
            scope: { serverId, accountId: parseToken(params.credentials.token) }, signal: params.signal, isCurrent: params.readParams.isCurrent,
        }, async bound => await claimWorkflowStepSession({ ...bound, sessionId: params.sessionId }));
    } catch (error) {
        console.warn('[Session] Step Session stays locked', readSessionMetadataMutationFailureCodeV1(error));
    }
}

/** Ordinary reads publish immediately; explicit maintenance keeps its containing work budget. */
async function completeAuthorizedFullRead(input: Omit<Parameters<typeof maintainAuthorizedFullRead>[0], 'result'> & Readonly<{
    awaitDisplayProjectionMaintenance?: true;
}>): Promise<CapturedTupleRead> {
    let { readParams } = input;
    let result = await fetchAndApplySessionById({ ...readParams, returnUnclaimedStepSession: true });
    if (!result.ok && result.errorCode === 'not_found' && !readParams.prefetched
        && readParams.accessProjectionVersion === undefined && readParams.serverId
        && (readParams.contentDemand === undefined || readParams.contentDemand === 'session')
        && !readParams.signal?.aborted && readParams.isCurrent?.() !== false) {
        // A legacy 404 cannot answer for a Team-only Session until we know the Home's sharing decision.
        const version = await resolveSessionDetailAccessProjectionVersion(readParams.serverId, readParams.signal);
        if (version === 1) {
            readParams = { ...readParams, accessProjectionVersion: version };
            result = await fetchAndApplySessionById({ ...readParams, returnUnclaimedStepSession: true });
        }
    }

    let params = { ...input, readParams, result };
    if (result.unclaimedStepSession) {
        // Nothing is shown before the claim is settled. This read publishes the Session, open or locked.
        await claimLockedStepSession(params);
        params = { ...params, result: await fetchAndApplySessionById({ ...readParams, prefetched: undefined, fresh: true }) };
    }
    if (params.requestedTuple || params.awaitDisplayProjectionMaintenance) return maintainAuthorizedFullRead(params);
    const snapshot = params.result.ok ? params.result.metadataTupleMutationSnapshot : null;
    if (!snapshot || snapshot.mode === 'shared_editor' || readCredentialAuthorityKind(params.credentials.token) !== 'account') return params.result;
    // Reading never refreshes the owner's key copy, so display maintenance waits until it is current.
    if (params.encryption.getSessionEncryption(params.sessionId)?.isOwnKeyRefreshOwed) return params.result;
    const serverId = params.readParams.serverId;
    if (!serverId) {
        console.warn('[SessionDisplay] Owner display maintenance deferred; full read has no captured Home');
        return params.result;
    }
    // The caller can release its read authority as soon as this returns. The
    // existing scoped authority owns the maintenance carrier until its CAS ends.
    // Adopt the read's admitted HTTP witness and subscribe before any await, so
    // disposing the parent observation neither loses invalidation nor adds a read.
    let maintenanceRequest = params.request;
    // The forwarding request lends whichever carrier currently owns maintenance its socket Account
    // observation, so maintenance borrows the settled witness instead of reading currentness per Session.
    const source = createOperationAccountCurrentnessSource({ credentials: params.credentials, serverId,
        initial: params.accountCurrentnessSource.peek(),
        request: bindCurrentAccountEncryptionObservation((path: string, init: RequestInit) => maintenanceRequest(path, init),
            credentials => readAccountEncryptionObservationBinding(maintenanceRequest, credentials)),
    });
    const maintain = async () => {
        await whenLaunchUsable();
        if (params.signal?.aborted || params.isCurrent?.() === false || !source.isCurrent()) return;
        await runWithServerRequestAuthorityForServerAccountScope({ serverId, activeRequest: params.request,
            signal: params.signal }, async authority => {
            const credentials = authority.context.credentials;
            if (!credentials || resolveAuthCredentialsScopeKey(credentials) !== resolveAuthCredentialsScopeKey(params.credentials)) {
                throw new Error('Session display maintenance Account changed');
            }
            maintenanceRequest = authority.request;
            const result = await maintainAuthorizedFullRead({ ...params, credentials, request: authority.request, accountCurrentnessSource: source,
                readParams: { ...params.readParams, request: authority.request, readTransport: authority.readTransport,
                    fetchAccountCurrentness: source.read, ensureAccountCurrentness: source.ensureCurrent,
                    readAccountMaterial: source.readAccountMaterial,
                    isCurrent: () => source.isCurrent() && params.isCurrent?.() !== false },
            });
            const outcome = result.displayProjectionMaintenance;
            if (outcome?.status === 'deferred' && outcome.cause !== undefined) throw outcome.cause;
        });
    };
    fireAndForget(maintain().finally(() => source.dispose()), {
        onError: cause => console.warn('[SessionDisplay] Owner display maintenance deferred',
            readSessionMetadataMutationFailureCodeV1(cause)),
    });
    return params.result;
}

export function throwForFailedSessionHydration(result: Awaited<ReturnType<typeof fetchSessionByIdWithServerScope>>): void {
    if (result.ok) {
        return;
    }

    const errorCode = typeof result.errorCode === 'string' ? result.errorCode : '';
    if (
        isAuthenticationResponseStatus(result.httpStatus)
        || errorCode === 'unauthorized'
        || errorCode === 'forbidden'
        || errorCode === 'not_authenticated'
    ) {
        const status = isAuthenticationResponseStatus(result.httpStatus) ? result.httpStatus : undefined;
        throw createNotAuthenticatedError(status);
    }

    throw new Error(errorCode || 'Failed to hydrate session');
}

export async function fetchSessionByIdWithServerScope(params: Readonly<{
    sessionId: string;
    prefetched?: SessionByIdPrefetchedRead;
    contentDemand?: SessionByIdContentDemand;
    isHistoricalSessionDemandCurrent?: () => boolean;
    serverId?: string | null;
    activeCredentials: AuthCredentials;
    sessionKey?: string | null;
    admittedE2ee?: true;
    composerOptionsInput?: ComposerOptionsInputV1 | null;
    composerOptionsGrant?: ApiTokenGrantV1 | null;
    accountMode?: 'plain' | 'e2ee';
    activeEncryption?: SessionByIdEncryption | null;
    sessionDataKeys: Map<string, Uint8Array>;
    sessionDataKeyEnvelopes?: Map<string, string>;
    activeRequest: (path: string, init?: RequestInit, options?: ServerAccountRequestOptions) => Promise<Response>;
    activeReadTransport?: CapturedServerReadTransport;
    applySessions: (sessions: AppliedSession[]) => void;
    applySessionListRows?: Parameters<typeof fetchAndApplySessionById>[0]['applySessionListRows'];
    getExistingSession?: (sessionId: string) => Session | null | undefined;
    ownerMetadataProjectionBaseline?: Parameters<typeof fetchAndApplySessionById>[0]['ownerMetadataProjectionBaseline'];
    getCurrentSessionListRenderable?: (sessionId: string) => SessionListRenderableSession | null | undefined;
    log: { log: (message: string) => void };
    timeoutMs?: number;
    signal?: AbortSignal;
    includeTurnsProjection?: boolean | 'required';
    initialTranscript?: 'main';
    fresh?: boolean;
    scheduleSessionOpening?: Parameters<typeof fetchAndApplySessionById>[0]['scheduleSessionOpening'];
    /** Explicit list maintenance awaits its CAS inside the containing concurrency budget. */
    awaitDisplayProjectionMaintenance?: true;
    authority?: ServerAccountRequestAuthority;
    /** Shares the exact Account reader selected here; consumers must not resolve it again. */
    onResolvedContext?: (context: ResolvedServerAccountRequestContext) => void;
    accountCurrentness?: AccountEncryptionIdentity;
    isCurrent?: () => boolean;
    onSessionObservation?: Parameters<typeof fetchAndApplySessionById>[0]['onSessionObservation'];
}> & (
    | Readonly<{ includeMetadataTupleMutationSnapshot?: false;
        accountCurrentnessSource?: ReturnType<typeof createOperationAccountCurrentnessSource> }>
    | Readonly<{ includeMetadataTupleMutationSnapshot?: boolean;
        accountCurrentnessSource: ReturnType<typeof createOperationAccountCurrentnessSource> }>
)): Promise<
    Awaited<ReturnType<typeof fetchAndApplySessionById>>
    & Readonly<{
        metadataTupleWriterContext?: SessionMetadataTupleWriterContext;
        displayProjectionMaintenance?: SessionOwnerDisplayMaintenanceResult;
    }>
> {
    if (params.sessionKey !== undefined) {
        return await fetchAndApplySessionById({
            sessionId: params.sessionId, serverId: params.serverId,
            prefetched: params.prefetched,
            contentDemand: params.contentDemand,
            credentials: params.activeCredentials, sessionKey: params.sessionKey, admittedE2ee: params.admittedE2ee,
            composerOptionsInput: params.composerOptionsInput ?? null,
            composerOptionsGrant: params.composerOptionsGrant ?? null,
            accountMode: params.accountMode,
            encryption: getScopedSessionByIdEncryption(params.activeEncryption ?? null),
            sessionDataKeys: params.sessionDataKeys, sessionDataKeyEnvelopes: params.sessionDataKeyEnvelopes,
            request: params.activeRequest,
            applySessions: params.applySessions, applySessionListRows: params.applySessionListRows, getExistingSession: params.getExistingSession,
            ownerMetadataProjectionBaseline: params.ownerMetadataProjectionBaseline,
            getCurrentSessionListRenderable: params.getCurrentSessionListRenderable,
            log: params.log, timeoutMs: params.timeoutMs,
            signal: params.signal,
            includeTurnsProjection: params.includeTurnsProjection, isCurrent: params.isCurrent,
            onSessionObservation: params.onSessionObservation,
            accessProjectionVersion: 1,
        });
    }
    // Ordinary reads collect the tuple for optional maintenance. Only a
    // requested writer capture or explicit recovery needs a new acquisition.
    const fresh = params.fresh ?? params.includeMetadataTupleMutationSnapshot === true;
    const currentSettings = storage.getState().settings;
    // An unqualified request cannot establish a Home from mutable focus.
    // Keep unknown provenance conservative instead of inventing authority.
    const activeCurrentnessServerId = params.authority?.scope.serverId ?? params.serverId;
    const clientEncryptionRequirement = resolveUiClientEncryptionRequirement({
        syncedSettings: currentSettings,
        localSettings: currentSettings,
    });
    const context = params.authority?.context ?? await resolveServerAccountRequestContext({
        serverId: params.serverId ?? null,
        timeoutMs: params.timeoutMs,
        signal: params.signal,
    });
    const ownsContext = !params.authority;
    let ownedAccountCurrentnessSource: ReturnType<typeof createOperationAccountCurrentnessSource> | undefined;
    try {
    params.onResolvedContext?.(context);

    if (context.scope === 'active') {
        const request = params.activeRequest;
        const activeReadTransport = params.authority?.readTransport ?? params.activeReadTransport;
        const accountCurrentnessSource =
            params.accountCurrentnessSource ?? (ownedAccountCurrentnessSource = createOperationAccountCurrentnessSource({
                credentials: params.activeCredentials,
                request,
                readTransport: activeReadTransport,
                initial: params.accountCurrentness,
                serverId: activeCurrentnessServerId,
            }));
        const activeEncryption = getScopedSessionByIdEncryption(
            resolveSessionContentReader(params.activeEncryption ?? null, activeCurrentnessServerId));
        // The Session response enforces persisted Account mode. List-only
        // projection needs identity, never Account/Settings cursor authority.
        const fetchAccountCurrentness = params.contentDemand === 'list-projection' && params.includeMetadataTupleMutationSnapshot !== true
            && readAccountEncryptionObservationBinding(request, params.activeCredentials)
            ? () => fetchAccountEncryptionIdentity(params.activeCredentials, {
                request,
                ...(activeReadTransport ? { readTransport: activeReadTransport } : {}),
                usage: 'identity',
                signal: params.signal,
            })
            : accountCurrentnessSource.read;
        const readParams = {
            sessionId: params.sessionId,
            prefetched: params.prefetched,
            contentDemand: params.contentDemand,
            isHistoricalSessionDemandCurrent: params.isHistoricalSessionDemandCurrent,
            serverId: params.serverId ?? null,
            credentials: params.activeCredentials,
            accountCurrentness: accountCurrentnessSource.peek(),
            fetchAccountCurrentness,
            readAccountMaterial: fetchAccountCurrentness === accountCurrentnessSource.read ? accountCurrentnessSource.readAccountMaterial : undefined,
            ensureAccountCurrentness: accountCurrentnessSource.ensureCurrent,
            encryption: activeEncryption,
            sessionDataKeys: params.sessionDataKeys,
            sessionDataKeyEnvelopes: params.sessionDataKeyEnvelopes,
            request: params.activeRequest,
            readTransport: params.authority?.readTransport ?? params.activeReadTransport,
            signal: params.signal,
            applySessions: params.applySessions,
            applySessionListRows: params.applySessionListRows,
            getExistingSession: params.getExistingSession,
            admittedE2ee: params.admittedE2ee,
            ownerMetadataProjectionBaseline: params.ownerMetadataProjectionBaseline,
            getCurrentSessionListRenderable: params.getCurrentSessionListRenderable,
            log: params.log,
            timeoutMs: params.timeoutMs,
            includeTurnsProjection: params.includeTurnsProjection,
            initialTranscript: params.initialTranscript,
            includeMetadataTupleMutationSnapshot:
                params.includeMetadataTupleMutationSnapshot
                ?? ((params.contentDemand === undefined || params.contentDemand === 'session')
                    && readCredentialAuthorityKind(params.activeCredentials.token) === 'account'),
            fresh,
            scheduleSessionOpening: params.scheduleSessionOpening,
            onSessionObservation: params.onSessionObservation,
            isCurrent: () => accountCurrentnessSource.isCurrent() && params.isCurrent?.() !== false,
            accessProjectionVersion: params.prefetched ? params.prefetched.accessProjectionVersion : readSessionDetailAccessProjectionVersion(params.serverId),
            clientEncryptionRequirement,
        } satisfies Parameters<typeof fetchAndApplySessionById>[0];
        return await completeAuthorizedFullRead({
            readParams,
            awaitDisplayProjectionMaintenance: params.awaitDisplayProjectionMaintenance,
            requestedTuple: params.includeMetadataTupleMutationSnapshot === true,
            credentials: params.activeCredentials,
            accountCurrentnessSource,
            encryption: activeEncryption,
            sessionId: params.sessionId,
            request,
            isCurrent: params.isCurrent,
            signal: params.signal,
        });
    }

    const scopedEncryption =
        getScopedSessionByIdEncryption(resolveSessionContentReader(context.encryption, context.targetServerId));
    // A scoped read admits Sessions under the target Account's own requirement.
    const targetAccountScope = createServerAccountScope(context.targetServerId, context.targetAccountId);
    const scopedClientEncryptionRequirement = targetAccountScope
        ? resolveUiClientEncryptionRequirementForScope({ scope: targetAccountScope, focusedSettings: currentSettings })
        : clientEncryptionRequirement;
    if (!context.credentials) {
        throw new Error(
            `Authentication credentials are required to hydrate session ${params.sessionId}`,
        );
    }
    const request = params.authority?.request
        ?? createServerRequestForResolvedServerScope({
            context,
            activeRequest: params.activeRequest,
        });
    const scopedReadTransport = params.authority?.readTransport;
    const accountCurrentnessSource =
        params.accountCurrentnessSource ?? (ownedAccountCurrentnessSource = createOperationAccountCurrentnessSource({
            credentials: context.credentials,
            request,
            readTransport: scopedReadTransport,
            initial: params.accountCurrentness,
            serverId: context.targetServerId,
        }));
    const fetchAccountCurrentness = params.contentDemand === 'list-projection' && params.includeMetadataTupleMutationSnapshot !== true
        && readAccountEncryptionObservationBinding(request, context.credentials)
        ? () => fetchAccountEncryptionIdentity(context.credentials!, {
            request,
            ...(scopedReadTransport ? { readTransport: scopedReadTransport } : {}),
            usage: 'identity',
            signal: params.signal,
        })
        : accountCurrentnessSource.read;
    const readParams = {
        sessionId: params.sessionId,
        prefetched: params.prefetched,
        contentDemand: params.contentDemand,
        isHistoricalSessionDemandCurrent: params.isHistoricalSessionDemandCurrent,
        serverId: context.targetServerId,
        credentials: context.credentials,
        accountCurrentness: accountCurrentnessSource.peek(),
        fetchAccountCurrentness,
        readAccountMaterial: fetchAccountCurrentness === accountCurrentnessSource.read ? accountCurrentnessSource.readAccountMaterial : undefined,
        ensureAccountCurrentness: accountCurrentnessSource.ensureCurrent,
        encryption: scopedEncryption,
        sessionDataKeys: params.sessionDataKeys,
        sessionDataKeyEnvelopes: params.sessionDataKeyEnvelopes,
        request,
        readTransport: params.authority?.readTransport ?? context.readTransport,
        signal: params.signal,
        applySessions: params.applySessions,
        applySessionListRows: params.applySessionListRows,
        getExistingSession: params.getExistingSession,
        admittedE2ee: params.admittedE2ee,
        ownerMetadataProjectionBaseline: params.ownerMetadataProjectionBaseline,
        getCurrentSessionListRenderable: params.getCurrentSessionListRenderable,
        log: params.log,
        timeoutMs: params.timeoutMs,
        includeTurnsProjection: params.includeTurnsProjection,
        includeMetadataTupleMutationSnapshot:
            params.includeMetadataTupleMutationSnapshot
            ?? ((params.contentDemand === undefined || params.contentDemand === 'session')
                && readCredentialAuthorityKind(context.credentials.token) === 'account'),
        fresh,
        scheduleSessionOpening: params.scheduleSessionOpening,
        onSessionObservation: params.onSessionObservation,
        isCurrent: () => accountCurrentnessSource.isCurrent() && params.isCurrent?.() !== false,
        accessProjectionVersion: params.prefetched ? params.prefetched.accessProjectionVersion : readSessionDetailAccessProjectionVersion(context.targetServerId),
        clientEncryptionRequirement: scopedClientEncryptionRequirement,
    } satisfies Parameters<typeof fetchAndApplySessionById>[0];
    return await completeAuthorizedFullRead({
        readParams,
        awaitDisplayProjectionMaintenance: params.awaitDisplayProjectionMaintenance,
        requestedTuple: params.includeMetadataTupleMutationSnapshot === true,
        credentials: context.credentials,
        accountCurrentnessSource,
        encryption: scopedEncryption,
        sessionId: params.sessionId,
        request,
        isCurrent: params.isCurrent,
        signal: params.signal,
    });
    } finally {
        ownedAccountCurrentnessSource?.dispose();
        if (ownsContext && context.scope === 'scoped') await releaseCompletedServerRequest(context);
    }
}
