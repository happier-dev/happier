import type { AccountDirectoryErrorCodeV1 } from '@happier-dev/protocol/auth/accountDirectory';
import type { AuthEntryProviderPresentationV1 } from '@happier-dev/protocol/auth/entry';
import type { OpenedAccountDirectoryHomeEntryV1 as AccountDirectoryHomeEntryV1 } from '@happier-dev/protocol/auth/openedAccountDirectoryHome';
import {
    findAccountServiceDirectoryAdoptionFailure,
    resolveAccountServiceHomeTarget,
    type AccountContinuationIntent,
    type AccountServiceDirectoryClassification,
} from '@happier-dev/cli-common/accountService';
import type { VerifiedAccountServiceAuthority } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { homeTransportFields } from '@/sync/runtime/homeCarrier';
import { createAccountDirectoryServiceKey, type AccountDirectorySession } from '@/sync/domains/accountDirectory/accountDirectorySession';
import { AccountDirectoryRequestError } from '@/sync/api/accountDirectory/accountDirectoryClient';
import { TokenStorage, isTokenOnlyAuthCredentials, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveTerminalProvisioningMaterial } from '@/auth/terminal/resolveProvisioningMaterial';
import { resolveHomeEnrollmentTransport, type HomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { readOriginalRecoveryContentKey } from '@/auth/encryption/readOriginalRecoveryContentKey';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { fetchAccountEncryptionCurrentness } from '@/sync/api/account/apiAccountEncryptionMode';
import { AccountEncryptionCurrentnessReadinessError } from '@/sync/api/account/accountEncryptionCurrentnessReadinessError';
import { refreshAuthenticatedServerFeaturesSnapshot, type ServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { buildHomeConnectionDescriptorForProfile, resolveServerProfileForPortableIdentity } from '@/sync/domains/server/serverProfiles';
import { parseToken } from '@/utils/auth/parseToken';
import { encodeBase64 } from '@/encryption/base64';
import { HappyError } from '@/utils/errors/errors';
import { isExplicitlyRetryableError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';
import { resolveServerScopedTransport } from '@/sync/runtime/orchestration/serverScopedRpc/resolveServerScopedTransport';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { refreshAccountHomeDirectory } from './refreshAccountHomeDirectory';
import { provisionAuthenticatedHomeLink } from './provisionAuthenticatedHomeLink';
import { enrollDirectoryHome, finalizeDirectoryHomeEntryIntent, type DirectoryHomeEnrollmentResult } from './enrollDirectoryHome';
import type { HomeLoginContinuationResult, PrepareEnrolledHomeCredential } from './homeLoginApproval';

export type AccountPostAuthFailureCode =
    | { source: 'directory'; code: AccountDirectoryErrorCodeV1 }
    | { source: 'home_auth'; code: 'restore_required' | 'encryption_setup_required' }
    | { source: 'home'; code: 'transport_unavailable'; reason?: 'relays_missing' }
    | { source: 'home'; code: Exclude<HomeLoginContinuationResult['kind'], 'enrolled' | 'approval_required' | 'transport_unavailable'>;
        reason?: Extract<HomeLoginContinuationResult, { kind: 'failed' }>['reason'] }
    | { source: 'directory_validation'; code: Extract<AccountServiceDirectoryClassification, { kind: 'invalid' }>['reason'] }
    | { source: 'local'; code: 'session_mismatch' | 'link_failed' | 'refresh_failed' | 'account_mode_unavailable' | 'entry_failed' };

export type AccountPostAuthResult =
    | { kind: 'account_connected' }
    | { kind: 'home_entered'; homeServerIdentityId: string; selection: 'explicit' | 'preferred' | 'sole' }
    | { kind: 'home_enrolled'; homeServerIdentityId: string }
    | { kind: 'home_linked'; homeServerIdentityId: string }
    | { kind: 'approval_required'; homeServerIdentityId: string; expiresAtMs: number }
    | { kind: 'choose_home'; homes: AccountDirectoryHomeEntryV1[] }
    | { kind: 'account_connected_no_homes' }
    | { kind: 'explicit_target_not_linked'; homeServerIdentityId: string }
    | {
        kind: 'home_material_required';
        homeServerIdentityId: string;
        /**
         * The Home Account whose committed credential produced this pause. The
         * recovery completes only for that Account; another Account signed in
         * to the same Home meanwhile supersedes it.
         */
        homeAccountId: string;
        intent: AccountContinuationIntent;
        reason: 'missing_material' | 'invalid_material';
    }
    | { kind: 'stopped'; reason: 'cancelled' | 'superseded' }
    | {
        kind: 'failure';
        stage: 'link' | 'refresh' | 'enroll' | 'material' | 'enter';
        targetHomeServerIdentityId?: string;
        /** The committed Home Account a material/entry retry stays bound to. */
        targetHomeAccountId?: string;
        accountCredentialCommitted: true;
        homeCredentialCommitted: boolean;
        code: AccountPostAuthFailureCode;
        recovery: 'retry_stage' | 'reauthenticate_account' | 'use_home_auth' | 'relink_home' | 'stop';
    };

export type CompletedAccountPostAuthResult = Extract<AccountPostAuthResult, {
    kind: 'account_connected' | 'home_entered' | 'home_enrolled' | 'home_linked';
}>;

/** The settled outcomes: the Account sign-in and any requested Home step both succeeded. */
export function isCompletedAccountPostAuthResult(
    result: Readonly<{ kind: string }>,
): result is CompletedAccountPostAuthResult {
    return result.kind === 'account_connected'
        || result.kind === 'home_entered'
        || result.kind === 'home_enrolled'
        || result.kind === 'home_linked';
}

/**
 * Whether a host dismisses its continuation for this result. Entering or
 * linking a Home needs no acknowledgement (the shell is the confirmation), but
 * `account_connected` and `home_enrolled` keep their card: the user still
 * chooses Done, or whether to open the newly enrolled Home. Every host shares
 * this one rule so a completed card is never dismissed by one and kept by another.
 */
export function shouldDismissAccountPostAuthContinuation(result: Readonly<{ kind: string }>): boolean {
    return isCompletedAccountPostAuthResult(result)
        && result.kind !== 'account_connected'
        && result.kind !== 'home_enrolled';
}

export type AccountPostAuthInput = Readonly<{
    service: VerifiedAccountServiceAuthority;
    session: AccountDirectorySession;
    /** Non-secret binding to the Account credential that created this continuation. */
    credentialTokenDigest: string;
    intent: AccountContinuationIntent;
    signInProvider?: Readonly<{ id: string; presentation?: AuthEntryProviderPresentationV1 }>;
    signal?: AbortSignal;
}>;

type Failure = Extract<AccountPostAuthResult, { kind: 'failure' }>;
type Selection = Extract<AccountPostAuthResult, { kind: 'home_entered' }>['selection'];

function failure(
    stage: Failure['stage'],
    code: AccountPostAuthFailureCode,
    recovery: Failure['recovery'],
    homeCredentialCommitted = false,
    targetHomeServerIdentityId?: string,
    targetHomeAccountId?: string,
): Failure {
    return { kind: 'failure', stage, code, recovery, accountCredentialCommitted: true, homeCredentialCommitted,
        ...(targetHomeServerIdentityId ? { targetHomeServerIdentityId } : {}),
        ...(targetHomeAccountId ? { targetHomeAccountId } : {}) };
}

function projectFailure(stage: Failure['stage'], error: unknown, homeCommitted = false, target?: string, homeAccountId?: string): Failure {
    const fallback: AccountPostAuthFailureCode = { source: 'local', code:
        stage === 'link' ? 'link_failed' : stage === 'refresh' ? 'refresh_failed'
            : stage === 'material' ? 'account_mode_unavailable' : 'entry_failed' };
    if (error instanceof AccountDirectoryRequestError) {
        const recovery: Failure['recovery'] = error.code === 'invalid_token' && (stage === 'refresh' || stage === 'enroll' || stage === 'link')
            ? 'reauthenticate_account'
            : error.code === 'directory_link_not_found' || error.code === 'invalid_issuer' || error.code === 'invalid_subject'
                ? 'use_home_auth'
                : error.transient ? 'retry_stage' : 'stop';
        return failure(stage, error.code ? { source: 'directory', code: error.code } : fallback, recovery, homeCommitted, target, homeAccountId);
    }
    if (stage === 'material' && error instanceof AccountEncryptionCurrentnessReadinessError
        && error.recipientEnvelopeReadiness.reason === 'encryption_setup_required') {
        return failure(stage, { source: 'home_auth', code: error.recipientEnvelopeReadiness.reason }, 'stop', homeCommitted, target, homeAccountId);
    }
    if (stage === 'enroll' && error instanceof HappyError && error.kind === 'auth') {
        return failure(stage, { source: 'home', code: 'failed' }, 'use_home_auth', homeCommitted, target, homeAccountId);
    }
    const transient = isExplicitlyRetryableError(error);
    return failure(stage, fallback, transient ? 'retry_stage' : 'stop', homeCommitted, target, homeAccountId);
}

function authorityMatches(input: AccountPostAuthInput): boolean {
    return input.session.serviceKey === createAccountDirectoryServiceKey({
        endpoint: input.service.endpointUrl, serverIdentityId: input.service.serverIdentityId,
    });
}

function stopped(input: AccountPostAuthInput): AccountPostAuthResult {
    return { kind: 'stopped', reason: input.signal?.aborted ? 'cancelled' : 'superseded' };
}

/**
 * Whether the Home's committed credential still belongs to the Account a
 * paused continuation was created for. A same-Account refresh keeps it; another
 * Account, or no credential at all, supersedes it.
 */
async function isHomeAccountCurrent(homeServerIdentityId: string, homeAccountId: string | undefined): Promise<boolean> {
    if (homeAccountId === undefined) return true;
    const resolved = resolveServerProfileForPortableIdentity(homeServerIdentityId);
    if (resolved.kind !== 'resolved') return false;
    const credentials = await TokenStorage.getCredentialsForServerUrl(resolved.profile.serverUrl, { serverId: homeServerIdentityId });
    if (!credentials) return false;
    try {
        return parseToken(credentials.token) === homeAccountId;
    } catch {
        return false;
    }
}

async function finishEntry(input: AccountPostAuthInput, homeServerIdentityId: string, selection: Selection, shouldCancel: () => boolean, homeAccountId?: string): Promise<AccountPostAuthResult> {
    if (shouldCancel()) return stopped(input);
    const result = await finalizeDirectoryHomeEntryIntent(homeServerIdentityId, input.intent, shouldCancel);
    if (result === 'superseded') return stopped(input);
    if (result === 'blocked') return failure('enter', { source: 'local', code: 'entry_failed' }, 'retry_stage', true, homeServerIdentityId, homeAccountId);
    return input.intent.kind === 'enter'
        ? { kind: 'home_entered', homeServerIdentityId, selection }
        : { kind: 'home_enrolled', homeServerIdentityId };
}

async function validateHomeAccountMaterial(credentials: AuthCredentials, currentness: Awaited<ReturnType<typeof fetchAccountEncryptionCurrentness>>): Promise<void> {
    const material = await resolveTerminalProvisioningMaterial(credentials, currentness);
    if (material.type === 'tokenOnly') return;
    material.contentRoot.fill(0);
    if (material.type === 'dataKey') material.key.fill(0);
}

type HomeRecoveryMaterial = Readonly<{ secret: Uint8Array; locator?: Uint8Array }>;

function readHomeCurrentness(credentials: AuthCredentials, transport: HomeEnrollmentTransport, signal?: AbortSignal) {
    const request = transport.createRequest({ credentials });
    return fetchAccountEncryptionCurrentness(credentials, {
        request: async (path, init) => {
            const response = await request(path, { ...init, signal }, { includeAuth: false, retry: 'none' });
            if (response.status === 408 || response.status === 429 || response.status >= 500) {
                throw new HappyError('Account mode request unavailable', true, { status: response.status, kind: 'server' });
            }
            return response;
        },
    });
}

async function recoverHomeCredentials(
    credentials: AuthCredentials,
    currentness: Awaited<ReturnType<typeof readHomeCurrentness>>,
    transport: HomeEnrollmentTransport,
    descriptor: HomeEnrollmentTransport['descriptor'],
    { secret, locator }: HomeRecoveryMaterial,
    signal?: AbortSignal,
): Promise<AuthCredentials | null> {
    const accountId = parseToken(credentials.token);
    const homeId = descriptor.homeServerIdentityId;
    const material = { token: credentials.token, secret: encodeBase64(secret, 'base64url'),
        ...(locator ? { recoveryLocator: encodeBase64(locator, 'base64url') } : {}) };
    try {
        await validateHomeAccountMaterial(material, currentness);
    } catch {
        return null;
    }
    signal?.throwIfAborted();
    const recovered = await authGetTokenAtEndpoint({
        endpointUrl: transport.endpointUrl, canonicalServerUrl: descriptor.canonicalServerUrl,
        serverIdentityId: homeId, serverId: homeId, ...homeTransportFields(transport),
        expectedAccountId: accountId, requireExistingAccount: true, secret, ...(locator ? { locator } : {}), signal,
    });
    if (parseToken(recovered.token) !== accountId) return null;
    const legacyContentKey = locator ? await readOriginalRecoveryContentKey({
        request: (path, init, options) => transport.createRequest({ credentials: recovered })(path, { ...init, signal }, options),
        homeId, accountId, locator, secret, assertCurrent: () => signal?.throwIfAborted(),
    }) : undefined;
    return { ...material, token: recovered.token, encryptionOffAtMs: Date.now(), ...(legacyContentKey ? { legacyContentKey } : {}) };
}

function prepareSameServiceHomeCredentials(input: AccountPostAuthInput): PrepareEnrolledHomeCredential {
    return async ({ credentials, descriptor, transport }) => {
        if (input.service.serverIdentityId !== descriptor.homeServerIdentityId
            || !isTokenOnlyAuthCredentials(credentials)) return null;
        const secret = input.session.takeKeyAuthSecret();
        if (!secret) return null;
        const clearSecret = () => secret.fill(0);
        input.signal?.addEventListener('abort', clearSecret, { once: true });
        try {
            input.signal?.throwIfAborted();
            const currentness = await readHomeCurrentness(credentials, transport, input.signal);
            input.signal?.throwIfAborted();
            if (currentness.mode === 'plain') return credentials;
            return await recoverHomeCredentials(
                credentials, currentness, transport, descriptor, { secret, locator: input.session.keyAuthLocator }, input.signal,
            );
        } catch {
            // Adopt the bearer and let the existing material step handle refusal and retry.
            return null;
        } finally {
            input.signal?.removeEventListener('abort', clearSecret);
            clearSecret();
        }
    };
}

async function completeMaterial(input: AccountPostAuthInput, homeServerIdentityId: string, selection: Selection, shouldCancel: () => boolean, suppliedRecovery?: HomeRecoveryMaterial, pairedCredentials?: AuthCredentials, expectedHomeAccountId?: string): Promise<AccountPostAuthResult> {
    // Set once the committed Home credential is read; every later material or
    // entry failure carries it so its retry stays bound to the same Account.
    let homeAccountId: string | undefined;
    if (shouldCancel()) return stopped(input);
    const resolved = resolveServerProfileForPortableIdentity(homeServerIdentityId);
    if (resolved.kind !== 'resolved') {
        return failure('material', { source: 'local', code: 'account_mode_unavailable' }, 'stop', true, homeServerIdentityId, homeAccountId);
    }
    try {
        let credentials = await TokenStorage.getCredentialsForServerUrl(resolved.profile.serverUrl, { serverId: homeServerIdentityId });
        if (!credentials) {
            return expectedHomeAccountId === undefined
                ? failure('material', { source: 'local', code: 'account_mode_unavailable' }, 'use_home_auth', true, homeServerIdentityId, homeAccountId)
                : { kind: 'stopped', reason: 'superseded' };
        }
        try {
            homeAccountId = parseToken(credentials.token);
        } catch {
            return failure('material', { source: 'local', code: 'account_mode_unavailable' }, 'use_home_auth', true, homeServerIdentityId, homeAccountId);
        }
        // A paused recovery belongs to the Account it was created for. A
        // same-Account refresh continues it; another Account signed in to this
        // Home in the meantime is a different outcome, never its completion.
        if (expectedHomeAccountId !== undefined && homeAccountId !== expectedHomeAccountId) {
            return { kind: 'stopped', reason: 'superseded' };
        }
        let descriptor = buildHomeConnectionDescriptorForProfile(resolved.profile);
        if (!descriptor) {
            // Address-opened Homes can commit sign-in before the signed feature read files their descriptor.
            if (shouldCancel()) return stopped(input);
            const unreachable = () => failure('material', { source: 'home', code: 'transport_unavailable' }, 'retry_stage', true, homeServerIdentityId, homeAccountId);
            let transport: Awaited<ReturnType<typeof resolveServerScopedTransport>>;
            try {
                transport = await resolveServerScopedTransport({ profile: resolved.profile, credentials, signal: input.signal });
            } catch (error) {
                if (!shouldCancel() && error instanceof ServerScopedTransportUnavailableError) return unreachable();
                throw error;
            }
            let snapshot: ServerFeaturesSnapshot;
            try {
                if (shouldCancel()) return stopped(input);
                snapshot = await refreshAuthenticatedServerFeaturesSnapshot({
                    credentials, serverId: resolved.profile.id, signal: input.signal, scopedTransport: transport, force: true,
                });
            } finally {
                await transport.release().catch(error => {
                    fireAndForget(Promise.reject(error), { tag: 'account-post-auth-descriptor-transport-release' });
                });
            }
            if (shouldCancel()) return stopped(input);
            const refreshed = resolveServerProfileForPortableIdentity(homeServerIdentityId);
            descriptor = refreshed.kind === 'resolved' ? buildHomeConnectionDescriptorForProfile(refreshed.profile) : null;
            if (!descriptor && snapshot.status === 'error'
                && (snapshot.reason === 'network' || snapshot.reason === 'home_unreachable' || snapshot.reason === 'timeout')) return unreachable();
        }
        if (descriptor?.homeServerIdentityId !== homeServerIdentityId) {
            return failure('material', { source: 'local', code: 'account_mode_unavailable' }, 'stop', true, homeServerIdentityId, homeAccountId);
        }
        const materialRequired = (reason: 'missing_material' | 'invalid_material'): AccountPostAuthResult => ({
            kind: 'home_material_required', homeServerIdentityId, homeAccountId: homeAccountId!, intent: input.intent, reason,
        });
        if (pairedCredentials) {
            try {
                if (parseToken(pairedCredentials.token) !== homeAccountId) throw new Error('Account mismatch');
            } catch {
                return materialRequired('invalid_material');
            }
        }
        const transportResult = await resolveHomeEnrollmentTransport(descriptor, {
            directoryEnrollment: true, verification: { kind: 'authenticated', token: credentials.token },
        });
        if (!transportResult.ok) {
            if (transportResult.reason === 'relays_missing') {
                return failure('material', { source: 'home', code: 'transport_unavailable', reason: transportResult.reason },
                    'stop', true, homeServerIdentityId, homeAccountId);
            }
            return failure('material', { source: 'home', code: 'transport_unavailable' }, 'retry_stage', true, homeServerIdentityId, homeAccountId);
        }
        const transport = transportResult.transport;
        try {
            const mode = await readHomeCurrentness(credentials, transport, input.signal);
            const accountCurrentAfterMode = await isHomeAccountCurrent(homeServerIdentityId, homeAccountId);
            if (shouldCancel() || !accountCurrentAfterMode) return stopped(input);
            if (mode.mode === 'e2ee') {
                if (pairedCredentials) credentials = pairedCredentials;
                const secret = suppliedRecovery?.secret.slice();
                if (secret) {
                    const locator = suppliedRecovery?.locator;
                    try {
                        const recoveredCredentials = await recoverHomeCredentials(
                            credentials, mode, transport, descriptor, { secret, locator }, input.signal,
                        );
                        if (shouldCancel()) return stopped(input);
                        if (!recoveredCredentials) return materialRequired('invalid_material');
                        const accountCurrent = await isHomeAccountCurrent(homeServerIdentityId, homeAccountId);
                        if (shouldCancel() || !accountCurrent) return stopped(input);
                        if (!await TokenStorage.setCredentialsForServerUrl(resolved.profile.serverUrl, { serverId: homeServerIdentityId }, recoveredCredentials)) {
                            return failure('material', { source: 'local', code: 'account_mode_unavailable' }, 'stop', true, homeServerIdentityId, homeAccountId);
                        }
                        credentials = recoveredCredentials;
                    } catch (error) {
                        if (shouldCancel()) return stopped(input);
                        if (error instanceof HappyError && error.code === 'history_unavailable') {
                            // The key was accepted; only this Home's copy of the earlier key is missing, so the person can retry.
                            return failure('material', { source: 'local', code: 'account_mode_unavailable' }, 'retry_stage', true, homeServerIdentityId, homeAccountId);
                        }
                        if (error instanceof HappyError && error.kind === 'auth') {
                            return materialRequired('invalid_material');
                        }
                        return projectFailure('material', error, true, homeServerIdentityId, homeAccountId);
                    } finally {
                        secret.fill(0);
                    }
                } else {
                    if (isTokenOnlyAuthCredentials(credentials)) return materialRequired('missing_material');
                    try {
                        await validateHomeAccountMaterial(credentials, mode);
                    } catch {
                        return materialRequired('invalid_material');
                    }
                }
                if (pairedCredentials) {
                    const accountCurrent = await isHomeAccountCurrent(homeServerIdentityId, homeAccountId);
                    if (shouldCancel() || !accountCurrent) return stopped(input);
                    if (!await TokenStorage.setCredentialsForServerUrl(resolved.profile.serverUrl, { serverId: homeServerIdentityId },
                        { ...pairedCredentials, encryptionOffAtMs: Date.now() })) {
                        return failure('material', { source: 'local', code: 'account_mode_unavailable' }, 'stop', true, homeServerIdentityId, homeAccountId);
                    }
                }
            }
        } finally {
            await transport.close().catch(() => {});
        }
        const accountCurrentBeforeEntry = await isHomeAccountCurrent(homeServerIdentityId, homeAccountId);
        if (shouldCancel() || !accountCurrentBeforeEntry) return stopped(input);
        return await finishEntry(input, homeServerIdentityId, selection, shouldCancel, homeAccountId);
    } catch (error) {
        return shouldCancel() ? stopped(input) : projectFailure('material', error, true, homeServerIdentityId, homeAccountId);
    }
}

async function completeEnrollment(input: AccountPostAuthInput, homeServerIdentityId: string, selection: Selection, result: DirectoryHomeEnrollmentResult, shouldCancel: () => boolean): Promise<AccountPostAuthResult> {
    if (shouldCancel() || result.kind === 'cancelled') return stopped(input);
    if (result.kind === 'enrolled') {
        if (result.preparedAccountId !== undefined) {
            if (!await isHomeAccountCurrent(homeServerIdentityId, result.preparedAccountId)) return stopped(input);
            return await finishEntry(input, homeServerIdentityId, selection, shouldCancel, result.preparedAccountId);
        }
        return await completeMaterial(input, homeServerIdentityId, selection, shouldCancel);
    }
    if (result.kind === 'approval_required') return { kind: 'approval_required', homeServerIdentityId, expiresAtMs: result.expiresAtMs };
    if (result.kind === 'failed' && result.reason) {
        return failure('enroll', { source: 'home', code: 'failed', reason: result.reason },
            result.reason === 'account_mismatch' ? 'use_home_auth' : 'stop', false, homeServerIdentityId);
    }
    if (result.kind === 'failed' && 'error' in result && result.error) return projectFailure('enroll', result.error, false, homeServerIdentityId);
    if (result.kind === 'transport_unavailable') {
        const reason = result.reason === 'relays_missing' ? result.reason : undefined;
        return failure('enroll', { source: 'home', code: result.kind, reason }, reason ? 'stop' : 'retry_stage', false, homeServerIdentityId);
    }
    return failure('enroll', { source: 'home', code: result.kind }, 'stop', result.kind === 'partial_commit', homeServerIdentityId);
}

async function runPostAuth(input: AccountPostAuthInput, stage: 'link' | 'refresh' | 'enroll' = 'link', retryTarget?: string, relink = false): Promise<AccountPostAuthResult> {
    if (!authorityMatches(input)) return failure('refresh', { source: 'local', code: 'session_mismatch' }, 'stop');
    const isCurrent = input.session.captureLifecycle();
    const shouldCancel = () => input.signal?.aborted === true || !isCurrent();
    if (shouldCancel()) return stopped(input);
    if (input.intent.kind === 'link' && stage === 'link') {
        const target = input.intent.homeServerIdentityId;
        const linked = await provisionAuthenticatedHomeLink({
            session: input.session, homeServerIdentityId: target,
            issuerServerIdentityId: input.service.serverIdentityId, capability: input.service.capability,
            shouldCancel, relink,
        });
        if (shouldCancel()) return stopped(input);
        if (linked.kind === 'relink_required') return failure('link', { source: 'local', code: 'link_failed' }, 'relink_home', false, target);
        if (linked.kind === 'unavailable') return failure('link', { source: 'local', code: 'link_failed' },
            linked.reason === 'home_transport_unavailable' ? 'retry_stage' : 'use_home_auth', false, target);
        if (linked.kind === 'failed') return projectFailure('link', linked.error, false, target);
    }
    let snapshot;
    try {
        snapshot = await refreshAccountHomeDirectory(input.session, { shouldCancel });
    } catch (error) {
        return shouldCancel() ? stopped(input) : projectFailure('refresh', error);
    }
    if (shouldCancel()) return stopped(input);
    if (snapshot.status !== 'ready') return projectFailure('refresh', snapshot.error);
    if (input.intent.kind === 'link') return { kind: 'home_linked', homeServerIdentityId: input.intent.homeServerIdentityId };
    const target = resolveAccountServiceHomeTarget({
        directory: snapshot,
        ...(retryTarget ? { explicitHomeServerIdentityId: retryTarget } : input.intent.kind === 'enroll' ? { explicitHomeServerIdentityId: input.intent.homeServerIdentityId }
            : input.intent.kind === 'enter' && input.intent.target.kind === 'explicit' ? { explicitHomeServerIdentityId: input.intent.target.homeServerIdentityId } : {}),
    });
    if (target.kind === 'invalid_directory') return failure('refresh', { source: 'directory_validation', code: target.reason }, 'stop');
    if (input.intent.kind === 'refresh') {
        return target.kind === 'no_homes'
            ? { kind: 'account_connected_no_homes' }
            : { kind: 'account_connected' };
    }
    if (target.kind === 'no_homes') return { kind: 'account_connected_no_homes' };
    if (target.kind !== 'selected') return target;
    const adoptionFailure = snapshot.reconciliation.kind === 'not_run'
        || snapshot.reconciliation.kind === 'snapshot_unavailable'
        ? null
        : findAccountServiceDirectoryAdoptionFailure(
            snapshot.reconciliation,
            target.home.homeServerIdentityId,
        );
    if (adoptionFailure) {
        return failure(
            'refresh',
            { source: 'local', code: 'refresh_failed' },
            'retry_stage',
            false,
            target.home.homeServerIdentityId,
        );
    }
    const { signal: _initiatingSurfaceSignal, ...retainedInput } = input;
    const complete = (result: DirectoryHomeEnrollmentResult, current: () => boolean) =>
        completeEnrollment(input, target.home.homeServerIdentityId, target.basis, result, () => shouldCancel() || !current());
    const completeRetained = (result: DirectoryHomeEnrollmentResult, current: () => boolean) =>
        completeEnrollment(retainedInput, target.home.homeServerIdentityId, target.basis, result, () => !isCurrent() || !current());
    const result = await enrollDirectoryHome(input, {
        home: target.home,
        shouldCancel,
        prepareCredential: prepareSameServiceHomeCredentials(input),
        complete,
        completeRetained,
    });
    return await complete(result, isCurrent);
}

export async function completeAccountServicePostAuth(input: AccountPostAuthInput): Promise<AccountPostAuthResult> {
    return await runPostAuth(input);
}

export async function confirmAccountServiceHomeRelink(input: AccountPostAuthInput): Promise<AccountPostAuthResult> {
    if (input.intent.kind !== 'link') return failure('link', { source: 'local', code: 'link_failed' }, 'stop');
    return await runPostAuth(input, 'link', undefined, true);
}

function retainedSelection(input: AccountPostAuthInput, homeServerIdentityId: string): Selection {
    const selected = resolveAccountServiceHomeTarget({
        directory: input.session.snapshot,
        ...(input.intent.kind === 'enter' && input.intent.target.kind === 'explicit'
            ? { explicitHomeServerIdentityId: input.intent.target.homeServerIdentityId } : {}),
    });
    return selected.kind === 'selected' && selected.home.homeServerIdentityId === homeServerIdentityId ? selected.basis : 'explicit';
}

export type AccountServiceHomeMaterial = Uint8Array | HomeRecoveryMaterial | Readonly<{ homeServerIdentityId: string; credentials: AuthCredentials }>;

export async function supplyAccountServiceHomeMaterial(
    input: AccountPostAuthInput,
    previous: Extract<AccountPostAuthResult, { kind: 'home_material_required' }>,
    material: AccountServiceHomeMaterial,
): Promise<AccountPostAuthResult> {
    if (!authorityMatches(input)) return failure('material', { source: 'local', code: 'session_mismatch' }, 'stop', true, previous.homeServerIdentityId);
    if (JSON.stringify(input.intent) !== JSON.stringify(previous.intent)) return { kind: 'stopped', reason: 'superseded' };
    const recovery = material instanceof Uint8Array ? { secret: material } : 'secret' in material ? material : undefined;
    const pairing = 'credentials' in material ? material : undefined;
    if ((recovery && recovery.secret.length !== 32) || (pairing && pairing.homeServerIdentityId !== previous.homeServerIdentityId)) {
        return { ...previous, reason: 'invalid_material' };
    }
    const isCurrent = input.session.captureLifecycle();
    return await completeMaterial(input, previous.homeServerIdentityId, retainedSelection(input, previous.homeServerIdentityId),
        () => input.signal?.aborted === true || !isCurrent(),
        recovery, pairing?.credentials,
        previous.homeAccountId);
}

export async function resumeAccountServicePostAuth(
    input: AccountPostAuthInput,
    previous: AccountPostAuthResult,
    authenticatedHome?: Readonly<{ homeServerIdentityId: string; credentials: AuthCredentials }>,
): Promise<AccountPostAuthResult> {
    if (!authorityMatches(input)) return failure('refresh', { source: 'local', code: 'session_mismatch' }, 'stop');
    const isCurrent = input.session.captureLifecycle();
    const shouldCancel = () => input.signal?.aborted === true || !isCurrent();
    if (shouldCancel()) return stopped(input);
    if (authenticatedHome) {
        const target = authenticatedHome.homeServerIdentityId;
        const intentTarget = input.intent.kind === 'enter'
            ? input.intent.target.kind === 'explicit' ? input.intent.target.homeServerIdentityId : null
            : input.intent.kind === 'refresh' ? null : input.intent.homeServerIdentityId;
        const recoveryTarget = previous.kind === 'explicit_target_not_linked' || previous.kind === 'home_material_required'
            ? previous.homeServerIdentityId : previous.kind === 'failure' ? previous.targetHomeServerIdentityId : null;
        if ((intentTarget && intentTarget !== target) || (recoveryTarget && recoveryTarget !== target)) {
            return { kind: 'stopped', reason: 'superseded' };
        }
        if (previous.kind !== 'explicit_target_not_linked' && previous.kind !== 'account_connected_no_homes'
            && previous.kind !== 'home_material_required' && !(previous.kind === 'failure' && previous.recovery === 'use_home_auth')) return previous;
        return await completeAccountServiceHomeAuthentication(input, authenticatedHome);
    }
    if (previous.kind === 'home_material_required') {
        return await completeMaterial(input, previous.homeServerIdentityId, retainedSelection(input, previous.homeServerIdentityId), shouldCancel,
            undefined, undefined, previous.homeAccountId);
    }
    if (previous.kind !== 'failure' || previous.recovery !== 'retry_stage') return previous;
    const target = previous.targetHomeServerIdentityId;
    if (previous.stage === 'enter' && target) {
        if (!await isHomeAccountCurrent(target, previous.targetHomeAccountId)) return { kind: 'stopped', reason: 'superseded' };
        if (shouldCancel()) return stopped(input);
        return await finishEntry(input, target, retainedSelection(input, target), shouldCancel, previous.targetHomeAccountId);
    }
    if (previous.stage === 'material' && target) {
        return await completeMaterial(input, target, retainedSelection(input, target), shouldCancel,
            undefined, undefined, previous.targetHomeAccountId);
    }
    return await runPostAuth(input, previous.stage === 'refresh' ? 'refresh' : previous.stage === 'enroll' ? 'enroll' : 'link', target);
}

export async function completeAccountServiceHomeAuthentication(
    input: AccountPostAuthInput,
    authenticatedHome: Readonly<{ homeServerIdentityId: string } & (
        { credentials: AuthCredentials } | { code: 'restore_required' }
    )>,
): Promise<AccountPostAuthResult> {
    if (!authorityMatches(input)) return failure('material', { source: 'local', code: 'session_mismatch' }, 'stop');
    const isCurrent = input.session.captureLifecycle();
    const shouldCancel = () => input.signal?.aborted === true || !isCurrent();
    if (shouldCancel()) return stopped(input);
    const target = authenticatedHome.homeServerIdentityId;
    const intentTarget = input.intent.kind === 'enter'
        ? input.intent.target.kind === 'explicit' ? input.intent.target.homeServerIdentityId : null
        : input.intent.kind === 'refresh' ? null : input.intent.homeServerIdentityId;
    if (intentTarget && intentTarget !== target) return { kind: 'stopped', reason: 'superseded' };
    if ('code' in authenticatedHome) return failure('material', { source: 'home_auth', code: authenticatedHome.code }, 'use_home_auth', false, target);
    let homeAccountId: string;
    try {
        homeAccountId = parseToken(authenticatedHome.credentials.token);
    } catch {
        return stopped(input);
    }
    if (input.intent.kind === 'link') {
        if (!await isHomeAccountCurrent(target, homeAccountId) || shouldCancel()) return stopped(input);
        return await runPostAuth(input, 'link');
    }
    return await completeMaterial(input, target, retainedSelection(input, target), shouldCancel, undefined, undefined, homeAccountId);
}
