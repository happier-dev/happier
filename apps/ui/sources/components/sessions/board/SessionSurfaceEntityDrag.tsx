import { WEB_MENU_ROW_SELECTOR } from '@/keyboard/webFocusableElements';
import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { I18nManager, Platform, View, type ScrollView, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import type { EntityDragItemV1, EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';
import { HAPPIER_CARRIED_SOURCE_OPACITY, describeHappierDropAnnouncement, resolveHappierDropChooserSections, resolveHappierStagedMoveKey } from '@happier-dev/plugin-ui/presentation';

import { EntityDragGripChooser } from '@/components/ui/treeDragDrop/ui/EntityDragGripChooser';
import { PoliteAccessibilityStatus } from '@/components/ui/accessibility/PoliteAccessibilityStatus';
import { EntityDragGripTrigger, EntityStagedMoveDock, useEntityStagedMoveHints, type EntityDragGripKeyEvent } from '@/components/ui/treeDragDrop/ui/EntityReleasePreview';
import { EntityDropSettledFeedback, type EntityDropSettledMatch } from '@/components/ui/treeDragDrop/ui/EntityDropSettledFeedback';
import { describeEntityDropOutcome } from '@/components/ui/treeDragDrop/ui/entityDropOutcome';
import { createEntityDragGestureAdapter, useEntityDragDomBinding, useEntityDropDomBinding, useEntityDragDropRuntime, useEntityDragSourceState, useEntityDropTargetState, TreeDropIndicatorLine, TreeDropOutline, type EntityDragCarry, type EntityDropDestination, type EntityDropTarget, type WindowBounds } from '@/components/ui/treeDragDrop';
import { useHoverCapablePrimaryPointer } from '@/utils/platform/webMobileHeuristics';
import { measureWindowBounds, toTreeDropMeasurableRef } from '@/components/ui/treeDragDrop/registry/measureWindowBounds';
import { useDragSessionWindowBounds } from '@/components/ui/treeDragDrop/registry/useDragSessionWindowBounds';
import type { TreeDropMeasurableRef } from '@/components/ui/treeDragDrop/registry/treeDropRegistryTypes';
import { t } from '@/text';
import { CurrentSessionPresentationActionInputV1Schema, type SessionCompanionPresentationItemRefV1 } from '@happier-dev/protocol/sessions';
import { resolveSessionSurfaceIndicatorEdge } from './sessionSurfaceIndicatorEdge';
import { executeWidgetEntityMovement, type WidgetEntityMovementPort } from '@/sync/ops/actions/widgetEntityMovement';
import { resolveSessionSurfaceKeyboardRoute } from './sessionSurfaceKeyboardDestination';
import { useEntityDragChooser } from '@/components/ui/treeDragDrop/useEntityDragChooser';
import { WIDGET_MOVE_PENDING_CODE } from '@/components/ui/treeDragDrop/widgetLayoutEntityDrop';

export type SessionSurfaceEntityBinding = Readonly<{
    scope: EntityDragScopeV1;
    isCurrent(): boolean;
    getItem(): EntityDragItemV1 | null;
    title: string;
    /** The carried card's state line under its title ("analytics replica · Small", "Group · 2 widgets"). */
    subtitle?: string;
    /** The carried card's mark before its title, in the source's own icon. */
    renderMark?: (size: number) => React.ReactNode;
    admitWidgetMovement?: (effect: import('@happier-dev/protocol/plugins/ui').EntityDropEffectV1) => import('@happier-dev/protocol/plugins/ui').EntityDropAdmissionV1;
    waitForWidgetAdmission?: () => Promise<void> | undefined;
    widgetMovement?: WidgetEntityMovementPort;
    target?: Omit<EntityDropTarget, 'id' | 'scope' | 'scopeMode' | 'getBounds' | 'isCurrent'>;
    /**
     * A place drawn small (a dashed slot) that must still be easy to aim a carried card at: the pointer
     * hits it down to this height, growing below the drawn place. Invisible; feedback stays on the drawn bounds.
     */
    aimMinHeightPx?: number;
    /** Content-coordinate owner supplies current native bounds after scroll/resize. */
    getNativeBounds?: () => WindowBounds | null;
    getCompanionTarget?: () => Readonly<{ itemKey: string; items: readonly SessionCompanionPresentationItemRefV1[] }>;
    getBoardTarget?: () => NonNullable<Parameters<typeof resolveSessionSurfaceIndicatorEdge>[0]['boardTarget']>;
    getWidgetAreaTarget?: () => NonNullable<Parameters<typeof resolveSessionSurfaceIndicatorEdge>[0]['widgetAreaTarget']>;
    pointerDestination?: (bounds: WindowBounds, pointer: Readonly<{ x: number; y: number }>) => import('@happier-dev/protocol/plugins/ui').PluginUiJsonValueV1;
    keyboardViewTargetId?: string;
    keyboardDestination?: (intent: 'previous' | 'next' | 'in' | 'out', selected: EntityDropDestination | null, destinations: readonly EntityDropDestination[]) => EntityDropDestination | null;
}>;

export function sessionSurfaceMeasurable(node: unknown): TreeDropMeasurableRef | null {
    return toTreeDropMeasurableRef(node);
}

const EMPTY_CHOOSER_SECTIONS: ReturnType<typeof resolveSurfaceChooserSections> = Object.freeze([]);

function hasSyncSurfaceBounds(node: unknown): boolean {
    const ref = sessionSurfaceMeasurable(node);
    return typeof ref?.getBoundingClientRectFn === 'function';
}

/** Mount-only adapter: the realm runtime owns the source, selection, cancellation and execution. */
export function useSessionSurfaceEntityDrag(binding: SessionSurfaceEntityBinding | null) {
    const runtime = useEntityDragDropRuntime();
    const instance = React.useId();
    const sourceId = `session-surface-source:${instance}`;
    const targetId = `session-surface-target:${instance}`;
    const node = React.useRef<View | ScrollView>(null);
    const nativeBounds = React.useRef<WindowBounds | null>(null);
    const latest = React.useRef(binding); latest.current = binding;
    // One gesture owner per pointer kind: a hover pointer carries through the host's browser drag, every other
    // pointer through the grip's pan. Both live on one grip would begin twice and strand the replaced carry.
    const domCarry = useHoverCapablePrimaryPointer();
    const dragDom = useEntityDragDomBinding({ runtime, sourceId, enabled: binding !== null && binding.getItem() !== null && domCarry,
        describe: () => latest.current?.title ?? '',
        canStart: event => {
            const element = typeof Element !== 'undefined' && event.target instanceof Element ? event.target : null;
            return !element?.closest(`button,input,textarea,a,[role="button"],${WEB_MENU_ROW_SELECTOR},[contenteditable="true"]`)
                && !(typeof window !== 'undefined' && window.getSelection()?.toString());
        },
    });
    const hostBounds = useDragSessionWindowBounds(runtime, node);
    const dropOptions = React.useMemo(() => ({ beforeRelease: hostBounds.invalidate }), [hostBounds.invalidate]);
    const dropDom = useEntityDropDomBinding(binding?.target ? runtime : undefined, dropOptions);
    const ref = React.useCallback((value: View | ScrollView | null) => {
        node.current = value;
        hostBounds.invalidate();
        dragDom(value);
        dropDom(value);
    }, [dragDom, dropDom, hostBounds]);
    const bounds = React.useCallback(() => hostBounds.getBounds()
        ?? latest.current?.getNativeBounds?.() ?? nativeBounds.current, [hostBounds]);
    const aimBounds = React.useCallback(() => {
        const drawn = bounds();
        const minimum = latest.current?.aimMinHeightPx;
        return drawn && minimum !== undefined && drawn.height < minimum ? { ...drawn, height: minimum } : drawn;
    }, [bounds]);
    const measure = React.useCallback(() => {
        if (!node.current || hasSyncSurfaceBounds(node.current)) return;
        void measureWindowBounds(sessionSurfaceMeasurable(node.current)).then(value => {
            nativeBounds.current = value;
            if (runtime.getSnapshot().phase !== 'idle') runtime.refresh();
        });
    }, [runtime]);
    const serverId = binding?.scope.serverId;
    const accountId = binding?.scope.accountId;
    const hasBinding = binding !== null;
    const hasTarget = binding?.target !== undefined;
    // The runtime indexes a target by its kinds, so the target re-registers when the kinds' contents change; a
    // factory that rebuilds an equal array each render must not (a source unregister retires the active carry).
    const targetKinds = binding?.target?.acceptedKinds.join('\n');
    const current = React.useCallback(() => {
        const live = latest.current;
        return !!live && live.scope.serverId === serverId && live.scope.accountId === accountId && live.isCurrent();
    }, [serverId, accountId]);
    // The source registration lives only as long as the source itself: a target rerender never reaches it.
    React.useEffect(() => {
        if (!hasBinding || serverId === undefined || accountId === undefined) return;
        return runtime.registerSource({ id: sourceId, scope: { serverId, accountId }, isCurrent: current,
            getItem: () => latest.current?.getItem() ?? null, describe: () => {
                const live = latest.current;
                return live ? { title: live.title, ...(live.subtitle ? { subtitle: live.subtitle } : {}),
                    ...(live.renderMark ? { renderMark: live.renderMark } : {}) } : null;
            } });
    }, [runtime, sourceId, hasBinding, serverId, accountId, current]);
    React.useEffect(() => {
        const kinds = latest.current?.target?.acceptedKinds;
        if (!hasTarget || !kinds || serverId === undefined || accountId === undefined) return;
        const scope = { serverId, accountId };
        return runtime.registerTarget({ id: targetId, scope, getBounds: aimBounds, isCurrent: current,
            get parentId() { return latest.current?.target?.parentId; },
            acceptedKinds: kinds,
            listDestinations: item => latest.current?.target?.listDestinations?.(item) ?? [],
            resolve: context => {
                const rectangle = bounds();
                const destination = context.pointer && rectangle && latest.current?.pointerDestination
                    ? latest.current.pointerDestination(rectangle, context.pointer) : context.destination;
                const admission = latest.current?.target?.resolve({ ...context, destination }) ?? { status: 'refused' as const, reason: { code: 'target-gone', message: t('entityDragDrop.reasons.gone') } };
                return admission.status === 'allowed' && admission.effect.actionId === 'widgets.item.move'
                    ? latest.current?.admitWidgetMovement?.(admission.effect) ?? { status: 'refused', reason: { code: 'widget_admission_unavailable', message: t('entityDragDrop.surface.widgetMoveUnavailable') } }
                    : admission;
            },
            waitForAdmission: admission => admission.status === 'refused' && admission.reason.code === WIDGET_MOVE_PENDING_CODE
                ? latest.current?.waitForWidgetAdmission?.() : undefined,
            get getDestinationKey() { return latest.current?.target?.getDestinationKey; },
            execute: (effect, context) => effect.actionId === 'widgets.item.move' ? (latest.current?.widgetMovement?.execute ?? executeWidgetEntityMovement)(effect, scope)
                : latest.current?.target?.execute(effect, context) ?? Promise.resolve({ status: 'refused', reason: { code: 'target-gone', message: t('entityDragDrop.reasons.gone') } }),
            autoscroll: pointer => latest.current?.target?.autoscroll?.(pointer),
            containsPointer: (pointer, bounds) => latest.current?.target?.containsPointer?.(pointer, bounds) !== false,
        });
    }, [runtime, targetId, hasTarget, serverId, accountId, targetKinds, current, aimBounds, bounds]);
    const adapter = React.useRef<ReturnType<typeof createEntityDragGestureAdapter> | null>(null);
    const gesture = React.useMemo(() => Gesture.Pan().minDistance(6).runOnJS(true).enabled(!domCarry)
        .onStart(event => {
            const carry = runtime.begin(sourceId, 'pointer');
            adapter.current = carry ? createEntityDragGestureAdapter(carry) : null;
            adapter.current?.update({ x: event.absoluteX, y: event.absoluteY });
        })
        .onUpdate(event => { adapter.current?.update({ x: event.absoluteX, y: event.absoluteY }); runtime.autoscroll(); })
        .onEnd((event, success) => { void adapter.current?.end(success, { x: event.absoluteX, y: event.absoluteY }); })
        .onFinalize(() => adapter.current?.finalize()), [runtime, sourceId, domCarry]);
    React.useEffect(() => () => adapter.current?.cancel(), []);
    const refresh = React.useCallback(() => {
        hostBounds.invalidate();
        const active = runtime.getSnapshot().phase !== 'idle';
        if (!hasSyncSurfaceBounds(node.current)) measure();
        if (active) runtime.refresh();
    }, [hostBounds, measure, runtime]);
    const onLayout = React.useCallback((_event?: LayoutChangeEvent) => refresh(), [refresh]);
    const keyboardDestination = React.useCallback((intent: 'previous' | 'next' | 'in' | 'out', selected: EntityDropDestination | null) => {
        return resolveSessionSurfaceKeyboardRoute({ intent, selected, destinations: runtime.getDestinations(sourceId), sourceTargetId: targetId,
            viewTargetId: latest.current?.keyboardViewTargetId, resolveLocal: latest.current?.keyboardDestination });
    }, [runtime, sourceId, targetId]);
    const getCompanionTarget = React.useCallback(() => latest.current?.getCompanionTarget?.(), []);
    const getBoardTarget = React.useCallback(() => latest.current?.getBoardTarget?.(), []);
    const getWidgetAreaTarget = React.useCallback(() => latest.current?.getWidgetAreaTarget?.(), []);
    return React.useMemo(
        () => ({ runtime, sourceId, targetId, node, ref, gesture, domCarry, onLayout, refresh, getBounds: bounds, keyboardDestination, getCompanionTarget, getBoardTarget, getWidgetAreaTarget }),
        [runtime, sourceId, targetId, ref, gesture, domCarry, onLayout, refresh, bounds, keyboardDestination, getCompanionTarget, getBoardTarget, getWidgetAreaTarget],
    );
}

export type SessionSurfaceEntityDrag = ReturnType<typeof useSessionSurfaceEntityDrag>;

/**
 * While a card or group is carried it stays in its place, dimmed, until the release settles (lab
 * widget-groups wgdnd 2: its cell "stays as a soft gap"), the same dim every list gives a carried row.
 */
const CARRIED_SOURCE_STYLE = Object.freeze({ opacity: HAPPIER_CARRIED_SOURCE_OPACITY });
export function useSessionSurfaceCarriedStyle(drag: SessionSurfaceEntityDrag): typeof CARRIED_SOURCE_STYLE | null {
    return useEntityDragSourceState(drag.runtime, drag.sourceId).active ? CARRIED_SOURCE_STYLE : null;
}

/** Called once at each scroll/rail owner, not once for every card. */
export function useSessionSurfaceGeometryRefresh(refresh: () => void) {
    const runtime = useEntityDragDropRuntime();
    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;
        let detach: (() => void) | null = null;
        const sync = () => {
            const active = runtime.getSnapshot().phase !== 'idle';
            if (active && !detach) {
                window.addEventListener('scroll', refresh, { capture: true, passive: true });
                window.addEventListener('resize', refresh, { passive: true });
                detach = () => {
                    window.removeEventListener('scroll', refresh, { capture: true });
                    window.removeEventListener('resize', refresh);
                };
            } else if (!active && detach) {
                detach();
                detach = null;
            }
        };
        sync();
        const unsubscribe = (runtime.subscribePhase ?? runtime.subscribe)(sync);
        return () => { unsubscribe(); detach?.(); detach = null; };
    }, [refresh, runtime]);
}

