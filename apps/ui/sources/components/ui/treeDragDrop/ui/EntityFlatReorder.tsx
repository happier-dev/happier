import { WEB_MENU_ROW_SELECTOR } from '@/keyboard/webFocusableElements';
import * as React from 'react';
import { I18nManager, Platform, View, type LayoutChangeEvent, type ScrollView } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useAnimatedReaction, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';
import { AnchoredListPositionV1Schema, resolveAnchoredListMoveV1, type AnchoredListPositionV1 } from '@happier-dev/protocol/actions/anchoredListOrderV1';
import { entityDragScopesEqualV1, type EntityDragItemV1, type EntityDragKindV1, type EntityDragScopeV1, type EntityDropAdmissionV1, type EntityDropEffectV1, type EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import { HAPPIER_CARRIED_SOURCE_OPACITY, describeHappierDropAnnouncement, resolveHappierDropChooserSections, resolveHappierStagedMoveKey } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { usePopoverScrollSourceRef } from '@/components/ui/popover/PopoverScrollSource';
import { t } from '@/text';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';
import { createEntityDragGestureAdapter, ENTITY_DRAG_ACTIVATION_DISTANCE_PX } from '../entityDragGestureAdapter';
import { ENTITY_DROP_UNCHANGED_CODES } from '../entityDropNoChange';
import { useEntityDragDestinations, useEntityDragDropRuntime, useEntityDragSource, useEntityDragSourceState } from '../entityDragDropHooks';
import type { EntityDragDropRuntime, EntityDragCarry } from '../entityDragDropTypes';
import { useTreeDropRegistry } from '../registry/useTreeDropRegistry';
import { measureWindowBounds, readWindowBounds } from '../registry/measureWindowBounds';
import { useDragSessionBoundsEpoch } from '../registry/useDragSessionWindowBounds';
import type { WindowBounds, WindowPointer } from '../treeDragDropTypes';
import { useTreeDropAutoscroll } from '../autoscroll/useTreeDropAutoscroll';
import { entityFlatPositionAtIndex, resolveEntityFlatRowPosition, type EntityFlatAxis } from '../geometry/entityFlatListStrategy';
import { ENTITY_STAGED_MOVE_DOCK_PLACEMENT, EntityDragGripTrigger, EntityStagedMoveDock, StagedMoveDockSlotContext, useEntityStagedMoveHints, type EntityDragGripKeyEvent } from './EntityReleasePreview';
import { EntityDropSettledFeedback } from './EntityDropSettledFeedback';
import { EntityDragGripChooser } from './EntityDragGripChooser';
import { useEntityDropOutcome } from './entityDropOutcome';
import { TreeDropIndicatorLine } from './TreeDropIndicatorLine';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { entityReorderOutcome } from '../entityReorderOutcome';

export type EntityFlatReorderBinding = Readonly<{
    scope: EntityDragScopeV1 | null;
    kind: EntityDragKindV1;
    items: readonly Readonly<{ id: string; title: string }>[];
    getItem(id: string): EntityDragItemV1 | null;
    getSourceId(item: EntityDragItemV1): string | null;
    /** The rendered sequence this source can move within, when it belongs to a group. */
    moveIdsOf?(sourceId: string): readonly string[];
    /** Domains with layout policy project placement through their saved-layout owner. */
    projectMove?(sourceId: string, position: AnchoredListPositionV1): readonly string[] | null;
    resolve(sourceId: string, position: AnchoredListPositionV1): EntityDropAdmissionV1;
    execute(effect: EntityDropEffectV1): Promise<EntityDropOutcomeV1>;
}>;

function entityReorderActionFailure(code?: string): EntityDropOutcomeV1 {
    const unknown = !code || code === 'outcome_unknown' || code === 'server_unreachable' || code === 'action_failed';
    return { status: unknown ? 'unknown' : 'refused', reason: {
        code: code ?? 'reorder_outcome_unknown',
        message: resolveActionExecutionFailureMessage({ ok: false, errorCode: code },
            t(unknown ? 'entityDragDrop.preview.unknownDetail' : 'entityDragDrop.reasons.generic'))!,
    } };
}

/** Checked domain save projections preserve canonical Action failure codes on rejection. */
export async function settleEntityReorderWrite(write: () => Promise<void>): Promise<EntityDropOutcomeV1> {
    try {
        await write();
        return { status: 'applied' };
    } catch (error) {
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
        return entityReorderActionFailure(code);
    }
}

/** Every flat-list Action joins the incumbent mounted approval and Account lifetime owner. */
export function useEntityReorderAction(scope: EntityDragScopeV1 | null) {
    const { execute } = useMountedActionExecution(scope);
    return React.useCallback((effect: EntityDropEffectV1) => executeEntityReorderAction(effect, execute), [execute]);
}

/** Only settled execution results reach the drag outcome projection. */
async function executeEntityReorderAction(effect: EntityDropEffectV1,
    execute: ReturnType<typeof useMountedActionExecution>['execute']): Promise<EntityDropOutcomeV1> {
    const { ActionIdSchema } = await import('@happier-dev/protocol/actions/actionIds');
    try {
        const actionId = ActionIdSchema.parse(effect.actionId);
        const result = await execute(actionId, effect.input);
        if (!result.ok) return entityReorderActionFailure(result.errorCode);
        const outcome = result.result;
        if (outcome && typeof outcome === 'object' && 'status' in outcome && outcome.status !== 'applied') {
            return entityReorderOutcome({ status: outcome.status === 'unknown' ? 'unknown' : 'refused',
                reason: 'reason' in outcome && typeof outcome.reason === 'string' ? outcome.reason : 'reorder_unavailable' });
        }
        return { status: 'applied' };
    } catch {
        return { status: 'unknown', reason: { code: 'reorder_outcome_unknown', message: t('entityDragDrop.preview.unknownDetail') } };
    }
}

export function entityReorderRefused(code: string): EntityDropAdmissionV1 {
    return { status: 'refused', reason: { code, message: t(ENTITY_DROP_UNCHANGED_CODES.has(code) ? 'entityDragDrop.reasons.noChange' : 'entityDragDrop.reasons.gone') } };
}

function entityReorderPreviewForTitle(position: AnchoredListPositionV1, targetTitle: string | undefined, axis: EntityFlatAxis = 'vertical'): import('@happier-dev/protocol/plugins/ui').EntityDropPreviewV1 {
    const target = targetTitle ?? t('entityDragDrop.organize.title');
    const before = position.placement === 'before';
    if (axis === 'horizontal') {
        return { glyph: 'move', verb: t(before ? 'entityDragDrop.preview.moveBefore' : 'entityDragDrop.preview.moveAfter', { target }), target };
    }
    return { glyph: before ? 'above' : 'below', verb: t(before ? 'entityDragDrop.preview.moveAbove' : 'entityDragDrop.preview.moveBelow', { target }), target };
}

/** A place in the list's own reading direction: above/below in a column, before/after along a row (a strip). */
export function entityReorderPreview(position: AnchoredListPositionV1, items: EntityFlatReorderBinding['items'], axis: EntityFlatAxis = 'vertical'): import('@happier-dev/protocol/plugins/ui').EntityDropPreviewV1 {
    return entityReorderPreviewForTitle(position, items.find(item => item.id === position.anchorId)?.title, axis);
}

type FlatContext = Readonly<{
    id: string;
    runtime: EntityDragDropRuntime;
    binding: EntityFlatReorderBinding;
    itemsById: ReadonlyMap<string, EntityFlatReorderBinding['items'][number]>;
    sourceIdToItemId: ReadonlyMap<string, string>;
    rowTargetIds: ReadonlySet<string>;
    acceptedKinds: readonly EntityDragKindV1[];
    readCachedRowBounds(id: string): WindowBounds | null | undefined;
    writeCachedRowBounds(id: string, bounds: WindowBounds | null): void;
    invalidateRowBounds(id?: string): void;
    organizing: boolean;
    pointerInteraction: boolean;
    axis: EntityFlatAxis;
    registry: ReturnType<typeof useTreeDropRegistry>;
    rowNodes: Map<string, View>;
    getBounds(): WindowBounds | null;
    readInternalScrollOffset: (() => number) | null;
    readViewportBounds: (() => WindowBounds | null) | null;
    measure(): Promise<void>;
    autoscroll(pointer: WindowPointer): void;
    /** Landing belongs to the admitted effect, not the last destination a chooser enumerated. */
    admittedMoves: WeakMap<EntityDropEffectV1, LandedMove>;
    /** The row released and waiting at its new slot for its owner's list to show the move. */
    landedItemId: string | null;
}>;
const FlatContext = React.createContext<FlatContext | null>(null);
type LandedMove = Readonly<{ itemId: string; position: AnchoredListPositionV1; order: readonly string[]; index: number }>;

function projectMove(binding: EntityFlatReorderBinding, itemId: string, position: AnchoredListPositionV1) {
    return binding.projectMove ? binding.projectMove(itemId, position)
        : resolveAnchoredListMoveV1(binding.items.map(item => item.id), itemId, position);
}

type FlatScrollTarget = Readonly<{
    scrollTo?: ScrollView['scrollTo'];
    getScrollableNode?: () => unknown;
    getNativeScrollRef?: () => unknown;
}>;

function webScrollNode(node: FlatScrollTarget | null | undefined): HTMLElement | null {
    if (Platform.OS !== 'web' || !node || typeof HTMLElement === 'undefined') return null;
    const candidate = node.getScrollableNode?.() ?? node;
    return candidate instanceof HTMLElement ? candidate : null;
}

/** One thin shape consumer of the realm runtime and content registry, used by all four flat lists. */
export function EntityFlatReorderList(props: Readonly<{
    binding: EntityFlatReorderBinding;
    children: React.ReactNode | ((state: Readonly<{ order: readonly string[]; retainedItemKeys: readonly string[]; organizeControl: React.ReactNode }>) => React.ReactNode);
    testID: string;
    /** A virtualized child owns the viewport and needs the list to fill its parent. */
    fill?: boolean;
    /**
     * An editor whose whole job is arranging (a customizer, the Home layout) keeps every grip showing on touch and
     * offers no Organize toggle: its own Done closes the editor, so a second Done inside the list would duplicate it.
     */
    alwaysOrganizing?: boolean;
    /** `horizontal`: the items sit in a row (the spaces strip); places split at each item's horizontal middle. */
    axis?: EntityFlatAxis;
    scrollRef?: React.RefObject<FlatScrollTarget | null>;
    scrollOffsetY?: number | null;
    viewportHeightPx?: number | null;
    contentHeightPx?: number | null;
    scrollMetrics?: Readonly<{ offsetY: SharedValue<number>; contentHeight: SharedValue<number> }>;
    onScrollToOffset?: (y: number) => void;
}>) {
    const runtime = useEntityDragDropRuntime();
    const id = React.useId();
    const node = React.useRef<View>(null);
    const nativeBounds = React.useRef<WindowBounds | null>(null);
    const pointerY = useSharedValue<number | null>(null);
    const isActive = useSharedValue(false);
    const isCarrying = useSharedValue(false);
    const viewportTopY = useSharedValue(0);
    const viewportHeight = useSharedValue(0);
    const scrollOffsetY = useSharedValue(0);
    const contentHeight = useSharedValue(0);
    const viewportBounds = React.useRef<WindowBounds | null>(null);
    const handleRegistryGeometryChange = React.useCallback(() => {
        if (runtime.getSnapshot().phase !== 'idle') runtime.refresh();
    }, [runtime]);
    const registry = useTreeDropRegistry(handleRegistryGeometryChange);
    const [rowNodes] = React.useState(() => new Map<string, View>());
    const readBoundsEpoch = useDragSessionBoundsEpoch(runtime);
    const rowBoundsCache = React.useRef<{ epoch: number; byId: Map<string, WindowBounds | null> }>({ epoch: -1, byId: new Map() });
    const readCachedRowBounds = React.useCallback((rowId: string): WindowBounds | null | undefined => {
        const epoch = readBoundsEpoch();
        if (epoch === null) return undefined;
        if (rowBoundsCache.current.epoch !== epoch) {
            rowBoundsCache.current.epoch = epoch;
            rowBoundsCache.current.byId.clear();
            return undefined;
        }
        return rowBoundsCache.current.byId.has(rowId) ? rowBoundsCache.current.byId.get(rowId) ?? null : undefined;
    }, [readBoundsEpoch]);
    const writeCachedRowBounds = React.useCallback((rowId: string, bounds: WindowBounds | null) => {
        const epoch = readBoundsEpoch();
        if (epoch === null) return;
        if (rowBoundsCache.current.epoch !== epoch) {
            rowBoundsCache.current.epoch = epoch;
            rowBoundsCache.current.byId.clear();
        }
        rowBoundsCache.current.byId.set(rowId, bounds);
    }, [readBoundsEpoch]);
    const invalidateRowBounds = React.useCallback((rowId?: string) => {
        if (rowId === undefined) rowBoundsCache.current.byId.clear();
        else rowBoundsCache.current.byId.delete(rowId);
    }, []);
    const [organizing, setOrganizing] = React.useState(props.alwaysOrganizing === true);
    const inheritedScroll = usePopoverScrollSourceRef();
    const scrollRef = props.scrollRef ?? inheritedScroll;
    const latest = React.useRef(props);
    latest.current = props;
    const hasInternalViewport = typeof props.children === 'function';
    const readInternalScrollOffset = React.useCallback(() => latest.current.scrollMetrics?.offsetY.value
        ?? latest.current.scrollOffsetY ?? 0, []);
    const viewportBoundsCache = React.useRef<{ epoch: number; node: unknown; bounds: WindowBounds | null } | null>(null);
    const listBoundsCache = React.useRef<{ epoch: number; node: unknown; bounds: WindowBounds | null } | null>(null);
    const readViewportBounds = React.useCallback(() => {
        const dom = webScrollNode(scrollRef?.current);
        if (!dom) return viewportBounds.current;
        const epoch = readBoundsEpoch();
        if (epoch !== null) {
            const cached = viewportBoundsCache.current;
            if (cached && cached.epoch === epoch && cached.node === dom) {
                return cached.bounds ?? viewportBounds.current;
            }
            const live = readWindowBounds(dom);
            viewportBoundsCache.current = { epoch, node: dom, bounds: live };
            return live ?? viewportBounds.current;
        }
        viewportBoundsCache.current = null;
        return readWindowBounds(dom) ?? viewportBounds.current;
    }, [readBoundsEpoch, scrollRef]);
    const pendingMeasure = React.useRef<Promise<void> | null>(null);
    const measure = React.useCallback(() => {
        if (pendingMeasure.current) return pendingMeasure.current;
        const task = (async () => {
            nativeBounds.current = await measureWindowBounds(node.current);
            const scroll = scrollRef?.current;
            const dom = webScrollNode(scroll);
            const viewport = await measureWindowBounds(dom ?? scroll ?? null);
            if (viewport) { viewportBounds.current = viewport; viewportTopY.value = viewport.y; viewportHeight.value = viewport.height; }
            if (typeof dom?.scrollTop === 'number') scrollOffsetY.value = dom.scrollTop;
            else if (latest.current.scrollMetrics) scrollOffsetY.value = latest.current.scrollMetrics.offsetY.value;
            else if (typeof latest.current.scrollOffsetY === 'number') scrollOffsetY.value = latest.current.scrollOffsetY;
            if (typeof dom?.scrollHeight === 'number') contentHeight.value = dom.scrollHeight;
            else if (latest.current.scrollMetrics) contentHeight.value = latest.current.scrollMetrics.contentHeight.value;
            else if (typeof latest.current.contentHeightPx === 'number') contentHeight.value = latest.current.contentHeightPx;
            viewportBoundsCache.current = null;
            listBoundsCache.current = null;
            invalidateRowBounds();
            if (runtime.getSnapshot().phase !== 'idle') runtime.refresh();
        })().finally(() => {
            if (pendingMeasure.current === task) pendingMeasure.current = null;
        });
        pendingMeasure.current = task;
        return task;
    }, [invalidateRowBounds, runtime, scrollRef, viewportTopY, viewportHeight, scrollOffsetY, contentHeight]);
    const getBounds = React.useCallback(() => {
        const currentNode = node.current;
        if (!currentNode) return nativeBounds.current;
        const epoch = readBoundsEpoch();
        if (epoch !== null) {
            const cached = listBoundsCache.current;
            if (cached && cached.epoch === epoch && cached.node === currentNode) {
                return cached.bounds ?? nativeBounds.current;
            }
            const live = readWindowBounds(currentNode);
            listBoundsCache.current = { epoch, node: currentNode, bounds: live };
            return live ?? nativeBounds.current;
        }
        listBoundsCache.current = null;
        return readWindowBounds(currentNode) ?? nativeBounds.current;
    }, [readBoundsEpoch]);
    React.useEffect(() => { void measure(); }, [measure, props.scrollOffsetY, props.viewportHeightPx, props.contentHeightPx]);
    const scrollMetrics = props.scrollMetrics;
    useAnimatedReaction(
        () => (scrollMetrics && isCarrying.value ? [scrollMetrics.offsetY.value, scrollMetrics.contentHeight.value] : null),
        (metrics, previous) => {
            if (metrics && previous && (metrics[0] !== previous[0] || metrics[1] !== previous[1])) {
                scheduleOnRN(measure);
            }
        },
        [isCarrying, measure, scrollMetrics],
    );
    const autoscroll = React.useCallback((pointer: WindowPointer) => {
        pointerY.value = pointer.y;
    }, [pointerY]);
    const scrollToOffset = React.useCallback((next: number) => {
        const scroll = scrollRef?.current;
        const dom = webScrollNode(scroll);
        if (latest.current.onScrollToOffset) latest.current.onScrollToOffset(next);
        else if (dom) dom.scrollTop = next;
        else scroll?.scrollTo?.({ y: next, animated: false });
        void measure();
    }, [measure, scrollRef]);
    useTreeDropAutoscroll({ isActive, pointerY, viewportTopY, viewportHeight, scrollOffsetY, contentHeight, scrollToOffset });
    const rowTargetIds = React.useMemo(
        () => new Set(props.binding.items.map(item => rowTargetId({ id }, item.id))),
        [id, props.binding.items],
    );
    const rowTargetIdsRef = React.useRef<ReadonlySet<string>>(rowTargetIds);
    rowTargetIdsRef.current = rowTargetIds;
    React.useEffect(() => {
        // An admitted place in this list engages the edge zones. They stay engaged over the scroller's own trailing
        // space (padding, a row after the list, a header), which is no drop place, until the carry ends, leaves the
        // viewport, or lands on another list's place or one this list refuses.
        let engaged = false;
        let stopPointer: (() => void) | null = null;
        const update = () => {
            const snapshot = runtime.getSnapshot();
            const carrying = snapshot.phase === 'carrying';
            isCarrying.value = carrying;
            const inList = snapshot.targetId !== null && rowTargetIdsRef.current.has(snapshot.targetId);
            if (!carrying) engaged = false;
            else if (inList) engaged = snapshot.admission?.status === 'allowed';
            else if (snapshot.targetId !== null) engaged = false;
            if (engaged && !stopPointer) {
                stopPointer = runtime.subscribePointer(update);
            } else if (!engaged && stopPointer) {
                stopPointer();
                stopPointer = null;
            }
            const pointer = runtime.getPointer();
            const viewport = viewportBounds.current;
            const inTrailingSpace = engaged && !inList && pointer !== null && viewport !== null
                && pointer.x >= viewport.x && pointer.x <= viewport.x + viewport.width
                && pointer.y >= viewport.y && pointer.y <= viewport.y + viewport.height;
            isActive.value = engaged && (inList || inTrailingSpace);
            // A selected place's runtime callback supplies the pointer; only trailing space reads it directly.
            if (!isActive.value) pointerY.value = null;
            else if (inTrailingSpace) pointerY.value = pointer.y;
        };
        update();
        const semantic = (runtime.subscribeSnapshot ?? runtime.subscribe)(update);
        return () => {
            semantic();
            stopPointer?.();
            stopPointer = null;
            isActive.value = false;
            isCarrying.value = false;
            pointerY.value = null;
        };
    }, [runtime, id, isActive, isCarrying, pointerY]);
    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;
        let detachWindow: (() => void) | null = null;
        const refreshDuringCarry = (event: Event) => {
            if (runtime.getSnapshot().phase !== 'carrying') return;
            if (event.type === 'scroll' && typeof Node !== 'undefined' && event.target instanceof Node) {
                const target = event.target;
                if (target !== document) {
                    const listNode = node.current as unknown;
                    const scrollDom = webScrollNode(scrollRef?.current);
                    const touchesList = listNode instanceof Node && (target.contains(listNode) || listNode.contains(target));
                    const touchesScroll = scrollDom instanceof Node && (target.contains(scrollDom) || scrollDom.contains(target));
                    if (!touchesList && !touchesScroll) return;
                }
            }
            void measure();
        };
        const syncWindow = () => {
            const carrying = runtime.getSnapshot().phase === 'carrying';
            if (carrying && !detachWindow) {
                window.addEventListener('scroll', refreshDuringCarry, { capture: true, passive: true });
                window.addEventListener('resize', refreshDuringCarry, { passive: true });
                detachWindow = () => {
                    window.removeEventListener('scroll', refreshDuringCarry, true);
                    window.removeEventListener('resize', refreshDuringCarry);
                };
            } else if (!carrying && detachWindow) {
                detachWindow();
                detachWindow = null;
            }
        };
        syncWindow();
        const unsubscribe = (runtime.subscribePhase ?? runtime.subscribe)(syncWindow);
        return () => { unsubscribe(); detachWindow?.(); detachWindow = null; };
    }, [measure, runtime]);
    const pointerInteraction = useHoverCapablePrimaryPointer();
    const [admittedMoves] = React.useState(() => new WeakMap<EntityDropEffectV1, LandedMove>());
    const dispatchedEffect = React.useRef<EntityDropEffectV1 | null>(null);
    // A released row waits where it was dropped until its owner's list shows the move (or the move is refused).
    // That projection can arrive before or after the drag runtime settles.
    const orderKey = props.binding.items.map(item => item.id).join('\u0000');
    const [landed, setLanded] = React.useState<LandedMove | null>(null);
    React.useEffect(() => (runtime.subscribePhase ?? runtime.subscribe)(() => {
        const snapshot = runtime.getSnapshot();
        if (snapshot.phase === 'pending' && snapshot.admission?.status === 'allowed') {
            const effect = snapshot.admission.effect;
            if (dispatchedEffect.current === effect) return;
            dispatchedEffect.current = effect;
            setLanded(admittedMoves.get(effect) ?? null);
        } else if (snapshot.phase === 'carrying' || snapshot.item === null
            || (snapshot.phase === 'settled' && snapshot.outcome?.status !== 'applied')) {
            if (snapshot.phase === 'carrying') dispatchedEffect.current = null;
            setLanded(null);
        }
    }), [runtime, admittedMoves]);
    React.useEffect(() => {
        if (!landed) return;
        const acknowledged = projectMove(props.binding, landed.itemId, landed.position);
        if (!acknowledged || acknowledged.join('\u0000') === orderKey) setLanded(null);
    }, [landed, orderKey, props.binding]);
    const landedItemId = landed?.itemId ?? null;
    const axis = props.axis ?? 'vertical';
    const itemsById = React.useMemo(() => new Map(props.binding.items.map(item => [item.id, item])), [props.binding.items]);
    const sourceIdToItemId = React.useMemo(
        () => new Map(props.binding.items.map(item => [rowSourceId({ id }, item.id), item.id])),
        [id, props.binding.items],
    );
    const acceptedKinds = React.useMemo<readonly EntityDragKindV1[]>(
        () => Object.freeze([props.binding.kind] as const),
        [props.binding.kind],
    );
    const context = React.useMemo(() => ({
        id, runtime, binding: props.binding, itemsById, sourceIdToItemId, rowTargetIds, acceptedKinds,
        readCachedRowBounds, writeCachedRowBounds, invalidateRowBounds,
        organizing, pointerInteraction, axis, registry, rowNodes, getBounds,
        readInternalScrollOffset: hasInternalViewport ? readInternalScrollOffset : null,
        readViewportBounds: hasInternalViewport || scrollRef ? readViewportBounds : null,
        measure, autoscroll, admittedMoves, landedItemId,
    }), [id, runtime, props.binding, itemsById, sourceIdToItemId, rowTargetIds, acceptedKinds,
        readCachedRowBounds, writeCachedRowBounds, invalidateRowBounds,
        organizing, pointerInteraction, axis, registry, rowNodes, getBounds,
        hasInternalViewport, scrollRef, readInternalScrollOffset, readViewportBounds, measure, autoscroll, admittedMoves, landedItemId]);
    const subscribeCarried = React.useCallback(
        (listener: () => void) => (runtime.subscribePhase ?? runtime.subscribe)(listener),
        [runtime],
    );
    const carriedSourceId = React.useSyncExternalStore(subscribeCarried, () => {
        const snapshot = runtime.getSnapshot();
        return snapshot.phase === 'carrying' || snapshot.phase === 'pending' ? snapshot.sourceId : null;
    }, () => null);
    const carriedItemId = carriedSourceId ? sourceIdToItemId.get(carriedSourceId) : undefined;
    // Organize is for coarse pointers only; a virtualized child keeps it at the end of its scroll content.
    const canOrganize = props.alwaysOrganizing !== true && !pointerInteraction && props.binding.scope !== null && props.binding.items.length > 1;
    const organizeControl = canOrganize ? <RoundButton testID={`${props.testID}.organize`} size="small" display="secondary"
            title={t(organizing ? 'entityDragDrop.organize.done' : 'entityDragDrop.organize.enter')}
            onPress={() => { if (props.binding.items.some(item => rowSourceId(context, item.id) === runtime.getSnapshot().sourceId)) runtime.cancel('organize-exit'); setOrganizing(value => !value); }} /> : null;
    const handleListLayout = React.useCallback(() => { void measure(); }, [measure]);
    const children = hasInternalViewport
        ? props.children({ order: landed?.order ?? props.binding.items.map(item => item.id), retainedItemKeys: carriedItemId ? [carriedItemId] : [], organizeControl })
        : projectFlatChildren(props.children, props.binding.items.map(item => item.id), landed);
    return <FlatContext.Provider value={context}>
        {props.binding.scope ? props.binding.items.map(item => <FlatSemanticItem key={item.id} id={item.id} context={context} scope={props.binding.scope!} />) : null}
        <View ref={node} testID={props.testID} style={axis === 'horizontal' ? HORIZONTAL_LIST_STYLE : props.fill ? FILL_LIST_STYLE : undefined} onLayout={handleListLayout}>
            {children}
            <FlatFeedback context={context} testID={props.testID} />
        </View>
        {/* Under a vertical list the toggle is one quiet operation at the trailing edge, never a full-width band. */}
        {hasInternalViewport ? null : axis === 'vertical' && organizeControl
            ? <View style={ORGANIZE_CONTROL_TRAILING_STYLE}>{organizeControl}</View> : organizeControl}
    </FlatContext.Provider>;
}

