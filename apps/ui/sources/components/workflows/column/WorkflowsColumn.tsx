import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { getBuiltinWorkflowCatalogV1 } from '@happier-dev/protocol/workflows/builtins/catalog';
import { HAPPIER_COLLECTION_LIST_METRICS, HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { useListMultiSelectionController, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { WorkflowCollectionSelection, workflowSelectionScopeKey } from '../library/WorkflowCollectionSelection';

import { useGlobalSearchParams, usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { ActionListSection } from '@/components/ui/lists/ActionListSection';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SelectionActionBarReserve } from '@/components/ui/selection/SelectionActionBar';
import { CollectionList, CollectionListGroupLabel, CollectionNavigationRow, CollectionRowOrder, CollectionRows, CollectionSkeletonRows, collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { useNavigationTitleChromeShowsTitle } from '@/components/ui/layout/navigationTitleChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { ConfiguredWorkflowListExtensionDemand } from '../library/WorkflowListExtensionDemand';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { useViewportClass } from '@/utils/platform/useViewportClass';
import { HomeReachabilityGate, useActiveHomeUnavailable } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useWorkflowsDestinationAccess } from '@/components/workflows/gating/workflowsDestinationAccess';
import { useAccountWorkflowEditor } from '@/components/workflows/triggers/useAccountWorkflowEditor';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { AccountWorkflowRowAnchor, isAccountWorkflowOff, isAccountWorkflowReviewRequired,
    type AccountWorkflowLibraryRow } from '@/components/workflows/library/AccountWorkflowRowAnchor';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { readSessionRouteServerId } from '@/hooks/session/sessionRouteServerScope';
import { useWorkflowLibraryView, type WorkflowLibraryViewController } from '@/components/workflows/library/useWorkflowLibraryView';
import { useWorkflowLibrarySpaceHeader } from '@/components/workflows/library/useWorkflowLibrarySpaceHeader';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t, tLoose } from '@/text';
import { formatWorkflowDefinitionContentUnavailableReason, formatWorkflowDefinitionLibraryTitle } from '@/components/workflows/presentation/workflowProblemPresentation';

import { WorkflowsColumnActions } from './WorkflowsColumnActions';
import { WorkflowColumnRow, WorkflowColumnRowDisplayContext } from './WorkflowColumnRow';
import { resolveSessionSectionDisplayTitle } from '@/sync/domains/session/organization/sections';
import { CollectionColumnsMenuTrigger } from '@/components/ui/lists/collection/CollectionColumnsMenu';
import { useCollectionDisplayOptions } from '@/components/ui/lists/collection/useCollectionDisplayOptions';
import { resolveWorkflowRowDetails, workflowRowDetailChoices, workflowRunRowDetailChoices } from '../library/workflowLibraryCells';
import { useWorkflowLibraryRowExtensions } from '../library/useWorkflowListExtensions';
import { WorkflowRunsViewMenu, WorkflowsViewLines, WorkflowsViewNewSection, WorkflowsViewRowDetails } from '../library/WorkflowsViewMenu';

import { WorkflowRunsColumnNavigation, WorkflowRunsColumnRows } from './WorkflowRunsColumnRows';
import { useWorkflowRunCollection, useWorkflowRunCollectionHeader } from '../library/useWorkflowRunCollection';
import type { WorkflowLibraryItem } from '../library/workflowLibraryCells';
import { groupWorkflowRowsByProject } from '../library/workflowLibraryProjectGroups';
import { WorkflowsPhonePage, type WorkflowsColumnView } from './WorkflowsPhonePage';
import { WorkflowsColumnCreationRefContext, WorkflowsColumnHeadsPageContext, WorkflowsColumnOwnsCreationContext } from './workflowsColumnCreation';
import { WorkflowsLibraryHeaderActions } from '../library/WorkflowsLibraryHeaderActions';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { CollectionRowSelectionScope } from '@/components/ui/lists/collection/CollectionRowSelectionScope';
import { CollectionRowSelectionWindow } from '@/components/ui/lists/collection/CollectionRowSelectionWindow';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { WorkflowBuiltinMark } from '../presentation/WorkflowBuiltinMark';
import { WorkflowRunsNowForCollection } from '../library/WorkflowRunsNowSections';
import { useSettingRevealRequested } from '@/components/settings/shell/SettingRow';
import { collectionSpaceSettingRefs } from '@/components/settings/session/collectionSpaceSettings';
import { readOpenWorkflowDefinition } from './workflowsColumnModel';
import { WorkflowLibraryFreshness } from '../library/WorkflowLibraryFreshness';
import { isWorkflowEventsPath, WORKFLOWS_EVENTS_ROUTE, WORKFLOWS_LIBRARY_ROUTE, WORKFLOWS_RUN_SETTINGS_ROUTE, WORKFLOWS_RUNS_ROUTE } from '../workflowsRoutes';

const LazyAccountTriggersSection = retryableLazy(() =>
    import('@/components/workflows/triggers/AccountTriggersSection').then((m) => ({ default: m.AccountTriggersSection })),
);
const LazyWorkflowRunsHome = retryableLazy(() =>
    import('../library/WorkflowRunsHome').then((m) => ({ default: m.WorkflowRunsHome })),
);
const LazyWorkflowsColumnEventsPanel = retryableLazy(() =>
    import('../events/WorkflowsColumnEvents').then((m) => ({ default: m.WorkflowsColumnEventsPanel })),
);
const LazyWorkflowsColumnEventsPage = retryableLazy(() =>
    import('../events/WorkflowsColumnEvents').then((m) => ({ default: m.WorkflowsColumnEventsPage })),
);


function isRunPath(pathname: string): boolean {
    return /^\/workflows\/runs(?:\/|$)/.test(pathname);
}

function readPathView(pathname: string): WorkflowsColumnView {
    return isRunPath(pathname) ? 'runs' : isWorkflowEventsPath(pathname) ? 'events' : 'definitions';
}

/** Definitions and the canonical Sessions list's Runs view share the destination's column. */
export const WorkflowsColumn = React.memo(function WorkflowsColumn(props: Readonly<{
    surface?: 'plane' | 'page'; definitionsContent?: React.ReactNode;
    navigationColumnVisible?: boolean; initialView?: 'runs';
}>) {
    const access = useWorkflowsDestinationAccess();
    // On a phone the home's header actions would either fold into a second overflow of raw buttons
    // (navigation shows the title) or stack three buttons under the purpose line (a phone-sized web
    // window); the column's own "+" menu (lab `nav-N1m` rows, P1's one way to add) carries creation instead.
    const titleChrome = useNavigationTitleChromeShowsTitle();
    const phone = useViewportClass() === 'compact';
    const pageChrome = props.navigationColumnVisible !== true;
    const ownsCreation = pageChrome && (titleChrome || phone) && props.definitionsContent !== undefined;
    // A page with no navigation bar over it opens on its name, with the actions on the name's line, then the
    // switch, in both views (FIN-DESIGN-REVIEW L6). Under a native header the bar already carries the name.
    const headsPage = pageChrome && !titleChrome && props.definitionsContent !== undefined;
    const creationRef = React.useRef<import('@/keyboard/focusReturn').FocusReturnTarget>(null);
    const setCreationRef = React.useCallback<NonNullable<React.ComponentProps<typeof WorkflowsLibraryHeaderActions>['controlRef']>>(
        target => { creationRef.current = target; }, []);
    const pathname = usePathname();
    const router = useRouter();
    const params = useGlobalSearchParams<{ trigger?: string }>();
    const [view, setView] = React.useState<WorkflowsColumnView>(() => props.initialView ?? readPathView(pathname));
    const selectView = useEventCallback((next: WorkflowsColumnView) => {
        setView(next);
        if (props.definitionsContent !== undefined) return;
        // Leaving Events also closes its main-pane detail and releases its live observation.
        if (next === 'definitions' && isWorkflowEventsPath(pathname)) router.push(WORKFLOWS_LIBRARY_ROUTE as never);
        if (next === 'events' && !isWorkflowEventsPath(pathname)) router.push(WORKFLOWS_EVENTS_ROUTE as never);
        if (next === 'runs' && !isRunPath(pathname)) router.push(WORKFLOWS_RUNS_ROUTE as never);
    });
    // Agents reach Events through this mounted command; the person's own press selects the same view directly,
    // because the navigation column is not always the surface the current context resolves (QA-LIVE ship3).
    useCurrentUiContextLocalCommands(access.kind === 'workflows' && pageChrome ? [{
        key: 'events', title: t('workflows.tabs.events'), invoke: () => selectView('events'),
    }] : [], { unbound: 'local' });
    const selectViewFromControl = selectView;
    const filtersRequested = useSettingRevealRequested([collectionSpaceSettingRefs('workflow').filters]);
    React.useEffect(() => {
        if (filtersRequested) setView('definitions');
    }, [filtersRequested]);
    React.useEffect(() => {
        if (params.trigger) setView('definitions');
        else if (isRunPath(pathname)) setView('runs');
        else if (isWorkflowEventsPath(pathname)) setView('events');
        else if (readOpenWorkflowDefinition(pathname)) setView('definitions');
    }, [pathname, params.trigger]);
    // As the page the switch is a row of its own on the sheets' edge; in the column it is the compact icon
    // switch in the band under the title (WorkflowsColumnList), never in the title row.
    // With no navigation chrome above it (a phone browser, an installed web app) the page's name leads and clears the
    // device's top edge itself, the switch under it; under a native header the switch only needs the page's own breathing room.
    const safeAreaTop = useChromeSafeAreaInsets().top;
    const rowExtensions = access.kind === 'workflows' && view !== 'events'
        ? <ConfiguredWorkflowListExtensionDemand kind={view === 'definitions' ? 'workflow' : 'workflowRun'} />
        : null;
    const viewTabs = <View style={[styles.views, styles.viewsOnPage, headsPage ? styles.viewsUnderPageTitle : { paddingTop: HAPPIER_PAGE_METRICS.pageHeaderUnderChromePaddingTopPx + (titleChrome ? 0 : safeAreaTop) }]}>
            <View style={styles.viewTabs}>
                <SegmentedTabBar<WorkflowsColumnView>
                testIDPrefix="workflows-column:view"
                accessibilityLabel={t('workflows.tabsAccessibility.savedRuns')}
                tabs={[
                    { id: 'definitions', label: t('workflows.title') },
                    { id: 'runs', label: t('workflows.tabs.runs') },
                    { id: 'events', label: t('workflows.tabs.events') },
                ]}
                activeTabId={view}
                onSelectTab={selectViewFromControl}
                segmentSizing="equal"
                />
            </View>
            {props.definitionsContent === undefined ? null : <WorkflowsColumnActions canCreate={ownsCreation} />}
        </View>;
    const hasShownRunsRef = React.useRef(view === 'runs');
    if (view === 'runs') hasShownRunsRef.current = true;
    const hasShownEventsRef = React.useRef(view === 'events');
    if (view === 'events') hasShownEventsRef.current = true;
    // Without a shell column, Definitions is the full home, not a second compact navigation list.
    // The same view owner still reaches Runs; the home carries its own page identity, actions and spaces.
    if (props.definitionsContent !== undefined && access.kind === 'workflows') {
        const pageHeader = !pageChrome ? null : headsPage ? (
                // The page's name, then the switch, on the library's own wide column, in both views (FIN-DESIGN-REVIEW L6).
                <ListPresentationProvider value="page">
                    <PageFrame column="wide" content="column" style={styles.pageHead}>
                        <View testID="workflows-column:header" style={{ paddingTop: safeAreaTop }}>
                            <PageHeader title={t('workflows.title')} description={t('workflows.destination.description')}
                                actions={<WorkflowsLibraryHeaderActions secondary={!ownsCreation} controlRef={setCreationRef} />} />
                        </View>
                        {viewTabs}
                    </PageFrame>
                </ListPresentationProvider>
            ) : viewTabs;
        return <WorkflowsColumnCreationRefContext.Provider value={creationRef}>
            <WorkflowsColumnOwnsCreationContext.Provider value={ownsCreation}>
                <WorkflowsColumnHeadsPageContext.Provider value={headsPage}>
                    {rowExtensions}
                    <WorkflowsPhonePage view={view} onSelectView={selectViewFromControl} ownsCreation={ownsCreation}
                        phone={headsPage && phone}
                        definitionsContent={props.definitionsContent} pageHeader={pageHeader}
                        runsContent={!hasShownRunsRef.current ? null
                            : !pageChrome
                                ? <React.Suspense fallback={<CollectionSkeletonRows count={3} />}><LazyWorkflowRunsHome /></React.Suspense>
                                : headsPage
                                    ? <PageFrame column="wide" content="column" style={styles.pageRuns}><WorkflowsColumnRunsPage pathname={pathname} active={view === 'runs'} /></PageFrame>
                                    : <WorkflowsColumnRunsPage pathname={pathname} active={view === 'runs'} />}
                        eventsContent={hasShownEventsRef.current
                            ? <React.Suspense fallback={<CollectionSkeletonRows count={3} />}><LazyWorkflowsColumnEventsPage active={view === 'events'} /></React.Suspense>
                            : null} />
                </WorkflowsColumnHeadsPageContext.Provider>
            </WorkflowsColumnOwnsCreationContext.Provider>
        </WorkflowsColumnCreationRefContext.Provider>;
    }
    const headerAction = access.kind === 'workflows' ? <WorkflowsColumnActions canCreate /> : null;
    if (access.kind === 'workflows') {
        return <View testID="workflows-column" style={styles.column}>
            {rowExtensions}
            <WorkflowsColumnList surface={props.surface ?? 'plane'} view={view} onSelectView={selectViewFromControl} headerAction={headerAction} pathname={pathname} />
        </View>;
    }
    return <View testID="workflows-column" style={styles.column}>
        <CollectionList
            testID="workflows-column:list"
            surface={props.surface ?? 'plane'}
            title={t('workflows.title')}
            headerAction={headerAction}
        />
    </View>;
});

type WorkflowsColumnTabChrome = Readonly<{
    titleControl?: React.ReactNode;
    search: React.ComponentProps<typeof CollectionList>['search'];
    strip?: React.ReactNode;
    conditionsHead?: React.ReactNode;
    conditionRow?: React.ReactNode;
    overlays?: React.ReactNode;
    viewMenu?: React.ReactNode;
}>;

const WorkflowsColumnDefinitionsPanel = React.memo(function WorkflowsColumnDefinitionsPanel(props: Readonly<{
    active: boolean;
    onChrome: (view: WorkflowsColumnView, chrome: WorkflowsColumnTabChrome) => void;
}>) {
    const presented = useLayoutPresentationActive();
    const display = useCollectionDisplayOptions('workflow', false);
    const libraryView = useWorkflowLibraryView(presented && props.active, true, {
        projectGrouping: display.groupBy === 'project',
    });
    const header = useWorkflowLibrarySpaceHeader(libraryView, 'workflows-column-space');
    const extensions = useWorkflowLibraryRowExtensions();
    const rowDisplay = React.useMemo(() => ({ lines: display.lines, details: resolveWorkflowRowDetails(display.details),
        stored: display.details, pluginDetails: extensions.details }), [display.details, display.lines, extensions.details]);
    const { searchQuery, setSearchQuery } = libraryView;
    // The funnel ends the field it narrows (as Sessions' and the phone page's): the header keeps one view-options control.
    const search = React.useMemo(() => ({
        value: searchQuery, onChangeText: setSearchQuery,
        placeholder: t('workflows.destination.searchPlaceholder'), testID: 'workflows-column:search',
        trailing: header.filterButton,
    }), [header.filterButton, searchQuery, setSearchQuery]);
    const router = useRouter();
    const { theme } = useUnistyles();
    const openFilters = header.openFilters;
    // One view-options popover (owner 2026-12-10): Filter…, the display choices, then what the "⋯" held.
    const viewMenu = React.useMemo(() => (
        <CollectionColumnsMenuTrigger testID="workflows-column:view-menu" iconName="sliders-horizontal" label={t('workflows.destination.columns.view')}>
            <ActionListSection actions={[{ id: 'filter', testID: 'workflows-column:view-menu:filter', label: t('sessionsList.spacesFilter'),
                icon: <Icon name="funnel-simple" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />, onPress: openFilters }]} />
            <WorkflowsViewLines lines={display.lines} onChange={display.setLines} testIDPrefix="workflows-column:view-menu:lines" />
            <WorkflowsViewRowDetails choices={workflowRowDetailChoices(display.details, extensions.details)} onChange={display.setDetail}
                testIDPrefix="workflows-column:view-menu:detail" />
            <WorkflowsViewNewSection onPress={libraryView.workflowSections.create} testID="workflows-column:view-menu:new-section" />
            <ActionListSection actions={[{ id: 'settings', testID: 'workflows-column:more:settings', label: t('workflows.destination.runSettings'),
                icon: <Icon name="gear" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
                onPress: () => router.push(WORKFLOWS_RUN_SETTINGS_ROUTE as never) }]} />
        </CollectionColumnsMenuTrigger>
    ), [display.details, display.lines, display.setDetail, display.setLines, extensions.details, libraryView.workflowSections.create,
        openFilters, router, theme.colors.text.secondary]);
    const chrome = React.useMemo<WorkflowsColumnTabChrome>(() => ({
        titleControl: header.titleControl,
        search,
        strip: header.strip,
        conditionRow: header.conditionRow,
        overlays: header.overlays,
        viewMenu,
    }), [header, search, viewMenu]);
    React.useLayoutEffect(() => {
        if (props.active) props.onChrome('definitions', chrome);
    }, [chrome, props.active, props.onChrome]);
    return <WorkflowColumnRowDisplayContext.Provider value={rowDisplay}>
        <WorkflowsColumnDefinitions libraryView={libraryView} groupBy={display.groupBy} />
    </WorkflowColumnRowDisplayContext.Provider>;
});

const WorkflowsColumnRunsPanel = React.memo(function WorkflowsColumnRunsPanel(props: Readonly<{
    active: boolean;
    pathname: string;
    onChrome: (view: WorkflowsColumnView, chrome: WorkflowsColumnTabChrome) => void;
}>) {
    const presented = useLayoutPresentationActive();
    const runs = useWorkflowRunCollection(presented && props.active);
    const runHeader = useWorkflowRunCollectionHeader(runs, 'workflows-column-runs-space');
    const runSearchQuery = runs.binding.searchQuery;
    const setRunSearchQuery = runs.setSearchQuery;
    const search = React.useMemo(() => ({
        value: runSearchQuery, onChangeText: setRunSearchQuery,
        placeholder: t('workflows.destination.display.searchRuns'), testID: 'workflows-column:runs-search',
        trailing: runHeader.filterButton,
    }), [runHeader.filterButton, runSearchQuery, setRunSearchQuery]);
    const viewMenu = React.useMemo(() => (
        <WorkflowRunsViewMenu groupBy={runs.display.groupBy} onGroupBy={runs.display.setGroupBy} trigger="icon" testID="workflows-column:runs-view-menu"
            rows={{ lines: runs.display.lines, onLines: runs.display.setLines,
                details: workflowRunRowDetailChoices(runs.display.details, runs.extensions.details), onDetail: runs.display.setDetail }} />
    ), [runs.display.details, runs.display.groupBy, runs.display.lines, runs.display.setDetail, runs.display.setGroupBy, runs.display.setLines, runs.extensions.details]);
    const chrome = React.useMemo<WorkflowsColumnTabChrome>(() => ({
        titleControl: runHeader.titleControl,
        search,
        strip: runHeader.strip,
        conditionRow: runHeader.conditionRow,
        overlays: runHeader.overlays,
        viewMenu,
    }), [runHeader, search, viewMenu]);
    React.useLayoutEffect(() => {
        if (props.active) props.onChrome('runs', chrome);
    }, [chrome, props.active, props.onChrome]);
    // Beside the Runs table the column navigates rather than listing the same runs again (lab `queue:A`);
    // beside one open run it keeps the run rows, so the next run is one press away.
    return isRunsTablePath(props.pathname)
        ? <ItemList presentation="grouped" style={styles.definitionsList}>
            <WorkflowRunsColumnNavigation model={runs} testIDPrefix="workflows-column:runs-nav" />
        </ItemList>
        : <WorkflowRunsColumnRows model={runs} selectedRunId={readOpenWorkflowRun(props.pathname)} testIDPrefix="workflows-column:runs" />;
});

/**
 * The column's one list (R9, R8-7): Definitions and Runs switch inside the same list and header, so the
 * switch's thumb glides and nothing above it moves: it lives in the band under the title in both views. Definitions carry the saved-space title, strip and
 * condition editor over the one Workflow library controller the library home also reads; Runs keep the
 * Sessions list's own sessionWork controls and never take a definition space.
 */
const WorkflowsColumnList = React.memo(function WorkflowsColumnList(props: Readonly<{
    surface: 'plane' | 'page';
    view: WorkflowsColumnView;
    onSelectView: (view: WorkflowsColumnView) => void;
    headerAction: React.ReactNode;
    pathname: string;
}>) {
    const definitions = props.view === 'definitions';
    const hasShownDefinitionsRef = React.useRef(definitions);
    if (definitions) hasShownDefinitionsRef.current = true;
    const hasShownDefinitions = hasShownDefinitionsRef.current;
    const runsShown = props.view === 'runs';
    const hasShownRunsRef = React.useRef(runsShown);
    if (runsShown) hasShownRunsRef.current = true;
    const hasShownRuns = hasShownRunsRef.current;
    const eventsShown = props.view === 'events';
    const hasShownEventsRef = React.useRef(eventsShown);
    if (eventsShown) hasShownEventsRef.current = true;
    const hasShownEvents = hasShownEventsRef.current;
    const [chromeByTab, setChromeByTab] = React.useState<Partial<Record<WorkflowsColumnView, WorkflowsColumnTabChrome>>>({});
    const updateTabChrome = React.useCallback((tab: WorkflowsColumnView, chrome: WorkflowsColumnTabChrome) => {
        setChromeByTab((current) => current[tab] === chrome ? current : { ...current, [tab]: chrome });
    }, []);
    const activeChrome = chromeByTab[props.view];
    const definitionsPanel = React.useMemo(
        () => hasShownDefinitions ? <WorkflowsColumnDefinitionsPanel active={definitions} onChrome={updateTabChrome} /> : null,
        [definitions, hasShownDefinitions, updateTabChrome],
    );
    const runsPathname = runsShown ? props.pathname : '';
    const runsPanel = React.useMemo(
        () => hasShownRuns ? <WorkflowsColumnRunsPanel active={runsShown} pathname={runsPathname} onChrome={updateTabChrome} /> : null,
        [hasShownRuns, runsPathname, runsShown, updateTabChrome],
    );
    const eventsPanel = React.useMemo(
        () => hasShownEvents ? (
            <React.Suspense fallback={<CollectionSkeletonRows count={3} />}>
                <LazyWorkflowsColumnEventsPanel active={eventsShown} surface={props.surface} onChrome={updateTabChrome} />
            </React.Suspense>
        ) : null,
        [eventsShown, hasShownEvents, props.surface, updateTabChrome],
    );
    const { theme } = useUnistyles();
    const viewSwitch = <SegmentedTabBar<WorkflowsColumnView>
        testIDPrefix="workflows-column:view"
        accessibilityLabel={t('workflows.tabsAccessibility.savedRuns')}
        compact
        segmentSizing="content"
        // Glyphs alone (owner 2026-12-10): each view names itself in its tooltip and accessible name.
        iconPlacement="only"
        tabs={[
            { id: 'definitions', label: t('workflows.title'), icon: <Icon name="tree-structure" size={ICON_SIZE.xs} color={theme.colors.text.secondary} /> },
            { id: 'runs', label: t('workflows.tabs.runs'), icon: <Icon name="play-circle" size={ICON_SIZE.xs} color={theme.colors.text.secondary} /> },
            { id: 'events', label: t('workflows.tabs.events'), icon: <Icon name="pulse" size={ICON_SIZE.xs} color={theme.colors.text.secondary} /> },
        ]}
        activeTabId={props.view}
        onSelectTab={props.onSelectView}
    />;
    return <CollectionList
        testID="workflows-column:list"
        surface={props.surface}
        title={t('workflows.title')}
        {...(activeChrome?.titleControl ? { titleControl: activeChrome.titleControl } : {})}
        search={activeChrome?.search ?? null}
        strip={<View testID="workflows-column:view-band" style={styles.viewBand}>{viewSwitch}</View>}
        // Under the switch, never in its slot: the switch stands in the same place on every view (DA-3 F5).
        stripLines={<>
            {/* The spaces take their own line under the switch (scene 8 column), so neither squeezes the other. */}
            {activeChrome?.strip ? <View style={styles.viewBandStrip}>{activeChrome.strip}</View> : null}
            {/* The listening line takes its own line under the switch: beside it, its time would be cut (r3 live). */}
            {activeChrome?.conditionsHead ?? null}
            {activeChrome?.overlays ?? null}
        </>}
        // What is on, under the search it narrows (DESIGN.md "One filter pattern").
        conditions={activeChrome?.conditionRow ?? null}
        viewOptions={activeChrome?.viewMenu ?? null}
        headerAction={props.headerAction}
        // Both lists stay built once shown and the switch only presents one: a switch never rebuilds a list.
        scrollContent={<>
            <RetainedPanelSurface isActive={definitions} hiddenMode="activity" testID="workflows-column:definitions">
                {definitionsPanel}
            </RetainedPanelSurface>
            <RetainedPanelSurface isActive={runsShown} hiddenMode="activity" testID="workflows-column:runs">
                {runsPanel}
            </RetainedPanelSurface>
            <RetainedPanelSurface isActive={eventsShown} hiddenMode="activity" testID="workflows-column:events">
                {eventsPanel}
            </RetainedPanelSurface>
        </>}
    />;
});

const DefinitionSelectionContext = React.createContext<ListMultiSelectionStore | undefined>(undefined);

const WorkflowsColumnDefinitions = React.memo(function WorkflowsColumnDefinitions(props: Readonly<{
    libraryView: WorkflowLibraryViewController;
    /** The kind's one Group by, shared with the page (scene 8 D3). */
    groupBy: 'source' | 'project';
}>) {
    const router = useRouter();
    const pathname = usePathname();
    const params = useGlobalSearchParams<{ trigger?: string; serverId?: string | string[] }>();
    const selectedDefinitionId = readOpenWorkflowDefinition(pathname);
    const homeUnavailable = useActiveHomeUnavailable();
    const { library, isVisible, accountWorkflows, workflowSections } = props.libraryView;
    // Sections the person made stand above the shipped groups (scene 8): a filed saved workflow is listed there only.
    const sectionOf = React.useCallback((row: WorkflowLibraryItem) => 'definition' in row
        ? workflowSections.assignmentFor(row.definition.definitionId) ?? null : null, [workflowSections]);
    const visibleLibraryRows = React.useMemo(() => props.libraryView.visibleLibraryRows.filter(row => sectionOf(row) === null),
        [props.libraryView.visibleLibraryRows, sectionOf]);
    // One Library (Q7): saved workflows and the Account's step-holding triggers, in the owner's one
    // order and count. An Account Workflow opens its settings popover where it stands.
    const accountEditor = useAccountWorkflowEditor({ read: accountWorkflows, titlesEnabled: false });
    // One opener for every row: the library's rows keep their identity, so an update re-renders only changed rows.
    const openHref = useEventCallback((href: string) => { router.push(href as never); });
    // Shared and plugin workflows are rows of the same projection the page reads, so every row draws the same facts.
    const { rows } = props.libraryView;
    const { split, rowsBySectionId } = React.useMemo(() => {
        const sharedWithYou: DefinitionLibraryRow[] = [];
        const fromPlugins: PluginLibraryRow[] = [];
        const bySection = new Map<string, DefinitionLibraryRow[]>();
        for (const row of rows) {
            if (!isVisible(row.key)) continue;
            if (row.group === 'fromPlugins') {
                fromPlugins.push(row);
                continue;
            }
            if (!('definition' in row)) continue;
            const assignedSectionId = sectionOf(row);
            if (assignedSectionId !== null) {
                const list = bySection.get(assignedSectionId);
                if (list === undefined) bySection.set(assignedSectionId, [row]);
                else list.push(row);
            } else if (row.group === 'sharedWithYou') {
                sharedWithYou.push(row);
            }
        }
        return { split: { sharedWithYou, fromPlugins }, rowsBySectionId: bySection };
    }, [isVisible, rows, sectionOf]);
    const sectioned = React.useMemo(() => workflowSections.sections.flatMap(section => {
        const members = rowsBySectionId.get(section.address.sectionId);
        return members && members.length > 0 ? [{ key: section.address.sectionId, title: resolveSessionSectionDisplayTitle(section.display), rows: members }] : [];
    }), [rowsBySectionId, workflowSections.sections]);
    const empty = visibleLibraryRows.length === 0 && sectioned.length === 0;
    // Group by Project reads the page's one project axis over the rows the shipped groups would list (scene 8 D3).
    const projectGroups = React.useMemo(() => props.groupBy !== 'project' ? null
        : groupWorkflowRowsByProject<WorkflowLibraryItem>([...visibleLibraryRows, ...split.sharedWithYou, ...split.fromPlugins],
            props.libraryView.projectsByWorkflow),
    [props.groupBy, props.libraryView.projectsByWorkflow, split, visibleLibraryRows]);
    const ownedDefinitions = React.useMemo(() => library.definitions.filter(row => row.access === 'owner'), [library.definitions]);
    const ownedKeys = React.useMemo(() => ownedDefinitions.map(row => row.definitionId), [ownedDefinitions]);
    const visibleKeys = React.useMemo(() => {
        const eligible = new Set(ownedKeys);
        return [...sectioned.flatMap(section => section.rows),
            ...(projectGroups ? projectGroups.flatMap(group => group.rows) : [...visibleLibraryRows, ...split.sharedWithYou])]
            .map(row => row.key).filter(key => eligible.has(key));
    }, [ownedKeys, projectGroups, sectioned, split.sharedWithYou, visibleLibraryRows]);
    const selection = useListMultiSelectionController({
        scopeKey: workflowSelectionScopeKey('workflowDefinition', props.libraryView.lifetime, props.libraryView.selectedSpaceId),
        visibleOrderedKeys: visibleKeys, eligibleKeys: ownedKeys,
    });
    const firstLoad = empty && props.libraryView.inventoryPending;
    const libraryFailed = empty && !firstLoad && library.status === 'failed' && !homeUnavailable;
    // The Account half failed while saved workflows show: said once, under the rows, so they never move.
    const accountFailed = accountWorkflows.status === 'failed' && !libraryFailed && !homeUnavailable;
    const libraryReadState = firstLoad ? <CollectionSkeletonRows count={3} /> : libraryFailed ? (
        <View style={collectionListStyles.stateLine}><SurfaceStateCard testID="workflows-column:library:failed" size="line" kind="error"
            title={library.failure?.title ?? t('workflows.loadFailedTitle')} reason={library.failure?.message ?? t('workflows.loadFailedBody')}
            action={{ label: t('workflows.retry'), onPress: library.retry, testID: 'workflows-column:library:failed:retry' }}
            accessibilitySemantics="alert" /></View>
    ) : null;
    // The list's frame, not its scroll content, holds the bar: it floats over the list's bottom while the rows scroll.
    return <CollectionRowSelectionScope store={selection}><DefinitionSelectionContext.Provider value={selection}>
        <View style={styles.selectionFrame}>
        <ItemList presentation="grouped" style={styles.definitionsList}>
        {homeUnavailable ? <View style={styles.freshness}><HomeReachabilityGate variant="line">{null}</HomeReachabilityGate></View> : null}
        {sectioned.map((section, sectionIndex) => <React.Fragment key={section.key}>
            <CollectionListGroupLabel testID={`workflows-column:group:section:${section.key}`} title={section.title}
                count={section.rows.length} first={sectionIndex === 0} />
            {section.rows.map((row, index) => <CollectionRowOrder key={row.key} followed={index < section.rows.length - 1}
                precedesSelected={section.rows[index + 1]?.key === selectedDefinitionId}>
                <ColumnRowWindow id={row.key} index={index} pinned={selectedDefinitionId === row.key}>
                    <ColumnDefinitionRow row={row} selected={selectedDefinitionId === row.key} href={row.openTarget.href} onOpen={openHref} />
                </ColumnRowWindow>
            </CollectionRowOrder>)}
        </React.Fragment>)}
        {projectGroups !== null && projectGroups.length > 0 ? <>
            {libraryReadState}
            {projectGroups.map((group, groupIndex) => <React.Fragment key={group.key}>
                <CollectionListGroupLabel testID={`workflows-column:group:project:${group.key}`} title={group.title}
                    count={group.rows.length} first={sectioned.length === 0 && groupIndex === 0} />
                {group.rows.map((row, index) => <CollectionRowOrder key={row.key} followed={index < group.rows.length - 1}
                    precedesSelected={projectRowSelected(group.rows[index + 1], selectedDefinitionId)}>
                    <ColumnRowWindow id={row.key} index={index} pinned={projectRowSelected(row, selectedDefinitionId)}>
                        {row.group === 'fromPlugins' ? (
                            <ColumnPluginRow row={row} selected={selectedDefinitionId === row.key} onOpen={openHref} />
                        ) : 'definition' in row ? (
                            <ColumnDefinitionRow row={row} selected={selectedDefinitionId === row.definition.definitionId}
                                href={row.openTarget.href} onOpen={openHref} />
                        ) : (
                            <ColumnAccountWorkflowEntry row={row} editor={accountEditor} />
                        )}
                    </ColumnRowWindow>
                </CollectionRowOrder>)}
            </React.Fragment>)}
            <WorkflowLibraryFreshness library={library} hasRows={library.definitions.length > 0} />
            {accountFailed ? <View style={styles.stale}>
                <SurfaceFreshnessLine testID="workflows-column:library:account-failed" tone="warning"
                    reason={t('workflows.triggers.section.accountLoadFailed')}
                    action={{ label: t('workflows.triggers.popover.tryAgain'), onPress: accountWorkflows.retry }} />
            </View> : null}
            {accountEditor.popover}
            <ColumnBuiltins selectedDefinitionId={selectedDefinitionId} isVisible={isVisible} />
        </> : <>
        <CollectionListGroupLabel testID="workflows-column:group:library" title={t('workflows.destination.sections.library')}
            {...(visibleLibraryRows.length > 0 ? { count: visibleLibraryRows.length } : {})} first={sectioned.length === 0} />
        {libraryReadState}
        {empty && !firstLoad && !libraryFailed && !accountFailed ? <EmptyState testID="workflows-column:library:empty"
            layout="line" title={t('workflows.destination.libraryEmpty')} /> : null}
        {visibleLibraryRows.map((row, index) => <CollectionRowOrder key={row.key} followed={index < visibleLibraryRows.length - 1}
            precedesSelected={libraryRowSelected(visibleLibraryRows[index + 1], selectedDefinitionId)}>
        <ColumnRowWindow id={row.key} index={index}
            pinned={libraryRowSelected(row, selectedDefinitionId)}>
            {'definition' in row ? (
                <ColumnDefinitionRow row={row}
                    selected={selectedDefinitionId === row.definition.definitionId}
                    href={row.openTarget.href} onOpen={openHref} />
            ) : (
                <ColumnAccountWorkflowEntry row={row} editor={accountEditor} />
            )}
        </ColumnRowWindow></CollectionRowOrder>)}
        <WorkflowLibraryFreshness library={library} hasRows={!empty} />
        {accountFailed ? <View style={styles.stale}>
            <SurfaceFreshnessLine testID="workflows-column:library:account-failed" tone="warning"
                reason={t('workflows.triggers.section.accountLoadFailed')}
                action={{ label: t('workflows.triggers.popover.tryAgain'), onPress: accountWorkflows.retry }} />
        </View> : null}
        {accountEditor.popover}
        {/* A retained link to another Home's trigger keeps that Home's own list and editor. */}
        {readSessionRouteServerId(params) ? (
            <React.Suspense fallback={null}>
                <LazyAccountTriggersSection answersLink={false} />
            </React.Suspense>
        ) : null}
        {split.sharedWithYou.length > 0 ? <>
            <CollectionListGroupLabel testID="workflows-column:group:sharedWithYou" title={t('workflows.destination.sections.sharedWithYou')}
                count={split.sharedWithYou.length} />
            {split.sharedWithYou.map((row, index) => <CollectionRowOrder key={row.key}
                followed={index < split.sharedWithYou.length - 1}
                precedesSelected={split.sharedWithYou[index + 1]?.key === selectedDefinitionId}>
            <ColumnRowWindow id={row.key}
                index={visibleLibraryRows.length + index} pinned={selectedDefinitionId === row.key}>
                <ColumnDefinitionRow row={row} testIDPrefix="workflows-column:shared"
                    selected={selectedDefinitionId === row.key} href={row.openTarget.href} onOpen={openHref} />
            </ColumnRowWindow></CollectionRowOrder>)}
        </> : null}
        <ColumnBuiltins selectedDefinitionId={selectedDefinitionId} isVisible={isVisible} />
        {split.fromPlugins.length > 0 ? <>
            <CollectionListGroupLabel testID="workflows-column:group:fromPlugins" title={t('workflows.plugins.fromPlugins')}
                count={split.fromPlugins.length} />
            {split.fromPlugins.map((row, index) => <CollectionRowOrder key={row.key}
                followed={index < split.fromPlugins.length - 1}
                precedesSelected={split.fromPlugins[index + 1]?.key === selectedDefinitionId}>
            <ColumnRowWindow id={row.key}
                index={visibleLibraryRows.length + split.sharedWithYou.length + index} pinned={selectedDefinitionId === row.key}>
                <ColumnPluginRow row={row} selected={selectedDefinitionId === row.key} onOpen={openHref} />
            </ColumnRowWindow></CollectionRowOrder>)}
        </> : null}
        </>}
        <SelectionActionBarReserve store={selection} />
        </ItemList>
        <WorkflowCollectionSelection kind="workflowDefinition" store={selection} rows={ownedDefinitions}
            lifetime={props.libraryView.lifetime} spaceId={props.libraryView.selectedSpaceId} />
        </View>
    </DefinitionSelectionContext.Provider></CollectionRowSelectionScope>;
});

/**
 * A column row's near-viewport window: the Library scales with the Account, so only rows near the column's
 * viewport are built. A pinned row (the open one, a deep-linked Account Workflow) stays built where it stands.
 */
function ColumnRowWindow(props: Readonly<{ id: string; index: number; pinned: boolean; children: React.ReactNode }>) {
    const rowHeight = HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight;
    return <CollectionRowSelectionWindow id={props.id} testID={`workflows-column:row-window:${props.id}`} pinned={props.pinned}
        estimatedTop={props.index * rowHeight} estimatedHeight={rowHeight}>{props.children}</CollectionRowSelectionWindow>;
}

type PluginLibraryRow = Extract<WorkflowLibraryItem, { group: 'fromPlugins' }>;
type DefinitionLibraryRow = Extract<WorkflowLibraryItem, { definition: unknown }>;

/** A saved or shared workflow's sidebar row: its name, what it uses, its state and trigger, its recent runs. */
const ColumnDefinitionRow = React.memo(function ColumnDefinitionRow(props: Readonly<{ row: DefinitionLibraryRow;
    selected: boolean; href: string; onOpen: (href: string) => void; testIDPrefix?: string }>) {
    const { row, href, onOpen } = props;
    const onPress = React.useCallback(() => onOpen(href), [onOpen, href]);
    const { definition } = row;
    const selection = React.useContext(DefinitionSelectionContext);
    const multiSelection = React.useMemo(
        () => (selection && definition.access === 'owner' ? { store: selection, key: row.key } : undefined),
        [definition.access, row.key, selection],
    );
    return <WorkflowColumnRow row={row} title={formatWorkflowDefinitionLibraryTitle(definition)}
        fallbackLine={definition.contentStatus === 'unavailable'
            ? formatWorkflowDefinitionContentUnavailableReason(definition.contentUnavailableReason) : null}
        href={`/workflows/${encodeURIComponent(definition.definitionId)}`}
        testID={`${props.testIDPrefix ?? 'workflows-column:library'}:${definition.definitionId}`}
        multiSelection={multiSelection}
        selected={props.selected} onPress={onPress} />;
});

const ColumnPluginRow = React.memo(function ColumnPluginRow(props: Readonly<{
    row: PluginLibraryRow;
    selected: boolean;
    onOpen: (href: string) => void;
}>) {
    const { row, onOpen } = props;
    const href = `/workflows/${encodeURIComponent(row.key)}`;
    const onPress = React.useCallback(() => onOpen(href), [href, onOpen]);
    return <WorkflowColumnRow row={row} title={row.plugin.title} fallbackLine={row.plugin.description ?? null}
        href={href} testID={`workflows-column:plugin:${row.key}`}
        selected={props.selected} onPress={onPress} />;
});

/**
 * An Account Workflow's Library entry: its settings anchor around the row, re-rendered only when the row changes.
 * A `?trigger=` link opens on `/workflows`, whose Library home answers it; the column beside it never opens a
 * second popover for the same link (R13 M12).
 */
const ColumnAccountWorkflowEntry = React.memo(function ColumnAccountWorkflowEntry(props: Readonly<{ row: AccountWorkflowLibraryRow;
    editor: ReturnType<typeof useAccountWorkflowEditor> }>) {
    const { row } = props;
    const renderRow = React.useCallback((open: () => void) => <WorkflowColumnRow row={row} title={row.name}
        testID={`workflows-column:library:${row.key}`} selected={false}
        dimmed={isAccountWorkflowOff(row) && !isAccountWorkflowReviewRequired(row)} onPress={open} />, [row]);
    return <AccountWorkflowRowAnchor row={row} editor={props.editor}>{renderRow}</AccountWorkflowRowAnchor>;
});

/**
 * The column's Built-in group (07 S1, lab `convo-N7`): the same navigation row as Library, mark and name
 * only. Run now and Choose a session… stay on each built-in's page and on the library home, so the
 * column carries one row anatomy and never repeats the home's description.
 */
function ColumnBuiltins(props: Readonly<{ selectedDefinitionId: string | null; isVisible: (key: string) => boolean }>) {
    const router = useRouter();
    // Built-ins narrow with the space and search like every other row (R8-7); none left, no group.
    const entries = getBuiltinWorkflowCatalogV1().filter((entry) => props.isVisible(entry.id));
    if (entries.length === 0) return null;
    return <>
        <CollectionListGroupLabel testID="workflows-column:group:builtin" title={t('workflows.page.blocks.builtin')} count={entries.length} />
        <CollectionRows>
            {entries.map((entry) => {
                const href = createWorkflowDefinitionRoute(entry.id);
                return <CollectionNavigationRow key={entry.id} href={href} testID={`workflows-column:builtin:${entry.id}`}
                    rowRole="item"
                    title={tLoose(entry.titleKey)} icon={<WorkflowBuiltinMark icon={entry.icon} />} selected={props.selectedDefinitionId === entry.id}
                    onPress={() => router.push(href as never)} />;
            })}
        </CollectionRows>
    </>;
}

const styles = StyleSheet.create((theme) => ({
    column: { flex: 1, minHeight: 0 },
    views: { paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.rowInset, paddingBottom: HAPPIER_COLLECTION_LIST_METRICS.groupLabelFirstPaddingTop,
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    // As the destination's page (a phone), the switch sits on the page sheets' edge, not the column's row inset.
    viewsOnPage: { paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx },
    /** The page form's head keeps no page-end padding of its own: the views' content follows it. */
    pageHead: { paddingBottom: 0 },
    pageRuns: { flex: 1, paddingBottom: 0 },
    // The strip is already on the column's edge: the line and pills start where the title does.
    eventsHead: { gap: theme.space.s4, paddingTop: theme.space.s4 },
    eventsPageHead: { paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx, paddingTop: theme.space.s12, gap: theme.space.s4 },
    // Under the page's large title, the same gap the Inbox's tabs keep (lab `phone-P4`).
    viewsUnderPageTitle: { paddingTop: theme.space.s8, paddingBottom: 0 },
    viewTabs: { flex: 1, minWidth: 0 },
    definitionsList: { backgroundColor: 'transparent' },
    selectionFrame: { flex: 1, minHeight: 0 },
    // The switch's one place in both views: the band under the title, ending the row the spaces strip
    // leads (Definitions) or alone at the row's end (Runs). The title row's width never decides where it sits.
    viewBand: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    // The band packs from the title's leading text edge, like every column's (SHELL-ACCEPT-1117): the switch follows the strip.
    viewBandStrip: { paddingTop: theme.space.s4, minWidth: 0 },
    grow: { flexGrow: 1 },
    // The state line already stands on the column rows' text edge (the column's row scope): no second inset of its own.
    freshness: { paddingBottom: HAPPIER_COLLECTION_LIST_METRICS.groupLabelFirstPaddingTop },
    // The column's row inset, so the line's edges sit on the rows' edges.
    stale: { paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.rowInset, paddingTop: theme.space.s4 },
    // A column section's state is the one in-list state line, on the rows' content edge.
}));

/** Whether main holds the Runs table itself (`/workflows/runs`), not one open run. */
function isRunsTablePath(pathname: string): boolean {
    return /^\/workflows\/runs\/?$/.test(pathname);
}

/** The run a `/workflows/runs/<id>` route has open, for its row's selection. */
function readOpenWorkflowRun(pathname: string): string | null {
    const match = /^\/workflows\/runs\/([^/?#]+)/.exec(pathname);
    return match ? decodeURIComponent(match[1]!) : null;
}

/** Runs as the destination's page (no shell column): the run space, search and filters, then the rows. */
const WorkflowsColumnRunsPage = React.memo(function WorkflowsColumnRunsPage(props: Readonly<{ pathname: string; active: boolean }>) {
    const presented = useLayoutPresentationActive();
    const runs = useWorkflowRunCollection(presented && props.active);
    const header = useWorkflowRunCollectionHeader(runs, 'workflows-page-runs-space', 'section');
    return <>
        <View style={styles.eventsPageHead}>
            <View style={styles.viewBand}>{header.titleControl}<View style={styles.grow} />{header.filterButton}</View>
            {header.strip}
            {header.conditionRow}
            {header.overlays}
        </View>
        {/* What needs the person and the fleet's slots lead a phone's Runs too (lab queue-A-live-390). */}
        <WorkflowRunsColumnRows model={runs} selectedRunId={readOpenWorkflowRun(props.pathname)} testIDPrefix="workflows-page:runs"
            lead={<WorkflowRunsNowForCollection model={runs} />} />
    </>;
});

/** Whether a row of a project group is the open one: a plugin workflow by its key, the others as Library rows. */
function projectRowSelected(row: WorkflowLibraryItem | undefined, selectedDefinitionId: string | null): boolean {
    if (row === undefined) return false;
    return row.group === 'fromPlugins' ? selectedDefinitionId === row.key : libraryRowSelected(row, selectedDefinitionId);
}

/** Whether a Library row is the open one: its definition's page. An Account Workflow opens a popover, never a page. */
function libraryRowSelected(
    row: Readonly<{ definition: Readonly<{ definitionId: string }> }> | Readonly<{ accountTrigger: Readonly<{ automationId: string }> }> | undefined,
    selectedDefinitionId: string | null,
): boolean {
    if (row === undefined) return false;
    return 'definition' in row && selectedDefinitionId === row.definition.definitionId;
}
