import { Platform } from 'react-native';
import { presentHomeCertificateChoice } from '@/components/homes/add/HomeAddressDecisionQuestion';
import { log } from '@/log';
import type { HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import type { HomeTargetInput } from '@happier-dev/cli-common/homeTarget';
import { finalizeMtlsKeyedEnrollment } from '@/auth/flows/finalizeMtlsKeyedEnrollment';
import { readReportedHomeAddress } from '@/auth/flows/challenge';
import { readContactedHomeAddress } from '@/auth/flows/homeAddressTrust';
import { completeHomeCredentialAuthentication, discloseProvisionedRecoveryKey } from '@/components/account/auth/completeHomeCredentialAuthentication';
import { homeTransportFields } from '@/sync/runtime/homeCarrier';
import { withApprovedHomeCertificateDispatch } from '@/sync/runtime/homeCarrierPolicy';
import { readHomeClientCertificateFailure, type HomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';
import {
    cancelHomeClientCertificateAttempt,
    commitVerifiedHomeClientCertificate,
    isManagedHomeClientCertificateLocked,
    readHomeClientCertificateBinding,
    resolveHomeClientCertificateControlNative,
} from '@/sync/runtime/homeClientCertificates/runtime';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';

import { acquireAccountServiceAuthTransport, type AccountDirectoryAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import type { AuthCredentialLifecycleResult, AuthCredentialPersistenceOptions } from '@/auth/context/AuthContext';
import { authGetTokenAtEndpoint } from '@/auth/flows/getToken';
import { signInWithUnansweredKey } from '@/auth/flows/signInWithUnansweredKey';
import { closeHomeAuthenticationTransport } from '@/auth/flows/withHomeAuthenticationTransport';
import { createHomeOAuthRequestContext, createTeamOAuthRequestContext, withHomeOAuthTransport } from '@/auth/providers/homeExternalAuthTarget';
import { getAuthProvider } from '@/auth/providers/registry';
import { describeSignInError } from '@/components/account/auth/accountServiceFailurePresentation';
import { describeHomeAuthenticationAction, describeOAuthProvider } from '@/components/account/auth/homeAuthenticationActionPresentation';
import type { ExternalAuthStartInput, TeamOAuthRequestContext, TeamOAuthStart } from '@/auth/providers/types';
import { isSafeExternalAuthUrl } from '@/auth/providers/externalAuthUrl';
import { type AccountHomeAuthenticationContinuation, type AuthCredentials, type PendingExternalAuth, TokenStorage } from '@/auth/storage/tokenStorage';
import { readTeamSignInContinuationOrigin } from '@/components/teams/entry/teamSignInPath';
import { reviewSavedAccountKeyBeforeCreation } from '@/components/account/confirmAccountKeyDiscard';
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
    probeServerFeaturesAtUrl,
    resolveCurrentVerifiedServerFeaturesSnapshotForTarget,
    verifyHomeEndpointIdentity,
    type VerifiedHomeServerFeaturesObservation,
} from '@/sync/api/capabilities/serverFeaturesClient';
import { buildHomeConnectionDescriptorForProfile, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { guardAccountEncryptionFirstKeyCredentialMutation } from '@/sync/ops/account/accountEncryptionFirstKeyExternalAuth';
import { toServerUrlDisplay } from '@/sync/domains/server/url/serverUrlDisplay';
import { createServerFetchAtEndpoint } from '@/sync/http/client';
import { HappyError } from '@/utils/errors/errors';
import { desktopHostKind } from '@/utils/platform/desktopHost';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { t } from '@/text';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';

import {
    isPersonalHomeAuthenticationTarget,
    resolveHomeAuthenticationTarget,
    resolveHomeKeyChallengeExpectedAudience,
} from './resolveHomeAuthenticationTarget';
import { createAuthenticationFailure } from './authenticationFailure';
import { authenticationErrorMessage } from './authenticationErrorMessage';
import { confirmCertificateGateway, chooseHomeCertificateAccountCreation, confirmCertificateAccountCreation, prepareCertificateBrowserProof, readCertificateAccountCreationChallenge, resolveHomeCertificateSignInSources } from './homeCertificateSignIn';
import { moveAccountCredentialJourneyToMain } from './accountCredentialJourney';
import { openExternalAuthenticationUrl, type OAuthBrowserHandoff } from './openExternalAuthenticationUrl';
import { resolveMtlsBrowserStartUrl } from './resolveMtlsBrowserStartUrl';
import { completeMtlsTeamConnect } from './completeMtlsTeamConnect';

type LoginWithCredentials = (
    credentials: AuthCredentials,
    options?: AuthCredentialPersistenceOptions,
) => Promise<AuthCredentialLifecycleResult>;

export type ExecuteHomeAuthenticationOptions = Readonly<{
    request: WelcomeAuthenticationMethod;
    loginWithCredentials: LoginWithCredentials;
    returnTo: string;
    automatic?: true;
    /** A chosen method entered from a surface that has not presented its certificate sources. */
    offerCertificateSourceChoice?: true;
    chooseAnotherCertificate?: true;
    confirmCertificateGateway?: true;
    transport?: AccountDirectoryAuthTransport;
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

async function promptRetryGeneratedKeyModeResolution(error: unknown, homeUrl: string, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) return false;
    let retry = false;
    const problem = describeSignInError(error, homeUrl);
    const alert = Modal.alertAsync(problem.title, problem.body, [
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
    home: NonNullable<ReturnType<typeof resolveHomeAuthenticationTarget>>;
    callbackTarget: Readonly<{ serverId: string; serverUrl: string }>;
    /** The exact Home whose saved credential starts this connect. */
    credentialTarget: Readonly<{ serverId: string; serverUrl: string }>;
    returnTo: string;
    transport?: AccountDirectoryAuthTransport;
    signal?: AbortSignal;
    onExternalAuthStarted?: () => void | Promise<void>;
}>): Promise<SignInFailure | void> {
    try {
        const provider = getAuthProvider(input.providerId, input.presentation);
        if (!provider) throw new Error('Home OAuth provider is unavailable');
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
        const start = await withHomeOAuthTransport({
            serverIdentityId: input.home.serverIdentityId,
            canonicalServerUrl: input.home.canonicalServerUrl,
            fallbackAddress: input.home.endpointUrl,
        }, input, async (transport) => {
            const requestContext = createTeamOAuthRequestContext(
                input.callbackTarget,
                input.teamAdmission.teamId,
                transport,
                input.signal,
                input.teamAdmission.invitationToken,
                input.teamAdmission.origin,
            );
            if (!requestContext) throw new Error('Team OAuth target is unavailable');
            return await provider.getConnectUrl(input.credentials, requestContext);
        });
        if (input.signal?.aborted) throw new Error('Home authentication cancelled');
        if (!isSafeExternalAuthUrl(start.url)) throw new Error('Invalid Home OAuth URL');
        await openExternalAuthenticationUrl(start.url);
        if (input.signal?.aborted) return;
        await input.onExternalAuthStarted?.();
    } catch (error) {
        await TokenStorage.clearPendingExternalConnect().catch(() => false);
        if (!input.signal?.aborted) return { kind: 'sign_in_failed', ...describeSignInError(error, input.home.canonicalServerUrl) };
    }
}

/** A saved Home's return is stored under its own address; its requests still go to the one the person kept. */
function homeOAuthCallbackTarget(
    target: HomeTargetInput,
    resolvedTarget: NonNullable<ReturnType<typeof resolveHomeAuthenticationTarget>>,
): Readonly<{ serverId: string; serverUrl: string }> {
    return {
        serverId: resolvedTarget.serverIdentityId,
        serverUrl: (target.kind === 'saved_profile' ? resolvedTarget.addressAnchorUrl : resolvedTarget.endpointUrl).replace(/\/+$/, ''),
    };
}

/**
 * The signed-in Account proves one of its Team's own sign-ins and comes back to `returnTo`. It only ever adds that
 * proof to the Account this device already holds for the Home; without one it reports the failure.
 */
export async function proveCurrentAccountTeamSignIn(input: Readonly<{
    target: HomeTargetInput;
    teamId: string;
    providerId: string;
    presentation: WelcomeAuthenticationMethod['method']['presentation'];
    returnTo: string;
}>): Promise<SignInFailure | void> {
    const resolvedTarget = resolveHomeAuthenticationTarget(input.target);
    const credentialTarget = resolvedTarget
        ? { serverUrl: resolvedTarget.canonicalServerUrl, serverId: resolvedTarget.serverId }
        : null;
    const credentials = credentialTarget
        ? await TokenStorage.getCredentialsForServerUrl(credentialTarget.serverUrl, { serverId: credentialTarget.serverId }).catch(() => null)
        : null;
    if (!resolvedTarget || !credentialTarget || !credentials) {
        return { kind: 'sign_in_failed', ...describeSignInError(new Error('This Home has no signed-in Account')) };
    }
    return await startTeamAdmissionConnect({
        providerId: input.providerId,
        presentation: input.presentation,
        credentials,
        teamAdmission: { teamId: input.teamId },
        home: resolvedTarget,
        callbackTarget: homeOAuthCallbackTarget(input.target, resolvedTarget),
        credentialTarget,
        returnTo: input.returnTo,
    });
}

function parseMtlsBrowserStart(value: unknown): Readonly<{ startUrl: string; admissionReference?: string }> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    if (typeof record.startUrl !== 'string' || !record.startUrl.trim()) return null;
    const admissionReference = typeof record.admissionReference === 'string' && record.admissionReference.trim()
        ? record.admissionReference : undefined;
    return { startUrl: record.startUrl, admissionReference };
}

/**
 * Why the generic helper did nothing. Dispatch here is exhaustive by execution
 * kind: a destination this helper does not own is delegated to its named
 * controller or fails closed, and can never reach the mTLS/OAuth tail by
 * fallthrough (L02-R28).
 */
export type CertificateAuthenticationFailure =
    | Readonly<{ kind: 'certificate_failed'; reason: 'certificate_required' | 'method_off' | 'destination_unavailable' | 'restore_required' | 'consent_required' }>
    | Readonly<{ kind: 'certificate_failed'; reason: 'no_https_address'; gatewayUrl?: string }>
    | Readonly<{ kind: 'certificate_failed'; reason: 'account_not_eligible'; canChooseAnotherCertificate?: true }>
    | Readonly<{ kind: 'certificate_failed'; reason: 'transport_failed'; code: HomeClientCertificateFailureCode }>
    | Readonly<{ kind: 'certificate_failed'; reason: 'request_failed'; message?: string }>;

/** A sign-in that stopped before it signed anyone in: what did not happen, and what to do. */
export type SignInFailure = Readonly<{ kind: 'sign_in_failed'; title: string; body?: string }>;

/** Everything the sign-in's problem step can show. */
export type AuthenticationProblem = CertificateAuthenticationFailure | SignInFailure;

function readCertificateAccountRefusal(status: number, payload: unknown): CertificateAuthenticationFailure | null {
    if (typeof payload !== 'object' || payload === null || !('error' in payload)) return null;
    if (status === 401 && payload.error === 'mtls-required') {
        return { kind: 'certificate_failed', reason: 'certificate_required' };
    }
    // The Home answers its certificate route as absent while the method is off.
    if (status === 404 && payload.error === 'Not found') {
        return { kind: 'certificate_failed', reason: 'method_off' };
    }
    if (status === 403 && payload.error === 'not-eligible') {
        return { kind: 'certificate_failed', reason: 'account_not_eligible' };
    }
    if (status === 409 && payload.error === 'restore-required') {
        return { kind: 'certificate_failed', reason: 'restore_required' };
    }
    return null;
}

export type HomeAuthenticationExecutionOutcome =
    | AuthenticationProblem
    | Readonly<{ kind: 'certificate_source_choice'; label: string }>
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
    if (target && !(options.automatic && executionKind === 'mtls') && !options.accountContinuation && !options.teamAdmission?.invitationToken
        && await moveAccountCredentialJourneyToMain({ kind: 'home', profileRef: target.serverId, returnTo: options.returnTo })) {
        await options.onExternalAuthStarted?.();
        return { kind: 'handled' };
    }
    let acquired: Awaited<ReturnType<typeof acquireAccountServiceAuthTransport>> | undefined;
    // Each attempt admits the Home's certificate again, so a retry never reuses a retired endpoint.
    const acquireHomeTransport: AcquireHomeTransport = async (home) => {
        await acquired?.close();
        acquired = undefined;
        acquired = await acquireAccountServiceAuthTransport({
            serverIdentityId: home.serverIdentityId,
            canonicalServerUrl: home.canonicalServerUrl,
            endpoint: home.endpointUrl,
            certificateScope: 'home',
            signal: options.signal,
        }, options.transport);
        return acquired.transport;
    };
    try {
        const observed = target && executionKind === 'mtls' && isUndescribedHomeForCertificate(options, target)
            ? await readHomeForCertificate(options, target, acquireHomeTransport) : undefined;
        return await runExecutableHomeAuthentication({ ...options, ...observed }, acquireHomeTransport) ?? { kind: 'handled' };
    } finally {
        if (acquired) await closeHomeAuthenticationTransport(acquired.close);
    }
}

type AcquireHomeTransport = (
    home: NonNullable<ReturnType<typeof resolveHomeAuthenticationTarget>>,
) => Promise<AccountDirectoryAuthTransport>;

/**
 * A Home nobody signed in to here has no saved description, so only the Home itself can say where it takes
 * certificates. A page that already read the Home hands that in; an automatic start never asks about another address.
 */
function isUndescribedHomeForCertificate(
    options: ExecuteHomeAuthenticationOptions,
    home: NonNullable<ReturnType<typeof resolveHomeAuthenticationTarget>>,
): boolean {
    if (options.verifiedServerFeatures || options.automatic || !options.confirmCertificateGateway) return false;
    const profile = getServerProfileById(home.serverId);
    return profile !== null && buildHomeConnectionDescriptorForProfile(profile) === null;
}

/** Without an answer the saved address stays the only one known. */
async function readHomeForCertificate(
    options: ExecuteHomeAuthenticationOptions,
    home: NonNullable<ReturnType<typeof resolveHomeAuthenticationTarget>>,
    acquireHomeTransport: AcquireHomeTransport,
): Promise<Pick<ExecuteHomeAuthenticationOptions, 'transport' | 'verifiedServerFeatures'> | undefined> {
    const transport = await acquireHomeTransport(home).catch(() => null);
    if (!transport || options.signal?.aborted) return undefined;
    const verifiedServerFeatures = await readHomeFeaturesForCertificate(home, transport, options.signal);
    return verifiedServerFeatures && { transport, verifiedServerFeatures };
}

/** What the Home says now, for a start that may need a newer certificate address than the saved one. */
export async function readHomeFeaturesForCertificate(
    home: Readonly<{ endpointUrl: string; serverId: string }>,
    transport: AccountDirectoryAuthTransport,
    signal?: AbortSignal,
): Promise<VerifiedHomeServerFeaturesObservation | undefined> {
    const address = { endpointUrl: home.endpointUrl, serverId: home.serverId };
    const snapshot = await probeServerFeaturesAtUrl({
        ...address, ...homeTransportFields(transport), force: true, signal,
    }).catch(() => null);
    return snapshot?.status === 'ready' ? {
        ...address,
        snapshot,
        runtimeOrigin: transport.runtimeOrigin ?? undefined,
        homeCarrierEndpointId: transport.homeCarrier?.endpointId,
        source: 'endpoint_probe',
    } : undefined;
}

async function runExecutableHomeAuthentication(
    options: ExecuteHomeAuthenticationOptions,
    acquireHomeTransport: AcquireHomeTransport,
): Promise<
    AuthenticationProblem | Extract<HomeAuthenticationExecutionOutcome, { kind: 'certificate_source_choice' }> | void
> {
    const request = options.request;
    if (request.authority.purpose !== 'home') return;
    const homeTarget = request.authority.target;
    const resolveTarget = () => resolveHomeAuthenticationTarget(homeTarget, request.execution.kind === 'mtls' ? options : undefined);
    const resolvedTarget = resolveTarget();
    if (!resolvedTarget || options.signal?.aborted) return;
    const isPersonalHome = isPersonalHomeAuthenticationTarget(request.authority.target);
    if (options.accountContinuation?.homeServerIdentityId !== undefined
        && options.accountContinuation.homeServerIdentityId !== resolvedTarget.serverIdentityId) return;
    const persistenceTarget = { serverUrl: resolvedTarget.canonicalServerUrl, serverId: resolvedTarget.serverId };
    const authenticated = async (credentials: AuthCredentials, teamId?: string | null) => {
        if (options.signal?.aborted) return;
        await options.onAuthenticated?.({
            homeServerIdentityId: resolvedTarget.serverIdentityId,
            credentials,
            ...(teamId !== undefined ? { teamId } : {}),
        });
    };

    if (request.execution.kind === 'generated_key') {
        const { progress } = options;
        let secret: Uint8Array | undefined;
        let credentials: Awaited<ReturnType<typeof authGetTokenAtEndpoint>> | undefined;
        let mode: 'plain' | 'e2ee' | undefined;
        let reviewedCredentials: AuthCredentials | null | undefined;
        let signedIn = false;
        // The Home got this key but its answer was lost: the Account may exist, and an invitation may be used up.
        let unanswered = false;
        let admittedTeamId: string | null | undefined = options.teamAdmission?.teamId;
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
                    const transport = await acquireHomeTransport(resolvedTarget);
                    if (reviewedCredentials === undefined) {
                        const review = await reviewSavedAccountKeyBeforeCreation(persistenceTarget, () => !options.signal?.aborted);
                        if (!review) return;
                        reviewedCredentials = review.reviewedCredentials;
                    }
                    if (options.signal?.aborted) return;
                    const verifiedServerFeaturesSnapshot = resolveCurrentVerifiedServerFeaturesSnapshotForTarget({
                        verified: options.verifiedServerFeatures,
                        endpointUrl: resolvedTarget.endpointUrl,
                        ...homeTransportFields(transport),
                        serverId: resolvedTarget.serverId,
                        serverIdentityId: resolvedTarget.serverIdentityId,
                    });
                    const endpoint = { ...resolvedTarget, ...homeTransportFields(transport) };
                    const signInWithSentKey = async (sentSecret: Uint8Array) => {
                        const token = await signInWithUnansweredKey(endpoint, sentSecret);
                        unanswered = false;
                        if (token === null) return undefined;
                        // The lost answer said whether the Team's seat waits for approval; the Team's own page asks again.
                        admittedTeamId = undefined;
                        return { token };
                    };
                    if (unanswered) credentials = await signInWithSentKey(secret);
                    if (!credentials) {
                        let sent = false;
                        try {
                            credentials = await authGetTokenAtEndpoint({
                                ...endpoint,
                                signal: options.signal,
                                secret,
                                ...(hostedTermsRequired ? { termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } : {}),
                                ...(verifiedServerFeaturesSnapshot ? { verifiedServerFeaturesSnapshot } : {}),
                                ...(options.teamAdmission?.invitationToken
                                    ? { admission: { kind: 'team_invitation' as const, token: options.teamAdmission.invitationToken } }
                                    : {}),
                                onProofSent: () => { sent = true; },
                                onAdmittedTeam: (teamId) => { admittedTeamId = teamId; },
                            });
                        } catch (error) {
                            // Only a refusal is an answer: a cut body or a gateway's error says nothing about the Account.
                            // A proof works once: refused as used, it can mean the browser sent this request twice and the
                            // first one made the Account. A person who left doesn't want one.
                            const refused = error instanceof HappyError && error.kind === 'auth' && error.code !== 'invalid-signature';
                            if (!sent || options.signal?.aborted || refused) throw error;
                            unanswered = true;
                            credentials = await signInWithSentKey(secret);
                            if (!credentials) throw error;
                        }
                    }
                    const created = credentials;
                    const requestAtTarget = createServerFetchAtEndpoint({
                        endpointUrl: resolvedTarget.endpointUrl,
                        serverId: resolvedTarget.serverId,
                        ...homeTransportFields(transport),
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
                            if (options.signal?.aborted || !await promptRetryGeneratedKeyModeResolution(error, resolvedTarget.canonicalServerUrl, options.signal)) return;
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
                        run: () => options.loginWithCredentials(committedCredentials, {
                            target: persistenceTarget,
                            signInMethodId: request.method.id,
                            reviewedCredentials,
                        }),
                        onCompleted: async () => {
                            signedIn = true;
                            await options.onProvisioned?.();
                            await authenticated(committedCredentials, admittedTeamId);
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
                    const problem = typed ? { title: t('welcome.homeSignInRefusedTitle'), body: typed } : describeSignInError(error, signedIn ? undefined : resolvedTarget.canonicalServerUrl);
                    if (!signedIn) return { kind: 'sign_in_failed', ...problem };
                    await Modal.alert(problem.title, problem.body);
                    return;
                }
            }
        } finally {
            // The Account exists, or may exist, and this device kept nothing of it.
            if (secret && (credentials || unanswered) && !signedIn) await discloseProvisionedRecoveryKey(secret, persistenceTarget, true);
            secret?.fill(0);
        }
    }

    const callbackTarget = {
        serverId: resolvedTarget.serverIdentityId,
        serverUrl: resolvedTarget.endpointUrl.replace(/\/+$/, ''),
    };
    if (request.execution.kind === 'oauth') {
        const callbackTarget = homeOAuthCallbackTarget(request.authority.target, resolvedTarget);
        const providerId = request.execution.providerId;
        if (options.teamAdmission && options.teamAdmission.accountSelection !== 'another') {
            const existing = await TokenStorage.getCredentialsForServerUrl(
                persistenceTarget.serverUrl,
                { serverId: persistenceTarget.serverId },
            ).catch(() => null);
            if (options.signal?.aborted) return;
            if (existing) {
                return await startTeamAdmissionConnect({
                    providerId,
                    presentation: request.method.presentation,
                    credentials: existing,
                    teamAdmission: options.teamAdmission,
                    home: resolvedTarget,
                    callbackTarget,
                    credentialTarget: persistenceTarget,
                    returnTo: options.returnTo,
                    ...(options.transport ? { transport: options.transport } : {}),
                    ...(options.signal ? { signal: options.signal } : {}),
                    ...(options.onExternalAuthStarted
                        ? { onExternalAuthStarted: options.onExternalAuthStarted }
                        : {}),
                });
            }
        }
        let persistedPending: PendingExternalAuth | undefined;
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
            const transport = await acquireHomeTransport(resolvedTarget);
            if (options.teamAdmission) {
                const requestContext = createTeamOAuthRequestContext(
                    callbackTarget,
                    options.teamAdmission.teamId,
                    transport,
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
                    ...(secret ? { secret, intent: 'signup' as const } : {}),
                    ...callbackTarget,
                    teamContinuation: {
                        v: 1 as const,
                        purpose: 'team_admission' as const,
                        admissionReference: start.admissionReference,
                        teamId: options.teamAdmission.teamId,
                        homeServerIdentityId: resolvedTarget.serverIdentityId,
                        destination: { kind: 'team_sign_in' as const, teamId: options.teamAdmission.teamId },
                        ...readTeamSignInContinuationOrigin(options.teamAdmission.teamId, options.returnTo),
                    },
                };
            } else {
                const requestContext = createHomeOAuthRequestContext(
                    callbackTarget,
                    transport,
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
            options.signal?.throwIfAborted();
            if (!await TokenStorage.setPendingExternalAuth(pending, callbackTarget)) {
                throw new Error('Failed to persist pending external authentication');
            }
            persistedPending = pending;
            options.signal?.throwIfAborted();
            if (!isSafeExternalAuthUrl(url)) throw new Error('Invalid Home OAuth URL');
            const handoff = await openExternalAuthenticationUrl(url, pending.desktopAttemptId);
            options.signal?.throwIfAborted();
            if (handoff === 'system_browser') {
                options.onBrowserHandoff?.({
                    ...describeOAuthProvider(providerId, request.method.presentation),
                    cancel: async () => {
                        await TokenStorage.clearPendingExternalAuth({ ...callbackTarget, removeExact: pending }).catch(() => false);
                    },
                });
            }
            await options.onExternalAuthStarted?.();
        } catch (error) {
            if (persistedPending) {
                await TokenStorage.clearPendingExternalAuth({ ...callbackTarget, removeExact: persistedPending }).catch(() => false);
            }
            if (!options.signal?.aborted) return { kind: 'sign_in_failed', ...describeSignInError(error, resolvedTarget.canonicalServerUrl) };
        }
        return;
    }

    if (request.execution.kind !== 'mtls') return;
    const connect = request.action.id === 'connect';
    const teamConnect = connect && options.teamAdmission?.accountSelection !== 'another'
        && !options.teamAdmission?.invitationToken ? options.teamAdmission : undefined;
    if (connect && !teamConnect) return;
    const plannedTarget = resolvedTarget.certificateTarget;
    let trial: Readonly<{ address: string; attempt: HomeCertificateAttempt }> | undefined;
    try {
        const existing = teamConnect ? await TokenStorage.getCredentialsForServerUrl(
            persistenceTarget.serverUrl, { serverId: persistenceTarget.serverId },
        ) : null;
        if (options.signal?.aborted) return;
        if (teamConnect && !existing) return { kind: 'certificate_failed', reason: 'restore_required' };
        if (plannedTarget.status === 'unavailable') return { kind: 'certificate_failed', reason: 'no_https_address' };
        const { applicationUrl } = plannedTarget;
        const needsGatewayConfirmation = plannedTarget.status === 'confirmation_required';
        if (needsGatewayConfirmation && (options.automatic || !options.confirmCertificateGateway)) {
            return { kind: 'certificate_failed', reason: 'no_https_address', gatewayUrl: applicationUrl };
        }
        const certificateTarget = { status: 'ready' as const, applicationUrl };
        const targetIsCurrent = () => {
            const current = resolveTarget();
            const currentTarget = current?.certificateTarget;
            return current?.serverId === resolvedTarget.serverId
                && current.serverIdentityId === resolvedTarget.serverIdentityId
                && current.endpointUrl === resolvedTarget.endpointUrl
                && currentTarget?.status === plannedTarget.status
                && currentTarget.applicationUrl === applicationUrl;
        };
        const desktopHomeCertificate = desktopHostKind() === 'tauri';
        const isWebBrowser = Platform.OS === 'web' && !desktopHomeCertificate;
        const webOrigin = isWebBrowser ? globalThis.location?.origin : undefined;
        if (isWebBrowser && !webOrigin) return { kind: 'certificate_failed', reason: 'destination_unavailable' };
        const crossOriginBrowser = isWebBrowser && webOrigin !== new URL(certificateTarget.applicationUrl).origin;
        const certificateOrigin = resolveHomeClientCertificateOrigin(certificateTarget.applicationUrl);
        const nativeCertificatePlatform = Platform.OS !== 'web' || desktopHomeCertificate;
        const nativeBinding = nativeCertificatePlatform && certificateOrigin
            ? await readHomeClientCertificateBinding(certificateOrigin)
            : null;
        if (options.signal?.aborted) return;
        const managedLock = nativeCertificatePlatform && certificateOrigin !== null && isManagedHomeClientCertificateLocked(certificateOrigin);
        const { device, browser } = resolveHomeCertificateSignInSources(nativeBinding, managedLock);
        const certificateSource = 'certificateSource' in request ? request.certificateSource : undefined;
        const requestedBrowser = certificateSource === 'browser';
        if (requestedBrowser && !browser) {
            return { kind: 'certificate_failed', reason: 'transport_failed', code: 'client_certificate_locked' };
        }
        if (!device && (!browser || certificateSource === 'device'
            || (desktopHomeCertificate && nativeBinding?.status === 'failed'))) {
            const code = nativeBinding?.status === 'failed' ? nativeBinding.code
                : nativeBinding?.status === 'expired' ? 'client_certificate_expired' : 'client_certificate_unavailable';
            return { kind: 'certificate_failed', reason: 'transport_failed', code };
        }
        if (device && browser && options.offerCertificateSourceChoice && !options.automatic && certificateSource === undefined) {
            return { kind: 'certificate_source_choice', label: device.label };
        }
        const needsBrowserHandoff = requestedBrowser || crossOriginBrowser || (nativeCertificatePlatform && !device);
        const canChooseAnotherCertificate = request.action.id === 'login' && !options.teamAdmission
            && device !== null && !managedLock && !device.locked && !needsBrowserHandoff
            && resolveHomeClientCertificateControlNative() !== null;
        if (options.chooseAnotherCertificate && !canChooseAnotherCertificate) {
            return { kind: 'certificate_failed', reason: 'transport_failed', code: managedLock || device?.locked
                ? 'client_certificate_locked' : 'client_certificate_unavailable' };
        }
        if (options.automatic && needsBrowserHandoff) {
            return { kind: 'certificate_failed', reason: 'consent_required' };
        }
        const chooserShowsExactAddress = options.chooseAnotherCertificate && toServerUrlDisplay(applicationUrl) === applicationUrl;
        if (needsGatewayConfirmation && !chooserShowsExactAddress) {
            const approved = await confirmCertificateGateway(applicationUrl, options.signal);
            if (!approved || options.signal?.aborted) return;
            if (!targetIsCurrent()) return { kind: 'certificate_failed', reason: 'destination_unavailable' };
        }
        const readAdmittedTeam = (payload: { teamId?: unknown }) => {
            if (!options.teamAdmission) return undefined;
            if (payload.teamId === null) return null;
            if (payload.teamId !== options.teamAdmission.teamId) throw new Error('Certificate response Team does not match the selected Team');
            return options.teamAdmission.teamId;
        };
        if (teamConnect && existing && !needsBrowserHandoff) {
            const proof = encodeBase64(await getRandomBytesAsync(32), 'base64url');
            const proofHash = encodeHex(await digest('SHA-256', new TextEncoder().encode(proof))).toLowerCase();
            if (options.signal?.aborted) return;
            if (!targetIsCurrent()) return { kind: 'certificate_failed', reason: 'destination_unavailable' };
            const purpose = 'account_identity_connect';
            const post = (body: object): RequestInit => ({
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
                signal: options.signal, redirect: 'error',
            });
            const preview = await withApprovedHomeCertificateDispatch({
                target: certificateTarget,
                canonicalAuthUrl: resolvedTarget.canonicalServerUrl,
                expectedHome: {
                    serverIdentityId: resolvedTarget.serverIdentityId,
                    verification: { kind: 'authenticated', token: existing.token },
                },
                credentials: existing,
                signal: options.signal,
            }, send => send('/v1/auth/mtls', post({ purpose, proofHash, teamId: teamConnect.teamId }),
                async response => ({ response, payload: await response.json().catch(() => null) })));
            const result = await completeMtlsTeamConnect({
                preview, credentials: existing, target: persistenceTarget, teamId: teamConnect.teamId,
                isCurrent: targetIsCurrent, signal: options.signal,
                claim: async code => {
                    const transport = await acquireHomeTransport(resolvedTarget);
                    return await createServerFetchAtEndpoint({
                        endpointUrl: resolvedTarget.canonicalServerUrl,
                        serverId: callbackTarget.serverId,
                        ...homeTransportFields(transport),
                        credentials: existing,
                        isCurrent: targetIsCurrent,
                    })('/v1/auth/mtls/claim', post({ purpose, code, proof }), { retry: 'none', recoveryRead: false });
                },
            });
            if (result.kind === 'stale' || result.kind === 'declined') return;
            if (result.kind === 'invalid') throw new Error('Invalid certificate connection response');
            if (result.kind === 'refused') throw createAuthenticationFailure(result.response.status, result.payload);
            await presentFirstKeyCredentialLifecycle({
                run: () => options.loginWithCredentials(result.credentials, { target: persistenceTarget, expectedCredentials: existing }),
                onCompleted: () => authenticated(result.credentials, result.teamId),
            });
            return;
        }
        const saveCertificate = async () => {
            if (!trial || options.signal?.aborted) return;
            try {
                const failure = await commitVerifiedHomeClientCertificate(trial.address, trial.attempt);
                if (!failure) {
                    trial = undefined;
                    return;
                }
                log.log(`[homeAuthentication] Could not save the certificate used for sign-in: ${failure.code}`);
            } catch {
                log.log('[homeAuthentication] Could not save the certificate used for sign-in');
            }
            publishPresentationNotice({
                key: 'home-sign-in-certificate-save',
                severity: 'warning',
                message: `${t('settingsAccount.certificateOnThisDevice')}. ${t('common.saveError')}`,
            });
        };
        const complete = async (credentials: AuthCredentials, teamId: string | null | undefined) => {
            const save = saveCertificate();
            try {
                await authenticated(credentials, teamId);
            } finally {
                await save;
            }
        };
        const keyedEnrollment = request.action.id === 'provision' && request.action.mode === 'keyed';
        const enrollEncrypted = async (): Promise<AuthenticationProblem | void> => {
            const expectedAudience = resolveHomeKeyChallengeExpectedAudience(homeTarget);
            if (!expectedAudience) {
                return { kind: 'certificate_failed', reason: 'destination_unavailable' };
            }
            const proof = encodeBase64(await getRandomBytesAsync(32), 'base64url');
            const proofHash = encodeHex(await digest('SHA-256', new TextEncoder().encode(proof))).toLowerCase();
            options.signal?.throwIfAborted();
            const { started, pending } = await withApprovedHomeCertificateDispatch({
                target: certificateTarget,
                canonicalAuthUrl: resolvedTarget.canonicalServerUrl,
                expectedHome: { serverIdentityId: resolvedTarget.serverIdentityId, verification: { kind: 'enrollment' } },
                credentials: null,
                certificateAttempt: trial?.attempt,
                signal: options.signal,
            }, requestCertificate => requestCertificate('/v1/auth/mtls', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    purpose: 'mtls_account_enrollment', proofHash,
                    ...(options.teamAdmission ? { teamId: options.teamAdmission.teamId } : {}),
                    ...(options.teamAdmission?.invitationToken ? { admission: { kind: 'team_invitation', token: options.teamAdmission.invitationToken } } : {}),
                }),
            }, async response => ({
                started: { ok: response.ok, status: response.status },
                pending: await response.json().catch(() => null),
            })));
            if (options.signal?.aborted) return;
            if (!targetIsCurrent()) return { kind: 'certificate_failed', reason: 'destination_unavailable' };
            const startRefusal = readCertificateAccountRefusal(started.status, pending);
            if (startRefusal) return startRefusal;
            if (!started.ok) throw createAuthenticationFailure(started.status, pending);
            if (pending?.success === true && typeof pending.token === 'string') {
                const credentials = { token: pending.token };
                const teamId = readAdmittedTeam(pending);
                await presentFirstKeyCredentialLifecycle({
                    run: () => options.loginWithCredentials(credentials, { target: persistenceTarget, signInMethodId: request.method.id }),
                    onCompleted: () => complete(credentials, teamId),
                });
                return;
            }
            if (pending?.success !== true || typeof pending.pending !== 'string' || !pending.pending) throw new Error('Invalid certificate enrollment response');

            const ordinaryTransport = homeTransportFields(await acquireHomeTransport(resolvedTarget));
            const requestOrdinaryHome = createServerFetchAtEndpoint({
                endpointUrl: callbackTarget.serverUrl,
                serverId: callbackTarget.serverId,
                ...ordinaryTransport,
                isCurrent: targetIsCurrent,
            });
            const post = (path: string, body: object, signal?: AbortSignal) => requestOrdinaryHome(path, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
                signal, redirect: 'error',
            }, { includeAuth: false, retry: 'none' });
            const completion = await finalizeMtlsKeyedEnrollment({
                claim: { code: pending.pending, proof },
                home: { canonicalServerUrl: resolvedTarget.canonicalServerUrl, audience: expectedAudience },
                target: persistenceTarget,
                endpoint: { ...resolvedTarget, ...ordinaryTransport },
                contactedAddress: readContactedHomeAddress(requestOrdinaryHome, ordinaryTransport.homeCarrier),
                readReportedAddress: () => readReportedHomeAddress((path, init, requestOptions) => requestOrdinaryHome(
                    path, { ...init, signal: options.signal, redirect: 'error' }, requestOptions,
                )),
                current: targetIsCurrent,
                confirmTeamInvitation: options.teamAdmission?.invitationToken !== undefined,
                post,
                signal: options.signal,
            });
            if (!completion) return;
            const { answer, recoverySecret: secret, reviewedCredentials } = completion;
            try {
                let teamId: string | null | undefined;
                if ('response' in answer) {
                    const { response: finalized, json: result } = answer;
                    const finalizationRefusal = readCertificateAccountRefusal(finalized.status, result);
                    if (finalizationRefusal) return finalizationRefusal;
                    if (!finalized.ok) throw createAuthenticationFailure(finalized.status, result);
                    if (result?.success !== true || typeof result.token !== 'string') throw new Error('Invalid certificate enrollment completion');
                    teamId = readAdmittedTeam(result);
                }
                const token: string = 'token' in answer ? answer.token : answer.json.token;
                const credentials = { token, secret: encodeBase64(secret, 'base64url') };
                await completeHomeCredentialAuthentication({
                    outcome: { credentials, recoverySecret: secret, reviewedCredentials },
                    signInMethodId: request.method.id,
                    target: persistenceTarget,
                    loginWithCredentials: options.loginWithCredentials,
                    signal: options.signal,
                    onCompleted: async () => {
                        if (options.signal?.aborted || !targetIsCurrent()) return;
                        await options.onProvisioned?.();
                        await complete(credentials, teamId);
                    },
                });
            } finally {
                secret.fill(0);
            }
        };
        if (keyedEnrollment && !needsBrowserHandoff) return await enrollEncrypted();
        if (needsBrowserHandoff) {
            let gatewayUnreadable = false;
            if (needsGatewayConfirmation
                || (resolvedTarget.certificateTargetFromObservation && applicationUrl !== resolvedTarget.endpointUrl)) {
                const identity = await verifyHomeEndpointIdentity({
                    canonicalServerUrl: resolvedTarget.canonicalServerUrl,
                    runtimeOrigin: applicationUrl,
                    serverIdentityId: resolvedTarget.serverIdentityId,
                    redirect: 'error',
                    signal: options.signal,
                });
                // The verified Home declares this gateway and the person approved its exact address, but only
                // their browser can read it. The Home there compares itself before it starts the sign-in.
                gatewayUnreadable = needsGatewayConfirmation
                    && identity.kind === 'unavailable' && identity.observation.status === 'error'
                    && (identity.observation.reason === 'network'
                        || (identity.observation.reason === 'response_status' && identity.observation.httpStatus === 400));
                if (!targetIsCurrent() || (identity.kind !== 'verified' && !gatewayUnreadable)) {
                    return { kind: 'certificate_failed', reason: 'destination_unavailable' };
                }
            }
            const resolveGatewayStartUrl = (path: string) => {
                const startUrl = resolveMtlsBrowserStartUrl(path, certificateTarget.applicationUrl);
                if (!startUrl || !gatewayUnreadable) return startUrl;
                const url = new URL(startUrl);
                url.searchParams.set('expectedHomeServerIdentityId', resolvedTarget.serverIdentityId);
                return url.toString();
            };
            // A saved Home's return is stored under its own address; its requests still go to the one the person kept.
            const pendingTarget = {
                serverId: callbackTarget.serverId,
                serverUrl: request.authority.target.kind === 'saved_profile'
                    ? resolvedTarget.addressAnchorUrl.replace(/\/+$/, '')
                    : callbackTarget.serverUrl,
            };
            let mtlsPending: PendingExternalAuth | null = null;
            try {
                if (options.signal?.aborted) return;
                const { callbackUrl, proof, proofHash, desktopAttemptId } = await prepareCertificateBrowserProof(webOrigin, desktopHomeCertificate);
                if (options.signal?.aborted) return;
                const openBrowserHandoff = async (pending: PendingExternalAuth, startUrl: string) => {
                    if ((teamConnect || gatewayUnreadable) && !targetIsCurrent()) {
                        throw new Error('Home authentication target changed');
                    }
                    if (!await TokenStorage.setPendingExternalAuth(pending, pendingTarget)) {
                        throw new Error('Failed to persist pending mTLS authentication');
                    }
                    mtlsPending = pending;
                    if (options.signal?.aborted) throw new Error('Home authentication cancelled');
                    const handoff = await openExternalAuthenticationUrl(startUrl, desktopAttemptId);
                    options.signal?.throwIfAborted();
                    if (handoff === 'system_browser') {
                        const presentation = describeHomeAuthenticationAction({ execution: { kind: 'mtls' }, providerName: '' });
                        options.onBrowserHandoff?.({
                            providerName: request.method.presentation?.displayName ?? presentation.title,
                            badgeIconName: presentation.iconName,
                            cancel: async () => {
                                await TokenStorage.clearPendingExternalAuth({ ...pendingTarget, removeExact: pending }).catch(() => false);
                            },
                        });
                    }
                    await options.onExternalAuthStarted?.();
                };
                if (!options.teamAdmission) {
                    const pending = {
                        provider: 'mtls',
                        proof,
                        ...(keyedEnrollment ? { intent: 'signup' as const } : {}),
                        ...pendingTarget,
                        ...(desktopAttemptId ? { desktopAttemptId } : {}),
                        returnTo: options.accountContinuation?.returnTo ?? options.returnTo,
                        ...(options.accountContinuation ? { accountContinuation: options.accountContinuation } : {}),
                    };
                    const startQuery = new URLSearchParams({ returnTo: callbackUrl.href, proofHash });
                    if (keyedEnrollment) startQuery.set('purpose', 'mtls_account_enrollment');
                    const startUrl = resolveGatewayStartUrl(`/v1/auth/mtls/start?${startQuery}`);
                    if (!startUrl) throw new Error('Invalid mTLS start URL');
                    await openBrowserHandoff(pending, startUrl);
                    return;
                }
                const teamAdmission = options.teamAdmission;
                const acquiredHome = teamConnect ? undefined : await acquireAccountServiceAuthTransport({
                    serverIdentityId: resolvedTarget.serverIdentityId,
                    canonicalServerUrl: resolvedTarget.canonicalServerUrl,
                    certificateScope: 'home',
                    signal: options.signal,
                }, options.transport);
                const readPreparedHandoff = async () => {
                    try {
                        if (options.signal?.aborted) return null;
                        const transport = acquiredHome?.transport ?? await acquireHomeTransport(resolvedTarget);
                        const requestAtTarget = createServerFetchAtEndpoint({
                            // The Home's own address is how a kept HTTP address is compared before a saved sign-in goes there.
                            endpointUrl: teamConnect ? resolvedTarget.canonicalServerUrl : callbackTarget.serverUrl,
                            serverId: callbackTarget.serverId,
                            ...homeTransportFields(transport),
                            ...(teamConnect ? { credentials: existing, isCurrent: targetIsCurrent } : {}),
                            signal: options.signal,
                        });
                        return await requestAtTarget('/v1/auth/mtls/start', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            redirect: 'error',
                            body: JSON.stringify({
                                returnTo: callbackUrl.href,
                                proofHash,
                                ...(teamConnect ? { purpose: 'account_identity_connect' }
                                    : keyedEnrollment ? { purpose: 'mtls_account_enrollment' } : {}),
                                teamId: teamAdmission.teamId,
                                ...(!teamConnect && teamAdmission.invitationToken
                                    ? { admission: { kind: 'team_invitation' as const, token: teamAdmission.invitationToken } }
                                    : {}),
                            }),
                        }, { includeAuth: Boolean(teamConnect), retry: 'none', ...(teamConnect ? { recoveryRead: false } : {}) }, async (response) => ({
                            response,
                            payload: await response.json().catch(() => null),
                        }));
                    } finally {
                        if (acquiredHome) await closeHomeAuthenticationTransport(acquiredHome.close);
                    }
                };
                const preparedHandoff = await readPreparedHandoff();
                if (!preparedHandoff || options.signal?.aborted) return;
                const { response, payload } = preparedHandoff;
                if (!response.ok) throw createAuthenticationFailure(response.status, payload);
                const start = parseMtlsBrowserStart(payload);
                const startUrl = start ? resolveGatewayStartUrl(start.startUrl) : null;
                const teamProof = teamConnect ? { purpose: 'account_identity_connect' as const }
                    : start?.admissionReference ? { purpose: 'team_admission' as const, admissionReference: start.admissionReference } : null;
                if (!teamProof || !startUrl) throw new Error('Invalid mTLS start response');
                const pending: PendingExternalAuth = {
                    provider: 'mtls',
                    proof,
                    ...(keyedEnrollment ? { intent: 'signup' as const } : {}),
                    ...pendingTarget,
                    ...(desktopAttemptId ? { desktopAttemptId } : {}),
                    teamContinuation: {
                        v: 1 as const,
                        ...teamProof,
                        teamId: options.teamAdmission.teamId,
                        homeServerIdentityId: resolvedTarget.serverIdentityId,
                        destination: { kind: 'team_sign_in' as const, teamId: options.teamAdmission.teamId },
                        ...readTeamSignInContinuationOrigin(options.teamAdmission.teamId, options.returnTo),
                    },
                };
                await openBrowserHandoff(pending, startUrl);
            } catch (error) {
                if (mtlsPending) {
                    await TokenStorage.clearPendingExternalAuth({ ...pendingTarget, removeExact: mtlsPending }).catch(() => false);
                }
                throw error;
            }
            return;
        }
        if (options.chooseAnotherCertificate) {
            const address = certificateTarget.applicationUrl;
            const attempt = await presentHomeCertificateChoice({ address, signal: options.signal });
            if (!attempt) return;
            trial = { address, attempt };
            if (options.signal?.aborted) return;
            if (!targetIsCurrent()) return { kind: 'certificate_failed', reason: 'destination_unavailable' };
        }
        const signIn = (provisionPlain?: true) => withApprovedHomeCertificateDispatch({
            target: certificateTarget,
            canonicalAuthUrl: resolvedTarget.canonicalServerUrl,
            expectedHome: { serverIdentityId: resolvedTarget.serverIdentityId, verification: { kind: 'enrollment' } },
            credentials: null,
            certificateAttempt: trial?.attempt,
            signal: options.signal,
        }, requestCertificate => requestCertificate('/v1/auth/mtls', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                provisionPlain,
                ...(options.teamAdmission ? { teamId: options.teamAdmission.teamId } : {}),
                ...(options.teamAdmission?.invitationToken
                    ? { admission: { kind: 'team_invitation', token: options.teamAdmission.invitationToken } }
                    : {}),
            }),
        }, async response => ({ response, payload: await response.json().catch(() => null) })));
        let { response, payload } = await signIn();
        if (options.signal?.aborted) return;
        if (!targetIsCurrent()) return { kind: 'certificate_failed', reason: 'destination_unavailable' };
        let reviewedCredentials: AuthCredentials | null | undefined;
        const creationChallenge = readCertificateAccountCreationChallenge(response.status, payload);
        if (creationChallenge) {
            if (options.automatic) return { kind: 'certificate_failed', reason: 'consent_required' };
            const chosen = options.teamAdmission || creationChallenge.teamInvitation
                ? await confirmCertificateAccountCreation('plain', options.signal, creationChallenge) ? 'plain' : null
                : await chooseHomeCertificateAccountCreation({
                    endpointUrl: callbackTarget.serverUrl,
                    serverId: callbackTarget.serverId,
                    ...homeTransportFields(await acquireHomeTransport(resolvedTarget)),
                }, options.signal);
            if (!chosen || options.signal?.aborted) return;
            if (!targetIsCurrent()) return { kind: 'certificate_failed', reason: 'destination_unavailable' };
            if (chosen === 'unavailable') {
                return { kind: 'certificate_failed', reason: 'request_failed', message: t('connectedServices.errors.accountAuthenticationUnavailable') };
            }
            if (chosen === 'e2ee') return await enrollEncrypted();
            const review = await reviewSavedAccountKeyBeforeCreation(persistenceTarget,
                () => !options.signal?.aborted && targetIsCurrent());
            if (!review) return;
            reviewedCredentials = review.reviewedCredentials;
            ({ response, payload } = await signIn(true));
            if (options.signal?.aborted) return;
            if (!targetIsCurrent()) return { kind: 'certificate_failed', reason: 'destination_unavailable' };
        }
        const refusal = readCertificateAccountRefusal(response.status, payload);
        if (refusal) {
            return refusal.reason === 'account_not_eligible' && canChooseAnotherCertificate
                ? { ...refusal, canChooseAnotherCertificate: true } : refusal;
        }
        if (!response.ok) throw createAuthenticationFailure(response.status, payload);
        if (!payload || typeof payload.token !== 'string') throw new Error('Invalid mTLS response');
        if (options.signal?.aborted) return;
        const credentials = { token: String(payload.token) };
        const teamId = readAdmittedTeam(payload);
        await presentFirstKeyCredentialLifecycle({
            run: () => options.signal?.aborted
                ? Promise.resolve({ kind: 'kept' as const })
                : options.loginWithCredentials(credentials, {
                    target: persistenceTarget,
                    signInMethodId: request.method.id,
                    ...(reviewedCredentials !== undefined ? { reviewedCredentials } : {}),
                }),
            onCompleted: () => complete(credentials, teamId),
        });
    } catch (error) {
        if (options.signal?.aborted) return;
        const transportFailure = readHomeClientCertificateFailure(error);
        if (transportFailure) return { kind: 'certificate_failed', reason: 'transport_failed', code: transportFailure.code };
        const message = authenticationErrorMessage(error, resolvedTarget.canonicalServerUrl, { isPersonalHome });
        return { kind: 'certificate_failed', reason: 'request_failed', ...(message ? { message } : {}) };
    } finally {
        if (trial) {
            await cancelHomeClientCertificateAttempt(trial.address, trial.attempt).catch(() => {
                log.log('[homeAuthentication] Could not release an unused certificate choice');
            });
        }
    }
}
