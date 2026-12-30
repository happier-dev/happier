import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { Platform, View, type LayoutChangeEvent, type ViewStyle } from 'react-native';
import { resolveFloatingFramePlacementStyle } from '@happier-dev/plugin-ui/presentation';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { PluginSurfaceFocusEligibilityProvider, useLayoutPresentationActive, useRetainedPluginSurfaceFocusNode } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useRetainedCurrentUiContextNode } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useRetainedDestinationNode } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useRetainedDetailsTabNode } from '@/components/appShell/panes/details/workspace/detailsTabLifetime';
import { RightSidebarActionsContext } from '@/components/appShell/rightSidebar/rightSidebarActions';
import { SessionCockpitBottomChromeProvider, useRetainedPageFloatingCoverNode, useSessionCockpitBottomChrome } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { RetainedPresentationEntryLifetime, RetainedPresentationInlineLifetime } from './retainedPresentationEntryLifetime';
import { intersectRetainedPresentationRects, observeWebRetainedPresentationLayout, readWebRetainedPresentationGeometry, scrollTargetCanMoveNode } from './retainedPresentationGeometry';
import { requireReactDOM } from '@/utils/web/reactDomCjs';
import { RetainedPresentationSlotGeometryProvider } from './retainedPresentationSlotGeometry';
import { resolvePaneUnderlayAccessibilityProps } from '@/components/ui/panels/ModalPaneBoundary';
export { useLayoutPresentationActive as useRetainedPresentationSlotVisible } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

export type RetainedPresentationRect = Readonly<{ x: number; y: number; width: number; height: number }>;
/** A scroll owner supplies its existing native viewport, without adding another measuring view. */
type RetainedPresentationViewport = Readonly<{
    measure: (publish: (rect: RetainedPresentationRect | null) => void) => void;
}>;
export const RetainedPresentationViewportContext = React.createContext<RetainedPresentationViewport | null>(null);
type RetainedPresentationGeometryRefresh = (target?: EventTarget | null, viewport?: RetainedPresentationViewport) => void;

/**
 * The app's floating layer: a presentation that floats over the whole app (the Session viewer's frame)
 * renders its chrome here, above every page and the in-flow bodies this portal hosts, beneath the
 * retained bodies it presents itself, and below popovers, dialogs and notices (app-level layers).
 * The retained body never moves into the layer: it stays in its owner's tree, under the Session and
 * Account providers that reach it there (`useRetainedPresentationFloatingBody`).
 */
export type RetainedPresentationFloatingLayer = Readonly<{
    /**
     * Renders `node` into the layer. Web portals it with React DOM, keeping its React context; native
     * has no such portal and draws it at the app root, so the presenter re-provides the context its
     * chrome reads.
     */
    present: (node: React.ReactNode) => React.ReactNode;
    /** The layer's rect in window space. */
    measure: () => RetainedPresentationRect | null;
}>;
export const RetainedPresentationFloatingLayerContext = React.createContext<RetainedPresentationFloatingLayer | null>(null);
/** True under the floating layer: a body bound there paints above in-flow bodies and the floating chrome. */
const RetainedPresentationFloatingContext = React.createContext(false);
/** Stacking inside the portal overlay: in-flow bodies, then floating chrome, then the bodies it presents. */
const FLOATING_LAYER_Z_INDEX = 1;
const FLOATING_BODY_Z_INDEX = 2;
/**
 * How a slot travels to new geometry on web (a settling floating frame: its settle transition from
 * `resolveFloatingFrameSettleTransition`); absent, it moves at once.
 */
export type RetainedPresentationGeometryTransition = Readonly<{ durationMs: number; easingCss: string; properties: string }>;

/** The same shared position as a native frame; the portal subtracts its settled layout anchor. */
export type RetainedPresentationNativeMotion = Readonly<{
    x: SharedValue<number>;
    y: SharedValue<number>;
    anchorX: number;
    anchorY: number;
    width?: SharedValue<number>;
    height?: SharedValue<number>;
    chromeHeight?: number;
    onPortalActiveChange?: (active: boolean) => void;
}>;
type RetainedPresentationFramePlacement = Readonly<{
    nativeMotion?: RetainedPresentationNativeMotion;
    /** The frame's grip paints above the retained picture. */
    overlay?: React.ReactNode;
}>;
export const RetainedPresentationFramePlacementContext = React.createContext<RetainedPresentationFramePlacement | null>(null);
/** A frame drawn apart from its body shares its overlay and motion through this channel. */
const RetainedPresentationFramePlacementPublisherContext = React.createContext<((placement: RetainedPresentationFramePlacement | null) => void) | null>(null);

export function usePublishRetainedPresentationFramePlacement(placement: RetainedPresentationFramePlacement | null): void {
    const publish = React.useContext(RetainedPresentationFramePlacementPublisherContext);
    React.useLayoutEffect(() => { publish?.(placement); }, [placement, publish]);
    React.useLayoutEffect(() => (publish ? () => publish(null) : undefined), [publish]);
}

export function RetainedPresentationGrip({ children }: Readonly<{ children: React.ReactNode }>): null {
    const placement = React.useMemo(() => ({ overlay: children }), [children]);
    usePublishRetainedPresentationFramePlacement(placement);
    return null;
}

