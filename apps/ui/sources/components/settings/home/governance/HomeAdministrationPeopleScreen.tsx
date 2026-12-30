import * as React from 'react';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import type { HomeAccountRowV1 } from '@happier-dev/protocol/home/governance';
import { useUnistyles } from 'react-native-unistyles';

import { Avatar } from '@/components/ui/avatar/Avatar';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { CollectionRows } from '@/components/ui/lists/collection/CollectionList';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useHomeAccountRoster } from '@/hooks/home/useHomeAccountRoster';
import { useHomePagedList, type HomePagedList } from '@/hooks/home/useHomePagedList';
import {
    useHomeAccountSearch,
} from '@/hooks/home/useHomeAccountSearch';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { t, usePreferredLanguage, type SupportedLanguage } from '@/text';

import { HomeAdministrationSection } from './HomeAdministrationSection';
import { homeInvitePeopleAction } from './HomeInvitePeopleDialog';
import type { HomeAdministrationContext } from './homeAdministrationContext';
import { homeAdministrationAccountPath } from './homeAdministrationRoutes';
import { HomeAccountStatusPill } from './HomeAccountStatusPill';
import { homePagedReadFailureLabel, homeRoleLabel } from './homeGovernanceLabels';
import { HomePagedReadFailure } from './HomePagedReadFailure';
import { segmentVirtualizedRows } from '@/components/ui/lists/virtualizedRowSegments';
import { isHappierPageRowNarrow } from '@happier-dev/plugin-ui/presentation';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { PageHeaderActionButton } from '@/components/ui/layout/PageHeader';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { useCollectionConditionHeader } from '@/components/ui/lists/collection/useCollectionConditionHeader';
import type { HomePlans } from '@/sync/api/home/apiHomePlans';
import { listHomeBillingPeople } from '@/sync/ops/home/homeBillingOperations';
import { useHomeConsoleFeatures } from './HomeConsoleNavigation';
import { isHomeConsoleDestinationAvailable } from './homeConsoleDestinations';
import { homeAdministrationActivityPath } from './homeAdministrationRoutes';
import { showHomeBillingDistributeResets } from '../billing/HomeBillingDistributeResetsSheet';
import { HomeBillingPlanCells, homeBillingPhoneSubtitle } from '../billing/HomeBillingPlanCells';
import { homeBillingPeopleFilterBindings, homeBillingPeopleFilterRegistry } from '../billing/homeBillingPeopleFilter';
import {
    isHomeBillingPeopleFilterActive,
    NO_HOME_BILLING_PEOPLE_FILTER,
    type HomeBillingPeopleFilter,
    type HomeBillingPerson,
} from '../billing/homeBillingPresentation';
import { useHomeBillingPlanFacts, useHomePlans } from '../billing/useHomeBillingReads';

/**
 * Matches for a typed query, as the Home answered them.
 *
 * A picker row carries identity only — no Home role and no lifecycle status —
 * so this deliberately shows neither. Inventing a badge here would claim a
 * state the Home did not report; the account's own page shows the authoritative
 * role and status.
 */
type PeopleVirtualizedRow = Readonly<{
    key: string;
    render: () => React.ReactElement;
}>;

const PEOPLE_CHUNK_SIZE = 12;
/** The person's identity mark on the People list. */

/**
 * How a row draws its billing facts on a Home that sells plans, read by its owner: beside it as the Plan and
 * Billing columns, or folded into its subtitle on a narrow page. Absent everywhere else.
 */
type PeopleBillingLayout = 'columns' | 'subtitle';

