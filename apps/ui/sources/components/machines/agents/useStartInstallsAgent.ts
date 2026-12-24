import { isHomeMadeMachineOfAccount } from '@happier-dev/protocol/machines/managed/homeCreationV1';

import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import { useManagedEnrolledMachine } from '@/components/settings/machines/managed/useManagedEnrolledMachine';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { resolveAgentSessionStartBlock } from './machineAgentPresentation';

/** A computer the Home made for this person starts without their Agents, so a start there installs a missing one. */
export function useStartInstallsAgent(input: Readonly<{
    agent: MachineAgent | null;
    machine: Pick<Machine, 'id' | 'managedMachineRef'> | null;
    serverId: string | null;
    accountId: string | null;
}>): boolean {
    const { agent, machine, accountId } = input;
    const homeId = machine?.managedMachineRef?.homeId;
    const asks = homeId !== undefined && accountId !== null && resolveAgentSessionStartBlock(agent) === 'notInstalled';
    const managed = useManagedEnrolledMachine({ serverId: input.serverId ?? '', enrolledMachineId: asks ? machine?.id : undefined }).machine;
    return Boolean(asks && machine && managed && isHomeMadeMachineOfAccount(managed, { homeId, enrolledMachineId: machine.id, accountId }));
}
