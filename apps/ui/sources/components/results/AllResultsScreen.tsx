import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';
import { Collection, useHappierCollection, type CollectionAnatomy, type CollectionRowActions } from '@happier-dev/plugin-ui';
import { DetailsPaneOpenAsPageButton, useListMultiSelectionStoreSnapshot, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { HAPPIER_COLLECTION_LIST_METRICS, HAPPIER_PAGE_METRICS, joinHappierFacts, type HappierCollectionWindow } from '@happier-dev/plugin-ui/presentation';
import type { ReviewRoundEvidenceAddressV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';

import { DetailsPaneHost } from '@/components/appShell/panes/details/DetailsPaneHost';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { useIsFocused, useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { ArtifactProvenanceLabel, ConversationProvenanceLine, readArtifactProvenanceFallback } from '@/components/artifacts/ArtifactProvenance';
import { ArtifactVersionChoice } from '@/components/artifacts/ArtifactVersionChoice';
import { ArtifactView } from '@/components/artifacts/ArtifactView';
import { opensInArtifactView, readArtifactProvenance, resolveArtifactOpenRoute } from '@/components/artifacts/artifactBrowserModel';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { readArtifactOperationCapabilities, useArtifactOperations } from '@/components/artifacts/useArtifactOperations';
import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { useAddressedWorkspaceRefResolutionById } from '@/components/projects/detail/useWorkspaceRefById';
import { ProjectOpenResolutionPage } from '@/components/projects/ProjectOpenResolution';
import { resolveWorkspaceRefDisplayName } from '@/components/projects/resolveWorkspaceRefDisplayName';
import { keptPageHref } from '@/components/sessions/board/kept/KeptPagesGroup';
import { useKeptPages, type KeptPage } from '@/components/sessions/board/kept/useKeptPages';
import { useWorkRelativeTime } from '@/components/sessions/agents/presentation/agentActivityClock';
import { SESSION_BOARD_DESTINATION } from '@/components/sessions/board/sessionBoardDestination';
import { useConversationName } from '@/components/sessions/presentation/useConversationName';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { PhonePageBackLine, usePhonePushedPageBack } from '@/components/ui/layout/usePageBackControl';
import { SkeletonRows } from '@/components/ui/lists/SkeletonRows';
import { VirtualizedList } from '@/components/ui/lists/virtualized';
import { CollectionRowMenu } from '@/components/ui/lists/collection/CollectionRowMenu';
import { CollectionRowSelectionScope } from '@/components/ui/lists/collection/CollectionRowSelectionScope';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { useCollectionRowSelection } from '@/components/ui/lists/collection/useCollectionRowSelection';
import { SELECTION_ACTION_BAR_RESERVE_PX } from '@/components/ui/selection/SelectionActionBarPinnedFrame';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Text } from '@/components/ui/text/Text';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createProjectSessionListMatcher } from '@/sync/domains/session/listing/projectSessionList';
import { useAccountSettingsScope, useProjectSessions, useSessionListRowsByServerId, useWorkspaceRefs } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { RESULT_PICTURE_SIZE, ResultPicture } from './ResultPicture';
import { openReturnedResult, ResultRow, ResultSheet } from './ReturnedResults';
import { describeResultAcceptance, describeResultReview } from './resultAcceptance';
import { ResultSelection, type ResultAcceptOutcome } from './ResultSelection';
import { NO_RETURNED_TASKS, readAcceptTargets, readTaskAcceptance, useReturnedTasks, type ReturnedTasks } from './returnedTasks';
import { describeReturnedItemSource, presentReturnedResult, readReturnedArtifactReference, readReturnedItem } from './returnedResult';
import { useReturnedRunsRead } from './returnedRunName';
import { useListedReviews, type DocumentReviewOutcome, type ListedReview, type ListedReviews } from './useListedReviews';
import { useReturnedItemOpener } from './useReturnedItemOpener';
import { useReturnedResults, type ReturnedResultRow, type ReturnedResultsScope } from './useReturnedResults';

const LIST_MIN_WIDTH_PX = 320;
/** Below this the page is too narrow to keep the table beside an open result. */
const PAGE_MIN_WIDTH_PX = 560;

const readParam = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)?.trim() || null;