export type RetainedPresentationFloatingBody = Readonly<{
    /** Wraps the chrome that draws the frame, wherever it is drawn (the floating layer, or in place). */
    frame: (node: React.ReactNode) => React.ReactElement;
    /**
     * Wraps the retained body, which stays in its owner's tree: it binds above the floating chrome and
     * moves with the frame's native motion.
     */
    body: (node: React.ReactNode) => React.ReactElement;
}>;

type FramePlacementChannel = Readonly<{
    publish: (placement: RetainedPresentationFramePlacement | null) => void;
    read: () => RetainedPresentationFramePlacement | null;
    subscribe: (listener: () => void) => () => void;
}>;

/**
 * Pairs floating chrome with its retained body. The body receives the frame placement
 * without rendering the presenter again.
 */
export function useRetainedPresentationFloatingBody(): RetainedPresentationFloatingBody {
    return React.useMemo(() => {
        let placement: RetainedPresentationFramePlacement | null = null;
        const listeners = new Set<() => void>();
        const channel: FramePlacementChannel = {
            publish(next) {
                if (next === placement) return;
                placement = next;
                for (const listener of [...listeners]) listener();
            },
            read: () => placement,
            subscribe(listener) {
                listeners.add(listener);
                return () => { listeners.delete(listener); };
            },
        };
        return {
            frame: (node) => <RetainedPresentationFramePlacementPublisherContext.Provider value={channel.publish}>
                {node}
            </RetainedPresentationFramePlacementPublisherContext.Provider>,
            body: (node) => <RetainedPresentationFloatingBodyScope channel={channel}>{node}</RetainedPresentationFloatingBodyScope>,
        };
    }, []);
}

function RetainedPresentationFloatingBodyScope(props: React.PropsWithChildren<Readonly<{ channel: FramePlacementChannel }>>): React.ReactElement {
    const placement = React.useSyncExternalStore(props.channel.subscribe, props.channel.read, props.channel.read);
    return <RetainedPresentationFloatingContext.Provider value>
        <RetainedPresentationFramePlacementContext.Provider value={placement}>{props.children}</RetainedPresentationFramePlacementContext.Provider>
    </RetainedPresentationFloatingContext.Provider>;
}

/** Route-stable source bodies share one presentation-slot portal across panes and routes. */
export type RetainedPresentationSlotEntry = Readonly<{
    /** Stable per-surface slot id (`presentationSlotId`). */
    slotId: string;
    /** The webview-bearing subtree to keep mounted above the router. */
    node: React.ReactNode;
    /** Last valid placeholder placement; visibility separately parks the retained body. */
    geometry: RetainedPresentationRect | null;
    /**
     * Set by the store: `geometry` is the placement of the current layout. A binder that has not measured
     * its frame yet, or whose frame is not drawn there yet, leaves the body at its last size, painting nothing.
     */
    placed?: boolean;
    clipGeometry?: RetainedPresentationRect | null;
    refreshGeometry?: RetainedPresentationGeometryRefresh;
    /** Whether the panel placeholder is currently on-screen (hidden ⇒ kept mounted off-screen). */
    visible: boolean;
    transition?: RetainedPresentationGeometryTransition | null;
    /**
     * The body is only being watched: the pointer passes through all of it to whatever presents it
     * (a floating frame beneath moves and expands by it). Keyboard focus is unaffected.
     */
    inputPassthrough?: boolean;
    framePlacement?: RetainedPresentationFramePlacement | null;
    /** Bound under the floating layer: it paints above in-flow bodies and the floating chrome. */
    floating?: boolean;
    /**
     * The page region's name. The portal stands above the router, outside the shell's main landmark,
     * so the presented slot is its own named region for landmark navigation.
     */
    accessibilityLabel?: string;
}>;

export type RetainedPresentationSlotsStore = Readonly<{
    /**
     * Register / update the webview subtree to render in the route-stable portal for a slot. Called on
     * every binder commit so the node + geometry stay fresh; the entry SURVIVES the binder's unmount
     * (that is the keep-alive) and is removed only by `removePortalEntry` or a `closed` lifecycle.
     */
    upsertPortalEntry: (entry: RetainedPresentationSlotEntry, binder?: object) => void;
    /**
     * Preserve the body and last placement, but park it off-screen without a visible binder. With
     * `binder`, only that binder's own registration is parked: another binder may present the slot now.
     */
    parkPortalEntry: (slotId: string, binder?: object) => void;
    /** Explicit close; a retiring rendered owner must not remove a newer binding of the same slot. */
    removePortalEntry: (slotId: string, expected?: Readonly<{ node: React.ReactNode }>) => void;
    /** Refresh only presented entries; parked sources have no active geometry owner. */
    refreshPortalGeometry: RetainedPresentationGeometryRefresh;
    /** Referentially-stable snapshot of the registered portal entries (for `useSyncExternalStore`). */
    getPortalSnapshot: () => readonly RetainedPresentationSlotEntry[];
    /** Subscribe to portal-registry mutations. */
    subscribePortal: (listener: () => void) => () => void;
}>;

