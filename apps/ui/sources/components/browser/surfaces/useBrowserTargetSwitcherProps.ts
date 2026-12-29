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
    browserSessionId?: string | null;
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
    const browserSessionId = input.browserSessionId?.trim() ?? '';
    const { active, automationAvailable, bridge, presentation } = useBrowserBridgeStatus(input);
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
        const groups = bridge?.groups;
        const sameSession = !browserSessionId && sessionId ? groups?.filter(group => group.sessionId === sessionId) : undefined;
        const group = browserSessionId ? groups?.find(candidate => candidate.browserSessionId === browserSessionId)
            : sameSession?.length === 1 ? sameSession[0] : undefined;
        return {
            selectedTarget,
            extensionConnected: presentation.kind === 'connected',
            extensionAutomationAvailable: automationAvailable,
            bridgePresentation: presentation,
            browserName: bridge?.browserName,
            group: group ?? null,
            session: sessionId ? { id: sessionId, serverId: input.serverId?.trim() || null } : null,
            onSelectTarget: handleSelectTarget,
        };
    }, [active, automationAvailable, bridge, browserSessionId, handleSelectTarget, input.serverId, presentation, selectedTarget, sessionId]);
}
