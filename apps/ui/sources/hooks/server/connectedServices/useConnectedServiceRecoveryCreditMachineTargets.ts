import * as React from 'react';

import { useAllMachines } from '@/sync/domains/state/storage';
import { isMachineOnline } from '@/utils/sessions/machineUtils';

const ID_SEPARATOR = '\n';

/**
 * Online machines able to redeem an account-level recovery credit, preferred first. Any daemon
 * holding the account can redeem it, and presence alone does not prove a daemon serves RPCs, so
 * callers need the alternatives and not only the first machine.
 */
export function useConnectedServiceRecoveryCreditMachineTargets(): ReadonlyArray<string> {
    const machines = useAllMachines();
    // Keyed by content: presence ticks rebuild the machine list without changing these ids.
    const key = machines.filter((machine) => isMachineOnline(machine)).map((machine) => machine.id).join(ID_SEPARATOR);
    return React.useMemo(() => (key ? key.split(ID_SEPARATOR) : []), [key]);
}
