import * as React from 'react';
import { followSignal, useLayoutPresentationSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readMachineActivity, subscribeMachineActivity, type MachineActivityFacts } from '@/sync/domains/machines/machineActivity';

/** Only a leaf which actually displays this Machine's timestamp reads its clock, and only while its surface is shown. */
export function useMachineActivity(machine: MachineActivityFacts | null | undefined): MachineActivityFacts | null {
    const presentation = useLayoutPresentationSignal();
    const subscribe = React.useCallback((listener: () => void) => {
        if (!machine) return () => {};
        return followSignal(presentation, presented => {
            if (!presented) return;
            const unsubscribe = subscribeMachineActivity(machine, listener);
            listener();
            return unsubscribe;
        });
    }, [machine, presentation]);
    const read = React.useCallback(() => machine ? readMachineActivity(machine) : null, [machine]);
    return React.useSyncExternalStore(subscribe, read, read);
}