/** Stable admitted row inputs keep refresh/status publications out of unchanged mounted people. */
const PeopleRosterRow = React.memo(function PeopleRosterRow(props: Readonly<{
    row: Pick<HomeAccountRowV1, 'accountId' | 'homeRole' | 'status' | 'profile'>;
    signInEmail: string | null;
    viewerAccountId: string;
    onOpen: (accountId: string) => void;
    locale: SupportedLanguage;
    billing?: PeopleBillingLayout;
    /** This person's plan, once the page's plan read answered. */
    plan?: HomeBillingPerson;
    /** The plans this Home sells, for the plan's name; null until the Home has said them. */
    plans?: HomePlans | null;
    /** The list is the Home's Near a limit answer, so every row in it is near a limit. */
    nearLimit?: boolean;
}>) {
    const { row, viewerAccountId, onOpen, billing } = props;
    const open = React.useCallback(() => onOpen(row.accountId), [onOpen, row.accountId]);
    const person = resolveAccountDisplayName({
        profile: row.profile,
        accountId: row.accountId,
        signInEmail: props.signInEmail,
        viewerAccountId,
    });
    const role = [
        homeRoleLabel(row.homeRole),
        person.viewer && person.named ? t('homeGovernance.person.you') : null,
        person.hint,
    ].filter((part): part is string => part !== null).join(' · ');
    const status = <HomeAccountStatusPill row={row} testID={`home-people-status:${row.accountId}`} locale={props.locale} />;
    return (
        <Item
            testID={`home-people-row:${row.accountId}`}
            title={person.name}
            leftElement={<Avatar id={row.accountId} size={PAGE_LIST_METRICS.rowIdentityMarkPx} imageUrl={row.profile.avatarUrl ?? null} />}
            subtitle={billing === 'subtitle' ? homeBillingPhoneSubtitle(role, props.plan, props.plans ?? null) : role}
            {...(billing === 'subtitle' && props.nearLimit ? {
                bottomElement: <PeopleNearLimitLine />, bottomElementInset: 'text' as const,
            } : {})}
            {...(billing === 'columns' ? { titleAccessory: status } : {})}
            rightElement={billing === 'columns' ? (
                <HomeBillingPlanCells person={props.plan} plans={props.plans ?? null} nearLimit={props.nearLimit === true} locale={props.locale}
                    testID={`home-people-plan:${row.accountId}`} />
            ) : status}
            keepChevronWithRightElement
            onPress={open}
        />
    );
});

/** The phone row's state line under a Near a limit answer (lab `abPeople-F`): the one state that matters, amber. */
function PeopleNearLimitLine() {
    const { theme } = useUnistyles();
    return (
        <View style={peopleStyles.stateLine}>
            <StatusDot color={theme.colors.state.warning.foreground} />
            <Text variant="meta" style={{ color: theme.colors.state.warning.foreground }}>
                {t('homeGovernance.billing.people.nearLimit')}
            </Text>
        </View>
    );
}

