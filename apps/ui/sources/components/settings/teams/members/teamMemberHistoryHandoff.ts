import { serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

const pendingPreparation = new Set<string>();

export function teamMemberHistoryArrivalKey(
    scope: ServerAccountScope,
    teamId: string,
    membershipId: string,
    recipientAccountId: string,
    groupId: string | null = null,
): string {
    return serverAccountScopedResourceKey(scope, teamId, membershipId, recipientAccountId, groupId ?? '');
}

export function leaveTeamMemberHistoryPreparation(key: string): void {
    pendingPreparation.add(key);
}

export function takeTeamMemberHistoryPreparation(key: string): boolean {
    return pendingPreparation.delete(key);
}
