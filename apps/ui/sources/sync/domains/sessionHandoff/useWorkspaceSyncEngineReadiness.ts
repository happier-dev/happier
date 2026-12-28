import * as React from 'react';

import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine } from '@/sync/store/hooks';

import type { WorkspaceSyncEngineReadinessSnapshot } from './resolveSessionHandoffStartReadiness';

const IDLE: WorkspaceSyncEngineReadinessSnapshot = {
    phase: 'idle', errorCode: null, carrierPhase: 'unknown', carrierErrorCode: null,
};

function readReadiness(machine: Machine | null) {
    return machine?.daemonState?.workspaceSync?.readiness ?? null;
}

/** Read the daemon's retained readiness from the same Home-scoped Machine record as its picker row. */
export function useWorkspaceSyncEngineReadiness(
    scope: Readonly<{ serverId?: string | null; machineId: string }> | null,
): WorkspaceSyncEngineReadinessSnapshot {
    const readiness = useServerScopedMachine(scope?.serverId, scope?.machineId, readReadiness);
    return React.useMemo(() => {
        if (!readiness) return IDLE;
        const { engine, carrier } = readiness;
        return {
            phase: engine.state === 'starting' ? 'probing' : engine.state,
            errorCode: engine.state === 'unavailable' ? engine.errorCode : null,
            carrierPhase: carrier.state,
            carrierErrorCode: carrier.state === 'unavailable' ? carrier.errorCode : null,
        };
    }, [readiness]);
}
