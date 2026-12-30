import * as React from 'react';
import type { DeploymentNewProjectV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';

import { useProjectSource, useProjectSources } from '@/components/projects/sources/useProjectSources';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import { HappierField, HappierFieldRow } from '@happier-dev/plugin-ui/presentation';
import { useUnistyles } from 'react-native-unistyles';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Text } from '@/components/ui/text/Text';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useFeatureDecision } from '@/hooks/server/useFeatureDecision';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

/** The Project a new Environment is listed in: an existing one, or a new repository-free one created with it. */
export type DeploymentProjectSelection =
  | Readonly<{ projectSourceId: string; sourceRevision: number }>
  | Readonly<{ newProject: DeploymentNewProjectV1 }>;

/**
 * One Project choice for every flow that creates an Environment outside a Project page (a Store App, an adopted
 * Compose project): the Account's Projects, or a new one named here and owned by the person or a Team they are in.
 * The new Project's request key is stable per name and owner, so a retried review keeps the Source creator's identity.
 */
export function useDeploymentProjectChoice(input: Readonly<{ lifetime: ServerAccountScopeLifetime; initialNewProjectName?: string;
  initiallyNew?: boolean; fixedProjectSourceId?: string; selectorsVisible?: boolean;
  /** The Project the flow was opened from: chosen to start with, still changeable (R16-D10). */
  initialProjectSourceId?: string }>) {
  const { serverId, accountId } = input.lifetime.scope;
  const fixed = input.fixedProjectSourceId !== undefined;
  const selectorsVisible = input.selectorsVisible !== false;
  const sources = useProjectSources(input.lifetime.scope, {
    enabled: !fixed && (selectorsVisible || input.initialProjectSourceId !== undefined),
  }).state;
  const projectRead = useProjectSource(fixed ? input.lifetime : null, input.fixedProjectSourceId ?? null);
  const fixedProject = projectRead.source?.source ?? null;
  const [sourceId, setSourceId] = React.useState<string | null>(input.initialProjectSourceId ?? null);
  const [newProject, setNewProject] = React.useState(!fixed && input.initiallyNew === true && !input.initialProjectSourceId);
  const [newProjectName, setNewProjectName] = React.useState(input.initialNewProjectName ?? '');
  const [ownerId, setOwnerId] = React.useState('account');
  const [teamsDemanded, setTeamsDemanded] = React.useState(false);
  const demandTeams = React.useCallback(() => { setTeamsDemanded(true); }, []);
  const teamsDirectory = useTeamsDirectory({
    serverIds: [serverId],
    enabled: !fixed && selectorsVisible && (teamsDemanded || newProject && ownerId.startsWith('team:')),
  });
  // Only a Team whose settings the person manages can hold a Project they create (the Home's own rule).
  const creatableTeams = React.useMemo(() => teamsDirectory.rows.flatMap((row) =>
    row.address.serverId === serverId && row.team.capabilities.manageSettings ? [row.team] : []), [serverId, teamsDirectory.rows]);
  const owner = React.useMemo(() => ownerId.startsWith('team:')
    ? { kind: 'team' as const, teamId: ownerId.slice('team:'.length) }
    : { kind: 'account' as const, accountId }, [accountId, ownerId]);
  const newProjectKey = React.useRef<Readonly<{ identity: string; requestKey: string }> | null>(null);
  const [newProjectGeneration, setNewProjectGeneration] = React.useState(0);
  const resetNewProjectRequestKey = React.useCallback(() => {
    newProjectKey.current = null;
    setNewProjectGeneration((generation) => generation + 1);
  }, []);
  const source = fixed ? fixedProject : newProject ? null : sources.rows.find((row) => row.id === sourceId) ?? null;
  const selection = React.useMemo((): DeploymentProjectSelection | null => {
    if (!fixed && newProject) {
      const name = newProjectName.trim();
      if (!name) return null;
      const identity = JSON.stringify([name, owner]);
      if (newProjectKey.current?.identity !== identity) newProjectKey.current = { identity, requestKey: randomUUID() };
      return { newProject: { name, owner, requestKey: newProjectKey.current.requestKey } };
    }
    return source ? { projectSourceId: source.id, sourceRevision: source.revision } : null;
  }, [fixed, newProject, newProjectGeneration, newProjectName, owner, source]);
  const missing = fixed
    ? fixedProject ? null : t(projectRead.status === 'initial' || projectRead.status === 'loading'
      ? 'capabilities.store.appPage.projectsLoading' : 'common.unavailable')
    : newProject
    ? !newProjectName.trim() ? t('capabilities.store.appPage.nameProject') : null
    : !source ? t('capabilities.store.appPage.chooseProject') : null;
  return { selection, missing, newProject, newProjectName, setNewProject, setNewProjectName, sourceId, setSourceId,
    ownerId, setOwnerId, demandTeams, sources, teams: teamsDirectory.rows, creatableTeams, serverId, fixed, fixedProject,
    /** Whose Project the Environment goes in, also before a new Project has its name; null while none is chosen. */
    owner: newProject && !fixed ? owner : source?.owner ?? null,
    resetNewProjectRequestKey };
}

