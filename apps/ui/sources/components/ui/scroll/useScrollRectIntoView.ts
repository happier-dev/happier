import * as React from 'react';
import type { ScrollView } from 'react-native';

import { measureDomRectInWindow, measureLayoutRelativeTo } from '../popover/measure';

type NativeLayoutEvent = Readonly<{
    nativeEvent?: Readonly<{
        layout?: Readonly<{
            y?: number;
            height?: number;
        }>;
    }>;
}>;

type NativeScrollEvent = Readonly<{
    nativeEvent?: Readonly<{
        contentOffset?: Readonly<{ y?: number }>;
        layoutMeasurement?: Readonly<{ height?: number }>;
        contentSize?: Readonly<{ height?: number }>;
    }>;
}>;

export type ScrollItemLayoutHandler = (event: NativeLayoutEvent) => void;
/** Register a row by the node that stands for it; the returned `onLayout` reports that its geometry changed. */
export type ScrollItemLayoutRegistrar = (key: string, anchor: React.RefObject<unknown>) => ScrollItemLayoutHandler;

export type ScrollRectIntoViewRegistry = Readonly<{
    scrollRef: React.RefObject<ScrollView | null>;
    registerItemLayout: ScrollItemLayoutRegistrar;
    onViewportLayout: (event: NativeLayoutEvent) => void;
    onContentSizeChange: (width: number, height: number) => void;
    onScroll: (event: NativeScrollEvent) => void;
    /** Where the scroller is now, for content that materializes only what is in view (a long menu). */
    viewport: ScrollViewportSource;
}>;

export type ScrollViewport = Readonly<{ offsetY: number; viewportHeight: number }>;

/** Read the scroller's position and hear when it moves, without re-rendering the scroller's owner. */
export type ScrollViewportSource = Readonly<{
    get: () => ScrollViewport;
    subscribe: (listener: () => void) => () => void;
}>;

type ScrollRect = Readonly<{
    y: number;
    height: number;
}>;

type ScrollMetrics = Readonly<{
    offsetY: number;
    viewportHeight: number;
    contentHeight: number;
}>;

export function resolveScrollOffsetForVisibleRect(params: Readonly<{
    rect: ScrollRect;
    metrics: ScrollMetrics;
    padding?: number;
    alignment?: 'nearest' | 'center';
    /**
     * Offsets at which a row of the list starts. A `nearest` scroll then rests on one of them, so the
     * first row in view is whole rather than cut mid-text; the end of the content stays flush.
     */
    rowStarts?: ReadonlyArray<number>;
}>): number | null {
    const padding = Math.max(0, params.padding ?? 8);
    const alignment = params.alignment ?? 'nearest';
    const currentOffset = Math.max(0, params.metrics.offsetY);
    const viewportHeight = Math.max(0, params.metrics.viewportHeight);
    const contentHeight = Math.max(0, params.metrics.contentHeight);
    if (viewportHeight <= 0) return null;

    const rectTop = params.rect.y;
    const rectBottom = params.rect.y + Math.max(0, params.rect.height);
    const visibleTop = currentOffset + padding;
    const visibleBottom = currentOffset + viewportHeight - padding;
    const maxOffset = Math.max(0, contentHeight - viewportHeight);

    const topAlignedOffset = Math.max(0, Math.min(maxOffset, rectTop - padding));
    // A target taller than the viewport cannot be centred: doing so puts its
    // own start — the thing the caller asked to reveal — above the top edge.
    // Show the start instead. Targets that fit are centred exactly as before.
    const centeredOffset = rectBottom - rectTop > viewportHeight
        ? topAlignedOffset
        : Math.max(
            0,
            Math.min(maxOffset, rectTop + ((rectBottom - rectTop) / 2) - (viewportHeight / 2)),
        );

    const rowStarts = params.rowStarts ?? [];
    if (rectTop < visibleTop) {
        if (alignment === 'center') return centeredOffset;
        // Scrolling up: the row above the target starts the view, the target stays whole beneath it.
        const wholeRowOffset = Math.max(0, ...rowStarts.filter((start) => start <= topAlignedOffset && start >= 0));
        return topAlignedOffset > 0 && rowStarts.length > 0 ? wholeRowOffset : topAlignedOffset;
    }
    if (rectBottom > visibleBottom) {
        if (alignment === 'center') return centeredOffset;
        const nearestOffset = Math.max(0, Math.min(maxOffset, rectBottom - viewportHeight + padding));
        if (nearestOffset >= maxOffset) return nearestOffset;
        // Scrolling down: move on to the next row start that still leaves the target clear of the margin.
        const wholeRowStart = rowStarts
            .filter((start) => start >= nearestOffset && start <= rectTop - padding && start <= maxOffset)
            .sort((a, b) => a - b)[0];
        return wholeRowStart ?? nearestOffset;
    }
    return null;
}

/**
 * Each row's rect inside `content`, whatever groups and wrappers stand between them: `onLayout` only knows a
 * row's place in its nearest parent. The browser answers at once, native asynchronously.
 */