/**
 * The list's rows, in the order a landed move will leave them (rows are keyed by their item id). The rows always go
 * through the same key normalisation, so a row keeps its identity whether or not a move is waiting; the order is
 * left alone when any row is not keyed by an item id.
 */
function projectFlatChildren(children: React.ReactNode, ids: readonly string[], landed: LandedMove | null): React.ReactNode {
    const rows = React.Children.toArray(children);
    if (!landed) return rows;
    const next = landed.order;
    // Read authored keys before toArray escapes ':' and '=' in opaque domain ids.
    // Keep the normalized elements so settling a move preserves mounted row identity.
    const rowIds: Array<string | null> = [];
    React.Children.forEach(children, row => {
        if (row === null || row === undefined || typeof row === 'boolean') return;
        rowIds.push(React.isValidElement(row) && typeof row.key === 'string' ? row.key : null);
    });
    const nextPositions = new Map<string, number>();
    for (let i = 0; i < next.length; i += 1) {
        const id = next[i]!;
        if (!nextPositions.has(id)) nextPositions.set(id, i);
    }
    const idSet = new Set<string>(ids);
    for (let i = 0; i < ids.length; i += 1) {
        if (!nextPositions.has(ids[i]!)) return rows;
    }
    for (let i = 0; i < rowIds.length; i += 1) {
        const id = rowIds[i];
        if (id === null || !idSet.has(id)) return rows;
    }
    return rows.map((row, index) => ({ row, position: nextPositions.get(rowIds[index]!) ?? -1 }))
        .sort((a, b) => a.position - b.position).map(({ row }) => row);
}

