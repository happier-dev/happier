import * as React from 'react';

import {
  TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1,
  teamSharedResourceSummaryRowKeyV1,
  type TeamSharedResourceSummaryRowV1,
} from '@happier-dev/protocol/teams/teamShareableResourceKindV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { ReservedShape } from '@/components/ui/lists/ReservedShape';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { useTeamSharedResourcesSummary } from '@/hooks/teams/useTeamSharedResourcesSummary';
import { homeDomainFailureFromActionFailure } from '@/sync/api/home/homeDomainActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { usePreferredLanguage, t } from '@/text';

import { credentialFailureMessage } from './credentials/teamCredentialPresentation';
import type { TeamSectionContext } from './teamSectionContext';
import { teamReadFailureLabel } from './teamMutationPresentation';
import { TeamReadFailureRows } from './TeamReadFailureRows';
import { useTeamReadFailureAction } from './useTeamReadFailureAction';
import { creatableTeamSharedKinds, TeamSharedNewMenu } from './shared/TeamSharedKindScreen';
import { TEAM_SHARED_KIND_PRESENTATION, readTeamSharedListKind } from './shared/teamSharedKindPresentation';
import { teamCredentialsPath, teamSessionsPath, teamSharedCollectionPath, teamSharedKindPath } from './teamsRoutes';

/**
 * While its one summary read runs with nothing last-known, the section holds the empty card's own box (the
 * invitation to share, drawn unseen) with one quiet row over it: a Team with nothing shared (the usual answer)
 * lands in exactly that box, and nothing under the section moves. How many kinds a Team has shared is never guessed.
 */
const LOADING_ROWS = 1;

export type TeamSharedOverviewRow = TeamSharedResourceSummaryRowV1;

export type TeamSharedBeside = Readonly<{
  openKey: string | null;
  onOpen: (row: TeamSharedOverviewRow, team: Readonly<{
    teamName: string;
    address: TeamAddress;
    scope: ServerAccountScope;
  }>) => void;
}>;

export function teamSharedOverviewRowKey(row: TeamSharedOverviewRow): string {
  return teamSharedResourceSummaryRowKeyV1(row);
}

/** Sessions and Credentials keep their shipped Team pages; every other listed kind opens its own Team list. */
function kindDestination(
  row: TeamSharedOverviewRow,
  address: TeamAddress,
) {
  const { kind } = row;
  if (kind === 'sessions') return teamSessionsPath(address);
  if (kind === 'credentials') return teamCredentialsPath(address);
  if (row.kind === TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1) return teamSharedCollectionPath(address, row.collection);
  const listKind = readTeamSharedListKind(kind);
  return listKind ? teamSharedKindPath(address, listKind) : null;
}

/** A kind is listed when someone shared one, or when its owner could not count it (unknown is never 0). */
function isListed(row: TeamSharedResourceSummaryRowV1): boolean {
  return row.status === 'unavailable' || row.count > 0;
}

/**
 * "Shared with this Team" (plan F §5, lab L12-overview): one row per resource kind with its count, from the one
 * summary read. It replaces the overview's Shared sessions and Workflows inventories and the Shared credentials
 * row, so nothing is listed twice. A kind opens its own list; sharing is managed at each record's owner.
 */
/** The kinds this page lists itself (not Sessions or Credentials, which keep their shipped Team pages). */
export function opensTeamSharedKindList(row: TeamSharedOverviewRow): boolean {
  return row.kind === TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1 || readTeamSharedListKind(row.kind) !== null;
}

export const TeamSharedResourcesSection = React.memo(
  function TeamSharedResourcesSection(
    props: Readonly<{
      context: TeamSectionContext;
      /** The overview's one summary read (`useTeamSharedResourcesSummary`); the sections after this one wait on it. */
      summary: TeamSharedSummaryState;
      /** Wide layouts: the Team overview shows a kind's list in its details pane instead of pushing its page. */
      besidePage?: TeamSharedBeside;
    }>,
  ) {
    const { context, besidePage, summary } = props;
    const { push } = useRouter();
    const { address, team: { name: teamName }, scope: { serverId, accountId } } = context;
    const destinationOf = React.useCallback((row: TeamSharedOverviewRow) => kindDestination(row, address), [address]);
    const open = React.useCallback((destination: KindDestination) => push(destination), [push]);
    const creatableKinds = React.useMemo(() => creatableTeamSharedKinds(context), [context]);
    const openBeside = besidePage?.onOpen;
    const onOpenRow = React.useMemo(() => openBeside ? (row: TeamSharedOverviewRow) => {
      if (!opensTeamSharedKindList(row)) return false;
      openBeside(row, { teamName, address, scope: { serverId, accountId } });
      return true;
    } : undefined, [openBeside, teamName, address, serverId, accountId]);
    return (
      <TeamSharedResourcesView teamName={context.team.name} serverId={address.serverId} address={address} summary={summary}
        action={creatableKinds.length > 0 ? <TeamSharedNewMenu context={context} kinds={creatableKinds} testID="team-overview-shared-new" /> : undefined}
        destinationOf={destinationOf} onOpen={open} onOpenRow={onOpenRow} selectedKey={besidePage?.openKey ?? null} />
    );
  },
);

