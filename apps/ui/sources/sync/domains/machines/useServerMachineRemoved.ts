import { useServerScopedMachine } from '@/sync/domains/state/storage';

import { isMachineRevoked } from './identity/resolveReplacementAwareMachineRpcTarget';
import { useAllProfileMachineInventorySnapshots } from './useMachineInventorySnapshots';

/** The Home has answered, and the person no longer has this computer there. Never true while it is still being read. */
export function useServerMachineRemoved(serverId: string | null | undefined, machineId: string | null | undefined): boolean {
    const enabled = !!serverId && !!machineId;
    const revoked = useServerScopedMachine(serverId, machineId, isMachineRevoked);
    const snapshots = useAllProfileMachineInventorySnapshots(enabled, enabled ? { scope: { serverId }, machineId } : undefined);
    return enabled && (revoked || snapshots.some(snapshot => snapshot.kind === 'resolved' && snapshot.settled === true
        && snapshot.machines.length === 0));
}
