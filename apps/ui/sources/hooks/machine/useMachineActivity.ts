import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readMachineActivity, subscribeMachineActivity, type MachineActivityFacts } from '@/sync/domains/machines/machineActivity';

/** Only a leaf which actually displays this Machine's timestamp reads its clock, and only while its surface is shown. */
export function useMachineActivity(machine: MachineActivityFacts | null | undefined): MachineActivityFacts | null {
    const presented = useLayoutPresentationActive();
    const subscribe = React.useCallback((listener: () => void) => machine && presented
        ? subscribeMachineActivity(machine, listener) : () => {}, [machine, presented]);
    const read = React.useCallback(() => machine ? readMachineActivity(machine) : null, [machine]);
    return React.useSyncExternalStore(subscribe, read, read);
}

