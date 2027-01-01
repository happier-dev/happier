import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { DEFAULT_SESSION_PRESET_ID } from '@happier-dev/protocol/profiles/visibilityV1';

import type { ProfilesListProps } from '@/components/profiles/ProfilesList';
import { useDescribePresetTeam } from '@/components/profiles/usePresetOwnerGroups';
import { CREWS_COLLECTION_ROOT, crewSettingsHref, newCrewRoute } from '@/components/settings/crews/crewCollectionRoutes';
import { PROFILES_COLLECTION_ROOT } from '@/components/settings/profiles/profileCollectionRoutes';
import type { IssueReviewerControls } from '@/components/sessions/new/starters/issueReviewers';
import { Switch } from '@/components/ui/forms/Switch';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { storage, useAuthoringMemoryField } from '@/sync/domains/state/storage';
import { useActionsThatGoAheadUnderAskMe } from '@/components/settings/levels/useActionsThatGoAheadUnderAskMe';
import { approvalInvolvementTitle } from '@/components/settings/levels/approvalInvolvementWords';
import { getProfileDisplayName } from '@/components/profiles/profileDisplay';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

import { StartAsPicker } from './StartAsPicker';
import { readLastUsedCrewId } from './readLastUsedCrewId';
import { buildSessionStartFacts } from './sessionStartFacts';
import { startAsChoiceKey, type NewSessionCrewSelection, type NewSessionRoleSelection, type NewSessionStartSetup, type StartAsChoice, type StartAsFact, type StartAsFolder, type StartAsListRow, type StartAsRow, type StartAsSection } from './startAsPickerTypes';
import { useIssueReviewersQuestion } from './useIssueReviewersQuestion';
import { useStartAsCrewSource } from './useStartAsCrewSource';
import { useStartAsPresetSource } from './useStartAsPresetSource';
import { useStartAsRoleSource } from './useStartAsRoleSource';
import { useStartFolderName } from './useStartFolderName';
import { useWaysOfWorkingSection } from './useWaysOfWorkingSection';

type Props = Readonly<{
  maxHeight: number;
  presentation?: 'popover' | 'sheet';
  requestClose: () => void;
  /** Part of a page, not opened over it. */
  inline?: boolean;
  /** The composer's Preset choice and its callbacks, the same ones every Preset list uses. */
  profilesListProps: ProfilesListProps;
  serverId?: string | null;
  machineName?: string | null;
  /** Null: this start has no folder of the person's. Absent where the composer has none to choose. */
  folder?: StartAsFolder | null;
  /** What this start may do without asking, as the composer says it; absent while the chosen setup decides it. */
  permissionLabel?: string | null;
  /** Read only here, while the picker is open: what this start applies and where each value comes from. */
  readStartSetup?: () => NewSessionStartSetup;
  /** Absent where this composer can't start as a Role or a Crew; its section is then not listed. */
  roleSelection?: NewSessionRoleSelection;
  crewSelection?: NewSessionCrewSelection;
  /** Puts a way of working's request into the message; absent where there is no message, and no ways are listed. */
  onUseRequest?: (request: string) => void;
  /** Who plans from the attached issue; absent where this start takes none. */
  issueReviewers?: IssueReviewerControls;
  useOwnAccount?: () => void;
}>;

/**
 * The New session composer's Start as body: Presets, ways of working, Crews and Roles from their owners, mounted only while the
 * picker is open. The choice goes to the composer's existing owners (`onPressProfile`, `crewSelection`, `roleSelection`).
 */