const PeopleRoster = React.memo(function PeopleRoster(
    props: Readonly<{
        context: HomeAdministrationContext;
        header?: React.ReactNode;
        /** The Home sells plans and this viewer owns it: the billing columns, filter and reads are on. */
        billingOn: boolean;
        filter: HomeBillingPeopleFilter;
        setFilter: (filter: HomeBillingPeopleFilter) => unknown;
    }>,
) {
    const { theme } = useUnistyles();
    const router = useRouter();
    const locale = usePreferredLanguage();
    const { context, billingOn, filter, setFilter } = props;
    const canList = context.projection.capabilities.manageAccounts;
    const [query, setQuery] = React.useState('');
    const roster = useHomeAccountRoster(context.scope, canList);
    const search = useHomeAccountSearch(context.scope, query, canList, { hidePreviousRowsOnFailure: true });
    const isSearching = query.trim().length > 0;
    const open = React.useCallback((accountId: string) => {
        router.push(homeAdministrationAccountPath(context.scope.serverId, accountId));
    }, [context.scope.serverId, router]);

    // Billing: one plan read per loaded People page, or the Home's own answer to a billing filter (with names).
    const filtered = billingOn && isHomeBillingPeopleFilterActive(filter);
    const rosterIds = React.useMemo(() => roster.rows.map((row) => row.accountId), [roster.rows]);
    const planFacts = useHomeBillingPlanFacts(context.scope, rosterIds, billingOn && canList && !filtered);
    // The plans this Home sells name each person's plan and are the Plan filter's choices.
    const plans = useHomePlans(context.scope, billingOn && canList);
    const scope = context.scope;
    const filteredPeople = useHomePagedList({
        key: filtered && canList ? JSON.stringify([scope.serverId, scope.accountId, filter]) : null,
        lifetime: context.credentialLifetime,
        read: (cursor) => listHomeBillingPeople({
            scope,
            filter: {
                ...(filter.planId ? { planId: filter.planId } : {}),
                ...(filter.source ? { source: filter.source } : {}),
                ...(filter.nearLimit ? { nearLimit: true } : {}),
            },
            cursor,
        }),
    });
    const [narrow, setNarrow] = React.useState(false);
    const billingLayout: PeopleBillingLayout | undefined = billingOn ? (narrow ? 'subtitle' : 'columns') : undefined;
    const bindings = React.useMemo(() => homeBillingPeopleFilterBindings(plans), [locale, plans]);
    const registry = React.useMemo(() => homeBillingPeopleFilterRegistry(plans), [plans]);
    const conditions = useCollectionConditionHeader({
        testIDPrefix: 'home-people',
        registry,
        bindings,
        filters: filter,
        setFilters: setFilter,
        baseFilter: NO_HOME_BILLING_PEOPLE_FILTER,
    });

    const searchField = canList ? (
        <CompactSearchField
            testID="home-people-search"
            value={query}
            onChangeText={setQuery}
            placeholder={t('homeGovernance.searchPlaceholder')}
            placement="page"
            {...(billingOn ? { accessory: conditions.filterButton } : {})}
        />
    ) : null;
    // The billing filter's one token line, with how many people it matched once the Home has said them all.
    const filterCount = filtered && !filteredPeople.hasMore && filteredPeople.status === 'ready' && !isSearching
        ? t('homeGovernance.billing.people.count', { count: filteredPeople.rows.length }) : null;
    const searchHeader = canList && billingOn ? (
        <View onLayout={(event) => setNarrow(isHappierPageRowNarrow(event.nativeEvent.layout.width))}>
            {searchField}
            {conditions.tokenRow ? (
                <ItemGroup surface="none">
                    <View style={peopleStyles.tokens} testID="home-people-filter-line">
                        <View style={peopleStyles.tokenRow}>{conditions.tokenRow}</View>
                        {filterCount ? <Text variant="meta" style={{ color: theme.colors.text.secondary }} testID="home-people-filter-count">{filterCount}</Text> : null}
                    </View>
                </ItemGroup>
            ) : null}
            {planFacts.failure && !filtered ? (
                <ItemGroup surface="none">
                    <ItemLoadStateRows testID="home-people-plans-failed" state={{
                        kind: 'failed',
                        reason: homePagedReadFailureLabel(planFacts.failure, t('homeGovernance.billing.people.plansFailed')),
                        onRetry: planFacts.retry,
                    }} />
                </ItemGroup>
            ) : null}
        </View>
    ) : searchField;

    const rows = React.useMemo<readonly PeopleVirtualizedRow[]>(() => {
        if (!canList) {
            return [{
                key: 'forbidden',
                render: () => (
                    <ItemGroup>
                        <SurfaceStateCard
                            testID="home-admin-viewer-forbidden"
                            kind="denied"
                            size="line"
                            title={t('homeGovernance.forbiddenTitle')}
                            reason={t('homeGovernance.forbiddenBody')}
                        />
                    </ItemGroup>
                ),
            }];
        }

        if (roster.error && roster.rows.length === 0 && roster.error.kind === 'unsupported') {
            return [{
                key: 'unsupported',
                render: () => (
                    <ItemGroup>
                        <SurfaceStateCard
                            testID="home-people-unsupported"
                            kind="unavailable"
                            size="line"
                            title={t('homeGovernance.rosterUnavailableTitle')}
                            reason={t('homeGovernance.rosterUnavailableBody')}
                        />
                    </ItemGroup>
                ),
            }];
        }

        // A typed query asks a different question than the page cursor does, so
        // the answers are never blended into one list.
        if (isSearching) {
            if (search.rows.length === 0) {
                if (search.searching) {
                    return [{
                        key: 'search-loading',
                        render: () => (
                            <ItemGroup surface="none">
                                <ItemLoadStateRows
                                    testID="home-people-search-loading"
                                    state={{ kind: 'loading' }}
                                    rows={3}
                                    accessibilityLabel={t('homeGovernance.loading')}
                                />
                            </ItemGroup>
                        ),
                    }];
                }
                if (search.failure) {
                    // Read now: the row renders later, where the narrowing no longer holds.
                    const unsupported = search.failure.kind === 'unsupported';
                    const retry = search.failure.retryable ? search.retry : undefined;
                    const failureReason = homePagedReadFailureLabel(search.failure, t('homeGovernance.searchFailed'));
                    const unreachable = search.failure.kind === 'unreachable';
                    return [{
                        key: 'search-failure',
                        render: () => (
                            <ItemGroup surface="none">
                                {unsupported ? (
                                    <SurfaceStateCard
                                        testID="home-people-search-unsupported"
                                        kind="unavailable"
                                        size="line"
                                        title={t('homeGovernance.searchUnsupported')}
                                        reason={t('homeGovernance.searchUnsupportedBody')}
                                    />
                                ) : (
                                    <ItemLoadStateRows
                                        testID="home-people-search-failed"
                                        state={{
                                            kind: 'failed',
                                            reason: failureReason,
                                            onRetry: retry,
                                            homeServerIds: unreachable ? [context.scope.serverId] : undefined,
                                        }}
                                    />
                                )}
                            </ItemGroup>
                        ),
                    }];
                }
                return [{
                    key: 'search-empty',
                    render: () => (
                        <ItemGroup surface="none">
                            <SurfaceStateCard
                                testID="home-people-search-empty"
                                kind="empty"
                                size="line"
                                title={t('homeGovernance.searchEmpty')}
                            />
                        </ItemGroup>
                    ),
                }];
            }

            const result: PeopleVirtualizedRow[] = [];
            for (const segment of segmentVirtualizedRows(search.rows, PEOPLE_CHUNK_SIZE)) {
                const chunk = segment.items;
                const { first, last } = segment;
                result.push({
                    key: `search:${chunk[0]!.accountId}`,
                    render: () => (
                        <ItemGroup surface="none" virtualizedSegment={{ first, last }}>
                            <CollectionRows continued={!last}>
                            {chunk.map((row) => {
                                const person = resolveAccountDisplayName({ profile: row.profile, accountId: row.accountId, viewerAccountId: context.scope.accountId });
                                return (
                                    <Item
                                        key={row.accountId}
                                        testID={`home-people-search-row:${row.accountId}`}
                                        title={person.name}
                                        subtitle={person.hint ?? undefined}
                                        onPress={() => router.push(homeAdministrationAccountPath(context.scope.serverId, row.accountId))}
                                    />
                                );
                            })}
                            </CollectionRows>
                        </ItemGroup>
                    ),
                });
            }
            return result;
        }

        if (filtered) {
            return filteredPeopleRows({
                list: filteredPeople,
                render: (person) => (
                    <PeopleRosterRow key={person.accountId} row={person} signInEmail={null}
                        viewerAccountId={context.scope.accountId} onOpen={open} locale={locale}
                        billing={billingLayout} plan={person} plans={plans} nearLimit={filter.nearLimit === true} />
                ),
                serverId: context.scope.serverId,
            });
        }

        // The roster's rows hold their place while the first page is read.
        if (roster.status === 'loading' && roster.rows.length === 0) {
            return [{
                key: 'loading',
                render: () => (
                    <ItemGroup surface="none">
                        <ItemLoadStateRows
                            testID="home-people-loading"
                            state={{ kind: 'loading' }}
                            rows={4}
                            accessibilityLabel={t('homeGovernance.loading')}
                        />
                    </ItemGroup>
                ),
            }];
        }

        if (roster.rows.length === 0 && roster.status === 'ready') {
            return [{
                key: 'empty',
                render: () => (
                    <ItemGroup surface="none">
                        <SurfaceStateCard testID="home-people-empty" kind="empty" size="line" title={t('homeGovernance.peopleEmpty')} />
                    </ItemGroup>
                ),
            }];
        }

        const result: PeopleVirtualizedRow[] = [];
        for (const segment of segmentVirtualizedRows(roster.rows, PEOPLE_CHUNK_SIZE)) {
            const chunk = segment.items;
            const { first, last } = segment;
            result.push({
                key: `roster:${chunk[0]!.accountId}`,
                render: () => (
                    <ItemGroup surface="none" virtualizedSegment={{ first, last }}>
                        {/* A browse list lies flat, its rows parted by the one list-row rule across chunks (LISTS-BUILD). */}
                        <CollectionRows continued={!last}>
                            {chunk.map((row) => <PeopleRosterRow key={row.accountId} row={row}
                                signInEmail={row.authentication.signInEmail}
                                viewerAccountId={context.scope.accountId} onOpen={open} locale={locale}
                                {...(billingLayout ? { billing: billingLayout, plan: planFacts.byAccountId.get(row.accountId), plans } : {})} />)}
                        </CollectionRows>
                    </ItemGroup>
                ),
            });
        }

        const rosterFailure = roster.error;
        if (rosterFailure) {
            result.push({
                key: 'retry',
                render: () => (
                    <ItemGroup surface="none">
                        <HomePagedReadFailure
                            testID="home-people"
                            failure={rosterFailure}
                            fallback={t('homeGovernance.overviewPage.peopleFailed')}
                            reload={roster.reload}
                            retry={roster.retry}
                            serverId={context.scope.serverId}
                        />
                    </ItemGroup>
                ),
            });
        } else if (roster.hasMore) {
            result.push({
                key: 'load-more',
                render: () => (
                    // The console's one paging control: a quiet button under the list, not a row in it.
                    <ItemGroup surface="none">
                        <SectionButtonRow>
                            <RoundButton
                                testID="home-people-load-more"
                                size="small"
                                display="inverted"
                                title={t('homeGovernance.loadMore')}
                                loading={roster.status === 'loading_more'}
                                disabled={roster.status === 'loading_more'}
                                onPress={roster.loadMore}
                            />
                        </SectionButtonRow>
                    </ItemGroup>
                ),
            });
        }
        return result;
    }, [canList, context.scope.accountId, context.scope.serverId, isSearching, roster, router, search, theme.colors.text.secondary, open, locale,
        billingLayout, planFacts.byAccountId, plans, filtered, filteredPeople, filter.nearLimit]);

    const renderRow = React.useCallback(({ item }: Readonly<{ item: PeopleVirtualizedRow }>) => item.render(), []);
    const listHeader = React.useMemo(() => <>{props.header}{searchHeader}</>, [props.header, searchHeader]);

    return (
        <VirtualizedItemList
            testID="home-people-virtualized-list"
            data={rows}
            keyExtractor={peopleRowKeyExtractor}
            renderItem={renderRow}
            ListHeaderComponent={listHeader}
            initialNumToRender={6}
            maxToRenderPerBatch={4}
            windowSize={7}
            estimatedItemSize={120}
            maintainVisibleContentPosition
        />
    );
});

