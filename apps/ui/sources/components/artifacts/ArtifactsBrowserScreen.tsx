import * as React from 'react';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Collection, useHappierCollection, type CollectionAnatomy, type CollectionRowActions } from '@happier-dev/plugin-ui';
import { DetailsPaneOpenAsPageButton } from '@happier-dev/plugin-ui/components';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import type { StorageInventoryV1} from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { PromptFoldersV1 } from '@happier-dev/protocol/prompts/library/promptFoldersV1';

import { DetailsPaneHost } from '@/components/appShell/panes/details/DetailsPaneHost';
import { useDetailsPaneAvailable } from '@/components/appShell/panes/details/detailsPaneAvailability';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { TactilePressable } from '@/components/ui/interactions/TactilePressable';
import { StorageSizeCell } from '@/components/storage/StorageSizeBar';
import { useStorageReadCommand } from '@/components/storage/StorageReadRetryLine';
import { projectArtifactLimit, type StorageQuotaState } from '@/components/storage/storageQuotaState';
import { usageSignatureAccent } from '@/components/settings/usage/usageAccent';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { SelectionListFilterChip } from '@/components/ui/selectionList';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import type { PageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import { MainScreenHeader, type MainScreenSearch } from '@/components/navigation/shell/MainScreenHeader';
import { NavigationBackChromeProvider, useNavigationBackControl } from '@/components/ui/layout/NavigationBackChrome';
import { PhonePageBackLine, usePhoneDestinationBack } from '@/components/ui/layout/usePageBackControl';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { ItemList } from '@/components/ui/lists/ItemList';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SELECTION_ACTION_BAR_RESERVE_PX } from '@/components/ui/selection/SelectionActionBar';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { CollectionViewSwitch } from '@/components/ui/lists/collection/CollectionViewSwitch';
import { useArtifactCollectionPresentation } from '@/components/ui/lists/collection/useCollectionDisplayOptions';
import { formatShortRelativeTime } from '@/utils/time/formatShortRelativeTime';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { useArtifacts, useArtifactsLoaded } from '@/sync/domains/state/storage';
import { createPersistentUiState, usePersistentUiStateValue } from '@/sync/domains/state/persistentUiState';
import { useArtifactInventoryRead } from './useArtifactInventoryRead';
import { usePromptLibraryCatalogValue } from '@/sync/store/usePromptLibraryCatalog';
import { t } from '@/text';
import { formatHappierDataBytes, HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { useStorageInventoryRead, type StorageInventoryRead } from './artifactActionsClient';
import {
    ARTIFACT_BROWSER_KINDS,
    artifactViewRoute,
    classifyAndOrganizeArtifacts,
    filterAndSortArtifactBrowserRows,
    opensInArtifactView,
    readArtifactCodeLanguage,
    readArtifactProvenance,
    resolveArtifactOpenRoute,
    classifyArtifactViewKind,
    type ArtifactBrowserKind,
    type ArtifactBrowserKindFilter,
    type ArtifactBrowserRow,
    type ArtifactBrowserSort,
} from './artifactBrowserModel';
import { ArtifactCardPreview } from './ArtifactCardPreview';
import { ArtifactFolderTree, useArtifactFolderCommands, type ArtifactFolderTreeHandle } from './ArtifactFolderTree';
import { ARTIFACT_KIND_ICONS, artifactKindFact, artifactKindFilterLabel } from './artifactKindPresentation';
import { ArtifactProvenanceLabel, readArtifactProvenanceFallback } from './ArtifactProvenance';
import { ArtifactQuotaNotice } from './ArtifactQuotaNotice';
import { ArtifactView } from './ArtifactView';
import { readArtifactOperationCapabilities, useArtifactOperations } from './useArtifactOperations';
import { useOpenArtifactStorage } from './useOpenArtifactStorage';
import { ArtifactBrowserSelection } from './ArtifactBrowserSelection';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ShareSheetAnchor } from '@/components/sharing/presentShareSheet';

const SORTS: readonly ArtifactBrowserSort[] = ['updated_desc', 'created_desc', 'title_asc', 'size_desc'];
/** The narrowest card that still shows a readable preview beside another on a tablet or desktop. */
const CARD_MIN_WIDTH_PX = 260;
/**
 * A phone's cards, when chosen, stand two across (a short preview each): the narrowest card the shared grid draws
 * that still holds the mark, a readable title and its insets (the Collection's compact card track).
 */
const PHONE_CARD_MIN_WIDTH_PX = 160;
const LIST_MIN_WIDTH_PX = 320;
/** Below this the page is too narrow to keep the grid beside an open artifact. */
const PAGE_MIN_WIDTH_PX = 560;

/** Cards, a list, or the personal folder tree (EC D49): three presentations of the same library. */
type BrowserPresentation = ReturnType<typeof useArtifactCollectionPresentation>[0];

/**
 * The kind this device last chose, device-local beside the collection spaces (never a setting); unset lists what lives
 * in Artifacts. Search still spans every kind.
 */
const browserKindChoice = createPersistentUiState<ArtifactBrowserKindFilter>('artifacts-browser-kind-v1', readArtifactKind);
const BROWSER_KIND_CHOICE_KEY = 'kind';

function setBrowserKind(kind: ArtifactBrowserKindFilter): void {
    browserKindChoice.set(BROWSER_KIND_CHOICE_KEY, kind);
}

function showAllBrowserKinds(): void {
    setBrowserKind('all');
}

function sortLabel(sort: ArtifactBrowserSort): string {
    switch (sort) {
        case 'updated_desc': return t('artifacts.browser.sort.updated_desc');
        case 'created_desc': return t('artifacts.browser.sort.created_desc');
        case 'title_asc': return t('artifacts.browser.sort.title_asc');
        case 'size_desc': return t('artifacts.browser.sort.size_desc');
    }
}

function rowTitle(row: ArtifactBrowserRow): string {
    return row.artifact.title || t('artifacts.untitled');
}

