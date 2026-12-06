import * as React from 'react';

import { useStorage } from '@/sync/domains/state/storageStore';

export function useSessionActiveOnMachine(machineId: string): boolean {
    return useStorage(state => Object.hasOwn(state.activeSessionMachinesById, machineId), { activeSessionMachinesById: [machineId] });
}

export function useActiveSessionMachineIds(): ReadonlySet<string> {
    const members = useStorage(state => state.activeSessionMachinesById);
    return React.useMemo(() => new Set(Object.keys(members)), [members]);
}
