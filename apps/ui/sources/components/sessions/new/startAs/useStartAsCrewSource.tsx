import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import type { CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import { CrewMark } from '@/agents/presentation/CrewMark';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import type { CrewEditorActions, CrewSummary } from '@/components/settings/crews/crewEditorActions';
import { useCrewMarkIds } from '@/components/settings/crews/crewMarks';
import { projectCrewRows } from '@/components/settings/crews/crewRows';
import { useCrewCollection, useCrewDetail, useScopedCrewActions } from '@/components/settings/crews/useCrewCollection';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import type { SelectionListProps } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { useProjectCrewReferences } from '@/hooks/projects/useProjectCrewReferences';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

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
  const { api, ready } = useScopedCrewActions(serverId, selection !== undefined);
  const crews = useCrewCollection(api, ready);
  const roles = useRoleCatalog(serverId);
  const markId = useCrewMarkIds(roles.entries);
  const roleNames = React.useMemo(
    () => new Map(roles.entries.map((entry) => [entry.roleId, roleDisplayName(entry.role)])),
    [roles.entries],
  );
  const projectCrewIds = selection?.project?.crewIds ?? NO_CREWS;
  // Only attached Crews outside the loaded list need their own header.
  const unlistedCrewIds = crews.pending
    ? NO_CREWS
    : projectCrewIds.filter((id) => !crews.items.some((crew) => crew.crewId === id));
  const homeAccount = useServerCredentialAccountScopeResolution(unlistedCrewIds.length > 0 ? serverId : null);
  const references = useProjectCrewReferences(homeAccount.kind === 'bound' ? homeAccount.scope : null, unlistedCrewIds);

  const toRow = React.useCallback((crew: Pick<CrewSummary, 'crewId' | 'name' | 'description' | 'icon' | 'marks'>): StartAsRow => ({
    kind: 'crew',
    id: crew.crewId,
    title: crew.name,
    summary: crew.description ?? '',
    mark: <CrewMark icon={crew.icon} agentIds={crew.marks.map(markId)} size={ICON_SIZE.sm} />,
    keepsOpen: true,
    details: {
      ...(crew.description ? { description: crew.description } : {}),
      sections: [{
        id: 'who',
        title: t('newSession.crewStart.who'),
        content: <StartAsCrewRoster api={api} ready={ready} crewId={crew.crewId} roleNames={roleNames}
          selection={selection?.value === crew.crewId ? selection : undefined} />,
      }],
    },
  }), [api, markId, ready, roleNames, selection]);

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

  const projectRows = projectCrewIds.map((id): StartAsRow => {
    const tag = t('newSession.crewStart.projectCrew');
    const crew = crews.items.find((item) => item.crewId === id);
    if (crew) {
      return {
        ...toRow(crew),
        tag,
        ...(crew.startable ? {} : { unavailable: { reason: t('projects.sessionDefaults.referenceUnavailable') } }),
      };
    }
    const reference = references.get(id);
    if (reference?.kind === 'ready') {
      return { ...toRow({ ...reference, crewId: id, name: reference.title }), tag };
    }
    return {
      kind: 'crew',
      id,
      title: t('crews.crew'),
      tag,
      summary: '',
      mark: <CrewMark agentIds={[]} size={ICON_SIZE.sm} />,
      details: { sections: [] },
      unavailable: reference
        ? { reason: reference.kind === 'notShared'
          ? t('projects.sessionDefaults.notShared')
          : t('projects.sessionDefaults.referenceUnavailable') }
        : { reason: t('common.loading'), pending: true },
    };
  });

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
function StartAsCrewRoster({ api, ready, crewId, roleNames, selection }: Readonly<{
  api: CrewEditorActions;
  ready: boolean;
  crewId: string;
  roleNames: ReadonlyMap<string, string>;
  selection?: NewSessionCrewSelection;
}>) {
  const styles = stylesheet;
  const { theme } = useUnistyles();
  const detail = useCrewDetail(api, crewId, ready && selection === undefined);
  const crew = selection?.selectedCrew ?? (detail.result?.ok ? detail.result.value.crew : null);
  const rows = React.useMemo(() => (crew ? projectCrewRows(crew).ordered : []), [crew]);
  if (!crew) {
    const failed = selection?.selectedCrewFailed ?? detail.result?.ok === false;
    return failed ? (
      <View style={styles.failed}>
        <Text variant="meta">{t('crews.loadFailed')}</Text>
        <TextLinkButton label={t('common.retry')} onPress={selection?.retrySelectedCrew ?? detail.retry} />
      </View>
    ) : <Text variant="meta">{t('common.loading')}</Text>;
  }
  const title = (row: NonNullable<CrewArtifactV1['lead']>) => row.label
    ?? (row.roleId ? roleNames.get(row.roleId) ?? t('roles.rail.unavailableRole') : t('crews.rowName'));
  return <>{rows.map(({ row, depth }) => {
    const setup = row.setup?.kind === 'preset' ? row.setup.presetName
      : row.setup?.kind === 'crew' ? row.setup.crewName
        : row.setup ? t('crews.customAgent') : t('crews.roleDefault');
    const kind = depth === 0 ? t('crews.lead') : row.as === 'subagent' ? t('crews.subagents') : t('crews.sessions');
    return (
      <View key={row.rowId} style={{ marginStart: depth * theme.space.s12 }}>
        <Item title={title(row)} subtitle={row.job} detail={`${kind} · ${setup}`} />
      </View>
    );
  })}</>;
}

const stylesheet = StyleSheet.create((theme) => ({
  failed: { gap: theme.space.s4, alignItems: 'flex-start' },
}));