/** Listed rows saved since local midnight: the page's present-tense line (already classified). */
function countSavedTodayRows(rows: readonly ArtifactBrowserRow[], nowMs: number): number {
    const midnight = new Date(nowMs);
    midnight.setHours(0, 0, 0, 0);
    const sinceMs = midnight.getTime();
    let count = 0;
    for (const row of rows) {
        if ((row.artifact.createdAt ?? 0) >= sinceMs) count += 1;
    }
    return count;
}

/**
 * The Artifacts destination (RU2 §9.6, lab `app-surfaces/artifacts` A1–A8): every ordinary Account
 * Artifact as one Collection — search, kind, sort, Grid | List | Folders — whose cards show the thing itself.
 * Folders (EC D49, lab `lane12-final/c-art`) is the same library as one personal folder tree. Opening a
 * document shows it in the app's details pane beside the grid (a phone pushes its page); every other kind
 * opens in its own destination.
 */
export function ArtifactsBrowserScreen(): React.ReactElement {
    const artifacts = useArtifacts('browserListed');
    const loaded = useArtifactsLoaded('browserListed');
    const { inventory, status, failure, retry: retryStorage } = useStorageInventoryRead({ kinds: [] });
    const { value: folders } = usePromptLibraryCatalogValue('folders');
    // The browser opening is the intent to read the list; the sync owner keeps it fresh after that.
    const { failed: loadFailed, retry } = useArtifactInventoryRead(true, 'browserListed', { includeProvenance: true });
    return <ArtifactsBrowser artifacts={artifacts} folders={folders} loaded={loaded} loadFailed={loadFailed} onRetry={retry}
        usage={inventory} storageStatus={status} storageFailure={failure} onStorageRetry={retryStorage} />;
}

