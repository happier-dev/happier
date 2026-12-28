import * as React from 'react';
import {
    LegendList,
    type LegendListProps,
    type LegendListRef,
} from '@legendapp/list/react-native';
import { Platform, StyleSheet, type ViewStyle } from 'react-native';

import { HappierColumnScrollHeadContext, useHappierColumnScrollHead } from '@happier-dev/plugin-ui/presentation';
import { useLayoutPresentationActive, usePresentedValue } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { flattenWebStyle } from '@/utils/web/flattenWebStyle';
import {
    COLUMN_HEAD_ITEM_COUNT,
    COLUMN_HEAD_STICKY_INDICES,
    createColumnHeadItem,
    shiftColumnHeadIndexFunctions,
    type ColumnHeadItem,
} from '../columnHeadItems';
import { normalizeVirtualizedListProps } from '../normalizeVirtualizedListProps';
import type {
    VirtualizedListProps,
    VirtualizedListRef,
    VirtualizedListRenderItemInfo,
} from '../virtualizedListTypes';

/** The class Legend's web runtime gives its scroll content (header, cell container, footer). */
const LEGEND_LIST_CONTENT_CONTAINER_CLASS = 'legend-list-content-container';

const LEGEND_LIST_WEB_FILL_STYLE = {
    flex: 1,
    minHeight: 0,
    width: '100%',
} as const;

const LEGEND_LIST_WEB_CELL_STYLE: React.CSSProperties = {
    display: 'contents',
};

// Legend hides a scrollbar with `::-webkit-scrollbar` rules, which a browser ignores once the page sets
// `scrollbar-width` (theme.css does, for every element).
const LEGEND_LIST_WEB_NO_SCROLLBAR_STYLE = { scrollbarWidth: 'none' } as ViewStyle;

// RN-web's public StyleSheet is also its DOM resolver; React Native's type
// declaration omits that web-only call signature. Flatten first so registered
// styles resolve to inline CSS rather than classes Legend cannot attach here.
const resolveWebStyle = StyleSheet as unknown as (
    style: ViewStyle,
) => readonly [className: string, inlineStyle: React.CSSProperties | undefined];

function resolveLegendWebContentStyle(style: ViewStyle): React.CSSProperties | undefined {
    const inlineStyle = resolveWebStyle(style)[1];
    if (!inlineStyle) return inlineStyle;

    // Legend also reads these CSS dimensions for numeric scroll/item geometry.
    // RN-web emits pixel strings; React DOM accepts equivalent numeric pixels.
    for (const property of ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'gap', 'rowGap', 'columnGap'] as const) {
        const value = inlineStyle[property];
        if (typeof value === 'string' && value.endsWith('px')) {
            const pixels = Number(value.slice(0, -2));
            if (Number.isFinite(pixels)) inlineStyle[property] = pixels;
        }
    }
    // Legend sizes this plain element `min-height: 100%`. Content-box would add the padding on top of
    // the viewport, so a list shorter than its viewport could still scroll by exactly its padding and
    // push its first row under the header. Border-box is what a native ScrollView content container means.
    inlineStyle.boxSizing = 'border-box';
    return inlineStyle;
}

/**
 * Legend List backend — the one list runtime on every platform.
 * `clearMeasurementCache` maps to Legend's `clearCaches`; Legend's imperative
 * scroll methods are async (`Promise<void>`), surfaced as-is through the ref.
 */
