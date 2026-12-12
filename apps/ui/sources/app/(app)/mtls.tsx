import * as React from 'react';
import { router, useLocalSearchParams, type Href } from 'expo-router';
import { TeamInvitationPostAuthContinuationV1Schema } from '@happier-dev/protocol/teams';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useAuth } from '@/auth/context/AuthContext';
import { createAuthenticationFailure } from '@/auth/flows/authenticationFailure';
import { authenticationErrorMessage } from '@/auth/flows/authenticationErrorMessage';
import { createServerFetchAtEndpoint, readHomeTransportFailure } from '@/sync/http/client';
import { Modal } from '@/modal';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createAccountServiceReturn } from '@/auth/accountDirectory/accountDirectoryNavigation';
import { acquireAccountServiceAuthTransport } from '@/auth/accountDirectory/accountDirectoryAuthClient';
import { ExactHomeDestinationNotice } from '@/components/account/auth/ExactHomeDestinationNotice';
import { useExactHomeDestination } from '@/components/account/auth/useExactHomeDestination';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { AuthRouteStepFrame } from '@/components/onboarding/ui/AuthRouteStepFrame';
import { StepMark } from '@/components/onboarding/unauthShell/StepMark';
import {
    presentFirstKeyCredentialLifecycle,
} from '@/components/account/presentFirstKeyCredentialLifecycle';
import { teamSignInReturnPath } from '@/components/teams/entry/teamSignInHome';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { admitInternalRouteHref, tryAdmitInternalRouteHref } from '@/utils/path/routeUtils';

