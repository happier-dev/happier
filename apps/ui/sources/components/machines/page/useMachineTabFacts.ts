import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import * as React from 'react';

import type { Machine } from '@/sync/domains/state/storageTypes';
import { useServerScopedMachine } from '@/sync/store/hooks';

export type MachineTabFacts = Readonly<{
    recipient: boolean;
    homeDir: string | undefined;
    platform: string | undefined;
}>;

const EMPTY_TAB_FACTS: MachineTabFacts = Object.freeze({
    recipient: false,
    homeDir: undefined,
    platform: undefined,
});

/**
 * The few machine facts a tab body reads besides its own data: whether the person only uses this
 * machine (Use sees totals and rules; Manage controls the Machine), its
 * home folder (so paths read `~/…`) and its platform.
 */
export function useMachineTabFacts(serverId: string, machineId: string): MachineTabFacts {
    const selectFacts = React.useMemo(() => {
        let last: MachineTabFacts = EMPTY_TAB_FACTS;
        return (machine: Machine | null): MachineTabFacts => {
            const recipient = machine ? !canManageMachine(machine) : false;
            const homeDir = machine?.metadata?.homeDir || undefined;
            const platform = machine?.metadata?.platform || undefined;
            if (last.recipient === recipient && last.homeDir === homeDir && last.platform === platform) {
                return last;
            }
            last = { recipient, homeDir, platform };
            return last;
        };
    }, []);
    return useServerScopedMachine(serverId, machineId, selectFacts);
}
