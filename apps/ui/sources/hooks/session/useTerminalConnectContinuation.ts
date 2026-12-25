import * as React from 'react';
import { Platform } from 'react-native';
import type { ImperativeRouter } from 'expo-router';
import { ACCOUNT_TERMINALS_APPROVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { useAuth } from '@/auth/context/AuthContext';
import { log } from '@/log';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { resolveHomeEnrollmentTransport, type HomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { TerminalApprovalRefusal, type AuthApproveOutcome } from '@/auth/flows/approve';
import { approveTerminalPairing, resolveTerminalPairingCurrentness } from '@/auth/terminal/approveTerminalPairing';
import { declineTerminalConnect, type TerminalConnectDeclineOutcome } from '@/auth/terminal/declineTerminalConnect';
import { resolveTerminalApprovalTarget } from '@/auth/terminal/resolveTerminalApprovalTarget';
import {
    clearTerminalConnectPresentation,
    openAdmittedTerminalConnectHome,
    readTerminalConnectPresentation,
    resolveTerminalConnectLinkState,
    retainTerminalConnectPresentation,
    takeTerminalConnectRouteHandoff,
    type AdmittedTerminalConnect,
    type TerminalConnectPresentation,
} from '@/auth/terminal/terminalConnectContinuation';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { decodeBase64 } from '@/encryption/base64';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';
import { parseToken } from '@/utils/auth/parseToken';
import { setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { getActiveServerUrl, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { readHomeTransportFailure } from '@/sync/http/client';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
import { shouldSwitchToServerUrl } from '@/sync/domains/server/url/serverUrlOverridePolicy';
import { cancelHomeClientCertificateAttempt } from '@/sync/runtime/homeClientCertificates/runtime';
import { readHomeCertificateAttempt, type HomeCertificateAttempt } from '@/sync/runtime/homeClientCertificates/selection';
import { buildTerminalConnectAuthRedirectHref, type ParsedTerminalConnectUrl } from '@/utils/path/terminalConnectUrl';

type TerminalConnectApprovalDetails =
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'error'; problem: TerminalEffectProblem }>
    | Readonly<{ kind: 'needs_sign_in'; homeUrl: string }>
    | Readonly<{
        kind: 'ready';
        homeUrl: string;
        storageMode: 'plain' | 'e2ee';
        approval: Parameters<typeof resolveTerminalPairingCurrentness>[0] & {
            currentness: Awaited<ReturnType<typeof resolveTerminalPairingCurrentness>>;
            signal: AbortSignal;
        };
        close: () => void;
    }>;

type TerminalEffectProblem = Readonly<{
    kind: 'used' | 'gone' | 'unavailable' | 'refused';
    code?: string;
    reason?: string;
}>;

function readApprovalProblem(error: unknown): TerminalEffectProblem {
    if (error instanceof PairingContentRelinkRequiredError) return { kind: 'refused', code: 'encryption_inconsistent' };
    if (error instanceof TerminalApprovalRefusal) {
        return { kind: error.code === 'already_completed' ? 'used' : 'refused', code: error.code, reason: error.reason };
    }
    return { kind: 'unavailable', code: readHomeTransportFailure(error) ?? undefined };
}

export function useTerminalConnectContinuation(options: Readonly<{
    request: ParsedTerminalConnectUrl | null;
    replace: ImperativeRouter['replace'];
    revealHome: () => void;
    onReject: (outcome: TerminalConnectDeclineOutcome) => void;
    allowLoopbackServerOverride?: boolean;
    onCaptured?: () => void;
    inputReady?: boolean;
    allowRetained?: boolean;
    initialPresentation?: TerminalConnectPresentation;
}>) {
    const auth = useAuth();
    const { request, replace, allowLoopbackServerOverride, onCaptured, inputReady = true, allowRetained, initialPresentation } = options;
    const entry = { request, refreshAuth: auth.refreshFromActiveServer, isAuthenticated: auth.isAuthenticated, onCaptured };
    const entryOptions = React.useRef(entry);
    entryOptions.current = entry;
    const handoffRequest = React.useRef<ParsedTerminalConnectUrl | null>(null);
    type CertificateRetry = Readonly<{
        request: ParsedTerminalConnectUrl;
        address: string;
        candidate: HomeCertificateAttempt;
    }>;
    const [{ attempt, certificateRetry }, retry] = React.useReducer(
        (value: { attempt: number; certificateRetry?: CertificateRetry }, next?: CertificateRetry) => ({
            attempt: value.attempt + 1, certificateRetry: next,
        }),
        { attempt: 0 },
    );
    const flight = React.useRef<{
        request: ParsedTerminalConnectUrl | null; attempt: number; work: Promise<TerminalConnectPresentation>;
        controller: AbortController; observed: boolean;
    } | null>(null);
    const [read, setRead] = React.useState<{ request: ParsedTerminalConnectUrl | null; attempt: number; presentation: TerminalConnectPresentation } | null>(null);
    React.useEffect(() => {
        if (!inputReady || (initialPresentation?.kind === 'ready' && attempt === 0)) return;
        const entry = entryOptions.current;
        if (flight.current?.request !== request || flight.current?.attempt !== attempt || flight.current.controller.signal.aborted) {
            const handoff = attempt === 0 && allowRetained && !initialPresentation ? takeTerminalConnectRouteHandoff() : null;
            if (handoff) handoffRequest.current = handoff.request;
            const resumed = attempt === 0
                ? initialPresentation ?? handoff?.presentation ?? (allowRetained && request ? readTerminalConnectPresentation(request) : null)
                : null;
            const source = request ?? handoffRequest.current;
            const selected = certificateRetry?.request === source ? certificateRetry : undefined;
            const controller = new AbortController();
            const work = resumed ? Promise.resolve(resumed) : resolveTerminalConnectLinkState(source, {
                ...entry, allowLoopbackServerOverride,
                certificateAttempt: selected?.candidate, signal: controller.signal,
            });
            const result = certificateRetry ? work.finally(async () => {
                await cancelHomeClientCertificateAttempt(certificateRetry.address, certificateRetry.candidate).catch(() => {
                    log.log('[homeClientCertificate] Could not release a terminal certificate trial');
                });
            }) : work;
            flight.current = { request, attempt, work: result, controller, observed: true };
        }
        const observedFlight = flight.current;
        observedFlight.observed = true;
        let current = true;
        void observedFlight.work.then(presentation => {
            if (!current) return;
            if (presentation.kind === 'ready') retainTerminalConnectPresentation(presentation);
            setRead({ request, attempt, presentation });
        });
        return () => {
            current = false;
            observedFlight.observed = false;
            // StrictMode can reattach the same flight on the next effect setup.
            void Promise.resolve().then(() => {
                if (!observedFlight.observed) observedFlight.controller.abort();
            });
        };
    }, [allowLoopbackServerOverride, allowRetained, attempt, certificateRetry, initialPresentation, inputReady, request]);

    const presentation = attempt === 0 && initialPresentation ? initialPresentation
        : read?.request === request && read.attempt === attempt ? read.presentation : null;
    const admitted = presentation?.kind === 'ready' ? presentation : null;
    const credentialScopeKey = auth.credentials ? resolveAuthCredentialsScopeKey(auth.credentials) : null;
    const [details, setDetails] = React.useState<{
        admitted: AdmittedTerminalConnect; credentialScopeKey: string; value: TerminalConnectApprovalDetails;
    } | null>(null);
    const [detailsAttempt, refreshApprovalDetails] = React.useReducer((count: number) => count + 1, 0);
    const [problem, setProblem] = React.useState<{ admitted: AdmittedTerminalConnect; value: TerminalEffectProblem } | null>(null);

    const retryApprovalDetails = () => {
        setProblem(null);
        setDetails(null);
        refreshApprovalDetails();
    };

    React.useEffect(() => {
        if (!admitted || !credentialScopeKey) return;
        const lifetime = new AbortController();
        const { signal } = lifetime;
        let transport: HomeEnrollmentTransport | undefined;
        const close = () => {
            const acquired = transport;
            transport = undefined;
            void acquired?.close().catch(() => {});
        };
        setDetails(null);
        const publish = (value: TerminalConnectApprovalDetails) => {
            if (!signal.aborted) setDetails({ admitted, credentialScopeKey, value });
        };
        void (async () => {
            const target = await resolveTerminalApprovalTarget({
                parsed: admitted.request,
                admittedProfile: admitted.admittedProfile,
                allowLoopbackServerOverride: allowLoopbackServerOverride === true,
            });
            signal.throwIfAborted();
            if (!target.credentials) {
                publish({ kind: 'needs_sign_in', homeUrl: target.endpointUrl });
                return;
            }
            if (!target.descriptor) throw new Error('Terminal pairing transport unavailable');
            const resolution = await resolveHomeEnrollmentTransport(target.descriptor, {
                ...target.transportOptions, certificate: { signal },
            });
            if (!resolution.ok) throw new TerminalApprovalRefusal(resolution.reason);
            transport = resolution.transport;
            signal.throwIfAborted();
            const approval = { target: transport, targetCredentials: target.credentials, signal };
            const currentness = await resolveTerminalPairingCurrentness(approval);
            publish({
                kind: 'ready', homeUrl: target.endpointUrl, storageMode: currentness.mode,
                approval: { ...approval, currentness }, close,
            });
        })().catch(error => {
            close();
            publish({ kind: 'error', problem: readApprovalProblem(error) });
        });
        return () => {
            lifetime.abort();
            close();
        };
    }, [admitted, allowLoopbackServerOverride, credentialScopeKey, detailsAttempt]);

    // The answered question stays on screen while the App moves to that Home's sign-in.
    const [answered, setAnswered] = React.useState<Extract<TerminalConnectApprovalDetails, { kind: 'ready' }> | null>(null);
    const approvalDetails: TerminalConnectApprovalDetails = answered ?? (details && details.admitted === admitted
        && details.credentialScopeKey === credentialScopeKey ? details.value : { kind: 'loading' });
    const approving = React.useRef(false);

    const approve = async () => {
        if (!admitted || approving.current || approvalDetails.kind !== 'ready') return;
        const { approval, close } = approvalDetails;
        approving.current = true;
        setAnswered(approvalDetails);
        setProblem(null);
        try {
            const parsed = admitted.request;
            const targetServerId = resolveServerProfileScopeIdForIdentifier(approval.target.homeServerIdentityId);
            const captureTargetScope = () => {
                const activeScope = captureActiveServerAccountScopeLifetime();
                return activeScope?.scope.accountId === parseToken(approval.targetCredentials.token)
                    && activeScope.scope.serverId === targetServerId ? activeScope : null;
            };
            let scope = captureTargetScope();
            const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
            const local: { outcome?: AuthApproveOutcome } = {};
            let refusal: unknown;
            const executor = createActionExecutor({
                accountTerminalsApproveAction: async () => {
                    try {
                        const result = await approveTerminalPairing({
                            ...approval,
                            requesterPublicKey: decodeBase64(parsed.publicKeyB64Url, 'base64url'),
                            pairingContext: {
                                secret: decodeBase64(parsed.pairing.secretB64Url, 'base64url'),
                                createdAtMs: parsed.pairing.createdAtMs,
                                expiresAtMs: parsed.pairing.expiresAtMs,
                            },
                            supportsTokenOnly: parsed.supportsTokenOnly === true,
                            admittedRequest: admitted.admittedRequest,
                        });
                        if (result === 'plain_pairing_disabled') throw new TerminalApprovalRefusal(result);
                        local.outcome = result;
                        return result.status === 'approved_without_team_access' ? 'approved' : result.status;
                    } catch (error) {
                        refusal = error;
                        throw new Error('Terminal approval failed');
                    }
                },
            });
            const executed = await executor.execute(ACCOUNT_TERMINALS_APPROVE_ACTION_ID_V1, {}, {
                surface: 'ui', authority: 'present_user', bypassApprovals: true, signal: approval.signal,
            });
            if (!executed.ok) throw refusal ?? new TerminalApprovalRefusal(executed.errorCode);
            const result = local.outcome;
            if (!result) throw new Error('Terminal approval did not settle');
            if (result.status === 'already_authorized' || result.status === 'not_found') {
                setProblem({ admitted, value: { kind: result.status === 'not_found' ? 'gone' : 'used' } });
            } else {
                clearTerminalConnectPresentation();
                if (shouldSwitchToServerUrl({ targetServerUrl: admitted.serverUrl, activeServerUrl: getActiveServerUrl() })) {
                    // The computer is connected whether or not the App can open its Home now.
                    await setActiveServerAndSwitch({
                        serverId: targetServerId,
                        scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
                        refreshAuth: auth.refreshFromActiveServer,
                    }).catch(() => { log.log('[terminalConnect] Could not open the connected Home'); });
                    scope = captureTargetScope();
                }
                resolvePostAuthLanding({ replace, revealHome: options.revealHome, terminalApproval: { result, scope } });
            }
        } catch (error) {
            if (!approval.signal.aborted) setProblem({ admitted, value: readApprovalProblem(error) });
        } finally {
            close();
            approving.current = false;
            setAnswered(null);
        }
    };

    const reject = async () => {
        if (!admitted || approving.current) return;
        approving.current = true;
        const outcome = await declineTerminalConnect(admitted);
        approving.current = false;
        clearTerminalConnectPresentation();
        options.onReject(outcome);
    };

    const openSignIn = async (target: AdmittedTerminalConnect) => {
        const opened = await openAdmittedTerminalConnectHome(target, entryOptions.current).catch(() => null);
        if (!opened) {
            setProblem({ admitted: target, value: { kind: 'unavailable' } });
            return;
        }
        retainTerminalConnectPresentation(opened);
        replace(buildTerminalConnectAuthRedirectHref({ serverUrl: opened.serverUrl }));
    };
    const signInAction = admitted ? {
        testID: 'terminal-connect-sign-in',
        label: t('server.homes.signIn'),
        onPress: () => { void openSignIn(admitted); },
    } : undefined;
    const repair = presentation?.kind === 'unavailable' ? presentation.certificateRepair : undefined;
    const repairFlight = read?.presentation === presentation ? flight.current : null;
    return {
        presentation, approvalDetails, approve, reject, isLoading: answered !== null, signInAction, retryApprovalDetails,
        retryPresentation: () => retry(),
        certificateRepair: repair && repairFlight ? {
            ...repair,
            signal: repairFlight.controller.signal,
            async retryWithCertificate(candidate: HomeCertificateAttempt) {
                const origin = resolveHomeClientCertificateOrigin(repair.address);
                const source = request ?? handoffRequest.current;
                if (repairFlight.observed && flight.current === repairFlight && entryOptions.current.request === request
                    && source && origin && readHomeCertificateAttempt(candidate, origin)) {
                    retry({ request: source, address: repair.address, candidate });
                    return;
                }
                await cancelHomeClientCertificateAttempt(repair.address, candidate).catch(() => {
                    log.log('[homeClientCertificate] Could not release a superseded terminal certificate trial');
                });
            },
        } : undefined,
        problem: problem?.admitted === admitted ? problem.value : null,
    };
}
