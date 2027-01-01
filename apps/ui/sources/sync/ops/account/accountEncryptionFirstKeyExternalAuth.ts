import { Linking, Platform } from 'react-native';
import { HomeCarrierPolicyError } from '@happier-dev/cli-common/homeEnrollment';
import * as WebBrowser from 'expo-web-browser';

import { AccountEncryptionMigrateExternalAuthProofSchema, AccountEncryptionMigrateRequestSchema, AccountEncryptionMigrateUnsignedRequestSchema, createAccountEncryptionMigrateRequestBindingDigestV1, type AccountEncryptionMigrateExternalAuthProof, type AccountEncryptionMigrateRequest } from '@happier-dev/protocol/account/encryptionMigrate';
import { AccountExternalAuthProofV1Schema, type AccountExternalAuthProofV1 } from '@happier-dev/protocol/auth/accountExternalAuthProof';
import { computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createPasswordCredentialMutationDigestV1, createPasswordCredentialTargetDigestV1, PasswordCredentialMutationV1Schema } from '@happier-dev/protocol/auth/passwordMutationChallenge';
import { PlainAccountPasswordCredentialV1Schema, type PlainAccountPasswordCredentialV1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import {
    ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS,
    isLegacyAuthCredentials,
    isTokenOnlyAuthCredentials,
    matchesPendingExternalAuthHomeTarget,
    TokenStorage,
    type AuthCredentials,
    type LegacyAuthCredentials,
    type PendingExternalAuth,
} from '@/auth/storage/tokenStorage';
import { deriveAccountSigningPublicKey, signAccountPayload } from '@/auth/flows/challenge';
import { buildContentKeyBinding } from '@/auth/oauth/contentKeyBinding';
import { isSafeExternalAuthUrl } from '@/auth/providers/externalAuthUrl';
import { withInstalledOAuthReturnScheme } from '@/auth/providers/withInstalledOAuthReturnScheme';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';
import { digest } from '@/platform/digest';
import { getRandomBytes } from '@/platform/cryptoRandom';
import {
    migrateAccountEncryptionMode,
} from '@/sync/api/account/apiAccountEncryptionMigrate';
import {
    fetchAccountEncryptionCurrentness,
} from '@/sync/api/account/apiAccountEncryptionMode';
import {
    getServerFeaturesSnapshot,
    probeServerFeaturesAtUrl,
} from '@/sync/api/capabilities/serverFeaturesClient';
import {
    createServerFetchAtEndpoint,
    type ServerFetch,
} from '@/sync/http/client';
import { HappyError } from '@/utils/errors/errors';
import { parseToken } from '@/utils/auth/parseToken';
import { normalizeInternalReturnPath } from '@/utils/path/routeUtils';
import {
    getActiveServerId,
    getActiveServerUrl,
    getServerProfileById,
    listServerProfiles,
} from '@/sync/domains/server/serverProfiles';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { resolveSavedHomeForCertificate } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { withApprovedHomeCertificateDispatch } from '@/sync/runtime/homeCarrierPolicy';
import { acquireAccountServiceAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { closeHomeAuthenticationTransport } from '@/auth/flows/withHomeAuthenticationTransport';
import { fetchHomeAuthEntry } from '@/auth/entry/authEntryClient';
import {
    projectAuthEntryMethodCapabilities,
    projectAuthenticationMethodCapabilities,
    type AuthenticationMethodCapabilities,
} from '@/auth/capabilities/authMethodCapabilities';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { preparePlainAccountPasswordEnroll } from '@/sync/api/auth/accountSecurity';
import { signAccountEncryptionMigrateToE2eeRequest } from './buildAccountEncryptionMigrateToE2eeRequest';
import { reduceAccountEncryptionMigrationFinishedRunsAfterDeadline } from './selectAccountEncryptionMigrationFinishedRuns';

const FIRST_KEY_PURPOSE = 'account_encryption_first_key';
const PASSWORD_ENROLLMENT_PURPOSE = 'account_password_enrollment';

type FirstKeyMigrationInput = Readonly<{
    accountId: string;
    currentCredentials: AuthCredentials;
    proposedCredentials: LegacyAuthCredentials;
    request: AccountEncryptionMigrateRequest;
}>;

type AccountEncryptionScopeGuard = Readonly<{
    isCurrent(): boolean;
}>;

function assertAccountEncryptionScopeCurrent(scopeGuard: AccountEncryptionScopeGuard | undefined): void {
    if (scopeGuard && !scopeGuard.isCurrent()) {
        throw new Error('account_encryption_scope_changed');
    }
}

type FirstKeyStepUpResult = Readonly<{
    kind: 'mtls' | 'email_password';
    externalAuthProof: AccountEncryptionMigrateExternalAuthProof;
}>;

type FirstKeyStartResult = FirstKeyStepUpResult | Readonly<{
    kind: 'oauth';
    provider: string;
    url: string;
}>;

type FirstKeyAuthorizationInput = FirstKeyMigrationInput & Readonly<{
    linkedProviderIds: readonly string[];
    nativeAuthKey?: string;
    target?: FirstKeyHomeTarget;
    signal?: AbortSignal;
}>;

type FirstKeyAuthorization = Readonly<{ requestDigest: string }> & (
    FirstKeyStepUpResult | Readonly<{ kind: 'oauth'; provider: string }>
);

export type AccountEncryptionFirstKeyCredentialMutationResult =
    | Readonly<{ kind: 'allowed' }>
    | Readonly<{
        kind: 'finish_encryption_setup';
        recovery: AccountEncryptionFirstKeyRecoveryHandle;
    }>;

export type AccountEncryptionFirstKeyAbandonResult =
    | Readonly<{ kind: 'abandoned' }>
    /** The Home already uses this key: it is the only way into the Account. */
    | Readonly<{ kind: 'key_in_use' }>
    /** The Home gave no definite answer, so the key stays. */
    | Readonly<{ kind: 'home_unreachable' }>
    | Readonly<{ kind: 'recovery_failed' }>;

export type AccountEncryptionFirstKeyRejectedCredentialMarkResult =
    | Readonly<{
        kind: 'recorded';
        recovery:
            AccountEncryptionFirstKeyRecoveryHandle;
    }>
    | Readonly<{ kind: 'not_current' }>
    | Readonly<{ kind: 'write_failed' }>;

export type AccountEncryptionFirstKeyRejectedCredentialRecoveryResult =
    | Readonly<{
        kind: 'completed';
        returnTo: string;
        mode: 'e2ee';
        sharedReadersAwaitingEncryption?: true;
    }>
    | Readonly<{ kind: 'not_applicable' }>
    | Readonly<{ kind: 'recovery_failed' }>;

const firstKeyRecoveryHandleBrand = Symbol(
    'account-encryption-first-key-recovery',
);
const firstKeyCredentialPersistenceBrand = Symbol(
    'account-encryption-first-key-credential-persistence',
);

export type AccountEncryptionFirstKeyRecoveryHandle = Readonly<{
    [firstKeyRecoveryHandleBrand]: true;
    pending: PendingExternalAuth;
    serverUrl?: string;
    serverId?: string;
}>;

export type AccountEncryptionFirstKeyCredentialPersistenceAuthorization =
    Readonly<{
        [firstKeyCredentialPersistenceBrand]: true;
        token: string;
    }>;

export type AccountEncryptionFirstKeyCredentialPersistenceOptions =
    Readonly<{
        firstKeyRecoveryAuthorization:
            AccountEncryptionFirstKeyCredentialPersistenceAuthorization;
        target: FirstKeyHomeTarget;
    }>;

type FirstKeyHomeTarget = Readonly<{
    serverUrl: string;
    serverId: string;
}>;

function normalizeFirstKeyHomeTarget(
    value: Readonly<{
        serverUrl?: string | null;
        serverId?: string | null;
    }>,
): FirstKeyHomeTarget {
    const serverUrl = String(value.serverUrl ?? '').trim();
    const serverId = String(value.serverId ?? '').trim();
    if (!serverUrl || !serverId) return invalidExternalAuth();
    return { serverUrl, serverId };
}

async function acquireFirstKeyTargetRequest(
    target: FirstKeyHomeTarget,
    credentials?: AuthCredentials,
    signal?: AbortSignal,
) {
    const serverIdentityId = getServerProfileById(target.serverId)?.serverIdentityId?.trim() ?? target.serverId;
    const acquired = await acquireAccountServiceAuthTransport({ serverIdentityId, canonicalServerUrl: target.serverUrl, certificateScope: 'home' });
    const request = createServerFetchAtEndpoint({
        endpointUrl: target.serverUrl,
        serverId: target.serverId,
        ...acquired.transport,
        runtimeOrigin: acquired.transport.runtimeOrigin ?? undefined,
        ...(credentials ? { credentials } : {}),
        ...(signal ? { signal } : {}),
    });
    return { ...acquired, request, close: () => closeHomeAuthenticationTransport(acquired.close) };
}

export function isAccountEncryptionFirstKeyCredentialPersistenceAuthorized(
    value: unknown,
    credentials: AuthCredentials,
): boolean {
    if (
        !value
        || typeof value !== 'object'
        || !(
            'firstKeyRecoveryAuthorization'
            in value
        )
    ) {
        return false;
    }
    const authorization = (
        value as AccountEncryptionFirstKeyCredentialPersistenceOptions
    ).firstKeyRecoveryAuthorization;
    return (
        authorization
            ?.[firstKeyCredentialPersistenceBrand] === true
        && authorization.token === credentials.token
        && isLegacyAuthCredentials(credentials)
    );
}

function isMarkedFirstKeyCustody(
    value: PendingExternalAuth | null,
): value is PendingExternalAuth {
    return value?.accountEncryptionFirstKey
        ?.migrationSubmissionAttempted === true;
}

export async function guardAccountEncryptionFirstKeyCredentialMutation(
    target?: Readonly<{
        serverUrl: string;
        serverId?: string;
    }>,
): Promise<AccountEncryptionFirstKeyCredentialMutationResult> {
    let pendingState =
        target
            ? await TokenStorage
                .readPendingExternalAuthStateForServerUrl(
                    target.serverUrl,
                    target.serverId
                        ? { serverId: target.serverId }
                        : {},
                )
            : await TokenStorage
                .readPendingExternalAuthState();
    let resolvedTarget = target;
    if (
        !target
        && (
            pendingState.serverMismatch
            || !isMarkedFirstKeyCustody(
                pendingState.value,
            )
        )
    ) {
        for (const profile of listServerProfiles()) {
            const candidate =
                await TokenStorage
                    .readPendingExternalAuthStateForServerUrl(
                        profile.serverUrl,
                        { serverId: profile.id },
                    );
            if (
                candidate.serverMismatch
                || !isMarkedFirstKeyCustody(
                    candidate.value,
                )
            ) {
                continue;
            }
            pendingState = candidate;
            resolvedTarget = {
                serverUrl: profile.serverUrl,
                serverId: profile.id,
            };
            break;
        }
    }
    if (
        (target && pendingState.serverMismatch)
        || !isMarkedFirstKeyCustody(
            pendingState.value,
        )
    ) {
        return { kind: 'allowed' };
    }
    return {
        kind: 'finish_encryption_setup',
        recovery: {
            [firstKeyRecoveryHandleBrand]: true,
            pending: pendingState.value,
            ...(resolvedTarget?.serverUrl
                ? { serverUrl: resolvedTarget.serverUrl }
                : {}),
            ...(resolvedTarget?.serverId
                ? { serverId: resolvedTarget.serverId }
                : {}),
        },
    };
}

export async function abandonAccountEncryptionFirstKeyExternalAuth(
    recovery: AccountEncryptionFirstKeyRecoveryHandle,
    options?: Readonly<{
        /** The person was told that this key can't be checked, and still wants to leave this Home. */
        acceptUnreachableHome?: true;
    }>,
): Promise<AccountEncryptionFirstKeyAbandonResult> {
    if (
        recovery?.[firstKeyRecoveryHandleBrand] !== true
        || !isMarkedFirstKeyCustody(recovery.pending)
    ) {
        return { kind: 'recovery_failed' };
    }
    try {
        if (await isPendingFirstKeyCommitted(recovery)) return { kind: 'key_in_use' };
    } catch {
        if (!options?.acceptUnreachableHome) return { kind: 'home_unreachable' };
    }
    const removed =
        await TokenStorage.clearPendingExternalAuth({
            removeFirstKeyMigrationAttempted:
                recovery.pending,
            ...(recovery.serverUrl
                ? { serverUrl: recovery.serverUrl }
                : {}),
            ...(recovery.serverId
                ? { serverId: recovery.serverId }
                : {}),
        });
    return removed
        ? { kind: 'abandoned' }
        : { kind: 'recovery_failed' };
}

export async function markAccountEncryptionFirstKeyRejectedCredential(
    params: Readonly<{
        recovery:
            AccountEncryptionFirstKeyRecoveryHandle;
        token: string;
    }>,
): Promise<AccountEncryptionFirstKeyRejectedCredentialMarkResult> {
    const { recovery } = params;
    if (
        recovery?.[firstKeyRecoveryHandleBrand] !== true
        || !isMarkedFirstKeyCustody(
            recovery.pending,
        )
        || !recovery.serverUrl
    ) {
        return { kind: 'not_current' };
    }
    const marked =
        await TokenStorage
            .markPendingExternalAuthFirstKeyRejectedCredential({
                expected: recovery.pending,
                token: params.token,
                serverUrl:
                    recovery.serverUrl,
                ...(recovery.serverId
                    ? {
                        serverId:
                            recovery.serverId,
                    }
                    : {}),
            });
    if (marked.kind !== 'recorded') {
        return marked;
    }
    return {
        kind: 'recorded',
        recovery: {
            [firstKeyRecoveryHandleBrand]: true,
            pending: marked.pending,
            serverUrl:
                recovery.serverUrl,
            ...(recovery.serverId
                ? {
                    serverId:
                        recovery.serverId,
                }
                : {}),
        },
    };
}

export async function recoverAccountEncryptionFirstKeyRejectedCredential(
    params: Readonly<{
        recovery:
            AccountEncryptionFirstKeyRecoveryHandle;
        persistCredentials: (
            credentials: LegacyAuthCredentials,
            options:
                AccountEncryptionFirstKeyCredentialPersistenceOptions,
        ) => Promise<Readonly<{ kind: string }>>;
        target?: FirstKeyHomeTarget;
        scopeGuard?: AccountEncryptionScopeGuard;
    }>,
): Promise<AccountEncryptionFirstKeyRejectedCredentialRecoveryResult> {
    const { recovery } = params;
    if (
        recovery?.[firstKeyRecoveryHandleBrand] !== true
        || !isMarkedFirstKeyCustody(recovery.pending)
    ) {
        return { kind: 'recovery_failed' };
    }
    if (
        !recovery.pending.accountEncryptionFirstKey
            ?.rejectedCredentialTokenDigest
    ) {
        return { kind: 'not_applicable' };
    }
    if (!recovery.serverUrl) {
        return { kind: 'recovery_failed' };
    }

    try {
        const state =
            await TokenStorage
                .readExactPendingExternalAuthFirstKeyMigrationAttempt({
                    expected: recovery.pending,
                    serverUrl: recovery.serverUrl,
                    ...(recovery.serverId
                        ? {
                            serverId:
                                recovery.serverId,
                        }
                        : {}),
                });
        const continuation =
            state?.accountEncryptionFirstKey;
        if (
            !state
            || continuation
                ?.migrationSubmissionAttempted !== true
            || !continuation
                .rejectedCredentialTokenDigest
            || typeof state.secret !== 'string'
        ) {
            return { kind: 'recovery_failed' };
        }

        const seed = decodeBase64(
            state.secret,
            'base64url',
        );
        if (seed.length !== 32) {
            return { kind: 'recovery_failed' };
        }
        const pendingTarget = normalizeFirstKeyHomeTarget({
            serverId: recovery.serverId ?? state.serverId,
            serverUrl: recovery.serverUrl ?? state.serverUrl,
        });
        if (params.target && !matchesPendingExternalAuthHomeTarget(pendingTarget, params.target)) {
            return { kind: 'recovery_failed' };
        }
        const target = params.target ?? pendingTarget;
        const serverIdentityId = getServerProfileById(target.serverId)?.serverIdentityId?.trim();
        const acquired = await acquireFirstKeyTargetRequest(target);
        try {
            const { token } = await authGetTokenAtEndpoint({
                endpointUrl: target.serverUrl, canonicalServerUrl: target.serverUrl, serverId: target.serverId,
                ...(serverIdentityId ? { serverIdentityId } : {}),
                ...acquired.transport, runtimeOrigin: acquired.transport.runtimeOrigin ?? undefined,
                secret: seed, expectedAccountId: continuation.accountId,
            });
            if (
                parseToken(token)
                !== continuation.accountId
            ) {
                return { kind: 'recovery_failed' };
            }
            const credentials = {
                token,
                secret: state.secret,
            } as const;
            await assertCommittedFirstKeyCredentialsMatchCustody({
                state,
                credentials,
                request: acquired.request,
            });

            assertAccountEncryptionScopeCurrent(params.scopeGuard);
            const persistence = await params.persistCredentials(
                credentials,
                {
                    firstKeyRecoveryAuthorization: {
                        [firstKeyCredentialPersistenceBrand]: true,
                        token,
                    },
                    target,
                },
            );
            if (persistence.kind !== 'completed') {
                return { kind: 'recovery_failed' };
            }
            if (
                !await TokenStorage
                    .clearPendingExternalAuth({
                        removeFirstKeyMigrationAttempted:
                            state,
                        serverUrl:
                            recovery.serverUrl,
                        ...(recovery.serverId
                            ? {
                                serverId:
                                    recovery.serverId,
                            }
                            : {}),
                    })
            ) {
                return { kind: 'recovery_failed' };
            }
            return {
                kind: 'completed',
                returnTo:
                    resolveFirstKeyReturnTo(state),
                mode: 'e2ee',
                ...(state.accountEncryptionFirstKey?.sharedReadersAwaitingEncryption ? { sharedReadersAwaitingEncryption: true } : {}),
            };
        } finally {
            seed.fill(0);
            await acquired.close();
        }
    } catch {
        return { kind: 'recovery_failed' };
    }
}

function invalidExternalAuth(): never {
    throw new HappyError(
        'first-key-external-auth-invalid',
        false,
        {
            status: 400,
            kind: 'auth',
            code: 'first-key-external-auth-invalid',
        },
    );
}

/**
 * The current-password first-key proof (02.04 :179): the Home verifies the
 * present Account's current Plain password and mints the transition-bound
 * `email_password` variant of the existing first-key proof for this exact
 * migration request digest. Keyless first-key enrollment and a retained-key
 * password-bearing conversion both prove possession of the locally derived sign-in key.
 */
export async function requestAccountEncryptionFirstKeyPasswordProof(params: Readonly<{
    request: ServerFetch;
    token: string;
    authKey: string;
    requestDigest: string;
}>): Promise<AccountEncryptionMigrateExternalAuthProof> {
    const response = await params.request('/v1/auth/email/step-up', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${params.token}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({
            v: 1,
            authKey: params.authKey,
            purpose: FIRST_KEY_PURPOSE,
            requestDigest: params.requestDigest,
        }),
    }, { includeAuth: false, retry: 'none' });
    const payload: unknown = await response.json().catch(() => null);
    const parsed = response.ok && payload && typeof payload === 'object' && 'externalAuthProof' in payload
        ? AccountEncryptionMigrateExternalAuthProofSchema.safeParse(payload.externalAuthProof)
        : null;
    if (!parsed?.success || parsed.data.provider !== 'email_password') return invalidExternalAuth();
    return parsed.data;
}

function unavailableExternalAuth(gatewayUrl?: string): never {
    throw new HappyError(
        'first-key-external-auth-unavailable',
        false,
        {
            status: 400,
            kind: 'auth',
            code: 'first-key-external-auth-unavailable',
            ...(gatewayUrl ? { details: { gatewayUrl } } : {}),
        },
    );
}

function pendingCustodyFailed(): never {
    throw new HappyError(
        'first-key-pending-custody-failed',
        false,
        {
            status: 500,
            kind: 'unknown',
            code: 'first-key-pending-custody-failed',
        },
    );
}

function isDefinitivePreCommitMigrationFailure(
    error: unknown,
): boolean {
    if (!(error instanceof HappyError)) return false;
    const status = error.status;
    return (
        typeof status === 'number'
        && status >= 400
        && status < 500
        && status !== 408
        && status !== 429
    );
}

export async function shouldRetainAccountEncryptionMigrationArtifactUploads(params: Readonly<{
    error: unknown;
    migrationIssued: boolean;
    firstKey?: Readonly<{ accountId: string; request: AccountEncryptionMigrateRequest; target: FirstKeyHomeTarget }>;
}>): Promise<boolean> {
    if (params.firstKey) {
        const { accountId, request, target } = params.firstKey;
        try {
            const pending = await TokenStorage.readPendingExternalAuthStateForServerUrl(target.serverUrl, {
                serverId: target.serverId,
                storageReadFailure: 'surface',
            });
            const firstKey = pending.value?.accountEncryptionFirstKey;
            return !pending.serverMismatch && firstKey?.accountId === accountId
                && firstKey.requestDigest === createAccountEncryptionMigrateRequestBindingDigestV1({ accountId, request, sourceMode: 'plain' });
        } catch {
            // An unreadable custody owner cannot establish that the request was discarded.
            return true;
        }
    }
    return params.migrationIssued && !isDefinitivePreCommitMigrationFailure(params.error);
}

async function clearPendingFirstKeyExternalAuth(
    removeFirstKeyMigrationAttempted?: PendingExternalAuth,
): Promise<void> {
    try {
        const cleared = await TokenStorage.clearPendingExternalAuth(
            removeFirstKeyMigrationAttempted ? { removeFirstKeyMigrationAttempted } : undefined,
        );
        if (cleared) return;
    } catch {
        // Keep the result of the operation when device storage is unavailable.
    }
    console.warn('[accountEncryption] Could not clear pending first-key setup');
}

function normalizeProviderId(value: unknown): string {
    return typeof value === 'string'
        ? value.trim().toLowerCase()
        : '';
}

function isRecord(
    value: unknown,
): value is Record<string, unknown> {
    return Boolean(
        value
        && typeof value === 'object'
        && !Array.isArray(value),
    );
}

function assertFirstKeyMigrationInput(
    input: FirstKeyMigrationInput,
): AccountEncryptionMigrateRequest {
    if (
        !isTokenOnlyAuthCredentials(input.currentCredentials)
        || input.currentCredentials.token
            !== input.proposedCredentials.token
        || !input.proposedCredentials.secret
        || !input.accountId.trim()
    ) {
        return invalidExternalAuth();
    }
    const request =
        AccountEncryptionMigrateRequestSchema.safeParse(input.request);
    if (
        !request.success
        || request.data.toMode !== 'e2ee'
        || request.data.expectedSigningKeyFingerprint !== null
        || request.data.expectedContentKeyFingerprint !== null
        || request.data.externalAuthProof !== undefined
        || !request.data.keyProof
    ) {
        return invalidExternalAuth();
    }
    return request.data;
}

async function assertProposedCredentialsMatchRequest(
    proposedCredentials: LegacyAuthCredentials,
    request: AccountEncryptionMigrateRequest,
): Promise<void> {
    let seed: Uint8Array;
    try {
        seed = decodeBase64(
            proposedCredentials.secret,
            'base64url',
        );
    } catch {
        return invalidExternalAuth();
    }
    if (seed.length !== 32 || !request.keyProof) {
        return invalidExternalAuth();
    }
    const contentBinding = await buildContentKeyBinding(seed);
    if (
        request.keyProof.publicKey
            !== encodeBase64(deriveAccountSigningPublicKey(seed))
        || request.keyProof.contentPublicKey
            !== contentBinding.contentPublicKey
        || request.keyProof.contentPublicKeySig
            !== contentBinding.contentPublicKeySig
    ) {
        return invalidExternalAuth();
    }
}

function resolveFirstKeyReturnTo(
    state: PendingExternalAuth,
): string {
    return normalizeInternalReturnPath(state.returnTo) ?? '/settings/account';
}

/** Whether the Home's Account already uses this pending key. Throws unless the Home gives a definite answer. */
async function isPendingFirstKeyCommitted(recovery: AccountEncryptionFirstKeyRecoveryHandle): Promise<boolean> {
    const state = recovery.pending;
    if (typeof state.secret !== 'string') return invalidExternalAuth();
    const target = normalizeFirstKeyHomeTarget({
        serverId: recovery.serverId ?? state.serverId, serverUrl: recovery.serverUrl ?? state.serverUrl,
    });
    const acquired = await acquireFirstKeyTargetRequest(target);
    try {
        const current = await TokenStorage.getCredentialsForServerUrl(target.serverUrl, { serverId: target.serverId });
        if (current) {
            try {
                return await doesCommittedFirstKeyMatchCustody({
                    state, credentials: { token: current.token, secret: state.secret }, reader: { token: current.token }, request: acquired.request,
                });
            } catch {
                // This sign-in can't answer for the Account. The key itself can.
            }
        }
        const serverIdentityId = getServerProfileById(target.serverId)?.serverIdentityId?.trim();
        try {
            await authGetTokenAtEndpoint({
                endpointUrl: target.serverUrl, canonicalServerUrl: target.serverUrl, serverId: target.serverId,
                ...(serverIdentityId ? { serverIdentityId } : {}),
                ...acquired.transport, runtimeOrigin: acquired.transport.runtimeOrigin ?? undefined,
                secret: decodeBase64(state.secret, 'base64url'), requireExistingAccount: true,
            });
            return true;
        } catch (error) {
            if (error instanceof HappyError && error.code === 'account-not-found') return false;
            throw error;
        }
    } finally {
        await acquired.close();
    }
}

async function assertCommittedFirstKeyCredentialsMatchCustody(
    params: Parameters<typeof doesCommittedFirstKeyMatchCustody>[0],
): Promise<void> {
    if (!await doesCommittedFirstKeyMatchCustody(params)) return invalidExternalAuth();
}

/** Throws when the custody is malformed or the Home does not answer. */
async function doesCommittedFirstKeyMatchCustody(
    params: Readonly<{
        state: PendingExternalAuth;
        credentials: LegacyAuthCredentials;
        /** The sign-in that asks. Without the pending key it can also accept that the Account is still Plain. */
        reader?: AuthCredentials;
        request: ServerFetch;
    }>,
): Promise<boolean> {
    const continuation =
        params.state.accountEncryptionFirstKey;
    if (
        continuation?.migrationSubmissionAttempted !== true
        || params.state.secret !== params.credentials.secret
        || parseToken(params.credentials.token)
            !== continuation.accountId
    ) {
        return invalidExternalAuth();
    }

    const current =
        await fetchAccountEncryptionCurrentness(
            params.reader ?? params.credentials,
            { request: params.request },
        );
    // Nothing was committed, whatever state this device's own record is in.
    if (current.mode !== 'e2ee') return false;

    let rawRequest: unknown;
    try {
        rawRequest = JSON.parse(
            continuation.requestJson,
        );
    } catch {
        return invalidExternalAuth();
    }
    const parsedRequest =
        AccountEncryptionMigrateRequestSchema.safeParse(
            rawRequest,
        );
    if (
        !parsedRequest.success
        || parsedRequest.data.toMode !== 'e2ee'
        || !parsedRequest.data.keyProof
        || !parsedRequest.data.keyProof.contentPublicKey
        || createAccountEncryptionMigrateRequestBindingDigestV1({
            request: parsedRequest.data,
            accountId: continuation.accountId,
            sourceMode: 'plain',
        }) !== continuation.requestDigest
    ) {
        return invalidExternalAuth();
    }

    await assertProposedCredentialsMatchRequest(
        params.credentials,
        parsedRequest.data,
    );
    const expectedSigningKeyFingerprint =
        computeAccountEncryptionMigrateKeyFingerprintV1(
            decodeBase64(
                parsedRequest.data.keyProof.publicKey,
                'base64url',
            ),
        );
    const expectedContentKeyFingerprint =
        computeAccountEncryptionMigrateKeyFingerprintV1(
            decodeBase64(
                parsedRequest.data.keyProof.contentPublicKey,
                'base64url',
            ),
        );
    return current.signingKeyFingerprint === expectedSigningKeyFingerprint
        && current.contentKeyFingerprint === expectedContentKeyFingerprint;
}

function resolveLinkedPurposeBoundProviderFromCapabilities(
    linkedProviderIds: readonly string[],
    capabilities: AuthenticationMethodCapabilities,
): string | null {
    const availableProviderIds = [
        ...capabilities.configuredKeylessProviderIds,
        ...(capabilities.keylessLoginMethodIds.includes('mtls') ? ['mtls'] : []),
    ];
    return resolveLinkedPurposeBoundProvider(linkedProviderIds, availableProviderIds);
}

function resolveLinkedPurposeBoundProvider(
    linkedProviderIds: readonly string[],
    availableProviderIds: readonly string[],
): string | null {
    const available = new Set(availableProviderIds.map(normalizeProviderId).filter(Boolean));
    for (const rawProviderId of linkedProviderIds) {
        const providerId = normalizeProviderId(rawProviderId);
        if (providerId && available.has(providerId)) return providerId;
    }
    return null;
}

async function createProof(): Promise<Readonly<{
    proof: string;
    proofHash: string;
}>> {
    const proof = encodeBase64(
        getRandomBytes(32),
        'base64url',
    );
    const proofHash = encodeHex(
        await digest(
            'SHA-256',
            new TextEncoder().encode(proof),
        ),
    ).toLowerCase();
    return { proof, proofHash };
}

async function requestCertificateStepUp(input: Readonly<{
    target: FirstKeyHomeTarget;
    credentials: AuthCredentials;
    purpose: typeof FIRST_KEY_PURPOSE | typeof PASSWORD_ENROLLMENT_PURPOSE;
    proofHash: string;
    requestDigest: string;
    signal?: AbortSignal;
}>): Promise<Readonly<{ ok: boolean; payload: unknown }> | null> {
    const target = resolveSavedHomeForCertificate({
        serverId: input.target.serverId,
        expectedServerUrl: input.target.serverUrl,
    });
    const certificateTarget = target?.certificateTarget;
    if (certificateTarget?.status === 'confirmation_required') {
        return input.purpose === FIRST_KEY_PURPOSE
            ? unavailableExternalAuth(certificateTarget.applicationUrl)
            : unavailablePasswordEnrollmentExternalAuth(certificateTarget.applicationUrl);
    }
    if (!target || certificateTarget?.status !== 'ready') return null;
    try {
        return await withApprovedHomeCertificateDispatch({
            target: certificateTarget,
            canonicalAuthUrl: target.canonicalServerUrl,
            expectedHome: {
                serverIdentityId: target.serverIdentityId,
                verification: { kind: 'authenticated', token: input.credentials.token },
            },
            credentials: input.credentials,
            ...(input.signal ? { signal: input.signal } : {}),
        }, request => request('/v1/auth/mtls', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                purpose: input.purpose,
                proofHash: input.proofHash,
                requestDigest: input.requestDigest,
            }),
        }, async response => ({
            ok: response.ok,
            payload: await response.json().catch(() => null) as unknown,
        })));
    } catch (error) {
        if (error instanceof HomeCarrierPolicyError && error.code === 'identity_mismatch') return null;
        throw error;
    }
}