const peopleRowKeyExtractor = (item: Readonly<{ key: string }>) => item.key;

/** People under a billing filter, as the Home answered them: its pages in order, Load more, and a kept failure. */
function filteredPeopleRows(input: Readonly<{
    list: HomePagedList<HomeBillingPerson>;
    render: (person: HomeBillingPerson) => React.ReactElement;
    serverId: string;
}>): PeopleVirtualizedRow[] {
    const { list } = input;
    if (list.rows.length === 0) {
        if (list.status === 'loading' || list.status === 'refreshing') {
            return [{ key: 'filtered-loading', render: () => (
                <ItemGroup surface="none">
                    <ItemLoadStateRows testID="home-people-filtered-loading" state={{ kind: 'loading' }} rows={4}
                        accessibilityLabel={t('homeGovernance.loading')} />
                </ItemGroup>
            ) }];
        }
        if (!list.failure) {
            return [{ key: 'filtered-empty', render: () => (
                <ItemGroup surface="none">
                    <SurfaceStateCard testID="home-people-filtered-empty" kind="empty" size="line"
                        title={t('homeGovernance.billing.people.filteredEmpty')} />
                </ItemGroup>
            ) }];
        }
    }
    const result: PeopleVirtualizedRow[] = [];
    for (const segment of segmentVirtualizedRows(list.rows, PEOPLE_CHUNK_SIZE)) {
        const { first, last, items } = segment;
        result.push({ key: `filtered:${items[0]!.accountId}`, render: () => (
            <ItemGroup surface="none" virtualizedSegment={{ first, last }}>
                <CollectionRows continued={!last}>{items.map(input.render)}</CollectionRows>
            </ItemGroup>
        ) });
    }
    const failure = list.failure;
    if (failure) {
        result.push({ key: 'filtered-retry', render: () => (
            <ItemGroup surface="none">
                <HomePagedReadFailure testID="home-people-filtered" failure={failure}
                    fallback={t('homeGovernance.billing.people.filteredFailed')} reload={list.reload}
                    retry={list.hasMore ? list.loadMore : list.reload} serverId={input.serverId} />
            </ItemGroup>
        ) });
    } else if (list.hasMore) {
        result.push({ key: 'filtered-more', render: () => (
            <ItemGroup surface="none">
                <SectionButtonRow>
                    <RoundButton testID="home-people-filtered-more" size="small" display="inverted"
                        title={t('homeGovernance.loadMore')} loading={list.status === 'loading_more'}
                        disabled={list.status === 'loading_more'} onPress={list.loadMore} />
                </SectionButtonRow>
            </ItemGroup>
        ) });
    }
    // A typed search answers from everyone (the search branch comes first); the filtered list says so once.
    result.push({ key: 'filtered-note', render: () => (
        <ItemGroup surface="none">
            <Text variant="meta" style={peopleStyles.note} testID="home-people-filtered-note">
                {t('homeGovernance.billing.people.searchIgnoresFilter')}
            </Text>
        </ItemGroup>
    ) });
    return result;
}