function rowTargetId(context: Pick<FlatContext, 'id'>, id: string): string { return JSON.stringify([context.id, 'target', id]); }
function rowSourceId(context: Pick<FlatContext, 'id'>, id: string): string { return JSON.stringify([context.id, 'source', id]); }

/** Optional handle slot keeps dense domain rows in their existing layout and normal flow. */
export function EntityFlatReorderRow(props: Readonly<{
    id: string;
    /** Retain the mounted row while its domain temporarily disallows individual reordering. */
    reorderable?: boolean;
    /** The row's owner has a write for this row in flight: it waits half-dimmed, as a released move does. */
    pending?: boolean;
    children: React.ReactNode | ((args: Readonly<{ renderHandle: (testID?: string) => React.ReactNode; isDragging: boolean; isOrganizing: boolean; moveBy: (delta: number) => Promise<EntityDropOutcomeV1 | null> }>) => React.ReactNode);
}>) {
    const context = React.useContext(FlatContext);
    if (!context) throw new Error('EntityFlatReorderRow requires its list owner');
    return context.binding.scope ? <MountedFlatRow {...props} context={context} />
        : <View>{typeof props.children === 'function' ? props.children({ renderHandle: () => null, isDragging: false, isOrganizing: false, moveBy: async () => null }) : props.children}</View>;
}

