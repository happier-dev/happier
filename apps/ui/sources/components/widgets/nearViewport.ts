import * as React from 'react';
import type { NativeScrollEvent } from 'react-native';
import { Dimensions, Platform } from 'react-native';
import type { PluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import { measureInWindow } from '@/components/ui/popover/measure';
import { PAGE_ROW_TOUCH_MIN_HEIGHT_PX } from '@/components/ui/lists/pageRowMetrics';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

/**
 * Which widget bodies a scrolling host builds: the one near-viewport rule shared by the Session
 * Board and Home.
 *
 * Opening a surface must not instantiate every widget it holds, so a body outside the window
 * waits and its frame keeps its place. Nothing here is an invented budget: the window is one
 * measured viewport of overscan above the scroll position and two below, and the scroll position
 * is quantized by the host's own minimum item height so a flick advances the window once per item
 * rather than once per frame. Before the host reports its viewport, the window is unknown and
 * every body is eligible (the host supplies the platform window height when it has it).
 */

export type NearViewportWindow = Readonly<{ top: number; bottom: number }>;

/** A body's vertical span in scroll-content coordinates; `height` absent when not yet laid out. */
export type NearViewportSpan = Readonly<{ top: number; height?: number }>;

export function quantizeScrollOffset(offsetY: number, quantum: number): number {
    const step = Math.max(1, quantum);
    return Math.max(0, Math.floor(offsetY / step) * step);
}

export function resolveNearViewportWindow(input: Readonly<{
    /** The quantized scroll offset. */
    windowTopOffset: number;
    viewportHeight: number;
    quantum: number;
    /** Retained presentation uses the visible window instead of widget prebuild overscan. */
    overscan?: boolean;
}>): NearViewportWindow | null {
    if (input.viewportHeight <= 0) return null;
    if (input.overscan === false) return {
        top: input.windowTopOffset,
        bottom: input.windowTopOffset + input.viewportHeight,
    };
    return {
        top: input.windowTopOffset - input.viewportHeight,
        bottom: input.windowTopOffset + Math.max(1, input.quantum) + (input.viewportHeight * 2),
    };
}

/**
 * Whether a body is inside the window. An unmeasured span carries only a lower bound for where it
 * starts, so it is eligible until that bound is below the window.
 */
export function isSpanNearViewport(window: NearViewportWindow | null, span: NearViewportSpan): boolean {
    if (!window) return true;
    if (span.height === undefined) return span.top <= window.bottom;
    return span.top + span.height >= window.top && span.top <= window.bottom;
}

/**
 * A scroll host's window as a tiny external store, for hosts whose items subscribe one by one
 * (Home). The host passes `onScroll`/`onLayout` to its scroll view and never re-renders for them;
 * each item re-renders only when its own eligibility flips.
 */
export type NearViewportTracker = Readonly<{
    hasScrolled(): boolean;
    onScroll: PluginUiScrollActivityTracker['onScroll'];
    onLayout: PluginUiScrollActivityTracker['onLayout'];
    subscribe: (listener: () => void) => () => void;
    getWindow: () => NearViewportWindow | null;
    getVisibleWindow: () => NearViewportWindow | null;
    subscribeVisibleWindow: (listener: () => void) => () => void;
    /** Native/DOM measurements share window coordinates; their delta is content-relative. */
    measureSpan: (node: unknown) => Promise<NearViewportSpan | null>;
    invalidateLayout: () => void;
    getLayoutRevision: () => number;
    onContentSizeChange: (width: number, height: number) => void;
}>;

/** Follow the physical viewport while retaining layout invalidations. */
export function createExactWidgetViewportTracker<Tracker extends PluginUiScrollActivityTracker>(tracker: Tracker): Tracker {
    const { getVisibleWindow, subscribeVisibleWindow } = tracker;
    if (!getVisibleWindow || !subscribeVisibleWindow) return tracker;
    return {
        ...tracker,
        getWindow: getVisibleWindow,
        subscribe(listener: () => void) {
            let viewport = getVisibleWindow();
            let revision = tracker.getLayoutRevision();
            const publishChange = () => {
                const nextViewport = getVisibleWindow();
                const nextRevision = tracker.getLayoutRevision();
                if (nextViewport === viewport && nextRevision === revision) return;
                viewport = nextViewport;
                revision = nextRevision;
                listener();
            };
            const unsubscribeLayout = tracker.subscribe(publishChange);
            const unsubscribeViewport = subscribeVisibleWindow(publishChange);
            return () => { unsubscribeLayout(); unsubscribeViewport(); };
        },
    };
}

export function createNearViewportTracker(input: Readonly<{
    quantum: number;
    /** The platform window height, standing in until the scroll view reports its own. */
    initialViewportHeight: number;
    overscan?: boolean;
    /** Canvas horizontal scrolling uses the same window/eligibility policy along its second axis. */
    axis?: 'x' | 'y';
    /** The existing scrolling host's inner content node, not a grid cell or viewport. */
    readContentNode?: () => unknown;
}>): NearViewportTracker {
    let windowTopOffset = 0;
    let visibleTopOffset = 0;
    let hasScrolled = false;
    let viewportHeight = input.initialViewportHeight;
    let window = resolveNearViewportWindow({ windowTopOffset, viewportHeight, quantum: input.quantum, overscan: input.overscan });
    const listeners = new Set<() => void>();
    // A platform window can seed prebuild, but motion waits for this physical scroller's layout.
    let visibleWindow: NearViewportWindow | null = null;
    const visibleListeners = new Set<() => void>();
    let layoutRevision = 0;
    let contentWidth = 0;
    let contentHeight = 0;
    let webOrigin: Readonly<{ node: unknown; measurement: ReturnType<typeof measureInWindow> }> | undefined;
    const measureOrigin = (node: unknown) => {
        if (Platform.OS !== 'web') return measureInWindow(node);
        if (webOrigin && webOrigin.node === node) return webOrigin.measurement;
        const batch = { node, measurement: measureInWindow(node) };
        webOrigin = batch;
        // Shell attachments and layout listeners read synchronously in one batch.
        // Release the window-space origin before later independent measurements.
        queueMicrotask(() => {
            if (webOrigin === batch) webOrigin = undefined;
        });
        return batch.measurement;
    };
    let layoutInvalidationScheduled = false;
    const invalidateLayout = () => {
        layoutInvalidationScheduled = false;
        webOrigin = undefined;
        layoutRevision++;
        for (const listener of [...listeners]) listener();
    };
    const scheduleContentSizeInvalidation = () => {
        if (layoutInvalidationScheduled) return;
        layoutInvalidationScheduled = true;
        queueMicrotask(() => {
            if (!layoutInvalidationScheduled) return;
            invalidateLayout();
        });
    };
    const update = (nextTop: number, nextHeight: number) => {
        if (nextTop === windowTopOffset && nextHeight === viewportHeight) return;
        windowTopOffset = nextTop;
        viewportHeight = nextHeight;
        window = resolveNearViewportWindow({ windowTopOffset, viewportHeight, quantum: input.quantum, overscan: input.overscan });
        for (const listener of [...listeners]) listener();
    };
    const updateVisible = (nextTop: number, nextHeight: number, measured = visibleWindow !== null) => {
        visibleTopOffset = nextTop;
        const next = measured && nextHeight > 0 ? { top: nextTop, bottom: nextTop + nextHeight } : null;
        if (visibleWindow?.top === next?.top && visibleWindow?.bottom === next?.bottom) return;
        visibleWindow = next;
        for (const listener of [...visibleListeners]) listener();
    };
    return {
        onScroll: (event) => {
            webOrigin = undefined;
            const offset = (event.nativeEvent as NativeScrollEvent).contentOffset[input.axis ?? 'y'];
            hasScrolled ||= offset !== 0;
            updateVisible(offset, viewportHeight);
            update(quantizeScrollOffset(offset, input.quantum), viewportHeight);
        },
        hasScrolled: () => hasScrolled,
        onLayout: (event) => {
            webOrigin = undefined;
            const height = input.axis === 'x' ? event.nativeEvent.layout.width : event.nativeEvent.layout.height;
            updateVisible(visibleTopOffset, height, true);
            update(windowTopOffset, height);
        },
        subscribe: (listener) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        getWindow: () => window,
        getVisibleWindow: () => visibleWindow,
        subscribeVisibleWindow: listener => {
            visibleListeners.add(listener);
            return () => { visibleListeners.delete(listener); };
        },
        getLayoutRevision: () => layoutRevision,
        invalidateLayout,
        onContentSizeChange: (width, height) => {
            if (width === contentWidth && height === contentHeight) return;
            contentWidth = width; contentHeight = height;
            scheduleContentSizeInvalidation();
        },
        measureSpan: async node => {
            const contentNode = input.readContentNode?.();
            if (!node || !contentNode) return null;
            if (Platform.OS === 'web' && typeof node === 'object' && 'isConnected' in node && (node as { isConnected?: unknown }).isConnected === false) {
                return null;
            }
            const [rect, content] = await Promise.all([measureInWindow(node), measureOrigin(contentNode)]);
            if (!rect || !content || input.readContentNode?.() !== contentNode) return null;
            return input.axis === 'x' ? { top: rect.x - content.x, height: rect.width }
                : { top: rect.y - content.y, height: rect.height };
        },
    };
}

/**
 * Whether one item's body should be built. `span` is `null` until the item is laid out, and an
 * item a scroll host has never placed waits for that first layout rather than mounting and
 * immediately unmounting far below the fold.
 */
const subscribeWithoutScrollHost = () => () => {};

/** Plugin pages and Project ItemLists attach the incumbent policy to their physical content. */
export function createScrollViewNearViewportTracker(
    scrollRef: React.RefObject<unknown>,
    horizontal: boolean,
    options?: Readonly<{ overscan?: boolean; initialViewportHeight?: number; quantum?: number }>,
): PluginUiScrollActivityTracker {
    const tracker = createNearViewportTracker({
        quantum: options?.quantum ?? PAGE_ROW_TOUCH_MIN_HEIGHT_PX,
        initialViewportHeight: options?.initialViewportHeight ?? Dimensions.get('window')[horizontal ? 'width' : 'height'],
        overscan: options?.overscan,
        axis: horizontal ? 'x' : 'y',
        readContentNode: () => {
            const node = scrollRef.current;
            if (!node || typeof node !== 'object') return null;
            // Native getInnerViewNode returns a numeric handle; measure the host ref itself.
            if ('getInnerViewRef' in node && typeof node.getInnerViewRef === 'function') return node.getInnerViewRef();
            if ('getInnerViewNode' in node && typeof node.getInnerViewNode === 'function') return node.getInnerViewNode();
            return null;
        },
    });
    return {
        ...tracker,
        scrollToOffset: offset => {
            const node = scrollRef.current;
            if (node && typeof node === 'object' && 'scrollTo' in node && typeof node.scrollTo === 'function') {
                node.scrollTo(horizontal ? { x: offset, animated: false } : { y: offset, animated: false });
            }
        },
    };
}

/**
 * A host whose tracker follows only the visible window (`overscan: false`, for live demand) can still build
 * ahead of it by the same prebuild rule the overscanning hosts use: one viewport above, two below.
 */
export function readNearViewportBuildWindow(tracker: Pick<NearViewportTracker, 'getWindow'> | null, overscan: boolean): NearViewportWindow | null {
    const window = tracker?.getWindow() ?? null;
    if (!overscan || window === null) return window;
    return resolveNearViewportWindow({ windowTopOffset: window.top, viewportHeight: window.bottom - window.top, quantum: PAGE_ROW_TOUCH_MIN_HEIGHT_PX });
}

type NearViewportPlacement = 'near' | 'far' | 'unmeasured';
function readNearViewportPlacement(tracker: Pick<NearViewportTracker, 'getWindow'> | null, span: NearViewportSpan | null, measuredViewport: boolean, overscan: boolean): NearViewportPlacement {
    if (tracker === null) return 'near';
    const window = readNearViewportBuildWindow(tracker, overscan);
    if (span === null) return 'unmeasured';
    if (window === null) return measuredViewport ? 'unmeasured' : 'near';
    return isSpanNearViewport(window, span) ? 'near' : 'far';
}

function useNearViewportPlacement(tracker: Pick<NearViewportTracker, 'subscribe' | 'getWindow'> | null, span: NearViewportSpan | null, measuredViewport = false, overscan = false) {
    const read = React.useCallback(
        () => readNearViewportPlacement(tracker, span, measuredViewport, overscan),
        [span, tracker, measuredViewport, overscan],
    );
    return React.useSyncExternalStore(tracker?.subscribe ?? subscribeWithoutScrollHost, read, read);
}

export function useIsNearViewport(tracker: Pick<NearViewportTracker, 'subscribe' | 'getWindow'> | null, span: NearViewportSpan | null): boolean {
    return useNearViewportPlacement(tracker, span) === 'near';
}

/** Measure a retained shell once per layout change; only its viewport eligibility drives renders. */
export function useMeasuredNearViewport(
    tracker: Pick<NearViewportTracker, 'subscribe' | 'getWindow' | 'measureSpan' | 'getLayoutRevision'> | null,
    nodeRef: React.RefObject<unknown>,
    focused: boolean,
    instanceId: string,
    /** Build ahead of a visible-window tracker by the prebuild rule (`readNearViewportBuildWindow`). */
    overscan = false,
    estimatedTop?: number,
): Readonly<{ near: boolean; measured: boolean; measure: () => void }> {
    const latestMeasurement = React.useRef<Promise<NearViewportSpan | null> | null>(null);
    // The measured place is not rendered: only the placement it decides is. Re-measures after a layout change
    // (rows above moving) publish to the placement read, so the reader renders only when near/far flips.
    const span = React.useRef<NearViewportSpan | null>(null);
    const [spanListeners] = React.useState(() => new Set<() => void>());
    const subscribe = React.useCallback((listener: () => void) => {
        spanListeners.add(listener);
        const unsubscribe = tracker?.subscribe(listener);
        return () => { spanListeners.delete(listener); unsubscribe?.(); };
    }, [spanListeners, tracker]);
    const read = React.useCallback(() => {
        const placement = readNearViewportPlacement(tracker, span.current, true, overscan);
        if (placement !== 'unmeasured' || estimatedTop === undefined) return placement;
        return isSpanNearViewport(readNearViewportBuildWindow(tracker, overscan), { top: estimatedTop })
            ? 'estimated-near' : 'estimated-far';
    }, [tracker, overscan, estimatedTop]);
    const placement = React.useSyncExternalStore(subscribe, read, read);
    // A hidden retained page has no geometry (display: none): its place is what it last presented, and
    // it is measured again on the render that presents it.
    const presented = useLayoutPresentationActive();
    const measure = React.useCallback(() => {
        if (!tracker || !presented) return;
        const node = nodeRef.current;
        const measurement = tracker.measureSpan(node);
        latestMeasurement.current = measurement;
        void measurement.then(next => {
            if (latestMeasurement.current !== measurement || nodeRef.current !== node) return;
            const current = span.current;
            if (current?.top === next?.top && current?.height === next?.height) return;
            span.current = next;
            for (const listener of [...spanListeners]) listener();
        });
    }, [nodeRef, presented, spanListeners, tracker]);
    React.useEffect(() => {
        if (!tracker || !presented) return;
        let revision = tracker.getLayoutRevision();
        measure();
        const unsubscribe = tracker.subscribe(() => {
            const next = tracker.getLayoutRevision();
            if (next === revision) return;
            revision = next;
            measure();
        });
        return () => { unsubscribe(); latestMeasurement.current = null; };
    }, [measure, tracker, focused, instanceId, presented]);
    return {
        near: placement === 'near' || placement === 'estimated-near',
        measured: placement === 'near' || placement === 'far',
        measure,
    };
}