function resolveFirstKeyHomeTarget(target: FirstKeyHomeTarget | undefined): FirstKeyHomeTarget {
    return normalizeFirstKeyHomeTarget(target ?? { serverId: getActiveServerId(), serverUrl: getActiveServerUrl() });
}

async function prepareFirstKeyAuthorizationAtTarget(
    params: FirstKeyAuthorizationInput,
    target: FirstKeyHomeTarget,
    acquired: Awaited<ReturnType<typeof acquireFirstKeyTargetRequest>>,
    requestDigest: string,
): Promise<FirstKeyAuthorization> {
    if (params.nativeAuthKey !== undefined) {
        return {
            kind: 'email_password', requestDigest,
            externalAuthProof: await requestAccountEncryptionFirstKeyPasswordProof({
                request: acquired.request, token: params.currentCredentials.token, authKey: params.nativeAuthKey, requestDigest,
            }),
        };
    }
    const accountScope = createServerAccountScope(target.serverId, params.accountId);
    if (!accountScope) return invalidExternalAuth();
    const authEntry = await fetchHomeAuthEntry({
        accountScope,
        endpointUrl: target.serverUrl,
        serverId: target.serverId,
    });
    let capabilities: AuthenticationMethodCapabilities;
    if (authEntry.kind === 'ready' && authEntry.projection.state === 'ready') {
        capabilities = projectAuthEntryMethodCapabilities(authEntry.projection);
    } else if (authEntry.kind === 'unsupported') {
        // Only a server that genuinely lacks the contextual endpoint may use
        // the canonical released-feature adapter. Incompatible or unavailable
        // current responses must not silently downgrade to legacy decisions.
        const snapshot = params.target
            ? await probeServerFeaturesAtUrl({
                endpointUrl: target.serverUrl,
                serverId: target.serverId,
                ...acquired.transport,
                runtimeOrigin: acquired.transport.runtimeOrigin ?? undefined,
                force: true,
            })
            : await getServerFeaturesSnapshot({
                force: true,
                serverId: target.serverId,
            });
        if (snapshot.status !== 'ready') return unavailableExternalAuth();
        capabilities = projectAuthenticationMethodCapabilities(snapshot.features);
    } else {
        return unavailableExternalAuth();
    }
    const provider = resolveLinkedPurposeBoundProviderFromCapabilities(
        params.linkedProviderIds,
        capabilities,
    ) ?? unavailableExternalAuth();
    if (provider !== 'mtls') return { kind: 'oauth', provider, requestDigest };

    const { proof, proofHash } = await createProof();
    const response = await requestCertificateStepUp({
        target, credentials: params.currentCredentials, purpose: FIRST_KEY_PURPOSE,
        proofHash, requestDigest, signal: params.signal,
    });
    if (!response) return unavailableExternalAuth();
    const { payload } = response;
    if (!response.ok || !isRecord(payload) || payload.success !== true || typeof payload.pending !== 'string') {
        return invalidExternalAuth();
    }
    return {
        kind: 'mtls', requestDigest,
        externalAuthProof: AccountEncryptionMigrateExternalAuthProofSchema.parse({ provider, pending: payload.pending, proof }),
    };
}

