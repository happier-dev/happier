import * as React from 'react';
import type { ActionExecuteResult, ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import { BrowserBridgeStatusResultV1Schema } from '@happier-dev/protocol/actions/browserBridgeActions';

import type { BrowserDaemonControlCommandSender } from '@/sync/domains/browser/control/machineRpc';

import type {
    BrowserBridgeConnectionStatus,
    BrowserTargetChoice,
    BrowserTargetControlOwner,
    BrowserTargetSwitcherProps,
} from './BrowserTargetSwitcher';

export type BrowserTargetSwitcherActionExecutor = (
    actionId: ActionId,
    input: unknown,
    context?: ActionExecutorContext,
) => Promise<ActionExecuteResult | unknown>;

export type UseBrowserTargetSwitcherPropsInput = Readonly<{
    enabled: boolean;
    machineId?: string | null;
    serverId?: string | null;
    sessionId?: string | null;
    browserSessionId: string;
    viewId?: string | null;
    initialTarget?: BrowserTargetChoice;
    initialControlOwner?: BrowserTargetControlOwner;
    onSelectTarget?: (target: BrowserTargetChoice) => void;
    executeAction?: BrowserTargetSwitcherActionExecutor;
    sendDaemonCommand?: BrowserDaemonControlCommandSender;
}>;

function unwrapBridgeStatus(raw: unknown) {
    const candidate = raw && typeof raw === 'object' && 'ok' in raw && (raw as { ok: unknown }).ok === true && 'result' in raw
        ? (raw as { result: unknown }).result
        : raw;
    const parsed = BrowserBridgeStatusResultV1Schema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
}

/**
 * Live producer for `BrowserSurfaceHost`'s `targetSwitcher` prop (BR-C4).
 *
 * Performs a single `browser.bridge.status` read when the Browser surface is open and enabled
 * (zero timers, zero idle polling when closed/hidden). Supports switching between the user's
 * signed-in browser tab group and the managed clean profile, installing the native messaging
 * host on demand, and dispatching Take control / Hand back commands through the canonical
 * daemon control transport.
 */
export function useBrowserTargetSwitcherProps(
    input: UseBrowserTargetSwitcherPropsInput,
): BrowserTargetSwitcherProps | null {
    const machineId = input.machineId?.trim() ?? '';
    const sessionId = input.sessionId?.trim() ?? '';
    const viewId = input.viewId?.trim() ?? '';
    const active = input.enabled && machineId.length > 0;

    const [bridgeStatus, setBridgeStatus] = React.useState<BrowserBridgeConnectionStatus>('disconnected');
    const [groupLabel, setGroupLabel] = React.useState<string | null>(null);
    const [selectedTarget, setSelectedTarget] = React.useState<BrowserTargetChoice>(input.initialTarget ?? 'managed');
    const [controlOwner, setControlOwner] = React.useState<BrowserTargetControlOwner>(input.initialControlOwner ?? 'agent');
    const userSelectedRef = React.useRef(false);
    const commandSeqRef = React.useRef(0);

    const runAction = React.useCallback<BrowserTargetSwitcherActionExecutor>(
        async (actionId, actionInput, context) => {
            if (input.executeAction) {
                return await input.executeAction(actionId, actionInput, context);
            }
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            return await createDefaultActionExecutor().execute(actionId, actionInput, context);
        },
        [input.executeAction],
    );

    const refreshStatus = React.useCallback(
        async (isCancelled?: () => boolean) => {
            if (!active) return;
            try {
                const raw = await runAction(
                    'browser.bridge.status',
                    { machineId },
                    {
                        surface: 'ui',
                        authority: 'present_user',
                        ...(sessionId ? { defaultSessionId: sessionId } : {}),
                        targetMachineId: machineId,
                    },
                );
                if (isCancelled?.()) return;
                const parsed = unwrapBridgeStatus(raw);
                if (!parsed) return;
                setBridgeStatus(parsed.status);
                setGroupLabel(parsed.groups?.[0]?.title ?? null);
                if (parsed.status === 'connected' && !userSelectedRef.current) {
                    setSelectedTarget('userBrowser');
                }
            } catch {
                if (isCancelled?.()) return;
                setBridgeStatus('disconnected');
            }
        },
        [active, machineId, runAction, sessionId],
    );

    React.useEffect(() => {
        if (!active) return;
        let cancelled = false;
        void refreshStatus(() => cancelled);
        return () => {
            cancelled = true;
        };
    }, [active, refreshStatus]);

    const handleSelectTarget = React.useCallback(
        (target: BrowserTargetChoice) => {
            userSelectedRef.current = true;
            setSelectedTarget(target);
            input.onSelectTarget?.(target);
        },
        [input.onSelectTarget],
    );

    const handleInstallHost = React.useCallback(() => {
        if (!active) return;
        void (async () => {
            try {
                await runAction(
                    'browser.bridge.installHost',
                    { machineId },
                    {
                        surface: 'ui',
                        authority: 'present_user',
                        ...(sessionId ? { defaultSessionId: sessionId } : {}),
                        targetMachineId: machineId,
                    },
                );
            } finally {
                await refreshStatus();
            }
        })();
    }, [active, machineId, refreshStatus, runAction, sessionId]);

    const handleTakeControl = React.useCallback(() => {
        setControlOwner('human');
        if (input.sendDaemonCommand && viewId) {
            commandSeqRef.current += 1;
            void input.sendDaemonCommand({
                kind: 'takeControl',
                commandId: `ui-take-control-${commandSeqRef.current}`,
                browserSessionId: input.browserSessionId,
                viewId,
            });
        }
    }, [input.browserSessionId, input.sendDaemonCommand, viewId]);

    const handleHandBack = React.useCallback(() => {
        setControlOwner('agent');
        if (input.sendDaemonCommand && viewId) {
            commandSeqRef.current += 1;
            void input.sendDaemonCommand({
                kind: 'handBack',
                commandId: `ui-hand-back-${commandSeqRef.current}`,
                browserSessionId: input.browserSessionId,
                viewId,
            });
        }
    }, [input.browserSessionId, input.sendDaemonCommand, viewId]);

    return React.useMemo<BrowserTargetSwitcherProps | null>(() => {
        if (!active) return null;
        return {
            selectedTarget,
            extensionConnected: bridgeStatus === 'connected',
            bridgeStatus,
            controlOwner,
            groupLabel,
            onSelectTarget: handleSelectTarget,
            onInstallHost: handleInstallHost,
            onTakeControl: handleTakeControl,
            onHandBack: handleHandBack,
        };
    }, [
        active,
        bridgeStatus,
        controlOwner,
        groupLabel,
        handleHandBack,
        handleInstallHost,
        handleSelectTarget,
        handleTakeControl,
        selectedTarget,
    ]);
}