function portalEntriesEqual(
    a: RetainedPresentationSlotEntry,
    b: RetainedPresentationSlotEntry,
): boolean {
    return a.slotId === b.slotId
        && a.node === b.node
        && a.visible === b.visible
        && a.placed === b.placed
        && a.framePlacement === b.framePlacement
        && a.refreshGeometry === b.refreshGeometry
        && (a.inputPassthrough ?? false) === (b.inputPassthrough ?? false)
        && (a.floating ?? false) === (b.floating ?? false)
        && a.accessibilityLabel === b.accessibilityLabel
        && a.transition?.durationMs === b.transition?.durationMs
        && a.transition?.easingCss === b.transition?.easingCss
        && a.transition?.properties === b.transition?.properties
        && a.geometry?.x === b.geometry?.x
        && a.geometry?.y === b.geometry?.y
        && a.geometry?.width === b.geometry?.width
        && a.geometry?.height === b.geometry?.height
        && rectsEqual(a.clipGeometry ?? null, b.clipGeometry ?? null);
}

export function createRetainedPresentationSlotsStore(): RetainedPresentationSlotsStore {
    // Portal registry. Insertion-ordered so the overlay paint order is stable; a cached snapshot array
    // keeps `getPortalSnapshot` referentially stable between mutations (required by useSyncExternalStore).
    const portalBySlot = new Map<string, RetainedPresentationSlotEntry>();
    const portalListeners = new Set<() => void>();
    let portalSnapshot: readonly RetainedPresentationSlotEntry[] = [];
    // Two binders can hold one slot at once (a pane kept mounted, hidden, beside the pane that now
    // presents the slot after a layout change). The slot remembers which binder registered it last.
    const binderBySlot = new Map<string, object>();

    function rebuildPortalSnapshot(): void {
        portalSnapshot = Array.from(portalBySlot.values());
    }
    function notifyPortal(): void {
        for (const listener of [...portalListeners]) listener();
    }

    function removePortalEntry(slotId: string, expected?: Readonly<{ node: React.ReactNode }>): void {
        if (expected && portalBySlot.get(slotId)?.node !== expected.node) return;
        if (!portalBySlot.delete(slotId)) return;
        binderBySlot.delete(slotId);
        rebuildPortalSnapshot();
        notifyPortal();
    }

    function parkPortalEntry(slotId: string, binder?: object): void {
        const existing = portalBySlot.get(slotId);
        if (!existing) return;
        if (binder && binderBySlot.get(slotId) !== binder) return;
        const next = {
            ...existing,
            visible: false,
        };
        if (portalEntriesEqual(existing, next)) return;
        portalBySlot.set(slotId, next);
        rebuildPortalSnapshot();
        notifyPortal();
    }

    return {
        upsertPortalEntry(entry, binder) {
            const existing = portalBySlot.get(entry.slotId);
            // A hidden binder never takes the body from another binder that presents it.
            if (binder && existing?.visible && !entry.visible && binderBySlot.get(entry.slotId) !== binder) return;
            if (binder) binderBySlot.set(entry.slotId, binder);
            const rect = entry.geometry;
            // A binder can present before its frame is measured or drawn where it stands (a handoff, a
            // reopened pane). The body keeps its last size so it does not reflow, but it is placed, and
            // painted, only at a valid rectangle of the current layout: never at a previous one.
            const placed = !!rect && Number.isFinite(rect.x) && Number.isFinite(rect.y)
                && Number.isFinite(rect.width) && Number.isFinite(rect.height)
                && rect.width > 0 && rect.height > 0;
            entry = { ...entry, placed, geometry: placed ? rect : existing?.geometry ?? null };
            if (existing && portalEntriesEqual(existing, entry)) {
                return;
            }
            portalBySlot.set(entry.slotId, entry);
            rebuildPortalSnapshot();
            notifyPortal();
        },
        parkPortalEntry,
        removePortalEntry,
        refreshPortalGeometry(target, viewport) {
            for (const entry of portalSnapshot) {
                if (entry.visible) entry.refreshGeometry?.(target, viewport);
            }
        },
        getPortalSnapshot() {
            return portalSnapshot;
        },
        subscribePortal(listener) {
            portalListeners.add(listener);
            return () => {
                portalListeners.delete(listener);
            };
        },
    };
}

const RetainedPresentationSlotsContext = React.createContext<RetainedPresentationSlotsStore | null>(null);

/** Bind an existing retention owner without mounting another portal host. */
export function RetainedPresentationSlotsScope(props: React.PropsWithChildren<Readonly<{
    store: RetainedPresentationSlotsStore;
}>>): React.ReactElement {
    return <RetainedPresentationSlotsContext.Provider value={props.store}>{props.children}</RetainedPresentationSlotsContext.Provider>;
}

const portalStyles = StyleSheet.create(() => ({
    // The overlay container fills the app and never intercepts touches itself — only the positioned
    // webview slots are interactive (`box-none`).
    overlay: {
        ...StyleSheet.absoluteFill,
    },
    floatingLayer: {
        ...StyleSheet.absoluteFill,
        zIndex: FLOATING_LAYER_Z_INDEX,
    },
}));

