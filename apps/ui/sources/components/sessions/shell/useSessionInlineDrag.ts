import { useMemo, useRef, useSyncExternalStore } from 'react';
import { Platform, type ViewStyle } from 'react-native';
import { useSharedValue, useAnimatedStyle, type AnimatedStyle } from 'react-native-reanimated';
import { Gesture, type ComposedGesture, type GestureType } from 'react-native-gesture-handler';
import { scheduleOnRN } from 'react-native-worklets';
import { ENTITY_DRAG_ACTIVATION_DISTANCE_PX } from '@/components/ui/treeDragDrop/entityDragGestureAdapter';
import { HAPPIER_CARRIED_SOURCE_OPACITY } from '@happier-dev/plugin-ui/presentation';
import { useEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { buildSessionListDragSourceId, treeRowId } from './drop-resolution/treeRowId';
import { useEntityDragDomBinding, isSecondaryEntityRowControl, type EntityDragDomCarry } from '@/components/ui/treeDragDrop/useEntityDragDomBinding';
import type { SessionListTreeDropResult } from './drop-resolution/sessionListTreeTypes';

import {
    TREE_DROP_OVERLAY_KIND_LINE,
    TREE_DROP_OVERLAY_KIND_NONE,
    TREE_DROP_OVERLAY_KIND_OUTLINE,
    type TreeDropOverlaySharedValues,
    type TreeDropResult,
    type TreeDropVisualGeometry,
    type WindowPointer,
} from '@/components/ui/treeDragDrop';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';

export type UseSessionInlineDragResolvedDrop = Readonly<{
    result: SessionListTreeDropResult;
    geometry: TreeDropVisualGeometry;
}>;

const IDLE_RESOLVED_DROP: UseSessionInlineDragResolvedDrop = Object.freeze({
    result: Object.freeze({
        instruction: Object.freeze({ kind: 'idle' }),
        visual: Object.freeze({ kind: 'none' }),
    }),
    geometry: Object.freeze({ kind: 'none' }),
});

export type UseSessionInlineDragResolveDropResultEvent = Readonly<{
    sessionKey: string;
    groupKey: string;
    pointer: WindowPointer | null;
}>;

export type UseSessionInlineDragDropResultEvent = Readonly<{
    sessionKey: string;
    groupKey: string;
    result: TreeDropResult;
}>;

export type UseSessionInlineDragCancelEvent = Readonly<{
    sessionKey: string;
    groupKey: string;
}>;

export type UseSessionInlineDragStart = (sessionKey: string, sourceRowId?: string) => EntityDragDomCarry | null | void;

export type UseSessionInlineDragParams = Readonly<{
    sessionKey: string | null;
    sourceRowId?: string;
    groupKey: string;
    enabled?: boolean;
    onDragStart: UseSessionInlineDragStart;
    resolveDropResult: (event: UseSessionInlineDragResolveDropResultEvent) => UseSessionInlineDragResolvedDrop;
    onDropResult: (event: UseSessionInlineDragDropResultEvent) => void;
    onDragUpdate?: (event: UseSessionInlineDragDropResultEvent) => void;
    onDragCancel?: (event: UseSessionInlineDragCancelEvent) => void;
    overlayShared: TreeDropOverlaySharedValues;
}>;

export type UseSessionInlineDragResult = Readonly<{
    gesture: GestureType | ComposedGesture | undefined;
    animatedStyle: AnimatedStyle<ViewStyle>;
    dragSourceRef: (node: unknown) => void;
}>;

function pointerFromAbsoluteCoordinates(absoluteX: number | null | undefined, absoluteY: number | null | undefined): WindowPointer | null {
    if (typeof absoluteX !== 'number' || typeof absoluteY !== 'number') return null;
    if (!Number.isFinite(absoluteX) || !Number.isFinite(absoluteY)) return null;
    return { x: absoluteX, y: absoluteY };
}

function hideOverlay(target: TreeDropOverlaySharedValues): void {
    'worklet';
    if (target.overlayVisible.value !== 0) {
        target.overlayVisible.value = 0;
    }
    if (target.overlayKind.value !== TREE_DROP_OVERLAY_KIND_NONE) {
        target.overlayKind.value = TREE_DROP_OVERLAY_KIND_NONE;
    }
}

export function writeSessionListDropOverlayGeometry(target: TreeDropOverlaySharedValues, geometry: TreeDropVisualGeometry): void {
    if (geometry.kind === 'none') {
        hideOverlay(target);
        return;
    }
    target.overlayVisible.value = 1;
    target.overlayKind.value = geometry.kind === 'line'
        ? TREE_DROP_OVERLAY_KIND_LINE
        : TREE_DROP_OVERLAY_KIND_OUTLINE;
    target.overlayTop.value = geometry.geometry.top;
    target.overlayHeight.value = geometry.geometry.height;
    target.overlayLeft.value = geometry.geometry.left;
    target.overlayRight.value = geometry.geometry.left + geometry.geometry.width;
    target.overlayDepth.value = geometry.kind === 'line' ? geometry.depth : 0;
}

/**
 * The pointer/touch adapter of a Session-list carry. Desktop rows use browser drag delivery; phones
 * attach the native gesture to their Organize grip. Long press stays the menu's
 * (K1). One completed, successful end completes the carry; an unsuccessful end, a finalize without
 * an end, or a cancelled touch cancels it, so the system taking the pointer away never writes.
 */
export function useSessionInlineDrag(params: UseSessionInlineDragParams): UseSessionInlineDragResult {
    const {
        sessionKey,
        groupKey,
        enabled = true,
        overlayShared,
    } = params;

    const callbacksRef = useRef(params);
    callbacksRef.current = params;

    const runtime = useEntityDragDropRuntime();
    // Only the matching row wakes on carry phase/source transitions. Hover target changes and idle mounts never wake rows.
    const isDragging = useSyncExternalStore(runtime.subscribePhase ?? runtime.subscribe, () => {
        const snapshot = runtime.getSnapshot();
        const returning = snapshot.phase === 'settled' && snapshot.outcome?.status === 'refused' && runtime.getPointer() !== null;
        if (snapshot.phase !== 'carrying' && snapshot.phase !== 'pending' && !returning) return false;
        const item = snapshot.item;
        if (!item) return false;
        if (params.sourceRowId) return snapshot.sourceId === buildSessionListDragSourceId(item.scope, params.sourceRowId);
        const key = item.kind === 'session' ? sessionAddressKey(item.address)
            : item.kind === 'session-folder' ? treeRowId.folder(item.scope.serverId, item.folderId)
                : item.kind === 'session-workspace' ? treeRowId.workspaceRoot(item.workspaceId) : null;
        return sessionKey !== null && key === sessionKey;
    }, () => false);
    const didEnd = useSharedValue(false);
    const didStartDrag = useSharedValue(false);

    const touchPrimaryPointer = useHappierTouchPrimaryPointer(Platform.OS);
    const desktopPointer = Platform.OS === 'web' && !touchPrimaryPointer;
    const dragSourceRef = useEntityDragDomBinding({
        runtime,
        enabled: desktopPointer && enabled && sessionKey !== null,
        canStart: (event, host) => {
            const body = host.querySelector<HTMLElement>('[data-entity-drag-body="true"]') ?? host;
            return !isSecondaryEntityRowControl(event, body) && !host.ownerDocument.getSelection()?.toString();
        },
        begin: () => {
            if (!sessionKey) return null;
            const carry = callbacksRef.current.onDragStart(sessionKey);
            if (!carry) return null;
            return {
                move: pointer => {
                    const resolved = callbacksRef.current.resolveDropResult({ sessionKey, groupKey, pointer });
                    writeSessionListDropOverlayGeometry(overlayShared, resolved.geometry);
                    callbacksRef.current.onDragUpdate?.({ sessionKey, groupKey, result: resolved.result });
                },
                cancel: () => { carry.cancel(); hideOverlay(overlayShared); },
            };
        },
    });

    const gesture = useMemo(() => {
        if (!sessionKey || enabled === false || desktopPointer) return undefined;

        const resolveDropForPointer = (
            absoluteX: number | null | undefined,
            absoluteY: number | null | undefined,
        ): UseSessionInlineDragResolvedDrop => callbacksRef.current.resolveDropResult({
            sessionKey,
            groupKey,
            pointer: pointerFromAbsoluteCoordinates(absoluteX, absoluteY),
        }) ?? IDLE_RESOLVED_DROP;

        const fireDragStart = () => {
            callbacksRef.current.onDragStart(sessionKey);
        };
        const fireDragUpdate = (absoluteX: number, absoluteY: number) => {
            const resolved = resolveDropForPointer(absoluteX, absoluteY);
            writeSessionListDropOverlayGeometry(overlayShared, resolved.geometry);
            callbacksRef.current.onDragUpdate?.({ sessionKey, groupKey, result: resolved.result });
        };
        const fireDragComplete = (absoluteX: number | null, absoluteY: number | null) => {
            const resolved = resolveDropForPointer(absoluteX, absoluteY);
            hideOverlay(overlayShared);
            callbacksRef.current.onDropResult({ sessionKey, groupKey, result: resolved.result });
        };
        const fireDragCancel = () => {
            hideOverlay(overlayShared);
            callbacksRef.current.onDragCancel?.({ sessionKey, groupKey });
        };

        return Gesture.Pan()
            .minDistance(ENTITY_DRAG_ACTIVATION_DISTANCE_PX)
            // Keep RNGH's native touch cancellation: an activated carry consumes the row press.
            .onStart(() => {
                'worklet';
                didEnd.value = false;
                didStartDrag.value = false;
                hideOverlay(overlayShared);
            })
            .onUpdate((e) => {
                'worklet';
                if (!didStartDrag.value) {
                    didStartDrag.value = true;
                    scheduleOnRN(fireDragStart);
                }
                scheduleOnRN(fireDragUpdate, e.absoluteX, e.absoluteY);
            })
            .onEnd((e, success) => {
                'worklet';
                const didDrag = didStartDrag.value === true;
                didEnd.value = true;
                didStartDrag.value = false;
                if (!didDrag) {
                    hideOverlay(overlayShared);
                } else if (success === false) {
                    scheduleOnRN(fireDragCancel);
                } else {
                    scheduleOnRN(fireDragComplete, e.absoluteX, e.absoluteY);
                }
            })
            .onFinalize(() => {
                'worklet';
                if (didEnd.value) {
                    didEnd.value = false;
                    return;
                }
                const didDrag = didStartDrag.value === true;
                didStartDrag.value = false;
                if (didDrag) {
                    scheduleOnRN(fireDragCancel);
                } else {
                    hideOverlay(overlayShared);
                }
            })
            .onTouchesCancelled(() => {
                'worklet';
                const didDrag = didStartDrag.value === true;
                didEnd.value = true;
                didStartDrag.value = false;
                if (didDrag) {
                    scheduleOnRN(fireDragCancel);
                } else {
                    hideOverlay(overlayShared);
                }
            });
    // Only recreate when the row's identity changes — callbacks are read through a ref.
    }, [didEnd, didStartDrag, enabled, desktopPointer, groupKey, sessionKey, overlayShared]);

    const animatedStyle = useAnimatedStyle<ViewStyle>(() => ({
        opacity: enabled && isDragging ? HAPPIER_CARRIED_SOURCE_OPACITY : 1,
    }), [enabled, isDragging]);

    return { gesture, animatedStyle, dragSourceRef };
}
