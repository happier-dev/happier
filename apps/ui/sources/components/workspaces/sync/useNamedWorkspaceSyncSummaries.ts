import * as React from 'react';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { readManagedLaunchName } from '@/components/approvals/approvalReferenceReading';
import { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { useWorkspaceSyncRelationshipSummariesWithCensus } from '@/sync/domains/sessionHandoff/useWorkspaceSyncRelationshipSummaries';
import type { WorkspaceSyncRelationshipEndpoint, WorkspaceSyncRelationshipSummary } from '@/sync/domains/sessionHandoff/workspaceSyncRelationshipModel';

const NO_HOMES: readonly string[] = [];

/** The set's links for a surface that names their computers: a folder on a server or cloud computer reads as that computer. */
export function useNamedWorkspaceSyncSummaries(workspaceRefId?: string | null, serverId?: string) {
    const { summaries, ...source } = useWorkspaceSyncRelationshipSummariesWithCensus(workspaceRefId, serverId);
    const managedHomeKey = [...new Set(summaries.flatMap(summary => [summary.alpha.workspaceRef, summary.beta.workspaceRef])
        .flatMap(ref => ref && isManagedWorkspaceRefV2(ref) ? [ref.serverId] : []))].sort().join('\u0000');
    const managedHomes = React.useMemo(() => managedHomeKey ? managedHomeKey.split('\u0000') : NO_HOMES, [managedHomeKey]);
    const { machinesByServerId } = useManagedMachineInventory(managedHomes);
    const namedSummaries = React.useMemo<readonly WorkspaceSyncRelationshipSummary[]>(() => {
        if (managedHomes.length === 0) return summaries;
        const named = (endpoint: WorkspaceSyncRelationshipEndpoint) => {
            const ref = endpoint.workspaceRef;
            if (!ref || !isManagedWorkspaceRefV2(ref)) return endpoint;
            const name = readManagedLaunchName(machinesByServerId[ref.serverId]?.find(machine => machine.id === ref.managedId));
            return name ? { ...endpoint, machineName: name } : endpoint;
        };
        return summaries.map(summary => ({ ...summary, alpha: named(summary.alpha), beta: named(summary.beta) }));
    }, [managedHomes, machinesByServerId, summaries]);
    return { summaries: namedSummaries, ...source };
}
