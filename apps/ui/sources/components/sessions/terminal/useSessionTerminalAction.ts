import * as React from 'react';

import { usePaneActionRailRightPaneHiddenByDetails } from '@/components/appShell/panes/PaneActionRailContext';

import { useAppPaneScope } from '@/components/appShell/panes/hooks/useAppPaneScope';
import type { PaneScopeState } from '@/components/appShell/panes/model/appPaneReducer';
import { parseSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { toggleEmbeddedTerminalInDockLocation } from './embeddedTerminalDocking';
import { useSessionTerminalAvailability } from './useSessionTerminalAvailability';
import { setSessionTerminalMode } from './sessionTerminalMode';
import { readSessionTerminalWorkspace } from './sessionTerminalWorkspace';

/** Only what the button shows and does: another tab, or text arriving in the terminal's own state, redraws nobody. */
function selectTerminalPaneState(scope: PaneScopeState | null) {
    return {
        rightTerminalActive: scope?.right.isOpen === true && scope.right.activeTabId === 'terminal',
        bottomTerminalActive: scope?.bottom.isOpen === true && scope.bottom.activeTabId === 'terminal',
        hasTerminals: readSessionTerminalWorkspace(scope?.bottom.tabState.terminal).tabs.length > 0,
    };
}

/** Shared workspace-shell action using the session's server-qualified terminal owners. */
export function useSessionTerminalAction(params: Readonly<{
    sessionId: string;
    scopeId: string;
    serverId?: string | null;
}>): Readonly<{ available: boolean; active: boolean; onPress: () => void }> {
    const pane = useAppPaneScope(params.scopeId, selectTerminalPaneState);
    const rightPaneHiddenByDetails = usePaneActionRailRightPaneHiddenByDetails();
    const serverId = parseSessionPaneScopeId(params.scopeId)?.address?.serverId ?? params.serverId ?? null;
    const { dockLocation, terminalEnabled } = useSessionTerminalAvailability(serverId);

    const { rightTerminalActive, bottomTerminalActive, hasTerminals } = pane.scopeState;

    const onPress = React.useCallback(() => {
        if (!terminalEnabled) return;
        if (!hasTerminals) {
            setSessionTerminalMode(params.sessionId, 'workspace_shell', serverId, pane.scopeId);
        }

        toggleEmbeddedTerminalInDockLocation({ pane, dockLocation, bottomTerminalActive,
            rightTerminalActive, rightPaneHiddenByDetails: rightPaneHiddenByDetails === true });
    }, [
        bottomTerminalActive,
        dockLocation,
        pane,
        rightTerminalActive,
        rightPaneHiddenByDetails,
        terminalEnabled,
        params.sessionId,
        serverId,
        hasTerminals,
    ]);

    const active = dockLocation === 'bottom'
        ? bottomTerminalActive
        : rightTerminalActive && !rightPaneHiddenByDetails;

    const available = terminalEnabled;
    const activeNow = terminalEnabled && active;
    return React.useMemo(() => ({ available, active: activeNow, onPress }), [available, activeNow, onPress]);
}
