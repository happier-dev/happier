import { machinePoolComputersV1 } from '@happier-dev/protocol/machines/pools/machinePoolPlacement';

import { readMachinePublishedResources } from '@/components/machines/summary/machineResourceSentences';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storage';

/** Use only the captured Account's existing Pool and Machine projections. */
export function readMachinePoolBusyMachineIds(serverId: string, accountId: string, poolId: string): string[] {
    const state = storage.getState();
    if (state.machinePoolAccountIdByServerId[serverId] !== accountId) return [];
    const pool = state.machinePoolListByServerId[serverId]?.find(view => view.pool.id === poolId)?.pool;
    if (!pool) return [];
    return machinePoolComputersV1(pool.members).flatMap(({ enabled, machineId }) => {
        if (!enabled) return [];
        const machine = resolveServerScopedMachine(state, serverId, machineId);
        const episode = readMachinePublishedResources(machine?.daemonState)?.guard?.episode;
        // Verification can continue after pressure falls. The other states report Guard's pressure decision.
        return episode && episode.state !== 'verifying' ? [machineId] : [];
    });
}