/** Semantic membership follows the list inventory; recycling a row removes only its geometry. */
function FlatSemanticItem(props: Readonly<{ id: string; context: FlatContext; scope: EntityDragScopeV1 }>) {
    const { id, context, scope } = props;
    const { runtime, registry } = context;
    const latest = React.useRef(context);
    latest.current = context;
    const sourceId = rowSourceId(context, id);
    const targetId = rowTargetId(context, id);
    const current = () => {
        const ownerScope = latest.current.binding.scope;
        return ownerScope !== null && entityDragScopesEqualV1(ownerScope, scope) && latest.current.itemsById.has(id);
    };
    useEntityDragSource(runtime, { id: sourceId, scope, isCurrent: current,
        getItem: () => latest.current.binding.getItem(id), getBounds: () => getBounds(),
        describe: () => ({ title: latest.current.itemsById.get(id)?.title ?? '', announcementOwner: 'source' }) });
    const getBounds = () => {
        const cached = latest.current.readCachedRowBounds(id);
        if (cached !== undefined) return cached;
        const node = latest.current.rowNodes.get(id);
        const live = readWindowBounds(node);
        if (live) {
            latest.current.writeCachedRowBounds(id, live);
            return live;
        }
        const row = registry.getRow ? registry.getRow(id) : registry.getContentGeometry().rows.find(row => row.id === id);
        if (!row) {
            latest.current.writeCachedRowBounds(id, null);
            return null;
        }
        const list = latest.current.getBounds();
        const computed = list ? {
            x: list.x + row.bounds.x,
            y: list.y + row.bounds.y - (latest.current.readInternalScrollOffset?.() ?? 0),
            width: row.bounds.width,
            height: row.bounds.height,
        } : null;
        latest.current.writeCachedRowBounds(id, computed);
        return computed;
    };
    // The foreground list owns its row kind even where a smaller page target lies behind it.
    // Plain acceptedKinds keeps all rows in O(K) staticTargetsByKind rather than dynamicTargets.
    const acceptedKinds = context.acceptedKinds;
    const contextId = context.id;
    const autoscroll = context.autoscroll;
    React.useEffect(() => {
        const stableScope = { serverId: scope.serverId, accountId: scope.accountId };
        const isRowCurrent = () => {
            const ownerScope = latest.current.binding.scope;
            return ownerScope !== null && entityDragScopesEqualV1(ownerScope, stableScope) && latest.current.itemsById.has(id);
        };
        const readRowBounds = () => {
            const cached = latest.current.readCachedRowBounds(id);
            if (cached !== undefined) return cached;
            const node = latest.current.rowNodes.get(id);
            const live = readWindowBounds(node);
            if (live) {
                latest.current.writeCachedRowBounds(id, live);
                return live;
            }
            const row = registry.getRow ? registry.getRow(id) : registry.getContentGeometry().rows.find(row => row.id === id);
            if (!row) {
                latest.current.writeCachedRowBounds(id, null);
                return null;
            }
            const list = latest.current.getBounds();
            const computed = list ? {
                x: list.x + row.bounds.x,
                y: list.y + row.bounds.y - (latest.current.readInternalScrollOffset?.() ?? 0),
                width: row.bounds.width,
                height: row.bounds.height,
            } : null;
            latest.current.writeCachedRowBounds(id, computed);
            return computed;
        };
        return runtime.registerTarget({
            id: targetId,
            scope: stableScope,
            acceptedKinds,
            captureKinds: acceptedKinds,
            isCurrent: isRowCurrent,
            getBounds: readRowBounds,
            measureBounds: async () => { latest.current.invalidateRowBounds(id); },
            containsPointer: pointer => {
                const viewport = latest.current.readViewportBounds?.();
                return !viewport || (pointer.x >= viewport.x && pointer.x <= viewport.x + viewport.width
                    && pointer.y >= viewport.y && pointer.y <= viewport.y + viewport.height);
            },
            listDestinations: item => {
                const { binding, itemsById, axis } = latest.current;
                const source = binding.getSourceId(item);
                const moveIds = source === null ? undefined : binding.moveIdsOf?.(source);
                const lastId = moveIds ? moveIds.at(-1) : binding.items.at(-1)?.id;
                const placements = lastId === id ? ['before', 'after'] as const : ['before'] as const;
                return placements.map(placement => {
                    const position = { anchorId: id, placement };
                    return { destination: position, label: entityReorderPreviewForTitle(position, itemsById.get(id)?.title, axis).verb };
                });
            },
            resolve: ({ item, pointer, destination, hitBounds }) => {
                const source = latest.current.binding.getSourceId(item);
                if (!source || !entityDragScopesEqualV1(item.scope, stableScope)) return entityReorderRefused('reorder_scope_mismatch');
                const bounds = hitBounds ?? readRowBounds();
                let position: AnchoredListPositionV1 | null;
                if (pointer && bounds) {
                    position = resolveEntityFlatRowPosition(id, bounds, pointer, latest.current.axis, I18nManager.isRTL);
                } else {
                    const parsed = AnchoredListPositionV1Schema.safeParse(destination);
                    position = parsed.success ? parsed.data : null;
                }
                if (!position) return entityReorderRefused('reorder_target_gone');
                const admission = latest.current.binding.resolve(source, position);
                if (admission.status === 'allowed') {
                    const order = projectMove(latest.current.binding, source, position);
                    if (order) latest.current.admittedMoves.set(admission.effect, { itemId: source, position, order, index: order.indexOf(source) });
                }
                return admission;
            },
            getDestinationKey: (_context, admission) => {
                const move = latest.current.admittedMoves.get(admission.effect);
                return move ? `${contextId}\0${move.index}` : null;
            },
            execute: effect => latest.current.binding.execute(effect),
            autoscroll,
        });
    }, [acceptedKinds, autoscroll, contextId, id, registry, runtime, scope.accountId, scope.serverId, targetId]);
    return null;
}

