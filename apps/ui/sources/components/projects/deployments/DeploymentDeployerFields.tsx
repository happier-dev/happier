import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';
import { useShareViewerProfile } from '@/components/sharing/useShareViewerProfile';
import { useTeamBinding } from '@/hooks/teams/useTeamBinding';
import { useTeamGroupDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import { useTeamGroups } from '@/hooks/teams/useTeamGroups';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useDiscussionParticipantProfiles } from '@/components/discussions/useDiscussionParticipantProfiles';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { deploymentEnvironmentPrincipalKeyV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentDeployerV1';

import { TeamCredentialAudiencePicker, type TeamCredentialAudiencePrincipal } from '@/components/settings/teams/credentials/TeamCredentialAudiencePicker';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { SegmentedChoiceItem, type SegmentedChoiceOption } from '@/components/ui/lists/SegmentedChoiceItem';
import type { ServerAccountScopeLifetime, ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createTeamAddress, type TeamAddress } from '@/sync/domains/teams/teamAddress';
import { t } from '@/text';

type DeployerMode = DeploymentEnvironmentReadDetailV1['environment']['deployerMode'];
type Principal = PrincipalRefV1;
const principalKey = deploymentEnvironmentPrincipalKeyV1;
const principalLeafId = (principal: Principal) =>
  principal.kind === 'account' ? principal.accountId : principal.kind === 'team' ? principal.teamId : principal.groupId;

type PeopleFields = Readonly<{
  principals: readonly Principal[];
  scope: ServerAccountScope | null;
  lifetime: ServerAccountScopeLifetime | null;
  source: ProjectSourceV1 | null;
  owner?: DeploymentEnvironmentReadDetailV1['environment']['owner'];
  editable: boolean;
  onChangePrincipals: (principals: readonly Principal[]) => void;
}>;

/** The same deployer controls author a draft and edit an existing Environment. Admission stays with the Action. */
export function DeploymentDeployerFields(props: PeopleFields & Readonly<{
  mode: DeployerMode;
  disabled: boolean;
  /** Flow only: the choice is shown and cannot be changed right now (a saved draft's Setup under its ask, R4-2). */
  readOnly?: boolean;
  /** Also called when the shown mode is picked again. */
  onModeChange: (mode: DeployerMode) => void;
  label?: string;
  presentation?: 'item' | 'flow';
  /** The computer that builds this app from its code, when its owner put the app there. */
  buildsOn?: string | null;
  /** The computer a deploy runs through, which the deployers must be able to use as well. */
  computer?: Readonly<{ name: string; onShare: (() => void) | null }> | null;
}>) {
  const candidates = useEnvironmentPrincipalCandidates(props);
  // Only somebody besides the owner makes the builds worth a word.
  const othersDeploy = props.mode !== 'managers' || (props.source?.owner ?? props.owner)?.kind === 'team';
  const hint = props.buildsOn && othersDeploy ? t('projects.deployments.deployersBuildHere', { machine: props.buildsOn }) : undefined;
  return <>
    {props.editable ? <DeployersChoice mode={props.mode} hint={hint}
      label={props.label} presentation={props.presentation}
      chosenAvailable={candidates.teams.length > 0 || (props.source?.audience.length ?? 0) > 0 || props.mode === 'chosen'} disabled={props.disabled}
      readOnly={props.readOnly} onChoose={props.onModeChange} /> : <Item title={props.label ?? t('projects.deployments.deployers')}
      subtitle={hint} detail={deployersLabel(props.mode)} mode="info" />}
    {props.mode === 'chosen' ? <EnvironmentPeople {...props} {...candidates} editable={props.editable && !props.disabled && props.readOnly !== true} /> : null}
    {props.computer && othersDeploy ? <Item testID="project-deployments.environment.permissions.computer" title={props.computer.name}
      subtitle={t('projects.deployments.overviewStatus.deployersNeedComputer')} subtitleLines={0}
      {...(props.computer.onShare ? { detail: t('common.share'), onPress: props.computer.onShare } : { mode: 'info' as const })} /> : null}
  </>;
}

function useEnvironmentPrincipalCandidates(props: PeopleFields) {
  // Source references provide the choices; the Action owns admission of a selected Account or Group.
  return React.useMemo(() => {
    const owner = props.source?.owner ?? props.owner;
    const refs = [...(owner ? [owner] : []), ...(props.source?.audience.map(grant => grant.principal) ?? [])];
    const teams = new Map<string, TeamAddress>();
    const direct = new Map<string, ReturnType<typeof presentSharePrincipal>>();
    for (const ref of refs) {
      if (ref.kind === 'team') {
        const address = props.scope && createTeamAddress(props.scope.serverId, ref.teamId);
        if (address) teams.set(ref.teamId, address);
      } else {
        const presentation = presentSharePrincipal({ ref, viewerAccountId: props.scope?.accountId });
        direct.set(presentation.key, presentation);
      }
    }
    return { teams: [...teams.values()], direct: [...direct.values()] };
  }, [props.source, props.owner, props.scope]);
}

export function DeploymentEnvironmentPeople(props: PeopleFields & Readonly<{ wholeTeams?: boolean }>) {
  const candidates = useEnvironmentPrincipalCandidates(props);
  return <EnvironmentPeople {...props} {...candidates} />;
}

function EnvironmentPeople(props: PeopleFields & Pick<React.ComponentProps<typeof ChosenPeople>, 'teams' | 'direct' | 'wholeTeams'>) {
  return props.scope ? <ChosenPeople
      scope={props.scope} lifetime={props.lifetime} teams={props.teams} direct={props.direct} principals={props.principals}
      editable={props.editable} wholeTeams={props.wholeTeams}
      onAdd={principal => props.onChangePrincipals([...props.principals, principal])}
      onRemove={principal => props.onChangePrincipals(props.principals.filter(item => principalKey(item) !== principalKey(principal)))}
    /> : null;
}

/**
 * Chosen people are offered for a shared Source, and stay visible while they are the current setting.
 */
function DeployersChoice(
  props: Readonly<{ mode: DeployerMode; label?: string; hint?: string; presentation?: 'item' | 'flow'; chosenAvailable: boolean; disabled: boolean; readOnly?: boolean;
    onChoose: (mode: DeployerMode) => void }>,
) {
  const options = React.useMemo((): SegmentedChoiceOption<DeployerMode>[] => [
    { id: 'managers', label: deployersLabel('managers') },
    { id: 'members', label: deployersLabel('members') },
    ...(props.chosenAvailable ? [{ id: 'chosen' as const, label: deployersLabel('chosen') }] : []),
  ], [props.chosenAvailable]);
  return (
    <SegmentedChoiceItem
      testID="project-deployments.environment.permissions.deployers"
      testIDPrefix="project-deployments.environment.permissions.deployers"
      title={props.label ?? t('projects.deployments.deployers')}
      subtitle={props.hint}
      presentation={props.presentation}
      options={options}
      value={props.mode}
      disabled={props.disabled}
      readOnly={props.readOnly}
      onChange={props.onChoose}
    />
  );
}

/** Direct Source principals and each Source Team use the existing sharing presentation and people picker. */
function ChosenPeople(
  props: Readonly<{
    scope: ServerAccountScope;
    lifetime: ServerAccountScopeLifetime | null;
    teams: readonly TeamAddress[];
    direct: readonly ReturnType<typeof presentSharePrincipal>[];
    wholeTeams?: boolean;
    principals: readonly Principal[];
    editable: boolean;
    onAdd: (principal: Principal) => void;
    onRemove: (principal: Principal) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const viewerProfile = useShareViewerProfile(props.scope);
  const accountIds = React.useMemo(() => [...new Set([
    ...props.direct.flatMap(candidate => candidate.ref.kind === 'account' ? [candidate.ref.accountId] : []),
    ...props.principals.flatMap(principal => principal.kind === 'account' ? [principal.accountId] : []),
  ])], [props.direct, props.principals]);
  const groupTeamIds = React.useMemo(() => [...new Set([
    ...props.direct.flatMap(({ ref }) => ref.kind === 'group' ? [ref.teamId] : []),
    ...props.principals.flatMap(principal => principal.kind === 'group' ? [principal.teamId] : []),
  ])], [props.direct, props.principals]);
  const [groupNamesByTeam, setGroupNamesByTeam] = React.useState<ReadonlyMap<string, ReadonlyMap<string, string | null>>>(() => new Map());
  const reportTeamGroupNames = useEventCallback((teamId: string, opened: ReadonlyMap<string, string | null> | null) => {
    setGroupNamesByTeam(previous => {
      const existing = previous.get(teamId);
      if (opened === null) {
        if (existing === undefined) return previous;
      } else if (existing === opened || (existing !== undefined && existing.size === opened.size
        && [...opened].every(([id, name]) => existing.has(id) && existing.get(id) === name))) {
        return previous;
      }
      const next = new Map(previous);
      if (opened === null) next.delete(teamId);
      else next.set(teamId, opened);
      return next;
    });
  });
  const resolveGroupName = (principal: Extract<PrincipalRefV1, { kind: 'group' }>, fallback?: string) => {
    const teamNames = groupNamesByTeam.get(principal.teamId);
    return teamNames?.has(principal.groupId)
      ? teamNames.get(principal.groupId) ?? t('common.unavailable')
      : fallback ?? t('projects.deployments.editors.chosenGroup');
  };
  const profiles = useDiscussionParticipantProfiles({ scope: props.scope, roster: null, accountIds,
    enabled: true, accountLifetime: props.lifetime });
  // Picked names read immediately; acknowledged profiles name saved selections from every Source Team.
  const [picked, setPicked] = React.useState<ReadonlyMap<string, string>>(new Map());
  const names = React.useMemo(() => {
    const map = new Map(props.direct.map(principal => {
      const key = principalKey(principal.ref);
      return [key, presentSharePrincipal({ ref: principal.ref, viewerAccountId: props.scope.accountId, viewerProfile,
        profile: principal.ref.kind === 'account' ? profiles.accounts.get(principal.ref.accountId)?.profile : null }).displayName] as const;
    }));
    for (const [accountId, actor] of profiles.accounts) {
      const presentation = presentSharePrincipal({ ref: { kind: 'account', accountId }, profile: actor.profile,
        viewerAccountId: props.scope.accountId, viewerProfile });
      map.set(principalKey({ kind: 'account', accountId }), presentation.displayName);
    }
    for (const [key, name] of picked) map.set(key, name);
    return map;
  }, [picked, profiles.accounts, props.direct, props.scope.accountId, viewerProfile]);
  const choose = (chosen: TeamCredentialAudiencePrincipal, teamId: string) => {
    const principal: Principal = chosen.kind === 'member'
      ? { kind: 'account', accountId: chosen.accountId }
      : { kind: 'group', teamId, groupId: chosen.id };
    if (props.principals.some(item => principalKey(item) === principalKey(principal))) return;
    setPicked(current => new Map(current).set(principalKey(principal), chosen.name));
    props.onAdd(principal);
  };
  const prefix = 'project-deployments.environment.permissions.chosen';
  return (
    <>
      {groupTeamIds.map(teamId => (
        <TeamGroupNamesReader key={teamId} scope={props.scope} teamId={teamId} onReport={reportTeamGroupNames} />
      ))}
      {props.principals.length === 0 ? (
        <Item testID={`${prefix}.empty`} title={t('projects.deployments.editors.chosenEmpty')} mode="info" />
      ) : props.principals.map(principal => {
        const key = principalKey(principal);
        const group = principal.kind !== 'account';
        const name = names.get(key) ?? (group ? t('projects.deployments.editors.chosenGroup') : t('projects.deployments.editors.chosenUnknown'));
        const render = (displayName: string) => (
          <Item
            key={key}
            testID={`${prefix}.${principal.kind}.${principalLeafId(principal)}`}
            icon={<Icon name={group ? 'users' : 'user-circle'} size={18} color={theme.colors.text.secondary} />}
            title={displayName}
            subtitle={principal.kind === 'team' ? t('shareSheet.team') : group ? t('projects.deployments.editors.chosenGroup') : undefined}
            mode="info"
            rightElement={props.editable ? (
              <IconButton
                testID={`${prefix}.${principal.kind}.${principalLeafId(principal)}.remove`}
                iconName="x"
                variant="plain"
                accessibilityLabel={`${t('projects.deployments.editors.chosenRemove')}: ${displayName}`}
                onPress={() => props.onRemove(principal)}
              />
            ) : undefined}
          />
        );
        return principal.kind === 'team' ? <TeamName key={key} serverId={props.scope.serverId} teamId={principal.teamId}>{render}</TeamName>
          : principal.kind === 'group' ? render(resolveGroupName(principal, picked.get(key))) : render(name);
      })}
      {props.editable ? <>
        {props.direct.map(candidate => {
          const ref = candidate.ref;
          if (ref.kind === 'team') return null;
          const principal: Principal = ref;
          if (props.principals.some(item => principalKey(item) === principalKey(principal))) return null;
          const presentation = presentSharePrincipal({ ref, viewerAccountId: props.scope.accountId, viewerProfile,
            profile: ref.kind === 'account' ? profiles.accounts.get(ref.accountId)?.profile : null });
          const render = (name: string) => <Item key={candidate.key} testID={`${prefix}.add.${principal.kind}.${principalLeafId(principal)}`}
            title={name} subtitle={presentation.secondaryLabel}
            accessibilityLabel={name}
            icon={<Icon name={ref.kind === 'group' ? 'users' : 'user-circle'} size={18} color={theme.colors.text.secondary} />}
            rightElement={<Icon name="plus" size={18} color={theme.colors.text.secondary} />}
            onPress={() => props.onAdd(principal)} />;
          return ref.kind === 'group' ? render(resolveGroupName(ref)) : render(presentation.displayName);
        })}
        {props.teams.map((team, index) => <TeamDeployerPicker key={team.teamId}
          testID={index === 0 ? `${prefix}.add` : `${prefix}.add.${team.teamId}`}
          scope={props.scope} address={team} multiple={props.teams.length > 1}
          onChooseTeam={props.wholeTeams && !props.principals.some(item => item.kind === 'team' && item.teamId === team.teamId)
            ? () => props.onAdd({ kind: 'team', teamId: team.teamId }) : undefined}
          excludedGroupIds={props.principals.flatMap(item => item.kind === 'group' ? [item.groupId] : [])}
          onChoose={chosen => choose(chosen, team.teamId)} />)}
      </> : null}
    </>
  );
}

/** Batches saved and offered Group display names per Team through the shared Teams group list owner. */
const TeamGroupNamesReader = React.memo(function TeamGroupNamesReader(props: Readonly<{
  scope: ServerAccountScope;
  teamId: string;
  onReport: (teamId: string, opened: ReadonlyMap<string, string | null> | null) => void;
}>) {
  const { scope, teamId, onReport } = props;
  const address = React.useMemo(() => createTeamAddress(scope.serverId, teamId),
    [scope.serverId, teamId]);
  const roster = useTeamGroups({ scope, address, archived: 'active', enabled: true });
  const openedGroupDisplayNames = useTeamGroupDisplayNames({
    scope,
    groups: roster.rows,
  });
  React.useEffect(() => {
    onReport(teamId, openedGroupDisplayNames);
  }, [onReport, teamId, openedGroupDisplayNames]);
  React.useEffect(() => () => onReport(teamId, null), [onReport, teamId]);
  return null;
});

function TeamDeployerPicker(props: Readonly<{
  scope: ServerAccountScope;
  address: TeamAddress;
  multiple: boolean;
  testID: string;
  excludedGroupIds: readonly string[];
  onChooseTeam?: () => void;
  onChoose: (principal: TeamCredentialAudiencePrincipal) => void;
}>) {
  const label = t('projects.deployments.editors.chosenAdd');
  return <TeamName serverId={props.address.serverId} teamId={props.address.teamId}>{name => <>
    {props.onChooseTeam ? <Item testID={`${props.testID}.team`} title={name} subtitle={t('shareSheet.team')}
      onPress={props.onChooseTeam} /> : null}
    <TeamCredentialAudiencePicker scope={props.scope} address={props.address} testID={props.testID}
      excludedGroupIds={props.excludedGroupIds} excludedMemberIds={[]}
      label={props.multiple ? `${label} · ${name}` : label} disabled={false} onChoose={props.onChoose} />
  </>}</TeamName>;
}

function TeamName({ serverId, teamId, children }: Readonly<{
  serverId: string; teamId: string; children: (name: string) => React.ReactNode;
}>) {
  const binding = useTeamBinding(serverId, teamId);
  return children(binding.kind === 'bound' && binding.state.kind === 'ready' ? binding.state.team.name : t('shareSheet.team'));
}

/** Who may deploy, in the words the Deployers control uses; the review reads the same words. */
export function deployersLabel(mode: DeployerMode): string {
  switch (mode) {
    case 'managers':
      return t('projects.deployments.deployersManagers');
    case 'members':
      return t('projects.deployments.deployersMembers');
    case 'chosen':
      return t('projects.deployments.deployersChosen');
  }
}
