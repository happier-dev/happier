import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { useMachineField } from '@/sync/store/hooks';
import { getServerProfileById, isServerProfilePersonalHomeBootstrapCompleted } from '@/sync/domains/server/serverProfiles';

/** Only a confirmed Home placement is presented to the Machine's custodian. */
export function useMachineHostsHome(serverId: string | null, machineId: string, isCustodian: boolean): boolean {
    useServerProfilesGeneration();
    const thisComputer = useThisComputerMachineId() === machineId;
    const published = useMachineField(machineId, 'metadata', 'hostsHome', { serverId, enabled: isCustodian && serverId !== null });
    return isCustodian && serverId !== null && (published === true || (
        thisComputer && isServerProfilePersonalHomeBootstrapCompleted(getServerProfileById(serverId))
    ));
}
