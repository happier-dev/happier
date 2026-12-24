import * as React from 'react';

import { resolvePreferredMachineId } from '@/components/settings/pickers/resolvePreferredMachineId';
import { useMachineReachabilityRevision } from '@/sync/domains/machines/reachability/useMachineReachabilityRevision';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useAuthoringMemoryField } from '@/sync/domains/state/storage';
import { useActiveMachineFacts } from '@/sync/store/hooks';
import { resolveDefaultDirectoryForMachine } from '@/utils/sessions/machineDefaultDirectory';

/**
 * The Machine and folder that answer for Agents and models where the authored value names none (a Role's engine, a
 * Crew row's Custom agent): the person's preferred online Machine. A host that knows its own passes it.
 */
export function usePreferredAuthoringPlacement(params: Readonly<{
    scope: ServerAccountScope | null;
    machineId?: string | null;
    directory?: string | null;
}>): Readonly<{ machineId: string | null; directory: string | null }> {
    const { scope } = params;
    // Machines are read only while one of them has to be chosen, or has to name its folder.
    const machines = useActiveMachineFacts(params.machineId === undefined || (params.machineId !== null && params.directory === undefined));
    const recentMachinePaths = useAuthoringMemoryField('recentMachinePaths');
    const reachabilityRevision = useMachineReachabilityRevision(scope != null, scope ?? undefined);
    const machineId = React.useMemo(() => params.machineId !== undefined ? params.machineId : resolvePreferredMachineId({
        machines, scope, recentMachinePaths, onlineOnly: true,
    }), [params.machineId, machines, scope, recentMachinePaths, reachabilityRevision]);
    const directory = React.useMemo(() => params.directory !== undefined ? params.directory : resolveDefaultDirectoryForMachine({
        machineId, machines,
        recentPaths: recentMachinePaths.filter(entry => entry.machineId === machineId).map(entry => entry.path),
    }) || null, [params.directory, machineId, machines, recentMachinePaths]);
    return React.useMemo(() => ({ machineId, directory }), [machineId, directory]);
}