/** A synchronous proof can be measured with the exact request before the person consents. */
export async function prepareAccountEncryptionFirstKeyExternalAuth(params: FirstKeyAuthorizationInput): Promise<FirstKeyAuthorization> {
    const target = resolveFirstKeyHomeTarget(params.target);
    const acquired = await acquireFirstKeyTargetRequest(target, undefined, params.signal);
    try {
        const request = assertFirstKeyMigrationInput(params);
        const requestDigest = createAccountEncryptionMigrateRequestBindingDigestV1({ request, accountId: params.accountId, sourceMode: 'plain' });
        return await prepareFirstKeyAuthorizationAtTarget(params, target, acquired, requestDigest);
    } finally {
        await acquired.close();
    }
}

export async function startAccountEncryptionFirstKeyExternalAuth(
    params: FirstKeyAuthorizationInput & Readonly<{
        preparedAuthorization?: FirstKeyAuthorization;
        selectedFinishedRunCount?: number;
        replaceRolledBackAttempt?: PendingExternalAuth;
        sharedReadersAwaitingEncryption?: true;
        returnTo: string;
    }>,
): Promise<FirstKeyStartResult> {
    // Capture before the first await. A focus change may happen while secure
    // pending custody or provider parameters are being prepared.
    const target = resolveFirstKeyHomeTarget(params.target);
    const acquired = await acquireFirstKeyTargetRequest(target, undefined, params.signal);
    const requestAtTarget = acquired.request;
    let replacementStarted = false;
    try {
        if (params.replaceRolledBackAttempt) {
            const cleared = await TokenStorage.clearPendingExternalAuth({
                ...target,
                removeFirstKeyMigrationAttempted: params.replaceRolledBackAttempt,
            });
            if (!cleared) return pendingCustodyFailed();
        } else {
            await TokenStorage.clearPendingExternalAuth();
        }
        replacementStarted = true;
        const request = assertFirstKeyMigrationInput(params);
        await assertProposedCredentialsMatchRequest(params.proposedCredentials, request);
        const requestDigest = createAccountEncryptionMigrateRequestBindingDigestV1({ request, accountId: params.accountId, sourceMode: 'plain' });
        const authorization = params.preparedAuthorization?.requestDigest === requestDigest
            ? params.preparedAuthorization
            : await prepareFirstKeyAuthorizationAtTarget(params, target, acquired, requestDigest);
        const createdAt = Date.now();
        const serverContext = { serverId: target.serverId, serverUrl: target.serverUrl };
        const createPendingContinuation = (pending?: string) => ({
            accountId: params.accountId,
            requestDigest,
            requestJson: JSON.stringify(params.request),
            ...(authorization.kind === 'oauth' && params.selectedFinishedRunCount
                ? { selectedFinishedRunCount: params.selectedFinishedRunCount } : {}),
            ...(params.sharedReadersAwaitingEncryption ? { sharedReadersAwaitingEncryption: params.sharedReadersAwaitingEncryption } : {}),
            createdAt,
            expiresAt: createdAt + ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS,
            ...(pending ? { pending } : {}),
        });
        if (authorization.kind !== 'oauth') {
            const { kind, externalAuthProof } = authorization;
            const stored = await TokenStorage.setPendingExternalAuth({
                provider: externalAuthProof.provider,
                proof: externalAuthProof.proof,
                secret: params.proposedCredentials.secret,
                returnTo: params.returnTo,
                ...serverContext,
                accountEncryptionFirstKey: createPendingContinuation(externalAuthProof.pending),
            }, target);
            if (!stored) return unavailableExternalAuth();
            return { kind, externalAuthProof };
        }
        const { provider } = authorization;
        const { proof, proofHash } = await createProof();
        const stored =
            await TokenStorage.setPendingExternalAuth({
                provider,
                proof,
                secret: params.proposedCredentials.secret,
                returnTo: params.returnTo,
                ...serverContext,
                accountEncryptionFirstKey:
                    createPendingContinuation(),
            }, target);
        if (!stored) {
            return unavailableExternalAuth();
        }

        const query = new URLSearchParams({
            mode: 'keyless',
            purpose: FIRST_KEY_PURPOSE,
            proofHash,
            requestDigest,
        });
        const response = await requestAtTarget(
            await withInstalledOAuthReturnScheme(`/v1/auth/external/${
                encodeURIComponent(provider)
            }/params?${query.toString()}`, { serverId: target.serverId, request: requestAtTarget }, false),
            {
                method: 'GET',
                headers: {
                    Authorization:
                        `Bearer ${params.currentCredentials.token}`,
                },
            },
            { includeAuth: false, retry: 'none' },
        );
        const payload: unknown =
            await response.json().catch(() => null);
        if (
            !response.ok
            || !isRecord(payload)
            || typeof payload.url !== 'string'
        ) {
            return unavailableExternalAuth();
        }
        return {
            kind: 'oauth',
            provider,
            url: payload.url,
        };
    } catch (error) {
        if (replacementStarted) await clearPendingFirstKeyExternalAuth();
        throw error;
    } finally {
        await acquired.close();
    }
}

