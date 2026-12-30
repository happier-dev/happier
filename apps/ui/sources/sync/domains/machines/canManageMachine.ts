import type { Machine } from '@/sync/domains/state/storageTypes';

/** Use the published role for Manage. */
export function canManageMachine(machine: Pick<Machine, 'access'> | null | undefined): boolean {
    return machine?.access?.role === 'manage';
}

/** The published role on a known machine held by another Account. */
export function readForeignMachineRole(machine: Pick<Machine, 'access'> | null | undefined, accountId: string | undefined) {
    const access = machine?.access;
    return accountId && access && access.custodian.accountId !== accountId ? access.role : undefined;
}

/** Another Account's machine this person can't open: only its lock is said, never how to repair or update it. */
export function isForeignMachineLocked(machine: Pick<Machine, 'isShared' | 'availability'> | null | undefined): boolean {
    return machine?.isShared === true && machine.availability?.kind === 'locked';
}

/** Another Account's machine that gets nothing of this person's Account, whatever their role there. */
export function isForeignMachineRestricted(machine: Pick<Machine, 'access' | 'accessClass'> | null | undefined, accountId: string | undefined): boolean {
    return readForeignMachineRole(machine, accountId) !== undefined && machine?.accessClass === 'restricted';
}