/**
 * Route-stable portal host. Renders every registered webview subtree ONCE, above the route Stack,
 * each positioned over its panel placeholder by the slot geometry. Because this host is mounted in the
 * provider (outside the router), the webview React instance survives panel unmount/remount — a route
 * change repositions the overlay instead of reloading the page.
 */
export const RetainedPresentationPortalHost = React.memo(function RetainedPresentationPortalHost(props: Readonly<{
    /** Only the app root's portal hosts the floating layer; see `RetainedPresentationFloatingLayer`. */
    floatingLayerRef?: (node: View | null) => void;
    /** Native: the chrome presented into the layer, drawn inside it. */
    floatingChrome?: React.ReactNode;
    onFloatingLayerLayout?: () => void;
}> = {}): React.ReactElement | null {
    const store = React.useContext(RetainedPresentationSlotsContext);
    const overlayRef = React.useRef<View | null>(null);
    const [origin, setOrigin] = React.useState({ x: 0, y: 0 });
    const measureOrigin = React.useCallback(() => {
        overlayRef.current?.measureInWindow((x, y) => {
            if (!Number.isFinite(x) || !Number.isFinite(y)) return;
            setOrigin(previous => previous.x === x && previous.y === y ? previous : { x, y });
        });
    }, []);
    const subscribe = React.useCallback(
        (listener: () => void) => (store ? store.subscribePortal(listener) : () => {}),
        [store],
    );
    const getSnapshot = React.useCallback(
        (): readonly RetainedPresentationSlotEntry[] => (store ? store.getPortalSnapshot() : EMPTY_PORTAL_ENTRIES),
        [store],
    );
    const entries = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const geometryDemanded = entries.some(entry => entry.visible && entry.refreshGeometry !== undefined);
    React.useEffect(() => {
        if (!store || !geometryDemanded || Platform.OS !== 'web' || typeof window === 'undefined') return;
        const refresh = (event: Event) => {
            store.refreshPortalGeometry(event.target);
            if (event.type !== 'scroll' || scrollTargetCanMoveNode(event.target, overlayRef.current)) {
                measureOrigin();
            }
        };
        window.addEventListener('scroll', refresh, { capture: true, passive: true });
        window.addEventListener('resize', refresh, { passive: true });
        return () => { window.removeEventListener('scroll', refresh, true); window.removeEventListener('resize', refresh); };
    }, [geometryDemanded, measureOrigin, store]);
    React.useLayoutEffect(() => {
        if (!geometryDemanded || Platform.OS !== 'web') return;
        return observeWebRetainedPresentationLayout(overlayRef.current, measureOrigin);
    }, [geometryDemanded, measureOrigin]);
    // A destination can occupy a split pane rather than the whole window. Binders measure in
    // window coordinates; subtract this portal's live origin without moving its retained DOM.
    // Measure on initial entry activation; layout/resize/ancestor-scroll observers track moves thereafter.
    const hasEntries = entries.length > 0;
    React.useLayoutEffect(() => {
        if (!hasEntries) return;
        measureOrigin();
    }, [hasEntries, measureOrigin]);
    if (entries.length === 0 && !props.floatingLayerRef) {
        return null;
    }
    return (
        <View ref={overlayRef} onLayout={hasEntries ? measureOrigin : undefined} testID="browser-presentation-portal-host" style={portalStyles.overlay} pointerEvents="box-none">
            {props.floatingLayerRef ? (
                // Ordered by z-index, never by moving slots: a moved DOM node would reload its iframe.
                <View ref={props.floatingLayerRef} onLayout={props.onFloatingLayerLayout} collapsable={false}
                    testID="retained-presentation-floating-layer" style={portalStyles.floatingLayer} pointerEvents="box-none">
                    {props.floatingChrome}
                </View>
            ) : null}
            {entries.map((entry) => (
                <RetainedPresentationPortalSlot
                    key={entry.slotId}
                    entry={entry}
                    origin={origin}
                />
            ))}
        </View>
    );
});

