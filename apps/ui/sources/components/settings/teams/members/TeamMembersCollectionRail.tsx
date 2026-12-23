import * as React from 'react';
import { TEAM_MEMBERS_PAGE_LIMIT_DEFAULT_V1, type TeamMembershipV1 } from '@happier-dev/protocol/teams';
import { useUnistyles } from 'react-native-unistyles';
import { HAPPIER_COLLECTION_LIST_METRICS, HappierCollectionListMark } from '@happier-dev/plugin-ui/presentation';
import { List } from '@happier-dev/plugin-ui/components';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { Avatar } from '@/components/ui/avatar/Avatar';
import { Item } from '@/components/ui/lists/Item';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { useTeamsDirectoryRow } from '@/hooks/teams/useTeamsDirectoryRow';
import {
  CollectionList,
  collectionListStyles,
  type CollectionRailRow,
} from '@/components/ui/lists/collection/CollectionList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useTeamBinding, type TeamBinding } from '@/hooks/teams/useTeamBinding';
import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { t, usePreferredLanguage } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { teamReadFailureLabel } from '../teamMutationPresentation';
import { teamMemberDetailPath } from '../teamsRoutes';
import { useTeamReadFailureAction } from '../useTeamReadFailureAction';
import { TeamMemberAddAction } from './TeamMemberAddAction';
import { teamMemberRowSubtitle } from './teamMemberPresentation';
import { useMemberRemovalSelection } from './useMemberRemovalSelection';

/** Fits the rail's mark box, so names align with the rest of the rail. */
/** The column's identity-mark box, so names align with the rest of the rail. */
const MEMBER_RAIL_AVATAR_SIZE = HAPPIER_COLLECTION_LIST_METRICS.markSize;
const retainOpenMember = () => {};

const MemberRailRow = React.memo(function MemberRailRow(props: Readonly<{
  membership: TeamMembershipV1;
  viewerAccountId?: string;
  language: string;
  onOpen: (membershipId: string) => void;
}>) {
  const { membership } = props;
  const person = resolveAccountDisplayName({ profile: membership.account, accountId: membership.accountId, viewerAccountId: props.viewerAccountId });
  return <List.Item
    rowRole="catalogRow"
    testID={`team-members-rail-row:${membership.id}`}
    title={person.name}
    // Suspension leads the rail's one subtitle line instead of squeezing the name with a pill.
    subtitle={membership.status === 'suspended'
      ? `${t('teams.status.suspended')} · ${teamMemberRowSubtitle(membership, person)}`
      : teamMemberRowSubtitle(membership, person)}
    icon={<HappierCollectionListMark rowRole="catalogRow"><Avatar id={membership.accountId} size={MEMBER_RAIL_AVATAR_SIZE} imageUrl={membership.account.avatarUrl} monogram={person.named ? person.name : null} supporter={membership.account.supporter === true} /></HappierCollectionListMark>}
    density="compact"
    showChevron={false}
    style={collectionListStyles.row}
    onPress={() => props.onOpen(membership.id)}
  />;
});

/**
 * The Members rail beside an open person (lab `tsMembers-A`, the Home People pattern): everyone in
 * this Team with their role, the viewer marked "you", a directory-managed person named by their
 * source, a suspended one flagged, a search that asks the Home, and the one "+" that adds people.
 * Selection comes from the route; picking someone replaces the shown person rather than stacking
 * history. It reads the same roster the Members page reads, through the same owner.
 */
export const TeamMembersCollectionRail = React.memo(
  function TeamMembersCollectionRail(
    props: Readonly<{
      address: TeamAddress;
      selectedMembershipId: string | null;
    }>,
  ) {
    const binding = useTeamBinding(props.address.serverId, props.address.teamId);
    const scope = binding.kind === 'bound' ? binding.scope : binding.kind === 'resolving' ? binding.retained?.scope : null;
    return <MemberRail {...props} binding={binding}
      key={`${props.address.serverId}:${scope?.accountId}:${props.address.teamId}`} />;
  },
);

