import * as React from 'react';

import type { FeatureDecision } from '@happier-dev/protocol';

import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { useDeviceType } from '@/utils/platform/responsive';

import type { EmbeddedTerminalDockLocation } from './embeddedTerminalDocking';

export type TerminalDisabledReason =
    | 'terminal_disabled_local'
    | 'terminal_disabled_server'
    | 'terminal_disabled_unavailable';

function normalizeServerId(value: string | null | undefined): string | null {
    const serverId = String(value ?? '').trim();
    return serverId || null;
}

function classifyTerminalDisabledReason(decision: FeatureDecision | null): TerminalDisabledReason | null {
    if (decision?.state === 'enabled') return null;
    if (decision?.blockedBy === 'local_policy') return 'terminal_disabled_local';
    // The feature engine uses feature_disabled for a false or unreported enabled bit.
    if (decision?.blockedBy === 'server' && decision.blockerCode === 'feature_disabled') return 'terminal_disabled_server';
    return 'terminal_disabled_unavailable';
}

export function useSessionTerminalAvailability(scope?: Readonly<{ sessionId?: string; serverId?: string | null }>): Readonly<{
    deviceType: string | null | undefined;
    terminalEnabled: boolean;
    terminalDisabledReason: TerminalDisabledReason | null;
    dockLocation: EmbeddedTerminalDockLocation;
    sidebarTabAvailable: boolean;
}> {
    const deviceType = useDeviceType();
    const preferredServerId = usePreferredServerIdForSession(scope?.sessionId ?? '');
    const serverId = normalizeServerId(scope?.serverId) ?? preferredServerId;
    const decision = useFeatureDecision(
        'terminal.embeddedPty',
        serverId ? { scopeKind: 'spawn', serverId } : undefined,
    );
    const terminalDisabledReason = classifyTerminalDisabledReason(decision);
    const terminalEnabled = terminalDisabledReason === null;
    const dockLocationRaw = useLocalSetting('embeddedTerminalDockLocation');

    return React.useMemo(() => {
        const dockLocation =
            deviceType === 'phone'
                ? 'sidebar'
                : normalizeEmbeddedTerminalDockLocation(dockLocationRaw);

        return {
            deviceType,
            terminalEnabled,
            terminalDisabledReason,
            dockLocation,
            sidebarTabAvailable: terminalEnabled && dockLocation === 'sidebar',
        };
    }, [deviceType, dockLocationRaw, terminalEnabled, terminalDisabledReason]);
}

function normalizeEmbeddedTerminalDockLocation(
    value: string | null | undefined,
): EmbeddedTerminalDockLocation {
    return value === 'bottom' || value === 'details' ? value : 'sidebar';
}