/** The browser itself, over the artifacts and budget it is given (the screen binds the store; `/dev/artifacts` binds fixtures). */
export function ArtifactsBrowser(props: Readonly<{
    artifacts: readonly DecryptedArtifact[];
    folders?: PromptFoldersV1 | null;
    loaded: boolean;
    loadFailed: boolean;
    onRetry: () => void;
    usage: StorageInventoryV1 | null;
    storageStatus?: StorageInventoryRead['status'];
    storageFailure?: StorageInventoryRead['failure'];
    onStorageRetry?: StorageInventoryRead['retry'];
    /** Opens this artifact beside the grid on arrival (the specimen's selected state). */
    initialOpenId?: string;
}>): React.ReactElement {
    const router = useRouter();
    const { theme } = useUnistyles();
    // The phone's browser has no native header (its PageHeader owns the identity), so its Back sits on the page's head
    // line and never strands a direct load: with no history it goes Home.
    const deviceType = useDeviceType();
    const phoneLayout = deviceType === 'phone';
    const inheritedBack = useNavigationBackControl();
    const phoneBack = usePhoneDestinationBack('artifacts:back');
    const { artifacts, loaded, loadFailed, usage } = props;
    const [query, setQuery] = React.useState('');
    const kind = usePersistentUiStateValue(browserKindChoice, BROWSER_KIND_CHOICE_KEY) ?? 'home';
    const [sort, setSort] = React.useState<ArtifactBrowserSort>('updated_desc');
    const [presentation, setPresentation] = useArtifactCollectionPresentation(deviceType === 'phone' ? 'list' : 'grid');
    const filter = React.useMemo(() => ({ query, kind, sort }), [query, kind, sort]);
    const folderTree = React.useRef<ArtifactFolderTreeHandle>(null);

    const classified = React.useMemo(() => classifyAndOrganizeArtifacts(artifacts, props.folders),
        [artifacts, props.folders]);
    const rows = React.useMemo(() => filterAndSortArtifactBrowserRows(classified.allRows, filter, props.folders),
        [classified.allRows, filter, props.folders]);
    const { eligibleKeys, eligibleArtifacts, counts, total, byId } = classified;
    // The count line counts what the page lists: the chosen kinds, narrowed by a search (WAVE-ACCEPT-1118D: never
    // "1 artifact" above "No artifacts match"). The library's own total still decides the first visit and the meter.
    const savedToday = React.useMemo(() => countSavedTodayRows(rows, Date.now()), [rows]);

    const besidePage = useDetailsPaneAvailable();
    const [openId, setOpenId] = React.useState<string | null>(props.initialOpenId ?? null);
    const byIdRef = React.useRef(byId);
    byIdRef.current = byId;
    const openArtifact = React.useCallback((key: string | null) => {
        if (key === null) { setOpenId(null); return; }
        const artifact = byIdRef.current.get(key);
        if (!artifact) return;
        if (!opensInArtifactView(artifact)) { router.push(resolveArtifactOpenRoute(artifact) as never); return; }
        if (besidePage) setOpenId(key);
        else router.push(artifactViewRoute(key) as never);
    }, [besidePage, router]);
    const handleDeleted = React.useCallback((id: string) => {
        setOpenId(current => current === id ? null : current);
    }, []);
    const closeDetails = React.useCallback(() => setOpenId(null), []);
    const handleNewFolder = React.useCallback(() => folderTree.current?.createFolder(null), []);
    const openRow = openId !== null ? byId.get(openId) ?? null : null;
    const paneOpen = openRow !== null;

    // Hoist the single operations controller above Collection rows so N mounted rows create 0 per-row hook trees.
    const rowOperations = useArtifactOperations(null, handleDeleted);
    const rowOperationsRef = React.useRef(rowOperations);
    rowOperationsRef.current = rowOperations;
    const deletingIdRef = React.useRef<string | null>(rowOperations.deletingArtifactId);
    const deletingListenersRef = React.useRef<Map<string, Set<() => void>>>(new Map());
    React.useEffect(() => {
        const previous = deletingIdRef.current;
        const next = rowOperations.deletingArtifactId;
        if (previous === next) return;
        deletingIdRef.current = next;
        const notify = (id: string | null) => {
            if (id === null) return;
            const listeners = deletingListenersRef.current.get(id);
            if (listeners) for (const listener of listeners) listener();
        };
        notify(previous);
        notify(next);
    }, [rowOperations.deletingArtifactId]);
    const subscribeRowDeleting = React.useCallback((key: string, listener: () => void) => {
        const map = deletingListenersRef.current;
        let bucket = map.get(key);
        if (!bucket) {
            bucket = new Set();
            map.set(key, bucket);
        }
        bucket.add(listener);
        return () => {
            bucket.delete(listener);
            if (bucket.size === 0) map.delete(key);
        };
    }, []);
    const isRowDeleting = React.useCallback((key: string) => deletingIdRef.current === key, []);

    const model = useHappierCollection<ArtifactBrowserRow>({
        items: rows,
        keyOf: readRowKey,
        selection: 'multiple',
        openKey: paneOpen ? openId : null,
        onOpenChange: openArtifact,
    });
    // Opening beside the grid narrows it and re-flows the cards, which carries the opened one out of view: bring it back and keep it ringed.
    const requestFocus = model.actions.requestFocus;
    React.useEffect(() => { if (openId !== null && paneOpen) requestFocus(openId); }, [openId, paneOpen, requestFocus]);
    // A phone's list is the page's one sheet of rows (lab A1p); wider layouts keep the table that recomposes by width.
    const collectionPresentation = presentation === 'grid' ? 'grid' : phoneLayout ? 'list' : 'table';
    // The table's size bars are each row's stored bytes against the largest listed row: ratios of server numbers.
    const largestStored = React.useMemo(() => rows.reduce((max, row) => Math.max(max, row.artifact.storedSizeBytes ?? 0), 0), [rows]);
    const anatomy = useBrowserAnatomy(presentation === 'grid' ? 'grid' : 'list', sort, largestStored);
    const newDocument = React.useCallback(() => router.push('/artifacts/new' as never), [router]);
    // The title row's "+" and, on a phone, the bar's "+" beside the tabs run the same action (the main-screen head).
    const create = React.useMemo<PageCreateAction>(() => ({
        label: t('artifacts.browser.newDocument'), testID: 'artifacts:new', onPress: newDocument,
    }), [newDocument]);
    // A main screen's search waits behind its magnifier (nothing to search in an empty library).
    const searchPlaceholder = t('artifacts.browser.searchPlaceholder');
    const firstVisitForSearch = loaded && total === 0 && !loadFailed;
    const search = React.useMemo<MainScreenSearch | null>(() => firstVisitForSearch ? null
        : { value: query, onChangeText: setQuery, placeholder: searchPlaceholder, testID: 'artifacts:search' },
    [firstVisitForSearch, query, searchPlaceholder]);

    const viewSwitch = React.useMemo(
        () => <CollectionViewSwitch artifactPresentation={presentation} onChange={setPresentation} testIDPrefix="artifacts:view" />,
        [presentation, setPresentation],
    );
    const firstVisit = loaded && total === 0 && !loadFailed;
    // Rows another surface already admitted (Context's Prompt kinds) are a part of the library, not all of it.
    const partial = !loaded && !loadFailed && total > 0;
    const header = (
        <>
            <BrowserHeader
                total={rows.length}
                partial={!loaded}
                // The Artifacts' stored bytes are an Account fact: said beside the count only while the page lists the
                // library itself, never beside a search or a single kind it does not describe.
                wholeLibrary={!query.trim() && (kind === 'home' || kind === 'all')}
                savedToday={savedToday}
                usage={usage}
                storageStatus={props.storageStatus}
                storageFailure={props.storageFailure}
                onStorageRetry={props.onStorageRetry}
                // A count is a fact about a list that has been read: never "0 artifacts" over the skeleton. The
                // unread list keeps the line's space, so the toolbar and grid do not move when it arrives.
                showPresent={total > 0}
                reservePresent={!loaded && !loadFailed}
                create={create}
                search={search}
                // A phone's view switch sits with the count, below the choices (lab A1p keeps the search a full row).
                viewSwitch={firstVisit ? null : viewSwitch}
                toolbar={firstVisit ? null : (
                    <BrowserToolbar
                        kind={kind}
                        onKindChange={setBrowserKind}
                        counts={counts}
                        sort={sort}
                        onSortChange={setSort}
                        presentation={presentation}
                        viewSwitch={viewSwitch}
                        onNewFolder={handleNewFolder}
                    />
                )}
            />
            {/* On the grid's edges, like the quota notice above: the column's padding is not the page's edge. */}
            {loadFailed && total > 0 ? <View style={stylesheet.freshness}><SurfaceFreshnessLine
                testID="artifacts:stale"
                tone="warning"
                reason={t('artifacts.browser.retainedBody')}
                action={{ label: t('common.retry'), onPress: props.onRetry }}
            /></View> : null}
            {partial ? <View style={stylesheet.freshness}><SurfaceFreshnessLine testID="artifacts:pending" busy reason={t('artifacts.browser.loadingBody')} /></View> : null}
        </>
    );

    const empty = firstVisit ? (
        <EmptyState
            testID="artifacts:empty"
            layout="page"
            scene="noNotes"
            title={t('artifacts.browser.emptyTitle')}
            subtitle={t('artifacts.browser.emptyBody')}
            primaryAction={{ label: t('artifacts.browser.newDocument'), onPress: newDocument, testID: 'artifacts:empty:new', shortcutCommandId: 'session.new' }}
            action={<Text style={stylesheet.hint}>{t('artifacts.browser.emptyHint')}</Text>}
        />
    ) : loadFailed && total === 0 ? (
        <EmptyState
            testID="artifacts:failed"
            layout="page"
            iconName="warning-circle"
            title={t('artifacts.browser.loadFailedTitle')}
            subtitle={t('artifacts.browser.loadFailedBody')}
            primaryAction={{ label: t('common.retry'), onPress: props.onRetry }}
        />
    ) : kind === 'home' && !query.trim() && !partial ? (
        // Everything here lives in its own place (Workflows, Prompts…): say what this page keeps and offer the rest.
        <EmptyState
            testID="artifacts:homeEmpty"
            layout="line"
            title={t('artifacts.browser.homeEmpty')}
            primaryAction={{ label: t('artifacts.browser.showAllKinds'), onPress: showAllBrowserKinds, testID: 'artifacts:homeEmpty:showAll' }}
        />
    ) : partial ? (
        // The unread remainder could still match: not a definitive answer until the full list has been read.
        <EmptyState testID="artifacts:noMatchSoFar" layout="line" title={t('artifacts.browser.noMatchSoFar', { query: query.trim() || artifactKindFilterLabel(kind) })} />
    ) : (
        <EmptyState testID="artifacts:noMatch" layout="line" title={t('artifacts.browser.noMatch', { query: query.trim() || artifactKindFilterLabel(kind) })} />
    );

    const rowCommands = React.useMemo<ArtifactRowCommands>(() => ({
        open: openArtifact,
        deleted: handleDeleted,
        phone: phoneLayout,
        shareArtifact: (artifact, anchor) => rowOperationsRef.current.shareArtifact(artifact, anchor),
        openHistory: (artifact) => rowOperationsRef.current.openHistory(artifact),
        removeArtifact: (artifact) => rowOperationsRef.current.removeArtifact(artifact),
        subscribeRowDeleting,
        isRowDeleting,
    }), [handleDeleted, isRowDeleting, openArtifact, phoneLayout, subscribeRowDeleting]);
    const selection = React.useMemo(() => ({ store: model.selectionStore!, retainedSelectionKeys: eligibleKeys }), [model.selectionStore, eligibleKeys]);
    const collectionSelection = React.useMemo(() => ({ multiple: selection }), [selection]);
    const selectionClearance = model.selection?.count ? <View style={{ height: SELECTION_ACTION_BAR_RESERVE_PX }} /> : null;
    // An empty or unread library keeps the Collection's own first-visit, failure and loading states.
    const main = presentation === 'folders' && total > 0 ? (
        <CoreCollectionScope>
            <ItemList pageColumn="wide">
                <PageContentColumn>
                    {header}
                    {/* The page's sheet edge, shared with the header and the List and Grid views (Settings → Folders does the same). */}
                    <ItemGroup surface="none" header="none">
                    <ArtifactFolderTree
                        ref={folderTree}
                        testID="artifacts:folders"
                        accessibilityLabel={t('artifacts.title')}
                        artifacts={artifacts}
                        classifiedRows={classified.allRows}
                        filteredRows={rows}
                        filter={filter}
                        selectedArtifactId={paneOpen ? openId : null}
                        onOpenArtifact={openArtifact}
                        onArtifactDeleted={rowCommands.deleted}
                        selection={selection}
                    />
                    {/* Under any folders left to file into, the same line the List and Grid views give when nothing matches. */}
                    {rows.length === 0 ? empty : null}
                    </ItemGroup>
                    {selectionClearance}
                </PageContentColumn>
            </ItemList>
        </CoreCollectionScope>
    ) : (
        <ArtifactRowCommandsContext.Provider value={rowCommands}>
            <CoreCollectionScope renderPageScroller={renderBrowserPageScroller}>
                <Collection<ArtifactBrowserRow>
                    testID="artifacts:collection"
                    model={model}
                    selection={collectionSelection}
                    anatomy={anatomy}
                    useRowActions={useArtifactRowActions}
                    accessibilityLabel={t('artifacts.title')}
                    presentation={collectionPresentation}
                    detail="none"
                    scroll="page"
                    minListWidth={LIST_MIN_WIDTH_PX}
                    minDetailWidth={LIST_MIN_WIDTH_PX}
                    preferredListRatio={1}
                    minCardWidth={phoneLayout ? PHONE_CARD_MIN_WIDTH_PX : CARD_MIN_WIDTH_PX}
                    header={header}
                    // Rows show only past the first visit, where the head always ends in its toolbar and count line.
                    sheetAfter="line"
                    loading={!loaded && total === 0 && !loadFailed}
                    empty={empty}
                    footer={selectionClearance}
                />
            </CoreCollectionScope>
        </ArtifactRowCommandsContext.Provider>
    );

    return (
        // A phone's head line stands under the status bar, as every main screen's does (its Back on a page it pushes),
        // so the title stands where My work's does; wider hosts keep their inherited Back in the header.
        <NavigationBackChromeProvider control={phoneLayout ? null : inheritedBack}>
        <View style={stylesheet.screen}>
        {phoneLayout ? <PhonePageBackLine control={phoneBack} page /> : null}
        <DetailsPaneHost
            testID="artifacts:detailPane"
            mainColumn={{
                hideLabel: t('panes.mainColumn.hidePage', { title: t('artifacts.title') }),
                showLabel: t('panes.mainColumn.showPage', { title: t('artifacts.title') }),
                identity: { name: t('artifacts.title') },
            }}
            // The bar acts on the listed artifacts, so it floats over their column, not across the open one beside it.
            main={<View style={stylesheet.screen}>
                {main}
                <ArtifactBrowserSelection store={model.selectionStore!} artifacts={eligibleArtifacts} onDeleted={rowCommands.deleted} />
            </View>}
            mainMinWidthPx={PAGE_MIN_WIDTH_PX}
            onCloseDetails={closeDetails}
            details={paneOpen && openRow ? {
                header: {
                    title: openRow.title || t('artifacts.untitled'),
                    actions: (
                        <CorePluginUiPresentationScope><DetailsPaneOpenAsPageButton
                            testID="artifacts:detailPane:openAsPage"
                            accessibilityLabel={t('artifacts.browser.openAsPage')}
                            onPress={() => router.push(artifactViewRoute(openRow.id) as never)}
                        /></CorePluginUiPresentationScope>
                    ),
                },
                content: <ArtifactView key={openRow.id} artifactId={openRow.id} artifact={openRow} presentation="pane" onDeleted={closeDetails} />,
            } : null}
        />
        </View>
        </NavigationBackChromeProvider>
    );
}