export async function openPurposeBoundAccountExternalAuthUrl(
    url: string,
): Promise<void> {
    if (!isSafeExternalAuthUrl(url)) {
        retireAccountPasswordEnrollmentExternalAuthCustody();
        await TokenStorage.clearPendingExternalAuth();
        return invalidExternalAuth();
    }
    try {
        if (Platform.OS === 'web') {
            const browserGlobal =
                globalThis as typeof globalThis & {
                    window?: {
                        location?: {
                            assign?: (value: string) => void;
                        };
                    };
                };
            const location = browserGlobal.window?.location;
            if (typeof location?.assign !== 'function') {
                return invalidExternalAuth();
            }
            location.assign(url);
            return;
        }
        if (!await Linking.canOpenURL(url)) {
            return invalidExternalAuth();
        }
        await Linking.openURL(url);
    } catch (error) {
        retireAccountPasswordEnrollmentExternalAuthCustody();
        await TokenStorage.clearPendingExternalAuth();
        throw error;
    }
}

export const openAccountEncryptionFirstKeyExternalAuthUrl =
    openPurposeBoundAccountExternalAuthUrl;

type AccountPasswordEnrollmentHomeTarget = FirstKeyHomeTarget;

const ACCOUNT_PASSWORD_ENROLLMENT_PENDING_TTL_MS =
    ACCOUNT_ENCRYPTION_FIRST_KEY_PENDING_TTL_MS;

