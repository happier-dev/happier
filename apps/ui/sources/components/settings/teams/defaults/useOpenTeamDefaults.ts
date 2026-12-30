import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { teamNewMembersPath } from '@/components/settings/teams/teamsRoutes';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';

import { memberDefaultsAccess } from './memberDefaults';

/** The way to a Team's defaults for members, for a person who may change them; undefined for everybody else. */
export function useOpenTeamDefaults(serverId: string | null | undefined, teamId: string | null | undefined): (() => void) | undefined {
    const router = useRouter();
    const teams = useTeamsDirectory().rows;
    return React.useMemo(() => {
        const row = teams.find(({ address }) => address.teamId === teamId && address.serverId === serverId);
        return row && memberDefaultsAccess({ kind: 'team' }, row.team.capabilities).editable
            ? () => router.navigate(teamNewMembersPath(row.address)) : undefined;
    }, [router, serverId, teamId, teams]);
}