/** `/projects/results`: everything agents gave back to one project, or to one conversation. */
export function AllResultsScreen(): React.ReactElement {
    const params = useLocalSearchParams<Record<string, string | string[]>>();
    const serverId = readParam(params.serverId);
    const sessionId = readParam(params.sessionId);
    const workspaceRefId = sessionId ? null : readParam(params.workspaceRefId);
    const active = useAccountSettingsScope();
    // The results inventory belongs to the Home in use. Even a Project address needs a Home switch first.
    const elsewhere = (sessionId !== null || workspaceRefId !== null) && active != null && serverId !== null
        && !areServerProfileIdentifiersEquivalent(active.serverId, serverId);
    const project = useAddressedWorkspaceRefResolutionById(elsewhere ? null : workspaceRefId, serverId);
    const ref = project.kind === 'resolved' ? project.ref : null;
    const projectKey = ref ? projectWorkspaceRefV1(ref).projectKey : null;
    const scope = React.useMemo((): ReturnedResultsScope | null => {
        if (sessionId && serverId) return { kind: 'session', serverId, sessionId };
        return ref && projectKey ? { kind: 'project', serverId: ref.serverId, projectKey } : null;
    }, [projectKey, ref, serverId, sessionId]);
    const purpose = sessionId ? t('sessionWork.allResults.inSession')
        : ref ? t('sessionWork.allResults.inProject', { project: resolveWorkspaceRefDisplayName(ref) }) : null;
    if (elsewhere) return <AllResults rows={[]} purpose={purpose} state="otherHome" onRetry={() => {}} />;
    if (scope?.kind === 'session') return <SessionResults scope={scope} purpose={purpose} />;
    if (scope && ref) return <ProjectResults scope={scope} workspaceRef={ref} purpose={purpose} />;
    return <ProjectOpenResolutionPage resolution={workspaceRefId ? project : undefined} />;
}

function SessionResults({ scope, purpose }: Readonly<{ scope: Extract<ReturnedResultsScope, { kind: 'session' }>; purpose: string | null }>) {
    const belongs = React.useCallback((sessionId: string) => sessionId === scope.sessionId, [scope.sessionId]);
    const sessionIds = React.useMemo(() => [scope.sessionId], [scope.sessionId]);
    return <ScopedResults scope={scope} sessionIds={sessionIds} belongs={belongs} purpose={purpose} />;
}

/** The live pages and the Reviews of a Project are those of its conversations, which are read on like the list itself. */
function ProjectResults({ scope, workspaceRef, purpose }: Readonly<{ scope: ReturnedResultsScope; workspaceRef: WorkspaceRefV1; purpose: string | null }>) {
    const { serverId } = scope;
    const viewer = useAccountSettingsScope();
    const workspaceRefs = useWorkspaceRefs();
    const homes = React.useMemo(() => [serverId], [serverId]);
    const project = React.useMemo(() => projectWorkspaceRefV1(workspaceRef), [workspaceRef]);
    const { presentation, loadMore, query } = useProjectSessions(useIsFocused() ? project : null);
    const [reading, setReading] = React.useState(false);
    const conversations = React.useMemo((): ReadConversations => ({
        loading: presentation.kind === 'initial_loading',
        failed: presentation.kind === 'error',
        more: loadMore ? { after: 0, busy: reading, load: () => { setReading(true); void loadMore().finally(() => setReading(false)); } } : null,
        retry: () => { void query.retry(); },
    }), [loadMore, presentation.kind, query.retry, reading]);
    const matches = React.useMemo(() => createProjectSessionListMatcher({
        project, viewer, workspaceRefs, includeNonUserFacing: true,
    }), [project, viewer, workspaceRefs]);
    const sessionIds = useSessionListRowsByServerId(homes, useShallow((rowsByHome: ReturnType<typeof useSessionListRowsByServerId>) =>
        Object.entries(rowsByHome).flatMap(([home, rows]) => Object.values(rows).filter(row => matches(row, home) === 'match').map(row => row.id))));
    const belongs = React.useMemo(() => {
        const ids = new Set(sessionIds);
        return (sessionId: string) => ids.has(sessionId);
    }, [sessionIds]);
    return <ScopedResults scope={scope} sessionIds={sessionIds} conversations={conversations} belongs={belongs} purpose={purpose} />;
}

/** How far a Project's conversations are read; the rest comes once their Reviews are all here. */
type ReadConversations = Pick<ListedReviews, 'loading' | 'failed' | 'more' | 'retry'>;

