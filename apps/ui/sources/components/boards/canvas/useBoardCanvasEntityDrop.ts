import * as React from 'react';
import { Platform, type View } from 'react-native';
import { useEntityDropDomBinding, type WindowBounds, type WindowPointer } from '@/components/ui/treeDragDrop';
import { measureWindowBounds, readWindowBounds, toTreeDropMeasurableRef } from '@/components/ui/treeDragDrop/registry/measureWindowBounds';
import { BOARD_CANVAS_METRICS, moveBoardCardByKeyboard, type BoardCanvasPoint, type BoardCanvasRect } from '../model/boardCanvasGeometry';
import { t } from '@/text';
import { resolveWorkBoardEntityDrop, workBoardCanvasKey } from '../model/workBoardEntityDrop';
import type { WorkBoardEntityBinding } from '../model/workBoardEntityBinding';
import { widgetEntitySourceRef, widgetMovementRefused } from '@/sync/ops/actions/widgetEntityMovement';

const BOARD_CANVAS_ACCEPTED_KINDS = Object.freeze([
    'work-board-item',
    'work-board-widget',
    'session',
    'workflow',
    'destination',
    'home-section',
    'session-board-item',
    'companion-item',
    'widget-area-instance',
] as const);

/** Fast ref-shape check (0 layout reads): true when `readWindowBounds` can measure synchronously on demand. */
function hasSyncWindowBounds(node: unknown): boolean {
    const ref = toTreeDropMeasurableRef(node);
    return typeof ref?.getBoundingClientRectFn === 'function';
}

