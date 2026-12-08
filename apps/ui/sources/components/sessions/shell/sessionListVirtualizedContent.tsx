import React from 'react';
import { Platform, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ViewToken } from 'react-native';
import { VirtualizedList } from '@/components/ui/lists/virtualized/VirtualizedList';
import type { VirtualizedListRef } from '@/components/ui/lists/virtualized/virtualizedListTypes';
import { PluginUiScrollActivityProvider } from '@happier-dev/plugin-ui/advanced';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { createNearViewportTracker } from '@/components/widgets/nearViewport';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { t, type TranslationKey } from '@/text';
import { HAPPIER_COLLECTION_LIST_METRICS } from '@happier-dev/plugin-ui/presentation';
import { isScheduledWorkflowGroupShown, type ScheduledWorkflowRowsRead } from '@/components/workflows/triggers/ScheduledWorkflowSection';
import { useFailureExplainedByUnreachableHome } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { useMarkLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { usePhoneTabNavRow } from '@/components/navigation/shell/phoneTabNavRow';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

import { SessionsListHeader } from './sessionListChrome';
import { NewSessionDraftsSection } from './NewSessionDraftsSection';
import { SessionListFirstGroupContext } from './SessionListGroup';
import { SessionListViewEmptyState } from './SessionListViewEmptyState';
import { SessionListSkeletonRows } from './SessionListSkeletonRows';
import type { SessionListQueryPresentation } from '@/sync/domains/session/listing/sessionListIndexPresentation';
import type { SessionListViewContext, SessionListViewFilters } from './search/sessionListViewFilters';
import { SESSION_LIST_SUPPORTING_SECTIONS_NODE, type SessionListVirtualizedNode } from './sessionListVirtualizedNodes';
import { SessionListHeaderFrame, type RegisterSessionListTreeRowBounds, type UnregisterSessionListTreeRowBounds } from './SessionListHeaderFrame';
import type { SessionListLayoutChoice } from '@/sync/domains/session/listing/sessionListLayout';
import { hasPendingSessionListLayoutFlight, playSessionListLayoutFlight } from './sessionListLayoutFlight';

const NO_HOMES: readonly string[] = Object.freeze([]);
export { SESSION_LIST_SUPPORTING_SECTIONS_NODE, type SessionListVirtualizedNode } from './sessionListVirtualizedNodes';

type SessionListScrollEvent = Readonly<{
    nativeEvent?: Readonly<{
        contentOffset?: Readonly<{ y?: number }>;
    }>;
}>;

type SessionListLayoutEvent = Readonly<{
    nativeEvent?: Readonly<{
        layout?: Readonly<{ y?: number; height?: number }>;
    }>;
}>;

const WEB_LIST_SCROLL_EVENT_THROTTLE_MS = 32;
/**
 * Rows grow and shrink with what they say (Lines 2 and 3, owner D3 11-19): a row changing height above the viewport
 * keeps what is on screen in place. Data changes are not anchored, so new work arriving at the top shows as before.
 */
const SESSION_LIST_MAINTAIN_VISIBLE_CONTENT_POSITION = Object.freeze({ size: true, data: false });
const NATIVE_LIST_SCROLL_EVENT_THROTTLE_MS = 16;
// Row taps must work while the session-search keyboard is open ('handled'), and a
// deliberate list drag dismisses it. Interactive dismissal is iOS-only behaviour.
const SESSION_LIST_KEYBOARD_DISMISS_MODE = Platform.OS === 'ios' ? 'interactive' : 'on-drag';

const sessionListNodeKeyExtractor = (item: SessionListVirtualizedNode): string => item.id;
const ignoreTreeRowBounds = () => {};

type SessionListSupportingSectionsProps = Readonly<{
    rowDensity: SessionListRowDensity;
    showDrafts?: boolean;
    first: boolean;
    scheduledSection?: React.ReactNode;
    scheduledShown: boolean;
    viewContext?: SessionListViewContext;
}>;
const SessionListSupportingSectionsContext = React.createContext<SessionListSupportingSectionsProps>({
    rowDensity: 'default', first: false, scheduledShown: false,
});

/**
 * Whether Scheduled or Drafts lead the list. Mounted header cells read it through context, because the virtualizer
 * keeps their render until their own item changes: a closure value would leave the first group label spaced as if it
 * opened the column after Drafts appeared (owner 2026-11-16, r2 item 3: Drafts → Sessions stood 32 instead of 40).
 */
const SessionListLeadingSectionsShownContext = React.createContext(false);

/** A group header's place: it opens the column only while nothing leads it. */
function SessionListLeadingGroupScope(props: Readonly<{ children: React.ReactNode }>) {
    const leadingSectionsShown = React.useContext(SessionListLeadingSectionsShownContext);
    return <SessionListFirstGroupContext.Provider value={!leadingSectionsShown}>{props.children}</SessionListFirstGroupContext.Provider>;
}

const SessionListSupportingSections = React.memo(function SessionListSupportingSections() {
    // Legend retains this fixed-key cell when only parent render props change.
    // Transport current slot props here without invalidating any entity cell.
    const props = React.useContext(SessionListSupportingSectionsContext);
    // The column's first group sits just under its header; whichever leading group draws decides it,
    // from the read that draws it rather than from its measured layout.
    return (
        <>
            <SessionListFirstGroupContext.Provider value={props.first}>
                {props.scheduledSection}
            </SessionListFirstGroupContext.Provider>
            {props.showDrafts !== false ? (
                <SessionListFirstGroupContext.Provider value={props.first && !props.scheduledShown}>
                    <NewSessionDraftsSection
                        density={props.rowDensity}
                        viewContext={props.viewContext}
                    />
                </SessionListFirstGroupContext.Provider>
            ) : null}
        </>
    );
});

export const SESSION_LIST_FILTERED_NO_RESULTS_MESSAGE_KEY = 'directSessions.browseNoSearchResults' satisfies TranslationKey;

/**
 * The ordinary (non-query) list narrowed by its header filters to nothing: the same one quiet line the
 * query states use, so a search that finds nothing says so instead of leaving bare group headers.
 */
export function SessionListFilteredNoResultsMessage(props: Readonly<{
    message?: TranslationKey;
}>) {
    return (
        <View accessibilityLiveRegion="polite" testID="session-list-filtered-no-results">
            <EmptyState
                layout="line"
                title={t(props.message ?? SESSION_LIST_FILTERED_NO_RESULTS_MESSAGE_KEY)}
            />
        </View>
    );
}

export type SessionListRowDensity = 'default' | 'compact' | 'minimal';

/**
 * Layout owns the pool's structural height class on the node. Row-body view
 * models carry content, not adjacency: changing a group boundary must not
 * invalidate an unchanged Session body. Keep the existing tail/body pool
 * names independent of those content subscriptions.
 */
function getSessionListNodeType(node: SessionListVirtualizedNode, rowDensity: SessionListRowDensity): string {
    if (node.kind === 'supporting_sections') return 'supporting_sections';
    if (node.kind === 'workflow_run') {
        return `workflow_run:${rowDensity}:${node.isGroupTail === true ? 'tail' : 'body'}`;
    }
    if (node.kind === 'session') {
        const heightClass = node.isGroupTail === true
            ? 'tail'
            : 'body';
        return `session:${rowDensity}:${heightClass}`;
    }
    if (node.kind === 'header' && node.headerKind) {
        return `header:${node.headerKind}`;
    }
    return 'header';
}

/**
 * Where Legend places a cell it has not measured yet (a group or rows that arrive after the list first
 * painted): start with the surface's row estimate and the group label's own metrics. Session rows measure
 * their intrinsic height once their details resolve. The supporting cell often reserves nothing.
 */
const SESSION_LIST_GROUP_LABEL_ESTIMATE_PX = HAPPIER_COLLECTION_LIST_METRICS.groupLabelPaddingTop
    + HAPPIER_COLLECTION_LIST_METRICS.groupLabelHeight + HAPPIER_COLLECTION_LIST_METRICS.groupLabelPaddingBottom;
function estimateSessionListNodeSize(node: SessionListVirtualizedNode, rowHeight: number): number {
    if (node.kind === 'supporting_sections') return 0;
    if (node.kind === 'header') return SESSION_LIST_GROUP_LABEL_ESTIMATE_PX;
    return rowHeight;
}

export const SessionListVirtualizedContent = React.memo(function SessionListVirtualizedContent(props: Readonly<{
    listRef?: React.Ref<VirtualizedListRef>;
    leading?: React.ReactNode;
    emptyBody?: React.ReactNode;
    nodes: ReadonlyArray<SessionListVirtualizedNode>;
    rowDensity?: SessionListRowDensity;
    rowHeight: number;
    safeAreaBottom: number;
    renderItem: (params: { item: SessionListVirtualizedNode; index: number }) => React.ReactElement | null;
    rowExtraData: unknown;
    onRegisterTreeRowBounds?: RegisterSessionListTreeRowBounds;
    onUnregisterTreeRowBounds?: UnregisterSessionListTreeRowBounds;
    onScroll?: (event: SessionListScrollEvent) => void;
    onScrollBeginDrag?: () => void;
    onScrollEndDrag?: () => void;
    onMomentumScrollBegin?: () => void;
    onMomentumScrollEnd?: () => void;
    onEndReached?: () => void;
    nativeRefreshControl?: React.ReactElement;
    onViewableItemsChanged?: (info: { viewableItems: ViewToken[] }) => void;
    viewabilityConfig?: Readonly<{
        itemVisiblePercentThreshold?: number;
        minimumViewTime?: number;
        viewAreaCoveragePercentThreshold?: number;
        waitForInteraction?: boolean;
    }>;
    onLayout?: (event: SessionListLayoutEvent) => void;
    /** The reader's retained place, where a remounted list starts (`useSessionListScrollRetention`). */
    initialScrollOffset?: number;
    onContentSizeChange?: (width: number, height: number) => void;
    onStopScrollEventPropagationOnWeb: (event: any) => void;
    filteredNoResultsMessage?: TranslationKey;
    queryPresentationState?: Readonly<{
        presentation: SessionListQueryPresentation;
        visibleSessionCount: number;
        selectedHomeServerIds?: readonly string[];
        filters: SessionListViewFilters;
        defaults: SessionListViewFilters;
        viewContext: SessionListViewContext;
        includeInactive: boolean;
        hasHiddenInactiveSessions: boolean;
        onRetry: () => void;
        onLoadMore: () => void;
        onClearFilters: () => void;
        onBrowseAllAccessible: () => void;
        onShowInactive: () => void;
    }>;
    /** Qualified corpus context remains available even when no empty/query presentation is mounted. */
    viewContext?: SessionListViewContext;
    showDrafts?: boolean;
    showReminders?: boolean;
    /** The global, live Work sidebar alone demands Account upcoming work. */
    scheduledSection?: React.ReactNode;
    /** The read that draws `scheduledSection`: whether it leads the groups, and the list presents once it first settles. */
    scheduledRead?: ScheduledWorkflowRowsRead;
    /** The layout these nodes draw; a Projects ↔ Recent choice glides once it commits (web). */
    layout?: SessionListLayoutChoice;
}>) {
    // The SessionsList viewport owns preferred page width versus a filled Run column.
    // Rows fill that viewport; a second cap here would silently narrow only their sheet.
    const contentContainerStyle = React.useMemo(() => ({
        paddingBottom: props.safeAreaBottom + 128,
    }), [props.safeAreaBottom]);
    // A FlatList rejects a new `onViewableItemsChanged` for its whole lifetime ("Changing
    // onViewableItemsChanged on the fly is not supported"), so the list gets one function per list
    // instance that forwards to the caller's current handler. It lives in a ref, not a `useCallback`:
    // Fast Refresh discards hook memo caches on every edit, and a new callback would crash the list.
    const onViewableItemsChangedRef = React.useRef(props.onViewableItemsChanged);
    onViewableItemsChangedRef.current = props.onViewableItemsChanged;
    const viewableItemsChangedForwarderRef = React.useRef<((info: { viewableItems: ViewToken[] }) => void) | null>(null);
    if (viewableItemsChangedForwarderRef.current === null) {
        viewableItemsChangedForwarderRef.current = (info) => {
            onViewableItemsChangedRef.current?.(info);
        };
    }
    const handleViewableItemsChanged = viewableItemsChangedForwarderRef.current;
    // Same lifetime rule for the config (compared deeply): keep the first one this list received.
    const viewabilityConfigRef = React.useRef(props.viewabilityConfig);
    const viewabilityConfig = viewabilityConfigRef.current;
    const rowDensity: SessionListRowDensity = props.rowDensity ?? 'default';
    // Archived is reached from the list title's scope menu, not from a card after the rows.
    const footerComponent = React.useMemo(() => (
        props.emptyBody ?? (props.queryPresentationState ? (
            <SessionListViewEmptyState {...props.queryPresentationState} rowHeight={props.rowHeight} />
        ) : props.filteredNoResultsMessage ? (
            <SessionListFilteredNoResultsMessage message={props.filteredNoResultsMessage} />
        ) : null)
    ), [props.emptyBody, props.filteredNoResultsMessage, props.queryPresentationState]);
    // Scheduled/Drafts precede only ordinary groups; Scheduled comes from its owner, so the first frame already
    // spaces the groups, and Drafts stay measured. The recovery-key reminder is a block of the list header, spaced by
    // the header's own rhythm: the group after it still opens the column (owner 2026-11-10: equal space above and below).
    const scheduledRead = props.scheduledRead;
    // A section handed without its read (a fixed element) is drawn as given.
    const scheduledShown = scheduledRead ? isScheduledWorkflowGroupShown(scheduledRead) : props.scheduledSection != null;
    const [draftsShown, setDraftsShown] = React.useState(false);
    const leadingSectionsShown = scheduledShown || draftsShown;
    const leadingRef = React.useRef<View>(null);
    const hasLeading = props.leading != null;
    // The leading header starts at the top of the vertical scroll content.
    const headerViewport = React.useMemo(() => hasLeading ? createNearViewportTracker({
        quantum: PAGE_ROW_TOUCH_MIN_HEIGHT_PX,
        initialViewportHeight: 0,
        overscan: false,
        readContentNode: () => leadingRef.current,
    }) : null, [hasLeading]);
    const onScroll = React.useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
        headerViewport?.onScroll(event);
        props.onScroll?.(event);
    }, [headerViewport, props.onScroll]);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        headerViewport?.onLayout(event);
        props.onLayout?.(event);
    }, [headerViewport, props.onLayout]);
    const headerComponent = React.useMemo(() => (
        hasLeading || props.showReminders !== false ? (
            <>
                {headerViewport ? (
                    <PluginUiScrollActivityProvider tracker={headerViewport}>
                        <View ref={leadingRef} collapsable={false} onLayout={headerViewport.invalidateLayout}>
                            {props.leading}
                        </View>
                    </PluginUiScrollActivityProvider>
                ) : null}
                {props.showReminders !== false ? <SessionsListHeader /> : null}
            </>
        ) : null
    ), [hasLeading, headerViewport, props.leading, props.showReminders]);
    const handleSupportingLayout = React.useCallback((event: LayoutChangeEvent) => {
        const sections = event.nativeEvent.layout.height > 0;
        setDraftsShown(previous => previous === sections ? previous : sections);
    }, []);
    // One element per registration pair: the cell reads its facts from the context below, so a parent
    // render that changed nothing about the cell must hand Legend the same element and redraw nothing.
    const onRegisterTreeRowBounds = props.onRegisterTreeRowBounds ?? ignoreTreeRowBounds;
    const onUnregisterTreeRowBounds = props.onUnregisterTreeRowBounds ?? ignoreTreeRowBounds;
    const supportingCell = React.useMemo(() => (
        <SessionListHeaderFrame
            treeRowId={SESSION_LIST_SUPPORTING_SECTIONS_NODE.id}
            onRegisterTreeRowBounds={onRegisterTreeRowBounds}
            onUnregisterTreeRowBounds={onUnregisterTreeRowBounds}
            onLayout={handleSupportingLayout}>
            <SessionListSupportingSections />
        </SessionListHeaderFrame>
    ), [handleSupportingLayout, onRegisterTreeRowBounds, onUnregisterTreeRowBounds]);
    const renderItem = (params: { item: SessionListVirtualizedNode; index: number }) => {
        if (params.item.kind === 'supporting_sections') return supportingCell;
        const rendered = props.renderItem(params);
        // Each occurrence carries its node id, which a Session keeps across layouts, for the layout glide.
        const row = Platform.OS === 'web' && rendered
            ? <View {...{ dataSet: { sessionListFlight: params.item.id } }}>{rendered}</View>
            : rendered;
        return params.item.kind === 'header' && params.item.headerKind !== 'attention' && params.item.headerKind !== 'working'
            ? <SessionListLeadingGroupScope>{row}</SessionListLeadingGroupScope>
            : row;
    };
    // As with viewability above, the virtualizer gets one forwarding function
    // for this mounted list, while support-slot and caller facts stay current.
    const currentRenderItemRef = React.useRef(renderItem);
    currentRenderItemRef.current = renderItem;
    const renderItemForwarderRef = React.useRef<typeof renderItem | null>(null);
    if (renderItemForwarderRef.current === null) {
        renderItemForwarderRef.current = (params) => currentRenderItemRef.current(params);
    }
    const getNodeType = React.useCallback(
        (node: SessionListVirtualizedNode) => getSessionListNodeType(node, rowDensity),
        [rowDensity],
    );
    const rowHeight = props.rowHeight;
    const getEstimatedNodeSize = React.useCallback(
        (node: SessionListVirtualizedNode) => estimateSessionListNodeSize(node, rowHeight),
        [rowHeight],
    );
    const firstSupportingGroup = props.nodes[0]?.kind === 'supporting_sections';
    const supportingSectionsValue = React.useMemo<SessionListSupportingSectionsProps>(() => ({
        rowDensity, showDrafts: props.showDrafts, scheduledSection: props.scheduledSection, scheduledShown,
        viewContext: props.viewContext, first: firstSupportingGroup,
    }), [firstSupportingGroup, props.scheduledSection, scheduledShown, props.showDrafts, props.viewContext, rowDensity]);
    // One presentation per list: until upcoming work first answers, the list's shared loading rows stand in,
    // so Scheduled never lands above rows already on screen. A later refresh keeps the presented list.
    const presentedRef = React.useRef(false);
    const awaitingScheduled = !presentedRef.current && scheduledRead?.available === true && scheduledRead.status === 'loading';
    // A Home that cannot be reached will not answer either: its kept rows stand under the column's one line instead
    // of loading rows that never resolve (WAVE-ACCEPT-1117C).
    const scheduledUnanswerable = useFailureExplainedByUnreachableHome(
        awaitingScheduled && scheduledRead?.serverId ? [scheduledRead.serverId] : NO_HOMES);
    if (!awaitingScheduled || scheduledUnanswerable) presentedRef.current = true;
    const awaitingFirstComposition = !presentedRef.current;
    const phoneTabShell = usePhoneTabNavRow() !== null;
    const presented = useLayoutPresentationActive();
    useMarkLaunchDestinationBodyMounted(phoneTabShell && presented && !awaitingFirstComposition
        && props.queryPresentationState?.presentation.kind !== 'initial_loading');
    const isWeb = Platform.OS === 'web';
    // Plays the captured glide once the nodes of the chosen layout are committed and laid out.
    React.useLayoutEffect(() => {
        if (!isWeb || !props.layout || !hasPendingSessionListLayoutFlight()) return;
        const layout = props.layout;
        const frame = requestAnimationFrame(() => playSessionListLayoutFlight(layout));
        return () => cancelAnimationFrame(frame);
    }, [isWeb, props.layout, props.nodes]);
    if (awaitingFirstComposition) return <SessionListSkeletonRows rowHeight={rowHeight} />;
    return (
        <SessionListSupportingSectionsContext.Provider value={supportingSectionsValue}>
        <SessionListLeadingSectionsShownContext.Provider value={leadingSectionsShown}>
        <SessionListFirstGroupContext.Provider value={true}>
        <VirtualizedList
            ref={props.listRef as React.Ref<VirtualizedListRef>}
            data={props.nodes as any}
            renderItem={renderItemForwarderRef.current}
            extraData={props.rowExtraData}
            keyExtractor={sessionListNodeKeyExtractor}
            getItemType={getNodeType as any}
            getEstimatedItemSize={getEstimatedNodeSize as any}
            contentContainerStyle={contentContainerStyle as any}
            onScroll={headerViewport ? onScroll : props.onScroll}
            onScrollBeginDrag={props.onScrollBeginDrag}
            onScrollEndDrag={props.onScrollEndDrag}
            onMomentumScrollBegin={props.onMomentumScrollBegin}
            onMomentumScrollEnd={props.onMomentumScrollEnd}
            onEndReached={props.onEndReached}
            onEndReachedThreshold={0.4}
            maintainVisibleContentPosition={SESSION_LIST_MAINTAIN_VISIBLE_CONTENT_POSITION}
            refreshControl={isWeb ? undefined : props.nativeRefreshControl}
            webScrollHandlers={isWeb
                ? ({
                    onWheel: props.onStopScrollEventPropagationOnWeb,
                    onTouchMove: props.onStopScrollEventPropagationOnWeb,
                })
                : undefined}
            onViewableItemsChanged={handleViewableItemsChanged as any}
            viewabilityConfig={viewabilityConfig as any}
            onLayout={headerViewport ? onLayout : props.onLayout}
            initialScrollOffset={props.initialScrollOffset}
            onContentSizeChange={props.onContentSizeChange}
            scrollEventThrottle={isWeb ? WEB_LIST_SCROLL_EVENT_THROTTLE_MS : NATIVE_LIST_SCROLL_EVENT_THROTTLE_MS}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={SESSION_LIST_KEYBOARD_DISMISS_MODE}
            ListHeaderComponent={headerComponent as any}
            ListFooterComponent={footerComponent as any}
            // Session rows carry drag state, images, menus, and focus. Keep
            // recycling off until those local-state seams have been audited.
            recycleItems={false}
        />
        </SessionListFirstGroupContext.Provider>
        </SessionListLeadingSectionsShownContext.Provider>
        </SessionListSupportingSectionsContext.Provider>
    );
});