function ScopedResults({ scope, sessionIds, conversations, belongs, purpose }: Readonly<{ scope: ReturnedResultsScope; sessionIds: readonly string[]; conversations?: ReadConversations; belongs: (sessionId: string) => boolean; purpose: string | null }>) {
    const focused = useIsFocused();
    const { rows, loaded, failed, retry } = useReturnedResults(scope, { enabled: focused, reuseCurrent: true, snapshots: true, items: true });
    const kept = useKeptPages({ serverId: scope.serverId, belongs, enabled: focused });
    // One that is gone or can't be opened now stays in "You keep here", where it can be taken out.
    const pages = React.useMemo(() => kept.entries.flatMap((page): LivePageRow[] => page.availability === 'available' && page.title !== null
        ? [{ key: `page:${page.id}`, livePage: page, title: page.title }] : []), [kept.entries]);
    const pagesReading = kept.loading || kept.entries.some(page => page.availability === 'loading');
    const reviews = useListedReviews({ serverId: scope.serverId, sessionIds, results: rows, enabled: focused });
    const tasks = useReturnedTasks({ serverId: scope.serverId, rows, enabled: focused });
    const retryReviews = reviews.retry;
    const retryConversations = conversations?.retry;
    const retryAll = React.useCallback(() => { retry(); retryReviews(); retryConversations?.(); }, [retry, retryReviews, retryConversations]);
    const more = reviews.more ?? (reviews.loading ? null : conversations?.more ?? null);
    const listed = React.useMemo(() => ({ rounds: reviews.rounds, outcomes: reviews.outcomes, more }), [more, reviews.outcomes, reviews.rounds]);
    const reads = pagesReading || reviews.loading || conversations?.loading === true || more !== null;
    const nothingYet = rows.length + pages.length + reviews.rounds.length === 0;
    const anyFailed = failed || reviews.failed || conversations?.failed === true;
    // A failed read waits for the person.
    const readsOn = focused && loaded && nothingYet && !anyFailed && more !== null && !more.busy;
    React.useEffect(() => { if (readsOn) more?.load(); }, [more, readsOn]);
    return <AllResults rows={rows} pages={pages} reviews={listed} tasks={tasks} purpose={purpose} onRetry={retryAll}
        state={anyFailed ? 'failed' : loaded && !(reads && nothingYet) ? 'ready' : 'reading'} />;
}

/** A page that changes by itself. It has no versions, and opens at its own place. */
type LivePageRow = Readonly<{ key: string; title: string; livePage: KeptPage }>;
type ListedRow = ReturnedResultRow | LivePageRow | ListedReview;
const NO_PAGES: readonly LivePageRow[] = Object.freeze([]);
const NO_REVIEWS: Pick<ListedReviews, 'rounds' | 'outcomes' | 'more'> = Object.freeze({ rounds: [], outcomes: new Map(), more: null });

type AllResultsState = 'reading' | 'ready' | 'failed' | 'otherHome';