const RetainedPresentationPortalSlot = React.memo(function RetainedPresentationPortalSlot({ entry, origin }: Readonly<{ entry: RetainedPresentationSlotEntry; origin: Readonly<{ x: number; y: number }> }>) {
    const store = React.useContext(RetainedPresentationSlotsContext);
    const motion = entry.framePlacement?.nativeMotion;
    const overlay = entry.framePlacement?.overlay;
    // Keep React overlay elements and JS custody callbacks out of animated worklet closures.
    const x = motion?.x;
    const y = motion?.y;
    const width = motion?.width;
    const height = motion?.height;
    const anchorX = motion?.anchorX ?? 0;
    const anchorY = motion?.anchorY ?? 0;
    const chromeHeight = motion?.chromeHeight ?? 0;
    const clipped = React.useMemo(() => entry.geometry && entry.clipGeometry
        ? intersectRetainedPresentationRects(entry.geometry, entry.clipGeometry) : entry.geometry,
    [entry.geometry, entry.clipGeometry]);
    const visible = entry.visible && !!clipped && clipped.width > 0 && clipped.height > 0;
    // Awaiting its placement the body stays presented (its reads and streams keep running) but is not
    // painted and takes no pointer: only the paint waits for the frame.
    const painted = visible && entry.placed !== false;
    const body = <RetainedPresentationEntryLifetime entry={entry} store={store}>
        <PluginSurfaceFocusEligibilityProvider active={visible}>
            <RetainedPresentationSlotGeometryProvider slotId={entry.slotId} rect={clipped}>
                {entry.node}
            </RetainedPresentationSlotGeometryProvider>
        </PluginSurfaceFocusEligibilityProvider>
    </RetainedPresentationEntryLifetime>;
    const animatedStyle = useAnimatedStyle(() => ({
        ...(width && height ? {
            width: width.value,
            height: Math.max(0, height.value - chromeHeight),
        } : {}),
        transform: [
            { translateX: x ? x.value - anchorX : 0 },
            { translateY: y ? y.value - anchorY : 0 },
        ],
    }), [anchorX, anchorY, chromeHeight, height, width, x, y]);
    return <Animated.View
        testID={`browser-presentation-portal-slot-${entry.slotId}`}
        {...resolvePaneUnderlayAccessibilityProps(!painted, Platform.OS === 'web')}
        {...(Platform.OS === 'web' && entry.accessibilityLabel ? { role: 'region' as const, 'aria-label': entry.accessibilityLabel } : null)}
        style={Platform.OS === 'web' ? resolvePortalSlotStyle(entry, origin) : [resolvePortalSlotStyle(entry, origin), animatedStyle]}
        pointerEvents={painted && overlay ? 'box-none' : painted && !entry.inputPassthrough ? 'auto' : 'none'}
    >
        <View style={entry.geometry && clipped && entry.clipGeometry ? {
            position: 'absolute', left: entry.geometry.x - clipped.x, top: entry.geometry.y - clipped.y,
            width: entry.geometry.width, height: entry.geometry.height,
        } : { flex: 1 }} pointerEvents={painted && !entry.inputPassthrough ? 'auto' : 'none'}>{body}</View>
        {painted ? overlay : null}
    </Animated.View>;
});

const EMPTY_PORTAL_ENTRIES: readonly RetainedPresentationSlotEntry[] = [];

/**
 * Position a portal slot over its panel placeholder. A hidden slot (route changed away, or no measured
 * geometry yet) is kept MOUNTED but parked off-screen so its native/DOM webview is preserved without
 * painting over the active route.
 */
function resolvePortalSlotStyle(entry: RetainedPresentationSlotEntry, origin: Readonly<{ x: number; y: number }>): ViewStyle {
    const rect = entry.geometry && entry.clipGeometry
        ? intersectRetainedPresentationRects(entry.geometry, entry.clipGeometry) : entry.geometry;
    if (!entry.visible || !rect || rect.width <= 0 || rect.height <= 0) {
        return { position: 'absolute', left: -100000, top: 0, width: 1, height: 1, opacity: 0 };
    }
    // Presented but not placed for this layout: kept at its last size (no reflow), painting nothing.
    if (entry.placed === false) {
        return { ...resolveFloatingFramePlacementStyle({ ...rect, x: rect.x - origin.x, y: rect.y - origin.y }), opacity: 0 };
    }
    return {
        // The frame owner's placement: on web a transform, so the slot and a settling frame travel
        // on the compositor together; native keeps its offsets under the shared native motion.
        ...resolveFloatingFramePlacementStyle({ ...rect, x: rect.x - origin.x, y: rect.y - origin.y }),
        ...(entry.clipGeometry ? { overflow: 'hidden' as const } : {}),
        ...(entry.floating ? { zIndex: FLOATING_BODY_Z_INDEX } : {}),
        // A settling frame and the body it presents travel on the same curve (web only).
        ...(entry.transition && Platform.OS === 'web' ? {
            transitionProperty: entry.transition.properties,
            transitionDuration: `${entry.transition.durationMs}ms`,
            transitionTimingFunction: entry.transition.easingCss,
        } : {}),
    };
}

/**
 * Route-stable retention + portal provider. Mount once OUTSIDE the route stack (the app root layout)
 * so a single store + portal host survive every route/panel mount-unmount cycle.
 */