function MountedFlatRow(props: React.ComponentProps<typeof EntityFlatReorderRow> & Readonly<{ context: FlatContext }>) {
    const { context, id } = props;
    const reorderable = props.reorderable !== false;
    const { runtime, registry } = context;
    const latest = React.useRef(context);
    latest.current = context;
    const sourceId = rowSourceId(context, id);
    const targetId = rowTargetId(context, id);
    const active = useEntityDragSourceState(runtime, sourceId);
    // Released and waiting: at its new slot and half-dimmed until the owner's list shows it.
    const waiting = context.landedItemId === id || props.pending === true;
    const settledMatch = React.useMemo(() => ({ sourceId }), [sourceId]);
    const [chooserOpen, setChooserOpen] = React.useState(false);
    React.useEffect(() => { if (!reorderable) setChooserOpen(false); }, [reorderable]);
    const rowNode = React.useRef<View>(null);
    const setRowNode = React.useCallback((node: View | null) => {
        rowNode.current = node;
        latest.current.invalidateRowBounds(id);
        if (node) context.rowNodes.set(id, node);
        else context.rowNodes.delete(id);
    }, [context.rowNodes, id]);
    React.useEffect(() => () => registry.unregisterRow(id), [registry, id]);
    const adapter = React.useRef<ReturnType<typeof createEntityDragGestureAdapter> | null>(null);
    const endStarted = React.useRef(false);
    const allowBody = React.useRef(true);
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        // RN Web does not forward pointer capture props. Listen on the actual View ref
        // before the gesture handler sees the event; never intercept row activation.
        const node = rowNode.current as (View & HTMLElement) | null;
        if (!node?.addEventListener) return;
        const capture = (event: PointerEvent) => {
            const element = typeof Element !== 'undefined' && event.target instanceof Element ? event.target : null;
            const control = element?.closest(`button,input,textarea,a,[role="button"],[role="switch"],[role="radio"],${WEB_MENU_ROW_SELECTOR},[contenteditable="true"]`);
            allowBody.current = event.pointerType !== 'touch'
                && (!control || control.getAttribute('data-entity-drag-body') === 'true')
                && !(typeof window !== 'undefined' && window.getSelection()?.toString());
        };
        node.addEventListener('pointerdown', capture, true);
        return () => node.removeEventListener('pointerdown', capture, true);
    }, []);
    const createGesture = React.useCallback((body: boolean) => Gesture.Pan().enabled(reorderable).minDistance(ENTITY_DRAG_ACTIVATION_DISTANCE_PX).runOnJS(true)
        .onTouchesDown((_event, manager) => { if (body && !allowBody.current) manager.fail(); })
        .onStart(event => {
            endStarted.current = false;
            const carry = runtime.begin(sourceId, 'pointer');
            adapter.current = carry ? createEntityDragGestureAdapter(carry) : null;
            if (carry) {
                setChooserOpen(false);
                void latest.current.measure().then(() => carry.move({ x: event.absoluteX, y: event.absoluteY }));
            }
        })
        .onUpdate(event => {
            const activeAdapter = adapter.current;
            if (!activeAdapter) return;
            const point = { x: event.absoluteX, y: event.absoluteY };
            // Bounds are measured on drag start, container layout, and scroll changes;
            // avoid issuing two async native measureInWindow bridge calls on every 60-120Hz pan frame.
            if (latest.current.getBounds() !== null) {
                activeAdapter.update(point);
                runtime.autoscroll();
                return;
            }
            void latest.current.measure().then(() => { activeAdapter.update(point); runtime.autoscroll(); });
        })
        .onTouchesUp(event => {
            // Web pan end uses the last move. The final touch-up carries the release position.
            if (Platform.OS !== 'web' || event.numberOfTouches !== 0) return;
            const touch = event.changedTouches[0];
            if (touch) adapter.current?.update({ x: touch.absoluteX, y: touch.absoluteY });
        })
        .onEnd((event, success) => {
            endStarted.current = true;
            const activeAdapter = adapter.current;
            if (!activeAdapter) return;
            if (!success) { void activeAdapter.end(false); return; }
            const point = Platform.OS === 'web' ? undefined : { x: event.absoluteX, y: event.absoluteY };
            void latest.current.measure().then(() => activeAdapter.end(true, point));
        })
        .onFinalize(() => { if (!endStarted.current) adapter.current?.finalize(); }), [runtime, sourceId, reorderable]);
    const gesture = React.useMemo(() => createGesture(true), [createGesture]);
    const handleGesture = React.useMemo(() => createGesture(false), [createGesture]);
    React.useEffect(() => () => adapter.current?.cancel(), []);
    const keyboardCarry = React.useRef<EntityDragCarry | null>(null);
    const staged = React.useRef<AnchoredListPositionV1 | null>(null);
    const onKeyDown = (event: EntityDragGripKeyEvent): boolean => {
        if (!reorderable) return false;
        const picked = runtime.getSnapshot().phase === 'carrying' && runtime.getSnapshot().sourceId === sourceId;
        const intent = resolveHappierStagedMoveKey({ key: event.key, repeat: event.repeat, staged: picked, rtl: I18nManager.isRTL });
        if (!intent) return false;
        event.preventDefault(); event.stopPropagation();
        if (intent === 'pickUp') {
            keyboardCarry.current = runtime.begin(sourceId, 'keyboard');
            staged.current = { anchorId: id, placement: 'before' };
            keyboardCarry.current?.choose(targetId, staged.current);
        } else if (intent === 'cancel') {
            keyboardCarry.current?.cancel('keyboard-escape'); keyboardCarry.current = null;
        } else if (intent === 'drop') {
            void keyboardCarry.current?.release(); keyboardCarry.current = null;
        } else if (intent === 'previous' || intent === 'next') {
            const { binding } = latest.current;
            const moveIds = binding.moveIdsOf?.(id);
            const ids = moveIds ?? binding.items.map(item => item.id);
            const projected = staged.current && (moveIds
                ? resolveAnchoredListMoveV1(moveIds, id, staged.current)
                : projectMove(binding, id, staged.current));
            const position = entityFlatPositionAtIndex(ids, id, (projected ?? ids).indexOf(id) + (intent === 'previous' ? -1 : 1));
            if (!position) return true;
            staged.current = position;
            keyboardCarry.current?.choose(rowTargetId(context, position.anchorId ?? id), position);
        }
        return true;
    };
    const rawDestinations = useEntityDragDestinations(runtime, sourceId, chooserOpen && reorderable);
    const destinations = React.useMemo(
        () => chooserOpen && reorderable && rawDestinations
            ? rawDestinations.filter(destination => context.rowTargetIds.has(destination.targetId))
            : [],
        [chooserOpen, context.rowTargetIds, rawDestinations, reorderable],
    );
    const sections = React.useMemo(
        () => chooserOpen && reorderable
            ? resolveHappierDropChooserSections({ options: destinations.map((destination, index) => ({
                id: String(index), label: destination.label ?? t('entityDragDrop.organize.title'),
                refusedReason: destination.admission.status === 'refused' ? destination.admission.reason.message : null,
            })), unavailableTitle: t('entityDragDrop.chooser.unavailable') })
            : [],
        [chooserOpen, destinations, reorderable],
    );
    const handle = (testID?: string) => <EntityDragGripChooser open={chooserOpen} onOpenChange={setChooserOpen} sections={sections}
        onSelect={key => { const destination = destinations[Number(key)]; if (destination) void runtime.perform(sourceId, destination.targetId, destination.destination, 'chooser'); }}
        trigger={({ toggle }) => <GestureDetector gesture={handleGesture}><EntityDragGripTrigger testID={testID} pointerGesture
            accessibilityLabel={t('entityDragDrop.organize.grip', { item: context.itemsById.get(id)?.title ?? '' })}
            accessibilityHint={t('entityDragDrop.keyboard.hintsA11y')}
            onPress={() => {
                // A release can also reach the press boundary. The drag owner's
                // carry/acknowledgement still owns that interaction until settled.
                const phase = runtime.getSnapshot().phase;
                if (phase !== 'carrying' && phase !== 'pending') toggle();
            }} onKeyDown={onKeyDown} expanded={chooserOpen}
            active={active.phase === 'carrying' || waiting} density={context.pointerInteraction ? 'pointer' : 'touch'} /></GestureDetector>} />;
    const moveBy = (delta: number) => {
        if (!reorderable) return Promise.resolve(null);
        const { binding } = latest.current;
        const ids = binding.moveIdsOf?.(id) ?? binding.items.map(item => item.id);
        const position = entityFlatPositionAtIndex(ids, id, ids.indexOf(id) + delta);
        return position ? runtime.perform(sourceId, rowTargetId(context, position.anchorId ?? id), position, 'chooser') : Promise.resolve(null);
    };
    const showHandle = reorderable && (context.organizing || context.pointerInteraction);
    const contents = typeof props.children === 'function' ? props.children({ renderHandle: showHandle ? handle : () => null, isDragging: reorderable && active.phase === 'carrying', isOrganizing: reorderable && context.organizing, moveBy })
        : <View style={{ flexDirection: 'row', alignItems: 'center' }}>{showHandle ? handle() : null}<View style={{ flex: 1 }}>{props.children}</View></View>;
    const body = <View ref={setRowNode} onLayout={(event: LayoutChangeEvent) => {
        latest.current.invalidateRowBounds(id);
        // Recycler cells report layout relative to their own wrapper. Measure those in window space.
        if (!context.readInternalScrollOffset) {
            registry.registerRow({ id, containerId: context.id, parentId: null, depth: 0, kind: 'leaf', bounds: event.nativeEvent.layout });
        }
        const node = rowNode.current;
        void latest.current.measure().then(() => measureWindowBounds(node, row => {
            const list = latest.current.getBounds();
            if (!list || node !== rowNode.current) return;
            const offset = latest.current.readInternalScrollOffset?.() ?? 0;
            registry.registerRow({
                id, containerId: context.id, parentId: null, depth: 0, kind: 'leaf',
                bounds: { x: row.x - list.x, y: row.y - list.y + offset, width: row.width, height: row.height },
            });
        }));
    }} style={{ opacity: waiting ? PENDING_SOURCE_OPACITY : active.phase === 'carrying' ? HAPPIER_CARRIED_SOURCE_OPACITY : 1 }}>
        {contents}<FlatRowIndicator runtime={runtime} targetId={targetId} admittedMoves={context.admittedMoves} axis={context.axis} />
    </View>;
    // Lab ST4: a move its owner refused late stays under this row in words.
    return <EntityDropSettledFeedback runtime={runtime} match={settledMatch}>
        {context.pointerInteraction ? <GestureDetector gesture={gesture}>{body}</GestureDetector> : body}
    </EntityDropSettledFeedback>;
}

