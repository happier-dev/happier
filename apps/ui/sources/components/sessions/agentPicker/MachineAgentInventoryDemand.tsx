import * as React from 'react';

import { useMachineAgents } from '@/agents/machineAgents/useMachineAgents';

/**
 * Mounted by an Agent picker only while it is open. It asks the Machine's Agent inventory owner to
 * read, so readiness is known even when no other surface has read this Machine yet. That owner
 * decides whether anything is actually read; closed pickers only observe.
 */
export const MachineAgentInventoryDemand = React.memo(function MachineAgentInventoryDemand(props: Readonly<{
    serverId: string | null;
    machineId: string | null;
}>) {
    useMachineAgents({ serverId: props.serverId, machineId: props.machineId });
    return null;
});