export function RetainedPresentationSlotsProvider(
    props: React.PropsWithChildren<{ store?: RetainedPresentationSlotsStore }>,
): React.ReactElement {
    const storeRef = React.useRef<RetainedPresentationSlotsStore | null>(null);
    if (storeRef.current === null) {
        storeRef.current = props.store ?? createRetainedPresentationSlotsStore();
    }
    const [layerNode, setLayerNode] = React.useState<View | null>(null);
    // Native draws presented chrome inside the layer itself, once it knows where the layer stands.
    const [nativeLayerRect, setNativeLayerRect] = React.useState<RetainedPresentationRect | null>(null);
    const [nativeChrome, setNativeChrome] = React.useState<ReadonlyMap<string, React.ReactNode>>(EMPTY_FLOATING_CHROME);
    const measureNativeLayer = React.useCallback(() => {
        layerNode?.measureInWindow?.((x, y, width, height) => {
            if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return;
            const next = { x, y, width, height };
            setNativeLayerRect(previous => rectsEqual(previous, next) ? previous : next);
        });
    }, [layerNode]);
    const placeNativeChrome = React.useCallback((id: string, node: React.ReactNode | null) => {
        setNativeChrome((previous) => {
            if (node === null ? !previous.has(id) : previous.get(id) === node) return previous;
            const next = new Map(previous);
            if (node === null) next.delete(id);
            else next.set(id, node);
            return next;
        });
    }, []);
    const floatingLayer = React.useMemo(() => Platform.OS === 'web'
        ? resolveWebFloatingLayer(layerNode)
        : resolveNativeFloatingLayer(nativeLayerRect, placeNativeChrome), [layerNode, nativeLayerRect, placeNativeChrome]);
    const floatingChrome = React.useMemo(
        () => (Platform.OS === 'web' || nativeChrome.size === 0
            ? undefined
            : Array.from(nativeChrome, ([id, node]) => (
                <React.Fragment key={id}>{node}</React.Fragment>
            ))),
        [nativeChrome],
    );
    return (
        <RetainedPresentationSlotsContext.Provider value={storeRef.current}>
            <RetainedPresentationFloatingLayerContext.Provider value={floatingLayer}>
                {props.children}
            </RetainedPresentationFloatingLayerContext.Provider>
            <RetainedPresentationPortalHost
                floatingLayerRef={setLayerNode}
                onFloatingLayerLayout={Platform.OS === 'web' ? undefined : measureNativeLayer}
                floatingChrome={floatingChrome}
            />
        </RetainedPresentationSlotsContext.Provider>
    );
}

const EMPTY_FLOATING_CHROME: ReadonlyMap<string, React.ReactNode> = new Map();

/** Native draws presented chrome in the root layer; the layer stands where it measured itself. */
function resolveNativeFloatingLayer(
    rect: RetainedPresentationRect | null,
    place: (id: string, node: React.ReactNode | null) => void,
): RetainedPresentationFloatingLayer | null {
    if (!rect) return null;
    return {
        present: (child) => <NativeFloatingLayerEntry place={place}>{child}</NativeFloatingLayerEntry>,
        measure: () => rect,
    };
}

function NativeFloatingLayerEntry(props: React.PropsWithChildren<Readonly<{
    place: (id: string, node: React.ReactNode | null) => void;
}>>): null {
    const id = React.useId();
    const { place, children } = props;
    React.useLayoutEffect(() => { place(id, children); }, [children, id, place]);
    React.useLayoutEffect(() => () => place(id, null), [id, place]);
    return null;
}

/** On web the layer's host node is its DOM element: chrome portals into it with React DOM. */
function resolveWebFloatingLayer(node: unknown): RetainedPresentationFloatingLayer | null {
    if (Platform.OS !== 'web' || !node) return null;
    const element = node as { getBoundingClientRect?: () => { left: number; top: number; width: number; height: number } };
    if (typeof element.getBoundingClientRect !== 'function') return null;
    const createPortal = (requireReactDOM() as { createPortal?: (child: React.ReactNode, target: unknown) => React.ReactNode }).createPortal;
    if (!createPortal) return null;
    return {
        present: (child) => createPortal(child, node),
        measure: () => {
            const rect = element.getBoundingClientRect!();
            return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
        },
    };
}

/**
 * Read the route-stable retention store. Returns `null` when no provider is mounted (e.g. isolated
 * tests / surfaces not yet under the provider); callers fall back to component-local retention so
 * behavior is unchanged in that case.
 */
export function useOptionalRetainedPresentationSlotsStore(): RetainedPresentationSlotsStore | null {
    return React.useContext(RetainedPresentationSlotsContext);
}

export type UseRetainedPresentationSlotInput = Readonly<{
    slotId: string;
    node: React.ReactNode;
    geometry?: RetainedPresentationRect | null;
    clipGeometry?: RetainedPresentationRect | null;
    refreshGeometry?: RetainedPresentationGeometryRefresh;
    visible?: boolean;
    transition?: RetainedPresentationGeometryTransition | null;
    inputPassthrough?: boolean;
    framePlacement?: RetainedPresentationFramePlacement | null;
    /** See `RetainedPresentationSlotEntry.accessibilityLabel`. */
    accessibilityLabel?: string;
    /**
     * When `true`, this binder is the active host for the slot and registers its `node` into the
     * route-stable portal. When `false` (no provider, or the caller opted out), nothing is registered
     * and the caller renders the `node` inline itself.
     */
    enabled?: boolean;
    /** A source can dispose on ordinary exit while retaining an actual route handoff. */
    retainOnUnmount?: () => boolean;
}>;

export type UseRetainedPresentationSlotResult = Readonly<{
    /** Whether the webview is being hosted by the route-stable portal (vs. rendered inline). */
    portalActive: boolean;
}>;

/**
 * Bind a slot's webview subtree into the route-stable portal. The binder calls this on every commit
 * so the `node` + geometry stay fresh; crucially it does NOT remove the entry when the binder
 * unmounts — that retention is what preserves the webview across a route change. Unmount parks the
 * entry off-screen/non-interactive. Sources may opt into ordinary-exit disposal with
 * `retainOnUnmount`; replacement binders take custody before that disposal. Otherwise an explicit
 * close or closed lifecycle removes the entry. With no provider (or `enabled` false) the hook is inert and
 * `portalActive` is false, so the caller renders inline and behavior is unchanged.
 */