/**
 * The Move chooser's places, grouped by the container each is in. While a widget's admission is still being read
 * every place would say the same "Loading…", so the chooser says it once instead of once per row.
 */
export function resolveSurfaceChooserSections(destinations: readonly EntityDropDestination[]) {
    const isPending = (destination: EntityDropDestination) => destination.admission.status === 'refused' && destination.admission.reason.code === WIDGET_MOVE_PENDING_CODE;
    const admissionPending = destinations.some(isPending);
    // Admission belongs to each destination. An unanswered area cannot hide
    // already admitted places; option ids still index the original destination list.
    const options = destinations.flatMap((destination, index) => isPending(destination) ? [] : [{
        id: String(index), label: destination.label ?? t('entityDragDrop.organize.title'), group: destination.group, detail: destination.place,
        refusedReason: destination.admission.status === 'refused' ? destination.admission.reason.message : null,
    }]);
    const sections = options.length || !admissionPending ? resolveHappierDropChooserSections({ options,
        unavailableTitle: t('entityDragDrop.chooser.unavailable') }) : [];
    return admissionPending ? [...sections, { id: 'pending', options: [{ id: 'pending', label: t('common.loading'), disabled: true, current: false }] }] : sections;
}

/** Shared grip/chooser/dock; arrows stage the same semantic destination that a pointer resolves. */
export function SessionSurfaceEntityDragHandle(props: Readonly<{ drag: SessionSurfaceEntityDrag; title: string; testID: string;
    renderTrigger?: (input: Readonly<{ toggle(): void; grip: React.ReactNode }>) => React.ReactNode;
}>) {
    const { runtime, sourceId } = props.drag;
    const state = useEntityDragSourceState(runtime, sourceId);
    const chooser = useEntityDragChooser(runtime, sourceId);
    const { open, onOpenChange } = chooser;
    const carry = React.useRef<EntityDragCarry | null>(null);
    const selected = React.useRef<EntityDropDestination | null>(null);
    const destinations = chooser.destinations;
    const sections = React.useMemo(
        () => open ? resolveSurfaceChooserSections(destinations) : EMPTY_CHOOSER_SECTIONS,
        [open, destinations],
    );
    const onKeyDown = (event: EntityDragGripKeyEvent): boolean => {
        if (chooser.onMenuKeyDown(event)) return true;
        const staged = runtime.getSnapshot().phase === 'carrying' && runtime.getSnapshot().sourceId === sourceId;
        const intent = resolveHappierStagedMoveKey({ key: event.key, repeat: event.repeat, staged, rtl: I18nManager.isRTL });
        if (!intent) return false;
        event.preventDefault(); event.stopPropagation();
        if (intent === 'pickUp') { carry.current = runtime.begin(sourceId, 'keyboard'); selected.current = null; }
        else if (intent === 'cancel') { runtime.cancel('keyboard-escape'); carry.current = null; selected.current = null; }
        else if (intent === 'drop') { void carry.current?.release(); carry.current = null; }
        else {
            const destination = props.drag.keyboardDestination(intent, selected.current);
            selected.current = destination;
            if (destination) carry.current?.choose(destination.targetId, destination.destination);
            else carry.current?.move(null);
        }
        return true;
    };
    return <>
        <EntityDragGripChooser open={open} onOpenChange={onOpenChange} closeOnSelect={false} sections={sections}
            onSelect={id => chooser.select(destinations[Number(id)])}
            trigger={({ toggle }) => {
                const grip = <GestureDetector gesture={props.drag.gesture}><EntityDragGripTrigger testID={props.testID} pointerGesture={!props.drag.domCarry}
                    accessibilityLabel={t('entityDragDrop.organize.grip', { item: props.title })}
                    accessibilityHint={t('entityDragDrop.keyboard.hintsA11y')}
                    onPress={toggle} onKeyDown={onKeyDown} active={state.active} expanded={open} /></GestureDetector>;
                return props.renderTrigger ? props.renderTrigger({ toggle, grip }) : grip;
            }} />
    </>;
}

