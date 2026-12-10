import * as React from 'react';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useAllProfileMachineInventorySnapshots } from '@/sync/domains/machines/useMachineInventorySnapshots';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { buildMachineAdministrationCandidatesFromSnapshots } from '@/sync/domains/machines/administration/targetState';
import { machineAdministrationTargetsEqual, resolveMachineAdministrationTargetState } from '@/sync/domains/machines/administration/targetSelection';
import { areServerAccountScopesEqual, createServerAccountScope, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

const NO_TARGET_MACHINES: readonly Machine[] = [];

/**
 * Machines the legacy Profile migration may target on the active server. This
 * flow keeps only an ephemeral preference; scoped inventory and fleet admission
 * own which machines may execute it.
 */
export function useLegacyProfileMigrationTarget() {
    const activeServer = useActiveServerSnapshot();
    const serverId = typeof activeServer.serverId === 'string' ? activeServer.serverId : null;
    const snapshots = useAllProfileMachineInventorySnapshots(serverId !== null,
        serverId ? { scope: { serverId }, machineId: null, includeExecutionRows: true } : undefined);
    const [preferredTarget, setPreferredTarget] = React.useState<Readonly<{
        scope: ServerAccountScope;
        target: MachineAdministrationTargetV1;
    }> | null>(null);
    const snapshot = snapshots.find(row => row.kind === 'resolved');
    const scope = React.useMemo(() => snapshot?.kind === 'resolved'
        ? createServerAccountScope(snapshot.serverIdentityId, snapshot.accountId) : null, [snapshot]);
    const targetMachines = snapshot?.kind === 'resolved' ? snapshot.executionEligibleMachines ?? NO_TARGET_MACHINES : NO_TARGET_MACHINES;
    const candidates = React.useMemo(() => {
        const eligibleIds = new Set(targetMachines.map(machine => machine.id));
        return buildMachineAdministrationCandidatesFromSnapshots({ snapshots: snapshot ? [snapshot] : [] })
            .filter(candidate => eligibleIds.has(candidate.target.machineId));
    }, [snapshot, targetMachines]);
    const setPreferredMachineId = React.useCallback((selectedMachineId: string) => {
        const candidate = candidates.find(row => row.target.machineId === selectedMachineId);
        setPreferredTarget(scope && candidate ? { scope, target: candidate.target } : null);
    }, [candidates, scope]);
    const machineId = React.useMemo(() => {
        const storedTarget = preferredTarget && areServerAccountScopesEqual(preferredTarget.scope, scope)
            && candidates.some(candidate => machineAdministrationTargetsEqual(candidate.target, preferredTarget.target))
            ? preferredTarget.target : null;
        const selection = resolveMachineAdministrationTargetState({ storedTarget, candidates });
        return selection.kind === 'online' ? selection.target.machineId : null;
    }, [candidates, preferredTarget, scope]);

    return { machineId, serverId, targetMachines, setPreferredMachineId } as const;
}
