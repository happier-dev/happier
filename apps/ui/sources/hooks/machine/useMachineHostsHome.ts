import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { useServerProfilesGeneration } from '@/hooks/server/useServerProfilesGeneration';
import { getServerProfileById, isServerProfilePersonalHomeBootstrapCompleted } from '@/sync/domains/server/serverProfiles';

/**
 * Whether this Machine is known to run the Home it belongs to. Today only a computer knows it about
 * itself: the desktop app set this Home up here, and this computer's daemon is this Machine. `false`
 * means "not known", never "runs elsewhere", so a consumer may only speak when it is `true`.
 */
export function useMachineHostsHome(serverId: string | null, machineId: string): boolean {
    useServerProfilesGeneration();
    const thisComputer = useThisComputerMachineId() === machineId;
    return thisComputer && serverId !== null
        && isServerProfilePersonalHomeBootstrapCompleted(getServerProfileById(serverId));
}