type ArtifactRowCommands = Readonly<{
    open: (key: string) => void;
    deleted: (key: string) => void;
    phone: boolean;
    shareArtifact: (artifact: DecryptedArtifact, anchor?: ShareSheetAnchor) => void;
    openHistory: (artifact: DecryptedArtifact) => void;
    removeArtifact: (artifact: DecryptedArtifact) => Promise<unknown>;
    subscribeRowDeleting: (key: string, listener: () => void) => () => void;
    isRowDeleting: (key: string) => boolean;
}>;

const ArtifactRowCommandsContext = React.createContext<ArtifactRowCommands | null>(null);
const EMPTY_ROW_ACTIONS: CollectionRowActions = Object.freeze({});
const NOOP_UNSUBSCRIBE = () => {};

function useArtifactRowActions(row: ArtifactBrowserRow): CollectionRowActions {
    const commands = React.useContext(ArtifactRowCommandsContext);
    const subscribeDeleting = React.useCallback(
        (listener: () => void) => (commands ? commands.subscribeRowDeleting(row.key, listener) : NOOP_UNSUBSCRIBE),
        [commands, row.key],
    );
    const getDeletingSnapshot = React.useCallback(
        () => (commands ? commands.isRowDeleting(row.key) : false),
        [commands, row.key],
    );
    const deleting = React.useSyncExternalStore(subscribeDeleting, getDeletingSnapshot);
    const capabilities = React.useMemo(() => readArtifactOperationCapabilities(row.artifact), [row.artifact]);
    const onSecondaryAction = useEventCallback((id: string, selection?: { anchorRef?: React.RefObject<unknown> }) => {
        if (!commands) return;
        if (id === 'open') commands.open(row.key);
        else if (id === 'share') commands.shareArtifact(row.artifact, resolvePressTriggerAnchor({ currentTarget: selection?.anchorRef?.current }));
        else if (id === 'history') commands.openHistory(row.artifact);
        else if (id === 'delete') return commands.removeArtifact(row.artifact);
    });
    // A phone's row opens the artifact, whose own page carries Share, History and Delete (lab A1p: no ⋯ on every row).
    const phone = commands?.phone ?? false;
    return React.useMemo<CollectionRowActions>(() => {
        if (!commands || phone || !capabilities.canRead) return EMPTY_ROW_ACTIONS;
        return {
            busy: deleting,
            secondaryActions: [
                { id: 'open', label: t('common.open') },
                ...(capabilities.canShare ? [{ id: 'share', label: t('artifacts.browser.actions.share') }] : []),
                { id: 'history', label: t('artifacts.browser.actions.history') },
                ...(capabilities.canManage ? [{ id: 'delete', label: t('artifacts.delete'), destructive: true, disabled: deleting }] : []),
            ],
            onSecondaryAction,
        };
    }, [capabilities.canManage, capabilities.canRead, capabilities.canShare, commands, deleting, onSecondaryAction, phone]);
}

