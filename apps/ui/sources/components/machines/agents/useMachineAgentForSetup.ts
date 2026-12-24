import * as React from 'react';

import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import { useMachineAgent } from '@/agents/machineAgents/useMachineAgents';
import { readOtherMachineOwner } from '@/components/machines/setup/machineSignInScope';
import { useServerScopedMachine } from '@/sync/store/hooks';

import { projectMachineAgentForSetup } from './machineAgentPresentation';

/** The one Agent a setup form and its head show for this person. */
export function useMachineAgentForSetup(target: Readonly<{ serverId: string; machineId: string; agentId: string; definitionId?: string }>): MachineAgent | null {
    const agent = useMachineAgent(target);
    const othersMachine = useServerScopedMachine(target.serverId, target.machineId, readOtherMachineOwner) !== null;
    return React.useMemo(() => projectMachineAgentForSetup(agent, othersMachine), [agent, othersMachine]);
}
