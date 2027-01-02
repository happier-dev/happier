import * as React from 'react';
import { Platform } from 'react-native';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { TeamInvitationPostAuthContinuationV1Schema } from '@happier-dev/protocol/teams';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useAuth, type HomeCredentialTarget } from '@/auth/context/AuthContext';
import { chooseHomeCertificateAccountCreation, confirmCertificateAccountCreation, readCertificateAccountCreationChallenge } from '@/auth/flows/homeCertificateSignIn';
import { completeMtlsTeamConnect } from '@/auth/flows/completeMtlsTeamConnect';
import { executeHomeAuthentication, readHomeFeaturesForCertificate } from '@/auth/flows/executeHomeAuthentication';
import { finalizeMtlsKeyedEnrollment } from '@/auth/flows/finalizeMtlsKeyedEnrollment';
import { readReportedHomeAddress } from '@/auth/flows/challenge';
import { readContactedHomeAddress } from '@/auth/flows/homeAddressTrust';
import { completeMtlsIdentityBrowserReturn, MTLS_IDENTITY_BROWSER_RETURN_PARAM } from '@/auth/flows/mtlsBrowserHandoff';
import { resolveHomeAuthenticationTarget, resolveHomeKeyChallengeExpectedAudience } from '@/auth/flows/resolveHomeAuthenticationTarget';
import { reviewSavedAccountKeyBeforeCreation } from '@/components/account/confirmAccountKeyDiscard';
import { completeHomeCredentialAuthentication, discloseProvisionedRecoveryKey } from '@/components/account/auth/completeHomeCredentialAuthentication';
import { encodeBase64 } from '@/encryption/base64';
import { createAuthenticationFailure, isHomeIdentityMismatch } from '@/auth/flows/authenticationFailure';
import { authenticationErrorMessage } from '@/auth/flows/authenticationErrorMessage';
import { readHomeEnrollmentTransportFailure } from '@/auth/enrollment/homeEnrollmentTransport';
import { createServerFetchAtEndpoint, readHomeTransportFailure } from '@/sync/http/client';
import { readHomeClientCertificateFailure, type HomeClientCertificateFailureCode } from '@/sync/runtime/homeClientCertificates/types';
import { describeHomeCertificateFailure } from '@/components/homes/add/homeClientCertificatePresentation';
import { classifyEndpointResponse } from '@/sync/runtime/connectivity/classifyEndpointResponse';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { getSavedHomeConnectionAddress, getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeDisplayName, resolveHomeNameOrHost } from '@/components/settings/server/homeDisplayName';
import { describeAccountServiceFailure } from '@/components/account/auth/accountServiceFailurePresentation';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readTokenAccountId } from '@/utils/auth/parseToken';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { createAccountServiceReturn } from '@/auth/accountDirectory/accountDirectoryNavigation';
import { completeAccountDirectoryCertificateReturn } from '@/auth/accountDirectory/accountDirectoryCertificateSignIn';
import { chooseReturningCertificateAccountCreation, describeAccountServiceCertificateError, describeAccountServiceCertificateOutcomeFailure } from '@/components/account/auth/accountServiceAuthenticationActions';
import { acquireAccountServiceAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { ExactHomeDestinationNotice } from '@/components/account/auth/ExactHomeDestinationNotice';
import { useExactHomeDestination } from '@/components/account/auth/useExactHomeDestination';
import { ConnectFamilyFrame } from '@/components/connectFamily/ConnectFamilyFrame';
import {
    presentFirstKeyCredentialLifecycle,
} from '@/components/account/presentFirstKeyCredentialLifecycle';
import { completeTeamSignInBrowserReturn, teamSignInReturnPath } from '@/components/teams/entry/teamSignInPath';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { admitInternalRouteHref, admitOpaqueInternalReturnPath, withInternalRouteQueryParams } from '@/utils/path/routeUtils';

type CertificateProblem =
    | { kind: 'certificate-transport'; code: HomeClientCertificateFailureCode }
    | { kind: 'refused'; cause: ReturnType<typeof createAuthenticationFailure>; serverUrl: string }
    | { kind: 'unavailable'; code: NonNullable<ReturnType<typeof readHomeTransportFailure>> | 'iroh_transport_unavailable' | 'relays_missing' | 'client_certificate' | 'http_unavailable'; serverId?: string }
    | { kind: 'unverified-home'; code: 'no_approved_application_origin' | 'iroh_transport_failed_closed' | 'identity_mismatch'; serverId?: string }
    | { kind: 'invalid-link' | 'certificate-required' | 'e2ee-required' | 'terms_acceptance_required' | 'restore-required' | 'account-not-eligible' | 'method-off' | 'link-spent' | 'failed' };

type CertificateFailure = Readonly<CertificateProblem & { returnTo: string; restore?: () => void }>;

function readCertificateClaimFailure(response: Response, body: unknown, serverId: string, serverUrl: string): CertificateProblem {
    const code = body !== null && typeof body === 'object' && 'error' in body ? body.error : undefined;
    if (response.status === 401 && code === 'invalid-code') return { kind: 'link-spent' };
    if (response.status === 404 && code === 'Not found') return { kind: 'method-off' };
    if (response.status === 403 && (code === 'e2ee-required' || code === 'terms_acceptance_required')) return { kind: code };
    if (response.status === 409 && code === 'restore-required') return { kind: code };
    // The Home already recognized the certificate before it issued this claim.
    if (response.status === 403 && code === 'not-eligible') return { kind: 'account-not-eligible' };
    if (response.status === 503 || classifyEndpointResponse(response)?.status === 'retry_later') {
        return { kind: 'unavailable', code: 'http_unavailable', serverId };
    }
    const denial = createAuthenticationFailure(response.status, body);
    if (denial.code) return { kind: 'refused', cause: denial, serverUrl };
    return { kind: 'failed' };
}

/** The Home sent the browser back without a claim. The link is not proof of anything, so it only chooses the words. */
function readBrowserRefusal(error: string, serverId: string, serverUrl: string): CertificateProblem {
    if (error === 'mtls-required') return { kind: 'certificate-required' };
    if (error === 'not-eligible') return { kind: 'refused', cause: createAuthenticationFailure(403, { error }), serverUrl };
    if (error === 'method-off') return { kind: 'method-off' };
    if (error === 'invalid-code') return { kind: 'link-spent' };
    if (error === 'different-home') return { kind: 'unverified-home', code: 'identity_mismatch', serverId };
    return { kind: 'invalid-link' };
}

function signInNotFinished(): { title: string; subtitle: string } {
    const { title, body } = describeAccountServiceFailure({ source: 'oauth_callback', code: 'not_finished' });
    return { title, subtitle: body };
}

function certificateProblemCopy(problem: CertificateProblem): { title: string; subtitle: string } {
    const profile = 'serverId' in problem && problem.serverId ? getServerProfileById(problem.serverId) : null;
    const home = resolveHomeDisplayName(profile);
    switch (problem.kind) {
        case 'certificate-transport': {
            const copy = describeHomeCertificateFailure(problem.code);
            return copy ? { title: copy.title, subtitle: copy.body } : signInNotFinished();
        }
        case 'unavailable':
            return {
                title: home ? t('welcome.homeUnreachableTitle', { home }) : t('welcome.serverUnavailableTitle'),
                subtitle: t(problem.code === 'relays_missing' ? 'connect.browserHomeUnreachable' : 'connectedServices.errors.accountAuthenticationUnavailable'),
            };
        case 'unverified-home':
            if (problem.code === 'identity_mismatch') {
                return { title: t('errors.homeAddressMismatchTitle'), subtitle: t('errors.homeIdentityMismatch', { home: resolveHomeNameOrHost(profile) }) };
            }
            return {
                title: t('welcome.homeSignInRefusedTitle'),
                subtitle: t('errors.homeAddressNotConfirmed', { home: home ?? t('settingsAccount.thisHome') }),
            };
        case 'refused':
            return problem.cause.code === 'not-eligible'
                ? { title: t('homesJourneys.certificate.rejectedTitle'), subtitle: t('homesJourneys.certificate.rejectedBody') }
                : {
                    title: t('welcome.homeSignInRefusedTitle'),
                    subtitle: authenticationErrorMessage(problem.cause, problem.serverUrl) ?? t('errors.permissionDenied'),
                };
        case 'certificate-required':
            return { title: t('homesJourneys.certificate.requiredTitle'), subtitle: t('welcome.certificateRequiredBody') };
        case 'invalid-link':
            return { title: t('terminal.invalidConnectionLink'), subtitle: t('connectedServices.errors.accountAuthenticationRestartRequired') };
        case 'link-spent':
            return { title: t('welcome.certificateLinkSpentTitle'), subtitle: t('connectedServices.errors.accountAuthenticationRestartRequired') };
        case 'e2ee-required':
            return { title: t('settingsAccount.requireE2eeNeedsEncryptionTitle'), subtitle: t('settingsAccount.encryptionRequiredByHome') };
        case 'terms_acceptance_required':
            return { title: t('settings.termsOfService'), subtitle: t('settingsAccount.nativePassword.cloudTermsRequired') };
        case 'restore-required':
            return { title: t('welcome.certificateUnlockTitle'), subtitle: t('welcome.certificateUnlockBody') };
        case 'account-not-eligible':
            return { title: t('welcome.signInWithCertificate'), subtitle: t('welcome.certificateAccountNotEligibleBody') };
        case 'method-off':
            return { title: t('welcome.certificateOffTitle'), subtitle: t('welcome.certificateOffBody') };
        case 'failed':
            return signInNotFinished();
    }
}

export default function MtlsCallbackScreen() {
    const params = useLocalSearchParams();
    if (params[MTLS_IDENTITY_BROWSER_RETURN_PARAM] !== undefined) return <MtlsIdentityBrowserReturn />;
    if (params.credentialKind !== undefined || params.accountServiceEndpoint !== undefined || params.accountServiceIdentity !== undefined) {
        return <AccountServiceCertificateCallback params={params} />;
    }
    return <MtlsSignInCallback params={params} />;
}

function AccountServiceCertificateCallback({ params }: Readonly<{ params: ReturnType<typeof useLocalSearchParams> }>) {
    const { credentialKind, accountServiceEndpoint, accountServiceIdentity, state, desktopAttemptId, code, error } = params;
    const [problem, setProblem] = React.useState<{
        title: string;
        subtitle: string;
        retry?: { retryFinalize: () => void; cancel: () => void; loading?: boolean };
    } | null>(null);
    React.useEffect(() => {
        const controller = new AbortController();
        const signal = controller.signal;
        let resumeRetry: (() => void) | undefined;
        const cancel = () => {
            controller.abort();
            resumeRetry?.();
        };
        const waitForRetry = () => new Promise<void>(resolve => {
            resumeRetry = resolve;
            const { title, body: subtitle } = describeAccountServiceFailure({ source: 'oauth_callback', code: 'service_unavailable' });
            const retryFinalize = () => {
                if (signal.aborted || resumeRetry !== resolve) return;
                resumeRetry = undefined;
                setProblem({ title, subtitle, retry: { retryFinalize, cancel, loading: true } });
                resolve();
            };
            setProblem({ title, subtitle, retry: { retryFinalize, cancel } });
        });
        void completeAccountDirectoryCertificateReturn({
            credentialKind, accountServiceEndpoint, accountServiceIdentity, state, desktopAttemptId, code, error,
        }, signal, waitForRetry, chooseReturningCertificateAccountCreation).then(result => {
            if (signal.aborted) return;
            if (result.kind === 'authenticated') router.replace(admitInternalRouteHref(result.destination));
            else if (result.kind === 'failed') {
                const { title, body } = describeAccountServiceCertificateOutcomeFailure(result);
                setProblem({ title, subtitle: body });
            } else setProblem(signInNotFinished());
        }).catch((failure: unknown) => {
            if (!signal.aborted) {
                const { title, body } = describeAccountServiceCertificateError(failure);
                setProblem({ title, subtitle: body });
            }
        });
        return cancel;
    }, [credentialKind, accountServiceEndpoint, accountServiceIdentity, state, desktopAttemptId, code, error]);
    if (problem) {
        const { title, subtitle, retry } = problem;
        const leave = () => {
            retry?.cancel();
            router.replace(admitInternalRouteHref('/'));
        };
        const back = { testID: 'mtls-account-service-back', label: t('common.back'), iconName: null, onPress: leave };
        return <ConnectFamilyFrame testID="mtls-account-service-problem" end="key" phase="problem" problem
            title={title} subtitle={subtitle}
            primary={retry ? { testID: 'mtls-account-service-retry', label: t('common.retry'), iconName: null,
                onPress: retry.retryFinalize, loading: retry.loading } : back}
            secondary={retry ? back : undefined} onBack={retry ? leave : undefined} />;
    }
    return <ConnectFamilyFrame testID="mtls-account-service-pending" end="key" phase="checking" title={t('welcome.signingInWithCertificate')} />;
}

function MtlsIdentityBrowserReturn() {
    const [failure, setFailure] = React.useState(false);
    React.useEffect(() => {
        if (!completeMtlsIdentityBrowserReturn()) setFailure(true);
    }, []);
    if (!failure) return null;
    return <ConnectFamilyFrame testID="mtls-identity-browser-return" end="key" phase="problem" problem title={t('terminal.invalidConnectionLink')}
        subtitle={t('connectedServices.errors.accountAuthenticationRestartRequired')} />;
}

function MtlsSignInCallback({ params }: Readonly<{ params: ReturnType<typeof useLocalSearchParams> }>) {
    const { loginWithCredentials, refreshFromActiveServer } = useAuth();
    const [failure, setFailure] = React.useState<CertificateFailure | null>(null);
    const destinationRouter = useRouter();
    const replaceAdmitted = useEventCallback((href: Href) => destinationRouter.replaceAdmitted(href));
    const { continueToHome, state: homeDestination } = useExactHomeDestination({
        refreshAuth: refreshFromActiveServer,
        scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
    });

    React.useEffect(() => {
        let mounted = true;
        const controller = new AbortController();
        (async () => {
            let closeTransport = async () => {};
            let committedRecovery: { secret: Uint8Array; target: HomeCredentialTarget } | undefined;
            let failureReturnTo = '/';
            let attemptedServerId: string | undefined;
            try {
                const pendingState = await TokenStorage.readPendingExternalAuthContinuationState();
                if (!mounted) return;
                const pending = pendingState.value;
                const serverId = String(pending?.serverId ?? '').trim();
                const serverUrl = String(pending?.serverUrl ?? '').trim().replace(/\/+$/, '');
                if (pendingState.serverMismatch || pending?.provider !== 'mtls' || !serverId || !serverUrl) {
                    if (mounted) setFailure({ kind: 'invalid-link', returnTo: '/' });
                    return;
                }
                const target = { serverId, serverUrl };
                const teamConnect = pending.teamContinuation?.purpose === 'account_identity_connect'
                    ? pending.teamContinuation : undefined;
                attemptedServerId = serverId;
                let continuationPending = pending;
                failureReturnTo = pending.teamContinuation
                    ? teamSignInReturnPath({
                        teamId: pending.teamContinuation.destination.teamId,
                        carrier: pending.teamContinuation.homeServerIdentityId,
                        returnTo: pending.teamContinuation.returnTo,
                    })
                    : admitOpaqueInternalReturnPath(pending.returnTo) ?? '/';
                if (typeof params.error === 'string' && params.error) {
                    if (mounted) setFailure({ ...readBrowserRefusal(params.error, serverId, serverUrl), returnTo: failureReturnTo });
                    return;
                }
                const callbackAdmissionReference = typeof params.admissionReference === 'string'
                    ? params.admissionReference
                    : '';
                const admissionReferenceMatches = callbackAdmissionReference === (pending.teamContinuation?.admissionReference ?? '');
                const callbackAttemptId = typeof params.desktopAttemptId === 'string' ? params.desktopAttemptId : undefined;
                if (!admissionReferenceMatches || callbackAttemptId !== pending.desktopAttemptId) {
                    if (mounted) setFailure({ kind: 'invalid-link', returnTo: failureReturnTo });
                    return;
                }
                const clearExact = () => TokenStorage.clearPendingExternalAuth({ ...target, removeExact: continuationPending });
                const ownsContinuation = async () => mounted
                    && await TokenStorage.isPendingExternalAuthContinuationCurrent(continuationPending) && mounted;
                const readCarrierTarget = () => {
                    const profile = getServerProfileById(serverId);
                    return {
                        serverIdentityId: pending.accountContinuation?.homeServerIdentityId
                            ?? pending.teamContinuation?.homeServerIdentityId
                            ?? profile?.serverIdentityId ?? serverId,
                        canonicalServerUrl: profile?.canonicalServerUrl ?? profile?.serverUrl ?? serverUrl,
                    };
                };
                const currentProfileAddress = () => getSavedHomeConnectionAddress(readCarrierTarget()).replace(/\/+$/, '');
                // Bind continuation custody to this Home and its saved contact address.
                const address = currentProfileAddress();
                const ownAddress = getServerProfileById(serverId)?.serverUrl.replace(/\/+$/, '');
                if (serverUrl !== address && serverUrl !== ownAddress) {
                    if (mounted) setFailure({ kind: 'unverified-home', code: 'no_approved_application_origin', serverId, returnTo: failureReturnTo });
                    return;
                }
                if (!await ownsContinuation()) {
                    if (!mounted) return;
                    if (mounted) setFailure({ kind: 'invalid-link', returnTo: failureReturnTo });
                    return;
                }
                const retainInvitation = async (value: unknown) => {
                    const parsed = TeamInvitationPostAuthContinuationV1Schema.safeParse(value);
                    if (!parsed.success || parsed.data.teamId !== pending.teamContinuation?.teamId) return 'invalid-link';
                    const updated = await TokenStorage.recordTeamInvitationPostAuthContinuation(continuationPending, parsed.data, target);
                    if (!mounted || !updated) return 'failed';
                    continuationPending = updated;
                    return 'retained';
                };
                const finishRestoreRequired = async (continuation: unknown) => {
                    if (pending.teamContinuation && continuation !== undefined) {
                        if (!await ownsContinuation()) return;
                        const result = await retainInvitation(continuation);
                        if (result !== 'retained') {
                            await clearExact();
                            if (mounted) setFailure({ kind: result, returnTo: failureReturnTo });
                            return;
                        }
                        const destination = teamSignInReturnPath({
                            teamId: pending.teamContinuation.destination.teamId,
                            carrier: pending.teamContinuation.homeServerIdentityId,
                            postAuthInvitation: true,
                            returnTo: pending.teamContinuation.returnTo,
                        });
                        setFailure({
                            kind: 'restore-required',
                            returnTo: failureReturnTo,
                            restore: () => { void continueToHome(serverId, () => {
                                if (mounted) router.replace(admitInternalRouteHref('/restore?returnTo=' + encodeURIComponent(destination)));
                            }); },
                        });
                        return;
                    }
                    if (!await ownsContinuation() || !await clearExact() || !mounted) return;
                    if (pending.accountContinuation) {
                        const destination = createAccountServiceReturn(pending.accountContinuation);
                        if (!destination) return;
                        if (!await TokenStorage.recordAccountDirectoryOAuthReturn({ ...pending.accountContinuation,
                            homeAuthenticationFailure: { homeServerIdentityId: pending.accountContinuation.homeServerIdentityId, code: 'restore_required' },
                        }, { expectedCredentialTokenDigest: pending.accountContinuation.credentialTokenDigest }) || !mounted) return;
                        router.replace(admitInternalRouteHref(destination));
                        return;
                    }
                    if (pending.teamContinuation) {
                        setFailure({ kind: 'restore-required', returnTo: failureReturnTo });
                        return;
                    }
                    const restoreHref = admitInternalRouteHref(failureReturnTo === '/' ? '/restore'
                        : '/restore?returnTo=' + encodeURIComponent(failureReturnTo));
                    // The step that asks for the key says that the certificate was recognized.
                    const unlockHref = admitInternalRouteHref(withInternalRouteQueryParams(String(restoreHref), { reason: 'certificate_verified' }));
                    await continueToHome(serverId, () => { if (mounted) router.replace(unlockHref); });
                };
                const proof = pending.proof;
                const code = typeof params.code === 'string' ? params.code : '';
                const keyedEnrollment = pending.intent === 'signup';
                if (!proof || !code.trim()) {
                    if (mounted) setFailure({ kind: 'invalid-link', returnTo: failureReturnTo });
                    return;
                }
                const carrierTarget = readCarrierTarget();
                const credentialTarget = { serverId, serverUrl: carrierTarget.canonicalServerUrl };
                const existing = teamConnect ? await TokenStorage.getCredentialsForServerUrl(
                    credentialTarget.serverUrl, { serverId },
                ) : null;
                if (teamConnect && !existing) {
                    if (mounted) setFailure({ kind: 'restore-required', returnTo: failureReturnTo });
                    return;
                }
                const acquired = await acquireAccountServiceAuthTransport({
                    ...carrierTarget,
                    certificateScope: 'home',
                    ...(teamConnect ? { signal: controller.signal } : {}),
                });
                closeTransport = acquired.close;
                if (!await ownsContinuation() || currentProfileAddress() !== address) return;
                const requestAtTarget = createServerFetchAtEndpoint({
                    // The Home's own address is how a kept HTTP address is compared before a saved sign-in goes there.
                    endpointUrl: existing ? carrierTarget.canonicalServerUrl : address,
                    serverId,
                    ...acquired.transport,
                    runtimeOrigin: acquired.transport.runtimeOrigin ?? undefined,
                    ...(existing ? { credentials: existing } : {}),
                });

                if (teamConnect && existing) {
                    const isCurrent = async () => currentProfileAddress() === address && await ownsContinuation();
                    const accountId = readTokenAccountId(existing);
                    const ownsAccount = async () => {
                        const current = await TokenStorage.getCredentialsForServerUrl(credentialTarget.serverUrl, { serverId });
                        return accountId !== undefined && current !== null && readTokenAccountId(current) === accountId;
                    };
                    const clearReviewed = async () => await ownsAccount() && await isCurrent() && await clearExact();
                    const post = (path: string, code: string) => requestAtTarget(path, {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ purpose: teamConnect.purpose, code, proof }),
                        signal: controller.signal,
                        redirect: 'error',
                    }, { retry: 'none', recoveryRead: false });
                    const response = await post('/v1/auth/mtls', code);
                    const preview = { response, payload: await response.json().catch(() => null) };
                    if (!await ownsAccount()) {
                        if (await isCurrent()) setFailure({ kind: 'invalid-link', returnTo: failureReturnTo });
                        return;
                    }
                    const result = await completeMtlsTeamConnect({
                        preview,
                        credentials: existing,
                        target: credentialTarget,
                        teamId: teamConnect.teamId,
                        signal: controller.signal,
                        isCurrent,
                        claim: code => post('/v1/auth/mtls/claim', code),
                    });
                    if (result.kind === 'stale') return;
                    if (result.kind === 'declined') {
                        if (await clearReviewed() && mounted) replaceAdmitted(admitInternalRouteHref(failureReturnTo));
                        return;
                    }
                    if (result.kind !== 'connected') {
                        const problem = result.kind === 'refused'
                            ? readCertificateClaimFailure(result.response, result.payload, serverId, address)
                            : { kind: 'invalid-link' as const };
                        if (result.previewVerified && problem.kind !== 'unavailable') await clearReviewed();
                        if (mounted) setFailure({ ...problem, returnTo: failureReturnTo });
                        return;
                    }
                    const finish = async () => {
                        if (!await ownsAccount() || !await isCurrent()) return;
                        const cleared = await clearExact();
                        if (!mounted) return;
                        resolvePostAuthLanding({
                            replace: replaceAdmitted,
                            revealHome: router.replace,
                            teamContinuation: completeTeamSignInBrowserReturn(teamConnect, {
                                postAuthInvitation: false, transferDraftIntent: cleared,
                            }),
                        });
                    };
                    await presentFirstKeyCredentialLifecycle({
                        run: () => loginWithCredentials(result.credentials, { target: credentialTarget, expectedCredentials: existing }),
                        onCompleted: finish,
                        onFinishCompleted: finish,
                    });
                    return;
                }

                const claim = (provisionPlain?: true) => requestAtTarget(
                    '/v1/auth/mtls/claim',
                    {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            code,
                            proof,
                            provisionPlain,
                            ...(keyedEnrollment ? { purpose: 'mtls_account_enrollment' } : {}),
                            ...(pending.teamContinuation
                                ? { admissionReference: pending.teamContinuation.admissionReference }
                                : {}),
                        }),
                        signal: controller.signal,
                        redirect: 'error',
                    },
                    { includeAuth: false, retry: 'none' },
                );
                const readClaimBody = (response: Response) => response.json().then(
                    json => ({ json, bodyFailure: null }),
                    (error: unknown): { json: null; bodyFailure: ReturnType<typeof readHomeTransportFailure> } => ({
                        json: null,
                        bodyFailure: readHomeTransportFailure(error),
                    }),
                );
                let res = await claim();
                let { json, bodyFailure } = await readClaimBody(res);
                if (!await ownsContinuation() || currentProfileAddress() !== address) return;
                let reviewedCredentials: AuthCredentials | null | undefined;
                const creationChallenge = !keyedEnrollment && readCertificateAccountCreationChallenge(res.status, json);
                if (creationChallenge) {
                    const chosen = pending.teamContinuation || creationChallenge.teamInvitation
                        ? await confirmCertificateAccountCreation('plain', controller.signal, creationChallenge) ? 'plain' : null
                        : await chooseHomeCertificateAccountCreation({
                            endpointUrl: address, serverId, ...acquired.transport,
                        }, controller.signal);
                    if (!await ownsContinuation() || currentProfileAddress() !== address) return;
                    if (chosen === 'unavailable') {
                        setFailure({ kind: 'unavailable', code: 'http_unavailable', serverId, returnTo: failureReturnTo });
                        return;
                    }
                    if (chosen === 'e2ee') {
                        // This link is for signing in. An encrypted Account has its own start, with the same certificate.
                        // The saved description may be older than the certificate address the Home names now.
                        const verifiedServerFeatures = await readHomeFeaturesForCertificate(
                            { endpointUrl: address, serverId }, acquired.transport, controller.signal,
                        );
                        if (currentProfileAddress() !== address || !await clearExact() || !mounted) return;
                        let elsewhere = false;
                        let leavesTab = false;
                        const home = { kind: 'saved_profile' as const, profileRef: serverId };
                        const action = { id: 'provision' as const, mode: 'keyed' as const };
                        const outcome = await executeHomeAuthentication({
                            request: {
                                method: { id: 'mtls', enabledActions: [action] },
                                action,
                                execution: { kind: 'mtls', action: 'provision', mode: 'keyed' },
                                authority: { purpose: 'home', target: home },
                                intendedHome: home,
                                certificateSource: 'browser',
                            },
                            loginWithCredentials,
                            returnTo: failureReturnTo,
                            accountContinuation: pending.accountContinuation,
                            transport: acquired.transport,
                            verifiedServerFeatures,
                            confirmCertificateGateway: true,
                            signal: controller.signal,
                            onBrowserHandoff: () => { elsewhere = true; },
                            onExternalAuthStarted: () => { leavesTab = !elsewhere; },
                        });
                        if (!mounted) return;
                        if (outcome.kind === 'certificate_failed') {
                            setFailure(outcome.reason === 'transport_failed'
                                ? { kind: 'certificate-transport', code: outcome.code, returnTo: failureReturnTo }
                                : outcome.reason === 'no_https_address' || outcome.reason === 'destination_unavailable'
                                    ? { kind: 'unverified-home', code: 'no_approved_application_origin', serverId, returnTo: failureReturnTo }
                                    : { kind: 'failed', returnTo: failureReturnTo });
                        } else if (outcome.kind !== 'handled') setFailure({ kind: 'failed', returnTo: failureReturnTo });
                        // Another browser brings its own return, so this page is done unless its own tab is leaving.
                        else if (!leavesTab) replaceAdmitted(admitInternalRouteHref(failureReturnTo));
                        return;
                    }
                    const accepted = chosen === 'plain';
                    const isCurrent = async () => currentProfileAddress() === address && await ownsContinuation();
                    const review = accepted ? await reviewSavedAccountKeyBeforeCreation(target, isCurrent) : null;
                    if (!review) {
                        if (await isCurrent() && await clearExact() && mounted) replaceAdmitted(admitInternalRouteHref(failureReturnTo));
                        return;
                    }
                    reviewedCredentials = review.reviewedCredentials;
                    res = await claim(true);
                    ({ json, bodyFailure } = await readClaimBody(res));
                    if (!await ownsContinuation() || currentProfileAddress() !== address) return;
                }
                const savedHome = { kind: 'saved_profile' as const, profileRef: serverId };
                const enrollmentHome = keyedEnrollment ? resolveHomeAuthenticationTarget(savedHome) : null;
                if (res.ok && keyedEnrollment && json?.success === true && json.pending === code) {
                    const audience = resolveHomeKeyChallengeExpectedAudience(savedHome);
                    if (!enrollmentHome || !audience || audience.serverIdentityId !== readCarrierTarget().serverIdentityId) {
                        if (mounted) setFailure({ kind: 'unverified-home', code: 'no_approved_application_origin', serverId, returnTo: failureReturnTo });
                        return;
                    }
                    const admissionReference = pending.teamContinuation?.admissionReference;
                    const completion = await finalizeMtlsKeyedEnrollment({
                        claim: { code, proof, ...(admissionReference ? { admissionReference } : {}) },
                        home: { canonicalServerUrl: enrollmentHome.canonicalServerUrl, audience },
                        target,
                        endpoint: {
                            ...enrollmentHome,
                            ...acquired.transport,
                            runtimeOrigin: acquired.transport.runtimeOrigin ?? undefined,
                        },
                        contactedAddress: readContactedHomeAddress(requestAtTarget, acquired.transport.homeCarrier),
                        readReportedAddress: () => readReportedHomeAddress((path, init, requestOptions) => requestAtTarget(
                            path, { ...init, signal: controller.signal, redirect: 'error' }, requestOptions,
                        )),
                        current: async () => currentProfileAddress() === address && await ownsContinuation(),
                        confirmTeamInvitation: json.teamInvitation === true,
                        onDeclined: async () => {
                            if (await ownsContinuation() && await clearExact() && mounted) {
                                replaceAdmitted(admitInternalRouteHref(failureReturnTo));
                            }
                        },
                        post: (path, body, signal) => requestAtTarget(path, {
                            method: 'POST',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify(body),
                            signal,
                            redirect: 'error',
                        }, { includeAuth: false, retry: 'none' }),
                        signal: controller.signal,
                    });
                    if (!completion) return;
                    reviewedCredentials = completion.reviewedCredentials;
                    if ('response' in completion.answer) {
                        ({ response: res, json } = completion.answer);
                        // The answer is final here: an unreadable one was already followed by a sign-in with the new key.
                        bodyFailure = null;
                    } else {
                        // This sign-in names no Team; the Team page that opens next reads the person's seat itself.
                        json = { token: completion.answer.token, teamId: null };
                    }
                    if (res.ok && typeof json?.token === 'string') {
                        committedRecovery = { secret: completion.recoverySecret, target };
                    } else {
                        completion.recoverySecret.fill(0);
                    }
                }
                if (!res.ok || !json || typeof json.token !== 'string'
                    || (pending.teamContinuation && json.teamId !== null && json.teamId !== pending.teamContinuation.teamId)) {
                    let problem: CertificateProblem;
                    if (bodyFailure) problem = { kind: 'unavailable', code: bodyFailure, serverId };
                    else if (!res.ok) problem = readCertificateClaimFailure(res, json, serverId, address);
                    else problem = { kind: typeof json?.token === 'string' ? 'invalid-link' : 'failed' };
                    if (problem.kind === 'restore-required') {
                        await finishRestoreRequired(json?.teamInvitationContinuation);
                        return;
                    }
                    if (problem.kind !== 'unavailable') await clearExact();
                    if (!mounted) return;
                    setFailure({ ...problem, returnTo: failureReturnTo });
                    return;
                }

                let retainPostAuthInvitation = false;
                if (json.teamInvitationContinuation !== undefined) {
                    const result = await retainInvitation(json.teamInvitationContinuation);
                    if (result !== 'retained') {
                        await clearExact();
                        if (mounted) setFailure({ kind: result, returnTo: failureReturnTo });
                        return;
                    }
                    retainPostAuthInvitation = true;
                }

                if (committedRecovery && (!await ownsContinuation() || currentProfileAddress() !== address)) return;
                const recoverySecret = committedRecovery?.secret;
                const credentials: AuthCredentials = recoverySecret
                    ? { token: json.token, secret: encodeBase64(recoverySecret, 'base64url') }
                    : { token: json.token };
                let kept = false;
                const signIn = async (...args: Parameters<typeof loginWithCredentials>) => {
                    const result = await loginWithCredentials(...args);
                    kept = result.kind === 'kept';
                    return result;
                };
                const finishCredentialCustody = async () => {
                    if (!await ownsContinuation()) return;
                    const cleared = !retainPostAuthInvitation && await clearExact();
                    if (!mounted) return;
                    if (pending.accountContinuation) {
                        const destination = createAccountServiceReturn(pending.accountContinuation);
                        if (!destination) throw new Error('Invalid Home authentication return');
                        if (!await TokenStorage.recordAccountDirectoryOAuthReturn({
                            ...pending.accountContinuation,
                            authenticatedHome: {
                                homeServerIdentityId: pending.accountContinuation.homeServerIdentityId,
                                credentials,
                            },
                        }, { expectedCredentialTokenDigest: pending.accountContinuation.credentialTokenDigest })) {
                            throw new Error('Account Service credential custody changed');
                        }
                        resolvePostAuthLanding({ replace: replaceAdmitted, continuation: admitInternalRouteHref(destination) });
                        return;
                    }
                    const arrive = () => {
                        if (!mounted) return;
                        resolvePostAuthLanding({
                            replace: replaceAdmitted,
                            revealHome: router.replace,
                            teamContinuation: pending.teamContinuation
                                ? completeTeamSignInBrowserReturn(pending.teamContinuation, {
                                    postAuthInvitation: retainPostAuthInvitation, transferDraftIntent: cleared,
                                })
                                : undefined,
                            returnTo: pending.returnTo,
                        });
                    };
                    if (pending.teamContinuation) {
                        arrive();
                        return;
                    }
                    await continueToHome(serverId, arrive);
                };
                if (recoverySecret) {
                    // Credential completion now owns disclosure, including an adoption failure.
                    committedRecovery = undefined;
                    await completeHomeCredentialAuthentication({
                        outcome: { credentials, recoverySecret, reviewedCredentials },
                        signInMethodId: 'mtls',
                        target,
                        loginWithCredentials: signIn,
                        signal: controller.signal,
                        onCompleted: finishCredentialCustody,
                    });
                } else await presentFirstKeyCredentialLifecycle({
                    run: async () =>
                        await signIn(credentials, {
                            target, signInMethodId: 'mtls', ...(reviewedCredentials !== undefined ? { reviewedCredentials } : {}),
                        }),
                    onCompleted: finishCredentialCustody,
                    onFinishCompleted: finishCredentialCustody,
                });
                if (!kept || !mounted) return;
                // The person kept the sign-in this device has. The certificate link is spent, so go back to where they started.
                await clearExact();
                if (mounted) replaceAdmitted(admitInternalRouteHref(failureReturnTo));
            } catch (error) {
                if (!mounted) return;
                const enrollmentFailure = readHomeEnrollmentTransportFailure(error);
                const destination = { returnTo: failureReturnTo, serverId: attemptedServerId };
                const certificateFailure = readHomeClientCertificateFailure(error);
                if (certificateFailure) {
                    setFailure({ ...destination, kind: 'certificate-transport', code: certificateFailure.code });
                } else if (isHomeIdentityMismatch(error)) {
                    setFailure({ ...destination, kind: 'unverified-home', code: 'identity_mismatch' });
                } else if (enrollmentFailure === 'iroh_transport_failed_closed' || enrollmentFailure === 'no_approved_application_origin') {
                    setFailure({ ...destination, kind: 'unverified-home', code: enrollmentFailure });
                } else {
                    const code = enrollmentFailure ?? readHomeTransportFailure(error);
                    setFailure(code ? { ...destination, kind: 'unavailable', code } : { ...destination, kind: 'failed' });
                }
            } finally {
                fireAndForget(closeTransport(), { tag: 'mtls.closeTransport' });
                if (committedRecovery) {
                    await discloseProvisionedRecoveryKey(committedRecovery.secret, committedRecovery.target, true);
                }
            }
        })();
        return () => {
            mounted = false;
            controller.abort();
        };
    }, [continueToHome, loginWithCredentials, params.admissionReference, params.code, params.desktopAttemptId, params.error, replaceAdmitted]);

    // The connect family with a certificate key at the end of the line: one quiet line while the Home checks it, and a
    // refusal or an unreachable Home as the family's problem, its typed cause said as the Home said it.
    if (failure) {
        const leave = () => router.replace(admitInternalRouteHref(failure.returnTo));
        const { title, subtitle } = certificateProblemCopy(failure);
        const goHome = { testID: 'mtls-callback-go-home', label: t('terminal.goToHome'), onPress: () => router.replace('/') };
        // Try again goes back to the sign-in this return came from. With none to go back to, Home is the one way on.
        const canRetry = failure.returnTo !== '/';
        return (
            <ConnectFamilyFrame
                testID="mtls-callback-problem"
                end="key"
                phase="problem"
                problem
                title={title}
                subtitle={subtitle}
                primary={failure.restore
                    ? { testID: 'mtls-callback-restore', label: t('connect.restoreAccount'), onPress: failure.restore, iconName: null }
                    : canRetry
                        ? { testID: 'mtls-callback-retry', label: t('surfaceState.tryAgain'), onPress: leave, iconName: null }
                        : { ...goHome, iconName: null }}
                secondary={canRetry ? goHome : undefined}
            />
        );
    }

    if (homeDestination.kind === 'blocked') return (
        <ConnectFamilyFrame testID="mtls-callback-home" end="key" phase="problem" title={t('welcome.signInWithCertificate')}>
            <ExactHomeDestinationNotice state={homeDestination} testID="mtls-callback-destination" />
        </ConnectFamilyFrame>
    );

    return <ConnectFamilyFrame testID="mtls-callback-pending" end="key" phase="checking" title={t('welcome.signingInWithCertificate')} />;
}