export function NewSessionStartAsContent(props: Props) {
  const router = useRouter();
  const lastUsedProfile = useAuthoringMemoryField('lastUsedProfile');
  const { crewSelection, profilesListProps, requestClose, roleSelection } = props;
  const { getProfileDisabled, getProfileSubtitleExtra, onEditProfile, onPressProfile } = profilesListProps;
  const describeUnavailable = React.useCallback(
    (profile: AIBackendProfile) => getProfileDisabled?.(profile)
      ? getProfileSubtitleExtra?.(profile) ?? t('common.unavailable') : null,
    [getProfileDisabled, getProfileSubtitleExtra],
  );
  const describeNote = React.useCallback(
    (profile: AIBackendProfile) => getProfileDisabled?.(profile) ? null : getProfileSubtitleExtra?.(profile) ?? null,
    [getProfileDisabled, getProfileSubtitleExtra],
  );
  const account = useServerCredentialAccountScopeResolution(props.serverId);
  const describeTeam = useDescribePresetTeam(account.kind === 'bound' ? account.scope : null);
  const presets = useStartAsPresetSource({
    profiles: profilesListProps.customProfiles,
    favoriteProfileIds: profilesListProps.favoriteProfileIds,
    machineId: profilesListProps.machineId,
    serverId: props.serverId,
    defaultPresetId: DEFAULT_SESSION_PRESET_ID,
    describeUnavailable,
    describeNote,
    describeTeam,
    onEditPreset: onEditProfile,
  });
  const roles = useStartAsRoleSource(props.serverId, { runsAs: 'session', accountLifetime: roleSelection?.accountLifetime });
  const { serverId } = props;
  const onNewCrew = React.useCallback(
    () => router.push(crewSettingsHref(newCrewRoute(), serverId ?? undefined)),
    [router, serverId],
  );
  const crews = useStartAsCrewSource(crewSelection, onNewCrew, serverId);

  const { onUseRequest } = props;
  const ways = useWaysOfWorkingSection({ scope: account.kind === 'bound' ? account.scope : null, withCrews: crewSelection !== undefined, onUseRequest, onRequestClose: requestClose });

  const project = crewSelection?.project ?? null;
  const hasCrewSelection = crewSelection !== undefined;
  const hasRoleSelection = roleSelection !== undefined;
  const sections = React.useMemo((): StartAsSection[] => {
    const projectRows = project ? [...projectPresetRows(project, presets.source), ...crews.projectRows] : [];
    return [
      ...(projectRows.length > 0 ? [{
        id: 'project',
        title: project?.name ?? t('newSession.crewStart.project'),
        leads: true,
        source: { status: 'ready' as const, rows: projectRows },
      }] : []),
      { id: 'presets', title: t('newSession.startAs.presetsTitle'), description: t('newSession.startAs.presetsDescription'), source: presets.source },
      ...(ways ? [ways] : []),
      ...(hasCrewSelection ? [{ id: 'crews', title: t('newSession.startAs.crewsTitle'), description: t('newSession.startAs.crewsDescription'), source: crews.source }] : []),
      ...(hasRoleSelection ? [{ id: 'roles', title: t('newSession.startAs.rolesTitle'), description: t('newSession.startAs.rolesDescription'), source: roles }] : []),
    ];
  }, [project, presets.source, ways, crews.projectRows, crews.source, roles, hasCrewSelection, hasRoleSelection]);

  const selected: StartAsChoice = crewSelection?.value ? { kind: 'crew', id: crewSelection.value }
    : roleSelection?.value ? { kind: 'role', id: roleSelection.value }
      : { kind: 'preset', id: profilesListProps.selectedProfileId || DEFAULT_SESSION_PRESET_ID };
  // Recent: what was chosen when the picker opened, then the last Preset and the last Crew a Session started with.
  // It stays put while the picker is open, so choosing a Crew never moves the row under the pointer.
  const [recent] = React.useState((): StartAsChoice[] => {
    const lastCrewId = crewSelection ? readLastUsedCrewId(storage.getState().sessions) : null;
    const used: StartAsChoice[] = [
      ...(typeof lastUsedProfile === 'string' && lastUsedProfile.length > 0 ? [{ kind: 'preset' as const, id: lastUsedProfile }] : []),
      ...(lastCrewId ? [{ kind: 'crew' as const, id: lastCrewId }] : []),
    ];
    return [selected, ...used.filter((choice) => startAsChoiceKey(choice) !== startAsChoiceKey(selected))];
  });

  const folderName = useStartFolderName(props.serverId, props.folder ?? null);
  const folder = props.folder === undefined ? null : folderName;
  const composerFacts = React.useMemo((): StartAsFact[] => [
    ...(props.permissionLabel ? [{ id: 'permission', label: t('newSession.startAs.permission'), value: props.permissionLabel }] : []),
    ...(props.machineName ? [{ id: 'machine', label: t('newSession.startAs.machine'), value: props.machineName }] : []),
    ...(folder ? [{ id: 'folder', label: t('newSession.wizardSection.folder'), ...folder }] : []),
  ], [folder, props.machineName, props.permissionLabel]);

  const { readStartSetup, machineName } = props;
  const goesAhead = useActionsThatGoAheadUnderAskMe(account.kind === 'bound' ? account.scope : null);
  const startFacts = React.useMemo(() => {
    const start = readStartSetup?.();
    if (!start) return undefined;
    const preset = start.provenance?.profileId ? presets.profileById.get(start.provenance.profileId) : undefined;
    const { source, value } = start.involvement;
    return buildSessionStartFacts({ agent: start.agent, model: start.model, permission: start.permission, machine: machineName, folder,
      involvement: { value: approvalInvolvementTitle(value), source: source === 'request' ? 'composer' : source === 'crew-row' ? 'row' : source },
      goesAhead: value === 'ask' ? goesAhead : null },
      start.provenance, preset ? getProfileDisplayName(preset) : null, start.account, props.serverId);
  }, [folder, goesAhead, machineName, presets.profileById, props.serverId, readStartSetup]);

  const onChoose = useEventCallback((row: StartAsListRow) => {
    if (row.kind === 'way') ways?.use(row.id);
    else if (row.kind === 'role') roleSelection?.onChange(row.id);
    else if (row.kind === 'crew') crewSelection?.onChange(row.id);
    else if (row.id === DEFAULT_SESSION_PRESET_ID) profilesListProps.onPressDefaultEnvironment?.();
    else {
      const profile = presets.profileById.get(row.id);
      if (profile) void onPressProfile?.(profile);
    }
  });
  const onEditAll = useEventCallback(() => {
    if (crewSelection?.value) router.push(crewSettingsHref(CREWS_COLLECTION_ROOT, props.serverId ?? undefined));
    else router.push(PROFILES_COLLECTION_ROOT);
  });

  const reviewers = useIssueReviewersQuestion({
    controls: props.issueReviewers, accountLifetime: roleSelection?.accountLifetime, serverId: props.serverId,
    machineId: profilesListProps.machineId, directory: props.folder?.path, maxHeight: props.maxHeight,
  });
  const crewRow = crewSelection?.value ? (
    <Item
      title={t('newSession.crewStart.keepRunningAsBot')}
      subtitle={t('newSession.crewStart.botDescription')}
      showChevron={false}
      rightElement={(
        <Switch
          testID="new-session-crew-bot"
          value={crewSelection.keepRunningAsBot}
          accessibilityLabel={t('newSession.crewStart.keepRunningAsBot')}
          onValueChange={crewSelection.onKeepRunningAsBotChange}
        />
      )}
    />
  ) : null;

  const picker = (
    <StartAsPicker
      sections={sections}
      recent={recent}
      selected={selected}
      composerFacts={composerFacts}
      startFacts={startFacts}
      onChoose={onChoose}
      onEditAll={onEditAll}
      editAllLabel={crewSelection?.value ? t('newSession.crewStart.editCrews') : undefined}
      pagination={crews.pagination}
      useOwnAccount={props.useOwnAccount}
      pinnedRow={crewRow || reviewers.row ? <>{crewRow}{reviewers.row}</> : undefined}
      maxHeight={props.maxHeight}
      presentation={props.presentation}
      inline={props.inline}
      onRequestClose={requestClose}
    />
  );
  // The list stays mounted under the reviewers' step, so its search and place are there on Back.
  return props.issueReviewers ? (
    <View>
      <View style={reviewers.step ? HIDDEN_UNDER_STEP : undefined}>{picker}</View>
      {reviewers.step}
    </View>
  ) : picker;
}

const HIDDEN_UNDER_STEP = Object.freeze({ display: 'none' as const });

/** The Project's winning default Preset, tagged; one this person can't open stays listed and says why. */
function projectPresetRows(
  project: NonNullable<NewSessionCrewSelection['project']>,
  presets: ReturnType<typeof useStartAsPresetSource>['source'],
): StartAsRow[] {
  if (!project.presetId) return [];
  const tag = t('newSession.crewStart.projectDefault');
  const listed = presets.status === 'ready' ? presets.rows.find((row) => row.id === project.presetId) : undefined;
  if (listed) return [{ ...listed, tag }];
  return [{
    kind: 'preset',
    id: project.presetId,
    title: t('newSession.wizardSection.profile'),
    tag,
    summary: '',
    mark: <Icon name="sliders-horizontal" size={ICON_SIZE.sm} />,
    details: { sections: [] },
    unavailable: {
      reason: [project.unlistedPreset?.label, project.unlistedPreset?.hint].filter(Boolean).join(' · ') || t('projects.sessionDefaults.referenceUnavailable'),
      pending: project.unlistedPreset?.unavailable === false,
    },
  }];
}