const FILL_LIST_STYLE = { flex: 1, minHeight: 0 } as const;
const ORGANIZE_CONTROL_TRAILING_STYLE = { alignSelf: 'flex-end' } as const;
// A horizontal list takes its row's width, not its content's: a bar inside that fits by measurement (the Project
// page tabs) then measures the room it really has and folds what doesn't fit behind More (QA-PROJECTS D9).
const HORIZONTAL_LIST_STYLE = { flexShrink: 1, minWidth: 0, justifyContent: 'center' } as const;

/** A write on its way: the row sits at its new place, half-dimmed (a carried source is dimmer). */
const PENDING_SOURCE_OPACITY = 1 - (1 - HAPPIER_CARRIED_SOURCE_OPACITY) / 2;

function FlatRowIndicator(props: Readonly<{ runtime: EntityDragDropRuntime; targetId: string; admittedMoves: FlatContext['admittedMoves']; axis: EntityFlatAxis }>) {
    const subscribe = React.useCallback(
        (listener: () => void) => props.runtime.subscribeTarget
            ? props.runtime.subscribeTarget(props.targetId, listener)
            : props.runtime.subscribe(listener),
        [props.runtime, props.targetId],
    );
    const edge = React.useSyncExternalStore(subscribe, () => {
        const snapshot = props.runtime.getSnapshot();
        // The insertion line belongs to the carry; once released the row itself shows where it landed.
        if (snapshot.phase !== 'carrying') return null;
        if (snapshot.targetId !== props.targetId || snapshot.admission?.status !== 'allowed') return null;
        // A drag and a keyboard carry draw the one line at the staged place. Semantic admission changes only; this
        // leaf never subscribes to pointer frames.
        return props.admittedMoves.get(snapshot.admission.effect)?.position.placement ?? null;
    }, () => null);
    if (!edge) return null;
    const visual = { kind: 'line', targetId: props.targetId, depth: 0, edge: edge === 'before' ? 'top' : 'bottom' } as const;
    // Between tabs in a row the mark stands upright at the leading or trailing edge (start/end follow RTL).
    return props.axis === 'horizontal'
        ? <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, ...(edge === 'before' ? { start: 0 } : { end: 0 }) }}><TreeDropIndicatorLine visual={visual} indentPx={0} orientation="vertical" /></View>
        : <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, ...(edge === 'before' ? { top: 0 } : { bottom: 0 }) }}><TreeDropIndicatorLine visual={visual} indentPx={0} /></View>;
}