/** What a row is called, as its own page and Share sheet call it; `row.kind` is only what the filter groups by. */
function rowKindFact(row: ArtifactBrowserRow) {
    return artifactKindFact(classifyArtifactViewKind(row.artifact), readArtifactCodeLanguage(row.artifact));
}

function readRowKey(row: ArtifactBrowserRow): string {
    return row.key;
}

function renderBrowserPageScroller(children: React.ReactNode): React.ReactNode {
    return (
        <ItemList pageColumn="wide">
            <PageContentColumn>{children}</PageContentColumn>
        </ItemList>
    );
}

/**
 * A phone row's second line: "Prompt", or "Document · Shared with you" — only facts the artifact carries. The fact the
 * list is not sorted by joins after the kind ("Image · 2d", "Document · 3.48 MB"); the sorted-by fact trails the title.
 */
function ArtifactListFacts(props: Readonly<{ row: ArtifactBrowserRow; fact: string | null }>) {
    const { row } = props;
    const kindLabel = row.artifact.isDecrypted === false ? null : rowKindFact(row).label;
    const kind = kindLabel === null ? props.fact : props.fact === null ? kindLabel : `${kindLabel} · ${props.fact}`;
    const provenance = readArtifactProvenance(row.artifact);
    const fallback = readArtifactProvenanceFallback(row.artifact);
    const source = provenance === null && fallback === null ? null : (
        <ArtifactProvenanceLabel provenance={provenance} fallback={fallback ?? ''} presentation="line" testID={`artifacts:row:${row.key}:provenance`} />
    );
    return (
        <View style={stylesheet.listFacts} testID={`artifacts:row:${row.key}:facts`}>
            {kind === null ? null : <Text numberOfLines={1} style={stylesheet.listFactsText}>{kind}</Text>}
            {kind !== null && source !== null ? <Text style={stylesheet.listFactsText}>·</Text> : null}
            {source}
        </View>
    );
}

