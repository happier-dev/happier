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
import { declineTerminalConnect } from '@/auth/terminal/declineTerminalConnect';
import { resolveTerminalApprovalTarget } from '@/auth/terminal/resolveTerminalApprovalTarget';
import {
    beginTerminalConnectQuestion,
    claimTerminalConnectQuestion,
    clearTerminalConnectPresentation,
    discardTerminalConnectQuestion,
    openAdmittedTerminalConnectHome,
    ownsTerminalConnectQuestion,
    readTerminalConnectQuestion,
    readTerminalConnectQuestionPresentation,
    resolveTerminalConnectAccount,
    resolveTerminalConnectQuestion,
    type AdmittedTerminalConnect,
} from '@/auth/terminal/terminalConnectContinuation';
import { resolvePostAuthLanding } from '@/components/onboarding/state/resolvePostAuthLanding';
import { decodeBase64 } from '@/encryption/base64';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t } from '@/text';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import { isSameTerminalConnectRequest } from '@/sync/domains/pending/pendingTerminalConnect.shared';
import { usePendingTerminalConnect } from './usePendingTerminalConnect';
import { parseToken } from '@/utils/auth/parseToken';
import { setActiveServerAndSwitch } from '@/sync/domains/server/activeServerSwitch';
import { resolveRoutineServerSelectionScope } from '@/sync/domains/server/selection/serverSelectionScope';
import { isDesktopHost } from '@/utils/platform/desktopHost';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { readHomeTransportFailure } from '@/sync/http/client';
import { resolveHomeClientCertificateOrigin } from '@/sync/domains/server/url/serverUrlCanonical';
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
        isCurrent?: () => boolean;
    }>;

type TerminalEffectProblem = Readonly<{
    kind: 'used' | 'gone' | 'unavailable' | 'refused' | 'declined';
    code?: string;
    reason?: string;
    terminalApproved?: true;
}>;

function readApprovalProblem(error: unknown): TerminalEffectProblem {
    if (error instanceof PairingContentRelinkRequiredError) return { kind: 'refused', code: 'encryption_inconsistent' };
    if (error instanceof TerminalApprovalRefusal) {
        return { kind: error.code === 'already_completed' ? 'used' : 'refused', code: error.code, reason: error.reason };
    }
    return { kind: 'unavailable', code: readHomeTransportFailure(error) ?? undefined };
}