/** The table itself, over the rows it is given (the screen reads them; `/dev/all-results` binds fixtures). */
export function AllResults(props: Readonly<{
    rows: readonly ReturnedResultRow[];
    pages?: readonly LivePageRow[];
    reviews?: Pick<ListedReviews, 'rounds' | 'outcomes' | 'more'>;
    /** The Tasks these results came back for: which of them can be accepted, and who accepted one with its Task. */
    tasks?: ReturnedTasks;
    purpose: string | null;
    state: AllResultsState;
    onRetry: () => void;
}>): React.ReactElement {
    const { rows, pages = NO_PAGES, reviews = NO_REVIEWS, tasks = NO_RETURNED_TASKS, state } = props;
    const { rounds, outcomes, more } = reviews;
    const focused = useIsFocused();
    const held = rows.length + pages.length + rounds.length;
    const router = useRouter();
    const phone = useDeviceType() === 'phone';
    const inheritedBack = useNavigationBackControl();
    const phoneBack = usePhonePushedPageBack('results:back');
    const besidePage = useDetailsPaneAvailable();
    const [query, setQuery] = React.useState('');
    const [openedAt, setOpenedAt] = React.useState<Readonly<{ key: string; bodyVersion: number; reviewAddress?: ReviewRoundEvidenceAddressV1 }> | null>(null);
    const listed = React.useMemo(() => {
        const search = query.trim().toLocaleLowerCase();
        // What is older than the Reviews read so far waits for the next of them, so no row comes in above one that is on screen.
        return [...rows, ...pages, ...rounds].filter(row => search ? present(row).title.toLocaleLowerCase().includes(search) : !more || changedAt(row) >= more.after)
            .sort((left, right) => changedAt(right) - changedAt(left));
    }, [more, pages, query, rounds, rows]);
    const window = React.useMemo((): HappierCollectionWindow | undefined => more ? { kind: 'partial',
        continuations: [{ key: 'reviews', label: t('common.more'), load: more.load, busy: more.busy, whenVisible: true }] } : undefined, [more]);
    const namedResults = React.useMemo(() => listed.filter((row): row is ReturnedResultRow =>
        isResult(row) && readArtifactProvenance(row.artifact) !== null), [listed]);
    useReturnedRunsRead(namedResults, focused);
    const rowByKey = React.useMemo(() => new Map(rows.map(row => [row.key, row])), [rows]);
    const items = React.useMemo(() => rows.flatMap(row => itemOf(row) ?? []), [rows]);
    const openerOf = useReturnedItemOpener(rows[0]?.serverId, items);
    const [refused, setRefused] = React.useState<Readonly<{ key: string; reason: string }> | null>(null);
    const itemFacts = React.useMemo((): ItemFacts => ({
        sourceOf: row => {
            const item = itemOf(row);
            return item && describeReturnedItemSource(item, openerOf(item).sourceName);
        },
        refusalOf: row => refused?.key === row.key ? refused.reason : null,
    }), [openerOf, refused]);
    const { removeArtifact, deletingArtifactIds } = useArtifactOperations(null, NOTHING_TO_LEAVE);
    const deleteItem = useEventCallback((row: ReturnedResultRow) => fireAndForget(removeArtifact(row.artifact), { tag: 'AllResults.deleteItem' }));
    const itemActions = React.useCallback((row: ListedRow): CollectionRowActions => canDeleteItem(row) ? {
        busy: deletingArtifactIds.has(row.key),
        secondaryActions: [{ id: 'delete', label: t('artifacts.delete'), destructive: true, disabled: deletingArtifactIds.has(row.key) }],
        onSecondaryAction: () => deleteItem(row),
    } : NO_ROW_ACTIONS, [deleteItem, deletingArtifactIds]);
    const open = React.useCallback((key: string | null) => {
        const page = pages.find(row => row.key === key);
        if (page) { router.pushRetainingCurrent(keptPageHref(page.livePage) as never); return; }
        const review = rounds.find(row => row.key === key);
        if (review) { router.pushRetainingCurrent(review.route as never); return; }
        const row = key === null ? undefined : rowByKey.get(key);
        if (!row) { setOpenedAt(null); return; }
        const item = itemOf(row);
        if (item) {
            setRefused(null);
            fireAndForget(openReturnedResult(openerOf(item).onOpen).then(reason => { if (reason) setRefused({ key: row.key, reason }); }), { tag: 'AllResults.openItem' });
            return;
        }
        // The page stays behind whatever opens over it, so Back finds the search, the open result and the scroll.
        if (!opensInArtifactView(row.artifact)) router.pushRetainingCurrent(resolveArtifactOpenRoute(row.artifact, row.serverId) as never);
        else {
            const address = { bodyVersion: row.returnedVersion, reviewAddress: outcomes.get(row.key)?.reviewAddress };
            if (besidePage) setOpenedAt({ key: row.key, ...address });
            else router.pushRetainingCurrent(artifactViewRoute(row.key, { serverId: row.serverId, ...address }) as never);
        }
    }, [besidePage, openerOf, outcomes, pages, rounds, router, rowByKey]);
    const close = React.useCallback(() => setOpenedAt(null), []);
    const titleOf = (key: string) => { const row = rowByKey.get(key); return row ? present(row).title : ''; };
    const opened = openedAt === null ? null : rowByKey.get(openedAt.key) ?? null;
    // The version that came back, until another one is chosen in the head.
    const shownVersion = openedAt?.bodyVersion ?? opened?.returnedVersion ?? 1;
    const showVersion = (bodyVersion: number) => { if (opened) setOpenedAt({ key: opened.key, bodyVersion }); };
    const model = useHappierCollection<ListedRow>({ items: listed, keyOf, window, openKey: opened?.key ?? null, onOpenChange: open, selection: 'multiple' });
    const store = model.selectionStore!;
    const targets = React.useMemo(() => readAcceptTargets(listed.filter((row): row is ReturnedResultRow => isResult(row) && itemOf(row) === null), tasks), [listed, tasks]);
    const selection = React.useMemo(() => ({ multiple: { store, isItemSelectable: (row: ListedRow) => targets.has(row.key) } }), [store, targets]);
    const [accepted, setAccepted] = React.useState<ResultAcceptOutcome | null>(null);
    const standingOf = useStandingWords(tasks);
    const anatomy = useAllResultsAnatomy(rows, pages, reviews, itemFacts, standingOf);
    const end = <PageEnd store={store} tray={accepted !== null} />;
    const search = React.useMemo(() => held === 0 ? null
        : { value: query, onChangeText: setQuery, placeholder: t('sessionWork.allResults.search'), testID: 'results:search' }, [held, query]);
    // What a drawn card reads beside its own row.
    const cards = React.useMemo(() => ({ outcomes, itemFacts, standingOf, targets }), [itemFacts, outcomes, standingOf, targets]);

    // Above the table, so the title, the search and the column heads stay while the rows scroll.
    const head = <View style={styles.head}>
        <MainScreenHeader testID="results:header" title={t('sessionWork.allResults.title')} alwaysShowTitle
            description={props.purpose ?? undefined} search={search} />
        {state === 'failed' && held > 0 ? <SurfaceFreshnessLine testID="results:stale" tone="warning"
            reason={t('sessionWork.allResults.stale')} action={{ label: t('common.retry'), onPress: props.onRetry }} /> : null}
        {state === 'reading' && held > 0 ? <SurfaceFreshnessLine testID="results:pending" busy reason={t('artifacts.browser.loadingBody')} /> : null}
    </View>;
    const empty = state === 'otherHome' ? <EmptyState testID="results:otherHome" layout="page" iconName="stack"
            title={t('sessionWork.allResults.otherHomeTitle')} subtitle={t('sessionWork.allResults.otherHomeBody')} />
        : state === 'failed' && held === 0 ? <EmptyState testID="results:failed" layout="page" iconName="warning-circle"
            title={t('sessionWork.allResults.failedTitle')} subtitle={t('sessionWork.allResults.failedBody')}
            primaryAction={{ label: t('common.retry'), onPress: props.onRetry }} />
        : query.trim() ? <EmptyState testID="results:noMatch" layout="line" title={t('sessionWork.allResults.noMatch', { query: query.trim() })} />
        : <EmptyState testID="results:empty" layout="page" iconName="stack"
            title={t('sessionWork.allResults.emptyTitle')} subtitle={t('sessionWork.allResults.emptyBody')} />;

    return <NavigationBackChromeProvider control={phone ? null : inheritedBack}>
        <View style={styles.screen}>
            {phone && !opened ? <PhonePageBackLine control={phoneBack} page /> : null}
            <DetailsPaneHost testID="results:detail"
                mainColumn={{
                    hideLabel: t('panes.mainColumn.hidePage', { title: t('sessionWork.allResults.title') }),
                    showLabel: t('panes.mainColumn.showPage', { title: t('sessionWork.allResults.title') }),
                    identity: { name: t('sessionWork.allResults.title') },
                }}
                // The bar acts on the listed results, so it floats over their column, not across an open one beside it.
                main={<View style={styles.screen}><PageFrame column="wide" content="column" style={styles.column}>
                    {head}
                    <View style={[styles.rows, phone && styles.phoneRows]}>
                        {phone ? listed.length > 0
                            ? <CardSelection store={store} rows={listed} targets={targets}>
                                <VirtualizedList testID="results:list" keyboardShouldPersistTaps="handled" data={listed} extraData={cards} keyExtractor={keyOf}
                                    onEndReachedThreshold={0.35} onEndReached={more && !more.busy ? more.load : undefined} ListFooterComponent={end}
                                    renderItem={({ item }) => <ResultCard row={item} standing={standingOf(item, outcomes.get(item.key))} store={store} selectable={targets.has(item.key)}
                                        itemFacts={itemFacts} onOpen={open} onDelete={canDeleteItem(item) ? () => deleteItem(item) : undefined} />} />
                            </CardSelection>
                            : state === 'reading' && held === 0 ? <SkeletonRows testID="results:loading" rows={4} rowHeight={RESULT_PICTURE_SIZE.regular.height + 24} accessibilityLabel={t('common.loading')} /> : empty
                        : <CoreCollectionScope>
                            <Collection<ListedRow> testID="results:collection" model={model} anatomy={anatomy} useRowActions={itemActions}
                                accessibilityLabel={t('sessionWork.allResults.title')} presentation="table" detail="none" selection={selection}
                                minListWidth={LIST_MIN_WIDTH_PX} minDetailWidth={LIST_MIN_WIDTH_PX} preferredListRatio={1}
                                loading={state === 'reading' && held === 0} empty={empty}
                                afterRows={listed.length > 0 ? end : undefined} />
                        </CoreCollectionScope>}
                    </View>
                </PageFrame>
                    <ResultSelection store={store} serverId={rows[0]?.serverId ?? null} targets={targets} titleOf={titleOf} tasks={tasks} accepted={accepted} onAccepted={setAccepted} />
                </View>}
                mainMinWidthPx={PAGE_MIN_WIDTH_PX}
                onCloseDetails={close}
                details={opened ? {
                    header: {
                        title: present(opened).title,
                        actions: <CorePluginUiPresentationScope>
                            <ArtifactVersionChoice artifactId={opened.key} bodyVersion={shownVersion} latestVersion={opened.latestVersion} onChoose={showVersion} />
                            <DetailsPaneOpenAsPageButton testID="results:detail:openAsPage"
                            accessibilityLabel={t('artifacts.browser.openAsPage')}
                            onPress={() => router.pushRetainingCurrent(artifactViewRoute(opened.key, { serverId: opened.serverId, bodyVersion: shownVersion, reviewAddress: openedAt?.reviewAddress }) as never)} />
                        </CorePluginUiPresentationScope>,
                    },
                    content: <ArtifactView key={opened.key} artifactId={opened.key} artifact={opened.artifact}
                        bodyVersion={shownVersion} reviewAddress={openedAt?.reviewAddress} onChooseVersion={showVersion} presentation="pane" onDeleted={close} />,
                } : null} />
        </View>
    </NavigationBackChromeProvider>;
}

