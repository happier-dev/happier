import * as React from 'react';
import { Redirect, useLocalSearchParams, useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { DestinationBodyLoading } from '@/components/appShell/workspace/DestinationBodyLoading';
import { useRouteLaunchCurtainHold } from '@/components/appShell/workspace/useRouteLaunchCurtainHold';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import { teamAddressKey, type TeamAddress } from '@/sync/domains/teams/teamAddress';
import { t } from '@/text';

import { TeamRow } from './TeamRow';
import { teamCredentialCreatePath, teamDetailPath, teamsCreatePath, type TeamCredentialSourceHint } from './teamsRoutes';
import type { TeamsDirectoryRow, TeamsDirectoryUnavailableHome } from './teamsDirectoryViewState';
import { teamsDirectoryHomeAction, teamsDirectoryHomeReason, teamsUnavailableHomeReason, teamsUnavailableHomeStateKind } from './teamsDirectoryViewState';
import { TeamsCollectionAddButton } from './collection/TeamsCollectionRail';
import {
    readLastVisitedTeamsCollectionTeam,
    readTeamCredentialSourceHint,
    resolveTeamsCollectionLanding,
} from './collection/teamsCollection';
import { useTeamsCollection, type TeamsCollection } from './collection/useTeamsCollection';
import { teamsCreateEligibilityFailureText, teamsCreateRefusalText } from './collection/teamsCreateGuidanceText';
import { homeTeamCreationPolicyHref } from '@/components/settings/home/governance/homeTeamsPolicySettings';
import { useHappierCollectionIndexView } from '@happier-dev/plugin-ui/presentation';

const TEAM_DIRECTORY_CHUNK_SIZE = 12;

type TeamsDirectoryVirtualizedRow = Readonly<{
    key: string;
    render: () => React.ReactElement;
}>;

/**
 * Homes whose Teams could not be read. Beside Homes that answered, they are a section that names each
 * gap; when no Home answered, the failure is the page's own state, said once.
 */
const UnavailableHomes = React.memo(function UnavailableHomes(props: Readonly<{
    homes: readonly TeamsDirectoryUnavailableHome[];
    /** At least one other Home answered, so these are gaps in a list that is shown. */
    partial: boolean;
    onRetry: () => void;
    /**
     * Distinguishes the active list's report from the archived list's, because
     * both can name the same Home and a surface that identified them the same
     * way could not say which read a person was being told about.
     */
    testIDPrefix?: string;
    retryTestID?: string;
}>) {
    const router = useRouter();
    if (props.homes.length === 0) return null;

    const prefix = props.testIDPrefix ?? 'teams-home-unavailable';
    const recovery = (home: TeamsDirectoryUnavailableHome, index: number) => teamsDirectoryHomeAction(
        home, props.onRetry, (href) => router.push(href as Href), {
            retry: index === 0 ? props.retryTestID ?? 'teams-directory-retry' : `${prefix}:${home.serverId}:retry`,
            reload: prefix === 'teams-home-unavailable' && index === 0 ? 'teams-directory-reload' : `${prefix}:${home.serverId}:reload`,
        },
    );
    const only = props.homes.length === 1 ? props.homes[0]! : null;
    if (!props.partial && only && only.reason !== 'loading') {
        // The one Home's message is the page state: what failed and the one way forward.
        return (
            <SurfaceStateCard
                testID={`${prefix}:${only.serverId}`}
                kind={teamsUnavailableHomeStateKind(only)}
                title={teamsDirectoryHomeReason(only)}
                action={recovery(only, 0)}
            />
        );
    }
    return (
        <ItemGroup
            title={props.partial ? t('teams.directory.unreachableHomes') : undefined}
            description={props.partial ? t('teams.directory.partialHomes') : undefined}
        >
            {props.homes.map((home, index) => home.reason === 'loading' ? (
                <Item
                    key={home.serverId}
                    testID={`${prefix}:${home.serverId}`}
                    title={home.homeName}
                    subtitle={teamsUnavailableHomeReason(home)}
                    loading
                    mode="info"
                    showChevron={false}
                />
            ) : (
                <SurfaceStateCard
                    key={home.serverId}
                    testID={`${prefix}:${home.serverId}`}
                    kind={teamsUnavailableHomeStateKind(home)}
                    size="line"
                    title={home.homeName}
                    reason={teamsDirectoryHomeReason(home)}
                    action={recovery(home, index)}
                />
            ))}
        </ItemGroup>
    );
});

/**
 * No Teams in any Home in view: what a Team is for, then the way to create one — or, when no Home
 * lets this viewer create one, why and whom to ask. An administrator who creates Teams for others is
 * also offered the policy that would let everyone create them.
 */
const TeamsEmptyState = React.memo(function TeamsEmptyState(props: Readonly<{
    collection: TeamsCollection;
    onCreate: () => void;
}>) {
    const router = useRouter();
    const { collection } = props;
    const { refusal, openCreationPolicyServerId } = collection.createGuidance;
    const eligibilityFailure = collection.createEligibilityFailure;
    return (
        <EmptyState
            testID="teams-directory-empty"
            layout="page"
            // An invitation to add only when this viewer can create a Team.
            variant={collection.showCreateTeam && !eligibilityFailure ? 'add' : 'default'}
            iconName="users"
            // The page's own Daybreak moment (DESIGN.md › Emptiness is designed): a bench under a tree,
            // the place people gather. The page header already says what a Team is, so the state
            // says how to start rather than repeating it.
            scene="invitePeople"
            title={t('teams.directory.emptyTitle')}
            // One message: when nobody here can start a Team, who creates them replaces the invitation.
            subtitle={refusal ? teamsCreateRefusalText(refusal)
                : eligibilityFailure ? teamsCreateEligibilityFailureText(eligibilityFailure) : t('teams.directory.emptyStart')}
            primaryAction={eligibilityFailure?.retryable ? {
                label: t('common.retry'),
                onPress: collection.refreshCreateEligibility,
                testID: 'teams-directory-create-eligibility-retry',
            } : !eligibilityFailure && collection.showCreateTeam ? {
                label: t('teams.directory.newTeam'),
                onPress: props.onCreate,
                disabled: !collection.canCreateTeam,
                testID: 'teams-directory-empty-create',
            } : undefined}
            secondaryAction={openCreationPolicyServerId ? {
                label: t('teams.directory.letEveryoneCreate'),
                onPress: () => router.push(homeTeamCreationPolicyHref(openCreationPolicyServerId) as never),
                testID: 'teams-directory-open-creation-policy',
            } : undefined}
        />
    );
});

/**
 * `/settings/teams`. Beside the Teams rail a Team is always open, so the index lands on one (or,
 * when sharing a credential, asks which Team to share it with); where no rail shows, the index is
 * the Teams page and each row pushes its Team.
 */
export const TeamsDirectoryScreen = React.memo(function TeamsDirectoryScreen() {
    const view = useHappierCollectionIndexView();
    const params = useLocalSearchParams();
    const sourceHint = React.useMemo(() => readTeamCredentialSourceHint(params), [params]);

    if (view === 'pending') return <DestinationBodyLoading routeServerId={sourceHint?.serverId} />;
    if (view === 'land') return <TeamsCollectionLanding sourceHint={sourceHint} />;
    return <TeamsDirectoryPage sourceHint={sourceHint} />;
});

/** Beside the rail: land on a Team, or explain the collection when there is none to land on. */
const TeamsCollectionLanding = React.memo(function TeamsCollectionLanding(props: Readonly<{
    sourceHint: TeamCredentialSourceHint | null;
}>) {
    const router = useRouter();
    const collection = useTeamsCollection({ sourceHint: props.sourceHint, query: '' });
    const { active } = collection;
    const waiting = !props.sourceHint && active.kind === 'loading' && active.rows.length === 0;
    const landing = props.sourceHint || waiting
        ? null
        : resolveTeamsCollectionLanding(active.rows, readLastVisitedTeamsCollectionTeam());

    if (props.sourceHint) {
        // Sharing a credential: the rail beside this page is the choice.
        return (
            <ItemList>
                <PageHeader
                    testID="teams-share-header"
                    title={t('teams.credentials.create.title')}
                    description={t('teams.directory.chooseTeamToShare')}
                />
            </ItemList>
        );
    }

    // The index stays visible during the transition to the chosen Team's lazy route.
    if (waiting || landing) return <>
        <DestinationBodyLoading routeServerId={landing?.serverId} />
        {landing ? <Redirect href={teamDetailPath(landing) as never} /> : null}
    </>;

    // A Home that failed to answer has not said it has no Teams: name the failure, never "No Teams yet" beside it.
    const answeredUnavailableHomes = active.unavailableHomes.filter((home) => home.reason !== 'loading');
    return (
        <ItemList>
            <PageHeader testID="teams-directory-header" title={t('teams.title')} description={t('teams.pages.directory')} />
            {answeredUnavailableHomes.length === 0 ? (
                <TeamsEmptyState collection={collection} onCreate={() => router.push(teamsCreatePath() as never)} />
            ) : (
                <UnavailableHomes homes={answeredUnavailableHomes} partial={active.answered} onRetry={active.refresh} />
            )}
        </ItemList>
    );
});

/** The Teams page where no rail shows (phones, narrow windows): the list is the page. */
const TeamsDirectoryPage = React.memo(function TeamsDirectoryPage(props: Readonly<{
    sourceHint: TeamCredentialSourceHint | null;
}>) {
    const router = useRouter();
    const { sourceHint } = props;
    const [query, setQuery] = React.useState('');
    const collection = useTeamsCollection({ sourceHint, query });
    const active = collection.active;
    const waiting = active.kind === 'loading' && active.unavailableHomes.every(home => home.reason === 'loading');
    useRouteLaunchCurtainHold(waiting, sourceHint?.serverId);

    const openTeam = React.useCallback(
        (address: TeamAddress) => {
            router.push((sourceHint
                ? teamCredentialCreatePath(address, sourceHint)
                : teamDetailPath(address)) as never);
        },
        [router, sourceHint],
    );

    const createTeam = React.useCallback(() => router.push(teamsCreatePath() as never), [router]);
    const rows = useTeamsDirectoryRows({ collection, sourceHint, openTeam, createTeam, waiting });

    const renderRow = React.useCallback(
        ({ item }: Readonly<{ item: TeamsDirectoryVirtualizedRow }>) => item.render(),
        [],
    );

    return (
        <VirtualizedItemList
            testID="teams-directory-virtualized-list"
            data={rows}
            keyExtractor={teamsDirectoryRowKey}
            renderItem={renderRow}
            ListHeaderComponent={(
                <>
                    <PageHeader
                        testID="teams-directory-header"
                        title={sourceHint ? t('teams.credentials.create.title') : t('teams.title')}
                        description={sourceHint ? t('teams.directory.chooseTeamToShare') : t('teams.pages.directory')}
                        actions={collection.showCreateTeam && sourceHint === null ? (
                            <TeamsCollectionAddButton
                                canCreate={collection.canCreateTeam}
                                onPress={() => router.push(teamsCreatePath() as never)}
                            />
                        ) : undefined}
                    />
                    {collection.searchable ? (
                        <CompactSearchField
                            testID="teams-directory-search"
                            value={query}
                            onChangeText={setQuery}
                            placeholder={t('teams.directory.searchLoadedPlaceholder')}
                            placement="page"
                        />
                    ) : null}
                </>
            )}
            initialNumToRender={6}
            maxToRenderPerBatch={4}
            windowSize={7}
            estimatedItemSize={120}
            maintainVisibleContentPosition
        />
    );
});

function useTeamsDirectoryRows(input: Readonly<{
    collection: TeamsCollection;
    sourceHint: TeamCredentialSourceHint | null;
    openTeam: (address: TeamAddress) => void;
    createTeam: () => void;
    waiting: boolean;
}>): readonly TeamsDirectoryVirtualizedRow[] {
    const { collection, sourceHint, openTeam, createTeam, waiting } = input;
    const {
        active,
        archived,
        archivedPending,
        normalizedQuery,
        showArchived,
        toggleArchived,
        visibleActiveRows,
        visibleArchivedRows,
    } = collection;

    return React.useMemo<readonly TeamsDirectoryVirtualizedRow[]>(() => {
        const result: TeamsDirectoryVirtualizedRow[] = [];
        const add = (key: string, render: () => React.ReactElement) => result.push({ key, render });
        const addTeamChunks = (keyPrefix: string, title: string | undefined, list: readonly TeamsDirectoryRow[]) => {
            for (let start = 0; start < list.length; start += TEAM_DIRECTORY_CHUNK_SIZE) {
                const chunk = list.slice(start, start + TEAM_DIRECTORY_CHUNK_SIZE);
                const first = start === 0;
                const last = start + TEAM_DIRECTORY_CHUNK_SIZE >= list.length;
                add(`${keyPrefix}:${teamAddressKey(chunk[0]!.address)}`, () => (
                    <ItemGroup surface="none" title={first ? title : undefined} virtualizedSegment={{ first, last }}>
                        {/* A browse list lies flat, its rows parted by the one list-row rule across chunks (LISTS-BUILD). */}
                        <CollectionRows continued={!last}>
                            {chunk.map((row) => (
                                <TeamRow
                                    key={`${keyPrefix}:${teamAddressKey(row.address)}`}
                                    row={row}
                                    showHome={active.multiHome}
                                    onPress={openTeam}
                                />
                            ))}
                        </CollectionRows>
                    </ItemGroup>
                ));
            }
        };

        // Homes still being read are covered by the loading row; only an answer that failed is named.
        const answeredUnavailableHomes = active.unavailableHomes.filter((home) => home.reason !== 'loading');
        if (waiting) {
            // How many Teams there are is the directory's answer: one quiet line waits, and no rows are guessed.
            add('loading', () => (
                <ItemGroup surface="none">
                    <SurfaceStateCard
                        testID="teams-directory-loading"
                        size="line"
                        kind="loading"
                        title={t('teams.directory.loading')}
                        accessibilitySemantics="status"
                    />
                </ItemGroup>
            ));
            return result;
        }

        if (active.stale && answeredUnavailableHomes.length === 0) {
            add('stale', () => (
                <AttentionBanner
                    testID="teams-directory-stale"
                    title={t('teams.stale.label')}
                    accessibilityLiveRegion="polite"
                    action={{ label: t('teams.unavailable.retry'), onPress: active.refresh }}
                />
            ));
        }

        if (active.kind === 'empty') {
            add('empty', () => <TeamsEmptyState collection={collection} onCreate={createTeam} />);
        } else {
            // The page header already says "Teams"; only the archived list needs a title of its own.
            addTeamChunks('active', undefined, visibleActiveRows);
            if (active.rows.length > 0 && visibleActiveRows.length === 0) {
                add('search-empty', () => (
                    <ItemGroup>
                        <Item
                            testID="teams-directory-search-empty"
                            title={t(collection.activeIncomplete ? 'teams.directory.noLoadedMatches' : 'teams.directory.noMatches')}
                            mode="info"
                            showChevron={false}
                        />
                    </ItemGroup>
                ));
            }
        }

        if (active.hasMore) {
            add('load-more', () => (
                <ItemGroup>
                    <Item testID="teams-directory-load-more" title={t('homeGovernance.loadMore')} onPress={active.loadMore} showChevron={false} />
                </ItemGroup>
            ));
        }

        if (answeredUnavailableHomes.length > 0) {
            add('unavailable-homes', () => (
                <UnavailableHomes homes={answeredUnavailableHomes} partial={active.answered} onRetry={active.refresh} />
            ));
        }

        if (sourceHint === null && collection.offerArchived) {
            add('toggle-archived', () => (
                // A quiet button under the list, as on a Team's Groups and the Home's Teams, not a row among the Teams.
                <ItemGroup surface="none">
                    <SectionButtonRow>
                        <RoundButton
                            testID="teams-directory-toggle-archived"
                            size="small"
                            display="inverted"
                            title={showArchived ? t('teams.directory.hideArchived') : t('teams.directory.showArchived')}
                            expanded={showArchived}
                            onPress={toggleArchived}
                        />
                    </SectionButtonRow>
                </ItemGroup>
            ));
        }

        if (showArchived && sourceHint === null) {
            if (visibleArchivedRows.length > 0) {
                addTeamChunks('archived', t('teams.directory.archivedSection'), visibleArchivedRows);
            } else if (archivedPending) {
                add('archived-loading', () => (
                    <ItemGroup title={t('teams.directory.archivedSection')}>
                        <Item testID="teams-directory-archived-loading" title={t('teams.directory.archivedSection')} loading mode="info" showChevron={false} />
                    </ItemGroup>
                ));
            } else if (archived.unavailableHomes.length === 0 && normalizedQuery.length === 0) {
                add('archived-empty', () => (
                    <ItemGroup title={t('teams.directory.archivedSection')} description={t('teams.directory.archivedEmptyBody')}>
                        <Item testID="teams-directory-archived-empty" title={t('teams.directory.archivedEmpty')} mode="info" showChevron={false} />
                    </ItemGroup>
                ));
            }

            if (!archivedPending && archived.unavailableHomes.length > 0) {
                add('archived-unavailable-homes', () => (
                    <UnavailableHomes
                        homes={archived.unavailableHomes}
                        // The archived list sits under active Teams that were shown.
                        partial
                        onRetry={archived.refresh}
                        testIDPrefix="teams-archived-home-unavailable"
                        retryTestID="teams-directory-archived-retry"
                    />
                ));
            }

            if (archived.hasMore) {
                add('archived-load-more', () => (
                    <ItemGroup>
                        <Item testID="teams-directory-archived-load-more" title={t('homeGovernance.loadMore')} onPress={archived.loadMore} showChevron={false} />
                    </ItemGroup>
                ));
            }
        }

        return result;
    }, [active, archived, archivedPending, collection, createTeam, normalizedQuery, openTeam, showArchived, sourceHint, toggleArchived, visibleActiveRows, visibleArchivedRows, waiting]);
}

const teamsDirectoryRowKey = (item: Readonly<{ key: string }>) => item.key;