function LegendListBackendInner<T>(
    props: VirtualizedListProps<T>,
    ref: React.ForwardedRef<VirtualizedListRef>,
): React.ReactElement {
    const { shared, virtualization } = normalizeVirtualizedListProps(props);
    // A navigation column's head (`HappierCollectionList` offering its title row): the column's one vertical list on the
    // web draws it among its items, the title row pinned at the top and its further lines scrolling with the rows.
    const presented = useLayoutPresentationActive();
    const columnHead = useHappierColumnScrollHead(Platform.OS === 'web' && shared.horizontal !== true && presented);
    const columnHeadShiftRef = React.useRef(0);
    columnHeadShiftRef.current = columnHead ? COLUMN_HEAD_ITEM_COUNT : 0;
    // Legend owns fixed sizing through `getFixedItemSize` and clipping through
    // its recycler. It also forwards unknown web props to its DOM scroll owner,
    // so FlatList-only props are consumed here. Native ScrollView lifecycle
    // handlers remain forwarded on native, where they are valid contracts.
    const {
        getItemLayout: _flatListGetItemLayout,
        initialNumToRender: _flatListInitialNumToRender,
        keyboardShouldPersistTaps,
        keyboardDismissMode,
        nestedScrollEnabled,
        maxToRenderPerBatch: _flatListMaxToRenderPerBatch,
        disableVirtualization: _flatListDisableVirtualization,
        nativeID,
        onContentSizeChange,
        onMomentumScrollBegin,
        onScrollEndDrag,
        onScrollToIndexFailed: _flatListOnScrollToIndexFailed,
        removeClippedSubviews: _flatListRemoveClippedSubviews,
        testID,
        windowSize: _flatListWindowSize,
        contentContainerStyle,
        style,
        webScrollHandlers,
        retainedItemKeys,
        itemsRole,
        ...legendShared
    } = shared;
    const legendContentContainerStyle = React.useMemo(() => (
        Platform.OS === 'web' && contentContainerStyle
            ? resolveLegendWebContentStyle(flattenWebStyle(contentContainerStyle) ?? {})
            : contentContainerStyle
    ), [contentContainerStyle]);
    const hidesScrollbar = (legendShared.horizontal ? legendShared.showsHorizontalScrollIndicator
        : legendShared.showsVerticalScrollIndicator) === false;
    const platformIdentityAndKeyboardProps = Platform.OS === 'web'
        ? {
            'data-testid': testID,
            id: nativeID,
        }
        : {
            keyboardShouldPersistTaps,
            nativeID,
            testID,
        };
    const nativeScrollLifecycleHandlers = Platform.OS === 'web'
        ? {}
        : {
            keyboardDismissMode,
            nestedScrollEnabled,
            onContentSizeChange,
            onMomentumScrollBegin,
            onScrollEndDrag,
        };
    const innerRef = React.useRef<LegendListRef | null>(null);
    const [focusedItemKey, setFocusedItemKey] = React.useState<string | null>(null);

    React.useImperativeHandle(ref, (): VirtualizedListRef => ({
        scrollToIndex: (params) => innerRef.current?.scrollToIndex({ ...params, index: params.index + columnHeadShiftRef.current }),
        scrollToOffset: (params) => innerRef.current?.scrollToOffset(params),
        scrollToEnd: (params) => innerRef.current?.scrollToEnd(params),
        getScrollableNode: () => innerRef.current?.getScrollableNode(),
        getNativeScrollRef: () => innerRef.current?.getNativeScrollRef(),
        clearMeasurementCache: (options) => innerRef.current?.clearCaches(options),
        getState: () => innerRef.current?.getState(),
    }), []);

    // The web runtime publishes virtual extents through its state listeners rather than the native
    // ScrollView callback. Adapt that push here so panels and page scrollers consume one size contract.
    // Follow the imperative ref's layout lifecycle: Suspense disconnects it while retaining passive effects.
    // Keep callback identity in a ref and reuse the last cross-axis size across main-axis extent ticks so
    // `totalSize` updates during row measurement never force synchronous `clientWidth`/`clientHeight` layouts.
    const onContentSizeChangeRef = React.useRef(onContentSizeChange);
    onContentSizeChangeRef.current = onContentSizeChange;
    const hasOnContentSizeChange = Boolean(onContentSizeChange);
    React.useLayoutEffect(() => {
        if (Platform.OS !== 'web' || !hasOnContentSizeChange) return;
        const list = innerRef.current;
        if (!list) return;
        let cachedNode: unknown = null;
        let cachedOtherAxisSize: number | null = null;
        let otherAxisDirty = true;
        let lastPublishedWidth = Number.NaN;
        let lastPublishedHeight = Number.NaN;
        const publishSize = () => {
            const node = list.getScrollableNode();
            if (!node) return;
            let otherAxisSize: number;
            if (node !== cachedNode || otherAxisDirty || cachedOtherAxisSize === null || cachedOtherAxisSize === 0) {
                cachedNode = node;
                otherAxisSize = (shared.horizontal ? node.clientHeight : node.clientWidth) ?? 0;
                cachedOtherAxisSize = otherAxisSize;
                otherAxisDirty = false;
            } else {
                otherAxisSize = cachedOtherAxisSize;
            }
            const length = list.getState().contentLength ?? 0;
            const width = shared.horizontal ? length : otherAxisSize;
            const height = shared.horizontal ? otherAxisSize : length;
            if (width === lastPublishedWidth && height === lastPublishedHeight) return;
            lastPublishedWidth = width;
            lastPublishedHeight = height;
            onContentSizeChangeRef.current?.(width, height);
        };
        const handleOtherAxisSize = () => {
            otherAxisDirty = true;
            publishSize();
        };
        const state = list.getState();
        const remove = [
            state.listen('totalSize', publishSize),
            state.listen('headerSize', publishSize),
            state.listen('footerSize', publishSize),
            state.listen('otherAxisSize', handleOtherAxisSize),
        ];
        publishSize();
        return () => { for (const unsubscribe of remove) unsubscribe(); };
    }, [hasOnContentSizeChange, shared.horizontal]);

    // A browser retains keyboard focus while a person scrolls. Keep that cell in Legend's
    // existing pinned inventory so recycling cannot silently move focus to the document body.
    const { keyExtractor, renderItem: renderRow } = legendShared;
    // Legend draws its cells in one container beside the header, empty state and footer: the items' role goes there,
    // so a tree owns only its items. The container exists only while there are cells, and each cell names it.
    const markItemsContainer = React.useCallback((cell: HTMLDivElement | null) => {
        if (!itemsRole) return;
        const items = cell?.closest(`.${LEGEND_LIST_CONTENT_CONTAINER_CLASS} > *`);
        if (items && items.getAttribute('role') !== itemsRole) items.setAttribute('role', itemsRole);
    }, [itemsRole]);
    const cellRef = itemsRole ? markItemsContainer : undefined;
    const renderWebItem = React.useCallback((info: VirtualizedListRenderItemInfo<T>) => {
        const key = keyExtractor(info.item, info.index);
        return <div ref={cellRef} style={LEGEND_LIST_WEB_CELL_STYLE} onFocus={() => setFocusedItemKey(key)} onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusedItemKey(null);
        }}>{renderRow(info)}</div>;
    }, [cellRef, keyExtractor, renderRow]);
    const renderItem = Platform.OS === 'web' ? renderWebItem : renderRow;
    const columnHeadItem = React.useMemo(() => columnHead ? createColumnHeadItem('head', columnHead.renderHead(false)) : null, [columnHead]);
    const ListHeader = legendShared.ListHeaderComponent;
    const ListEmpty = legendShared.ListEmptyComponent;
    const dataEmpty = (legendShared.data?.length ?? 0) === 0;
    const columnBelowItem = React.useMemo(() => columnHead ? createColumnHeadItem('below', <>
        {columnHead.below}
        {renderListSlot(ListHeader)}
        {dataEmpty ? renderListSlot(ListEmpty) : null}
    </>) : null, [ListEmpty, ListHeader, columnHead?.below, dataEmpty]);
    const { getItemType, getFixedItemSize, getEstimatedItemSize, estimatedItemSize } = virtualization;
    const { onViewableItemsChanged } = legendShared;
    const columnHeadFunctions = React.useMemo(() => columnHeadItem ? shiftColumnHeadIndexFunctions<T>({
        keyExtractor, getItemType, getFixedItemSize, getEstimatedItemSize, estimatedItemSize, renderItem,
        renderHeadItem: renderColumnHeadItem, onViewableItemsChanged,
    }) : null, [columnHeadItem !== null, estimatedItemSize, getEstimatedItemSize, getFixedItemSize, getItemType,
        keyExtractor, onViewableItemsChanged, renderItem]);
    // Legend keeps the viewability callback it mounted with, while the head's items can arrive after mount (the claim
    // settles in a layout effect): route it through the current shift so the caller never sees the head's indices.
    const viewableItemsChangedRef = React.useRef(onViewableItemsChanged);
    viewableItemsChangedRef.current = columnHeadFunctions?.onViewableItemsChanged ?? onViewableItemsChanged;
    const routeViewableItemsChanged = React.useCallback<NonNullable<typeof onViewableItemsChanged>>(
        (info) => viewableItemsChangedRef.current?.(info), []);
    const columnHeadData = React.useMemo(() => columnHeadItem && columnBelowItem
        ? [columnHeadItem, columnBelowItem, ...(legendShared.data ?? [])] as readonly (T | ColumnHeadItem)[]
        : null, [columnBelowItem, columnHeadItem, legendShared.data]);
    const alwaysRender = React.useMemo(() => {
        if (!focusedItemKey) {
            return retainedItemKeys ? { keys: [...retainedItemKeys] } : undefined;
        }
        return { keys: [...(retainedItemKeys ?? []), focusedItemKey] };
    }, [focusedItemKey, retainedItemKeys]);

    // Legend's web offset prop is replayed when Activity reconnects its effects, even though
    // Chromium still has the same scroll element and position. Its load callback runs once per
    // list mount, after the viewport is measurable and can accept the initial placement.
    const webInitialOffset = Platform.OS === 'web' && legendShared.initialScrollIndex === undefined
        ? legendShared.initialScrollOffset
        : undefined;
    // Boundary adapter: Legend's prop and renderItem-info shapes are structural
    // supersets of our neutral contract, mapped in one place here.
    const legendProps = {
        ...legendShared,
        ...(virtualization.maintainScrollAtEnd ? {
            maintainScrollAtEnd: { animated: false, isMaintainingScrollAtEnd: virtualization.maintainScrollAtEnd },
            maintainScrollAtEndThreshold: 0,
        } : {}),
        ...(webInitialOffset === undefined ? {} : {
            initialScrollOffset: undefined,
            onLoad: () => {
                // Fixed-size rows can finish layout before Legend publishes its imperative ref.
                queueMicrotask(() => {
                    void innerRef.current?.scrollToOffset({ offset: webInitialOffset, animated: false });
                    legendShared.onLoad?.();
                });
            },
        }),
        alwaysRender,
        ...platformIdentityAndKeyboardProps,
        ...nativeScrollLifecycleHandlers,
        ...webScrollHandlers,
        contentContainerStyle: legendContentContainerStyle,
        // Legend's web scroll view takes one level of style; a caller's own array must not reach the DOM nested.
        style: Platform.OS === 'web'
            ? flattenWebStyle([LEGEND_LIST_WEB_FILL_STYLE, style, hidesScrollbar && LEGEND_LIST_WEB_NO_SCROLLBAR_STYLE])
            : style,
        estimatedItemSize: virtualization.estimatedItemSize,
        drawDistance: virtualization.drawDistance,
        getItemType: virtualization.getItemType,
        getFixedItemSize: virtualization.getFixedItemSize,
        getEstimatedItemSize: virtualization.getEstimatedItemSize,
        recycleItems: virtualization.recycleItems,
        onStartReached: virtualization.onStartReached,
        onStartReachedThreshold: virtualization.onStartReachedThreshold,
        renderItem,
        data: legendShared.data,
        onViewableItemsChanged: onViewableItemsChanged === undefined ? undefined : routeViewableItemsChanged,
        ...(columnHeadFunctions && columnHeadData && columnHead ? {
            ...columnHeadFunctions,
            onViewableItemsChanged: onViewableItemsChanged === undefined ? undefined : routeViewableItemsChanged,
            data: columnHeadData,
            stickyHeaderIndices: COLUMN_HEAD_STICKY_INDICES,
            ListHeaderComponent: columnHead.lead,
            ListEmptyComponent: undefined,
            ...(legendShared.initialScrollIndex === undefined ? {}
                : { initialScrollIndex: legendShared.initialScrollIndex + COLUMN_HEAD_ITEM_COUNT }),
        } : {}),
    } as unknown as LegendListProps<T>;

    // While its retained surface is hidden Legend keeps the last presented props, so a data change there
    // never re-lays out the list against a hidden viewport; current props flow in when it is shown again.
    const presentedLegendProps = usePresentedValue(legendProps);

    // The head is this list's to draw: a list among its rows never claims it again.
    return <HappierColumnScrollHeadContext.Provider value={null}>
        <LegendList {...presentedLegendProps} ref={innerRef} />
    </HappierColumnScrollHeadContext.Provider>;
}

function renderListSlot(slot: React.ComponentType<unknown> | React.ReactElement | null | undefined): React.ReactNode {
    if (slot == null) return null;
    return React.isValidElement(slot) ? slot : React.createElement(slot as React.ComponentType<unknown>);
}

function renderColumnHeadItem(item: ColumnHeadItem): React.ReactElement {
    return <>{item.node}</>;
}

export const LegendListBackend = React.forwardRef(LegendListBackendInner) as <T>(
    props: VirtualizedListProps<T> & { ref?: React.Ref<VirtualizedListRef> },
) => React.ReactElement;