function surfaceFeedbackMatches(item: EntityDragItemV1 | null, props: Readonly<{ kind: SurfaceFeedbackKind; scope: EntityDragScopeV1 | null; address: import('@/sync/domains/session/sessionAddress').SessionAddress | null; widgetSurface?: import('@happier-dev/protocol/widgets').WidgetSurfaceRefV1 }>): boolean {
    if (!item || item.kind !== props.kind || !props.scope || item.scope.serverId !== props.scope.serverId || item.scope.accountId !== props.scope.accountId) return false;
    if (item.kind === 'widget-area-instance') return !!props.widgetSurface && sameStrictJsonValue(item.ref.surface, props.widgetSurface);
    return item.kind === 'home-section' || ('address' in item && !!props.address && item.address.sessionId === props.address.sessionId);
}

type SurfaceFeedbackKind = 'session-board-item' | 'companion-item' | 'home-section' | 'widget-area-instance';

/**
 * The surface's staged keyboard preview (KS) and, after a dispatched move its owner refused or could
 * not confirm, the lasting line (ST4) in the same place. Both come from the one outcome presenter.
 */
export function SessionSurfaceEntityFeedback(props: Readonly<{ kind: SurfaceFeedbackKind; scope: EntityDragScopeV1 | null; address: import('@/sync/domains/session/sessionAddress').SessionAddress | null; widgetSurface?: import('@happier-dev/protocol/widgets').WidgetSurfaceRefV1; testID: string }>) {
    const runtime = useEntityDragDropRuntime();
    const latest = React.useRef(props); latest.current = props;
    // Leaf-only semantic subscription: only wakes when THIS surface has an active keyboard-staged move.
    const stagedSnapshot = React.useSyncExternalStore(runtime.subscribeSnapshot ?? runtime.subscribe, () => {
        const current = runtime.getSnapshot();
        if (current.phase !== 'carrying' && current.phase !== 'pending') return null;
        if (runtime.getPointer() !== null) return null;
        if (!surfaceFeedbackMatches(current.item, latest.current)) return null;
        if (current.sourceId !== null && runtime.describeSource(current.sourceId)?.announcementOwner === 'source') return null;
        return current;
    }, () => null);
    const hints = useEntityStagedMoveHints();
    // A Home card keeps its lasting line under itself (HubWidgetSection), where the person released it;
    // the page-level host never repeats it far from the card.
    const settledMatch = React.useMemo<EntityDropSettledMatch>(() => ({
        item: item => item.kind !== 'home-section' && surfaceFeedbackMatches(item, latest.current),
    }), []);
    const outcome = stagedSnapshot ? describeEntityDropOutcome(stagedSnapshot) : null;
    return <EntityDropSettledFeedback runtime={runtime} match={settledMatch} testID={props.testID}>
        {outcome ? <EntityStagedMoveDock outcome={outcome} hints={hints} testID={`${props.testID}-preview`} /> : null}
        <PoliteAccessibilityStatus announcement={describeHappierDropAnnouncement(outcome)} transitionKey={outcome ? JSON.stringify([stagedSnapshot?.phase, stagedSnapshot?.targetId, outcome]) : ''} statusTestID={`${props.testID}-live-region`} />
    </EntityDropSettledFeedback>;
}