const keyOf = (row: ListedRow) => row.key;

const isPage = (row: ListedRow): row is LivePageRow => 'livePage' in row;

const isReview = (row: ListedRow): row is ListedReview => 'reference' in row;

const isResult = (row: ListedRow): row is ReturnedResultRow => 'artifact' in row;

/** An item that stays in another source: an address and a name, without versions, a Review or a picture. */
const itemOf = (row: ListedRow) => isResult(row) ? readReturnedItem(row.artifact) : null;

/** Nothing opens beside the table for it, so its row is where the entry can be taken out. */
const canDeleteItem = (row: ListedRow): row is ReturnedResultRow => itemOf(row) !== null && isResult(row) && readArtifactOperationCapabilities(row.artifact).canManage;

const NO_ROW_ACTIONS: CollectionRowActions = Object.freeze({});
const NOTHING_TO_LEAVE = () => {};

/** Where an item is, and why it didn't open when it was pressed last. Both null for any other row. */
type ItemFacts = Readonly<{ sourceOf: (row: ListedRow) => string | null; refusalOf: (row: ListedRow) => string | null }>;

const rowTestID = (row: ListedRow) => isPage(row) ? `results:page:${row.livePage.itemId}` : `results:row:${row.key}`;

const changedAt = (row: ListedRow) => isPage(row) ? row.livePage.changedAt ?? 0 : isReview(row) ? row.at : row.artifact.updatedAt;

