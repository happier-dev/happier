import * as React from 'react';

import type { PluginUiSessionPlacementCandidateV1 } from '@happier-dev/protocol/plugins/ui';

import { rawInventorySelection, useMachinePresenceSnapshot } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { resolveExactServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachines';
import { areSnapshotProjectionsEquivalent } from '@/sync/domains/state/structuralSharing';
import { getActiveServerId } from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storageStore';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';

import { createSessionPlacementCandidateRowsReader, presentSessionPlacementCandidates, readSessionPlacementMachineTargets, type SessionPlacementCandidateRow } from './serverStartDraftCandidateSelection';

const NO_CANDIDATES: readonly PluginUiSessionPlacementCandidateV1[] = Object.freeze([]);

function readPlacementInputs(candidates: readonly PluginUiSessionPlacementCandidateV1[], currentIndex?: number) {
    const state = getStorage().getState();
    return {
        candidates,
        ...(currentIndex === undefined ? {} : { currentIndex }),
        accountScope: state.profileScope,
        activeServerId: getActiveServerId(),
        // The full records: the presenter decides which Machines are launch choices.
        activeMachineRecords: state.machines,
        machineListByServerId: state.machineListByServerId ?? {},
        machineRecordsByServerId: state.machineRecordsByServerId,
        machineListStatusByServerId: state.machineListStatusByServerId ?? {},
    };
}

/** The saved-project rows from what the store holds now. */
export function readSessionPlacementCandidateRows(candidates: readonly PluginUiSessionPlacementCandidateV1[], currentIndex?: number): readonly SessionPlacementCandidateRow[] {
    return presentSessionPlacementCandidates(readPlacementInputs(candidates, currentIndex));
}

export function useSessionPlacementCandidateRows(
    candidates: readonly PluginUiSessionPlacementCandidateV1[] = NO_CANDIDATES, currentIndex?: number,
): readonly SessionPlacementCandidateRow[] {
    const scope = useActiveServerAccountScope();
    const targets = React.useMemo(() => readSessionPlacementMachineTargets(candidates), [candidates]);
    const readInputs = React.useCallback(() => ({ ...readPlacementInputs(candidates, currentIndex), accountScope: scope }),
        [candidates, currentIndex, scope]);
    const readMachines = React.useCallback(() => {
        const inputs = readInputs();
        return targets.flatMap(({ serverId, machineIds }) =>
            machineIds.map(machineId => resolveExactServerScopedMachine({ ...inputs, serverId, machineId })));
    }, [targets, readInputs]);
    const readSnapshot = React.useMemo(() => createSessionPlacementCandidateRowsReader(candidates, readInputs), [candidates, readInputs]);
    return useMachinePresenceSnapshot(readMachines, readSnapshot, targets, areSnapshotProjectionsEquivalent,
        undefined, undefined, rawInventorySelection);
}
