import { getOrganizationPolicyHomeTeamId } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import { readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';

import { teamSignInReturnPath } from './teamSignInPath';

/** The Team sign-in this computer's organization names for a Home. Whether the person may join is the Home's decision. */
export function readOrganizationTeamSignIn(home: Readonly<{ serverId: string; serverUrl: string }>): Readonly<{
    organization: string;
    href: ReturnType<typeof teamSignInReturnPath>;
}> | null {
    const result = readOrganizationPolicy();
    const teamId = home.serverId && home.serverUrl ? getOrganizationPolicyHomeTeamId(result, home.serverUrl) : undefined;
    return teamId && result.status === 'loaded'
        ? { organization: result.policy.organization, href: teamSignInReturnPath({ teamId, serverId: home.serverId }) }
        : null;
}
