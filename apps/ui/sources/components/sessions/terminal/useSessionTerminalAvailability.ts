import * as React from 'react';

import type { FeatureDecision } from '@happier-dev/protocol/features/decision';

import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useDeviceType } from '@/utils/platform/responsive';

/**
 * Terminal lab B1: the session terminal lives in the bottom pane; a phone shows it as the
 * session's Terminal page (the cockpit destination). "Open in Details" is a per-tab move.
 */
export function resolveSessionTerminalDockLocation(deviceType: string | null | undefined): 'sidebar' | 'bottom' {
    return deviceType === 'phone' ? 'sidebar' : 'bottom';
}

export type TerminalDisabledReason =
    | 'terminal_disabled_local'
    | 'terminal_disabled_server'
    | 'terminal_disabled_unavailable';

function classifyTerminalDisabledReason(decision: FeatureDecision | null): TerminalDisabledReason | null {
    if (decision?.state === 'enabled') return null;
    if (decision?.blockedBy === 'local_policy') return 'terminal_disabled_local';
    // The feature engine uses feature_disabled for a false or unreported enabled bit.
    if (decision?.blockedBy === 'server' && decision.blockerCode === 'feature_disabled') return 'terminal_disabled_server';
    return 'terminal_disabled_unavailable';
}

export function useSessionTerminalAvailability(serverId?: string | null): Readonly<{
    deviceType: string | null | undefined;
    terminalEnabled: boolean;
    terminalDecisionPending: boolean;
    terminalDisabledReason: TerminalDisabledReason | null;
    dockLocation: 'sidebar' | 'bottom';
    sidebarTabAvailable: boolean;
}> {
    const deviceType = useDeviceType();
    const decision = useFeatureDecision('terminal.embeddedPty', serverId ? { scopeKind: 'spawn', serverId } : undefined);
    const terminalDisabledReason = classifyTerminalDisabledReason(decision);
    const terminalEnabled = terminalDisabledReason === null;
    const terminalDecisionPending = decision === null;

    return React.useMemo(() => {
        const dockLocation = resolveSessionTerminalDockLocation(deviceType);

        return {
            deviceType,
            terminalEnabled,
            terminalDecisionPending,
            terminalDisabledReason,
            dockLocation,
            sidebarTabAvailable: terminalEnabled && dockLocation === 'sidebar',
        };
    }, [deviceType, terminalEnabled, terminalDisabledReason, terminalDecisionPending]);
}