type TeamSharedSummaryState = Pick<ReturnType<typeof useTeamSharedResourcesSummary>, 'status' | 'kinds' | 'error' | 'reload'>;

/** No answer and nothing last-known yet: the section holds its first row and what follows it waits. */
export function isTeamSharedResourcesSummaryPending(summary: TeamSharedSummaryState): boolean {
  const answered = summary.status === 'ready' || summary.status === 'refreshing' || summary.status === 'error';
  return !answered && summary.kinds.length === 0;
}
type KindDestination = NonNullable<ReturnType<typeof kindDestination>>;

/** "Shared with this Team" for one summary state; the specimen mounts it with fixture summaries. */
export const TeamSharedResourcesView = React.memo(function TeamSharedResourcesView(
  props: Readonly<{
    teamName: string;
    serverId: string;
    address?: TeamAddress;
    summary: TeamSharedSummaryState;
    /** The section's New, for a viewer who can create something for the Team. */
    action?: React.ReactNode;
    destinationOf: (row: TeamSharedOverviewRow) => KindDestination | null;
    onOpen: (destination: KindDestination) => void;
    /** Opens the row's list beside the page instead; false leaves the row to `onOpen`. */
    onOpenRow?: (row: TeamSharedOverviewRow) => boolean;
    /** The row whose list is open beside the page. */
    selectedKey?: string | null;
  }>,
) {
    const language = usePreferredLanguage();
    const failureAction = useTeamReadFailureAction(props.address);
    const rows = React.useMemo(() => props.summary.kinds.filter(isListed)
      .sort((a, b) => TEAM_SHARED_KIND_PRESENTATION[a.kind].order - TEAM_SHARED_KIND_PRESENTATION[b.kind].order),
    [props.summary.kinds]);
    const hasAnswer = props.summary.status === 'ready' || props.summary.status === 'refreshing';
    const failurePrefix = 'team-overview-shared-failed';
    const loadingWithNothing = isTeamSharedResourcesSummaryPending(props.summary);
    // Last-known kinds stay in place while a refresh runs, including "nothing shared yet".
    const empty = (hasAnswer || props.summary.kinds.length > 0) && rows.length === 0;

    return (
      <ItemGroup
        testID="team-overview-shared"
        title={t('teams.overview.shared.title')}
        description={t('teams.overview.shared.description', {
          team: props.teamName,
        })}
        action={props.action}
      >
        {loadingWithNothing ? (
          <ReservedShape shapeTestID="team-overview-shared-reserve" shape={<SharedEmptyRow teamName={props.teamName} />}>
            <ItemLoadStateRows
              testID="team-overview-shared-loading"
              state={{ kind: 'loading' }}
              rows={LOADING_ROWS}
              lines={1}
              leadingMark="logo"
              showDivider={false}
            />
          </ReservedShape>
        ) : null}
        {props.summary.status === 'error' ? (
          props.summary.error ? (
            <TeamReadFailureRows testID={failurePrefix} failure={props.summary.error} onRetry={props.summary.reload}
              address={props.address} serverId={props.serverId} />
          ) : (
            <SurfaceStateCard testID={failurePrefix} kind="error" size="line" title={t('teams.overview.shared.failed')}
              accessibilitySemantics="alert" />
          )
        ) : null}
        {empty ? (
          // The lab's empty row (L12 empty): what isn't here yet and where sharing starts, as a row of the group.
          <SharedEmptyRow teamName={props.teamName} />
        ) : null}
        {rows.map((row) => {
          const key = teamSharedOverviewRowKey(row);
          return (
            <TeamSharedResourceRow
              key={key}
              rowKey={key}
              row={row}
              language={language}
              destinationOf={props.destinationOf}
              onOpen={props.onOpen}
              onOpenRow={props.onOpenRow}
              onRetry={props.summary.reload}
              failureAction={failureAction}
              selected={props.selectedKey === key}
            />
          );
        })}
      </ItemGroup>
    );
});