type AccountPasswordEnrollmentExternalAuthCustody = Readonly<{
    ceremonyId: number;
    provider: string;
    proof: string;
    accountId: string;
    normalizedNativeEmail: string;
    targetCredential: PlainAccountPasswordCredentialV1;
    requestDigest: string;
    createdAt: number;
    expiresAt: number;
    returnTo: string;
    target: AccountPasswordEnrollmentHomeTarget;
    callbackClaimed: boolean;
    pending?: string;
}>;

let accountPasswordEnrollmentCeremonySequence = 0;
let accountPasswordEnrollmentExternalAuthCustody:
    | AccountPasswordEnrollmentExternalAuthCustody
    | null = null;
let accountPasswordEnrollmentExpiryTimer:
    | ReturnType<typeof setTimeout>
    | null = null;

function retireAccountPasswordEnrollmentExternalAuthCustody(
    ceremonyId?: number,
): void {
    if (
        ceremonyId !== undefined
        && accountPasswordEnrollmentExternalAuthCustody?.ceremonyId
            !== ceremonyId
    ) return;
    if (accountPasswordEnrollmentExpiryTimer !== null) {
        clearTimeout(accountPasswordEnrollmentExpiryTimer);
        accountPasswordEnrollmentExpiryTimer = null;
    }
    accountPasswordEnrollmentExternalAuthCustody = null;
}

function installAccountPasswordEnrollmentExternalAuthCustody(
    custody: Omit<AccountPasswordEnrollmentExternalAuthCustody, 'ceremonyId'>,
): AccountPasswordEnrollmentExternalAuthCustody {
    retireAccountPasswordEnrollmentExternalAuthCustody();
    const installed = {
        ...custody,
        ceremonyId: ++accountPasswordEnrollmentCeremonySequence,
    };
    accountPasswordEnrollmentExternalAuthCustody = installed;
    accountPasswordEnrollmentExpiryTimer = setTimeout(() => {
        retireAccountPasswordEnrollmentExternalAuthCustody(
            installed.ceremonyId,
        );
    }, Math.max(0, installed.expiresAt - Date.now()));
    const unref = (
        accountPasswordEnrollmentExpiryTimer as unknown as {
            unref?: () => void;
        }
    ).unref;
    unref?.call(accountPasswordEnrollmentExpiryTimer);
    return installed;
}

function readAccountPasswordEnrollmentExternalAuthCustody(
): AccountPasswordEnrollmentExternalAuthCustody | null {
    const custody = accountPasswordEnrollmentExternalAuthCustody;
    if (!custody) return null;
    if (Date.now() >= custody.expiresAt) {
        retireAccountPasswordEnrollmentExternalAuthCustody(
            custody.ceremonyId,
        );
        return null;
    }
    return custody;
}

export function clearAccountPasswordEnrollmentExternalAuthCustody(
    expected?: Readonly<{
        accountId: string;
        target: AccountPasswordEnrollmentHomeTarget;
        includingClaimed?: true;
    }>,
): void {
    const custody = readAccountPasswordEnrollmentExternalAuthCustody();
    if (!custody) return;
    if (
        expected
        && custody.callbackClaimed
        && expected.includingClaimed !== true
    ) return;
    if (
        expected
        && (
            custody.accountId !== expected.accountId
            || custody.target.serverId !== expected.target.serverId
            || custody.target.serverUrl.replace(/\/+$/, '')
                !== expected.target.serverUrl.replace(/\/+$/, '')
        )
    ) return;
    retireAccountPasswordEnrollmentExternalAuthCustody(
        custody.ceremonyId,
    );
}

export function readAccountPasswordEnrollmentExternalAuthCallbackContext(
    provider: string,
): Readonly<{
    target: AccountPasswordEnrollmentHomeTarget;
}> | null {
    const custody = readAccountPasswordEnrollmentExternalAuthCustody();
    if (!custody) return null;
    if (
        normalizeProviderId(custody.provider)
        !== normalizeProviderId(provider)
    ) {
        retireAccountPasswordEnrollmentExternalAuthCustody(
            custody.ceremonyId,
        );
        return null;
    }
    // This read is the callback route's claim, not a reusable lookup. Keep the
    // claimed bytes for the already-running callback -> Settings handoff, but
    // never expose them to a replayed/remounted callback route.
    if (custody.callbackClaimed) return null;
    accountPasswordEnrollmentExternalAuthCustody = {
        ...custody,
        callbackClaimed: true,
    };
    return { target: custody.target };
}

type AccountPasswordEnrollmentStartResult =
    | Readonly<{ kind: 'oauth'; provider: string; url: string }>
    | Readonly<{
        kind: 'mtls';
        normalizedNativeEmail: string;
        targetCredential: PlainAccountPasswordCredentialV1;
        externalAuthProof: AccountExternalAuthProofV1;
    }>;

function invalidPasswordEnrollmentExternalAuth(): never {
    throw new HappyError('password-enrollment-external-auth-invalid', false, {
        status: 400,
        kind: 'auth',
        code: 'password-enrollment-external-auth-invalid',
    });
}

function unavailablePasswordEnrollmentExternalAuth(gatewayUrl?: string): never {
    throw new HappyError('password-enrollment-external-auth-unavailable', false, {
        status: 400,
        kind: 'auth',
        code: 'password-enrollment-external-auth-unavailable',
        ...(gatewayUrl ? { details: { gatewayUrl } } : {}),
    });
}

function assertPasswordEnrollmentIdentity(
    credentials: AuthCredentials,
    accountId: string,
): void {
    try {
        if (parseToken(credentials.token) !== accountId) invalidPasswordEnrollmentExternalAuth();
    } catch {
        invalidPasswordEnrollmentExternalAuth();
    }
}