export type DeploymentProjectChoiceModel = ReturnType<typeof useDeploymentProjectChoice>;

/** Above this many choices a select offers search, as the Machine field does. */
export const DEPLOYMENT_PROJECT_SEARCH_FROM = 8;
/** The Project field's choice id for a new Project; a Source id is never this word. */
export const DEPLOYMENT_NEW_PROJECT_CHOICE_ID = 'new';

/**
 * The Project field (a select: an Account can hold many Projects), then a new Project's own inputs directly
 * beneath it in the same section, so choosing New project shows its name and owner where the eye already is.
 */
export function DeploymentProjectChoiceGroups(props: Readonly<{
  model: DeploymentProjectChoiceModel;
  testIDPrefix: string;
  description: string;
  newProjectHint: string;
  /**
   * `flow`: a flow sheet's stacked fields (Deploy an app's Setup), never a titled section with a label-left row
   * (UI-FIDELITY-R3 R3-1). Project and a new Project's name pair; its owner follows.
   */
  presentation?: 'item' | 'flow';
  /** Read-only in a flow: a saved draft's Setup while its deploy asks (UI-FIDELITY-R3 R3-6, R4-2). */
  readOnly?: boolean;
}>) {
  const { model, testIDPrefix } = props;
  const [projectMenuOpen, setProjectMenuOpen] = React.useState(false);
  const [ownerMenuOpen, setOwnerMenuOpen] = React.useState(false);
  const teamsFeatureEnabled = useFeatureDecision('teams', { scopeKind: 'spawn', serverId: model.serverId })?.state === 'enabled';
  const projectItems = React.useMemo((): DropdownMenuItem[] => [
    { id: DEPLOYMENT_NEW_PROJECT_CHOICE_ID, title: t('capabilities.store.appPage.projectNew'), subtitle: props.newProjectHint,
      checked: model.newProject },
    ...model.sources.rows.map((row): DropdownMenuItem => ({ id: row.id, title: row.name,
      checked: !model.newProject && model.sourceId === row.id })),
  ], [model.newProject, model.sourceId, model.sources.rows, props.newProjectHint]);
  const ownerItems = React.useMemo((): DropdownMenuItem[] => [
    { id: 'account', title: t('capabilities.store.appPage.projectOwnerYou'), checked: model.ownerId === 'account' },
    ...model.teams
      .filter((row) => row.address.serverId === model.serverId)
      .map((row): DropdownMenuItem => ({ id: `team:${row.team.id}`, title: row.team.name, checked: model.ownerId === `team:${row.team.id}` })),
  ], [model.ownerId, model.serverId, model.teams]);
  const selectedId = model.newProject ? DEPLOYMENT_NEW_PROJECT_CHOICE_ID : model.sourceId ?? '';
  if (props.presentation === 'flow') return <DeploymentProjectChoiceFields model={model} testIDPrefix={testIDPrefix}
    projectItems={projectItems} ownerItems={ownerItems} selectedId={selectedId} offerOwner={teamsFeatureEnabled || ownerItems.length > 1}
    readOnly={props.readOnly === true} />;
  if (model.fixed) return (
    <ItemGroup testID={`${testIDPrefix}.group`}>
      <Item testID={testIDPrefix} mode="info" title={t('capabilities.store.appPage.projectTitle')}
        subtitle={model.fixedProject?.name ?? model.missing ?? undefined} />
    </ItemGroup>
  );
  return (
    <ItemGroup testID={`${testIDPrefix}.group`} title={t('capabilities.store.appPage.projectTitle')} description={props.description}>
      <DropdownMenu
        testID={testIDPrefix}
        open={projectMenuOpen}
        onOpenChange={setProjectMenuOpen}
        search={projectItems.length > DEPLOYMENT_PROJECT_SEARCH_FROM}
        items={projectItems}
        selectedId={selectedId}
        onSelect={(id) => {
          setProjectMenuOpen(false);
          if (id === DEPLOYMENT_NEW_PROJECT_CHOICE_ID) { model.setNewProject(true); model.setSourceId(null); }
          else if (id) { model.setNewProject(false); model.setSourceId(id); }
        }}
        itemTrigger={{
          // The section is named Project; its first row says what the choice does, never "Project" twice.
          title: t('capabilities.store.appPage.projectSaveTo'),
          placeholder: model.sources.status === 'loading' && model.sources.rows.length === 0
            ? t('capabilities.store.appPage.projectsLoading')
            : t('capabilities.store.appPage.projectPlaceholder'),
          showSelectedSubtitle: false,
        }}
      />
      {model.newProject ? (
        <Item
          title={t('capabilities.store.appPage.projectNameLabel')}
          // A field is a row like its neighbours: label left, field right; a phone stacks it (R2-D5).
          accessoryLayout="adaptive"
          rightElement={
            <FieldTextInput
              testID={`${testIDPrefix}.newName`}
              value={model.newProjectName}
              onChangeText={model.setNewProjectName}
              accessibilityLabel={t('capabilities.store.appPage.projectNameLabel')}
            />
          }
          showChevron={false}
        />
      ) : null}
      {/* Owner is offered when Teams are enabled on this Home (loaded on open) or when Team rows are already present. */}
      {model.newProject && (teamsFeatureEnabled || ownerItems.length > 1) ? (
        <DropdownMenu
          testID={`${testIDPrefix}.owner`}
          open={ownerMenuOpen}
          onOpenChange={(open) => {
            setOwnerMenuOpen(open);
            if (open) model.demandTeams();
          }}
          items={ownerItems}
          selectedId={model.ownerId}
          onSelect={(id) => { setOwnerMenuOpen(false); if (id) model.setOwnerId(id); }}
          itemTrigger={{ title: t('capabilities.store.appPage.projectOwnerLabel') }}
        />
      ) : null}
    </ItemGroup>
  );
}