/** Target feedback is a leaf; pointer frames never rerender the card or list owner. */
export function SessionSurfaceEntityTargetFeedback(props: Readonly<{ drag: SessionSurfaceEntityDrag; testID: string }>) {
    const selected = useEntityDropTargetState(props.drag.runtime, props.drag.targetId);
    if (!selected || selected.phase !== 'carrying' || selected.admission?.status !== 'allowed') return null;
    const effect = selected.admission.effect;
    const presentation = CurrentSessionPresentationActionInputV1Schema.safeParse(effect.input);
    const isCopy = effect.actionId === 'session.presentation.apply' && presentation.success && presentation.data.intent.kind === 'companion.item.add';
    const bounds = props.drag.getBounds();
    const pointer = props.drag.runtime.getPointer();
    const companionTarget = props.drag.getCompanionTarget();
    const boardTarget = props.drag.getBoardTarget();
    const widgetAreaTarget = props.drag.getWidgetAreaTarget();
    const edge = resolveSessionSurfaceIndicatorEdge({ effect, bounds, pointer, ...(companionTarget ? { companionTarget } : {}), ...(boardTarget ? { boardTarget } : {}), ...(widgetAreaTarget ? { widgetAreaTarget } : {}) });
    const outline = isCopy || effect.actionId === 'widgets.item.move' && !edge;
    if (!outline && !edge) return null;
    return <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}>
        {outline ? <TreeDropOutline testID={`${props.testID}-drop-outline`} visual={{ kind: 'outline', targetId: props.drag.targetId }} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
        : boardTarget?.beside ? <TreeDropIndicatorLine testID={`${props.testID}-drop-line`} orientation="vertical" visual={{ kind: 'line', targetId: props.drag.targetId, edge: edge ?? 'bottom', depth: 0 }} indentPx={0}
            style={{ position: 'absolute', top: 0, bottom: 0, ...(edge === 'top' ? { start: 0 } : { end: 0 }) }} />
        : <TreeDropIndicatorLine testID={`${props.testID}-drop-line`} visual={{ kind: 'line', targetId: props.drag.targetId, edge: edge ?? 'bottom', depth: 0 }} indentPx={0} style={{ position: 'absolute', left: 0, right: 0, ...(edge === 'top' ? { top: 0 } : { bottom: 0 }) }} />}
    </View>;
}

