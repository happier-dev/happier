import type { Machine } from '@/sync/domains/state/storageTypes';
import { storage } from '@/sync/domains/state/storage';

import { resolveVisibleMachinesForActiveServerFromState } from './resolveMachinesForActiveServerFromState';

/** Whether this Account holds the Machine itself. One that is shared with it, or names no owner, does not count. */
export function isOwnMachine(account: Readonly<{ accountId: string }>, machine: Pick<Machine, 'access'>): boolean {
    return machine.access?.custodian.accountId === account.accountId;
}

/** The visible Machines this Account holds itself. */
export function readOwnMachines(account: Readonly<{ serverId: string; accountId: string }>): readonly Machine[] {
    return resolveVisibleMachinesForActiveServerFromState(storage.getState(), account)
        .filter(machine => isOwnMachine(account, machine));
}
