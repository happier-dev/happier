import * as React from 'react';
import type { ImperativeRouter } from 'expo-router';
import { ACCOUNT_TERMINALS_APPROVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { useAuth } from '@/auth/context/AuthContext';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { resolveHomeEnrollmentTransport, type HomeEnrollmentTransport } from '@/auth/enrollment/homeEnrollmentTransport';
import { TerminalApprovalRefusal, type AuthApproveOutcome } from '@/auth/flows/approve';
import { approveTerminalPairing, resolveTerminalPairingCurrentness } from '@/auth/terminal/approveTerminalPairing';
import { resolveTerminalApprovalTarget } from '@/auth/terminal/resolveTerminalApprovalTarget';
import {
    clearTerminalConnectPresentation,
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
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { readHomeTransportFailure } from '@/sync/http/client';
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
    onReject: () => void;
    allowLoopbackServerOverride?: boolean;
    onCaptured?: () => void;
    inputReady?: boolean;
    allowRetained?: boolean;
    initialPresentation?: TerminalConnectPresentation;
}>) {
    const auth = useAuth();
    const { request, replace, allowLoopbackServerOverride, onCaptured, inputReady = true, allowRetained, initialPresentation } = options;
    const entry = { refreshAuth: auth.refreshFromActiveServer, isAuthenticated: auth.isAuthenticated, onCaptured };
    const entryOptions = React.useRef(entry);
    entryOptions.current = entry;
    const handoffRequest = React.useRef<ParsedTerminalConnectUrl | null>(null);
    const [attempt, retryPresentation] = React.useReducer((value: number) => value + 1, 0);
    const flight = React.useRef<{
        request: ParsedTerminalConnectUrl | null; attempt: number; work: Promise<TerminalConnectPresentation>;
    } | null>(null);
    const [read, setRead] = React.useState<{ request: ParsedTerminalConnectUrl | null; attempt: number; presentation: TerminalConnectPresentation } | null>(null);
    React.useEffect(() => {
        if (!inputReady || (initialPresentation && attempt === 0)) return;
        const entry = entryOptions.current;
        if (flight.current?.request !== request || flight.current?.attempt !== attempt) {
            const handoff = attempt === 0 && allowRetained ? takeTerminalConnectRouteHandoff() : null;
            if (handoff) handoffRequest.current = handoff.request;
            const resumed = handoff?.presentation ?? (attempt === 0 && allowRetained && request ? readTerminalConnectPresentation(request) : null);
            const source = request ?? handoffRequest.current;
            const work = resumed ? Promise.resolve(resumed) : resolveTerminalConnectLinkState(source, {
                ...entry, allowLoopbackServerOverride,
            });
            flight.current = { request, attempt, work };
        }
        let current = true;
        void flight.current.work.then(presentation => {
            if (!current) return;
            if (presentation.kind === 'ready') retainTerminalConnectPresentation(presentation);
            setRead({ request, attempt, presentation });
        });
        return () => { current = false; };
    }, [allowLoopbackServerOverride, allowRetained, attempt, initialPresentation, inputReady, request]);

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
            const resolution = await resolveHomeEnrollmentTransport(target.descriptor, target.transportOptions);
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

    const approvalDetails: TerminalConnectApprovalDetails = details && details.admitted === admitted
        && details.credentialScopeKey === credentialScopeKey ? details.value : { kind: 'loading' };
    const [isLoading, setIsLoading] = React.useState(false);
    const approving = React.useRef(false);

    const approve = async () => {
        if (!admitted || approving.current || approvalDetails.kind !== 'ready') return;
        const { approval, close } = approvalDetails;
        approving.current = true;
        setIsLoading(true);
        setProblem(null);
        try {
            const parsed = admitted.request;
            const activeScope = captureActiveServerAccountScopeLifetime();
            const scope = activeScope?.scope.accountId === parseToken(approval.targetCredentials.token)
                && activeScope.scope.serverId === resolveServerProfileScopeIdForIdentifier(approval.target.homeServerIdentityId)
                ? activeScope : null;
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
                resolvePostAuthLanding({ replace, revealHome: options.revealHome, terminalApproval: { result, scope } });
            }
        } catch (error) {
            if (!approval.signal.aborted) setProblem({ admitted, value: readApprovalProblem(error) });
        } finally {
            close();
            approving.current = false;
            setIsLoading(false);
        }
    };

    const reject = () => {
        clearTerminalConnectPresentation();
        options.onReject();
    };

    const signInAction = admitted ? {
        testID: 'terminal-connect-sign-in',
        label: t('server.homes.signIn'),
        onPress: () => replace(buildTerminalConnectAuthRedirectHref({ serverUrl: admitted.serverUrl })),
    } : undefined;
    return {
        presentation, approvalDetails, approve, reject, isLoading, signInAction, retryApprovalDetails, retryPresentation,
        problem: problem?.admitted === admitted ? problem.value : null,
    };
}
