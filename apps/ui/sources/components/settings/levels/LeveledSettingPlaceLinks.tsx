import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildProjectRouteHref } from '@/components/projects/detail/projectRouteState';
import { resolveWorkspaceRefDisplayName } from '@/components/projects/resolveWorkspaceRefDisplayName';
import { teamNewMembersPath } from '@/components/settings/teams/teamsRoutes';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { useWorkspaceRefsSelector } from '@/sync/store/hooks';
import { t } from '@/text';

/** From the person's own settings to the same settings of the Project they last opened and of each of their Teams. */
export const LeveledSettingPlaceLinks = React.memo(function LeveledSettingPlaceLinks(props: Readonly<{ testID: string }>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const teams = useTeamsDirectory().rows;
    const project = useWorkspaceRefsSelector(refs => refs.reduce<(typeof refs)[number] | null>((latest, ref) =>
        latest === null || (ref.lastOpenedAtMs ?? 0) > (latest.lastOpenedAtMs ?? 0) ? ref : latest, null));
    if (!project && teams.length === 0) return null;
    return <ItemGroup>
        {project ? <Item testID={`${props.testID}-project`} icon={<Icon name="folder-open" size={20} color={theme.colors.text.secondary} />}
            title={t('leveledSettings.elsewhere.projectTitle', { project: resolveWorkspaceRefDisplayName(project) })} subtitle={t('leveledSettings.elsewhere.project')} subtitleLines={0} showChevron showDivider={false}
            onPress={() => router.navigate(buildProjectRouteHref({ workspaceRefId: project.id, serverId: project.serverId, segment: 'defaults',
                activeRootPath: project.rootPath, defaultRootPath: project.rootPath }))} /> : null}
        {teams.map(({ address, team }) => <Item key={`${address.serverId}:${address.teamId}`} testID={`${props.testID}-team:${address.teamId}`}
            icon={<Icon name="users" size={20} color={theme.colors.text.secondary} />}
            title={t('leveledSettings.elsewhere.teamTitle', { name: team.name })} subtitle={t('leveledSettings.elsewhere.team')} subtitleLines={0} showChevron showDivider={false}
            onPress={() => router.navigate(teamNewMembersPath(address))} />)}
    </ItemGroup>;
});