type CertificateFailure = Readonly<{
    returnTo: string;
} & (
    | { kind: 'refused'; cause: ReturnType<typeof createAuthenticationFailure>; serverUrl: string }
    | { kind: 'unavailable'; code: NonNullable<ReturnType<typeof readHomeTransportFailure>> }
    | { kind: 'failed' }
)>;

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
            try {
                const error = typeof params.error === 'string' ? params.error.trim().toLowerCase() : '';
                if (error === 'account-disabled') {
                    const state = await TokenStorage.readPendingExternalAuthContinuationState();
                    const pending = state.value;
                    if (!mounted) return;
                    if (!state.serverMismatch && pending?.provider === 'mtls' && pending.serverUrl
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
                    const state = await TokenStorage.readPendingExternalAuthContinuationState();
                    const pending = state.value;
                    if (!mounted) return;
                    if (!state.serverMismatch && pending?.provider === 'mtls' && pending.accountContinuation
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

                const pendingState = await TokenStorage.readPendingExternalAuthContinuationState();
                const pending = pendingState.value;
                const serverId = String(pending?.serverId ?? '').trim();
                const serverUrl = String(pending?.serverUrl ?? '').trim().replace(/\/+$/, '');
                if (pendingState.serverMismatch || pending?.provider !== 'mtls' || !serverId || !serverUrl) {
                    await Modal.alert(t('common.error'), t('errors.operationFailed'));
                    router.replace('/');
                    return;
                }
                const target = { serverId, serverUrl };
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
                    await Modal.alert(t('common.error'), t('errors.operationFailed'));
                    router.replace(admitInternalRouteHref(failureReturnTo));
                    return;
                }
                const ownsContinuation = async () => mounted && !controller.signal.aborted
                    && await TokenStorage.isPendingExternalAuthContinuationCurrent(continuationPending);
                if (!await ownsContinuation()) {
                    await TokenStorage.clearPendingExternalAuth(target);
                    await Modal.alert(t('common.error'), t('errors.operationFailed'));
                    router.replace(admitInternalRouteHref(failureReturnTo));
                    return;
                }
                const code = typeof params.code === 'string' ? params.code : '';
                if (!code.trim()) {
                    await TokenStorage.clearPendingExternalAuth(target);
                    await Modal.alert(t('common.error'), t('errors.operationFailed'));
                    router.replace(admitInternalRouteHref(failureReturnTo));
                    return;
                }
                const acquired = pending.accountContinuation
                    ? await acquireAccountServiceAuthTransport({ serverIdentityId: pending.accountContinuation.homeServerIdentityId,
                        canonicalServerUrl: serverUrl })
                    : null;
                if (acquired) closeTransport = acquired.close;
                if (!mounted || controller.signal.aborted) return;
                const requestAtTarget = createServerFetchAtEndpoint({ endpointUrl: serverUrl, serverId,
                    ...acquired?.transport, runtimeOrigin: acquired?.transport.runtimeOrigin ?? undefined });

                const timeoutMs = 15000;
                const timer = setTimeout(() => controller.abort(), timeoutMs);
                try {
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
                    const json = await res.json().catch(() => null);
                    if (!await ownsContinuation()) return;
                    if (!res.ok || !json || typeof json.token !== 'string'
                        || (pending.teamContinuation && json.teamId !== pending.teamContinuation.teamId)) {
                        await TokenStorage.clearPendingExternalAuth(target);
                        if (!mounted) return;
                        const denial = createAuthenticationFailure(res.status, json);
                        if (denial.code) {
                            setFailure({ kind: 'refused', cause: denial, serverUrl, returnTo: failureReturnTo });
                        } else {
                            await Modal.alert(t('common.error'), authenticationErrorMessage(denial, serverUrl) ?? t('errors.operationFailed'));
                            router.replace(admitInternalRouteHref(failureReturnTo));
                        }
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
                            await Modal.alert(t('common.error'), t('errors.operationFailed'));
                            router.replace(admitInternalRouteHref(failureReturnTo));
                            return;
                        }
                        const updatedPending = await TokenStorage.recordTeamInvitationPostAuthContinuation(
                            continuationPending,
                            parsed.data,
                            target,
                        );
                        if (!updatedPending) {
                            await TokenStorage.clearPendingExternalAuth(target);
                            await Modal.alert(t('common.error'), t('errors.operationFailed'));
                            router.replace(admitInternalRouteHref(failureReturnTo));
                            return;
                        }
                        continuationPending = updatedPending;
                        retainPostAuthInvitation = true;
                    }
                    if (!await ownsContinuation()) return;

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
                } finally {
                    clearTimeout(timer);
                }
            } catch (error) {
                if (!mounted) return;
                const code = readHomeTransportFailure(error);
                setFailure(code
                    ? { kind: 'unavailable', code, returnTo: failureReturnTo }
                    : { kind: 'failed', returnTo: failureReturnTo });
            } finally {
                fireAndForget(closeTransport(), { tag: 'mtls.closeTransport' });
            }
        })();
        return () => {
            mounted = false;
            controller.abort();
        };
    }, [continueToHome, loginWithCredentials, params.admissionReference, params.code, params.error, replaceAdmitted]);

    if (failure) {
        const leave = () => router.replace(admitInternalRouteHref(failure.returnTo));
        return (
            <AuthRouteStepFrame testID="mtls-callback-outcome" bodyOwnsHeading title={t('welcome.signInWithCertificate')} onBack={leave}>
                <SurfaceStateCard
                    testID="mtls-callback-problem"
                    kind={failure.kind === 'unavailable' ? 'unavailable' : 'error'}
                    layout="inline"
                    title={t(failure.kind === 'unavailable'
                        ? 'welcome.serverUnavailableTitle'
                        : failure.kind === 'refused' ? 'welcome.certificateRejectedTitle' : 'common.error')}
                    reason={failure.kind === 'refused'
                        ? authenticationErrorMessage(failure.cause, failure.serverUrl) ?? t('welcome.certificateRejectedBody')
                        : failure.kind === 'failed' ? t('errors.operationFailed') : undefined}
                    diagnosticCode={failure.kind === 'refused' ? failure.cause.code : failure.kind === 'unavailable' ? failure.code : undefined}
                    accessibilitySemantics="status"
                />
            </AuthRouteStepFrame>
        );
    }

    if (homeDestination.kind === 'blocked') return (
        <AuthRouteStepFrame
            testID="mtls-callback-home"
            title={t('welcome.signInWithCertificate')}
            mark={<StepMark iconName="shield-check" />}
        >
            <ExactHomeDestinationNotice state={homeDestination} testID="mtls-callback-destination" />
        </AuthRouteStepFrame>
    );

    return (
        <AuthRouteStepFrame testID="mtls-callback-pending" bodyOwnsHeading title={t('welcome.signInWithCertificate')}>
            <SurfaceStateCard kind="loading" layout="inline" title={t('welcome.signInWithCertificate')} accessibilitySemantics="status" />
        </AuthRouteStepFrame>
    );
}