const TeamSharedResourceRow = React.memo(function TeamSharedResourceRow(props: Readonly<{
  rowKey: string;
  row: TeamSharedOverviewRow;
  language: ReturnType<typeof usePreferredLanguage>;
  destinationOf: (row: TeamSharedOverviewRow) => KindDestination | null;
  onOpen: (destination: KindDestination) => void;
  onOpenRow?: (row: TeamSharedOverviewRow) => boolean;
  onRetry: () => Promise<void>;
  failureAction: ReturnType<typeof useTeamReadFailureAction>;
  selected: boolean;
  showDivider?: boolean;
}>) {
  const { row, rowKey, showDivider } = props;
  const presentation = TEAM_SHARED_KIND_PRESENTATION[row.kind];
  const collection = row.kind === TEAM_SHAREABLE_COLLECTION_RESOURCE_KIND_V1 ? row.collection : null;
  const label = collection ? `${collection.collectionId} · ${collection.pluginId}` : t(presentation.title);
  const title = collection?.collectionId ?? label;
  const destination = props.destinationOf(row);
  if (row.status === 'unavailable') {
    const failure = homeDomainFailureFromActionFailure({ errorCode: row.reason });
    const reason = sharedResourceCountFailureLabel(row, failure);
    const recovery = props.failureAction(failure, { onPress: props.onRetry, testIDPrefix: `team-overview-shared:${rowKey}` });
    return (
      <Item
        testID={`team-overview-shared:${rowKey}`}
        showDivider={showDivider}
        icon={<Icon name={presentation.icon} />}
        title={title}
        subtitle={collection ? `${collection.pluginId} · ${reason}` : reason}
        subtitleLines={0}
        accessibilityLabel={`${t('teams.overview.shared.unknownA11y', { kind: label })}. ${reason}`}
        detail={t('teams.overview.shared.unknown')}
        rightElement={recovery ? (
          <TextLinkButton testID={recovery.testID} label={recovery.label} onPress={recovery.onPress} />
        ) : undefined}
        mode="info"
        showChevron={false}
      />
    );
  }
  const { count } = row;
  const description = presentation.description ? t(presentation.description) : undefined;
  const subtitle = collection?.pluginId ?? description;
  return (
    <Item
      testID={`team-overview-shared:${rowKey}`}
      showDivider={showDivider}
      icon={<Icon name={presentation.icon} />}
      title={title}
      subtitle={subtitle ?? t('teams.overview.summary.credentialsShared', { count })}
      accessibilityLabel={t('teams.overview.shared.countA11y', { kind: label, count })}
      detail={subtitle ? String(count) : undefined}
      mode={destination ? 'interactive' : 'info'}
      showChevron={destination !== null}
      selected={props.selected}
      onPress={destination ? () => {
        if (props.onOpenRow?.(row)) return;
        props.onOpen(destination);
      } : undefined}
    />
  );
});

function sharedResourceCountFailureLabel(
  row: Extract<TeamSharedResourceSummaryRowV1, { status: 'unavailable' }>,
  failure: ReturnType<typeof homeDomainFailureFromActionFailure>,
): string {
  switch (row.reason) {
    case 'audience': return t('session.collaboration.unavailable');
    case 'not_found': return row.kind === 'machinePools' ? t('machinePools.unavailable') : teamReadFailureLabel(failure);
    case 'permission_denied':
    case 'forbidden': return t('errors.permissionDenied');
    case 'source_unavailable': return t('projects.sources.unavailable');
    case 'discussions_unavailable': return t('session.collaboration.discussion.unavailable');
    case 'discussion_not_found': return t('errors.permissionDenied');
    default:
      return (row.kind === 'credentials' ? credentialFailureMessage(failure) : null) ?? teamReadFailureLabel(failure);
  }
}

/** The invitation to share, as one row of the section; the never-seen reserve draws it unseen for its box. */
function SharedEmptyRow(props: Readonly<{ teamName: string }>) {
  return (
    <Item
      testID="team-overview-shared-empty"
      icon={<Icon name="users" />}
      title={t('teams.overview.shared.emptyTitle', { team: props.teamName })}
      subtitle={t('teams.overview.shared.emptyBody')}
      mode="info"
      showChevron={false}
    />
  );
}
