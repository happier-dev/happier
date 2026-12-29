import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import { getResolvedContributionRegistry } from '@/plugins/projection/registry/builtIn/snapshot';
import { BUILT_IN_INSTALLABLES_REGISTRY } from '@happier-dev/protocol/installables';
import type { InstallablesRegistry } from '@happier-dev/protocol/installables';

import { CHECKLIST_IDS, resumeChecklistId, type ChecklistId } from './checklistIds';
import type { CapabilityDetectRequest } from './types';
import { createInstallableCapabilityRequests } from './registry/installables';

type AgentRegistryChecklistSnapshot = Pick<ResolvedContributionRegistry, 'agents' | 'agentDefinitionsById'>;

function createCliAgentRequests(
    agentRegistrySnapshot: AgentRegistryChecklistSnapshot,
): CapabilityDetectRequest[] {
    return agentRegistrySnapshot.agents.map((entry) => ({
        id: `cli.${entry.id}`,
    }));
}

function mergeChecklistContributions(
    base: Record<ChecklistId, CapabilityDetectRequest[]>,
    agentRegistrySnapshot: AgentRegistryChecklistSnapshot,
): Record<ChecklistId, CapabilityDetectRequest[]> {
    const next: Record<ChecklistId, CapabilityDetectRequest[]> = { ...base };

    for (const [agentId, contribution] of agentRegistrySnapshot.agentDefinitionsById) {
        if (contribution.richDefinition?.definition.catalog?.resumeChecklist?.includeLoginStatus !== true) {
            continue;
        }

        const checklistId = resumeChecklistId(agentId);
        next[checklistId] = [
            ...(next[checklistId] ?? []),
            { id: `cli.${agentId}`, params: { includeLoginStatus: true } },
        ];
    }

    return next;
}

export function createCapabilityChecklists(
    installablesRegistry: Pick<InstallablesRegistry, 'descriptors'> = BUILT_IN_INSTALLABLES_REGISTRY,
    agentRegistrySnapshot: AgentRegistryChecklistSnapshot = getResolvedContributionRegistry(),
): Record<ChecklistId, CapabilityDetectRequest[]> {
    const cliAgentRequests = createCliAgentRequests(agentRegistrySnapshot);
    const installableDependencyRequests = createInstallableCapabilityRequests(installablesRegistry);
    const baseChecklists: Record<ChecklistId, CapabilityDetectRequest[]> = {
        [CHECKLIST_IDS.NEW_SESSION]: [
            ...cliAgentRequests,
            { id: 'tool.tmux' },
            { id: 'tool.windowsTerminal' },
            { id: 'tool.executionRuns' },
        ],
        [CHECKLIST_IDS.MACHINE_DETAILS]: [
            ...cliAgentRequests,
            { id: 'tool.tmux' },
            { id: 'tool.windowsTerminal' },
            { id: 'tool.executionRuns' },
            ...installableDependencyRequests,
        ],
    };

    for (const entry of agentRegistrySnapshot.agents) {
        baseChecklists[resumeChecklistId(entry.id)] = [];
    }

    return mergeChecklistContributions(baseChecklists, agentRegistrySnapshot);
}