export function useRetainedPresentationSlot(
    input: UseRetainedPresentationSlotInput,
): UseRetainedPresentationSlotResult {
    const store = React.useContext(RetainedPresentationSlotsContext);
    const floating = React.useContext(RetainedPresentationFloatingContext);
    const enabled = (input.enabled ?? true) && store !== null;
    const layoutActive = useLayoutPresentationActive();
    const visible = layoutActive && (input.visible ?? true);
    // Each slot activation keeps only its committed registration. An aborted render or a later
    // slot id must not redirect the retiring binder's expected-node cleanup.
    const registration = React.useMemo(() => ({ input }), [enabled, input.slotId, store]);

    React.useLayoutEffect(() => {
        if (!enabled || !store) return;
        registration.input = input;
        store.upsertPortalEntry({
            slotId: input.slotId,
            node: input.node,
            geometry: input.geometry ?? null,
            clipGeometry: input.clipGeometry,
            refreshGeometry: input.refreshGeometry,
            visible,
            transition: input.transition ?? null,
            inputPassthrough: input.inputPassthrough ?? false,
            framePlacement: input.framePlacement ?? null,
            floating,
            accessibilityLabel: input.accessibilityLabel,
        }, registration);
    });

    React.useLayoutEffect(() => {
        if (!enabled || !store) return undefined;
        return () => {
            // Do not remove the entry: keep the webview mounted, but make it non-interactive while no
            // route/panel binder owns its visible geometry.
            store.parkPortalEntry(input.slotId, registration);
        };
    }, [enabled, input.slotId, registration, store]);

    React.useEffect(() => {
        if (!enabled || !store) return;
        return () => {
            // Replacement binders publish during layout. Retire an ordinary exit afterwards,
            // only if this is still our node; a same-commit presenter handoff keeps its body.
            if (registration.input.retainOnUnmount?.() === false) {
                store.removePortalEntry(input.slotId, { node: registration.input.node });
            }
        };
    }, [enabled, input.slotId, registration, store]);

    return { portalActive: enabled };
}

function rectsEqual(a: RetainedPresentationRect | null, b: RetainedPresentationRect | null): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export type RetainedPresentationSlotBinderProps = Readonly<{
    /** Stable per-surface slot id (`presentationSlotId`). */
    slotId: string;
    /** Whether this surface is currently on-screen (hidden ⇒ kept mounted off-screen in the portal). */
    visible?: boolean;
    /**
     * Opt-in. When `true` (and a provider is mounted), the `children` are hosted by the route-stable
     * portal and this binder renders only a measuring placeholder. When `false` / no provider, the
     * `children` render inline (current behavior) — so adopting this is a no-op until a surface flips it
     * on for the desktop/streamed webview path.
     */
    enabled?: boolean;
    /**
     * The presentation already knows where the body stands in window space (a floating frame moves
     * by position, which a layout observer does not report). Supplied, it replaces measurement.
     */
    windowGeometry?: RetainedPresentationRect | null;
    windowClipGeometry?: RetainedPresentationRect | null;
    transition?: RetainedPresentationGeometryTransition | null;
    /** See `RetainedPresentationSlotEntry.inputPassthrough`. */
    inputPassthrough?: boolean;
    /** The presented body's region name (see `RetainedPresentationSlotEntry.accessibilityLabel`). */
    accessibilityLabel?: string;
    children: React.ReactNode;
    retainOnUnmount?: () => boolean;
}>;

/**
 * Host a surface's webview subtree in the route-stable portal, keyed by `slotId`. The binder measures
 * its placeholder in WINDOW coordinates (the portal overlay is window-absolute) and feeds that geometry
 * to the portal so the hosted webview paints over the placeholder. Because the portal lives above the
 * router, the webview instance survives this binder's unmount on a route change.
 *
 * When `enabled` is false or no provider is mounted, the children render inline unchanged.
 */