/**
 * A container target's feedback (lab widget-groups wgdnd): outlined while the carried item would enter
 * it — also while the place under the pointer is one of its children, whose own line marks where — and
 * the line at its edge while the item would land beside it. Reordering inside lights no outline.
 */
export function SessionSurfaceEntityContainerFeedback(props: Readonly<{
    drag: SessionSurfaceEntityDrag;
    /** The container's corner, so the outline coincides with its card. */
    radius: number;
    /** Whether an admitted effect puts the carried item into this container from outside it. */
    enters: (effect: import('@happier-dev/protocol/plugins/ui').EntityDropEffectV1) => boolean;
    testID: string;
}>) {
    const { drag } = props;
    const enters = React.useRef(props.enters); enters.current = props.enters;
    const state = React.useSyncExternalStore<'into' | 'top' | 'bottom' | 'none'>(drag.runtime.subscribeSnapshot ?? drag.runtime.subscribe, () => {
        const snapshot = drag.runtime.getSnapshot();
        if (snapshot.phase !== 'carrying' || snapshot.admission?.status !== 'allowed') return 'none';
        const effect = snapshot.admission.effect;
        if (enters.current(effect)) return 'into';
        if (snapshot.targetId !== drag.targetId) return 'none';
        const widgetAreaTarget = drag.getWidgetAreaTarget();
        return resolveSessionSurfaceIndicatorEdge({ effect, bounds: drag.getBounds(), pointer: drag.runtime.getPointer(), ...(widgetAreaTarget ? { widgetAreaTarget } : {}) }) ?? 'none';
    }, () => 'none');
    if (state === 'none') return null;
    return <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}>
        {state === 'into' ? <TreeDropOutline testID={`${props.testID}-drop-outline`} weight="container" radius={props.radius} visual={{ kind: 'outline', targetId: drag.targetId }} style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} />
        : <TreeDropIndicatorLine testID={`${props.testID}-drop-line`} visual={{ kind: 'line', targetId: drag.targetId, edge: state, depth: 0 }} indentPx={0} style={{ position: 'absolute', left: 0, right: 0, ...(state === 'top' ? { top: 0 } : { bottom: 0 }) }} />}
    </View>;
}