/** XY is a shape strategy over keys and points; it does not branch on the card's content kind. */
export function useBoardCanvasEntityDrop(binding: WorkBoardEntityBinding, measured: React.RefObject<Map<string, BoardCanvasRect>>, snap: boolean, readOnly = false) {
    const { runtime } = binding;
    const targetId = `work-board-canvas:${React.useId()}`;
    const content = React.useRef<View | null>(null);
    const viewport = React.useRef<unknown>(null);
    const nativeContent = React.useRef<WindowBounds | null>(null);
    const nativeViewport = React.useRef<WindowBounds | null>(null);
    const cachedContentBounds = React.useRef<WindowBounds | null>(null);
    const cachedViewportBounds = React.useRef<WindowBounds | null>(null);
    const grab = React.useRef<Readonly<{ key: string; offset: BoardCanvasPoint }> | null>(null);
    const shift = React.useRef(false);
    const snappingListeners = React.useRef(new Set<() => void>());
    const subscribeSnapping = React.useCallback((listener: () => void) => {
        snappingListeners.current.add(listener);
        return () => { snappingListeners.current.delete(listener); };
    }, []);
    const latest = React.useRef({ binding, snap }); latest.current = { binding, snap };
    const readSnapping = React.useCallback(() => latest.current.snap || shift.current, []);
    const contentBounds = React.useCallback(() => {
        const active = runtime.getSnapshot().phase !== 'idle';
        if (active && cachedContentBounds.current) return cachedContentBounds.current;
        const measuredBounds = readWindowBounds(content.current) ?? nativeContent.current;
        if (active && measuredBounds) cachedContentBounds.current = measuredBounds;
        return measuredBounds;
    }, [runtime]);
    const getBounds = React.useCallback(() => {
        const active = runtime.getSnapshot().phase !== 'idle';
        if (active && cachedViewportBounds.current) return cachedViewportBounds.current;
        const measuredBounds = readWindowBounds(viewport.current) ?? nativeViewport.current;
        if (active && measuredBounds) cachedViewportBounds.current = measuredBounds;
        return measuredBounds;
    }, [runtime]);
    const refresh = React.useCallback(() => {
        cachedContentBounds.current = null;
        cachedViewportBounds.current = null;
        const active = runtime.getSnapshot().phase !== 'idle';
        const contentSync = content.current === null || hasSyncWindowBounds(content.current);
        const viewportSync = viewport.current === null || hasSyncWindowBounds(viewport.current);
        if (!active && contentSync && viewportSync) return;
        if (contentSync && viewportSync) {
            runtime.refresh();
            return;
        }
        const contentRef = !contentSync ? toTreeDropMeasurableRef(content.current) : null;
        const viewportRef = !viewportSync ? toTreeDropMeasurableRef(viewport.current) : null;
        void Promise.all([
            contentRef ? measureWindowBounds(contentRef) : Promise.resolve(nativeContent.current),
            viewportRef ? measureWindowBounds(viewportRef) : Promise.resolve(nativeViewport.current),
        ]).then(([inside, outside]) => {
            nativeContent.current = inside;
            nativeViewport.current = outside;
            if (runtime.getSnapshot().phase !== 'idle') runtime.refresh();
        });
        if (active) runtime.refresh();
    }, [runtime]);
    React.useEffect(() => {
        let detachWindow: (() => void) | null = null;
        const setShift = (next: boolean) => {
            if (shift.current === next) return;
            shift.current = next;
            for (const listener of snappingListeners.current) listener();
            if (runtime.getSnapshot().phase !== 'idle') runtime.refresh();
        };
        const syncActiveListeners = () => {
            const active = runtime.getSnapshot().phase !== 'idle';
            if (!active) {
                cachedContentBounds.current = null;
                cachedViewportBounds.current = null;
                if (detachWindow) {
                    detachWindow();
                    detachWindow = null;
                }
                if (shift.current) setShift(false);
                return;
            }
            if (Platform.OS !== 'web' || typeof window === 'undefined' || detachWindow) return;
            const modifier = (event: KeyboardEvent | DragEvent) => setShift(event.shiftKey);
            const blur = () => setShift(false);
            window.addEventListener('scroll', refresh, { capture: true, passive: true }); window.addEventListener('resize', refresh, { passive: true });
            window.addEventListener('keydown', modifier); window.addEventListener('keyup', modifier); window.addEventListener('blur', blur);
            window.addEventListener('dragover', modifier, true); window.addEventListener('drop', modifier, true);
            detachWindow = () => {
                window.removeEventListener('scroll', refresh, { capture: true }); window.removeEventListener('resize', refresh);
                window.removeEventListener('keydown', modifier); window.removeEventListener('keyup', modifier); window.removeEventListener('blur', blur);
                window.removeEventListener('dragover', modifier, true); window.removeEventListener('drop', modifier, true);
            };
        };
        syncActiveListeners();
        const unsubscribe = (runtime.subscribePhase ?? runtime.subscribe)(syncActiveListeners);
        return () => {
            unsubscribe();
            detachWindow?.();
            detachWindow = null;
            if (shift.current) shift.current = false;
        };
    }, [refresh, runtime]);
    const setGrab = React.useCallback((key: string, pointer: WindowPointer) => {
        cachedContentBounds.current = null;
        const bounds = contentBounds();
        const position = measured.current.get(key) ?? latest.current.binding.getContext().board.positionsByItemRef[key];
        grab.current = bounds && position ? { key, offset: {
            x: pointer.x - bounds.x - BOARD_CANVAS_METRICS.paddingPx - position.x,
            y: pointer.y - bounds.y - BOARD_CANVAS_METRICS.paddingPx - position.y,
        } } : null;
    }, [contentBounds, measured]);
    // One coordinate owner for the unsnapped carry and the admitted drop, including scrolling/grab offset.
    const readCarryPoint = React.useCallback((key: string, pointer: WindowPointer): BoardCanvasPoint | null => {
        const bounds = contentBounds();
        if (!bounds || grab.current?.key !== key) return null;
        return {
            x: pointer.x - bounds.x - BOARD_CANVAS_METRICS.paddingPx - grab.current.offset.x,
            y: pointer.y - bounds.y - BOARD_CANVAS_METRICS.paddingPx - grab.current.offset.y,
        };
    }, [contentBounds]);
    const scopeServerId = binding.scope.serverId;
    const scopeAccountId = binding.scope.accountId;
    React.useEffect(() => {
        if (readOnly) return;
        const stableScope = { serverId: scopeServerId, accountId: scopeAccountId };
        return runtime.registerTarget({
            id: targetId, scope: stableScope, acceptedKinds: BOARD_CANVAS_ACCEPTED_KINDS,
            isCurrent: () => latest.current.binding.scope.serverId === scopeServerId
                && latest.current.binding.scope.accountId === scopeAccountId
                && latest.current.binding.isCurrent(),
            getBounds,
            getDestinationKey: () => null,
            listDestinations: item => {
                const context = latest.current.binding.getContext();
                if ((item.kind !== 'work-board-item' && item.kind !== 'work-board-widget') || item.boardId !== context.board.id) {
                    return (item.kind === 'session' || item.kind === 'workflow' || item.kind === 'destination'
                        || item.kind === 'work-board-item' || widgetEntitySourceRef(item))
                        ? [{ destination: { kind: 'add' }, label: context.board.name, group: context.board.name }] : [];
                }
                return (['up', 'down', 'left', 'right'] as const).map(direction => ({ destination: { kind: 'grid-step', direction },
                    label: t(`boards.card.moveActions.${direction}`), group: context.board.name }));
            },
            resolve: ({ item, pointer, destination }) => {
                const context = { ...latest.current.binding.getContext(), measuredPositions: measured.current };
                let point: unknown = destination;
                const key = workBoardCanvasKey(item, context);
                if (key && destination && !Array.isArray(destination) && typeof destination === 'object'
                    && 'kind' in destination && destination.kind === 'grid-step' && 'direction' in destination) {
                    const origin = context.measuredPositions.get(key) ?? context.board.positionsByItemRef[key];
                    const direction = destination.direction;
                    if (origin && (direction === 'up' || direction === 'down' || direction === 'left' || direction === 'right')) {
                        point = moveBoardCardByKeyboard(origin, direction);
                    }
                }
                if (key && pointer) {
                    const carried = readCarryPoint(key, pointer);
                    if (carried) point = carried;
                }
                const admission = resolveWorkBoardEntityDrop({ item, context, destination: point, canvasAvailable: true, snap: readSnapping() });
                return admission.status === 'allowed' && admission.effect.actionId === 'widgets.item.move'
                    ? latest.current.binding.admitWidgetMovement?.(admission.effect) ?? widgetMovementRefused('widget_admission_unavailable', admission.effect.preview)
                    : admission;
            },
            execute: effect => latest.current.binding.execute(effect),
        });
    }, [getBounds, measured, readCarryPoint, readOnly, readSnapping, runtime, scopeAccountId, scopeServerId, targetId]);
    const dropDom = useEntityDropDomBinding(readOnly ? undefined : runtime);
    const contentRef = React.useCallback((node: View | null) => { content.current = node; cachedContentBounds.current = null; }, []);
    const readContentNode = React.useCallback(() => content.current, []);
    const viewportRef = React.useCallback((node: unknown) => { viewport.current = node; cachedViewportBounds.current = null; dropDom(node); }, [dropDom]);
    return React.useMemo(() => ({ targetId, contentRef, readContentNode, viewportRef, refresh, setGrab, readCarryPoint, readSnapping, subscribeSnapping }),
        [targetId, contentRef, readContentNode, viewportRef, refresh, setGrab, readCarryPoint, readSnapping, subscribeSnapping]);
}