export function RetainedPresentationSlotBinder(props: RetainedPresentationSlotBinderProps): React.ReactElement {
    const framePlacement = React.useContext(RetainedPresentationFramePlacementContext);
    const layoutActive = useLayoutPresentationActive();
    const viewport = React.useContext(RetainedPresentationViewportContext);
    const placeholderRef = React.useRef<View | null>(null);
    const [geometry, setGeometry] = React.useState<RetainedPresentationRect | null>(null);
    const [clipGeometry, setClipGeometry] = React.useState<RetainedPresentationRect | null>(null);
    const measurement = React.useRef(viewport);
    measurement.current = viewport;
    const updateGeometry = React.useCallback((next: RetainedPresentationRect | null) => {
        setGeometry((prev) => (rectsEqual(prev, next) ? prev : next));
    }, []);
    const measure = React.useCallback<RetainedPresentationGeometryRefresh>((target, scrollViewport) => {
        const node = placeholderRef.current;
        const viewport = measurement.current;
        if (!node || typeof node.measureInWindow !== 'function' || (scrollViewport && viewport !== scrollViewport)) return;
        if (typeof Node !== 'undefined' && node instanceof Node && target instanceof Node && !target.contains(node)) return;
        const web = Platform.OS === 'web' ? readWebRetainedPresentationGeometry(node) : null;
        if (web) {
            // A frame still entering (invisible or mid-motion) is not a placement: the body waits for it.
            updateGeometry(web.settled ? web.geometry : null);
            setClipGeometry(previous => rectsEqual(previous, web.clipGeometry) ? previous : web.clipGeometry);
            return;
        }
        node.measureInWindow((x, y, width, height) => {
            if (!Number.isFinite(width) || !Number.isFinite(height)) return;
            updateGeometry({ x, y, width, height });
        });
        if (viewport) viewport.measure(next => setClipGeometry(previous => rectsEqual(previous, next) ? previous : next));
        else setClipGeometry(previous => previous === null ? previous : null);
    }, [updateGeometry]);
    // A layout observer delivery places the body before the browser paints that layout, so the body never
    // stands a frame behind its frame. Refreshes (a pane's motion settling, a scroll) may arrive inside a
    // React commit, where a synchronous flush is refused; they measure and commit as usual.
    const place = React.useCallback((target?: EventTarget | null) => {
        if (Platform.OS !== 'web') { measure(target); return; }
        (requireReactDOM() as { flushSync: (run: () => void) => void }).flushSync(() => measure(target));
    }, [measure]);
    const onLayout = React.useCallback((_event: LayoutChangeEvent) => {
        // `onLayout` x/y are parent-relative; re-measure in window coordinates for the absolute overlay.
        measure();
    }, [measure]);
    const retainedCurrentUiContext = useRetainedCurrentUiContextNode(props.children);
    const retainedTab = useRetainedDetailsTabNode(retainedCurrentUiContext);
    const retainedDestination = useRetainedDestinationNode(retainedTab);
    const retainedPageCover = useRetainedPageFloatingCoverNode(retainedDestination);
    // The body's pane scope keeps its right-sidebar chooser above the router (an ended preview's
    // Go to Services opens that scope's own Services tab). The owner is a stable ref per scope.
    const sideActions = React.useContext(RightSidebarActionsContext);
    // It also keeps the slot's bottom-chrome reservation: a phone cockpit screen that already reserves the
    // tab bar and the Voice bar zeroes them for its subtree, and a body hosted above the router must not reserve them again.
    const bottomChrome = useSessionCockpitBottomChrome();
    const retainedScope = React.useMemo(() => (
        <RightSidebarActionsContext.Provider value={sideActions}>
            <SessionCockpitBottomChromeProvider value={bottomChrome}>{retainedPageCover}</SessionCockpitBottomChromeProvider>
        </RightSidebarActionsContext.Provider>
    ), [bottomChrome, retainedPageCover, sideActions]);
    const retainedFocus = useRetainedPluginSurfaceFocusNode(retainedScope);
    // Placement echoes must not mint a new content tree and notify the portal's subscribers.
    // Captured scope and actual child changes still replace their respective wrappers.
    const focusEligibleChildren = React.useMemo(() => (
        <PluginSurfaceFocusEligibilityProvider active={props.visible ?? true}>
            {retainedFocus}
        </PluginSurfaceFocusEligibilityProvider>
    ), [props.visible, retainedFocus]);

    const { portalActive } = useRetainedPresentationSlot({
        slotId: props.slotId,
        node: focusEligibleChildren,
        geometry: props.windowGeometry !== undefined ? props.windowGeometry : geometry,
        // Explicit placement replaces measurement, including the placeholder's former pane clip.
        // A presentation that needs clipping supplies its matching windowClipGeometry explicitly.
        clipGeometry: props.windowClipGeometry !== undefined ? props.windowClipGeometry
            : props.windowGeometry !== undefined ? null : clipGeometry,
        refreshGeometry: measure,
        visible: props.visible ?? true,
        enabled: props.enabled,
        transition: props.transition,
        inputPassthrough: props.inputPassthrough,
        accessibilityLabel: props.accessibilityLabel,
        framePlacement,
        retainOnUnmount: props.retainOnUnmount,
    });
    const measureLayout = props.windowGeometry === undefined && props.visible !== false && layoutActive;
    React.useLayoutEffect(() => {
        if (!portalActive || !measureLayout || Platform.OS !== 'web') return;
        const stop = observeWebRetainedPresentationLayout(placeholderRef.current, place);
        return () => {
            stop?.();
            // The next presentation is a new layout: its frame is measured again before the body shows.
            updateGeometry(null);
        };
    }, [measureLayout, place, portalActive, updateGeometry]);
    const onPortalActiveChange = framePlacement?.nativeMotion?.onPortalActiveChange;
    React.useEffect(() => {
        if (!portalActive || !onPortalActiveChange) return;
        onPortalActiveChange(true);
        return () => onPortalActiveChange(false);
    }, [portalActive, onPortalActiveChange]);

    if (!portalActive) {
        return <RetainedPresentationInlineLifetime>{focusEligibleChildren}</RetainedPresentationInlineLifetime>;
    }
    return (
        <View
            ref={placeholderRef}
            testID={`browser-keepalive-placeholder-${props.slotId}`}
            style={keepAliveStyles.placeholder}
            onLayout={onLayout}
        />
    );
}

const keepAliveStyles = StyleSheet.create(() => ({
    placeholder: {
        flex: 1,
    },
}));