export function measureRowsInContent(
    rows: ReadonlyArray<unknown>,
    content: unknown,
    apply: (rects: ReadonlyArray<ScrollRect | null>) => void,
): void {
    const contentRect = measureDomRectInWindow(content);
    if (contentRect) {
        apply(rows.map((row) => {
            const rowRect = measureDomRectInWindow(row);
            return rowRect ? { y: rowRect.y - contentRect.y, height: rowRect.height } : null;
        }));
        return;
    }
    void Promise.all(rows.map((row) => measureLayoutRelativeTo(row, content))).then(apply);
}

export function useScrollRectIntoViewRegistry(params: Readonly<{
    activeKey: string | null;
    padding?: number;
    alignment?: 'nearest' | 'center';
    animated?: boolean;
    once?: boolean;
    /** Rest on a whole row (`resolveScrollOffsetForVisibleRect`'s `rowStarts`, taken from the registered items). */
    snapToRowStarts?: boolean;
}>): ScrollRectIntoViewRegistry {
    const [itemAnchors] = React.useState(() => new Map<string, React.RefObject<unknown>>());
    const activeKeyRef = React.useRef<string | null>(params.activeKey);
    const metricsRef = React.useRef<ScrollMetrics>({
        offsetY: 0,
        viewportHeight: 0,
        contentHeight: 0,
    });
    // The metrics belong to one scroller: a scroller mounted afresh (a menu opened again) starts at its top,
    // whatever the previous one was scrolled to, until it reports otherwise. The same scroller attached again (a
    // callback ref detaching and re-attaching) has not moved, so it keeps its metrics.
    const scrollRef = React.useMemo((): React.MutableRefObject<ScrollView | null> => {
        let node: ScrollView | null = null;
        let lastAttached: ScrollView | null = null;
        return {
            get current() { return node; },
            set current(next: ScrollView | null) {
                node = next;
                if (next === null || next === lastAttached) return;
                lastAttached = next;
                metricsRef.current = { offsetY: 0, viewportHeight: 0, contentHeight: 0 };
                settledActiveKeyRef.current = null;
                revealInFlightRef.current = null;
            },
        };
    }, []);
    const settledActiveKeyRef = React.useRef<string | null>(null);
    // Where that reveal left the scroller. Rows can still measure taller after the scroll arrived; while the person
    // hasn't scrolled from here, the reveal goes on following its row.
    const settledOffsetRef = React.useRef(0);
    // A `once` reveal settles when its scroll arrives, not when it starts: rows that mount on the way can move the
    // target (a virtual list's estimated rows measure taller), and the reveal follows them until it gets there.
    const revealInFlightRef = React.useRef<Readonly<{ key: string; from: number; to: number; contentHeight: number }> | null>(null);
    const [viewportListenersRef] = React.useState(() => ({ current: new Set<() => void>() }));
    const viewport = React.useMemo((): ScrollViewportSource => ({
        get: () => metricsRef.current,
        subscribe: (listener) => {
            viewportListenersRef.current.add(listener);
            return () => { viewportListenersRef.current.delete(listener); };
        },
    }), []);
    const notifyViewport = React.useCallback(() => {
        for (const listener of viewportListenersRef.current) listener();
    }, []);
    const [revision, setRevision] = React.useState(0);

    const bumpRevision = React.useCallback(() => {
        setRevision((value) => value + 1);
    }, []);

    const ensureActiveItemVisible = React.useCallback(() => {
        const activeKey = activeKeyRef.current;
        if (activeKey === null) return;
        if (params.once === true && settledActiveKeyRef.current === activeKey) return;
        const row = itemAnchors.get(activeKey)?.current;
        const scrollView = scrollRef.current;
        if (!row || !scrollView?.scrollTo) return;
        if (metricsRef.current.viewportHeight <= 0 || metricsRef.current.contentHeight <= 0) return;
        const content = scrollView.getInnerViewRef?.() ?? scrollView.getInnerViewNode?.();
        if (!content) return;

        const rows = params.snapToRowStarts ? Array.from(itemAnchors.values(), (anchor) => anchor.current) : [];
        measureRowsInContent([row, ...rows], content, ([rect, ...rowRects]) => {
            if (!rect || itemAnchors.get(activeKey)?.current !== row) return;
            if (activeKeyRef.current !== activeKey || scrollRef.current !== scrollView) return;
            if (params.once === true && settledActiveKeyRef.current === activeKey) return;
            const metrics = metricsRef.current;
            const nextOffset = resolveScrollOffsetForVisibleRect({
                rect,
                metrics,
                padding: params.padding,
                alignment: params.alignment,
                rowStarts: rowRects.flatMap((rowRect) => rowRect ? [rowRect.y] : []),
            });
            if (nextOffset !== null) {
                if (params.once === true) {
                    const inFlight = revealInFlightRef.current;
                    // Layout passes report again while the scroll is on its way; only a moved target scrolls again.
                    if (inFlight?.key === activeKey && Math.abs(inFlight.to - nextOffset) <= 1) {
                        if (inFlight.contentHeight !== metrics.contentHeight) {
                            revealInFlightRef.current = { ...inFlight, contentHeight: metrics.contentHeight };
                        }
                        return;
                    }
                    revealInFlightRef.current = { key: activeKey, from: metrics.offsetY, to: nextOffset, contentHeight: metrics.contentHeight };
                }
                scrollView.scrollTo({ y: nextOffset, animated: params.animated ?? true });
            } else if (params.once === true) {
                settledActiveKeyRef.current = activeKey;
                settledOffsetRef.current = metrics.offsetY;
                revealInFlightRef.current = null;
            }
        });
    }, [itemAnchors, params.alignment, params.animated, params.once, params.padding, params.snapToRowStarts, scrollRef]);

    const followGrownContent = React.useCallback(() => {
        if (settledActiveKeyRef.current !== null && Math.abs(metricsRef.current.offsetY - settledOffsetRef.current) <= 1) {
            settledActiveKeyRef.current = null;
        }
        ensureActiveItemVisible();
    }, [ensureActiveItemVisible]);

    const registerItemLayout = React.useCallback<ScrollItemLayoutRegistrar>((key, anchor) => () => {
        if (itemAnchors.get(key) !== anchor) {
            itemAnchors.set(key, anchor);
            // The rows of one layout pass report one by one; the reveal after them knows every row start.
            bumpRevision();
        }
        if (activeKeyRef.current === key) ensureActiveItemVisible();
    }, [bumpRevision, ensureActiveItemVisible, itemAnchors]);

    const onViewportLayout = React.useCallback((event: NativeLayoutEvent) => {
        const height = event.nativeEvent?.layout?.height;
        if (typeof height !== 'number') return;
        // A retained web body can move between presentation shells without replacing
        // its ScrollView. The browser may clamp its position without a scroll event.
        const node: unknown = scrollRef.current?.getScrollableNode?.();
        const offsetY = typeof node === 'object' && node !== null
            && 'scrollTop' in node && typeof node.scrollTop === 'number'
            ? node.scrollTop : metricsRef.current.offsetY;
        if (metricsRef.current.viewportHeight === height && metricsRef.current.offsetY === offsetY) return;
        metricsRef.current = { ...metricsRef.current, offsetY, viewportHeight: height };
        notifyViewport();
        bumpRevision();
        ensureActiveItemVisible();
    }, [bumpRevision, ensureActiveItemVisible, notifyViewport]);

    const onContentSizeChange = React.useCallback((_width: number, height: number) => {
        if (metricsRef.current.contentHeight === height) return;
        metricsRef.current = { ...metricsRef.current, contentHeight: height };
        bumpRevision();
        followGrownContent();
    }, [bumpRevision, followGrownContent]);

    const onScroll = React.useCallback((event: NativeScrollEvent) => {
        const offsetY = event.nativeEvent?.contentOffset?.y;
        const viewportHeight = event.nativeEvent?.layoutMeasurement?.height;
        const contentHeight = event.nativeEvent?.contentSize?.height;
        const previousContentHeight = metricsRef.current.contentHeight;
        metricsRef.current = {
            offsetY: typeof offsetY === 'number' ? offsetY : metricsRef.current.offsetY,
            viewportHeight: typeof viewportHeight === 'number' ? viewportHeight : metricsRef.current.viewportHeight,
            contentHeight: typeof contentHeight === 'number' ? contentHeight : metricsRef.current.contentHeight,
        };
        const reveal = revealInFlightRef.current;
        if (reveal !== null && reveal.key === activeKeyRef.current) {
            const { offsetY: y, viewportHeight: height, contentHeight: extent } = metricsRef.current;
            const down = reveal.to >= reveal.from;
            const arrived = down
                ? y >= reveal.to - 1 || (extent > 0 && y >= extent - height - 1)
                : y <= reveal.to + 1;
            const reversed = down ? y < reveal.from - 1 : y > reveal.from + 1;
            // A scroll can reach the old target while the grown content is still being measured.
            if (reversed || (arrived && extent === reveal.contentHeight)) {
                settledActiveKeyRef.current = reveal.key;
                settledOffsetRef.current = extent > 0 ? Math.min(reveal.to, Math.max(0, extent - height)) : reveal.to;
                revealInFlightRef.current = null;
            } else if (extent !== previousContentHeight) {
                // A scroll event can carry the grown content before onContentSizeChange reports it, which then
                // sees no change: follow the row from here.
                ensureActiveItemVisible();
            }
        } else if (metricsRef.current.contentHeight !== previousContentHeight) {
            followGrownContent();
        }
        notifyViewport();
    }, [ensureActiveItemVisible, followGrownContent, notifyViewport]);

    React.useEffect(() => {
        activeKeyRef.current = params.activeKey;
        if (params.activeKey === null) {
            settledActiveKeyRef.current = null;
        }
        ensureActiveItemVisible();
    }, [ensureActiveItemVisible, params.activeKey, revision]);

    return {
        scrollRef,
        registerItemLayout,
        onViewportLayout,
        onContentSizeChange,
        onScroll,
        viewport,
    };
}
