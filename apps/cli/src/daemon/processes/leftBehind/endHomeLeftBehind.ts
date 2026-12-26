import type { DaemonSessionMarker } from '@/daemon/sessionRegistry';
import { resolveProcessOwnerScopeKey } from '@/processes/ownerTag';
import { createProcessActionExecutor } from '../actions/processActionExecutor';
import { createProcessOwnershipRuntime } from '../ownership/processOwnershipRuntime';
import type { ProcessOwnerRef } from '../ownership/types';
import { listHappierProcessRoots, readProcessOwnershipBootTimeMs } from '../roots/listHappierProcessRoots';
import { createLeftBehindPass } from './leftBehindPass';

export type HomeLeftBehindProcess = Readonly<{ pid: number; owner: ProcessOwnerRef }>;
export type HomeLeftBehindSurvivor = HomeLeftBehindProcess & Readonly<{ reasonCode: string }>;
export type HomeLeftBehindEndResult =
    | Readonly<{ status: 'complete'; ended: readonly HomeLeftBehindProcess[] }>
    | Readonly<{ status: 'incomplete'; ended: readonly HomeLeftBehindProcess[]; survivors: readonly HomeLeftBehindSurvivor[]; reasonCode?: string }>;

/**
 * Ends this Home's left-behind processes while no daemon runs for it. With no
 * daemon, every owner the pass reports as ended is ended, so the pass's current
 * items need no confirmation interval. Each exact generation goes through the
 * executor's fresh ownership recheck; anything it does not end is a survivor.
 */
export async function endHomeLeftBehindProcesses(input: Readonly<{
    happierHomeDir: string;
    markers: readonly Pick<DaemonSessionMarker, 'pid' | 'happySessionId' | 'processStartTimeMs' | 'createdAt' | 'hostedCommandEnded'>[];
}>): Promise<HomeLeftBehindEndResult> {
    const daemonScopeKey = resolveProcessOwnerScopeKey(input.happierHomeDir);
    const bootTimeMs = await readProcessOwnershipBootTimeMs();
    // Retained Session markers are the dead daemon's lifecycle witness for its runners.
    const trackedSessions = input.markers.filter(marker => !marker.hostedCommandEnded).map(marker => ({ pid: marker.pid, happySessionId: marker.happySessionId,
        processStartTimeMs: marker.processStartTimeMs, ownerCreatedAtMs: marker.createdAt }));
    const ownership = createProcessOwnershipRuntime({ daemonScopeKey,
        listRoots: snapshot => ({ roots: listHappierProcessRoots({ snapshot, happierHomeDir: input.happierHomeDir,
            daemonScopeKey, bootTimeMs, trackedSessions }), bootTimeMs }) });
    const pass = createLeftBehindPass({ processOwnershipRuntime: ownership });
    try {
        const current = await pass.readCurrent();
        if (current.status !== 'ok') return { status: 'incomplete', ended: [], survivors: [], reasonCode: 'ownership_unavailable' };
        const executor = createProcessActionExecutor({ ownership, leftBehind: pass,
            requesterForOwner: () => null, allProcessesVisible: () => true });
        const ended: HomeLeftBehindProcess[] = [];
        const survivors: HomeLeftBehindSurvivor[] = [];
        for (const item of current.items) {
            const response = await executor.stopProcess({ ref: item.ref, expect: { level: 'left_behind', owner: item.owner },
                policy: 'stop', caller: 'policy' });
            const outcome = response.outcomes[0];
            if (outcome?.outcome === 'ended' || outcome?.outcome === 'gone_before') ended.push({ pid: item.pid, owner: item.owner });
            else survivors.push({ pid: item.pid, owner: item.owner, reasonCode: outcome?.reasonCode ?? outcome?.outcome ?? 'termination_unverified' });
        }
        return survivors.length ? { status: 'incomplete', ended, survivors } : { status: 'complete', ended };
    } finally { pass.dispose(); }
}