const entryOf = (row: ReturnedResultRow) => ({ serverId: row.serverId, artifactId: row.key, bodyVersion: row.returnedVersion });

/** The same words and mark the small What came back gives it. */
const present = (row: ListedRow) => {
    if (isPage(row)) return { icon: SESSION_BOARD_DESTINATION.icon, title: row.title, fact: null, open: t('sessionWork.cameBack.open.page') };
    if (isReview(row)) {
        const said = presentReturnedResult(row.reference);
        return { ...said, fact: row.kind === said.title ? null : row.kind };
    }
    const { artifact, returned } = row;
    const said = presentReturnedResult(readReturnedArtifactReference(artifact));
    return isSnapshot(returned) ? { ...said, fact: t('sessionWork.allResults.snapshot') } : said;
};

/** The picture of a live page is the page as it is now. A Review has none: its mark stands there. */
const pictureOf = (row: ListedRow) => isPage(row) ? { livePage: row.livePage.page } : isReview(row) || itemOf(row) ? {} : { entry: entryOf(row) };

/** The picture says what kind of thing it is; a snapshot looks like the page it was taken of, and a Review has no picture. */
const saysKind = (row: ListedRow) => isReview(row) || isSnapshotRow(row);

const isSnapshotRow = (row: ListedRow) => isResult(row) && isSnapshot(row.returned);

const isSnapshot = (returned: ReturnedResultRow['returned']) => returned.by.kind === 'account';

const versionWords = (row: ListedRow) => isPage(row) ? t('sessionWork.allResults.alwaysNewest')
    : isReview(row) ? row.round : itemOf(row) ? t('sessionInstructions.currentVersion') : t('artifacts.browser.history.version', { n: row.returnedVersion });

/** Said beside the returned version once somebody has saved a newer one; the opened result offers it. */
const latestWords = (row: ListedRow) => isResult(row) && !itemOf(row) && row.latestVersion !== undefined && row.latestVersion > row.returnedVersion
    ? t('sessionWork.allResults.latest', { n: row.latestVersion }) : null;

type StandingWords = (row: ListedRow, review: DocumentReviewOutcome | undefined) => readonly string[];

/** Whether somebody accepted it, then how its Review came out. A live page has no version anybody could accept. */
function useStandingWords(tasks: ReturnedTasks): StandingWords {
    const accountId = useAccountSettingsScope()?.accountId ?? null;
    return React.useCallback((row, review) => {
        if (!isResult(row)) return isReview(row) && row.outcome ? [row.outcome] : [];
        if (itemOf(row)) return [];
        const by = readTaskAcceptance(row, tasks);
        return [describeResultAcceptance(row, by && { by, accountId }), ...[review, review?.stillRunning].map(one => one ? describeResultReview(row, one) : null)].filter(words => words !== null);
    }, [accountId, tasks]);
}

/** When it last changed. It follows the clock by itself, so the table isn't drawn again for it. */
function ChangedAge({ at }: Readonly<{ at: number }>) {
    return <Text variant="body" style={styles.fact}>{useWorkRelativeTime(at)}</Text>;
}

function MadeBy({ row }: Readonly<{ row: ListedRow }>) {
    return isPage(row) ? <ConversationProvenanceLine serverId={row.livePage.serverId} sessionId={row.livePage.sessionId} testID={`${rowTestID(row)}:by`} />
        : isReview(row) ? null : <ResultMadeBy row={row} />;
}

