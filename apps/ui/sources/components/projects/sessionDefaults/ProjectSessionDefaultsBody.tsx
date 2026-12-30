import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { LeveledSettingPlacesContext, type LeveledSettingPlaces } from '@/components/settings/levels/leveledSettingPlaces';
import { memberDefaultsAccess } from '@/components/settings/teams/defaults/memberDefaults';
import { ProjectSessionDefaultsLoadingSection, TeamMemberDefaultsSection } from '@/components/settings/teams/defaults/TeamMemberDefaultsSection';
import { teamNewMembersPath } from '@/components/settings/teams/teamsRoutes';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import {
  useProjectSessionDefaults,
  useProjectSessionDefaultsEditor,
  useProjectSessionDefaultsSelection,
} from '@/hooks/projects/useProjectSessionDefaults';
import type { LeveledSettingPlace } from '@/hooks/settings/useLeveledSetting';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { t } from '@/text';

import { resolveWorkspaceRefDisplayName } from '../resolveWorkspaceRefDisplayName';
import { ProjectSessionStartDefaultsSection } from './ProjectSessionStartDefaultsSection';

export type DefaultsScope = 'me' | 'project';

/**
 * Project › Session defaults (plan F §2/§6, lab L11): how new sessions in this project start, for me or for
 * everyone who opens it from its shared source. One editor (the member-defaults rows plus the project's Agent
 * row), each pick saved on its own by the scope's writer; who may write the shared scope is the source
 * owner's decision, reported by the read and said on the scope line when it is no.
 */
export const ProjectSessionDefaultsBody = React.memo(
  function ProjectSessionDefaultsBody(
    props: Readonly<{
      workspaceRef: WorkspaceRefV1;
      testID?: string;
    }>,
  ) {
    const testID = props.testID ?? 'project-session-defaults';
    const projectName = resolveWorkspaceRefDisplayName(props.workspaceRef);
    const selection = useProjectSessionDefaultsSelection(props.workspaceRef);
    const [scope, setScope] = React.useState<DefaultsScope>('me');
    const read = useProjectSessionDefaults({
      ...selection,
      demanded: true,
    });
    const editor = useProjectSessionDefaultsEditor({
      read,
      scope: scope === 'me' ? 'personal-project' : 'project',
    });
    const projectRef = selection?.projectRef;
    const sourceRef = selection?.sourceRef;
    const workPlace = React.useMemo<LeveledSettingPlace | undefined>(() => projectRef ? {
      kind: 'project', scope: scope === 'me' ? 'personal' : 'shared', serverId: projectRef.serverId, projectRef,
      ...(sourceRef ? { sourceRef } : {}),
    } : undefined, [projectRef, scope, sourceRef]);
    const router = useRouter();
    const teams = useTeamsDirectory().rows;
    const teamId = read.data?.context.primaryTeamId ?? null;
    const canManageSource = sourceRef !== undefined && read.data?.canManageSource === true;
    const places = React.useMemo<LeveledSettingPlaces>(() => {
      const row = teams.find(({ address }) => address.teamId === teamId && address.serverId === projectRef?.serverId);
      return {
        ...(canManageSource ? { openShared: () => setScope('project') } : {}),
        ...(row && memberDefaultsAccess({ kind: 'team' }, row.team.capabilities).editable
          ? { openTeam: () => router.navigate(teamNewMembersPath(row.address)) } : {}),
      };
    }, [canManageSource, projectRef?.serverId, router, teamId, teams]);
    return (
      <LeveledSettingPlacesContext.Provider value={places}>
      <ProjectSessionDefaultsView
        workPlace={workPlace}
        testID={testID}
        projectName={projectName}
        serverId={props.workspaceRef.serverId}
        hasSource={selection?.sourceRef !== undefined}
        scope={scope}
        onScopeChange={setScope}
        addressKey={JSON.stringify([read.scope?.serverId, read.scope?.accountId, selection])}
        status={read.status}
        data={read.data}
        onRetry={read.refresh}
        defaults={editor.defaults}
        editable={editor.access.editable}
        busy={editor.busy || read.status === 'refreshing'}
        save={editor.save}
        accountScope={read.scope}
        saveCrewAttachment={editor.saveCrewAttachment}
      />
      </LeveledSettingPlacesContext.Provider>
    );
  },
);

type SessionDefaultsRead = ReturnType<typeof useProjectSessionDefaults>;
type SessionDefaultsEditor = ReturnType<typeof useProjectSessionDefaultsEditor>;