function selectPasswordEnrollmentExternalAuthProvider(
    linkedProviderIds: readonly string[],
    projection: Parameters<typeof projectAuthEntryMethodCapabilities>[0],
): string {
    return resolveLinkedPurposeBoundProviderFromCapabilities(
        linkedProviderIds,
        projectAuthEntryMethodCapabilities(projection),
    )
        ?? unavailablePasswordEnrollmentExternalAuth();
}

function passwordEnrollmentContinuationMatches(
    state: AccountPasswordEnrollmentExternalAuthCustody | null,
    params: Readonly<{
        accountId: string;
        target: AccountPasswordEnrollmentHomeTarget;
        provider?: string;
    }>,
): state is AccountPasswordEnrollmentExternalAuthCustody {
    if (!state) return false;
    const targetCredential = PlainAccountPasswordCredentialV1Schema.safeParse(
        state.targetCredential,
    );
    if (!targetCredential.success) return false;
    const mutation = PasswordCredentialMutationV1Schema.safeParse({
        v: 1,
        action: 'connect',
        accountId: state.accountId,
        expectedCredentialRevision: null,
        normalizedNativeEmail: state.normalizedNativeEmail,
        newCredentialDigest: createPasswordCredentialTargetDigestV1(
            targetCredential.data,
        ),
    });
    return Boolean(
        mutation.success
        && createPasswordCredentialMutationDigestV1(mutation.data)
            === state.requestDigest
        && state.accountId === params.accountId
        && state.target.serverId === params.target.serverId
        && state.target.serverUrl.replace(/\/+$/, '') === params.target.serverUrl.replace(/\/+$/, '')
        && (!params.provider || normalizeProviderId(state.provider) === normalizeProviderId(params.provider))
        && Date.now() < state.expiresAt,
    );
}

export async function startAccountPasswordEnrollmentExternalAuth(params: Readonly<{
    accountId: string;
    currentCredentials: AuthCredentials;
    linkedProviderIds: readonly string[];
    normalizedNativeEmail: string;
    newPassword: string;
    signal?: AbortSignal;
    returnTo: string;
    target: AccountPasswordEnrollmentHomeTarget;
}>): Promise<AccountPasswordEnrollmentStartResult> {
    const target = normalizeFirstKeyHomeTarget(params.target);
    assertPasswordEnrollmentIdentity(params.currentCredentials, params.accountId);
    const returnTo = normalizeInternalReturnPath(params.returnTo);
    const accountScope = createServerAccountScope(target.serverId, params.accountId);
    if (!returnTo || !accountScope) return invalidPasswordEnrollmentExternalAuth();
    retireAccountPasswordEnrollmentExternalAuthCustody();
    const acquired = await acquireFirstKeyTargetRequest(
        target,
        params.currentCredentials,
        params.signal,
    );
    try {
        const entry = await fetchHomeAuthEntry({
            accountScope,
            endpointUrl: target.serverUrl,
            serverId: target.serverId,
        });
        if (entry.kind !== 'ready' || entry.projection.state !== 'ready') {
            return unavailablePasswordEnrollmentExternalAuth();
        }
        const provider = selectPasswordEnrollmentExternalAuthProvider(
            params.linkedProviderIds,
            entry.projection,
        );
        const targetCredential = await preparePlainAccountPasswordEnroll(
            acquired.request,
            {
                normalizedNativeEmail: params.normalizedNativeEmail,
                newPassword: params.newPassword,
                ...(params.signal ? { signal: params.signal } : {}),
            },
        );
        const mutation = PasswordCredentialMutationV1Schema.parse({
            v: 1,
            action: 'connect',
            accountId: params.accountId,
            expectedCredentialRevision: null,
            normalizedNativeEmail: params.normalizedNativeEmail,
            newCredentialDigest:
                createPasswordCredentialTargetDigestV1(targetCredential),
        });
        const requestDigest =
            createPasswordCredentialMutationDigestV1(mutation);
        const normalizedNativeEmail = mutation.normalizedNativeEmail;
        if (!normalizedNativeEmail) return invalidPasswordEnrollmentExternalAuth();
        const { proof, proofHash } = await createProof();
        const createdAt = Date.now();
        const custody = {
            accountId: params.accountId,
            provider,
            proof,
            normalizedNativeEmail,
            targetCredential,
            requestDigest,
            createdAt,
            expiresAt: createdAt + ACCOUNT_PASSWORD_ENROLLMENT_PENDING_TTL_MS,
            returnTo,
            target,
            callbackClaimed: false,
        };
        if (provider === 'mtls') {
            const response = await requestCertificateStepUp({
                target, credentials: params.currentCredentials, purpose: PASSWORD_ENROLLMENT_PURPOSE,
                proofHash, requestDigest, signal: params.signal,
            });
            if (!response) return unavailablePasswordEnrollmentExternalAuth();
            const { payload } = response;
            if (!response.ok || !isRecord(payload) || payload.success !== true || typeof payload.pending !== 'string') {
                retireAccountPasswordEnrollmentExternalAuthCustody();
                return invalidPasswordEnrollmentExternalAuth();
            }
            const externalAuthProof = AccountExternalAuthProofV1Schema.parse({
                provider,
                pending: payload.pending,
                proof,
            });
            return {
                kind: 'mtls',
                normalizedNativeEmail,
                targetCredential,
                externalAuthProof,
            };
        }
        installAccountPasswordEnrollmentExternalAuthCustody(custody);
        const query = new URLSearchParams({
            mode: 'keyless',
            purpose: PASSWORD_ENROLLMENT_PURPOSE,
            proofHash,
            requestDigest,
        });
        const response = await acquired.request(
            await withInstalledOAuthReturnScheme(
                `/v1/auth/external/${encodeURIComponent(provider)}/params?${query.toString()}`,
                { serverId: target.serverId, request: acquired.request },
                false,
            ),
            {
                method: 'GET',
                headers: { Authorization: `Bearer ${params.currentCredentials.token}` },
            },
            { includeAuth: false, retry: 'none' },
        );
        const payload: unknown = await response.json().catch(() => null);
        if (!response.ok || !isRecord(payload) || typeof payload.url !== 'string') {
            retireAccountPasswordEnrollmentExternalAuthCustody();
            return unavailablePasswordEnrollmentExternalAuth();
        }
        return { kind: 'oauth', provider, url: payload.url };
    } catch (error) {
        retireAccountPasswordEnrollmentExternalAuthCustody();
        throw error;
    } finally {
        await acquired.close();
    }
}

export async function resumeAccountPasswordEnrollmentExternalAuth(params: Readonly<{
    provider: string;
    pending: string | null;
    currentCredentials: AuthCredentials;
    target: AccountPasswordEnrollmentHomeTarget;
}>): Promise<Readonly<{ returnTo: string }>> {
    const target = normalizeFirstKeyHomeTarget(params.target);
    const accountId = parseToken(params.currentCredentials.token);
    const custody = readAccountPasswordEnrollmentExternalAuthCustody();
    if (
        !params.pending
        || !passwordEnrollmentContinuationMatches(custody, { accountId, target, provider: params.provider })
    ) {
        retireAccountPasswordEnrollmentExternalAuthCustody();
        return invalidPasswordEnrollmentExternalAuth();
    }
    // The callback pending is the one settlement point for this ceremony.
    // A duplicate callback route (including React strict-mode remounts) must
    // fail without erasing the already-settled same-process handoff that the
    // Account Security route still needs to consume.
    if (custody.pending !== undefined) {
        return invalidPasswordEnrollmentExternalAuth();
    }
    AccountExternalAuthProofV1Schema.parse({
        provider: custody.provider,
        pending: params.pending,
        proof: custody.proof,
    });
    installAccountPasswordEnrollmentExternalAuthCustody({
        ...custody,
        pending: params.pending,
    });
    return { returnTo: normalizeInternalReturnPath(custody.returnTo) ?? '/settings/account/security' };
}

export async function cancelAccountPasswordEnrollmentExternalAuth(params: Readonly<{
    provider: string;
    currentCredentials: AuthCredentials | null;
    target: AccountPasswordEnrollmentHomeTarget;
}>): Promise<Readonly<{ returnTo: string }>> {
    const target = normalizeFirstKeyHomeTarget(params.target);
    const custody = readAccountPasswordEnrollmentExternalAuthCustody();
    let returnTo = '/settings/account/security';
    if (custody && params.currentCredentials) {
        let accountId: string | null = null;
        try {
            accountId = parseToken(params.currentCredentials.token);
        } catch {
            accountId = null;
        }
        if (accountId && passwordEnrollmentContinuationMatches(custody, {
            accountId,
            target,
            provider: params.provider,
        })) {
            const candidate = normalizeInternalReturnPath(custody.returnTo);
            if (
                candidate === '/settings/account/security'
                || candidate?.startsWith('/settings/account/security?')
            ) {
                returnTo = candidate;
            }
        }
    }
    retireAccountPasswordEnrollmentExternalAuthCustody();
    return { returnTo };
}

export type AccountPasswordEnrollmentExternalAuthSessionResult =
    | Readonly<{ kind: 'opened' }>
    | Readonly<{ kind: 'completed' }>
    | Readonly<{ kind: 'cancelled' }>;

/**
 * Keeps the prepared Plain credential and its proof in the originating process.
 * Native callbacks already return to that process through Linking; web must use
 * the existing Expo auth-session popup so a full-page navigation cannot destroy
 * the only (intentionally non-persisted) custody of the password mutation.
 */