/** The conversation whose work was reviewed. It did not make the Review, so it never stands under "Made by". */
function ReviewKind({ row }: Readonly<{ row: ListedReview }>) {
    const conversation = useConversationName(row.serverId, row.sessionId);
    return <Text testID={`${rowTestID(row)}:kind`} variant="meta" numberOfLines={1} style={styles.standing}>{joinHappierFacts(present(row).fact, conversation)}</Text>;
}

function ReviewedConversation({ row }: Readonly<{ row: ListedReview }>) {
    return row.sessionId === null ? null : <ConversationProvenanceLine serverId={row.serverId} sessionId={row.sessionId} testID={`${rowTestID(row)}:conversation`} />;
}

function ResultMadeBy({ row }: Readonly<{ row: ReturnedResultRow }>) {
    const provenance = readArtifactProvenance(row.artifact);
    const fallback = readArtifactProvenanceFallback(row.artifact);
    return !hasOrigin(row) ? null
        : <ArtifactProvenanceLabel provenance={provenance} fallback={fallback ?? ''} returned={row.returned} access={row.artifact.access} serverId={row.serverId} presentation="line" testID={`${rowTestID(row)}:by`} />;
}

const hasOrigin = (row: ReturnedResultRow) => isSnapshot(row.returned) || readArtifactProvenance(row.artifact) !== null || readArtifactProvenanceFallback(row.artifact) !== null;

/** A phone has no table: each result is the same card an Overview shows, with its version, its age and who made it. */
function ResultCard({ row, standing, store, selectable, itemFacts, onOpen, onDelete }: Readonly<{ row: ListedRow; standing: readonly string[]; store: ListMultiSelectionStore; selectable: boolean; itemFacts: ItemFacts; onOpen: (key: string) => void; onDelete?: () => void }>) {
    const said = present(row);
    const age = useWorkRelativeTime(changedAt(row));
    const selection = useCollectionRowSelection(store, row.key);
    const card = <ResultRow testID={rowTestID(row)} icon={said.icon} {...pictureOf(row)} title={said.title}
            fact={itemFacts.refusalOf(row) ?? joinHappierFacts(itemFacts.sourceOf(row), saysKind(row) ? said.fact : null, isSnapshotRow(row) ? null : versionWords(row), latestWords(row), changedAt(row) > 0 ? age : null)}
            below={<><Standing row={row} words={standing} />{isReview(row) ? <ReviewedConversation row={row} /> : <MadeBy row={row} />}</>}
            chosen={selection.isSelectionMode && selectable ? selection.isSelected : undefined}
            press={{ controlRef: selection.pressableRef, onLongPress: selectable ? selection.onLongPress : undefined, onKeyDown: selection.onPressableKeyDown, onFocusChange: focused => { if (focused) selection.onFocus(); } }}
            open={{ label: [...standing, said.open ?? said.title].join('. '), onPress: event => { if (!selection.selectOnPress(event)) onOpen(row.key); } }} />;
    return <View style={styles.card}><ResultSheet>{onDelete ? <View style={styles.cardWithMenu}>
        <View style={styles.cardRow}>{card}</View>
        <View style={styles.cardMenu}><ItemMenu testID={`${rowTestID(row)}:menu`} onDelete={onDelete} /></View>
    </View> : card}</ResultSheet></View>;
}

function ItemMenu({ testID, onDelete }: Readonly<{ testID: string; onDelete: () => void }>) {
    return <CollectionRowMenu testID={testID} renderMenu={({ anchorRef, onClose }) =>
        <DropdownMenu open trigger={null} popoverAnchorRef={anchorRef} popoverAnchorAlign="end"
            variant="slim" matchTriggerWidth={false} showCategoryTitles={false} popoverPortalWebTarget="body"
            onOpenChange={open => { if (!open) onClose(); }}
            items={[{ id: 'delete', title: t('artifacts.delete'), destructive: true, testID: `${testID}.delete` }]}
            onSelect={() => { onClose(); onDelete(); }} />} />;
}

/** The cards share the table's selection; without a table this list says which of them are here. */
function CardSelection({ store, rows, targets, children }: React.PropsWithChildren<Readonly<{ store: ListMultiSelectionStore; rows: readonly ListedRow[]; targets: ReadonlyMap<string, unknown> }>>) {
    React.useLayoutEffect(() => { store.setVisibleRows({ visibleOrderedKeys: rows.map(keyOf), eligibleKeys: new Set(targets.keys()) }); }, [rows, store, targets]);
    return <CollectionRowSelectionScope store={store}>{children}</CollectionRowSelectionScope>;
}

