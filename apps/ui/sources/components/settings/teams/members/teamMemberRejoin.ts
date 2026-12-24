import type { TeamRefInputV1 } from '@happier-dev/protocol/teams';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getTeamMembersSnapshot, getTeamSnapshot, teamMembersQueryKey } from '@/sync/store/teams/teamsSnapshots';
import { t } from '@/text';

/**
 * What a removal can't promise: where the Team admits people as they sign in, or a directory still
 * includes them, they are back with their next sign-in. Read from what this device already knows.
 */
export function readTeamMemberRejoinNotice(
    scope: ServerAccountScope,
    input: Pick<TeamRefInputV1, 'teamId'> & Readonly<{ membershipIds: readonly string[] }>,
): string | null {
    const address = { serverId: scope.serverId, teamId: input.teamId };
    const joinsBySigningIn = getTeamSnapshot(scope, address)?.data?.policy.admissionMode === 'jit'
        // Only a directory that includes a person the Team manages itself can take over their membership.
        || getTeamMembersSnapshot(scope, address, teamMembersQueryKey('all'))?.data?.some(member =>
            input.membershipIds.includes(member.id) && member.management.kind === 'native' && member.capabilities.setManagement);
    return joinsBySigningIn ? t('teams.members.removal.joinAgain') : null;
}
