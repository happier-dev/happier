import * as React from 'react';

import { useBrowserBridgeStatus, type BrowserBridgeActionExecutor } from '../tabGroups/useBrowserBridgeStatus';
import type {
    BrowserTargetChoice,
    BrowserTargetSwitcherProps,
} from './BrowserTargetSwitcher';

export type UseBrowserTargetSwitcherPropsInput = Readonly<{
    enabled: boolean;
    machineId?: string | null;
    serverId?: string | null;
    sessionId?: string | null;
    initialTarget?: BrowserTargetChoice;
    onSelectTarget?: (target: BrowserTargetChoice) => void;
    executeAction?: BrowserBridgeActionExecutor;
}>;

/**
 * Live producer for `BrowserSurfaceHost`'s `targetSwitcher` prop (BR-C4).
 *
 * Supports switching between the user's signed-in browser tab group and the managed clean profile, installing the
 * native messaging host on demand. The bridge's facts are `useBrowserBridgeStatus`'s. Who controls the page is not
 * this producer's: the presence capsule (`BrowserShellPresence`) projects it from the daemon or in-app controller and
 * owns Take control / Hand back, so the header never claims an owner a page does not have.
 */
export function useBrowserTargetSwitcherProps(
    input: UseBrowserTargetSwitcherPropsInput,
): BrowserTargetSwitcherProps | null {
    const sessionId = input.sessionId?.trim() ?? '';
    const { active, automationAvailable, bridge, installHost } = useBrowserBridgeStatus(input);
    const [selectedTarget, setSelectedTarget] = React.useState<BrowserTargetChoice>(input.initialTarget ?? 'managed');
    const handleSelectTarget = React.useCallback(
        (target: BrowserTargetChoice) => {
            setSelectedTarget(target);
            input.onSelectTarget?.(target);
        },
        [input.onSelectTarget],
    );

    return React.useMemo<BrowserTargetSwitcherProps | null>(() => {
        if (!active) return null;
        return {
            selectedTarget,
            extensionConnected: bridge?.status === 'connected',
            extensionAutomationAvailable: automationAvailable,
            bridgeStatus: bridge?.status ?? 'disconnected',
            browserName: bridge?.browserName,
            group: bridge?.groups?.find((group) => group.sessionId === sessionId) ?? null,
            session: sessionId ? { id: sessionId, serverId: input.serverId?.trim() || null } : null,
            onSelectTarget: handleSelectTarget,
            onInstallHost: installHost,
        };
    }, [active, automationAvailable, bridge, handleSelectTarget, input.serverId, installHost, selectedTarget, sessionId]);
}