/** One line each: whether it was accepted, and how its Reviews stand. */
function Standing({ row, words }: Readonly<{ row: ListedRow; words: readonly string[] }>) {
    return words.length === 0 ? null : <View testID={`${rowTestID(row)}:standing`} style={styles.standings}>
        {words.map(line => <Text key={line} variant="body" numberOfLines={2} style={styles.standing}>{line}</Text>)}
    </View>;
}

function useAllResultsAnatomy(rows: readonly ReturnedResultRow[], pages: readonly LivePageRow[], { rounds, outcomes }: Pick<ListedReviews, 'rounds' | 'outcomes'>, { sourceOf, refusalOf }: ItemFacts, standingWords: StandingWords): CollectionAnatomy<ListedRow> {
    // A column nobody has a fact for isn't drawn.
    const origins = pages.length > 0 || rows.some(hasOrigin);
    const standings = outcomes.size > 0 || [...rows, ...rounds].some(row => standingWords(row, undefined).length > 0);
    const versions = rows.length + pages.length > 0 || rounds.some(row => row.round !== null);
    return React.useMemo((): CollectionAnatomy<ListedRow> => ({
        glyph: row => <ResultPicture icon={present(row).icon} {...pictureOf(row)} size="regular" />,
        glyphPicture: PICTURE,
        title: row => present(row).title,
        titleSuffix: (row: ListedRow) => isReview(row) ? <ReviewKind row={row} />
            : itemOf(row) ? <Text testID={`${rowTestID(row)}:source`} variant="meta" numberOfLines={2} style={styles.standing}>{refusalOf(row) ?? sourceOf(row)}</Text>
            : saysKind(row) ? present(row).fact : null,
        ...(origins ? { where: (row: ListedRow) => <MadeBy row={row} /> } : {}),
        // All five columns fit a page of ordinary width; the room beyond their narrowest goes to them and the title.
        fields: [...(versions ? [{ key: 'version', title: t('sessionWork.allResults.version'), minWidth: 128, maxWidth: 160, priority: 8, leading: true,
            render: (row: ListedRow) => <Text variant="body" style={styles.fact}>{[versionWords(row), latestWords(row)].filter(Boolean).join(' · ')}</Text> }] : []),
        ...(standings ? [{ key: 'standing', title: t('sessionWork.allResults.whereItStands'), minWidth: 160, maxWidth: outcomes.size > 0 ? 280 : 220, priority: 7, leading: true,
            render: (row: ListedRow) => <Standing row={row} words={standingWords(row, outcomes.get(row.key))} /> }] : []),
        // A field, not the narrow age slot: its heading needs the room.
        { key: 'changed', title: t('sessionWork.allResults.changed'), minWidth: 72, maxWidth: 120, priority: 9, align: 'end', age: true,
            render: (row: ListedRow) => changedAt(row) > 0 ? <ChangedAge at={changedAt(row)} /> : null }],
        accessibilityLabel: row => [present(row).title, refusalOf(row) ?? sourceOf(row) ?? present(row).fact, versionWords(row), latestWords(row), ...standingWords(row, outcomes.get(row.key))].filter(Boolean).join(', '),
        testID: rowTestID,
        columnTitles: { title: t('sessionWork.allResults.result'), where: t('sessionWork.allResults.madeBy') },
    }), [origins, outcomes, refusalOf, sourceOf, standings, standingWords, versions]);
}

const PICTURE = { widthPx: RESULT_PICTURE_SIZE.regular.width, heightPx: RESULT_PICTURE_SIZE.regular.height } as const;

/** The last row stays clear of the bar, and of what came of it. */
function PageEnd({ store, tray }: Readonly<{ store: ListMultiSelectionStore; tray: boolean }>) {
    const covered = useListMultiSelectionStoreSnapshot(store).count > 0 || tray;
    return <View style={{ height: covered ? SELECTION_ACTION_BAR_RESERVE_PX : HAPPIER_PAGE_METRICS.pagePaddingBottomPx }} />;
}

const styles = StyleSheet.create(theme => ({
    screen: { flex: 1 },
    column: { flex: 1, minHeight: 0 },
    head: { gap: theme.space.s12, paddingBottom: HAPPIER_PAGE_METRICS.collectionHeaderGapPx },
    // The rows' own inset brings their text to the title's edge.
    rows: { flex: 1, minHeight: 0, paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.rowInset },
    phoneRows: { paddingHorizontal: theme.space.s16 },
    card: { paddingBottom: theme.space.s8 },
    cardWithMenu: { flexDirection: 'row', alignItems: 'center' },
    cardRow: { flex: 1, minWidth: 0 },
    cardMenu: { paddingRight: theme.space.s12 },
    fact: { color: theme.colors.text.secondary, flexShrink: 0 },
    // A table cell lays its content out at its own width; the words wrap within the column instead of being cut.
    standings: { maxWidth: '100%' },
    standing: { color: theme.colors.text.secondary },
}));