export async function openAccountPasswordEnrollmentExternalAuthSession(
    params: Readonly<{
        kind: 'oauth';
        provider: string;
        url: string;
        currentCredentials: AuthCredentials;
        target: AccountPasswordEnrollmentHomeTarget;
    }>,
): Promise<AccountPasswordEnrollmentExternalAuthSessionResult> {
    if (!isSafeExternalAuthUrl(params.url)) {
        retireAccountPasswordEnrollmentExternalAuthCustody();
        return invalidPasswordEnrollmentExternalAuth();
    }
    if (Platform.OS !== 'web') {
        await openPurposeBoundAccountExternalAuthUrl(params.url);
        return { kind: 'opened' };
    }

    const browserGlobal = globalThis as typeof globalThis & {
        window?: { location?: { origin?: string } };
    };
    const origin = browserGlobal.window?.location?.origin;
    let callbackUrl: URL;
    try {
        callbackUrl = new URL(
            `/oauth/${encodeURIComponent(params.provider)}`,
            origin,
        );
    } catch {
        retireAccountPasswordEnrollmentExternalAuthCustody();
        return invalidPasswordEnrollmentExternalAuth();
    }

    try {
        const result = await WebBrowser.openAuthSessionAsync(
            params.url,
            callbackUrl.toString(),
        );
        if (result.type !== 'success') {
            await cancelAccountPasswordEnrollmentExternalAuth({
                provider: params.provider,
                currentCredentials: params.currentCredentials,
                target: params.target,
            });
            return { kind: 'cancelled' };
        }

        let returned: URL;
        try {
            returned = new URL(result.url);
        } catch {
            retireAccountPasswordEnrollmentExternalAuthCustody();
            return invalidPasswordEnrollmentExternalAuth();
        }
        if (
            returned.origin !== callbackUrl.origin
            || returned.pathname !== callbackUrl.pathname
            || returned.searchParams.get('flow') !== 'auth'
            || returned.searchParams.get('purpose')
                !== PASSWORD_ENROLLMENT_PURPOSE
        ) {
            retireAccountPasswordEnrollmentExternalAuthCustody();
            return invalidPasswordEnrollmentExternalAuth();
        }
        if (returned.searchParams.has('error')) {
            await cancelAccountPasswordEnrollmentExternalAuth({
                provider: params.provider,
                currentCredentials: params.currentCredentials,
                target: params.target,
            });
            return { kind: 'cancelled' };
        }

        const pending = returned.searchParams.get('pending');
        if (!pending) {
            retireAccountPasswordEnrollmentExternalAuthCustody();
            return invalidPasswordEnrollmentExternalAuth();
        }
        await resumeAccountPasswordEnrollmentExternalAuth({
            provider: params.provider,
            pending,
            currentCredentials: params.currentCredentials,
            target: params.target,
        });
        return { kind: 'completed' };
    } catch (error) {
        retireAccountPasswordEnrollmentExternalAuthCustody();
        throw error;
    }
}

export async function readAccountPasswordEnrollmentExternalAuthProof(params: Readonly<{
    accountId: string;
    currentCredentials: AuthCredentials;
    target: AccountPasswordEnrollmentHomeTarget;
}>): Promise<Readonly<{
    normalizedNativeEmail: string;
    targetCredential: PlainAccountPasswordCredentialV1;
    externalAuthProof: AccountExternalAuthProofV1;
}> | null> {
    const target = normalizeFirstKeyHomeTarget(params.target);
    assertPasswordEnrollmentIdentity(params.currentCredentials, params.accountId);
    const custody = readAccountPasswordEnrollmentExternalAuthCustody();
    if (!passwordEnrollmentContinuationMatches(custody, {
        accountId: params.accountId,
        target,
    })) {
        retireAccountPasswordEnrollmentExternalAuthCustody();
        return null;
    }
    const pending = custody.pending;
    if (!pending || !custody.proof) return null;
    const externalAuthProof = AccountExternalAuthProofV1Schema.safeParse({
        provider: custody.provider,
        pending,
        proof: custody.proof,
    });
    if (!externalAuthProof.success) {
        retireAccountPasswordEnrollmentExternalAuthCustody();
        return null;
    }
    const result = {
        normalizedNativeEmail: custody.normalizedNativeEmail,
        targetCredential: custody.targetCredential,
        externalAuthProof: externalAuthProof.data,
    };
    retireAccountPasswordEnrollmentExternalAuthCustody(
        custody.ceremonyId,
    );
    return result;
}

async function submitAccountEncryptionFirstKeyMigration(
    params: FirstKeyMigrationInput & Readonly<{
        externalAuthProof: AccountEncryptionMigrateExternalAuthProof;
        target: FirstKeyHomeTarget;
        requestAtTarget: ServerFetch;
        scopeGuard?: AccountEncryptionScopeGuard;
    }>,
) {
    const request = assertFirstKeyMigrationInput(params);
    await assertProposedCredentialsMatchRequest(
        params.proposedCredentials,
        request,
    );
    const externalAuthProof =
        AccountEncryptionMigrateExternalAuthProofSchema.parse(
            params.externalAuthProof,
        );
    const requestWithExternalAuth =
        AccountEncryptionMigrateRequestSchema.parse({
            ...params.request,
            externalAuthProof,
        });
    const [
        { runAccountEncryptionModeMigration },
        { sync },
    ] = await Promise.all([
        import('./runAccountEncryptionModeMigration'),
        import('@/sync/sync'),
    ]);
    return await runAccountEncryptionModeMigration({
        request: requestWithExternalAuth,
        brokerWithdrawal: {
            accountId: params.accountId, serverId: params.target.serverId, endpointUrl: params.target.serverUrl,
            token: params.currentCredentials.token, targetCredentials: params.proposedCredentials,
        },
        isCurrent: () => params.scopeGuard?.isCurrent() ?? true,
        migrate: async (migrationRequest) => {
            assertAccountEncryptionScopeCurrent(params.scopeGuard);
            return await migrateAccountEncryptionMode(
                params.currentCredentials,
                migrationRequest,
                {
                    retry: 'none',
                    request: params.requestAtTarget,
                    target: params.target,
                },
            );
        },
        activateTargetMode: () => {
            sync.reconfigureAuthoringMemoryForAccountMode(params.proposedCredentials, 'e2ee');
            if (requestWithExternalAuth.sessionDrafts?.items.length) {
                sync.reconfigureSessionDraftRepositoryForAccountMode(
                    params.proposedCredentials,
                    'e2ee',
                );
            }
        },
    });
}

type FirstKeyMigrationReceipt = Awaited<ReturnType<typeof migrateAccountEncryptionMode>>;
/** An adopted earlier commit has no receipt of its own, only the Account mode. */
type ResumedFirstKeyMigration = Pick<FirstKeyMigrationReceipt, 'mode'> & Partial<FirstKeyMigrationReceipt>;

