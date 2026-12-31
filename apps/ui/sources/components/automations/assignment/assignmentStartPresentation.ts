import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

/** `machineId` is the computer the opening page runs on, so the window reads what the page reads. */
export function openAssignmentStart(accountLifetime: ServerAccountScopeLifetime, machineId?: string): boolean {
    if (!accountLifetime.isCurrent()) return false;
    void import('./AssignmentStartWindow').then(m => m.showAssignmentStartWindow(accountLifetime, machineId));
    return true;
}