/** The page's one hero, its purpose and the present line: count, today, and the meter when there is a budget. */
function BrowserHeader(props: Readonly<{
    total: number;
    /** The rows shown are only what is loaded so far: the count is not a final total. */
    partial: boolean;
    /** The rows are the library itself (no search, no single kind): the Artifacts' stored bytes may join the count. */
    wholeLibrary: boolean;
    savedToday: number;
    usage: StorageInventoryV1 | null;
    storageStatus?: StorageInventoryRead['status'];
    storageFailure?: StorageInventoryRead['failure'];
    onStorageRetry?: StorageInventoryRead['retry'];
    showPresent: boolean;
    reservePresent: boolean;
    create: PageCreateAction;
    /** The title row's magnifier and its field; absent while the library is empty (nothing to search yet). */
    search: MainScreenSearch | null;
    /** A phone shows the Grid | List | Folders switch on the line with the count. */
    viewSwitch: React.ReactNode;
    toolbar: React.ReactNode;
}>) {
    const limit = projectArtifactLimit(props.usage);
    const phone = useDeviceType() === 'phone';
    const overQuota = limit?.state === 'full';
    // The library's reported counts go to the shared count line; the storage meter stays beside the title (or the switch).
    // Nothing listed in the chosen kinds: the page's line says what belongs here, so no count sits above it.
    // With no limit the count says what the Artifacts hold (owner 11-19); a set limit's meter already says it.
    const artifactsBytes = props.usage !== null && limit === null && props.wholeLibrary && !props.partial
        ? formatHappierDataBytes(props.usage.byKind.artifacts, { kind: 'storage' }) : null;
    const count = props.showPresent && props.total > 0 ? [
        props.partial ? t('artifacts.browser.countSoFar', { count: props.total })
            : props.total === 1 ? t('artifacts.countSingular') : t('artifacts.countPlural', { count: props.total }),
        // A phone's line drops the Artifacts' bytes: beside the header total a bare second figure reads as a contradiction.
        artifactsBytes === null || phone ? null : t('artifacts.browser.storage.artifactsPart', { size: artifactsBytes }),
        props.savedToday > 0 && !props.partial ? t('artifacts.browser.savedToday', { count: props.savedToday }) : null,
    ] : undefined;
    // A set limit keeps its meter; without one the Account's total stands in its place (owner 11-19), whenever the
    // library lists something or the Account stores anything. While the read is out the line keeps its place.
    const shownUsage = props.usage !== null && (props.showPresent || (limit === null && props.usage.totalBytes > 0)) ? props.usage : null;
    const openStorage = useOpenArtifactStorage(shownUsage !== null || overQuota, t('artifacts.browser.storageView.openStorage'));
    const usageAction = { label: t('artifacts.browser.storageView.seeUsage'), onPress: openStorage };
    const hasPendingStorageSlot = props.usage === null && (props.showPresent || props.reservePresent);
    const retryStorage = hasPendingStorageSlot && props.storageStatus === 'failed' && props.storageFailure
        ? props.onStorageRetry ?? null : null;
    const retryLabel = t('common.retry');
    const retryId = 'artifacts:storageRead:retry';
    useStorageReadCommand(retryId, retryLabel, retryStorage);
    const meter = shownUsage !== null
        ? limit !== null
            ? <StorageMeter usedBytes={limit.usedBytes} limitBytes={limit.limitBytes} state={limit.state} usageAction={usageAction} />
            : <StorageTotal inventory={shownUsage} onOpenStorage={openStorage} />
        : retryStorage ? <SurfaceStateCard testID="artifacts:storageRead" kind="error" size="line" lineLayout="after"
            title={t('artifacts.browser.storageView.say.failed')} action={{ label: retryLabel, onPress: retryStorage, testID: retryId }} />
            : hasPendingStorageSlot ? <StorageLinePending /> : null;
    return (
        // The main-screen head (owner 11-11): the title row ends with the magnifier and the "+" (the bar's "+" runs the
        // same action); the kind and order chips sit right under it on every width (owner O5), the count line last.
        <MainScreenHeader
            testID="artifacts:header"
            title={t('artifacts.title')}
            alwaysShowTitle
            description={phone && (props.showPresent || props.reservePresent) ? undefined : t('artifacts.browser.description')}
            // The total (or the meter) stands under the title on every width, above the chips (lab scene 4, 390 too).
            details={meter ?? undefined}
            {...(count === undefined ? {} : { count })}
            countPending={!props.showPresent && props.reservePresent}
            search={props.search}
            create={props.create}
            band={props.toolbar || overQuota ? <>
                {props.toolbar}
                {/* Under the toolbar, on the grid's edges (lab A8): it blocks saving, not finding. */}
                {overQuota ? (
                    <ArtifactQuotaNotice testID="artifacts:quota" placement="inline" quota={{ budget: 'account', usedBytes: limit.usedBytes, limitBytes: limit.limitBytes }}
                        usageAction={usageAction} />
                ) : null}
            </> : undefined}
            // A phone's view switch ends the count line; with nothing listed there is no line and nothing to switch.
            countTrailing={phone ? props.viewSwitch : undefined}
        />
    );
}

/**
 * The Account's stored total when no Artifact limit is set: every kind the Home measures, as the owner reports it.
 * Kinds it cannot measure yet make it a minimum, and the line says so.
 */
function StorageTotal(props: Readonly<{ inventory: StorageInventoryV1; onOpenStorage: () => void }>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const size = formatHappierDataBytes(props.inventory.totalBytes, { kind: 'storage' });
    const atLeast = props.inventory.unmeasuredKinds.length > 0;
    return (
        <StorageOpen onPress={props.onOpenStorage} label={atLeast ? t('artifacts.browser.storage.totalAtLeastA11y', { size }) : t('artifacts.browser.storage.totalA11y', { size })}>
            <View style={styles.meter} testID="artifacts:storageTotal">
                <Icon name="hard-drives" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
                <Text style={styles.presentText}>
                    {atLeast ? t('artifacts.browser.storage.totalAtLeast', { size }) : t('artifacts.browser.storage.total', { size })}
                </Text>
            </View>
        </StorageOpen>
    );
}

/**
 * The header's storage figure opens the Account's Storage view filtered to Artifacts (storage-view lab scene 4); Back
 * returns here. The figure keeps its words; the chevron says it goes somewhere.
 */
function StorageOpen(props: Readonly<{ label: string; onPress: () => void; children: React.ReactNode }>) {
    const { theme } = useUnistyles();
    return (
        <TactilePressable testID="artifacts:storageOpen" accessibilityLabel={props.label} accessibilityHint={t('artifacts.browser.storageView.openStorage')}
            static onPress={props.onPress} style={stylesheet.meter}>
            {props.children}
            <Icon name="caret-right" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
        </TactilePressable>
    );
}

/** The storage line's place while the Account's numbers are read, so nothing under it moves when they arrive. */
function StorageLinePending() {
    return <Text style={stylesheet.presentText} testID="artifacts:storagePending">{' '}</Text>;
}

/**
 * A row's stored bytes as the Home counts them, through the Storage view's size cell: in the table with its bar against
 * the largest listed row (lab scene 4), on a phone row the size alone; a row it has not measured says so with a dash.
 */
function ArtifactStoredSize(props: Readonly<{ row: ArtifactBrowserRow; bar: boolean; largest: number }>) {
    const { theme } = useUnistyles();
    return (
        <StorageSizeCell label={rowTitle(props.row)} bytes={props.row.artifact.storedSizeBytes} largest={props.largest} bar={props.bar}
            color={usageSignatureAccent(theme)} testID={`artifacts:row:${props.row.key}:size`} unknownLabel={t('artifacts.browser.storage.sizeUnknown')} />
    );
}