export async function resumeAccountEncryptionFirstKeyExternalAuth(
    params: Readonly<{
        provider: string;
        pending: string;
        currentCredentials: AuthCredentials;
        target?: FirstKeyHomeTarget;
        persistCredentials: (
            credentials: LegacyAuthCredentials,
            options:
                AccountEncryptionFirstKeyCredentialPersistenceOptions,
        ) => Promise<Readonly<{ kind: string }>>;
        scopeGuard?: AccountEncryptionScopeGuard;
        confirmFinishedRunHistory?: (retained: number) => Promise<boolean>;
        signal?: AbortSignal;
    }>,
): Promise<Readonly<{
    returnTo: string;
    sharedReadersAwaitingEncryption?: true;
    migration: ResumedFirstKeyMigration | null;
    authorizationUrl?: string;
}>> {
    let shouldClearPending = true;
    let closeTransport = async () => {};
    let removeFirstKeyMigrationAttempted:
        PendingExternalAuth | undefined;
    try {
        const provider = normalizeProviderId(params.provider);
        const pending = params.pending.trim();
        const pendingState = params.target
            ? await TokenStorage.readPendingExternalAuthStateForServerUrl(
                params.target.serverUrl,
                { serverId: params.target.serverId },
            )
            : await TokenStorage.readPendingExternalAuthContinuationState();
        const state = pendingState.value;
        const hasMarkedFirstKeyCustody =
            state?.accountEncryptionFirstKey
                ?.migrationSubmissionAttempted === true;
        if (hasMarkedFirstKeyCustody) {
            shouldClearPending = false;
        }
        if (pendingState.serverMismatch) {
            return invalidExternalAuth();
        }
        if (
            !provider
            || !pending
            || !state
            || normalizeProviderId(state.provider) !== provider
            || typeof state.proof !== 'string'
            || typeof state.secret !== 'string'
            || !state.accountEncryptionFirstKey
            || !isTokenOnlyAuthCredentials(
                params.currentCredentials,
            )
        ) {
            return invalidExternalAuth();
        }
        const pendingTarget = normalizeFirstKeyHomeTarget({
            serverId: state.serverId,
            serverUrl: state.serverUrl,
        });
        if (params.target && !matchesPendingExternalAuthHomeTarget(pendingTarget, params.target)) {
            return invalidExternalAuth();
        }
        const target = params.target ?? pendingTarget;
        const acquired = await acquireFirstKeyTargetRequest(target);
        closeTransport = acquired.close;
        const requestAtTarget = acquired.request;

        let rawRequest: unknown;
        try {
            rawRequest = JSON.parse(
                state.accountEncryptionFirstKey.requestJson,
            );
        } catch {
            return invalidExternalAuth();
        }
        const parsedRequest =
            AccountEncryptionMigrateRequestSchema.safeParse(rawRequest);
        if (
            !parsedRequest.success
            || parsedRequest.data.externalAuthProof !== undefined
        ) {
            return invalidExternalAuth();
        }
        const requestDigest =
            createAccountEncryptionMigrateRequestBindingDigestV1({
                request: parsedRequest.data,
                accountId:
                    state.accountEncryptionFirstKey.accountId,
                sourceMode: 'plain',
            });
        if (
            requestDigest
            !== state.accountEncryptionFirstKey.requestDigest
            || (
                state.accountEncryptionFirstKey.pending !== undefined
                && state.accountEncryptionFirstKey.pending !== pending
            )
        ) {
            return invalidExternalAuth();
        }

        const proposedCredentials = {
            token: params.currentCredentials.token,
            secret: state.secret,
        } as const;
        await assertProposedCredentialsMatchRequest(
            proposedCredentials,
            parsedRequest.data,
        );
        AccountEncryptionMigrateExternalAuthProofSchema.parse({
            provider,
            pending,
            proof: state.proof,
        });
        const hadPriorMigrationSubmissionAttempt =
            state.accountEncryptionFirstKey
                .migrationSubmissionAttempted === true;
        const attemptedState: PendingExternalAuth = {
            ...state,
            accountEncryptionFirstKey: {
                ...state.accountEncryptionFirstKey,
                pending,
                migrationSubmissionAttempted: true,
            },
        };
        shouldClearPending = false;
        if (
            state.accountEncryptionFirstKey.pending
            === undefined
            || !hadPriorMigrationSubmissionAttempt
        ) {
            const stored =
                await TokenStorage.setPendingExternalAuth(
                    attemptedState,
                    target,
                );
            if (!stored) {
                return pendingCustodyFailed();
            }
        }
        let migration: ResumedFirstKeyMigration;
        try {
            migration =
                await submitAccountEncryptionFirstKeyMigration({
                    accountId:
                        state.accountEncryptionFirstKey.accountId,
                    currentCredentials:
                        params.currentCredentials,
                    proposedCredentials,
                    request: parsedRequest.data,
                    externalAuthProof: {
                        provider,
                        pending,
                        proof: state.proof,
                    },
                    target,
                    requestAtTarget,
                    ...(params.scopeGuard ? { scopeGuard: params.scopeGuard } : {}),
                });
        } catch (error) {
            if (
                isDefinitivePreCommitMigrationFailure(error)
                && !hadPriorMigrationSubmissionAttempt
            ) {
                shouldClearPending = true;
                removeFirstKeyMigrationAttempted = attemptedState;
                const retry = params.confirmFinishedRunHistory && reduceAccountEncryptionMigrationFinishedRunsAfterDeadline(
                    error, parsedRequest.data, state.accountEncryptionFirstKey.selectedFinishedRunCount ?? 0,
                );
                if (retry && params.confirmFinishedRunHistory) {
                    const returnTo = resolveFirstKeyReturnTo(state);
                    if (!await params.confirmFinishedRunHistory(retry.retained) || params.signal?.aborted) {
                        return { returnTo, migration: null };
                    }

                    const accountId = state.accountEncryptionFirstKey.accountId;
                    const keyProof = retry.request.keyProof;
                    if (!keyProof) return invalidExternalAuth();
                    const { v, publicKey, contentPublicKey, contentPublicKeySig } = keyProof;
                    const seed = decodeBase64(proposedCredentials.secret, 'base64url');
                    let request: AccountEncryptionMigrateRequest;
                    try {
                        request = await signAccountEncryptionMigrateToE2eeRequest({
                            accountId,
                            unsignedRequest: AccountEncryptionMigrateUnsignedRequestSchema.parse({
                                ...retry.request, keyProof: { v, publicKey, contentPublicKey, contentPublicKeySig },
                            }),
                            keyProof: { sign: input => encodeBase64(signAccountPayload(seed, input)) },
                        });
                    } finally {
                        seed.fill(0);
                    }
                    params.signal?.throwIfAborted();
                    const authorization = await startAccountEncryptionFirstKeyExternalAuth({
                        accountId, currentCredentials: params.currentCredentials, proposedCredentials, request, target, returnTo,
                        linkedProviderIds: [provider], selectedFinishedRunCount: retry.selectedCount,
                        replaceRolledBackAttempt: attemptedState,
                        sharedReadersAwaitingEncryption: state.accountEncryptionFirstKey.sharedReadersAwaitingEncryption,
                        signal: params.signal,
                        preparedAuthorization: {
                            kind: 'oauth', provider,
                            requestDigest: createAccountEncryptionMigrateRequestBindingDigestV1({ accountId, request, sourceMode: 'plain' }),
                        },
                    });
                    shouldClearPending = false;
                    if (authorization.kind !== 'oauth') return invalidExternalAuth();
                    return { returnTo, migration: null, authorizationUrl: authorization.url };
                }
            }
            if (!isDefinitivePreCommitMigrationFailure(error) || !hadPriorMigrationSubmissionAttempt) throw error;
            // The Home refuses a replay once the Account has moved on. The earlier attempt may still
            // have committed this key, and then this device holds the only copy.
            const committed = await doesCommittedFirstKeyMatchCustody({
                state: attemptedState, credentials: proposedCredentials, reader: { token: proposedCredentials.token }, request: requestAtTarget,
            }).catch(() => false);
            if (!committed) throw error;
            migration = { mode: 'e2ee' };
        }
        // The Home already committed this key. Page retirement only cancels
        // local projection, so the captured Home must still take custody.
        if (migration.mode !== 'e2ee') throw new Error('Invalid Account mode migration response');
        const persistence = await params.persistCredentials(
            proposedCredentials,
            {
                firstKeyRecoveryAuthorization: {
                    [firstKeyCredentialPersistenceBrand]: true,
                    token: proposedCredentials.token,
                },
                target,
            },
        );
        if (persistence.kind !== 'completed') {
            return pendingCustodyFailed();
        }
        shouldClearPending = true;
        removeFirstKeyMigrationAttempted =
            attemptedState;
        return {
            returnTo: normalizeInternalReturnPath(state.returnTo) ?? '/settings/account',
            ...(state.accountEncryptionFirstKey.sharedReadersAwaitingEncryption ? { sharedReadersAwaitingEncryption: true } : {}),
            migration,
        };
    } finally {
        try {
            if (shouldClearPending) {
                await clearPendingFirstKeyExternalAuth(removeFirstKeyMigrationAttempted);
            }
        } finally {
            await closeTransport();
        }
    }
}

export async function retryPendingAccountEncryptionFirstKeyExternalAuth(
    params: Readonly<{
        currentCredentials: AuthCredentials;
        target?: FirstKeyHomeTarget;
        persistCredentials: (
            credentials: LegacyAuthCredentials,
            options:
                AccountEncryptionFirstKeyCredentialPersistenceOptions,
        ) => Promise<Readonly<{ kind: string }>>;
        scopeGuard?: AccountEncryptionScopeGuard;
    }>,
): Promise<Readonly<{
    returnTo: string;
    mode: 'e2ee';
    sharedReadersAwaitingEncryption?: true;
}> | null> {
    const pendingState = params.target
        ? await TokenStorage.readPendingExternalAuthStateForServerUrl(params.target.serverUrl, { serverId: params.target.serverId })
        : await TokenStorage.readPendingExternalAuthContinuationState();
    const state = pendingState.value;
    const provider = normalizeProviderId(state?.provider);
    const pending =
        state?.accountEncryptionFirstKey?.pending?.trim()
        ?? '';
    if (
        pendingState.serverMismatch
        || !state?.accountEncryptionFirstKey
        || !provider
        || !pending
    ) {
        return null;
    }
    if (isLegacyAuthCredentials(
        params.currentCredentials,
    )) {
        let closeTransport = async () => {};
        try {
            const pendingTarget = normalizeFirstKeyHomeTarget({
                serverId: state.serverId,
                serverUrl: state.serverUrl,
            });
            if (params.target && !matchesPendingExternalAuthHomeTarget(pendingTarget, params.target)) return null;
            const target = params.target ?? pendingTarget;
            const acquired = await acquireFirstKeyTargetRequest(target);
            closeTransport = acquired.close;
            await assertCommittedFirstKeyCredentialsMatchCustody({
                state,
                credentials:
                    params.currentCredentials,
                request: acquired.request,
            });
        } catch {
            return null;
        } finally {
            await closeTransport();
        }
        await clearPendingFirstKeyExternalAuth(state);
        return {
            returnTo:
                resolveFirstKeyReturnTo(state),
            mode: 'e2ee',
            ...(state.accountEncryptionFirstKey.sharedReadersAwaitingEncryption ? { sharedReadersAwaitingEncryption: true } : {}),
        };
    }
    const resumed =
        await resumeAccountEncryptionFirstKeyExternalAuth({
        provider,
        pending,
        currentCredentials: params.currentCredentials,
        persistCredentials: params.persistCredentials,
        scopeGuard: params.scopeGuard,
        target: params.target ?? normalizeFirstKeyHomeTarget({
            serverId: state.serverId,
            serverUrl: state.serverUrl,
        }),
    });
    if (resumed.migration?.mode !== 'e2ee') {
        return null;
    }
    return {
        returnTo: resumed.returnTo,
        mode: 'e2ee',
        ...(resumed.sharedReadersAwaitingEncryption ? { sharedReadersAwaitingEncryption: true } : {}),
    };
}
