import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HostCollection as Collection, useHappierCollection, type CollectionAnatomy, type CollectionRowActions } from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS, type HappierCollectionGrouping, type HappierCollectionWindow } from '@happier-dev/plugin-ui/presentation';
import type { ReviewListItemV1, ReviewListResponseV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { useIsFocused, usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceDestinationRow } from '@/components/appShell/workspace/WorkspaceDestinationRow';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { CollectionAddMenu } from '@/components/ui/lists/collection/CollectionAddMenu';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { detachedReviewStartSeed } from '@/components/sessions/runs/launcher/prepareExecutionRunLauncherDraft';
import { useOpenExecutionRunLauncherDraft } from '@/components/sessions/runs/launcher/useOpenExecutionRunLauncherDraft';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { CollectionList, CollectionSearchToggle } from '@/components/ui/lists/collection/CollectionList';
import { CollectionColumnsMenuTrigger } from '@/components/ui/lists/collection/CollectionColumnsMenu';
import { ActionListSection } from '@/components/ui/lists/ActionListSection';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { HomeReachabilityGate } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useActiveServerAccountScope, useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { ReviewDetailHost } from '@/components/reviews/detail/ReviewDetailHost';
import { ReviewReadFailure } from '@/components/reviews/ReviewReadFailure';
import { useProjectSourceNames } from '@/components/projects/sources/useProjectSources';
import { useAppShellColumn } from '@/components/navigation/shell/appRail/appShellColumnContext';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { alertActionFailure, readSafeFailureDetails } from '@/utils/errors/alertActionFailure';
import { formatShortRelativeTimeAt } from '@/utils/time/formatShortRelativeTime';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { t } from '@/text';
import { reviewStateLabel } from './list/reviewStateLabel';
import {
    resolveReviewSpaceAddEligibility,
    reviewSpaceTakesMembers,
    reviewSubjectLabel,
    useReviewSpaceMembership,
    useReviewsCollectionView,
    useReviewsSearch,
    useReviewsSpaceHeader,
    type ReviewsCollectionView,
} from './list/useReviewsCollectionView';
import { reviewRowFact, ReviewRowFactText } from './list/reviewRowFact';
import { ReviewRowOrigin, reviewRowReviewers, useReviewRowAskers } from './list/reviewRowOrigin';
import { useReviewWaits } from './list/useReviewWaits';
import { reviewSubjectIcon } from './list/reviewSubjectLabel';
import { ReviewsEmptyInvitation } from './habit/ReviewsEmptyInvitation';
import { REVIEW_IMPORT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionEnabledInState } from '@/sync/domains/settings/actionsSettings';
import { useStorage } from '@/sync/domains/state/storageStore';
import { openSavedReviewImport } from './list/openSavedReviewImport';

const keyOf = (item: ReviewListItemV1) => item.reviewId;
const passThrough = (children: React.ReactNode) => children;
type ReviewRow = ReviewListResponseV1['items'][number];
const EMPTY_ITEMS: readonly ReviewRow[] = Object.freeze([]);
const EMPTY_STRINGS: readonly string[] = Object.freeze([]);
const RUNNING_GLYPH_BADGE = Object.freeze({ live: true } as const);
/** The Reviews destination's glyph (its rail entry), so the empty page reads as Reviews rather than an Inbox. */
const REVIEWS_GLYPH = 'check-square';
const REVIEWS_ROUTE = '/reviews';
/** Beside its column `/reviews` opens the latest of the column's current rows: the page opens it, the column marks it. */
const latestOpenReview = (items: readonly ReviewRow[]): ReviewRow | null => items[0] ?? null;


/**
 * The Reviews collection (plan 04 U3, lab list-strip / list-search / list-drag): the page's one toolbar owns the
 * saved views. The title chevron is the view menu, the strip holds the spaces and + New space, a dragged Review joins
 * a space by dropping on its tab, and search waits behind its icon. Rows open their Review.
 */
export type ReviewsListHostProps = Readonly<{
    surface?: 'home' | 'column' | 'hub';
    /** Home's section menu, beside the section's title. */
    hubMenu?: React.ReactNode;
}>;

export function ReviewsListHost({ surface = 'home', hubMenu }: ReviewsListHostProps = {}): React.ReactElement | null {
    const focused = useIsFocused();
    const { theme } = useUnistyles();
    const glyphColor = theme.colors.text.secondary;
    const { columnVisible } = useAppShellColumn();
    // Beside the Reviews column the column is the list and carries its saved views, filter, search and "+"; the page
    // opens the latest Review in place (the Boards index pattern, owner 2026-11-28), or with none to open says so or
    // invites the first. Collapsed, or on a phone, the page is the list. Home's section is the overview: what waits on
    // the person, then running.
    const besideColumn = surface === 'home' && columnVisible;
    const overview = surface === 'hub';
    const pathname = usePathname();
    const columnOwnsCommands = surface === 'column' && columnVisible && pathname === REVIEWS_ROUTE;
    const view = useReviewsCollectionView(focused, surface === 'home', {
        homePreview: overview,
        openLatest: besideColumn || columnOwnsCommands,
    });
    const { list, presented } = view;
    const router = useRouter();
    const scope = useActiveServerAccountScope();
    // Every "Start a review" opens the one Review start sheet with no Session (the palette's command opens the same).
    const openRunDraft = useOpenExecutionRunLauncherDraft();
    const startReview = React.useCallback(() => { if (scope) void openRunDraft(detachedReviewStartSeed(scope)); }, [openRunDraft, scope]);
    // The phone bar's "+" (and New) is this page's "+": while the add menu's "+" is mounted it opens that same menu,
    // otherwise (a wide page whose primary is Start a review) it starts one.
    const addMenuOpener = React.useRef<(() => void) | null>(null);
    usePublishPageCreateAction(scope && !overview ? { label: t('reviewWalkthrough.collection.add'), testID: 'reviews:create',
        onPress: () => (addMenuOpener.current ?? startReview)() } : null);
    // A saved native review joins the collection through its catalog Action's own form; an admitted import opens it.
    const importReview = React.useCallback(() => {
        if (scope) void openSavedReviewImport({ serverId: scope.serverId, onImported: id => router.push(reviewViewRoute(id) as never) });
    }, [router, scope]);
    const importOffered = useStorage(state => isActionEnabledInState(state, REVIEW_IMPORT_ACTION_ID_V1, { surface: 'ui' }));
    const add = React.useMemo((): ReviewsAdd | undefined => scope
        ? { start: startReview, ...(importOffered ? { importSaved: importReview } : {}), opener: addMenuOpener } : undefined,
    [importOffered, importReview, scope, startReview]);
    // A narrow row (the column, a phone) has one line under its name: the fact leads it, and the subject and state
    // say what it is only when nothing needs the person (lab list-home column and 390).
    const phone = useViewportClass() === 'compact';
    const narrowRows = surface === 'column' || phone;
    const reviewLabel = t('detailsSurface.review.title');
    const moreLabel = t('common.more');
    const searching = view.searchQuery.trim().length > 0;
    const { matchingCount } = view;
    const items = view.items ?? EMPTY_ITEMS;
    const openAll = React.useCallback(() => router.push(REVIEWS_ROUTE as never), [router]);
    const window = React.useMemo((): HappierCollectionWindow => surface === 'hub'
        ? (matchingCount > items.length || list.cursor ? { kind: 'partial', continuations: [{ key: 'all',
            label: matchingCount > 0 ? t('reviewWalkthrough.collection.showAll', { count: matchingCount }) : moreLabel, load: openAll }] } : { kind: 'complete' })
        : list.cursor ? { kind: 'partial', continuations: [{ key: 'more', label: moreLabel,
            load: list.loadMore, busy: list.status === 'loading_more' }] } : { kind: 'complete' },
    [matchingCount, items.length, list.cursor, list.loadMore, list.status, moreLabel, openAll, surface]);
    const open = React.useCallback((key: string | null) => {
        if (key !== null) router.push(reviewViewRoute(key) as never);
    }, [router]);
    const projectIds = React.useMemo(() => {
        if (!list.items?.length) return EMPTY_STRINGS as readonly (string | null)[];
        return [...new Set(list.items.map(item => item.projectSourceId))];
    }, [list.items]);
    const sourceIds = React.useMemo(() => {
        const filtered = projectIds.filter((id): id is string => id !== null);
        return filtered.length === 0 ? EMPTY_STRINGS : filtered;
    }, [projectIds]);
    const lifetime = useActiveServerAccountScopeLifetime();
    const names = useProjectSourceNames(lifetime, sourceIds, !besideColumn && !overview && projectIds.length > 1 && presented);
    const sourceNames = React.useMemo(() => new Map(sourceIds.map((id, index) => [id, names[index]])), [names, sourceIds]);
    // Home's section is one short list under its own title; the page's overview bands it by what the person does next.
    const groups = React.useMemo((): HappierCollectionGrouping<ReviewRow> | undefined => surface === 'hub' ? undefined : overview ? {
        axis: [{ key: 'needs-you', title: t('reviewWalkthrough.collection.needsYourDecision') },
            { key: 'running', title: t('reviewWalkthrough.collection.stateRunning') }],
        groupOf: item => item.needsYou.needsYou ? 'needs-you' : 'running',
    } : projectIds.length > 1 ? {
        axis: projectIds.map(id => ({ key: id ?? '', title: id === null ? t('reviewWalkthrough.collection.noProject')
            : sourceNames.get(id) ?? t('projects.title') })),
        groupOf: item => item.projectSourceId ?? '',
    } : undefined, [overview, projectIds, sourceNames, surface]);
    // The column marks the Review open beside it, by its own address or as the latest one `/reviews` opens; peeked over
    // another page, nothing of its own is open.
    const openKey = surface !== 'column' ? null : pathname === REVIEWS_ROUTE ? latestOpenReview(items)?.reviewId ?? null
        : items.find(item => reviewViewRoute(item.reviewId) === pathname)?.reviewId ?? null;
    const model = useHappierCollection<ReviewRow>({
        items, keyOf, groups, window, openKey, onOpenChange: open,
    });
    // The Artifact owner opens the sealed titles and subject kinds.
    const { titles, comparisonSubjects } = view;
    const waits = useReviewWaits(scope);
    const askerOf = useReviewRowAskers(items, scope);
    const anatomy = React.useMemo((): CollectionAnatomy<ReviewRow> => {
        const factCache = new WeakMap<ReviewRow, ReturnType<typeof reviewRowFact>>();
        const rowFactOf = (item: ReviewRow) => {
            if (factCache.has(item)) return factCache.get(item) ?? null;
            const computed = reviewRowFact(item, waits(item) === true);
            factCache.set(item, computed);
            return computed;
        };
        const titleOf = (item: ReviewRow) => titles.get(item.reviewId) || reviewLabel;
        // The list is ordered by the last change, so the row says that time; its start is on the Review's own page.
        const ageOf = (item: ReviewRow) => formatShortRelativeTimeAt(item.updatedAt, Date.now());
        const roundOf = (item: ReviewRow) => item.currentRoundOrdinal > 1
            ? t('reviewWalkthrough.detail.round', { round: item.currentRoundOrdinal }) : undefined;
        // No fact, no lead: an empty lead would still draw its separator.
        const factOf = (item: ReviewRow) => rowFactOf(item)
            ? <ReviewRowFactText item={item} waits={waits(item) === true} suffix={narrowRows ? roundOf(item) : undefined} /> : null;
        // An outcome ("Nothing to fix") already says the Review finished, so only a row without one says its state.
        const stateOf = (item: ReviewRow) => rowFactOf(item) || (item.state === 'running' && waits(item) === null)
            ? null : reviewStateLabel(item.state);
        // In the outcome's place and type, so the rows' ends read alike.
        const stateTextOf = (item: ReviewRow) => {
            const state = stateOf(item);
            return state ? <Text variant="meta" style={{ color: glyphColor }} numberOfLines={1}>{state}</Text> : null;
        };
        // The glyph shows the kind, so a narrow byline leads with the state ("Running · Round 3"); the row's name still
        // says the kind (J5 D6).
        const bylineOf = (item: ReviewRow) => [stateOf(item), roundOf(item)].filter(Boolean).join(' · ');
        // A wide row says who asked and who reviews under its name, and how it stands at its end (lab list-home).
        const originOf = (item: ReviewRow) => {
            const asker = askerOf(item);
            const reviewers = reviewRowReviewers(item);
            const round = roundOf(item);
            return asker || round || reviewers.some(reviewer => reviewer.agentId !== null)
                ? <ReviewRowOrigin asker={asker} reviewers={reviewers} round={round} /> : null;
        };
        return {
            wrapItem: (item, children) => <WorkspaceDestinationRow href={reviewViewRoute(item.reviewId)} existingMenu
                entityTitle={titleOf(item)} entityItem={scope ? { kind: 'artifact', scope, artifactId: item.reviewId } : null}>
                {children}
            </WorkspaceDestinationRow>,
            glyph: item => <Icon name={reviewSubjectIcon(item, comparisonSubjects.get(item.reviewId))} size={ICON_SIZE.sm} color={glyphColor} />,
            // A Review still at work carries the shared live mark on its glyph (J5 D6); one that waits for the person doesn't.
            glyphBadge: item => item.state === 'running' && waits(item) === false ? RUNNING_GLYPH_BADGE : null,
            title: titleOf,
            // A long title ellipsizes on its one line on every Reviews list; the row keeps its height (N3).
            titleTruncates: true,
            // Until its sealed title opens, the title's place holds the skeleton bar, never "Review" (U8 R8 L3).
            titlePending: item => titles.has(item.reviewId) && titles.get(item.reviewId) === undefined,
            columnTitles: { title: reviewLabel },
            accessibilityLabel: item => [titleOf(item), rowFactOf(item)?.label, reviewSubjectLabel(item.subjectKind), bylineOf(item),
                askerOf(item)?.name, reviewRowReviewers(item).map(reviewer => reviewer.name).join(', '), ageOf(item)]
                .filter(Boolean).join(' · '),
            ...(narrowRows
                ? { bylineLead: factOf, byline: (item: ReviewRow) => rowFactOf(item) ? null : bylineOf(item) }
                : { reason: (item: ReviewRow) => factOf(item) ?? stateTextOf(item), byline: originOf }),
            age: ageOf,
            testID: item => `${surface === 'hub' ? 'reviews:home:row' : surface === 'column' ? 'reviews:column:row' : 'reviews:row'}:${item.reviewId}`,
        };
    }, [askerOf, comparisonSubjects, glyphColor, narrowRows, reviewLabel, scope, surface, titles, waits]);
    const rowSecondaryActions = React.useMemo((): readonly ReviewRowSecondaryAction[] => {
        const actions: ReviewRowSecondaryAction[] = [
            ...view.spaces.filter(space => resolveReviewSpaceAddEligibility(space, view.activeSpace?.id ?? null) === 'allowed').map(space => ({
                id: `add:${space.id}`, label: t('reviewWalkthrough.collection.addToSpace', { space: space.name }),
            })),
            ...(reviewSpaceTakesMembers(view.activeSpace) ? [{ id: `remove:${view.activeSpace.id}`,
                label: t('reviewWalkthrough.collection.removeFromSpace') }] : []),
        ];
        return actions.length === 0 ? EMPTY_ROW_SECONDARY_ACTIONS : actions;
    }, [view.activeSpace, view.spaces]);
    // The list read's typed cause, and that the failed read stopped nothing already running.
    const failure = list.error ? <ReviewReadFailure testID="reviews:list-failed" actionId="review.list" failure={list.error}
        onRetry={list.refresh} note={t('reviewWalkthrough.collection.listFailedNote')}
        {...(list.items?.length ? { size: 'line' as const } : { replacesContent: true })} /> : null;
    const loading = list.items === null && list.error === null;
    const collection = <ReviewRowActionsContext.Provider value={rowSecondaryActions}><Collection model={model} anatomy={anatomy} presentation="list" detail="none"
        accessibilityLabel={t('homeSettings.groups.reviews')} useRowActions={useReviewRowActions}
        scroll={surface === 'column' ? 'collection' : groups ? 'page-virtualized' : 'page'} minListWidth={0} minDetailWidth={0} preferredListRatio={1}
        loading={loading} testID={surface === 'hub' ? 'reviews:home' : surface === 'column' ? 'reviews:column' : 'reviews:list'}
        empty={failure ?? (overview && !searching ? (window.kind === 'complete' && list.items?.length ? <SurfaceStateCard kind="empty"
                title={t('reviewWalkthrough.collection.caughtUp')} replacesContent /> : null)
            // The column beside the page says one line; the page owns the invitation and its Start a review (lab list-empty).
            : surface === 'column' && !searching ? <SurfaceStateCard testID="reviews:empty" kind="empty" size="line" layout="inline"
                title={t('reviewWalkthrough.collection.columnEmpty')} />
            : view.isFirstRun ? <ReviewsEmptyInvitation startReview={scope ? startReview : undefined} />
            : <SurfaceStateCard kind="empty" title={t('ui.pluginUi.empty')} replacesContent />)} /></ReviewRowActionsContext.Provider>;
    const relevantServerIds = React.useMemo(
        () => (scope ? [scope.serverId] : EMPTY_STRINGS),
        [scope?.serverId],
    );
    const homeNotice = surface === 'hub' ? null : <HomeReachabilityGate variant="line" presentation="inline"
        relevantServerIds={relevantServerIds}>{null}</HomeReachabilityGate>;
    const startWithReviews = scope && list.items?.length ? startReview : undefined;
    if (surface === 'column') return <CoreCollectionScope>
        <ReviewsColumnList view={view} add={add} commandOwner={columnOwnsCommands}
            notices={<>{homeNotice}{list.items?.length ? failure : null}</>}>{collection}</ReviewsColumnList>
    </CoreCollectionScope>;
    // Keep a partial result or a read failure reachable. The first Review invitation belongs to /reviews (U7b D-7).
    if (surface === 'hub') return loading || view.isFirstRun ? null : <CoreCollectionScope>
        <ItemGroup title={t('homeSettings.groups.reviews')} action={hubMenu} density="compact">
            {list.items?.length ? failure : null}{collection}
        </ItemGroup>
    </CoreCollectionScope>;
    if (surface !== 'home') return <CoreCollectionScope>
        {homeNotice}{list.items?.length ? failure : null}{collection}
    </CoreCollectionScope>;
    // The latest of the column's current rows: a Review its view or search leaves out never stays open here.
    const latest = besideColumn ? latestOpenReview(items) : null;
    if (latest) return <ReviewDetailHost key={latest.reviewId} reviewId={latest.reviewId} />;
    // Until the first answer, the page beside the loading column stays empty rather than drawing a header it then drops.
    if (besideColumn && list.items === null && list.error === null) return <View style={styles.grow} />;
    return <ReviewsCollectionPage view={view} failure={failure} homeNotice={homeNotice} controls={!besideColumn}
        startReview={besideColumn ? undefined : startWithReviews} add={besideColumn ? undefined : add}>
        {besideColumn ? (list.items === null ? null : <ReviewsNoneOpen isFirstRun={view.isFirstRun}
            startReview={scope ? startReview : undefined} />) : collection}
    </ReviewsCollectionPage>;
}

/**
 * `/reviews` beside the Reviews column with nothing to open. With none yet, the page owns the first-run invitation (the
 * column says one line). An empty saved view or search still offers Start a review.
 */
function ReviewsNoneOpen({ isFirstRun, startReview }: Readonly<{ isFirstRun: boolean; startReview?: () => void }>): React.ReactElement {
    if (isFirstRun) return <ReviewsEmptyInvitation startReview={startReview} />;
    return <View testID="reviews:none-open" style={styles.noneOpen}>
        <EmptyState layout="page" iconName={REVIEWS_GLYPH} title={t('reviewWalkthrough.collection.noneOpenTitle')}
            subtitle={t('reviewWalkthrough.collection.noneOpenDescription')}
            {...(startReview ? { primaryAction: { label: t('reviewWalkthrough.detail.startReview'), onPress: startReview,
                testID: 'reviews:start' } } : {})} />
    </View>;
}

/**
 * The page when it is the list (a phone, or a collapsed column): a phone opens on the main-screen head, a wide page on
 * its title and purpose, then the list's controls. Beside the column the controls stand at the column's head instead,
 * so the page shows only its state.
 */
function ReviewsCollectionPage({ view, failure, homeNotice, children, startReview, add, controls }: Readonly<{
    view: ReviewsCollectionView; failure: React.ReactNode; homeNotice: React.ReactNode; children: React.ReactNode;
    startReview?: () => void; add?: ReviewsAdd; controls: boolean;
}>): React.ReactElement {
    const phone = useViewportClass() === 'compact';
    // Wide, Start a review is the named primary and the rarer import waits in the page's ⋯.
    const importSaved = add?.importSaved;
    const menuActions = React.useMemo((): readonly PageHeaderMenuAction[] | null => importSaved ? [{ id: 'import',
        title: t('reviewWalkthrough.collection.importSavedReview'), testID: 'reviews:import',
        subtitle: t('reviewWalkthrough.collection.importSavedReviewPurpose'), onSelect: importSaved }] : null,
    [importSaved]);
    return <ItemList pageColumn="wide"><CoreCollectionScope renderPageScroller={passThrough}>
        <PageContentColumn>
            {phone ? null : <PageHeader title={t('homeSettings.groups.reviews')} description={t('reviewWalkthrough.collection.description')}
                primaryAction={startReview ? { title: t('reviewWalkthrough.detail.startReview'),
                    onPress: startReview, testID: 'reviews:start', shortcutCommandId: 'session.new' } : undefined}
                menu={menuActions ? <PageHeaderMenu testID="reviews:more" actions={menuActions} /> : undefined} />}
            {controls ? phone ? <ReviewsPhoneHead view={view} add={add} /> : <ReviewsControls view={view} /> : null}
            {homeNotice}
            {view.list.items?.length ? failure : null}
            {children}
        </PageContentColumn>
    </CoreCollectionScope></ItemList>;
}

/** The collection's ways to add a Review: start one, or import a saved native result (absent while its Action is off). */
type ReviewsAdd = Readonly<{ start: () => void; importSaved?: () => void; opener: React.MutableRefObject<(() => void) | null> }>;

/**
 * The Reviews column: the one column header every sidebar column shares (owner 2026-12-10) over its rows. The saved
 * view is the title; search behind its magnifier ends in the funnel; View options opens the same filter editor; the "+"
 * opens the two ways to add. The spaces take the band under the title, and the notices stand under the head.
 */
function ReviewsColumnList({ view, add, commandOwner, notices, children }: Readonly<{
    view: ReviewsCollectionView; add?: ReviewsAdd; commandOwner: boolean; notices: React.ReactNode; children: React.ReactNode;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const header = useReviewsSpaceHeader(view, 'reviews-space', 'section');
    const { searchQuery, setSearchQuery } = view;
    const disclosure = useReviewsSearch(view, { commandOwner, held: header.searchHeld });
    const search = React.useMemo(() => ({
        value: searchQuery, onChangeText: setSearchQuery, placeholder: t('reviewWalkthrough.collection.search'),
        testID: 'reviews:search', collapsible: true, trailing: header.filterButton, held: header.searchHeld, disclosure,
    }), [disclosure, header.filterButton, header.searchHeld, searchQuery, setSearchQuery]);
    const openFilters = header.openFilters;
    const viewOptions = React.useMemo(() => (
        <CollectionColumnsMenuTrigger testID="reviews:view-menu" iconName="sliders-horizontal" label={t('sessionsList.viewOptions')}>
            <ActionListSection actions={[{ id: 'filter', testID: 'reviews:view-menu:filter', label: t('sessionsList.spacesFilter'),
                icon: <Icon name="funnel-simple" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />, onPress: openFilters }]} />
        </CollectionColumnsMenuTrigger>
    ), [openFilters, theme.colors.text.secondary]);
    const addMenu = add ? <ReviewsAddMenu add={add} /> : undefined;
    const searchScope = searchQuery.trim() ? <ReviewsSearchScope /> : null;
    const conditions = header.conditionRow != null || searchScope !== null || notices != null
        ? <>{header.conditionRow}{searchScope}{notices}</> : null;
    // The space form portals from the title's anchor, so it rides with the title and takes no band.
    const titleControl = <>{header.titleControl}{header.overlays}</>;
    return <CollectionList testID="reviews:column-list" titleControl={titleControl} search={search} viewOptions={viewOptions}
        {...(addMenu ? { headerAction: addMenu } : {})}
        strip={header.strip} conditions={conditions}
        scrollContent={children} />;
}

/**
 * A phone with Reviews opens on the main-screen head: the saved view is its title, with search and the "+" on its row,
 * and spaces underneath. First run keeps the title and the "+", which also imports a saved review. The open
 * search ends in the filter, which the title's menu opens too.
 */
function ReviewsPhoneHead({ view, add }: Readonly<{ view: ReviewsCollectionView; add?: ReviewsAdd }>): React.ReactElement {
    const header = useReviewsSpaceHeader(view, 'reviews-space', 'page');
    const { searchQuery, setSearchQuery } = view;
    const disclosure = useReviewsSearch(view, { disclosureAvailable: !view.isFirstRun });
    const search = React.useMemo(() => ({
        value: searchQuery, onChangeText: setSearchQuery, placeholder: t('reviewWalkthrough.collection.search'),
        testID: 'reviews:search', trailing: header.filterButton, disclosure,
    }), [disclosure, header.filterButton, searchQuery, setSearchQuery]);
    const createTrigger = add ? <ReviewsAddMenu add={add} /> : null;
    if (view.isFirstRun) return <MainScreenHeader testID="reviews:header" title={t('homeSettings.groups.reviews')} createTrigger={createTrigger} />;
    return <>
        <MainScreenHeader testID="reviews:header" title={t('homeSettings.groups.reviews')} titleControl={header.titleControl}
            search={search} createTrigger={createTrigger}
            band={header.strip} conditions={header.conditionRow} status={searchQuery.trim() ? <ReviewsSearchScope /> : null} />
        {header.overlays}
    </>;
}

/** With two ways to add, the "+" opens their menu rather than guessing (Start a review, Import saved review). */
function ReviewsAddMenu({ add }: Readonly<{ add: ReviewsAdd }>): React.ReactElement {
    const importOffered = add.importSaved !== undefined;
    const items = React.useMemo((): readonly DropdownMenuItem[] => [
        { id: 'start', testID: 'reviews:start', title: t('reviewWalkthrough.detail.startReview'),
            subtitle: t('reviewWalkthrough.collection.startReviewPurpose') },
        ...(importOffered ? [{ id: 'import', testID: 'reviews:import', title: t('reviewWalkthrough.collection.importSavedReview'),
            subtitle: t('reviewWalkthrough.collection.importSavedReviewPurpose') }] : []),
    ], [importOffered]);
    return <CollectionAddMenu testID="reviews:add-menu" triggerTestID="reviews:add" label={t('reviewWalkthrough.collection.add')}
        items={items} showCategoryTitles={false} openerRef={add.opener}
        onSelect={id => (id === 'import' && add.importSaved ? add.importSaved : add.start)()} />;
}

/** The search narrows only the Reviews already loaded, and says so. */
function ReviewsSearchScope(): React.ReactElement {
    return <Text testID="reviews:search-scope" style={styles.searchScope}>
        {t('reviewWalkthrough.collection.filteredWithinLoaded')}</Text>;
}

/** A wide page's controls, one line under its title: the saved view, its spaces, then the filter and search. */
function ReviewsControls({ view }: Readonly<{ view: ReviewsCollectionView }>): React.ReactElement {
    const header = useReviewsSpaceHeader(view, 'reviews-space', 'section');
    const disclosure = useReviewsSearch(view);
    return <>
        <View testID="reviews:scope-line" style={styles.controlLine}>
            {header.titleControl}
            <View style={styles.strip}>{header.strip}</View>
            {header.filterButton}
            <CollectionSearchToggle testID="reviews:search:toggle" accessibilityLabel={t('reviewWalkthrough.collection.search')}
                open={disclosure.open} onPress={disclosure.toggle} controlRef={disclosure.toggleRef} />
        </View>
        {disclosure.open ? <View style={styles.searchLine}>
            <CompactSearchField testID="reviews:search" accessibilityLabel={t('reviewWalkthrough.collection.search')}
                placeholder={t('reviewWalkthrough.collection.search')} value={view.searchQuery}
                onChangeText={view.setSearchQuery} autoFocus={disclosure.focusOnOpen}
                onKeyPress={disclosure.onKeyPress} />
            {view.searchQuery.trim() ? <ReviewsSearchScope /> : null}
        </View> : null}
        {header.conditionRow ? <View style={styles.stripLine}>{header.conditionRow}</View> : null}
        {header.overlays}
    </>;
}

type ReviewRowSecondaryAction = NonNullable<CollectionRowActions['secondaryActions']>[number];
const EMPTY_ROW_SECONDARY_ACTIONS: readonly ReviewRowSecondaryAction[] = Object.freeze([]);
const EMPTY_ROW_ACTIONS: CollectionRowActions = Object.freeze({});

/** Memoized space-membership actions shared by every mounted row without waking rows on search or title updates. */
const ReviewRowActionsContext = React.createContext<readonly ReviewRowSecondaryAction[]>(EMPTY_ROW_SECONDARY_ACTIONS);

/**
 * A row's spaces in its "…" (the touch and keyboard way to do what dragging onto a tab does). The shared row overflow
 * shows it on hover and focus and keeps it on touch and in the row's context menu; a row at rest carries no "…".
 */
function useReviewRowActions(item: ReviewRow): CollectionRowActions {
    const secondaryActions = React.useContext(ReviewRowActionsContext);
    const setMembership = useReviewSpaceMembership();
    const onSecondaryAction = React.useCallback((id: string) => {
        const [operation, spaceId] = id.split(/:(.*)/s) as ['add' | 'remove', string];
        void setMembership({ resourceKind: 'artifact', resourceId: item.reviewId, operation, spaceId })
            .then(result => {
                if (result.ok) return;
                const presentation = presentActionExecutionFailure(result);
                alertActionFailure({ reason: presentation.reason, code: result.errorCode,
                    requestId: result.requestId, context: readSafeFailureDetails(result.details) });
            });
    }, [item.reviewId, setMembership]);
    return React.useMemo((): CollectionRowActions => secondaryActions.length === 0 ? EMPTY_ROW_ACTIONS : {
        secondaryActions, onSecondaryAction, secondaryActionAccessibilityLabel: t('reviewWalkthrough.collection.rowOptions'),
    }, [onSecondaryAction, secondaryActions]);
}

const styles = StyleSheet.create((theme) => ({
    // The saved view's menu, its spaces, then the filter and search (the Workflows home's control line), on the
    // sheets' edge so the title, the strip, the search and the rows share one left edge.
    controlLine: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8,
        paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx },
    grow: { flex: 1 },
    noneOpen: { flexGrow: 1, justifyContent: 'center', paddingVertical: theme.space.s24 },
    strip: { flex: 1, minWidth: 0 },
    stripLine: { paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx, paddingTop: theme.space.s8 },
    searchLine: { gap: theme.space.s4, paddingTop: theme.space.s8, paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx },
    searchScope: { ...Typography.variant('meta'), color: theme.colors.text.tertiary },
}));