export function useTerminalConnectContinuation(options: Readonly<{
    request?: ParsedTerminalConnectUrl | null;
    source?: 'native' | 'web' | 'inline';
    inputReady?: boolean;
    replace: ImperativeRouter['replace'];
    revealHome: () => void;
    allowLoopbackServerOverride?: boolean;
    onCaptured?: (request: ParsedTerminalConnectUrl) => void;
}>) {
    const auth = useAuth();
    const { request, source, inputReady = true,
        replace, allowLoopbackServerOverride, onCaptured } = options;
    const { serverId } = useActiveServerSnapshot();
    const appliedScope = useActiveServerAccountScope(serverId);
    const account = React.useMemo(() => resolveTerminalConnectAccount(auth.credentials, serverId, appliedScope),
        [auth.credentials, serverId, appliedScope]);
    const pending = usePendingTerminalConnect(inputReady && source !== 'inline' && account !== undefined, account);
    const held = readTerminalConnectQuestion(account);
    const matchesPending = pending && held && isSameTerminalConnectRequest(held.request, pending);
    const activeQuestion = held && (source === 'inline' ? held.source === 'inline'
        : matchesPending || (held.source !== 'inline' && held.source !== 'pending')) ? held : null;
    const activeRequest = activeQuestion?.request ?? null;
    const entry = { refreshAuth: auth.refreshFromActiveServer, isAuthenticated: auth.isAuthenticated, onCaptured, credentials: auth.credentials };
    const entryOptions = React.useRef(entry);
    entryOptions.current = entry;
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
    const delivered = React.useRef<ParsedTerminalConnectUrl | null | undefined>(undefined);
    const newInput = request !== undefined && delivered.current !== request ? source : undefined;
    const flight = React.useRef<{
        question: NonNullable<typeof activeQuestion>; attempt: number; work: Promise<void>;
        controller: AbortController; observed: boolean;
    } | null>(null);
    const [, refreshQuestion] = React.useReducer((count: number) => count + 1, 0);
    React.useEffect(() => {
        if (!inputReady || account === undefined) return;
        let selected = activeQuestion;
        if (newInput && request !== undefined) {
            delivered.current = request;
            selected = beginTerminalConnectQuestion(request, newInput, account);
        }
        selected = claimTerminalConnectQuestion(selected, account);
        if (!selected) {
            if (!pending) {
                if (newInput) refreshQuestion();
                return;
            }
            selected = beginTerminalConnectQuestion(pending, 'pending', account);
        }
        if (flight.current?.question !== selected || flight.current.attempt !== attempt || flight.current.controller.signal.aborted) {
            const controller = new AbortController();
            const repeat = attempt !== 0 && flight.current?.question === selected && flight.current.attempt !== attempt;
            const candidate = certificateRetry?.request === selected.request ? certificateRetry.candidate : undefined;
            const work = !repeat && selected.presentation ? Promise.resolve() : resolveTerminalConnectQuestion(selected, {
                ...entryOptions.current, allowLoopbackServerOverride, certificateAttempt: candidate, signal: controller.signal,
            });
            const result = certificateRetry ? work.finally(async () => {
                await cancelHomeClientCertificateAttempt(certificateRetry.address, certificateRetry.candidate).catch(() => {
                    log.log('[homeClientCertificate] Could not release a terminal certificate trial');
                });
            }) : work;
            flight.current = { question: selected, attempt, work: result, controller, observed: true };
        }
        const observedFlight = flight.current;
        observedFlight.observed = true;
        let current = true;
        void observedFlight.work.then(() => {
            if (current) refreshQuestion();
        });
        return () => {
            current = false;
            observedFlight.observed = false;
            // StrictMode can reattach the same flight on the next effect setup.
            void Promise.resolve().then(() => {
                if (!observedFlight.observed) observedFlight.controller.abort();
            });
        };
    }, [account, activeQuestion, allowLoopbackServerOverride, attempt, certificateRetry, inputReady, newInput, pending, request]);

    const [answering, setAnswering] = React.useState<typeof activeQuestion>(null);
    const presentation = !inputReady || account === undefined || newInput ? null
        : activeQuestion ? readTerminalConnectQuestionPresentation(activeQuestion)
            : pending || answering ? null : { kind: 'invalid' as const };
    const admitted = presentation?.kind === 'ready' ? presentation : null;
    const credentialScopeKey = auth.credentials ? resolveAuthCredentialsScopeKey(auth.credentials) : null;
    const [details, setDetails] = React.useState<{
        admitted: AdmittedTerminalConnect; credentialScopeKey: string; value: TerminalConnectApprovalDetails;
    } | null>(null);
    const [detailsAttempt, refreshApprovalDetails] = React.useReducer((count: number) => count + 1, 0);
    const [problem, setProblem] = React.useState<{
        question: NonNullable<typeof activeQuestion>;
        value: TerminalEffectProblem;
        retryOpening?: () => Promise<void>;
    } | null>(null);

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
                approval: { ...approval, currentness }, close, isCurrent: target.isCurrent,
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

    const approvalDetails: TerminalConnectApprovalDetails = details && details.admitted === admitted
        && details.credentialScopeKey === credentialScopeKey ? details.value : { kind: 'loading' };
    const approving = React.useRef(false);

    const currentProblem = problem && !newInput && problem.question === (activeQuestion ?? flight.current?.question)
        && ownsTerminalConnectQuestion(problem.question, account) ? problem : null;
    const isCurrentQuestion = () => activeQuestion !== null
        && readTerminalConnectQuestion(resolveTerminalConnectAccount(entryOptions.current.credentials)) === activeQuestion;
    const retryApproval = async () => {
        if (approving.current) return;
        const retryOpening = currentProblem?.retryOpening;
        if (retryOpening) {
            approving.current = true;
            try {
                await retryOpening();
            } finally {
                approving.current = false;
            }
            return;
        }
        setProblem(null);
        setDetails(null);
        refreshApprovalDetails();
    };

    const approve = async () => {
        if (!admitted || !activeQuestion || approving.current || approvalDetails.kind !== 'ready'
            || !isCurrentQuestion()) return;
        const { approval, close } = approvalDetails;
        approving.current = true;
        setAnswering(activeQuestion);
        setProblem(null);
        try {
            if (approvalDetails.isCurrent?.() === false) throw new Error('Terminal pairing target changed');
            const parsed = admitted.request;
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
            clearTerminalConnectPresentation(parsed);
            if (result.status === 'already_authorized' || result.status === 'not_found') {
                setProblem({ question: activeQuestion, value: { kind: result.status === 'not_found' ? 'gone' : 'used' } });
            } else {
                const targetServerId = resolveServerProfileScopeIdForIdentifier(approval.target.homeServerIdentityId);
                const targetAccountId = parseToken(approval.targetCredentials.token);
                const openApprovedHome = async () => {
                    // The terminal already has its answer. Recovery only opens its Home.
                    const switched = await setActiveServerAndSwitch({
                        serverId: targetServerId,
                        scope: resolveRoutineServerSelectionScope(Platform.OS, isDesktopHost()),
                        refreshAuth: entryOptions.current.refreshAuth,
                    }).catch(() => {
                        log.log('[terminalConnect] Could not open the connected Home');
                        return 'blocked' as const;
                    });
                    if (switched === 'blocked') {
                        setProblem({ question: activeQuestion, value: { kind: 'unavailable', terminalApproved: true }, retryOpening: openApprovedHome });
                        return;
                    }
                    const activeScope = captureActiveServerAccountScopeLifetime();
                    const scope = activeScope?.scope.accountId === targetAccountId
                        && activeScope.scope.serverId === targetServerId ? activeScope : null;
                    resolvePostAuthLanding({ replace, revealHome: options.revealHome, terminalApproval: { result, scope } });
                };
                await openApprovedHome();
            }
        } catch (error) {
            if (!approval.signal.aborted) {
                const value = readApprovalProblem(error);
                if (value.kind === 'used') clearTerminalConnectPresentation(admitted.request);
                setProblem({ question: activeQuestion, value });
            }
        } finally {
            close();
            approving.current = false;
            setAnswering(null);
        }
    };

    const reject = async () => {
        if (!admitted || !activeQuestion || approving.current
            || !isCurrentQuestion()) return;
        approving.current = true;
        const outcome = await declineTerminalConnect(admitted);
        approving.current = false;
        clearTerminalConnectPresentation(admitted.request);
        setProblem({ question: activeQuestion, value: outcome === 'already_completed' ? { kind: 'used' }
            : { kind: 'declined', code: outcome } });
    };

    const openSignIn = async (target: AdmittedTerminalConnect) => {
        if (!activeQuestion || !isCurrentQuestion()) return;
        const opened = await openAdmittedTerminalConnectHome(target, {
            ...entryOptions.current, openingAccount: activeQuestion.account, signIn: true,
            ownsQuestion: isCurrentQuestion,
        }).catch(readApprovalProblem);
        if (opened?.kind !== 'ready') {
            setProblem({
                question: activeQuestion,
                value: opened ?? { kind: 'unavailable' },
                retryOpening: () => openSignIn(target),
            });
            return;
        }
        activeQuestion.presentation = opened;
        replace(buildTerminalConnectAuthRedirectHref({ serverUrl: opened.serverUrl }));
    };
    const signInAction = admitted ? {
        testID: 'terminal-connect-sign-in',
        label: t('server.homes.signIn'),
        onPress: () => { void openSignIn(admitted); },
    } : undefined;
    const repair = presentation?.kind === 'unavailable' ? presentation.certificateRepair : undefined;
    const repairFlight = flight.current?.question === activeQuestion ? flight.current : null;
    return {
        request: activeRequest, presentation, approvalDetails, approve, reject, isLoading: answering !== null && answering === activeQuestion, signInAction, retryApproval,
        retryPresentation: () => retry(),
        discardPresentation: () => { if (activeQuestion) discardTerminalConnectQuestion(activeQuestion); },
        certificateRepair: repair && repairFlight ? {
            ...repair,
            signal: repairFlight.controller.signal,
            async retryWithCertificate(candidate: HomeCertificateAttempt) {
                const origin = resolveHomeClientCertificateOrigin(repair.address);
                if (repairFlight.observed && flight.current === repairFlight && isCurrentQuestion()
                    && activeRequest && origin && readHomeCertificateAttempt(candidate, origin)) {
                    retry({ request: activeRequest, address: repair.address, candidate });
                    return;
                }
                await cancelHomeClientCertificateAttempt(repair.address, candidate).catch(() => {
                    log.log('[homeClientCertificate] Could not release a superseded terminal certificate trial');
                });
            },
        } : undefined,
        problem: currentProblem?.value ?? null,
    };
}
