import * as React from 'react';
import { Redirect, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useHappierCollectionIndexView } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';
import { List } from '@happier-dev/plugin-ui/components';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { useFocusEffect } from '@/components/appShell/workspace/destinationRoute';
import { TEAM_MEMBERS_PAGE_LIMIT_DEFAULT_V1, type TeamMembersListFilterV1 } from '@happier-dev/protocol/teams';
import { useUnistyles } from 'react-native-unistyles';

import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import { DestinationBodyLoading } from '@/components/appShell/workspace/DestinationBodyLoading';
import { useTeamBinding } from '@/hooks/teams/useTeamBinding';
import { useTeamMembersRoster, type TeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { getPreferredLanguage, t } from '@/text';

import { TeamSection } from '../TeamSection';
import type { TeamSectionContext } from '../teamSectionContext';
import { teamMemberDetailPath } from '../teamsRoutes';
import { resolveTeamMembersCollectionLanding } from '../collection/teamsCollection';
import { TeamOwnerRequiredNotice } from './TeamOwnerRequiredNotice';
import { TeamMemberAddAction, teamMemberAddWays } from './TeamMemberAddAction';
import { TeamMemberRow } from './TeamMemberRow';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { teamReadFailureLabel } from '../teamMutationPresentation';
import { useTeamReadFailureAction } from '../useTeamReadFailureAction';
import { useMemberRemovalSelection } from './useMemberRemovalSelection';

const MEMBER_PAGE_LAYOUT = { estimatedRowHeight: HAPPIER_COLLECTION_LIST_METRICS.describedRowMinHeight };

type MemberVirtualizedRow = Readonly<{
    key: string;
    render: () => React.ReactElement;
}>;

const FILTERS: readonly TeamMembersListFilterV1[] = Object.freeze([
    'all',
    'owners_admins',
    'members',
    'guests',
    'suspended',
]);

function filterLabel(filter: TeamMembersListFilterV1): string {
    switch (filter) {
        case 'all':
            return t('teams.members.filterAll');
        case 'owners_admins':
            return t('teams.members.filterOwnersAndAdmins');
        case 'members':
            return t('teams.members.filterMembers');
        case 'guests':
            return t('teams.members.filterGuests');
        case 'suspended':
            return t('teams.members.filterSuspended');
    }
}

/** Narrows the roster by role or status: one choice among several, so a field select. */
const MemberFilterRow = React.memo(function MemberFilterRow(props: Readonly<{
    filter: TeamMembersListFilterV1;
    onChange: (filter: TeamMembersListFilterV1) => void;
}>) {
    const [open, setOpen] = React.useState(false);
    const items = React.useMemo(() => FILTERS.map((candidate) => ({
        id: candidate,
        title: filterLabel(candidate),
        testID: `team-members-filter:${candidate}`,
    })), []);
    return (
        <DropdownMenu
            testID="team-members-filter"
            open={open}
            onOpenChange={setOpen}
            selectedId={props.filter}
            items={items}
            onSelect={(id) => {
                setOpen(false);
                const next = FILTERS.find((candidate) => candidate === id);
                if (next) props.onChange(next);
            }}
            itemTrigger={{ title: t('teams.members.filterLabel') }}
        />
    );
});

/** The complete roster presentation; the route retains authenticated reads and focus refresh. */
export const TeamMembersView = React.memo(function TeamMembersView(props: Readonly<{
    context: TeamSectionContext;
    header?: React.ReactNode;
    roster: TeamMembersRoster;
    filter: TeamMembersListFilterV1;
    setFilter: (filter: TeamMembersListFilterV1) => void;
    query: string;
    setQuery: (query: string) => void;
}>) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const view = useHappierCollectionIndexView();
    const { context, roster, filter, setFilter, query, setQuery } = props;
    const removal = useMemberRemovalSelection({ scope: context.scope, address: context.address,
        teamName: context.team.name, canMutate: context.canMutate && !context.approvalPending,
        rows: roster.rows, reload: roster.reload });
    const readFailureAction = useTeamReadFailureAction(context.address);
    const language = getPreferredLanguage();
    const addressServerId = context.address.serverId;
    const teamId = context.address.teamId;
    const openMember = React.useCallback((membershipId: string) => {
        router.push(teamMemberDetailPath({ serverId: addressServerId, teamId }, membershipId));
    }, [router, addressServerId, teamId]);
    const renderMember = React.useCallback((membership: TeamMembersRoster['rows'][number]) => (
        <TeamMemberRow membership={membership} selectable viewerAccountId={context.scope.accountId}
            language={language}
            leaveContext={membership.accountId === context.scope.accountId && context.team.capabilities.leave ? context : undefined}
            onOpen={openMember} />
    ), [context, language, openMember]);
    const canRead = context.team.capabilities.viewRoster;
    const addWays = teamMemberAddWays(context);
    const addOffered = addWays.add || addWays.invite;
    const searchTerm = query.trim();
    // While the first page is read, the people the Team summary counts hold their place (every membership, as the
    // whole roster lists them), at most the roster's first page. A narrowed or searched roster, or a Team whose
    // summary withholds its counts, reserves nothing rather than a guess.
    const reservedPeople = filter === 'all' && searchTerm === ''
        ? Math.min(context.team.counts?.members ?? 0, TEAM_MEMBERS_PAGE_LIMIT_DEFAULT_V1)
        : 0;

    // The recovery candidates are exactly the rows the Home says may be given a
    // role — never a role comparison made here. "No candidate" is claimed only
    // once the whole sequence has been read: an unread page proves nothing.
    const ownerCandidateAvailable = roster.rows.some((membership) => membership.capabilities.setRole);
    const noOwnerCandidate = context.team.recovery?.kind === 'owner_required'
        && context.team.recovery.canAppointOwner
        && !ownerCandidateAvailable
        // A narrowed filter hides rows rather than proving they do not exist.
        && filter === 'all'
        // A lookup hides rows exactly as a narrowed filter does.
        && searchTerm === ''
        && !roster.hasMore
        && roster.status === 'ready'
        && roster.error === null;

    const rows = React.useMemo<readonly MemberVirtualizedRow[]>(() => {
        const result: MemberVirtualizedRow[] = [];
        const add = (key: string, render: () => React.ReactElement) => result.push({ key, render });

        if (!canRead) {
            add('forbidden', () => (
                <ItemGroup>
                    <SurfaceStateCard
                        testID="team-members-forbidden"
                        kind="denied"
                        size="line"
                        title={t('teams.denied.title')}
                    />
                </ItemGroup>
            ));
            return result;
        }

        if (context.team.recovery?.kind === 'owner_required') {
            add('owner-required', () => (
                <TeamOwnerRequiredNotice context={context} noCandidate={noOwnerCandidate} />
            ));
        }

        // The roster section opens with its own controls — find someone, narrow by role — and
        // continues into the member chunks as one flat list (a browse list lies flat, LISTS-BUILD).
        add('controls', () => (
            <ItemGroup
                surface="none"
                title={t('teams.tabs.members')}
                // Only a way to add someone takes the action's place; an empty one would still stack under a narrow title.
                action={addOffered ? <TeamMemberAddAction context={context} presentation="section" /> : undefined}
                virtualizedSegment={{ first: true, last: roster.rows.length === 0 && roster.status !== 'loading' && roster.status !== 'ready' }}
            >
                <SectionContentRow>
                    <CompactSearchField
                        testID="team-members-search"
                        value={query}
                        onChangeText={setQuery}
                        placeholder={t('teams.members.searchPlaceholder')}
                    />
                </SectionContentRow>
                <MemberFilterRow filter={filter} onChange={setFilter} />
            </ItemGroup>
        ));

        // The roster's known rows hold their place while the first page is read; an answered
        // roster with nobody to show says so on one line, where the rows would be.
        if (roster.status === 'loading' && roster.rows.length === 0 && reservedPeople > 0) {
            add('loading', () => (
                <ItemGroup surface="none" virtualizedSegment={{ first: false, last: true }}>
                    <ItemLoadStateRows
                        testID="team-members-loading"
                        state={{ kind: 'loading' }}
                        rows={reservedPeople}
                        // Every person's row carries their avatar, so the bars start where the names will.
                        leadingMark="avatar"
                        accessibilityLabel={t('teams.loading')}
                    />
                </ItemGroup>
            ));
        }

        if (roster.rows.length === 0 && roster.status === 'ready') {
            add('empty', () => (
                <ItemGroup surface="none" virtualizedSegment={{ first: false, last: true }}>
                    <SurfaceStateCard
                        testID="team-members-empty"
                        kind="empty"
                        size="line"
                        title={t('teams.members.emptyTitle')}
                        reason={t('teams.members.emptyBody')}
                    />
                </ItemGroup>
            ));
        }

        if (roster.rows.length > 0) {
            add('members', () => (
                <ItemGroup surface="none" virtualizedSegment={{ first: false, last: true }}>
                    <CollectionRows>
                    <CorePluginUiPresentationScope>
                    <List items={roster.rows} keyForItem={membership => membership.id}
                        pageLayout={MEMBER_PAGE_LAYOUT} density="flush"
                        accessibilityLabel={t('teams.tabs.members')} accessibilityPattern="grid"
                        selection={removal.selection} renderItem={renderMember} />
                    </CorePluginUiPresentationScope>
                    </CollectionRows>
                </ItemGroup>
            ));
        }

        if (roster.error) {
            add('retry', () => (
                <AttentionBanner
                    testID="team-members-unavailable"
                    title={teamReadFailureLabel(roster.error!)}
                    action={readFailureAction(roster.error!, { onPress: roster.reload, testIDPrefix: 'team-members', reloadsFirstPage: true })}
                />
            ));
        } else if (roster.hasMore && roster.rows.length > 0) {
            add('load-more', () => (
                <ItemGroup>
                    <Item
                        testID="team-members-load-more"
                        title={t('homeGovernance.loadMore')}
                        loading={roster.status === 'loading_more'}
                        disabled={roster.status === 'loading_more'}
                        onPress={roster.loadMore}
                        showChevron={false}
                    />
                </ItemGroup>
            ));
        }

        return result;
    }, [
        canRead,
        context,
        filter,
        setFilter,
        noOwnerCandidate,
        query,
        setQuery,
        reservedPeople,
        addOffered,
        roster,
        openMember,
        renderMember,
        removal.selection,
        language,
        theme.colors.text.secondary,
    ]);

    const renderRow = React.useCallback(
        ({ item }: Readonly<{ item: MemberVirtualizedRow }>) => item.render(),
        [],
    );
    const listHeader = React.useMemo(
        () => (props.header === undefined ? null : <>{props.header}</>),
        [props.header],
    );

    if (view === 'pending') return <DestinationBodyLoading routeServerId={context.address.serverId} />;
    if (view === 'land') {
        const landing = canRead ? resolveTeamMembersCollectionLanding(roster.rows.map((row) => row.id), context.address) : null;
        if (landing) return <>
            <DestinationBodyLoading routeServerId={context.address.serverId} />
            <Redirect href={teamMemberDetailPath(context.address, landing) as never} />
        </>;
        return (
            <ItemList>
                {props.header}
                {!canRead ? (
                    <SurfaceStateCard kind="denied" size="line" title={t('teams.denied.title')} />
                ) : roster.status === 'ready' ? (
                    <SurfaceStateCard kind="empty" size="line" title={t('teams.members.emptyTitle')}
                        reason={t('teams.members.emptyBody')} />
                ) : null}
            </ItemList>
        );
    }

    return (
        <VirtualizedItemList
            testID="team-members-virtualized-list"
            data={rows}
            keyExtractor={teamMemberRowKeyExtractor}
            renderItem={renderRow}
            ListHeaderComponent={listHeader}
            ListFooterComponent={removal.outcomeRows}
            bottomOverlay={removal.bar}
            initialNumToRender={6}
            maxToRenderPerBatch={4}
            windowSize={7}
            estimatedItemSize={120}
            maintainVisibleContentPosition
        />
    );
});

