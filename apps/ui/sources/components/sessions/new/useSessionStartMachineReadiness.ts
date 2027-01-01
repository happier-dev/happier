import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import { resolveMachineSpawnReadiness } from '@/sync/domains/machines/identity/resolveMachineSpawnReadiness';
import { useServerScopedMachine } from '@/sync/store/hooks';

/** Whether the start window takes this Machine now, from facts already pushed here: the window and a page that leads to it share it. */
export function useSessionStartMachineReadiness(serverId: string | null, machineId: string | null) {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const accountScope = binding?.isCurrent() ? binding.scope : null;
    useMachineReachabilityRevision(accountScope !== null, accountScope ?? undefined, machineId);
    const machine = useServerScopedMachine(serverId, machineId);
    return { machine, readiness: resolveMachineSpawnReadiness({
        machine,
        selectedMachineId: machineId,
        scope: selectActiveServerAccountScopeForServer(accountScope, serverId),
    }) };
}
