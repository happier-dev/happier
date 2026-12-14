import * as React from 'react';
import type { ImperativeRouter } from 'expo-router';
import { useAuth } from '@/auth/context/AuthContext';
import { focusTerminalConnectTarget, prepareTerminalConnect, resolveTerminalConnectLinkState, type TerminalConnectHomeFailure } from '@/auth/terminal/terminalConnectContinuation';
import { useConnectTerminal, type TerminalConnectSuccess } from './useConnectTerminal';
import { buildTerminalConnectAuthRedirectHref, type ParsedTerminalConnectUrl, type TerminalConnectPreAuthTargetDecision } from '@/utils/path/terminalConnectUrl';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { Modal } from '@/modal';
import { t } from '@/text';
import { clearPendingTerminalConnect } from '@/sync/domains/pending/pendingTerminalConnect';

/** One continuation for both terminal route adapters; approval remains explicit. */
export function useTerminalConnectContinuation(options: Readonly<{
    request: ParsedTerminalConnectUrl | null;
    replace: ImperativeRouter['replace'];
    onReject: () => void;
    allowLoopbackServerOverride?: boolean;
    onCaptured?: () => void;
}>) {
    const auth = useAuth();
    const { request, replace, allowLoopbackServerOverride, onCaptured } = options;
    const [preAuthTarget, setPreAuthTarget] = React.useState<TerminalConnectPreAuthTargetDecision | null>(null);
    const [failedHome, setFailedHome] = React.useState<{ request: ParsedTerminalConnectUrl; failure: TerminalConnectHomeFailure } | null>(null);
    const [preparedSignIn, setPreparedSignIn] = React.useState<{ request: ParsedTerminalConnectUrl; serverUrl: string } | null>(null);
    const linkState = resolveTerminalConnectLinkState(request);
    const requiresUpdate = linkState === 'update_required';
    const requestKey = request?.publicKeyB64Url ?? null;
    const [completed, setCompleted] = React.useState<{ requestKey: string; result: TerminalConnectSuccess } | null>(null);
    const connected = completed && (requestKey === null || completed.requestKey === requestKey) ? completed.result : null;
    const onConnected = React.useCallback((result: TerminalConnectSuccess) => {
        if (requestKey !== null) setCompleted({ requestKey, result });
    }, [requestKey]);
    const approval = useConnectTerminal({
        approvalRequest: linkState === 'ready' ? request : null,
        allowLoopbackServerOverride,
        onSuccess: onConnected,
    });
    const approve = React.useCallback(async () => { await approval.approve(); }, [approval.approve]);
    const reject = React.useCallback(() => {
        clearPendingTerminalConnect();
        options.onReject();
    }, [options.onReject]);
    React.useEffect(() => {
        if (!request || linkState !== 'ready') return;
        let cancelled = false;
        fireAndForget((async () => {
            const target = await prepareTerminalConnect(request, allowLoopbackServerOverride === true && auth.isAuthenticated);
            if (cancelled) return;
            onCaptured?.();
            setPreAuthTarget(target);
            if (auth.isAuthenticated || !target?.canNavigateToAuth) return;
            const serverUrl = await focusTerminalConnectTarget({
                request, serverUrl: target.pendingServerUrl, refreshAuth: auth.refreshFromActiveServer,
                onHomeFailure: (failure) => {
                    if (!cancelled) setFailedHome({ request, failure });
                },
            });
            if (!cancelled && serverUrl) {
                onCaptured?.();
                setPreparedSignIn({ request, serverUrl });
            }
        })().catch((error: unknown) => {
            if (!cancelled) Modal.alert(t('common.error'), error instanceof Error ? error.message : t('common.error'));
        }), { tag: 'terminalConnect.continueToAuth' });
        return () => { cancelled = true; };
    }, [allowLoopbackServerOverride, auth.isAuthenticated, auth.refreshFromActiveServer, linkState, onCaptured, request]);

    const signInAction = !auth.isAuthenticated && linkState === 'ready' && preparedSignIn && preparedSignIn.request === request
        ? {
            testID: 'terminal-connect-sign-in',
            label: t('server.homes.signIn'),
            onPress: () => replace(buildTerminalConnectAuthRedirectHref({ serverUrl: preparedSignIn.serverUrl })),
        }
        : undefined;

    const homeFailure = failedHome?.request === request ? failedHome.failure : null;
    return { ...approval, approve, reject, preAuthTarget, homeFailure, signInAction, requiresUpdate, linkState, connected };
}
