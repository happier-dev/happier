import * as React from 'react';

import { randomUUID } from '@/platform/randomUUID';
import type { AgentId } from '@/agents/catalog/catalog';
import type { ProviderLocalAuthLaunch } from '@/agents/providers/shared/providerLocalAuthPlugin';
import type { ProviderAuthenticationState } from './useProviderAuthenticationState';

export function useProviderAuthenticationLaunch(
    providerId: AgentId | null,
    serverId: string | null,
    state: ProviderAuthenticationState,
) {
    const { machineId, machineHomeDir, canLaunchAuth, authLaunches } = state;
    const [selection, setSelection] = React.useState<{
        attemptId: string;
        providerId: AgentId;
        serverId: string | null;
        machineId: string;
        machineHomeDir: string | null;
        authLaunch: ProviderLocalAuthLaunch;
    } | null>(null);
    const active = selection?.providerId === providerId
        && selection.serverId === serverId && selection.machineId === machineId ? selection : null;

    React.useEffect(() => {
        if (selection && !active) setSelection(null);
    }, [active, selection]);

    const select = React.useCallback((kind: ProviderLocalAuthLaunch['kind']) => {
        if (!canLaunchAuth || !providerId || !machineId) return false;
        const authLaunch = authLaunches.find((launch) => launch.kind === kind);
        if (!authLaunch) return false;
        setSelection({ attemptId: randomUUID(), providerId, serverId, machineId, machineHomeDir, authLaunch });
        return true;
    }, [authLaunches, canLaunchAuth, machineHomeDir, machineId, providerId, serverId]);
    const clear = React.useCallback(() => setSelection(null), []);
    return { active, select, clear };
}