const teamMemberRowKeyExtractor = (item: Readonly<{ key: string }>) => item.key;

const MemberRoster = React.memo(function MemberRoster(props: Readonly<{
    context: TeamSectionContext;
    header?: React.ReactNode;
}>) {
    const { context } = props;
    const [filter, setFilter] = React.useState<TeamMembersListFilterV1>('all');
    const [query, setQuery] = React.useState('');

    // The Home authorizes this roster on `viewTeam`, so every viewer it would
    // answer sees it. Management is a separate question, asked per control and
    // per row below: an ordinary member reads the roster and is offered nothing.
    const roster = useTeamMembersRoster({
        scope: context.scope,
        address: context.address,
        filter,
        query: query.trim(),
        enabled: context.team.capabilities.viewRoster,
    });
    const hasFocused = React.useRef(false);

    // The Add member route sits above this roster in the navigation stack. Its
    // successful mutation returns a canonical membership and then comes back;
    // re-reading this retained pager on that focus transition makes the new row
    // visible without waiting for the independent AccountChange catch-up. The
    // first focus is already covered by the pager's initial read, so it does not
    // issue a duplicate request.
    useFocusEffect(React.useCallback(() => {
        if (!hasFocused.current) {
            hasFocused.current = true;
            return;
        }
        void roster.reload();
    }, [roster.reload]));

    return <TeamMembersView {...props} roster={roster} filter={filter} setFilter={setFilter}
        query={query} setQuery={setQuery} />;
});