export const HomeAdministrationPeopleScreen = React.memo(function HomeAdministrationPeopleScreen(
    props: Readonly<{ serverId: string }>,
) {
    const router = useRouter();
    const features = useHomeConsoleFeatures(props.serverId);
    // The billing filter is the page's: the list reads it, and Distribute resets sends to whoever it names.
    const [filter, setFilter] = React.useState<HomeBillingPeopleFilter>(NO_HOME_BILLING_PEOPLE_FILTER);
    // People's plans are the Billing page's data: they show by that page's rule.
    const billingOn = (context: HomeAdministrationContext) => isHomeConsoleDestinationAvailable('billing', context.projection, features);
    return (
        <HomeAdministrationSection
            serverId={props.serverId}
            title={t('homeGovernance.people')}
            description={t('homeGovernance.pages.people')}
            presentation="virtualized-list"
            pageActions={(context) => ({
                primaryAction: homeInvitePeopleAction(context, 'home-people-invite'),
                ...(billingOn(context) ? {
                    actions: (
                        <PageHeaderActionButton action={{
                            testID: 'home-people-distribute-resets',
                            presentation: 'secondary',
                            icon: 'clock-counter-clockwise',
                            title: t('homeGovernance.billing.bulk.action'),
                            disabled: !context.mutationsAvailable,
                            onPress: () => showHomeBillingDistributeResets({
                                scope: context.scope,
                                filter,
                                onViewActivity: () => router.push(homeAdministrationActivityPath(context.scope.serverId)),
                                onApprovalPending: (artifactId) => context.requestApproval?.(artifactId),
                            }),
                        }} />
                    ),
                } : {}),
            })}
        >
            {/* A credential change here means a different roster and different
                search answers; the shell discards this section for the previous
                Home/Account scope so neither carries over. */}
            {(context, header) => (
                <PeopleRoster context={context} header={header} billingOn={billingOn(context)} filter={filter} setFilter={setFilter} />
            )}
        </HomeAdministrationSection>
    );
});

const peopleStyles = StyleSheet.create((theme) => ({
    tokens: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: theme.space.s12 },
    tokenRow: { flexShrink: 1 },
    stateLine: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6 },
    note: { color: theme.colors.text.tertiary },
}));
