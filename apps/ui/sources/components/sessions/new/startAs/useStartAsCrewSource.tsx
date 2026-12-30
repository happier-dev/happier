import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { buildCrewRosterMarkV1, type CrewArtifactV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';

import { CrewMark } from '@/agents/presentation/CrewMark';
import { presentProjectCrewReference } from '@/components/projects/sessionDefaults/presentProjectCrewReference';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import type { CrewEditorActions, CrewSummary } from '@/components/settings/crews/crewEditorActions';
import { crewMarkAgentIds, useCrewMarkIds } from '@/components/settings/crews/crewMarks';
import { CrewRosterList } from '@/components/settings/crews/CrewRosterList';
import { crewRowSetupLabel, crewRowTitle } from '@/components/settings/crews/crewRowPresentation';
import { useCrewLeadProblem } from '@/components/settings/crews/useCrewLeadProblem';
import { useCrewCollection, useCrewDetail, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { readSetupEngine } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import type { SelectionListProps } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { useProjectCrewReferences } from '@/hooks/projects/useProjectCrewReferences';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { describeArtifactTeam } from '@/components/artifacts/owner/groupArtifactsByOwner';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import type { NewSessionCrewSelection, StartAsRow, StartAsSource } from './startAsPickerTypes';

const NO_CREWS: readonly string[] = [];

export type StartAsCrewSource = Readonly<{
  /** Every Crew with a lead; a Crew without one is a Subagents list and starts nothing. */
  source: StartAsSource;
  /** The Project's attached Crews in its order, unreadable ones included with their reason. */
  projectRows: ReadonlyArray<StartAsRow>;
  pagination: SelectionListProps['pagination'];
}>;

/** Crews as Start as rows, from the one Crew collection owner. Mounted only while the picker is open. */
export function useStartAsCrewSource(
  selection: NewSessionCrewSelection | undefined,
  onNewCrew: () => void,
  serverId?: string | null,
): StartAsCrewSource {
  const { api, ready, scope } = useScopedCrewActions(serverId, selection !== undefined);
  const crews = useCrewCollection(api, ready);
  const roles = useRoleCatalog(serverId);
  const presets = useHomeAiLaunchProfileCatalog(scope);
  const markId = useCrewMarkIds(roles.entries, presets.profiles);
  const leadProblem = useCrewLeadProblem(presets, roles);
  const roleNames = React.useMemo(
    () => new Map(roles.entries.map((entry) => [entry.roleId, roleDisplayName(entry.role)])),
    [roles.entries],
  );
  const projectCrewIds = selection?.project?.crewIds ?? NO_CREWS;
  const settingsHref = selection?.project?.settingsHref;
  // Only attached Crews outside the loaded list need their own header.
  const unlistedCrewIds = crews.pending
    ? NO_CREWS
    : projectCrewIds.filter((id) => !crews.items.some((crew) => crew.crewId === id));
  const homeAccount = useServerCredentialAccountScopeResolution(unlistedCrewIds.length > 0 ? serverId : null);
  const references = useProjectCrewReferences(homeAccount.kind === 'bound' ? homeAccount.scope : null, unlistedCrewIds);

  const toRow = React.useCallback((crew: Pick<CrewSummary, 'crewId' | 'name' | 'description' | 'icon' | 'marks' | 'startable'> & Partial<Pick<CrewSummary, 'owner' | 'ownerDisplayName'>>): StartAsRow => {
    const problem = crew.startable ? leadProblem(crew) : t('projects.sessionDefaults.referenceUnavailable');
    const team = describeArtifactTeam(crew);
    const [lead, ...others] = crew.marks.map((mark) => crewRowTitle(mark, roles.entries.find((entry) => entry.roleId === mark.roleId), roles.status));
    // A Crew's own words lead; without them the row says who is in it and the details whom you talk to.
    const summary = crew.description ?? (lead && others.length > 0 ? t('newSession.crewStart.leadWith', { lead, names: joinList(others) }) : lead ?? '');
    const description = crew.description ?? (lead && others.length > 0 ? t('newSession.crewStart.talkToLead', { lead }) : undefined);
    return {
    ...(problem ? { unavailable: { reason: problem } } : {}),
    kind: 'crew',
    id: crew.crewId,
    title: crew.name,
    ...(team ? { tag: team } : {}),
    summary,
    mark: <CrewMark icon={crew.icon} agentIds={crewMarkAgentIds(crew, markId)} size={ICON_SIZE.sm} />,
    keepsOpen: true,
    details: {
      ...(description ? { description } : {}),
      sections: [{
        id: 'who',
        title: t('newSession.crewStart.who'),
        content: <StartAsCrewRoster serverId={serverId} api={api} ready={ready} crewId={crew.crewId} roleNames={roleNames} markId={markId}
          selection={selection?.value === crew.crewId ? selection : undefined} />,
      }],
    },
    };
  }, [api, leadProblem, markId, ready, roleNames, roles.entries, roles.status, selection, serverId]);

  const { failure, items, pending, refresh } = crews;
  // One failure is one source object: the picker's Retry asks again only for a failure it has already shown.
  const unread = React.useMemo((): StartAsSource => failure
    ? { status: 'failed', message: t('crews.loadFailed'), retry: refresh }
    : { status: 'loading' }, [failure, refresh]);
  const read = React.useMemo((): StartAsSource => ({
    status: 'ready',
    rows: items.filter((crew) => crew.startable).map(toRow),
    empty: { text: t('crews.homeDescription'), actionLabel: t('crews.newCrew'), onAction: onNewCrew },
  }), [items, onNewCrew, toRow]);
  const source = items.length > 0 || (!pending && !failure) ? read : unread;

  const projectRows = React.useMemo(() => projectCrewIds.map((id): StartAsRow => {
    const tag = t('newSession.crewStart.projectCrew');
    const crew = items.find((item) => item.crewId === id);
    if (crew) return { ...toRow(crew), tag };
    const reference = references.get(id);
    if (reference?.kind === 'ready') {
      return { ...toRow({ ...reference, crewId: id, name: reference.title }), tag };
    }
    const { title, reason } = presentProjectCrewReference(reference);
    return {
      kind: 'crew',
      id,
      title,
      tag,
      summary: '',
      mark: <CrewMark agentIds={[]} size={ICON_SIZE.sm} />,
      details: { sections: [] },
      unavailable: reference ? {
        reason,
        ...(settingsHref ? { settingsLink: { href: settingsHref, label: t('projects.pages.defaults') } } : {}),
      } : { reason, pending: true },
    };
  }), [items, projectCrewIds, references, settingsHref, toRow]);

  return {
    source,
    projectRows,
    pagination: crews.cursor ? {
      requestKey: crews.cursor,
      loadingMore: crews.pending,
      hasMore: true,
      onEndReached: crews.more,
      onRetry: crews.more,
      error: crews.failure ? t('crews.loadFailed') : undefined,
      loadingLabel: t('common.loading'),
      moreLabel: t('crews.more'),
      retryLabel: t('common.retry'),
    } : undefined,
  };
}

/** Who is in a Crew: its lead, then the agents under it. Read when its details show; a chosen Crew is already read. */
function StartAsCrewRoster({ serverId, api, ready, crewId, roleNames, markId, selection }: Readonly<{
  serverId?: string | null;
  markId: ReturnType<typeof useCrewMarkIds>;
  api: CrewEditorActions;
  ready: boolean;
  crewId: string;
  roleNames: ReadonlyMap<string, string>;
  selection?: NewSessionCrewSelection;
}>) {
  const styles = stylesheet;
  const detail = useCrewDetail(api, crewId, ready && selection === undefined);
  const crew = selection?.selectedCrew ?? (detail.result?.ok ? detail.result.value.crew : null);
  if (!crew) {
    const failed = selection?.selectedCrewFailed ?? detail.result?.ok === false;
    return failed ? (
      <View style={styles.failed}>
        <Text variant="meta">{t('crews.loadFailed')}</Text>
        <TextLinkButton label={t('common.retry')} onPress={selection?.retrySelectedCrew ?? detail.retry} />
      </View>
    ) : <Text variant="meta">{t('common.loading')}</Text>;
  }
  return <CrewStartRoster crew={crew} serverId={serverId} roleNames={roleNames} markId={markId} />;
}

/** The agents of a Crew that has been read, each with its own mark, name and engine. */
export function CrewStartRoster({ crew, serverId, roleNames, markId }: Readonly<{
  crew: CrewArtifactV1;
  serverId?: string | null;
  roleNames: ReadonlyMap<string, string>;
  markId: ReturnType<typeof useCrewMarkIds>;
}>) {
  const presentEngine = useRoleEnginePresentation(serverId);
  const agentIdForRow = React.useCallback((row: CrewRowV1, starters: readonly CrewRowV1[]) =>
    markId(buildCrewRosterMarkV1(row), starters.map(buildCrewRosterMarkV1)), [markId]);
  return <CrewRosterList crew={crew} density="compact" agentIdForRow={agentIdForRow}
    titleOf={(row) => row.label ?? (row.roleId ? roleNames.get(row.roleId) ?? t('roles.rail.unavailableRole') : t('crews.rowName'))}
    metaOf={({ setup }) => {
      if (!setup) return undefined;
      const engine = setup.kind === 'custom' ? readSetupEngine(setup.setup) : undefined;
      return (engine && presentEngine(engine).label) ?? crewRowSetupLabel(setup, '');
    }} />;
}

const stylesheet = StyleSheet.create((theme) => ({
  failed: { gap: theme.space.s4, alignItems: 'flex-start' },
}));
