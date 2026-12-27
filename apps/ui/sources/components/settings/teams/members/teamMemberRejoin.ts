import type { TeamRefInputV1 } from '@happier-dev/protocol/teams';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getTeamMembersSnapshot, getTeamSnapshot, teamMembersQueryKey } from '@/sync/store/teams/teamsSnapshots';
import { t } from '@/text';

export function readTeamMemberRejoinNotice(
    scope: ServerAccountScope,
    input: Pick<TeamRefInputV1, 'teamId'> & Readonly<{ membershipIds: readonly string[] }>,
): string | null {
    const address = { serverId: scope.serverId, teamId: input.teamId };
    // A native member can transfer management only when the directory includes them.
    const directoryCanRejoin = getTeamMembersSnapshot(scope, address, teamMembersQueryKey('all'))?.data?.some(member =>
        input.membershipIds.includes(member.id) && member.management.kind === 'native' && member.capabilities.setManagement);
    if (directoryCanRejoin) return t('teams.members.removal.directoryCanRejoin');

    const joinsBySigningIn = getTeamSnapshot(scope, address)?.data?.policy.admissionMode === 'jit';
    return joinsBySigningIn ? t('teams.members.removal.joinAgain') : null;
}
