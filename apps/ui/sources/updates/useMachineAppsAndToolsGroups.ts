import * as React from 'react';

import { selectMachineAgentUpdateFacts, useMachineAgentsByMachine, type MachineAgentUpdateFact } from '@/agents/machineAgents/useMachineAgents';
import type { MachineAgentsSnapshot } from '@/agents/machineAgents/machineAgentInventoryStore';
import { useMachinePresetUpdatePage } from '@/components/machines/setup/useMachinePresetUpdates';
import type { StoreUpdatesView } from '@/components/store/updates/storeUpdatesModel';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { Machine } from '@/sync/domains/state/storageTypes';

import { buildMachineUpdateGroups } from './buildMachineUpdateGroups';
import { useMachinesCapabilitySnapshots } from './machineCapabilitySnapshots';
import { useMachineUpdateRuns } from './machineUpdateRuns';
import { useHomeGuestCliFacts } from './useHomeGuestCliFacts';

type AgentFacts = Readonly<{ agents: readonly MachineAgentUpdateFact[]; checked: boolean }>;

function selectAgentFacts(snapshot: MachineAgentsSnapshot, previous: AgentFacts | undefined, online: boolean): AgentFacts {
    const agents = selectMachineAgentUpdateFacts(snapshot, previous?.agents, online);
    const checked = snapshot.lastCheckedAt !== null && (snapshot.status === 'ready' || snapshot.status === 'offline');
    return previous?.agents === agents && previous.checked === checked ? previous : { agents, checked };
}

/** The fleet and its Security destination consume the same placements and pending items. */
export function useMachineAppsAndToolsGroups(input: Readonly<{
    serverId: string;
    machines: readonly Machine[];
    machineIds: readonly string[];
    accountScope: ServerAccountScope | null;
    binding: ServerCredentialAccountScopeBinding | null;
    observationAccountId: string | undefined;
    storeUpdates: StoreUpdatesView;
    storeInventoryPartial?: boolean;
}>) {
    const { serverId, machines, machineIds, accountScope, binding, observationAccountId, storeUpdates, storeInventoryPartial } = input;
    const runs = useMachineUpdateRuns(accountScope);
    const snapshots = useMachinesCapabilitySnapshots(serverId, machineIds, observationAccountId, { ignoreCheckTimes: true });
    const agents = useMachineAgentsByMachine({ serverId, machineIds, load: false, accountLifetime: binding }, selectAgentFacts);
    const presets = useMachinePresetUpdatePage({ serverId, machineIds, active: machineIds.length > 0, accountBinding: binding });
    const home = useHomeGuestCliFacts(serverId);
    const { groups } = React.useMemo(() => {
        const agentInventoryChecked = new Set<string>();
        const machineAgents = new Map<string, readonly MachineAgentUpdateFact[]>();
        for (const [id, facts] of agents) {
            machineAgents.set(id, facts.agents);
            if (facts.checked) agentInventoryChecked.add(id);
        }
        const presetUpdates = new Map(machineIds.map((id, index) => [id, presets[index]!.facts]));
        return buildMachineUpdateGroups({
            accountScope, storeUpdates, storeInventoryPartial, enrolledOnly: true, machines,
            thisMachineId: null, thisComputerItem: null, runs, machineAgents, agentInventoryChecked, snapshots, home, presetUpdates,
        });
    }, [agents, home, machineIds, machines, presets, runs, accountScope, snapshots, storeInventoryPartial, storeUpdates]);
    return groups;
}
