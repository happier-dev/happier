import type { Machine } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storage';

import { resolveVisibleMachinesForActiveServerFromState } from './resolveMachinesForActiveServerFromState';

/** The visible Machines this Account holds itself. One that is shared with it, or names no owner, does not count. */
export function readOwnMachines(account: Readonly<{ serverId: string; accountId: string }>): readonly Machine[] {
    return resolveVisibleMachinesForActiveServerFromState(storage.getState(), account)
        .filter(machine => machine.access?.custodian.accountId === account.accountId);
}
