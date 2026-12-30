import { readMachineVitalsMonitoringModeV1 } from '@happier-dev/protocol/machines/vitals/listMachineVitalsSummariesV1';
import { machinePoolComputersV1 } from '@happier-dev/protocol/machines/pools/machinePoolPlacement';

import { readMachinePublishedResources } from '@/components/machines/summary/machineResourceSentences';
import { isMachineOnline } from '@/sync/domains/machines/reachability/machinePresence';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storage';

import { isMachineResourceStateStale, readMachineResourceObservation } from './machineResourceAvailability';
import { machineResourceStore } from './machineResourceStore';

/** Use the captured Account's existing Pool and Machine projections. */
export function readMachinePoolBusyMachineIds(serverId: string, accountId: string, poolId: string): string[] {
    const state = storage.getState();
    if (state.machinePoolAccountIdByServerId[serverId] !== accountId) return [];
    const pool = state.machinePoolListByServerId[serverId]?.find(view => view.pool.id === poolId)?.pool;
    if (!pool) return [];
    const { maximumCpuBusyPercent, minimumFreeMemoryPercent } = pool;
    const hasLimits = maximumCpuBusyPercent != null || minimumFreeMemoryPercent != null;
    const now = Date.now();
    return machinePoolComputersV1(pool.members).flatMap(({ enabled, machineId }) => {
        if (!enabled) return [];
        const machine = resolveServerScopedMachine(state, serverId, machineId);
        const resources = readMachinePublishedResources(machine?.daemonState);
        // Verification can continue after pressure falls.
        const episode = resources?.guard?.episode;
        if (episode && episode.state !== 'verifying') return [machineId];
        if (!hasLimits || !machine || isMachineOnline(machine, now) !== true
            || readMachineVitalsMonitoringModeV1(machine.metadata) === 'off') return [];

        const key = { machineId, serverId, expectedAccountId: accountId, view: 'summary' as const };
        const report = machineResourceStore.getState(key);
        if (!report.snapshot) {
            // The one-shot owner coalesces cold reads. Placement uses what is held at the press.
            if (report.status !== 'not_reported') fireAndForget(machineResourceStore.read(key));
            return [];
        }
        const { sample } = report.snapshot;
        if (report.status !== 'ready' || report.snapshot.state !== 'reporting' || !sample
            || readMachineResourceObservation({ ...report, stale: isMachineResourceStateStale(report, now) }, resources?.vitals).freshness !== 'live') return [];

        const { cpu, memory } = sample;
        const cpuBusy = maximumCpuBusyPercent != null && cpu.reported && cpu.busyPct !== null
            && cpu.busyPct > maximumCpuBusyPercent;
        const lowMemory = minimumFreeMemoryPercent != null && memory.reported && memory.totalBytes > 0
            && memory.availableBytes * 100 < minimumFreeMemoryPercent * memory.totalBytes;
        return cpuBusy || lowMemory ? [machineId] : [];
    });
}
