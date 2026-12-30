import * as React from 'react';
import type { LeveledSettingIdV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import type { ManagedSessionDefaultsContext } from '@happier-dev/protocol/teams/managedDefaults';

import { useRetainedTeamGroupDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { observeTeamGroup } from '@/sync/engine/teams/teamsDirectoryEngine';

const NO_GROUP_IDS: readonly string[] = Object.freeze([]);

/**
 * The names of the Groups a person is in, for their sheets and lines. A Group is read only when it chose one of these
 * settings: nobody opens the Team's list of Groups on the way to a settings page, so without it no name would be known.
 */
export function useLeveledSettingGroupNames(scope: ServerAccountScope | null,
    context: Pick<ManagedSessionDefaultsContext, 'primaryTeamId' | 'groupIds' | 'teamDefaults'> | null | undefined,
    settingIds: readonly LeveledSettingIdV1[], groupIds: readonly string[] = context?.groupIds ?? NO_GROUP_IDS): ReadonlyMap<string, string | null> {
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const teamId = context?.primaryTeamId ?? null;
    const chose = JSON.stringify(groupIds.filter(groupId => {
        const settings = context?.teamDefaults?.groups[groupId]?.settings;
        return settings !== undefined && settingIds.some(id => Object.hasOwn(settings, id));
    }));
    React.useEffect(() => {
        if (!serverId || !accountId || !teamId) return;
        const stops = (JSON.parse(chose) as string[]).map(groupId => observeTeamGroup({ serverId, accountId }, { serverId, teamId }, groupId));
        return () => stops.forEach(stop => stop());
    }, [accountId, chose, serverId, teamId]);
    return useRetainedTeamGroupDisplayNames(scope, teamId, groupIds);
}