const TeamMembersPage = React.memo(function TeamMembersPage(props: Readonly<{
    serverId: string;
    teamId: string;
}>) {
    return (
        <TeamSection
            serverId={props.serverId}
            teamId={props.teamId}
            title={t('teams.tabs.members')}
            description={t('teams.pages.members')}
            presentation="virtualized-list"
        >
            {(context, header) => <MemberRoster context={context} header={header} />}
        </TeamSection>
    );
});

/**
 * Beside the Members rail a person is always open, so the index lands on one, decided as the Teams collection decides
 * its landing: from the rows the roster already holds (last-known on a return), before anything of the index paints.
 * Keep the route's body frame visible while choosing a person and while the redirect loads their route. The Team
 * index never takes the person's header. A Team with nobody to land on, or an unreadable roster, shows the roster page.
 */
const TeamMembersLanding = React.memo(function TeamMembersLanding(props: Readonly<{
    serverId: string;
    teamId: string;
}>) {
    const binding = useTeamBinding(props.serverId, props.teamId);
    const projection = binding.kind === 'bound' ? binding : binding.kind === 'resolving' ? binding.retained : undefined;
    const state = projection?.state.kind === 'ready' ? projection.state : null;
    const canRead = state?.team.capabilities.viewRoster === true;
    const roster = useTeamMembersRoster({
        scope: state?.scope ?? null,
        address: projection?.address ?? null,
        filter: 'all',
        enabled: canRead,
    });
    const landing = projection && canRead
        ? resolveTeamMembersCollectionLanding(roster.rows.map((row) => row.id), projection.address)
        : null;
    // Still reading: the binding (or the Team) has not answered, or the roster's first page has not.
    const waiting = landing === null && (
        (binding.kind === 'resolving' && !projection)
        || projection?.state.kind === 'loading'
        || projection?.state.kind === 'unobserved'
        || (canRead && roster.status === 'loading' && roster.error === null));
    if (landing || waiting) return <>
        <DestinationBodyLoading routeServerId={props.serverId} />
        {landing && projection ? <Redirect href={teamMemberDetailPath(projection.address, landing) as never} /> : null}
    </>;
    return <TeamMembersPage serverId={props.serverId} teamId={props.teamId} />;
});

export const TeamMembersScreen = React.memo(function TeamMembersScreen(props: Readonly<{
    serverId: string;
    teamId: string;
}>) {
    const view = useHappierCollectionIndexView();
    if (view === 'pending') return <DestinationBodyLoading routeServerId={props.serverId} />;
    if (view === 'land') return <TeamMembersLanding serverId={props.serverId} teamId={props.teamId} />;
    return <TeamMembersPage serverId={props.serverId} teamId={props.teamId} />;
});
