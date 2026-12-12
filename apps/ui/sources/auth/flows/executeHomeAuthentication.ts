import { Platform } from 'react-native';

import type { AccountDirectoryAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import type { AuthCredentialLifecycleResult, AuthCredentialPersistenceOptions } from '@/auth/context/AuthContext';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { createHomeOAuthRequestContext, createTeamOAuthRequestContext } from '@/auth/providers/homeExternalAuthTarget';
import { getAuthProvider } from '@/auth/providers/registry';
import { describeHomeAuthenticationAction, describeOAuthProvider } from '@/components/account/auth/homeAuthenticationActionPresentation';
import type { ExternalAuthStartInput, TeamOAuthRequestContext, TeamOAuthStart } from '@/auth/providers/types';
import { isSafeExternalAuthUrl } from '@/auth/providers/externalAuthUrl';
import { type AccountHomeAuthenticationContinuation, type AuthCredentials, type PendingExternalAuth, TokenStorage } from '@/auth/storage/tokenStorage';
import { presentFirstKeyCredentialLifecycle } from '@/components/account/presentFirstKeyCredentialLifecycle';
import type { WelcomeAuthenticationMethod } from '@/components/onboarding/preAuth/composeWelcomeEntryModel';
import { encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';
import sodium from '@/encryption/libsodium.lib';
import { Modal } from '@/modal';
import { digest } from '@/platform/digest';
import { getRandomBytesAsync } from '@/platform/cryptoRandom';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import {
    resolveCurrentVerifiedServerFeaturesSnapshotForTarget,
    type VerifiedHomeServerFeaturesObservation,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { guardAccountEncryptionFirstKeyCredentialMutation } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { formatOperationFailedDebugMessage } from '@/utils/errors/formatOperationFailedDebugMessage';
import { HappyError } from '@/utils/errors/errors';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { resolveAppUrlScheme } from '@/utils/url/appScheme';
import { t } from '@/text';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';

import {
    isPersonalHomeAuthenticationTarget,
    resolveHomeAuthenticationTarget,
} from './resolveHomeAuthenticationTarget';
import { createAuthenticationFailure } from './authenticationFailure';
import { scheduleCreatedAccountPqEnrollment } from './scheduleCreatedAccountPqEnrollment';
import { authenticationErrorMessage } from './authenticationErrorMessage';
import { moveAccountCredentialJourneyToMain } from './accountCredentialJourney';
import { openExternalAuthenticationUrl, type OAuthBrowserHandoff } from './openExternalAuthenticationUrl';

type LoginWithCredentials = (
    credentials: AuthCredentials,
    options?: AuthCredentialPersistenceOptions,
) => Promise<AuthCredentialLifecycleResult>;

export type ExecuteHomeAuthenticationOptions = Readonly<{
    request: WelcomeAuthenticationMethod;
    loginWithCredentials: LoginWithCredentials;
    returnTo: string;
    transport?: AccountDirectoryAuthTransport;
    keyChallengeV2Available?: boolean;
    /** Verified /v1/features observation from Welcome; reused only for the same current Home. */
    verifiedServerFeatures?: VerifiedHomeServerFeaturesObservation;
    accountContinuation?: AccountHomeAuthenticationContinuation;
    signal?: AbortSignal;
    retryServerCheck?: () => void;
    /**
     * A page that shows the generated-key wait and its failure itself. `failed` resolves once the person tries again
     * (the same new key goes on from where it stopped) or leaves. Without it, failures open an alert.
     */
    progress?: Readonly<{
        /** The work began, after any question the person had to answer. */
        started: () => void;
        failed: (message: string | null) => Promise<boolean>;
    }>;
    onAuthenticated?: (authenticatedHome: Readonly<{
        homeServerIdentityId: string;
        credentials: AuthCredentials;
        teamId?: string | null;
    }>) => void | Promise<void>;
    onProvisioned?: () => void | Promise<void>;
    onExternalAuthStarted?: () => void | Promise<void>;
    onBrowserHandoff?: (handoff: OAuthBrowserHandoff & Readonly<{ providerName: string; badgeIconName?: string }>) => void;
    /** Explicit Team entry context for a Team-bound OAuth action. */
    teamAdmission?: Readonly<{
        teamId: string;
        invitationToken?: string;
        origin?: 'home' | 'team';
        /** Another Account authenticates afresh; the saved Account is never linked instead. */
        accountSelection?: 'current' | 'another';
    }>;
}>;

async function promptRetryGeneratedKeyModeResolution(signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    let retry = false;
    const alert = Modal.alertAsync(t('common.error'), t('errors.operationFailed'), [
        { text: t('common.retry'), onPress: () => { retry = true; } },
        { text: t('common.cancel'), style: 'cancel' },
    ]);
    if (!signal) {
        await alert;
        return retry;
    }
    let removeAbortListener = () => {};
    const aborted = new Promise<void>((resolve) => {
        const onAbort = () => resolve();
        signal.addEventListener('abort', onAbort, { once: true });
        removeAbortListener = () => signal.removeEventListener('abort', onAbort);
    });
    await Promise.race([alert, aborted]);
    removeAbortListener();
    return retry && !signal.aborted;
}

/**
 * The authenticated Team-admission start.
 *
 * The provisioning start below mints a fresh 32-byte seed whose public key
 * BECOMES an Account (`Account.publicKey`), so a device that already holds this
 * Home's credential would be handed a second Account or refused
 * `provider-already-linked`. An Account that already exists proves itself with
 * the one thing every credential shape carries — its bearer token — so the Team
 * identity is linked to it through the authenticated connect finalizer, which
 * runs the same Team admission the provisioning finalizer does.
 */
async function startTeamAdmissionConnect(input: Readonly<{
    providerId: string;
    /** The Home-projected presentation of this provider choice. */
    presentation: WelcomeAuthenticationMethod['method']['presentation'];
    credentials: AuthCredentials;
    teamAdmission: NonNullable<ExecuteHomeAuthenticationOptions['teamAdmission']>;
    callbackTarget: Readonly<{ serverId: string; serverUrl: string }>;
    /** The exact Home whose saved credential starts this connect. */
    credentialTarget: Readonly<{ serverId: string; serverUrl: string }>;
    returnTo: string;
    transport?: AccountDirectoryAuthTransport;
    signal?: AbortSignal;
    onExternalAuthStarted?: () => void | Promise<void>;
}>): Promise<void> {
    try {
        const provider = getAuthProvider(input.providerId, input.presentation);
        if (!provider) throw new Error('Home OAuth provider is unavailable');
        const requestContext = createTeamOAuthRequestContext(
            input.callbackTarget,
            input.teamAdmission.teamId,
            input.transport,
            input.signal,
            input.teamAdmission.invitationToken,
            input.teamAdmission.origin,
        );
        if (!requestContext) throw new Error('Team OAuth target is unavailable');
        // The connect continuation owns its own return custody, exactly as the
        // Account Security link journey does; no keypair or proof is minted. It
        // is bound to the exact Home whose credential starts it, so the browser
        // return finalizes there even while another Home stays focused (TA-R14).
        if (!await TokenStorage.setPendingExternalConnect({
            provider: input.providerId,
            ...(input.presentation ? { presentation: input.presentation } : {}),
            returnTo: input.returnTo,
            serverUrl: input.credentialTarget.serverUrl,
            serverId: input.credentialTarget.serverId,
        })) {
            throw new Error('Failed to persist pending external connection');
        }
        const start = await provider.getConnectUrl(input.credentials, requestContext);
        if (input.signal?.aborted) throw new Error('Home authentication cancelled');
        if (!isSafeExternalAuthUrl(start.url)) throw new Error('Invalid Home OAuth URL');
        await openExternalAuthenticationUrl(start.url);
        if (input.signal?.aborted) return;
        await input.onExternalAuthStarted?.();
    } catch {
        await TokenStorage.clearPendingExternalConnect().catch(() => false);
        if (!input.signal?.aborted) {
            await Modal.alert(t('common.error'), t('errors.operationFailed'));
        }
    }
}

function transportFields(transport: AccountDirectoryAuthTransport | undefined) {
    return {
        ...(transport?.runtimeOrigin ? { runtimeOrigin: transport.runtimeOrigin } : {}),
        ...(transport?.homeCarrier ? { homeCarrier: transport.homeCarrier } : {}),
    };
}

function parseNativeMtlsStart(value: unknown): Readonly<{ startUrl: string; admissionReference: string }> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (typeof record.startUrl !== 'string' || !record.startUrl.trim()) return null;
    if (typeof record.admissionReference !== 'string' || !record.admissionReference.trim()) return null;
    return { startUrl: record.startUrl, admissionReference: record.admissionReference };
}

function resolveNativeMtlsStartUrl(raw: string, exactServerUrl: string): string | null {
    try {
        const base = new URL(`${exactServerUrl.replace(/\/+$/, '')}/`);
        const value = raw.trim();
        const resolved = /^[a-z][a-z\d+.-]*:/i.test(value)
            ? new URL(value)
            : new URL(value.replace(/^\/+/, ''), base);
        if (resolved.origin !== base.origin || !resolved.pathname.startsWith(base.pathname)) return null;
        const url = resolved.toString();
        return isSafeExternalAuthUrl(url) ? url : null;
    } catch {
        return null;
    }
}

/**
 * Why the generic helper did nothing. Dispatch here is exhaustive by execution
 * kind: a destination this helper does not own is delegated to its named
 * controller or fails closed, and can never reach the mTLS/OAuth tail by
 * fallthrough (L02-R28).
 */
export type CertificateAuthenticationFailure =
    | Readonly<{ kind: 'certificate_failed'; reason: 'certificate_required' | 'certificate_rejected' }>
    | Readonly<{ kind: 'certificate_failed'; reason: 'request_failed'; message?: string }>;

export type HomeAuthenticationExecutionOutcome =
    | CertificateAuthenticationFailure
    | Readonly<{ kind: 'handled' }>
    | Readonly<{
        kind: 'no_effect';
        reason:
            | 'not_home_purpose'
            | 'delegated_key_entry'
            | 'delegated_email_password'
            | 'unsupported_execution';
    }>;

export async function executeHomeAuthentication(
    options: ExecuteHomeAuthenticationOptions,
): Promise<HomeAuthenticationExecutionOutcome> {
    const request = options.request;
    if (request.authority.purpose !== 'home') return { kind: 'no_effect', reason: 'not_home_purpose' };
    const executionKind: string = request.execution.kind;
    // Recovery-key entry and every native email/password action own their own
    // controller. Naming them explicitly keeps the tail below reachable only by
    // the three executions this helper actually implements.
    if (executionKind === 'key_entry') return { kind: 'no_effect', reason: 'delegated_key_entry' };
    if (executionKind === 'email_password') return { kind: 'no_effect', reason: 'delegated_email_password' };
    if (executionKind !== 'generated_key' && executionKind !== 'oauth' && executionKind !== 'mtls') {
        return { kind: 'no_effect', reason: 'unsupported_execution' };
    }
    const target = resolveHomeAuthenticationTarget(request.authority.target);
    if (target && !options.accountContinuation && !options.teamAdmission?.invitationToken
        && await moveAccountCredentialJourneyToMain({ kind: 'home', profileRef: target.serverId, returnTo: options.returnTo })) {
        await options.onExternalAuthStarted?.();
        return { kind: 'handled' };
    }
    return await runExecutableHomeAuthentication(options) ?? { kind: 'handled' };
}

async function runExecutableHomeAuthentication(options: ExecuteHomeAuthenticationOptions): Promise<CertificateAuthenticationFailure | void> {
    const request = options.request;
    if (request.authority.purpose !== 'home') return;
    const resolvedTarget = resolveHomeAuthenticationTarget(request.authority.target);
    if (!resolvedTarget || options.signal?.aborted) return;
    const isPersonalHome = isPersonalHomeAuthenticationTarget(request.authority.target);
    if (options.accountContinuation?.homeServerIdentityId !== undefined
        && options.accountContinuation.homeServerIdentityId !== resolvedTarget.serverIdentityId) return;
    const persistenceTarget = { serverUrl: resolvedTarget.canonicalServerUrl, serverId: resolvedTarget.serverId };
    const authenticated = async (credentials: AuthCredentials, teamId?: string) => {
        if (options.signal?.aborted) return;
        await options.onAuthenticated?.({
            homeServerIdentityId: resolvedTarget.serverIdentityId,
            credentials,
            ...(teamId ? { teamId } : {}),
        });
    };

    if (request.execution.kind === 'generated_key') {
        const { progress } = options;
        let secret: Uint8Array | undefined;
        let credentials: Awaited<ReturnType<typeof authGetTokenAtEndpoint>> | undefined;
        let mode: 'plain' | 'e2ee' | undefined;
        let signedIn = false;
        try {
            const hostedTermsRequired = isHappierCloudServerUrl(resolvedTarget.canonicalServerUrl);
            if (hostedTermsRequired && !await requestHostedTermsAcceptance(options.signal)) return;
            progress?.started();
            for (;;) {
                try {
                    let mayStart = false;
                    await presentFirstKeyCredentialLifecycle({
                        run: async () => {
                            const guarded = await guardAccountEncryptionFirstKeyCredentialMutation(persistenceTarget);
                            return guarded.kind === 'allowed' ? { kind: 'completed' } : guarded;
                        },
                        onCompleted: () => { mayStart = true; },
                    });
                    if (!mayStart) return;
                    secret ??= await getRandomBytesAsync(32);
                    const verifiedServerFeaturesSnapshot = resolveCurrentVerifiedServerFeaturesSnapshotForTarget({
                        verified: options.verifiedServerFeatures,
                        endpointUrl: resolvedTarget.endpointUrl,
                        ...transportFields(options.transport),
                        serverId: resolvedTarget.serverId,
                        serverIdentityId: resolvedTarget.serverIdentityId,
                    });
                    credentials ??= await authGetTokenAtEndpoint({
                        ...resolvedTarget,
                        ...transportFields(options.transport),
                        signal: options.signal,
                        secret,
                        ...(hostedTermsRequired ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}),
                        requireKeyChallengeV2: options.keyChallengeV2Available === true,
                        ...(verifiedServerFeaturesSnapshot ? { verifiedServerFeaturesSnapshot } : {}),
                        ...(options.teamAdmission?.invitationToken
                            ? { admission: { kind: 'team_invitation' as const, token: options.teamAdmission.invitationToken } }
                            : {}),
                    });
                    const created = credentials;
                    const requestAtTarget = createServerFetchAtEndpoint({
                        endpointUrl: resolvedTarget.endpointUrl,
                        serverId: resolvedTarget.serverId,
                        ...transportFields(options.transport),
                        credentials: created,
                        signal: options.signal,
                    });
                    while (mode === undefined) {
                        try {
                            ({ mode } = await fetchAccountEncryptionMode(created, {
                                request: (path, init) => requestAtTarget(path, init, { includeAuth: false, retry: 'none' }),
                            }));
                        } catch (error) {
                            if (progress) throw error;
                            if (options.signal?.aborted || !await promptRetryGeneratedKeyModeResolution(options.signal)) return;
                        }
                    }
                    const accountMode = mode;
                    // The Home registered this key's signing and content bindings for the new
                    // Account. A Plain Account keeps it as historical custody: it never becomes
                    // active on a Plain path, and it is the only material that can later prove
                    // those bindings when this device converts the Account to E2EE.
                    const generatedSecret = encodeBase64(secret, 'base64url');
                    const committedCredentials: AuthCredentials = accountMode === 'plain'
                        ? { token: created.token, secret: generatedSecret, custody: 'historical' }
                        : { token: created.token, secret: generatedSecret };
                    if (options.signal?.aborted) return;
                    await presentFirstKeyCredentialLifecycle({
                        // A generated key is how this device signs in from now on.
                        run: () => options.loginWithCredentials(committedCredentials, { target: persistenceTarget, signInMethodId: request.method.id }),
                        onCompleted: async () => {
                            signedIn = true;
                            if (accountMode === 'e2ee') {
                                scheduleCreatedAccountPqEnrollment({ ...resolvedTarget, ...transportFields(options.transport) }, committedCredentials.token);
                            }
                            await options.onProvisioned?.();
                            await authenticated(committedCredentials, options.teamAdmission?.teamId);
                        },
                    });
                    return;
                } catch (error) {
                    if (options.signal?.aborted) return;
                    const signupDisabled = error instanceof HappyError && error.code === 'signup-disabled';
                    if (signupDisabled) options.retryServerCheck?.();
                    const typed = authenticationErrorMessage(error, resolvedTarget.canonicalServerUrl, { isPersonalHome });
                    // Once signed in there is nothing left to try again: what follows reports like any other failure.
                    if (progress && !signedIn) {
                        if (await progress.failed(typed) && !options.signal?.aborted) continue;
                        return;
                    }
                    const message = typed ?? (signupDisabled
                        ? t('errors.signupDisabled')
                        : process.env.EXPO_PUBLIC_DEBUG
                            ? formatOperationFailedDebugMessage(t('errors.operationFailed'), error)
                            : t('errors.operationFailed'));
                    await Modal.alert(t('common.error'), message);
                    return;
                }
            }
        } finally {
            secret?.fill(0);
        }
    }

    const callbackTarget = {
        serverId: resolvedTarget.serverIdentityId,
        serverUrl: resolvedTarget.endpointUrl.replace(/\/+$/, ''),
    };
    if (request.execution.kind === 'oauth') {
        const providerId = request.execution.providerId;
        if (options.teamAdmission && options.teamAdmission.accountSelection !== 'another') {
            const existing = await TokenStorage.getCredentialsForServerUrl(
                persistenceTarget.serverUrl,
                { serverId: persistenceTarget.serverId },
            ).catch(() => null);
            if (options.signal?.aborted) return;
            if (existing) {
                await startTeamAdmissionConnect({
                    providerId,
                    presentation: request.method.presentation,
                    credentials: existing,
                    teamAdmission: options.teamAdmission,
                    callbackTarget,
                    credentialTarget: persistenceTarget,
                    returnTo: options.returnTo,
                    ...(options.transport ? { transport: options.transport } : {}),
                    ...(options.signal ? { signal: options.signal } : {}),
                    ...(options.onExternalAuthStarted
                        ? { onExternalAuthStarted: options.onExternalAuthStarted }
                        : {}),
                });
                return;
            }
        }
        try {
            let mayStart = false;
            await presentFirstKeyCredentialLifecycle({
                run: async () => {
                    const guard = await guardAccountEncryptionFirstKeyCredentialMutation(persistenceTarget);
                    return guard.kind === 'allowed' ? { kind: 'completed' } : guard;
                },
                onCompleted: () => { mayStart = true; },
            });
            if (!mayStart) return;
            if (options.signal?.aborted) return;
            const proof = encodeBase64(await getRandomBytesAsync(32), 'base64url');
            const proofHash = encodeHex(await digest('SHA-256', new TextEncoder().encode(proof))).toLowerCase();
            let secret: string | undefined;
            let publicKey: string | undefined;
            if (request.execution.mode === 'keyed') {
                const secretBytes = await getRandomBytesAsync(32);
                secret = encodeBase64(secretBytes, 'base64url');
                publicKey = encodeBase64(sodium.crypto_sign_seed_keypair(secretBytes).publicKey);
            }
            // A dynamic provider is built from the Home's projected presentation
            // (teams-lane-03/01 §10.2), never re-derived from its id.
            const provider = getAuthProvider(providerId, request.method.presentation);
            // The return route rebuilds the provider on a fresh load; custody carries
            // the same projected presentation so it never re-derives one from the id.
            const startPresentation = request.method.presentation
                ? { presentation: request.method.presentation }
                : {};
            if (options.signal?.aborted) return;
            if (!provider) throw new Error('Home OAuth provider is unavailable');
            const startInput = request.execution.mode === 'keyed'
                ? { mode: 'keyed' as const, proofHash, publicKey: publicKey! }
                : { mode: 'keyless' as const, proofHash };
            let url: string;
            let pending: PendingExternalAuth;
            if (options.teamAdmission) {
                const requestContext = createTeamOAuthRequestContext(
                    callbackTarget,
                    options.teamAdmission.teamId,
                    options.transport,
                    options.signal,
                    options.teamAdmission.invitationToken,
                    options.teamAdmission.origin,
                );
                if (!requestContext) throw new Error('Team OAuth target is unavailable');
                const startTeamOAuth: (
                    input: ExternalAuthStartInput,
                    context: TeamOAuthRequestContext,
                ) => Promise<TeamOAuthStart> = provider.getExternalAuthUrl;
                const start = await startTeamOAuth(startInput, requestContext);
                url = start.url;
                pending = {
                    provider: providerId,
                    ...startPresentation,
                    proof,
                    ...(start.desktopAttemptId ? { desktopAttemptId: start.desktopAttemptId } : {}),
                    ...(secret ? { secret } : {}),
                    ...callbackTarget,
                    teamContinuation: {
                        v: 1 as const,
                        purpose: 'team_admission' as const,
                        admissionReference: start.admissionReference,
                        teamId: options.teamAdmission.teamId,
                        homeServerIdentityId: resolvedTarget.serverIdentityId,
                        destination: { kind: 'team_sign_in' as const, teamId: options.teamAdmission.teamId },
                    },
                };
            } else {
                const requestContext = createHomeOAuthRequestContext(
                    callbackTarget,
                    options.transport,
                    options.signal,
                );
                if (!requestContext) throw new Error('Home OAuth target is unavailable');
                const start = await provider.getExternalAuthUrl(startInput, { ...requestContext, signIn: true });
                url = start.url;
                pending = {
                    provider: providerId,
                    ...startPresentation,
                    proof,
                    ...(start.desktopAttemptId ? { desktopAttemptId: start.desktopAttemptId } : {}),
                    ...(secret ? { secret } : {}),
                    returnTo: options.accountContinuation?.returnTo ?? options.returnTo,
                    ...callbackTarget,
                    ...(options.accountContinuation ? { accountContinuation: options.accountContinuation } : {}),
                };
            }
            if (!await TokenStorage.setPendingExternalAuth(pending, callbackTarget)) {
                throw new Error('Failed to persist pending external authentication');
            }
            if (options.signal?.aborted) throw new Error('Home authentication cancelled');
            if (!isSafeExternalAuthUrl(url)) throw new Error('Invalid Home OAuth URL');
            const handoff = await openExternalAuthenticationUrl(url, pending.desktopAttemptId);
            if (options.signal?.aborted) return;
            if (handoff === 'system_browser') {
                options.onBrowserHandoff?.({
                    ...describeOAuthProvider(providerId, request.method.presentation),
                    cancel: async () => {
                        await TokenStorage.clearPendingExternalAuth({ ...callbackTarget, removeExact: pending }).catch(() => false);
                    },
                });
            }
            await options.onExternalAuthStarted?.();
        } catch {
            await TokenStorage.clearPendingExternalAuth(callbackTarget).catch(() => false);
            if (!options.signal?.aborted) {
                await Modal.alert(t('common.error'), t('errors.operationFailed'));
            }
        }
        return;
    }

    try {
        const desktopHomeCertificate = !options.teamAdmission && desktopHostKind() === 'tauri';
        if (Platform.OS !== 'web' || desktopHomeCertificate) {
            const callbackUrl = new URL(`${resolveAppUrlScheme()}:///mtls`);
            try {
                if (options.signal?.aborted) throw new Error('Home authentication cancelled');
                if (!options.teamAdmission) {
                    const desktopAttemptId = desktopHomeCertificate
                        ? encodeHex(await getRandomBytesAsync(16))
                        : undefined;
                    if (desktopAttemptId) callbackUrl.searchParams.set('desktopAttemptId', desktopAttemptId);
                    const pending = {
                        provider: 'mtls',
                        ...callbackTarget,
                        ...(desktopAttemptId ? { desktopAttemptId } : {}),
                        returnTo: options.accountContinuation?.returnTo ?? options.returnTo,
                        ...(options.accountContinuation ? { accountContinuation: options.accountContinuation } : {}),
                    };
                    if (!await TokenStorage.setPendingExternalAuth(pending, callbackTarget)) {
                        throw new Error('Failed to persist pending mTLS authentication');
                    }
                    const legacyStartUrl = resolveNativeMtlsStartUrl(
                        `/v1/auth/mtls/start?returnTo=${encodeURIComponent(callbackUrl.href)}`,
                        callbackTarget.serverUrl,
                    );
                    if (!legacyStartUrl) throw new Error('Invalid mTLS start URL');
                    if (options.signal?.aborted) throw new Error('Home authentication cancelled');
                    const handoff = await openExternalAuthenticationUrl(legacyStartUrl, desktopAttemptId);
                    if (options.signal?.aborted) return;
                    if (desktopHomeCertificate && handoff === 'system_browser') {
                        const presentation = describeHomeAuthenticationAction({ execution: { kind: 'mtls' }, providerName: '' });
                        options.onBrowserHandoff?.({
                            providerName: request.method.presentation?.displayName ?? presentation.title,
                            badgeIconName: presentation.iconName,
                            cancel: async () => {
                                await TokenStorage.clearPendingExternalAuth({ ...callbackTarget, removeExact: pending }).catch(() => false);
                            },
                        });
                    }
                    await options.onExternalAuthStarted?.();
                    return;
                }
                const requestAtTarget = createServerFetchAtEndpoint({
                    endpointUrl: callbackTarget.serverUrl,
                    serverId: callbackTarget.serverId,
                    ...transportFields(options.transport),
                    signal: options.signal,
                });
                const response = await requestAtTarget('/v1/auth/mtls/start', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        returnTo: callbackUrl.href,
                        teamId: options.teamAdmission.teamId,
                        ...(options.teamAdmission.invitationToken
                            ? { admission: { kind: 'team_invitation' as const, token: options.teamAdmission.invitationToken } }
                            : {}),
                    }),
                }, { includeAuth: false, retry: 'none' });
                const payload = await response.json().catch(() => null);
                if (!response.ok) throw createAuthenticationFailure(response.status, payload);
                const start = parseNativeMtlsStart(payload);
                const startUrl = start ? resolveNativeMtlsStartUrl(start.startUrl, callbackTarget.serverUrl) : null;
                if (!start || !startUrl) throw new Error('Invalid mTLS start response');
                const pending = {
                    provider: 'mtls',
                    ...callbackTarget,
                    teamContinuation: {
                        v: 1 as const,
                        purpose: 'team_admission' as const,
                        admissionReference: start.admissionReference,
                        teamId: options.teamAdmission.teamId,
                        homeServerIdentityId: resolvedTarget.serverIdentityId,
                        destination: { kind: 'team_sign_in' as const, teamId: options.teamAdmission.teamId },
                    },
                };
                if (!await TokenStorage.setPendingExternalAuth(pending, callbackTarget)) {
                    throw new Error('Failed to persist pending mTLS authentication');
                }
                if (options.signal?.aborted) throw new Error('Home authentication cancelled');
                await openExternalAuthenticationUrl(startUrl);
                if (options.signal?.aborted) return;
                await options.onExternalAuthStarted?.();
            } catch (error) {
                await TokenStorage.clearPendingExternalAuth(callbackTarget).catch(() => false);
                throw error;
            }
            return;
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        try {
            const requestAtTarget = createServerFetchAtEndpoint({
                endpointUrl: callbackTarget.serverUrl,
                serverId: callbackTarget.serverId,
                ...transportFields(options.transport),
                signal: options.signal,
            });
            const response = await requestAtTarget('/v1/auth/mtls', {
                method: 'POST',
                signal: controller.signal,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(options.teamAdmission?.invitationToken
                    ? { admission: { kind: 'team_invitation', token: options.teamAdmission.invitationToken } }
                    : {}),
            }, { includeAuth: false });
            const payload = await response.json().catch(() => null);
            if (options.signal?.aborted) return;
            if (response.status === 401 && payload?.error === 'mtls-required') {
                return { kind: 'certificate_failed', reason: 'certificate_required' };
            }
            if (response.status === 403 && payload?.error === 'not-eligible') {
                return { kind: 'certificate_failed', reason: 'certificate_rejected' };
            }
            if (!response.ok) throw createAuthenticationFailure(response.status, payload);
            if (!payload || typeof payload.token !== 'string') throw new Error('Invalid mTLS response');
            if (options.signal?.aborted) return;
            const credentials = { token: String(payload.token) };
            await presentFirstKeyCredentialLifecycle({
                run: () => options.loginWithCredentials(credentials, { target: persistenceTarget, signInMethodId: request.method.id }),
                onCompleted: () => authenticated(credentials, options.teamAdmission?.teamId),
            });
        } finally {
            clearTimeout(timer);
        }
    } catch (error) {
        if (options.signal?.aborted) return;
        const message = authenticationErrorMessage(error, resolvedTarget.canonicalServerUrl, { isPersonalHome });
        return { kind: 'certificate_failed', reason: 'request_failed', ...(message ? { message } : {}) };
    }
}
