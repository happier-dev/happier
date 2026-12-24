import * as React from 'react';
import type { TeamMembershipV1 } from '@happier-dev/protocol/teams';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';

import { teamRoleLabel } from '../teamLabels';

export type TeamUsagePeople = Readonly<{ roster: readonly TeamMembershipV1[]; viewerAccountId: string }>;

/** How the Team's usage names a person: the roster's name and picture, the same in every table, the chart and the mix. */
export function useTeamPeople({ roster, viewerAccountId }: TeamUsagePeople) {
  return React.useMemo(() => {
    const memberships = new Map(roster.map((membership) => [membership.accountId, membership]));
    const person = (accountId: string) => {
      const membership = memberships.get(accountId);
      return { membership, display: resolveAccountDisplayName({ profile: membership?.account ?? null, accountId, viewerAccountId }) };
    };
    return {
      name: (accountId: string) => person(accountId).display.name,
      role: (accountId: string) => {
        const role = person(accountId).membership?.role;
        return role === 'owner' || role === 'admin' ? teamRoleLabel(role) : null;
      },
      avatar: (accountId: string, size: number) => {
        const { membership, display } = person(accountId);
        return <Avatar id={accountId} size={size} imageUrl={membership?.account.avatarUrl} monogram={display.named ? display.name : null} />;
      },
    };
  }, [roster, viewerAccountId]);
}
