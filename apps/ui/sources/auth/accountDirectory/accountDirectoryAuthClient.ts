import { assertOrganizationPolicyEndpointAllowed, OrganizationPolicyActionError } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { initializeMobileOrganizationPolicy, readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';
import {
    normalizeAccountDirectoryEndpoint,
    captureAccountDirectoryCredentialCustody,
    isTokenOnlyAuthCredentials,
    isLegacyAuthCredentials,
    isDataKeyAuthCredentials,
    deriveRecoveryContentKey,
    readAccountE2eeCustody,
    readAccountSignInCustody,
    TokenStorage,
    parseAccountContinuationIntent,
    type AccountDirectoryCredentialRetention,
    type AuthCredentials,
    type TokenOnlyAuthCredentials,
    type PendingAccountDirectoryAuth,
} from '@/auth/storage/tokenStorage';
import { getAuthProvider } from '@/auth/providers/registry';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { getRandomBytesAsync } from '@/platform/cryptoRandom';
import { digest } from '@/platform/digest';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';
import { deriveAccountSigningPublicKey } from '@/auth/flows/challenge';
import { finalizeKeyedExternalOAuth } from '@/auth/flows/finalizeKeyedExternalOAuth';
import { buildContentKeyBinding } from '@/auth/oauth/contentKeyBinding';
import { canonicalizeKeyChallengeV2AudienceOrigin, type KeyChallengeProofSuite } from '@happier-dev/protocol/auth/keyChallenge';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { createAccountServiceReturn } from './accountDirectoryNavigation';
import { admitOpaqueInternalReturnPath, normalizeInternalReturnPath } from '@/utils/path/routeUtils';
import { HappyError } from '@/utils/errors/errors';
import { isExplicitlyRetryableError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { AccountDirectoryRequestError, isAccountDirectoryRelinkConflict, readDirectoryAccountForSignIn } from '@/sync/api/accountDirectory/accountDirectoryClient';
import { AccountDirectoryRouteErrorResponseV1Schema } from '@happier-dev/protocol/auth/accountDirectory';
import { admitReportedAccountMode } from '@happier-dev/sync-client';
import { enrollCreatedAccountServicePq, ensureRecoveryAccountPqRecipientAtHome } from '@/auth/flows/enrollCreatedAccountPq';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { loginEmailPassword } from '@/auth/password/loginEmailPassword';
import { readOriginalRecoveryContentKey } from '@/auth/encryption/readOriginalRecoveryContentKey';
import { parseToken } from '@/utils/auth/parseToken';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import tweetnacl from 'tweetnacl';
import { isServerFeaturesProbeRetryable, probeServerFeaturesAtUrl, type ServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { AccountDirectoryCapabilitiesSchema, type AccountDirectoryCapabilities } from '@happier-dev/protocol/features/payload/capabilities/accountDirectoryCapabilities';
import {
    type ProjectedAuthenticationAction,
    type ProjectedAuthenticationCatalog,
    type ProjectedAuthenticationMethod,
} from '@happier-dev/cli-common/authentication/authMethodCatalog';
import { fetchHomeAuthEntry, readHomeAuthEntryRefusal, type HomeAuthEntryRefusal } from '@/auth/entry/authEntryClient';
import {
    projectAuthEntryMethodCapabilities,
    projectAuthenticationMethodCapabilities,
    type HomeAuthenticationAction,
} from '@/auth/capabilities/authMethodCapabilities';
import { withAccountServiceContactTransport } from './accountServiceContactTransport';
import { readHomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { acquireHomeAuthenticationTransport, type HomeAuthenticationTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import {
    selectAccountServiceAuthenticationMethod,
    type AccountServiceRequestedAuthenticationMethod,
    type AccountContinuationIntent,
} from '@happier-dev/cli-common/accountService';

export type AccountDirectoryOAuthStartInput = Readonly<{
    endpointUrl: string;
    endpointServerIdentityId: string;
    canonicalServerUrl: string;
    providerId: string;
    presentation?: ProjectedAuthenticationMethod['presentation'];
    mode: 'keyed' | 'keyless';
    entryIntent: AccountContinuationIntent;
    returnTo: string;
    accountEntryReturnTo?: string;
    /**
     * Optional stable identity of the currently authenticated Home, captured at login action
     * time. Only the identity is persisted on the continuation — never credentials or a
     * descriptor. Absent for fresh-device logins.
     */
    linkHomeServerIdentityId?: string;
    explicitHomeServerIdentityId?: string;
    transport?: AccountDirectoryAuthTransport;
    signal?: AbortSignal;
}>;

export type AccountDirectoryOAuthStartResult = Readonly<{
    url: string;
    /** Exact persisted custody created by this start, used for compare-and-remove cleanup. */
    pending: PendingAccountDirectoryAuth;
}>;

export type AccountDirectoryKeyLoginInput = Readonly<{
    action?: 'login' | 'provision';
    endpointUrl: string;
    endpointServerIdentityId: string;
    canonicalServerUrl: string;
    secret: Uint8Array;
    /** Present when the entered recovery key replaced an earlier one: it names the existing Account. */
    locator?: Uint8Array;
    signal?: AbortSignal;
    /** Provisioning has issued an Account token. Local sign-in custody still has to finish. */
    onAccountProvisioned?: () => void;
    verifiedServerFeaturesSnapshot: ServerFeaturesSnapshot & { status: 'ready' };
}> & AccountDirectoryAuthTransport;

export type AccountDirectoryRequestedAuthMethod = AccountServiceRequestedAuthenticationMethod;

export type AccountDirectoryOAuthExchangeInput = Readonly<{
    providerId: string;
    purpose: string | null;
    credentialTarget: string | null;
    endpointUrl: string | null;
    serverIdentityId: string | null;
    canonicalServerUrl: string | null;
    pendingKey: string;
    mode: string | null;
    pending: PendingAccountDirectoryAuth | null;
    username?: string;
    provisioningMode?: 'plain' | 'e2ee';
    termsAcceptance?: { version: typeof HAPPIER_CLOUD_TERMS_VERSION };
    /** Non-secret presentation boundary: cancellation is no longer clean once credential persistence starts. */
    onCredentialCommitStarted?: () => void;
    signal?: AbortSignal;
    transport?: AccountDirectoryAuthTransport;
}>;

export type AccountDirectoryOAuthExchangeResult =
    | Readonly<{ kind: 'authenticated'; destination: NonNullable<ReturnType<typeof createAccountServiceReturn>> }>
    | Readonly<{ kind: 'cancelled'; accountCredentialCommitted: boolean }>
    | Readonly<{ kind: 'relink_required'; error: AccountDirectoryRequestError }>
    | Readonly<{
        kind: 'failed';
        code: string;
        retryable: boolean;
        accountCredentialCommitted: boolean;
        error?: unknown;
    }>;

export type AccountDirectoryAuthMethodDiscovery = Readonly<{
    endpointUrl: string;
    serverIdentityId: string;
    canonicalServerUrl: string;
    capability: AccountDirectoryCapabilities;
    keyLoginAvailable: boolean;
    oauthProviderIds: readonly string[];
    preferredProvisionProviderId: string | null;
    authenticationCatalog: ProjectedAuthenticationCatalog;
    authenticationActions: readonly AccountDirectoryAuthenticationAction[];
    automaticAuthenticationAction?: AccountDirectoryAuthenticationAction;
    accountServiceDisplayName: string | null;
    /** Exact endpoint observation reused by key authentication to avoid a second discovery probe. */
    snapshot: ServerFeaturesSnapshot & { status: 'ready' };
}>;

export type AccountDirectoryAuthenticationAction = Readonly<{
    method: ProjectedAuthenticationMethod;
    action: ProjectedAuthenticationAction;
    execution:
        | Readonly<{ kind: 'generated_key' }>
        | Readonly<{ kind: 'key_entry' }>
        | AccountServiceEmailPasswordExecution
        | Extract<HomeAuthenticationAction['execution'], { kind: 'mtls' }>
        | Readonly<{ kind: 'oauth'; providerId: string; mode: 'keyed' | 'keyless' }>;
}>;

/**
 * Email and password on an account service. `login` signs an existing Account in (Plain by
 * password, E2EE by unlocking its key from the password envelope); `provision` creates one after
 * the mailbox is proven. `connect` attaches the method to an Account that already exists and
 * lives in Account Security, so the account service never offers it.
 */
export type AccountServiceEmailPasswordExecution = Readonly<{
    kind: 'email_password';
    action: 'login' | 'provision';
    mode: 'keyed' | 'keyless' | 'either';
    recommendedProvisionMode?: 'plain' | 'e2ee';
    /** Present only when the service says it can mail a password-reset link. */
    passwordReset?: 'email';
}>;

/**
 * The account-service subset of a service's advertised Home methods, in the service's order.
 * One rule for both acquisition boundaries (auth entry and the feature catalog).
 */
function selectAccountServiceAuthenticationActions(
    actions: readonly HomeAuthenticationAction[],
    snapshot: ServerFeaturesSnapshot & { status: 'ready' },
    sameServiceHome = false,
): readonly AccountDirectoryAuthenticationAction[] {
    // When the Home advertises both signup actions, the keyless return can
    // finish either one after the callback applies the Home policy.
    const providersWithKeylessSignup = new Set(sameServiceHome ? actions.flatMap(({ action, execution }) => (
        action.id === 'provision' && execution.kind === 'oauth' && execution.mode === 'keyless'
            ? [execution.providerId] : []
    )) : []);
    return actions.flatMap(({ method, action, execution }): AccountDirectoryAuthenticationAction[] => {
        if (execution.kind === 'generated_key' || execution.kind === 'key_entry') {
            return snapshot.features.capabilities.auth.keyChallenge.v2 === true
                ? [{ method, action, execution }]
                : [];
        }
        if (execution.kind === 'email_password') {
            if (execution.action === 'connect') return [];
            return [{ method, action, execution: { ...execution, action: execution.action } }];
        }
        if (execution.kind === 'mtls') return action.id === 'login' || action.id === 'provision' ? [{ method, action, execution }] : [];
        if (execution.kind !== 'oauth') return [];
        if (action.id === 'provision' && execution.mode === 'keyed' && providersWithKeylessSignup.has(execution.providerId)) return [];
        return [{ method, action, execution }];
    });
}

export type VerifiedAccountServiceAuthority = Pick<
    AccountDirectoryAuthMethodDiscovery,
    'endpointUrl' | 'serverIdentityId' | 'canonicalServerUrl' | 'capability' | 'snapshot'
>;

export type AccountDirectoryAuthTransport = HomeAuthenticationTransport;

export function createVerifiedAccountServiceAuthority(
    discovery: AccountDirectoryAuthMethodDiscovery,
): VerifiedAccountServiceAuthority {
    return Object.freeze({
        endpointUrl: discovery.endpointUrl,
        serverIdentityId: discovery.serverIdentityId,
        canonicalServerUrl: discovery.canonicalServerUrl,
        capability: discovery.capability,
        snapshot: discovery.snapshot,
    });
}

type AccountDirectoryPolicyRefusal = Readonly<{
    kind: 'organization_policy_locked' | 'organization_policy_invalid';
    snapshot?: never;
}>;

export type AccountDirectoryAuthMethodDiscoveryResult =
    | AccountDirectoryPolicyRefusal
    | Readonly<{
        kind: 'endpoint_unavailable';
        endpointUrl: string;
        reason: 'invalid_endpoint';
        snapshot?: never;
    }>
    | Readonly<{
        kind: 'endpoint_unavailable';
        endpointUrl: string;
        reason: 'probe_failed';
        snapshot: Exclude<ServerFeaturesSnapshot, { status: 'ready' }>;
    }>
    | Readonly<{
        kind: 'not_account_service';
        endpointUrl: string;
        serverIdentityId: string | null;
        snapshot: ServerFeaturesSnapshot & { status: 'ready' };
    }>
    | Readonly<{
        kind: 'identity_mismatch';
        endpointUrl: string;
        expectedServerIdentityId: string;
        observedServerIdentityId: string | null;
        snapshot: ServerFeaturesSnapshot & { status: 'ready' };
    }>
    | Readonly<{
        kind: 'authentication_unavailable';
        endpointUrl: string;
        serverIdentityId: string;
        reason: 'unavailable' | 'incompatible';
        refusal?: HomeAuthEntryRefusal;
        snapshot: ServerFeaturesSnapshot & { status: 'ready' };
    }>
    | (Readonly<{ kind: 'supported_account_service' }> & AccountDirectoryAuthMethodDiscovery)
    | (Readonly<{
        kind: 'requested_method_unavailable';
        requestedMethod: AccountDirectoryRequestedAuthMethod;
    }> & AccountDirectoryAuthMethodDiscovery);

export type AccountDirectoryEndpointVerificationResult =
    | AccountDirectoryPolicyRefusal
    | Extract<AccountDirectoryAuthMethodDiscoveryResult, { kind: 'endpoint_unavailable' | 'identity_mismatch' }>
    | Readonly<{
        kind: 'invalid_endpoint_metadata';
        endpointUrl: string;
        serverIdentityId: string | null;
        snapshot: ServerFeaturesSnapshot & { status: 'ready' };
    }>
    | Readonly<{
        kind: 'verified_endpoint';
        endpointUrl: string;
        serverIdentityId: string;
        canonicalServerUrl: string;
        capability: AccountDirectoryCapabilities | null;
        snapshot: ServerFeaturesSnapshot & { status: 'ready' };
    }>;

function parseAccountDirectoryCapability(value: unknown): AccountDirectoryCapabilities | null {
    const parsed = AccountDirectoryCapabilitiesSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

function buildSupportedDiscovery(
    endpointUrl: string,
    snapshot: ServerFeaturesSnapshot & { status: 'ready' },
    capability: AccountDirectoryCapabilities,
): AccountDirectoryAuthMethodDiscovery | null {
    const serverIdentityId = String(snapshot.serverIdentityId ?? snapshot.features.capabilities.serverIdentity.serverIdentityId ?? '').trim();
    const canonicalServerUrl = normalizeAccountDirectoryEndpoint(
        snapshot.features.capabilities.server.canonicalServerUrl ?? '',
    );
    if (!serverIdentityId || !canonicalServerUrl) return null;
    const projected = projectAuthenticationMethodCapabilities(snapshot.features);
    const authenticationCatalog = projected.catalog;
    const authenticationActions = selectAccountServiceAuthenticationActions(projected.authenticationActions, snapshot);
    const oauthProviderIds = [...new Set(authenticationActions.flatMap(({ execution }) => (
        execution.kind === 'oauth' ? [execution.providerId] : []
    )))];
    const preferredProvisionProviderId = authenticationActions.find(({ action, execution }) => (
        action.id === 'provision' && execution.kind === 'oauth'
    ))?.execution;
    return {
        endpointUrl,
        serverIdentityId,
        canonicalServerUrl,
        capability,
        keyLoginAvailable: authenticationActions.some(({ execution }) => execution.kind === 'key_entry'),
        oauthProviderIds,
        preferredProvisionProviderId: preferredProvisionProviderId?.kind === 'oauth'
            ? preferredProvisionProviderId.providerId
            : null,
        authenticationCatalog,
        authenticationActions,
        accountServiceDisplayName: snapshot.features.accountServicePresentation?.displayName ?? null,
        snapshot,
    };
}

function buildSupportedDiscoveryFromAuthEntry(
    endpointUrl: string,
    snapshot: ServerFeaturesSnapshot & { status: 'ready' },
    capability: AccountDirectoryCapabilities,
    projection: Parameters<typeof projectAuthEntryMethodCapabilities>[0],
): AccountDirectoryAuthMethodDiscovery | null {
    const serverIdentityId = String(snapshot.serverIdentityId ?? snapshot.features.capabilities.serverIdentity.serverIdentityId ?? '').trim();
    const canonicalServerUrl = normalizeAccountDirectoryEndpoint(
        snapshot.features.capabilities.server.canonicalServerUrl ?? '',
    );
    if (!serverIdentityId || !canonicalServerUrl) return null;
    const projected = projectAuthEntryMethodCapabilities(projection);
    const authenticationActions = selectAccountServiceAuthenticationActions(
        projected.authenticationActions, snapshot, projection.signInService?.mode === 'self',
    );
    const oauthProviderIds = [...new Set(authenticationActions.flatMap(({ execution }) => (
        execution.kind === 'oauth' ? [execution.providerId] : []
    )))];
    const automaticAuthenticationAction = authenticationActions.find(({ method, action, execution }) =>
        execution.kind === 'mtls' && action.id === 'login'
        && method === projected.automaticAuthenticationAction?.method && action === projected.automaticAuthenticationAction.action,
    );
    const preferredProvision = authenticationActions.find(({ action, execution }) => (
        action.id === 'provision' && execution.kind === 'oauth'
    ))?.execution;
    return {
        endpointUrl,
        serverIdentityId,
        canonicalServerUrl,
        capability,
        keyLoginAvailable: authenticationActions.some(({ execution }) => execution.kind === 'key_entry'),
        oauthProviderIds,
        preferredProvisionProviderId: preferredProvision?.kind === 'oauth'
            ? preferredProvision.providerId
            : null,
        authenticationCatalog: projected.catalog,
        authenticationActions,
        ...(automaticAuthenticationAction ? { automaticAuthenticationAction } : {}),
        accountServiceDisplayName: snapshot.features.accountServicePresentation?.displayName ?? null,
        snapshot,
    };
}

/** Every Account-service contact admits its explicit endpoint through the machine policy owner. */
export async function resolveAccountServiceContactEndpoint(rawEndpoint: string): Promise<string | null> {
    await initializeMobileOrganizationPolicy();
    const endpoint = normalizeAccountDirectoryEndpoint(rawEndpoint);
    assertOrganizationPolicyEndpointAllowed(readOrganizationPolicy(), 'accountService', endpoint ?? '');
    return endpoint;
}

async function verifyAccountDirectoryEndpoint(input: Readonly<{
    endpointUrl: string;
    expectedServerIdentityId?: string | null;
    signal?: AbortSignal;
}> & AccountDirectoryAuthTransport): Promise<AccountDirectoryEndpointVerificationResult> {
    let endpointUrl: string;
    try {
        endpointUrl = await resolveAccountServiceContactEndpoint(input.endpointUrl) ?? '';
    } catch (error) {
        if (error instanceof OrganizationPolicyActionError && error.code !== 'organization_policy_off') {
            return { kind: error.code };
        }
        throw error;
    }
    if (!endpointUrl) {
        return { kind: 'endpoint_unavailable', endpointUrl, reason: 'invalid_endpoint' };
    }
    const expectedServerIdentityId = String(input.expectedServerIdentityId ?? '').trim();
    let snapshot: ServerFeaturesSnapshot;
    try {
        snapshot = await withAccountServiceContactTransport(endpointUrl, { ...input, serverIdentityId: expectedServerIdentityId }, transport => probeServerFeaturesAtUrl({
            endpointUrl,
            ...(expectedServerIdentityId ? { serverId: expectedServerIdentityId } : {}),
            ...transport,
            ...(input.signal ? { signal: input.signal } : {}),
            force: true,
        }));
    } catch (error) {
        if (input.signal?.aborted) {
            // An abort during transport preparation is the same cancelled observation as an abort in the probe.
            snapshot = { status: 'error', reason: 'network' };
        } else {
            const certificateFailure = readHomeClientCertificateFailure(error);
            if (!certificateFailure) throw error;
            snapshot = { status: 'error', reason: 'network', certificateFailure };
        }
    }
    if (snapshot.status !== 'ready') {
        return { kind: 'endpoint_unavailable', endpointUrl, reason: 'probe_failed', snapshot };
    }
    const serverIdentityId = String(
        snapshot.serverIdentityId
        ?? snapshot.features.capabilities.serverIdentity?.serverIdentityId
        ?? '',
    ).trim();
    if (expectedServerIdentityId && serverIdentityId !== expectedServerIdentityId) {
        return {
            kind: 'identity_mismatch',
            endpointUrl,
            expectedServerIdentityId,
            observedServerIdentityId: serverIdentityId || null,
            snapshot,
        };
    }
    const canonicalServerUrl = normalizeAccountDirectoryEndpoint(
        snapshot.features.capabilities.server?.canonicalServerUrl ?? '',
    ) ?? '';
    if (!serverIdentityId || !canonicalServerUrl) {
        return {
            kind: 'invalid_endpoint_metadata',
            endpointUrl,
            serverIdentityId: serverIdentityId || null,
            snapshot,
        };
    }
    return {
        kind: 'verified_endpoint',
        endpointUrl,
        serverIdentityId,
        canonicalServerUrl,
        capability: parseAccountDirectoryCapability(snapshot.features.capabilities.accountDirectory),
        snapshot,
    };
}

/**
 * Account Service authentication is intentionally explicit-targeted. These methods never
 * consult or mutate the focused Home runtime; callers decide when/where a discovered Home is
 * adopted.
 */
export async function acquireAccountServiceAuthTransport(
    target: Readonly<{
        serverIdentityId: string;
        canonicalServerUrl: string;
        savedAddress?: string;
        endpoint?: string;
        signal?: AbortSignal;
        certificateScope?: 'home' | 'accountService';
    }>,
    transport?: AccountDirectoryAuthTransport,
): Promise<Readonly<{ transport: AccountDirectoryAuthTransport; close: () => Promise<void> }>> {
    return acquireHomeAuthenticationTransport({
        ...target, fallbackAddress: target.endpoint, certificateScope: target.certificateScope ?? 'accountService',
    }, transport);
}

export async function completeAccountServiceCredential(
    pending: PendingAccountDirectoryAuth,
    token: string,
    input: Readonly<{
        transport: AccountDirectoryAuthTransport;
        provisionedKey?: Uint8Array;
        isCurrent: () => Promise<boolean>;
        signal?: AbortSignal;
        onCredentialCommitStarted?: () => void;
    }>,
): Promise<AccountDirectoryOAuthExchangeResult> {
    const { provisionedKey, transport, signal } = input;
    const destination = createAccountServiceReturn(pending);
    if (!destination) return { kind: 'failed', code: 'invalid-pending', retryable: false, accountCredentialCommitted: false };
    if (provisionedKey) {
        const credentials = { token };
        await enrollCreatedAccountServicePq({
            ...transport, endpointUrl: pending.endpoint, serverId: pending.serverIdentityId,
            runtimeOrigin: transport.runtimeOrigin ?? undefined, credentials, signal,
        }, {
            homeId: pending.serverIdentityId,
            accountId: parseToken(token),
            recoverySecret: provisionedKey,
            credentialIsCurrent: async () => !signal?.aborted && await input.isCurrent(),
            signal,
        });
        signal?.throwIfAborted();
        if (!await input.isCurrent()) return { kind: 'failed', code: 'invalid-pending', retryable: false, accountCredentialCommitted: false };
    }
    signal?.throwIfAborted();
    input.onCredentialCommitStarted?.();
    const credentialCommit = await TokenStorage.commitAccountDirectoryOAuthCredential({
        expectedPending: pending,
        credentials: { token },
        retention: provisionedKey
            ? deriveAccountDirectoryCredentialRetention({ token, secret: encodeBase64(provisionedKey, 'base64url') })
            : undefined,
    });
    if (credentialCommit.kind !== 'committed') return {
        kind: 'failed', retryable: false,
        code: credentialCommit.kind === 'custody_lost' ? 'invalid-pending' : 'credential-storage-failed',
        accountCredentialCommitted: credentialCommit.kind === 'storage_failed' && credentialCommit.accountCredentialCommitted,
    };
    const recorded = await TokenStorage.recordAccountDirectoryOAuthReturn({
        endpoint: pending.endpoint, serverIdentityId: pending.serverIdentityId, canonicalServerUrl: pending.canonicalServerUrl,
        entryIntent: pending.entryIntent, returnTo: destination.pathname, signInProviderId: pending.provider,
        ...(pending.accountEntryReturnTo ? { accountEntryReturnTo: pending.accountEntryReturnTo } : {}),
        ...(provisionedKey ? { keyAuthSecret: provisionedKey } : {}),
    }, { expectedCredentialToken: token });
    if (!recorded) return { kind: 'failed', code: 'invalid-pending', retryable: false, accountCredentialCommitted: true };
    if (signal?.aborted) return { kind: 'cancelled', accountCredentialCommitted: true };
    return { kind: 'authenticated', destination };
}

async function commitAccountDirectoryCredentials(
    target: Readonly<{ endpoint: string; serverIdentityId: string }>,
    credentials: TokenOnlyAuthCredentials,
    retention?: AccountDirectoryCredentialRetention,
): Promise<TokenOnlyAuthCredentials> {
    const stored = await TokenStorage.accountDirectoryAuthCredentials.set(target, credentials, retention);
    if (!stored) {
        throw new Error('Failed to persist Account Service credentials');
    }
    return credentials;
}

/** Retain the Account openers with local Directory custody. Transport uses only the bearer. */
export function deriveAccountDirectoryCredentialRetention(
    credentials: AuthCredentials,
): AccountDirectoryCredentialRetention | undefined {
    if (isDataKeyAuthCredentials(credentials)) {
        return {
            retainedContentKey: {
                ...credentials.encryption,
                ...(readAccountE2eeCustody(credentials) === 'historical' ? { custody: 'historical' as const } : {}),
            },
        };
    }
    if (!isLegacyAuthCredentials(credentials)) return undefined;
    const recoverySecret = decodeBase64(credentials.secret, 'base64url');
    let machineKey: Uint8Array | undefined;
    let contentRoot: Uint8Array | undefined;
    try {
        if (recoverySecret.length !== 32) throw new Error('Invalid recovery key length');
        contentRoot = deriveAccountContentRootV2(recoverySecret);
        const encodedRoot = encodeBase64(contentRoot, 'base64');
        if (!credentials.recoveryLocator) {
            return { retainedContentKey: { ...deriveRecoveryContentKey(recoverySecret), contentRoot: encodedRoot } };
        }
        // Password login has already matched this recovery secret to the signed current recipient.
        if (!credentials.legacyContentKey) throw new Error('Account recovery history is unavailable');
        machineKey = decodeBase64(credentials.legacyContentKey, 'base64url');
        return {
            retainedContentKey: {
                publicKey: encodeBase64(tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey, 'base64'),
                machineKey: encodeBase64(machineKey, 'base64'),
                contentRoot: encodedRoot,
            },
        };
    } finally {
        recoverySecret.fill(0);
        machineKey?.fill(0);
        contentRoot?.fill(0);
    }
}

export const accountDirectoryAuthClient = {
    verifyEndpoint: verifyAccountDirectoryEndpoint,

    async discoverAuthenticationMethods(input: Readonly<{
        endpointUrl: string;
        expectedServerIdentityId?: string | null;
        requestedMethod?: AccountDirectoryRequestedAuthMethod;
        signal?: AbortSignal;
    }> & AccountDirectoryAuthTransport): Promise<AccountDirectoryAuthMethodDiscoveryResult> {
        const verified = await verifyAccountDirectoryEndpoint(input);
        if (verified.kind === 'invalid_endpoint_metadata') {
            return {
                kind: 'not_account_service',
                endpointUrl: verified.endpointUrl,
                serverIdentityId: verified.serverIdentityId,
                snapshot: verified.snapshot,
            };
        }
        if (verified.kind !== 'verified_endpoint') return verified;
        const { endpointUrl, serverIdentityId, canonicalServerUrl, snapshot, capability } = verified;
        if (capability?.homeDirectory !== true) {
            return { kind: 'not_account_service', endpointUrl, serverIdentityId, snapshot };
        }
        const authEntry = await withAccountServiceContactTransport(endpointUrl, { ...input, serverIdentityId, canonicalServerUrl }, transport => fetchHomeAuthEntry({
            purpose: 'account_service',
            endpointUrl,
            serverId: serverIdentityId,
            ...transport,
            ...(input.signal ? { signal: input.signal } : {}),
        })).catch((error: unknown) => {
            if (!readHomeClientCertificateFailure(error)) throw error;
            return { kind: 'unavailable' } as const;
        });
        if (authEntry.kind === 'incompatible' || authEntry.kind === 'unavailable') {
            return {
                kind: 'authentication_unavailable',
                endpointUrl,
                serverIdentityId,
                reason: authEntry.kind === 'incompatible' ? 'incompatible' : 'unavailable',
                snapshot,
            };
        }
        let discovery: AccountDirectoryAuthMethodDiscovery | null;
        if (authEntry.kind === 'ready') {
            if (authEntry.projection.state !== 'ready') {
                const refusal = readHomeAuthEntryRefusal(authEntry);
                if (refusal?.reason === 'not_account_service') {
                    return { kind: 'not_account_service', endpointUrl, serverIdentityId, snapshot };
                }
                return {
                    kind: 'authentication_unavailable',
                    endpointUrl,
                    serverIdentityId,
                    reason: 'unavailable',
                    ...(refusal ? { refusal } : {}),
                    snapshot,
                };
            }
            discovery = buildSupportedDiscoveryFromAuthEntry(endpointUrl, snapshot, capability, authEntry.projection);
        } else {
            discovery = buildSupportedDiscovery(endpointUrl, snapshot, capability);
        }
        if (!discovery) {
            return { kind: 'not_account_service', endpointUrl, serverIdentityId, snapshot };
        }
        const methodSelection = input.requestedMethod
            ? selectAccountServiceAuthenticationMethod({
                advertised: {
                    keyLoginAvailable: discovery.keyLoginAvailable,
                    oauthProviderIds: discovery.oauthProviderIds,
                },
                requested: input.requestedMethod,
            })
            : null;
        if (methodSelection?.kind === 'requested_method_unavailable') {
            return {
                kind: 'requested_method_unavailable',
                requestedMethod: methodSelection.requestedMethod,
                ...discovery,
            };
        }
        return { kind: 'supported_account_service', ...discovery };
    },

    async loginWithKey(input: AccountDirectoryKeyLoginInput): Promise<TokenOnlyAuthCredentials> {
        input.signal?.throwIfAborted();
        const endpointUrl = await resolveAccountServiceContactEndpoint(input.endpointUrl);
        const endpointServerIdentityId = input.endpointServerIdentityId.trim();
        const canonicalServerUrl = normalizeAccountDirectoryEndpoint(input.canonicalServerUrl);
        if (!endpointUrl || !endpointServerIdentityId || !canonicalServerUrl) {
            throw new Error('Account Service key login requires a known endpoint identity and canonical audience');
        }
        if (!(input.secret instanceof Uint8Array) || input.secret.length !== 32) {
            throw new Error('Account Service key login requires a 32-byte secret');
        }

        const contact = { ...input, canonicalServerUrl, serverIdentityId: endpointServerIdentityId };
        return await withAccountServiceContactTransport(endpointUrl, contact, async transport => {
            const target = {
                endpointUrl,
                canonicalServerUrl,
                serverId: endpointServerIdentityId,
                serverIdentityId: endpointServerIdentityId,
                ...transport,
            };
            const keyProof = {
                ...target,
                secret: input.secret,
                ...(input.locator ? { locator: input.locator } : {}),
                verifiedServerFeaturesSnapshot: input.verifiedServerFeaturesSnapshot,
                signal: input.signal,
            };
            let redeemedProofSuite: KeyChallengeProofSuite | undefined;
            const credentials = await authGetTokenAtEndpoint({
                ...keyProof,
                proofSuite: input.action === 'provision' ? 'ed25519' : 'discover',
                onRedeemedKeyProof: ({ suite }) => { redeemedProofSuite = suite; },
                credentialTarget: 'account_directory',
                ...(input.action === 'provision' ? {} : { requireExistingAccount: true as const }),
            }).catch((error: unknown) => {
                if (error instanceof HappyError && error.status !== undefined) {
                    const parsed = AccountDirectoryRouteErrorResponseV1Schema.safeParse({ error: error.code });
                    if (parsed.success) throw new AccountDirectoryRequestError(error.status, parsed.data.error);
                }
                throw error;
            });
            if (!isTokenOnlyAuthCredentials(credentials)) {
                throw new Error('Account Service returned non-Directory credentials');
            }
            if (input.action === 'provision') input.onAccountProvisioned?.();
            input.signal?.throwIfAborted();
            const enrollmentEndpoint = { ...target, credentials, signal: input.signal };
            const request = createServerFetchAtEndpoint(enrollmentEndpoint);
            const account = await readDirectoryAccountForSignIn(request, input.signal);
            const credentialTarget = { endpoint: endpointUrl, serverIdentityId: endpointServerIdentityId };
            if (input.action === 'provision' && account.encryptionMode === 'e2ee') {
                await enrollCreatedAccountServicePq(enrollmentEndpoint, {
                    homeId: endpointServerIdentityId,
                    accountId: account.accountId,
                    recoverySecret: input.secret,
                    credentialIsCurrent: async () => input.signal?.aborted !== true,
                    signal: input.signal,
                });
            }
            if (account.encryptionMode === 'plain') {
                // A recovery proof can authenticate a Plain Account. Keep its signer separate from content custody.
                const custody = await readAccountSignInCustody({ ...target, credentialTarget: 'account_directory' });
                admitReportedAccountMode({ reported: account.encryptionMode, custody });
                input.signal?.throwIfAborted();
                return await commitAccountDirectoryCredentials(credentialTarget, credentials);
            }
            let rotatedMaterial: Readonly<{ recoveryLocator: string; legacyContentKey: string }> | undefined;
            if (input.locator) {
                // History uses a Home credential for the Account this same key just proved.
                const accountId = parseToken(credentials.token);
                const homeCredentials = await authGetTokenAtEndpoint({ ...keyProof, expectedAccountId: accountId });
                rotatedMaterial = {
                    recoveryLocator: encodeBase64(input.locator, 'base64url'),
                    legacyContentKey: await readOriginalRecoveryContentKey({
                        request: createServerFetchAtEndpoint({ ...target, credentials: homeCredentials, signal: input.signal }),
                        homeId: endpointServerIdentityId, accountId, locator: input.locator, secret: input.secret,
                        assertCurrent: () => input.signal?.throwIfAborted(),
                    }),
                };
            }
            const retention = deriveAccountDirectoryCredentialRetention({
                token: credentials.token,
                secret: encodeBase64(input.secret, 'base64url'),
                ...rotatedMaterial,
            });
            input.signal?.throwIfAborted();
            const committed = await commitAccountDirectoryCredentials(credentialTarget, credentials, retention);
            // The service only accepts Ed25519 when it has no PQ signer. Enrollment's
            // prepare response still decides whether it needs to publish the pair.
            if (input.action !== 'provision' && redeemedProofSuite === 'ed25519') {
                try {
                    const custody = captureAccountDirectoryCredentialCustody(credentialTarget);
                    if ((await custody.read())?.token === committed.token) {
                        await ensureRecoveryAccountPqRecipientAtHome(
                            (path, init, consume) => custody.issue(() => request(path, init, { retry: 'none' }, consume)),
                            {
                                homeId: endpointServerIdentityId,
                                accountId: account.accountId,
                                recoverySecret: input.secret,
                                credentialIsCurrent: async () => input.signal?.aborted !== true && custody.isCurrent(),
                                signal: input.signal,
                            },
                        );
                    }
                } catch {
                    // The Account Service admitted the sign-in even if enrollment could not finish.
                }
                input.signal?.throwIfAborted();
            }
            return committed;
        });
    },

    /**
     * Email and password sign-in to an account service, through the one native password login
     * owner. The Account's stored mode decides the branch (the service's prelogin answer): a Plain
     * Account gets its Directory credential from the password route; an E2EE Account unlocks its
     * key from the password envelope and redeems it at the Directory Key Challenge. Directory
     * transport remains token-only; E2EE custody retains only the canonical derived content key,
     * while the recovered secret remains transient session material.
     */
    async loginWithPassword(input: Readonly<{
        endpointUrl: string;
        endpointServerIdentityId: string;
        canonicalServerUrl: string;
        email: string;
        password: string;
        signal?: AbortSignal;
        verifiedServerFeaturesSnapshot: ServerFeaturesSnapshot & { status: 'ready' };
    }> & AccountDirectoryAuthTransport): Promise<Readonly<{
        credentials: TokenOnlyAuthCredentials;
        keyAuthSecret: Uint8Array | null;
        keyAuthLocator?: Uint8Array;
    }>> {
        input.signal?.throwIfAborted();
        const endpointUrl = await resolveAccountServiceContactEndpoint(input.endpointUrl);
        const serverIdentityId = input.endpointServerIdentityId.trim();
        const canonicalServerUrl = normalizeAccountDirectoryEndpoint(input.canonicalServerUrl);
        if (!endpointUrl || !serverIdentityId || !canonicalServerUrl) {
            throw new Error('Account Service password sign-in requires a known endpoint identity and canonical audience');
        }
        return await withAccountServiceContactTransport(endpointUrl, { ...input, canonicalServerUrl, serverIdentityId }, async transport => {
            const credentials = await loginEmailPassword({
                target: {
                    endpointUrl,
                    canonicalServerUrl,
                    addressAnchorUrl: endpointUrl,
                    serverId: serverIdentityId,
                    serverIdentityId,
                    ...transport,
                },
                email: input.email,
                password: input.password,
                credentialTarget: 'account_directory',
                verifiedServerFeaturesSnapshot: input.verifiedServerFeaturesSnapshot,
                ...(input.signal ? { signal: input.signal } : {}),
            }).catch((error: unknown) => {
                if (error instanceof HappyError && error.status !== undefined) {
                    const parsed = AccountDirectoryRouteErrorResponseV1Schema.safeParse({ error: error.code });
                    if (parsed.success) throw new AccountDirectoryRequestError(error.status, parsed.data.error);
                }
                throw error;
            });
            const keyAuthSecret = isLegacyAuthCredentials(credentials) ? decodeBase64(credentials.secret, 'base64url') : null;
            try {
                // Fail closed on a mode/material mismatch: a key is only ever 32 bytes.
                if (keyAuthSecret && keyAuthSecret.length !== 32) {
                    throw new HappyError('Password authentication failed', false, { kind: 'auth', code: 'authentication_failed' });
                }
                const retention = deriveAccountDirectoryCredentialRetention(credentials);
                input.signal?.throwIfAborted();
                const committed = await commitAccountDirectoryCredentials(
                    { endpoint: endpointUrl, serverIdentityId },
                    { token: credentials.token },
                    retention,
                );
                return { credentials: committed, keyAuthSecret,
                    ...(isLegacyAuthCredentials(credentials) && credentials.recoveryLocator
                        ? { keyAuthLocator: decodeBase64(credentials.recoveryLocator, 'base64url') } : {}) };
            } catch (error) {
                keyAuthSecret?.fill(0);
                throw error;
            }
        });
    },

    async exchangeOAuth(input: AccountDirectoryOAuthExchangeInput): Promise<AccountDirectoryOAuthExchangeResult> {
        const pending = input.pending;
        const failed = (
            code: string,
            retryable = false,
            error?: unknown,
            accountCredentialCommitted = false,
        ): AccountDirectoryOAuthExchangeResult => ({
            kind: 'failed',
            code,
            retryable,
            accountCredentialCommitted,
            ...(error === undefined ? {} : { error }),
        });
        if (input.signal?.aborted) return { kind: 'cancelled', accountCredentialCommitted: false };
        const endpoint = normalizeAccountDirectoryEndpoint(input.endpointUrl ?? '');
        const canonicalServerUrl = normalizeAccountDirectoryEndpoint(input.canonicalServerUrl ?? '');
        const destination = pending ? createAccountServiceReturn(pending) : null;
        if (!pending || !destination || !endpoint || !canonicalServerUrl
            || endpoint !== normalizeAccountDirectoryEndpoint(pending.endpoint)
            || canonicalServerUrl !== normalizeAccountDirectoryEndpoint(pending.canonicalServerUrl)
            || input.serverIdentityId !== pending.serverIdentityId
            || input.purpose !== 'account_directory' || input.credentialTarget !== 'account_directory'
            || input.providerId !== pending.provider || input.mode !== pending.mode
            || !input.pendingKey.trim() || (pending.pending && pending.pending !== input.pendingKey)) {
            return failed('invalid-pending');
        }
        if (Date.now() >= pending.expiresAt) return failed('request-expired');
        const target = { endpoint, serverIdentityId: pending.serverIdentityId };
        const ownsCustody = async () => {
            const current = await TokenStorage.getPendingAccountDirectoryAuth(target);
            return current !== null && current.provider === pending.provider && current.mode === pending.mode
                && current.createdAt === pending.createdAt && current.expiresAt === pending.expiresAt
                && current.proof === pending.proof && current.secret === pending.secret
                && current.pending === pending.pending && current.returnTo === pending.returnTo
                && current.accountEntryReturnTo === pending.accountEntryReturnTo
                && current.canonicalServerUrl === pending.canonicalServerUrl
                && JSON.stringify(current.entryIntent) === JSON.stringify(pending.entryIntent);
        };
        if (!await ownsCustody()) return failed('invalid-pending');
        let committed = false;
        let provisionedKey: Uint8Array | undefined;
        let provisioningUnconfirmed = false;
        let closeTransport = async () => {};
        try {
            const acquired = await acquireAccountServiceAuthTransport({ ...pending, signal: input.signal }, input.transport);
            closeTransport = acquired.close;
            const transport = acquired.transport;
            const verified = await accountDirectoryAuthClient.verifyEndpoint({
                endpointUrl: endpoint, expectedServerIdentityId: pending.serverIdentityId, signal: input.signal,
                ...transport,
                runtimeOrigin: transport.runtimeOrigin ?? undefined,
            });
            if (verified.kind === 'organization_policy_locked' || verified.kind === 'organization_policy_invalid') {
                return failed(verified.kind);
            }
            if (verified.kind !== 'verified_endpoint') return failed(
                verified.kind === 'identity_mismatch' ? 'identity-changed' : 'service-unavailable',
                verified.snapshot !== undefined && isServerFeaturesProbeRetryable(verified.snapshot),
            );
            if (verified.canonicalServerUrl !== canonicalServerUrl) return failed('canonical-url-changed');
            if (verified.capability?.homeDirectory !== true) return failed('service-unavailable');
            input.signal?.throwIfAborted();
            const endpointContext = {
                endpointUrl: endpoint, serverId: pending.serverIdentityId,
                ...(transport.runtimeOrigin ? { runtimeOrigin: transport.runtimeOrigin } : {}),
                ...(transport.homeCarrier ? { homeCarrier: transport.homeCarrier } : {}),
                ...(transport.certificateEndpoint ? { certificateEndpoint: transport.certificateEndpoint } : {}),
            };
            const request = createServerFetchAtEndpoint({ ...endpointContext, credentials: null, signal: input.signal });
            const finalizePending = {
                pending: input.pendingKey,
                ...(pending.proof ? { proof: pending.proof } : {}),
                ...(input.username ? { username: input.username } : {}),
                ...(input.termsAcceptance ? { termsAcceptance: input.termsAcceptance } : {}),
            };
            const provisionsE2ee = input.provisioningMode === 'e2ee';
            const generatesSignupKey = pending.mode === 'keyless' && provisionsE2ee;
            if (pending.mode === 'keyless' && !pending.proof) return failed('invalid-pending');
            let response: Response | undefined;
            let body: unknown;
            if (pending.mode === 'keyless' && !generatesSignupKey) {
                response = await request(
                    `/v1/auth/external/${encodeURIComponent(input.providerId)}/finalize-keyless`,
                    { method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ ...finalizePending,
                            ...(input.provisioningMode === 'plain' ? { provisionPlain: true } : {}) }), signal: input.signal },
                    { includeAuth: false, retry: 'none' },
                );
                body = await response.json();
            } else {
                const origin = canonicalizeKeyChallengeV2AudienceOrigin(canonicalServerUrl);
                if (!origin) return failed('invalid-pending');
                const secret = generatesSignupKey ? await getRandomBytesAsync(32)
                    : pending.secret ? decodeBase64(pending.secret, 'base64url') : null;
                if (!secret) return failed('invalid-pending');
                try {
                    if (secret.length !== 32) return failed('invalid-pending');
                    response = await finalizeKeyedExternalOAuth({
                        providerId: input.providerId,
                        pending: {
                            ...finalizePending,
                            ...(provisionsE2ee ? await buildContentKeyBinding(secret) : {}),
                        },
                        secret,
                        expectedAudience: { origin, serverIdentityId: pending.serverIdentityId },
                        credentialKind: 'account_directory', bootstrapping: true,
                        request, ownsCustody, signal: input.signal,
                        provisioningFinalize: {
                            request: createServerFetchAtEndpoint({ ...endpointContext, credentials: null }),
                            endpoint: {
                                ...endpointContext, addressAnchorUrl: canonicalServerUrl,
                                serverIdentityId: pending.serverIdentityId, credentialTarget: 'account_directory',
                            },
                            onUnconfirmed: async (key) => {
                                if (!generatesSignupKey) return;
                                provisioningUnconfirmed = true;
                                const { discloseUnconfirmedProvisionedRecoveryKey } = await import('@/components/account/auth/completeHomeCredentialAuthentication');
                                await discloseUnconfirmedProvisionedRecoveryKey(key, {
                                    kind: 'account_service', serverIdentityId: pending.serverIdentityId,
                                }, canonicalServerUrl);
                            },
                        },
                    });
                    body = await response.json();
                    // As with onAccountProvisioned for key signup, take custody before checking for cancellation or saving credentials.
                    if (response?.ok !== false && body && typeof body === 'object'
                        && 'accountCreated' in body && body.accountCreated === true) {
                        provisionedKey = secret;
                    }
                } finally {
                    if (provisionedKey !== secret) secret.fill(0);
                }
            }
            input.signal?.throwIfAborted();
            if (response && !response.ok) {
                const parsed = AccountDirectoryRouteErrorResponseV1Schema.safeParse(body);
                const error = new AccountDirectoryRequestError(response.status, parsed.success ? parsed.data.error : undefined);
                if (isAccountDirectoryRelinkConflict(error)) return { kind: 'relink_required', error };
                const code = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
                    ? body.error : 'token-exchange-failed';
                return failed(code, error.transient, error);
            }
            if (!body || typeof body !== 'object' || !('token' in body) || typeof body.token !== 'string' || !body.token.trim()) {
                return failed('invalid-response');
            }
            const token = body.token.trim();
            input.signal?.throwIfAborted();
            const result = await completeAccountServiceCredential(pending, token, {
                transport, provisionedKey, isCurrent: ownsCustody, signal: input.signal,
                onCredentialCommitStarted: input.onCredentialCommitStarted,
            });
            committed = result.kind === 'authenticated' || ('accountCredentialCommitted' in result && result.accountCredentialCommitted);
            return result;
        } catch (error) {
            if (input.signal?.aborted) return { kind: 'cancelled', accountCredentialCommitted: committed };
            return failed('token-exchange-failed', !provisioningUnconfirmed && isExplicitlyRetryableError(error), error);
        } finally {
            await closeTransport().catch(() => {});
            // The Account exists now, and no Home may hold this key: show it also after a successful sign-in.
            if (provisionedKey) {
                try {
                    const { discloseProvisionedRecoveryKey } = await import('@/components/account/auth/completeHomeCredentialAuthentication');
                    await discloseProvisionedRecoveryKey(provisionedKey, {
                        kind: 'account_service', serverIdentityId: pending.serverIdentityId,
                    }, true);
                } catch {
                    // Disclosure cleanup cannot replace the exchange result.
                } finally {
                    provisionedKey.fill(0);
                }
            }
        }
    },

    async startOAuth(input: AccountDirectoryOAuthStartInput): Promise<AccountDirectoryOAuthStartResult> {
        input.signal?.throwIfAborted();
        const intent = parseAccountContinuationIntent(input.entryIntent);
        const returnTo = normalizeInternalReturnPath(input.returnTo);
        const accountEntryReturnTo = admitOpaqueInternalReturnPath(input.accountEntryReturnTo);
        if (input.accountEntryReturnTo !== undefined && !accountEntryReturnTo) throw new Error('Invalid Account entry return destination');
        if (!intent || !returnTo) throw new Error('Account Service OAuth requires a recorded intent and invoking surface');
        const endpointUrl = await resolveAccountServiceContactEndpoint(input.endpointUrl);
        const endpointServerIdentityId = input.endpointServerIdentityId.trim();
        const canonicalServerUrl = normalizeAccountDirectoryEndpoint(input.canonicalServerUrl);
        if (!endpointUrl || !endpointServerIdentityId || !canonicalServerUrl) {
            throw new Error('Account Service OAuth requires a known endpoint identity and canonical audience');
        }
        const providerId = input.providerId.trim().toLowerCase();
        const provider = getAuthProvider(providerId);
        if (!provider) throw new Error('Unsupported Account Service OAuth provider');

        const secretBytes = input.mode === 'keyed'
            ? await getRandomBytesAsync(32)
            : null;
        const secret = secretBytes
            ? encodeBase64(secretBytes, 'base64url')
            : null;
        const proof = input.mode === 'keyless'
            ? encodeBase64(await getRandomBytesAsync(32), 'base64url')
            : null;
        const proofHash = proof
            ? encodeHex(await digest('SHA-256', new TextEncoder().encode(proof))).toLowerCase()
            : null;
        const publicKey = secretBytes
            ? encodeBase64(deriveAccountSigningPublicKey(secretBytes))
            : null;
        let closeTransport = async () => {};
        try {
        const acquired = await acquireAccountServiceAuthTransport({
            serverIdentityId: endpointServerIdentityId, canonicalServerUrl, endpoint: endpointUrl, signal: input.signal,
        }, input.transport);
        closeTransport = acquired.close;
        input.signal?.throwIfAborted();
        const request = createServerFetchAtEndpoint({
            endpointUrl,
            serverId: endpointServerIdentityId,
            credentials: null,
            ...(acquired.transport.runtimeOrigin ? { runtimeOrigin: acquired.transport.runtimeOrigin } : {}),
            ...(acquired.transport.homeCarrier ? { homeCarrier: acquired.transport.homeCarrier } : {}),
            ...(acquired.transport.certificateEndpoint ? { certificateEndpoint: acquired.transport.certificateEndpoint } : {}),
            signal: input.signal,
        });
        const start = await provider.getExternalAuthUrl(
            input.mode === 'keyed'
                ? { mode: 'keyed', publicKey: publicKey! }
                : { mode: 'keyless', proofHash: proofHash! },
            {
                request,
                purpose: 'account_directory',
                endpointUrl,
                endpointServerIdentityId,
                canonicalServerUrl,
            },
        );
        input.signal?.throwIfAborted();
        const pending: PendingAccountDirectoryAuth = {
            endpoint: endpointUrl,
            serverIdentityId: endpointServerIdentityId,
            canonicalServerUrl,
            credentialTarget: start.credentialTarget,
            entryIntent: intent,
            provider: providerId,
            purpose: start.purpose,
            ...(input.presentation ? { presentation: input.presentation } : {}),
            ...(start.desktopAttemptId ? { desktopAttemptId: start.desktopAttemptId } : {}),
            createdAt: Date.now(),
            expiresAt: start.expiresAt,
            mode: input.mode,
            ...(proof ? { proof } : {}),
            ...(secret ? { secret } : {}),
            returnTo,
            ...(accountEntryReturnTo ? { accountEntryReturnTo } : {}),
            ...(intent.kind === 'link' ? { linkHomeServerIdentityId: intent.homeServerIdentityId } : {}),
            ...(intent.kind === 'enter' && intent.target.kind === 'explicit' ? { explicitHomeServerIdentityId: intent.target.homeServerIdentityId } : {}),
        };
        const stored = await TokenStorage.setPendingAccountDirectoryAuth(pending);
        if (!stored) {
            throw new Error('Failed to persist Account Service OAuth continuation');
        }
        return { url: start.url, pending };
        } finally {
            secretBytes?.fill(0);
            await closeTransport().catch(() => {});
        }
    },
};