const MemberRail = React.memo(function MemberRail(props: Readonly<{
  address: TeamAddress;
  selectedMembershipId: string | null;
  binding: TeamBinding;
}>) {
    const router = useRouter();
    const readFailureAction = useTeamReadFailureAction(props.address);
    const { theme } = useUnistyles();
    const { binding } = props;
    // A return mounts the rail again while the Home's credential re-resolves: the projection this device already
    // holds paints the Team's people at once (reads only; a write waits for the bound credential).
    const projection = binding.kind === 'bound' ? binding : binding.kind === 'resolving' ? binding.retained : undefined;
    const ready = projection?.state.kind === 'ready' ? projection : null;
    const team = ready?.state.kind === 'ready' ? ready.state.team : null;
    const state = ready?.state.kind === 'ready' ? ready.state : null;
    const canRead = team?.capabilities.viewRoster === true;
    const [query, setQuery] = React.useState('');
    const roster = useTeamMembersRoster({
      scope: state?.scope ?? null,
      address: ready?.address ?? null,
      filter: 'all',
      query: query.trim(),
      enabled: canRead,
    });
    const removal = useMemberRemovalSelection({ scope: state?.scope ?? null, address: props.address,
      teamName: team?.name ?? '', canMutate: binding.kind === 'bound' && state?.mutationsAvailable === true && !state.archived,
      rows: roster.rows, reload: roster.reload });
    const searching = query.trim().length > 0;
    const language = usePreferredLanguage();
    const addressServerId = props.address.serverId;
    const teamId = props.address.teamId;

    const open = React.useCallback(
      (membershipId: string) => {
        const result = runGuardedNavigation(() =>
          router.replace(
            teamMemberDetailPath({ serverId: addressServerId, teamId }, membershipId) as never,
          ),
        );
        if (result !== true)
          fireAndForget(result, { tag: 'TeamMembersCollectionRail.open' });
      },
      [addressServerId, teamId, router],
    );
    const viewerAccountId = state?.scope.accountId;
    const renderMember = React.useCallback((membership: TeamMembershipV1) => (
      <MemberRailRow membership={membership} viewerAccountId={viewerAccountId} language={language} onOpen={open} />
    ), [viewerAccountId, language, open]);

    const rows: CollectionRailRow[] = [];
    const add = (key: string, render: () => React.ReactElement, estimatedHeightPx?: number) =>
      rows.push({ key, render, estimatedHeightPx });
    // While the first page is read, the people the Team summary counts hold their place in the rail's own rows (the
    // avatar, the name and role); an unknown count, or a search, reserves nothing rather than a guess.
    // While the Team itself is read, the row the Teams directory already holds counts them; on a person's own route at
    // least that person is there, so their place is held rather than an empty rail.
    const teamPending = projection
      ? projection.state.kind === 'loading' || projection.state.kind === 'unobserved'
      : binding.kind === 'resolving';
    const directoryRow = useTeamsDirectoryRow(projection?.scope ?? null, teamId);
    const knownMembers = (team ?? directoryRow)?.counts?.members
      ?? (teamPending && props.selectedMembershipId ? 1 : 0);
    const reservedPeople = searching ? 0 : Math.min(knownMembers, TEAM_MEMBERS_PAGE_LIMIT_DEFAULT_V1);
    if ((teamPending || roster.status === 'loading') && roster.rows.length === 0 && reservedPeople > 0) {
      add('loading', () => (
        <ItemLoadStateRows
          testID="team-members-rail-loading"
          state={{ kind: 'loading' }}
          rows={reservedPeople}
          rowRole="catalogRow"
          leadingMark="avatar"
          accessibilityLabel={t('teams.loading')}
        />
      ), reservedPeople * HAPPIER_COLLECTION_LIST_METRICS.describedRowMinHeight);
    }
    if (searching && roster.status === 'ready' && roster.rows.length === 0) {
      add('search-empty', () => (
        <Item
          testID="team-members-rail-search-empty"
          title={t('teams.members.emptyTitle')}
          mode="info"
          density="compact"
        />
      ));
    }
    if (roster.error) {
      const failure = roster.error;
      add('failed', () => (
        <SurfaceStateCard
          testID="team-members-rail-failed"
          kind="error"
          size="line"
          title={teamReadFailureLabel(failure)}
          accessibilitySemantics="alert"
          action={readFailureAction(failure, {
            onPress: roster.reload, testIDPrefix: 'team-members-rail-failed', reloadsFirstPage: true,
          })}
        />
      ));
    } else if (roster.hasMore && roster.rows.length > 0) {
      add('load-more', () => (
        <Item
          testID="team-members-rail-load-more"
          title={t('homeGovernance.loadMore')}
          density="compact"
          loading={roster.status === 'loading_more'}
          showChevron={false}
          pressableStyle={collectionListStyles.row}
          onPress={roster.loadMore}
        />
      ));
    }

    return (
      <CorePluginUiPresentationScope><CollectionList
        testID="team-members-rail"
        title={t('teams.tabs.members')}
        count={
          roster.hasMore || searching || roster.status !== 'ready'
            ? null
            : roster.rows.length
        }
        headerAction={
          ready && team && state ? (
            <TeamMemberAddAction
              presentation="rail"
              context={{
                address: ready.address,
                homeName: ready.homeName,
                team,
                archived: state.archived,
                approvalPending: false,
                canMutate: state.mutationsAvailable && !state.archived,
              }}
            />
          ) : undefined
        }
        search={
          canRead
            ? {
                testID: 'team-members-rail-search',
                value: query,
                onChangeText: setQuery,
                placeholder: t('teams.members.searchPlaceholder'),
              }
            : null
        }
        scrollContent={
          <List
            testID="team-members-rail-list"
            items={roster.rows}
            keyForItem={membership => membership.id}
            accessibilityLabel={t('teams.tabs.members')}
            accessibilityPattern="grid"
            density="flush"
            selection={{ ...removal.selection, selectedKey: props.selectedMembershipId,
              onSelectedKeyChange: retainOpenMember }}
            renderItem={renderMember}
            header={rows.filter(row => row.key === 'loading' || row.key === 'search-empty').map(row => <React.Fragment key={row.key}>{row.render()}</React.Fragment>)}
            footer={rows.filter(row => row.key !== 'loading' && row.key !== 'search-empty').map(row => <React.Fragment key={row.key}>{row.render()}</React.Fragment>)}
            style={{ flex: 1, minHeight: 0 }}
            contentContainerStyle={{ paddingBottom: theme.space.s16 }}
          />
        }
        footer={<>{removal.outcomeRows}{removal.bar}</>}
      /></CorePluginUiPresentationScope>
    );
  },
);
