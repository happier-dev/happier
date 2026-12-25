import * as React from 'react';
import { findMachineAgentInventoryItemForTargetV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { BackendTargetKeyV2Schema, parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { projectMachineAgentForAuthoredSelection, projectMachineAgentForOwnModels } from './machineAgentModel';
import { useObservedMachineAgents } from './useMachineAgents';

/**
 * True only while the Machine has answered that this Agent needs a sign-in it does not have, with the sign-in chosen
 * here. An open question (not checked, checking, out of date) is not an answer. Observes; never starts a check.
 */
export function useObservedAgentNeedsSignIn(input: Readonly<{
    serverId: string | null | undefined;
    machineId: string | null | undefined;
    agentTargetKey: string;
    connectedServices: ConnectedServiceBindingsV2 | null | undefined;
}>): boolean {
    const { agents } = useObservedMachineAgents({ serverId: input.serverId, machineId: input.machineId });
    return React.useMemo(() => {
        if (agents.length === 0 || !BackendTargetKeyV2Schema.safeParse(input.agentTargetKey).success) return false;
        const agent = findMachineAgentInventoryItemForTargetV1(agents, parseBackendTargetKeyV2(input.agentTargetKey));
        const projected = projectMachineAgentForAuthoredSelection(agent ?? null, { connectedServices: input.connectedServices });
        // An own connection can start the Agent; its own models still need the sign-in.
        const own = projected && projectMachineAgentForOwnModels(projected);
        return own?.state === 'needsSignIn';
    }, [agents, input.agentTargetKey, input.connectedServices]);
}
