import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { fireAndForget } from '@/utils/system/fireAndForget';

import type { AgentCollectionRow } from './agentCollectionModel';

/**
 * "Sign in" beside an Agent opens its sign-in where the person is, the composer's own sheet, not a page with a second
 * "Sign in". False while the Machine or its answer about the Agent isn't there: the caller opens the Agent's page.
 */
export function openAgentRowSignIn(row: AgentCollectionRow, input: Readonly<{
    machineAgents: readonly MachineAgent[];
    machine: Machine | null;
    serverId: string | null;
}>): boolean {
    const { machine, serverId } = input;
    const agent = input.machineAgents.find((candidate) => row.definition
        ? candidate.definitionId === row.definition.id
        : candidate.agentId === row.entry.agentId);
    if (!agent || !machine || !serverId) return false;
    fireAndForget(import('@/components/machines/agents/AgentSetupSheet').then(({ showAgentSetupSheet }) => showAgentSetupSheet({
        agent, serverId, machineId: machine.id, machineName: getMachineSentenceName(machine),
    })), { tag: 'openAgentRowSignIn' });
    return true;
}