function formatStoredSize(row: ArtifactBrowserRow): string | null {
    const bytes = row.artifact.storedSizeBytes;
    return bytes === undefined ? null : formatHappierDataBytes(bytes, { kind: 'storage' });
}

/**
 * The storage meter: shown only when the server reports an Account budget (unset is the default). Its state is the
 * storage quota owner's: amber from the near share, with one quiet line to what is using space; at the cap the band's
 * notice says it instead.
 */
function StorageMeter(props: Readonly<{ usedBytes: number; limitBytes: number; state: StorageQuotaState; usageAction: { label: string; onPress: () => void } }>) {
    const styles = stylesheet;
    const ratio = props.limitBytes > 0 ? Math.min(1, props.usedBytes / props.limitBytes) : 1;
    const amber = props.state !== 'neutral';
    const used = formatHappierDataBytes(props.usedBytes, { kind: 'storage' });
    const limit = formatHappierDataBytes(props.limitBytes, { kind: 'storage' });
    return (
        <View style={styles.meterLine}>
            <StorageOpen onPress={props.usageAction.onPress} label={t('artifacts.browser.storage.a11y', { used, limit })}>
                <View
                    style={styles.meter}
                    testID="artifacts:storageMeter"
                    accessibilityRole="progressbar"
                    accessibilityLabel={t('artifacts.browser.storage.a11y', { used, limit })}
                    accessibilityValue={{ min: 0, max: 100, now: Math.round(ratio * 100) }}
                >
                    <View style={styles.meterTrack}>
                        <View testID={`artifacts:storageMeter:${props.state}`}
                            style={[styles.meterFill, amber ? styles.meterFillFull : null, { width: `${Math.round(ratio * 100)}%` }]} />
                    </View>
                    <Text style={[styles.presentText, amber ? styles.meterTextFull : null]}>{t('artifacts.browser.storage.meter', { used, limit })}</Text>
                </View>
            </StorageOpen>
            {props.state === 'near' ? (
                <ArtifactQuotaNotice testID="artifacts:storageNear" standing="near"
                    quota={{ budget: 'account', usedBytes: props.usedBytes, limitBytes: props.limitBytes }} usageAction={props.usageAction} />
            ) : null}
        </View>
    );
}

/**
 * What the library can show: what lives here (the default), everything, then each kind that holds something; a kind
 * that empties keeps its choice until changed.
 */
function useArtifactKindOptions(counts: ReadonlyMap<ArtifactBrowserKind, number>, kind: ArtifactBrowserKindFilter) {
    const { theme } = useUnistyles();
    return React.useMemo(() => [
        { id: 'home', label: artifactKindFilterLabel('home') },
        { id: 'all', label: artifactKindFilterLabel('all') },
        ...ARTIFACT_BROWSER_KINDS.filter((candidate) => (counts.get(candidate) ?? 0) > 0 || candidate === kind)
            .map((candidate) => ({
                id: candidate,
                label: artifactKindFilterLabel(candidate),
                icon: <Icon name={ARTIFACT_KIND_ICONS[candidate]} size={16} color={theme.colors.text.secondary} />,
            })),
    ], [counts, kind, theme.colors.text.secondary]);
}

function readArtifactKind(id: unknown): ArtifactBrowserKindFilter {
    return id === 'all' ? 'all' : ARTIFACT_BROWSER_KINDS.find((candidate) => candidate === id) ?? 'home';
}

function readArtifactSort(id: string): ArtifactBrowserSort {
    return SORTS.find((candidate) => candidate === id) ?? 'updated_desc';
}

