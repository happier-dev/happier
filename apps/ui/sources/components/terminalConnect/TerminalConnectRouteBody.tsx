import * as React from 'react';
import { useAuth } from '@/auth/context/AuthContext';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useTerminalConnectContinuation } from '@/hooks/session/useTerminalConnectContinuation';
import { createHomeCertificateRepairAction } from '@/components/homes/add/homeCertificateRepairAction';
import { describeHomeCertificateFailure } from '@/components/homes/add/homeClientCertificatePresentation';
import type { TerminalConnectDeclineOutcome } from '@/auth/terminal/declineTerminalConnect';
import { clearTerminalConnectPresentation, type TerminalConnectPresentation } from '@/auth/terminal/terminalConnectContinuation';
import type { ParsedTerminalConnectUrl } from '@/utils/path/terminalConnectUrl';
import { t } from '@/text';
import { useConnectFamilyGoHome } from '@/components/connectFamily/useConnectFamilyGoHome';
import { resolveHomeDisplayNameForServerIdentity, resolveLinkedHomeDisplayAddress } from '@/components/settings/server/homeDisplayName';
import { TerminalConnectSurface } from './TerminalConnectSurface';
import { terminalLinkProblemMessage } from './terminalLinkProblem';

const testID = 'terminal-connect-surface';

export function TerminalConnectNativeOpenRecovery() {
    const router = useDestinationRouter();
    const revealHome = useConnectFamilyGoHome();
    return <TerminalConnectSurface testID={testID} state={terminalLinkProblemMessage({
        linkState: 'native_direct',
        signedIn: true,
        navigate: router.replace,
        onHome: revealHome,
    })} />;
}

export function TerminalConnectRouteBody(props: Readonly<{
    request: ParsedTerminalConnectUrl | null;
    inputReady?: boolean;
    allowRetained?: boolean;
    allowLoopbackServerOverride?: boolean;
    onCaptured?: () => void;
    initialPresentation?: TerminalConnectPresentation;
    onScan?: () => void;
}>) {
    const router = useDestinationRouter();
    const auth = useAuth();
    const [declined, setDeclined] = React.useState<TerminalConnectDeclineOutcome | null>(null);
    const revealHome = useConnectFamilyGoHome();
    const goHome = () => {
        clearTerminalConnectPresentation();
        revealHome();
    };
    const connection = useTerminalConnectContinuation({
        ...props, replace: router.replace, revealHome, onReject: setDeclined,
    });
    const admission = connection.presentation;
    const details = connection.approvalDetails;
    const approvalProblem = connection.problem ?? (details.kind === 'error' ? details.problem : null);
    const problem = declined === 'already_completed' ? { kind: 'used' as const }
        : declined ? { kind: 'declined' as const, code: declined } : approvalProblem ?? admission;
    if (problem && problem.kind !== 'ready') {
        const state = terminalLinkProblemMessage({
            linkState: problem.kind,
            signedIn: auth.isAuthenticated,
            navigate: router.replace,
            homeFailure: 'homeFailure' in problem ? problem.homeFailure : undefined,
            serverUrl: 'serverUrl' in problem ? problem.serverUrl : admission?.kind === 'ready' ? admission.serverUrl : undefined,
            code: 'code' in problem ? problem.code : undefined,
            reason: 'reason' in problem ? problem.reason : undefined,
            onScan: props.onScan ? () => {
                clearTerminalConnectPresentation();
                props.onScan?.();
            } : undefined,
            onHome: goHome,
            onRetry: approvalProblem ? connection.retryApprovalDetails : connection.retryPresentation,
        });
        const repair = connection.certificateRepair;
        if (state.kind === 'message' && repair && !declined) {
            const certificateProblem = describeHomeCertificateFailure(repair.failure.code);
            return <TerminalConnectSurface testID={testID} state={{
                ...state,
                title: certificateProblem?.title ?? state.title,
                description: `${repair.address}\n${certificateProblem?.body ?? state.description ?? ''}`,
                action: createHomeCertificateRepairAction(repair, 'terminal-connect-use-client-certificate') ?? state.action,
            }} />;
        }
        return <TerminalConnectSurface testID={testID} state={state} />;
    }

    if (!admission || admission.kind !== 'ready') {
        return <TerminalConnectSurface testID={testID} state={{ kind: 'message', title: t('terminal.checkingLink'), loading: true }} />;
    }

    if (!auth.isAuthenticated || details.kind === 'needs_sign_in') {
        return <TerminalConnectSurface testID={testID} state={{
            kind: 'sign-in',
            action: connection.signInAction,
            homeUrl: resolveLinkedHomeDisplayAddress({
                homeServerIdentityId: admission.request.serverIdentityId,
                claimedUrl: admission.serverUrl,
                contactedUrl: admission.contactedUrl,
            }),
            machineName: admission.request.machineName,
            onReject: connection.reject,
        }} />;
    }
    if (details.kind !== 'ready') {
        return <TerminalConnectSurface testID={testID} state={{ kind: 'message', title: t('terminal.checkingLink'), loading: true }} />;
    }
    const { target } = details.approval;
    const destination = target.authenticatedCredentialDestination;
    const contactedUrl = destination?.kind === 'https' ? destination.applicationUrl : undefined;
    return <TerminalConnectSurface testID={testID} state={{
        kind: 'approval',
        isLoading: connection.isLoading,
        storageMode: details.storageMode,
        homeUrl: resolveLinkedHomeDisplayAddress({
            homeServerIdentityId: target.homeServerIdentityId, claimedUrl: details.homeUrl, contactedUrl,
        }),
        homeName: (admission.request.serverIdentityId
            ? resolveHomeDisplayNameForServerIdentity(admission.request.serverIdentityId) : null)
            // Reached directly, the Home has no checked address to stand in for its name.
            ?? (contactedUrl ? null : t('settingsAccount.thisHomeTitle')),
        machineName: admission.request.machineName,
        onApprove: connection.approve,
        onReject: connection.reject,
    }} />;
}
