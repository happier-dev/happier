import * as React from 'react';
import type { ActionExecuteResult, ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import { BrowserBridgeStatusResultV1Schema } from '@happier-dev/protocol/actions/browserBridgeActions';

import type {
    BrowserBridgeConnectionStatus,
    BrowserTargetChoice,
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
    initialTarget?: BrowserTargetChoice;
    onSelectTarget?: (target: BrowserTargetChoice) => void;
    executeAction?: BrowserTargetSwitcherActionExecutor;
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
 * host on demand. Who controls the page is not this producer's: the presence capsule
 * (`BrowserShellPresence`) projects it from the daemon or in-app controller and owns Take control /
 * Hand back, so the header never claims an owner a page does not have.
 */
export function useBrowserTargetSwitcherProps(
    input: UseBrowserTargetSwitcherPropsInput,
): BrowserTargetSwitcherProps | null {
    const machineId = input.machineId?.trim() ?? '';
    const sessionId = input.sessionId?.trim() ?? '';
    const active = input.enabled && machineId.length > 0;

    const [bridgeStatus, setBridgeStatus] = React.useState<BrowserBridgeConnectionStatus>('disconnected');
    const [groupLabel, setGroupLabel] = React.useState<string | null>(null);
    const [selectedTarget, setSelectedTarget] = React.useState<BrowserTargetChoice>(input.initialTarget ?? 'managed');
    const userSelectedRef = React.useRef(false);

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

    return React.useMemo<BrowserTargetSwitcherProps | null>(() => {
        if (!active) return null;
        return {
            selectedTarget,
            extensionConnected: bridgeStatus === 'connected',
            bridgeStatus,
            groupLabel,
            onSelectTarget: handleSelectTarget,
            onInstallHost: handleInstallHost,
        };
    }, [
        active,
        bridgeStatus,
        groupLabel,
        handleInstallHost,
        handleSelectTarget,
        selectedTarget,
    ]);
}
