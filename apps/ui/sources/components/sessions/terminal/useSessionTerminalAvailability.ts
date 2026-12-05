import * as React from 'react';

import type { FeatureDecision } from '@happier-dev/protocol';

import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { usePreferredServerIdForSession } from '@/sync/runtime/orchestration/serverScopedRpc/usePreferredServerIdForSession';
import { useLocalSetting } from '@/sync/domains/state/storage';
import { useDeviceType } from '@/utils/platform/responsive';

import type { EmbeddedTerminalDockLocation } from './embeddedTerminalDocking';

/**
 * Why the embedded terminal is unavailable, in user-actionable terms:
 * - `local`: the user turned it off in Settings → Features (they can turn it back on).
 * - `server`: the server operator has it turned off (they can enable it).
 * - `unavailable`: anything else — the server does not support or failed to report it, the build or
 *   platform excludes it, a dependency is off, or the decision is still resolving. None of those are
 *   fixed by "enabling it on the server", so no specific cause is asserted.
 */
export type TerminalDisabledReason = 'local' | 'server' | 'unavailable';

function normalizeServerId(value: string | null | undefined): string | null {
    const serverId = String(value ?? '').trim();
    return serverId || null;
}

function classifyTerminalDisabledReason(decision: FeatureDecision | null): TerminalDisabledReason | null {
    if (decision?.state === 'enabled') return null;
    if (decision?.blockedBy === 'local_policy') return 'local';
    // `server` also covers an unsupported endpoint, a misconfigured server, or a failed probe
    // (`endpoint_missing`/`misconfigured`/`probe_failed`); only an explicitly disabled feature can be
    // turned on by the operator.
    if (decision?.blockedBy === 'server' && decision.blockerCode === 'feature_disabled') return 'server';
    return 'unavailable';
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
    const terminalEnabled = decision?.state === 'enabled';
    // The daemon never decides this client gate. The decision owns the reason, so consumers pick
    // reason-specific copy from this instead of blaming the daemon.
    const terminalDisabledReason = classifyTerminalDisabledReason(decision ?? null);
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