function DeploymentProjectChoiceFields(props: Readonly<{
  model: DeploymentProjectChoiceModel;
  testIDPrefix: string;
  projectItems: readonly DropdownMenuItem[];
  ownerItems: readonly DropdownMenuItem[];
  selectedId: string;
  offerOwner: boolean;
  readOnly: boolean;
}>) {
  const { model, testIDPrefix } = props;
  const { theme } = useUnistyles();
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const label = t('capabilities.store.appPage.projectTitle');
  if (model.fixed) return (
    <HappierField testID={testIDPrefix} label={label} theme={pluginTheme}>
      <Text variant="body" numberOfLines={1}>{model.fixedProject?.name ?? model.missing ?? ''}</Text>
    </HappierField>
  );
  const chosen = props.projectItems.find(item => item.id === props.selectedId) ?? null;
  const project = (
    <FlowSelectField key="project" testID={testIDPrefix} label={label} items={props.projectItems} selectedId={props.selectedId}
      search={props.projectItems.length > DEPLOYMENT_PROJECT_SEARCH_FROM} readOnly={props.readOnly}
      value={chosen?.title ?? (model.sources.status === 'loading' && model.sources.rows.length === 0
        ? t('capabilities.store.appPage.projectsLoading') : t('capabilities.store.appPage.projectPlaceholder'))}
      prompt={chosen === null}
      onSelect={(id) => {
        if (id === DEPLOYMENT_NEW_PROJECT_CHOICE_ID) { model.setNewProject(true); model.setSourceId(null); }
        else { model.setNewProject(false); model.setSourceId(id); }
      }} />
  );
  const owner = model.newProject && props.offerOwner ? (
    <FlowSelectField testID={`${testIDPrefix}.owner`} label={t('capabilities.store.appPage.projectOwnerLabel')}
      items={props.ownerItems} selectedId={model.ownerId} readOnly={props.readOnly}
      value={props.ownerItems.find(item => item.id === model.ownerId)?.title ?? t('capabilities.store.appPage.projectOwnerYou')}
      onOpen={model.demandTeams} onSelect={model.setOwnerId} />
  ) : null;
  if (!model.newProject) return project;
  return <>
    <HappierFieldRow testID={`${testIDPrefix}.pair`} stack="narrow">
      {[project, (
        <HappierField key="name" testID={`${testIDPrefix}.newNameField`} label={t('capabilities.store.appPage.projectNameLabel')}
          readOnly={props.readOnly} theme={pluginTheme}>
          <FieldTextInput testID={`${testIDPrefix}.newName`} value={model.newProjectName} onChangeText={model.setNewProjectName}
            accessibilityLabel={t('capabilities.store.appPage.projectNameLabel')} />
        </HappierField>
      )]}
    </HappierFieldRow>
    {owner}
  </>;
}
