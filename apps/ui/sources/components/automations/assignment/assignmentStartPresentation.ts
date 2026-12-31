import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export function openAssignmentStart(accountLifetime: ServerAccountScopeLifetime): boolean {
    if (!accountLifetime.isCurrent()) return false;
    void import('./AssignmentStartWindow').then(m => m.showAssignmentStartWindow(accountLifetime));
    return true;
}
