import * as React from 'react';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { TeamInvitationPostAuthContinuationV1Schema } from '@happier-dev/protocol/teams';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useAuth } from '@/auth/context/AuthContext';
import { createAuthenticationFailure } from '@/auth/flows/authenticationFailure';
import { authenticationErrorMessage } from '@/auth/flows/authenticationErrorMessage';
import { readHomeEnrollmentTransportFailure } from '@/auth/enrollment/homeEnrollmentTransport';
import { createServerFetchAtEndpoint, readHomeTransportFailure } from '@/sync/http/client';
import { classifyEndpointResponse } from '@/sync/runtime/connectivity/classifyEndpointResponse';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeDisplayName } from '@/components/settings/server/homeDisplayName';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createAccountServiceReturn } from '@/auth/accountDirectory/accountDirectoryNavigation';
import { acquireAccountServiceAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { ExactHomeDestinationNotice } from '@/components/account/auth/ExactHomeDestinationNotice';
import { useExactHomeDestination } from '@/components/account/auth/useExactHomeDestination';
import { ConnectFamilyFrame } from '@/components/connectFamily/ConnectFamilyFrame';
import {
    presentFirstKeyCredentialLifecycle,
} from '@/components/account/presentFirstKeyCredentialLifecycle';
import { teamSignInReturnPath } from '@/components/teams/entry/teamSignInHome';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { admitInternalRouteHref, tryAdmitInternalRouteHref } from '@/utils/path/routeUtils';

type CertificateProblem =
    | { kind: 'refused'; cause: ReturnType<typeof createAuthenticationFailure>; serverUrl: string }
    | { kind: 'unavailable'; code: NonNullable<ReturnType<typeof readHomeTransportFailure>> | 'iroh_transport_unavailable' | 'http_unavailable'; serverId?: string }
    | { kind: 'unverified-home'; code: 'no_approved_application_origin' | 'iroh_transport_failed_closed'; serverId?: string }
    | { kind: 'invalid-link' | 'e2ee-required' | 'terms_acceptance_required' | 'restore-required' | 'failed' };

type CertificateFailure = Readonly<CertificateProblem & { returnTo: string }>;

function readCertificateClaimFailure(response: Response, body: unknown, serverId: string, serverUrl: string): CertificateProblem {
    const code = body !== null && typeof body === 'object' && 'error' in body ? body.error : undefined;
    if (response.status === 401 && code === 'invalid-code') return { kind: 'invalid-link' };
    if (response.status === 403 && (code === 'e2ee-required' || code === 'terms_acceptance_required')) return { kind: code };
    if (response.status === 409 && code === 'restore-required') return { kind: code };
    if (response.status === 503 || classifyEndpointResponse(response, false)?.status === 'retry_later') {
        return { kind: 'unavailable', code: 'http_unavailable', serverId };
    }
    const denial = createAuthenticationFailure(response.status, body);
    if (denial.code) return { kind: 'refused', cause: denial, serverUrl };
    return { kind: 'failed' };
}

function certificateProblemCopy(problem: CertificateProblem): { title: string; subtitle: string } {
    const home = 'serverId' in problem && problem.serverId ? resolveHomeDisplayName(getServerProfileById(problem.serverId)) : null;
    switch (problem.kind) {
        case 'unavailable':
            return {
                title: home ? t('welcome.homeUnreachableTitle', { home }) : t('welcome.serverUnavailableTitle'),
                subtitle: t('connectedServices.errors.accountAuthenticationUnavailable'),
            };
        case 'unverified-home':
            return {
                title: t('welcome.homeSignInRefusedTitle'),
                subtitle: t('errors.homeAddressNotConfirmed', { home: home ?? t('settingsAccount.thisHome') }),
            };
        case 'refused':
            return problem.cause.code === 'not-eligible'
                ? { title: t('welcome.certificateRejectedTitle'), subtitle: t('welcome.certificateRejectedBody') }
                : {
                    title: t('welcome.homeSignInRefusedTitle'),
                    subtitle: authenticationErrorMessage(problem.cause, problem.serverUrl) ?? t('errors.permissionDenied'),
                };
        case 'invalid-link':
            return { title: t('terminal.invalidConnectionLink'), subtitle: t('connectedServices.errors.accountAuthenticationRestartRequired') };
        case 'e2ee-required':
            return { title: t('settingsAccount.requireE2eeNeedsEncryptionTitle'), subtitle: t('settingsAccount.encryptionRequiredByHome') };
        case 'terms_acceptance_required':
            return { title: t('settings.termsOfService'), subtitle: t('settingsAccount.nativePassword.cloudTermsRequired') };
        case 'restore-required':
            return { title: t('settingsAccount.restoreRequiredTitle'), subtitle: t('settingsAccount.restoreRequiredBody') };
        case 'failed':
            return { title: t('common.error'), subtitle: t('errors.operationFailed') };
    }
}

export default function MtlsCallbackScreen() {
    const { loginWithCredentials, refreshFromActiveServer } = useAuth();
    const params = useLocalSearchParams();
    const [failure, setFailure] = React.useState<CertificateFailure | null>(null);
    const destinationRouter = useRouter();
    const replaceAdmitted = useEventCallback((href: Href) => destinationRouter.replaceAdmitted(href));
    const { continueToHome, state: homeDestination } = useExactHomeDestination({ refreshAuth: refreshFromActiveServer });

    React.useEffect(() => {
        let mounted = true;
        const controller = new AbortController();
        (async () => {
            let closeTransport = async () => {};
            let failureReturnTo = '/';
            let attemptedServerId: string | undefined;
            try {
                const error = typeof params.error === 'string' ? params.error.trim().toLowerCase() : '';
                const pendingState = await TokenStorage.readPendingExternalAuthContinuationState();
                if (!mounted) return;
                const pending = pendingState.value;
                if (error === 'account-disabled') {
                    if (!pendingState.serverMismatch && pending?.provider === 'mtls' && pending.serverUrl
                        && await TokenStorage.isPendingExternalAuthContinuationCurrent(pending)) {
                        if (!mounted) return;
                        setFailure({
                            kind: 'refused',
                            cause: createAuthenticationFailure(403, { error }),
                            serverUrl: pending.serverUrl,
                            returnTo: '/',
                        });
                        return;
                    }
                }
                if (error === 'restore_required') {
                    if (!pendingState.serverMismatch && pending?.provider === 'mtls' && pending.accountContinuation
                        && pending.serverUrl && await TokenStorage.isPendingExternalAuthContinuationCurrent(pending)) {
                        const destination = createAccountServiceReturn(pending.accountContinuation);
                        if (!destination) return;
                        await TokenStorage.clearPendingExternalAuth({ serverUrl: pending.serverUrl, serverId: pending.serverId });
                        if (!mounted) return;
                        if (!await TokenStorage.recordAccountDirectoryOAuthReturn({ ...pending.accountContinuation,
                            homeAuthenticationFailure: { homeServerIdentityId: pending.accountContinuation.homeServerIdentityId, code: 'restore_required' },
                        }, { expectedCredentialTokenDigest: pending.accountContinuation.credentialTokenDigest })) return;
                        router.replace(admitInternalRouteHref(destination));
                        return;
                    }
                    router.replace('/restore');
                    return;
                }

                const serverId = String(pending?.serverId ?? '').trim();
                const serverUrl = String(pending?.serverUrl ?? '').trim().replace(/\/+$/, '');
                if (pendingState.serverMismatch || pending?.provider !== 'mtls' || !serverId || !serverUrl) {
                    if (mounted) setFailure({ kind: 'invalid-link', returnTo: '/' });
                    return;
                }
                const target = { serverId, serverUrl };
                attemptedServerId = serverId;
                let continuationPending = pending;
                failureReturnTo = pending.teamContinuation
                    ? teamSignInReturnPath({
                        teamId: pending.teamContinuation.destination.teamId,
                        carrier: pending.teamContinuation.homeServerIdentityId,
                    })
                    : typeof pending.returnTo === 'string' && tryAdmitInternalRouteHref(pending.returnTo) ? pending.returnTo : '/';
                const callbackAdmissionReference = typeof params.admissionReference === 'string'
                    ? params.admissionReference
                    : '';
                const admissionReferenceMatches = pending.teamContinuation
                    ? callbackAdmissionReference === pending.teamContinuation.admissionReference
                    : callbackAdmissionReference === '';
                if (!admissionReferenceMatches) {
                    await TokenStorage.clearPendingExternalAuth(target);
                    if (mounted) setFailure({ kind: 'invalid-link', returnTo: failureReturnTo });
                    return;
                }
                const ownsContinuation = async () => mounted
                    && await TokenStorage.isPendingExternalAuthContinuationCurrent(continuationPending) && mounted;
                if (!await ownsContinuation()) {
                    if (!mounted) return;
                    await TokenStorage.clearPendingExternalAuth(target);
                    if (mounted) setFailure({ kind: 'invalid-link', returnTo: failureReturnTo });
                    return;
                }
                const code = typeof params.code === 'string' ? params.code : '';
                if (!code.trim()) {
                    await TokenStorage.clearPendingExternalAuth(target);
                    if (mounted) setFailure({ kind: 'invalid-link', returnTo: failureReturnTo });
                    return;
                }
                const acquired = pending.accountContinuation
                    ? await acquireAccountServiceAuthTransport({ serverIdentityId: pending.accountContinuation.homeServerIdentityId,
                        canonicalServerUrl: serverUrl })
                    : null;
                if (acquired) closeTransport = acquired.close;
                if (!mounted) return;
                const requestAtTarget = createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId,
                    ...acquired?.transport, runtimeOrigin: acquired?.transport.runtimeOrigin ?? undefined });

                const res = await requestAtTarget(
                    '/v1/auth/mtls/claim',
                    {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({
                            code,
                            ...(pending.teamContinuation
                                ? { admissionReference: pending.teamContinuation.admissionReference }
                                : {}),
                        }),
                        signal: controller.signal,
                    },
                    { includeAuth: false },
                );
                const { json, bodyFailure } = await res.json().then(
                    json => ({ json, bodyFailure: null }),
                    (error: unknown): { json: null; bodyFailure: ReturnType<typeof readHomeTransportFailure> } => ({
                        json: null,
                        bodyFailure: readHomeTransportFailure(error),
                    }),
                );
                if (!await ownsContinuation()) return;
                if (!res.ok || !json || typeof json.token !== 'string'
                    || (pending.teamContinuation && json.teamId !== pending.teamContinuation.teamId)) {
                    await TokenStorage.clearPendingExternalAuth(target);
                    if (!mounted) return;
                    let problem: CertificateProblem;
                    if (bodyFailure) problem = { kind: 'unavailable', code: bodyFailure, serverId };
                    else if (!res.ok) problem = readCertificateClaimFailure(res, json, serverId, serverUrl);
                    else problem = { kind: typeof json?.token === 'string' ? 'invalid-link' : 'failed' };
                    setFailure({ ...problem, returnTo: failureReturnTo });
                    return;
                }

                let retainPostAuthInvitation = false;
                if (json.teamInvitationContinuation !== undefined) {
                    const parsed = TeamInvitationPostAuthContinuationV1Schema.safeParse(
                        json.teamInvitationContinuation,
                    );
                    if (!pending.teamContinuation
                        || !parsed.success
                        || parsed.data.teamId !== pending.teamContinuation.teamId) {
                        await TokenStorage.clearPendingExternalAuth(target);
                        if (mounted) setFailure({ kind: 'invalid-link', returnTo: failureReturnTo });
                        return;
                    }
                    const updatedPending = await TokenStorage.recordTeamInvitationPostAuthContinuation(
                        continuationPending,
                        parsed.data,
                        target,
                    );
                    if (!mounted) return;
                    if (!updatedPending) {
                        await TokenStorage.clearPendingExternalAuth(target);
                        if (mounted) setFailure({ kind: 'failed', returnTo: failureReturnTo });
                        return;
                    }
                    continuationPending = updatedPending;
                    retainPostAuthInvitation = true;
                }

                const token = String(json.token);
                const finishCredentialCustody = async () => {
                    if (!await ownsContinuation()) return;
                    if (!retainPostAuthInvitation) {
                        await TokenStorage.clearPendingExternalAuth(target);
                    }
                    if (!mounted) return;
                    if (pending.accountContinuation) {
                        const destination = createAccountServiceReturn(pending.accountContinuation);
                        if (!destination) throw new Error('Invalid Home authentication return');
                        if (!await TokenStorage.recordAccountDirectoryOAuthReturn({
                            ...pending.accountContinuation,
                            authenticatedHome: {
                                homeServerIdentityId: pending.accountContinuation.homeServerIdentityId,
                                credentials: { token },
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
                            teamContinuation: pending.teamContinuation ? teamSignInReturnPath({
                                teamId: pending.teamContinuation.destination.teamId,
                                carrier: pending.teamContinuation.homeServerIdentityId,
                                postAuthInvitation: retainPostAuthInvitation,
                            }) : undefined,
                            returnTo: pending.returnTo,
                        });
                    };
                    if (pending.teamContinuation) {
                        arrive();
                        return;
                    }
                    await continueToHome(serverId, arrive);
                };
                await presentFirstKeyCredentialLifecycle({
                    run: async () =>
                        await loginWithCredentials({ token }, { target, signInMethodId: 'mtls' }),
                    onCompleted: finishCredentialCustody,
                    onFinishCompleted: finishCredentialCustody,
                });
            } catch (error) {
                if (!mounted) return;
                const enrollmentFailure = readHomeEnrollmentTransportFailure(error);
                const destination = { returnTo: failureReturnTo, serverId: attemptedServerId };
                if (enrollmentFailure === 'iroh_transport_failed_closed' || enrollmentFailure === 'no_approved_application_origin') {
                    setFailure({ ...destination, kind: 'unverified-home', code: enrollmentFailure });
                } else {
                    const code = enrollmentFailure ?? readHomeTransportFailure(error);
                    setFailure(code ? { ...destination, kind: 'unavailable', code } : { ...destination, kind: 'failed' });
                }
            } finally {
                fireAndForget(closeTransport(), { tag: 'mtls.closeTransport' });
            }
        })();
        return () => {
            mounted = false;
            controller.abort();
        };
    }, [continueToHome, loginWithCredentials, params.admissionReference, params.code, params.error, replaceAdmitted]);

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
                primary={canRetry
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