/**
 * The staged keyboard preview, docked over the list's foot so the list never grows when a move starts. It
 * belongs to the carry: once the move is released (a chooser commit or a keyboard drop) the row itself waits
 * half-dimmed at its landing slot and the live region says so, so no key-hint card is drawn over its neighbours.
 */
const FlatStagedDock = React.memo(function FlatStagedDock(props: Readonly<{
    outcome: NonNullable<ReturnType<typeof useEntityDropOutcome>>;
    testID: string;
}>) {
    const hints = useEntityStagedMoveHints();
    const slot = React.useContext(StagedMoveDockSlotContext);
    const outcomeKey = JSON.stringify(props.outcome);
    React.useEffect(() => {
        if (!slot) return;
        slot(<EntityStagedMoveDock testID={`${props.testID}.staged`} outcome={props.outcome} hints={hints} />);
        return () => slot(null);
        // `outcome` is rebuilt on every render; its content is the dependency.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [slot, outcomeKey, hints, props.testID]);
    if (slot) return null;
    return <View pointerEvents="none" style={ENTITY_STAGED_MOVE_DOCK_PLACEMENT}>
        <EntityStagedMoveDock testID={`${props.testID}.staged`} outcome={props.outcome} hints={hints} />
    </View>;
});

const FlatFeedback = React.memo(function FlatFeedback(props: Readonly<{ context: FlatContext; testID: string }>) {
    const { runtime, sourceIdToItemId, landedItemId } = props.context;
    const sourceMapRef = React.useRef(sourceIdToItemId);
    sourceMapRef.current = sourceIdToItemId;
    const subscribe = React.useCallback(
        (listener: () => void) => (runtime.subscribeSnapshot ?? runtime.subscribe)(listener),
        [runtime],
    );
    const ownSnapshot = React.useSyncExternalStore(subscribe, () => {
        const current = runtime.getSnapshot();
        return current.sourceId !== null && sourceMapRef.current.has(current.sourceId) ? current : null;
    }, () => null);
    const staged = ownSnapshot !== null && (ownSnapshot.phase === 'carrying' || (ownSnapshot.phase === 'pending' && landedItemId !== null));
    const outcome = useEntityDropOutcome(staged ? ownSnapshot : null);
    const keyboard = ownSnapshot !== null && runtime.getPointer() === null;
    const docked = outcome !== null && keyboard && ownSnapshot.phase === 'carrying';
    return <>
        {docked ? <FlatStagedDock outcome={outcome} testID={props.testID} /> : null}
        <PoliteAccessibilityStatus statusTestID={`${props.testID}.status`} transitionKey={ownSnapshot ? JSON.stringify([ownSnapshot.phase, ownSnapshot.targetId, outcome]) : ''} announcement={describeHappierDropAnnouncement(outcome)} />
    </>;
});
