import * as React from 'react';

import { MACHINES_ADD_ROUTE } from '@/components/settings/machines/collection/machineCollectionModel';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { AgentAdministrationCatalog } from '../collection/useAgentAdministrationCatalog';
import { useOpenAgentAuthoringSession, type AgentAuthoringIntent } from './agentAuthoringSession';

/**
 * An "ask an agent" entry in Agents settings. It is available when the Account has a machine to
 * run a session on; otherwise opening it goes to machine setup, so the entry is never a dead tap.
 */
export function useAgentAuthoringEntry(
    catalog: Pick<AgentAdministrationCatalog, 'targetSelection' | 'executionTarget'>,
    homeBinding?: ServerAccountScopeLifetime | null,
) {
    const router = useRouter();
    const available = catalog.targetSelection.candidates.length > 0;
    const target = catalog.executionTarget
        ? { serverId: catalog.executionTarget.serverId, machineId: catalog.executionTarget.machine.id }
        : null;
    const stableTarget = React.useMemo(() => target, [target?.serverId, target?.machineId]);
    const openSession = useOpenAgentAuthoringSession(stableTarget, homeBinding);
    const open = React.useCallback((intent: AgentAuthoringIntent) => {
        if (available) {
            openSession(intent);
            return;
        }
        router.push(MACHINES_ADD_ROUTE as never);
    }, [available, openSession, router]);
    return { available, open } as const;
}
