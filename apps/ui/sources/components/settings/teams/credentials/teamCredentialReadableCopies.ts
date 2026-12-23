import type { TeamCredentialRouteV1 } from '@happier-dev/protocol/teams';

import type { TeamCredentialUnencryptedMember } from '@/sync/domains/teams/teamCredentialShareContract';

type Routes = readonly TeamCredentialRouteV1[] | null;

/**
 * The people without encryption whose copy the server could read: only somebody the credential is handed to
 * directly. A Group is named by its id here, so a Group with direct access may reach any of them.
 */
export function teamCredentialReadableCopyRecipients(input: Readonly<{
    members: readonly TeamCredentialUnencryptedMember[];
    deliveryRoutes: readonly TeamCredentialRouteV1[];
    /** `null` when a Team admin chooses who gets it later: then anybody may. */
    audience: Readonly<{ allMembers: Routes; groups: readonly Routes[]; members: ReadonlyMap<string, Routes> }> | null;
}>): readonly TeamCredentialUnencryptedMember[] {
    if (input.members.length === 0 || !input.deliveryRoutes.includes('direct')) return [];
    const { audience } = input;
    const direct = (routes: Routes | undefined) => routes?.includes('direct') === true;
    if (audience === null || direct(audience.allMembers) || audience.groups.some(direct)) return input.members;
    return input.members.filter(member => direct(audience.members.get(member.teamMembershipId)));
}