/** What the page shows for one read and editor state; the specimen mounts it with fixture states. */
export const ProjectSessionDefaultsView = React.memo(function ProjectSessionDefaultsView(
  props: Readonly<{
    testID: string;
    projectName: string;
    serverId: string;
    /** Opened from a shared source: the page offers the shared scope. */
    hasSource: boolean;
    scope: DefaultsScope;
    onScopeChange: (scope: DefaultsScope) => void;
    addressKey?: string;
    /** Where the settings for working agents are read and saved on this page. */
    workPlace?: LeveledSettingPlace;
    status: SessionDefaultsRead['status'];
    data: SessionDefaultsRead['data'];
    onRetry: SessionDefaultsRead['refresh'];
    defaults: SessionDefaultsEditor['defaults'];
    editable: boolean;
    busy: boolean;
    save: SessionDefaultsEditor['save'];
    accountScope?: SessionDefaultsRead['scope'];
    saveCrewAttachment?: SessionDefaultsEditor['saveCrewAttachment'];
  }>,
) {
  const { theme } = useUnistyles();
  const { testID, projectName, scope } = props;
  const setScope = props.onScopeChange;
    const teamName = props.data?.teamName ?? null;
    const sharedLabel = teamName
      ? t('projects.sessionDefaults.scopeTeam', { team: teamName })
      : t('projects.sessionDefaults.scopeShared');
    const tabs = React.useMemo(
      () => [
        { id: 'me' as const, label: t('projects.sessionDefaults.scopeMe') },
        { id: 'project' as const, label: sharedLabel },
      ],
      [sharedLabel],
    );
    const settled = props.status === 'ready' || props.status === 'refreshing';
    const failed = props.status === 'error' || props.status === 'unavailable';
    const partial = settled && Boolean(props.data?.unavailableDefaults?.length);
    const readOnly = scope === 'project' && settled && !props.editable;
    const line =
      scope === 'me'
        ? t('projects.sessionDefaults.lineMe')
        : readOnly
          ? t('projects.sessionDefaults.lineReadOnly')
          : teamName
            ? t('projects.sessionDefaults.lineTeam', {
                project: projectName,
                team: teamName,
              })
            : t('projects.sessionDefaults.lineShared', {
                project: projectName,
              });

    const scopeControl = props.hasSource ? (
      <View style={{ gap: theme.space.s8, alignItems: 'flex-start' }}>
        <SegmentedTabBar
          tabs={tabs}
          activeTabId={scope}
          onSelectTab={setScope}
          // Two scopes hug their names (lab L11), so a long Team name never stretches "For me".
          segmentSizing="content"
          testIDPrefix={`${testID}.scope`}
        />
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: theme.space.s4,
          }}
        >
          {readOnly ? (
            <Icon
              name="lock"
              size={14}
              color={theme.colors.text.secondary}
            />
          ) : null}
          <Text
            testID={`${testID}.scopeLine`}
            variant="meta"
            style={{ color: theme.colors.text.secondary }}
          >
            {line}
          </Text>
        </View>
      </View>
    ) : (
      <Text
        testID={`${testID}.scopeLine`}
        variant="meta"
        style={{ color: theme.colors.text.secondary }}
      >
        {line}
      </Text>
    );
    const defaults = props.defaults;
    const teamId = props.data?.context.primaryTeamId ?? null;

    return (
      <ItemList testID={testID}>
        <PageHeader
          testID={`${testID}.header`}
          title={t('projects.pages.defaults')}
          // The page names itself above its scope choice (lab L11), whatever the host chrome shows.
          alwaysShowTitle
          description={t('projects.sessionDefaults.description', {
            project: projectName,
          })}
          details={scopeControl}
          detailsPlacement="column"
        />
        {failed || partial ? (
          <ItemGroup>
            <ItemLoadStateRows
              testID={`${testID}.${failed ? 'failed' : 'partial'}`}
              state={{
                kind: 'failed',
                reason: t('projects.sessionDefaults.loadFailed'),
                ...(props.status !== 'unavailable' ? { onRetry: props.onRetry, homeServerIds: [props.serverId] } : {}),
              }}
            />
          </ItemGroup>
        ) : null}
        {failed ? null : !settled ? (
          // The editor's own rows hold their places while it reads (lab L11-loading).
          <ProjectSessionDefaultsLoadingSection testID={`${testID}.loading`} shared={scope === 'project'} />
        ) : (
          <React.Fragment key={JSON.stringify([props.addressKey, scope])}>
            <ProjectSessionStartDefaultsSection
              testID={testID}
              accountScope={props.accountScope ?? null}
              projectName={projectName}
              sharedScopeLabel={sharedLabel}
              data={props.data}
              defaults={defaults}
              scope={scope === 'me' ? 'personal-project' : 'project'}
              editable={props.editable}
              busy={props.busy}
              save={props.save}
              saveCrewAttachment={props.saveCrewAttachment}
              refresh={props.onRetry}
            />
            <TeamMemberDefaultsSection
              testID={`${testID}.editor`}
              serverId={props.serverId}
              teamId={teamId}
              sourceAudience={props.data?.sourceAudience}
              addressKey={props.addressKey}
              defaults={defaults}
              scope={scope === 'me' ? 'personal-project' : 'project'}
              context={props.data?.context}
              source={props.data?.source}
              teamName={props.data?.teamName}
              projectName={projectName}
              editable={props.editable}
              busy={props.busy}
              save={props.save}
              workPlace={props.workPlace}
            />
          </React.Fragment>
        )}
      </ItemList>
    );
});