function BrowserToolbar(props: Readonly<{
    kind: ArtifactBrowserKindFilter;
    onKindChange: (kind: ArtifactBrowserKindFilter) => void;
    counts: ReadonlyMap<ArtifactBrowserKind, number>;
    sort: ArtifactBrowserSort;
    onSortChange: (sort: ArtifactBrowserSort) => void;
    presentation: BrowserPresentation;
    viewSwitch: React.ReactNode;
    onNewFolder: () => void;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    // A phone's Folders view is one compact row under the search (lab `c-art Tp`): kind, then New folder
    // as its glyph. The order choice is made in List or Grid and still orders items here.
    const compactFolders = phone && props.presentation === 'folders';
    const styles = stylesheet;
    const folders = useArtifactFolderCommands();
    const kindOptions = useArtifactKindOptions(props.counts, props.kind);
    const sortOptions = React.useMemo(() => SORTS.map((candidate) => ({ id: candidate, label: sortLabel(candidate) })), []);
    // The search field is the main-screen head's, under these choices (its magnifier is on the title row).
    return (
        <View style={styles.toolbar} testID="artifacts:toolbar">
            <View style={styles.toolbarChoices}>
                <SelectionListFilterChip filter={{
                    id: 'artifacts-kind',
                    testID: 'artifacts:kind',
                    label: t('artifacts.browser.kindLabel'),
                    options: kindOptions,
                    selectedId: props.kind,
                    onChange: (id) => props.onKindChange(readArtifactKind(id)),
                }} />
                {compactFolders ? null : (
                    <SelectionListFilterChip filter={{
                        id: 'artifacts-sort',
                        testID: 'artifacts:sort',
                        label: t('artifacts.browser.sort.label'),
                        options: sortOptions,
                        selectedId: props.sort,
                        onChange: (id) => props.onSortChange(readArtifactSort(id)),
                    }} />
                )}
                <View style={styles.grow} />
                {compactFolders ? (
                    <IconButton
                        testID="artifacts:folders:new"
                        iconName="folder-plus"
                        variant="plain"
                        accessibilityLabel={t('artifacts.browser.folders.newFolder')}
                        tooltip={t('artifacts.browser.folders.newFolder')}
                        disabled={!folders.canWrite}
                        onPress={props.onNewFolder}
                    />
                ) : props.presentation === 'folders' ? (
                    <ToolbarButton
                        testID="artifacts:folders:new"
                        label={t('artifacts.browser.folders.newFolder')}
                        icon={<Icon name="folder-plus" size={15} color={theme.colors.text.secondary} />}
                        disabled={!folders.canWrite}
                        onPress={props.onNewFolder}
                    />
                ) : null}
                {phone ? null : props.viewSwitch}
            </View>
        </View>
    );
}

/** One anatomy for both presentations: kind mark, title, provenance, kind and age; cards add the preview. */
function useBrowserAnatomy(presentation: 'grid' | 'list', sort: ArtifactBrowserSort, largest: number): CollectionAnatomy<ArtifactBrowserRow> {
    const { theme } = useUnistyles();
    // A phone's row already shows the kind as its mark (lab A1p): the word under the age would say it twice.
    const phone = useDeviceType() === 'phone';
    // On a phone one value trails the title: the fact the list is sorted by (size under Largest first, else the age);
    // the other joins line 2 after the kind (UI refinements ruling 11-20).
    const bySize = sort === 'size_desc';
    const phoneList = phone && presentation === 'list';
    // The table leads with the column's own glyph; a card and a phone row have room for the standard one.
    const glyphPx = presentation === 'list' && !phone ? HAPPIER_COLLECTION_LIST_METRICS.rowGlyph : ICON_SIZE.md;
    return React.useMemo((): CollectionAnatomy<ArtifactBrowserRow> => ({
        glyph: (row) => <Icon name={row.artifact.isDecrypted === false ? 'lock' : rowKindFact(row).icon} size={glyphPx} color={theme.colors.text.secondary} />,
        title: (row) => (row.artifact.isDecrypted === false ? t('settingsAccount.restoreRequiredTitle') : rowTitle(row)),
        // A phone's one list line says what the row is: its kind, then where it came from (owner 11-11).
        where: phoneList ? (row) => <ArtifactListFacts row={row}
            fact={bySize ? formatShortRelativeTime(row.artifact.updatedAt) : formatStoredSize(row)} /> : (row) => {
            const provenance = readArtifactProvenance(row.artifact);
            const fallback = readArtifactProvenanceFallback(row.artifact);
            if (provenance === null && fallback === null) return undefined;
            return <ArtifactProvenanceLabel provenance={provenance} fallback={fallback ?? ''} presentation="line"
                testID={`artifacts:row:${row.key}:provenance`} />;
        },
        // Shared card anatomy composes the held kind, age and provenance as quiet facts; a card's foot adds the size. A phone
        // card's foot stays one line: the kind, then the sorted-by fact (the age is the Collection's own, under date sorts).
        ...(phoneList ? {} : presentation === 'grid' ? { reason: (row: ArtifactBrowserRow) => {
            const kind = rowKindFact(row).label;
            const size = formatStoredSize(row);
            return size === null || (phone && !bySize) ? kind : `${kind} · ${size}`;
        } } : { reason: (row: ArtifactBrowserRow) => rowKindFact(row).label }),
        // Each row's stored size: in the table a Size column wide enough for its bar (the Storage view's items column);
        // on a phone row, the title line's end under Largest first.
        ...(presentation === 'grid' ? {} : phoneList ? (bySize ? {
            titleMeta: (row: ArtifactBrowserRow) => <ArtifactStoredSize row={row} bar={false} largest={largest} />,
        } : {}) : {
            fields: [{ key: 'size', title: t('artifacts.browser.storage.column'), minWidth: 180, priority: 7, align: 'end' as const,
                render: (row: ArtifactBrowserRow) => <ArtifactStoredSize row={row} bar largest={largest} /> }],
        }),
        // The "Edited" column is a narrow tabular one: the bare age ("45m") fits where "45m ago" was cut off (lab A2).
        ...(phone && bySize ? {} : { age: (row: ArtifactBrowserRow) => formatShortRelativeTime(row.artifact.updatedAt) }),
        ...(presentation === 'grid' ? {
            preview: (row: ArtifactBrowserRow) => (
                <ArtifactCardPreview artifact={row.artifact} kind={classifyArtifactViewKind(row.artifact)} testID={`artifacts:row:${row.key}:previewBody`} />
            ),
        } : {}),
        accessibilityLabel: (row) => `${rowTitle(row)}, ${rowKindFact(row).label}`,
        testID: (row) => `artifacts:row:${row.key}`,
        columnTitles: {
            title: t('artifacts.browser.folders.columnName'),
            reason: t('artifacts.browser.kindLabel'),
            where: t('artifacts.browser.sourceLabel'),
            age: t('artifacts.browser.folders.columnEdited'),
            titleMeta: t('artifacts.browser.storage.column'),
        },
    }), [bySize, glyphPx, largest, phone, phoneList, presentation, theme.colors.text.secondary]);
}

const stylesheet = StyleSheet.create((theme) => ({
    screen: {
        flex: 1,
    },
    listFacts: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
        minWidth: 0,
        flexShrink: 1,
    },
    listFactsText: {
        flexShrink: 0,
        ...Typography.variant('meta'),
        color: theme.colors.text.tertiary,
    },
    presentText: {
        fontSize: 12.5,
        lineHeight: 17,
        color: theme.colors.text.tertiary,
        fontVariant: ['tabular-nums'],
    },
    meter: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    // Near the limit the quiet line follows the meter on a wide header and wraps beneath it on a phone.
    meterLine: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        columnGap: theme.space.s12,
        rowGap: theme.space.s2,
    },
    meterTrack: {
        width: 72,
        height: 4,
        borderRadius: 2,
        overflow: 'hidden',
        backgroundColor: theme.colors.border.default,
    },
    meterFill: {
        height: 4,
        borderRadius: 2,
        backgroundColor: theme.colors.text.secondary,
    },
    meterFillFull: {
        backgroundColor: theme.colors.state.warning.foreground,
    },
    meterTextFull: {
        color: theme.colors.state.warning.textForeground,
    },
    freshness: {
        marginHorizontal: PAGE_LIST_METRICS.sheetInsetPx,
    },
    // The main-screen head stands the toolbar on the sheets' edge right under the title and spaces its rows.
    toolbar: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: theme.space.s8,
    },
    toolbarChoices: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 'auto',
        minWidth: 0,
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    grow: {
        flex: 1,
    },
    hint: {
        fontSize: 13,
        color: theme.colors.text.tertiary,
        textAlign: 'center',
        marginTop: theme.space.s12,
    },
}));
