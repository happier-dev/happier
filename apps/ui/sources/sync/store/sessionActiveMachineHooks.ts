import * as React from 'react';

import { storage } from '@/sync/domains/state/storageStore';

export function useSessionActiveOnMachine(machineId: string): boolean {
    return storage(state => Object.hasOwn(state.activeSessionMachinesById, machineId), { activeSessionMachinesById: [machineId] });
}

export function useActiveSessionMachineIds(): ReadonlySet<string> {
    const members = storage(state => state.activeSessionMachinesById);
    return React.useMemo(() => new Set(Object.keys(members)), [members]);
}
